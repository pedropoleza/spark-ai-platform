/**
 * H152: o que o lead pode SEMPRE ("só domingo que eu tô livre") vale em todas as semanas
 * (Alves Cury, 24/12/2026). Falas reais da frota, sem nome de lead.
 * Rodar: npx tsx scripts/test-h152-so-pode-no-domingo.ts
 */
import { agendaComAusencia } from "@/lib/queue/ausencia-io";
import { dentroDaAusencia, type FalaDaConversa } from "@/lib/queue/ausencia-lead";
import { aplicarGuardasDeAgenda, type AgendaGuardInput } from "@/lib/queue/agenda-guard";
import { horaMinimaDita, lerRotina, perguntaDaRotina, rotuloDaRotina } from "@/lib/queue/rotina-lead";
import { buildRuntimeContext } from "@/lib/ai/sales-prompt-builder";
import type { AIResponse } from "@/types/ai";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra) : ""); }
};
const eq = (nome: string, got: unknown, want: unknown) => ok(nome, got === want, { veio: got, queria: want });

const ET = "America/New_York";
const PT = "America/Los_Angeles";
const lead = (texto: string, em = "2026-12-24T19:06:30Z"): FalaDaConversa => ({ de: "lead", texto, em });
const nos = (texto: string, em: string): FalaDaConversa => ({ de: "nos", texto, em });
const rotulo = (falas: FalaDaConversa[]) => { const r = lerRotina(falas); return r ? rotuloDaRotina(r) : null; };

console.log("\n1) O que é rotina");
const TRABALHO = "[Áudio do contato, transcrito] Todos os dias, eu trabalho de segunda a sábado. Então, todos os dias eu só posso, depois das sete da noite, orar Califórnia.";
const DOMINGO = "[Áudio do contato, transcrito] Só domingo que eu tô livre, é o único dia que eu fico mais livre é domingo.";
eq("só domingo que eu tô livre", rotulo([lead(DOMINGO)]), "no domingo");
eq("as duas falas do lead", rotulo([lead(TRABALHO), lead(DOMINGO, "2026-12-24T19:06:39Z")]), "no domingo ou, nos outros dias, depois das 7 da noite");
eq("as duas no mesmo turno, como a fila junta", rotulo([lead(`[O contato enviou um audio]\n[O contato enviou um audio]\n${TRABALHO}\n${DOMINGO}`)]), "no domingo ou, nos outros dias, depois das 7 da noite");
eq("só conseguiríamos no domingo, que é quando estamos em casa", rotulo([lead("Entendi. Então só conseguiríamos no domingo que coincidi de estarmos em casa")]), "no domingo");
eq("trabalho de segunda a sexta, só sábado", rotulo([lead("Trabalho de segunda a sexta, só no sábado mesmo")]), "no sábado");
eq("dois dias", rotulo([lead("Só estou livre na terça e na quinta")]), "na terça e na quinta");
const SABADO = "Trabalho de segunda a sexta, só consigo no sábado depois das 2 da tarde";
eq("a hora colada no dia é daquele dia", rotulo([lead(SABADO)]), "no sábado depois das 2 da tarde");
eq("a hora solta é dos outros dias", rotulo([lead("Trabalho de segunda a sábado, só domingo ou depois das 7 da noite")]), "no domingo ou, nos outros dias, depois das 7 da noite");
eq("as duas horas", rotulo([lead("Todo dia só depois das 7 da noite"), lead("Só estou livre no domingo depois das 11 da manhã", "2026-12-24T19:06:39Z")]), "no domingo depois das 11 da manhã ou, nos outros dias, depois das 7 da noite");

eq("o domingo primeiro, a hora depois", rotulo([lead(DOMINGO), lead("Só depois das 5", "2026-12-24T19:10:00Z")]), "no domingo depois das 5 da tarde");
eq("o domingo primeiro, o trabalho depois", rotulo([lead(DOMINGO), lead(TRABALHO, "2026-12-24T19:10:00Z")]), "no domingo ou, nos outros dias, depois das 7 da noite");

