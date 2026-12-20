/**
 * H146 (19/12/2026): combinar o horário não é repetir pergunta. Casos reais da frota (out a dez/2026).
 * Rodar: npx tsx scripts/test-h146-combinar-horario.ts
 */
import { recadoDeRepeticao, stripRepeatedAsks, turnRepeatVerdict } from "@/lib/queue/followup-repeat-guard";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ""); }
};

const OFERTA = "Tem segunda, 12/21, às 11 da manhã ET ou às 6 da noite ET.", FECHO = "Qual fica melhor para você?";
/** Duas ofertas iguais já feitas: sem a regra, qualquer frase de horário é "a 3ª vez". */
const JA = [`O especialista te mostra tudo num Zoom de uns 30 minutos.\n${OFERTA} ${FECHO}`, `Proteger as duas é motivo de sobra.\n${OFERTA} ${FECHO}`];
const NOVA = ["Sem problema!", `Tem terça, 12/22, às 11 da manhã ET ou às 6 da noite ET. ${FECHO}`];
const repetiu = (lead: string | undefined, bolhas = NOVA, ja = JA) => turnRepeatVerdict(bolhas.join("\n"), ja, { lead }).repeated;

console.log("\n1) O lead está combinando o horário: oferecer de novo não é insistir");
for (const m of ["Hoje não consigo", "Só depois das 6 pm", "Durante a semana não posso", "Preciso que seja no sábado", "Pela manhã estou disponível", "As 8", "12:00 pm", "às 7", "15h", "Quando ele pode?", "Só estarei de folga na quarta", "Quinta 26/11", "Como te disse, esses horários são de trabalho", "Pode ser outro dia?", "Vamos agendar", "hoje", "Amanhã?", "Só depois das 6", "às 7h30", "19h30", "18hs", "7 p.m.", "das 11 às 13", "sex", "fds", "depois do trabalho", "antes do almoço", "só em janeiro", "tomorrow", "Friday", "mañana", "só posso com meu marido, à noite", "não quero de manhã", "7hr", "18hrs", "mês que vem"]) ok(`"${m}"`, !repetiu(m));
for (const m of ["Pode ser a primeira", "Sim", "ok", "👍", "Qualquer um", "tanto faz", "Nenhum dos dois", "Tem outro?", "a segunda opção", "Não posso", "Não consigo", "não dá", "6", "Tá bom", "Certo", "Confirmo", "Show", "Jóia", "sí", "a 1", "2ª opção", "opção 2", "vc escolhe", "Você decide", "Quero", "estou trabalhando"]) ok(`"${m}", respondendo à oferta`, !repetiu(m));

console.log("\n2) Ele está em outro assunto: a 3ª vez continua barrada");
for (const m of ["Trabalho em restaurante", "Tem algum custo?", "É apenas para saber valores", "Desculpa, foi errado, 1953", "Não quero fazer um seguro separado pro meu filho, quero colocar ele", "Eu sou a esposa dele, já tenho seguro", "fulana@gmail.com", "321 343 9335", "", "Qual valor de proteção?: US$ 100.000\nQuando gostaria de conversar com um especialista?: Ainda esta semana.", "Data de nascimento (mês/dia/ano) Fev/15/1957", "Boa noite", "30/07/56", "30/07/1956", "Mensagem de voz (0:17)"]) ok(`"${m.slice(0, 60).replace(/\n/g, " ")}"`, repetiu(m));
for (const m of ["Estou no trabalho, mais tarde eu vejo", "Vou pensar e te falo amanhã", "Vou analisar hoje", "Vou falar com meu marido hoje à noite", "amanhã te aviso", "Não quero marcar reunião agora", "não quero agendar nada, só saber o preço", "Hoje não quero", "quando eu tiver interesse eu te chamo", "quando eu puder marcar", "Não tenho interesse em marcar", "não estou interessada hoje", "hoje sem interesse", "desisti de marcar", "Pare de me mandar horário", "não mande mais horário", "Já é a quarta vez que você me manda isso", "Já marcamos para sexta às 3", "Não tínhamos marcado às 1?", "Vocês me mandam mensagem todo dia, parem", "me mandam mensagem toda hora", "Vou ter que retornar mais tarde, estou de babá", "Já tenho horário marcado com outra empresa", "Sem reunião por favor, não tenho tempo hoje"]) ok(`"${m}": adiou, recusou ou já marcou`, repetiu(m));
ok("sem saber o que o lead disse, vale a regra de antes", repetiu(undefined));

