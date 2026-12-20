/**
 * H145 (Alves Cury, 19/12/2026): depois de oferecer dois horários, a IA só marca um terceiro se o
 * lead pediu. "A primeira opção" de um lead da Califórnia virava 8 da manhã dele, o primeiro da lista.
 * Rodar: npx tsx scripts/test-h145-so-marca-o-combinado.ts
 */
import { leadPediuOutroHorario } from "@/lib/queue/escolha-de-horario";
import { linhasDaOrdem, montarQuantoAntes, ordemDaOferta } from "@/lib/queue/slot-offer-guard";
import { aplicarGuardasDeAgenda, type AgendaGuardInput } from "@/lib/queue/agenda-guard";
import type { AIResponse } from "@/types/ai";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 900) : ""); }
};

const ET = "America/New_York", PT = "America/Los_Angeles";
/** Dezembro de 2026: 20 é domingo, 21 segunda, 22 terça. */
const em = (dia: string, hm: string) => `2026-12-${dia}T${hm}:00-05:00`;
const DOM = new Date(em("20", "11:00"));
const AGENDA = ["21", "22", "23"].flatMap((d) => Array.from({ length: 23 }, (_, i) => em(d, `${11 + (i >> 1)}:${i % 2 ? "30" : "00"}`)).filter((s) => +s.slice(11, 13) < 22));
// Na Califórnia: segunda às 10 da manhã ou às 6 da noite DELE. A lista começa às 11 ET, 8 da manhã dele.
const A = em("21", "13:00"), B = em("21", "21:00"), PRIMEIRO_DA_LISTA = em("21", "11:00");
const OFERTA_PT = "Tem segunda, 12/21, às 10 da manhã no seu horário (1 PM ET) ou às 6 da noite no seu horário (9 PM ET). Qual fica melhor para você?";

console.log("\n1) Foi o lead que pediu este horário?");
type Caso = { tz?: string | null; opcoes?: string[]; ja?: boolean; slots?: string[]; agora?: Date };
const pediu = (mensagem: string, startIso: string, o: Caso = {}) =>
  leadPediuOutroHorario({ mensagem, startIso, fusoLista: ET, fusoLead: o.tz === undefined ? PT : o.tz, slotsIso: o.slots ?? AGENDA, opcoesIso: o.opcoes ?? [A, B], jaOferecido: !!o.ja, agora: o.agora ?? DOM });
