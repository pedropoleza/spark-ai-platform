/**
 * H141: o lead espera na fila enquanto o CRM está fora do ar (19/12/2026, 14 h sem chave de agência).
 *
 * Roda a fila, os follow-ups e o webhook de produção com banco, CRM e modelo falsos no nível do
 * fetch: quem monta os textos de erro é o código de verdade (ghl/auth.ts e ghl/client.ts), e a fila
 * é uma tabela que persiste de uma rodada para a outra, com os filtros valendo.
 *
 * Não toca rede: qualquer host fora dos falsos lança.
 *   npx tsx scripts/test-h141-crm-fora.ts
 */
import { createRequire } from "node:module";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
  // Como estavam em produção em 19/12: identificadores com quebra de linha e uma flag "1\n".
  GHL_CLIENT_ID: "cliente-1\n", GHL_CLIENT_SECRET: "segredo", GHL_MARKETPLACE_APP_ID: "app-1\n", GHL_BILLING_METER_ID: "meter-1\n",
  BULK_SEQUENCES_ENABLED: "1\n",
  TZ: "UTC", // como na Vercel: o cálculo do expediente lê a hora local da máquina
});

// Relógio parado: cada cena diz que horas são. As esperas do código (retentativas) não esperam de verdade.
const RealDate = Date;
let agoraFixo = RealDate.parse("2026-12-19T03:05:00-05:00");
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agoraFixo); else super(...(a as [number])); }
  static now() { return agoraFixo; }
} as DateConstructor;
const espera = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms?: number, ...r: unknown[]) => espera(f, (ms ?? 0) < 10_000 ? 0 : ms, ...r)) as typeof setTimeout;

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 900) : ""); }
};

type Linha = Record<string, unknown>;
const C = "CONTATO-1", CO = "EMPRESA-1", LOC = "CONTA-1", LOC2 = "CONTA-2", LOC3 = "CONTA-3", VENDAS = "ag-vendas", RECRUTA = "ag-recruta";
const req = createRequire(process.cwd() + "/package.json");

// --- banco falso: os filtros do PostgREST valem de verdade ---
let db: Record<string, Linha[]> = {};
let seq = 0;
const comparavel = (v: unknown) => {
  const s = String(v);
  return /^\d{4}-\d\d-\d\dT/.test(s) ? RealDate.parse(s) : s;
};
function bate(l: Linha, k: string, filtro: string): boolean {
  const nega = filtro.startsWith("not.");
  const [, op, v] = (nega ? filtro.slice(4) : filtro).match(/^(\w+)\.([\s\S]*)$/) ?? [];
  const x = l[k];
  let r = true;
  if (op === "eq") r = String(x) === v;
  else if (op === "neq") r = String(x) !== v;
  else if (op === "is") r = v === "null" ? x === null || x === undefined : String(x) === v;
  else if (op === "in") r = v.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
  else if (op === "like" || op === "ilike") r = new RegExp(`^${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%|\\\*/g, "[\\s\\S]*")}$`, "i").test(String(x ?? ""));
  else if (x === null || x === undefined) r = false;
  else if (op === "gt") r = comparavel(x) > comparavel(v);
  else if (op === "gte") r = comparavel(x) >= comparavel(v);
  else if (op === "lt") r = comparavel(x) < comparavel(v);
  else if (op === "lte") r = comparavel(x) <= comparavel(v);
  return nega ? !r : r;
}
async function banco(url: URL, init?: RequestInit): Promise<Response> {
  const h = new Headers(init?.headers), metodo = (init?.method || "GET").toUpperCase();
  const json = { "content-type": "application/json" };
  const tabela = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ""));
  if (tabela.startsWith("rpc/")) return new Response("null", { status: 200, headers: json });
  const corpo = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : null;
  const linhas = (db[tabela] ??= []);
  const filtros = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "on_conflict", "columns", "or", "and"].includes(k));
  const casa = (l: Linha) => filtros.every(([k, v]) => bate(l, k, v));
  let rows: Linha[] = [];
  if (metodo === "POST") {
    const chaves = url.searchParams.get("on_conflict")?.split(",");
    for (const n of Array.isArray(corpo) ? corpo : [corpo]) {
      const igual = chaves && linhas.find((l) => chaves.every((c) => l[c] === n[c]));
      if (igual) { if (!(h.get("prefer") || "").includes("ignore-duplicates")) Object.assign(igual, n); rows.push(igual); }
      else { const l = { id: `${tabela}-${++seq}`, created_at: new Date().toISOString(), ...n }; linhas.push(l); rows.push(l); }
    }
  } else {
    rows = linhas.filter(casa);
    const [campo, sentido] = (url.searchParams.get("order") || "").split(",")[0].split(".");
    if (campo) rows = [...rows].sort((a, b) => (comparavel(a[campo]) < comparavel(b[campo]) ? -1 : 1) * (sentido === "desc" ? -1 : 1));
    const limite = url.searchParams.get("limit");
    if (limite) rows = rows.slice(0, Number(limite));
    if (metodo === "PATCH") for (const l of rows) Object.assign(l, corpo, { updated_at: new Date().toISOString() });
    if (metodo === "DELETE") db[tabela] = linhas.filter((l) => !rows.includes(l));
  }
  rows = rows.map((l) => ({ ...l }));
  const total = { ...json, "content-range": `0-0/${rows.length}` };
  if (metodo === "HEAD") return new Response(null, { status: 200, headers: total });
  if ((h.get("accept") || "").includes("vnd.pgrst.object+json")) {
    return rows.length === 1
      ? new Response(JSON.stringify(rows[0]), { status: 200, headers: json })
      : new Response(JSON.stringify({ code: "PGRST116", message: "no rows", details: `The result contains ${rows.length} rows` }), { status: 406, headers: json });
  }
  if (metodo !== "GET" && !(h.get("prefer") || "").includes("return=representation")) return new Response("", { status: metodo === "POST" ? 201 : 200 });
  return new Response(JSON.stringify(rows), { status: 200, headers: total });
}

