/**
 * H146 (19/12/2026): combinar o horário não é repetir pergunta. Casos reais da frota (out a dez/2026).
 * Rodar: npx tsx scripts/test-h146-combinar-horario.ts
 */
import { stripRepeatedAsks, turnRepeatVerdict } from "@/lib/queue/followup-repeat-guard";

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
for (const m of ["Hoje não consigo", "Só depois das 6 pm", "Durante a semana não posso", "Preciso que seja no sábado", "Pela manhã estou disponível", "As 8", "12:00 pm", "às 7", "15h", "Quando ele pode?", "Só estarei de folga na quarta", "Quinta 26/11", "Como te disse, esses horários são de trabalho", "Pode ser outro dia?", "Vamos agendar", "hoje", "Amanhã?"]) ok(`"${m}"`, !repetiu(m));
for (const m of ["Pode ser a primeira", "Sim", "ok", "👍", "Qualquer um", "tanto faz", "Nenhum dos dois", "Tem outro?", "a segunda opção"]) ok(`"${m}", respondendo à oferta`, !repetiu(m));

console.log("\n2) Ele está em outro assunto: a 3ª vez continua barrada");
for (const m of ["Trabalho em restaurante", "Tem algum custo?", "É apenas para saber valores", "Desculpa, foi errado, 1953", "Não quero fazer um seguro separado pro meu filho, quero colocar ele", "Eu sou a esposa dele, já tenho seguro", "fulana@gmail.com", "321 343 9335", "", "Qual valor de proteção?: US$ 100.000\nQuando gostaria de conversar com um especialista?: Ainda esta semana.", "Data de nascimento (mês/dia/ano) Fev/15/1957", "Boa noite"]) ok(`"${m.slice(0, 60).replace(/\n/g, " ")}"`, repetiu(m));
ok("sem saber o que o lead disse, vale a regra de antes", repetiu(undefined));
const SEM_OFERTA = [...JA, "Cuidar da família é o melhor motivo que existe."];
ok("\"Sim\" a uma mensagem que não ofereceu horário não é combinação", repetiu("Sim", NOVA, SEM_OFERTA));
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
ok("pergunta aberta de dia e horário é conversa de horário", !repetiu("Essa semana é complicado", ["Entendo. Qual dia e horário ficam melhores para você?"], ["Qual dia e horário ficam melhores para você?", "Qual horário fica melhor para conversar?"]));
ok("trabalho, mesmo com \"hoje\" na pergunta", repetiu("Amanhã às 3", ["E o que você faz hoje?"], ["O que você faz hoje?", "E hoje, o que você faz de trabalho?"]));
ok("outro assunto com \"hoje\"", repetiu("Amanhã às 3", ["Você já tem algum seguro de vida hoje?"], ["Você já tem algum seguro de vida hoje?", "Hoje você já tem algum seguro de vida?"]));
const v = turnRepeatVerdict(`E você mora em qual estado? ${NOVA[1]}`, [...ESTADO.slice(0, 1), `${ESTADO[1]} ${OFERTA} ${FECHO}`, `${OFERTA} ${FECHO}`], { lead: "Só depois das 6 pm" });
ok("no mesmo turno, acusa o estado e não a oferta", v.repeated && /estado/.test(v.matched ?? ""), v);

console.log("\n4) O corte");
const corta = (lead: string, bolhas: string[], ja = JA) => stripRepeatedAsks(bolhas, ja, { lead });
const livre = corta("Hoje não consigo", NOVA);
ok("combinando: nada sai", !livre.stripped && livre.messages.join("|") === NOVA.join("|"), livre);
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
ok("cortou outra pergunta: o fecho não é com ela", soEstado.messages.join("|") === "Não tem custo. Qual fica melhor?", soEstado);

console.log(`\n${pass} ok, ${fail} falha(s)`);
if (fail) process.exit(1);
