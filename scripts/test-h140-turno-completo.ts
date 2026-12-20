/**
 * H140: turnos inteiros do queue-processor e do laboratório com banco, Spark Leads e modelo
 * falsos. Prova a fiação que os testes puros não pegam: o que o modelo recebe, o que é gravado
 * no contato e em que ORDEM (o fuso antes do agendamento, que dispara a confirmação), e que o
 * laboratório mostra a mesma agenda da produção. O mundo persiste de um turno para o outro: o
 * contato fica com o fuso gravado e o histórico, com o que saiu.
 *
 * Não toca rede: qualquer fetch fora dos falsos lança.
 *   npx tsx scripts/test-h140-turno-completo.ts
 */
import { createRequire } from "node:module";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
});
// Relógio parado no instante de cada turno.
const RealDate = Date;
let agoraFixo = RealDate.parse("2026-12-17T10:00:00-05:00");
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agoraFixo); else super(...(a as [number])); }
  static now() { return agoraFixo; }
} as DateConstructor;

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 900) : ""); }
};

type Linha = Record<string, unknown>;
type Passo = { m: string; p: string; b?: Linha };
const BRUNA = "e698f2b4-92bf-4c6a-9429-dc18ab94096b", C = "CONTATO-1", CAL = "CAL-1";
const CT = "America/Chicago", ET = "America/New_York";
const req = createRequire(process.cwd() + "/package.json");