console.log("\n   Palavra por palavra, sozinhas");
const cada = (nome: string, lista: string, quer: boolean, falas?: string[]) => { const fora = lista.split(", ").filter((p) => turnRepeatVerdict(NOVA.join("\n"), JA, { lead: p, falas }).repeated === quer); ok(`${nome}: ${lista.split(", ").length}`, fora.length === 0, fora); };
cada("dia e hora", "amanhã, segunda, terça, quarta, quinta, sexta, sábado, domingo, 21/12, 7h, 7h30, 7hr, 7hrs, 7hs, 7am, 7 pm, 7 p.m., 7:30, às 7, das 7", true, ["Entendi."]);
cada("agenda", "horário, horários, turno, agendar, agenda, remarcar, que dia, qual dia, algum dia, outro dia, melhor dia, outra data, qual período", true, ["Entendi."]);
cada("tempo", "hoje, manhã, tarde, noite, cedo, hora, horas, dia, dias, semana, quando, marca, marcar, marcado, marcamos, marque, folga, feriado, fds, seg, qua, qui, sex, sáb, dom, mês que vem, depois do culto, antes da aula, depois de comer, só em janeiro, só em fevereiro, só em março, só em abril, só em maio, só em junho, só em julho, só em agosto, só em setembro, só em outubro, só em novembro, só em dezembro, today, tonight, tomorrow, morning, afternoon, evening, weekend, monday, hoy, mañana, noche, lunes, martes, miércoles, jueves, viernes", true, ["Entendi."]);
cada("resposta à oferta", "ok, okay, sim, ss, sí, claro, certo, tá bom, pode, isso, esse, essa, primeira, primeiro, segundo, segunda, última, último, opção 1, outro, outra, nenhum, nenhuma, qualquer, tanto faz, vc escolhe, você decide, perfeito, ótimo, ótima, fechado, combinado, confirmo, confirmado, beleza, blz, jóia, show, bora, yes, sure, trabalhando, não posso, não consigo, não dá, não vai dar, 👍, 👌, ✅, 6, a 1, o 2, 2ª, quero", true);
const HOJE = " hoje";
cada("adia ou recusa, mesmo falando de hoje", ["vou pensar", "vou analisar", "vou avaliar", "preciso ver com meu esposo", "falar com a minha esposa", "conversar com o meu marido", "combinar com meu marido", "decidir com minha filha", "te aviso", "te falo", "te chamo", "te ligo", "te retorno", "te respondo", "te procuro", "te digo", "te confirmo", "vou retornar", "ter que retornar", "eu vejo", "depois penso", "mais tarde respondo", "depois retorno", "depois olho", "depois falo", "quando eu puder", "quando eu quiser", "quando eu tiver tempo", "quando eu decidir", "quando eu conseguir", "quando eu estiver livre", "quando eu marcar", "quando eu precisar", "não quero mais", "não quero nada", "não quero marcar", "não quero agendar", "não quero reunião", "não quero conversar", "não quero falar", "não quero ligação", "não tenho interesse", "não tenho mais interesse", "não estou interessado", "não me interessa", "sem interesse", "sem reunião", "sem ligação", "desisti", "pare", "parem", "para de me mandar isso", "para de mandar", "parar de enviar", "para de insistir", "não mande", "não me mandem", "me manda mensagem", "me mandam mensagens", "me manda msg", "segunda vez", "terceira vez", "quarta vez", "quinta vez", "sexta vez", "5ª vez", "já marquei", "já marcamos", "já está marcado", "já foi marcada", "já agendei", "já agendamos", "já está agendado", "já foi agendada", "tínhamos marcado"].map((x) => x + HOJE).join(", "), false);
ok("\"não quero\" no fim também", repetiu("hoje não quero") && repetiu("Hoje não quero."));
const SEM_OFERTA = [...JA, "Cuidar da família é o melhor motivo que existe."];
ok("\"Sim\" a uma mensagem que não ofereceu horário não é combinação", repetiu("Sim", NOVA, SEM_OFERTA));
const RAPIDO = "É rapidinho, uns 30 minutos.", BOLHAS = [...JA, RAPIDO];
ok("a oferta numa bolha e o resto em outra: vale a nossa fala inteira", !turnRepeatVerdict(NOVA.join("\n"), BOLHAS, { lead: "Nenhum dos dois", falas: [`${JA[1]}\n${RAPIDO}`, JA[0]] }).repeated);
ok("resposta de 6 palavras ainda é curta", !repetiu("Sim, pode ser a primeira mesmo"));
ok("sem o histórico do CRM, vale o último turno", !turnRepeatVerdict(NOVA.join("\n"), JA, { lead: "Nenhum dos dois", falas: [] }).repeated);
ok("\"Sim\" no meio de uma frase longa também não", repetiu("Sim, mas eu não tenho experiência nenhuma com isso aí"));

