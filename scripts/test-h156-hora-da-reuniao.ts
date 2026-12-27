/**
 * H156: quem já tem reunião. O que a IA lê (a reunião ao lado da lista, o fuso na confirmação), o que ela
 * escreve (a hora conferida com a agenda), o "Ok" que não move e o "está marcada" que é verdade.
 *
 * As respostas erradas são do Claude de produção no laboratório, com leads fictícios (27/12/2026); as falas
 * dos leads são reais. Os turnos inteiros estão na parte 10 de `test-h140-turno-completo.ts`. Não toca rede.
 *   npx tsx scripts/test-h156-hora-da-reuniao.ts
 */
import { aplicarGuardasDeAgenda, type AgendaGuardInput } from "@/lib/queue/agenda-guard";
import { agruparFalas, leadEscolheuHorario } from "@/lib/queue/escolha-de-horario";
import { acertarHoraDaReuniao, anotarHoraDaReuniao, confirmaReuniaoQueExiste, reunioesFuturas, textoDaReuniaoMarcada } from "@/lib/queue/hora-da-reuniao";
import { aplicarGuardaDeConfirmacao, claimsBooking } from "@/lib/ai/booking-guard";
import type { AIAction, AIResponse } from "@/types/ai";

let ok = 0, fail = 0;
process.exitCode = 1; // sem chegar ao fim, é falha
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

const ET = "America/New_York", CT = "America/Chicago", PT = "America/Los_Angeles";
const AGORA = new Date("2026-12-27T14:54:00-05:00"); // domingo
const TER = "2026-12-29T11:00:00-05:00"; // terça, 10 da manhã no Texas
const SEG = "2026-12-28T16:00:00-05:00"; // segunda, 3 da tarde no Texas

interface Cena { reunioes?: string[]; fusoLead?: string | null }
const input = (mensagemDoLead: string, { reunioes = [TER], fusoLead = CT }: Cena) => ({ reunioes, fusoLead, mensagemDoLead, fusoLista: ET, agora: AGORA });

const NOVE = "Sua reunião está marcada para terça, 12/29, às 9 da manhã no seu horário (10 AM ET).";
const DEZ = NOVE.replace("9 da manhã", "10 da manhã").replace("10 AM", "11 AM");

console.log("\n1) A hora errada da reunião sai certa");
const errada = (nome: string, lead: string, dita: string, certa: string, cena: Cena = {}) => {
  const r = acertarHoraDaReuniao([dita], input(lead, cena));
  t(nome, r.messages[0] === certa && r.correcoes.length > 0, r);
};
errada("'Ok' depois da confirmação", "Ok",
  "Terça, 12/29, às 9 da manhã no seu horário (10 AM ET). A confirmação chega por aqui. 😊",
  "Terça, 12/29, às 10 da manhã no seu horário (11 AM ET). A confirmação chega por aqui. 😊");
errada("'Sim' para o lembrete, dia relativo", "Sim",
  "Ótimo! Então está confirmado: amanhã, 12/28, às 2 da tarde no seu horário (3 PM ET). Até lá, Paula! 😊",
  "Ótimo! Então está confirmado: amanhã, 12/28, às 3 da tarde no seu horário (4 PM ET). Até lá, Paula! 😊", { reunioes: [SEG] });
errada("a pergunta do lead cita a hora certa", "É 10 ou 11 horas?",
  "Você está no Texas, então são 9 da manhã no seu horário (10 AM ET). A confirmação já chegou por aí.",
  "Você está no Texas, então são 10 da manhã no seu horário (11 AM ET). A confirmação já chegou por aí.");
errada("a hora de agora não é pedido", "Agora São 9:00 am no Texas",
  "A reunião está marcada para terça, 12/29, às 9 da manhã no seu horário (10 AM ET).",
  "A reunião está marcada para terça, 12/29, às 10 da manhã no seu horário (11 AM ET).");