// --- CRM falso ---
type Estado = "ok" | "chave" | "api" | "rede" | "inativa" | "so_historico";
let crm: Estado = "ok", etiquetas: string[] = [], historico: Linha[] = [], enviadas: string[] = [], idas: string[] = [], contatoApagado = false;
/** Algo que acontece no banco enquanto o pedido ao CRM está no ar. */
let noMeio: (() => void) | null = null;
function crmFalso(url: URL, init?: RequestInit): Response {
  const p = url.pathname, m = (init?.method || "GET").toUpperCase();
  idas.push(`${m} ${p}`);
  if (noMeio) { noMeio(); noMeio = null; }
  const r = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
  if (crm === "rede") throw new TypeError("fetch failed");
  if (p === "/oauth/token") return crm === "chave" ? r(401, { error: "UnAuthorized!", error_description: "Invalid client credentials!" }) : r(200, { access_token: "empresa-2", refresh_token: "r2", expires_in: 86399, token_type: "Bearer", scope: "", companyId: CO });
  if (p === "/oauth/locationToken") {
    if (crm === "chave") return r(401, { statusCode: 401, message: "Invalid JWT" });
    if (crm === "inativa") return r(400, { statusCode: 400, message: "Location is not active", error: "Bad Request" });
    return r(201, { access_token: `conta-${++seq}`, expires_in: 86399 });
  }
  if (crm === "api") return r(502, { message: "Bad gateway" });
  if (crm === "so_historico" && /\/conversations\/[^/]+\/messages/.test(p)) return r(500, { message: "Internal error" });
  if (p.startsWith("/contacts/")) return contatoApagado ? r(400, { statusCode: 400, message: "Contact not found" }) : r(200, { contact: { id: C, firstName: "Maria", name: "Maria", phone: "+15125550123", tags: etiquetas } });
  if (m === "POST" && p === "/conversations/messages") {
    const b = JSON.parse(String(init?.body));
    enviadas.push(String(b.message));
    const id = `msg-${++seq}`;
    historico.push({ id, direction: "outbound", body: b.message, dateAdded: new Date().toISOString(), messageType: "TYPE_CUSTOM_SMS", source: "api" });
    return r(201, { messageId: id, conversationId: "conv-1" });
  }
  if (/\/conversations\/[^/]+\/messages/.test(p)) return r(200, { messages: { messages: historico } });
  if (p === "/conversations/search") return r(200, { conversations: [{ id: "conv-1" }] });
  if (p === "/opportunities/search") return r(200, { opportunities: [] });
  return r(200, {});
}

