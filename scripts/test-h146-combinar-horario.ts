/**
 * H146 (20/12/2026): combinar o horário não é repetir pergunta. Casos reais da frota (out a dez/2026).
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
const NOVA = ["Sem problema!", `Tem terça, 12/22, às 11 da manhã ET ou às 6 da noite ET. ${FECHO}`], DE_NOVO = ["Ótimo!", `${OFERTA} ${FECHO}`];
const v = (lead: string | undefined, bolhas: string[], ja = JA, falas?: string[]) => turnRepeatVerdict(bolhas.join("\n"), ja, { lead, falas });
const repetiu = (lead: string | undefined, bolhas = NOVA, ja = JA) => v(lead, bolhas, ja).repeated;
/** Palavra por palavra, sozinha: com a oferta nova, só sai para quem está combinando. */
const cada = (nome: string, palavras: string[], combina: boolean, falas?: string[]) => {
  const fora = palavras.filter((p) => v(p, NOVA, JA, falas).repeated === combina);
  ok(`${nome}: ${palavras.length}`, fora.length === 0, fora);
};

console.log("\n1) O lead está combinando: a oferta nova não é insistência");
for (const m of ["Hoje não consigo", "Só depois das 6 pm", "Durante a semana não posso", "Preciso que seja no sábado", "Pela manhã estou disponível", "As 8", "12:00 pm", "Quando ele pode?", "Só estarei de folga na quarta", "Quinta 26/11", "Como te disse, esses horários são de trabalho", "Pode ser outro dia?", "só posso com meu marido, à noite", "não quero de manhã", "só no fim de semana", "Agora não posso, pode ser amanhã às 3?"]) ok(`"${m}"`, !repetiu(m));
for (const m of ["Pode ser a primeira", "Sim", "ok", "👍", "Nenhum dos dois", "Tem outro?", "Não posso", "6", "Você decide", "Quero", "Sim, pode ser a primeira mesmo"]) ok(`"${m}", respondendo à oferta`, !repetiu(m));
const l = (s: string) => s.split(", ");
cada("dia e hora", l("amanhã, segunda, terça, quarta, quinta, sexta, sábado, domingo, 21/12, 7h, 7h30, 7hr, 7hrs, 7hs, 7am, 7 pm, 7 p.m., 7:30, às 7, das 7"), true, ["Entendi."]);
cada("agenda", l("horário, horários, turno, agendar, agenda, remarcar, que dia, qual dia, algum dia, outro dia, melhor dia, outra data, qual período"), true, ["Entendi."]);
cada("tempo", l("hoje, manhã, tarde, noite, cedo, hora, horas, dia, dias, semana, quando, marca, marcar, marcado, marcamos, marque, folga, feriado, fds, seg, qua, qui, sex, sáb, dom, mês que vem, depois do culto, antes da aula, depois de comer, só em janeiro, só em fevereiro, só em março, só em abril, só em maio, só em junho, só em julho, só em agosto, só em setembro, só em outubro, só em novembro, só em dezembro, today, tonight, tomorrow, morning, afternoon, evening, weekend, monday, hoy, mañana, noche, lunes, martes, miércoles, jueves, viernes"), true, ["Entendi."]);
cada("resposta à oferta", l("ok, okay, sim, ss, sí, claro, certo, tá bom, pode, isso, esse, essa, primeira, primeiro, segundo, segunda, última, último, opção 1, outro, outra, nenhum, nenhuma, qualquer, tanto faz, vc escolhe, você decide, perfeito, ótimo, ótima, fechado, combinado, confirmo, confirmado, beleza, blz, jóia, show, bora, yes, sure, trabalhando, não posso, não consigo, não dá, não vai dar, 👍, 👌, ✅, 6, a 1, o 2, 2ª, quero"), true);

