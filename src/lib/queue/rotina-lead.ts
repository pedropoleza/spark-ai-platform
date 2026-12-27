/**
 * O que o lead pode SEMPRE, e não só nesta semana (H152, Alves Cury, 24/12/2026).
 *
 * O lead disse "trabalho de segunda a sábado, só posso depois das sete da noite" e "só domingo
 * que eu tô livre, é o único dia". A leitura de ausência (H128) entendeu "fora até sábado", e a
 * partir dali qualquer dia servia: a IA respondeu "domingo fica ótimo" e marcou segunda às 10 da
 * manhã. A agenda não tinha domingo nem noite, então nenhum horário dela servia para ele.
 *
 * Aqui a rotina vira os dias (e a hora) em que ele pode, em todas as semanas. O que não cabe sai
 * da lista antes de o modelo ver, e sem nada na lista a IA diz isso e pergunta, em vez de marcar.
 *
 * Só lê rotina dita com todas as letras ("único dia", "só domingo estou livre", "trabalho de
 * segunda a sábado, só domingo", "só consigo depois das 7 da noite"). "Só na quinta" é escolha de
 * dia e continua com o H128. Na dúvida não lê, e quando ele abre exceção ("segunda eu consigo",
 * "qualquer horário", "pode ser às 3?") ela cai.
 *
 * Puro e testável: sem I/O.
 */

import { normalizarFala } from "@/lib/queue/escolha-de-horario";
import { fusoNaFalaDoLead, horaFalada, mesmoFuso } from "@/lib/queue/lead-timezone";
import { separarTextoDoLead } from "@/lib/queue/remarcacao-pos-handoff";
import { lerHoras } from "@/lib/queue/slot-offer-guard";

export interface RotinaDoLead {
  /** Dias da semana em que ele pode (0 = domingo). Vazio = ele só disse a hora, que vale para todos. */
  dias: number[];
  /** Nesses dias, só a partir desta hora ("no sábado depois das 2"). null = o dia todo. */
  desde: number | null;
  /** Nos outros dias, só a partir desta hora (minutos do dia, no relógio dele). null = não pode. */
  depoisDe: number | null;
  trecho: string;
  ditaEm: string;
}

const NOMES = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
const COM_ACENTO = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const DIA = `(?:${NOMES.join("|")})s?(?:[\\s-]*feiras?)?`;
const LISTA = `${DIA}(?:\\s*(?:,|e|ou)\\s*(?:(?:a|o|no|na|nos|nas|aos)\\s+)?${DIA})*`;
const RE_DIA = new RegExp(`\\b(${NOMES.join("|")})s?\\b`, "g");
const SO = "\\b(?:so|somente|apenas)\\b(?!\\s+nao\\b)";
const LIVRE = "\\b(?:livres?|de folga|folga|folgo|disponive\\w+|em casa)\\b";

const TRABALHA_DE_A = new RegExp(`\\btrabalh\\w*\\s+(?:de\\s+|da\\s+)?${DIA}\\s+(?:a|ate|ao)\\s+${DIA}`, "g");
const UNICO_DIA = /\bunic[oa]s?\s+dias?\b/;
const SO_DIA_LIVRE = new RegExp(`${SO}[^.!?\\n]{0,30}?\\b(${LISTA})[^.!?\\n]{0,30}?${LIVRE}`);
const SO_LIVRE_DIA = new RegExp(`${SO}[^.!?\\n]{0,25}?${LIVRE}[^.!?\\n]{0,15}?\\b(${LISTA})`);
const SO_DIA = new RegExp(`${SO}[^.!?\\n]{0,25}?\\b(${LISTA})`);
/** "no sábado depois das 2": a hora é do dia dele, e não dos outros dias. */
const HORA_DO_DIA = new RegExp(`\\b${DIA}\\s*,?\\s*(?:mas\\s+)?(?:${SO}\\s+)?(?:depois|apos|a partir)\\b`);
/** Desta semana, do passado, de outra pessoa ou de um dia certo: não é a rotina dele. */
const NAO_E_ROTINA =
  /\b(?:era|eram|foi|foram|estava|tive|tinha|estarei|estaremos|terei|vou ter|vou estar|vai ser|sera|seria|(?:ess[ae]|est[ae]|ness[ae]|nest[ae]|proxim[ao]|outra) semana|semana que vem|proxim[ao]|hoje|amanha|ele|ela|eles|elas|dele|dela)\b|\d\/\d|\bdia \d/;

const PALAVRAS: Record<string, number> = { uma: 1, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11 };
/** "depois das sete da noite", "após as 20:00hrs", "depois 7 pm". Sem artigo e sem marcador ("depois de 10 anos") não é hora. */
const RE_DEPOIS_DA_HORA = new RegExp(
  `\\b(?:depois|apos|a partir)\\s+(d?as?\\s+|de\\s+)?(\\d{1,2}|${Object.keys(PALAVRAS).join("|")})(?!\\d)(?::(\\d{2}))?\\s*(?:h(?:oras?|rs?|s)?\\b)?\\s*(am|pm|a\\.m|p\\.m|da manha|da tarde|da noite)?(?!\\s*(?:dias?|anos?|mes|meses|semanas?|minutos?|de \\w+eiro|\\/))`,
);