errada("o lead pergunta pela hora errada", "É às 9 mesmo?", NOVE, DEZ);
errada("a frase começa no lembrete e afirma a reunião", "me lembra na terça?",
  "Te lembro na terça que sua reunião está marcada para as 9 da manhã no seu horário (10 AM ET).",
  "Te lembro na terça que sua reunião está marcada para as 10 da manhã no seu horário (11 AM ET).");
errada("só os minutos errados", "Ok", "Terça, 12/29, às 10:30 da manhã no seu horário (11:30 AM ET).", "Terça, 12/29, às 10 da manhã no seu horário (11:00 AM ET).");
errada("a hora do lead sem dizer que é dele", "Ok", "Sua reunião está marcada para terça às 9 da manhã (10 AM ET).", "Sua reunião está marcada para terça às 10 da manhã (11 AM ET).");
errada("e com a da conta na frente", "Ok", "Sua reunião está marcada para terça às 10 AM ET (9 da manhã aí).", "Sua reunião está marcada para terça às 11 AM ET (10 da manhã aí).");
errada("01/04 é 4 de janeiro", "Ok", "Sua reunião está marcada para 01/04 às 7 da noite ET.", "Sua reunião está marcada para 01/04 às 8 da noite ET.", { reunioes: ["2027-01-04T20:00:00-05:00"], fusoLead: null });
errada("repetir a hora da reunião não é pedir outra", "Terça às 10 então",
  "Combinado! Terça, 12/29, às 9 da manhã no seu horário (10 AM ET).", "Combinado! Terça, 12/29, às 10 da manhã no seu horário (11 AM ET).");
errada("Califórnia", "Que horas é a reunião mesmo?",
  "Amanhã, 12/28, às 7 da manhã no seu horário (10 AM ET). Qualquer dúvida é só chamar por aqui 😊",
  "Amanhã, 12/28, às 10 da manhã no seu horário (1 PM ET). Qualquer dúvida é só chamar por aqui 😊", { reunioes: ["2026-12-28T13:00:00-05:00"], fusoLead: PT });
errada("só uma das duas horas está errada", "Ok",
  "Sua reunião está marcada para terça às 10 da manhã no seu horário (10 AM ET).",
  "Sua reunião está marcada para terça às 10 da manhã no seu horário (11 AM ET).");
errada("sem fuso no texto, ganha os dois", "Ok",
  "Sua reunião está marcada para terça às 9 da manhã.", "Sua reunião está marcada para terça às 10 da manhã no seu horário (11 AM ET).");
errada("lead no fuso da conta", "Ok", "Te vejo na terça às 9 da manhã!", "Te vejo na terça às 11 da manhã!", { fusoLead: null });
errada("'9 a.m.' não parte a frase", "Ok",
  "Sua reunião está marcada para terça, às 9 a.m. no seu horário (10 a.m. ET). Até lá!",
  "Sua reunião está marcada para terça, às 10 am no seu horário (11 am ET). Até lá!");
errada("'ao meio-dia'", "Ok", "A reunião de terça está marcada ao meio-dia.", "A reunião de terça está marcada às 11 da manhã.", { fusoLead: null });
errada("pergunta que só confirma", "Ok",
  "Sua reunião está marcada para terça às 9 da manhã no seu horário (10 AM ET), certo?",
  "Sua reunião está marcada para terça às 10 da manhã no seu horário (11 AM ET), certo?");
errada("com duas reuniões, vale a do dia dito", "Ok",
  "Até terça, 12/29, às 9 da manhã no seu horário (10 AM ET).", "Até terça, 12/29, às 10 da manhã no seu horário (11 AM ET).", { reunioes: [SEG, TER] });