console.log("\n2) Ele está em outro assunto, adiou ou recusou: a 3ª vez continua barrada, como antes");
for (const m of ["Trabalho em restaurante", "Tem algum custo?", "É apenas para saber valores", "Desculpa, foi errado, 1953", "Eu sou a esposa dele, já tenho seguro", "fulana@gmail.com", "321 343 9335", "", "Qual valor de proteção?: US$ 100.000\nQuando gostaria de conversar com um especialista?: Ainda esta semana."]) ok(`"${m.slice(0, 60).replace(/\n/g, " ")}"`, repetiu(m));
cada("tempo que não é combinação", ["Data de nascimento (mês/dia/ano) Fev/15/1957", "30/07/56", "30/07/1956", "Mensagem de voz (0:17)", "Boa noite", "Obrigada, boa semana!", "Obrigada, bom fim de semana!", "Bom final de semana", "Quanto custa por semana?", "Quanto ganha por dia?", "Quanto ganha por hora?", "agora não posso", "agora não posso falar", "agora não consigo", "agora não dá", "no momento não posso", "não posso agora", "não consigo agora", "não dá agora", "não dá pra falar agora", "não posso falar agora", "não posso conversar agora", "não consigo atender agora"], false);
for (const m of ["Estou no trabalho, mais tarde eu vejo", "Vou pensar e te falo amanhã", "Não quero marcar reunião agora", "não quero agendar nada, só saber o preço", "Já é a quarta vez que você me manda isso", "Já marcamos para sexta às 3", "Vocês me mandam mensagem todo dia, parem", "Vou ter que retornar mais tarde, estou de babá", "Já tenho horário marcado com outra empresa", "hoje tá corrido, outro dia a gente vê", "Ok quando vc tiver a informação me ligue", "não quero essa reunião", "pode cancelar", "ok, qualquer coisa eu chamo"]) ok(`"${m}"`, repetiu(m));
cada("adia ou recusa, mesmo falando de hoje", ["vou pensar", "vou analisar", "vou avaliar", "preciso ver com meu esposo", "falar com a minha esposa", "conversar com o meu marido", "combinar com meu marido", "decidir com minha filha", "te aviso", "te falo", "te chamo", "te ligo", "te retorno", "te respondo", "te procuro", "te digo", "te confirmo", "vou retornar", "ter que retornar", "eu vejo", "depois penso", "mais tarde respondo", "depois retorno", "depois olho", "depois falo", "depois chamo", "eu ligo", "eu aviso", "eu procuro", "a gente vê", "quando eu puder", "quando eu quiser", "quando eu tiver tempo", "quando eu decidir", "quando eu conseguir", "quando eu estiver livre", "quando eu marcar", "quando eu precisar", "quando você tiver", "deixa pra outra hora", "deixa pra outro dia", "deixa pra depois", "deixa pra mais tarde", "cancela", "cancelar", "não quero mais", "não quero nada", "não quero marcar", "não quero agendar", "não quero reunião", "não quero a reunião", "não quero uma reunião", "não quero esta reunião", "não quero nenhuma reunião", "não quero conversar", "não quero falar", "não quero ligação", "não tenho interesse", "não tenho mais interesse", "não estou interessado", "não me interessa", "sem interesse", "sem reunião", "sem ligação", "desisti", "pare", "parem", "para de me mandar isso", "para de mandar", "parar de enviar", "para de insistir", "não mande", "não me mandem", "me manda mensagem", "me mandam mensagens", "me manda msg", "segunda vez", "terceira vez", "quarta vez", "quinta vez", "sexta vez", "5ª vez", "já marquei", "já marcamos", "já está marcado", "já foi marcada", "já agendei", "já agendamos", "já está agendado", "já foi agendada", "tínhamos marcado"].map((x) => `${x} hoje`), false);
ok("\"não quero\" no fim também", repetiu("hoje não quero") && repetiu("Hoje não quero."));
ok("sem saber o que o lead disse, vale a regra de antes", repetiu(undefined));
ok("\"Sim\" a uma mensagem que não ofereceu horário não é combinação", repetiu("Sim", NOVA, [...JA, "Cuidar da família é o melhor motivo que existe."]));
ok("\"Sim\" no meio de uma frase longa também não", repetiu("Sim, mas eu não tenho experiência nenhuma"));
const RAPIDO = "É rapidinho, uns 30 minutos.";
ok("a oferta numa bolha e o resto em outra: vale a nossa fala inteira", !v("Nenhum dos dois", NOVA, [...JA, RAPIDO], [`${JA[1]}\n${RAPIDO}`, JA[0]]).repeated);
ok("sem o histórico do CRM, vale o último turno", !v("Nenhum dos dois", NOVA, JA, []).repeated);

