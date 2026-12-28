/**
 * H155 (Alves Cury, caso Olivio, 26/12/2026): o lead pediu tempo e o follow-up espera.
 *
 * Com o carro quebrado, o lead escreveu às 13h49 "falamos assim que eu puder". A IA
 * respondeu "sem pressa" e chamou de novo às 16h41, às 18h56 e às 8h do dia seguinte.
 * O prompt do follow-up já manda ficar quieto quando o lead adia ("depois eu vejo",
 * "quando voltar eu falo"), mas em 60 dias o modelo só ficou quieto 18 vezes, contra
 * 904 toques enviados. Aqui a espera é regra, e não leitura do modelo.
 *
 * H133 já cobre o lead que diz a HORA em que fica livre ("saio às 9 da noite"). Este
 * arquivo cobre quem pede tempo sem dizer a hora, em três graus:
 *   - "volta": disse que ele mesmo retoma ("te aviso", "assim que eu puder") ou que vai
 *     pensar ou falar com alguém da casa: nenhum toque nas próximas 20 h;
 *   - "ocupado": não pode falar agora ("estou trabalhando", "estou dirigindo"): 4 h;
 *   - "data": empurrou para outra semana ou outro mês: espera chegar.
 *
 * O pedido só ADIA toque; quem cria é a `voltaUnica` (H159), e só um, para a conversa que se
 * encerrou porque o lead adiou. Puro, sem I/O. Medido nas falas reais (ver DECISIONS H155 e H159).
 */

import { ajustarParaJanela } from "@/lib/queue/janela-de-envio";

export type GrauDaEspera = "volta" | "ocupado" | "data";

export interface PedidoDeTempo {
  grau: GrauDaEspera;
  /** Quando o lead pediu. */
  em: Date;
  /** Nenhum toque antes disto. */
  ate: Date;
  /** O pedaço lido, sem acento, para o registro. */
  trecho: string;
  /** O que ele escreveu, para o texto do toque da volta. */
  fala: string;
  /** "Me liga mais tarde": é a gente que chama, e na hora que ele disse. */
  nosChamamos?: boolean;
}

export interface FalaDoLead {
  texto: string;
  em: string;
}

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
/** 20 h, e não 24: cabe na janela de 24 h do Instagram e do WhatsApp oficial. */
export const ESPERA_VOLTA_MS = 20 * HORA_MS;
export const ESPERA_OCUPADO_MS = 4 * HORA_MS;
/** "Janeiro é melhor", dito em novembro, ainda merece o toque em janeiro; "ano que vem", dito em junho, não. */
export const ESPERA_MAXIMA_MS = 60 * DIA_MS;
/** H159: "vou analisar e te aviso", com a conversa encerrada, dá três dias antes da volta. */
export const VOLTA_SEM_DATA_MS = 3 * DIA_MS;
/** Falas a menos disto uma da outra são o mesmo fôlego ("perdi um pneu", "obrigado"). */
const MESMO_FOLEGO_MS = 10 * 60_000;

function limpar(s: string): string {
  return s
    .replace(/\[[^\]]*transcrito\]/gi, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9?!.,:/ \n]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const QUANDO = "(?:quando|qdo|qnd|qndo)";
/** O lead pedindo para NÓS fazermos ("quando puder me liga") não é pedido de tempo. */
const NOS_FAZEMOS = "(?!.{0,30}\\bme (?:lig|mand|respond|envi|cham|avis|fal|pass|retorn|diz|explic))(?!,? ?(?:obrigad|por favor|pfv|pls))";
/** "quando chegar o green card" fala de outra coisa, não de quando ele volta a falar. */
const NAO_COISA = "(?! (?:a|o|as|os|um|uma|meu|minha|esse|essa) (?!tempo|tempinho|pouco|minut))";
const PODER = "puder|poder|der|conseguir|resolver|chegar|sair|terminar|voltar|retornar|acabar|desocupar";
const PROMETE =
  "(?:aviso|avisarei|chamo|chamarei|falo|falarei|ligo|ligarei|respondo|responderei|retorno|retornarei|procuro|procurarei|escrevo|escreverei|confirmo|confirmarei|deixo|(?:dou|darei) (?:um |uma )?(?:retorno|resposta|posicao))";
const DEPOIS = "(?:depois|mais tarde|mas tarde|outra hora|outro dia|outro momento|em breve|amanha|a tarde|a noite|anoite)";