const nao = (msg: string, s = PRIMEIRO_DA_LISTA, o?: Caso, nome = msg) => ok(`não pediu: "${nome}"`, !pediu(msg, s, o));
const sim = (msg: string, s: string, o?: Caso, nome = msg) => ok(`pediu: "${nome}"`, pediu(msg, s, o));
for (const m of ["A primeira opção", "a primeira", "O primeiro, obrigado", "Opção 1", "1", "1️⃣", "a 1ª", "pode ser", "Sim", "👍", "de manhã", "tanto faz, pode escolher", "na segunda", "o mais cedo que tiver"]) nao(m);
// Opção 1 e 1 da tarde são coisas diferentes, e "a segunda" depois de terça ou quarta é a 2ª opção.
const SEM_FUSO = { tz: null, opcoes: [em("21", "15:00"), em("21", "20:00")] };
for (const m of ["Opção 1", "1", "a 1ª", "número 1"]) nao(m, em("21", "13:00"), SEM_FUSO, `${m}, e ia para a 1 da tarde`);
sim("à 1 da tarde", em("21", "13:00"), SEM_FUSO);
const SO_SEGUNDA_11 = { tz: null, opcoes: [em("22", "14:00"), em("23", "19:00")], slots: [em("21", "11:00"), em("22", "14:00"), em("23", "19:00")] };
nao("a segunda", em("21", "11:00"), SO_SEGUNDA_11, "a segunda, com um horário só na segunda-feira");
sim("na segunda", em("21", "11:00"), SO_SEGUNDA_11, "na segunda, com um horário só na segunda-feira");
sim("a segunda-feira", em("21", "11:00"), SO_SEGUNDA_11);
// A hora que ele leu é a da opção, no relógio dele; a hora nova é um pedido.
nao("às 10", em("21", "10:00"), {}, "às 10, e ia para as 10 da conta");
nao("às 6 da noite", em("21", "18:00"), {}, "às 6 da noite, e ia para as 6 da conta");
nao("às 10", em("22", "13:00"), {}, "às 10, e ia para o outro dia");
sim("terça às 10", em("22", "13:00"));
sim("pode ser às 3 da tarde?", em("21", "18:00"), {}, "3 da tarde dele");
sim("3 PM ET", em("21", "15:00"), {}, "3 da tarde da conta");
sim("10 ou 11, tanto faz", em("21", "14:00"), {}, "10 ou 11, e foi para as 11 dele");
nao("quarta às 3", em("22", "18:00"), {}, "quarta às 3, e ia para terça");
sim("Segunda não posso. Às 10 de terça?", em("22", "13:00"));
sim("só consigo depois das 5 e meia, pode ser 6 e meia?", em("21", "21:30"));
sim("amanhã às 3 da tarde", em("21", "18:00"), { agora: new Date(em("21", "01:30")) }, "amanhã às 3, dito às 10 e meia da noite de domingo na Califórnia");
// O dia sozinho só escolhe quando não sobra o que escolher.
nao("terça", em("22", "14:00"), {}, "terça, com a tarde toda livre");
sim("terça", em("22", "14:00"), { ja: true }, "terça, e este a gente já tinha oferecido");
nao("a primeira", em("22", "14:00"), { ja: true }, "a primeira, mesmo com a outra já oferecida");
nao("segunda, a primeira", PRIMEIRO_DA_LISTA, { ja: true }, "segunda, a primeira: o dia é o das duas opções");
sim("terça", em("22", "14:00"), { slots: [A, B, em("22", "14:00")] }, "terça, com um horário só");
// Sem o que ler, vale o que o modelo decidiu.
for (const m of ["", "[media]", "[Imagem do contato]"]) sim(m, PRIMEIRO_DA_LISTA);
ok("horário ilegível não é com esta trava", pediu("a primeira", "amanhã"));

const resp = (message: string[], start_time?: string, status: AIResponse["conversation_status"] = "booked"): AIResponse =>
  ({ message, should_send_message: true, actions: start_time ? [{ type: "book_appointment", start_time }] : [], internal_notes: "", collected_data: {}, conversation_status: status });
const quantoAntes = (texto = OFERTA_PT, o: { tz?: string | null; slots?: string[] } = {}) =>
  montarQuantoAntes({ slotsIso: o.slots ?? AGENDA, fusoLista: ET, fusoLead: o.tz === undefined ? PT : o.tz, antecedenciaMin: 120, agora: DOM, falas: [{ texto, em: em("20", "10:50") }], jaOferecidos: [], semOferta: false });
const ERRADO = resp(["Fechado! Segunda-feira, 21 de dezembro, às 8 da manhã no seu horário (11 AM ET)."], PRIMEIRO_DA_LISTA);
const CERTO = resp(["Fechado! Segunda-feira, 21 de dezembro, às 10 da manhã no seu horário (1 PM ET)."], A);
const turno = async (o: Partial<AgendaGuardInput> & { volta?: AIResponse | null }) => {
  const diretivas: string[] = [];
  const r = await aplicarGuardasDeAgenda({
    resposta: ERRADO, slotsIso: AGENDA, fusoLista: ET, fusoLead: PT, mensagemDoLead: "A primeira opção", pularOferta: false, agora: DOM, quantoAntes: quantoAntes(), falasAnteriores: [{ texto: OFERTA_PT, em: em("20", "10:50") }],
    reuniaoMarcada: async () => null, regenerar: async (d) => { diretivas.push(d); return o.volta === undefined ? ERRADO : o.volta; }, ...o,
  });
  return { ...r, diretivas, hora: r.resposta.actions?.[0]?.start_time ?? null, texto: ([] as string[]).concat(r.resposta.message).join("\n") };
};