console.log("\n3) Só a conversa de horário é liberada: os outros dados continuam com 2 perguntas no máximo");
const ESTADO = ["Me conta, você mora em qual estado?", "Você está em qual estado?"];
/** A frase traz dia novo. Se ela fosse de horário, sairia. */
const outroDado = (nome: string, p: string, ja = [p.replace("terça", "quinta"), p.replace("terça", "sexta")]) => { const r = v("Terça", [p], ja); ok(nome, r.repeated && !r.mesmaOferta, r); };
for (const [nome, p] of [["e-mail", "Pra ligação de terça, me passa teu email?"], ["idade", "Pra ligação de terça, me diz sua idade?"], ["anos", "Pra reunião de terça, você tem quantos anos?"], ["fumante", "Pra reunião de terça, você é fumante?"], ["remédio", "Pra reunião de terça, você toma remédios?"], ["cidade", "Pra reunião de terça, me diz sua cidade?"], ["endereço", "Pra reunião de terça, me passa o endereço?"], ["CEP", "Pra reunião de terça, me passa o CEP?"], ["nascimento", "Pra reunião de terça, qual a data de nascimento?"], ["estado", "Pra reunião de terça, você mora em qual estado?"], ["nome", "Pra reunião de terça, qual seu nome?"], ["trabalho", "Pra reunião de terça, você trabalha com o quê?"], ["telefone", "Pra reunião de terça, qual seu telefone?"], ["documento", "Pra reunião de terça, você tem green card?"]]) outroDado(`${nome}, mesmo com o dia na pergunta`, p);
outroDado("estado e horário na mesma pergunta", "Você mora em qual estado, e prefere terça de manhã ou à noite?", ESTADO);
outroDado("a data de exemplo na pergunta do nascimento", "Só falta sua data de nascimento, tipo 06/26/1987?", ["Só falta sua data de nascimento, tipo 06/27/1987?", "Só falta sua data de nascimento, tipo 06/28/1987?"]);
outroDado("outro assunto com \"hoje\"", "Você já tem algum seguro de vida hoje?", ["Você já tem algum seguro de vida hoje?", "Hoje você já tem algum seguro de vida?"]);
const misto = v("Só depois das 6 pm", [`E você mora em qual estado? ${NOVA[1]}`], [ESTADO[0], `${ESTADO[1]} ${OFERTA} ${FECHO}`, `${OFERTA} ${FECHO}`]);
ok("no mesmo turno, acusa o estado e não a oferta", misto.repeated && !misto.mesmaOferta && /estado/.test(misto.matched ?? ""), misto);
/** Como a frota escreve: 1.669 perguntas reais logo depois de uma oferta, em 120 dias. */
const deHorario = (p: string) => { const r = v("Terça", [p], [p, p]); return r.repeated && r.mesmaOferta === true; };
for (const p of ["Que dia pra gente conversar com calma?", "Algum dia pra gente conversar com calma?", "Tem um melhor dia pra gente conversar com calma?", "Outra data pra gente conversar com calma?", "Qual período pra gente conversar com calma?", "Qual turno pra gente conversar com calma?", "Vamos agendar pra gente conversar com calma?", "Vamos remarcar pra gente conversar com calma?", "Que horário pra gente conversar com calma?", "Qual fica melhor pra vocês?", "Qual fica melhor pra vc, Regina?", "Qual fica bom pra vocês dois?", "Qual desses dias funciona melhor pra vc?", "Qual vai funcionar melhor pra vc?", "Algum desses dois funciona?", "Qual encaixa melhor na sua rotina?", "Nenhuma das duas encaixa?", "Seria melhor para vocês dois?", "Algum desses serve pra vocês?", "Qual desses dias prefere?"]) ok(`"${p}" é conversa de horário`, deHorario(p), v("Terça", [p], [p, p]));
for (const p of ["Você sabe como funciona uma apólice?", "Você prefere que eu fale em espanhol?", "Faz sentido proteger sua família?", "O que é melhor para o futuro financeiro das suas filhas pequenas?"]) ok(`"${p}" não é`, !deHorario(p) && repetiu("Terça", [p], [p, p]), v("Terça", [p], [p, p]));