/** Ele disse que retoma, ou que vai pensar ou falar com alguém da casa. */
const VOLTA: readonly RegExp[] = [
  new RegExp(`\\bassim q(?:ue)? (?:eu |a gente |nos )?(?:${PODER}|possivel|chega|estiver|parar?|tranquilizar|normalizar|melhorar|decidir|liberar|tiver?|souber)\\b${NAO_COISA}${NOS_FAZEMOS}`),
  new RegExp(`\\b${QUANDO} (?:eu |a gente |nos )?(?:${PODER}|estiver (?:livre|com tempo|em casa|disponivel)|tiver (?:um )?(?:tempo|tempinho))\\b${NAO_COISA}${NOS_FAZEMOS}`),
  // "te aviso", "lhe retorno", "te dou um retorno", "te deixo saber"
  new RegExp(`\\b(?:te|lhe|vos) ${PROMETE}\\b(?! (?:a verdade|uma coisa|que|o que))`),
  /\bdeixo (?:voce|vc|vcs|voces) saber\b/,
  // "te mando" sozinho é entrega imediata ("te mando os dados"); com "depois" é espera
  /\b(?:depois|mais tarde|amanha) (?:eu )?(?:te |lhe )?(?:mando|envio)\b|\b(?:mando|envio) (?:\w+ ){0,3}(?:depois|mais tarde|amanha)\b/,
  /\bvou (?:te|lhe) (?:avisar|chamar|ligar|procurar|retornar|dar (?:um |uma )?(?:retorno|resposta|posicao))\b(?! agora)/,
  /\bvou (?:te |lhe )?(?:passar|mandar|enviar|responder) (?:depois|mais tarde|amanha)\b/,
  /\b(?:entro|entrarei|volto a entrar) (?:novamente )?em contato\b/,
  /\bvolto a (?:falar|te|lhe|entrar)\b/,
  /\be (?:ja )?aviso\b/,
  new RegExp(`\\b${DEPOIS} (?:eu )?(?:te |lhe )?(?:falo|falamos|converso|conversamos|vejo|respondo|marco|marcamos|remarco|remarcamos|combino|combinamos|olho|confirmo|chamo|ligo|retorno|aviso|vou (?:ver|olhar|pensar|dar uma|ligar|falar|chamar))\\b`),
  new RegExp(`\\b${DEPOIS} (?:a gente|nos) (?:se )?(?:fala|conversa|ve|marca|combina)\\b`),
  new RegExp(`(?<!\\b(?:seu|um|o|pelo|de|sem) )\\b(?:falo|falamos|converso|conversamos|vejo|respondo|marco|marcamos|combinamos|olho|chamo|ligo|retorno|aviso) (?:com (?:voce|vc|vcs|voces) )?${DEPOIS}\\b`),
  /\b(?:deixar?|deichar?|falar|conversar|retornar|responder)(?: isso)? (?:p |pra |para )?(?:depois|mais tarde|outro dia|outra hora|mais (?:pra|para) (?:a )?frente)\b(?! (?:d[aeo]s? |a[so]? )?\d)/,
  /\bvou (?:pensar|analisar|avaliar|dar uma (?:olhada|lida|analisada|pensada))\b/,
  /\b(?:vou|irei|preciso|tenho que|tenho q|deixa eu|deixe eu) (?:ver|falar|conversar|decidir|combinar)(?: isso)? com (?:(?:o|a) )?(?:meu|minha|ele|ela|eles)\b/,
  /\bdeixa (?:eu )?(?:pensar|ver (?:a |o |na |no )?(?:minha|meu|agenda|semana|schedule))\b/,
  /\bvou (?:ver|verificar|checar|olhar) (?:a |o |na |no )?(?:minha |meu )?(?:agenda|semana|schedule|horarios?)\b/,
  /\b(?:to|tou|estou|estamos|ando) (?:\w+ ){0,2}?(?:viajando|em viagem|em viajem|de ferias|hospitalizad[oa]|no hospital|internad[oa])\b/,
  /\b(?:esses|estes|nesses|nestes) dias (?:eu )?(?:nao|n) (?:estarei|vou estar|estou) disponive(?:l|is)\b/,
];