console.log("\n2) O resto fica como está");
const igual = (nome: string, lead: string, texto: string | string[], cena: Cena = {}) => {
  const bolhas = [texto].flat(), r = acertarHoraDaReuniao(bolhas, input(lead, cena));
  t(nome, r.messages.join("|") === bolhas.join("|") && r.correcoes.length === 0, r);
};
igual("a hora certa, nos dois relógios", "Ok", "Terça, 12/29, às 10 da manhã no seu horário (11 AM ET). Até lá!");
igual("a hora certa, sem fuso, em qualquer um dos relógios", "Ok", ["Sua reunião está marcada para terça às 10 da manhã.", "Te vejo na terça às 11 da manhã."]);
igual("sem reunião", "Ok", NOVE, { reunioes: [] });
igual("outro dia", "Ok", ["Sua reunião está marcada para quarta, 12/30, às 9 da manhã no seu horário (10 AM ET).", "Te vejo amanhã às 9 da manhã no seu horário (10 AM ET)!"]);
igual("lista de horários", "quais horários na terça?", "Na terça: às 9 da manhã no seu horário (10 AM ET) e às 2 da tarde no seu horário (3 PM ET).");
igual("pergunta que oferece com 'marcada'", "Ok", "Quer que eu deixe marcada para terça às 9 da manhã no seu horário (10 AM ET)?");
igual("a duração", "Ok", "Sua reunião está marcada para terça às 10 da manhã no seu horário (11 AM ET), 1h de conversa.");
igual("oferta de duas horas", "tem mais tarde?", "Tenho terça, 12/29, às 2 da tarde no seu horário (3 PM ET) ou às 5 da tarde no seu horário (6 PM ET).");
igual("oferta de uma hora", "Ok", "Terça também tenho às 2 da tarde no seu horário (3 PM ET).");
igual("oferta numa bolha, a pergunta na outra", "Ok", ["Terça, 12/29, às 9 da manhã no seu horário (10 AM ET).", "Fica bom para você?"]);
igual("pergunta", "Ok", "Terça às 9 da manhã no seu horário (10 AM ET) fica bom?");
for (const m of ["Vamos remarcar", "infelizmente não poderei participar", "Posso mudar para quarta?", "tem outro horário?", "dá para ser mais tarde?"]) igual(`o lead: "${m}"`, m, NOVE);
igual("🔴 a hora que o lead pediu, nem a do outro relógio", "Dá para ser às 9 da manhã?", NOVE);
igual("a mudança dada como feita (guarda 4)", "Ok", "Mudei: na terça sua reunião está marcada para as 9 da manhã no seu horário (10 AM ET).");
igual("a hora antiga", "Sim, confirmado.", "Vi aqui que a reunião estava marcada para terça, 12/29, às 9 da manhã no seu horário (10 AM ET), mas ela mudou.");
igual("hora do lembrete", "me lembra na terça?", "Te mando um lembrete na terça às 9 da manhã no seu horário (10 AM ET).");
igual("🔴 até quando vai, nem a do outro relógio", "Ok", "Terça a gente conversa e termina até as 9 da manhã no seu horário (10 AM ET).");
igual("das 9 às 10", "Ok", "Terça, das 9 às 10 da manhã no seu horário (11 AM ET).");
igual("a hora de agora", "Que horas são aí?", "Agora são 2:54 da tarde ET.");
igual("hora solta, sem falar da reunião", "Ok", "Terça, às 9 da manhã.");
igual("duas reuniões no mesmo dia", "Ok", NOVE, { reunioes: [TER, "2026-12-29T18:00:00-05:00"] });

