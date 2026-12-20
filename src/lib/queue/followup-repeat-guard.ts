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

import { perguntaDeHorario } from "@/lib/queue/escolha-curta";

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
}

export interface TurnRepeatOpts {
  lookback?: number;
  maxPriorTurnsWithAsk?: number;
  /**
   * H142: o lead está combinando o horário neste turno, e cada oferta nova responde a ele. Sem
   * isto a guarda cortava a 3ª oferta: "sexta é um bom dia" recebeu só "Qual fica melhor pra vc?".
   */
  combinandoHorario?: boolean;
}

/**
 * O texto candidato do TURNO repete um pedido que a IA já fez em ≥2 turnos
 * anteriores (dentro do lookback)? 3ª ocorrência = repetido.
 */
export function turnRepeatVerdict(
  candidate: string,
  priorAssistantTexts: string[],
  opts: TurnRepeatOpts = {},
): TurnRepeatVerdict {
  const lookback = opts.lookback ?? 6;
  const maxPrior = opts.maxPriorTurnsWithAsk ?? 2;
  const prior = priorAssistantTexts.slice(-lookback);
  const candAsks = extractAsks(candidate).filter((a) => !(opts.combinandoHorario && perguntaDeHorario(a)));
  if (candAsks.length === 0 || prior.length < maxPrior) return { repeated: false };

  for (const ask of candAsks) {
    let turnsComEsse = 0;
    let matched: string | undefined;
    let via: "familia" | "similaridade" | undefined;
    for (const turno of prior) {
      const v = isRepeatedAsk(ask, [turno]);
      if (v.repeated) {
        turnsComEsse++;
        matched = v.matched;
        via = v.via;
      }
    }
    if (turnsComEsse >= maxPrior) {
      return { repeated: true, matched, via, occurrences: turnsComEsse };
    }
  }
  return { repeated: false };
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
  let stripped = false;
  const messages = bubbles
    .map((b) => {
      const sentences = b.split(/(?<=[.!?\n])\s*/u).filter((s) => s.trim());
      const kept = sentences.filter((s) => {
        const v = turnRepeatVerdict(s, priorAssistantTexts, opts);
        if (v.repeated) {
          stripped = true;
          return false;
        }
        return true;
      });
      return kept.join(" ").trim();
    })
    .filter(Boolean);
  return { messages, stripped };
}