/** Dias corridos: pede tempo, a não ser que ofereça outro jeito de seguir ("poderia ser por áudio?"). */
const CORRIDO: readonly RegExp[] = [
  /\b(?:essa|esta|nessa|nesta) semana (?:eu )?(?:esta|ta|to|estou) (?:\w+ )?(?:corrid[oa]|puxad[oa]|enrolad[oa]|cheia)\b/,
  /\b(?:corrid[oa]|puxad[oa]) (?:essa|esta|nessa|nesta) semana\b/,
  /\b(?:esses|estes|nesses|nestes) dias\b[^?\n]{0,25}\b(?:corrid[oa]s?|puxad[oa]s?|ocupad[oa]|cheios)\b|\b(?:corrid[oa]|ocupad[oa]) (?:por |n)?esses dias\b/,
];

/** Só as palavras que cabem entre "estou" e "trabalhando"; "estou SEM trabalho" é outra conversa. */
const MIOLO = "(?:(?:muito|super|bem|meio|no|na|em|a|de|aqui|la|ainda|agora|mesmo|todo|indo|chegando) ){0,3}";
const OCUPADO: readonly RegExp[] = [
  new RegExp(`(?<!\\bnao )\\b(?:to|tou|estou|esto|ando) ${MIOLO}(?:trabalhando|trabalhar|trabalho|servico|dirigindo|ocupad[oa]|corrid[oa]|busy|reuniao|aula|medico|transito|correria|enrolad[oa])\\b`),
  /\b(?:hoje|hj) (?:ta|esta|to|estou) (?:\w+ )?(?:corrid[oa]|puxad[oa]|enrolad[oa])\b/,
  /\bagora (?:eu )?nao tenho tempo\b/,
  /\bi ?m (?:at work|working|driving|busy)\b/,
  /\b(?:nao|n) (?:posso|consigo|vou poder|vou conseguir|da para|da pra) (?:te |lhe )?(?:falar|atender|conversar)\b/,
  /\b(?:agora|no momento) (?:eu )?(?:nao|n) (?:posso|consigo|da)(?: (?:falar|atender|conversar|responder|ver|olhar)\b|[.,!\n]|$| desculp)/,
];

const FESTAS = "(?:festas?|natal|ano novo|virada|feriados?|recesso|fim d[eo] ano)";
const PROXIMO =
  `(?:semana q(?:ue)?\\.? ?vem|proxima semana|mes q(?:ue)? vem|proximo mes|ano q(?:ue)? vem|proximo ano|(?:depois d[eo] (?:dia )?\\d{1,2} de )?janeiro|depois d[aeo]s? ${FESTAS}|depois que (?:terminar|terminarem|acabar|acabarem|passar|passarem) (?:o |a |os |as )?${FESTAS})`;
/** "Quero falar do seguro que vence em janeiro": a data é de outra coisa, e não da conversa. */
const DE_OUTRA_COISA = "\\b(?:venc|renov|comec|nasc|anivers|complet|fiz|fac|mud|cheg|viaj|seguro|apolice|plano|parcela|caso)";
const ATE_LA = `(?:(?!${DE_OUTRA_COISA})[^?.!\\n]){0,45}`;
/** Ele empurrou a conversa. "Pode ser semana que vem?" é marcar horário, e não entra (o "?" separa). */
const DATA: readonly RegExp[] = [
  new RegExp(`\\b(?:deixar?|deixamos|deichar?|ficar?|adiar?|remarcar)\\b${ATE_LA}\\b${PROXIMO}\\b`),
  new RegExp(`\\b(?:falo|falou|falamos|falar|conversar|conversamos|conversarmos|converso|chamo|ligo|retorno|procuro|marcamos|marco|aviso|vejo|combinamos|contato|melhor|me chama|me liga|so (?:vou|posso|consigo|da)|(?:para|pra|p) mim)\\b${ATE_LA}\\b${PROXIMO}\\b(?![^\\n]{0,40}\\?)`),
  new RegExp(`(?<!${DE_OUTRA_COISA}\\w*[^?.!\\n]{0,20})\\b${PROXIMO}\\b,? (?:eu |a gente |nos )?(?:te |se )?(?:falo|falamos|fala|conversamos|conversa|chamo|ligo|retorno|entro|marcamos|vejo|aviso|vamos|(?:e|seria|fica) melhor|eu volto)\\b(?![^\\n]{0,40}\\?)`),
];
/** "Amanhã você me chama": espera o dia que ele escolheu. */
const ME_CHAMA = /\b(?:amanha|depois|mais tarde) (?:(?:voce|vc|ce) )?me (?:chama|liga|procura|manda)\b|\bme (?:chama|chame|chamar|liga|ligue|ligar|procura|procure|procurar) (?:amanha|depois|mais tarde|outra hora|outro dia)\b(?! (?:d[aeo]s? |a[so]? )?\d)|\b(?:liga|ligue|chama|chame) (?:depois|mais tarde|outra hora|outro dia)\b(?! (?:d[aeo]s? |a[so]? )?\d)/;