console.log("\n3) 'Está marcada' é verdade quando a reunião existe");
const verdade = (nome: string, sim: boolean, lead: string, texto: string, cena: Cena = {}) => t(nome, confirmaReuniaoQueExiste(texto, input(lead, cena)) === sim);
const MARCADA = "Sua reunião está marcada para terça, 12/29, às 10 da manhã no seu horário (11 AM ET).";
verdade("dia e hora dela, nos dois relógios", true, "👍🏻", MARCADA);
verdade("vale a segunda reunião", true, "Ok", MARCADA, { reunioes: [SEG, TER] });
verdade("sem reunião", false, "Ok", MARCADA, { reunioes: [] });
verdade("fuso trocado no texto (10 AM ET)", false, "Ok", "Sua reunião está marcada para terça às 10 AM ET.");
verdade("01/04 é 4 de janeiro", true, "Ok", "Sua reunião está marcada para 01/04 às 8 da noite ET.", { reunioes: ["2027-01-04T20:00:00-05:00"] });
verdade("amanhã, e ela é na terça", false, "Ok", "Sua reunião está marcada para amanhã às 10 da manhã no seu horário (11 AM ET).");
verdade("outros minutos", false, "Ok", "Sua reunião está marcada para terça às 10:30 da manhã no seu horário (11:30 AM ET).");
verdade("outro dia", false, "Ok", "Sua reunião está marcada para quarta às 10 da manhã no seu horário (11 AM ET).");
for (const m of ["👍🏻", "Perfeito !", "Sim", "Agora São 1:36 pm no Texas", "É 10 ou 11 horas?", "até terça"]) verdade(`sem hora no texto, e o lead: "${m}"`, true, m, "Tá confirmado! 😊");
for (const m of ["quero remarcar", "pode ser às 3?", "dia 30", "sexta então", "não vou conseguir"]) verdade(`sem hora no texto, e o lead: "${m}"`, false, m, "Tá confirmado! 😊");
verdade("com a hora dela, mesmo se ele falou de outra", true, "pode ser às 3?", MARCADA);
{
  const troca = (bolhas: string[], tentouAgendar: boolean, existe?: (b: string) => boolean) =>
    aplicarGuardaDeConfirmacao(bolhas, { afirmaAgendamento: bolhas.some(claimsBooking), tentouAgendar, agendouComSucesso: false }, existe);
  const existe = (b: string) => confirmaReuniaoQueExiste(b, input("Ok", {}));
  const OUTRA = "Sua reunião está marcada para quarta, 12/30, às 9 da manhã no seu horário (10 AM ET).";
  t("a bolha da reunião que existe sai como está", !troca([MARCADA], false, existe).bloqueou);
  t("sem saber da reunião, troca como sempre", troca([MARCADA], false).motivo === "sem_booking_no_turno");
  const mista = troca(["Oi, Paula!", MARCADA, OUTRA], false, existe);
  t("🔴 a outra bolha, de um dia que não existe, é trocada", mista.bloqueou && mista.mensagens[1] === MARCADA && !claimsBooking(mista.mensagens[2]), mista);
  const falhou = troca([MARCADA], true, existe);
  t("🔴 agendamento que falhou no turno: troca mesmo assim", falhou.bloqueou && falhou.motivo === "booking_falhou", falhou);
}

console.log("\n4) O que o modelo lê");
const CONFIRMA = "Olá Paula! Gostaria de confirmar nosso encontro agendado para: 12/29/2026 10:00 AM *no seu fuso horário!*";
{
  const linha = textoDaReuniaoMarcada(TER, ET, CT);
  t("a reunião nos dois relógios", linha.startsWith("ESTE LEAD JÁ TEM REUNIÃO: terça-feira, 29 de dezembro, às 10 da manhã no seu horário (11 AM ET)."), linha);
  t("sem reunião, nada", textoDaReuniaoMarcada(null, ET, CT) === "");
  const turnos = (content: string, role: "assistant" | "user" = "assistant") => [{ role, content }];
  const anota = (c: string, lead: string | null = CT, iso: string | null = TER, role?: "user") => anotarHoraDaReuniao(turnos(c, role), iso, ET, lead)[0].content;
  t("a hora da confirmação ganha o fuso", anota(CONFIRMA) === CONFIRMA.replace("10:00 AM", "10:00 AM CT (11:00 AM ET)"), anota(CONFIRMA));
  t("e a do lembrete no relógio da conta também", anota("Lembrete: amanhã às 11:00 AM.") === "Lembrete: amanhã às 11:00 AM ET (10:00 AM CT).", anota("Lembrete: amanhã às 11:00 AM."));
  for (const [nome, texto, lead, iso, role] of [
    ["outra hora", "Nosso horário é até 9:00 PM, com pausa às 10:30 AM e às 11:30 AM.", CT, TER], ["hora que já tem fuso", "Terça às 11:00 AM ET.", CT, TER], ["fala do lead", "10:00 AM", CT, TER, "user"],
    ["lead no fuso da conta", "Lembrete: amanhã às 11:00 AM.", ET, TER], ["fuso desconhecido", CONFIRMA, null, TER], ["sem reunião", CONFIRMA, CT, null],
  ] as Array<[string, string, string | null, string | null, "user"?]>) t(`fica igual: ${nome}`, anota(texto, lead, iso, role) === texto, anota(texto, lead, iso, role));
  const crm = [{ inicioIso: TER }, { inicioIso: SEG }, { inicioIso: "2026-12-26T10:00:00-05:00" }];
  t("reuniões: a próxima primeiro, sem a que passou", reunioesFuturas(crm, null, AGORA).join() === [SEG, TER].join());
  t("a que acabamos de marcar vem antes, sem repetir", reunioesFuturas(crm, "2026-12-29T16:00:00Z", AGORA).join() === ["2026-12-29T16:00:00Z", SEG].join());
  t("sem leitura do CRM", reunioesFuturas(null, null, AGORA).length === 0 && reunioesFuturas(undefined, TER, AGORA).join() === TER);
  t("a que acabamos de marcar e já passou não conta", reunioesFuturas(crm, "2026-12-27T14:50:00-05:00", AGORA).join() === [SEG, TER].join());
}