const SO_NA_FRASE = new RegExp(`${SO}|\\b(?:sempre|todos os dias|geralmente|trabalh\\w*)\\b`);

/** A hora a partir da qual ele pode, em minutos do dia. "Depois das 7 não dá" é o contrário e volta null. */
export function horaMinimaDita(texto: string | null | undefined): number | null {
  const t = normalizarFala(separarTextoDoLead(texto || "").proprio);
  for (const f of t.split(/[.!?\n]+(?!\d)/)) {
    const m = RE_DEPOIS_DA_HORA.exec(f);
    if (!m) continue;
    const comArtigo = /^d?as?\s/.test(m[1] || "");
    if (!comArtigo && !m[3] && !m[4] && !/\d\s*h/.test(m[0])) continue;
    // "tenho não, só depois das 7" vale; "depois das 7 não consigo", não
    if (/\bnao\b/.test(f) && !new RegExp(`${SO}[^.!?\\n]{0,25}$`).test(f.slice(0, m.index))) continue;
    // "depois das 5 estou no trabalho": é quando ele NÃO pode
    if (/\b(?:trabalh\w*|aulas?|estudo)\b/.test(f) && !/\b(?:so|somente|apenas|livre|melhor|posso|pode|consigo|chego|saio|disponive\w*)\b/.test(f)) continue;
    let h = PALAVRAS[m[2]] ?? parseInt(m[2], 10);
    const marca = m[4] || "";
    if (/^p|tarde|noite/.test(marca)) h = h < 12 ? h + 12 : h;
    else if (/^a|manha/.test(marca)) h = h === 12 ? 0 : h;
    else if (h <= 8) h += 12; // "depois das 5", sem dizer, é da tarde
    const min = m[3] ? parseInt(m[3], 10) : 0;
    if (h > 23 || min > 59) continue;
    return h * 60 + min;
  }
  return null;
}

const diasDe = (s: string): number[] => [...new Set([...s.matchAll(RE_DIA)].map((x) => NOMES.indexOf(x[1])))].sort();

/** Os dias em que UMA mensagem diz que ele pode sempre, ou null. */
function diasDaRotina(t: string): number[] | null {
  const semTrabalho = t.replace(TRABALHA_DE_A, " trabalha ");
  const trabalhaDeA = semTrabalho !== t;
  const dias = new Set<number>();
  let resto = "";
  for (const f of semTrabalho.match(/[^.!?\n]+[.!?]*/g) || []) {
    const pergunta = f.includes("?");
    const m = SO_DIA_LIVRE.exec(f) ?? SO_LIVRE_DIA.exec(f) ?? (trabalhaDeA ? SO_DIA.exec(f) : null);
    const unico = UNICO_DIA.test(f);
    if (pergunta || NAO_E_ROTINA.test(f) || /\bnao\b/.test(f) || (!m && !unico)) {
      resto += ` ${f}`;
      continue;
    }
    for (const d of diasDe(m ? m[1] : f)) dias.add(d);
    if (m) resto += ` ${f.replace(m[1], " ")}`;
  }
  if (dias.size === 0 || dias.size > 3) return null;
  // Outro dia citado fora da rotina ("mas segunda às 10 eu consigo"): não dá para saber, não lê.
  return diasDe(resto).some((d) => !dias.has(d)) ? null : [...dias].sort();
}

/** "Só consigo depois das 7 da noite", sem dia nenhum: vale para todos os dias. */
const soAHora = (t: string): boolean => {
  const f = t.split(/[.!?\n]+(?!\d)/).find((x) => RE_DEPOIS_DA_HORA.test(x));
  return !!f && SO_NA_FRASE.test(f) && !NAO_E_ROTINA.test(f) && diasDe(t.replace(TRABALHA_DE_A, " ")).length === 0;
};

/** O lead abriu exceção. "Ok" e "pode ser" sozinhos não dizem se é a exceção ou a ajuda da equipe. */
const ABRIU = /^(?:consigo|posso)\b|\b(?:qualquer (?:dia|horario|hora)|tanto faz|eu consigo|consigo sim|posso sim|dou um jeito|(?:abro|faco|abrir|fazer) (?:uma )?excecao)\b/;

const OUTRO_DIA = /\b(?:hoje|amanha)\b|\d\/\d/;
const SERVE = /\b(?:pode|podemos|posso|consigo|da(?=$|\s+(?:certo|sim|pra|para)\b)|serve|funciona|melhor|prefiro|quero|vamos|marc\w+|sim|ok|fechado|problema|(?:fica|esta|ta|e|seria) (?:otimo|bom))\b/;
/** "Terça", "na segunda então": a frase é só o dia. */
const SO_O_DIA = new RegExp(`^(?:\\s|${DIA}|hoje|amanha|[\\d/]|\\b(?:a|o|e|ou|na|no|de|pra|para|entao)\\b)+$`);