/** "Se eu souber de alguém te aviso", "qualquer coisa te chamo": é despedida, não pedido de tempo. */
const DESPEDIDA =
  /\b(?:se|caso) (?:(?:eu|por acaso|por um acaso|acaso|algum|alguma|algo|houver|vier) ){0,3}(?:souber|saiba|conhecer|precisar|mudar|surgir|aparecer|decidir|houver|vier|der errado|nao voltar|(?:tiver|ficar com) (?:alguma |algum |uma |mais )?(?:duvida|pergunta|problema))\b|\b(?:qualquer|qq|qlq) (?:coisa|duvida)\b/;
/** "Já te ligo", "daqui a pouco te falo", "logo te falo": é para já, não para amanhã. */
const JA = /\b(?:ja ja|jaja|ja (?:te|lhe)|daqui a pouco|agora mesmo|logo (?:te|lhe)|em (?:5|10|15) ?min)/;
/** Respondendo à oferta de horário ("nesse horário estou trabalhando"): a conversa segue. */
const FALA_DE_HORARIO =
  /\b(?:horarios?|orarios?|essa hora|nessa hora|amanha|semana|segunda|terca|quarta|quinta|sexta|sabado|domingo|depois d[ao]s? \d|as \d|\d ?(?:am|pm|h|hs|hrs|horas)|a partir)\b/;
/** Não atende, mas escreve: não está ocupado para esta conversa. */
const POR_ESCRITO = /\?|\bpor (?:texto|mensagem|msg|aqui|audio|escrito)\b|\bresponder mensage|\bmandar? (?:um )?(?:audio|mensagem|msg)\b/;
/** Mensagem automática de empresa. */
const AUTOMATICA = /\b(?:agradecemos (?:sua|o seu) (?:mensagem|contato)|entraremos em contato|retornaremos|nao estamos disponiveis|horario de atendimento|obrigad[oa] por entrar em contato com|em alguns (?:minutos|instantes)|no momento nao est(?:ou|amos) disponive(?:l|is)\W+mas respond\w*|assim que possivel\W+respond\w+ a sua mensagem)\b/;
/** Recusa: não é com este arquivo (o modelo e o status da conversa cuidam). */
const RECUSA = /\b(?:nao (?:tenho|temos) interesse|sem interesse|para de mandar|pare de|parar de me|nao quero|(?:quero|pode|vou) cancela\w*)\b/;

/** Áudio longo transcrito fala de muita coisa: "estou dirigindo" no meio dele não é o recado. */
const CURTO = 140;

interface Parede { y: number; m: number; d: number; semana: number; offset: number; tz: string }

function paredeDe(em: Date, tz: string): Parede {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(em);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value || 0);
  const [y, m, d] = [g("year"), g("month"), g("day")];
  const offset = Date.UTC(y, m - 1, d, g("hour") % 24, g("minute")) - (em.getTime() - (em.getTime() % 60_000));
  return { y, m, d, semana: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), offset, tz };
}

/** 9h do dia pedido no relógio do lead; fim de semana vai para a segunda quando `util`. */
function novaDaManha(p: Parede, y: number, m: number, d: number, util: boolean): Date {
  let alvo = Date.UTC(y, m - 1, d, 9);
  const dia = new Date(alvo).getUTCDay();
  if (util && (dia === 6 || dia === 0)) alvo += (dia === 6 ? 2 : 1) * DIA_MS;
  // o fuso do dia pedido, e não o de hoje: o horário de verão pode mudar no meio
  return new Date(alvo - paredeDe(new Date(alvo - p.offset), p.tz).offset);
}