async function main() {
  const nh = req("next/headers");
  Object.defineProperty(nh, "cookies", { value: async () => ({ get: () => undefined, getAll: () => [], set() {} }), configurable: true, writable: true });
  const { GHLClient } = await import("@/lib/ghl/client");
  const { assinarTokenAlves, ALVES_COOKIE, ALVES_LOCATION_ID: LOC } = await import("@/lib/alves-lab/auth");
  const { NextRequest } = req("next/server");

  // --- o mundo ---
  let cfg: Linha = {}, conv: Linha = {}, contato: Linha = {}, livres: Record<string, { slots: string[] }> = {};
  let historico: Linha[] = [], log: Linha[] = [], mensagensDoLab: Linha[] = [], sessao: Linha = {};
  let passos: Passo[] = [], aoModelo: string[] = [], respostas: Linha[] = [];
  let corpo = "", claimou = false;
  let putDoFuso: "ok" | "falha" | "mudo" = "ok";

  const proto = GHLClient.prototype as unknown as Record<string, (p: string, b?: Linha) => Promise<unknown>>;
  proto.get = async (p, b) => {
    if (p === `/contacts/${C}`) return { contact: { ...contato } };
    // Como no Spark Leads: só o que está dentro do período pedido.
    if (p.endsWith("/free-slots")) {
      const dentro = (s: string) => RealDate.parse(s) >= Number(b?.startDate) && RealDate.parse(s) <= Number(b?.endDate);
      return Object.fromEntries(Object.entries(livres).map(([d, v]) => [d, { slots: v.slots.filter(dentro) }]).filter(([, v]) => (v as { slots: string[] }).slots.length > 0));
    }
    if (/\/conversations\/[^/]+\/messages/.test(p)) return { messages: { messages: historico } };
    if (p.startsWith("/conversations/search")) return { conversations: [] };
    if (p.endsWith("/appointments")) return { events: [] };
    return {};
  };
  for (const m of ["post", "put", "delete"]) {
    proto[m] = async (p, b) => {
      passos.push({ m, p, b });
      if (m === "put" && p === `/contacts/${C}` && b?.timezone) {
        if (putDoFuso === "falha") throw new Error("GHL API 422: timezone");
        if (putDoFuso === "mudo") return new Promise(() => {});
      }
      if (m === "put" && p === `/contacts/${C}`) Object.assign(contato, b);
      return { id: "x", messageId: "m1", conversationId: "conv-1", appointment: { id: "ap1" } };
    };
  }

  const tabelas = (nome: string): Linha[] => {
    if (nome === "agents") return [{ id: BRUNA, type: "sales_agent", status: "active", location_id: LOC, name: "Bruna", agent_configs: cfg }];
    if (nome === "agent_configs") return [cfg];
    if (nome === "conversation_state") return [conv];
    if (nome === "locations") return [{ location_id: LOC, company_id: "COMP", location_name: "Conta", timezone: ET, wallet_blocked_at: null }];
    if (nome === "execution_log") return log;
    if (nome === "ghl_company_tokens") return [{ company_id: "COMP", access_token: "agencia", refresh_token: "r", expires_in: 86399, updated_at: new Date().toISOString() }];
    if (nome === "agent_test_sessions") return [sessao];
    if (nome === "agent_test_messages") return mensagensDoLab;
    return [];
  };
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = { "content-type": "application/json" };
    if (url.host === "api.anthropic.com") {
      aoModelo.push(String(init?.body));
      const r = respostas.length > 1 ? respostas.shift() : respostas[0];
      return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "tool_use", id: "tu", name: "agent_response", input: r }] }), { status: 200, headers: json });
    }
    // H141: a fila confere a chave da conta antes do turno. Aqui o CRM está no ar.
    if (url.pathname === "/oauth/locationToken") return new Response(JSON.stringify({ access_token: "conta", expires_in: 86399 }), { status: 201, headers: json });
    if (url.host !== "sb.fake") throw new Error(`rede real bloqueada no teste: ${url.host}`);
    const h = new Headers(init?.headers), metodo = (init?.method || "GET").toUpperCase(), tabela = url.pathname.replace(/^\/rest\/v1\//, "");
    const corpoReq = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const umSo = (h.get("accept") || "").includes("vnd.pgrst.object+json"), devolve = (h.get("prefer") || "").includes("return=representation");
    let rows: Linha[] = [];
    if (tabela === "message_queue" && metodo === "PATCH") {
      if (url.searchParams.get("status") === "eq.pending" && corpoReq?.status === "processing" && !claimou) {
        claimou = true;
        rows = [{ id: "mq1", agent_id: BRUNA, location_id: LOC, contact_id: C, conversation_id: "conv-1", channel: "WhatsApp", message_body: corpo, received_at: new Date(Date.now() - 30_000).toISOString(), process_after: new Date(Date.now() - 1000).toISOString(), status: "processing", message_direction: "inbound", audio_url: null, media_attachments: null, retry_count: 0 }];
      }
    } else if (metodo === "GET" || metodo === "HEAD") {
      // Os filtros de igualdade valem de verdade (ler o log sem contato ou sem sucesso aparece aqui).
      rows = tabelas(tabela).filter((l) => [...url.searchParams].every(([k, v]) => !v.startsWith("eq.") || !(k in l) || String(l[k]) === v.slice(3)));
      if ((url.searchParams.get("order") || "").includes(".desc")) rows = [...rows].reverse();
      const limite = url.searchParams.get("limit");
      if (limite) rows = rows.slice(0, Number(limite));
      if (tabela === "agents" && !url.searchParams.get("id")) rows = [];
    } else if (corpoReq) {
      const novas = Array.isArray(corpoReq) ? corpoReq : [corpoReq];
      if (tabela === "execution_log") log.push(...novas);
      if (tabela === "agent_test_messages") mensagensDoLab.push(...novas.map((n) => ({ created_at: new Date().toISOString(), metadata: null, ...n })));
      if (tabela === "agent_test_sessions") Object.assign(sessao, corpoReq);
      if (tabela === "conversation_state" && corpoReq.collected_data) conv = { ...conv, collected_data: corpoReq.collected_data };
    }
    if (metodo === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `0-0/${rows.length}` } });
    if (umSo) {
      return rows.length === 1
        ? new Response(JSON.stringify(rows[0]), { status: 200, headers: json })
        : new Response(JSON.stringify({ code: "PGRST116", message: "no rows" }), { status: 406, headers: json });
    }
    if (metodo !== "GET" && !devolve) return new Response("", { status: metodo === "POST" ? 201 : 200 });
    return new Response(JSON.stringify(rows), { status: 200, headers: { ...json, "content-range": `0-0/${rows.length}` } });
  }) as typeof fetch;

  const { processMessageQueue } = await import("@/lib/queue/queue-processor");
  const { POST: laboratorio } = await import("@/app/api/agents/test/route");
  const cookie = `${ALVES_COOKIE}=${await assinarTokenAlves()}`;

  // --- ferramentas ---
  const base: Linha = {
    agent_id: BRUNA, calendar_id: CAL, objective: "qualification_and_booking", ai_model: "claude-sonnet-4-6", enabled_channels: ["SMS", "WhatsApp"],
    personality: { name: "Bruna", identity_mode: "human", max_bubbles: 2, date_format: "us" }, data_fields: [{ key: "state", type: "text", label: "Estado onde mora (EUA)", required: true }],
    timezone_config: { use_location_default: true, custom_timezone: "", auto_detect_from_state: true, confirm_before_booking: true },
    post_booking: { behavior: "stop_and_handoff", handoff_message: "", allow_reschedule: true }, preferred_time_slot: "afternoon_evening",
    follow_up_config: { enabled: false }, deactivation_rules: null, automations: [], handoff_messages: [], custom_instructions: "", conversation_examples: "", targeting_rules: null,
  };
  const LIGADO: Linha = { preferred_time_slot: "soonest", slot_min_notice_minutes: 120, timezone_config: { ...(base.timezone_config as Linha), sync_contact_timezone: true } };
  const dia = (d: string, hs: string[]) => ({ [d]: { slots: hs.map((h) => `${d}T${h}:00-05:00`) } });
  const AGENDA = { ...dia("2026-12-17", ["13:00", "13:30", "14:00", "14:30", "15:00", "17:00", "18:00", "19:00", "21:00"]), ...dia("2026-12-18", ["09:00", "10:00", "14:00", "19:00"]) };
  const novo = (p: { contato?: Linha; dito?: Linha; status?: string } = {}) => {
    contato = { id: C, firstName: "Ana", name: "Ana", phone: "+15125550123", tags: [], ...p.contato };
    conv = { agent_id: BRUNA, location_id: LOC, contact_id: C, conversation_id: "conv-1", status: p.status ?? "active", ai_paused_at: null, message_count: 4, collected_data: { ...p.dito }, entry_suppressed_at: null };
    historico = []; log = []; mensagensDoLab = []; sessao = { id: "s1", agent_id: BRUNA, location_id: LOC, contact_id: C, collected_data: { ...p.dito } };
  };
  let n = 0;
  const entra = (direction: string, body: string, quando: number) => {
    historico.unshift({ id: `h${++n}`, direction, body, dateAdded: new Date(quando).toISOString(), messageType: "TYPE_WHATSAPP", source: "app" });
  };
  /** O que a conta já mandou: bolhas de 5 em 5 segundos a partir de `em`, no CRM e no laboratório. */
  const saiu = (em: string, ...bolhas: string[]) => bolhas.forEach((b, i) => {
    entra("outbound", b, RealDate.parse(em) + i * 5000);
    mensagensDoLab.push({ session_id: "s1", role: "agent", content: b, metadata: null, created_at: new Date(RealDate.parse(em) + i * 5000).toISOString() });
  });
  const monta = (ia: Linha) => ({ message: ["ok"], should_send_message: true, actions: [], internal_notes: "", collected_data: {}, conversation_status: "active", ...ia });
  const calado = async (f: () => Promise<unknown>) => {
    const { log: l, warn: w, error: e } = console; const erros: string[] = [];
    console.log = console.warn = () => {}; console.error = (...a: unknown[]) => { erros.push(a.map(String).join(" ").slice(0, 200)); };
    try { return { r: await f(), erros }; } finally { console.log = l; console.warn = w; console.error = e; }
  };
  const contexto = (pedido = "{}") => {
    const ms = (JSON.parse(pedido).messages ?? []) as Array<{ content: string | Array<{ text?: string }> }>;
    return ms.map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join("\n"))).join("\n");
  };
  const turno = async (quando: string, texto: string, ia: Linha | Linha[], p: { config?: Linha; livres?: typeof livres } = {}) => {
    agoraFixo = RealDate.parse(quando); claimou = false; passos = []; aoModelo = []; corpo = texto;
    cfg = { ...base, ...(p.config ?? LIGADO) }; livres = p.livres ?? AGENDA;
    respostas = (Array.isArray(ia) ? ia : [ia]).map(monta);
    conv = { ...conv, last_ai_response_at: new Date(Date.now() - 600_000).toISOString() };
    entra("inbound", texto, Date.now() - 30_000);
    const antesDoLog = log.length;
    const { erros } = await calado(() => processMessageQueue());
    const enviadas = passos.filter((s) => s.m === "post" && s.p.startsWith("/conversations/messages")).map((s) => String(s.b?.message ?? ""));
    for (const e of enviadas) entra("outbound", e, Date.now());
    const fuso = passos.findIndex((s) => s.m === "put" && s.p === `/contacts/${C}` && !!s.b?.timezone);
    const agendou = passos.findIndex((s) => s.m === "post" && s.p === "/calendars/events/appointments");
    return {
      prompt: contexto(aoModelo[0]), chamadas: aoModelo.length, erros, enviadas, fuso, agendou,
      tz: fuso >= 0 ? passos[fuso].b!.timezone : null, inicio: agendou >= 0 ? String(passos[agendou].b!.startTime) : null,
      log: log.slice(antesDoLog).filter((l) => l.action_type === "contact_timezone_synced"),
    };
  };
  const marca = (iso: string, message: string[] = ["Fechado, Ana!"]) => ({ message, actions: [{ type: "book_appointment", start_time: iso, calendar_id: CAL, title: "Zoom - Proteção Financeira - Ana" }], conversation_status: "booked" });
  const doDia = (prompt: string) => prompt.match(/Thursday, December 17:[^\n]*/)?.[0] ?? "";
  const falaEm = (prompt: string) => prompt.match(/O lead está em [^\n]{0,30}\((\w+)\)/)?.[1] ?? "ET";

  console.log("\n1) Lead disse o estado: o modelo recebe as 2 opções, e o fuso vai para o contato");
  novo();
  const a = await turno("2026-12-17T11:50:00-05:00", "Texas", { message: ["E hoje, você trabalha com o quê?"], collected_data: { state: "Texas" } });
  t("o turno rodou até o modelo e respondeu", a.chamadas === 1 && a.enviadas.length === 1, { erros: a.erros, passos });
  t("as 2 opções já no horário do Texas", a.prompt.includes("1) quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET)") && a.prompt.includes("2) quinta-feira, 17 de dezembro, às 6 da noite no seu horário (7 PM ET)"), a.prompt.match(/REUNIÃO O QUANTO ANTES[\s\S]{0,500}/)?.[0]);
  t("13h e 13h30 (menos de 2 horas) não chegam ao modelo", !/ 1:(00|30) PM ET/.test(doDia(a.prompt)) && doDia(a.prompt).includes("2:00 PM ET"), doDia(a.prompt));
  t("fuso do Texas gravado no contato, com registro", a.tz === CT && a.log.length === 1 && a.log[0].success === true && contato.timezone === CT, a.log);

  console.log("\n2) Aceite depois que o horário oferecido já ficou a menos de 2 horas");
  const ofertas: Array<[string, string[]]> = [
    ["numa frase só", ["Tem hoje, 12/17, às 1 da tarde no seu horário (2 PM ET) ou às 6 da noite no seu horário (7 PM ET). Qual fica melhor?"]],
    ["o dia numa bolha, as horas na outra", ["Consigo te encaixar hoje, 12/17.", "Às 1 da tarde no seu horário (2 PM ET) ou às 6 da noite no seu horário (7 PM ET)?"]],
    ["lista com marcador", ["Tenho esses horários hoje, 12/17:\n• 2:00 PM ET\n• 7:00 PM ET\nQual fica melhor?"]],
  ];
  for (const [nome, bolhas] of ofertas) {
    novo({ dito: { state: "Texas" } }); saiu("2026-12-17T11:50:00-05:00", ...bolhas);
    const b = await turno("2026-12-17T12:25:00-05:00", "a primeira", marca("2026-12-17T14:00:00-05:00"));
    t(`o horário que oferecemos é aceito: ${nome}`, !!b.inicio?.startsWith("2026-12-17T14:00"), { inicio: b.inicio, dia: doDia(b.prompt), erros: b.erros });
    t("e o modelo lê o horário escolhido, e não as duas de agora", b.prompt.includes("O LEAD ACABOU DE ESCOLHER, na sua última oferta: quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET)") && !b.prompt.includes("QUANTO ANTES"), b.prompt.match(/O LEAD ACABOU[\s\S]{0,700}/)?.[0]);
    t("o fuso é gravado ANTES do agendamento", b.fuso >= 0 && b.fuso < b.agendou, passos.map((s) => `${s.m} ${s.p}`));
  }
  novo({ dito: { state: "Texas" } }); saiu("2026-12-17T11:50:00-05:00", ...ofertas[0][1]);
  const b1 = await turno("2026-12-17T12:25:00-05:00", "pode ser a de 1 da tarde", marca("2026-12-17T14:00:00-05:00"));
  t("respondeu com a hora: o modelo lê a última oferta, porque as mais próximas já são outras", b1.prompt.includes("1) quinta-feira, 17 de dezembro, às 1:30 da tarde no seu horário (2:30 PM ET)") && b1.prompt.includes("DA SUA ÚLTIMA OFERTA ainda está livre: quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET); quinta-feira, 17 de dezembro, às 6 da noite no seu horário (7 PM ET)"), b1.prompt.match(/REUNIÃO O QUANTO ANTES[\s\S]{0,700}/)?.[0]);
  novo({ dito: { state: "Florida" } });
  const b2 = await turno("2026-12-17T12:25:00-05:00", "pode ser 1:30 da tarde ET?", marca("2026-12-17T13:30:00-05:00"));
  t("horário a menos de 2 horas que ninguém ofereceu não é marcado", b2.agendou === -1, { inicio: b2.inicio });
  novo({ dito: { state: "Florida" } }); saiu("2026-12-10T11:50:00-05:00", "Tem hoje, 12/10, às 2 da tarde ET ou às 7 da noite ET. Qual fica melhor?");
  const b3 = await turno("2026-12-10T12:25:00-05:00", "às 2", marca("2026-12-10T14:00:00-05:00"), { livres: dia("2026-12-10", ["14:00", "14:30", "19:00"]) });
  t("data em mês/dia com o dia até 12 (12/10 é 10 de dezembro)", !!b3.inicio?.startsWith("2026-12-10T14:00"), { inicio: b3.inicio });
  novo({ dito: { state: "Florida" } }); saiu("2026-12-17T11:50:00-05:00", "Tem hoje, 12/17, às 2 da tarde ET ou às 7 da noite ET. Qual fica melhor?");
  const b4 = await turno("2026-12-17T12:25:00-05:00", "amanhã não posso", { message: ["Sem problema!"] }, { livres: { ...AGENDA, ...dia("2026-12-21", ["13:00", "19:00"]) } });
  t("a antecedência continua valendo quando o lead diz que está fora", doDia(b4.prompt).startsWith("Thursday, December 17: 2:00 PM") && !b4.prompt.includes("\nFriday, December 18:"), doDia(b4.prompt));
  novo({ dito: { state: "Florida" } });
  const b5 = await turno("2026-12-17T11:50:00-05:00", "amanhã não posso", { message: ["Sem problema!"] }, { config: { ...LIGADO, slot_window_days: 1, slot_min_notice_minutes: 2880 }, livres: { ...AGENDA, ...dia("2026-12-19", ["09:00", "13:00"]) } });
  t("e nos horários buscados para depois da volta", b5.prompt.includes("\nSaturday, December 19: 1:00 PM\n"), b5.prompt.slice(-900));

  console.log("\n3) O que não deve gravar");
  novo({ contato: { timezone: "US/Central" } });
  const c = await turno("2026-12-17T11:50:00-05:00", "Houston", { collected_data: { state: "Texas" } });
  t("contato já no fuso certo: nada", c.fuso === -1 && c.log.length === 0);
  novo();
  t("lugar citado de passagem: nada", (await turno("2026-12-17T11:50:00-05:00", "minha irmã mora no Texas", { message: ["E você, mora em qual estado?"] })).fuso === -1);
  novo({ contato: { state: "TX" } });
  t("estado só do formulário, antes de o lead confirmar: nada", (await turno("2026-12-17T11:50:00-05:00", "Oi", { message: ["Em qual estado você mora?"] })).fuso === -1);
  novo();
  const e = await turno("2026-12-17T11:50:00-05:00", "Texas", { collected_data: { state: "Texas" } }, { config: {} });
  t("agente sem as opções: não grava, vê os horários de sempre e o texto de sempre", e.fuso === -1 && doDia(e.prompt).includes("1:00 PM ET (12:00 PM CT)") && e.prompt.includes("2 opções ESPAÇADAS") && !/QUANTO ANTES|ÚLTIMA OFERTA/.test(e.prompt), doDia(e.prompt));

  console.log("\n4) Gravação com problema não derruba nem prende o agendamento");
  novo({ dito: { state: "Texas" } }); putDoFuso = "falha";
  const f = await turno("2026-12-17T11:50:00-05:00", "às 6", marca("2026-12-17T19:00:00-05:00"));
  t("Spark Leads recusou: agendou mesmo assim e registrou a falha", f.agendou >= 0 && f.log.length === 1 && f.log[0].success === false, { agendou: f.agendou, log: f.log });
  novo({ dito: { state: "Texas" } }); putDoFuso = "mudo";
  const inicio = performance.now();
  const f2 = await turno("2026-12-17T11:50:00-05:00", "às 6", marca("2026-12-17T19:00:00-05:00"));
  t("Spark Leads não respondeu: desiste em 5 segundos e agenda", f2.agendou >= 0 && performance.now() - inicio < 12_000, { ms: Math.round(performance.now() - inicio) });
  putDoFuso = "ok";

  console.log("\n5) A conversa inteira, com o contato guardando o que gravamos");
  novo({ contato: { state: "TX" } });
  const d1 = await turno("2026-12-17T10:00:00-05:00", "Oi, quero saber mais", { message: ["Em qual estado você mora?"] });
  const d2 = await turno("2026-12-17T10:05:00-05:00", "Moro na Flórida", { message: ["E com o que você trabalha?"], collected_data: { state: "Florida" } });
  const d3 = await turno("2026-12-17T10:10:00-05:00", "limpeza", { collected_data: { state: "Florida" } });
  t("formulário diz Texas, o lead mora na Flórida: ET a partir da resposta dele", [d1, d2, d3].map((x) => falaEm(x.prompt)).join() === "CT,ET,ET" && contato.timezone === ET, { falou: [d1, d2, d3].map((x) => falaEm(x.prompt)), contato: contato.timezone });
  novo();
  const g1 = await turno("2026-12-17T10:00:00-05:00", "Texas", { collected_data: { state: "Texas" } });
  const g2 = await turno("2026-12-17T10:05:00-05:00", "na verdade me mudei, to na Florida agora", { collected_data: { state: "Florida" } });
  const g3 = await turno("2026-12-17T10:10:00-05:00", "ok", {});
  t("corrigiu de Texas para Flórida: o contato e a conversa acompanham", g1.tz === CT && g2.tz === ET && falaEm(g3.prompt) === "ET" && g3.fuso === -1, { g: [g1.tz, g2.tz, g3.tz], falou: falaEm(g3.prompt) });
  novo({ contato: { timezone: ET } });
  const h1 = await turno("2026-12-17T10:00:00-05:00", "Tennessee", { collected_data: { state: "Tennessee" } });
  const h2 = await turno("2026-12-17T10:05:00-05:00", "ok", {});
  t("Tennessee com o contato em ET: o mesmo fuso nos dois turnos", falaEm(h1.prompt) === "ET" && falaEm(h2.prompt) === "ET" && h1.fuso === -1 && h2.fuso === -1);
  novo();
  await turno("2026-12-17T10:00:00-05:00", "Texas", { collected_data: { state: "Texas" } });
  contato.timezone = "America/Los_Angeles"; // a equipe trocou à mão
  t("a equipe trocou o fuso depois: a troca fica", (await turno("2026-12-17T10:05:00-05:00", "ok", {})).fuso === -1 && contato.timezone === "America/Los_Angeles");
  log = log.map((l) => ({ ...l, contact_id: "OUTRO" }));
  t("o registro de outro contato não conta", (await turno("2026-12-17T10:06:00-05:00", "ok", {})).tz === CT);
  contato.timezone = "America/Los_Angeles"; log = log.map((l) => ({ ...l, contact_id: C, success: false }));
  t("nem o de uma gravação que falhou", (await turno("2026-12-17T10:07:00-05:00", "ok", {})).tz === CT);

  console.log("\n6) A guarda e os turnos sem oferta");
  novo({ dito: { state: "Texas" } });
  const cedo = { message: ["Tenho sexta-feira, 18 de dezembro, às 8 da manhã no seu horário (9 AM ET). Fica bom?"] };
  const certo = { message: ["Tenho hoje, às 6 da noite no seu horário (7 PM ET). Fica bom?"] };
  const i1 = await turno("2026-12-17T16:30:00-05:00", "Texas", [cedo, certo]);
  t("a IA escolheu 8 da manhã no relógio do lead: refaz", i1.chamadas === 2 && contexto(aoModelo[1]).includes("antes das 9 da manhã no horário do lead"), { chamadas: i1.chamadas });
  novo({ dito: { state: "Texas" } });
  t("o lead pediu às 8: não refaz", (await turno("2026-12-17T16:30:00-05:00", "sexta às 8 pode ser", [cedo, certo])).chamadas === 1);
  novo({ dito: { state: "Florida" }, status: "booked" });
  const i3 = await turno("2026-12-17T11:50:00-05:00", "ok, obrigada", {});
  t("conversa já agendada não recebe as 2 opções", i3.chamadas === 0 || !i3.prompt.includes("QUANTO ANTES"), i3.prompt.match(/REUNIÃO O QUANTO ANTES[\s\S]{0,200}/)?.[0]);

  console.log("\n7) \"A primeira\" sai marcada (H142)");
  const pergunta = { message: ["Perfeito! Qual dos dois fica melhor para você?"] };
  const escolheu = async (ia: Linha | Linha[], config?: Linha) => {
    novo({ dito: { state: "Texas" } }); saiu("2026-12-17T11:50:00-05:00", ...ofertas[0][1]);
    return turno("2026-12-17T12:05:00-05:00", "a primeira", ia, config ? { config } : {});
  };
  const j1 = await escolheu([pergunta, marca("2026-12-17T14:00:00-05:00")]);
  t("a IA perguntou de novo qual dos dois: refaz e agenda o escolhido", j1.chamadas === 2 && contexto(aoModelo[1]).includes("JÁ ESCOLHEU: quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET)") && !!j1.inicio?.startsWith("2026-12-17T14:00") && !j1.enviadas.join().includes("Qual dos dois"), { chamadas: j1.chamadas, inicio: j1.inicio, enviadas: j1.enviadas });
  const j2 = await escolheu(pergunta);
  t("insistiu: agenda assim mesmo e confirma ao lead", !!j2.inicio?.startsWith("2026-12-17T14:00") && j2.enviadas.join() === "Combinado! Ficou marcado para hoje, 12/17, às 1 da tarde no seu horário (2 PM ET).", { inicio: j2.inicio, enviadas: j2.enviadas });
  const j3 = await escolheu(pergunta, {});
  t("agente sem a opção ligada: nada muda", j3.agendou === -1 && !j3.prompt.includes("ACABOU DE ESCOLHER") && j3.enviadas.join().includes("Qual dos dois"), { inicio: j3.inicio, enviadas: j3.enviadas });

  // Sábado à noite as duas mais próximas caem na segunda-feira, e "a segunda" era lida como o dia: marcava às 11.
  novo({ dito: { state: "Florida" } });
  saiu("2026-12-19T19:40:00-05:00", "Tem segunda, 12/21, às 11 da manhã ET ou segunda, 12/21, às 6 da noite ET. Qual fica melhor para você?");
  const j4 = await turno("2026-12-19T19:44:00-05:00", "A segunda", marca("2026-12-21T11:00:00-05:00"), { livres: dia("2026-12-21", ["11:00", "18:00", "19:00"]) });
  t("\"a segunda\" com as duas na segunda-feira: marca às 6 da noite", !!j4.inicio?.startsWith("2026-12-21T18:00") && j4.enviadas.join().includes("às 6 da noite"), { inicio: j4.inicio, enviadas: j4.enviadas });

  // Conversa real de 25/11 (outra conta, sem a opção): a oferta foi cortada e saiu só "Sexta funciona sim! Qual fica melhor pra vc?".
  const terceira = async (texto: string) => {
    novo({ dito: { state: "Florida" } });
    for (const [hm, nossa, dele] of [["10:00", "Vamos marcar um horário pra conversar?", "vou ver"], ["10:20", "Qual horário fica melhor pra vc?", "to no trabalho"]]) {
      saiu(`2026-12-17T${hm}:00-05:00`, nossa); entra("inbound", dele, RealDate.parse(`2026-12-17T${hm}:00-05:00`) + 60_000);
    }
    return turno("2026-12-17T12:05:00-05:00", texto, { message: ["Sexta funciona sim!", "Tenho sexta-feira, 18 de dezembro, às 2 da tarde ET ou às 7 da noite ET (horário de Nova York). Qual fica melhor pra vc?"] }, { config: {}, livres: dia("2026-12-18", ["14:00", "19:00"]) });
  };
  const k1 = await terceira("Pode conversar sexta feira é um bom dia ok"), k2 = await terceira("sou casada");
  t("a 3ª oferta para quem está combinando o dia sai inteira", k1.chamadas === 1 && k1.enviadas.join(" ").includes("às 2 da tarde ET ou às 7 da noite ET"), { chamadas: k1.chamadas, enviadas: k1.enviadas });
  t("e para quem falou de outra coisa continua contando como repetida", k2.chamadas === 2 && !k2.enviadas.join(" ").includes("às 2 da tarde"), { chamadas: k2.chamadas, enviadas: k2.enviadas });

  console.log("\n8) O laboratório mostra a mesma agenda da produção");
  const linhas = (prompt: string) => prompt.split("\n").filter((l) => /^(Data\/hora agora|Agora no timezone|REUNIÃO O QUANTO|Ao PROPOR|\d\) |DA SUA ÚLTIMA|Os horários da SUA|O LEAD ACABOU|Inclua a action|O horário que o lead|Só use outros|O lead está em|(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, |### .*(HORÁRIOS|AGENDA|FUSO DO LEAD|FORA|VIAJANDO))/.test(l));
  const noLab = async (texto: string, override?: Linha) => {
    aoModelo = []; respostas = [monta({})];
    const { r, erros } = await calado(async () => (await laboratorio(new NextRequest("http://lab.local/api/agents/test", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ agent_id: BRUNA, message: texto, session_id: "s1", contact_id: C, config_override: override }) }))).json());
    return { prompt: contexto(aoModelo[0]), r: r as { quanto_antes?: string[]; error?: string }, erros };
  };
  const OFERTA = ["2026-12-17T11:50:00-05:00", "Consigo hoje, 12/17.", "Às 2 da tarde ET ou às 6 da noite ET?"] as const;
  const casos: Array<[string, Parameters<typeof novo>[0], readonly string[] | null, string, typeof livres?]> = [
    ["estado dito (Texas)", { dito: { state: "Texas" } }, null, "quero marcar"],
    ["sem estado", {}, null, "quero marcar"],
    ["formulário TX, disse Flórida", { contato: { state: "TX" }, dito: { state: "Florida" } }, null, "ok"],
    ["formulário MT (Mato Grosso)", { contato: { state: "MT" } }, null, "ok"],
    ["contato em CT, Flórida", { contato: { timezone: CT }, dito: { state: "Florida" } }, null, "ok"],
    ["horário já oferecido", { dito: { state: "Florida" } }, OFERTA, "às 2"],
    ["o lead escolheu a primeira", { dito: { state: "Florida" } }, OFERTA, "a primeira"],
    ["escolheu uma que já saiu da agenda", { dito: { state: "Florida" } }, OFERTA, "a primeira", dia("2026-12-17", ["15:00", "18:00"])],
    ["lead viajando, volta amanhã", { dito: { state: "Florida" } }, null, "to viajando, volto amanhã"],
    ["a antecedência esvazia a lista", { dito: { state: "Florida" } }, null, "quero marcar", dia("2026-12-17", ["13:00", "13:30"])],
  ];
  for (const [nome, mundo, antes, texto, agenda] of casos) {
    novo(mundo); if (antes) saiu(antes[0], ...antes.slice(1));
    const prod = linhas((await turno("2026-12-17T12:10:00-05:00", texto, {}, { livres: agenda })).prompt);
    const lab = await noLab(texto);
    const teste = linhas(lab.prompt);
    t(`${nome} (${prod.length} linhas)`, prod.length >= 2 && prod.join("\n") === teste.join("\n"), { soProducao: prod.filter((l) => !teste.includes(l)), soLab: teste.filter((l) => !prod.includes(l)), erro: lab.r.error, erros: lab.erros.slice(0, 2) });
  }
  novo({ dito: { state: "Florida" } });
  await turno("2026-12-17T12:10:00-05:00", "quero marcar", {}, { config: {} });
  const semNada = await noLab("quero marcar");
  t("agente desligado: o laboratório mostra a agenda de sempre", !semNada.prompt.includes("QUANTO ANTES") && doDia(semNada.prompt).includes("1:00 PM"), doDia(semNada.prompt));
  mensagensDoLab = [];
  const provando = await noLab("quero marcar", { preferred_time_slot: "soonest", slot_min_notice_minutes: 300, sync_contact_timezone: true });
  t("e com config_override dá para medir antes de ligar, com a folga pedida", provando.r.quanto_antes?.length === 2 && doDia(provando.prompt).startsWith("Thursday, December 17: 6:00 PM"), { r: provando.r, dia: doDia(provando.prompt) });
  novo({ dito: { state: "Florida" } });
  mensagensDoLab.push({ session_id: "s1", role: "agent", content: "Fechado!", metadata: { actions: [{ type: "book_appointment", start_time: "2026-12-18T14:00:00-05:00" }] }, created_at: new Date(Date.now() - 60_000).toISOString() });
  cfg = { ...base, ...LIGADO };
  t("sessão já agendada não recebe as 2 opções", !(await noLab("ok, obrigada")).prompt.includes("QUANTO ANTES"));

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
