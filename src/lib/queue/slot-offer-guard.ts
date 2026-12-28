/**
 * Guarda de OFERTA de horário lead-facing (H115, caso Alves Cury 03/11/2026).
 *
 * O slot-guard do H58 só protege o AGENDAMENTO (start_time fora da lista não é
 * gravado). O que a IA OFERECE no texto era livre. Na Izolismaria a IA quis
 * oferecer "quarta 04/11 3 PM" e "quinta 05/11 8 PM" (os dois livres), escreveu
 * as datas com um dia a mais ("quarta, 05/11", "quinta, 06/11") e o
 * outbound_day_guard, que conserta o NOME do dia pela DATA, transformou isso em
 * "quinta 05/11 3 PM" e "sexta 06/11 8 PM", dois horários que não existiam. A
 * lead escolheu "sexta à noite" e ouviu que não havia.
 *
 * Aqui cada menção "dia + hora" do texto é conferida contra os horários reais do
 * turno (os mesmos ISO que alimentam o slot-guard):
 *  - a data dita existe na agenda com aquela hora: ok;
 *  - a data não existe, mas o DIA DA SEMANA dito existe com aquela hora e a data não
 *    cai nesse dia: a data estava errada, e é ela que se corrige (não o nome do dia);
 *  - nenhuma leitura existe: a oferta é inventada e vai para o processor, que
 *    refaz o turno com a lista e, se insistir, troca pela oferta determinística.
 * Menção negada ("sexta às 8 não está disponível") não é oferta.
 *
 * Puro e testável: sem I/O; "agora" e fusos entram por parâmetro.
 */

import { parseWeekdayPt } from "@/lib/account-assistant/weekday-guard";
import { DATA_EXTENSO_SRC, diaEMes, mascararDatas, numeroDoMes } from "@/lib/queue/datas-lead";
import { rotuloDoSlot } from "@/lib/queue/lead-day-guard";
import { horasDitas, normalizarFala, type FalaAnterior } from "@/lib/queue/escolha-de-horario";
import { opcoesMaisProximas } from "@/lib/queue/quanto-antes";
import { detectarFusoNoTexto, diferencaMinutos, horaFalada, horaEmIngles, horaMinutoNoFuso, mesmoFuso, siglaDoFuso } from "@/lib/queue/lead-timezone";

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

