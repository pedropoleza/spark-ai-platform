/**
 * Guardas de agenda do turno lead-facing, aplicadas na resposta do modelo ANTES
 * de executar ações e enviar (H115, caso Alves Cury 03/11/2026). Compartilhado
 * entre o queue-processor e o laboratório (/api/agents/test), para o teste
 * medir o mesmo que roda em produção.
 *
 * 1. Oferta de horário: cada "dia + hora" do texto tem que existir na agenda do
 *    turno (ver slot-offer-guard.ts). Data errada com o dia da semana certo é
 *    corrigida na hora; oferta inventada faz o turno ser refeito 1 vez com a
 *    lista; se insistir, a bolha vira a oferta determinística (ou a frase sai,
 *    quando o turno não tem horário nenhum).
 * 2. Fuso no agendamento: se o lead disse a hora junto do fuso, estado ou
 *    cidade dele ("sexta 2 PM DE AUSTIN"), o start_time do book/reschedule tem
 *    que cair nessa hora NAQUELE fuso. Senão, refaz 1 vez explicando a
 *    conversão; se insistir, NÃO agenda e pergunta ao lead confirmando os dois
 *    fusos. Agendar errado é pior que confirmar.
 * 3. Conversão de fuso na oferta (H130, chamado 548): "X no seu horário (Y ET)" é
 *    conferido par a par e corrigido (ver conversao-fuso-guard.ts), antes de 1.
 * 4. Mover reunião (H129, chamado 527): quem já tem reunião marcada só tem a
 *    agenda mexida quando ELE escolheu o horário novo (escolha-de-horario.ts). Sem
 *    escolha a ação sai do turno; se o texto afirma a mudança, refaz 1 vez e, se
 *    insistir, vira pergunta.
 * 5. Marcar o que ninguém combinou (H145): depois de oferecer dois horários, o agente do quanto
 *    antes só marca um terceiro se o lead pediu. "A primeira" de um lead da Califórnia virava o
 *    primeiro horário da LISTA, 8 da manhã dele, que ele nunca leu. Refaz 1 vez com as duas
 *    opções; se insistir, não marca e pergunta.
 */

import type { AIResponse, AIAction } from "@/types/ai";
import { coerceStartTimeToTimezone, isSameSlotInstant } from "@/lib/ai/slot-guard";
import { datasOferecidasNaAusencia, type Ausencia } from "@/lib/queue/ausencia-lead";
import { conferirConversaoDeFuso } from "@/lib/queue/conversao-fuso-guard";
import { falaDeRecusa, leadEscolheuHorario, leadPediuOutroHorario, relogioDaConta, relogioNoFuso, type FalaAnterior } from "@/lib/queue/escolha-de-horario";
import { lerDatas } from "@/lib/queue/datas-lead";
import { conferirOfertasDeHorario, falarHorario, lerDias, lerHoras, linhasDaOrdem, ofertaDeterministica, type QuantoAntes } from "@/lib/queue/slot-offer-guard";
import {
  diferencaMinutos,
  fusoNaFalaDoLead,
  lugarNaFalaDoLead,
  horaEmIngles,
  horaFalada,
  horaMinutoNoFuso,
  horariosCitados,
  mesmoFuso,
  nomeDoFuso,
  siglaDoFuso,
} from "@/lib/queue/lead-timezone";
import { rotuloDoSlot } from "@/lib/queue/lead-day-guard";
import { horaDaRotina, horaMinimaDita, perguntaDaRotina, rotinaLigada, type RotinaDoLead } from "@/lib/queue/rotina-lead";
import { HORA_MINIMA_NO_LEAD } from "@/lib/queue/quanto-antes";

export interface AgendaGuardInput {
  resposta: AIResponse;
  /** Horários reais do turno (ISO). undefined = agente sem agenda: nada a conferir. */
  slotsIso: string[] | undefined;
  /** Fuso em que a lista foi gerada (o da conta). */
  fusoLista: string;
  /** Fuso do lead, quando conhecido. */
  fusoLead: string | null;
  /** O que o lead escreveu neste turno (vazio em turno proativo). */
  mensagemDoLead: string;
  /** Conversa já agendada e o turno não reagenda: não confere oferta (citar a reunião marcada é legítimo). */
  pularOferta: boolean;
  preferirTardeNoite?: boolean;
  /** H140: o agente oferece as opções mais próximas. H145: `ordem` são as duas que o lead acabou de ler. */
  quantoAntes?: (Pick<QuantoAntes, "antecedenciaMin" | "jaOferecidos"> & Partial<Pick<QuantoAntes, "ordem">>) | null;
  agora?: Date;
  /**
   * H129: reunião FUTURA do lead, a que uma ação de agenda moveria. Só é consultada
   * quando o turno traz ação de agenda. Ausente = guarda 4 desligada.
   */
  reuniaoMarcada?: () => Promise<{ inicioIso: string } | null>;
  /** O que saiu para o lead antes deste turno, da mais nova para a mais velha. */
  falasAnteriores?: readonly FalaAnterior[];
  /** Mensagem nossa que o lead citou ao responder. */
  citadoPeloLead?: string;
  /**
   * H128: dias em que o lead disse que está fora. A lista (`slotsIso`) já vem sem
   * eles; aqui serve para explicar o refazer e pegar data oferecida sem hora.
   */
  ausencia?: { ausencias: readonly Ausencia[]; tz: string; rotulo: string; rotina?: RotinaDoLead | null } | null;
  /** Refaz o turno com uma diretiva extra; null = falhou. */
  regenerar: (diretiva: string) => Promise<AIResponse | null>;
}

