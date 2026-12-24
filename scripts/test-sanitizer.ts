// Smoke test do response-sanitizer. Rodar: npx tsx scripts/test-sanitizer.ts
import { sanitizeAgentMessage, stripDashes, stripLeadingGreetings } from "../src/lib/ai/response-sanitizer";

// Casos reais de duplicação reportados pelo usuário
const greetingCases = [
  "Oi! Sou Victor, da Spark Leads 👋 Vi que você demonstrou interesse, posso te explicar rapidinho como funciona?",
  "Oi! Boa tarde 😄 Sou Victor, da equipe da Spark Leads Me conta, você tem Social Security ou Work Permit?",
  "Oi! Tudo bem por aqui também 😄 Vi que vc se cadastrou buscando mais informações sobre nossos serviços, posso te fazer algumas perguntas rápidas?",
  "Oi! Tudo bem sim 😄 Aqui é o Victor, da Spark Leads. Vi que você demonstrou interesse.",
  // Caso do vocativo
  "Boa tarde, Gabriel! Tudo bem? 😊 Me conta, você mora em qual estado?",
  "Oi Gabriel, tudo bem? Então, vamos começar",
  // Caso "Aqui é da equipe" (apresentação sem nome próprio)
  "Boa tarde! Tudo bem? 😊 Aqui é da equipe de atendimento. Posso te ajudar?",
];

// Conteúdo legítimo — NÃO pode ser alterado (bug anterior cortava esses)
const preserveCases = [
  "Então, me fala mais sobre seu interesse",
  "Claro! Posso te ajudar com isso",
  "Entendi. Você prefere qual horário?",
  "Ok, vamos lá",
  "Gabriel, vou te passar os detalhes",  // começa com nome mas é conteúdo, não saudação
  "Perfeito. Te envio as opções",
];

// Travessão / reticências — SEMPRE removidos
const dashCases = [
  "Oi, tudo bem? — Sou Victor e quero te ajudar",
  "Vi que você se cadastrou – posso te contar mais?",
  "Temos horários disponíveis — 10h ou 14h",
  "Olha — isso é simples, prometo",
  "Tudo certo... vamos lá... posso ajudar?",
];

let passCount = 0;
let failCount = 0;

function expect(label: string, input: string, actual: string, pred: (s: string) => boolean) {
  const ok = pred(actual);
  if (ok) passCount++;
  else failCount++;
  const mark = ok ? "✓" : "✗";
  console.log(`${mark} ${label}`);
  console.log(`   IN : ${input}`);
  console.log(`   OUT: ${actual}`);
}

console.log("=== REMOÇÃO DE SAUDAÇÃO (turno > 1) ===\n");
for (const c of greetingCases) {
  const out = sanitizeAgentMessage(c, 2) as string;
  // Predicado: começou com saudação/apresentação, não pode mais começar
  const begins = out.toLowerCase().slice(0, 40);
  const badStarts = ["oi", "olá", "ola", "boa tarde", "bom dia", "boa noite",
    "tudo bem", "sou ", "aqui é", "meu nome", "e aí", "ei "];
  const bad = badStarts.some(b => begins.startsWith(b));
  expect(`Case`, c, out, () => !bad);
}

console.log("\n=== PRESERVAR CONTEÚDO LEGÍTIMO (turno > 1) ===\n");
for (const c of preserveCases) {
  const out = sanitizeAgentMessage(c, 2) as string;
  expect(`Case`, c, out, () => out === c);
}

console.log("\n=== TRAVESSÃO / RETICÊNCIAS (todo turno) ===\n");
for (const c of dashCases) {
  const out = sanitizeAgentMessage(c, 0) as string;
  expect(`Case`, c, out, () => !out.includes("—") && !out.includes("–") && !out.includes("..."));
}

console.log("\n=== LINK SOZINHO NO BALÃO NÃO VIRA \"Https\" (H111) ===\n");
for (const c of [
  "https://career.alvescuryfinancial.com/?cid=2KbCIHtmUooI1KtrMWXq#video",
  "www.alvescuryfinancial.com",
]) {
  for (const turno of [0, 2]) {
    const out = sanitizeAgentMessage(c, turno) as string;
    expect(`Case turno=${turno}`, c, out, () => out === c);
  }
}

