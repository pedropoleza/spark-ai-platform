/**
 * H151: aviso atrasado de uma mensagem da própria IA não é "a equipe assumiu" (Ellen, Alves Cury, 24/12/2026).
 *
 * Parte 1: a regra pura. Parte 2: a rota de produção com banco falso no nível do fetch e os avisos reais da
 * Ellen (id, fonte, usuário, status e horários como chegaram). Não toca rede: qualquer host fora do falso lança.
 *   npx tsx scripts/test-h151-eco-atrasado.ts
 */
import { createRequire } from "node:module";
import { saidaJaConhecida } from "@/lib/queue/human-takeover";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
  INBOUND_WEBHOOK_CAPTURE: "off", TZ: "UTC",
});
delete process.env.WEBHOOK_REQUIRE_SIGNATURE;

let ok = 0, fail = 0;
process.exitCode = 1; // sem chegar ao fim, é falha
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

type Linha = Record<string, unknown>;
const LOC = "CONTA-1", BRUNA = "ag-bruna", LEAD = "lead-ellen", DONO = "user-dono";
const DOIS = "Dois empreendedores em casa, cada um tocando o próprio negócio. Faz todo sentido pensar em proteção para a família.";
const ZOOM = "O especialista te mostra numa conversa pelo Zoom, uns 30 minutos, sem custo e sem compromisso.\n\nTem segunda-feira, 12/28, às 9:30 da manhã ET ou às 6 da noite ET. Qual fica melhor?";
const FECHADO = "Fechado, Ellen! Segunda-feira, 12/28, às 9:30 da manhã ET. A confirmação chega por aqui. 😊";
const FORM1 = "Vi que você preencheu o formulário sobre proteção financeira para a família.", FORM2 = "Você mora em qual estado aqui nos EUA?";
const envio = (created_at: string, message: string[], message_ids?: string[], action_type = "send_message"): Linha =>
  ({ location_id: LOC, contact_id: LEAD, action_type, success: true, created_at, action_payload: { message, ...(message_ids ? { message_ids } : {}) } });
// O registro da IA na conversa da Ellen, do mais novo para o mais velho.
const ENVIOS = [
  envio("2026-12-24T11:56:20.871598+00:00", [FECHADO], ["AlJ5Bgdfc2Ver2mSc00N"]),
  envio("2026-12-24T11:55:27.120803+00:00", [DOIS, ZOOM], ["aAW7eshfUaUJezrYCa4V", "OeKO0cChNhjhLxYCqOo7"]),
  envio("2026-12-24T11:40:59.999138+00:00", [FORM1, FORM2], ["dri6QlgnX0NaI0ohStp3", "1sLGIc54XwuYae4mCyGP"]),
];