export interface AgendaGuardResult {
  resposta: AIResponse;
  notas: string[];
  regenerou: boolean;
  /** Oferta trocada pela determinística ou frase removida. */
  ofertaSubstituida: boolean;
  /** Agendamento retirado: o fuso não batia, ou o lead não leu nem pediu o horário (H145). */
  agendamentoRetirado: boolean;
  /** H129: reunião que ia ser movida sem o lead escolher (a ação saiu do turno). */
  movimentoRetirado: { reuniao: string; tentou: string[] } | null;
  ofertasInvalidas: string[];
}

function bolhas(r: AIResponse): string[] {
  if (Array.isArray(r.message)) return r.message.filter((m): m is string => typeof m === "string");
  return r.message ? [String(r.message)] : [];
}

function acoesDeAgenda(r: AIResponse): AIAction[] {
  return (r.actions || []).filter((a) => (a.type === "book_appointment" || a.type === "reschedule_appointment") && !!a.start_time);
}

interface FusoErrado {
  acao: AIAction;
  /** Fuso do lead (o que ele citou) e a hora que ele disse. */
  tzLead: string;
  origem: string;
  h: number;
  min: number;
  trecho: string;
}

interface Diagnostico {
  messages: string[];
  /** Conversões de fuso corrigidas no texto (H130). */
  conversoes: string[];
  correcoes: string[];
  invalidas: Array<{ bolha: number; trecho: string }>;
  fusoErrado: FusoErrado | null;
  /**
   * Horários válidos oferecidos cedo demais no fuso do lead sem ele pedir: de MANHÃ para o
   * agente de tarde/noite, antes das 9h para o agente do quanto antes (H140).
   */
  manhaDoLead: string[];
}

/**
 * O erro clássico do fuso: o lead disse "2 PM de Austin" e o agendamento caiu
 * às 2 PM do fuso da LISTA (ET), não às 2 PM do fuso DELE. Só acusa quando a
 * hora agendada bate com o número que o lead disse lido no fuso da lista e NÃO
 * bate lido no fuso dele: nada de falso positivo com outras horas da mensagem.
 */
function fusoDoAgendamento(r: AIResponse, input: AgendaGuardInput): FusoErrado | null {
  const fuso = fusoNaFalaDoLead(input.mensagemDoLead);
  if (!fuso || mesmoFuso(fuso.tz, input.fusoLista, input.agora ?? new Date())) return null;
  const horas = horariosCitados(input.mensagemDoLead);
  if (horas.length === 0) return null;
  for (const acao of acoesDeAgenda(r)) {
    const noLead = horaMinutoNoFuso(acao.start_time!, fuso.tz);
    const naLista = horaMinutoNoFuso(acao.start_time!, input.fusoLista);
    if (!noLead || !naLista) continue;
    const bateNoLead = horas.some((x) => x.leituras.includes(noLead.h) && x.min === noLead.min);
    const citada = horas.find((x) => x.leituras.includes(naLista.h) && x.min === naLista.min);
    if (!bateNoLead && citada) {
      return { acao, tzLead: fuso.tz, origem: fuso.origem, h: naLista.h, min: naLista.min, trecho: citada.trecho };
    }
  }
  return null;
}

// "antes das 9", "antes do trabalho": também é pedir cedo.
const RE_PEDIU_CEDO = /(?<![\p{L}])(?:manh[ãa]|cedo|madrugada|antes\s+d(?:o|a|as))(?![\p{L}])|\d\s*a\.?m(?![\p{L}])/iu;

/**
 * H140: quem oferece o quanto antes pode oferecer manhã, mas 9h no leste é 6h na Califórnia. A
 * hora que o lead disse ("sexta às 8") ou que já estava na mesa não é a IA escolhendo cedo demais.
 */
function cedoDemais(validas: readonly string[], input: AgendaGuardInput, fusoLead: string): string[] {
  if (RE_PEDIU_CEDO.test(input.mensagemDoLead || "")) return [];
  const ditas = horariosCitados(input.mensagemDoLead);
  return validas.filter((iso) => {
    const hm = horaMinutoNoFuso(iso, fusoLead);
    if (!hm || hm.h >= HORA_MINIMA_NO_LEAD || input.quantoAntes?.jaOferecidos.includes(iso)) return false;
    return !ditas.some((x) => x.leituras.includes(hm.h) && x.min === hm.min);
  });
}