/**
 * Ele saiu da rotina? Com dias, aceitando ou propondo outro dia; só com a hora, falando de hora ou
 * período mais cedo. O que ele recusa não conta: "segunda não dá, eu trabalho" confirma a rotina.
 */
function saiuDaRotina(r: RotinaDoLead, t: string): boolean {
  const frases = t.replace(TRABALHA_DE_A, " ").replace(/,\s*(?=nao\b)/g, " ").split(/[.!?\n,;]+/).filter((f) => !/\bnao\b(?!\s+(?:tem|ha)\s+problema)/.test(f));
  return frases.some((f) => {
    if (ABRIU.test(f.trim())) return true;
    const horas = lerHoras(f);
    if (r.dias.length > 0) return (OUTRO_DIA.test(f) || diasDe(f).some((d) => !r.dias.includes(d))) && (horas.length > 0 || SERVE.test(f) || SO_O_DIA.test(f));
    const maisCedo = horas.some((h) => Math.max(...h.leituras) * 60 + h.min < r.depoisDe!);
    return maisCedo || /\b(?:manha|cedo|almoco)\b/.test(f) || (r.depoisDe! >= 18 * 60 && /(?<!boa |mais )\btarde\b/.test(f));
  });
}

/**
 * A rotina que vale agora, lida das mensagens dele em ordem. A hora ("só depois das 7") pode vir
 * em outra mensagem, desde que com cara de rotina ("todos os dias", "só", "trabalho"). `tz` é o
 * fuso dele: hora dita em outro fuso ("só depois das 8 em Boston") não é lida.
 */
export function lerRotina(falas: ReadonlyArray<{ de: "lead" | "nos"; texto: string; em: string }>, tz?: string): RotinaDoLead | null {
  let rotina = null as RotinaDoLead | null;
  let hora: number | null = null;
  const doLead = falas.filter((f) => f.de === "lead" && !isNaN(Date.parse(f.em))).sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
  for (const f of doLead) {
    const proprio = separarTextoDoLead(f.texto).proprio.replace(/\[[^\]\n]{0,60}(?:audio|áudio)[^\]\n]{0,60}\]/giu, "\n");
    if (!proprio.trim() || proprio.length > 900) continue;
    const t = normalizarFala(proprio);
    const fuso = tz ? fusoNaFalaDoLead(proprio)?.tz : undefined;
    const dita = SO_NA_FRASE.test(t) && !(fuso && !mesmoFuso(fuso, tz!, new Date(f.em))) ? horaMinimaDita(proprio) : null;
    const dias = diasDaRotina(t);
    const desde = dias && dita !== null && HORA_DO_DIA.test(t.replace(TRABALHA_DE_A, " ")) ? dita : null;
    if (dita !== null && desde === null) hora = dita;
    if (dias) rotina = { dias, desde, depoisDe: hora, trecho: proprio.trim().slice(0, 200), ditaEm: f.em };
    // "Só domingo" e depois "só depois das 5": a hora é do domingo. "Trabalho todos os dias, só depois das 7" é dos outros.
    else if (rotina && dita !== null) rotina = rotina.dias.length > 0 && !/\b(?:todos os dias|outros dias|semana|trabalh\w*)\b/.test(t) ? { ...rotina, desde: dita } : { ...rotina, depoisDe: dita };
    else if (dita !== null && soAHora(t)) rotina = { dias: [], desde: null, depoisDe: dita, trecho: proprio.trim().slice(0, 200), ditaEm: f.em };
    else if (rotina && saiuDaRotina(rotina, t)) rotina = null;
  }
  return rotina;
}

const lista = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} e ${xs[xs.length - 1]}`);
export const horaDaRotina = (min: number) => `depois das ${horaFalada(Math.floor(min / 60), min % 60)}`;

/** "no domingo ou, nos outros dias, depois das 7 da noite"; "depois das 7 da noite" quando ele só disse a hora. */
export function rotuloDaRotina(r: Pick<RotinaDoLead, "dias" | "desde" | "depoisDe">): string {
  if (r.dias.length === 0) return horaDaRotina(r.depoisDe ?? 0);
  const dias = lista(r.dias.map((d) => `${d === 0 || d === 6 ? "no" : "na"} ${COM_ACENTO[d]}`)) + (r.desde === null ? "" : ` ${horaDaRotina(r.desde)}`);
  return r.depoisDe === null ? dias : `${dias} ou, nos outros dias, ${horaDaRotina(r.depoisDe)}`;
}

/** O que sai para o lead quando a agenda não tem nada na rotina dele. */
export const perguntaDaRotina = (r: Pick<RotinaDoLead, "dias" | "desde" | "depoisDe">): string =>
  `${rotuloDaRotina({ ...r, depoisDe: null }).replace(/^n/, "N")}${r.depoisDe === null ? "" : ` e ${horaDaRotina(r.depoisDe)}`} a agenda não tem vaga. Você consegue abrir uma exceção em outro horário ou prefere que a equipe veja um horário especial para você?`;

/** Chave de emergência: `ROTINA_DO_LEAD_DISABLED=1` volta ao que era antes do H152. */
export const rotinaLigada = () => process.env.ROTINA_DO_LEAD_DISABLED !== "1";