console.log("\n=== EMOJI INTEIRO: O CORTE NÃO PARTE UM EMOJI AO MEIO (H150) ===\n");
// 19/12, 18:44 ET: a cliente recebeu "\uFFFD🎄 Feliz Natal!". Sem a flag "u", a lista de emojis de
// cumprimento vira uma lista de METADES, e a 1ª metade do 🎄 é a mesma do 🎉.
const MEIO_EMOJI = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
for (const e of ["🎄", "🎄🎄", "🎁", "🎅", "🎆", "📅", "📞", "📍", "🏡", "🚀", "💪", "👍", "👇", "✅", "⚠️", "1️⃣", "🇺🇸", "👨‍👩‍👧"]) {
  const c = `${e} Feliz Natal! Quando quiser retomar é só me chamar`;
  const out = sanitizeAgentMessage(c, 5) as string;
  expect(`${e} fica inteiro`, c, out, () => out === c && !MEIO_EMOJI.test(out));
}
for (const [c, quer] of [
  ["😊 Me conta, você mora em qual estado?", "Me conta, você mora em qual estado?"],
  ["Oi, Ana! 👋🎉 Vamos começar?", "Vamos começar?"],
  ["❤️ Que bom que deu certo", "Que bom que deu certo"],
  ["🙏🏽 Combinado então", "Combinado então"],
]) {
  const out = sanitizeAgentMessage(c, 5) as string;
  expect("emoji de cumprimento continua saindo", c, out, () => out === quer);
}

console.log("\n=== APRESENTAÇÃO CORTADA NÃO VIRA PEDAÇO (H150) ===\n");
const PERGUNTA = "Você já tem visto de trabalho?";
const semPedaco: Array<[string, string | string[], string | string[]]> = [
  ["só se apresenta, com outra bolha: sai a outra", ["Olá, Marta! Eu sou a Laura, da Vergus Finance.", PERGUNTA], [PERGUNTA]],
  ["com o cargo", ["Olá! Eu sou a Laura, assistente virtual de recrutamento da Vergus Finance.", PERGUNTA], [PERGUNTA]],
  ["com a equipe e emoji", ["Boa tarde! Tudo bem? Aqui é a Bruna, do time da Alves Cury 😊", PERGUNTA], [PERGUNTA]],
  ["a apresentação no meio das bolhas", ["Entendi.", "Eu sou a Laura, da Vergus Finance.", PERGUNTA], ["Entendi.", PERGUNTA]],
  ["é a única bolha: fica inteira", "Olá João! Aqui é o Victor, da Spark Leads", "Olá João! Aqui é o Victor, da Spark Leads"],
  ["é a única bolha da lista: fica inteira", ["Oi! Eu sou a Laura, da Vergus Finance."], ["Oi! Eu sou a Laura, da Vergus Finance."]],
  ["se apresenta e segue na mesma bolha: fica o assunto", "Eu sou a Laura, assistente virtual de recrutamento da Vergus Finance. Vi o seu formulário!", "Vi o seu formulário!"],
  ["o cargo e a pergunta na mesma frase: a pergunta fica", "Sou a Laura, assistente da Vergus, você já tem visto?", "Assistente da Vergus, você já tem visto?"],
  ["frase com verbo depois do nome", "Sou a Laura, posso te ajudar com isso?", "Posso te ajudar com isso?"],
  ["\"Sou sim!\" é resposta, não apresentação", ["Sou sim!", "Moro em Orlando há 10 anos."], ["Sou sim!", "Moro em Orlando há 10 anos."]],
  ["\"Aqui é Orlando.\" também", ["Aqui é Orlando.", "E você?"], ["Aqui é Orlando.", "E você?"]],
];
for (const [nome, entra, quer] of semPedaco) {
  const out = sanitizeAgentMessage(entra, 5);
  expect(nome, JSON.stringify(entra), JSON.stringify(out), () => JSON.stringify(out) === JSON.stringify(quer));
}
for (const entra of [semPedaco[0][1], semPedaco[1][1], semPedaco[4][1]]) {
  const out = sanitizeAgentMessage(entra, 0);
  expect("na primeira fala nada é cortado", JSON.stringify(entra), JSON.stringify(out), () => JSON.stringify(out) === JSON.stringify(entra));
}

console.log(`\n====== RESULTADO ======`);
console.log(`Passaram: ${passCount}`);
console.log(`Falharam: ${failCount}`);
console.log(`Total:    ${passCount + failCount}`);

// Silence unused
void stripDashes;
void stripLeadingGreetings;

process.exit(failCount > 0 ? 1 : 0);
