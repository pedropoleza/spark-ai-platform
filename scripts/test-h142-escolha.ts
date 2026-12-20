/**
 * H142 (Alves Cury, 19/12/2026): "a primeira" é uma escolha. O lead que aponta para um horário da
 * nossa oferta sai do turno com a reunião marcada, e a oferta de quem está combinando o horário
 * não é cortada como pergunta repetida.
 * Rodar: npx tsx scripts/test-h142-escolha.ts
 */
import { escolhaDoLead, falaDeHorario, ofertaNaMesa, perguntaDeHorario, type OfertaNaMesa } from "@/lib/queue/escolha-curta";
import { lerHoras, montarQuantoAntes, ultimaOfertaDita } from "@/lib/queue/slot-offer-guard";
import { horariosCitados } from "@/lib/queue/lead-timezone";
import { conferirConversaoDeFuso } from "@/lib/queue/conversao-fuso-guard";
import { deDataAmericana } from "@/lib/queue/data-americana";
import { aplicarGuardasDeAgenda } from "@/lib/queue/agenda-guard";
import { stripRepeatedAsks, turnRepeatVerdict } from "@/lib/queue/followup-repeat-guard";
import { buildRuntimeContext } from "@/lib/ai/sales-prompt-builder";
import type { AIResponse } from "@/types/ai";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

const ET = "America/New_York", CT = "America/Chicago";
const em = (dia: string, hm: string) => `2026-12-${dia}T${hm}:00-05:00`;
// 17/12 é quinta; 21/12, segunda.
const QUI18 = em("17", "18:00"), QUI20 = em("17", "20:00"), SEX930 = em("18", "09:30"), SEG11 = em("21", "11:00"), SEG18 = em("21", "18:00"), TER10 = em("22", "10:00");
const AGENDA = [QUI18, QUI20, SEX930, em("18", "14:00"), SEG11, SEG18, TER10];
const AGORA = new Date(em("17", "15:00"));

