/**
 * H147: a IA escreveu o raciocínio no lugar da mensagem ("O lead disse "sábado dia 12" sem especificar o
 * horário. Vou perguntar..."), e a pessoa recebeu. O pedido é refeito 1 vez. Modelo falso, sem rede.
 *   npx tsx scripts/test-h147-raciocinio.ts
 */
import { execSync } from "node:child_process";
Object.assign(process.env, { ANTHROPIC_API_KEY: "fake", OPENAI_API_KEY: "fake" });

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

type Resposta = { message: unknown; should_send_message?: boolean } | "fora do ar" | "quebrada";
let respostas: Resposta[] = [], pedidos: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host !== "api.anthropic.com") throw new Error(`rede real bloqueada no teste: ${url.host}`);
  pedidos.push(String(init?.body));
  const r = respostas.length > 1 ? respostas.shift()! : respostas[0];
  const json = { "content-type": "application/json" };
  if (r === "fora do ar") return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fora" } }), { status: 400, headers: json });
  const content = r === "quebrada"
    ? [{ type: "text", text: "isto não é o formato" }]
    : [{ type: "text", text: JSON.stringify({ should_send_message: true, actions: [], internal_notes: "O lead está em dúvida", collected_data: {}, conversation_status: "active", ...r }) }];
  return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content }), { status: 200, headers: json });
}) as typeof fetch;

const REAL_1203 = "Mas o lead disse \"sábado dia 12\" sem especificar o horário. Vou perguntar qual horário prefere nesse dia antes de agendar.";
const REAL_2807 = "O lead digitou \"1\" respondendo a pergunta do nome 😄 vou perguntar de novo de forma natural";
const BOA = "No sábado, 12/12, qual horário fica melhor para você?";
const RECADO = "[SISTEMA: seu rascunho falava sobre a pessoa, não com ela.";

async function main() {
  const { processWithAI } = await import("@/lib/ai/openai-client");
  let leitorInterno = false;
  const pede = async (...rs: Resposta[]) => {
    respostas = rs; pedidos = [];
    const { warn, error } = console; console.warn = console.error = () => {};
    try {
      const r = await processWithAI({ systemPrompt: "x", conversationHistory: "", conversationMessages: [{ role: "assistant", content: "oi" }], newMessages: "sábado dia 12", model: "claude-sonnet-4-6", images: [{ url: "", base64DataUri: "data:image/png;base64,iVBORw0KGgo=" }], leitorInterno });
      return { r, texto: [r.response?.message ?? ""].flat().join("|"), n: pedidos.length };
    } finally { console.warn = warn; console.error = error; }
  };

  console.log("\n1) Raciocínio no lugar da mensagem: refaz uma vez");
  for (const [nome, vazou] of [["03/12", REAL_1203], ["28/07", REAL_2807]] as const) {
    const a = await pede({ message: [vazou] }, { message: [BOA] });
    t(`caso real de ${nome}: a pessoa lê a pergunta, não o raciocínio`, a.n === 2 && a.texto === BOA, a);
  }
  const b = await pede({ message: ["Perfeito!", REAL_1203] }, { message: [BOA] });
  t("raciocínio só na segunda bolha também", b.n === 2 && b.texto === BOA, b);
  t("o segundo pedido leva a mensagem dela, o recado, o histórico e a imagem", !pedidos[0].includes("SISTEMA") && pedidos[1].includes("sábado dia 12\\n\\n" + RECADO) && pedidos[1].includes("Se ficou em dúvida, pergunte a ela") && pedidos[1].includes("\"oi\"") && pedidos[1].includes("iVBORw0KGgo="), pedidos[1]);

  console.log("\n2) No máximo um pedido a mais, e nunca fica sem resposta");
  const c = await pede({ message: [REAL_1203] });
  t("insistiu: sai a primeira resposta", c.n === 2 && c.texto === REAL_1203, c);
  const d = await pede({ message: [REAL_1203] }, "quebrada");
  t("a segunda veio fora do formato: sai a primeira, não \"tive um problema técnico\"", d.n === 2 && d.texto === REAL_1203 && !d.r.parse_failed, d);
  const e = await pede({ message: [REAL_1203] }, "fora do ar");
  t("a IA caiu na segunda: sai a primeira", e.r.success && e.texto === REAL_1203, e);

  console.log("\n3) O que não refaz");
  const f = await pede({ message: [BOA] });
  t("mensagem normal, com \"o lead\" só na anotação interna", f.n === 1 && f.texto === BOA, f);
  const i = await pede({ message: "A leadership da empresa aprova, e isso vale para lead novo também." });
  t("\"a leadership\" e \"para lead\" não são \"o lead\"", i.n === 1, i);

  console.log("\n4) Pediu silêncio e escreveu o motivo: fica só o pedido, e o motivo não chega a ninguém");
  for (const [nome, resposta] of [
    ["com o marcador antes", { message: "[[NAO_ENVIAR]] O lead já disse que não quer" }],
    ["com o marcador noutra bolha", { message: ["O lead já disse que não quer", "[[ não_enviar ]]"] }],
    ["sem marcador, com should_send_message: false (o follow-up só olha o marcador)", { message: "O lead só agradeceu", should_send_message: false }],
  ] as const) {
    const g = await pede(resposta as Resposta);
    t(nome, g.n === 1 && g.texto === "[[NAO_ENVIAR]]", g);
  }
  const h = await pede({ message: [REAL_1203] }, { message: "[[NAO_ENVIAR]] O lead já recusou" });
  t("na segunda resposta também", h.n === 2 && h.texto === "[[NAO_ENVIAR]]", h);
  const j = await pede({ message: "Combinado, Maria! 😊", should_send_message: false });
  t("sem falar do lead, a mensagem fica como veio: quem decide é a fila", j.n === 1 && j.texto === "Combinado, Maria! 😊" && j.r.response?.should_send_message === false, j);

  console.log("\n5) Quando quem lê é a equipe (rascunho da Marina), falar do lead é resposta certa");
  leitorInterno = true;
  for (const should_send_message of [true, false]) {
    const k = await pede({ message: "Segura esse: o lead está pedindo reembolso.", should_send_message });
    t(`sai como veio (should_send_message: ${should_send_message})`, k.n === 1 && k.texto === "Segura esse: o lead está pedindo reembolso.", k);
  }
  const quemUsa = execSync("grep -rl 'leitorInterno: true' src").toString().trim();
  t("e só o rascunho da Marina pede isso", quemUsa === "src/app/api/marina/sugestao/route.ts", quemUsa);

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