console.log("\n3) Só a conversa de horário é liberada: os outros dados continuam com 2 perguntas no máximo");
const ESTADO = ["Me conta, você mora em qual estado?", "Você está em qual estado?"], DADOS = ["Me passa seu nome completo, data de nascimento e estado?", "Preciso do seu nome completo e da data de nascimento."];
ok("estado, com o lead falando de horário", repetiu("Só depois das 6 pm", ["Perfeito!", "E você mora em qual estado?"], ESTADO));
ok("estado e horário na mesma pergunta", repetiu("Só depois das 6 pm", ["Você mora em qual estado, e prefere de manhã ou à noite?"], ESTADO));
ok("data de nascimento não é data de reunião", repetiu("Pode ser amanhã", ["Qual a sua data de nascimento?"], ["Qual a sua data de nascimento?", "Me diz a sua data de nascimento?"]));
const NASC = "Só falta sua data de nascimento, tipo 06/26/1987?";
ok("nem o exemplo de data na pergunta do nascimento", repetiu("Pode ser amanhã", [NASC], [NASC, NASC]));
const LUGAR = "Me passa teu WhatsApp e email pra confirmar teu lugar no encontro de segunda, 09/11, às 8pm?";
ok("telefone, mesmo com dia e hora na pergunta", repetiu("Segunda dia 9", [LUGAR], [LUGAR, LUGAR]));
for (const [nome, p] of [["e-mail", "Pra ligação de terça, me passa teu email?"], ["e-mail ao fechar", "Pra fechar o agendamento, só me diz rapidinho qual é teu email?"], ["idade", "Pra ligação de terça, me diz sua idade?"], ["anos", "Pra reunião de terça, você tem quantos anos?"], ["fumante", "Pra reunião de terça, você é fumante?"], ["remédio", "Pra reunião de terça, você toma remédios?"], ["cidade", "Pra reunião de terça, me diz sua cidade?"], ["endereço", "Pra reunião de terça, me passa o endereço?"], ["CEP", "Pra reunião de terça, me passa o CEP?"], ["nascimento do filho", "Seu filho mais velho nasceu na terça, certo?"], ["estado", "Pra reunião de terça, você mora em qual estado?"], ["nome", "Pra reunião de terça, qual seu nome?"], ["trabalho", "Pra reunião de terça, você trabalha com o quê?"], ["telefone", "Pra reunião de terça, qual seu telefone?"], ["documento", "Pra reunião de terça, você tem green card?"]])
  ok(`${nome}, mesmo com o dia na pergunta`, repetiu("Terça", [p], [p.replace("terça", "quinta"), p.replace("terça", "sexta")]));