/** "semana que vem" = segunda; "mês que vem" = dia 1º; ano novo, festas e janeiro = começo do ano. */
function dataDoPedido(trecho: string, em: Date, tz: string): Date {
  const p = paredeDe(em, tz);
  const dia = /depois d[eo] (?:dia )?(\d{1,2}) de janeiro/.exec(trecho);
  const ano = p.m === 1 ? p.y : p.y + 1;
  if (dia) return novaDaManha(p, ano, 1, Number(dia[1]) + 1, true);
  if (/depois[^?]{0,20} natal/.test(trecho) && p.m === 12 && p.d <= 25) return novaDaManha(p, p.y, 12, 26, true);
  if (/janeiro|ano q(?:ue)? vem|proximo ano|ano novo|virada|fim d[eo] ano|festas?|natal|feriado|recesso/.test(trecho)) {
    // dito já em janeiro: uma semana
    return p.m === 1 ? novaDaManha(p, p.y, 1, p.d + 7, true) : novaDaManha(p, ano, 1, 2, true);
  }
  if (/mes q(?:ue)? vem|proximo mes/.test(trecho)) return novaDaManha(p, p.y, p.m + 1, 1, true);
  return novaDaManha(p, p.y, p.m, p.d + (p.semana === 0 ? 1 : 8 - p.semana), true);
}

const DIAS = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
const DIA_CITADO = new RegExp(`(?<!\\b(?:bom|boa|feliz|otim[oa]|abencoad[oa]|tod[oa]s?) )\\b(${DIAS.join("|")})\\b`, "g");

/** "Segunda te dou uma resposta", "te ligo amanhã": espera passar o dia que ele prometeu ("bom domingo" não é dia). */
function diaPrometido(trecho: string, em: Date, tz: string): Date | null {
  const p = paredeDe(em, tz);
  if (/\bamanha\b/.test(trecho)) return novaDaManha(p, p.y, p.m, p.d + 2, false);
  const citados = [...trecho.matchAll(DIA_CITADO)];
  if (citados.length === 0) return null;
  // o último é o da volta: "viajo na segunda e retorno no sábado"
  const dito = DIAS.indexOf(citados[citados.length - 1][1]);
  const falta = ((dito - p.semana + 6) % 7) + 1; // 1 a 7 dias
  return novaDaManha(p, p.y, p.m, p.d + falta + 1, false);
}

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** "Chego só depois do dia 15 de novembro", "volto dia 5". Exige "dia" ou o mês: "volto às 5" não é data. */
const QUE_DIA = new RegExp(
  `\\b(depois|apos|a partir|so|volto|retorno|chego)\\b[^?.!\\n\\d]{0,15}\\b(?:dia (\\d{1,2})(?: de (${MESES.join("|")}))?|(\\d{1,2}) de (${MESES.join("|")}))\\b`,
);

/** H159: a manhã seguinte ao dia que ele marcou (segunda, se cair no fim de semana). */
function diaMarcado(limpo: string, em: Date, tz: string): Date | null {
  const m = QUE_DIA.exec(limpo);
  const dia = Number(m?.[2] || m?.[4]);
  if (!m || !(dia >= 1 && dia <= 31)) return null;
  const p = paredeDe(em, tz);
  const nomeDoMes = m[3] || m[5];
  const mes = nomeDoMes ? MESES.indexOf(nomeDoMes) + 1 : p.m;
  const passou = mes < p.m || (mes === p.m && dia <= p.d);
  const espera = m[1] === "a partir" ? dia : dia + 1;
  // sem o mês é o próximo dia 15; com o mês, o próximo novembro
  return nomeDoMes ? novaDaManha(p, p.y + (passou ? 1 : 0), mes, espera, true) : novaDaManha(p, p.y, mes + (passou ? 1 : 0), espera, true);
}

