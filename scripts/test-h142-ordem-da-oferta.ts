/**
 * H142 (Alves Cury, 19/12/2026): qual é "a primeira" e qual é "a segunda" da oferta que o lead leu.
 * No laboratório de um sábado, com as duas opções na segunda-feira, "A segunda" marcava às 11 da
 * manhã em 6 de 6. O código passa a dizer a ordem; quem decide se o lead escolheu é o modelo.
 * Rodar: node --import tsx scripts/test-h142-ordem-da-oferta.ts
 */
import { conferirOfertasDeHorario, lerHoras, montarQuantoAntes, ordemDaOferta } from "@/lib/queue/slot-offer-guard";
import { horariosCitados } from "@/lib/queue/lead-timezone";
import { conferirConversaoDeFuso } from "@/lib/queue/conversao-fuso-guard";
import { agruparFalas } from "@/lib/queue/escolha-de-horario";
import { horarioLivreDoLead } from "@/lib/queue/horario-do-lead";
import { deDataAmericana } from "@/lib/queue/data-americana";
import { buildRuntimeContext } from "@/lib/ai/sales-prompt-builder";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

const ET = "America/New_York", CT = "America/Chicago", PT = "America/Los_Angeles";
const em = (dia: string, hm: string) => `2026-12-${dia}T${hm}:00-05:00`;
// 17/12 é quinta; 19/12, sábado; 21/12 e 28/12, segunda.
const AGENDA = [
  em("17", "17:00"), em("17", "18:00"), em("17", "20:00"), em("17", "21:30"), em("18", "08:30"), em("18", "09:30"), em("18", "12:00"), em("18", "14:00"),
  em("21", "11:00"), em("21", "18:00"), em("21", "19:00"), em("22", "10:00"), em("22", "11:00"), em("23", "18:00"), em("28", "09:00"),
  "2027-01-05T14:00:00-05:00", "2027-01-05T18:00:00-05:00",
];
const QUI = new Date(em("17", "15:00")), SAB = new Date(em("19", "20:30"));
const QUAL = " Qual fica melhor para você?";

type Opts = { slots?: string[]; fusoLead?: string | null; agora?: Date; saiuEm?: string };
const le = (texto: string, o: Opts = {}) =>
  ordemDaOferta([{ texto, em: o.saiuEm ?? (o.agora ?? QUI).toISOString() }], o.slots ?? AGENDA, ET, { agora: o.agora ?? QUI, fusoLead: o.fusoLead, ler: deDataAmericana });
const curto = (iso: string | null) => (iso ? `${iso.slice(8, 10)} ${iso.slice(11, 16)}` : "foi");
const ordem = (texto: string, o: Opts = {}) => le(texto, o)?.map((x) => curto(x.iso)).join(", ") ?? null;