console.log("\n5) O lead do Texas com reunião às 10 dele: 'Ok' não move para as 10 da conta");
const FALAS = agruparFalas([
  { direction: "outbound", body: "Fechado, Paula! Terça-feira, 12/29, às 10 da manhã no seu horário (11 AM ET). A confirmação chega por aqui. 😊", dateAdded: "2026-12-27T19:36:40Z" },
  { direction: "outbound", body: CONFIRMA, dateAdded: "2026-12-27T19:36:55Z" },
]);
const UMA_ANTES = "2026-12-29T10:00:00-05:00", UMA_DEPOIS = "2026-12-29T12:00:00-05:00";
const LIVRES = [UMA_ANTES, TER, UMA_DEPOIS, "2026-12-29T16:00:00-05:00", "2026-12-30T11:00:00-05:00", "2026-12-30T15:00:00-05:00"];
const escolheu = (mensagem: string, startIso: string, falasAnteriores = FALAS) =>
  leadEscolheuHorario({ mensagem, startIso, falasAnteriores, fusoLista: ET, fusoLead: CT, slotsIso: LIVRES, reuniaoIso: TER, agora: AGORA }).escolheu;
for (const m of ["Ok", "👍", "Sim", "Ok obrigada", "Mas se puder me lembrar na terça-feira agradeço", "É 10 ou 11 horas?", "Agora São 1:36 pm no Texas"]) t(`não escolheu: "${m}"`, !escolheu(m, UMA_ANTES) && (m.includes("11") || !escolheu(m, UMA_DEPOIS)));
t("pediu outra hora: escolheu", escolheu("pode ser às 9?", UMA_ANTES) && escolheu("pode ser às 11 em vez das 10?", UMA_DEPOIS) && escolheu("dá para ser às 3 da tarde?", "2026-12-29T16:00:00-05:00"));
t("a mesma hora em outro dia é outra: escolheu", escolheu("pode ser quarta às 10?", "2026-12-30T11:00:00-05:00"));
const COM_OFERTA = [{ texto: "Terça, 12/29, também tenho às 11 da manhã no seu horário (12 PM ET). Quer mudar?", em: "2026-12-27T19:40:00Z" }, ...FALAS];
t("aceitou uma oferta nossa de mudar: escolheu", escolheu("Sim", UMA_DEPOIS, COM_OFERTA));

