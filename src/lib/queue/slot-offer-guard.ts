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
import { escolhaDoLead, ofertaNaMesa } from "@/lib/queue/escolha-curta";
import { normalizarFala, type FalaAnterior } from "@/lib/queue/escolha-de-horario";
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
  /(?:(?<![\p{L}\d])[àa]s\s+)?\b(\d{1,2})(?:(?::(\d{2}))|h(\d{2})?(?![\p{L}\d]))?(\s+e\s+meia(?![\p{L}\d]))?(?:\s*(am|pm|a\.m\.|p\.m\.|da\s+manh[ãa]|da\s+tarde|da\s+noite))?|\b(meio[-\s]dia)\b(\s+e\s+meia(?![\p{L}\d]))?/giu;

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
  /** Cada horário dito, na ordem da fala e sem repetir: ISO, ou null para o que não está na agenda. */
  mencoes: Array<string | null>;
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
  const mencoes: Array<string | null> = [];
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
        // "às 4 no seu horário (5 PM ET)": a hora do parêntese é a mesma, dita no outro fuso.
        const repete = h !== horas[0] && /\(\s*$/.test(f.txt.slice(0, h.inicio));
        const anotar = (iso: string | null) => {
          if (repete && mencoes.length > 0) mencoes[mencoes.length - 1] ??= iso;
          else if (!iso || !mencoes.includes(iso)) mencoes.push(iso);
        };

        const candData = dia.data ? resolverData(dia.data, hoje) : null;
        const isoData = candData ? existe(idx, candData, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        if (isoData) {
          validas.push(isoData);
          anotar(isoData);
          continue;
        }
        const candSemana =
          dia.diaSemana !== null
            ? proximasComDia(dia.diaSemana, hoje).find((c) => existe(idx, c, h.leituras, h.min, fusoTexto, fusoLista, agora)) ?? null
            : null;
        const okSemana = !!candSemana;
        const isoSemana = candSemana ? existe(idx, candSemana, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        const candRel = dia.relativo !== null ? somarDias(hoje, dia.relativo) : null;
        const isoRel = candRel ? existe(idx, candRel, h.leituras, h.min, fusoTexto, fusoLista, agora) : null;
        const okRel = !!isoRel;

        if (!dia.data && (okSemana || okRel)) {
          validas.push((isoSemana || isoRel)!);
          anotar(isoSemana || isoRel);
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
          anotar(isoSemana);
          continue;
        }
        anotar(null);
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
  const frases = texto.match(/[^.!?\n]+/g) ?? [];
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
 * A nossa última oferta, na ordem em que foi dita (null no lugar do horário que já saiu da
 * agenda), e em qual fala ela está, da mais nova (0) para a mais velha; null = nenhuma oferta.
 */
export function ultimaOfertaDita(
  falas: readonly FalaAnterior[],
  slotsIso: readonly string[],
  fusoLista: string,
  opts: LeituraDasFalas = {},
): { opcoes: Array<string | null>; fala: number } | null {
  for (const [fala, f] of falas.entries()) {
    const r = relerFala(f, slotsIso, fusoLista, opts, null);
    if (r.conferidas > 0) return { opcoes: r.mencoes, fala };
  }
  return null;
}

/** O que o turno de um agente do quanto antes sabe sobre a oferta (prompt e guarda). */
export interface QuantoAntes {
  /** A lista começa nesse tanto de minutos depois de agora. */
  antecedenciaMin: number;
  /** As 2 mais próximas, como se fala com o lead (vazio = o turno não tem o que sugerir). */
  opcoes: string[];
  /** Da última oferta, o que ainda está livre, quando difere de `opcoes`; null = nada a lembrar. */
  ultimaOferta: string[] | null;
  /** ISO do que já oferecemos e ainda está livre. */
  jaOferecidos: readonly string[];
  /**
   * H142: o horário da nossa oferta que o lead acabou de escolher pela posição ou com um "pode
   * ser". `iso` null = escolheu um que já saiu da agenda; null = não é uma escolha dessas.
   */
  escolha: { iso: string | null; falado: string } | null;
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
  /** O que o lead escreveu neste turno, sem a mensagem citada (vazio em turno proativo). */
  mensagem?: string;
  /** A mensagem nossa que ele citou ao responder, se citou. */
  citado?: string;
}): QuantoAntes {
  const vazio = { antecedenciaMin: p.antecedenciaMin, jaOferecidos: p.jaOferecidos, opcoes: [], ultimaOferta: null, escolha: null };
  if (p.semOferta) return vazio;
  const falar = (isos: readonly string[]) => isos.map((s) => falarHorario(s, p.fusoLista, p.fusoLead)).filter(Boolean);
  const dita = ultimaOfertaDita(p.falas, p.slotsIso, p.fusoLista, { fusoLead: p.fusoLead, agora: p.agora, ler: p.ler });
  // Respondeu citando outra mensagem nossa: a posição é a daquela, e quem lê é o modelo.
  const citouOutra = !!p.citado && !!dita && !normalizarFala(p.falas[dita.fala].texto).includes(normalizarFala(p.citado).slice(0, 40));
  const escolhido = citouOutra ? null : escolhaDoLead(p.mensagem ?? "", ofertaNaMesa(dita, p.falas), p);
  const escolha = escolhido && { iso: escolhido.iso, falado: escolhido.iso ? falarHorario(escolhido.iso, p.fusoLista, p.fusoLead) : "" };
  const o = opcoesMaisProximas(p.slotsIso, p.fusoLead ?? p.fusoLista, { agora: p.agora, antecedenciaMin: p.antecedenciaMin });
  if (!o) return { ...vazio, escolha };
  const novas = o.segunda ? [o.primeira, o.segunda] : [o.primeira];
  const livres = dita?.opcoes.filter((s): s is string => s !== null) ?? null;
  return { ...vazio, opcoes: falar(novas), ultimaOferta: livres && livres.join() !== novas.join() ? falar(livres) : null, escolha };
}

export { horaFalada };