console.log("\n1b) Só a hora, sem dia: vale para todos");
for (const [t, r] of [
  ["Só consigo depois das 7 da noite, trabalho o dia todo", "7 da noite"], ["Só consigo depois das 4:00!", "4 da tarde"], ["Sempre depois das 4 pm", "4 da tarde"], ["Gostaria de saber mais eu só chego em casa depois da 8 hs da noite", "8 da noite"],
  ["No horário do dia pra mim não dá somente depois das 6 pm", "6 da noite"], ["Mais só a partir das 5", "5 da tarde"], ["Este horário não dá para mim. Só consigo após as 20:00hrs", "8 da noite"], ["Não consigo. Só mais tarde depois das 5", "5 da tarde"],
]) eq(`"${t.slice(0, 60)}"`, rotulo([lead(t)]), `depois das ${r}`);
for (const t of [
  "Hoje só consigo depois das 7 da noite", "Terça feira. Somente depois de 1 PM.", "Boa tarde Jussara hoje não consigo falar , somente depois das 6 ou 6:30", "Depois das 6:30 pode ser?", "Melhor depois das 18 hs",
  "geralmente eu só tenho tempo livre durante a semana depois das 4 e finais de semana tipo sábado e domingo estou livre, mais amanhã eu tenho trabalho",
]) eq(`não lê: "${t.slice(0, 52)}"`, rotulo([lead(t)]), null);
eq("hora dita em outro fuso não é lida", lerRotina([lead("Só consigo depois das 8 da noite no horário de Boston")], PT), null);
const NOITE = "Só consigo depois das 7 da noite, trabalho o dia todo";
for (const t of ["A primeira", "Pode ser na terça", "Terça às 8", "Boa tarde", "Mais tarde te falo", "Obrigado", "De manhã não posso", "Às 3 não dá", "Terça 7:30"])
  eq(`"${t}" mantém a hora`, rotulo([lead(NOITE), lead(t, "2026-12-24T19:10:00Z")]), "depois das 7 da noite");
for (const t of ["Pode ser segunda às 3 da tarde?", "De manhã também dá", "Na hora do almoço então", "Qualquer horário", "Consigo na segunda de tarde"])
  eq(`"${t}" abre exceção`, rotulo([lead(NOITE), lead(t, "2026-12-24T19:10:00Z")]), null);

console.log("\n2) O que NÃO é rotina (fica com a leitura de sempre)");
for (const t of [
  "Nao... so na quinta feira", "Pra min só no sábado", "So Quinta as 8", "Só estarei de folga na quarta", "Oi eu só vou ter folga sexta fera despois do meio dia !",
  "Só poso segunda feira hoje não tenho mais horário desponivel", "Só não posso às terças e quintas", "Sim só não posso quartas", "Só a partir de terça-feira",
  "Pode ser na sexta feira então. Porque trabalho de domingo a quinta no mesmo horário", "terça era o único dia de folga dela", "Só no domingo que vocês estão livres?",
  "Essa semana só estou livre no domingo", "Só domingo estou livre, mas segunda às 10 eu consigo", "Trabalho de segunda a sábado", "Só segunda e terça que eu tenho aula",
  "Trabalho, todos os dias exceto aos domingos das 7 às 23 hs", "Ok", "",
]) eq(`"${t.slice(0, 62)}"`, rotulo([lead(t)]), null);

console.log("\n3) Ele abriu exceção: a rotina cai");
for (const t of ["Segunda às 6 eu consigo", "Consigo sim", "Qualquer horário então", "Dou um jeito amanhã", "Posso abrir uma exceção"])
  eq(`depois de "só domingo", "${t}"`, rotulo([lead(DOMINGO), nos("No domingo a agenda não tem vaga.", "2026-12-24T19:07:00Z"), lead(t, "2026-12-24T19:10:00Z")]), null);
eq("repetir o domingo mantém", rotulo([lead(DOMINGO), lead("Domingo às 11 da manhã, porque eu durmo mais um pouquinho", "2026-12-24T19:10:00Z")]), "no domingo");
for (const t of ["Ok", "Pode ser", "Sim", "Ok\n[Áudio do contato, transcrito] É das 11 da manhã, porque eu durmo mais um pouquinho."])
  eq(`"${t.slice(0, 40)}" não diz que abriu exceção: mantém`, rotulo([lead(DOMINGO), nos("No domingo a agenda não tem vaga.", "2026-12-24T19:07:00Z"), lead(t, "2026-12-24T19:10:00Z")]), "no domingo");