console.log("\n4) Sem nenhum dia ou hora que ele não tenha lido, a conta é a de sempre: refaz 1 vez, com o recado certo");
for (const m of ["Pode ser a segunda", "segunda às 11 tá ótimo", "Nenhum dos dois", "Sim"]) { const r = v(m, DE_NOVO); ok(`"${m}" e a mesma oferta`, r.repeated && r.mesmaOferta === true, r); }
/** Sem a regra, a frase tem que ser barrada: senão o teste não prova nada. */
const novidade = (nome: string, antes: string, agora: string, quer: boolean) => {
  const r = v("sexta não dá", [agora], [antes, antes]), semRegra = v(undefined, [agora], [antes, antes]).repeated;
  ok(`${nome}: ${quer ? "novidade" : "não é novidade"}`, semRegra && (quer ? !r.repeated : r.repeated && r.mesmaOferta === true), { semRegra, r });
};
const ofertaEm = (dia: string) => `Tem ${dia}, às 2 da tarde ET ou às 5 da tarde ET. ${FECHO}`;
novidade("outro dia", OFERTA, "Tem terça, 12/22, às 11 da manhã ET ou às 6 da noite ET.", true);
novidade("outra hora", OFERTA, "Tem segunda, 12/21, às 2 da tarde ET ou às 6 da noite ET.", true);
novidade("meia hora depois", ofertaEm("segunda"), ofertaEm("segunda").replace("às 5", "às 5:30"), true);
novidade("um dia a mais", ofertaEm("segunda"), ofertaEm("segunda ou quarta"), true);
novidade("a segunda da outra semana", OFERTA, "Tem segunda, 12/28, às 11 da manhã ET ou às 6 da noite ET.", true);
novidade("dia 21 de outro mês", OFERTA, "Tem segunda, 11/21, às 11 da manhã ET ou às 6 da noite ET.", true);
novidade("\"hoje\" e \"amanhã\"", ofertaEm("hoje"), ofertaEm("amanhã"), true);
novidade("\"dia 23\" e \"dia 25\", sem o mês (na dúvida)", ofertaEm("dia 23"), ofertaEm("dia 25"), false);
novidade("um dia a menos", ofertaEm("segunda ou quarta"), ofertaEm("quarta"), false);
novidade("uma das duas horas", OFERTA, "Tem segunda, 12/21, às 11 da manhã ET?", false);
novidade("a data por extenso e a data com barra", OFERTA, "Tem segunda-feira, 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET.", false);
novidade("com \"dia\" antes da data", OFERTA, "Tem segunda dia 21/12, às 11 da manhã ET ou às 6 da noite ET.", false);
novidade("sem data, vale o dia da semana", OFERTA, "Tem segunda às 11 da manhã ou às 6 da noite?", false);
novidade("\"amanhã, 12/21\" é um dia só, e é a segunda", "Tem amanhã, 12/21, às 11 da manhã ET ou às 6 da noite ET.", "Tem segunda-feira, 21 de dezembro, às 11 da manhã ET ou às 6 da noite ET.", false);
novidade("a data sem o dia da semana também diz qual é: 12/21 é segunda", "Tem 12/21, às 11 da manhã ET ou às 6 da noite ET.", "Tem segunda às 11 da manhã ET ou às 6 da noite ET.", false);
novidade("e 12/22 não é", "Tem 12/22, às 11 da manhã ET ou às 6 da noite ET.", "Tem segunda às 11 da manhã ET ou às 6 da noite ET.", true);
novidade("12/09 pode ser 12 de setembro (na dúvida)", "Tem 12/09, às 11 da manhã ET ou às 6 da noite ET.", "Tem segunda às 11 da manhã ET ou às 6 da noite ET.", false);
novidade("\"amanhã\" e \"segunda\" podem ser o mesmo dia (na dúvida)", ofertaEm("amanhã"), ofertaEm("segunda"), false);
novidade("\"amanhã e 12/22\" são dois dias, e ele já leu o \"amanhã\"", ofertaEm("amanhã e 12/22"), ofertaEm("amanhã, 12/21"), false);
novidade("\"12/21, 12/22\" também são dois", ofertaEm("12/22"), ofertaEm("12/21, 12/22"), true);
novidade("\"hoje às 2 ou amanhã, 12/22\": a data é do \"amanhã\", e \"hoje\" é outro dia", ofertaEm("amanhã, 12/22"), `Tem hoje às 2 da tarde ET ou amanhã, 12/22, às 5 da tarde ET. ${FECHO}`, true);
novidade("a mesma confirmação de antes", "Terça 27/10 às 8pm ET ainda funciona pra vc?", "Terça 27/10 às 8pm ET ainda funciona?", false);
novidade("a pergunta aberta outra vez", "Qual dia e horário ficam melhores para você?", "Entendo. Qual dia e horário ficam melhores para você?", false);
const A = `Tem terça, 12/22, às 2 da tarde ET ou às 5 da tarde ET. ${FECHO}`;
ok("vale o que ele leu nas últimas mensagens, não só na última: a oferta antiga de volta não é novidade", v("nenhum dos dois", DE_NOVO, [...JA, A]).mesmaOferta === true);
ok("o dia de uma e a hora de outra ele também já leu", v("nenhum dos dois", [`Tem terça, 12/22, às 11 da manhã ET. ${FECHO}`], [...JA, A]).mesmaOferta === true);
ok("basta uma novidade na mensagem, em qualquer bolha", !v("nenhum dos dois", ["Na quarta abriu uma vaga.", `${OFERTA} ${FECHO}`]).repeated);
ok("quem não está combinando não ganha o recado da oferta", v("tenho 2 filhos", DE_NOVO).repeated && !v("tenho 2 filhos", DE_NOVO).mesmaOferta);
/** A virada do ano: em dezembro, 1/4 é do ano que vem (segunda); em janeiro, 12/28 é do ano que passou (segunda). */
const noDia = (iso: string, f: () => void) => { const D = Date; globalThis.Date = class extends D { constructor(...a: unknown[]) { if (a.length) super(...(a as [number])); else super(iso); } } as DateConstructor; try { f(); } finally { globalThis.Date = D; } };
noDia("2026-12-29T12:00:00Z", () => { novidade("em dezembro de 2026, 18/1 é a segunda de 2027", ofertaEm("18/1"), ofertaEm("segunda"), false); novidade("  e não o domingo de 2026", ofertaEm("18/1"), ofertaEm("domingo"), true); });
noDia("2027-06-10T12:00:00Z", () => novidade("em junho de 2027, 18/1 ainda é deste ano, segunda", ofertaEm("18/1"), ofertaEm("segunda"), false));
const recado = recadoDeRepeticao(v("Pode ser a segunda", DE_NOVO)), recadoDoEstado = recadoDeRepeticao(v("Trabalho com limpeza", ["Você mora em qual estado?"], ESTADO));
ok("o recado manda seguir com o escolhido, oferecer outros ou perguntar qual", /já foi escolhido, siga com ele/.test(recado) && /ofereça outros da lista/.test(recado) && /"Qual dos dois\?"/.test(recado) && !/PROIBIDO/.test(recado), recado);
ok("e não chama a pessoa de lead, para a IA não responder falando dela", !/\blead\b/i.test(recado), recado);
ok("nos outros pedidos o recado é o de sempre", /PROIBIDO perguntar de novo/.test(recadoDoEstado) && /2 vezes/.test(recadoDoEstado) && /estado/.test(recadoDoEstado), recadoDoEstado);