async function main() {
  console.log("\n1) Ofertas que têm uma ordem só");
  const NO_TEXAS = "Tem hoje, 12/17, às 5 da tarde no seu horário (6 PM ET) ou às 7 da noite no seu horário (8 PM ET).";
  const lidas: Array<[string, string, string, Opts?]> = [
    ["formato da conta (mês/dia)", "Tem hoje, 12/17, às 6 da noite ET ou amanhã, 12/18, às 9:30 da manhã ET.", "17 18:00, 18 09:30"],
    ["mês/dia que também seria dia/mês (01/05 é 5 de janeiro)", "Tem terça, 01/05, às 2 da tarde ET ou às 6 da noite ET.", "05 14:00, 05 18:00"],
    ["a ordem é a do texto, não a do relógio", "Tem amanhã, 12/18, às 9:30 da manhã ET ou hoje às 6 da noite ET.", "18 09:30, 17 18:00"],
    ["o dia na bolha de antes", "Consigo hoje, 12/17.\nÀs 6 da noite ET ou às 8 da noite ET?", "17 18:00, 17 20:00"],
    ["um dia para as duas", "Faz sentido, Vania. O especialista te mostra num Zoom de uns 30 minutos.\n\nTem segunda, 12/21, às 11 da manhã ET ou às 6 da noite ET.", "21 11:00, 21 18:00", { agora: SAB }],
    ["data por extenso", "Tenho segunda-feira, 21 de dezembro, às 11 da manhã ET ou terça-feira, 22 de dezembro, às 10 da manhã ET.", "21 11:00, 22 10:00", { agora: SAB }],
    ["AM e PM, com o fuso por extenso", "Posso agendar quinta-feira, 17/12, às 6:00 PM ou sexta, 18/12, às 2:00 PM (horário de Nova York).", "17 18:00, 18 14:00"],
    ["meio-dia e \"8 e meia\"", "Tem amanhã, 12/18, às 8 e meia da manhã ET ou ao meio-dia ET.", "18 08:30, 18 12:00"],
    ["lead em outro fuso, com o horário da conta em cada uma", NO_TEXAS, "17 18:00, 17 20:00", { fusoLead: CT }],
    ["e na Califórnia", "Tem hoje, 12/17, às 3 da tarde no seu horário (6 PM ET) ou amanhã, 12/18, às 11 da manhã no seu horário (2 PM ET).", "17 18:00, 18 14:00", { fusoLead: PT }],
    ["números que não são hora antes da oferta", "Você quer se aposentar em 10 a 20 anos, e a conversa leva de 15 a 20 minutinhos. Tem hoje, 12/17, às 6 da noite ET ou às 8 da noite ET.", "17 18:00, 17 20:00"],
    ["\"p.m.\" com ponto não vira a hora da manhã", "Tem hoje, 12/17, às 6 p.m. ou às 9:30 p.m. ET.", "17 18:00, 17 21:30", { slots: [em("17", "09:30"), em("17", "18:00"), em("17", "21:30")] }],
    ["o dia repetido não é outro dia", "Tem segunda, 12/21. Na segunda consigo às 11 da manhã ET ou às 6 da noite ET.", "21 11:00, 21 18:00", { agora: SAB }],
    ["um dia recusado em outra frase", "Quarta, 12/23, não tem horário de manhã 😔\nMas tenho segunda, 12/21, às 11 da manhã ET ou terça, 12/22, às 10 da manhã ET.", "21 11:00, 22 10:00"],
    ["a próxima semana com a data escrita", "Na semana que vem tenho segunda, 12/21, às 11 da manhã ET ou às 6 da noite ET.", "21 11:00, 21 18:00"],
    ["\"hoje\" é o dia em que a mensagem saiu, mesmo lida depois da meia-noite", "Tem hoje às 8 da noite ET ou amanhã às 2 da tarde ET.", "17 20:00, 18 14:00", { agora: new Date(em("18", "00:30")), saiuEm: em("17", "14:00") }],
  ];
  for (const [nome, texto, queria, o] of lidas) ok(nome, ordem(texto + QUAL, o) === queria, ordem(texto + QUAL, o));

  console.log("\n2) Na dúvida, nenhuma ordem (fica o texto de antes)");
  const naoLidas: Array<[string, string, Opts?]> = [
    ["três opções", "Tem hoje às 5 da tarde ET, às 6 da noite ET ou às 8 da noite ET."],
    ["três, com a do meio sem período", "Tem hoje às 5 da tarde, 6 ou 8 da noite ET."],
    ["três, com a primeira sem período", "Tem hoje 5, 6 da noite ou 8 da noite ET."],
    ["uma opção só", "Tem hoje, 12/17, às 6 da noite ET. Fica bom?"],
    ["o mesmo horário duas vezes", "Fechado: hoje, 12/17, às 6 da noite ET. Te espero hoje às 6 da noite ou, se mudar algo, me avisa."],
    ["uma hora recusada antes das duas", "O das 6 da noite acabou de ser preenchido. Tem hoje às 8 da noite ET ou amanhã às 9:30 da manhã ET."],
    ["a recusada e só mais uma", "Hoje às 6 da noite não está disponível, mas tem às 8 da noite ET ou outro dia."],
    ["a recusada e outra, ligadas por \"ou\"", "Às 6 da noite hoje não tenho, ou fica bom às 8 da noite ET?"],
    ["a hora do trabalho do lead", "Como você sai às 5 da tarde, tem hoje às 6 da noite ET ou às 8 da noite ET."],
    ["horas sem dizer manhã ou noite", "Tem hoje, 12/17, às 6 ou às 8."],
    ["faixa de horário", "Tem hoje das 5 da tarde às 8 da noite ET."],
    ["uma fala com duas ofertas", "Tem hoje às 5 da tarde ET ou às 6 da noite ET. Amanhã tem às 9:30 da manhã ET ou às 2 da tarde ET."],
    ["horário que não é oferta", "Você trabalha sexta às 9:30 da manhã ou às 2 da tarde?"],
    ["lead em outro fuso e a oferta sem dizer de qual", "Tem hoje, 12/17, às 6 da noite ou às 8 da noite.", { fusoLead: CT }],
    ["lead em outro fuso sem o horário da conta", "Tem hoje às 5 da tarde no seu horário ou às 7 da noite no seu horário.", { fusoLead: CT }],
    ["só uma das duas com o horário da conta", "Tem hoje às 5 da tarde no seu horário (6 PM ET) ou às 8 da noite.", { fusoLead: CT }],
    ["\"no seu horário\" quando nem sabemos o fuso dele", "Tem hoje às 5 da tarde no seu horário ou às 8 da noite no seu horário."],
    ["a hora do lead e a da conta não batem", "Tem hoje às 5 da tarde no seu horário (8 PM ET) ou às 7 da noite no seu horário (6 PM ET).", { fusoLead: CT }],
    ["data que não bate com o dia da semana", "Tem quinta, 12/18, às 6 da noite ET ou sexta, 12/18, às 2 da tarde ET."],
    ["dia sem data, livre só na outra semana", "Tem segunda às 9 da manhã ET ou terça às 10 da manhã ET.", { agora: SAB }],
    ["as duas já saíram", "Tem hoje, 12/17, às 3 da tarde ET ou às 4 da tarde ET."],
    ["uma terceira opção sem hora", "Tem hoje, 12/17, às 6 da noite ET ou às 8 da noite ET, ou prefere segunda, 12/21, de manhã ou à tarde?"],
    ["dois dias e duas horas para os dois: são quatro", "Terça ou quarta funciona melhor pra você? Tenho 11 AM ou 6 PM em ambos os dias.", { agora: SAB, slots: ["22", "23"].flatMap((d) => [em(d, "11:00"), em(d, "18:00")]) }],
    ["a hora antes do dia, em cada uma", "Consigo às 11 da manhã de segunda ou às 6 da noite de terça.", { agora: SAB, slots: [...AGENDA, em("22", "18:00")] }],
    ["idem, com hoje e amanhã", "Posso às 6 da noite hoje ou às 9:30 da manhã amanhã."],
    ["\"da semana que vem\" sem a data", "Tenho segunda da semana que vem às 11 da manhã ou terça da semana que vem às 10 da manhã."],
    ["\"na outra segunda\"", "Na outra segunda tenho às 11 da manhã ET ou às 6 da noite ET."],
    ["preferência, não oferta", "Hoje você prefere antes das 6 da noite ou depois das 8 da noite?"],
    ["\"a partir das\"", "Hoje consigo a partir das 6 da noite ou às 8 da noite."],
    ["nenhuma hora", "É por Zoom, rapidinho. Você prefere por vídeo ou por ligação?"],
  ];
  for (const [nome, texto, o] of naoLidas) ok(nome, ordem(texto + (texto.endsWith("?") ? "" : QUAL), o) === null, ordem(texto + QUAL, o));
  ok("só vale a nossa ÚLTIMA fala", ordemDaOferta([{ texto: "É por Zoom sim! Prefere vídeo ou ligação?", em: em("17", "14:59") }, { texto: NO_TEXAS + QUAL, em: em("17", "14:50") }], AGENDA, ET, { agora: QUI, fusoLead: CT }) === null && ordemDaOferta([], AGENDA, ET) === null);

  const DIAS_SEGUIDOS = [{ direction: "outbound", body: "Oi! Amanhã a gente conversa?", dateAdded: em("16", "15:00") }, { direction: "outbound", body: "Consigo te encaixar amanhã às 2 da tarde ET ou hoje às 6 da noite ET." + QUAL, dateAdded: em("17", "14:00") }];
  const juntas = agruparFalas(DIAS_SEGUIDOS, 20, ET);
  ok("bolhas de dias diferentes: cada \"amanhã\" é o de quando ela saiu", juntas.length === 1 && juntas[0].em === em("16", "15:00") && juntas[0].texto.startsWith("Oi! Amanhã a gente conversa?") && juntas[0].texto.includes("encaixar 18 de dezembro às 2 da tarde ET ou 17 de dezembro às 6"), juntas);
  const COBRANCA = [{ ...DIAS_SEGUIDOS[0], body: "Oi! Conseguiu ver minha mensagem?" }, DIAS_SEGUIDOS[1]];
  const naOrdem = ordemDaOferta(agruparFalas(COBRANCA, 20, ET), AGENDA, ET, { agora: QUI });
  ok("e a ordem cai no dia certo", naOrdem?.map((x) => curto(x.iso)).join() === "18 14:00,17 18:00", naOrdem);
  const noMesmoDia = agruparFalas([{ direction: "outbound", body: "Hoje ainda dá", dateAdded: em("17", "14:00") }, { direction: "outbound", body: "Pode ser hoje?", dateAdded: em("17", "14:01") }], 20, ET)[0].texto;
  ok("no mesmo dia o texto fica como saiu (o lead pode citar)", noMesmoDia === "Hoje ainda dá\nPode ser hoje?", noMesmoDia);
  ok("\"hoje em dia\" não é data, e sem fuso nada muda", agruparFalas([DIAS_SEGUIDOS[0], { ...DIAS_SEGUIDOS[1], body: "Hoje em dia" }], 20, ET)[0].texto.endsWith("Hoje em dia") && agruparFalas(DIAS_SEGUIDOS)[0].texto.includes("encaixar amanhã"));

  console.log("\n3) Uma das duas já saiu: a outra continua no lugar dela");
  ok("a primeira saiu", ordem("Tem segunda, 12/21, às 9 da manhã ET ou às 6 da noite ET." + QUAL, { agora: SAB }) === "foi, 21 18:00");
  ok("a segunda saiu", ordem("Tem hoje, 12/17, às 6 da noite ET ou às 7 da noite ET." + QUAL) === "17 18:00, foi");
  ok("em outro fuso, a hora do parêntese sai junto", ordem(NO_TEXAS + QUAL, { fusoLead: CT, slots: AGENDA.filter((s) => s !== em("17", "18:00")) }) === "foi, 17 20:00");
  ok("e guarda o dia dito, que decide se \"a segunda\" é ambígua", JSON.stringify(le("Tem segunda, 12/21, às 9 da manhã ET ou terça, 12/22, às 11 da manhã ET." + QUAL, { agora: SAB })?.map((x) => x.dia.d)) === "[21,22]");

  console.log("\n4) O que o modelo lê");
  const CAMPOS = [{ key: "state", label: "Estado onde mora (EUA)", required: true }, { key: "name", label: "Nome", required: false }];
  type Agente = { tipo?: string; config?: Record<string, unknown>; coletado?: Record<string, string>; citado?: string; semOferta?: boolean; antes?: string[] };
  const turno = (texto: string, o: Opts & Agente = {}) => {
    const agora = o.agora ?? SAB;
    const quantoAntes = montarQuantoAntes({
      slotsIso: (o.slots ?? AGENDA).filter((s) => Date.parse(s) > agora.getTime()), fusoLista: ET, fusoLead: o.fusoLead ?? null, antecedenciaMin: 120, agora, jaOferecidos: [], ler: deDataAmericana, semOferta: !!o.semOferta, citado: o.citado,
      falas: [texto, ...(o.antes ?? [])].map((t, i) => ({ texto: t, em: new Date(agora.getTime() - (i + 1) * 60_000).toISOString() })),
    });
    const p = buildRuntimeContext({
      config: { objective: "qualification_and_booking", preferred_time_slot: "soonest", personality: { name: "Bruna" }, data_fields: CAMPOS, timezone_config: { use_location_default: true }, ...o.config },
      agentType: o.tipo ?? "sales_agent", collectedData: o.coletado ?? { state: "Florida" }, locationName: "Conta", currentDate: "19/12", timezone: ET, availableSlots: "Monday, December 21: 11:00 AM", priorTurnCount: 3, quantoAntes,
    } as never);
    return { ordem: quantoAntes.ordem, ultima: quantoAntes.ultimaOferta, texto: p.slice(p.indexOf("11:00 AM\n\n") + 10, p.indexOf("\nCopie da lista o dia")), tudo: p };
  };
  const SEG_SEG = "Tem segunda, 12/21, às 11 da manhã ET ou às 6 da noite ET." + QUAL, SEG_TER = "Tem segunda, 12/21, às 6 da noite ET ou terça, 12/22, às 11 da manhã ET." + QUAL, TER_QUA = "Tem terça, 12/22, às 11 da manhã ET ou quarta, 12/23, às 6 da noite ET." + QUAL;
  const ESCOLHEU = "Se ele escolheu um dos dois, agende exatamente esse, sem oferecer de novo.";
  const ambas = turno(SEG_SEG);
  ok("as duas na segunda-feira: a ordem, e o dia sozinho não escolhe",
    ambas.texto.startsWith(`SUA ÚLTIMA MENSAGEM ofereceu dois horários, e os dois ainda estão livres. Na ordem em que o lead leu:\n- 1ª opção ("a primeira") = segunda-feira, 21 de dezembro, às 11 da manhã ET, start_time ${em("21", "11:00")}\n- 2ª opção ("a segunda") = segunda-feira, 21 de dezembro, às 6 da noite ET, start_time ${em("21", "18:00")}\n${ESCOLHEU} "A segunda" é a segunda opção. Já "na segunda" ou "segunda está bom" é só o dia, e os dois são nesse dia: pergunte a hora.\nREUNIÃO O QUANTO ANTES (a lista já começa 2 horas depois de agora)`), ambas.texto);
  const mista = turno(SEG_TER);
  ok("só a 1ª na segunda-feira: \"a segunda\" é ambígua, pergunta", mista.texto.includes("- 1ª opção = segunda-feira, 21") && mista.texto.includes("- 2ª opção = terça-feira, 22") && mista.texto.includes('Se ele respondeu só "a segunda", NÃO agende nem peça outro dado ainda: pode ser a 2ª opção ou a segunda-feira. Pergunte só qual das duas.') && !mista.texto.includes('("a '), mista.texto);
  const fora = turno(TER_QUA);
  ok("nenhuma na segunda-feira: sem nota", fora.texto.includes(`- 2ª opção ("a segunda") = quarta-feira, 23 de dezembro, às 6 da noite ET, start_time ${em("23", "18:00")}\n${ESCOLHEU}\nREUNIÃO`), fora.texto);
  ok("a 2ª na segunda-feira e a 1ª não: as duas leituras batem, sem nota", turno("Tem amanhã, 12/18, às 2 da tarde ET ou segunda, 12/21, às 6 da noite ET." + QUAL, { agora: QUI }).texto.includes(`- 2ª opção ("a segunda") = segunda-feira, 21 de dezembro, às 6 da noite ET, start_time ${em("21", "18:00")}\n${ESCOLHEU}\nREUNIÃO`));
  ok("as duas no mesmo dia, fora da segunda-feira: o dia sozinho não escolhe", turno("Tem hoje, 12/17, às 6 da noite ET ou às 8 da noite ET." + QUAL, { agora: QUI }).texto.includes(`${ESCOLHEU} Se ele disser só o dia, não escolheu: os dois são no mesmo dia, pergunte a hora.\nREUNIÃO`));
  const texas = turno("Tem segunda, 12/21, às 10 da manhã no seu horário (11 AM ET) ou às 5 da tarde no seu horário (6 PM ET)." + QUAL, { fusoLead: CT });
  ok("no horário do lead, com o da conta entre parênteses", texas.texto.includes('- 2ª opção ("a segunda") = segunda-feira, 21 de dezembro, às 5 da tarde no seu horário (6 PM ET)'), texas.texto);
  // Às 11 da conta são 8 da manhã dele: cedo demais, não é oferecida, mas é a primeira da lista. Era ela que "a primeira" marcava.
  const calif = turno("Tem segunda, 12/21, às 10 da manhã no seu horário (1 PM ET) ou às 6 da noite no seu horário (9 PM ET)." + QUAL, { fusoLead: PT, slots: [em("21", "11:00"), em("21", "13:00"), em("21", "21:00")] });
  const AVISO = "Na ordem em que o lead leu (a 1ª opção dele NÃO é o primeiro horário da lista acima):";
  ok("e o texto avisa que a 1ª opção não é o primeiro horário da lista", calif.texto.includes(`${AVISO}\n- 1ª opção`), calif.texto);
  ok("sem o aviso quando ela é o primeiro da lista, ou já saiu", !ambas.texto.includes("lista acima") && !texas.texto.includes("lista acima") && !turno("Tem segunda, 12/21, às 9 da manhã ET ou às 6 da noite ET." + QUAL).texto.includes("lista acima"));
  ok("na Califórnia, o start_time é o da opção que ele leu, não o primeiro da lista", calif.texto.includes(`- 1ª opção ("a primeira") = segunda-feira, 21 de dezembro, às 10 da manhã no seu horário (1 PM ET), start_time ${em("21", "13:00")}\n- 2ª opção ("a segunda") = segunda-feira, 21 de dezembro, às 6 da noite no seu horário (9 PM ET), start_time ${em("21", "21:00")}\n`), calif.texto);
  ok("a ordem no lugar do lembrete da última oferta, nunca os dois", !!fora.ultima && !fora.texto.includes("DA SUA ÚLTIMA OFERTA"));
  const foi = turno("Tem segunda, 12/21, às 9 da manhã ET ou às 6 da noite ET." + QUAL);
  ok("uma já saiu: diz qual, e o que fazer com cada uma", foi.texto.startsWith(`SUA ÚLTIMA MENSAGEM ofereceu dois horários. Na ordem em que o lead leu:\n- 1ª opção ("a primeira") = já não está livre\n- 2ª opção ("a segunda") = segunda-feira, 21 de dezembro, às 6 da noite ET, start_time ${em("21", "18:00")}\nSe ele escolheu o que está livre, agende exatamente esse, sem oferecer de novo. Se escolheu o outro, diga em 1 frase que esse já não dá e ofereça as opções abaixo, sem agendar neste turno.\nREUNIÃO`), foi.texto);
  ok("a que já saiu não conta como o primeiro da lista", foi.ordem?.primeiraDaLista === false && ambas.ordem?.primeiraDaLista === true && calif.ordem?.primeiraDaLista === false, foi.ordem);
  ok("e continua ambígua quando a que saiu era na segunda-feira", turno("Tem segunda, 12/21, às 9 da manhã ET ou terça, 12/22, às 11 da manhã ET." + QUAL).texto.includes("- 1ª opção = já não está livre\n- 2ª opção = terça-feira, 22"));

  console.log("\n5) Quando ainda não dá para agendar");
  const falta = (o: Agente) => turno(SEG_SEG, { coletado: {}, ...o }).texto;
  const PEDE = "Se ele escolheu um dos dois, o horário é esse, sem oferecer de novo. Ainda falta: Estado onde mora (EUA). Se ele não disse na conversa e você perguntou menos de 2 vezes, faça só essa pergunta, repetindo o dia e a hora que ele escolheu; senão, agende assim mesmo.";
  ok("falta dado obrigatório: guarda a escolha, pede só ele, e quem já ignorou duas vezes sai marcado", falta({}).includes(PEDE) && !falta({}).includes("agende exatamente"), falta({}));
  ok("o recrutamento agenda mesmo sem os campos (regra de ouro)", falta({ tipo: "recruitment_agent" }).includes(ESCOLHEU));
  const comReuniao = [...CAMPOS, { key: "horario", label: "Melhor horário para reunião", required: true }, { key: "dia", label: "Melhor dia", required: true }];
  ok("dia e hora da reunião não são dado que falta: é o que ele está escolhendo", falta({ config: { data_fields: comReuniao } }).includes(PEDE) && turno(SEG_SEG, { config: { data_fields: comReuniao } }).texto.includes(ESCOLHEU));
  ok("\"Data de nascimento\" falta de verdade", falta({ coletado: { state: "Florida" }, config: { data_fields: [...CAMPOS, { key: "nasc", label: "Data de nascimento", required: true }] } }).includes("Ainda falta: Data de nascimento."));
  ok("estado que já está no cadastro do CRM não falta", falta({ coletado: { "contact.state": "TX" } }).includes(ESCOLHEU) && falta({ coletado: { "contact.state": "TX" }, config: { data_fields: [...CAMPOS, { key: "civil", label: "Estado civil", required: true }] } }).includes("Ainda falta: Estado civil."));
  ok("quem exige contato antes não agenda na simples escolha", turno(SEG_SEG, { config: { post_booking: { require_contact_before_booking: true } } }).texto.includes("o horário é esse, sem oferecer de novo. Agende só depois do contato e da confirmação."));
  ok("a lista de dados coletados não mudou", turno(SEG_SEG).tudo.match(/### DADOS JÁ COLETADOS\n- state: "Florida" \[NÃO PERGUNTAR[^\]]*\]\n✅ TODOS OBRIGATÓRIOS COLETADOS/) !== null && turno(SEG_SEG, { coletado: {} }).tudo.includes("### DADOS JÁ COLETADOS\n(nenhum dado coletado ainda)\nFaltam: Estado onde mora (EUA)\n"));

  console.log("\n6) Quando não há o que dizer, o texto é o de antes");
  const citando = (citado: string) => turno(TER_QUA, { citado });
  ok("respondeu citando outra mensagem nossa", citando("Você prefere por Zoom ou por ligação?").ordem === null && citando("Você prefere por Zoom ou por ligação?").texto.includes("DA SUA ÚLTIMA OFERTA ainda está livre: terça-feira, 22 de dezembro, às 11 da manhã ET; quarta-feira, 23"), citando("Você prefere por Zoom ou por ligação?"));
  ok("citou a própria oferta", citando(TER_QUA).ordem !== null && citando("Tem terça, 12/22, às 11 da manhã ET ou quarta").ordem !== null);
  const [velha, nova] = ["às 10 da manhã ET", "quarta-feira, 23 de dezembro, às 6 da noite ET"].map((b) => `Tenho terça-feira, 22 de dezembro, às 11 da manhã ET ou ${b}.${QUAL}`);
  ok("citou uma oferta mais velha que começa igual", turno(nova, { antes: [velha], citado: velha }).ordem === null && turno(nova, { antes: [velha], citado: nova }).ordem !== null);
  ok("a citação pode vir cortada com reticências", citando("Tem terça, 12/22, às 11 da manhã ET ou quarta...").ordem !== null && citando("Tem terça, 12/22, às 11 da manhã ET ou quarta…").ordem !== null);
  ok("reunião já marcada", turno(SEG_SEG, { semOferta: true }).ordem === null && !turno(SEG_SEG, { semOferta: true }).texto.includes("SUA ÚLTIMA MENSAGEM"));
  const outra = turno("É por Zoom sim, rapidinho.", { antes: [TER_QUA] });
  ok("outra fala nossa depois da oferta: o lembrete de sempre", outra.ordem === null && outra.texto.includes("DA SUA ÚLTIMA OFERTA ainda está livre: terça-feira, 22"), outra.texto);
  ok("as duas já saíram: o aviso de sempre", turno("Tem segunda, 12/21, às 8 da manhã ET ou às 9 da manhã ET." + QUAL).texto.includes("Os horários da SUA ÚLTIMA OFERTA já saíram da lista"));

  console.log("\n7) \"E meia\"");
  const hm = (t: string) => lerHoras(t).map((h) => `${h.leituras.join("/")}:${h.min}`).join(" ");
  ok("na nossa fala", hm("sexta às 8 e meia da manhã ou às 7 e meia") === "8:30 7/19:30" && hm("meio-dia e meia") === "12:30" && hm("sexta 8 e meia") === "8/20:30", [hm("sexta às 8 e meia da manhã ou às 7 e meia"), hm("meio-dia e meia"), hm("sexta 8 e meia")]);
  ok("\"meio-dia e meia-noite\" não é 12:30", hm("entre meio-dia e meia-noite") === "12:0" && hm("das 8 e meia noite adentro") === "" && conferirOfertasDeHorario(["Amanhã atendemos entre meio-dia e meia-noite, qual horário prefere?"], [em("18", "12:00")], ET, { agora: QUI }).invalidas.length === 0, hm("entre meio-dia e meia-noite"));
  ok("sem \"e meia\" nada muda", hm("às 8 da manhã, às 9:30 ou meio-dia") === "8:0 9/21:30 12:0" && hm("tenho 2 e 3 filhos") === "");
  const doLead = (t: string) => horariosCitados(t).map((h) => `${h.leituras.join("/")}:${h.min}`).join(" ");
  ok("na fala do lead", doLead("pode ser 8 e meia da noite") === "20:30" && doLead("às 7 e meia") === "7/19:30" && doLead("7h e meia") === "7/19:30" && doLead("às 8 horas e meia") === "8/20:30", [doLead("pode ser 8 e meia da noite"), doLead("às 7 e meia"), doLead("7h e meia"), doLead("às 8 horas e meia")]);
  const livre = (t: string) => horarioLivreDoLead(t, new Date(em("17", "10:00")), ET)?.toISOString() ?? null;
  ok("\"daqui a 2h e meia\" é duração, não relógio", livre("saio daqui a 2h e meia") === null && livre("saio daqui a 2 horas e meia") === null && livre("saio às 2h e meia") === "2026-12-17T19:30:00.000Z", [livre("saio daqui a 2h e meia"), livre("saio às 2h e meia")]);
  const conv = conferirConversaoDeFuso(["Sexta tem às 8 e meia da manhã no seu horário (9:30 AM ET). Fica bom?"], { fusoLista: ET, fusoLead: CT, slotsIso: AGENDA, agora: QUI });
  ok("a conversão de fuso certa não é 'corrigida' (saía \"8:30 da manhã e meia da manhã\")", conv.correcoes.length === 0 && conv.messages[0].includes("às 8 e meia da manhã no seu horário (9:30 AM ET)"), conv);

  console.log(`\n${pass} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
