/**
 * Guarda determinística contra follow-up que REPETE pergunta ignorada
 * (caso Alves Cury 2026-08-31 — o "pediu nome 5×" da Lucy voltou como
 * "em qual estado?" 3× pra Cleidmar, Joe e Marcos Ciprian em 26-27/08).
 *
 * A regra "nunca repita pergunta que o lead ignorou" existia SÓ em prompt
 * (custom_prompt do follow-up, v3 de 17/08) e comprovadamente vaza — classe
 * H73/H85: instrução de prompt não sobrevive; quem garante é o código.
 *
 * O guard compara os PEDIDOS do texto candidato com os pedidos que a IA já
 * mandou na conversa (linhas AGENTE do histórico). Duas vias de match:
 *  1. Mesma FAMÍLIA de dado (estado, nome, trabalho, telefone, horário...) —
 *     precisa e cobre paráfrase ("em qual estado você mora?" ↔ "me conta em
 *     qual estado você está").
 *  2. Similaridade token-set (Dice) sobre tokens de conteúdo (deburr, sem
 *     stopwords pt/es) — cobre repetição fora das famílias mapeadas.
 *
 * Puro e testável. Quem decide o que fazer com o veredito é o runner
 * (regenerar 1x com proibição explícita; repetiu de novo → cancela o toque).
 */

import { normalizarFala } from "@/lib/queue/escolha-de-horario";
import { lerDias, lerHoras, type MencaoDia } from "@/lib/queue/slot-offer-guard";

const STOPWORDS = new Set(
  (
    "a o as os de do da dos das em no na nos nas um uma que e ou é eh você voce vc " +
    "para pra pro com sem seu sua seus suas te me eu tu ele ela por aqui ali la já ja " +
    "se tem ter mais como mas ainda então entao ai aí ok tudo bem esta está estao estão " +
    "ser sao são foi vai vou pode podemos possa quando onde qual quais quem muito bem " +
    "só so até ate depois antes hoje amanhã amanha agora dia deu dar isso isto aquilo " +
    // espanhol (leads hispânicos — caso Marcos Ciprian)
    "el la los las un una en tu te con eso esto puedo puedes estás estas qué que cómo " +
    "cuál cual dónde donde para por según segun también tambien"
  )
    .split(/\s+/)
    .filter(Boolean),
);

// Verbos de pedido — não carregam o CONTEÚDO do pedido, saem dos tokens.
const ASK_VERBS = new Set(
  "conta fala diz diga manda mandar envia enviar passa passar responde responder informa informar cuéntame cuentame dime mándame mandame".split(/\s+/),
);

/** Famílias de dado que a IA costuma pedir. Mesmo family em 2 pedidos = repetição. */
const FAMILIAS: Record<string, string[]> = {
  // "mora/vive" na família estado (re-teste 31/08, juiz venda-evasiva): a
  // elipse do PT ("Você mora em qual?") vira só o token "mora" após stopwords
  // e furava a contagem — a 3ª pergunta do estado saía livre.
  estado: ["estado", "estados", "mora", "moram", "vive", "vives", "reside", "vivendo", "morando"],
  nome: ["nome", "chama", "chamar", "chamo", "llamas", "nombre"],
  trabalho: ["faz", "fazendo", "trabalha", "trabalho", "trabalhando", "ocupacao", "profissao", "trabajas", "trabajo", "dedicas"],
  telefone: ["telefone", "numero", "whatsapp", "celular", "telefono"],
  horario: ["horario", "horarios", "horas", "hora", "agenda", "agendar", "disponibilidade"],
  documentacao: ["social", "security", "ssn", "permissao", "permit", "documentacao", "documento", "green", "card"],
};