/** Uma fala do lead pede tempo? Devolve até quando esperar, ou null. */
export function lerPedidoDeTempo(texto: string | null | undefined, em: Date, tz: string): PedidoDeTempo | null {
  if (!texto || texto.length > 1200) return null;
  const limpo = limpar(texto);
  if (!limpo || AUTOMATICA.test(limpo) || RECUSA.test(limpo) || DESPEDIDA.test(limpo)) return null;
  const achar = (lista: readonly RegExp[]): { achado: string; trecho: string } | null => {
    for (const re of lista) {
      const m = re.exec(limpo);
      if (m) return { achado: m[0], trecho: limpo.slice(Math.max(0, m.index - 20), m.index + m[0].length + 40).replace(/\s+/g, " ").trim().slice(0, 120) };
    }
    return null;
  };
  const mais = (ms: number) => new Date(em.getTime() + ms);
  const fala = texto.replace(/\[[^\]]*transcrito\]/gi, " ").replace(/\s+/g, " ").trim().slice(0, 200);

  const data = achar(DATA);
  if (data) return { grau: "data", em, ate: dataDoPedido(data.achado, em, tz), trecho: data.trecho, fala };

  const chama = achar([ME_CHAMA]);
  if (chama) {
    const p = paredeDe(em, tz);
    const ate = /amanha/.test(chama.achado) ? novaDaManha(p, p.y, p.m, p.d + 1, false) : mais(ESPERA_OCUPADO_MS);
    return { grau: "ocupado", em, ate, trecho: chama.trecho, fala, nosChamamos: true };
  }

  const volta = achar(VOLTA) ?? (POR_ESCRITO.test(limpo) ? null : achar(CORRIDO));
  if (volta) {
    if (JA.test(volta.trecho)) return { grau: "ocupado", em, ate: mais(ESPERA_OCUPADO_MS), trecho: volta.trecho, fala };
    const prometido = diaMarcado(limpo, em, tz) ?? diaPrometido(volta.trecho, em, tz);
    if (prometido) return { grau: "data", em, ate: prometido, trecho: volta.trecho, fala };
    return { grau: "volta", em, ate: mais(ESPERA_VOLTA_MS), trecho: volta.trecho, fala };
  }
  if (limpo.length > CURTO || FALA_DE_HORARIO.test(limpo) || POR_ESCRITO.test(limpo)) return null;
  const ocupado = achar(OCUPADO);
  return ocupado ? { grau: "ocupado", em, ate: mais(ESPERA_OCUPADO_MS), trecho: ocupado.trecho, fala } : null;
}

/** O que se diz só por educação. O que sobrar depois de tirar isto é assunto. */
const CORTESIA =
  /\b(?:obrigad[oa]s?|obgd?|brigad[oa]|grat[oa]|valeu|vlw|thanks?|thank you|desculp[ae]|(?:bo[ma]|otim[oa]|feliz|abencoad[oa]) (?:dia|tarde|noite|(?:fim |final )?(?:de )?semana|domingo|sabado|natal|ano(?: novo)?|feriado|descanso|trabalho)|boas festas|happy (?:thanksgiving|new year|holidays)|merry christmas|to you too|pel[oa] (?:compreensao|atencao|paciencia|retorno|mensagem|contato|ajuda)|por (?:entender|explicar|tudo)|deus (?:te |lhe )?abencoe|amem|igualmente|ok(?:ay)?|blz|beleza|certo|certeza|combinado|perfeito|show|otimo|maravilha|entendi|tudo|esta|ta|bem|bom|media|figurinha|foto|imagem)\b/g;
const RECHEIO = /\b(?:e|de|muit[oa]|mt[oa]?|pra|para|viu|entao|tambem|tbe?m?|vcs?|voces?|sua?|seu|familia|todos|querid[oa]|amig[oa]|amor)\b/g;
/** "Obrigado", "ok, bom domingo", "pra você também", emoji, foto: não reabre a conversa. */
const soCortesia = (limpo: string) => !limpo.includes("?") && limpo.length <= 120 && !/[a-z0-9]/.test(limpo.replace(CORTESIA, " ").replace(RECHEIO, " "));

/** No mesmo fôlego, o que desfaz o pedido: ele fez uma pergunta ou disse que já pode. */
const DESFAZ = /\?|\b(?:agora (?:sim|posso|consigo)|ja (?:posso|cheguei|sai|estou (?:livre|em casa))|pode (?:ligar|marcar|falar|me ligar)|cheguei|voltei|pronto)\b/;
/** Quem só disse que está ocupado, mas escreve ou já mandou os dados, segue na conversa. */
const SEGUE_ESCREVENDO = /\b\d{1,2}[/.](?:\d{1,2}|[a-z]{3,9})[/.]\d{2,4}\b|\b(?:posso escrever|pode (?:me )?(?:mandar|enviar|escrever)|podemos falar)\b/;

