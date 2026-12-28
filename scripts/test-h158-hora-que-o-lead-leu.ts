/**
 * H158 (Márcia, 27/12/2026): a lead da Califórnia leu "9:00 AM no seu horário (12:00 PM ET)", respondeu
 * "Pode ser amanhã às 9:00" e a reunião foi marcada às 9 da manhã de Nova York, 6 da manhã dela.
 * Rodar: npx tsx scripts/test-h158-hora-que-o-lead-leu.ts
 */
import { aplicarGuardasDeAgenda, type AgendaGuardInput } from "@/lib/queue/agenda-guard";
import { leadEmOutroFuso } from "@/lib/queue/lead-timezone";
import { horariosJaOferecidos, montarQuantoAntes, ordemLidaPeloLead, type OfertaLida } from "@/lib/queue/slot-offer-guard";
import type { AIResponse } from "@/types/ai";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 900) : ""); }
};

const ET = "America/New_York", PT = "America/Los_Angeles";
/** Dezembro de 2026: 27 é domingo, 28 segunda, 29 terça. */
const em = (dia: string, hm: string) => `2026-12-${dia}T${hm}:00-05:00`;
const AGORA = new Date("2026-12-27T17:35:32Z");
const AGENDA = ["28", "29", "30"].flatMap((d) => Array.from({ length: 24 }, (_, i) => em(d, `${String(9 + (i >> 1)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`)));
/** A oferta como saiu, palavra por palavra. */
const OFERTA = "Rejane, todos os dados estão prontos! Vamos agendar a ligação com a nossa equipe. Tem horário amanhã, segunda, 28 de dezembro, às 9:00 AM no seu horário (12:00 PM ET) ou às 11:00 AM no seu horário (2:00 PM ET). Qual fica melhor pra vc?";
const FALAS = [{ texto: OFERTA, em: "2026-12-27T17:33:39.660Z" }];
const NOVE_DELA = em("28", "12:00"), ONZE_DELA = em("28", "14:00"), NOVE_ET = em("28", "09:00");

const resp = (message: string, start_time?: string): AIResponse =>
  ({ message: [message], should_send_message: true, actions: start_time ? [{ type: "book_appointment", start_time }] : [], internal_notes: "", collected_data: {}, conversation_status: start_time ? "booked" : "active" });
const ERRADO = resp("Agendado ✅ segunda, 28 de dezembro, às 6:00 AM no seu horário (9:00 AM ET).", NOVE_ET);
const CERTO = resp("Agendado ✅ segunda, 28 de dezembro, às 9:00 AM no seu horário (12:00 PM ET).", NOVE_DELA);

const lida = (falas = FALAS, tz: string | null = PT, citado?: string): OfertaLida | null => {
  const o = { falas, slotsIso: AGENDA, fusoLista: ET, fusoLead: tz, agora: AGORA, citado };
  const ordem = ordemLidaPeloLead(o);
  return ordem && { ordem, jaOferecidos: horariosJaOferecidos(falas, AGENDA, ET, o) };
};
const turno = async (o: Partial<AgendaGuardInput> & { volta?: AIResponse | null }) => {
  const diretivas: string[] = [];
  const r = await aplicarGuardasDeAgenda({
    resposta: ERRADO, slotsIso: AGENDA, fusoLista: ET, fusoLead: PT, mensagemDoLead: "Pode ser amanhã às 9:00\nQual é o seu seguro ?", pularOferta: false, agora: AGORA, ofertaLida: lida(),
    falasAnteriores: FALAS, reuniaoMarcada: async () => null, regenerar: async (d) => { diretivas.push(d); return o.volta === undefined ? ERRADO : o.volta; }, ...o,
  });
  return { ...r, diretivas, hora: r.resposta.actions?.[0]?.start_time ?? null, texto: ([] as string[]).concat(r.resposta.message).join("\n") };
};