function diagnosticar(r: AIResponse, input: AgendaGuardInput): Diagnostico {
  // O cadastro diz um estado e o lead acabou de citar outro: na dúvida não se afirma conversão.
  const lugar = lugarNaFalaDoLead(input.mensagemDoLead);
  const fusoEmDuvida = !!lugar && !!input.fusoLead && !mesmoFuso(lugar.tz, input.fusoLead, input.agora ?? new Date());
  const fuso = conferirConversaoDeFuso(bolhas(r), {
    fusoLista: input.fusoLista,
    fusoLead: fusoEmDuvida ? null : input.fusoLead,
    slotsIso: input.slotsIso,
    agora: input.agora,
  });
  const msgs = fuso.messages;
  let messages = msgs;
  let correcoes: string[] = [];
  let invalidas: Array<{ bolha: number; trecho: string }> = [];
  let manhaDoLead: string[] = [];
  const agendando = acoesDeAgenda(r).length > 0;
  if (input.slotsIso !== undefined && (!input.pularOferta || agendando)) {
    const g = conferirOfertasDeHorario(msgs, input.slotsIso, input.fusoLista, {
      fusoLead: input.fusoLead,
      agora: input.agora,
    });
    messages = g.messages;
    correcoes = g.correcoes;
    invalidas = g.invalidas;
    if (input.ausencia) {
      for (const x of datasOferecidasNaAusencia(messages, input.ausencia.ausencias, input.ausencia.tz, input.agora ?? new Date())) {
        if (!invalidas.some((i) => i.bolha === x.bolha && i.trecho.includes(x.trecho))) invalidas.push(x);
      }
    }
    // H121 (laboratório 04/11, lead da Califórnia): "tarde ou noite" vale no relógio
    // do LEAD. Oferta de manhã no fuso dele, sem ele ter pedido manhã, refaz 1x.
    const pediuManha = /manh[ãa]|cedo|am|\d\s*a\.?m\.?/i.test(input.mensagemDoLead || "");
    if (input.preferirTardeNoite && input.fusoLead && !pediuManha && !agendando) {
      manhaDoLead = g.validas.filter((iso) => (horaMinutoNoFuso(iso, input.fusoLead!)?.h ?? 12) < 12);
    }
    if (input.quantoAntes && input.fusoLead && !agendando) manhaDoLead = cedoDemais(g.validas, input, input.fusoLead);
  }
  return { messages, conversoes: fuso.correcoes, correcoes, invalidas, fusoErrado: fusoDoAgendamento(r, input), manhaDoLead };
}

/** A hora que o lead disse, no fuso dele, convertida para o fuso da lista. */
function convertida(f: FusoErrado, fusoLista: string, agora: Date): { h: number; min: number } {
  const total = f.h * 60 + f.min + diferencaMinutos(f.tzLead, fusoLista, agora);
  const t = ((total % 1440) + 1440) % 1440;
  return { h: Math.floor(t / 60), min: t % 60 };
}

// ---------------------------------------------------------------------------
// H129: mover reunião sem o lead escolher
// ---------------------------------------------------------------------------

interface MoverSemEscolha {
  acoes: AIAction[];
  reuniaoIso: string;
}

/** O horário que seria gravado é o da reunião que já existe? (o offset do modelo não vale, H66) */
function mesmoHorarioDaReuniao(startIso: string, reuniaoIso: string, input: AgendaGuardInput): boolean {
  const instante = Date.parse(reuniaoIso);
  if (isNaN(instante)) return false;
  if (Math.abs(Date.parse(startIso) - instante) < 60_000) return true;
  const a = relogioDaConta(startIso, input.fusoLista, input.slotsIso);
  const b = relogioNoFuso(new Date(instante), input.fusoLista);
  return !!a && a.y === b.y && a.m === b.m && a.d === b.d && a.h === b.h && a.min === b.min;
}

/**
 * Ações de agenda que moveriam a reunião existente para um horário que o lead não
 * escolheu. Repetir o horário que ele já tem não move nada e passa.
 */
async function moverSemEscolha(
  r: AIResponse,
  input: AgendaGuardInput,
  reuniao: () => Promise<{ inicioIso: string } | null>,
): Promise<MoverSemEscolha | null> {
  const acoes = acoesDeAgenda(r);
  if (acoes.length === 0) return null;
  const marcada = await reuniao();
  if (!marcada) return null;
  const ruins = acoes.filter(
    (a) =>
      !mesmoHorarioDaReuniao(a.start_time!, marcada.inicioIso, input) &&
      !leadEscolheuHorario({
        mensagem: input.mensagemDoLead,
        citado: input.citadoPeloLead,
        startIso: a.start_time!,
        fusoLista: input.fusoLista,
        fusoLead: input.fusoLead,
        falasAnteriores: input.falasAnteriores || [],
        slotsIso: input.slotsIso,
        reuniaoIso: marcada.inicioIso,
        agora: input.agora ?? new Date(),
      }).escolheu,
  );
  return ruins.length > 0 ? { acoes: ruins, reuniaoIso: marcada.inicioIso } : null;
}

const PARA_MARCAR_CERTINHO = "Só para eu marcar certinho:";

/** A nossa última fala já foi a pergunta da H145? (a da guarda 2 começa igual e segue com a hora) */
const jaPerguntamosQual = (input: AgendaGuardInput) =>
  new RegExp(`^${PARA_MARCAR_CERTINHO} (?:qual|das duas|posso)`, "m").test(input.falasAnteriores?.[0]?.texto ?? "");