console.log("\n5) O corte");
const corta = (lead: string | undefined, bolhas: string[], ja = JA, falas?: string[]) => stripRepeatedAsks(bolhas, ja, { lead, falas });
const fica = (nome: string, r: { messages: string[] }, quer: string[]) => ok(nome, r.messages.join("|") === quer.join("|"), r);
fica("a IA insistiu na mesma oferta: sai inteira, \"Ótimo!\" sozinho não leva a nada", corta("Nenhum dos dois", DE_NOVO), DE_NOVO);
ok("e não conta como cortada", !corta("Nenhum dos dois", DE_NOVO).stripped);
fica("até ele ter lido aqueles horários 3 vezes", corta("Nenhum dos dois", DE_NOVO, [...JA, JA[0]]), ["Ótimo!"]);
fica("3 ofertas, mas só 2 com aqueles horários", corta("Nenhum dos dois", DE_NOVO, [A, ...JA]), DE_NOVO);
fica("3 falas com o horário, mas só 2 eram oferta", corta("Hoje não consigo", DE_NOVO, [...JA, "O especialista atende segunda, 12/21, às 11 da manhã ET e às 6 da noite ET."]), DE_NOVO);
const bolhas = [...JA, JA[0]].flatMap((x) => x.split("\n"));
fica("conta fala, não bolha", corta("Nenhum dos dois", DE_NOVO, bolhas, JA), DE_NOVO);
fica("a pergunta aberta também: 2 vezes lida, sai", corta("Essa semana é complicado", ["Entendo.", "Qual dia e horário ficam melhores?"], ["Qual dia e horário ficam melhores?", "Qual dia e horário ficam melhores?"]), ["Entendo.", "Qual dia e horário ficam melhores?"]);
fica("combinando: sai só a pergunta do estado", corta("Só depois das 6 pm", [`E você mora em qual estado? ${NOVA[1]}`], [...ESTADO, `${OFERTA} ${FECHO}`]), [NOVA[1]]);
fica("quem adiou não lê a oferta de novo", corta("Vou pensar e te falo amanhã", ["Tranquilo!", `${OFERTA} ${FECHO}`]), ["Tranquilo!"]);
fica("em outro assunto: a 3ª oferta sai e a resposta fica", corta("Tem algum custo?", ["Não tem custo nenhum.", `${OFERTA} ${FECHO}`]), ["Não tem custo nenhum."]);
fica("o fecho não fica sem a oferta", corta("Sim, mas eu não tenho experiência nenhuma com isso", ["E nem precisa ter!", OFERTA, "Qual prefere?"]), ["E nem precisa ter!"]);
fica("sobrou outro horário no texto: o fecho fica com ele", corta("Tem algum custo?", ["Não tem custo.", `${OFERTA} Na quarta abriu outra vaga, às 4 da tarde. Qual prefere?`]), ["Não tem custo.", "Na quarta abriu outra vaga, às 4 da tarde. Qual prefere?"]);
fica("\"Boa!\" não é fecho: fica", corta("tenho 2 filhos", ["Boa!", `${OFERTA} ${FECHO}`]), ["Boa!"]);
fica("a pergunta que veio antes da oferta é de outro assunto: fica", corta("Qual a diferença dos planos?", ["O de 20 anos é mais barato e o de 30 protege por mais tempo. Qual prefere?", OFERTA]), ["O de 20 anos é mais barato e o de 30 protege por mais tempo. Qual prefere?"]);
fica("depois da oferta cortada, outra pergunta e elogio ficam", corta("tenho 2 filhos", [`${OFERTA} Você fuma?`, OFERTA, "Que bom!"]), ["Você fuma?", "Que bom!"]);
fica("pergunta de outro dado não é fecho, mesmo com as palavras dele", corta("tenho 2 filhos", ["Que bom!", `${OFERTA} Qual nome prefere?`]), ["Que bom!", "Qual nome prefere?"]);
fica("frase que não é pergunta não é fecho", corta("tenho 2 filhos", ["Que bom!", `${OFERTA} Funciona por vídeo mesmo.`]), ["Que bom!", "Funciona por vídeo mesmo."]);
fica("pergunta que se entende sozinha não é fecho", corta("tenho 2 filhos", ["Que bom!", `${OFERTA} Algum outro dia funciona melhor?`]), ["Que bom!", "Algum outro dia funciona melhor?"]);
fica("nem a que traz os dias", corta("tenho 2 filhos", ["Que bom!", `${OFERTA} O que prefere: terça ou quinta?`]), ["Que bom!", "O que prefere: terça ou quinta?"]);
fica("cortou outra pergunta: o fecho não é com ela", corta("Tem algum custo?", ["Não tem custo. Você mora em qual estado? Qual fica melhor?"], ESTADO), ["Não tem custo. Qual fica melhor?"]);
const semNada = corta("Tem algum custo?", [`${OFERTA} Qual prefere?`]);
ok("se não sobra nada, quem chama mantém o original", semNada.stripped && semNada.messages.length === 0, semNada);