export function deburrLower(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** Tokens de conteúdo de uma frase (deburr, sem pontuação/stopwords/ask-verbs). */
export function contentTokens(sentence: string): string[] {
  return deburrLower(sentence)
    // Idioms que colidiriam com famílias: "faz sentido" não é pergunta de
    // ocupação ("faz" ∈ família trabalho) — sai antes da tokenização.
    .replace(/\bfaz(er)?\s+sentido\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !ASK_VERBS.has(t));
}

/**
 * Extrai os PEDIDOS de um texto: frases interrogativas ("?") e imperativos de
 * pedido ("me conta...", "pode me mandar...", "preciso do...").
 */
export function extractAsks(text: string): string[] {
  if (!text) return [];
  const sentences = text
    .split(/(?<=[.!?\n])\s*/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const asks: string[] = [];
  for (const s of sentences) {
    const isQuestion = s.endsWith("?") || s.includes("?");
    const isImperativeAsk =
      /(?:^|\b)(me\s+(conta|fala|diga?|manda|diz|passa|informa)|pode\s+me\s+(mandar|falar|dizer|passar)|preciso\s+(do|de|que|saber)|s[óo]\s+preciso|cu[ée]ntame|d[íi]me|m[áa]ndame)\b/iu.test(
        s,
      );
    // Oferta de horário é pedido-de-escolha ("Tem quinta às 7 ou sexta às 2.")
    // — sem isto, o follow-up que re-oferece os MESMOS slots não era flagado.
    const isSlotOffer =
      /\b(tem|tenho|consigo|tengo)\b/iu.test(s) &&
      /\d{1,2}\s*(?:da\s+(?:manh|tard|noit)|[ap]m\b|h\b|:\d{2})/iu.test(s);
    if (isQuestion || isImperativeAsk || isSlotOffer) asks.push(s);
  }
  return asks;
}

function familiesOf(tokens: string[]): Set<string> {
  const fams = new Set<string>();
  for (const t of tokens) {
    for (const [fam, words] of Object.entries(FAMILIAS)) {
      if (words.includes(t)) fams.add(fam);
    }
  }
  return fams;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return (2 * inter) / (a.size + b.size);
}

export interface RepeatVerdict {
  repeated: boolean;
  /** O pedido anterior que o candidato repete (pra injetar na regeneração). */
  matched?: string;
  via?: "familia" | "similaridade";
  similarity?: number;
}

/**
 * H107 (2026-10-26, caso Márcia, chamado #455): o pedido do candidato veio do
 * texto que o ADMIN escreveu pra este toque? Vale a mesma régua do veredito
 * (família de dado ou Dice), só que basta 1 token em comum: o admin escreve
 * frases curtas ("Oie, tudo bem?") e o modelo acrescenta o nome do lead.
 */
function ehPedidoDoAdmin(cand: string, adminAsks: string[], threshold: number): boolean {
  const cTokens = contentTokens(cand);
  const cSet = new Set(cTokens);
  const cFams = familiesOf(cTokens);
  for (const adm of adminAsks) {
    const aTokens = contentTokens(adm);
    const aFams = familiesOf(aTokens);
    for (const f of cFams) if (aFams.has(f)) return true;
    const aSet = new Set(aTokens);
    let shared = 0;
    for (const t of cSet) if (aSet.has(t)) shared++;
    if (shared >= 1 && dice(cSet, aSet) >= threshold) return true;
  }
  return false;
}

/**
 * O texto candidato de follow-up repete algum pedido que a IA já fez?
 * `priorAiTexts` = textos outbound anteriores da IA nesta conversa (ordem livre).
 *
 * `textoDoAdmin` (H107) = a mensagem que o admin escreveu pra ESTE toque
 * (`scheduled_followups.custom_message`, modo manual). Os pedidos do candidato
 * que vêm desse texto não contam como repetição: o roteiro é do admin, e o
 * guard existe pra segurar o MODELO quando ele repete pergunta ignorada, não
 * pra vetar o passo que o admin escreveu. Pedido que o modelo ACRESCENTA por
 * conta própria segue julgado como sempre. Sem `textoDoAdmin` (modo ai_auto),
 * nada muda.
 *
 * Fix bug observado em prod 2026-10-26: o passo 3 da Márcia ("...na hora do
 * aperto..., só me diz quando podemos conversar") caía na família "horario"
 * por causa do "hora" e era lido como repetição do passo 2 dela ("Vamos marcar
 * um horário..."). Desde o H88 (31/08), 36 de 37 terceiros toques da conta
 * foram cancelados assim e nenhum saiu; em agosto saíam 9 a 55 por semana.
 */
export function isRepeatedAsk(
  candidate: string,
  priorAiTexts: string[],
  opts: { diceThreshold?: number; minShared?: number; textoDoAdmin?: string | null } = {},
): RepeatVerdict {
  const threshold = opts.diceThreshold ?? 0.55;
  const minShared = opts.minShared ?? 2;

  const candAsks = extractAsks(candidate);
  if (candAsks.length === 0) return { repeated: false };

  const priorAsks: string[] = [];
  for (const t of priorAiTexts) priorAsks.push(...extractAsks(t));
  if (priorAsks.length === 0) return { repeated: false };

  const adminAsks = opts.textoDoAdmin ? extractAsks(opts.textoDoAdmin) : [];

  for (const cand of candAsks) {
    // H107: pedido que veio do roteiro do admin não é repetição do modelo.
    if (adminAsks.length > 0 && ehPedidoDoAdmin(cand, adminAsks, threshold)) continue;
    const cTokens = contentTokens(cand);
    const cSet = new Set(cTokens);
    const cFams = familiesOf(cTokens);
    for (const prior of priorAsks) {
      const pTokens = contentTokens(prior);
      const pSet = new Set(pTokens);
      // Via 1: mesma família de dado (estado↔estado, nome↔chamar...).
      const pFams = familiesOf(pTokens);
      for (const f of cFams) {
        if (pFams.has(f)) {
          return { repeated: true, matched: prior, via: "familia" };
        }
      }
      // Via 2: similaridade token-set.
      let shared = 0;
      for (const t of cSet) if (pSet.has(t)) shared++;
      const d = dice(cSet, pSet);
      if (shared >= minShared && d >= threshold) {
        return { repeated: true, matched: prior, via: "similaridade", similarity: d };
      }
    }
  }
  return { repeated: false };
}

/**
 * Linhas "AGENTE: ..." de um recentHistory ("LEAD: ...\nAGENTE: ..." — formato
 * do follow-up runner) → só os textos da IA.
 */
export function agentLinesFromHistory(recentHistory: string): string[] {
  if (!recentHistory) return [];
  // H122 (revisão Alves Cury 04/11, SIS-15): a mensagem da IA com 2 bolhas vem
  // como "AGENTE: bolha1\n\nbolha2". Antes só a linha com o prefixo contava, e a
  // pergunta da 2ª bolha ("você está em qual estado?") ficava invisível para a
  // guarda; o follow-up repetia a pergunta ignorada. Linha sem prefixo continua
  // a fala anterior.
  const out: string[] = [];
  let atual: string[] | null = null;
  for (const linha of recentHistory.split("\n")) {
    if (linha.startsWith("AGENTE:")) {
      if (atual) out.push(atual.join(" ").trim());
      atual = [linha.slice("AGENTE:".length).trim()];
      continue;
    }
    if (/^[A-ZÀ-Ý ()]{3,30}:/.test(linha)) {
      if (atual) out.push(atual.join(" ").trim());
      atual = null;
      continue;
    }
    if (atual && linha.trim()) atual.push(linha.trim());
  }
  if (atual) out.push(atual.join(" ").trim());
  return out.filter(Boolean);
}

/**
 * H122 (SIS-15/INS-10): o toque de follow-up re-oferecendo DIA + HORA ("segunda
 * às 7 da noite ou terça às 6 da tarde"). O roteiro proíbe ("convide sem citar
 * dia, hora nem período") e a guarda de pergunta repetida não pegava, porque a
 * oferta não tem a palavra "horário". Puro.
 */
export function toqueOfereceHorario(texto: string): string | null {
  const m = /(?<![\p{L}])(segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(-feira)?[^.!?\n]{0,25}?(?<![\p{L}])([àa]s|as)\s+\d{1,2}/iu.exec(texto || "");
  return m ? m[0] : null;
}

// ============================================================================
// H88 rodada 2 (juiz venda-evasiva, 31/08): pergunta repetida DENTRO do turno.
// A 1ª pergunta + 1 refeita são permitidas (é a regra do prompt: "refaça com
// palavras diferentes 1x"); a partir da 3ª ocorrência vira interrogatório — a
// classe exata do "pediu nome 5×" que derrubou a conta 2 vezes.
// ============================================================================

export interface TurnRepeatVerdict extends RepeatVerdict {
  /** Em quantos turnos ANTERIORES distintos o mesmo pedido já apareceu. */
  occurrences?: number;
  /** H146: o lead respondeu à oferta, e a IA ia oferecer os mesmos horários outra vez. */
  mesmaOferta?: boolean;
}

interface TurnRepeatOpts {
  lookback?: number;
  maxPriorTurnsWithAsk?: number;
  /** H146: o que o lead disse neste turno. Se ele está combinando o horário, falar de horário não é insistir. */
  lead?: string;
  /** H146: as nossas últimas falas inteiras, da mais nova para a mais velha. Sem elas, vale um turno por fala (a produção guarda um por bolha). */
  falas?: string[];
}

// ----------------------------------------------------------------------------
// H146 (20/12/2026): combinar o horário não é repetir pergunta. Com a oferta já feita duas vezes, a
// resposta ao "Só depois das 6 pm" saía como "Qual funciona melhor pra você?", sem horário nenhum, e
// quem respondia "12:00 pm, sim" lia "Sem problema! Qual fica melhor pra vocês?".
//
// Com o lead combinando, repetir é oferecer os MESMOS horários: refaz 1 vez, como sempre, porque ele
// já escolheu ou já recusou aqueles. Oferta nova é avanço. E a oferta não sai do texto: "Sem problema!"
// sozinho deixa o lead sem saída. Até virar laço: se as nossas 5 últimas falas já eram oferta, para.
// ----------------------------------------------------------------------------

/** Nas conversas reais, quem estava mesmo combinando chegou a 4 seguidas ("As 8"). */
const TETO_DE_OFERTAS = 5;

const MESES = "janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";
const DIA_OU_HORA =
  /\b(?:amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b|\b\d{1,2}\/\d{1,2}\b|\b\d{1,2}\s*(?:h(?:\d{2}|rs?|s)?|[ap]\.?m)\b|\b\d{1,2}:\d{2}\b|\bd?as\s+\d{1,2}/;
const AGENDA = /\b(?:horarios?|turno|agend\w*|remarc\w*|(?:que|qual|algum|outr[oa]|melhor)\s+(?:dia|data|periodo))\b/;
/** Só no que o LEAD escreve: na nossa boca, "hoje" e "quando" também servem para outros assuntos. */
const TEMPO_DO_LEAD = new RegExp(
  `\\b(?:hoje|manha|tarde|noite|cedo|horas?|dias?|semana|quando|marca|marcar|marcado|marcamos|marque|folga|feriado|fds|seg|qua|qui|sex|sab|dom|mes que vem|(?:depois|antes) d[aeo]|so em (?:${MESES})|tonight|tomorrow|morning|afternoon|evening|weekend|\\w+day|hoy|manana|noche|lunes|martes|miercoles|jueves|viernes)\\b`,
);
const RESPOSTA_A_OFERTA =
  /\b(?:ok|okay|sim|ss|si|claro|certo|ta bom|pode|isso|ess[ae]|primeir[oa]|segund[oa]|ultim[oa]|opcao|outr[oa]|nenhuma?|qualquer|tanto faz|escolhe|decide|perfeito|otim[oa]|fechado|combinado|confirm\w*|beleza|blz|joia|show|bora|yes|sure|trabalhando|nao (?:posso|consigo|da|vai dar))\b|[👍👌✅]|^(?:[ao] )?\d{1,2}[aª]?$|^quero$/u;
/** Adiou, recusou ou já tem reunião: aí oferecer de novo é insistir, mesmo que ele cite dia ou hora. */
const ADIA_OU_RECUSA = new RegExp(
  [
    "\\b(?:pensar|analisar|avaliar)\\b",
    "\\b(?:ver|falar|conversar|combinar|decidir) com (?:o |a )?(?:meu|minha)\\b",
    "\\bte (?:aviso|falo|chamo|ligo|retorno|respondo|procuro|digo|confirmo)\\b|\\b(?:vou|que) retornar\\b",
    "\\b(?:eu|depois|tarde) (?:vejo|penso|respondo|retorno|olho|falo)\\b",
    "\\bquando eu (?:puder|quiser|tiver|decidir|conseguir|estiver|marcar|precisar)\\b",
    "\\bnao quero(?:\\W*$| (?:mais|nada|marcar|agendar|reuniao|conversar|falar|ligacao)\\b)",
    "\\bnao (?:tenho|estou|me) (?:mais )?interess\\w*|\\bsem (?:interesse|reuniao|ligacao)\\b|\\bdesist\\w*",
    "\\bpar(?:e|em)\\b|\\bparar? de (?:me|mandar|enviar|insistir)\\b|\\bnao (?:me )?mandem?\\b|\\bme mandam? (?:mensagem|mensagens|msg)\\b",
    "\\b(?:segunda|terceira|quarta|quinta|sexta|\\d+[aª]?) vez\\b",
    "\\b(?:ja|tinhamos) (?:\\w+ ){0,2}(?:marquei|marcamos|marcad[oa]|agendei|agendamos|agendad[oa])\\b",
  ].join("|"),
);
/** Dado que não é dia nem hora: pedido desses segue com 2 vezes no máximo, mesmo citando a reunião. */
const OUTRO_DADO = /\b(?:nasc\w*|e-?mails?|idade|quantos anos|fuma\w*|remedios?|cidade|cep|endereco)\b/;
const PALAVRAS_DE_FECHO = new Set(
  "fica ficam ficaria melhor melhores prefere preferem serve servem funciona funcionam bom boa dois duas desses dessas deles delas algum alguma combina encaixa posso confirmar confirmo confirma marcar marco opcao opcoes certo".split(" "),
);

/** "Qual fica melhor?", "Algum desses serve?": sozinha, sem a oferta, não pergunta nada. */
function ehFechoDeOferta(frase: string): boolean {
  const tokens = contentTokens(frase);
  return tokens.length > 0 && tokens.every((t) => PALAVRAS_DE_FECHO.has(t));
}

/** Frase NOSSA que oferece, pergunta ou confirma horário, e nada além disso. */
function ehDeHorario(frase: string): boolean {
  const t = normalizarFala(frase);
  if (OUTRO_DADO.test(t) || [...familiesOf(contentTokens(frase))].some((f) => f !== "horario")) return false;
  return DIA_OU_HORA.test(t) || AGENDA.test(t) || ehFechoDeOferta(frase);
}

/** O lead está combinando o horário? Ou fala de tempo, ou responde curto ao horário que a gente acabou de oferecer. */
function leadCombinaHorario(lead: string, ultimaNossa: string): boolean {
  // Não são combinação: linha de formulário ("Quando gostaria de conversar?: Esta semana"), nascimento, duração do áudio.
  const t = normalizarFala(lead.replace(/^.*\?:.*$/gm, " "))
    .replace(/\(mes[^)]*\)|\(\d{1,2}:\d{2}\)|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ")
    .trim();
  if (ADIA_OU_RECUSA.test(t)) return false;
  if (DIA_OU_HORA.test(t) || AGENDA.test(t) || TEMPO_DO_LEAD.test(t)) return true;
  return RESPOSTA_A_OFERTA.test(t) && t.split(/\s+/).length <= 6 && extractAsks(ultimaNossa).some(ehDeHorario);
}

const DIA_SEM_MES = new RegExp(`\\bdia \\d{1,2}\\b(?!\\/| de (?:${MESES}))`, "g");

/** "segunda, 12/21" e "segunda-feira, 21 de dezembro" são o mesmo dia. Sem data dos dois lados, vale "segunda" ou "amanhã". */
function mesmoDia(a: MencaoDia, b: MencaoDia): boolean {
  if (a.data && b.data) return Math.min(a.data.d, a.data.m) === Math.min(b.data.d, b.data.m) && Math.max(a.data.d, a.data.m) === Math.max(b.data.d, b.data.m);
  return (a.diaSemana !== null && a.diaSemana === b.diaSemana) || (a.relativo !== null && a.relativo === b.relativo);
}

/** A frase oferece os mesmos dias e horas de alguma frase da nossa última fala? */
function mesmaOferta(frase: string, ultimaNossa: string): boolean {
  const ler = (f: string) => ({
    // "amanhã, 12/21" são duas menções do mesmo dia: fica a data
    dias: lerDias(f).filter((d, i, ds) => d.relativo === null || !ds[i + 1]?.data || ds[i + 1].inicio - d.fim > 3),
    // "dia 23", sem o mês, não vem em lerDias
    semMes: (normalizarFala(f).match(DIA_SEM_MES) ?? []).sort().join(),
    horas: new Set(lerHoras(f).map((h) => `${h.leituras[0]}:${h.min}`)),
  });
  const a = ler(frase);
  if (a.dias.length + a.horas.size === 0) return false;
  return extractAsks(ultimaNossa).some((outra) => {
    const b = ler(outra);
    const cabe = (x: MencaoDia[], y: MencaoDia[]) => x.every((d) => y.some((e) => mesmoDia(d, e)));
    return a.semMes === b.semMes && cabe(a.dias, b.dias) && cabe(b.dias, a.dias) && a.horas.size === b.horas.size && [...a.horas].every((h) => b.horas.has(h));
  });
}

/**
 * O texto candidato do TURNO repete um pedido que a IA já fez em ≥2 turnos
 * anteriores (dentro do lookback)? 3ª ocorrência = repetido. Com o lead combinando o
 * horário, vale a regra do H146, acima.
 */
export function turnRepeatVerdict(
  candidate: string,
  priorAssistantTexts: string[],
  opts: TurnRepeatOpts & { corte?: boolean } = {},
): TurnRepeatVerdict {
  const lookback = opts.lookback ?? 6;
  const maxPrior = opts.maxPriorTurnsWithAsk ?? 2;
  const prior = priorAssistantTexts.slice(-lookback);
  const candAsks = extractAsks(candidate);
  if (candAsks.length === 0 || prior.length < maxPrior) return { repeated: false };

  const falas = opts.falas?.length ? opts.falas : [...priorAssistantTexts].reverse();
  const combinando = !!opts.lead && leadCombinaHorario(opts.lead, falas[0]);
  const emLaco = falas.length >= TETO_DE_OFERTAS && falas.slice(0, TETO_DE_OFERTAS).every((f) => extractAsks(f).some(ehDeHorario));

  for (const ask of candAsks) {
    const daAgenda = combinando && ehDeHorario(ask);
    if (daAgenda && emLaco) return { repeated: true, matched: ask, occurrences: TETO_DE_OFERTAS };
    const aMesma = daAgenda && !opts.corte && mesmaOferta(ask, falas[0]);
    if (daAgenda && !aMesma) continue;
    let turnsComEsse = 0;
    let matched: string | undefined;
    let via: "familia" | "similaridade" | undefined;
    for (const turno of prior) {
      const v = isRepeatedAsk(ask, [turno]);
      // "amanhã às 2 da tarde ou às 5 da tarde" tem poucas palavras para a similaridade pegar
      if (v.repeated || (aMesma && mesmaOferta(ask, turno))) {
        turnsComEsse++;
        matched = v.matched ?? ask;
        via = v.via;
      }
    }
    if (turnsComEsse >= maxPrior) {
      return { repeated: true, matched, via, occurrences: turnsComEsse, ...(aMesma && { mesmaOferta: true }) };
    }
  }
  return { repeated: false };
}

/**
 * O recado que vai junto no turno refeito. Um só para a produção e o laboratório. O da mesma oferta não
 * diz "o lead" nem "ele": com a pessoa respondendo só "pode ser", a IA devolvia o raciocínio ("O lead
 * disse "pode ser" sem especificar...") em 4 de 20; assim, em nenhuma de 36.
 */
export function recadoDeRepeticao(v: TurnRepeatVerdict): string {
  if (v.mesmaOferta)
    return '[SISTEMA: seu rascunho repetia os mesmos horários da sua última mensagem. Se um deles já foi escolhido, siga com esse. Se foram recusados, ofereça outros da lista. Se ficou em dúvida qual é, pergunte "Qual dos dois?". Se o assunto é outro, responda sem oferecer de novo. Escreva só o que a pessoa vai ler. Mesmo formato JSON.]';
  return `[SISTEMA: você JÁ perguntou isso ${v.occurrences} vezes nesta conversa sem resposta: "${(v.matched || "").slice(0, 160)}". PROIBIDO perguntar de novo em qualquer formulação. Responda o que o lead trouxe e SIGA o fluxo sem esse dado (avance pra próxima etapa: ocupação, gancho ou a ponte pro Zoom). Mesmo formato JSON.]`;
}

/**
 * Remove das bolhas as FRASES que repetem o pedido já esgotado, preservando o
 * resto (a parte "responde o que o lead trouxe" fica; a re-pergunta cai).
 * Fallback determinístico quando a regeneração também repete.
 */
export function stripRepeatedAsks(
  bubbles: string[],
  priorAssistantTexts: string[],
  opts: TurnRepeatOpts = {},
): { messages: string[]; stripped: boolean } {
  const frases = bubbles.map((b) => b.split(/(?<=[.!?\n])\s*/u).filter((s) => s.trim()));
  const todas = frases.flat();
  const sai = todas.map((s) => turnRepeatVerdict(s, priorAssistantTexts, { ...opts, corte: true }).repeated);
  const stripped = sai.includes(true);
  // H146: saiu a oferta, sai a pergunta que fechava ela ("Qual fica melhor?" sozinha não pergunta nada).
  todas.forEach((s, i) => {
    if (sai[i - 1] && ehDeHorario(todas[i - 1]) && s.includes("?") && ehFechoDeOferta(s)) sai[i] = true;
  });
  let n = 0;
  const messages = frases.map((fs) => fs.filter(() => !sai[n++]).join(" ").trim()).filter(Boolean);
  return { messages, stripped };
}