for (const q of ["Que dia", "Qual dia", "Algum dia", "Outro dia", "Outra data", "Tem um melhor dia", "Qual data", "Qual período", "Qual turno", "Vamos agendar", "Vamos remarcar", "Que horário"]) {
  const p = `${q} pra gente conversar com calma?`;
  ok(`"${p}" é conversa de horário`, !repetiu("Terça", [p], [p, p]) && repetiu("tenho 2 filhos", [p], [p, p]));
}
ok("pergunta aberta de dia e horário é conversa de horário", !repetiu("Essa semana é complicado", ["Entendo. Qual dia e horário ficam melhores para você?"], ["Qual dia e horário ficam melhores para você?", "Qual horário fica melhor para conversar?"]));
ok("trabalho, mesmo com \"hoje\" na pergunta", repetiu("Amanhã às 3", ["E o que você faz hoje?"], ["O que você faz hoje?", "E hoje, o que você faz de trabalho?"]));
ok("outro assunto com \"hoje\"", repetiu("Amanhã às 3", ["Você já tem algum seguro de vida hoje?"], ["Você já tem algum seguro de vida hoje?", "Hoje você já tem algum seguro de vida?"]));
const v = turnRepeatVerdict(`E você mora em qual estado? ${NOVA[1]}`, [...ESTADO.slice(0, 1), `${ESTADO[1]} ${OFERTA} ${FECHO}`, `${OFERTA} ${FECHO}`], { lead: "Só depois das 6 pm" });
ok("no mesmo turno, acusa o estado e não a oferta", v.repeated && /estado/.test(v.matched ?? ""), v);