/**
 * O último pedido de tempo que o lead não desfez, lendo o que ele escreveu em ordem. O
 * pedido cai quando ele volta à conversa: qualquer fala depois de 10 min que não seja só
 * cortesia, ou, no mesmo fôlego, uma pergunta ou um "agora posso". Sem isso, o "obrigado
 * pela compreensão" de 50 min depois apagava o pedido (era o caso do Olivio). Vale mesmo
 * com o prazo vencido (`ate` no passado): é o que diz que o toque é o da volta.
 */
export function ultimoPedidoDeTempo(falas: readonly FalaDoLead[], agora: Date, tz: string): PedidoDeTempo | null {
  const emOrdem = falas
    .map((f) => ({ texto: f.texto || "", em: new Date(f.em) }))
    .filter((f) => !isNaN(f.em.getTime()) && f.em.getTime() <= agora.getTime())
    .sort((a, b) => a.em.getTime() - b.em.getTime());
  let vigente = null as PedidoDeTempo | null;
  let anterior = 0;
  for (const f of emOrdem) {
    const novo = lerPedidoDeTempo(f.texto, f.em, tz);
    if (novo) {
      // "estou trabalhando" logo depois de "te aviso à noite" não encurta a espera maior
      vigente = vigente && f.em.getTime() - anterior <= MESMO_FOLEGO_MS && vigente.ate > novo.ate ? vigente : novo;
    } else if (vigente) {
      const limpo = limpar(f.texto);
      const mesmoFolego = f.em.getTime() - anterior <= MESMO_FOLEGO_MS;
      const voltou = mesmoFolego ? DESFAZ.test(limpo) || (vigente.grau === "ocupado" && SEGUE_ESCREVENDO.test(limpo)) : !soCortesia(limpo);
      // "deixo para quando chegar em casa" e, na mensagem seguinte, "chego só depois do dia 15"
      const marcado = !voltou && mesmoFolego ? diaMarcado(limpo, f.em, tz) : null;
      if (voltou) vigente = null;
      else if (marcado && marcado > vigente.ate) vigente = { ...vigente, grau: "data", ate: marcado };
    }
    anterior = f.em.getTime();
  }
  return vigente;
}

/** Quanto depois da espera o próximo toque ainda serve no lugar deste. */
const FOLGA_MS: Record<GrauDaEspera, number> = { volta: DIA_MS, data: DIA_MS, ocupado: HORA_MS };

/**
 * O que fazer com o toque que venceu dentro da espera. Se a sequência tem outro toque que
 * serve no lugar, este some (senão a espera vira dois toques colados depois dela); se é o
 * último, ou o próximo está longe, ele é remarcado para o fim da espera.
 */
export function destinoDoToque(pedido: PedidoDeTempo, agora: Date, proximoToque: Date | null): { acao: "enviar" } | { acao: "pular" } | { acao: "adiar"; para: Date } {
  if (pedido.ate <= agora) return { acao: "enviar" };
  if (proximoToque && proximoToque.getTime() <= pedido.ate.getTime() + FOLGA_MS[pedido.grau]) return { acao: "pular" };
  if (pedido.ate.getTime() - pedido.em.getTime() > ESPERA_MAXIMA_MS) return { acao: "pular" };
  return { acao: "adiar", para: pedido.ate };
}

/**
 * H159: número do toque que sai sozinho, fora da sequência. É a marca que separa a volta dos
 * toques antigos, que a conversa encerrada continua cancelando.
 */
export const TOQUE_DA_VOLTA = 0;

/** Encerrou com educação ou perdeu a paciência: perto de um pedido de tempo, vale mais que ele. */
const NAO_VOLTAR = new RegExp(
  [
    "\\bnao precis(?:o|a|amos)\\b(?! (?:ser|se)\\b)",
    "\\bnao,? por (?:agora|enquanto|hora|ora)\\b",
    "\\b(?:por (?:agora|enquanto|hora|ora)|no momento|agora),? nao,?(?: (?:muito )?(?:obrig|obg|brig|vlw|valeu|quero|tenho interesse)| ?[.!]| *$)",
    "\\b(?:desisti|esquece|numero errado|ja (?:fechei|contratei|resolvi))\\b",
    "\\bdeixa (?:(?:pra|para) la|quieto)\\b|\\bta de boa\\b",
    "\\b(?:te|lhe) pedi\\b|\\bja (?:(?:te|lhe) (?:disse|falei|avisei|expliquei)|(?:disse|avisei) que)\\b|\\bnao insist",
    "\\bmuito caro\\b|\\bsem condic|\\bnao (?:posso|consigo|tenho como) pagar\\b",
  ].join("|"),
  "m",
);
/** "Não não", "não, obrigada": a linha inteira é a recusa. */
const SO_NAO = /^(?:nao[ ,.!]*)+(?:(?:muito )?(?:obrig|obg|brig|vlw|valeu).*)?$/;
/** Ele volta ainda hoje: a manhã seguinte já serve. */
const LOGO = /\b(?:hoje|hj|mais tarde|mas tarde|(?:a|de) (?:tarde|noite)|anoite|logo mais|daqui a pouco)\b/;
/** Pediu tempo, a gente chamou, e em menos disto ele pediu de novo: não se insiste. */
const INSISTENCIA_MS = 7 * DIA_MS;

