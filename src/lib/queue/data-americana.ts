/**
 * H134 (Alves Cury, chamado #492): data mês/dia e "hoje"/"amanhã", por agente.
 *
 * Na sexta 06/11 a Bruna ofereceu "sexta, 06/11, às 2 da tarde ET". O dono pediu
 * "colocar hoje às 2pm" e "coloca o mês primeiro e o dia depois, porque aqui é ao
 * contrário". O H127 resolveu a ambiguidade para a frota escrevendo a data por
 * extenso ("sexta, 6 de novembro"). Para o agente com `personality.date_format =
 * "us"`, o extenso vira mês/dia ("sexta, 11/06") e a data de hoje e de amanhã
 * vira "hoje"/"amanhã" ("hoje, 11/06").
 *
 * É a ÚLTIMA troca antes de enviar (depois da guarda de data do H127 e da
 * recapitulação do agendamento), então o log do envio (anti-eco) é o texto que
 * saiu. Só mexe em data por extenso SEM ano (é o que o código escreve); data com
 * barra que sobrou (nascimento, fração, "24/7") fica como está.
 *
 * "hoje"/"amanhã" saem do cálculo (no fuso do lead quando conhecido), nunca do
 * modelo: o rótulo relativo do modelo já saiu errado em produção, o calculado não
 * erra. Só vira "hoje"/"amanhã" quando o dia da semana dito bate com a data.
 *
 * Puro, sem I/O.
 */

import { parseWeekdayPt } from "@/lib/account-assistant/weekday-guard";
import { MES_ALT, diaEMes, numeroDoMes } from "@/lib/queue/datas-lead";

export type FormatoData = "br" | "us";

interface Ymd {
  y: number;
  m: number;
  d: number;
}

function ymdNoFuso(instante: Date, tz: string): Ymd {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instante);
  const g = (t: string) => parseInt(p.find((x) => x.type === t)?.value || "0", 10);
  return { y: g("year"), m: g("month"), d: g("day") };
}

function diasEntre(a: Ymd, b: Ymd): number {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

/** A data (dia, mês) mais próxima de hoje, entre ontem e +300 dias (vira o ano em dezembro). */
function resolver(d: number, m: number, hoje: Ymd): Ymd | null {
  for (const y of [hoje.y, hoje.y + 1]) {
    const c = new Date(Date.UTC(y, m - 1, d));
    if (c.getUTCMonth() !== m - 1) continue;
    const ymd = { y, m, d };
    const n = diasEntre(hoje, ymd);
    if (n >= -1 && n <= 300) return ymd;
  }
  return null;
}

const DIA_SEMANA = "(?:segunda|ter[çc]a|quarta|quinta|sexta)(?:-feira)?|s[áa]bado|domingo";
// 1: dia da semana · 2: separador · 3: "dia " · 4: dia · 5: mês
const RE_DATA_EXTENSO = new RegExp(
  `(?<![\\p{L}\\d])(?:(${DIA_SEMANA})(\\s*,?\\s*))?(dia\\s+)?(\\d{1,2})\\s?[ºo°]?\\s+de\\s+(${MES_ALT})(?![\\p{L}])(?!\\s+(?:de\\s+)?\\d{4})`,
  "giu",
);

export interface DataAmericanaResult {
  messages: string[];
  trocas: string[];
}

/**
 * "sexta, 6 de novembro" → "sexta, 11/06"; a de hoje → "hoje, 11/06"; a de
 * amanhã → "amanhã, 11/07". `tz` é o fuso em que "hoje" é calculado (o do lead
 * quando conhecido, senão o da conta).
 */
export function paraDataAmericana(bolhas: readonly string[], tz: string, agora: Date = new Date()): DataAmericanaResult {
  const hoje = ymdNoFuso(agora, tz);
  const trocas: string[] = [];
  const messages = bolhas.map((b) =>
    b.replace(RE_DATA_EXTENSO, (inteiro, dia, sep, prefDia, dd, mes, offset: number, texto: string) => {
      const antes = texto.slice(Math.max(0, offset - 16), offset);
      // O modelo já disse "hoje"/"amanhã" logo antes ("hoje, segunda, 30 de novembro"):
      // não repete (saía "hoje, hoje, 11/30"), fica só a data.
      const jaRelativo = /(?:^|[^\p{L}])(hoje|amanh[ãa])\s*[,(]?\s*$/iu.test(antes);
      // Começo de frase ou de linha: "Hoje" com maiúscula.
      const inicioDeFrase = /(?:^|[.!?]\s+|\n\s*)$/u.test(texto.slice(0, offset));
      const d = parseInt(dd, 10);
      const m = numeroDoMes(mes);
      if (!m || !(d >= 1 && d <= 31)) return inteiro;
      const us = `${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}`;
      const data = resolver(d, m, hoje);
      const n = data ? diasEntre(hoje, data) : null;
      const wdOk =
        !!dia && data !== null && parseWeekdayPt(dia) === new Date(Date.UTC(data.y, data.m - 1, data.d)).getUTCDay();
      let novo: string;
      if ((n === 0 || n === 1) && wdOk && jaRelativo) {
        novo = us;
      } else if ((n === 0 || n === 1) && wdOk) {
        const rel = n === 0 ? "hoje" : "amanhã";
        const relCap = /^[A-ZÀ-Ú]/.test(dia) || inicioDeFrase ? rel[0].toUpperCase() + rel.slice(1) : rel;
        novo = `${relCap}${sep || ", "}${us}`;
      } else {
        novo = `${dia ?? ""}${sep ?? ""}${prefDia ?? ""}${us}`;
      }
      if (novo !== inteiro) trocas.push(`"${inteiro}" → "${novo}"`);
      return novo;
    }),
  );
  return { messages, trocas };
}

/**
 * O caminho de volta, para reler o que a conta já enviou: "hoje, 12/05, às 2" → "hoje,
 * 5 de dezembro, às 2". Sem isto, data com o dia até 12 seria lida como dia/mês. Data com
 * ano (confirmação automática do CRM) e fração ficam como estão.
 */
export function deDataAmericana(texto: string): string {
  return texto.replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g, (inteiro, mm: string, dd: string) => {
    const m = parseInt(mm, 10);
    const d = parseInt(dd, 10);
    return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? diaEMes({ d, m }) : inteiro;
  });
}

/** O formato configurado no agente (`personality.date_format`). Padrão: br (por extenso, H127). */
export function formatoDataDoAgente(personality: unknown): FormatoData {
  const f = (personality as { date_format?: unknown } | null)?.date_format;
  return f === "us" ? "us" : "br";
}

/** Linha do contexto de runtime para agente em formato americano. */
export const RUNTIME_DATA_AMERICANA =
  "DATAS (lead nos EUA): o lead recebe a data como mês/dia e a de hoje e de amanhã como \"hoje\" e \"amanhã\"; quem converte é o sistema, na saída. Você continua escrevendo a data por extenso, como manda a lista (\"sexta, 4 de dezembro\"). No histórico, as datas que já saíram aparecem como mês/dia (\"sexta, 12/04\" é 4 de dezembro). Data com barra escrita pelo LEAD também é mês/dia.";