function somarDias(b: Ymd, n: number): Ymd {
  const dt = new Date(Date.UTC(b.y, b.m - 1, b.d + n));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function diaDaSemana(b: Ymd): number {
  return new Date(Date.UTC(b.y, b.m - 1, b.d)).getUTCDay();
}

function chave(b: Ymd, h: number, min: number): string {
  return `${b.y}-${String(b.m).padStart(2, "0")}-${String(b.d).padStart(2, "0")} ${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Índice "YYYY-MM-DD HH:MM" (no fuso da lista) dos horários reais do turno. */
export function indexarSlots(isoList: readonly string[], tz: string): Map<string, string> {
  const idx = new Map<string, string>();
  for (const iso of isoList) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) continue;
    const hm = horaMinutoNoFuso(iso, tz);
    if (!hm) continue;
    idx.set(chave(ymdNoFuso(d, tz), hm.h, hm.min), iso);
  }
  return idx;
}

// "quinta-feira, 05/11" · "quinta, 5 de novembro" · "sexta" · "dia 06/11" · "amanhã" · "segunda (09/11)"
// Grupos: 1 relativo · 2 dia da semana · 3/4 data com barra · 5/6 data por extenso
// (colada no dia da semana) · 7/8 e 9/10 as mesmas, sozinhas.
const RE_DIA = new RegExp(
  "\\b(?:(depois\\s+de\\s+amanh[ãa]|amanh[ãa]|hoje)" +
    "|((?:segunda|ter[çc]a|quarta|quinta|sexta)(?:-feira)?|s[áa]bado|domingo)" +
    `(?:\\s*,?\\s*(?:dia\\s+)?\\(?(?:(\\d{1,2})\\/(\\d{1,2})|${DATA_EXTENSO_SRC})\\)?)?` +
    `|(?:dia\\s+)?(?:(\\d{1,2})\\/(\\d{1,2})|${DATA_EXTENSO_SRC}))(?![\\p{L}\\d])`,
  "giu",
);

// "às 3 da tarde" · "8 da noite" · "2 PM" · "2:30 PM" · "15h" · "15h30" · "15:30" · "8 e meia da manhã" · "meio-dia (e meia)"
const RE_HORA =
  /(?:(?<![\p{L}\d])[àa]s\s+)?\b(\d{1,2})(?:(?::(\d{2}))|h(\d{2})?(?![\p{L}\d]))?(\s+e\s+meia(?![\p{L}\d]|[-\s]noite))?(?:\s*(am|pm|a\.m\.|p\.m\.|da\s+manh[ãa]|da\s+tarde|da\s+noite))?|\b(meio[-\s]dia)\b(\s+e\s+meia(?![\p{L}\d]|[-\s]noite))?/giu;

const RE_NEGACAO =
  /\b(n[ãa]o\s+(est[áa]|tenho|tem|temos|h[áa]|consigo|fica|d[áa]|vai\s+dar)|indispon[íi]ve|ocupad|lotad|j[áa]\s+(foi|est[áa]\s+(tomad|ocupad|preenchid))|sem\s+vaga|n[ãa]o\s+abriu)/iu;

// Frase que OFERECE ou CONFIRMA horário. Sem uma destas pistas a menção de dia
// + hora não é conferida ("você trabalha sexta às 7?" é pergunta sobre o lead).
const RE_PISTA_OFERTA =
  /\b(tenho|temos|tem\s|consigo|posso|prefere|preferir|qual\s+(funciona|fica|encaixa|prefere|hor[áa]rio|melhor|dos)|pode\s+ser|dispon[íi]ve|livre|vaga|agend|marc(a|o|ar|ado|amos)\b|confirm|reserv|encaix|fechado|combinado|op[çc][ãa]o|hor[áa]rio)/iu;

export const RE_SEU_HORARIO = /\b(no\s+)?seu\s+(hor[áa]rio|fuso)(?![\p{L}])|\bhor[áa]rio\s+(de\s+)?a[íi](?![\p{L}])|\bhor[áa]rio\s+local(?![\p{L}])/iu;

export interface MencaoDia {
  inicio: number;
  fim: number;
  relativo: number | null;
  diaSemana: number | null;
  data: { d: number; m: number } | null;
  /** posição da data no texto (para corrigir só ela) */
  dataInicio: number;
  dataFim: number;
}

export interface MencaoHora {
  inicio: number;
  fim: number;
  leituras: number[];
  min: number;
}

export interface OfertaInvalida {
  bolha: number;
  trecho: string;
}

export interface SlotOfferGuardResult {
  messages: string[];
  /** Datas corrigidas pelo dia da semana (determinístico, sem refazer o turno). */
  correcoes: string[];
  /** Ofertas sem nenhuma leitura que exista na agenda do turno. */
  invalidas: OfertaInvalida[];
  /** Quantas menções dia + hora foram conferidas. */
  conferidas: number;
  /** ISO dos horários oferecidos que existem na agenda (para regras de período). */
  validas: string[];
  /** Cada menção conferida, na ordem do texto: o dia dito e o horário livre que ela é (`iso` null = já não há; `dia` null = não dá para saber). */
  mencoes: Array<{ iso: string | null; dia: Ymd | null }>;
}

export function lerDias(frase: string): MencaoDia[] {
  const out: MencaoDia[] = [];
  const re = new RegExp(RE_DIA.source, "giu");
  let m: RegExpExecArray | null;
  while ((m = re.exec(frase)) !== null) {
    const rel = m[1] ? (/depois/i.test(m[1]) ? 2 : /amanh/i.test(m[1]) ? 1 : 0) : null;
    const wd = m[2] ? parseWeekdayPt(m[2]) : null;
    const numerica = { dd: m[3] ?? m[7], mm: m[4] ?? m[8] };
    const extenso = { dd: m[5] ?? m[9], mes: m[6] ?? m[10] };
    let data: { d: number; m: number } | null = null;
    let dataInicio = -1;
    let dataFim = -1;
    const dd = numerica.dd ?? extenso.dd;
    let d = dd ? parseInt(dd, 10) : 0;
    let mo = numerica.mm ? parseInt(numerica.mm, 10) : extenso.mes ? numeroDoMes(extenso.mes) ?? 0 : 0;
    // "terça, 12/22": as mensagens já enviadas pela conta com data americana (date_format_us)
    // voltam no histórico como mês/dia. Sem ambiguidade quando o segundo número passa de 12;
    // sem isto "12/22" caía e a terça virava a de HOJE (Erivan, Alves Cury, 15/12/2026).
    if (numerica.dd && numerica.mm && mo > 12 && mo <= 31 && d >= 1 && d <= 12) [d, mo] = [mo, d];
    if (dd && d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
      data = { d, m: mo };
      // a data é a última coisa da menção (fora um parêntese): vai do dia até o fim
      dataInicio = m.index + m[0].search(/\d/);
      dataFim = m.index + m[0].replace(/\)+$/, "").length;
    }
    if (rel === null && wd === null && !data) continue;
    out.push({ inicio: m.index, fim: m.index + m[0].length, relativo: rel, diaSemana: wd, data, dataInicio, dataFim });
  }
  return out;
}

export function lerHoras(frase: string): MencaoHora[] {
  // Datas viram "#" do MESMO tamanho (posições preservadas; "06/11" não vira hora).
  const semDatas = mascararDatas(frase, "#", true);
  const out: MencaoHora[] = [];
  const re = new RegExp(RE_HORA.source, "giu");
  let m: RegExpExecArray | null;
  while ((m = re.exec(semDatas)) !== null) {
    if (m[6]) {
      out.push({ inicio: m.index, fim: m.index + m[0].length, leituras: [12], min: m[7] ? 30 : 0 });
      continue;
    }
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2] ?? m[3] ?? (m[4] ? "30" : "0"), 10) || 0;
    const marcador = (m[5] || "").toLowerCase();
    const temAs = /^[àa]s\s/i.test(m[0]);
    const temH = /\d{1,2}h/i.test(m[0]);
    // Número solto ("10 a 20 anos", "30 minutos") não é hora.
    if (!marcador && !temAs && !m[2] && !m[4] && !temH) continue;
    if (isNaN(h) || h > 23 || min > 59) continue;
    let leituras: number[];
    if (/p\.?m|tarde|noite/.test(marcador)) leituras = [h < 12 ? h + 12 : h];
    else if (/a\.?m|manh/.test(marcador)) leituras = [h === 12 ? 0 : h];
    else leituras = h < 12 ? [h, h + 12] : [h];
    out.push({ inicio: m.index, fim: m.index + m[0].length, leituras, min });
  }
  return out;
}

/** Fuso do rótulo logo depois da hora ("ET", "no seu horário", "CT"); null = sem rótulo. */
function fusoDoRotulo(depois: string, fusoLead: string | null): string | null {
  const janela = depois.slice(0, 32);
  const seu = RE_SEU_HORARIO.exec(janela);
  const det = detectarFusoNoTexto(janela);
  // o rótulo mais próximo da hora vence
  let idxDet = -1;
  if (det) {
    const alvo = det.origem.split(" ")[0];
    idxDet = janela.toLowerCase().indexOf(alvo.toLowerCase());
    if (idxDet < 0) idxDet = 0;
  }
  if (seu && fusoLead && (idxDet < 0 || seu.index <= idxDet)) return fusoLead;
  return det ? det.tz : null;
}

function resolverData(data: { d: number; m: number }, hoje: Ymd): Ymd | null {
  // A data mais próxima entre ontem e +60 dias (vira o ano em dezembro).
  for (const y of [hoje.y, hoje.y + 1]) {
    const cand = { y, m: data.m, d: data.d };
    const dt = Date.UTC(cand.y, cand.m - 1, cand.d);
    const check = new Date(dt);
    if (check.getUTCMonth() !== cand.m - 1) continue; // 31/11 não existe
    const dias = Math.round((dt - Date.UTC(hoje.y, hoje.m - 1, hoje.d)) / 86400000);
    if (dias >= -1 && dias <= 60) return cand;
  }
  return null;
}

/** As duas próximas datas com esse dia da semana (esta semana, inclusive hoje, e a seguinte). */
function proximasComDia(diaSemana: number, hoje: Ymd): Ymd[] {
  for (let i = 0; i < 7; i++) {
    const c = somarDias(hoje, i);
    if (diaDaSemana(c) === diaSemana) return [c, somarDias(c, 7)];
  }
  return [];
}

/** Converte (dia, hora) do fuso do rótulo para o fuso da lista e procura no índice. */
function existe(
  idx: Map<string, string>,
  dia: Ymd,
  leituras: number[],
  min: number,
  fusoTexto: string,
  fusoLista: string,
  agora: Date,
): string | null {
  const delta = mesmoFuso(fusoTexto, fusoLista, agora) ? 0 : diferencaMinutos(fusoTexto, fusoLista, agora);
  for (const h of leituras) {
    let total = h * 60 + min + delta;
    let d = dia;
    if (total < 0) {
      total += 1440;
      d = somarDias(dia, -1);
    } else if (total >= 1440) {
      total -= 1440;
      d = somarDias(dia, 1);
    }
    const iso = idx.get(chave(d, Math.floor(total / 60), total % 60));
    if (iso) return iso;
  }
  return null;
}

/**
 * Confere as ofertas de horário das bolhas contra os horários reais do turno.
 * `fusoLista` é o fuso em que a lista foi gerada (o da conta); `fusoLead` é o do
 * lead quando conhecido (para "2 da tarde no seu horário").
 */
export function conferirOfertasDeHorario(
  bolhas: readonly string[],
  slotsIso: readonly string[],
  fusoLista: string,
  opts: { fusoLead?: string | null; agora?: Date } = {},
): SlotOfferGuardResult {
  const agora = opts.agora ?? new Date();
  const fusoLead = opts.fusoLead ?? null;
  const hoje = ymdNoFuso(agora, fusoLista);
  const idx = indexarSlots(slotsIso, fusoLista);
  const correcoes: string[] = [];
  const invalidas: OfertaInvalida[] = [];
  const validas: string[] = [];
  const mencoes: SlotOfferGuardResult["mencoes"] = [];
  let conferidas = 0;

  const messages = bolhas.map((bolha, bi) => {
    let texto = bolha;
    // Frases: a referência de dia só vale dentro da mesma frase.
    const frases: Array<{ ini: number; txt: string }> = [];
    {
      const re = /[^.!?\n]+[.!?]*/g;
      let fm: RegExpExecArray | null;
      while ((fm = re.exec(bolha)) !== null) frases.push({ ini: fm.index, txt: fm[0] });
    }
    // Correções de data guardadas para aplicar de trás para frente (posições estáveis).
    const trocas: Array<{ ini: number; fim: number; novo: string }> = [];
    for (const f of frases) {
      const dias = lerDias(f.txt);
      if (dias.length === 0) continue;
      // Só frase de oferta/confirmação (pista na frase ou em outra frase da mesma bolha
      // terminando em pergunta: "Tem quinta às 3. Qual funciona melhor?").
      if (!RE_PISTA_OFERTA.test(f.txt) && !RE_PISTA_OFERTA.test(bolha)) continue;
      const horas = lerHoras(f.txt);
      for (const h of horas) {
        // dia: o último antes da hora; sem nenhum antes, o 1º depois ("às 10h na quinta")
        const dia = [...dias].reverse().find((d) => d.fim <= h.inicio) ?? dias.find((d) => d.inicio >= h.fim);
        if (!dia) continue;
        // a hora não pode estar DENTRO da menção de dia (a data já foi mascarada, mas por garantia)
        if (h.inicio >= dia.inicio && h.fim <= dia.fim) continue;
        const depois = f.txt.slice(h.fim);
        const antes = f.txt.slice(Math.max(0, dia.inicio - 40), dia.inicio);
        if (RE_NEGACAO.test(depois.slice(0, 48)) || /\bn[ãa]o\s+(tenho|temos|tem|h[áa])\b[^.!?]*$/iu.test(antes)) continue;
        const fusoTexto = fusoDoRotulo(depois, fusoLead) ?? fusoLista;
        conferidas++;

        const candData = dia.data ? resolverData(dia.data, hoje) : null;
        const isoData = candData ? existe(idx, candData, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        if (isoData) {
          validas.push(isoData);
          mencoes.push({ iso: isoData, dia: candData });
          continue;
        }
        const proximas = dia.diaSemana !== null ? proximasComDia(dia.diaSemana, hoje) : [];
        const candSemana = proximas.find((c) => existe(idx, c, h.leituras, h.min, fusoTexto, fusoLista, agora)) ?? null;
        const okSemana = !!candSemana;
        const isoSemana = candSemana ? existe(idx, candSemana, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        const candRel = dia.relativo !== null ? somarDias(hoje, dia.relativo) : null;
        const isoRel = candRel ? existe(idx, candRel, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        const okRel = !!isoRel;

        if (!dia.data && (okSemana || okRel)) {
          validas.push((isoSemana || isoRel)!);
          // "Segunda às 9" sem data, livre só na outra semana: não dá para saber se é a mesma.
          const outraSemana = !!isoSemana && candSemana !== proximas[0];
          mencoes.push(outraSemana ? { iso: null, dia: null } : { iso: isoSemana || isoRel, dia: isoSemana ? candSemana : candRel });
          continue;
        }
        // H128 (caso real 21/11/2026): a lead disse "essa semana não posso", o modelo ofereceu
        // "segunda, 30/11" (um par CERTO, fora da janela de 7 dias) e esta correção trouxe de
        // volta para 23/11, a semana recusada. Data que cai mesmo no dia dito não está errada:
        // ou existe na agenda ou é oferta inválida.
        const parCerto = !!candData && dia.diaSemana !== null && diaDaSemana(candData) === dia.diaSemana;
        if (dia.data && okSemana && candSemana && dia.dataInicio >= 0 && !parCerto) {
          // a data estava errada e o nome do dia certo: corrige a DATA
          const novo = diaEMes(candSemana);
          trocas.push({ ini: f.ini + dia.dataInicio, fim: f.ini + dia.dataFim, novo });
          correcoes.push(`data "${f.txt.slice(dia.dataInicio, dia.dataFim)}" → "${novo}" (o dia da semana dito existe na agenda com essa hora)`);
          if (isoSemana) validas.push(isoSemana);
          mencoes.push({ iso: isoSemana, dia: candSemana });
          continue;
        }
        mencoes.push({ iso: null, dia: candData ?? candRel ?? proximas[0] ?? null });
        invalidas.push({ bolha: bi, trecho: f.txt.slice(Math.min(dia.inicio, h.inicio), Math.max(dia.fim, h.fim)).trim() });
      }
    }
    // aplica as correções de data (sem repetir a mesma posição)
    const vistos = new Set<number>();
    for (const t of trocas.sort((a, b) => b.ini - a.ini)) {
      if (vistos.has(t.ini)) continue;
      vistos.add(t.ini);
      texto = texto.slice(0, t.ini) + t.novo + texto.slice(t.fim);
    }
    return texto;
  });

  return { messages, correcoes, invalidas, conferidas, validas, mencoes };
}

/**
 * O horário como se fala com o lead: "quinta-feira, 17 de dezembro, às 5 da tarde ET" ou,
 * em outro fuso, "quinta-feira, 17 de dezembro, às 4 da tarde no seu horário (5 PM ET)".
 */
export function falarHorario(iso: string, fusoLista: string, fusoLead?: string | null): string {
  if (fusoLead && !mesmoFuso(fusoLead, fusoLista, new Date(iso))) {
    const local = rotuloDoSlot(iso, fusoLead);
    const hm = horaMinutoNoFuso(iso, fusoLista);
    if (local && hm) return `${local} no seu horário (${horaEmIngles(hm.h, hm.min)} ${siglaDoFuso(fusoLista)})`;
  }
  const r = rotuloDoSlot(iso, fusoLista);
  return r ? `${r} ${siglaDoFuso(fusoLista)}` : "";
}

/**
 * Oferta determinística de 2 horários reais, espaçados (dias diferentes quando
 * dá), para quando a IA insiste em horário que não existe. Prefere tarde/noite
 * se `preferirTardeNoite`; com `quantoAntes` (H140) são as 2 opções mais próximas.
 * Fala no fuso do lead quando ele é conhecido e diferente do da lista:
 * "quinta-feira, 5 de novembro, às 1 da tarde no seu horário (2 PM ET)".
 */
export function ofertaDeterministica(
  slotsIso: readonly string[],
  fusoLista: string,
  opts: { fusoLead?: string | null; agora?: Date; preferirTardeNoite?: boolean; quantoAntes?: { antecedenciaMin: number } | null } = {},
): string | null {
  const agora = opts.agora ?? new Date();
  const futuros = slotsIso
    .filter((s) => Date.parse(s) > agora.getTime() + 2 * 3600_000)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  let primeiro: string | undefined;
  let segundo: string | null | undefined;
  if (opts.quantoAntes) {
    const o = opcoesMaisProximas(slotsIso, opts.fusoLead ?? fusoLista, { agora, antecedenciaMin: opts.quantoAntes.antecedenciaMin });
    primeiro = o?.primeira;
    segundo = o?.segunda;
  } else {
    const tardeNoite = (iso: string) => (horaMinutoNoFuso(iso, fusoLista)?.h ?? 0) >= 13;
    const pool = opts.preferirTardeNoite && futuros.some(tardeNoite) ? futuros.filter(tardeNoite) : futuros;
    const diaDe = (iso: string) => {
      const y = ymdNoFuso(new Date(iso), fusoLista);
      return `${y.y}-${y.m}-${y.d}`;
    };
    primeiro = pool[0];
    segundo = pool.find((s) => diaDe(s) !== diaDe(pool[0])) ?? pool.find((s) => Date.parse(s) - Date.parse(pool[0]) >= 2 * 3600_000);
  }
  if (!primeiro) return null;
  const a = falarHorario(primeiro, fusoLista, opts.fusoLead);
  const b = segundo ? falarHorario(segundo, fusoLista, opts.fusoLead) : "";
  if (!a) return null;
  return b ? `Tenho ${a} ou ${b}. Qual fica melhor para você?` : `Tenho ${a}. Fica bom para você?`;
}

// ---------------------------------------------------------------------------
// H140: reler o que a gente já ofereceu e montar a oferta do quanto antes
// ---------------------------------------------------------------------------

/**
 * As frases com hora de uma fala nossa, cada uma com o seu dia. A oferta real às vezes separa os
 * dois ("Temos horários para hoje, 17 de dezembro. Que tal às 2 ou às 4?", Alves Cury, 17/12):
 * hora sem dia fica com o último dia dito antes dela ou, se ele só vem depois, com o primeiro.
 * `semDia` é o dia da fala que não diz nenhum ("Consigo sim! Às 2 ou às 6?"); null descarta.
 */
function frasesComDia(texto: string, semDia: string | null): string[] {
  // "7 p.m. ET": sem isto o ponto quebra a frase ali e a hora perde a tarde.
  const frases = texto.replace(/(\d\s*[ap])\.m\.?/giu, "$1m").match(/[^.!?\n]+/g) ?? [];
  const dias = frases.map((f) => lerDias(f).map((d) => f.slice(d.inicio, d.fim)));
  return frases.flatMap((f, i) => {
    if (lerHoras(f).length === 0) return [];
    if (dias[i].length > 0) return [`Tenho ${f.trim()}`];
    const dia = dias.slice(0, i).flat().pop() ?? dias.slice(i + 1).flat()[0] ?? semDia;
    return dia ? [`Tenho ${dia}, ${f.trim()}`] : [];
  });
}

export interface LeituraDasFalas {
  fusoLead?: string | null;
  agora?: Date;
  /** Desfaz o formato de saída da conta (mês/dia) antes da leitura. */
  ler?: (texto: string) => string;
}

/** Cada fala é lida no dia em que saiu, para "hoje" e "amanhã" dela caírem na data certa. */
function relerFala(f: FalaAnterior, slotsIso: readonly string[], fusoLista: string, o: LeituraDasFalas, semDia: string | null) {
  const em = f.em && !isNaN(Date.parse(f.em)) ? new Date(f.em) : (o.agora ?? new Date());
  return conferirOfertasDeHorario(frasesComDia(o.ler ? o.ler(f.texto) : f.texto, semDia), slotsIso, fusoLista, { fusoLead: o.fusoLead, agora: em });
}

/**
 * Horários livres que a gente já ofereceu ao lead. Na dúvida, conta: reconhecer um a mais deixa
 * um horário na lista; reconhecer um a menos faz a gente recusar o próprio convite.
 */
export function horariosJaOferecidos(
  falas: readonly FalaAnterior[],
  slotsIso: readonly string[],
  fusoLista: string,
  opts: LeituraDasFalas = {},
): string[] {
  return [...new Set(falas.flatMap((f) => relerFala(f, slotsIso, fusoLista, opts, "hoje").validas))];
}

/**
 * Da nossa última oferta, os horários ainda livres, na ordem em que foram ditos; null = nenhuma
 * oferta nas falas (da mais nova para a mais velha).
 */
export function ultimaOfertaLivre(
  falas: readonly FalaAnterior[],
  slotsIso: readonly string[],
  fusoLista: string,
  opts: LeituraDasFalas = {},
): string[] | null {
  for (const f of falas) {
    const r = relerFala(f, slotsIso, fusoLista, opts, null);
    if (r.conferidas > 0) return [...new Set(r.validas)];
  }
  return null;
}

/** Uma das opções da nossa última fala: `iso` null = já não está livre. `dia` é o dia dito. */
interface OpcaoLida {
  iso: string | null;
  dia: Ymd;
}

/**
 * H142: as duas opções da nossa última fala, na ordem em que o lead leu; null na dúvida. "A
 * primeira" só tem sentido contra isto, e a ordem errada marca o horário errado. Por isso só vale
 * a oferta sem nada a interpretar: dois horários ligados por "ou", nenhuma outra hora na fala
 * inteira ("o das 6 acabou de ser preenchido, tenho às 8 ou às 9:30"), manhã ou noite ditas e, se
 * o lead está em outro fuso, o horário da conta escrito em cada um ("(6 PM ET)").
 */
export function ordemDaOferta(
  falas: readonly FalaAnterior[],
  slotsIso: readonly string[],
  fusoLista: string,
  opts: LeituraDasFalas = {},
): [OpcaoLida, OpcaoLida] | null {
  const texto = falas[0]?.texto ?? "";
  if (!RE_PISTA_OFERTA.test(texto)) return null;
  const horas = lerHoras(texto);
  // Cada opção tem uma hora, ou duas: "às 5 da tarde no seu horário (6 PM ET)" é um horário só.
  const porOpcao = horas.length / 2;
  if (porOpcao !== 1 && porOpcao !== 2) return null;
  if (horas.some((h) => h.leituras.length > 1)) return null;
  // "Às 5 da tarde, 6 ou 8 da noite" são três opções, e o "6" solto não é lido: ele conta da frase da 1ª hora em diante.
  const inicioDaFrase = texto.slice(0, horas[0].inicio).search(/[^.!?\n]*$/);
  const daFrase = texto.slice(inicioDaFrase, horas[horas.length - 1].fim);
  if (horasDitas(normalizarFala(daFrase)).length !== horas.length) return null;
  if (!/(?<![\p{L}])ou(?![\p{L}])/iu.test(texto.slice(horas[porOpcao - 1].fim, horas[porOpcao].inicio))) return null;
  const { mencoes, correcoes } = relerFala(falas[0], slotsIso, fusoLista, opts, null);
  if (mencoes.length !== horas.length || correcoes.length > 0) return null;
  const opcoes = [mencoes[0], mencoes[porOpcao]];
  if (mencoes.some(({ iso, dia }, i) => !dia || iso !== opcoes[i < porOpcao ? 0 : 1].iso)) return null;
  // "Às 7 ou às 8, ou prefere segunda?" são três opções; "segunda ou terça, às 2 ou às 7", quatro. E em
  // "às 10 de segunda ou às 2 de terça" a hora vai com o dia errado. Nos três sobra um dia sem opção.
  // O dia dito antes, em outra frase ("Quarta não tem."), só conta se a da oferta não diz nenhum.
  const diasDe = (t: string) => lerDias(opts.ler ? opts.ler(t) : t);
  const daOferta = diasDe(texto.slice(inicioDaFrase));
  const dias = daOferta.length > 0 ? daOferta : diasDe(texto);
  const saiu = falas[0].em && !isNaN(Date.parse(falas[0].em)) ? new Date(falas[0].em) : (opts.agora ?? new Date());
  const ehODia = (d: MencaoDia, { dia }: { dia: Ymd | null }) =>
    d.data ? d.data.d === dia!.d && d.data.m === dia!.m
    : d.relativo !== null ? chave(somarDias(ymdNoFuso(saiu, fusoLista), d.relativo), 0, 0) === chave(dia!, 0, 0)
    : d.diaSemana === diaDaSemana(dia!);
  if (dias.some((d) => !opcoes.some((o) => ehODia(d, o)))) return null;
  // "Quinta da semana que vem" sem a data escrita: não dá para saber qual.
  if (!dias.some((d) => d.data) && /que\s+vem|pr[óo]xim[ao]|(?<![\p{L}])outr[ao](?![\p{L}])|seguinte/iu.test(daFrase)) return null;
  // "Antes das 5 ou depois das 7?" pergunta a preferência, não oferece horário.
  if (horas.some((h) => /(?:antes|depois|partir|at[ée])\s+(?:d?[aeo]s?\s*)?$/iu.test(texto.slice(0, h.inicio)))) return null;
  // As duas já saíram da lista, ou são o mesmo horário: não há ordem a contar.
  if (opcoes[0].iso === opcoes[1].iso) return null;
  const noFusoDaConta = (h: MencaoHora) => texto.slice(h.fim).replace(/^[\s,(]+/, "").startsWith(siglaDoFuso(fusoLista));
  const outroFuso = [opts.fusoLead, detectarFusoNoTexto(texto)?.tz].some((tz) => !!tz && !mesmoFuso(tz, fusoLista, new Date(opcoes[0].iso ?? opcoes[1].iso!)));
  if ((outroFuso || RE_SEU_HORARIO.test(texto)) && ![horas[porOpcao - 1], horas[horas.length - 1]].every(noFusoDaConta)) return null;
  return opcoes as [OpcaoLida, OpcaoLida];
}

interface OpcaoDaOrdem {
  fala: string | null;
  iso: string | null;
  segundaFeira: boolean;
}

/** As duas opções da nossa última fala, na ordem em que o lead leu (`fala` e `iso` null = já não está livre). */
export interface OrdemDaOferta {
  opcoes: [OpcaoDaOrdem, OpcaoDaOrdem];
  mesmoDia: boolean;
  /** A 1ª opção é também o primeiro horário da lista do turno? Na Califórnia não: a lista começa às 8 da manhã dele. */
  primeiraDaLista: boolean;
}

/** Só a 1ª cai na segunda-feira: "a segunda" pode ser a 2ª opção ou o dia, e quem sabe é o lead. */
export const segundaAmbigua = ({ opcoes: [a, b] }: OrdemDaOferta): boolean => a.segundaFeira && !b.segundaFeira;

/**
 * As duas opções, uma por linha, com o start_time de cada uma. O nome começa por "1ª opção" porque
 * "a primeira" sozinho o modelo lia como a primeira linha da LISTA (lead da Califórnia, 19/12/2026).
 * Com "a segunda" ambígua nenhuma leva o apelido: só na 1ª, "a segunda opção" também virava dúvida.
 */
export function linhasDaOrdem(ordem: OrdemDaOferta): string {
  const nomes = segundaAmbigua(ordem) ? ["1ª opção", "2ª opção"] : ['1ª opção ("a primeira")', '2ª opção ("a segunda")'];
  return ordem.opcoes.map(({ fala, iso }, i) => `- ${nomes[i]} = ${fala ? `${fala}, start_time ${iso}` : "já não está livre"}`).join("\n");
}

/** O que o turno de um agente do quanto antes sabe sobre a oferta (prompt e guarda). */
export interface QuantoAntes {
  /** A lista começa nesse tanto de minutos depois de agora. */
  antecedenciaMin: number;
  /** As 2 mais próximas, como se fala com o lead (vazio = o turno não tem o que sugerir). */
  opcoes: string[];
  /** Da última oferta, o que ainda está livre, quando difere de `opcoes`; null = nada a lembrar. */
  ultimaOferta: string[] | null;
  /** H142: null = na dúvida. */
  ordem: OrdemDaOferta | null;
  /** ISO do que já oferecemos e ainda está livre. */
  jaOferecidos: readonly string[];
}

/**
 * As opções deste turno. A última oferta vai junto porque as mais próximas mudam a cada meia
 * hora: quem responde "a primeira" escolheu a que leu, não a primeira de agora.
 */
export function montarQuantoAntes(p: {
  slotsIso: readonly string[];
  fusoLista: string;
  fusoLead: string | null;
  antecedenciaMin: number;
  agora: Date;
  falas: readonly FalaAnterior[];
  jaOferecidos: readonly string[];
  ler?: (texto: string) => string;
  /** Turno sem oferta nossa: reunião marcada, remarcação, lead viajando sem dizer até quando. */
  semOferta: boolean;
  /** Mensagem nossa que o lead citou ao responder, se citou. */
  citado?: string;
}): QuantoAntes {
  const base = { antecedenciaMin: p.antecedenciaMin, jaOferecidos: p.jaOferecidos };
  const o = p.semOferta ? null : opcoesMaisProximas(p.slotsIso, p.fusoLead ?? p.fusoLista, { agora: p.agora, antecedenciaMin: p.antecedenciaMin });
  if (!o) return { ...base, opcoes: [], ultimaOferta: null, ordem: null };
  const novas = o.segunda ? [o.primeira, o.segunda] : [o.primeira];
  const leitura = { fusoLead: p.fusoLead, agora: p.agora, ler: p.ler };
  const ultima = ultimaOfertaLivre(p.falas, p.slotsIso, p.fusoLista, leitura);
  const falar = (isos: readonly string[]) => isos.map((s) => falarHorario(s, p.fusoLista, p.fusoLead)).filter(Boolean);
  return {
    ...base,
    opcoes: falar(novas),
    ultimaOferta: ultima && ultima.join() !== novas.join() ? falar(ultima) : null,
    ordem: ordemLidaPeloLead({ ...p, ...leitura }),
  };
}

/** O que o lead acabou de ler: as duas opções e, de antes, o que já oferecemos e ainda está livre. */
export type OfertaLida = Pick<QuantoAntes, "jaOferecidos"> & { ordem: OrdemDaOferta };

/** As duas opções da nossa última fala, como o lead leu; null na dúvida (ver `ordemDaOferta`). */
export function ordemLidaPeloLead(
  p: LeituraDasFalas & { falas: readonly FalaAnterior[]; slotsIso: readonly string[]; fusoLista: string; citado?: string },
): OrdemDaOferta | null {
  // Respondeu citando outra mensagem nossa: "a primeira" é a daquela, e quem entende é o modelo.
  if (p.citado && !normalizarFala(p.falas[0]?.texto ?? "").includes(normalizarFala(p.citado).replace(/\s*(\.{3}|…)$/, ""))) return null;
  const lidas = ordemDaOferta(p.falas, p.slotsIso, p.fusoLista, p);
  return lidas && ordemFalada(lidas, p.slotsIso, p.fusoLista, p.fusoLead ?? null);
}

function ordemFalada([a, b]: [OpcaoLida, OpcaoLida], slotsIso: readonly string[], fusoLista: string, fusoLead: string | null): OrdemDaOferta {
  const opcao = ({ iso, dia }: OpcaoLida): OpcaoDaOrdem => ({ fala: iso && falarHorario(iso, fusoLista, fusoLead), iso, segundaFeira: diaDaSemana(dia) === 1 });
  return {
    opcoes: [opcao(a), opcao(b)],
    mesmoDia: chave(a.dia, 0, 0) === chave(b.dia, 0, 0),
    primeiraDaLista: !!a.iso && slotsIso.every((s) => !(Date.parse(s) < Date.parse(a.iso!))),
  };
}

export { horaFalada };