async function main() {
  console.log("\n2) No turno, com o modelo simulado");
  const certo = await turno({ volta: CERTO });
  ok("refaz uma vez e marca a opção que ele leu", certo.hora === A && certo.regenerou && certo.diretivas.length === 1 && !certo.agendamentoRetirado && certo.resposta.conversation_status === "booked", certo);
  ok("a diretiva diz o que foi marcado e as duas opções, com o start_time", certo.diretivas[0].includes("às 11 da manhã ET, e esse horário o lead não leu nem pediu") && certo.diretivas[0].includes(linhasDaOrdem(quantoAntes().ordem!)) && linhasDaOrdem(quantoAntes().ordem!).includes(`start_time ${A}`), certo.diretivas);
  ok("e fica no registro o que ia ser marcado", certo.notas.some((n) => n.includes("às 11 da manhã ET, que o lead não leu nem pediu")), certo.notas);
  for (const [nome, volta] of [["insistiu", ERRADO], ["o modelo não respondeu", null]] as const) {
    const r = await turno({ volta });
    ok(`${nome}: não marca, e o lead escolhe com os dois na frente`, r.hora === null && r.agendamentoRetirado && r.resposta.conversation_status === "active" && r.diretivas.length === 1 &&
      r.texto === "Só para eu marcar certinho: qual fica melhor, segunda-feira, 21 de dezembro, às 10 da manhã no seu horário (1 PM ET) ou segunda-feira, 21 de dezembro, às 6 da noite no seu horário (9 PM ET)? Se preferir outro, me diga o dia e a hora.", r);
    const lida = ordemDaOferta([{ texto: r.texto, em: DOM.toISOString() }], AGENDA, ET, { fusoLead: PT, agora: DOM });
    ok(`${nome}: e no turno seguinte a ordem dessa pergunta é conhecida`, lida?.[0].iso === A && lida[1].iso === B, lida);
  }
  const ofereceu = resp(["Que tal terça, 22 de dezembro, às 10 da manhã no seu horário (1 PM ET)?"], undefined, "active");
  const trocou = await turno({ volta: ofereceu });
  ok("refez sem marcar: a pergunta dele sai como veio", trocou.hora === null && !trocou.agendamentoRetirado && trocou.texto.startsWith("Que tal terça"), trocou);
  const comEtiqueta: AIResponse = { ...ERRADO, actions: [{ type: "add_tag", tag: "quente" }, ...ERRADO.actions!] };
  const duas = await turno({ resposta: comEtiqueta, volta: comEtiqueta });
  ok("as outras ações do turno ficam", duas.resposta.actions?.length === 1 && duas.resposta.actions[0].type === "add_tag", duas.resposta.actions);

  console.log("\n3) O que não é com ela");
  const quieto = async (nome: string, o: Partial<AgendaGuardInput>) => { const r = await turno(o); ok(nome, r.diretivas.length === 0 && !r.agendamentoRetirado && r.resposta.actions?.length === (o.resposta ?? ERRADO).actions?.length, r); };
  await quieto("marcou a 1ª", { resposta: CERTO });
  await quieto("marcou a 2ª", { resposta: resp(["Fechado!"], B), mensagemDoLead: "a segunda" });
  await quieto("marcou a 1ª com o fuso trocado no start_time (H66)", { resposta: resp(["Fechado!"], "2026-12-21T13:00:00-08:00") });
  await quieto("ele pediu outra hora", { resposta: resp(["Fechado!"], em("21", "18:00")), mensagemDoLead: "consegue às 3 da tarde?" });
  const TERCA_14 = em("22", "14:00"), naTerca = { resposta: resp(["Fechado!"], TERCA_14), mensagemDoLead: "terça" };
  await quieto("ele disse o dia, e este horário a gente já tinha oferecido", { ...naTerca, quantoAntes: { ...quantoAntes(), jaOferecidos: [A, B, TERCA_14] } });
  await quieto("ele disse o dia, e só tem este horário nele", { ...naTerca, slotsIso: [A, B, TERCA_14] });
  const terca = await turno(naTerca);
  ok("ele disse o dia, e a tarde dele está toda livre: aí não", terca.diretivas.length === 1 && terca.hora !== TERCA_14, terca);
  await quieto("não sabemos o que ele leu", { quantoAntes: { ...quantoAntes(), ordem: null } });
  await quieto("agente que não oferece o quanto antes", { quantoAntes: null });
  await quieto("turno sem fala do lead", { mensagemDoLead: "" });
  await quieto("já tem reunião: é a guarda da H129", { reuniaoMarcada: async () => ({ inicioIso: PRIMEIRO_DA_LISTA }) });
  await quieto("só oferece, sem marcar", { resposta: resp(["Tem segunda, 21 de dezembro, às 10 da manhã no seu horário (1 PM ET)?"], undefined, "active") });

  console.log("\n4) Junto com as outras guardas");
  const fuso = await turno({ resposta: resp(["Fechado!"], em("21", "10:00")), mensagemDoLead: "às 10 da manhã da Califórnia", volta: resp(["Fechado!"], em("21", "10:00")) });
  ok("fuso errado e horário que ele não leu: uma pergunta só, e nada marcado", fuso.diretivas.length === 1 && fuso.hora === null && ([] as string[]).concat(fuso.resposta.message).length === 1 && fuso.texto.endsWith("Posso confirmar nesse horário?") && fuso.agendamentoRetirado, fuso);
  const SEM_A = AGENDA.filter((s) => s !== A);
  const umaSaiu = await turno({ slotsIso: SEM_A, quantoAntes: quantoAntes(OFERTA_PT, { slots: SEM_A }) });
  ok("uma das duas já saiu: a diretiva diz qual, e a pergunta é sobre a outra", umaSaiu.diretivas[0].includes('- 1ª opção ("a primeira") = já não está livre') && umaSaiu.texto === "Só para eu marcar certinho: posso confirmar segunda-feira, 21 de dezembro, às 6 da noite no seu horário (9 PM ET)? Se preferir outro, me diga o dia e a hora.", umaSaiu);

  console.log("\n5) Marcações erradas de verdade (frota, julho a outubro de 2026)");
  const real = (nome: string, fala: string, agora: string, oferta: string, marcou: string, tz: string | null, pega: boolean) => {
    const quando = new Date(agora), conta = marcou.slice(-6), horas = parseInt(conta, 10) * 3_600_000;
    const slots = Array.from({ length: 10 * 48 }, (_, i) => `${new Date(quando.getTime() - (quando.getTime() % 1_800_000) + (i + 1) * 1_800_000 + horas).toISOString().slice(0, 19)}${conta}`);
    const o = ordemDaOferta([{ texto: oferta, em: agora }], slots, ET, { agora: quando, fusoLead: tz });
    const r = o && !leadPediuOutroHorario({ mensagem: fala, startIso: marcou, fusoLista: ET, fusoLead: tz, slotsIso: slots, opcoesIso: o.flatMap((x) => (x.iso ? [x.iso] : [])), jaOferecido: false, agora: quando });
    ok(`${pega ? "barra" : "deixa"}: ${nome}`, r === pega, { o, r });
  };
  real("\"As 4\" de quinta, marcado na segunda às 3", "As 4", "2026-07-29T22:37:00Z", "Tenho horários disponíveis amanhã, quinta-feira, às 11:00 AM ou às 4:00 PM ET. Qual fica melhor pra você?", "2026-08-03T15:00:00-04:00", null, true);
  real("\"10 AM, horário de Seattle\", marcado às 10 de Nova York", "Quarta (19/08) 10am é horario de Seattle.wa? Se for está confirmado.", "2026-08-16T20:06:00Z", "Tenho disponível terça (18/08) às 3 PM no seu horário (6 PM ET) ou quarta (19/08) às 10 AM no seu horário (1 PM ET). Qual funciona melhor pra vc?", "2026-08-19T10:00:00-04:00", PT, true);
  real("\"Terça às 12:00 consigo falar\"", "Segundo tenho um agendamento esse horário\nTerça às 12:00 consigo falar", "2026-09-13T03:38:00Z", "Tem disponibilidade segunda (14/09) às 12:00 PM ou terça (15/09) às 9:00 AM (ET)? Qual fica melhor?", "2026-09-15T12:00:00-04:00", null, false);
  real("\"Ela não teria a noite umas 7\"", "Ela não teria a noite umas 7\nPorque durante o dia e muito corrido pra mim", "2026-11-02T12:56:00Z", "Tenho segunda-feira, 02/11, às 2:00 PM ou terça-feira, 03/11, às 9:00 AM (horário de Nova York).", "2026-11-02T19:00:00-05:00", null, false);

  console.log(`\n${pass} ok, ${fail} falha(s)`);
  if (fail) process.exit(1);
}
main();
