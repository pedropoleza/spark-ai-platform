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
type Estado = "ok" | "lento" | "chave" | "api" | "rede" | "inativa" | "so_historico" | "travado" | "contato_travado" | "historico_travado" | "agenda_travada" | "memoria_travada" | "tudo_travado";
/** O CRM aceita o pedido e nunca responde, mesmo com a chave valendo. */
const TRAVA: Partial<Record<Estado, RegExp>> = { contato_travado: /^\/contacts\//, historico_travado: /\/messages$/, agenda_travada: /\/free-slots$/, memoria_travada: /\/(appointments|notes)$/, tudo_travado: /^\/(contacts|conversations|opportunities|calendars)\// };
let crm: Estado = "ok", etiquetas: string[] = [], historico: Linha[] = [], enviadas: string[] = [], idas: string[] = [], contatoApagado = false;
/** Só o PRÓXIMO pedido desta rota não volta; os seguintes respondem na hora. */
let prendeUm: RegExp | null = null;
/** O pedido preso de um turno que já acabou morre com ele: tentando de novo, apareceria na cena seguinte. */
let turnoAtual = 0;
/** Com um pedido desta rota ainda no ar, o seguinte é recusado na hora com este status. */
let recusaSegundo: number | "rede" | null = null;
const noAr = new Map<string, number>();
let negocios: Linha[] = [], horarios: Linha = {}, aoModeloTexto = "", transcritos = 0;
/** Algo que acontece no banco enquanto o pedido ao CRM está no ar. */
let noMeio: (() => void) | null = null;
/** O mesmo, só que durante o envio da mensagem da IA. */
let noEnvio: (() => void) | null = null;
function crmFalso(url: URL, init?: RequestInit): Response | Promise<Response> {
  const p = url.pathname, m = (init?.method || "GET").toUpperCase();
  if (noMeio) { noMeio(); noMeio = null; }
  const r = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
  if (crm === "rede") throw new TypeError("fetch failed");
  if (p === "/oauth/token") return crm === "chave" ? r(401, { error: "UnAuthorized!", error_description: "Invalid client credentials!" }) : r(200, { access_token: "empresa-2", refresh_token: "r2", expires_in: 86399, token_type: "Bearer", scope: "", companyId: CO });
  if (p === "/oauth/locationToken") {
    if (crm === "travado") {
      if (!init?.signal) throw new Error("pedido sem limite de tempo: penduraria a função");
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    if (crm === "chave") return r(401, { statusCode: 401, message: "Invalid JWT" });
    if (crm === "inativa") return r(400, { statusCode: 400, message: "Location is not active", error: "Bad Request" });
    return r(201, { access_token: `conta-${++seq}`, expires_in: 86399 });
  }
  if (crm === "api") return r(502, { message: "Bad gateway" });
  if (m === "GET" && (prendeUm?.test(p) ? !(prendeUm = null) : TRAVA[crm]?.test(p))) {
    const doTurno = turnoAtual;
    return new Promise<Response>((_, recusa) => init?.signal?.addEventListener("abort", () => { if (doTurno === turnoAtual) recusa(new DOMException("This operation was aborted", "AbortError")); }));
  }
  if (crm === "so_historico" && /\/conversations\/[^/]+\/messages/.test(p)) return r(500, { message: "Internal error" });
  if (p.startsWith("/contacts/")) return contatoApagado ? r(400, { statusCode: 400, message: "Contact not found" }) : r(200, { contact: { id: C, firstName: "Maria", name: "Maria", phone: "+15125550123", tags: etiquetas } });
  if (m === "POST" && p === "/conversations/messages") {
    const b = JSON.parse(String(init?.body));
    if (noEnvio) { noEnvio(); noEnvio = null; }
    enviadas.push(String(b.message));
    const id = `msg-${++seq}`;
    historico.push({ id, direction: "outbound", body: b.message, dateAdded: new Date().toISOString(), messageType: "TYPE_CUSTOM_SMS", source: "api" });
    return r(201, { messageId: id, conversationId: "conv-1" });
  }
  if (/\/conversations\/[^/]+\/messages/.test(p)) return r(200, { messages: { messages: historico } });
  if (p === "/conversations/search") return r(200, { conversations: [{ id: "conv-1" }] });
  if (p === "/opportunities/search") return r(200, { opportunities: negocios });
  if (p.endsWith("/free-slots")) return r(200, horarios);
  return r(200, {});
}

let aoModelo = 0, resposta: Linha = {}, modeloFora = false;
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  if (url.host === "services.leadconnectorhq.com") {
    const ida = `${(init?.method || "GET").toUpperCase()} ${url.pathname}`;
    idas.push(ida);
    if (recusaSegundo && noAr.get(ida)) {
      if (recusaSegundo === "rede") throw new TypeError("fetch failed");
      return new Response("{}", { status: recusaSegundo });
    }
    noAr.set(ida, (noAr.get(ida) ?? 0) + 1);
    try {
      if (crm === "lento" && !url.pathname.startsWith("/oauth/")) await new Promise((segue) => setTimeout(segue, 6_000));
      return await crmFalso(url, init);
    } finally { noAr.set(ida, Math.max(0, (noAr.get(ida) ?? 0) - 1)); }
  }
  if (url.host === "storage.googleapis.com") return new Response(new Uint8Array(4000), { status: 200, headers: { "content-type": "audio/ogg" } });
  if (url.pathname.endsWith("/audio/transcriptions")) {
    transcritos++;
    return new Response(JSON.stringify({ text: "tenho quarenta anos e moro na Flórida", duration: 12 }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.host === "api.anthropic.com") {
    aoModelo++;
    aoModeloTexto = String(init?.body);
    if (modeloFora) return new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), { status: 529, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "tool_use", id: "tu", name: "agent_response", input: resposta }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const nh = req("next/headers");
  Object.defineProperty(nh, "cookies", { value: async () => ({ get: () => undefined, getAll: () => [], set() {} }), configurable: true, writable: true });
  const { NextRequest } = req("next/server");
  const { ehCrmForaDoAr, CrmForaDoArError } = await import("@/lib/ghl/crm-fora");
  const { criarConferenciaDoCrm, proximaTentativa, horaDoTurnoAtrasado, equipeRespondeuNaEspera, espalhar } = await import("@/lib/queue/espera-crm");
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
    etiquetas = ["lead"]; historico = []; enviadas = []; idas = []; aoModelo = 0; contatoApagado = false; modeloFora = false;
    prendeUm = null; recusaSegundo = null; noAr.clear(); negocios = []; horarios = {}; transcritos = 0;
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
  /**
   * Para o CRM travado: o relógio anda junto com as esperas de 4 s ou mais, cem vezes mais rápido. Devolve
   * quantos segundos o código ficou preso (a função morre aos 60 s e leva a mensagem junto).
   */
  const preso = async (f: () => Promise<unknown>): Promise<number> => {
    const antes = globalThis.setTimeout, inicio = agoraFixo;
    let rodando = true; // o pedido abandonado continua no ar: ele não mexe no relógio da cena seguinte
    globalThis.setTimeout = ((g: () => void, ms = 0) => {
      const vence = agoraFixo + ms;
      return ms < 4_000 ? espera(g, 0) : espera(() => { if (rodando) agoraFixo = Math.max(agoraFixo, vence); g(); }, ms / 100);
    }) as typeof setTimeout;
    try { await f(); } finally { rodando = false; turnoAtual++; globalThis.setTimeout = antes; }
    return Math.round((agoraFixo - inicio) / 1000);
  };
  const roda = async (quando?: string) => { if (quando) hora(quando); return calado(() => processMessageQueue()); };
  /** Saída da conta no histórico do CRM (equipe, auto-resposta, workflow). */
  const sai = (quando: string, body: string, extra: Linha = {}) => historico.push({ id: `sai-${++seq}`, direction: "outbound", body, dateAdded: new RealDate(quando).toISOString(), messageType: "TYPE_WHATSAPP", source: "app", ...extra });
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
      return criarConferenciaDoCrm({ pausaMs: 0, empresaDaConta: async () => CO, chaveDaConta: async (_c, l) => { chamadas.push(l); const e = falha(l, chamadas.filter((x) => x === l).length); if (e) throw e.startsWith("timeout") ? new DOMException("The operation was aborted due to timeout", "TimeoutError") : new Error(e); return "k"; } });
    };
    let f = confere(() => null);
    t("no ar: libera, e a 2ª pergunta da mesma conta não chama de novo", (await f("A")) === null && (await f("A")) === null && chamadas.length === 1, chamadas);
    f = confere(() => "Falha ao gerar location token: 401 - Invalid JWT");
    const tres = [await f("A"), await f("B"), await f("C")];
    t("chave recusada: pergunta uma vez por conta, sem insistir", tres.every((x) => x?.includes("401")) && chamadas.join() === "A,B,C", { tres, chamadas });
    f = confere((l) => (l === "C" ? null : "Falha ao gerar location token: 401 - Invalid JWT"));
    t("🔴 duas contas recusadas não condenam a terceira", (await f("A")) !== null && (await f("B")) !== null && (await f("C")) === null, chamadas);
    f = confere(() => "timeout");
    t("CRM travado: uma tentativa só, para não gastar o tempo do lote", (await f("A")) !== null && chamadas.length === 1, chamadas);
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
    const com = (start: string, end: string, mode = "only_during") => ({ enabled: true, mode, timezone: "America/New_York", schedule: Object.fromEntries(Object.keys(dias).map((d) => [d, { enabled: true, start, end }])) }) as never;
    t("🔴 agente de plantão 24 h também não escreve às 3 da manhã com horas de atraso", h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:00"), expediente: com("00:00", "23:59"), fuso: "America/New_York", agora: et("03:00") })) === "2026-12-19T13:00:00.000Z");
    t("   mas responde na hora quem acabou de escrever", horaDoTurnoAtrasado({ ultimaDoLead: et("02:50"), expediente: com("00:00", "23:59"), fuso: "America/New_York", agora: et("03:00") }) === null);
    t("🔴 lead na Califórnia: 8h no relógio dele, e não às 5h", h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:10"), fuso: "America/Los_Angeles", agora: et("08:10") })) === "2026-12-19T16:00:00.000Z");
    t("   e com expediente vale o mais tarde dos dois", h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:10"), expediente, fuso: "America/Los_Angeles", agora: et("08:10") })) === "2026-12-19T16:00:00.000Z");
    t("expediente só de madrugada nunca cruza com a janela: vale o expediente", h(horaDoTurnoAtrasado({ ultimaDoLead: et("02:00"), expediente: com("22:00", "23:30"), fuso: "America/New_York", agora: et("14:00") })) === "2026-12-20T03:00:00.000Z");
    t("modo que só atende fora do expediente: não fica voltando para a fila sem fim", horaDoTurnoAtrasado({ ultimaDoLead: et("07:00"), expediente: com("09:00", "18:00", "only_outside"), fuso: "America/New_York", agora: et("10:30") }) === null);
    const semDias = { enabled: true, mode: "only_during", timezone: "America/New_York", schedule: Object.fromEntries(Object.keys(dias).map((d) => [d, { enabled: false, start: "09:00", end: "18:00" }])) } as never;
    t("expediente ligado sem nenhum dia marcado: vale só a janela, e o lead não some", horaDoTurnoAtrasado({ ultimaDoLead: et("07:00"), expediente: semDias, fuso: "America/New_York", agora: et("10:30") }) === null && h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:00"), expediente: semDias, fuso: "America/New_York", agora: et("03:00") })) === "2026-12-19T13:00:00.000Z");
    t("cada contato sai num minuto próprio dos 15 primeiros", h(horaDoTurnoAtrasado({ ultimaDoLead: et("00:00"), fuso: "America/New_York", folgaMs: 420_000, agora: et("03:00") })) === "2026-12-19T13:07:00.000Z");
    const folgas = Array.from({ length: 200 }, (_, i) => espalhar(`contato-${i * 7919}`));
    t("o atraso próprio cabe em 15 min, espalha e é sempre o mesmo", folgas.every((x) => x >= 0 && x < 900_000) && new Set(folgas).size > 120 && espalhar("abc") === espalhar("abc"), { distintos: new Set(folgas).size });
  }

  console.log("\n4) Quem respondeu durante a queda");
  {
    const lead = new RealDate("2026-12-19T12:00:00Z"), ia = { textos: ["Oi! Me conta o seu estado, por favor?"], ids: ["ia-1"] };
    const em = (seg: number) => new RealDate(lead.getTime() + seg * 1000).toISOString();
    const m = (min: number, extra: Linha) => ({ id: `x${min}`, direction: "outbound", messageType: "TYPE_WHATSAPP", source: "app", body: "Oi Maria, aqui é a Carla da equipe", dateAdded: em(min * 60), ...extra }) as never;
    const entrou = (seg: number) => ({ id: `l${seg}`, direction: "inbound", messageType: "TYPE_WHATSAPP", body: "Oi", dateAdded: em(seg) }) as never;
    const ve = (ms: unknown[], extra: Linha = {}) => equipeRespondeuNaEspera(ms as never[], ia, { primeiraDoLead: lead, agora: new RealDate(lead.getTime() + 3 * 3_600_000), ...extra });
    t("equipe digitou no aplicativo depois do lead", ve([entrou(0), m(20, {})]) === em(1200));
    t("ligação da equipe", ve([entrou(0), m(20, { messageType: "TYPE_CALL", body: "", userId: "u1" })]) !== null);
    t("equipe pelo celular, espelhada como integração", ve([entrou(0), m(20, { source: "api" })]) !== null);
    t("🔴 a equipe respondeu e o lead falou por último com ela: a conversa é da equipe", ve([entrou(0), m(60, {}), entrou(65 * 60)]) !== null);
    t("🔴 auto-resposta do WhatsApp 2 s depois do lead não é a equipe", ve([entrou(0), m(2 / 60, { body: "Olá! Já te respondemos." })]) === null);
    const robo = { body: "Olá! Já te respondemos." };
    t("   nem quando se repete a cada mensagem do lead", ve([entrou(0), m(2 / 60, robo), entrou(1500), m(1502 / 60, robo)]) === null);
    t("   nem esconde a pessoa que respondeu antes dela", ve([entrou(0), m(2 / 60, robo), m(20, {}), entrou(1500), m(1502 / 60, robo)]) === em(1200));
    t("🔴 a equipe responde em 9 s um \"alguém aí?\": é gente, não auto-resposta", ve([entrou(0), entrou(3600), m(3609 / 60, {})]) === em(3609));
    t("   o lead manda duas seguidas e o robô responde às duas: continua robô", ve([entrou(0), entrou(6), m(8 / 60, robo)]) === null);
    t("🔴 religaram a IA na mão depois da equipe: a IA atende", ve([entrou(0), m(20, {})], { religadaEmMs: lead.getTime() + 30 * 60_000 }) === null);
    t("   religada ANTES da resposta da equipe não vale", ve([entrou(0), m(20, {})], { religadaEmMs: lead.getTime() + 10 * 60_000 }) !== null);
    t("tropeço de poucos minutos: vale a regra de todo dia", ve([entrou(0), m(3, {})], { agora: new RealDate(lead.getTime() + 5 * 60_000) }) === null);
    t("automação do CRM não conta", ve([entrou(0), m(20, { source: "workflow" })]) === null);
    t("mensagem da equipe ANTES da do lead não conta", ve([m(-5, {}), entrou(0)]) === null);
    t("a própria IA não conta (por id e por texto)", ve([entrou(0), m(20, { id: "ia-1" }), m(21, { body: ia.textos[0] })]) === null);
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
    const folga = espalhar(C), sai8h = new RealDate(RealDate.parse("2026-12-19T13:00:00.000Z") + folga).toISOString();
    t("às 5h guarda para as 8h (no minuto próprio do contato)", fila().status === "pending" && fila().process_after === sai8h && enviadas.length === 0 && registros("crm_fora_guardado").length === 1, fila());
    await roda("2026-12-19T06:30:00-05:00");
    t("às 6h30 nada sai", enviadas.length === 0 && aoModelo === 0);
    await roda("2026-12-19T08:15:05-05:00");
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
  for (const [nome, fonte, extra] of [
    ["pelo aplicativo", "app", {}],
    ["pelo celular, espelhada como integração", "api", {}],
    ["pelo aplicativo, agente que não pausa com humano", "app", { auto_pause_on_human_message: false }],
  ] as Array<[string, string, Linha]>) {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", extra)]); poeCrm("chave"); chega("Quanto custa?"); await roda();
    sai("2026-12-19T11:00:00-05:00", "Oi Maria, aqui é a Carla, já te passo o valor", { source: fonte });
    hora("2026-12-19T12:00:00-05:00"); poeCrm("ok"); await roda();
    const reg = registros("ai_paused_skip")[0]?.action_payload as Linha | undefined;
    t(`🔴 ${nome}: a IA não entra por cima`, enviadas.length === 0 && aoModelo === 0 && fila().status === "completed" && reg?.reason === "crm_fora_equipe_respondeu", { enviadas, aoModelo, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    t("   e não pausa a conversa por conta própria", !db.conversation_state[0]?.ai_paused_at, db.conversation_state);
  }
  {
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Quanto custa?"); await roda();
    sai("2026-12-19T11:00:00-05:00", "Oi Maria, aqui é a Carla. Fica 89 por mês, quer que eu emita?");
    hora("2026-12-19T11:05:00-05:00"); chega("Quero sim Carla, pode emitir"); for (const l of db.message_queue) if (l.status === "pending") l.process_after = new Date().toISOString();
    await roda(); poeCrm("ok"); await roda("2026-12-19T12:00:00-05:00"); await roda("2026-12-19T12:06:00-05:00");
    t("🔴 o lead respondeu à equipe durante a queda: a IA não se mete", enviadas.length === 0 && db.message_queue.every((l) => l.status === "completed"), { enviadas, f: db.message_queue.map((l) => l.status) });

    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Quero uma cotação"); await roda();
    hora("2026-12-19T11:00:00-05:00"); chega("Oi, alguém aí?"); sai("2026-12-19T11:00:09-05:00", "Oi Maria, aqui é a Carla, já te passo", { source: "api" });
    poeCrm("ok"); await roda("2026-12-19T13:00:00-05:00");
    t("🔴 a equipe respondeu em 9 s pelo celular: a IA não entra por cima", enviadas.length === 0 && db.message_queue.every((l) => l.status === "completed"), { enviadas, log: db.execution_log.map((l) => l.action_type) });

    for (const falha of ["historico_travado", "so_historico"] as Estado[]) {
      hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Quanto custa?"); await roda();
      sai("2026-12-19T11:00:00-05:00", "Oi Maria, aqui é a Carla, fica 89 por mês");
      poeCrm(falha); hora("2026-12-19T13:00:00-05:00"); await preso(() => roda());
      const esperou = fila().status === "pending" && daqui(fila().process_after) === 60 && aoModelo === 0;
      poeCrm("ok"); await roda("2026-12-19T13:02:00-05:00");
      t(`🔴 o CRM volta sem o histórico (${falha}): espera por ele, vê que a equipe atendeu e cala`, esperou && enviadas.length === 0 && fila().status === "completed", { esperou, enviadas, f: fila(), log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    }
    for (const [nome, antes, linhas] of [
      ["a queda começou pelo histórico e virou queda inteira", [["10:00:17", "historico_travado"], ["10:02:00", "chave"], ["10:04:00", "chave"]], "historico,tudo,historico"],
      ["o CRM voltou pela metade às 10h02 e caiu de novo", [["10:00:17", "chave"], ["10:02:00", "so_historico"], ["10:04:00", "chave"], ["10:06:00", "chave"]], "tudo,historico,tudo,historico"],
      ["o mesmo, com o histórico travado", [["10:00:17", "chave"], ["10:02:00", "historico_travado"], ["10:04:00", "tudo_travado"]], "tudo,historico,tudo,historico"],
    ] as Array<[string, Array<[string, Estado]>, string]>) {
      hora("2026-12-19T10:00:00-05:00"); cena(); chega("Quanto custa?");
      for (const [h, estado] of antes) { poeCrm(estado); hora(`2026-12-19T${h}-05:00`); await preso(() => roda()); }
      sai("2026-12-19T11:20:00-05:00", "Oi Maria, aqui é a Carla, fica 89 por mês");
      poeCrm("so_historico"); hora("2026-12-19T13:00:00-05:00"); await preso(() => roda());
      const esperou = fila().status === "pending" && daqui(fila().process_after) === 60 && aoModelo === 0;
      const reg = registros("crm_fora_adiado").map((l) => ((l.action_payload as Linha).so_historico ? "historico" : "tudo")).join();
      poeCrm("ok"); await roda("2026-12-19T13:01:30-05:00");
      t(`🔴 ${nome}: na volta espera o histórico de novo, e não fala por cima da equipe`, esperou && enviadas.length === 0 && fila().status === "completed", { esperou, enviadas, f: fila(), log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
      t("   um registro a cada mudança do que está fora", reg === linhas, reg);
    }

    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("api"); chega("Oi, quero uma cotação"); sai("2026-12-19T10:00:02-05:00", "Olá! Recebemos sua mensagem."); await roda("2026-12-19T10:00:17-05:00");
    poeCrm("ok"); await roda("2026-12-19T10:01:20-05:00");
    t("🔴 auto-resposta da conta + um minuto de CRM fora: a IA responde e a conversa não é pausada", enviadas.length === 1 && !db.conversation_state[0]?.ai_paused_at, { enviadas, cs: db.conversation_state });
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Oi, quero uma cotação"); sai("2026-12-19T10:00:02-05:00", "Olá! Recebemos sua mensagem."); await roda("2026-12-19T10:00:17-05:00");
    poeCrm("ok"); await roda("2026-12-19T13:00:00-05:00");
    t("   e depois de 3 horas fora também", enviadas.length === 1 && !db.conversation_state[0]?.ai_paused_at, { enviadas, log: db.execution_log.map((l) => l.action_type) });

    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Quanto custa?"); await roda();
    sai("2026-12-19T11:00:00-05:00", "Oi Maria, já te respondo por aqui", { userId: "u1" });
    db.conversation_state.push({ agent_id: VENDAS, contact_id: C, location_id: LOC, conversation_id: "conv-1", status: "active", collected_data: {}, ai_paused_at: null, ai_resumed_at: new RealDate("2026-12-19T11:30:00-05:00").toISOString() });
    poeCrm("ok"); await roda("2026-12-19T12:00:00-05:00");
    t("🔴 a equipe respondeu e religou a IA: a IA atende", enviadas.length === 1 && !db.conversation_state[0].ai_paused_at, { enviadas, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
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

  {
    hora("2026-12-19T03:00:00-05:00"); cena(); poeCrm("travado"); chega("Oi"); idas = []; const r = await roda();
    t("🔴 CRM travado (não responde nem recusa): volta para a fila, com registro", r.adiadas === 1 && fila().status === "pending" && registros("crm_fora_adiado").length === 1 && idas.length === 1, { r, idas, reg: registros("crm_fora_adiado") });
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Oi"); await roda();
    poeCrm("contato_travado"); hora("2026-12-19T10:01:05-05:00"); let s = await preso(() => roda());
    t("a chave vale e o resto travou: a conferência desiste em 10 s e o lead espera", s === 10 && fila().status === "pending" && aoModelo === 0 && daqui(fila().process_after) === 60, { s, f: fila(), aoModelo });
    for (const [nome, tag, estado] of [["agente com regra", "lead", "tudo_travado"], ["agente sem regra", null, "tudo_travado"], ["só o contato travou", null, "contato_travado"], ["só o histórico travou", "lead", "historico_travado"]] as Array<[string, string | null, Estado]>) {
      hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, tag)]); poeCrm(estado); chega("Oi");
      s = await preso(() => roda());
      t(`🔴 travou no primeiro turno, ${nome}: solta o lote em 10 s e o lead volta em 1 min`, s === 10 && aoModelo === 0 && fila().status === "pending" && daqui(fila().process_after) === 60 && registros("crm_fora_adiado").length === 1, { s, aoModelo, f: fila(), log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    }
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", { calendar_id: "cal-1", objective: "qualification_and_booking" })]); poeCrm("agenda_travada"); chega("Oi");
    s = await preso(() => roda());
    t("só a agenda travou: conversa segue sem os horários, como já era quando ela falhava", s === 10 && enviadas.length === 1 && fila().status === "completed" && registros("crm_fora_adiado").length === 0, { s, enviadas, log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
  }

  {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", { lead_history_config: { enabled: true, messages_count: 20, include_notes: true, include_tags: true, include_opportunities: true } })]); poeCrm("memoria_travada"); chega("Oi");
    const s = await preso(() => roda());
    t("🔴 as notas e a lista de reuniões travaram: responde sem elas, antes de a função morrer", s === 20 && enviadas.length === 1 && fila().status === "completed", { s, enviadas, log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
  }

  console.log("\n10) Um pedido só não volta, e o CRM funciona");
  {
    const FORA = { version: 2, match: "all", groups: [{ id: "g1", match: "any", rules: [{ id: "r1", type: "tag", tag: "lead" }] }, { id: "g2", match: "all", rules: [{ id: "x1", type: "tag", tag: "cliente", negate: true }] }] };
    const emConversa = () => db.conversation_state.push({ agent_id: VENDAS, location_id: LOC, contact_id: C, conversation_id: "conv-1", status: "active", message_count: 4, collected_data: {}, ai_paused_at: null, last_ai_response_at: "2026-12-15T15:00:00Z" });
    const calam: Array<[string, Linha, RegExp, string, () => void]> = [
      ["cliente com etiqueta de exclusão", { activation_mode: "trigger_once", targeting_rules: FORA }, /^\/contacts\//, "targeting_skip", () => { etiquetas = ["lead", "cliente"]; emConversa(); }],
      ["negócio já fechado no funil", {}, /^\/opportunities\/search/, "opp_closed_skip", () => { negocios = [{ id: "n1", status: "won", pipelineId: "p", pipelineStageId: "s" }]; emConversa(); }],
      ["entrada que é da automação", { entry_by_automation: true, entry_by_automation_tag: "lead" }, /^\/contacts\//, "entry_suppressed", () => {}],
    ];
    for (const [nome, extra, rota, motivo, prepara] of calam) {
      hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, null, extra)]); poeCrm("ok"); prepara(); chega("Oi, tudo bem?"); prendeUm = rota;
      const s = await preso(() => roda());
      t(`🔴 ${nome}: a IA continua calada, 4 s depois`, s === 4 && prendeUm === null && enviadas.length === 0 && fila().status === "completed" && registros(motivo).length === 1, { s, enviadas, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    }
    for (const recusa of [429, 502, 401, "rede"] as const) {
      const [, extra, , motivo, prepara] = calam[0];
      hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, null, extra)]); poeCrm("lento"); prepara(); chega("Meu boleto veio errado, podem ver?"); recusaSegundo = recusa;
      const s = await preso(() => roda());
      t(`🔴 o 1º pedido responde em 6 s e o 2º é recusado na hora (${recusa}): vale o 1º, e o cliente excluído não recebe mensagem`, s === 6 && enviadas.length === 0 && registros(motivo).length === 1 && fila().status === "completed", { s, enviadas, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });
    }
    const COM_AGENDA = { calendar_id: "cal-1", objective: "qualification_and_booking" };
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", COM_AGENDA)]); poeCrm("ok"); chega("Que horas vocês têm segunda?");
    horarios = { "2026-12-21": { slots: ["2026-12-21T14:00:00-05:00"] } }; prendeUm = /\/free-slots$/;
    let s = await preso(() => roda());
    t("🔴 a agenda: os horários chegam à IA mesmo assim", s === 4 && enviadas.length === 1 && aoModeloTexto.includes("Monday, December 21: 2:00 PM"), { s, enviadas });

    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, null, COM_AGENDA)]); poeCrm("lento"); chega("Oi");
    s = await preso(() => roda());
    t("🔴 CRM lento, 6 s em cada leitura: responde, e não vira queda", enviadas.length === 1 && fila().status === "completed" && registros("crm_fora_adiado").length === 0, { s, enviadas, log: db.execution_log.map((l) => [l.action_type, l.action_payload]) });

    const { GHLClient, COM_O_LEAD_ESPERANDO } = await import("@/lib/ghl/client");
    const conta = async (estado: Estado, f: (c: InstanceType<typeof GHLClient>) => Promise<unknown>, uma = false) => {
      cena(); poeCrm(estado); if (uma) prendeUm = /SO-ESTE/;
      const c = new GHLClient(CO, LOC, COM_O_LEAD_ESPERANDO);
      let deu = true; const seg = await preso(async () => { await calado(() => f(c)).catch(() => { deu = false; }); });
      return { deu, seg, n: idas.filter((x) => /SO-ESTE|^POST \/conversations/.test(x)).length };
    };
    const ler = (c: InstanceType<typeof GHLClient>) => c.get("/contacts/SO-ESTE");
    t("no dia a dia é um pedido só", JSON.stringify(await conta("ok", ler)) === '{"deu":true,"seg":0,"n":1}');
    t("o primeiro não volta: o segundo, 4 s depois, resolve", JSON.stringify(await conta("ok", ler, true)) === '{"deu":true,"seg":4,"n":2}');
    t("lento (6 s): vale o primeiro, sem esperar o segundo", JSON.stringify(await conta("lento", ler)) === '{"deu":true,"seg":6,"n":2}');
    t("falhou na hora: não espera o segundo", JSON.stringify(await conta("api", ler)) === '{"deu":false,"seg":0,"n":3}');
    t("os dois recusados: aí é falha", JSON.stringify(await conta("lento", (c) => { contatoApagado = true; return ler(c); })) === '{"deu":false,"seg":10,"n":2}');
    const escreve = await conta("lento", (c) => c.post("/conversations/messages", { message: "oi" }));
    t("envio nunca sai em dobro", escreve.deu && escreve.n === 1 && enviadas.length === 1, escreve);
  }

  console.log("\n11) Só o histórico da conversa continua ruim");
  {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, null, { enable_audio_transcription: true })]); poeCrm("historico_travado");
    chega("[audio]"); Object.assign(fila(), { audio_url: "https://storage.googleapis.com/x/voz.ogg", audio_mime_type: "audio/ogg" });
    const voltas: string[] = [];
    for (let i = 0; i < 20 && fila().status !== "completed"; i++) {
      agoraFixo = Math.max(agoraFixo, RealDate.parse(String(fila().process_after)) + 5_000);
      voltas.push(new Date().toISOString().slice(14, 19)); await preso(() => roda());
    }
    const cobrados = Object.entries(db).filter(([k]) => /usage/.test(k)).flatMap(([, l]) => l).filter((l) => l.action_type === "audio_transcription").length;
    const espera5 = (agoraFixo - RealDate.parse("2026-12-19T10:00:00-05:00")) / 60_000;
    t("🔴 responde depois de uns 5 minutos, e não de 48 horas", enviadas.length === 1 && espera5 >= 5 && espera5 < 8, { espera5, voltas, enviadas, f: fila() });
    t("🔴 o áudio é transcrito e cobrado uma vez só", transcritos === 1 && cobrados === 1 && aoModeloTexto.includes("quarenta anos"), { transcritos, cobrados });
  }

  console.log("\n12) O que não é queda não segura ninguém na fila");
  {
    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("inativa"); chega("Oi"); await roda();
    t("conta inativa no CRM: sai pelo caminho de antes", registros("crm_fora_adiado").length === 0 && fila().status !== "pending", { fila: fila(), log: db.execution_log.map((l) => l.action_type) });
    cena(); poeCrm("ok"); chega("Oi"); idas = []; const r = await roda();
    t("CRM no ar: responde na hora, com uma chave de conta só", r.processed === 1 && r.adiadas === 0 && enviadas.length === 1 && idas.filter((x) => x.includes("locationToken")).length === 1, { r, idas });
  }

  console.log("\n13) Três contas na mesma queda, e quem passa de 48 h");
  {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead"), agente("ag-2", LOC2, "lead"), agente("ag-3", LOC3, "lead")]); poeCrm("chave");
    chega("a", { contato: "C1" }); chega("b", { contato: "C2", conta: LOC2, agente: "ag-2" }); chega("c", { contato: "C3", conta: LOC3, agente: "ag-3" });
    idas = []; const r = await roda();
    t("as três voltam para a fila", r.adiadas === 3 && db.message_queue.every((l) => l.status === "pending") && registros("crm_fora_adiado").length === 3, db.message_queue.map((l) => l.status));
    t("cada conta pergunta por si, uma vez (a chave e a chave renovada)", idas.filter((x) => x === "POST /oauth/locationToken").length === 6, idas);
    cena(); hora("2026-12-19T10:00:00-05:00"); poeCrm("chave"); chega("Oi"); await roda(); await roda("2026-12-21T10:30:00-05:00");
    t("48 h depois sai da fila com registro, nunca em silêncio", fila().status === "failed" && registros("crm_fora_desistiu").length === 1, { fila: fila(), log: db.execution_log.map((l) => l.action_type) });
    await roda("2026-12-21T10:40:00-05:00"); await roda("2026-12-21T11:00:00-05:00");
    t("   e a repetição de sempre não o traz de volta", fila().status === "failed" && registros("crm_fora_desistiu").length === 1, fila());
    hora("2026-12-18T20:00:00-05:00"); cena(); chega("Sexta à noite"); fila().process_after = "2026-12-21T14:00:00.000Z"; hora("2026-12-21T09:00:05-05:00"); poeCrm("chave"); await roda();
    t("quem esperava o expediente de segunda não é dispensado na primeira falha", fila().status === "pending" && daqui(fila().process_after) === 60, fila());

    const semana = Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { enabled: !["saturday", "sunday"].includes(d), start: "09:00", end: "18:00" }]));
    hora("2026-12-18T17:50:00-05:00"); cena([agente(VENDAS, LOC, "lead", { working_hours: { enabled: true, mode: "only_during", timezone: "America/New_York", schedule: semana } })]); poeCrm("chave"); chega("Quero uma cotação"); await roda();
    poeCrm("ok"); await roda("2026-12-18T18:30:00-05:00");
    t("sexta 17h50 o CRM cai e volta às 18h30: fica para segunda de manhã", String(fila().process_after) >= "2026-12-21T14:00:00.000Z" && String(fila().process_after) < "2026-12-21T14:15:00.000Z", fila());
    poeCrm("api"); await roda("2026-12-21T09:15:05-05:00");
    t("🔴 um tropeço do CRM na segunda não dispensa quem esperou o fim de semana", fila().status === "pending" && registros("crm_fora_desistiu").length === 0, { f: fila(), log: db.execution_log.map((l) => l.action_type) });
    poeCrm("ok"); await roda("2026-12-21T09:16:10-05:00");
    t("   e um minuto depois ele é respondido", enviadas.length === 1 && fila().status === "completed", { enviadas, f: fila() });

    hora("2026-12-18T10:00:00-05:00"); cena(); poeCrm("chave"); chega("Quero uma cotação"); await roda();
    poeCrm("ok"); modeloFora = true; await roda("2026-12-18T13:00:00-05:00"); modeloFora = false;
    await roda("2026-12-18T13:01:10-05:00"); await roda("2026-12-18T13:02:30-05:00"); await roda("2026-12-18T13:08:00-05:00");
    t("🔴 esperou 3 h e o modelo falhou uma vez na volta: tenta de novo, como qualquer lead", enviadas.length === 1 && fila().status === "completed", { enviadas, f: fila(), log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
  }

  /** A mensagem do lead entrando pelo webhook de verdade. */
  const manda = async (contato: string, canal = "WhatsApp") => {
    const corpo = { type: "InboundMessage", direction: "inbound", messageType: canal === "WhatsApp" ? "WhatsApp" : "IG", locationId: LOC, contactId: contato, conversationId: "conv-1", body: "Oi, ainda está aí?", messageId: `ghl-${++seq}`, dateAdded: new Date().toISOString() };
    const r = await calado(() => webhook(new NextRequest("http://app/api/webhooks/inbound-message", { method: "POST", body: JSON.stringify(corpo), headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4" } })));
    return (await (r as Response).json()) as Linha;
  };

  console.log("\n14) Webhook: lead que já tinha escrito antes não some durante a queda");
  {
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
    for (const [nome, contato, config] of [["na regra do agente", "W5", agente(VENDAS, LOC, "lead")], ["na regra de desligamento", "W6", agente(VENDAS, LOC, null, { deactivation_rules: [{ type: "tag", tag: "parar" }] })]] as Array<[string, string, Linha]>) {
      hora("2026-12-19T10:00:00-05:00"); cena([config]); poeCrm("tudo_travado"); antigo(contato);
      const s = await preso(async () => { r = await manda(contato); });
      t(`🔴 CRM travado ${nome}: a mensagem entra na fila em 10 s, antes de a função morrer`, s === 10 && !r.skipped && nova(contato)?.agent_id === VENDAS, { s, r, nova: nova(contato) });
    }
  }

  console.log("\n15) Follow-up agendado durante a queda");
  {
    const toque = () => {
      db.conversation_state.push({ agent_id: VENDAS, contact_id: C, location_id: LOC, conversation_id: "conv-1", status: "active", collected_data: {}, ai_paused_at: null });
      db.scheduled_followups.push({ id: "fu-1", agent_id: VENDAS, location_id: LOC, contact_id: C, conversation_id: "conv-1", attempt_number: 1, scheduled_at: new Date().toISOString(), created_at: new Date(agoraFixo - 3_600_000).toISOString(), updated_at: new Date().toISOString(), custom_message: "Oi, ficou alguma dúvida?", status: "pending" });
    };
    const fu = () => db.scheduled_followups[0];
    const anda = async () => calado(() => processScheduledFollowUps());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("chave"); await anda();
    t("🔴 o toque volta para a fila em 15 min, e não como falha", fu().status === "pending" && daqui(fu().scheduled_at) === 900, fu());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("tudo_travado"); const s = await preso(anda);
    t("🔴 CRM travado: o toque também espera 15 min, sem prender o lote", s === 10 && fu().status === "pending" && daqui(fu().scheduled_at) === 900, { s, f: fu() });
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); db.scheduled_followups.push({ ...fu(), id: "fu-2", attempt_number: 2, scheduled_at: new RealDate("2026-12-19T10:50:00-05:00").toISOString() }); poeCrm("ok"); prendeUm = /^\/contacts\//;
    const s1 = await preso(anda);
    t("🔴 um pedido só não volta, com o próximo toque a 50 min: este sai normalmente", s1 === 4 && fu().status === "sent" && enviadas.length === 1, { s1, enviadas, f: db.scheduled_followups });
    hora("2026-12-19T20:50:00-05:00"); cena(); toque(); poeCrm("chave"); await anda();
    t("perto das 21h: só na manhã seguinte", fu().status === "pending" && fu().scheduled_at === "2026-12-20T13:00:00.000Z", fu());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("chave"); noMeio = () => { fu().status = "cancelled"; }; await anda();
    t("o lead respondeu enquanto o toque esperava o CRM: continua cancelado", fu().status === "cancelled", fu());
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); poeCrm("ok"); contatoApagado = true; await anda();
    t("contato apagado do CRM: cancela como antes", fu().status === "cancelled", fu());
    hora("2026-12-19T23:50:00-05:00"); cena(); toque(); db.conversation_state[0].collected_data = { state: "California" }; poeCrm("chave"); await anda();
    t("🔴 lead na Califórnia, 20h50 no relógio dele: 8h da manhã DELE, e não 5h", fu().status === "pending" && fu().scheduled_at === "2026-12-20T16:00:00.000Z", fu());
    hora("2026-12-19T08:00:00-05:00"); cena(); toque(); db.scheduled_followups.push({ ...fu(), id: "fu-2", attempt_number: 2, scheduled_at: new RealDate("2026-12-19T09:30:00-05:00").toISOString() }, { ...fu(), id: "fu-3", attempt_number: 3, scheduled_at: new RealDate("2026-12-19T17:30:00-05:00").toISOString() });
    poeCrm("chave");
    for (let m = 0; m < 13 * 60; m += 5) {
      agoraFixo = RealDate.parse("2026-12-19T08:00:00-05:00") + m * 60_000;
      if (agoraFixo >= RealDate.parse("2026-12-19T17:17:00-05:00") && crm !== "ok") poeCrm("ok");
      const antes = enviadas.length;
      resposta = { ...resposta, message: [["Maria, vi que a gente parou na parte da idade"], ["O especialista reserva meia hora para te explicar"], ["Deixo a porta aberta, qualquer coisa me chama"]][antes] ?? ["..."] };
      await anda();
    }
    t("🔴 queda das 8h às 17h17 com três toques marcados: sai um, e não três de uma vez", enviadas.length === 1, { enviadas, f: db.scheduled_followups.map((f) => `${f.attempt_number}:${f.status}`) });
    hora("2026-12-19T10:00:00-05:00"); cena(); toque(); Object.assign(fu(), { created_at: "2026-11-10T12:00:00Z" }); poeCrm("chave"); await anda();
    t("sequência com mais de 30 dias não fica voltando para sempre", fu().status === "failed", fu());
  }

  console.log("\n16) O lead escreveu de novo antes de a mensagem da queda sair");
  {
    hora("2026-12-19T21:20:00-05:00"); cena([agente(VENDAS, LOC, "lead"), agente(RECRUTA, LOC, "vaga")]); etiquetas = ["vaga"]; poeCrm("chave"); chega("Vi a vaga de vocês"); await roda();
    hora("2026-12-19T22:50:00-05:00"); poeCrm("ok"); await roda();
    t("o CRM voltou às 22h50: guarda para as 8h, ainda na fila da primeira IA", fila().agent_id === VENDAS && fila().status === "pending" && fila().process_after === new RealDate(RealDate.parse("2026-12-20T13:00:00.000Z") + espalhar(C)).toISOString() && enviadas.length === 0, fila());
    hora("2026-12-19T23:00:00-05:00"); const r = await manda(C); await roda("2026-12-19T23:00:20-05:00");
    const nova = db.message_queue.find((l) => l !== fila()) as Linha | undefined;
    t("às 23h ele escreve de novo, entra pela outra IA da conta e é respondido", nova?.agent_id === RECRUTA && nova.status === "completed" && enviadas.length === 1, { r, nova, enviadas, log: db.execution_log.map((l) => [l.action_type, l.error_message]) });
    await roda("2026-12-20T08:15:05-05:00"); await roda("2026-12-20T08:15:40-05:00"); await roda("2026-12-20T08:16:40-05:00");
    t("🔴 às 8h a mensagem da queda não vira uma segunda resposta", enviadas.length === 1 && fila().status === "completed", { enviadas, fila: fila() });
    t("e sai com o motivo no registro", registros("ai_paused_skip").some((l) => (l.action_payload as Linha).reason === "crm_fora_ja_respondido"), db.execution_log.map((l) => l.action_type));

    hora("2026-12-19T10:00:00-05:00"); cena(); poeCrm("ok"); chega("Oi");
    noEnvio = () => { hora("2026-12-19T10:00:05-05:00"); chega("E quanto custa?"); hora("2026-12-19T10:00:09-05:00"); };
    await roda();
    t("a pergunta nova chega enquanto a resposta ao \"Oi\" está saindo", enviadas.length === 1 && db.message_queue[1]?.status === "pending" && String(registros("send_message")[0]?.created_at) > String(db.message_queue[1].received_at), { enviadas, f: db.message_queue.map((l) => [l.message_body, l.status, l.received_at]), envio: registros("send_message")[0] });
    poeCrm("chave"); await roda("2026-12-19T10:00:30-05:00");
    poeCrm("ok"); await roda("2026-12-19T10:20:00-05:00");
    t("🔴 ela não conta como resposta à pergunta nova: depois da queda o lead é respondido", enviadas.length === 2 && db.message_queue.every((l) => l.status === "completed"), { enviadas, f: db.message_queue.map((l) => [l.message_body, l.status]), log: db.execution_log.map((l) => l.action_type) });
  }

  for (const regra of ["lead", null]) {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, regra)]); poeCrm("api"); chega("Oi, quero uma cotação");
    hora("2026-12-19T10:00:17-05:00");
    noMeio = () => { chega("Sou da Flórida, tenho 40 anos"); db.message_queue[1].process_after = new RealDate(agoraFixo + 15_000).toISOString(); };
    await roda(); const juntas = db.message_queue[0].process_after === db.message_queue[1].process_after;
    poeCrm("ok"); for (const h of ["10:00:33", "10:01:20", "10:02:30", "10:08:00"]) await roda(`2026-12-19T${h}-05:00`);
    t(`🔴 a 2ª mensagem chega com a 1ª em processamento e o CRM tropeça (${regra ? "com" : "sem"} regra): uma resposta só, às duas`, juntas && enviadas.length === 1 && aoModelo === 1 && db.message_queue.every((l) => l.status === "completed"), { juntas, enviadas, aoModelo, f: db.message_queue.map((l) => [l.status, l.process_after]) });
  }
  {
    // A 1ª fica guardada às 5h00 para as 8h no instante em que a 2ª está chegando.
    hora("2026-12-19T03:05:00-05:00"); cena(); poeCrm("chave"); chega("Oi"); await roda();
    hora("2026-12-19T05:00:00-05:00"); poeCrm("ok"); noMeio = () => { chega("Tem alguém aí?"); db.message_queue[1].process_after = new RealDate(agoraFixo + 15_000).toISOString(); };
    await roda(); await roda("2026-12-19T05:00:20-05:00");
    t("o lead escreve no instante em que a 1ª é guardada para as 8h: é respondido na hora", enviadas.length === 1 && db.message_queue[1].status === "completed", { enviadas, f: db.message_queue.map((l) => [l.status, l.process_after]) });
    await roda("2026-12-19T08:15:05-05:00");
    t("   e às 8h não sai a segunda resposta", enviadas.length === 1 && fila().status === "completed", { enviadas });
  }

  console.log("\n17) Agente cuja entrada é da automação (Jussara, Bruno)");
  for (const regra of ["lead", null]) {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, regra, { entry_by_automation: true })]); poeCrm("api"); chega("Oi, vi o anúncio"); await roda("2026-12-19T10:00:17-05:00");
    sai("2026-12-19T10:00:20-05:00", "Oi! Aqui é a Bia. Me conta sua idade?", { source: "workflow" });
    hora("2026-12-19T10:00:25-05:00"); chega("Tenho 40 anos, quanto fica?"); for (const l of db.message_queue) if (l.status === "pending") l.process_after = new RealDate(agoraFixo + 15_000).toISOString();
    poeCrm("ok"); for (const h of ["10:00:42", "10:01:20", "10:02:30"]) await roda(`2026-12-19T${h}-05:00`);
    t(`🔴 duas mensagens em 25 s e um tropeço do CRM na primeira (${regra ? "com" : "sem"} regra): a IA responde uma vez`, enviadas.length === 1 && db.message_queue.every((l) => l.status === "completed"), { enviadas, log: db.execution_log.map((l) => l.action_type) });
  }
  for (const falha of ["chave", "api"] as Estado[]) {
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", { entry_by_automation: true })]); poeCrm(falha); chega("Vim pelo anúncio, quero saber mais");
    sai("2026-12-19T10:00:03-05:00", "Oi! Bem-vinda. Me manda nome, idade e estado, por favor.", { source: "workflow" });
    await roda("2026-12-19T10:00:17-05:00");
    hora("2026-12-19T10:00:50-05:00"); chega("Maria, 40 anos, Flórida, não fumo"); for (const l of db.message_queue) if (l.status === "pending") l.process_after = new RealDate(agoraFixo + 15_000).toISOString();
    poeCrm("ok"); await roda("2026-12-19T10:01:06-05:00"); await roda("2026-12-19T10:02:20-05:00");
    t(`🔴 a entrada esperou o CRM (${falha}) e o lead já mandou os dados: a IA responde`, enviadas.length === 1, { enviadas, log: db.execution_log.map((l) => l.action_type) });
    hora("2026-12-19T10:00:00-05:00"); cena([agente(VENDAS, LOC, "lead", { entry_by_automation: true })]); poeCrm(falha); chega("Vim pelo anúncio, quero saber mais"); await roda("2026-12-19T10:00:17-05:00");
    poeCrm("ok"); await roda("2026-12-19T10:01:20-05:00");
    t("   só a entrada na fila: continua sendo da automação, a IA não fala", enviadas.length === 0 && fila().status === "completed", { enviadas, log: db.execution_log.map((l) => l.action_type) });
  }

  console.log("\n18) Identificadores da GHL com quebra de linha");
  t("os três chegam limpos ao código", process.env.GHL_CLIENT_ID === "cliente-1" && process.env.GHL_MARKETPLACE_APP_ID === "app-1" && process.env.GHL_BILLING_METER_ID === "meter-1");
  t("flag liga/desliga não é tocada", process.env.BULK_SEQUENCES_ENABLED === "1\n");

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