console.log("\n4) Repetir é oferecer os MESMOS horários: refaz, porque ele já escolheu ou já recusou aqueles");
const v2 = (lead: string, bolhas: string[], ja = JA) => turnRepeatVerdict(bolhas.join("\n"), ja, { lead });
const DE_NOVO = ["Ótimo!", `${OFERTA} ${FECHO}`];
for (const m of ["Pode ser a segunda", "segunda às 11 tá ótimo", "Nenhum dos dois", "Sim"]) { const r = v2(m, DE_NOVO); ok(`"${m}" e a mesma oferta`, r.repeated && r.mesmaOferta === true, r); }
const oferta = (d: number) => `Tem dia ${d}, às 11 da manhã ET ou às 6 da noite ET. ${FECHO}`;
const igual = (nome: string, a: string, b: string, quer = true) => ok(nome, (v2("sexta não dá", [b], [a, a]).mesmaOferta ?? false) === quer, v2("sexta não dá", [b], [a, a]));
igual("a data por extenso e a data com barra são a mesma", OFERTA, "Tem segunda-feira, 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET.");
igual("com \"amanhã\" de um lado e o dia da semana do outro, vale a data", "Tem amanhã, 12/21, às 11 da manhã ET ou às 6 da noite ET.", "Tem segunda-feira, 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET.");
igual("sem data, vale o dia da semana", OFERTA, "Tem segunda às 11 da manhã ou às 6 da noite?");
igual("só \"amanhã\" dos dois lados", "Tem amanhã às 2 da tarde ou às 5 da tarde, qual fica melhor?", "Amanhã tem às 2 da tarde ou às 5 da tarde. Qual fica melhor?");
igual("a mesma confirmação de antes", "Terça 27/10 às 8pm ET ainda funciona pra vc?", "Terça 27/10 às 8pm ET ainda funciona?");
igual("a segunda da outra semana: é outra oferta", OFERTA, "Tem segunda, 12/28, às 11 da manhã ET ou às 6 da noite ET.", false);
igual("\"hoje\" e \"amanhã\": é outra oferta", "Tem hoje às 2 da tarde ou às 5 da tarde, qual fica melhor?", "Tem amanhã às 2 da tarde ou às 5 da tarde, qual fica melhor?", false);
igual("com \"dia\" antes da data", OFERTA, "Tem segunda dia 21/12, às 11 da manhã ET ou às 6 da noite ET.");
igual("e por extenso", OFERTA, "Tem segunda, dia 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET.");
igual("dia 21 de outro mês: é outra oferta", OFERTA, "Tem segunda, 11/21, às 11 da manhã ET ou às 6 da noite ET.", false);
igual("\"amanhã\" e uma data mais adiante são dois dias", "Tem segunda, 12/21, às 2 da tarde ou às 5 da tarde, qual fica melhor?", "Tem amanhã às 2 da tarde ou segunda, 12/21, às 5 da tarde, qual fica melhor?", false);
igual("trocou o dia: é outra oferta", OFERTA, "Tem terça, 12/22, às 11 da manhã ET ou às 6 da noite ET.", false);
igual("um dia a mais: é outra oferta", "Tem segunda às 2 da tarde.", "Tem segunda ou quarta às 2 da tarde?", false);
igual("um dia a menos: é avanço", "Tem segunda ou quarta às 2 da tarde?", "Posso confirmar quarta às 2 da tarde?", false);
igual("trocou a hora: é outra oferta", OFERTA, "Tem segunda, 12/21, às 2 da tarde ET ou às 6 da noite ET.", false);
igual("\"dia 23\" e \"dia 25\", sem o mês, também", oferta(23), oferta(25), false);
igual("o mesmo \"dia 23\" é a mesma", oferta(23), oferta(23));
igual("meia hora depois também", "Tem segunda às 2 da tarde.", "Tem segunda às 2:30 da tarde?", false);
igual("uma das duas, para confirmar: é avanço", OFERTA, "Posso confirmar segunda, 12/21, às 11 da manhã ET?", false);
const CURTA = "Amanhã tem às 2 da tarde ou às 5 da tarde.";
ok("com poucas palavras, o registro leva a frase", v2("nenhum dos dois", [CURTA], [CURTA, CURTA]).matched === CURTA);
ok("e para quem não está combinando a conta é a de ontem", !v2("tenho 2 filhos", [CURTA], [CURTA, CURTA]).repeated);
ok("sem dia nem hora não é oferta", v2("sexta não dá", ["Qual dia fica melhor?"], ["Qual dia fica melhor?", "Qual dia fica melhor?"]).repeated === false);
const recado = recadoDeRepeticao(v2("Pode ser a segunda", DE_NOVO)), recadoDoEstado = recadoDeRepeticao(v2("Trabalho com limpeza", ["Você mora em qual estado?"], ["Você mora em qual estado?", "Você está em qual estado?"]));
ok("o recado para refazer manda seguir com o escolhido, oferecer outros ou perguntar qual", /já foi escolhido, siga com esse/.test(recado) && /ofereça outros da lista/.test(recado) && /"Qual dos dois\?"/.test(recado) && !/PROIBIDO/.test(recado), recado);
ok("e não chama a pessoa de lead, para a IA não responder falando dela", !/\blead\b|\bele\b/i.test(recado), recado);
ok("nos outros pedidos o recado é o de sempre", /PROIBIDO perguntar de novo/.test(recadoDoEstado) && /2 vezes/.test(recadoDoEstado) && /estado/.test(recadoDoEstado), recadoDoEstado);

console.log("\n5) O teto: se as nossas 5 últimas falas já ofereciam horário, virou laço");
const cinco = [21, 22, 23, 24, 25].map(oferta), SEXTA = ["Sem problema!", oferta(26)];
ok("com 4 seguidas, a próxima sai", !v2("Hoje não consigo", SEXTA, cinco.slice(1)).repeated);
ok("com 5 seguidas, não", v2("Hoje não consigo", SEXTA, cinco).repeated);
ok("nem com horários que nunca saíram", v2("Hoje não consigo", ["Tem quinta, 12/24, às 3 da tarde ET?"], cinco).repeated);
ok("uma fala nossa sem oferta no meio: não é laço", !v2("Hoje não consigo", SEXTA, [...cinco.slice(0, 3), "Entendi.", ...cinco.slice(3)]).repeated);
const noTeto = stripRepeatedAsks(SEXTA, cinco, { lead: "Hoje não consigo" });
ok("no teto o corte leva a oferta e o fecho", noTeto.messages.join("|") === "Sem problema!", noTeto);
const tres = cinco.slice(0, 3).map((o) => o.split(/ (?=Qual)/));
ok("no laço, pergunta nova de outro assunto sai", !v2("Hoje não consigo", ["Que idade eles têm?"], cinco).repeated);
ok("conta fala, não bolha", tres.flat().length === 6 && !turnRepeatVerdict(SEXTA.join("\n"), tres.flat(), { lead: "Hoje não consigo", falas: tres.map((f) => f.join("\n")).reverse() }).repeated);

