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
import { readFileSync } from "node:fs";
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
  let sessaoDoCliente = "";
  const nh = req("next/headers");
  Object.defineProperty(nh, "cookies", { value: async () => ({ get: (n: string) => (n === "spark_session" && sessaoDoCliente ? { value: sessaoDoCliente } : undefined), getAll: () => [], set() {} }), configurable: true, writable: true });
  const { GHLClient } = await import("@/lib/ghl/client");
  const { assinarTokenAlves, ALVES_COOKIE, ALVES_LOCATION_ID: LOC } = await import("@/lib/alves-lab/auth");
  const { NextRequest } = req("next/server");

  // --- o mundo ---
  let cfg: Linha = {}, conv: Linha = {}, contato: Linha = {}, livres: Record<string, { slots: string[] }> = {};
  let historico: Linha[] = [], log: Linha[] = [], mensagensDoLab: Linha[] = [], sessao: Linha = {};
  let passos: Passo[] = [], aoModelo: string[] = [], respostas: Linha[] = [];
  let corpo = "", claimou = false, reunioes: Linha[] = [], conversas: Linha[] = [];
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
    if (p.startsWith("/conversations/search")) return { conversations: conversas };
    if (p.endsWith("/appointments")) return { events: reunioes };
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
      rows = tabelas(tabela).filter((l) => [...url.searchParams].every(([k, v]) => !(k in l) || (v.startsWith("eq.") ? String(l[k]) === v.slice(3) : !v.startsWith("gte.") || String(l[k]) >= v.slice(4))));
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
  const entra = (direction: string, body: string, quando: number, source = "app") => {
    historico.unshift({ id: `h${++n}`, direction, body, dateAdded: new Date(quando).toISOString(), messageType: "TYPE_WHATSAPP", source });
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
    const [das1, das6] = ["quinta-feira, 17 de dezembro, às 1 da tarde no seu horário (2 PM ET)", "quinta-feira, 17 de dezembro, às 6 da noite no seu horário (7 PM ET)"];
    // H142: ligadas por "ou", a oferta tem ordem; em lista fica o lembrete.
    const lembra = nome === "lista com marcador" ? `DA SUA ÚLTIMA OFERTA ainda está livre: ${das1}; ${das6}` : `- 1ª opção ("a primeira") = ${das1}, start_time 2026-12-17T14:00:00-05:00\n- 2ª opção ("a segunda") = ${das6}, start_time 2026-12-17T19:00:00-05:00\nSe ele escolheu um dos dois, agende exatamente esse`;
    t("e o modelo lê a última oferta, porque as mais próximas já são outras", b.prompt.includes("1) quinta-feira, 17 de dezembro, às 1:30 da tarde no seu horário (2:30 PM ET)") && b.prompt.includes(lembra), b.prompt.match(/(SUA ÚLTIMA MENSAGEM|REUNIÃO O QUANTO ANTES)[\s\S]{0,700}/)?.[0]);
    t("o fuso é gravado ANTES do agendamento", b.fuso >= 0 && b.fuso < b.agendou, passos.map((s) => `${s.m} ${s.p}`));
  }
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

  // H142: reunião marcada na mão pela equipe. O horário dela saiu da agenda, e a IA dizia ao lead que
  // "a primeira" já não dava. (O histórico do lead fica 5 min em memória: o relógio aqui só anda.)
  const semAs14 = { ...AGENDA, ...dia("2026-12-18", ["09:00", "10:00", "19:00"]) };
  const daSexta = "Tem amanhã, 12/18, às 2 da tarde ET ou às 7 da noite ET. Qual fica melhor?";
  const naSexta = async (quando: string, marcadas: Linha[], agenda: typeof livres) => {
    reunioes = marcadas; novo({ dito: { state: "Florida" } }); saiu("2026-12-17T16:40:00-05:00", daSexta);
    const config = { ...LIGADO, lead_history_config: { enabled: true, messages_count: 20, include_notes: false, include_opportunities: false, include_tags: false } };
    const r = await turno(quando, "a primeira, tá confirmado?", {}, { livres: agenda, config });
    return { chamadas: r.chamadas, ordem: r.prompt.match(/SUA ÚLTIMA MENSAGEM[\s\S]{0,300}/)?.[0] ?? null, quantoAntes: r.prompt.includes("QUANTO ANTES") };
  };
  const j0 = await naSexta("2026-12-17T17:00:00-05:00", [], semAs14);
  const j1 = await naSexta("2026-12-17T17:10:00-05:00", [{ id: "ap9", startTime: "2026-12-18T14:00:00-05:00", title: "Zoom - Ana", appointmentStatus: "confirmed" }], semAs14);
  t("a equipe já marcou na mão: nem ordem nem as 2 opções", !!j0.ordem?.includes('- 1ª opção ("a primeira") = já não está livre') && j1.chamadas === 1 && j1.ordem === null && !j1.quantoAntes, { j0, j1 });
  const j3 = await naSexta("2026-12-17T17:20:00-05:00", [{ id: "ap8", startTime: "2026-12-10T14:00:00-05:00", title: "Zoom - Ana", appointmentStatus: "showed" }], AGENDA);
  t("reunião que já passou não conta", !!j3.ordem?.includes('- 1ª opção ("a primeira") = sexta-feira, 18 de dezembro, às 2 da tarde ET') && j3.quantoAntes, j3);
  reunioes = [];
  // Ele escreveu "a segunda" lendo a 1ª oferta; a 2ª saiu 10 segundos depois da mensagem dele.
  novo({ dito: { state: "Florida" } }); saiu("2026-12-17T12:50:00-05:00", "Tem hoje, 12/17, às 5 da tarde ET ou às 6 da noite ET. Qual fica melhor?");
  entra("inbound", "oi", RealDate.parse("2026-12-17T12:59:00-05:00")); saiu("2026-12-17T12:59:40-05:00", "Tem hoje, 12/17, às 7 da noite ET ou às 9 da noite ET. Qual fica melhor?");
  const j2 = (await turno("2026-12-17T13:00:00-05:00", "a segunda", {})).prompt;
  t("oferta nossa que saiu depois da mensagem dele não conta", j2.includes('- 2ª opção ("a segunda") = quinta-feira, 17 de dezembro, às 6 da noite ET'), j2.match(/SUA ÚLTIMA MENSAGEM[\s\S]{0,300}/)?.[0]);

  console.log("\n7) O laboratório mostra a mesma agenda da produção");
  const linhas = (prompt: string) => prompt.split("\n").filter((l) => /^(Data\/hora agora|Agora no timezone|REUNIÃO O QUANTO|Ao PROPOR|\d\) |SUA ÚLTIMA MENSAGEM|- (\"a |[12]ª opção)|Se ele escolheu|DA SUA ÚLTIMA|Os horários da SUA|Só use outros|O lead está em|(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, |### .*(HORÁRIOS|AGENDA|FUSO DO LEAD|FORA|VIAJANDO))/.test(l));
  const noLab = async (texto: string, override?: Linha, ia: Linha[] = [{}]) => {
    aoModelo = []; respostas = ia.map(monta);
    const { r, erros } = await calado(async () => (await laboratorio(new NextRequest("http://lab.local/api/agents/test", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ agent_id: BRUNA, message: texto, session_id: "s1", contact_id: C, config_override: override }) }))).json());
    return { prompt: contexto(aoModelo[0]), r: r as { quanto_antes?: string[]; error?: string; response?: { actions?: Linha[]; message?: string[] }; agenda_guard?: { agendamento_retirado: boolean } }, erros };
  };
  // H145: para a Califórnia a lista começa às 9 ET, 6 da manhã de lá, e a oferta foi 11 da manhã ou 4 da tarde dela.
  const daCalifornia = () => { novo({ dito: { state: "California" } }); saiu("2026-12-17T17:20:00-05:00", "Tem amanhã, 12/18, às 11 da manhã no seu horário (2 PM ET) ou às 4 da tarde no seu horário (7 PM ET). Qual fica melhor?"); };
  const [doTopo, aPrimeira] = [marca("2026-12-18T09:00:00-05:00"), marca("2026-12-18T14:00:00-05:00")];
  daCalifornia();
  const k1 = await turno("2026-12-17T17:30:00-05:00", "a primeira", [doTopo, aPrimeira]);
  t("ia marcar o primeiro horário da lista: refaz e marca o que o lead leu", k1.chamadas === 2 && !!k1.inicio?.startsWith("2026-12-18T14:00") && contexto(aoModelo[1]).includes("esse horário o lead não leu nem pediu"), { chamadas: k1.chamadas, inicio: k1.inicio, erros: k1.erros });
  t("e o prompt avisa que a 1ª opção não é a primeira da lista", k1.prompt.includes('(a 1ª opção dele NÃO é o primeiro horário da lista acima):\n- 1ª opção ("a primeira") = sexta-feira, 18 de dezembro, às 11 da manhã no seu horário (2 PM ET)'), k1.prompt.match(/SUA ÚLTIMA MENSAGEM[\s\S]{0,300}/)?.[0]);
  daCalifornia();
  const k2 = await turno("2026-12-17T17:40:00-05:00", "a primeira", doTopo);
  t("insistiu: nada na agenda, e o lead recebe as duas para escolher", k2.agendou === -1 && k2.enviadas.length === 1 && k2.enviadas[0].startsWith("Só para eu marcar certinho: qual fica melhor, ") && k2.enviadas[0].includes("às 11 da manhã no seu horário (2 PM ET) ou "), { inicio: k2.inicio, enviadas: k2.enviadas });
  daCalifornia();
  const k3 = (await noLab("a primeira", undefined, [doTopo])).r;
  t("e no laboratório igual", k3.response?.actions?.length === 0 && !!k3.agenda_guard?.agendamento_retirado && !!k3.response.message?.[0].startsWith("Só para eu marcar certinho"), k3);
  // Respondeu citando a oferta: as horas e o "ET" da citação são nossos, não dele.
  const citando = "↩️ Reply menssage: Tem amanhã, 12/18, às 11 da manhã no seu horário (2 PM ET) ou às 4 da tarde no seu horário (7 PM ET). Qual fica melhor?\n➡️ Message: a primeira";
  daCalifornia();
  const k5 = await turno("2026-12-17T17:45:00-05:00", citando, marca("2026-12-18T11:00:00-05:00"));
  daCalifornia();
  const k6 = (await noLab(citando, undefined, [marca("2026-12-18T11:00:00-05:00")])).r;
  t("citou a nossa oferta: a hora da citação não é pedido dele, nem na produção nem no laboratório", k5.agendou === -1 && !!k5.enviadas[0]?.startsWith("Só para eu marcar certinho") && !!k6.agenda_guard?.agendamento_retirado, { k5: k5.enviadas, k6 });
  daCalifornia();
  const k4 = await turno("2026-12-17T17:50:00-05:00", "sexta às 7 da manhã pode?", marca("2026-12-18T10:00:00-05:00"));
  t("ele pediu a hora: marca direto", k4.chamadas === 1 && !!k4.inicio?.startsWith("2026-12-18T10:00"), { chamadas: k4.chamadas, inicio: k4.inicio });
  const OFERTA = ["2026-12-17T11:50:00-05:00", "Consigo hoje, 12/17.", "Às 2 da tarde ET ou às 6 da noite ET?"] as const;
  const casos: Array<[string, Parameters<typeof novo>[0], readonly string[] | null, string, typeof livres?]> = [
    ["estado dito (Texas)", { dito: { state: "Texas" } }, null, "quero marcar"],
    ["sem estado", {}, null, "quero marcar"],
    ["formulário TX, disse Flórida", { contato: { state: "TX" }, dito: { state: "Florida" } }, null, "ok"],
    ["formulário MT (Mato Grosso)", { contato: { state: "MT" } }, null, "ok"],
    ["contato em CT, Flórida", { contato: { timezone: CT }, dito: { state: "Florida" } }, null, "ok"],
    ["horário já oferecido", { dito: { state: "Florida" } }, OFERTA, "às 2"],
    ["citou a nossa oferta", { dito: { state: "Florida" } }, OFERTA, "↩️ Reply menssage: Às 2 da tarde ET ou às 6 da noite ET?\n➡️ Message: a segunda"],
    ["citou outra mensagem nossa", { dito: { state: "Florida" } }, OFERTA, "↩️ Reply menssage: Você prefere por Zoom ou por ligação?\n➡️ Message: a primeira"],
    ["lead viajando, volta amanhã", { dito: { state: "Florida" } }, null, "to viajando, volto amanhã"],
    ["a antecedência esvazia a lista", { dito: { state: "Florida" } }, null, "quero marcar", dia("2026-12-17", ["13:00", "13:30"])],
  ];
  novo({ dito: { state: "Florida" } });
  saiu("2026-12-16T15:00:00-05:00", "Oi, Ana! Conseguiu ver minha mensagem?"); saiu("2026-12-17T11:50:00-05:00", "Consigo amanhã às 10 da manhã ET ou hoje às 6 da noite ET. Qual fica melhor?");
  const deDoisDias = [(await turno("2026-12-17T12:05:00-05:00", "a primeira", {})).prompt, (await noLab("a primeira")).prompt];
  t("bolhas de dias diferentes: \"amanhã\" conta do dia em que saiu, nos dois", deDoisDias.every((p) => p.includes('- 1ª opção ("a primeira") = sexta-feira, 18 de dezembro, às 10 da manhã ET, start_time 2026-12-18T10:00:00-05:00\n- 2ª opção ("a segunda") = quinta-feira, 17 de dezembro, às 6 da noite ET, start_time 2026-12-17T18:00:00-05:00')), deDoisDias.map((p) => p.match(/(SUA ÚLTIMA MENSAGEM|DA SUA ÚLTIMA)[\s\S]{0,260}/)?.[0]));
  for (const [nome, mundo, antes, texto, agenda] of casos) {
    novo(mundo); if (antes) saiu(antes[0], ...antes.slice(1));
    const prod = linhas((await turno("2026-12-17T12:10:00-05:00", texto, {}, { livres: agenda })).prompt);
    const lab = await noLab(texto);
    const teste = linhas(lab.prompt);
    if (antes) t(`${nome}: ${texto.includes("por ligação") ? "sem" : "com"} a ordem da oferta`, teste.some((l) => l.startsWith('- 2ª opção ("a segunda") = ')) !== texto.includes("por ligação"), teste);
    t(`${nome} (${prod.length} linhas)`, prod.length >= 2 && prod.join("\n") === teste.join("\n"), { soProducao: prod.filter((l) => !teste.includes(l)), soLab: teste.filter((l) => !prod.includes(l)), erro: lab.r.error, erros: lab.erros.slice(0, 2) });
  }
  novo({ dito: { state: "Florida" } });
  await turno("2026-12-17T12:10:00-05:00", "quero marcar", {}, { config: {} });
  const semNada = await noLab("quero marcar");
  t("agente desligado: o laboratório mostra a agenda de sempre", !semNada.prompt.includes("QUANTO ANTES") && doDia(semNada.prompt).includes("1:00 PM"), doDia(semNada.prompt));
  mensagensDoLab = [];
  const provando = await noLab("quero marcar", { preferred_time_slot: "soonest", slot_min_notice_minutes: 300, sync_contact_timezone: true });
  t("e com config_override dá para medir antes de ligar, com a folga pedida", provando.r.quanto_antes?.length === 2 && doDia(provando.prompt).startsWith("Thursday, December 17: 6:00 PM"), { r: provando.r, dia: doDia(provando.prompt) });
  const EM_TESTE = "TEXTO EM TESTE\n- uma";
  const provaTexto = await noLab("quero marcar", { preferred_time_slot: "soonest", como_propor: EM_TESTE });
  t("como_propor troca só o texto de como propor, no mesmo lugar", provaTexto.prompt.includes(`\n\n${EM_TESTE}\nCopie da lista o dia da semana`) && !provaTexto.prompt.includes("QUANTO ANTES") && doDia(provaTexto.prompt) === doDia((await noLab("quero marcar", { preferred_time_slot: "soonest" })).prompt), provaTexto.prompt.slice(-1500));
  const { SignJWT } = req("jose") as typeof import("jose");
  sessaoDoCliente = await new SignJWT({ userId: "u-cliente", companyId: "fake", locationId: LOC, locationName: "x", isAdmin: false }).setProtectedHeader({ alg: "HS256" }).setExpirationTime(4102444800).sign(new TextEncoder().encode("fake"));
  const doCliente = await noLab("quero marcar", { preferred_time_slot: "soonest", como_propor: EM_TESTE });
  sessaoDoCliente = "";
  t("quem não é do laboratório nem admin não troca nada", doCliente.prompt.includes("HORÁRIOS DISPONÍVEIS") && !doCliente.prompt.includes("TEXTO EM TESTE"), { p: doCliente.prompt.slice(-600), r: doCliente.r });
  t("a produção não tem como receber esse texto", !readFileSync("src/lib/queue/queue-processor.ts", "utf-8").includes("comoProporLab"));
  novo({ dito: { state: "Florida" } });
  mensagensDoLab.push({ session_id: "s1", role: "agent", content: "Fechado!", metadata: { actions: [{ type: "book_appointment", start_time: "2026-12-18T14:00:00-05:00" }] }, created_at: new Date(Date.now() - 60_000).toISOString() });
  cfg = { ...base, ...LIGADO };
  t("sessão já agendada não recebe as 2 opções", !(await noLab("ok, obrigada")).prompt.includes("QUANTO ANTES"));

  console.log("\n8) H146: com a oferta já feita duas vezes, a terceira só chega a quem está combinando o horário");
  const DE_NOVO = "Tem hoje, 12/17, às 6 da noite ET ou às 7 da noite ET. Qual fica melhor?", OUTRA = "Tem amanhã, 12/18, às 2 da tarde ET ou às 7 da noite ET. Qual fica melhor?";
  // O modelo escreve a data por extenso; quem passa para mês/dia é o sistema, na saída.
  const daIA = (b: string) => b.replace("hoje, 12/17", "quinta-feira, 17 de dezembro").replace("amanhã, 12/18", "sexta-feira, 18 de dezembro");
  const ESTADO = "Em qual estado você mora?";
  const disse = (em: string, texto: string) => {
    entra("inbound", texto, RealDate.parse(em));
    mensagensDoLab.push({ session_id: "s1", role: "user", content: texto, metadata: null, created_at: new Date(RealDate.parse(em)).toISOString() });
  };
  const duasVezes = () => {
    novo({ dito: { state: "Florida" } }); saiu("2026-12-17T14:00:00-05:00", ESTADO, DE_NOVO);
    disse("2026-12-17T14:05:00-05:00", "tenho 2 filhos");
    saiu("2026-12-17T14:06:00-05:00", `Proteger os dois é motivo de sobra. ${ESTADO}`, DE_NOVO);
  };
  const citou = (texto: string) => `↩️ Reply menssage: ${DE_NOVO}\n➡️ Message: ${texto}`;
  const depoisLeu = (...falas: string[]) => () => falas.forEach((f, i) => { disse(`2026-12-17T14:07:${i}0-05:00`, "esse não dá"); saiu(`2026-12-17T14:07:${i}5-05:00`, f); });
  const CUSTO = ["Não tem custo nenhum.", DE_NOVO], COM_ESTADO = [`Sem problema! ${ESTADO}`, OUTRA];
  const turnos: Array<[string, string, string[][], number, string, (() => void)?]> = [
    ["\"hoje não consigo\": lê a oferta nova", "hoje não consigo", [["Sem problema!", OUTRA]], 1, `Sem problema!|${OUTRA}`],
    ["\"às 8\": lê que esse não tem e o que tem", "às 8", [["Às 8 não tenho.", OUTRA]], 1, `Às 8 não tenho.|${OUTRA}`],
    ["citou a oferta e combinou", citou("hoje não consigo"), [["Sem problema!", OUTRA]], 1, `Sem problema!|${OUTRA}`],
    ["combinando, o estado pela 3ª vez ainda faz refazer, e a versão sem ele passa com a oferta", "hoje não consigo", [COM_ESTADO, ["Tranquilo!", OUTRA]], 2, `Tranquilo!|${OUTRA}`],
    ["insistiu no estado: sai só a pergunta do estado", "hoje não consigo", [COM_ESTADO], 2, `Sem problema!|${OUTRA}`],
    ["perguntou o custo e a IA só respondeu", "tem algum custo?", [["Não tem custo nenhum."]], 1, "Não tem custo nenhum."],
    ["perguntou o custo: refaz, e a terceira oferta sai com o fecho dela", "tem algum custo?", [CUSTO], 2, "Não tem custo nenhum."],
    ["o horário citado na resposta é nosso, não dele", citou("tem algum custo?"), [CUSTO], 2, "Não tem custo nenhum."],
    ["recusou os dois e a IA ia oferecer os mesmos: refaz com outros", "nenhum dos dois", [["Entendi.", DE_NOVO], ["Entendi.", OUTRA]], 2, `Entendi.|${OUTRA}`],
    ["insistiu nos mesmos: sai inteira, porque \"Entendi.\" sozinho não leva a nada", "nenhum dos dois", [["Entendi.", DE_NOVO]], 2, `Entendi.|${DE_NOVO}`],
    ["o turno refeito veio falando do lead: fica o rascunho", "nenhum dos dois", [["Entendi.", DE_NOVO], ["O lead disse \"nenhum dos dois\". Preciso perguntar qual horário prefere."]], 3, `Entendi.|${DE_NOVO}`],
    ["o turno refeito só fez a pergunta de novo, sem a oferta: fica o rascunho", "nenhum dos dois", [["Entendi.", DE_NOVO], ["Entendi.", "Qual fica melhor pra você?"]], 2, `Entendi.|${DE_NOVO}`],
    ["a oferta saiu numa bolha e \"uns 30 minutos\" na outra: \"nenhum dos dois\" responde à oferta", "nenhum dos dois", [["Entendi.", OUTRA]], 1, `Entendi.|${OUTRA}`, () => saiu("2026-12-17T14:06:30-05:00", "É rapidinho, uns 30 minutos.")],
    ["adiou: não lê a oferta de novo", "vou pensar e te falo amanhã", [["Tranquilo!", DE_NOVO]], 2, "Tranquilo!"],
    ["já leu os mesmos 3 vezes e a IA insiste: aí sai só \"Entendi.\"", "nenhum dos dois", [["Entendi.", DE_NOVO]], 2, "Entendi.", depoisLeu(DE_NOVO)],
    ["mas a oferta nova ainda sai", "nenhum dos dois", [["Entendi.", OUTRA]], 1, `Entendi.|${OUTRA}`, depoisLeu(DE_NOVO, DE_NOVO)],
    ["a oferta antiga de volta não é novidade: refaz com a que ele não leu", "nenhum dos dois", [["Entendi.", DE_NOVO], ["Entendi.", OUTRA.replace("às 2 da tarde", "às 9 da manhã")]], 2, `Entendi.|${OUTRA.replace("às 2 da tarde", "às 9 da manhã")}`, depoisLeu(OUTRA)],
  ];
  for (const [nome, texto, falas, chamadas, saida, depois] of turnos) {
    const ia = falas.map((f) => ({ message: f.map(daIA) }));
    const antes = () => { duasVezes(); depois?.(); };
    antes();
    const l1 = await turno("2026-12-17T14:10:00-05:00", texto, ia);
    t(nome, l1.chamadas === chamadas && l1.enviadas.join("|") === saida, { chamadas: l1.chamadas, enviadas: l1.enviadas, erros: l1.erros });
    const desfecho = falas[0].length < 2 ? [] : chamadas < 2 ? ["released"] : [saida === falas[0].join("|") ? "kept" : falas[1] && saida === falas[1].join("|") ? "regenerated" : "stripped"];
    const mesmos = falas[0].includes(DE_NOVO) && texto === "nenhum dos dois";
    const registros = log.filter((x) => String(x.action_type).startsWith("turn_repeat_")) as Array<{ action_type: string; action_payload: Linha }>;
    t(`  o registro: ${desfecho[0] ?? "nenhum"}`, registros.map((x) => x.action_type).join() === desfecho.map((d) => `turn_repeat_${d}`).join() && registros.every(({ action_payload: p }) => p.rascunho === ia[0].message.join("\n") && p.mesma_oferta === mesmos && !!p.matched && Number(p.occurrences) >= 2), registros);
    const refeito = [aoModelo[1] ?? ""];
    antes();
    const l2 = (await noLab(texto, undefined, ia)).r;
    t("  e no laboratório igual", aoModelo.length === chamadas && l2.response?.message?.join("|") === saida, { chamadas: aoModelo.length, r: l2 });
    if (chamadas < 2) continue;
    refeito.push(aoModelo[1]);
    t(`  o recado é o ${mesmos ? "da mesma oferta" : "de sempre"}, nos dois`, refeito.every((p) => p.includes("repetia a oferta de horário") === mesmos && p.includes("PROIBIDO perguntar de novo") === !mesmos));
  }

  console.log("\n9) H147: a IA escreveu o raciocínio no lugar da mensagem");
  const PENSOU = "O lead disse \"sábado\" sem especificar o horário. Vou perguntar qual prefere.", FALOU = "No sábado, qual horário fica melhor para você?";
  for (const [nome, falas, saida] of [["refaz, e a pessoa lê só a pergunta", [PENSOU, FALOU], FALOU], ["insistiu: sai o primeiro, e o turno não fica mudo", [PENSOU], PENSOU]] as const) {
    novo({ dito: { state: "Florida" } });
    const r1 = await turno("2026-12-17T14:10:00-05:00", "sábado", falas.map((f) => ({ message: [f] })));
    t(nome, r1.chamadas === 2 && r1.enviadas.join("|") === saida, { chamadas: r1.chamadas, enviadas: r1.enviadas, erros: r1.erros });
    novo({ dito: { state: "Florida" } });
    const r2 = (await noLab("sábado", undefined, falas.map((f) => ({ message: [f] })))).r;
    t("  e no laboratório igual", aoModelo.length === 2 && r2.response?.message?.join("|") === saida, { chamadas: aoModelo.length, r: r2 });
  }

  console.log("\n10) H156: quem já tem reunião");
  // Sexta às 2 da tarde do Texas (3 PM ET). A confirmação sai pela automação, no relógio dele, e a conta a copia no WhatsApp.
  const { invalidateLeadHistoryCache } = await import("@/lib/queue/lead-history");
  const SEXTA_15 = "2026-12-18T15:00:00-05:00", SEXTA_14 = "2026-12-18T14:00:00-05:00", SEXTA_19 = "2026-12-18T19:00:00-05:00";
  const NO_CRM = [{ id: "ap7", calendarId: CAL, startTime: SEXTA_15, title: "Zoom - Ana", appointmentStatus: "confirmed" }];
  const CONFIRMOU = "Olá Ana! Gostaria de confirmar nosso encontro agendado para: 12/18/2026 2:00 PM *no seu fuso horário!*";
  const FECHOU = "Fechado, Ana! Sexta-feira, 12/18, às 2 da tarde no seu horário (3 PM ET). A confirmação chega por aqui.";
  const EQUIPE_SEGURA = { ...LIGADO, handoff_policy: { enabled: true, skip_if_human_replied_within_minutes: 60 }, lead_history_config: { enabled: true, messages_count: 30, include_notes: false, include_opportunities: false, include_tags: false }, post_booking: { behavior: "continue_until_appointment", handoff_message: "", allow_reschedule: true } };
  interface Cena { marcadas?: Linha[]; status?: string; marcouHa?: number; repetiuHa?: number; estado?: string; pausada?: boolean; semCopia?: boolean; livres?: typeof livres; config?: Linha }
  const comReuniao = ({ marcadas = NO_CRM, status = "booked", marcouHa, repetiuHa, estado = "Texas", pausada, semCopia }: Cena = {}) => {
    invalidateLeadHistoryCache(C); reunioes = marcadas; conversas = [{ id: "conv-1" }];
    novo({ contato: { timezone: estado === "Texas" ? CT : ET }, dito: { state: estado }, status });
    if (pausada) Object.assign(conv, { ai_paused_at: "2026-12-17T10:00:00.000Z", ai_paused_reason: "auto_pause:human_message" });
    saiu("2026-12-17T14:00:00-05:00", FECHOU);
    log.push({ agent_id: BRUNA, location_id: LOC, contact_id: C, action_type: "send_message", success: true, action_payload: { message: [FECHOU] }, created_at: "2026-12-17T19:00:00.000Z" });
    for (const [ha, mode] of [[marcouHa, undefined], [repetiuHa, "idempotent_noop"]] as const)
      if (ha) log.push({ agent_id: BRUNA, location_id: LOC, contact_id: C, action_type: "book_appointment", success: true, action_payload: { start_time: SEXTA_15, mode }, created_at: new Date(RealDate.parse("2026-12-17T14:10:00-05:00") - ha * 60_000).toISOString() });
    entra("outbound", CONFIRMOU, RealDate.parse("2026-12-17T14:00:20-05:00"), "workflow");
    if (!semCopia) saiu("2026-12-17T14:00:22-05:00", CONFIRMOU);
  };
  const daIa = (message: string[], start_time?: string, type = "book_appointment"): Linha => ({ message, conversation_status: "booked", actions: start_time ? [{ type, start_time, calendar_id: CAL, title: "Zoom - Ana" }] : [] });
  const noDia = (hora: string, et: string) => `Ana, sua reunião está marcada para sexta-feira, 18 de dezembro, às ${hora} no seu horário (${et} ET).`;
  const [CERTA, ERRADA] = [noDia("2 da tarde", "3 PM"), noDia("1 da tarde", "2 PM")];
  const SAI = CERTA.replace("sexta-feira, 18 de dezembro", "amanhã, 12/18"), TROCADA = "Deixa eu confirmar esse horário na agenda e já te retorno pra fechar, tá? 🙏";
  // Agenda que aceita vários por horário (Alves Cury): o da reunião continua livre.
  const VARIOS = { ...AGENDA, ...dia("2026-12-18", ["09:00", "10:00", "14:00", "15:00", "19:00"]) };
  const comOk = async (texto: string, ia: Linha | Linha[], p: Cena = {}) => {
    comReuniao(p);
    const antes = log.length, config = { ...EQUIPE_SEGURA, ...p.config };
    const r = await turno("2026-12-17T14:10:00-05:00", texto, ia, { config, livres: p.livres });
    const APTS = "/calendars/events/appointments", agenda = passos.filter((s) => s.p.startsWith(APTS)).map((s) => `${s.m}${s.p.slice(APTS.length)} ${s.b?.startTime ?? ""}`);
    const registro = log.slice(antes).filter((l) => /appointment|false_booking|should_respond/.test(String(l.action_type))).map((l) => `${l.action_type}:${(l.action_payload as Linha)?.mode ?? ""}`);
    comReuniao(p); cfg = { ...base, ...config };
    const l = await noLab(texto, undefined, [ia].flat());
    return { ...r, agenda, registro, lab: { prompt: l.prompt, saiu: l.r.response?.message?.join("|"), acoes: l.r.response?.actions?.map((x) => x.start_time), erros: l.erros, erro: l.r.error } };
  };
  type Visto = Awaited<ReturnType<typeof comOk>>;
  const ver = (x: Visto) => ({ enviadas: x.enviadas, agenda: x.agenda, registro: x.registro, chamadas: x.chamadas, erros: x.erros, lab: { ...x.lab, prompt: undefined } });
  const saiuNosDois = (x: Visto, texto: string) => x.enviadas.join("|") === texto && x.lab.saiu === texto;
  const LINHA = "ESTE LEAD JÁ TEM REUNIÃO: sexta-feira, 18 de dezembro, às 2 da tarde no seu horário (3 PM ET).";
  {
    const r = await comOk("Ok", daIa([ERRADA], SEXTA_14));
    t("🔴 'Ok' 10 minutos depois da confirmação: a IA responde", r.chamadas === 1, ver(r));
    const anotada = CONFIRMOU.replace("2:00 PM", "2:00 PM CT (3:00 PM ET)");
    t("🔴 lê a reunião ao lado da lista e a confirmação com o fuso, na produção e no laboratório", [r.prompt, r.lab.prompt].every((p) => p.includes(LINHA) && p.includes(anotada)), r.prompt.match(/ESTE LEAD JÁ[^\n]*|Olá Ana![^\n]*/g));
    t("🔴 a hora errada sai certa, e a reunião não muda, nos dois", saiuNosDois(r, SAI) && r.agenda.length === 0 && r.lab.acoes?.length === 0, ver(r));
    const soTexto = await comOk("Ok", daIa([ERRADA]));
    t("🔴 e sem ação nenhuma também", saiuNosDois(soTexto, SAI), ver(soTexto));
  }
  {
    const r = await comOk("👍", daIa([CERTA]));
    t("🔴 'está marcada' sem agendar nada: é verdade, e sai", saiuNosDois(r, SAI) && r.registro.length === 0, ver(r));
    const semReuniao = await comOk("👍", daIa([ERRADA]), { marcadas: [], status: "active" });
    t("e sem reunião nenhuma, continua trocada", saiuNosDois(semReuniao, TROCADA) && semReuniao.registro.join() === "false_booking_claim_blocked:", ver(semReuniao));
    const SEM_HORA = "Tá confirmado, Ana!";
    t("🔴 'tá confirmado' sem hora, para um 👍: sai", saiuNosDois(await comOk("👍", daIa([SEM_HORA])), SEM_HORA));
    t("🔴 e para quem pediu outro dia: troca", saiuNosDois(await comOk("dia 30 então", daIa([SEM_HORA])), TROCADA));
    const florida = await comOk("Ok", daIa(["Sua reunião está marcada para sexta-feira, 18 de dezembro, às 3 da tarde."]), { estado: "Florida" });
    t("🔴 lead no fuso da conta, sem fuso no texto: sai", saiuNosDois(florida, "Sua reunião está marcada para amanhã, 12/18, às 3 da tarde."), ver(florida));
    const semEstado = await comOk("Ok", daIa(["Sua reunião está marcada para sexta-feira, 18 de dezembro, às 3 da tarde."]), { estado: "" });
    t("🔴 e lead sem estado conhecido: vale a hora da conta", saiuNosDois(semEstado, "Sua reunião está marcada para amanhã, 12/18, às 3 da tarde."), ver(semEstado));
  }
  {
    // Jussara, 08/11 e 20/12: quem marcou foi o lead, pelo link, no meio da conversa. A hora sumiu da lista porque é a dele.
    const PELO_LINK: Cena = { status: "active", estado: "Florida", semCopia: true };
    for (const [texto, falas] of [
      ["Sim, confirmado.", ["Sua reunião já tá marcada pra sexta, 18 de dezembro, às 3 PM (ET) 🎉"]],
      ["Não", ["Perfeito, Ana 😊", "Você já tem uma reunião marcada pra sexta-feira, 18 de dezembro, às 3 da tarde (ET)"]],
      ["Perfeito !", ["Combinado, te espero na sexta, 18 de dezembro, às 3 PM (ET)", "Enquanto isso, me fala: qual ano você nasceu?"]],
    ] as Array<[string, string[]]>) {
      const r = await comOk(texto, daIa(falas), PELO_LINK), sai = falas.join("|").replace(/sexta(?:-feira)?, 18 de dezembro/, "amanhã, 12/18");
      t(`🔴 marcou pelo link e disse "${texto}": sai a reunião dele, sem refazer nem oferecer outra`, r.chamadas === 1 && r.agenda.length === 0 && saiuNosDois(r, sai), ver(r));
    }
    const outra = await comOk("Não", [daIa(["Tenho sexta, 18 de dezembro, às 4 PM (ET)."]), daIa(["Combinado!"])], PELO_LINK);
    t("e hora que não é a dele nem está livre: refaz, como sempre", outra.chamadas === 2, ver(outra));
  }
  {
    for (const tipo of ["book_appointment", "reschedule_appointment"]) {
      const r = await comOk("Ok", daIa([CERTA], SEXTA_15, tipo), { livres: VARIOS });
      t(`🔴 repetiu a reunião que existe (${tipo}): nada na agenda, e a frase sai`, r.agenda.length === 0 && saiuNosDois(r, SAI) && r.registro.join() === `${tipo}:idempotent_noop`, ver(r));
    }
    // O CRM ainda não devolve a que a IA acabou de marcar. A conversa pode nem ter ficado como "booked".
    const NOVA = { marcadas: [], marcouHa: 9, livres: VARIOS, status: "active" };
    const nova = await comOk("Ok", daIa([CERTA], SEXTA_15), NOVA), movida = await comOk("Ok", daIa([ERRADA], SEXTA_14), NOVA);
    t("🔴 marcada há 9 minutos e ainda fora do CRM: não vira a segunda", nova.agenda.length === 0 && nova.enviadas.join("|") === SAI && nova.prompt.includes(LINHA), ver(nova));
    t("🔴 nem com a hora errada", movida.agenda.length === 0 && movida.enviadas.join("|") === SAI, ver(movida));
    const [velha, repetida] = [await comOk("Ok", daIa(["Combinado!"]), { ...NOVA, marcouHa: 16 }), await comOk("Ok", daIa(["Combinado!"]), { ...NOVA, marcouHa: 16, repetiuHa: 5 })];
    t("depois de 15 minutos vale o CRM, mesmo que a IA tenha repetido no meio", ![velha, repetida].some((x) => x.prompt.includes("JÁ TEM REUNIÃO")) && velha.chamadas + repetida.chamadas === 2, [ver(velha), ver(repetida)]);
  }
  {
    const r = await comOk("Pode ser às 6 da tarde?", daIa([noDia("6 da tarde", "7 PM")], SEXTA_19, "reschedule_appointment"));
    t("pediu outra hora: a reunião muda, com o texto da IA", r.agenda.join() === `put/ap7 ${SEXTA_19}` && r.enviadas[0]?.includes("às 6 da tarde no seu horário (7 PM ET)") && r.lab.acoes?.join() === SEXTA_19, ver(r));
    // Duas reuniões, e a IA diz qual delas vai para a hora da outra: aí é mudança mesmo.
    const OUTRA = { id: "REUNIAODASSETE000001", calendarId: CAL, startTime: SEXTA_19, title: "Zoom 2", appointmentStatus: "confirmed" };
    const ia = { ...daIa(["Combinado, Ana!"]), actions: [{ type: "reschedule_appointment", start_time: SEXTA_15, appointment_id: OUTRA.id, calendar_id: CAL }] };
    const duas = await comOk("junta as duas às 2 da tarde", ia, { marcadas: [...NO_CRM, OUTRA], livres: VARIOS });
    t("com o id da reunião na ação, muda aquela", duas.agenda.join() === `put/${OUTRA.id} ${SEXTA_15}`, ver(duas));
  }
  {
    const r = await comOk("quero remarcar", daIa(["Sem problema! Qual dia fica melhor?"]), { pausada: true, config: { reschedule_after_handoff: true } });
    t("🔴 pediu para remarcar com a conversa nas mãos da equipe (H103), 10 minutos depois da confirmação: a IA atende, só com o texto desse modo", r.chamadas === 1 && r.prompt.includes("### MODO REMARCAÇÃO") && !r.prompt.includes("JÁ TEM REUNIÃO"), ver(r));
  }
  {
    // No laboratório, a reunião é a que a própria sessão marcou, com o offset que o executor gravaria (H66).
    comReuniao({ marcadas: [] }); cfg = { ...base, ...EQUIPE_SEGURA }; livres = VARIOS;
    mensagensDoLab.push({ session_id: "s1", role: "agent", content: FECHOU, metadata: { actions: [{ type: "book_appointment", start_time: "2026-12-18T15:00:00-03:00" }] }, created_at: "2026-12-17T19:05:00.000Z" });
    const l = await noLab("Ok", undefined, [daIa([ERRADA])]);
    t("no laboratório, vale a reunião marcada na sessão", l.prompt.includes(LINHA) && l.r.response?.message?.join("|") === SAI, { linha: l.prompt.match(/ESTE LEAD JÁ[^\n]*/)?.[0], r: l.r });
  }
  {
    comReuniao(); entra("outbound", "Oi Ana, aqui é o Marcos. Amanhã a gente se fala!", RealDate.parse("2026-12-17T14:05:00-05:00"));
    const r = await turno("2026-12-17T14:10:00-05:00", "Ok", daIa([CERTA]), { config: EQUIPE_SEGURA });
    t("🔴 alguém da equipe escreveu há 5 minutos: a IA continua esperando", r.chamadas === 0 && r.enviadas.length === 0, { chamadas: r.chamadas, enviadas: r.enviadas });
  }
  reunioes = []; conversas = []; invalidateLeadHistoryCache(C);

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