async function main() {
  console.log("\n6) A guarda no turno");
  const book = (start_time: string): AIAction => ({ type: "book_appointment", start_time });
  const turno = async (lead: string, message: string[], actions: AIAction[] = [], o: Partial<AgendaGuardInput> = {}) => {
    let refez = 0;
    const resposta: AIResponse = { message, should_send_message: true, actions, internal_notes: "", collected_data: {}, conversation_status: "booked" };
    const r = await aplicarGuardasDeAgenda({
      resposta, slotsIso: LIVRES.filter((s) => s !== TER), fusoLista: ET, fusoLead: CT, pularOferta: true, agora: AGORA, mensagemDoLead: lead, falasAnteriores: FALAS,
      reuniaoMarcada: async () => ({ inicioIso: TER }), reunioesDoLead: [TER], regenerar: async () => { refez++; return null; }, ...o,
    });
    return { refez, texto: [r.resposta.message].flat().join("|"), acoes: r.resposta.actions.map((a) => a.start_time ?? a.type), notas: r.notas, status: r.resposta.conversation_status };
  };
  {
    const r = await turno("Ok", [NOVE], [book(UMA_ANTES)]);
    t("🔴 'Ok': a hora sai certa, a mudança não vai e nada é refeito", r.texto === DEZ && r.acoes.length === 0 && r.refez === 0 && r.status === "booked", r);
    t("e as duas horas trocadas ficam no registro do turno", r.notas.filter((n) => n.startsWith('reunião: "')).length === 2, r.notas);
    const velho = await turno("Ok", [NOVE], [book(UMA_ANTES)], { reunioesDoLead: undefined });
    t("sem as reuniões do turno, a guarda 4 ainda acerta com a dela", velho.texto === DEZ && velho.acoes.length === 0 && velho.refez === 0, velho);
  }
  {
    const r = await turno("Ok", [NOVE], [book(TER)]);
    t("texto errado e ação repetindo a reunião: o texto sai certo e a ação segue (o executor não mexe)", r.texto === DEZ && r.acoes.join() === TER && r.refez === 0, r);
  }
  {
    const r = await turno("Ok", [DEZ], [], { pularOferta: false });
    t("🔴 marcada pela equipe: a hora dela não é 'horário que não existe'", r.texto === DEZ && r.refez === 0 && r.notas.length === 0, r);
    const antes = await turno("Ok", [DEZ], [], { pularOferta: false, reunioesDoLead: undefined });
    t("(sem saber dela, refazia)", antes.refez === 1, antes);
  }
  {
    const ONZE = "Fechado, Paula! Terça-feira, 12/29, às 11 da manhã no seu horário (12 PM ET).";
    const aceitou = await turno("Sim", [ONZE], [book(UMA_DEPOIS)], { falasAnteriores: COM_OFERTA });
    t("🔴 aceitou a nossa oferta de mudar: muda, e o texto fala da hora nova", aceitou.texto === ONZE && aceitou.acoes.join() === UMA_DEPOIS && aceitou.refez === 0, aceitou);
    const TRES = "Fechado, Paula! Terça-feira, 12/29, às 3 da tarde no seu horário (4 PM ET).";
    const r = await turno("Dá para ser às 3 da tarde?", [TRES], [book("2026-12-29T16:00:00-05:00")]);
    t("🔴 o lead pediu para mudar: muda, com o texto dele", r.texto === TRES && r.acoes.join() === "2026-12-29T16:00:00-05:00" && r.refez === 0, r);
  }
  {
    const r = await turno("na verdade estou na Florida", [NOVE]);
    t("o lead acabou de citar outro estado: sai só a hora do leste (H130), e a certa", r.texto === "Sua reunião está marcada para terça, 12/29, às 11 da manhã, horário do leste (ET).", r);
  }
  {
    const CEDO = "2026-12-29T09:00:00-05:00"; // 8 da manhã no Texas, marcada pela equipe
    const OITO = "Sua reunião está marcada para terça, 12/29, às 8 da manhã no seu horário (9 AM ET).";
    for (const [nome, o] of [["tarde e noite", { preferirTardeNoite: true }], ["o quanto antes", { quantoAntes: { opcoes: [], antecedenciaMin: 120, ultimaOferta: null, ordem: null, iso: [], folga: [] } as unknown as AgendaGuardInput["quantoAntes"] }]] as const) {
      const r = await turno("Ok", [OITO], [], { pularOferta: false, reunioesDoLead: [CEDO], reuniaoMarcada: async () => ({ inicioIso: CEDO }), ...o });
      t(`reunião de manhã em agente de ${nome}: lembrar dela não é oferecer cedo`, r.texto === OITO && r.refez === 0, r);
    }
  }

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.error("quebrou:", e); process.exitCode = 1; });
