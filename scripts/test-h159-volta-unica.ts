/**
 * H159: quem só pediu tempo recebe um retorno, e um só (Márcia, 26/12/2026: "eu procuro conversar
 * mais tarde, no momento estou ocupado" encerrou a conversa e a IA nunca mais chamou).
 *
 * As frases são reais, sem nome nem dado de ninguém. A segunda metade roda a fila e o runner de
 * produção, com banco, CRM e modelo falsos no nível do fetch, andando no relógio.
 *
 * Não toca rede: qualquer host fora dos falsos lança.
 *   npx tsx scripts/test-h159-volta-unica.ts
 */
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
  GHL_CLIENT_ID: "c", GHL_CLIENT_SECRET: "s", TZ: "UTC",
});
delete process.env.LEAD_PEDIU_TEMPO_DISABLED;

const RealDate = Date;
let agora = RealDate.parse("2026-12-26T13:53:00Z");
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agora); else super(...(a as [number])); }
  static now() { return agora; }
} as DateConstructor;

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};
const NY = "America/New_York";

type Linha = Record<string, unknown>;
let db: Record<string, Linha[]> = {};
let seq = 0, enviadas: Array<{ em: string; texto: string }> = [], prompts: string[] = [], historico: Linha[] = [];
let quebraFila = false, quebraConta = false, daIA: Linha = {};
const comparavel = (v: unknown) => { const s = String(v); return /^\d{4}-\d\d-\d\dT/.test(s) ? RealDate.parse(s) : s; };
function bate(l: Linha, k: string, filtro: string): boolean {
  const [, op, v] = filtro.match(/^(\w+)\.([\s\S]*)$/) ?? [];
  const x = l[k];
  if (op === "eq") return comparavel(x) === comparavel(v);
  if (op === "is") return v === "null" ? x === null || x === undefined : String(x) === v;
  if (op === "in") return v.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
  if (x === null || x === undefined) return false;
  const [a, b] = k === "attempt_number" ? [Number(x), Number(v)] : [comparavel(x), comparavel(v)];
  return op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : op === "lte" ? a <= b : false;
}
const JSONH = { "content-type": "application/json" };
async function banco(url: URL, init?: RequestInit): Promise<Response> {
  const h = new Headers(init?.headers), metodo = (init?.method || "GET").toUpperCase();
  const tabela = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ""));
  if (tabela.startsWith("rpc/")) return new Response("null", { status: 200, headers: JSONH });
  const corpo = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : null;
  if (quebraFila && tabela === "message_queue" && (url.searchParams.get("select") || "") === "message_body,received_at") return new Response(JSON.stringify({ message: "fora do ar", code: "XX000" }), { status: 500, headers: JSONH });
  if (quebraConta && tabela === "scheduled_followups" && metodo === "HEAD") return new Response(null, { status: 500 });
  const linhas = (db[tabela] ??= []);
  const filtros = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "on_conflict", "columns", "or", "and"].includes(k));
  let rows: Linha[] = [];
  if (metodo === "POST") {
    const mescla = (h.get("prefer") || "").includes("merge-duplicates");
    for (const n of Array.isArray(corpo) ? corpo : [corpo]) {
      const velha = mescla && tabela === "conversation_state" ? linhas.find((l) => l.agent_id === n.agent_id && l.contact_id === n.contact_id) : undefined;
      if (velha) { Object.assign(velha, n); rows.push(velha); continue; }
      const l = { id: `${tabela}-${++seq}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...n }; linhas.push(l); rows.push(l);
    }
  } else {
    rows = linhas.filter((l) => filtros.every(([k, v]) => bate(l, k, v)));
    const [campo, sentido] = (url.searchParams.get("order") || "").split(",")[0].split(".");
    if (campo) rows = [...rows].sort((a, b) => (comparavel(a[campo]) < comparavel(b[campo]) ? -1 : 1) * (sentido === "desc" ? -1 : 1));
    const limite = url.searchParams.get("limit");
    if (limite) rows = rows.slice(0, Number(limite));
    if (metodo === "PATCH") for (const l of rows) Object.assign(l, corpo, { updated_at: new Date().toISOString() });
    if (metodo === "DELETE") db[tabela] = linhas.filter((l) => !rows.includes(l));
  }
  rows = rows.map((l) => ({ ...l }));
  const total = { ...JSONH, "content-range": `0-0/${rows.length}` };
  if (metodo === "HEAD") return new Response(null, { status: 200, headers: total });
  if ((h.get("accept") || "").includes("vnd.pgrst.object+json")) {
    return rows.length === 1 ? new Response(JSON.stringify(rows[0]), { status: 200, headers: JSONH })
      : new Response(JSON.stringify({ code: "PGRST116", message: "no rows", details: `The result contains ${rows.length} rows` }), { status: 406, headers: JSONH });
  }
  if (metodo !== "GET" && !(h.get("prefer") || "").includes("return=representation")) return new Response("", { status: metodo === "POST" ? 201 : 200 });
  return new Response(JSON.stringify(rows), { status: 200, headers: total });
}
function crm(url: URL, init?: RequestInit): Response {
  const p = url.pathname, m = (init?.method || "GET").toUpperCase();
  const r = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: JSONH });
  if (p === "/oauth/locationToken") return r(201, { access_token: "conta", expires_in: 86399 });
  if (/^\/contacts\/[^/]+$/.test(p)) return r(200, { contact: { id: "C1", firstName: "Lead", name: "Lead", phone: "+15125550123", tags: [] } });
  if (m === "POST" && p === "/conversations/messages") {
    const b = JSON.parse(String(init?.body)), id = `msg-${++seq}`;
    enviadas.push({ em: new Date().toISOString(), texto: String(b.message) });
    historico.push({ id, direction: "outbound", body: b.message, dateAdded: new Date().toISOString(), messageType: "TYPE_CUSTOM_SMS", source: "api" });
    return r(201, { messageId: id, conversationId: "conv-1" });
  }
  if (/\/conversations\/[^/]+\/messages/.test(p)) return r(200, { messages: { messages: historico } });
  if (p === "/conversations/search") return r(200, { conversations: [] });
  if (p === "/opportunities/search") return r(200, { opportunities: [] });
  return r(200, {});
}
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  if (url.host === "services.leadconnectorhq.com") return crm(url, init);
  if (url.host === "api.anthropic.com") {
    const pedido = String(init?.body);
    const base = { should_send_message: true, actions: [], collected_data: {}, internal_notes: "", conversation_status: "active" };
    const uso = { id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", usage: { input_tokens: 10, output_tokens: 10 } };
    // O turno da conversa pede a ferramenta; o toque de follow-up, texto.
    if (!/Follow-up #\d+ para o lead/.test(pedido)) return new Response(JSON.stringify({ ...uso, stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu", name: "agent_response", input: { ...base, ...daIA } }] }), { status: 200, headers: JSONH });
    prompts.push(pedido);
    return new Response(JSON.stringify({ ...uso, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ ...base, message: "Oi, conseguiu um tempinho para a gente conversar?" }) }] }), { status: 200, headers: JSONH });
  }
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const { voltaUnica, ultimoPedidoDeTempo, lerPedidoDeTempo, TOQUE_DA_VOLTA } = await import("@/lib/queue/pedido-de-tempo");
  const { processScheduledFollowUps, canalFechaEm24h } = await import("@/lib/queue/follow-up-scheduler");
  const { processMessageQueue } = await import("@/lib/queue/queue-processor");
  const { buildFollowUpPrompt } = await import("@/lib/ai/sales-prompt-builder");
  const et = (d: Date | string | null | undefined) => (d ? new RealDate(d).toLocaleString("pt-BR", { timeZone: NY, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(", ", " ") : "nada");
  type Fala = [string, string];
  const falas = (l: Fala[]) => l.map(([em, texto]) => ({ texto, em: new RealDate(em).toISOString() }));
  const decide = (l: Fala[], o: { tz?: string; toques?: string[]; janelaDe24h?: boolean; fim?: string } = {}) =>
    voltaUnica(falas(l), new RealDate(RealDate.parse(o.fim ?? l[l.length - 1][0]) + 60_000), o.tz ?? NY, { toques: o.toques?.map((x) => new RealDate(x)), janelaDe24h: o.janelaDe24h });
  const quando = (v: ReturnType<typeof voltaUnica>) => (v.para ? et(v.para) : v.motivo);

  console.log("\n1) Quem só pediu tempo: quando a IA volta");
  const voltam: Array<[string, string, Fala[]]> = [
    ["🔴 ocupado, conversar mais tarde: manhã seguinte", "27/12 08:00", [["2026-12-26T08:51:00-05:00", "Quero entender como funciona o seguro com benefício em vida."], ["2026-12-26T08:53:00-05:00", "Eu procuro conversar mais tarde, no momento estou ocupado"]]],
    ["agora não posso: manhã seguinte", "10/12 08:30", [["2026-12-09T12:30:00-05:00", "Agora não posso"]]],
    ["no trabalho, chama à noite", "21/11 08:00", [["2026-11-20T08:35:00-05:00", "Bom dia estou no trabalho anoite chamo aí"]]],
    ["já te aviso", "06/11 08:14", [["2026-11-05T12:14:00-05:00", "Já te aviso"]]],
    ["confirma mais tarde, hoje ainda", "16/10 09:58", [["2026-10-15T13:58:00-04:00", "Ok estou fora"], ["2026-10-15T13:58:10-04:00", "Mais te confirmo mais tarde hj"]]],
    ["posso te responder mais tarde?", "01/11 11:46", [["2026-10-31T16:46:00-04:00", "Posso te responder mais tarde? Estou esperando confirmação de viagem"]]],
    ["me liga mais tarde: é a gente que chama, no mesmo dia", "08/12 14:00", [["2026-12-08T10:00:00-05:00", "Pode me ligar mais tarde Pfvr"]]],
    ["amanhã você me chama: no dia que ele escolheu, às 9h", "08/12 09:00", [["2026-12-07T22:39:00-05:00", "Hoje eu não consigo falar, amanhã você me chama, tá bom?"]]],
    ["respondeu “não” à pergunta da IA e depois pediu tempo", "11/12 10:00", [["2026-12-08T09:57:00-05:00", "Não"], ["2026-12-08T10:00:00-05:00", "Vou ver com meu marido e te aviso"]]],
    ["volto a falar com você: três dias", "27/11 12:10", [["2026-11-24T12:10:00-05:00", "Volto a falar com você! Muito obrigada pelo seu tempo!"], ["2026-11-24T12:11:00-05:00", "Certo! Obrigada 😉"]]],
    ["vai analisar e entra em contato: três dias", "03/11 17:57", [["2026-10-31T18:57:00-04:00", "Estarei analisando esta possibilidade de fazer o seguro e quando eu resolver entrarei en contato com vc. Por enquanto obrigada"]]],
    ["assim que eu puder: três dias, sem acordar ninguém", "27/12 08:00", [["2026-12-24T05:57:00-05:00", "Eu te retorno assim que eu puder desculpa pelo falta"], ["2026-12-24T05:57:40-05:00", "Não estou dando conta dois telefones"]]],
    ["próxima semana: segunda às 9h", "09/11 09:00", [["2026-11-06T20:00:00-05:00", "Então vamos deixa para a próxima semana"], ["2026-11-06T20:02:00-05:00", "Não tenho como confirmar agora"], ["2026-11-06T20:03:00-05:00", "Está bem… obrigada"]]],
    ["depois do Natal", "28/12 09:00", [["2026-12-19T18:41:00-05:00", "Deixa para depois do Natal"], ["2026-12-19T18:42:00-05:00", "Eu volto te procurar"], ["2026-12-19T18:43:00-05:00", "Para mim depois do Natal muita correria agora"], ["2026-12-19T18:44:00-05:00", "Ok vc também 🎄🎄"]]],
    ["🔴 a data vem na mensagem seguinte: só depois do dia 15 de novembro", "16/11 09:00", [["2026-10-20T18:23:00-04:00", "Estou viajando. Vou deixar para quando chegar em casa para fazer a reunião com mais tranquilidade."], ["2026-10-20T18:27:00-04:00", "Chego só depois do dia 15 de novembro"]]],
  ];
  for (const [nome, quer, l] of voltam) { const v = decide(l); t(`${nome} (${quer})`, quando(v) === quer, quando(v)); }
  t("a manhã é a do lead: 8h na Califórnia são 11h aqui", quando(decide([["2026-12-26T08:53:00-05:00", "No momento estou ocupado"]], { tz: "America/Los_Angeles" })) === "27/12 11:00", quando(decide([["2026-12-26T08:53:00-05:00", "No momento estou ocupado"]], { tz: "America/Los_Angeles" })));

  console.log("\n2) Quem recusou, mesmo com educação: ninguém volta a chamar");
  const D = "2026-12-08T10:00:00-05:00", D2 = "2026-12-08T10:03:00-05:00";
  const calam: Array<[string, Fala[]]> = [
    ["recusa", [[D, "Oi, acho que no momento nao precisamos continuar, quando eu tiver preparado entro em contato. Obrigado"]]],
    ["sem_pedido", [[D, "Não por agora obg"]]],
    ["sem_pedido", [[D, "Não tenho interesse nada de comprar."]]],
    ["sem_pedido", [[D, "Pelo menos por enquanto"], [D2, "Vou deixar seu número salvo se eu vier mudar de ideia te aviso ok"]]],
    ["recusa", [[D, "Te falo depois"], ["2026-12-08T12:26:00-05:00", "Te pedi um tempo. Quando eu tiver a resposta Te avisarei Obrigada"]]],
    ["recusa", [[D, "Eu achei que você fosse especialista, mas tá de boa. Depois a gente vê isso então. Muito obrigado."]]],
    ["recusa", [[D, "Se for de vendas, nao tenho interesse!!"], [D2, "Vou analisar primeiro e volto a falar com você, obrigada"]]],
    ["recusa", [[D, "Vou ver e te aviso"], [D2, "Não, obrigada"]]],
    ["recusa", [[D, "Vou ver e te aviso"], [D2, "Não não"]]],
    ["recusa", [[D, "Vou pensar"], [D2, "Agora não, obrigada"]]],
    ["recusa", [[D, "Depois eu vejo"], [D2, "Está muito caro para mim"]]],
    ["recusa", [[D, "Te aviso depois"], [D2, "Qualquer coisa eu te chamo"]]],
    ["sem_pedido", [[D, "Quando chegar o green card eu faço"]]],
    ["sem_pedido", [[D, "Obrigado!"]]],
  ];
  for (const [motivo, l] of calam) { const v = decide(l); t(`${motivo}: ${l.map((x) => x[1]).join(" / ").slice(0, 95)}`, v.para === null && v.motivo === motivo, quando(v)); }
  t("“agora não posso” e “por enquanto não posso” não são recusa", [decide([[D, "Agora não posso"]]), decide([[D, "Vou ver e te aviso"], [D2, "Por enquanto não posso falar"]])].every((v) => v.para));

  console.log("\n3) Uma volta por pedido");
  const PEDIDO: Fala = [D, "Vou falar com meu marido e te aviso"];
  t("já saiu um toque depois do pedido: não tem outro", quando(decide([PEDIDO, ["2026-12-09T11:00:00-05:00", "Obrigada!"]], { toques: ["2026-12-09T10:30:00-05:00"] })) === "ja_voltou");
  t("🔴 pediu tempo, a gente chamou, pediu de novo: não se insiste", quando(decide([PEDIDO, ["2026-12-10T09:00:00-05:00", "Ainda não falei com ele, te aviso"]], { toques: ["2026-12-09T10:30:00-05:00"] })) === "insistencia");
  t("sem toque entre os dois pedidos, vale o último", quando(decide([PEDIDO, ["2026-12-10T09:00:00-05:00", "Ainda não falei com ele, te aviso"]])) === "13/12 09:00");
  t("toque de semanas atrás não conta: ele voltou por conta própria", quando(decide([["2026-11-01T10:00:00-05:00", "Vou pensar e te aviso"], ["2026-12-10T09:00:00-05:00", "Ainda não falei com ele, te aviso"]], { toques: ["2026-11-02T10:00:00-05:00"] })) === "13/12 09:00");
  t("respondeu ao toque dizendo que está ocupado: tem uma volta", quando(decide([[D, "Quero uma cotação"], ["2026-12-09T12:30:00-05:00", "Agora não posso"]], { toques: ["2026-12-09T12:28:00-05:00"] })) === "10/12 08:30");
  t("“ano que vem”, dito em junho: longe demais", quando(decide([["2026-06-10T10:00:00-04:00", "Vamos deixar para o ano que vem"]])) === "fora_do_prazo");
  t("encerrada dias depois do prazo: passou a hora", quando(decide([[D, "Estou no trabalho"]], { fim: "2026-12-12T10:00:00-05:00" })) === "fora_do_prazo");
  t("nenhuma fala, nenhuma volta", voltaUnica([], new RealDate(D), NY).para === null);

  console.log("\n4) Canal que fecha em 24 horas");
  const insta = (texto: string, em = "2026-12-08T14:00:00-05:00") => quando(decide([[em, texto]], { janelaDe24h: true }));
  t("vai pensar: 20 h, e não três dias, para ainda dar para chamar", insta("Vou pensar e te aviso") === "09/12 10:00", insta("Vou pensar e te aviso"));
  t("semana que vem: não há por onde chamar", insta("Eu te procuro na semana que vem.") === "janela_do_canal");
  t("pediu de madrugada: a manhã permitida cai fora da janela", insta("Vou pensar e te aviso", "2026-12-08T03:00:00-05:00") === "janela_do_canal", insta("Vou pensar e te aviso", "2026-12-08T03:00:00-05:00"));
  const comSms = { enabled_channels: ["SMS", "WhatsApp"], follow_up_config: { fallback_sms_after_window: true } };
  t("Instagram, WhatsApp e Facebook fecham; SMS, não; WhatsApp com a saída pelo SMS (H123), também não",
    canalFechaEm24h("Instagram", comSms) && canalFechaEm24h("Facebook", {}) && canalFechaEm24h("WhatsApp", {}) && !canalFechaEm24h("SMS", {}) && !canalFechaEm24h("WhatsApp", comSms) && !canalFechaEm24h(undefined, {}));

  console.log("\n5) O dia do mês que ele marcou");
  const dias: Array<[string, string]> = [
    ["Estou viajando e volto dia 5, te aviso", "07/12 09:00"], // dia 6 é domingo
    ["Estou viajando, chego dia 20 de dezembro", "21/12 09:00"],
    ["Te aviso, só chego depois do dia 27 de novembro", "30/11 09:00"], // 28 é sábado
    ["Te falo depois, estou livre a partir do dia 10", "10/12 09:00"],
  ];
  for (const [texto, quer] of dias) { const p = lerPedidoDeTempo(texto, new RealDate("2026-11-20T10:00:00-05:00"), NY); t(`${quer}: ${texto}`, et(p?.ate) === quer && p?.grau === "data", et(p?.ate)); }
  t("hora, idade e quantidade não viram dia", ["Te aviso depois das 5", "Te falo depois, só 2 pessoas", "Vou pensar, volto às 6", "Te aviso depois, são só 10 minutos"].every((x) => lerPedidoDeTempo(x, new RealDate(D), NY)?.grau !== "data"));
  t("a data de outro assunto, horas depois, não mexe no pedido", et(ultimoPedidoDeTempo(falas([[D, "Vou ver e te aviso"], ["2026-12-08T10:02:00-05:00", "Obrigada"]]), new RealDate("2026-12-08T11:00:00-05:00"), NY)?.ate) === "09/12 06:00");

  console.log("\n6) Da mensagem do lead até o retorno, com a fila e o runner de produção");
  const agente = (fu: Linha, extra: Linha): Linha => ({
    id: "ag-1", type: "sales_agent", status: "active", location_id: "L1", name: "Bruna", created_at: "2026-01-01T00:00:00Z",
    agent_configs: {
      agent_id: "ag-1", calendar_id: null, objective: "qualification_only", ai_model: "claude-sonnet-4-6", enabled_channels: ["SMS", "WhatsApp", "Instagram"], personality: { name: "Bruna", identity_mode: "human", max_bubbles: 2 },
      data_fields: [], follow_up_config: { enabled: true, mode: "manual", manual_steps: [{ delay_minutes: 180, custom_message: "Me manda seus dados rapidinho?" }, { delay_minutes: 1440, custom_message: "Oi, tudo bem?" }, { delay_minutes: 4320, custom_message: "Fico à disposição" }], ...fu },
      post_booking: null, deactivation_rules: null, automations: [], handoff_messages: [], custom_instructions: "", conversation_examples: "", targeting_rules: null, timezone_config: null, ...extra,
    },
  });
  const ADIOU: Linha = { message: ["Tranquilo! Quando puder, é só mandar por aqui 🙂"], conversation_status: "stale" };
  const comeca = (iso: string, p: { fu?: Linha; extra?: Linha; canal?: string } = {}) => {
    agora = RealDate.parse(iso); enviadas = []; prompts = []; historico = []; quebraFila = quebraConta = false; daIA = {};
    db = {
      agents: [agente(p.fu ?? {}, p.extra ?? {})], agent_configs: [], message_queue: [], execution_log: [], scheduled_followups: [],
      conversation_state: [{ id: "cs-1", agent_id: "ag-1", contact_id: "C1", location_id: "L1", conversation_id: "conv-1", status: "active", message_count: 1, collected_data: {}, ai_paused_at: null, entry_suppressed_at: null }],
      locations: [{ location_id: "L1", company_id: "CO", location_name: "Conta", timezone: NY, wallet_blocked_at: null }],
      ghl_company_tokens: [{ company_id: "CO", access_token: "e", refresh_token: "r", expires_in: 86399, updated_at: "2099-01-01T00:00:00Z" }],
    };
    db.agent_configs = [db.agents[0].agent_configs as Linha];
    canal = p.canal ?? "SMS";
  };
  let canal = "SMS";
  const erros: string[] = [];
  const calado = async <T,>(f: () => Promise<T>): Promise<T> => {
    const { log: l, warn: w, error: e } = console;
    console.log = console.warn = () => {}; console.error = (...a: unknown[]) => { erros.push(a.map(String).join(" ").slice(0, 200)); };
    try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; }
  };
  /** O lead escreve, a fila de produção roda o turno, e o modelo responde `ia`. */
  const lead = async (iso: string, texto: string, ia: Linha) => {
    agora = RealDate.parse(iso); daIA = ia;
    const em = new Date().toISOString(), id = `in-${++seq}`;
    historico.push({ id, direction: "inbound", body: texto, dateAdded: em, messageType: "TYPE_CUSTOM_SMS", source: "app" });
    db.message_queue.push({ id: `mq-${seq}`, agent_id: "ag-1", location_id: "L1", contact_id: "C1", conversation_id: "conv-1", channel: canal, message_body: texto, message_direction: "inbound", ghl_message_id: id, received_at: em, process_after: em, updated_at: em, status: "pending", audio_url: null, media_attachments: null, retry_count: 0 });
    agora += 40_000;
    await calado(() => processMessageQueue());
  };
  /** Anda de um toque ao outro: só há o que fazer quando algum vence. */
  const anda = async (ate: string) => {
    const fim = RealDate.parse(ate);
    for (let n = 0; n < 40; n++) {
      const vence = Math.min(...db.scheduled_followups.filter((f) => f.status === "pending").map((f) => RealDate.parse(String(f.scheduled_at))));
      if (!(vence <= fim)) break;
      agora = Math.max(agora, vence) + 20_000;
      await calado(() => processScheduledFollowUps());
    }
    agora = Math.max(agora, fim);
  };
  const toques = () => db.scheduled_followups.map((f) => `${f.attempt_number}:${f.status}@${et(String(f.scheduled_at))}`).join(" ");
  const status = () => db.conversation_state[0].status;
  const pulos = () => db.execution_log.filter((l) => l.action_type === "followup_skipped").map((l) => (l.action_payload as Linha).reason);
  const OCUPADO = "Eu procuro conversar mais tarde, no momento estou ocupado";

  comeca("2026-12-26T08:51:00-05:00");
  await lead("2026-12-26T08:51:00-05:00", "Quero entender como funciona o seguro", { message: ["Claro! Me manda seus dados?"] });
  t("conversa aberta: a sequência de sempre, com os textos da conta", toques() === "1:pending@26/12 11:51 2:pending@27/12 08:51 3:pending@29/12 08:51" && status() === "active", { f: toques(), s: status(), erros });
  await lead("2026-12-26T08:53:00-05:00", OCUPADO, ADIOU);
  t("🔴 encerrou como “adiou”: a sequência dá lugar a um retorno só, na manhã seguinte", toques() === "0:pending@27/12 08:00" && status() === "stale", { f: toques(), s: status(), erros });
  const antes = enviadas.length;
  await anda("2027-01-20T00:00:00-05:00");
  t("🔴 sai uma mensagem, às 8h, e mais nenhuma", enviadas.length === antes + 1 && et(enviadas[antes].em) === "27/12 08:00" && toques() === "0:sent@27/12 08:00", { e: enviadas, f: toques(), p: pulos() });
  t("   o texto é escrito para o momento, e não o “me manda seus dados” da sequência", prompts.length === 1 && !prompts[0].includes("rapidinho") && prompts[0].includes("O LEAD PEDIU TEMPO, E O PRAZO JÁ PASSOU") && prompts[0].includes("no momento estou ocupado") && prompts[0].includes("É o único toque que ele vai receber") && prompts[0].includes("Follow-up #1."), prompts[0]?.slice(0, 300));
  t("   e fica no registro como volta de um pedido de tempo", db.execution_log.some((l) => l.action_type === "send_message" && (l.action_payload as Linha).source === "follow_up" && (l.action_payload as Linha).attempt_number === TOQUE_DA_VOLTA && !!(l.action_payload as Linha).depois_do_pedido_de_tempo));

  comeca("2026-12-26T08:53:00-05:00"); process.env.LEAD_PEDIU_TEMPO_DISABLED = "1";
  await lead("2026-12-26T08:53:00-05:00", OCUPADO, ADIOU); await anda("2027-01-05T00:00:00-05:00"); delete process.env.LEAD_PEDIU_TEMPO_DISABLED;
  t("chave de desligar: encerra e não chama, como hoje", toques() === "" && enviadas.length === 1, { f: toques(), e: enviadas });
  comeca("2026-12-26T08:53:00-05:00"); await lead("2026-12-26T08:53:00-05:00", OCUPADO, ADIOU);
  process.env.LEAD_PEDIU_TEMPO_DISABLED = "1"; await anda("2027-01-05T00:00:00-05:00"); delete process.env.LEAD_PEDIU_TEMPO_DISABLED;
  t("chave desligada com a volta já marcada: ela não sai", enviadas.length === 1 && toques().startsWith("0:cancelled"), toques());

  comeca("2026-12-26T08:53:00-05:00", { fu: { enabled: false } }); await lead("2026-12-26T08:53:00-05:00", OCUPADO, ADIOU);
  t("conta sem follow-up: nada muda", toques() === "" && enviadas.length === 1);
  comeca("2026-11-18T12:02:00-05:00"); await lead("2026-11-18T12:02:00-05:00", "Não por agora obg", ADIOU); await anda("2026-12-05T00:00:00-05:00");
  t("recusa educada: encerra e ninguém chama", enviadas.length === 1 && toques() === "", { f: toques() });

  // A sequência antiga de um lead que recusa continua sendo cancelada, como sempre.
  comeca("2026-11-17T11:41:00-05:00"); await lead("2026-11-17T11:41:00-05:00", "Quero saber mais", { message: ["Claro!"] });
  await lead("2026-11-17T11:45:00-05:00", "Não por agora obg", ADIOU); await anda("2026-12-05T00:00:00-05:00");
  t("🔴 os toques antigos de conversa encerrada seguem cancelados", enviadas.length === 2 && !/pending|sent/.test(toques()), { f: toques(), e: enviadas.length });

  comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU);
  await lead("2026-12-08T10:30:00-05:00", "Obrigada 🙏", { message: ["Imagina!"], conversation_status: "stale" });
  t("agradeceu depois: a volta continua marcada para a mesma hora", toques() === "0:pending@11/12 10:00", toques());
  await anda("2026-12-20T00:00:00-05:00");
  t("   e sai uma vez", enviadas.length === 3 && et(enviadas[2].em) === "11/12 10:00", enviadas);

  // O "obrigada" que a IA não processou não pode matar a volta; a recusa, sim.
  const semTurno = (iso: string, texto: string) => db.message_queue.push({ id: `mq-${++seq}`, agent_id: "ag-1", location_id: "L1", contact_id: "C1", channel: canal, message_body: texto, message_direction: "inbound", received_at: new RealDate(iso).toISOString(), status: "completed" });
  const depois = async (texto: string, iso = "2026-12-08T10:06:00-05:00") => { comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU); semTurno(iso, texto); await anda("2026-12-20T00:00:00-05:00"); return enviadas.length - 1; };
  t("“obrigada” sem turno da IA: a volta sai", (await depois("Obrigada 🙏", "2026-12-08T11:00:00-05:00")) === 1);
  t("🔴 recusou 5 min depois do pedido: a volta é cancelada, com registro", (await depois("Não quero mais, obrigada")) === 0 && toques().startsWith("0:cancelled") && pulos().join() === "volta_sem_pedido", { f: toques(), p: pulos() });
  t("voltou ao assunto por conta própria: a volta é cancelada", (await depois("Ele topou, quanto fica por mês?", "2026-12-09T09:00:00-05:00")) === 0 && pulos().join() === "volta_sem_pedido", pulos());
  t("pediu mais tempo: a volta acompanha", (await depois("Ainda não falei, semana que vem eu te falo", "2026-12-10T09:00:00-05:00")) === 1 && et(enviadas[1].em) === "14/12 09:00", enviadas);

  comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU);
  await lead("2026-12-09T10:00:00-05:00", "Ele topou! Quanto fica?", { message: ["Me diz sua idade?"], conversation_status: "active" });
  t("reabriu a conversa: volta a sequência normal, sem a volta única", !/(^| )0:/.test(toques()) && toques().startsWith("1:pending"), toques());

  for (const [nome, muda] of [["a equipe assumiu", () => { db.conversation_state[0].ai_paused_at = "2026-12-08T16:00:00Z"; }], ["virou reunião", () => { db.conversation_state[0].status = "booked"; }], ["a equipe escreveu por último", () => { historico.push({ id: "eq", direction: "outbound", body: "Oi, aqui é da equipe", dateAdded: "2026-12-09T15:00:00Z", messageType: "TYPE_CUSTOM_SMS", source: "app", userId: "u1" }); }]] as Array<[string, () => void]>) {
    comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU); muda(); await anda("2026-12-20T00:00:00-05:00");
    t(`${nome}: a volta não sai`, enviadas.length === 1 && toques().startsWith("0:cancelled"), { f: toques(), e: enviadas });
  }

  comeca("2026-12-08T10:00:00-05:00", { fu: { disqualify_after_final: true } }); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU); await anda("2026-12-20T00:00:00-05:00");
  t("“desqualificar depois do último toque” não vale para a volta", enviadas.length === 2 && status() === "stale" && !db.execution_log.some((l) => l.action_type === "followup_disqualified"), status());

  comeca("2026-12-08T10:00:00-05:00"); quebraFila = true; await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU);
  t("leitura do banco falhou ao encerrar: responde, encerra e não marca volta", enviadas.length === 1 && toques() === "" && status() === "stale", { f: toques(), s: status() });
  comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU); quebraFila = true; await anda("2026-12-20T00:00:00-05:00");
  t("leitura falhou na hora de sair: a volta não sai às cegas", enviadas.length === 1 && toques().startsWith("0:cancelled"), toques());

  comeca("2026-12-08T10:00:00-05:00"); await lead("2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso", ADIOU); quebraConta = true; await anda("2026-12-20T00:00:00-05:00");
  t("a conta dos toques falhou: a volta sai, e o texto diz que é o primeiro", enviadas.length === 2 && prompts.length === 1 && prompts[0].includes("Follow-up #1."), prompts[0]?.match(/Follow-up #-?\d+/)?.[0]);

  comeca("2026-12-08T14:00:00-05:00", { canal: "Instagram" }); await lead("2026-12-08T14:00:00-05:00", "Vou pensar e te aviso", ADIOU); await anda("2026-12-20T00:00:00-05:00");
  t("Instagram: sai no dia seguinte, ainda dentro das 24 h", enviadas.length === 2 && et(enviadas[1].em) === "09/12 10:00", { e: enviadas, f: toques() });

  console.log("\n7) O texto que o modelo lê");
  const base = { config: { personality: { name: "Bruna" }, follow_up_config: {} } as never, attemptNumber: 1, locationName: "Conta", currentDate: "28/12/2026", timezone: NY, recentHistory: `LEAD: ${OCUPADO}` };
  const pedido = { fala: OCUPADO, em: "26/12", ate: "27/12" };
  const [daSequencia, unico] = [buildFollowUpPrompt({ ...base, pedidoDeTempo: pedido }), buildFollowUpPrompt({ ...base, pedidoDeTempo: { ...pedido, unico: true } })];
  const linha = "\nÉ o único toque que ele vai receber: retome o assunto de onde parou, em uma frase, e deixe a porta aberta.";
  t("a volta única só acrescenta uma linha ao texto do H155", unico.replace(linha, "") === daSequencia && unico !== daSequencia);
  t("sem travessão", !/[\u2014\u2013]/.test(linha));

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