async function main() {
  console.log("\n1) O que ela leu");
  const l = lida();
  ok("as duas opções, no instante certo", l?.ordem.opcoes[0].iso === NOVE_DELA && l.ordem.opcoes[1].iso === ONZE_DELA, l);
  ok("é a mesma leitura do agente do quanto antes (H145)", JSON.stringify(montarQuantoAntes({ slotsIso: AGENDA, fusoLista: ET, fusoLead: PT, antecedenciaMin: 0, agora: AGORA, falas: FALAS, jaOferecidos: [], semOferta: false }).ordem) === JSON.stringify(l?.ordem));
  ok("respondeu citando outra mensagem nossa: não se sabe", lida(FALAS, PT, "Passa pra gente esses dados") === null);
  ok("citando a própria oferta, vale", lida(FALAS, PT, OFERTA)?.ordem.opcoes[0].iso === NOVE_DELA);
  ok("sem oferta de duas opções não há o que conferir", lida([{ texto: "Só falta saber: vc é fumante?", em: FALAS[0].em }]) === null);

  console.log("\n2) O turno dela");
  const antes = await turno({ ofertaLida: null });
  ok("sem a conferência, passava: 6 da manhã dela", antes.hora === NOVE_ET && !antes.regenerou && antes.notas.length === 0, antes);
  const certo = await turno({ volta: CERTO });
  ok("refaz uma vez e marca as 9 dela", certo.hora === NOVE_DELA && certo.regenerou && certo.diretivas.length === 1 && !certo.agendamentoRetirado, certo);
  ok("a diretiva mostra as duas opções com o horário de cada uma", certo.diretivas[0].includes(`start_time ${NOVE_DELA}`) && certo.diretivas[0].includes(`start_time ${ONZE_DELA}`), certo.diretivas);
  for (const [nome, volta] of [["insistiu", ERRADO], ["não respondeu", null]] as const) {
    const r = await turno({ volta });
    ok(`o modelo ${nome}: não marca e pergunta com os dois na frente dela`, r.hora === null && r.agendamentoRetirado && r.resposta.conversation_status === "active" && /9 da manhã no seu horário \(meio-dia ET\)|9 da manhã no seu horário \(12 PM ET\)/.test(r.texto) && r.texto.includes("11 da manhã no seu horário (2 PM ET)"), r);
  }

  console.log("\n3) O que segue como antes");
  const passa = async (nome: string, mensagemDoLead: string, start: string, o: Partial<AgendaGuardInput> = {}) => {
    const r = await turno({ mensagemDoLead, resposta: resp("Agendado ✅", start), ...o });
    ok(nome, r.hora === start && !r.regenerou, r);
  };
  await passa("marcou a opção que ela escolheu", "Pode ser amanhã às 9:00", NOVE_DELA);
  await passa("marcou a segunda opção", "às 11", ONZE_DELA);
  await passa("ela pediu outra hora no relógio dela", "Às 3 da tarde seria melhor", em("28", "18:00"));
  await passa("ela disse a hora de Nova York", "pode ser às 9 da manhã ET", NOVE_ET);
  await passa("ela pediu outro dia e hora", "Terça às 10 eu consigo", em("29", "13:00"));
  await passa("disse só o dia, e a gente já tinha oferecido este horário antes", "Terça então", em("29", "15:00"), {
    ofertaLida: lida([...FALAS, { texto: "Tenho terça, 29 de dezembro, às 12:00 PM no seu horário (3:00 PM ET).", em: "2026-12-27T15:00:00Z" }]),
  });
  ok("ela já tem reunião: quem cuida é a guarda da remarcação", (await turno({ reuniaoMarcada: async () => ({ inicioIso: em("30", "15:00") }) })).notas.every((x) => !x.includes("não leu nem pediu")));
  const quieto = await turno({ resposta: resp("É um seguro de vida que você pode usar em vida.") });
  ok("turno sem agendamento não é tocado", !quieto.regenerou && quieto.notas.length === 0, quieto);

  console.log("\n4) Quando a conferência entra");
  ok("lead na Califórnia, conta em Nova York", leadEmOutroFuso(PT, ET) && leadEmOutroFuso("America/Chicago", ET));
  ok("mesmo relógio, fuso desconhecido ou ilegível: não entra", !leadEmOutroFuso("America/Detroit", ET) && !leadEmOutroFuso(null, ET) && !leadEmOutroFuso("Horário da Flórida", ET));

  console.log(`\n${pass} ok, ${fail} falha(s)`);
  if (fail > 0) process.exit(1);
}
void main();