console.log("\n1) A regra");
{
  const r = (saida: Parameters<typeof saidaJaConhecida>[0]["saida"], religadaEm?: string | null, envios = ENVIOS) =>
    saidaJaConhecida({ saida, enviosDaIa: envios as never, religadaEm });
  t("id no registro da IA: é dela, a qualquer hora", r({ id: "OeKO0cChNhjhLxYCqOo7", body: ZOOM, dateAdded: "2026-12-24T11:55:26.703Z" }) === "envio_da_ia");
  t("id no registro, com o corpo mexido pelo canal e sem data", r({ id: "OeKO0cChNhjhLxYCqOo7", body: "outra coisa" }) === "envio_da_ia");
  t("cópia que o SMS da conta fez no WhatsApp (id novo, 6 s depois do registro)", r({ id: "k2OAfUO8oVDL11AqOGQl", body: FORM2, dateAdded: "2026-12-24T11:41:06.000Z" }) === "envio_da_ia");
  t("envio sem id no registro (2ª bolha do follow-up): vale o texto", r({ id: "novo", body: DOIS, dateAdded: "2026-12-24T11:55:25.212Z" }, null, [envio("2026-12-24T11:55:27.120Z", [DOIS, ZOOM])]) === "envio_da_ia");
  t("🔴 alguém da equipe escreve: é gente", r({ id: "x1", body: "Oi Ellen, aqui é o Marcos, tudo certo para segunda?", dateAdded: "2026-12-24T12:10:00.000Z" }) === null);
  t("🔴 a equipe repete o texto da IA 40 min depois: é gente", r({ id: "x2", body: ZOOM, dateAdded: "2026-12-24T12:35:00.000Z" }) === null);
  t("texto igual ao de um envio de outro dia: é gente", r({ id: "x3", body: FORM2, dateAdded: "2026-12-26T11:41:06.000Z" }) === null);
  t("áudio da equipe (sem texto e sem id conhecido): é gente", r({ id: "x4", body: "", dateAdded: "2026-12-24T11:56:30.000Z" }) === null);
  t("sem data no aviso, só o id decide", r({ id: "x5", body: ZOOM }) === null);
  t("sem registro nenhum da IA: é gente", r({ id: "OeKO0cChNhjhLxYCqOo7", body: ZOOM, dateAdded: "2026-12-24T11:55:26.703Z" }, null, []) === null);
  const marcos = { id: "x6", body: "Ellen, te ligo já", dateAdded: "2026-12-24T12:00:00.000Z" };
  t("a equipe escreveu e depois religou a IA: o aviso atrasado não desfaz", r(marcos, "2026-12-24T12:05:00+00:00") === "antes_de_religar");
  t("🔴 a equipe escreveu depois de religar: é gente", r(marcos, "2026-12-24T11:59:00+00:00") === null);
  t("data de religada que não dá para ler não muda nada", r(marcos, "ontem") === null);
}