/** O start_time como o executor vai gravar: vale a hora escrita, não o offset do modelo (H66). */
const comoVaiGravar = (a: AIAction, input: AgendaGuardInput): string =>
  coerceStartTimeToTimezone(a.start_time!, input.fusoLista, [...(input.slotsIso ?? [])]).iso;

const estaNaLista = (iso: string, input: AgendaGuardInput) => !!input.slotsIso?.some((s) => isSameSlotInstant(iso, s));

/**
 * H145: ações que marcariam um horário que não é nenhum dos dois que o lead acabou de ler, sem ele
 * ter pedido. Com reunião já marcada quem decide é a guarda 4.
 */
async function marcarSemCombinar(
  r: AIResponse,
  input: AgendaGuardInput,
  reuniao: () => Promise<{ inicioIso: string } | null>,
): Promise<AIAction[]> {
  if (!input.quantoAntes?.ordem) return [];
  const { ordem, jaOferecidos } = input.quantoAntes;
  const opcoesIso = ordem.opcoes.flatMap((o) => (o.iso ? [o.iso] : []));
  const ruins = acoesDeAgenda(r).filter((a) => {
    const gravado = comoVaiGravar(a, input);
    const eEste = (iso: string) => isSameSlotInstant(gravado, iso);
    if (opcoesIso.some(eEste)) return false;
    // Já perguntamos e ele insiste em hora que não existe: quem responde isso é o executor (H58).
    if (jaPerguntamosQual(input) && !estaNaLista(gravado, input)) return false;
    return !leadPediuOutroHorario({
      mensagem: input.mensagemDoLead,
      startIso: a.start_time!,
      fusoLista: input.fusoLista,
      // "3 da tarde, horário de Nova York": o fuso que ele disse agora vale mais que o da conversa.
      fusoLead: fusoNaFalaDoLead(input.mensagemDoLead)?.tz ?? input.fusoLead,
      slotsIso: input.slotsIso,
      opcoesIso,
      jaOferecido: jaOferecidos.some(eEste),
      agora: input.agora ?? new Date(),
    });
  });
  return ruins.length > 0 && !(await reuniao()) ? ruins : [];
}

/**
 * A pergunta que sai no lugar do agendamento retirado: as duas opções de novo, para o lead escolher.
 * Se ela já saiu, a seguinte põe na frente dele o horário que a IA entendeu, e um "sim" resolve.
 */
function perguntaDaOrdem(barrado: AIAction, input: AgendaGuardInput): string {
  const gravado = comoVaiGravar(barrado, input);
  if (jaPerguntamosQual(input) && estaNaLista(gravado, input)) {
    return `${PARA_MARCAR_CERTINHO} posso confirmar ${falarHorario(gravado, input.fusoLista, input.fusoLead)}?`;
  }
  const livres = input.quantoAntes!.ordem!.opcoes.flatMap((o) => (o.fala ? [o.fala] : []));
  const pergunta = livres.length > 1 ? `qual fica melhor, ${livres.join(" ou ")}?` : `das duas opções, ainda está livre ${livres[0]}. Posso confirmar?`;
  return `${PARA_MARCAR_CERTINHO} ${pergunta} Se preferir outro, me diga o dia e a hora.`;
}

/** Alguma bolha dá um horário como fechado, sem perguntar? */
const daPorMarcado = (bs: readonly string[]) =>
  bs.some((b) => citaHorario(b) && frasesDe(b).some((f) => !f.includes("?") && RE_AFIRMA.test(f)));

const RE_AFIRMA =
  /(?<![\p{L}])(?:fechad[oa]|fechei|agendad[oa]|marcad[oa]|confirmad[oa]|confirmei|agendei|agendando|marquei|ficou|fica\s+(?:para|pra)|vou\s+(?:confirmar|agendar|registrar|passar|marcar)|prontinho|te\s+coloco)(?![\p{L}])/iu;
const RE_AFIRMA_MUDANCA =
  /(?<![\p{L}])(?:remarquei|reagendei|remarcad[oa]|reagendad[oa]|remarco|reagendo|mudei|transferi|adiei|vou\s+(?:remarcar|reagendar|mudar)|te\s+(?:reagendo|remarco))(?![\p{L}])/iu;

interface ReuniaoDoLead {
  iso: string;
  fusoLista: string;
  fusoLead: string | null;
  agora: Date;
  /** O lead disse que não vai: "pronto, confirmado" já é falar de outra. */
  recusou: boolean;
}

const frasesDe = (b: string): string[] => b.match(/[^.!?\n]+[.!?]*/g) || [];

const citaHorario = (b: string) => lerDatas(b).length > 0 || lerHoras(b).length > 0;