for (const t of ["Segunda não dá, eu trabalho", "Não consigo na segunda", "Segunda, não dá", "Hoje não", "Sexta é feriado?", "Feliz natal, bom sábado", "Amanhã te respondo", "Terça tenho médico", "Sexta da semana que vem eu viajo"])
  eq(`"${t}" mantém o domingo`, rotulo([lead(DOMINGO), lead(t, "2026-12-24T19:10:00Z")]), "no domingo");
for (const t of ["Segunda não, terça às 6 dá", "Segunda não tem problema", "Pode ser na segunda então", "Terça", "Na segunda então", "Não, segunda às 6 eu consigo", "28/12 às 6", "Quarta é melhor", "Terça dá", "Terça dá pra mim"])
  eq(`"${t}" abre outro dia`, rotulo([lead(DOMINGO), lead(t, "2026-12-24T19:10:00Z")]), null);
eq("obrigado mantém", rotulo([lead(DOMINGO), lead("Obrigado", "2026-12-24T19:10:00Z")]), "no domingo");

console.log("\n4) A hora que ele disse");
for (const [t, h] of [
  ["Tenho não só depois 7 pm horário Califonia", 19], ["Só consigo após as 20:00hrs", 20], ["Só consigo depois das 4:00!", 16], ["Mais só a partir das 5", 17], ["Depois das 9am", 9],
  ["todos os dias eu só posso, depois das sete da noite", 19], ["No horário do dia pra mim não dá somente depois das 6 pm", 18], ["Melhor depois das 18 hs", 18],
  ["Depois das 5 estou no trabalho e a minha esposa estará em casa", null], ["Depois das 7 não consigo", null], ["depois de 10 anos eu posso acrescentar?", null],
  ["conversar contigo depois de 15 de janeiro", null], ["depois de 3 dias", null], ["Boa noite", null],
] as Array<[string, number | null]>) eq(`"${t.slice(0, 60)}"`, horaMinimaDita(t), h === null ? null : h * 60);

const slot = (d: string, hs: string[]) => ({ slots: hs.map((h) => `${d}T${h}:00-05:00`) });
/** A agenda real daquele dia: segunda a sábado, a última vaga às 9 PM ET (6 da tarde na Califórnia). */
const AGENDA = {
  "2026-12-26": slot("2026-12-26", ["10:00", "12:00", "14:00", "15:00"]), "2026-12-28": slot("2026-12-28", ["10:30", "13:00", "18:00", "21:00"]),
  "2026-12-29": slot("2026-12-29", ["10:00", "13:00", "21:00"]), "2026-12-30": slot("2026-12-30", ["13:00", "20:00"]), traceId: "x",
} as Record<string, unknown>;
const AGORA = new Date("2026-12-24T19:07:00Z");
const FIM = new Date("2026-12-31T19:07:00Z");
const iso = (s: Record<string, unknown>) => Object.entries(s).flatMap(([k, v]) => (k === "traceId" ? [] : (v as { slots: string[] }).slots));
const resp = (message: string[], extra: Partial<AIResponse> = {}): AIResponse => ({ message, should_send_message: true, actions: [], internal_notes: "", collected_data: {}, conversation_status: "active", ...extra });
const texto = (r: AIResponse) => (r.message as string[]).join(" | ");