let aoModelo = 0, resposta: Linha = {};
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  if (url.host === "services.leadconnectorhq.com") return crmFalso(url, init);
  if (url.host === "api.anthropic.com") {
    aoModelo++;
    return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "tool_use", id: "tu", name: "agent_response", input: resposta }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const nh = req("next/headers");
  Object.defineProperty(nh, "cookies", { value: async () => ({ get: () => undefined, getAll: () => [], set() {} }), configurable: true, writable: true });
  const { NextRequest } = req("next/server");
  const { ehCrmForaDoAr, CrmForaDoArError } = await import("@/lib/ghl/crm-fora");
  const { criarConferenciaDoCrm, proximaTentativa, horaDoTurnoAtrasado, equipeRespondeuNaEspera } = await import("@/lib/queue/espera-crm");
  const { processMessageQueue } = await import("@/lib/queue/queue-processor");
  const { processScheduledFollowUps } = await import("@/lib/queue/follow-up-scheduler");
  const { POST: webhook } = await import("@/app/api/webhooks/inbound-message/route");
  const { invalidateTokenCache } = await import("@/lib/ghl/auth");
  const { invalidateCompanyTokenCache } = await import("@/lib/ghl/company-token-cache");

  const calado = async <T,>(f: () => Promise<T>): Promise<T> => {
    const { log: l, warn: w, error: e } = console;
    console.log = console.warn = console.error = () => {};
    try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; }
  };
  const hora = (iso: string) => { agoraFixo = RealDate.parse(iso); };
  const poeCrm = (e: Estado) => {
    crm = e;
    for (const l of [LOC, LOC2, LOC3]) invalidateTokenCache(CO, l);
    invalidateCompanyTokenCache(CO);
    Object.assign(db.ghl_company_tokens[0], { updated_at: new Date().toISOString() });
  };
  const REGRA = (tag: string) => ({ version: 2, match: "all", groups: [{ id: "g1", match: "any", rules: [{ id: "r1", type: "tag", tag }] }] });
  const agente = (id: string, loc: string, tag: string | null, extra: Linha = {}): Linha => ({
    id, type: id === RECRUTA ? "recruitment_agent" : "sales_agent", status: "active", location_id: loc, name: id, created_at: id === VENDAS ? "2026-01-01T00:00:00Z" : "2026-02-01T00:00:00Z",
    agent_configs: {
      agent_id: id, calendar_id: null, objective: "qualification_only", ai_model: "claude-sonnet-4-6", enabled_channels: ["SMS", "WhatsApp"], debounce_seconds: 15,
      personality: { name: "Bia", max_bubbles: 2 }, data_fields: [], follow_up_config: { enabled: false }, deactivation_rules: null, automations: [], handoff_messages: [],
      custom_instructions: "", conversation_examples: "", targeting_rules: tag ? REGRA(tag) : null, auto_pause_on_human_message: true, working_hours: null, ...extra,
    },
  });
  const cena = (agentes: Linha[] = [agente(VENDAS, LOC, "lead")]) => {
    db = {
      agents: agentes, agent_configs: agentes.map((a) => a.agent_configs as Linha), conversation_state: [], execution_log: [], message_queue: [], scheduled_followups: [],
      locations: [LOC, LOC2, LOC3].map((l) => ({ location_id: l, company_id: CO, location_name: l, timezone: "America/New_York", wallet_blocked_at: null })),
      ghl_company_tokens: [{ company_id: CO, access_token: "empresa-1", refresh_token: "r1", expires_in: 86399, updated_at: new Date().toISOString() }],
    };
    etiquetas = ["lead"]; historico = []; enviadas = []; idas = []; aoModelo = 0; contatoApagado = false;
    resposta = { message: ["Oi, Maria! Me conta, qual a sua idade?"], should_send_message: true, actions: [], internal_notes: "", collected_data: {}, conversation_status: "active" };
  };
  const chega = (texto: string, p: { agente?: string; contato?: string; conta?: string } = {}) => {
    const em = new Date().toISOString();
    db.message_queue.push({
      id: `mq-${++seq}`, agent_id: p.agente ?? VENDAS, location_id: p.conta ?? LOC, contact_id: p.contato ?? C, conversation_id: "conv-1", channel: "WhatsApp", message_body: texto,
      message_direction: "inbound", received_at: em, created_at: em, updated_at: em, process_after: em, status: "pending", retry_count: 0, audio_url: null, media_attachments: null, ghl_message_id: null,
    });
    historico.push({ id: `lead-${seq}`, direction: "inbound", body: texto, dateAdded: em, messageType: "TYPE_CUSTOM_SMS", source: "app" });
  };
  const roda = async (quando?: string) => { if (quando) hora(quando); return calado(() => processMessageQueue()); };
  const fila = (i = 0) => db.message_queue[i];
  const registros = (tipo: string) => db.execution_log.filter((l) => l.action_type === tipo);
  const daqui = (iso: unknown) => Math.round((RealDate.parse(String(iso)) - agoraFixo) / 1000);

  console.log("\n1) O que é queda e o que é problema de um pedido só");
  const casos: Array<[string, boolean]> = [
    ['Falha ao gerar location token: 401 - {"statusCode":401,"message":"Invalid JWT"}', true],
    ["Falha ao gerar location token: 503 - upstream", true],
    ['Falha ao gerar location token: 400 - {"message":"Location is not active"}', false],
    ["Falha ao gerar location token: 403 - forbidden", false],
    ["Token nao encontrado para companyId: X", true],
    ['GHL API 401 after token refresh: {"statusCode":401,"message":"Invalid JWT"}', true],
    ['GHL API 401 after token refresh: {"statusCode":401,"message":"This route is not yet supported by the IAM Service. Please update your IAM config."}', false],
    ['GHL API 401 after token refresh: {"message":"The token is not authorized for this scope."}', false],
    ["GHL API 429: Too many requests", true],
    ["GHL API 502: Bad gateway", true],
    ["GHL API 500: This route is not yet supported by the IAM Service", false],
    ['GHL API 400: {"message":"Contact not found"}', false],
    ["GHL API 422: property contactId should not exist", false],
    ["fetch failed", true],
    ["Cannot read properties of undefined (reading 'id')", false],
  ];
  for (const [texto, certo] of casos) t(`${certo ? "queda" : "não é"}: ${texto.slice(0, 92)}`, ehCrmForaDoAr(new Error(texto)) === certo);
  t("tempo esgotado do cliente (AbortError) é queda", ehCrmForaDoAr(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })));
  t("sem erro não é queda", !ehCrmForaDoAr(null) && !ehCrmForaDoAr(undefined));
  t("o próprio erro da fila é queda", ehCrmForaDoAr(new CrmForaDoArError("x")));

  console.log("\n2) Conferência do CRM: uma vez por conta");
  {
    const chamadas: string[] = [];
    const confere = (falha: (l: string, n: number) => string | null) => {
      chamadas.length = 0;
      return criarConferenciaDoCrm({ pausaMs: 0, empresaDaConta: async () => CO, chaveDaConta: async (_c, l) => { chamadas.push(l); const e = falha(l, chamadas.filter((x) => x === l).length); if (e) throw new Error(e); return "k"; } });
    };
    let f = confere(() => null);
    t("no ar: libera, e a 2ª pergunta da mesma conta não chama de novo", (await f("A")) === null && (await f("A")) === null && chamadas.length === 1, chamadas);
    f = confere(() => "Falha ao gerar location token: 401 - Invalid JWT");
    const tres = [await f("A"), await f("B"), await f("C")];
    t("chave recusada em duas contas vale para a terceira, sem chamar", tres.every((x) => x?.includes("401")) && chamadas.join() === "A,B", { tres, chamadas });
    f = confere((l) => (l === "A" ? "Falha ao gerar location token: 401 - Invalid JWT" : null));
    t("recusa em uma conta só não para as outras", (await f("A")) !== null && (await f("B")) === null && (await f("C")) === null, chamadas);
    f = confere((_l, n) => (n === 1 ? "fetch failed" : null));
    t("falha de rede isolada: tenta de novo e libera", (await f("A")) === null && chamadas.length === 2, chamadas);
    f = confere(() => "Falha ao gerar location token: 400 - Location is not active");
    t("conta inativa não é queda: o turno segue", (await f("A")) === null && chamadas.length === 1, chamadas);
    const semEmpresa = criarConferenciaDoCrm({ empresaDaConta: async () => null, chaveDaConta: async () => { throw new Error("não devia chamar"); } });
    t("conta sem cadastro não trava a fila", (await semEmpresa("A")) === null);
  }

  console.log("\n3) Quanto espera e a que horas volta");
  {
    const A = new RealDate("2026-12-19T12:00:00Z"), atras = (min: number) => new RealDate(A.getTime() - min * 60_000);
    const seg = (d: Date | null) => (d ? (d.getTime() - A.getTime()) / 1000 : null);
    t("1ª vez: 60 s", seg(proximaTentativa(null, A)) === 60);
    t("aos 9 min: 60 s; aos 11 min: 5 min", seg(proximaTentativa(atras(9), A)) === 60 && seg(proximaTentativa(atras(11), A)) === 300);
    t("aos 47 h ainda espera; aos 49 h desiste", seg(proximaTentativa(atras(47 * 60), A)) === 300 && proximaTentativa(atras(49 * 60), A) === null);
    const et = (h: string) => new RealDate(`2026-12-19T${h}:00-05:00`);
    const h = (d: Date | null) => d?.toISOString() ?? null;
    t("lead escreveu há 10 min, às 3 da manhã: sai agora", horaDoTurnoAtrasado({ ultimaDoLead: et("02:50"), fuso: "America/New_York", agora: et("03:00") }) === null);
    t("lead escreveu há 3 h e são 3 da manhã: 8h", h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:00"), fuso: "America/New_York", agora: et("03:00") })) === "2026-12-19T13:00:00.000Z");
    t("lead escreveu há 3 h e são 10h: sai agora", horaDoTurnoAtrasado({ ultimaDoLead: et("07:00"), fuso: "America/New_York", agora: et("10:00") }) === null);
    t("22h: manhã seguinte", h(horaDoTurnoAtrasado({ ultimaDoLead: et("18:00"), fuso: "America/New_York", agora: et("22:00") })) === "2026-12-20T13:00:00.000Z");
    const dias = Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { enabled: true, start: "09:30", end: "18:00" }]));
    const expediente = { enabled: true, mode: "only_during", timezone: "America/New_York", schedule: dias } as never;
    t("agente com expediente das 9h30: espera as 9h30", h(horaDoTurnoAtrasado({ ultimaDoLead: et("02:00"), expediente, agora: et("08:40") })) === "2026-12-19T14:30:00.000Z");
    t("agente com expediente, dentro dele: sai agora", horaDoTurnoAtrasado({ ultimaDoLead: et("02:00"), expediente, agora: et("10:00") }) === null);
  }

  console.log("\n4) Quem respondeu durante a queda");
  {
    const lead = new RealDate("2026-12-19T12:00:00Z"), ia = { textos: ["Oi! Me conta o seu estado, por favor?"], ids: ["ia-1"] };
    const m = (min: number, extra: Linha) => ({ id: `x${min}`, direction: "outbound", messageType: "TYPE_WHATSAPP", source: "app", body: "Oi Maria, aqui é a Carla da equipe", dateAdded: new RealDate(lead.getTime() + min * 60_000).toISOString(), ...extra }) as never;
    t("equipe digitou no aplicativo depois do lead: pessoa", equipeRespondeuNaEspera([m(20, {})], ia, lead)?.pessoa === true);
    t("ligação da equipe: pessoa", equipeRespondeuNaEspera([m(20, { messageType: "TYPE_CALL", body: "", userId: "u1" })], ia, lead)?.pessoa === true);
    t("saída por integração: cala, mas não prova que foi gente", equipeRespondeuNaEspera([m(20, { source: "api" })], ia, lead)?.pessoa === false);
    t("automação do CRM não conta", equipeRespondeuNaEspera([m(20, { source: "workflow" })], ia, lead) === null);
    t("mensagem da equipe ANTES da do lead não conta", equipeRespondeuNaEspera([m(-5, {})], ia, lead) === null);
    t("a própria IA não conta (por id e por texto)", equipeRespondeuNaEspera([m(20, { id: "ia-1" }), m(21, { body: ia.textos[0] })], ia, lead) === null);
  }

  console.log("\n5) A chave cai às 3h05 com um lead na fila, agente com regra de etiqueta (o caso de 19/12)");
  {
    hora("2026-12-19T03:05:00-05:00"); cena(); poeCrm("chave"); chega("Oi, quero saber do seguro");
    const r1 = await roda();
    t("🔴 o lead continua na fila, e não sai como atendido", fila().status === "pending" && registros("targeting_skip").length === 0 && r1.processed === 0 && r1.errors === 0 && r1.adiadas === 1, { fila: fila(), r1, log: db.execution_log.map((l) => l.action_type) });
    t("volta em 60 s, sem gastar as 3 repetições e sem chamar o modelo", daqui(fila().process_after) === 60 && fila().retry_count === 0 && aoModelo === 0, fila());
    await roda("2026-12-19T03:06:05-05:00"); await roda("2026-12-19T03:07:10-05:00");
    t("um registro por lead na queda, não um por tentativa", registros("crm_fora_adiado").length === 1 && String((registros("crm_fora_adiado")[0].action_payload as Linha).motivo).includes("401"), registros("crm_fora_adiado"));
    await roda("2026-12-19T03:17:00-05:00");
    t("depois de 10 min tenta de 5 em 5", daqui(fila().process_after) === 300, daqui(fila().process_after));
    hora("2026-12-19T03:25:00-05:00"); poeCrm("ok"); const r2 = await roda();
    t("🔴 o CRM voltou 20 min depois: a IA responde uma vez", r2.processed === 1 && enviadas.length === 1 && fila().status === "completed" && aoModelo === 1, { r2, enviadas, fila: fila(), log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
    await roda("2026-12-19T03:40:00-05:00");
    t("e não responde de novo", enviadas.length === 1);
  }

  console.log("\n6) A queda dura até as 5h: ninguém recebe mensagem de madrugada");
  {
    hora("2026-12-19T03:05:00-05:00"); cena(); poeCrm("chave"); chega("Oi"); await roda();
    hora("2026-12-19T05:00:00-05:00"); poeCrm("ok"); await roda();
    t("às 5h guarda para as 8h", fila().status === "pending" && fila().process_after === "2026-12-19T13:00:00.000Z" && enviadas.length === 0, fila());
    await roda("2026-12-19T06:30:00-05:00");
    t("às 6h30 nada sai", enviadas.length === 0 && aoModelo === 0);
    await roda("2026-12-19T08:00:05-05:00");
    t("às 8h responde", enviadas.length === 1 && fila().status === "completed", { enviadas, fila: fila(), log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
    hora("2026-12-19T03:05:00-05:00"); cena(); poeCrm("chave"); chega("Oi"); await roda();
    hora("2026-12-19T05:00:00-05:00"); poeCrm("ok"); await roda();
    hora("2026-12-19T05:10:00-05:00"); chega("Tem alguém aí?"); for (const l of db.message_queue) l.process_after = new Date().toISOString(); // o webhook puxa as pendentes do contato
    await roda();
    t("o lead escreveu de novo às 5h10, está acordado: responde já, um turno só", enviadas.length === 1 && db.message_queue.every((l) => l.status === "completed"), { enviadas, f: db.message_queue.map((l) => l.status) });
  }

  console.log("\n7) A regra do agente continua valendo quando o CRM volta");
  {
    hora("2026-12-19T10:00:00-05:00"); cena(); etiquetas = ["cliente"]; poeCrm("chave"); chega("Oi"); await roda();
    hora("2026-12-19T10:20:00-05:00"); poeCrm("ok"); await roda();
    t("contato sem a etiqueta: sai como fora do público, avaliado de verdade", registros("targeting_skip").length === 1 && enviadas.length === 0 && fila().status === "completed", db.execution_log.map((l) => l.action_type));
    cena([agente(VENDAS, LOC, "lead"), agente(RECRUTA, LOC, "vaga")]); etiquetas = ["vaga"]; poeCrm("chave"); hora("2026-12-19T10:30:00-05:00"); chega("Vi a vaga"); await roda();
    hora("2026-12-19T10:45:00-05:00"); poeCrm("ok"); await roda();
    t("o lead era do outro agente da conta: passa para ele", fila().agent_id === RECRUTA && fila().status === "pending" && registros("targeting_reroute").length === 1, fila());
    await roda("2026-12-19T10:45:10-05:00");
    t("e o outro agente responde", enviadas.length === 1 && fila().status === "completed", { enviadas, fila: fila(), log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
  }

  console.log("\n8) A equipe atendeu na mão durante a queda");
  for (const [nome, fonte, extra, pausa] of [
    ["pelo aplicativo, agente que pausa com humano", "app", {}, true],
    ["por integração (pode ser robô)", "api", {}, false],
    ["pelo aplicativo, agente que não pausa com humano", "app", { auto_pause_on_human_message: false }, false],
  ] as Array<[string, string, Linha, boolean]>) {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", extra)]); poeCrm("chave"); chega("Quanto custa?"); await roda();
    hora("2026-12-19T11:00:00-05:00");
    historico.push({ id: "eq-1", direction: "outbound", body: "Oi Maria, aqui é a Carla, já te passo o valor", dateAdded: new Date().toISOString(), messageType: "TYPE_WHATSAPP", source: fonte });
    hora("2026-12-19T12:00:00-05:00"); poeCrm("ok"); await roda();
    const reg = registros("ai_paused_skip")[0]?.action_payload as Linha | undefined;
    const pausada = !!db.conversation_state[0]?.ai_paused_at;
    t(`🔴 ${nome}: a IA não entra por cima`, enviadas.length === 0 && aoModelo === 0 && fila().status === "completed" && reg?.reason === "crm_fora_equipe_respondeu", { enviadas, aoModelo, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    t(`   ${pausa ? "e a conversa fica com a equipe" : "e a IA segue disponível para a próxima mensagem"}`, pausada === pausa && reg?.pausou === pausa, { pausada, reg });
  }

  console.log("\n9) A chave vale, mas o CRM não responde");
  {
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("api"); chega("Oi"); await roda();
    t("agente com regra: volta para a fila", fila().status === "pending" && registros("crm_fora_adiado").length === 1 && registros("targeting_skip").length === 0, db.execution_log.map((l) => l.action_type));
    cena([agente(VENDAS, LOC, null)]); poeCrm("api"); chega("Oi"); await roda();
    t("agente sem regra: não responde às cegas, volta para a fila", fila().status === "pending" && aoModelo === 0 && registros("crm_fora_adiado").length === 1, { aoModelo, log: db.execution_log.map((l) => l.action_type) });
    idas = []; await roda("2026-12-19T10:01:05-05:00");
    t("na 2ª tentativa pergunta só pelo contato antes de gastar qualquer coisa", idas.length > 0 && idas.every((x) => x === `GET /contacts/${C}` || x === "POST /oauth/locationToken") && aoModelo === 0, idas);
    poeCrm("ok"); await roda("2026-12-19T10:02:10-05:00");
    t("voltou: responde", enviadas.length === 1 && fila().status === "completed", { enviadas, fila: fila() });
    cena([agente(VENDAS, LOC, null)]); poeCrm("rede"); chega("Oi"); await roda("2026-12-19T10:10:00-05:00");
    t("sem rede até o CRM: volta para a fila", fila().status === "pending" && aoModelo === 0 && registros("crm_fora_adiado").length === 1, db.execution_log.map((l) => l.action_type));
    cena([agente(VENDAS, LOC, null)]); poeCrm("so_historico"); chega("Oi"); await roda("2026-12-19T10:20:00-05:00");
    t("só o histórico falhou: segue como sempre (reconstrói do banco)", enviadas.length === 1 && registros("crm_fora_adiado").length === 0, { enviadas, log: db.execution_log.map((l) => l.action_type) });
  }

  console.log("\n10) O que não é queda não segura ninguém na fila");
  {
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("inativa"); chega("Oi"); await roda();
    t("conta inativa no CRM: sai pelo caminho de antes", registros("crm_fora_adiado").length === 0 && fila().status !== "pending", { fila: fila(), log: db.execution_log.map((l) => l.action_type) });
    cena(); poeCrm("ok"); chega("Oi"); idas = []; const r = await roda();
    t("CRM no ar: responde na hora, com uma chave de conta só", r.processed === 1 && r.adiadas === 0 && enviadas.length === 1 && idas.filter((x) => x.includes("locationToken")).length === 1, { r, idas });
  }

  console.log("\n11) Três contas na mesma queda, e quem passa de 48 h");
  {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead"), agente("ag-2", LOC2, "lead"), agente("ag-3", LOC3, "lead")]); poeCrm("chave");
    chega("a", { contato: "C1" }); chega("b", { contato: "C2", conta: LOC2, agente: "ag-2" }); chega("c", { contato: "C3", conta: LOC3, agente: "ag-3" });
    idas = []; const r = await roda();
    t("as três voltam para a fila", r.adiadas === 3 && db.message_queue.every((l) => l.status === "pending") && registros("crm_fora_adiado").length === 3, db.message_queue.map((l) => l.status));
    t("a terceira conta nem pergunta ao CRM", idas.filter((x) => x === "POST /oauth/locationToken").length === 4, idas);
    cena(); hora("2026-12-19T10:00:00-05:00"); poeCrm("chave"); chega("Oi"); await roda(); await roda("2026-12-21T10:30:00-05:00");
    t("48 h depois sai da fila com registro, nunca em silêncio", fila().status === "failed" && registros("crm_fora_desistiu").length === 1, { fila: fila(), log: db.execution_log.map((l) => l.action_type) });
    hora("2026-12-18T20:00:00-05:00"); cena(); chega("Sexta à noite"); fila().process_after = "2026-12-21T14:00:00.000Z"; hora("2026-12-21T09:00:05-05:00"); poeCrm("chave"); await roda();
    t("quem esperava o expediente de segunda não é dispensado na primeira falha", fila().status === "pending" && daqui(fila().process_after) === 60, fila());
  }

  console.log("\n12) Webhook: lead que já tinha escrito antes não some durante a queda");
  {
    const manda = async (contato: string, canal = "WhatsApp") => {
      const corpo = { type: "InboundMessage", direction: "inbound", messageType: canal === "WhatsApp" ? "WhatsApp" : "IG", locationId: LOC, contactId: contato, conversationId: "conv-1", body: "Oi, ainda está aí?", messageId: `ghl-${++seq}`, dateAdded: new Date().toISOString() };
      const r = await calado(() => webhook(new NextRequest("http://app/api/webhooks/inbound-message", { method: "POST", body: JSON.stringify(corpo), headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4" } })));
      return (await (r as Response).json()) as Linha;
    };
    const antigo = (contato: string) => db.message_queue.push({ id: `old-${++seq}`, agent_id: VENDAS, location_id: LOC, contact_id: contato, message_direction: "inbound", status: "completed", received_at: "2026-12-10T12:00:00Z", created_at: "2026-12-10T12:00:00Z", message_body: "Oi" });
    const nova = (contato: string) => db.message_queue.find((l) => l.contact_id === contato && l.status === "pending");
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); antigo("W1"); let r = await manda("W1");
    t("🔴 CRM fora: entra na fila em vez de ser descartado", !r.skipped && nova("W1")?.agent_id === VENDAS && daqui(nova("W1")?.process_after) === 120, { r, nova: nova("W1") });
    cena(); poeCrm("ok"); etiquetas = ["cliente"]; antigo("W2"); r = await manda("W2");
    t("CRM no ar e fora da regra: descarta como antes", r.skipped === "no_agent_matched_targeting" && !nova("W2"), r);
    cena(); poeCrm("ok"); antigo("W3"); r = await manda("W3");
    t("CRM no ar e dentro da regra: fila normal, sem a espera extra", !r.skipped && daqui(nova("W3")?.process_after) === 15, { r, nova: nova("W3") });
    cena([agente(VENDAS, LOC, "lead"), agente(RECRUTA, LOC, "vaga", { enabled_channels: ["Instagram"] })]); poeCrm("chave"); antigo("W4"); r = await manda("W4", "IG");
    t("CRM fora: entra pelo agente que atende aquele canal", !r.skipped && nova("W4")?.agent_id === RECRUTA, { r, nova: nova("W4") });
  }

  console.log("\n13) Follow-up agendado durante a queda");
  {
    const toque = () => {
      db.conversation_state.push({ agent_id: VENDAS, contact_id: C, location_id: LOC, conversation_id: "conv-1", status: "active", collected_data: {}, ai_paused_at: null });
      db.scheduled_followups.push({ id: "fu-1", agent_id: VENDAS, location_id: LOC, contact_id: C, conversation_id: "conv-1", attempt_number: 1, scheduled_at: new Date().toISOString(), created_at: new Date(agoraFixo - 3_600_000).toISOString(), updated_at: new Date().toISOString(), custom_message: "Oi, ficou alguma dúvida?", status: "pending" });
    };
    const fu = () => db.scheduled_followups[0];
    const anda = async () => calado(() => processScheduledFollowUps());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("chave"); await anda();
    t("🔴 o toque volta para a fila em 15 min, e não como falha", fu().status === "pending" && daqui(fu().scheduled_at) === 900, fu());
    hora("2026-12-19T20:50:00-05:00"); cena(); toque(); poeCrm("chave"); await anda();
    t("perto das 21h: só na manhã seguinte", fu().status === "pending" && fu().scheduled_at === "2026-12-20T13:00:00.000Z", fu());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("chave"); noMeio = () => { fu().status = "cancelled"; }; await anda();
    t("o lead respondeu enquanto o toque esperava o CRM: continua cancelado", fu().status === "cancelled", fu());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("ok"); contatoApagado = true; await anda();
    t("contato apagado do CRM: cancela como antes", fu().status === "cancelled", fu());
    cena(); toque(); Object.assign(fu(), { created_at: "2026-11-10T12:00:00Z" }); poeCrm("chave"); await anda();
    t("sequência com mais de 30 dias não fica voltando para sempre", fu().status === "failed", fu());
  }

  console.log("\n14) Identificadores da GHL com quebra de linha");
  t("os três chegam limpos ao código", process.env.GHL_CLIENT_ID === "cliente-1" && process.env.GHL_MARKETPLACE_APP_ID === "app-1" && process.env.GHL_BILLING_METER_ID === "meter-1");
  t("flag liga/desliga não é tocada", process.env.BULK_SEQUENCES_ENABLED === "1\n");

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