/** A bolha só cita o dia e a hora da reunião que já existe ("te esperamos na quinta às 4")? */
function soFalaDaReuniao(b: string, r: ReuniaoDoLead): boolean {
  const horas = lerHoras(b);
  const dias = lerDias(b);
  if (horas.length + dias.length === 0) return false;
  const relogios = [r.fusoLista, r.fusoLead].filter((x): x is string => !!x).map((tz) => {
    const hm = horaMinutoNoFuso(r.iso, tz);
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(r.iso));
    const h = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(r.agora);
    const dia = (q: Intl.DateTimeFormatPart[]) => {
      const g = (t: string) => parseInt(q.find((x) => x.type === t)?.value || "0", 10);
      return { utc: Date.UTC(g("year"), g("month") - 1, g("day")), d: g("day"), m: g("month") };
    };
    return { hm, dia: dia(p), hoje: dia(h) };
  });
  return (
    horas.every((x) => relogios.some((k) => !!k.hm && x.leituras.includes(k.hm.h) && x.min === k.hm.min)) &&
    dias.every((x) =>
      relogios.some((k) =>
        x.data ? x.data.d === k.dia.d && x.data.m === k.dia.m
        : x.diaSemana !== null ? x.diaSemana === new Date(k.dia.utc).getUTCDay()
        : x.relativo === Math.round((k.dia.utc - k.hoje.utc) / 86_400_000),
      ),
    )
  );
}

/** Alguma frase (que não é pergunta) dá a mudança como feita? */
function bolhaAfirmaMudanca(b: string, r: ReuniaoDoLead): boolean {
  if (soFalaDaReuniao(b, r)) return false;
  return frasesDe(b).some(
    (f) => !f.includes("?") && (RE_AFIRMA_MUDANCA.test(f) || (RE_AFIRMA.test(f) && (r.recusou || citaHorario(b)))),
  );
}

function afirmaMudanca(bs: readonly string[], r: ReuniaoDoLead): boolean {
  if (bs.some((b) => bolhaAfirmaMudanca(b, r))) return true;
  return !bs.some((b) => b.includes("?")) && bs.some((b) => citaHorario(b) && !soFalaDaReuniao(b, r));
}

/** Troca as bolhas que afirmam a mudança pela pergunta; as outras ficam. */
function perguntarNoLugar(bs: readonly string[], pergunta: string, r: ReuniaoDoLead): string[] {
  const out: string[] = [];
  let posta = false;
  for (const b of bs) {
    if (!bolhaAfirmaMudanca(b, r) && !(citaHorario(b) && !b.includes("?") && !soFalaDaReuniao(b, r))) {
      out.push(b);
      continue;
    }
    if (!posta) out.push(pergunta);
    posta = true;
  }
  if (!posta) out.push(pergunta);
  return out;
}

/** A oferta que o código faria neste turno, na preferência do agente. */
function ofertaDoTurno(input: AgendaGuardInput): string | null {
  if ((input.slotsIso || []).length === 0) return null;
  const oferecer = (slots: readonly string[]) =>
    ofertaDeterministica(slots, input.fusoLista, {
      fusoLead: input.fusoLead,
      agora: input.agora,
      preferirTardeNoite: input.preferirTardeNoite,
      quantoAntes: input.quantoAntes,
    });
  const desde = soDepoisDe(input);
  if (desde === null) return oferecer(input.slotsIso!);
  // H152: ele acabou de dizer "só depois das 7". Sem nada depois disso, sai o mais tarde que existe.
  const tz = fusoNaFalaDoLead(input.mensagemDoLead)?.tz ?? input.fusoLead ?? input.fusoLista;
  const minuto = (iso: string) => ((hm) => (hm ? hm.h * 60 + hm.min : 0))(horaMinutoNoFuso(iso, tz));
  const servem = input.slotsIso!.filter((s) => minuto(s) >= desde);
  const boa = servem.length > 0 ? oferecer(servem) : null;
  if (boa) return boa;
  const limite = (input.agora ?? new Date()).getTime() + Math.max(input.quantoAntes?.antecedenciaMin ?? 0, 120) * 60_000;
  const futuros = input.slotsIso!.filter((s) => Date.parse(s) > limite).sort((a, b) => Date.parse(a) - Date.parse(b));
  if (futuros.length === 0) return oferecer(input.slotsIso!);
  const maisTarde = futuros.reduce((a, b) => (minuto(b) > minuto(a) ? b : a));
  const hora = horaDaRotina(desde);
  return `${hora[0].toUpperCase()}${hora.slice(1)} a agenda não tem vaga. O mais tarde que eu tenho é ${falarHorario(maisTarde, input.fusoLista, input.fusoLead)}. Esse dá para você?`;
}

/** "Só depois das 7 da noite" dito neste turno, em minutos do dia no relógio dele (H152). */
const soDepoisDe = (input: AgendaGuardInput) => (rotinaLigada() ? horaMinimaDita(input.mensagemDoLead) : null);

/** "Qual fica melhor?" solto: a oferta do código já termina com a pergunta. */
const SO_A_PERGUNTA = /^\s*(?:e\s+)?qual\s+(?:del[ea]s\s+|dos\s+dois\s+|das\s+duas\s+)?(?:fica|funciona|[ée]|prefere)[^.!?]{0,30}\?\s*$/iu;