async function main() {
  console.log("\n1) O que é escolha, e de qual horário");
  const mesa = (opcoes: Array<string | null>, recente = true): OfertaNaMesa => ({ opcoes, recente });
  const ler = (fala: string, m: OfertaNaMesa | null, fusoLead: string | null = null) => escolhaDoLead(fala, m, { fusoLista: ET, fusoLead });
  const DUAS = mesa([QUI18, SEX930]);
  const escolhe: Array<[string, string]> = [
    ["A primeira", QUI18], ["a primeira 😊", QUI18], ["Pode ser a primeira", QUI18], ["Pode ser a primeira, obrigada!", QUI18], ["primeira opção", QUI18],
    ["O primeiro", QUI18], ["o primeiro horário está ótimo pra mim", QUI18], ["Sim, a primeira", QUI18], ["prefiro a 1ª", QUI18], ["opção 1", QUI18],
    ["Boa tarde! Quero a primeira por favor", QUI18], ["A primeira. Vai ser por Zoom?", QUI18], ["fica melhor o mais cedo", QUI18], ["pra mim a primeira opção funciona", QUI18],
    ["A segunda", SEX930], ["pode ser o segundo", SEX930], ["segunda opção", SEX930], ["a 2ª", SEX930], ["A última", SEX930], ["o mais tarde", SEX930], ["pode marcar na segunda opção", SEX930],
    ["A 1 opçao", QUI18], ["a 2 opção", SEX930], ["Seria a primeira", QUI18], ["primeiro", QUI18], ["Primeiro horário. É por Zoom?", QUI18],
  ];
  for (const [fala, iso] of escolhe) ok(`"${fala}"`, ler(fala, DUAS)?.iso === iso, ler(fala, DUAS));
  const naoEscolhe = [
    "qual é a primeira?", "a primeira não posso", "nenhuma das duas", "a primeira ou a segunda", "a primeira, mas às 7", "a primeira, só que amanhã", "pode ser", "sim",
    "pode ser segunda", "na segunda", "segunda de manhã", "talvez a primeira", "depois te falo", "a primeira vez que faço isso", "minha primeira casa", "qualquer uma", "tanto faz",
    "Às 6", "obrigada", "ok", "é a primeira reunião que faço, pode ser outra hora?", "o mais cedo possível", "não quero a primeira", "", "[media]", "👍",
    // Falas reais de leads (90 dias até 19/12): "primeiro" é advérbio, e a frase cortada continua na próxima mensagem.
    "Primeiro eu quero saber o nome do seguro", "Primeiro vou perguntar ela e te falo", "Preciso ver no no.meu trabalho primeiro", "A última é no", "Primeira vez", "1o horas segunda", "Essa é a unica opçao que tenho?",
    "Primeiro. Quanto custa?",
  ];
  for (const fala of naoEscolhe) ok(`fica com o modelo: "${fala}"`, ler(fala, DUAS) === null, ler(fala, DUAS));
  ok("\"a segunda\" com segunda-feira na 1ª posição: ambíguo", ler("a segunda", mesa([SEG11, TER10])) === null);
  ok("\"a segunda\" quando a 2ª opção é a segunda-feira: as duas leituras batem", ler("a segunda", mesa([SEX930, SEG11]))?.iso === SEG11);
  // Laboratório de 19/12 (sábado), com o código anterior: "A segunda" marcou às 11 da manhã em 6 de 6.
  ok("\"a segunda\" com as duas na segunda-feira: é a 2ª opção", ler("a segunda", mesa([SEG11, SEG18]))?.iso === SEG18);
  for (const fala of ["Segunda", "Pode ser na segunda", "Segunda está ótimo"]) ok(`"${fala}" com as duas na segunda-feira: é o dia, o modelo pergunta a hora`, ler(fala, mesa([SEG11, SEG18])) === null);
  ok("\"a segunda opção\" não se confunde com o dia", ler("a segunda opção", mesa([SEG11, TER10]))?.iso === TER10);
  ok("o dia da semana também é conferido no relógio do lead", ler("a segunda", mesa(["2026-12-22T00:30:00-05:00", TER10]), CT) === null);
  for (const fala of ["pode ser", "sim", "Sim!", "ok", "pode marcar", "👍", "fechado", "bora", "esse mesmo", "pode ser sim, obrigada", "Sim, por favor", "ok muito obrigada!"]) {
    ok(`uma opção só, "${fala}": aceitou`, ler(fala, mesa([QUI18]))?.iso === QUI18, ler(fala, mesa([QUI18])));
  }
  for (const fala of ["obrigada", "muito obrigada", "pode ser, mas qual o valor?", "pode ser, e o horário da reunião?", "sim, e quanto custa?", "não", "não, obrigada"]) ok(`uma opção só, "${fala}": não`, ler(fala, mesa([QUI18])) === null);
  ok("\"pode ser\" que responde a outra pergunta não aceita o horário", ler("pode ser", mesa([QUI18], false)) === null);
  ok("a posição vale mesmo com outra pergunta no meio", ler("a primeira", mesa([QUI18, SEX930], false))?.iso === QUI18);
  ok("escolheu um que já saiu da agenda", ler("a primeira", mesa([null, SEX930]))?.iso === null && ler("a primeira", mesa([null, SEX930])) !== null);
  ok("a outra posição continua certa quando a primeira saiu", ler("a segunda", mesa([null, SEX930]))?.iso === SEX930);
  ok("\"o mais cedo\" com uma que já saiu: não dá para saber", ler("o mais cedo", mesa([null, SEX930])) === null);
  ok("posição que a oferta não tem", ler("a segunda", mesa([QUI18])) === null);
  ok("sem oferta nenhuma", ler("a primeira", null) === null && ler("a primeira", mesa([])) === null);

  console.log("\n2) A oferta relida na ordem em que saiu");
  const fala = (texto: string, hm = "14:50") => [{ texto, em: em("17", hm) }];
  const dita = (texto: string, slots = AGENDA, fusoLead: string | null = null) => ultimaOfertaDita(fala(texto), slots, ET, { agora: AGORA, fusoLead, ler: deDataAmericana })?.opcoes;
  ok("formato da conta (mês/dia)", String(dita("Tem hoje, 12/17, às 6 da noite ET ou amanhã, 12/18, às 9:30 da manhã ET. Qual fica melhor para você?")) === `${QUI18},${SEX930}`);
  ok("a ordem é a da fala, não a da agenda", String(dita("Tem amanhã, 12/18, às 9:30 da manhã ET ou hoje às 6 da noite ET?")) === `${SEX930},${QUI18}`);
  const noTexas = "Tem hoje, 12/17, às 5 da tarde no seu horário (6 PM ET) ou às 7 da noite no seu horário (8 PM ET). Qual fica melhor?";
  ok("a hora do parêntese é a mesma, no outro fuso", String(dita(noTexas, AGENDA, CT)) === `${QUI18},${QUI20}`, dita(noTexas, AGENDA, CT));
  ok("e com a primeira já ocupada continua uma posição só", JSON.stringify(dita(noTexas, [QUI20, SEX930], CT)) === JSON.stringify([null, QUI20]), dita(noTexas, [QUI20, SEX930], CT));
  ok("as horas divididas com o dia na bolha de antes", String(dita("Consigo hoje, 12/17.\nÀs 6 da noite ET ou às 8 da noite ET?")) === `${QUI18},${QUI20}`);
  ok("horário que a gente disse que não dá não conta como opção", String(dita("Hoje às 6 da noite não está disponível. Tenho amanhã às 9:30 da manhã ET ou às 2 da tarde ET.")) === `${SEX930},${AGENDA[3]}`, dita("Hoje às 6 da noite não está disponível. Tenho amanhã às 9:30 da manhã ET ou às 2 da tarde ET."));

  console.log("\n3) Até quando a oferta vale");
  const of = { opcoes: [QUI18, SEX930], fala: 0 };
  const m1 = (ultima: string, f = 1) => ofertaNaMesa({ ...of, fala: f }, [{ texto: ultima }, { texto: "oferta" }, { texto: "x" }]);
  ok("na última fala", !!ofertaNaMesa(of, [{ texto: "Tem hoje às 6 ou amanhã às 9:30. Qual fica melhor?" }])?.recente);
  ok("uma fala depois, ainda sobre o horário", m1("É por Zoom sim! Qual dos dois fica melhor?")?.recente === false && !!m1("É por Zoom sim!"));
  ok("uma fala depois, com outra pergunta", m1("Entendi! Você tem filhos?") === null);
  ok("duas falas depois", m1("Certo!", 2) === null);
  ok("oferta e pergunta de outra coisa na mesma fala: só \"pode ser\" não vale", ofertaNaMesa({ opcoes: [QUI18], fala: 0 }, [{ texto: "Tenho hoje às 6 da noite. Qual é o seu nome completo?" }])?.recente === false);

  console.log("\n4) \"E meia\"");
  const hm = (t: string) => lerHoras(t).map((h) => `${h.leituras.join("/")}:${h.min}`).join(" ");
  ok("na nossa fala", hm("sexta às 8 e meia da manhã ou às 7 e meia") === "8:30 7/19:30" && hm("meio-dia e meia") === "12:30" && hm("sexta 8 e meia") === "8/20:30", [hm("sexta às 8 e meia da manhã ou às 7 e meia"), hm("meio-dia e meia"), hm("sexta 8 e meia")]);
  ok("sem \"e meia\" nada muda", hm("às 8 da manhã, às 9:30 ou meio-dia") === "8:0 9/21:30 12:0" && hm("tenho 2 e 3 filhos") === "");
  const doLead = (t: string) => horariosCitados(t).map((h) => `${h.leituras.join("/")}:${h.min}`).join(" ");
  ok("na fala do lead", doLead("pode ser 8 e meia da noite") === "20:30" && doLead("às 7 e meia") === "7/19:30" && doLead("7h e meia") === "7/19:30" && doLead("às 8 horas e meia") === "8/20:30", [doLead("pode ser 8 e meia da noite"), doLead("às 7 e meia"), doLead("7h e meia"), doLead("às 8 horas e meia")]);
  const conv = conferirConversaoDeFuso(["Sexta tem às 8 e meia da manhã no seu horário (9:30 AM ET). Fica bom?"], { fusoLista: ET, fusoLead: CT, slotsIso: AGENDA, agora: AGORA });
  ok("a conversão de fuso certa não é 'corrigida' (saía \"8:30 da manhã e meia da manhã\")", conv.correcoes.length === 0 && conv.messages[0].includes("às 8 e meia da manhã no seu horário (9:30 AM ET)"), conv);

  console.log("\n5) O que o turno sabe e o que o modelo lê");
  const sabe = (mensagem: string, texto: string, p: { slots?: string[]; fusoLead?: string | null; citado?: string; semOferta?: boolean; antes?: string[] } = {}) =>
    montarQuantoAntes({
      slotsIso: p.slots ?? AGENDA, fusoLista: ET, fusoLead: p.fusoLead ?? null, antecedenciaMin: 120, agora: AGORA, jaOferecidos: [], ler: deDataAmericana, semOferta: !!p.semOferta,
      falas: [...fala(texto), ...(p.antes ?? []).map((t, i) => ({ texto: t, em: em("17", `14:${40 - i}`) }))], mensagem, citado: p.citado,
    });
  const OFERTA = "Tem hoje, 12/17, às 6 da noite ET ou amanhã, 12/18, às 9:30 da manhã ET. Qual fica melhor para você?";
  const s1 = sabe("A primeira", OFERTA);
  ok("a escolha vai pronta, com o horário falado", s1.escolha?.iso === QUI18 && s1.escolha.falado === "quinta-feira, 17 de dezembro, às 6 da tarde ET".replace("6 da tarde", "6 da noite"), s1.escolha);
  ok("no horário do lead", sabe("a segunda", noTexas, { fusoLead: CT }).escolha?.falado.includes("às 7 da noite no seu horário (8 PM ET)") === true);
  ok("reunião já marcada: nada", sabe("A primeira", OFERTA, { semOferta: true }).escolha === null);
  ok("citou a própria oferta", sabe("A primeira", OFERTA, { citado: OFERTA.slice(0, 80) }).escolha?.iso === QUI18);
  ok("citou outra mensagem nossa: fica com o modelo", sabe("A primeira", OFERTA, { citado: "Tenho terça às 10 ou quarta às 3" }).escolha === null);
  ok("oferta numa fala, \"Qual dos dois?\" na seguinte", sabe("a primeira", "É por Zoom sim! Qual dos dois fica melhor?", { antes: [OFERTA] }).escolha?.iso === QUI18);
  const ctx = (qa: ReturnType<typeof sabe>) => buildRuntimeContext({
    config: { objective: "qualification_and_booking", data_fields: [], timezone_config: null } as never, agentType: "sales_agent", contactName: "Ana", collectedData: {}, locationName: "Conta",
    currentDate: "17/12/2026", timezone: ET, availableSlots: "Thursday, December 17: 6:00 PM ET", quantoAntes: qa,
  } as Parameters<typeof buildRuntimeContext>[0]);
  const p1 = ctx(s1);
  ok("o prompt manda agendar o escolhido", p1.includes(`O LEAD ACABOU DE ESCOLHER, na sua última oferta: quinta-feira, 17 de dezembro, às 6 da noite ET`) && p1.includes(`start_time "${QUI18}"`), p1.slice(-1200));
  ok("e não oferece as 2 de novo", !p1.includes("QUANTO ANTES") && !p1.includes("Ao PROPOR"));
  const perdida = sabe("A primeira", OFERTA, { slots: [SEX930, SEG11, SEG18] });
  const p2 = ctx(perdida);
  ok("escolheu o que já saiu: avisa e oferece as de agora", perdida.escolha?.iso === null && p2.includes("já saiu da agenda") && p2.includes("1) sexta-feira, 18 de dezembro, às 9:30 da manhã ET") && !p2.includes("DA SUA ÚLTIMA OFERTA"), p2.slice(-1200));
  ok("sem escolha, o texto de sempre", ctx(sabe("quero marcar", OFERTA)).includes("REUNIÃO O QUANTO ANTES") && !ctx(sabe("quero marcar", OFERTA)).includes("ACABOU DE ESCOLHER"));

  console.log("\n6) A guarda: escolheu, sai marcado");
  const resp = (message: string[], iso?: string, extra: Partial<AIResponse> = {}): AIResponse => ({
    message, should_send_message: true, actions: iso ? [{ type: "book_appointment", start_time: iso, calendar_id: "CAL", title: "Zoom - Ana" }] : [], internal_notes: "", collected_data: {}, conversation_status: iso ? "booked" : "active", ...extra,
  });
  const CERTA = resp(["Fechado! Quinta-feira, 17 de dezembro, às 6 da noite ET."], QUI18);
  const guarda = async (r: AIResponse, refeito: AIResponse | null, qa = s1) => {
    const diretivas: string[] = [];
    const g = await aplicarGuardasDeAgenda({
      resposta: r, slotsIso: AGENDA, fusoLista: ET, fusoLead: null, mensagemDoLead: "A primeira", pularOferta: false, quantoAntes: qa, agora: AGORA, falasAnteriores: fala(OFERTA),
      regenerar: async (d) => { diretivas.push(d); return refeito; },
    });
    const a = g.resposta.actions.filter((x) => x.type === "book_appointment");
    return { ...g, diretivas, msg: ([] as string[]).concat(g.resposta.message).join(" "), marcou: a.map((x) => x.start_time).join(), acao: a[0] };
  };
  const g0 = await guarda(CERTA, null);
  ok("marcou o escolhido: nada a fazer", g0.notas.length === 0 && g0.diretivas.length === 0 && g0.marcou === QUI18);
  const ignora: Array<[string, AIResponse]> = [
    ["perguntou qual dos dois", resp(["Perfeito! Qual dos dois fica melhor para você?"])],
    ["pediu para confirmar", resp(["Ótimo! Hoje às 6 da noite ET funciona para você?"])],
    ["ofereceu outros", resp(["Tenho segunda, 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET. Qual prefere?"])],
    ["marcou a outra opção", resp(["Fechado! Sexta-feira, 18 de dezembro, às 9:30 da manhã ET."], SEX930)],
    ["marcou o certo e disse outro", resp(["Fechado! Sexta-feira, 18 de dezembro, às 9:30 da manhã ET."], QUI18)],
    ["só prometeu", resp(["Perfeito, vou confirmar com o especialista!"])],
  ];
  for (const [nome, r] of ignora) {
    const g = await guarda(r, CERTA);
    ok(`${nome}: refaz uma vez dizendo qual foi`, g.diretivas.length === 1 && g.diretivas[0].includes(`start_time "${QUI18}"`) && !g.diretivas[0].includes("NÃO existe na agenda") && g.marcou === QUI18 && g.msg.includes("às 6 da noite"), { d: g.diretivas, msg: g.msg });
    const t = await guarda(r, r);
    ok(`${nome}, e insistiu: agenda o escolhido`, t.marcou === QUI18 && t.msg === "Combinado! Ficou marcado para quinta-feira, 17 de dezembro, às 6 da noite ET." && t.resposta.conversation_status === "booked", { msg: t.msg, marcou: t.marcou });
  }
  const duasNaSegunda = sabe("A segunda", "Tem segunda, 12/21, às 11 da manhã ET ou segunda, 12/21, às 6 da noite ET. Qual fica melhor para você?");
  const as11 = resp(["Fechado! Segunda-feira, 12/21, às 11 da manhã ET."], SEG11);
  const g11 = await guarda(as11, as11, duasNaSegunda);
  ok("\"a segunda\" lida como o dia e marcada às 11: sai às 6 da noite", g11.diretivas.length === 1 && g11.marcou === SEG18 && g11.msg.includes("às 6 da noite"), { marcou: g11.marcou, msg: g11.msg });
  const semResposta = await guarda(ignora[0][1], null);
  ok("a IA não respondeu ao refazer: agenda o escolhido", semResposta.marcou === QUI18);
  const deixa: Array<[string, AIResponse]> = [
    ["falta o nome", resp(["Perfeito! Para eu deixar confirmado, qual é o seu nome completo?"])],
    ["falta o estado, citando a confirmação", resp(["Claro! Antes de confirmar, em qual estado você mora?"])],
    ["a IA desqualificou", resp(["Entendi, obrigada pelo interesse!"], undefined, { conversation_status: "disqualified" })],
    ["passou para a equipe", resp(["Vou te passar para a equipe."], undefined, { conversation_status: "handed_off" })],
  ];
  for (const [nome, r] of deixa) {
    const g = await guarda(r, CERTA);
    ok(`${nome}: não força`, g.diretivas.length === 0 && g.marcou === "" && g.msg === ([] as string[]).concat(r.message).join(" "), g.msg);
  }
  const outras = resp(["Qual dos dois?"], undefined, { actions: [{ type: "add_tag", tag: "quente" }] });
  ok("as outras ações do turno ficam", (await guarda(outras, outras)).resposta.actions.some((a) => a.type === "add_tag"));
  ok("sem escolha, a guarda nova não existe", (await guarda(ignora[0][1], CERTA, sabe("quero marcar", OFERTA))).diretivas.length === 0);
  ok("escolheu o que já saiu: oferecer de novo é o certo", (await guarda(resp(["Esse acabou de ser preenchido. Tenho sexta, 18 de dezembro, às 9:30 da manhã ET. Fica bom?"]), CERTA, perdida)).diretivas.length === 0);

  console.log("\n7) Combinando horário, a oferta não é pergunta repetida");
  // Conversa real de 25/11: "Pode conversar sexta feira é um bom dia ok" recebeu "Sexta funciona sim! Qual fica melhor pra vc?".
  const antes = ["Vamos marcar um horário pra conversar?", "Ninguém quer descobrir na hora do aperto quem paga as contas, só me diz quando podemos conversar.", "Me passa seu nome completo?", "Pode me passar seu nome completo, por favor?"];
  const nova = ["Sexta funciona sim!", "Tenho sexta às 9:00 AM ou às 11:00 AM (horário de Nova York). Qual fica melhor pra vc?"];
  ok("antes: a 3ª oferta era cortada, e ia só a pergunta", turnRepeatVerdict(nova.join("\n"), antes).repeated && stripRepeatedAsks(nova, antes).messages.join(" ") === "Sexta funciona sim! Qual fica melhor pra vc?", stripRepeatedAsks(nova, antes));
  ok("agora passa inteira", !turnRepeatVerdict(nova.join("\n"), antes, { combinandoHorario: true }).repeated && stripRepeatedAsks(nova, antes, { combinandoHorario: true }).messages.join() === nova.join());
  const comNome = [...nova, "E me passa seu nome completo?"];
  ok("o dado pedido pela 3ª vez continua cortado", turnRepeatVerdict(comNome.join("\n"), antes, { combinandoHorario: true }).repeated && stripRepeatedAsks(comNome, antes, { combinandoHorario: true }).messages.join() === nova.join(), stripRepeatedAsks(comNome, antes, { combinandoHorario: true }));
  for (const f of ["Pode conversar sexta feira é um bom dia ok", "Quando ele pode ?", "Segunda estou sem tempo, trabalho de manhã até 3 da tarde", "Amanhã?", "Tem q ver o dia q funciona pra mim", "só fico disponível pela manhã segunda quarta", "Nao tinhamos marcado a 1?", "Sexta às 8 da manhã no meu horário dá?", "me dá um horário à noite", "semana que vem"]) {
    ok(`está combinando: "${f}"`, falaDeHorario(f));
  }
  for (const f of ["Obrigada", "Residente permanente legal", "Florida", "email", "João Carlos Silva 22 de outubro de 1953 Não é fumante.", "Solange Cruz 01/21/1963 Utah Não fumante", "Janemare Rodrigues ago/28/1990 Pensilvânia", "Sou do dia 15 de setembro de 68", "Sim", "Bom dia", "Boa tarde!", "Quero ver pra mim e pro meu marido tbm", "Dra.paolapassos@gmail.com"]) {
    ok(`não está: "${f}"`, !falaDeHorario(f));
  }
  for (const f of ["Qual fica melhor pra vc?", "Qual prefere?", "Posso confirmar?", "Tenho sexta às 9:00 AM ou segunda às 10:00 AM.", "Quando fica melhor para você?", "Pode ser?", "Qual dos dois?"]) ok(`pergunta de horário: "${f}"`, perguntaDeHorario(f));
  for (const f of ["Em qual estado você mora?", "Qual é o seu nome completo?", "Me passa teu WhatsApp e email pra confirmar teu lugar?", "Você tem filhos?", "Antes de confirmar, em qual estado você mora?", "Você trabalha à noite?"]) ok(`pergunta de outra coisa: "${f}"`, !perguntaDeHorario(f));

  console.log(`\n${pass} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