async function main() {
  console.log("\n5) A agenda do turno");
  const falas = [lead(TRABALHO), lead(DOMINGO, "2026-12-24T19:06:39Z")];
  let buscas = 0;
  const p = { slots: AGENDA, tzLead: PT, tzConta: ET, agora: AGORA, fimDaJanela: FIM, buscarDesde: async () => { buscas++; return { "2027-01-04": slot("2027-01-04", ["13:00", "21:00"]) } as Record<string, unknown>; } };
  const a = await agendaComAusencia({ ...p, falas });
  ok("nenhum horário dela serve, nem nas outras semanas", iso(a.slots).length === 0 && buscas === 1, iso(a.slots));
  eq("o recado diz a rotina, e não 'até sábado'", a.rotulo, "só pode no domingo ou, nos outros dias, depois das 7 da noite");
  const noite = await agendaComAusencia({ ...p, slots: { ...AGENDA, "2026-12-29": slot("2026-12-29", ["13:00", "22:30"]), "2026-12-27": slot("2026-12-27", ["14:00"]) }, falas });
  eq("se a agenda tiver domingo ou noite, é isso que fica", iso(noite.slots).join(), "2026-12-29T22:30:00-05:00,2026-12-27T14:00:00-05:00");
  const deTarde = await agendaComAusencia({ ...p, tzLead: ET, falas: [lead(SABADO)] });
  eq("só no sábado depois das 2: sai o sábado cedo e sai a segunda", iso(deTarde.slots).join(), "2026-12-26T14:00:00-05:00,2026-12-26T15:00:00-05:00");
  const deNoite = await agendaComAusencia({ ...p, tzLead: ET, falas: [lead(NOITE), nos("Tenho segunda às 9 da noite ou terça às 9 da noite.", "2026-12-24T19:07:00Z"), lead("A primeira", "2026-12-24T19:08:00Z")] });
  eq("só depois das 7: sobra só a noite, e continua assim quando ele diz 'a primeira'", iso(deNoite.slots).join(), "2026-12-28T21:00:00-05:00,2026-12-29T21:00:00-05:00,2026-12-30T20:00:00-05:00");
  eq("o recado", deNoite.rotulo, "só pode depois das 7 da noite");
  const semNoite = await agendaComAusencia({ ...p, falas: [lead(NOITE)] });
  ok("sem vaga à noite (Califórnia), a lista fica inteira e a guarda responde", semNoite.rotina === null && iso(semNoite.slots).length === iso(AGENDA).length, semNoite.rotulo);
  const semRotina = await agendaComAusencia({ ...p, falas: [lead("Pra min só no sábado")] });
  ok("'só no sábado' continua como era: de sábado em diante", semRotina.rotina === null && semRotina.rotulo === "até sexta-feira, 25 de dezembro" && iso(semRotina.slots).includes("2026-12-28T13:00:00-05:00"), semRotina.rotulo);
  const comViagem = await agendaComAusencia({ ...p, falas: [lead("Viajo dia 26 de dezembro e volto dia 30 de dezembro", "2026-12-24T18:00:00Z"), ...falas] });
  ok("a viagem dita antes continua valendo", comViagem.rotulo.includes("30 de dezembro") && comViagem.rotulo.startsWith("só pode no domingo"), comViagem.rotulo);
  process.env.ROTINA_DO_LEAD_DISABLED = "1";
  const desligada = await agendaComAusencia({ ...p, falas });
  ok("desligada, volta ao que era (e a segunda reaparece)", desligada.rotina === null && iso(desligada.slots).includes("2026-12-28T13:00:00-05:00"), desligada.rotulo);
  delete process.env.ROTINA_DO_LEAD_DISABLED;
  ok("terça de dia é fora, terça às 7 da noite dele não", dentroDaAusencia("2026-12-29T15:00:00-05:00", a.ausencias, PT) && !dentroDaAusencia("2026-12-29T22:00:00-05:00", a.ausencias, PT));

  console.log("\n6) A conferência do que a IA escreve");
  const base: Omit<AgendaGuardInput, "resposta" | "regenerar"> = {
    slotsIso: iso(a.slots), fusoLista: ET, fusoLead: PT, mensagemDoLead: DOMINGO, pularOferta: false, agora: AGORA, quantoAntes: { antecedenciaMin: 120, jaOferecidos: [] },
    ausencia: { ausencias: a.ausencias, tz: PT, rotulo: a.rotulo, rotina: a.rotina },
  };
  const ERRO = ["Entendido! Domingo fica ótimo então.", "Tenho segunda-feira, 28 de dezembro, às 10 da manhã no seu horário (1 PM ET). Qual fica melhor para você?"];
  {
    let d = "";
    const r = await aplicarGuardasDeAgenda({ ...base, resposta: resp(ERRO), regenerar: async (x) => { d = x; return resp(ERRO); } });
    eq("insistiu na segunda: fica só a pergunta certa", texto(r.resposta),
      "No domingo e depois das 7 da noite a agenda não tem vaga. Você consegue abrir uma exceção em outro horário ou prefere que a equipe veja um horário especial para você?");
    ok("o refazer explica a rotina", d.includes("só pode no domingo") && d.includes("a agenda não tem vaga") && !d.includes("depois disso"), d);
  }
  {
    const marca = { actions: [{ type: "book_appointment" as const, start_time: "2026-12-28T13:00:00-05:00" }], conversation_status: "booked" as const };
    const r = await aplicarGuardasDeAgenda({ ...base, resposta: resp(["Sem problema! Segunda-feira, 28 de dezembro, às 10 da manhã no seu horário (1 PM ET)."], marca), regenerar: async () => resp(["Marcado: segunda-feira, 28 de dezembro, às 10 da manhã no seu horário (1 PM ET)."], marca) });
    ok("não marca a segunda de quem só pode no domingo", r.resposta.actions.length === 0 && r.resposta.conversation_status === "active" && texto(r.resposta) === perguntaDaRotina(a.rotina!), r.resposta);
  }
  {
    const boa = [perguntaDaRotina(a.rotina!)];
    const r = await aplicarGuardasDeAgenda({ ...base, resposta: resp(boa), regenerar: async () => { throw new Error("não devia refazer"); } });
    ok("a frase certa passa sem refazer", r.notas.length === 0 && texto(r.resposta) === boa[0], r.notas);
  }
  const lista = { ...base, slotsIso: iso(AGENDA), ausencia: null, mensagemDoLead: "Tenho não só depois 7 pm horário Califonia" };
  const SETE = ["Depois das 7 da noite, sem problema.", "Na segunda, 28 de dezembro, tem às 7 da noite no seu horário (10 PM ET) ou às 8 da noite no seu horário (11 PM ET). Qual fica melhor?", "Qual fica melhor?"];
  {
    let d = "";
    const r = await aplicarGuardasDeAgenda({ ...lista, resposta: resp(SETE), regenerar: async (x) => { d = x; return resp(SETE.slice(1)); } });
    eq("sem nada depois das 7, sai o mais tarde que existe, e uma pergunta só", texto(r.resposta),
      "Depois das 7 da noite a agenda não tem vaga. O mais tarde que eu tenho é segunda-feira, 28 de dezembro, às 6 da noite no seu horário (9 PM ET). Esse dá para você?");
    ok("o refazer já leva essa saída", d.includes("O mais tarde que eu tenho é segunda-feira, 28 de dezembro"), d);
  }
  {
    const r = await aplicarGuardasDeAgenda({ ...lista, mensagemDoLead: "Só depois das 5", resposta: resp(SETE.slice(1)), regenerar: async () => resp(SETE.slice(1)) });
    ok("com vaga depois da hora, oferece as que servem", /às 6 da noite/.test(texto(r.resposta)) && !/manhã|a agenda não tem vaga/.test(texto(r.resposta)), texto(r.resposta));
  }
  {
    const r = await aplicarGuardasDeAgenda({ ...lista, mensagemDoLead: "Pode me passar os horários?", resposta: resp(SETE), regenerar: async () => resp(SETE.slice(1)) });
    ok("sem hora dita, a oferta é a de sempre, sem a pergunta repetida", /^Tenho sábado, 26 de dezembro/.test(texto(r.resposta)) && !texto(r.resposta).includes("|"), texto(r.resposta));
  }

  console.log("\n7) O recado para o modelo");
  const ctx = (x: Record<string, unknown>) => buildRuntimeContext({
    config: { data_fields: [], objective: "qualification_and_booking", personality: {}, timezone_config: null }, agentType: "sales_agent", contactName: "Teste", collectedData: {}, locationName: "Teste",
    currentDate: "quinta-feira, 24 de dezembro de 2026, 2:07 PM", timezone: ET, availableSlots: "", feedback: [], priorTurnCount: 4, ...x,
  } as unknown as Parameters<typeof buildRuntimeContext>[0]);
  const aus = { rotulo: a.rotulo, semVolta: false, rotina: a.rotina };
  const vazio = ctx({ slotsEmpty: true, ausenciaLead: aus });
  ok("agenda sem nada para ele", vazio.includes("A AGENDA NÃO TEM O DIA OU A HORA QUE O LEAD PODE") && vazio.includes(a.rotulo) && !vazio.includes("O LEAD ESTÁ FORA") && !vazio.includes("SEM HORÁRIOS DISPONÍVEIS"), vazio.slice(-500));
  const cheio = ctx({ availableSlots: "domingo, 27 de dezembro: 2 PM", ausenciaLead: aus });
  ok("agenda com o que ele pode", cheio.includes("QUANDO O LEAD PODE") && !cheio.includes("O LEAD ESTÁ FORA"), cheio.slice(-500));
  ok("ausência comum não muda", ctx({ slotsEmpty: true, ausenciaLead: { rotulo: "até sábado, 26 de dezembro", semVolta: false, rotina: null } }).includes("O LEAD ESTÁ FORA"));

  console.log(`\n${pass} passaram, ${fail} falharam`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