console.log("\n6) Só libera: em nenhuma conversa a regra nova barra ou corta o que a de antes deixava passar");
const FRASES = [OFERTA, NOVA[1].split(/ (?=Qual)/)[0], "Tem amanhã às 2 da tarde ou às 5 da tarde.", "Posso confirmar segunda, 12/21, às 11 da manhã ET?", "Temos hoje às 3 da tarde ou amanhã às 9 da manhã.", "Qual dia e horário ficam melhores para você?", "Algum outro dia funciona melhor?", "Você mora em qual estado?", "Me passa seu nome completo?", "Pra reunião de terça, me passa teu email?", "O que você faz de trabalho hoje?", "Perfeito!", "Não tem custo nenhum.", "Sem problema!"];
const FECHOS = [FECHO, "Qual prefere?", "Algum desses serve pra vocês?"];
const LEADS = ["Pode ser", "Nenhum dos dois", "Só depois das 6", "amanhã às 3", "Vou pensar e te falo amanhã", "Tem algum custo?", "tenho 2 filhos", "pode cancelar", "Sim", "às 8", "", undefined];
let semente = 146; const sorte = (n: number) => { semente = (semente * 48271) % 2147483647; return Math.floor((semente / 2147483647) * n); };
const sorteia = (n: number, de: string[]) => { const r: string[] = []; while (r.length < n) { const f = de[sorte(de.length)]; if (!r.includes(f)) r.push(f); } return r; };
const ruins: unknown[] = []; let casos = 0, liberou = 0, seguem = 0;
for (let i = 0; i < 20000; i++) {
  const ja = Array.from({ length: 2 + sorte(6) }, () => sorteia(1 + sorte(3), [...FRASES, ...FECHOS]).join(" "));
  const bolha = sorteia(1 + sorte(4), [...FRASES, ...FECHOS]), lead = LEADS[sorte(LEADS.length)], falas = sorte(2) ? [...ja].reverse().slice(0, 1 + sorte(5)) : undefined;
  const antes = turnRepeatVerdict(bolha.join("\n"), ja), agora = turnRepeatVerdict(bolha.join("\n"), ja, { lead, falas });
  casos++;
  if (agora.repeated && !antes.repeated) ruins.push({ lead, ja, bolha, agora });
  if (antes.repeated) { if (agora.repeated) seguem++; else liberou++; }
  const sobrou = stripRepeatedAsks(bolha, ja, { lead, falas }).messages;
  bolha.forEach((f, j) => {
    if (sobrou.includes(f) || turnRepeatVerdict(f, ja).repeated) return;
    const fechoDoQueSaiu = FECHOS.includes(f) && j > 0 && !sobrou.includes(bolha[j - 1]);
    if (!fechoDoQueSaiu) ruins.push({ lead, ja, bolha, cortou: f });
  });
}
ok(`${casos} conversas sorteadas: de ${liberou + seguem} barradas antes, ${liberou} saem agora, e nenhuma a mais é barrada ou cortada`, ruins.length === 0 && liberou > 300 && seguem > 300, ruins[0] ?? { liberou, seguem });

console.log(`\n${pass} ok, ${fail} falha(s)`);
if (fail) process.exit(1);