// --- relógio, banco falso (com os filtros que decidem) e rede fechada ---
const RealDate = Date;
let agora = 0;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agora); else super(...(a as [number])); }
  static now() { return agora; }
} as DateConstructor;
let envios: Linha[] = [], conversa: Linha | null = null, processando = 0, autoPausa = true, registroFora = false, pausas: Linha[] = [], leiturasDoRegistro = 0;
const json = { "content-type": "application/json" };
function banco(url: URL, init?: RequestInit): Response {
  const h = new Headers(init?.headers), metodo = (init?.method || "GET").toUpperCase();
  const tabela = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, "")), q = url.searchParams;
  const linhas = (rows: Linha[]) => (h.get("accept") || "").includes("vnd.pgrst.object+json")
    ? (rows.length ? new Response(JSON.stringify(rows[0]), { status: 200, headers: json }) : new Response(JSON.stringify({ code: "PGRST116", message: "no rows", details: "0 rows" }), { status: 406, headers: json }))
    : new Response(JSON.stringify(rows), { status: 200, headers: json });
  if (tabela === "conversation_state" && metodo === "POST") { pausas.push(JSON.parse(String(init!.body))); return new Response("", { status: 201 }); }
  if (tabela === "message_queue" && metodo === "HEAD") return new Response(null, { status: 200, headers: { ...json, "content-range": `0-0/${processando}` } });
  if (metodo !== "GET") return new Response("", { status: metodo === "POST" ? 201 : 200 });
  if (tabela === "conversation_state") return linhas(conversa ? [conversa] : []);
  if (tabela === "execution_log") {
    leiturasDoRegistro++;
    if (registroFora) return new Response(JSON.stringify({ message: "banco fora" }), { status: 500, headers: json });
    const desde = q.get("created_at")?.replace(/^gte\./, ""), tipos = q.get("action_type") || "";
    return linhas(envios
      .filter((e) => tipos.includes(String(e.action_type)) && (!desde || RealDate.parse(String(e.created_at)) >= RealDate.parse(desde)))
      .slice(0, Number(q.get("limit") || 1000)));
  }
  const config = { agent_id: BRUNA, monthly_spend_cap_usd: 100, handoff_messages: [], auto_pause_on_human_message: autoPausa, targeting_rules: null };
  if (tabela === "agents") return linhas(q.get("type") === "eq.account_assistant" ? [] : [{ id: BRUNA, type: "sales_agent", status: "active", location_id: LOC, name: "Bruna", agent_configs: config }]);
  if (tabela === "agent_configs") return linhas([config]);
  return linhas([]);
}
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const { NextRequest } = createRequire(process.cwd() + "/package.json")("next/server");
  const { POST } = await import("@/app/api/webhooks/inbound-message/route");
  const estado = (extra: Linha = {}): Linha => ({ agent_id: BRUNA, ai_resumed_at: null, ...extra });
  const cena = (extra: Partial<{ envios: Linha[]; conversa: Linha | null; processando: number; autoPausa: boolean; registroFora: boolean }> = {}) => {
    pausas = []; leiturasDoRegistro = 0;
    envios = extra.envios ?? ENVIOS; conversa = extra.conversa === undefined ? estado() : extra.conversa;
    processando = extra.processando ?? 0; autoPausa = extra.autoPausa ?? true; registroFora = extra.registroFora ?? false;
  };
  const aviso = async (chegou: string, campos: Linha) => {
    agora = RealDate.parse(chegou);
    const corpo = JSON.stringify({ type: "OutboundMessage", direction: "outbound", source: "app", messageType: "WhatsApp", locationId: LOC, contactId: LEAD, conversationId: "conv", timestamp: chegou, ...campos });
    const { log: l, warn: w, error: e } = console;
    console.log = console.warn = console.error = () => {};
    try {
      const r: Response = await POST(new NextRequest("http://hub.fake/api/webhooks/inbound-message", { method: "POST", body: corpo, headers: { "content-type": "application/json", "x-forwarded-for": "34.1.1.1" } }));
      return { status: r.status, ...((await r.json()) as Linha) } as Linha;
    } finally { console.log = l; console.warn = w; console.error = e; }
  };
  const DELIVERED = { messageId: "OeKO0cChNhjhLxYCqOo7", status: "delivered", userId: DONO, body: ZOOM, dateAdded: "2026-12-24T11:55:26.703Z" };
  const SENT = { messageId: "aAW7eshfUaUJezrYCa4V", status: "sent", userId: DONO, body: DOIS, dateAdded: "2026-12-24T11:55:25.212Z" };

  console.log("\n2) A conversa da Ellen, na rota");
  cena();
  t("🔴 1º aviso, 19 min depois (sent): não pausa", (await aviso("2026-12-24T12:14:19.179Z", SENT)).paused !== true && pausas.length === 0, pausas);
  t("🔴 2º aviso, 19 min depois (delivered): não pausa", (await aviso("2026-12-24T12:14:20.287Z", DELIVERED)).paused !== true && pausas.length === 0, pausas);
  cena();
  t("o aviso na hora continua sem pausar", (await aviso("2026-12-24T11:55:30.657Z", DELIVERED)).paused !== true && pausas.length === 0, pausas);
  t("e na hora não custa uma leitura a mais", leiturasDoRegistro === 1, leiturasDoRegistro);
  cena({ envios: [envio("2026-12-24T11:55:27.120803+00:00", [DOIS, ZOOM])] });
  t("envio registrado sem id: o texto na hora da mensagem basta", (await aviso("2026-12-24T12:14:20.287Z", DELIVERED)).paused !== true && pausas.length === 0, pausas);
  cena({ envios: [envio("2026-12-24T11:55:27.120803+00:00", ["Posso sugerir outro horário?"], ["erro-1"], "send_error_message")] });
  t("aviso atrasado do pedido de outro horário (outro tipo de registro)", (await aviso("2026-12-24T12:14:20.287Z", { ...DELIVERED, messageId: "erro-1", body: "Posso sugerir outro horário?" })).paused !== true && pausas.length === 0, pausas);

  console.log("\n3) A equipe de verdade continua pausando");
  const marcos = { messageId: "marcos-1", status: "sent", userId: "marcos", body: "Oi Ellen, aqui é o Marcos. Posso te ligar agora?", dateAdded: "2026-12-24T12:20:00.000Z" };
  cena();
  {
    const r = await aviso("2026-12-24T12:20:02.000Z", marcos);
    t("🔴 texto da equipe: pausa, com o motivo de sempre", r.paused === true && pausas.length === 1 && pausas[0].status === "handed_off" && pausas[0].ai_paused_reason === "auto_pause:human_message:user_marcos", { r, pausas });
  }
  cena();
  t("🔴 texto da equipe com aviso atrasado: pausa também", (await aviso("2026-12-24T12:40:00.000Z", marcos)).paused === true && pausas.length === 1, pausas);
  cena();
  t("🔴 a equipe copia e cola o texto da IA mais tarde: pausa", (await aviso("2026-12-24T13:00:02.000Z", { ...marcos, body: ZOOM, dateAdded: "2026-12-24T13:00:00.000Z" })).paused === true, pausas);
  cena();
  t("🔴 áudio da equipe (sem texto): pausa", (await aviso("2026-12-24T12:20:02.000Z", { ...marcos, body: "" })).paused === true, pausas);
  cena({ registroFora: true });
  t("registro da IA fora do ar: pausa, como antes (na dúvida, não fala por cima)", (await aviso("2026-12-24T12:20:02.000Z", marcos)).paused === true, pausas);
  cena({ conversa: null });
  t("contato sem conversa com a IA: pausa como antes", (await aviso("2026-12-24T12:20:02.000Z", marcos)).paused === true, pausas);

  console.log("\n4) Religada à mão");
  cena({ conversa: estado({ ai_resumed_at: "2026-12-24T12:25:00+00:00" }) });
  t("mensagem da equipe de antes de religar, com aviso atrasado: não desfaz", (await aviso("2026-12-24T12:40:00.000Z", marcos)).paused !== true && pausas.length === 0, pausas);
  cena({ conversa: estado({ ai_resumed_at: "2026-12-24T12:10:00+00:00" }) });
  t("🔴 mensagem da equipe depois de religar: pausa", (await aviso("2026-12-24T12:20:02.000Z", marcos)).paused === true, pausas);
  cena({ conversa: estado({ agent_id: "outro-agente", ai_resumed_at: "2026-12-24T12:25:00+00:00" }) });
  t("religada de outro agente não vale para este", (await aviso("2026-12-24T12:40:00.000Z", marcos)).paused === true, pausas);

  console.log("\n5) O que já valia continua valendo");
  cena();
  t("cópia da confirmação automática (app, sem usuário): não pausa", (await aviso("2026-12-24T11:58:30.000Z", { messageId: "copia", status: "sent", userId: "", body: "Olá Ellen! Gostaria de confirmar nosso encontro.", dateAdded: "2026-12-24T11:56:34.000Z" })).paused !== true && pausas.length === 0, pausas);
  cena();
  t("automação da conta: não pausa e nem lê o registro", (await aviso("2026-12-24T12:16:36.000Z", { source: "workflow", messageType: "Email", userId: DONO, body: "Prezado(a)", dateAdded: "2026-12-24T11:56:29.037Z" })).skipped === "outbound_non_human" && leiturasDoRegistro === 0, leiturasDoRegistro);
  cena({ processando: 1, envios: [] });
  t("turno da IA em andamento: não pausa", (await aviso("2026-12-24T11:55:28.000Z", DELIVERED)).paused !== true && pausas.length === 0, pausas);
  cena({ autoPausa: false });
  t("conta sem a pausa automática: não pausa", (await aviso("2026-12-24T12:20:02.000Z", marcos)).paused !== true && pausas.length === 0, pausas);

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.error("quebrou:", e); process.exitCode = 1; });