function opcoesReais(input: AgendaGuardInput, max = 6): string {
  const agora = input.agora ?? new Date();
  const futuros = (input.slotsIso || []).filter((s) => Date.parse(s) > agora.getTime()).sort((a, b) => Date.parse(a) - Date.parse(b));
  const porDia = new Map<string, string[]>();
  for (const iso of futuros) {
    const r = rotuloDoSlot(iso, input.fusoLista);
    if (!r) continue;
    const [dia, hora] = r.split(", às ");
    const lista = porDia.get(dia) || [];
    if (lista.length < 4) lista.push(hora);
    porDia.set(dia, lista);
    if (porDia.size > max) break;
  }
  return [...porDia.entries()].slice(0, max).map(([d, hs]) => `${d}: ${hs.join(", ")}`).join("; ");
}

export async function aplicarGuardasDeAgenda(input: AgendaGuardInput): Promise<AgendaGuardResult> {
  const notas: string[] = [];
  let resposta: AIResponse = { ...input.resposta };
  let diag = diagnosticar(resposta, input);
  if (diag.conversoes.length > 0) notas.push(...diag.conversoes.map((c) => `fuso: ${c}`));
  if (diag.correcoes.length > 0) notas.push(...diag.correcoes.map((c) => `oferta: ${c}`));
  resposta.message = diag.messages;

  // H129: a reunião é buscada no máximo 1 vez por turno, e só se houver ação de agenda.
  let reuniaoMemo: Promise<{ inicioIso: string } | null> | null = null;
  const reuniao = () => (reuniaoMemo ??= input.reuniaoMarcada ? input.reuniaoMarcada().catch(() => null) : Promise.resolve(null));
  const rotulo = (iso: string) => `${rotuloDoSlot(iso, input.fusoLista) ?? iso} ${siglaDoFuso(input.fusoLista)}`;
  const recusou = falaDeRecusa(input.mensagemDoLead);
  let mover = await moverSemEscolha(resposta, input, reuniao);
  const moverInicial = mover;
  // Conversa agendada: o horário do texto só foi conferido porque havia ação. Se a ação
  // vai sair, quem trata o texto é esta guarda (senão sobra oferta nova para quem disse "ok").
  const semOfertaDaAcao = (d: Diagnostico): Diagnostico => (input.pularOferta ? { ...d, invalidas: [] } : d);
  if (mover) diag = semOfertaDaAcao(diag);
  const reuniaoDoLead: ReuniaoDoLead | null = mover
    ? { iso: mover.reuniaoIso, fusoLista: input.fusoLista, fusoLead: input.fusoLead, agora: input.agora ?? new Date(), recusou }
    : null;
  const tirarMovimento = () => {
    if (!mover) return;
    const ruins = new Set(mover.acoes);
    resposta.actions = (resposta.actions || []).filter((x) => !ruins.has(x));
    if (recusou && resposta.conversation_status === "booked") resposta.conversation_status = "active";
  };
  // O texto já pergunta ou oferece (só a ação estava errada): a ação sai e o texto fica.
  if (mover && reuniaoDoLead && !afirmaMudanca(bolhas(resposta), reuniaoDoLead)) {
    tirarMovimento();
    notas.push("reunião não movida: o lead não escolheu o horário (a ação saiu, o texto não afirmava a mudança)");
    mover = null;
  }

  let semCombinar = await marcarSemCombinar(resposta, input, reuniao);
  const barrado: AIAction | undefined = semCombinar[0];

  let regenerou = false;
  if (diag.invalidas.length > 0 || diag.fusoErrado || diag.manhaDoLead.length > 0 || mover || semCombinar.length > 0) {
    const partes: string[] = [];
    if (diag.manhaDoLead.length > 0 && diag.invalidas.length === 0) {
      const maisProximas = input.quantoAntes ? ofertaDoTurno(input) : null;
      partes.push(
        input.quantoAntes
          ? `você ofereceu horário antes das ${HORA_MINIMA_NO_LEAD} da manhã no horário do lead.${maisProximas ? ` As opções mais próximas para ele são: "${maisProximas}"` : " Ofereça os mais próximos a partir das 9 da manhã no horário DELE."}`
          : `você ofereceu horário de MANHÃ no horário do lead (${diag.manhaDoLead.length} opção ou opções). Ofereça 2 horários de TARDE ou NOITE no horário DELE (o que está entre parênteses na lista), sem pedir preferência.`,
      );
    }
    if (diag.invalidas.length > 0) {
      const semHorario = (input.slotsIso || []).length === 0;
      const citados = `"${diag.invalidas.map((i) => i.trecho).join('", "')}"`;
      const rotina = input.ausencia?.rotina;
      const fora = rotina
        ? ` O lead disse: ${input.ausencia!.rotulo}. Não ofereça nem cite outro dia ou outra hora.`
        : input.ausencia
          ? ` O lead disse que está fora ou indisponível ${input.ausencia.rotulo}: não ofereça nem cite horário dentro desse período.`
          : "";
      const paraEle = soDepoisDe(input) !== null ? ofertaDoTurno(input) : null;
      partes.push(
        semHorario
          ? `você citou dia e hora (${citados}), mas NESTE turno não há horário liberado na agenda. NÃO cite dia nem hora; ${
              rotina
                ? `diga, com as suas palavras: "${perguntaDaRotina(rotina)}"`
                : input.ausencia ? "diga em 1 frase que tudo bem e pergunte qual dia e período ficam bons depois disso." : "siga as instruções sobre o próximo passo."
            }${fora}`
          : `você ofereceu horário que NÃO existe na agenda: ${citados}.${fora} Ofereça SOMENTE horários da lista HORÁRIOS DISPONÍVEIS, copiando dia da semana, data e hora exatamente. Horários reais: ${opcoesReais(input)}.${paraEle ? ` Para o que ele acabou de pedir: "${paraEle}"` : ""}`,
      );
    }
    if (diag.fusoErrado) {
      const f = diag.fusoErrado;
      const c = convertida(f, input.fusoLista, input.agora ?? new Date());
      partes.push(
        `o lead pediu "${f.trecho}" no fuso DELE (${f.origem}, ${siglaDoFuso(f.tzLead)}), que é ${horaEmIngles(c.h, c.min)} ${siglaDoFuso(input.fusoLista)}. O seu agendamento caiu em ${horaEmIngles(f.h, f.min)} ${siglaDoFuso(input.fusoLista)}, uma hora diferente. Agende ${horaEmIngles(c.h, c.min)} ${siglaDoFuso(input.fusoLista)} se estiver na lista; se não estiver, diga que esse horário não está livre e ofereça os mais próximos. Ao confirmar, fale no horário do lead com o ${siglaDoFuso(input.fusoLista)} entre parênteses.`,
      );
    }
    if (mover) {
      partes.push(
        `o lead tem reunião marcada para ${rotulo(mover.reuniaoIso)} e NÃO escolheu outro horário: quem escolheu ${mover.acoes.map((a) => rotulo(a.start_time!)).join(" e ")} foi você. NESTE turno NÃO mexa na agenda: sem reschedule_appointment, sem book_appointment, e sem dizer que remarcou, fechou, agendou ou confirmou. ${
          recusou
            ? "Ele avisou que não vai ou não pode: diga em 1 frase que tudo bem e pergunte se prefere outro dia ou se quer deixar para depois."
            : "Responda o que ele disse e, se ele quiser mudar, pergunte o dia e a hora."
        } Se oferecer horário, no máximo 2 da lista e como PERGUNTA. A agenda só muda quando ele disser qual horário quer.`,
      );
    }
    if (semCombinar.length > 0) {
      partes.push(
        `você agendou ${semCombinar.map((a) => rotulo(a.start_time!)).join(" e ")}, e esse horário o lead não leu nem pediu. O que ele acabou de ler, nesta ordem:
${linhasDaOrdem(input.quantoAntes!.ordem!)}
Se ele escolheu uma das duas, o horário é o start_time dela, e para agendar valem as mesmas regras de antes. Se ele pediu outra coisa, NÃO agende neste turno: ofereça no máximo 2 horários da lista, como pergunta.`,
      );
    }
    const nova = await input.regenerar(`[SISTEMA: ${partes.join(" ")} Mesmo formato JSON.]`);
    if (nova) {
      regenerou = true;
      const d2 = diagnosticar(nova, input);
      notas.push(
        `refeito: ${diag.invalidas.length} oferta(s) inválida(s)${diag.fusoErrado ? " + fuso do agendamento" : ""}${diag.manhaDoLead.length ? (input.quantoAntes ? " + cedo demais no horário do lead" : " + manhã no horário do lead") : ""}${mover ? " + reunião movida sem o lead escolher" : ""}${semCombinar.length > 0 ? ` + ${semCombinar.map((a) => rotulo(a.start_time!)).join(" e ")}, que o lead não leu nem pediu` : ""}`,
      );
      resposta = { ...nova, message: d2.messages };
      if (d2.conversoes.length > 0) notas.push(...d2.conversoes.map((c) => `fuso (refeito): ${c}`));
      if (d2.correcoes.length > 0) notas.push(...d2.correcoes.map((c) => `oferta (refeito): ${c}`));
      mover = await moverSemEscolha(resposta, input, reuniao);
      semCombinar = await marcarSemCombinar(resposta, input, reuniao);
      diag = mover ? semOfertaDaAcao(d2) : d2;
    }
  }

  // Fallback determinístico do que sobrou.
  let ofertaSubstituida = false;
  let agendamentoRetirado = false;
  const msgs = bolhas(resposta);
  if (diag.invalidas.length > 0) {
    const ruins = new Set(diag.invalidas.map((i) => i.bolha));
    const oferta = ofertaDoTurno(input);
    // Outra bolha do turno já oferece horário que existe: a frase inválida sai e a
    // determinística não entra por cima (Erivan, Alves Cury, 15/12/2026: saíram duas
    // ofertas seguidas, a determinística e a do modelo).
    const outraOferece = msgs.some((b, i) => !ruins.has(i) && lerDias(b).length > 0 && lerHoras(b).length > 0);
    const usarOferta = oferta && !outraOferece ? oferta : null;
    const novas: string[] = [];
    let ofertaPosta = false;
    msgs.forEach((b, i) => {
      if (!ruins.has(i)) return novas.push(b);
      if (usarOferta) {
        if (!ofertaPosta) novas.push(usarOferta);
        ofertaPosta = true;
        return;
      }
      // sem horário no turno: tira só as frases que citam o horário
      const frases = b.split(/(?<=[.!?])\s+/).filter((f) => !diag.invalidas.some((x) => x.bolha === i && f.includes(x.trecho.slice(0, 12))));
      const resto = frases.join(" ").trim();
      if (resto) novas.push(resto);
    });
    // H128: sem horário fora da ausência, o turno termina perguntando quando ele volta.
    if (!oferta && input.ausencia && !novas.some((b) => b.includes("?"))) {
      novas.push("Qual dia e período ficam bons para você depois disso?");
    }
    let finais = ofertaPosta ? novas.filter((b) => b === usarOferta || !SO_A_PERGUNTA.test(b)) : novas;
    // H152: a agenda não tem o que ele pode. O resto do texto ("domingo fica ótimo então") prometia
    // o que não existe, e marcar outro dia seria o erro de 24/12: fica só a pergunta.
    if (!oferta && input.ausencia?.rotina) {
      finais = [perguntaDaRotina(input.ausencia.rotina)];
      resposta.actions = (resposta.actions || []).filter((x) => x.type !== "book_appointment" && x.type !== "reschedule_appointment");
      if (resposta.conversation_status === "booked") resposta.conversation_status = "active";
    }
    resposta.message = finais.length > 0 ? finais : msgs;
    ofertaSubstituida = true;
    notas.push(`oferta inválida mantida após refazer: ${usarOferta ? "trocada pela oferta determinística" : "frase com horário removida"}`);
    // oferta inventada + agendamento no mesmo turno: o slot-guard do executor decide o agendamento.
  }
  if (diag.fusoErrado) {
    const f = diag.fusoErrado;
    const c = convertida(f, input.fusoLista, input.agora ?? new Date());
    resposta.actions = (resposta.actions || []).filter((x) => x !== f.acao);
    resposta.message = [
      `Só para eu marcar certinho: ${f.trecho} no seu horário (${f.origem}) é ${horaFalada(c.h, c.min)} no ${nomeDoFuso(input.fusoLista)}. Posso confirmar nesse horário?`,
    ];
    if (resposta.conversation_status === "booked") resposta.conversation_status = "active";
    agendamentoRetirado = true;
    notas.push("agendamento retirado: o fuso não batia com o horário que o lead disse");
  }
  // H145: insistiu em marcar, ou tirou a ação e manteve o "fechado". Quem escolhe é o lead.
  const sobrou = semCombinar.filter((a) => resposta.actions?.includes(a));
  if (sobrou.length > 0) {
    resposta.actions = resposta.actions!.filter((a) => !sobrou.includes(a));
    agendamentoRetirado = true;
    notas.push("agendamento retirado: o lead não leu nem pediu esse horário");
  }
  const marcadaSemAgenda = resposta.conversation_status === "booked" || daPorMarcado(bolhas(resposta));
  if (barrado && acoesDeAgenda(resposta).length === 0 && (sobrou.length > 0 || marcadaSemAgenda)) {
    resposta.message = [perguntaDaOrdem(sobrou[0] ?? barrado, input)];
    if (resposta.conversation_status === "booked") resposta.conversation_status = "active";
    agendamentoRetirado = true;
    if (sobrou.length === 0) notas.push("refeito sem a ação, mas dando o horário por marcado: pergunta no lugar");
  }
  // H129: insistiu em mover (ou refez sem a ação, mas com "fechado para sexta"): a
  // ação sai e a afirmação vira pergunta.
  const aindaAfirma = () => !!reuniaoDoLead && afirmaMudanca(bolhas(resposta), reuniaoDoLead);
  if (moverInicial && reuniaoDoLead && (mover || (regenerou && acoesDeAgenda(resposta).length === 0 && aindaAfirma()))) {
    const insistiu = !!mover;
    tirarMovimento();
    const pergunta = recusou
      ? "Você prefere que eu veja outro dia para a nossa conversa ou quer deixar para depois?"
      : `Antes de mexer na sua reunião de ${rotulo(moverInicial.reuniaoIso)}: qual dia e horário ficam melhores para você?`;
    if (aindaAfirma()) resposta.message = perguntarNoLugar(bolhas(resposta), pergunta, reuniaoDoLead);
    notas.push(
      insistiu
        ? "reunião não movida: o lead não escolheu o horário (ação retirada)"
        : "reunião não movida: o texto refeito ainda afirmava a mudança (pergunta no lugar)",
    );
  }

  return {
    resposta,
    notas,
    regenerou,
    ofertaSubstituida,
    agendamentoRetirado,
    movimentoRetirado: moverInicial
      ? { reuniao: moverInicial.reuniaoIso, tentou: moverInicial.acoes.map((a) => String(a.start_time)) }
      : null,
    ofertasInvalidas: diag.invalidas.map((i) => i.trecho),
  };
}