/** Recusou ou perdeu a paciência perto do pedido, ou depois dele? Então ninguém volta a chamar. */
export function recusouJuntoDoPedido(falas: readonly FalaDoLead[], pedido: PedidoDeTempo): boolean {
  return falas.some((f) => {
    const depois = new Date(f.em).getTime() - pedido.em.getTime();
    if (!(depois >= -MESMO_FOLEGO_MS)) return false;
    const limpo = limpar(f.texto || "");
    // um "não" antes do pedido é resposta a uma pergunta nossa ("você fuma?"); depois dele, é recusa
    return RECUSA.test(limpo) || DESPEDIDA.test(limpo) || NAO_VOLTAR.test(limpo) || (depois > 0 && SO_NAO.test(limpo));
  });
}

export type VoltaUnica =
  | { para: Date; pedido: PedidoDeTempo }
  | { para: null; motivo: "sem_pedido" | "recusa" | "ja_voltou" | "insistencia" | "fora_do_prazo" | "janela_do_canal" };

/**
 * H159 (Márcia, 26/12/2026): "eu procuro conversar mais tarde, no momento estou ocupado"
 * encerrou a conversa como "adiou" e a IA nunca mais chamou. Quando dá para chamar UMA vez,
 * e quando: na data que ele disse, ou na hora em que pediu que a gente chamasse; na manhã
 * seguinte, se está ocupado ou volta ainda hoje; em três dias, se vai pensar. `toques` são os
 * follow-ups que já saíram; `janelaDe24h`, o canal que só aceita mensagem nossa até 24 h depois
 * da última dele.
 */
export function voltaUnica(
  falas: readonly FalaDoLead[],
  agora: Date,
  tz: string,
  opts: { toques?: readonly Date[]; janelaDe24h?: boolean } = {},
): VoltaUnica {
  const pedido = ultimoPedidoDeTempo(falas, agora, tz);
  if (!pedido) return { para: null, motivo: "sem_pedido" };
  const pediu = pedido.em.getTime();
  const lidas = falas.map((f) => ({ texto: f.texto, em: new Date(f.em), t: new Date(f.em).getTime() })).filter((f) => f.t <= agora.getTime());
  if (recusouJuntoDoPedido(falas, pedido)) return { para: null, motivo: "recusa" };

  const toques = (opts.toques ?? []).map((d) => d.getTime());
  if (toques.some((t) => t > pediu)) return { para: null, motivo: "ja_voltou" };
  const insistimos = toques.some(
    (t) => t < pediu && pediu - t <= INSISTENCIA_MS && lidas.some((f) => f.t < t && t - f.t <= ESPERA_MAXIMA_MS && lerPedidoDeTempo(f.texto, f.em, tz)),
  );
  if (insistimos) return { para: null, motivo: "insistencia" };

  const cedo = pedido.grau === "ocupado" || opts.janelaDe24h || LOGO.test(pedido.trecho);
  const naHoraDele = pedido.grau === "data" || pedido.nosChamamos;
  const alvo = naHoraDele ? pedido.ate.getTime() : pediu + (cedo ? ESPERA_VOLTA_MS : VOLTA_SEM_DATA_MS);
  if (alvo <= agora.getTime() || alvo - pediu > ESPERA_MAXIMA_MS) return { para: null, motivo: "fora_do_prazo" };
  const para = ajustarParaJanela(new Date(alvo), tz);
  const ultima = Math.max(...lidas.map((f) => f.t));
  if (opts.janelaDe24h && para.getTime() - ultima >= DIA_MS) return { para: null, motivo: "janela_do_canal" };
  return { para, pedido };
}
