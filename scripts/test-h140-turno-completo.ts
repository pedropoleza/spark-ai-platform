/**
 * H140: um turno inteiro do queue-processor com banco, Spark Leads e modelo falsos. Prova a
 * fiação que os testes puros não pegam: o que o modelo recebe, o que é gravado no contato e
 * a ORDEM (o fuso vai para o contato antes de o agendamento disparar a confirmação).
 *
 * Não toca rede: qualquer fetch fora dos falsos lança.
 *   npx tsx scripts/test-h140-turno-completo.ts
 */
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
});
// Relógio adiantado para uma quinta-feira fixa, andando normalmente (os limites de tempo do turno seguem valendo).
const RealDate = Date;
let desvio = 0;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(RealDate.now() + desvio); else super(...(a as [number])); }
  static now() { return RealDate.now() + desvio; }
} as DateConstructor;
const marcar = (iso: string) => { desvio = RealDate.parse(iso) - RealDate.now(); };

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

const AG = "e698f2b4-92bf-4c6a-9429-dc18ab94096b", LOC = "LOC-TESTE", C = "CONTATO-1", CAL = "CAL-1";
type Req = { method: string; table: string; q: URLSearchParams; body: Record<string, unknown> | null; accept: string; prefer: string };

async function main() {
  const calados = console.log;
  const { GHLClient } = await import("@/lib/ghl/client");
  let resposta: Record<string, unknown> = {};
  let pedidosAoModelo: string[] = [];
  let passos: Array<{ m: string; p: string; b?: unknown }> = [];
  let reqs: Req[] = [];
  let cfg: Record<string, unknown> = {};
  let contato: Record<string, unknown> = {};
  let historico: Array<Record<string, unknown>> = [];
  let livres: Record<string, { slots: string[] }> = {};
  let conv: Record<string, unknown> = {};
  let corpo = "";

  const proto = GHLClient.prototype as unknown as Record<string, (p: string, b?: unknown) => Promise<unknown>>;
  proto.get = async (p) => {
    if (p === `/contacts/${C}`) return { contact: contato };
    if (p.endsWith("/free-slots")) return livres;
    if (/\/conversations\/[^/]+\/messages/.test(p)) return { messages: { messages: historico } };
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "conv-1" }] };
    if (p.endsWith("/appointments")) return { events: [] };
    return {};
  };
  for (const m of ["post", "put", "delete"]) {
    proto[m] = async (p, b) => { passos.push({ m, p, b }); return { id: "x", messageId: "m1", conversationId: "conv-1", appointment: { id: "ap1" } }; };
  }

  (globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = { "content-type": "application/json" };
    if (url.host === "api.anthropic.com") {
      pedidosAoModelo.push(String(init?.body));
      return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "tool_use", id: "tu", name: "agent_response", input: resposta }] }), { status: 200, headers: json });
    }
    if (url.host !== "sb.fake") throw new Error(`rede real bloqueada no teste: ${url.host}`);
    const h = new Headers(init?.headers);
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = null; } }
    const r: Req = { method: (init?.method || "GET").toUpperCase(), table: url.pathname.replace(/^\/rest\/v1\//, ""), q: url.searchParams, body, accept: h.get("accept") || "", prefer: h.get("prefer") || "" };
    reqs.push(r);
    const rows = rota(r);
    if (r.method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `0-0/${rows.length}` } });
    if (r.accept.includes("vnd.pgrst.object+json")) {
      return rows.length === 1
        ? new Response(JSON.stringify(rows[0]), { status: 200, headers: json })
        : new Response(JSON.stringify({ code: "PGRST116", message: "no rows" }), { status: 406, headers: json });
    }
    if (r.method !== "GET" && !r.prefer.includes("return=representation")) return new Response("", { status: r.method === "POST" ? 201 : 200 });
    return new Response(JSON.stringify(rows), { status: 200, headers: json });
  }) as typeof fetch;

  let claimou = false;
  const rota = (q: Req): unknown[] => {
    if (q.table === "message_queue" && q.method === "PATCH") {
      if (q.q.get("status") === "eq.pending" && q.body?.status === "processing" && !claimou) {
        claimou = true;
        return [{ id: "mq1", agent_id: AG, location_id: LOC, contact_id: C, conversation_id: "conv-1", channel: "WhatsApp", message_body: corpo, received_at: new Date(Date.now() - 30_000).toISOString(), process_after: new Date(Date.now() - 1000).toISOString(), status: "processing", message_direction: "inbound", audio_url: null, media_attachments: null, retry_count: 0 }];
      }
      return [];
    }
    if (q.table === "agents") return q.q.get("id") ? [{ id: AG, type: "sales_agent", status: "active", location_id: LOC, name: "Bruna", agent_configs: cfg }] : [];
    if (q.table === "agent_configs") return [cfg];
    if (q.table === "conversation_state") return [conv];
    if (q.table === "locations") return [{ location_id: LOC, company_id: "COMP", location_name: "Conta", timezone: "America/New_York", wallet_blocked_at: null }];
    return [];
  };
  const { processMessageQueue } = await import("@/lib/queue/queue-processor");

  const base = {
    agent_id: AG, calendar_id: CAL, objective: "qualification_and_booking", ai_model: "claude-sonnet-4-6", enabled_channels: ["SMS", "WhatsApp"],
    personality: { name: "Bruna", identity_mode: "human", max_bubbles: 2, date_format: "us" }, data_fields: [{ key: "state", type: "text", label: "Estado onde mora (EUA)", required: true }],
    timezone_config: { use_location_default: true, custom_timezone: "", auto_detect_from_state: true, confirm_before_booking: true },
    post_booking: { behavior: "stop_and_handoff", handoff_message: "", allow_reschedule: true }, preferred_time_slot: "afternoon_evening",
    follow_up_config: { enabled: false }, deactivation_rules: null, automations: [], handoff_messages: [], custom_instructions: "", conversation_examples: "", targeting_rules: null,
  };
  const LIGADO = { preferred_time_slot: "soonest", slot_min_notice_minutes: 120, timezone_config: { ...base.timezone_config, sync_contact_timezone: true } };
  const agenda = (dia: string, hs: string[]) => ({ [dia]: { slots: hs.map((h) => `${dia}T${h}:00-05:00`) } });
  const turno = async (p: { quando: string; texto: string; ia: Record<string, unknown>; config?: Record<string, unknown>; contato?: Record<string, unknown>; dito?: Record<string, string>; antes?: Array<[string, string, string]>; putFalha?: boolean }) => {
    marcar(p.quando);
    claimou = false; reqs = []; passos = []; pedidosAoModelo = [];
    corpo = p.texto;
    cfg = { ...base, ...(p.config ?? LIGADO) };
    contato = { id: C, firstName: "Ana", name: "Ana", phone: "+15125550123", tags: [], ...(p.contato ?? {}) };
    livres = { ...agenda("2026-12-17", ["13:00", "13:30", "14:00", "14:30", "15:00", "17:00", "19:00", "21:00"]), ...agenda("2026-12-18", ["09:00", "14:00", "19:00"]) };
    historico = [
      { id: "m9", direction: "inbound", body: p.texto, dateAdded: new Date(Date.now() - 30_000).toISOString(), messageType: "TYPE_WHATSAPP" },
      ...(p.antes ?? []).map(([dir, body, em], i) => ({ id: `h${i}`, direction: dir, body, dateAdded: em, messageType: "TYPE_WHATSAPP", source: "app" })),
    ];
    conv = { agent_id: AG, location_id: LOC, contact_id: C, conversation_id: "conv-1", status: "active", ai_paused_at: null, message_count: 4, collected_data: p.dito ?? {}, last_ai_response_at: new Date(Date.now() - 600_000).toISOString(), entry_suppressed_at: null };
    resposta = { message: ["ok"], should_send_message: true, actions: [], internal_notes: "", collected_data: {}, conversation_status: "active", ...p.ia };
    const put0 = proto.put;
    if (p.putFalha) proto.put = async (path, b) => { if (path === `/contacts/${C}` && (b as { timezone?: string })?.timezone) { passos.push({ m: "put", p: path, b }); throw new Error("GHL API 422: timezone"); } return put0(path, b); };
    console.log = () => {}; const warn = console.warn; console.warn = () => {}; const err = console.error; const erros: string[] = []; console.error = (...a: unknown[]) => { erros.push(a.map(String).join(" ").slice(0, 200)); };
    try { await processMessageQueue(); } finally { console.log = calados; console.warn = warn; console.error = err; proto.put = put0; }
    const fuso = passos.findIndex((s) => s.m === "put" && s.p === `/contacts/${C}` && !!(s.b as { timezone?: string })?.timezone);
    const agendou = passos.findIndex((s) => s.m === "post" && s.p === "/calendars/events/appointments");
    return {
      prompt: pedidosAoModelo.join("\n"), chamadas: pedidosAoModelo.length, fuso, agendou, erros,
      tz: fuso >= 0 ? (passos[fuso].b as { timezone: string }).timezone : null,
      inicio: agendou >= 0 ? (passos[agendou].b as { startTime?: string }).startTime : null,
      log: reqs.filter((q) => q.table === "execution_log" && q.method === "POST" && q.body?.action_type === "contact_timezone_synced").map((q) => q.body),
      enviadas: passos.filter((s) => s.m === "post" && s.p.startsWith("/conversations/messages")).length,
    };
  };
  const book = (iso: string) => [{ type: "book_appointment", start_time: iso, calendar_id: CAL, title: "Zoom - Proteção Financeira - Ana" }];

  console.log("\n1) Lead disse o estado: o modelo recebe as 2 opções, e o fuso vai para o contato");
  const a = await turno({ quando: "2026-12-17T11:50:00-05:00", texto: "Texas", ia: { message: ["E hoje, você trabalha com o quê?"], collected_data: { state: "Texas" } } });
  t("o turno rodou até o modelo e respondeu", a.chamadas >= 1 && a.enviadas >= 1, { erros: a.erros, passos });
  t("as 2 opções já no horário do Texas", a.prompt.includes("às 1 da tarde no seu horário (2 PM ET)") && a.prompt.includes("às 6 da noite no seu horário (7 PM ET)"), a.prompt.match(/REUNIÃO O QUANTO ANTES[\s\S]{0,500}/)?.[0]);
  t("13h e 13h30 (menos de 2 horas) não chegam ao modelo", !a.prompt.includes("1:00 PM ET (12:00 PM CT)") && !a.prompt.includes("1:30 PM ET"), a.prompt.match(/Thursday, December 17:[^\\]{0,200}/)?.[0]);
  t("fuso do Texas gravado no contato, com registro", a.tz === "America/Chicago" && a.log.length === 1 && a.log[0]?.success === true, a.log);

  console.log("\n2) Aceite depois que o horário oferecido já ficou a menos de 2 horas");
  const antes: Array<[string, string, string]> = [["outbound", "Tem hoje, 12/17, às 1 da tarde no seu horário (2 PM ET) ou às 6 da noite no seu horário (7 PM ET). Qual fica melhor?", "2026-12-17T16:50:00Z"]];
  const b = await turno({ quando: "2026-12-17T12:25:00-05:00", texto: "1 da tarde", dito: { state: "Texas" }, antes, ia: { message: ["Fechado, Ana! Quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET). A confirmação chega por aqui."], actions: book("2026-12-17T14:00:00-05:00"), collected_data: { state: "Texas" }, conversation_status: "booked" } });
  t("o horário que oferecemos é aceito", b.agendou >= 0 && String(b.inicio).startsWith("2026-12-17T14:00"), { inicio: b.inicio, passos, erros: b.erros });
  t("o fuso é gravado ANTES do agendamento", b.fuso >= 0 && b.fuso < b.agendou, passos.map((s) => `${s.m} ${s.p}`));
  const b2 = await turno({ quando: "2026-12-17T12:25:00-05:00", texto: "pode ser 1:30 da tarde ET?", dito: { state: "Florida" }, ia: { message: ["Fechado! Quinta-feira, 17 de dezembro, às 1:30 da tarde ET."], actions: book("2026-12-17T13:30:00-05:00"), conversation_status: "booked" } });
  t("horário a menos de 2 horas que ninguém ofereceu não é marcado", b2.agendou === -1, { inicio: b2.inicio });

  console.log("\n3) O que não deve gravar");
  const c = await turno({ quando: "2026-12-17T11:50:00-05:00", texto: "Houston", contato: { timezone: "US/Central" }, ia: { message: ["E hoje, você trabalha com o quê?"], collected_data: { state: "Texas" } } });
  t("contato já no fuso certo: nada", c.fuso === -1 && c.log.length === 0);
  const d = await turno({ quando: "2026-12-17T11:50:00-05:00", texto: "minha irmã mora no Texas", ia: { message: ["Que bom! E você, mora em qual estado?"] } });
  t("lugar citado de passagem: nada", d.fuso === -1);
  const e = await turno({ quando: "2026-12-17T11:50:00-05:00", texto: "Texas", config: {}, ia: { message: ["E hoje, você trabalha com o quê?"], collected_data: { state: "Texas" } } });
  t("agente sem as opções: não grava, vê os horários de sempre e o texto de sempre", e.fuso === -1 && e.prompt.includes("1:00 PM ET (12:00 PM CT)") && e.prompt.includes("2 opções ESPAÇADAS") && !e.prompt.includes("O QUANTO ANTES"), e.prompt.match(/Thursday, December 17:[^\\]{0,200}/)?.[0]);

  console.log("\n4) Falha na gravação não derruba o agendamento");
  const f = await turno({ quando: "2026-12-17T11:50:00-05:00", texto: "6 da noite", dito: { state: "Texas" }, antes, putFalha: true, ia: { message: ["Fechado, Ana! Quinta-feira, 17 de dezembro, às 6 da noite no seu horário (7 PM ET)."], actions: book("2026-12-17T19:00:00-05:00"), conversation_status: "booked" } });
  t("agendou mesmo assim e registrou a falha", f.agendou >= 0 && f.log.length === 1 && f.log[0]?.success === false, { agendou: f.agendou, log: f.log });

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