console.log("\n6) O corte");
const corta = (lead: string, bolhas: string[], ja = JA) => stripRepeatedAsks(bolhas, ja, { lead });
const livre = corta("Hoje não consigo", NOVA);
ok("combinando: nada sai", !livre.stripped && livre.messages.join("|") === NOVA.join("|"), livre);
const insistiu = corta("Nenhum dos dois", DE_NOVO);
ok("a IA insistiu na mesma oferta: ela fica, \"Ótimo!\" sozinho não leva a nada", !insistiu.stripped && insistiu.messages.join("|") === DE_NOVO.join("|"), insistiu);
const adiou = corta("Vou pensar e te falo amanhã", ["Tranquilo!", `${OFERTA} ${FECHO}`]);
ok("quem adiou não lê a oferta de novo", adiou.messages.join("|") === "Tranquilo!", adiou);
const dois = corta("Só depois das 6 pm", [`E você mora em qual estado? ${NOVA[1]}`], [...ESTADO, `${OFERTA} ${FECHO}`]);
ok("combinando: sai só a pergunta do estado", dois.stripped && dois.messages.join("|") === NOVA[1], dois);
const outro = corta("Tem algum custo?", ["Não tem custo nenhum.", `${OFERTA} ${FECHO}`]);
ok("em outro assunto: a 3ª oferta sai e a resposta fica", outro.stripped && outro.messages.join("|") === "Não tem custo nenhum.", outro);
const orfao = corta("Sim, mas eu não tenho experiência nenhuma com isso", ["E nem precisa ter!", OFERTA, "Qual prefere?"]);
ok("o fecho não fica sem a oferta", orfao.messages.join("|") === "E nem precisa ter!", orfao);
const outraOferta = corta("Tem algum custo?", ["Não tem custo.", `${OFERTA} Na quarta abriu outra vaga, às 4 da tarde. Qual prefere?`]);
ok("sobrou outro horário no texto: o fecho fica com ele", outraOferta.messages.join("|") === "Não tem custo.|Na quarta abriu outra vaga, às 4 da tarde. Qual prefere?", outraOferta);
const semNada = corta("Tem algum custo?", [`${OFERTA} Qual prefere?`]);
ok("se não sobra nada, quem chama mantém o original", semNada.stripped && semNada.messages.length === 0, semNada);
const soEstado = corta("Tem algum custo?", ["Não tem custo. Você mora em qual estado? Qual fica melhor?"], ESTADO);
const elogio = corta("tenho 2 filhos", ["Boa!", `${OFERTA} ${FECHO}`]);
ok("\"Boa!\" não é fecho: fica", elogio.messages.join("|") === "Boa!", elogio);
const planos = corta("Qual a diferença dos planos?", ["O de 20 anos é mais barato e o de 30 protege por mais tempo. Qual prefere?", OFERTA]);
ok("a pergunta que veio antes da oferta é de outro assunto: fica", planos.messages.join("|") === "O de 20 anos é mais barato e o de 30 protege por mais tempo. Qual prefere?", planos);
const depoisDela = corta("tenho 2 filhos", [`${OFERTA} Você fuma?`, OFERTA, "Que bom!"]);
ok("depois da oferta cortada, outra pergunta e elogio ficam", depoisDela.messages.join("|") === "Você fuma?|Que bom!", depoisDela);
ok("cortou outra pergunta: o fecho não é com ela", soEstado.messages.join("|") === "Não tem custo. Qual fica melhor?", soEstado);

console.log(`\n${pass} ok, ${fail} falha(s)`);
if (fail) process.exit(1);
