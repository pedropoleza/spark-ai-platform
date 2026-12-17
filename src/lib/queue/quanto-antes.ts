/**
 * Reunião o quanto antes, com antecedência mínima (H140, Alves Cury, 17/12/2026).
 *
 * Pedido: "ela dá preferência para horários o quanto antes na agenda dele. Pode botar
 * um buffer de 2 horas". Medido nas 4 semanas anteriores: com horário livre no mesmo
 * dia, a IA oferecia 1 a 6 dias à frente (o prompt pedia só "2 opções espaçadas"), e as
 * poucas ofertas do mesmo dia saíam com 1h12 a 1h29 de antecedência, porque o
 * calendário do cliente aceita agendamento a partir de 1 hora.
 *
 * São duas configurações por agente, independentes:
 *  - `slot_min_notice_minutes`: o turno não enxerga horário que começa antes disso. Mora
 *    na IA e não no calendário do Spark Leads, que também é a página pública de agendamento
 *    do cliente e a tela de quem marca à mão.
 *  - `preferred_time_slot = "soonest"`: as 2 opções são as mais próximas da lista, e quem
 *    escolhe é o código. O modelo recebe as duas prontas e só sai delas quando o lead
 *    disse um dia, um período ou um limite.
 *
 * Puro, sem I/O; "agora" e o fuso entram por parâmetro.
 */

import { horaMinutoNoFuso } from "@/lib/queue/lead-timezone";

/** Valor de `preferred_time_slot` que liga a oferta das opções mais próximas. */
export const PREFERENCIA_QUANTO_ANTES = "soonest";

/** Antes desta hora, no relógio do LEAD, só se ele pedir (9h no leste é 6h na Califórnia). */
export const HORA_MINIMA_NO_LEAD = 9;

const INICIO_DA_NOITE = 18;
const FOLGA_ENTRE_OPCOES_MS = 2 * 3600_000;
const UM_DIA_MS = 24 * 3600_000;
/** Teto da antecedência: acima de 2 dias não é folga para se preparar, é outra regra. */
export const ANTECEDENCIA_MAXIMA_MIN = 2880;
/** Quem oferece o quanto antes sem dizer a folga fica com esta: às 13h58, "às 2" não serve a ninguém. */
const FOLGA_PADRAO_DO_QUANTO_ANTES_MIN = 120;

export function ofereceQuantoAntes(config: { preferred_time_slot?: string | null } | null | undefined): boolean {
  return config?.preferred_time_slot === PREFERENCIA_QUANTO_ANTES;
}

/** Antecedência mínima do agente, em minutos. Sem valor válido: 0, ou a folga padrão de quem oferece o quanto antes. */
export function antecedenciaMinima(
  config: { slot_min_notice_minutes?: number | null; preferred_time_slot?: string | null } | null | undefined,
): number {
  const v = config?.slot_min_notice_minutes;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.min(Math.floor(v), ANTECEDENCIA_MAXIMA_MIN);
  return ofereceQuantoAntes(config) ? FOLGA_PADRAO_DO_QUANTO_ANTES_MIN : 0;
}

/**
 * Tira da resposta do free-slots o que começa antes de `agora + minutos`. Dia que fica
 * vazio sai (dia vazio no prompt sugeriria agenda cheia).
 *
 * `jaOferecidos`: horário que a gente já ofereceu ao lead continua na lista enquanto o
 * calendário tiver. Sem isto, "hoje às 2" oferecido às 11h50 e aceito às 12h10 seria
 * recusado por nós mesmos.
 */
export function filtrarAntecedencia(
  slotsResp: Record<string, unknown>,
  agora: Date,
  minutos: number,
  jaOferecidos: readonly string[] = [],
): Record<string, unknown> {
  if (!(minutos > 0)) return slotsResp;
  const limite = agora.getTime() + minutos * 60_000;
  const manter = new Set(jaOferecidos.map((s) => Date.parse(s)));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(slotsResp)) {
    if (key === "traceId") {
      out[key] = value;
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const slots = Array.isArray(v.slots) ? (v.slots as string[]) : Array.isArray(value) ? (value as string[]) : [];
    const ficam = slots.filter((s) => {
      const t = Date.parse(s);
      // ISO ilegível → mantém (fail-open, mesma postura do filtro de expediente).
      return Number.isNaN(t) || t >= limite || manter.has(t);
    });
    if (ficam.length > 0) out[key] = { ...(Array.isArray(value) ? {} : v), slots: ficam };
  }
  return out;
}

export interface OpcoesMaisProximas {
  primeira: string;
  segunda: string | null;
}

/**
 * As 2 opções da oferta: a primeira é a mais próxima da agenda. A segunda é a mais próxima
 * do OUTRO turno do dia (de dia e à noite, divisa às 18h no relógio do lead), para servir a
 * quem trabalha e a quem não pode à noite. Se o outro turno só abre dali a mais de 24 horas,
 * vale a próxima com pelo menos 2 horas de distância.
 */
export function opcoesMaisProximas(
  slotsIso: readonly string[],
  /** Fuso do lead, ou o da conta quando ele não é conhecido. */
  tzLead: string,
  opts: { agora?: Date; antecedenciaMin?: number } = {},
): OpcoesMaisProximas | null {
  const limite = (opts.agora ?? new Date()).getTime() + Math.max(opts.antecedenciaMin ?? 0, 0) * 60_000;
  const hora = (s: string) => horaMinutoNoFuso(s, tzLead)?.h ?? null;
  const livres = slotsIso
    .filter((s) => Date.parse(s) >= limite && (hora(s) ?? HORA_MINIMA_NO_LEAD) >= HORA_MINIMA_NO_LEAD)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  if (livres.length === 0) return null;
  const primeira = livres[0];
  const distancia = (s: string) => Date.parse(s) - Date.parse(primeira);
  const noite = (s: string) => (hora(s) ?? 0) >= INICIO_DA_NOITE;
  const espacadas = livres.filter((s) => distancia(s) >= FOLGA_ENTRE_OPCOES_MS);
  const segunda = espacadas.find((s) => noite(s) !== noite(primeira) && distancia(s) <= UM_DIA_MS) ?? espacadas[0] ?? null;
  return { primeira, segunda };
}
