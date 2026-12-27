/**
 * H155: o lead pediu tempo e o follow-up espera (Alves Cury, 26/12/2026: "falamos assim que eu
 * puder", e três toques em 18 h).
 *
 * As frases são reais, sem nome nem dado de ninguém. A segunda metade roda o runner de produção
 * com banco, CRM e modelo falsos no nível do fetch, andando no relógio de 5 em 5 minutos.
 *
 * Não toca rede: qualquer host fora dos falsos lança.
 *   npx tsx scripts/test-h155-pediu-tempo.ts
 */
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
  GHL_CLIENT_ID: "c", GHL_CLIENT_SECRET: "s", TZ: "UTC",
});
delete process.env.LEAD_PEDIU_TEMPO_DISABLED;

const RealDate = Date;
let agora = RealDate.parse("2026-12-26T18:49:00Z");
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
let quebraFila = false, quebraRegistro = false, quebraRemarcacao = false, noMeio: (() => void) | null = null;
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
  const erro = () => new Response(JSON.stringify({ message: "fora do ar", code: "XX000" }), { status: 500, headers: JSONH });
  if (quebraFila && tabela === "message_queue" && (url.searchParams.get("select") || "").includes("message_body")) return erro();
  if (quebraRegistro && tabela === "execution_log" && metodo === "POST") return erro();
  if (quebraRemarcacao && tabela === "scheduled_followups" && metodo === "PATCH" && corpo?.scheduled_at) return erro();
  const linhas = (db[tabela] ??= []);
  const filtros = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "on_conflict", "columns", "or", "and"].includes(k));
  if (noMeio && tabela === "scheduled_followups" && metodo === "GET") { noMeio(); noMeio = null; }
  let rows: Linha[] = [];
  if (metodo === "POST") {
    for (const n of Array.isArray(corpo) ? corpo : [corpo]) { const l = { id: `${tabela}-${++seq}`, created_at: new Date().toISOString(), ...n }; linhas.push(l); rows.push(l); }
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
  if (p.startsWith("/contacts/")) return r(200, { contact: { id: "C1", firstName: "Lead", name: "Lead", phone: "+15125550123", tags: [] } });
  if (m === "POST" && p === "/conversations/messages") {
    const b = JSON.parse(String(init?.body)), id = `msg-${++seq}`;
    enviadas.push({ em: new Date().toISOString(), texto: String(b.message) });
    historico.push({ id, direction: "outbound", body: b.message, dateAdded: new Date().toISOString(), messageType: "TYPE_CUSTOM_SMS", source: "api" });
    return r(201, { messageId: id, conversationId: "conv-1" });
  }
  if (/\/conversations\/[^/]+\/messages/.test(p)) return r(200, { messages: { messages: historico } });
  if (p === "/opportunities/search") return r(200, { opportunities: [] });
  return r(200, {});
}
const FRASES = ["Oi, tudo certo por aí?", "Passo para dizer que o horário segue aberto", "Separei a explicação que te falei", "A conversa leva meia hora", "Deixo a porta aberta", "Quando fizer sentido, estou aqui", "Um abraço"];
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  if (url.host === "services.leadconnectorhq.com") return crm(url, init);
  if (url.host === "api.anthropic.com") {
    prompts.push(String(init?.body));
    const resposta = { message: FRASES[enviadas.length] ?? "Oi", should_send_message: true, actions: [], collected_data: {}, conversation_status: "active" };
    return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-4-6", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "text", text: JSON.stringify(resposta) }] }), { status: 200, headers: JSONH });
  }
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const { lerPedidoDeTempo, ultimoPedidoDeTempo, destinoDoToque } = await import("@/lib/queue/pedido-de-tempo");
  const { processScheduledFollowUps } = await import("@/lib/queue/follow-up-scheduler");
  const { buildFollowUpPrompt } = await import("@/lib/ai/sales-prompt-builder");
  const et = (d: Date | string | null | undefined) => (d ? new RealDate(d).toLocaleString("pt-BR", { timeZone: NY, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(", ", " ") : "nada");
  const SAB = new RealDate("2026-12-26T13:49:00-05:00"); // sábado

  console.log("\n1) O que é pedido de tempo");
  const casos: Array<[string, string | null]> = [
    ["Falamos assim que eu puder", "volta"],
    ["Oi estou em viagem, quando eu retornar te chamo ok", "volta"],
    ["vou ver agenda e aviso", "volta"],
    ["Vou ver com eles e te falo ok", "volta"],
    ["Ok , vou analisar", "volta"],
    ["Sim boa opissao.so.vou.converssar com.meu.marido te falo", "volta"],
    ["Certo. Assim que estiver disponível lhe aviso. 🙏🏻", "volta"],
    ["Eu vou entrar em contato com vc quando eu estiver disponível pra falar", "volta"],
    ["Olá. Precisamos remarcar nosso meeting. Essa semana estou corrido. Festas de fim de ano", "volta"],
    ["Assim que eu tive um tempo eu faço", "volta"],
    ["Vou te passar depois, preciso pegar na agenda", "volta"],
    ["Desculpa estou dirigindo depois falo", "volta"],
    ["Preciso cancelar o nosso compromisso de logo mais, surgiu um imprevisto. Entro em contato para remarcar", "volta"],
    ["(áudio) [Áudio do contato, transcrito] Oi Jussara, eu vou dar uma olhada com calma no vídeo, viu?", "volta"],
    ["Estou trabalhando agora", "ocupado"],
    ["N posso atender estou trabalhando", "ocupado"],
    ["Eu Esto no Trabalho nao posso Fala Agora", "ocupado"],
    ["Ola Hj estou corrida", "ocupado"],
    ["Já te chamo", "ocupado"],
    ["Vou checar aqui e logo te falo", "ocupado"],
    ["Pode me ligar mais tarde Pfvr", "ocupado"],
    ["Não posso falar agora. Liga depois, por favor?", "ocupado"],
    ["Eu te procuro na semana que vem.", "data"],
    ["Vamos deixar pra depois do Natal? Vou ter a semana de folga.", "data"],
    ["Acho q vai ter q ficar pro ano q vem kkkk", "data"],
    ["Janeiro é melhor", "data"],
    ["Amanhã te dou uma resposta", "data"],
    // O que NÃO é
    ["Quando puder me liga", null],
    ["Se vc conseguir me passar os valores acredito que fechamos alguma coisa. Quando puder, obrigada.", null],
    ["Se eu souber de alguém te aviso 💞", null],
    ["Pode me enviar o formulário, se eu tiver alguma dúvida eu te chamo aqui. Obrigada!", null],
    ["Pode ser. Se por um acaso não voltar minha voz eu te aviso", null],
    ["Pode ser semana que vem?", null],
    ["Essa semana nao posso", null],
    ["Será que daria pra marcar outro dia pq acabei de lembrar que amanhã tenho um compromisso", null],
    ["Esse horário estou trabalhando", null],
    ["Amanhã nesse horário eu estou trabalhando. Não tem na quarta?", null],
    ["Posso falar depois das 4 pm", null],
    ["Pode me ligar mais tarde às 3 pm", null],
    ["Por agora não porque estou sem trabalho", null],
    ["Esses dias estão super corridos no meu trabalho. Poderia ser por áudio?", null],
    ["Olá! Muito obrigada pelo contato. 👋🏾 No momento não estou disponível, mas responderi assim que possível. Se preferir, já pode deixar sua dúvida", null],
    ["Oieee , Aqui é a equipe , Bem Vindo . Em Alguns Minutos Entrarei Em Contato Com Você .🤝", null],
    ["Agradecemos sua mensagem. Não estamos disponíveis no momento, mas responderemos assim que possível.", null],
    ["Não tenho interesse, se mudar de ideia te aviso", null],
    ["No momento não temos interesse. Vou falar com meu marido", null],
    ["Tenho 45 anos, moro na Flórida e não fumo", null],
    ["Obrigada pelo retorno.👍🙏💖", null],
    ["Quando chegar o green card eu faço", null],
    ["Quero falar com você sobre o meu seguro que vence em janeiro", null],
    ["Me liga, minha apólice vence semana que vem", null],
    ["Queria conversar com você antes, viajo semana que vem", null],
    ["Meu plano vence em janeiro, vamos ver isso", null],
    ["", null],
  ];
  for (const [texto, grau] of casos) { const p = lerPedidoDeTempo(texto, SAB, NY); t(`${grau ?? "não é"}: ${texto.slice(0, 80)}`, (p?.grau ?? null) === grau, p); }
  t("texto nulo não quebra", lerPedidoDeTempo(null, SAB, NY) === null && lerPedidoDeTempo(undefined, SAB, NY) === null);
  t("áudio enorme com “estou dirigindo” no meio não é pedido", lerPedidoDeTempo(`Então, deixa eu te explicar, ${"a gente conversou bastante sobre isso. ".repeat(6)} eu estou dirigindo. ${"E a minha ideia é essa. ".repeat(4)}`, SAB, NY) === null);
  t("guarda a frase como o lead escreveu", lerPedidoDeTempo("[Áudio do contato, transcrito] Falamos  assim que eu puder", SAB, NY)?.fala === "Falamos assim que eu puder");

  console.log("\n2) Até quando esperar");
  const datas: Array<[string, string, string, string?]> = [
    ["Falamos assim que eu puder", "2026-12-26T13:49:00-05:00", "27/12 09:49"],
    ["Estou trabalhando agora", "2026-12-08T09:56:00-05:00", "08/12 13:56"],
    ["Eu te procuro na semana que vem.", "2026-12-09T14:41:00-05:00", "14/12 09:00"],
    ["Eu te procuro na semana que vem.", "2026-12-13T20:00:00-05:00", "14/12 09:00"], // domingo
    ["Falo com você mês que vem", "2026-11-05T07:35:00-05:00", "01/12 09:00"],
    ["Falo com você mês que vem", "2026-12-05T07:35:00-05:00", "01/01 09:00"],
    ["Vamos deixar pra depois do Natal", "2026-12-18T17:05:00-05:00", "28/12 09:00"], // 26 e 27 são fim de semana
    ["Acho que vou deixar para janeiro. Te aviso. Obrigado!", "2026-12-15T09:17:00-05:00", "04/01 09:00"],
    ["Vou deixar para janeiro", "2027-01-05T10:00:00-05:00", "12/01 09:00"],
    ["Te ligo na próxima semana..", "2026-10-29T14:49:00-04:00", "02/11 09:00"], // o horário de verão acaba em 01/11
    ["Depois que terminar os feriados entro em contato novamente", "2026-12-18T17:57:00-05:00", "04/01 09:00"],
    ["Estou pensando em conversar contigo depois de 15 de janeiro", "2026-12-15T16:33:00-05:00", "18/01 09:00"],
    ["Amanhã te dou uma resposta", "2026-12-08T10:00:00-05:00", "10/12 09:00"],
    ["Hoje eu não consigo falar, amanhã você me chama, tá bom?", "2026-12-07T13:39:00-05:00", "08/12 09:00"],
    ["Na segunda feira entrarei em contato com vc", "2026-12-10T19:19:00-05:00", "15/12 09:00"],
    ["Esses dias não estarei disponível, viajo na segunda e volto no sábado.", "2026-11-06T09:55:00-05:00", "08/11 09:00"],
    ["Assim que tranquilizar eu te mando mensagem, bom domingo", "2026-11-22T09:17:00-05:00", "23/11 05:17"],
    ["Eu te procuro na semana que vem.", "2026-12-09T14:41:00-05:00", "14/12 12:00", "America/Los_Angeles"],
  ];
  for (const [texto, em, quer, tz] of datas) { const p = lerPedidoDeTempo(texto, new RealDate(em), tz ?? NY); t(`${quer}${tz ? " (9h na Califórnia)" : ""}: ${texto.slice(0, 60)}`, et(p?.ate) === quer, et(p?.ate)); }

  console.log("\n3) O que desfaz e o que mantém o pedido");
  const segue = (falas: Array<[number, string]>) => ultimoPedidoDeTempo(falas.map(([min, texto]) => ({ texto, em: new RealDate(SAB.getTime() + min * 60_000).toISOString() })), new RealDate(SAB.getTime() + 600 * 60_000), NY)?.grau ?? null;
  t("🔴 a conversa do Olivio: agradecer 50 min depois não apaga o pedido", segue([[0, "Falamos assim que eu puder"], [3, "[media]"], [3, "Perdi um pneu do carro"], [4, "Obrigado"], [51, "Obrigado pela compreensão"]]) === "volta");
  for (const x of ["Ok obrigada", "Perfeito obrigado", "Esta bem. Obrigada", "Certeza e muito obrigado", "Obrigado Pra vc e sua familia tbem 🙏🏻", "Feliz natal pra você também", "👍", "💟 Figurinha", "📷 Foto"]) t(`mantém, horas depois: ${x}`, segue([[0, "Vou pensar e te aviso"], [200, x]]) === "volta");
  for (const x of ["Pode ser hoje mesmo às 3", "Quanto custa?", "Tem que ser por vídeo ?", "🎤 Mensagem de voz (2:03)", "ok quero", "Bom dia, já conversei com ele, podemos marcar", "Terça as 7"]) t(`desfaz, horas depois: ${x}`, segue([[0, "Vou pensar e te aviso"], [200, x]]) === null);
  t("no mesmo minuto, uma pergunta desfaz", segue([[0, "Vou analisar e te falo"], [1, "Vocês dão o treinamento?"]]) === null);
  t("no mesmo minuto, um detalhe não desfaz", segue([[0, "Essa semana estou corrida"], [1, "Meus horários são muito apertados"]]) === "volta");
  t("ocupado, mas mandou os dados em seguida: segue na conversa", segue([[0, "Estou no trabalho"], [2, "Fulana 01/30/1997 Massachusetts Não Não Não"]]) === null);
  t("ocupado, mas pode escrever: segue na conversa", segue([[0, "Desculpa não posso atender agora"], [1, "Eu posso escrever só não posso gravar áudio"]]) === null);
  t("“te aviso à noite” e “estou no trabalho” em seguida: vale a espera maior", segue([[0, "Vou ver e te aviso"], [1, "Estou no trabalho"]]) === "volta");
  t("pediu de novo depois: vale o último", segue([[0, "Vou ver e te aviso"], [120, "Estou no trabalho"]]) === "ocupado");
  t("fora de ordem, a leitura é a mesma", segue([[51, "Obrigado pela compreensão"], [0, "Falamos assim que eu puder"]]) === "volta");
  t("fala do futuro não conta", ultimoPedidoDeTempo([{ texto: "Falamos assim que eu puder", em: "2026-12-27T00:00:00Z" }], SAB, NY) === null);
  t("sem fala nenhuma, sem pedido", ultimoPedidoDeTempo([], SAB, NY) === null);

  console.log("\n4) O toque que venceu dentro da espera");
  const ped = lerPedidoDeTempo("Falamos assim que eu puder", SAB, NY)!;
  const h = (n: number) => new RealDate(SAB.getTime() + n * 3_600_000);
  t("há outro toque até um dia depois da espera: este some", destinoDoToque(ped, h(2), h(4)).acao === "pular" && destinoDoToque(ped, h(2), h(43)).acao === "pular");
  t("o próximo está longe: este espera", destinoDoToque(ped, h(2), h(45)).acao === "adiar" && destinoDoToque(ped, h(2), null).acao === "adiar");
  t("prazo vencido: sai", destinoDoToque(ped, h(20), null).acao === "enviar" && destinoDoToque(ped, h(19.9), null).acao === "adiar");
  const longe = lerPedidoDeTempo("Vamos deixar para o ano que vem", new RealDate("2026-06-10T10:00:00-04:00"), NY)!;
  t("“ano que vem”, dito em junho: o toque não fica guardado meio ano", destinoDoToque(longe, new RealDate("2026-06-10T12:00:00-04:00"), null).acao === "pular");

  console.log("\n5) O runner de verdade, no relógio");
  const agente = (fu: Linha, extra: Linha = {}): Linha => ({
    id: "ag-1", type: "sales_agent", status: "active", location_id: "L1", name: "Bruna", created_at: "2026-01-01T00:00:00Z",
    agent_configs: { agent_id: "ag-1", ai_model: "claude-sonnet-4-6", enabled_channels: ["SMS", "WhatsApp", "Instagram"], personality: { name: "Bruna" }, data_fields: [], follow_up_config: { enabled: true, ...fu }, deactivation_rules: null, automations: [], custom_instructions: "", targeting_rules: null, ...extra },
  });
  const cena = (falas: Array<[string, string]>, toques: string[], p: { fu?: Linha; canal?: string; estado?: string; textos?: string[]; criada?: string } = {}) => {
    const canal = p.canal ?? "SMS";
    enviadas = []; prompts = []; quebraFila = quebraRegistro = quebraRemarcacao = false; noMeio = null;
    const criada = p.criada ?? new RealDate(RealDate.parse(falas[falas.length - 1][0]) + 60_000).toISOString();
    historico = falas.map(([em, texto], i) => ({ id: `in-${i}`, direction: "inbound", body: texto, dateAdded: new RealDate(em).toISOString(), messageType: "TYPE_CUSTOM_SMS", source: "app" }));
    historico.push({ id: "ia-1", direction: "outbound", body: "Sem pressa, estou por aqui", dateAdded: criada, messageType: "TYPE_CUSTOM_SMS", source: "api" });
    db = {
      agents: [agente(p.fu ?? { mode: "ai_auto", max_attempts: 7 })],
      conversation_state: [{ agent_id: "ag-1", contact_id: "C1", location_id: "L1", conversation_id: "conv-1", status: "active", collected_data: p.estado ? { state: p.estado } : {}, ai_paused_at: null }],
      message_queue: falas.map(([em, texto], i) => ({ id: `mq-${i}`, agent_id: "ag-1", location_id: "L1", contact_id: "C1", channel: canal, message_body: texto, message_direction: "inbound", received_at: new RealDate(em).toISOString(), status: "completed" })),
      execution_log: [{ id: "log-ia", agent_id: "ag-1", location_id: "L1", contact_id: "C1", action_type: "send_message", action_payload: { message: ["Sem pressa, estou por aqui"], message_ids: ["ia-1"] }, success: true, created_at: criada }],
      scheduled_followups: toques.map((em, i) => ({ id: `fu-${i + 1}`, agent_id: "ag-1", location_id: "L1", contact_id: "C1", conversation_id: "conv-1", attempt_number: i + 1, scheduled_at: new RealDate(em).toISOString(), created_at: criada, updated_at: criada, custom_message: p.textos?.[i] ?? null, status: "pending" })),
      locations: [{ location_id: "L1", company_id: "CO", location_name: "Conta", timezone: NY, wallet_blocked_at: null }],
      ghl_company_tokens: [{ company_id: "CO", access_token: "e", refresh_token: "r", expires_in: 86399, updated_at: "2099-01-01T00:00:00Z" }],
    };
  };
  const calado = async <T,>(f: () => Promise<T>): Promise<T> => {
    const { log: l, warn: w, error: e } = console;
    console.log = console.warn = console.error = () => {};
    try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; }
  };
  /** Anda de um toque ao outro: só há o que fazer quando algum vence. */
  const anda = async (ate: string) => {
    const fim = RealDate.parse(ate);
    for (let n = 0; n < 60; n++) {
      const vence = Math.min(...db.scheduled_followups.filter((f) => f.status === "pending").map((f) => RealDate.parse(String(f.scheduled_at))));
      if (!(vence <= fim)) break;
      agora = Math.max(agora, vence) + 20_000;
      db.ghl_company_tokens[0].updated_at = new Date().toISOString();
      await calado(() => processScheduledFollowUps());
    }
  };
  const comeca = (iso: string) => { agora = RealDate.parse(iso); };
  const saidas = () => enviadas.map((e) => et(e.em));
  const esperas = () => db.execution_log.filter((l) => l.action_type === "followup_skipped" && (l.action_payload as Linha).reason === "lead_pediu_tempo").map((l) => l.action_payload as Linha);
  const situacao = () => db.scheduled_followups.map((f) => `${f.attempt_number}:${f.status}`).join(" ");
  const numero = (i: number) => /Follow-up #(\d+) para o lead/.exec(prompts[i] || "")?.[1];

  const OLIVIO: Array<[string, string]> = [["2026-12-26T13:49:00-05:00", "Falamos assim que eu puder"], ["2026-12-26T13:52:00-05:00", "Estou com o carro quebrado"], ["2026-12-26T13:53:00-05:00", "Obrigado"], ["2026-12-26T14:40:00-05:00", "Obrigado pela compreensão"]];
  const SETE = ["2026-12-26T16:41:00-05:00", "2026-12-26T18:56:00-05:00", "2026-12-27T08:00:00-05:00", "2026-12-28T08:00:00-05:00", "2026-12-29T08:00:00-05:00", "2026-12-31T08:00:00-05:00", "2027-01-02T14:41:00-05:00"];
  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, SETE); await anda("2026-12-28T07:00:00-05:00");
  t("🔴 Olivio: nenhum dos três toques das primeiras 18 h sai", enviadas.length === 0 && situacao().startsWith("1:cancelled 2:cancelled 3:cancelled 4:pending"), { s: saidas(), f: situacao() });
  t("   e cada um fica registrado com o motivo", esperas().length === 3 && esperas().every((e) => e.grau === "volta" && et(String(e.ate)) === "27/12 09:49" && e.remarcado_para === null && String(e.trecho).includes("assim que eu puder")), esperas());
  t("   e nenhum gasta modelo", prompts.length === 0);
  await anda("2027-01-10T00:00:00-05:00");
  t("🔴 o primeiro sai na segunda de manhã, e a sequência continua", saidas().join() === "28/12 08:00,29/12 08:00,31/12 08:00,02/01 14:41", saidas());
  t("🔴 o texto do primeiro é o do toque #1, e não a despedida do #4", numero(0) === "1" && numero(1) === "2" && prompts[0].includes("Follow-up #1."), [numero(0), numero(1)]);
  t("   e diz o que o lead pediu e que o prazo passou", prompts[0].includes("O LEAD PEDIU TEMPO, E O PRAZO JÁ PASSOU") && prompts[0].includes("Falamos assim que eu puder") && prompts[0].includes("Em 26/12") && prompts[0].includes("terminou em 27/12"));
  t("   e o envio fica marcado como volta de um pedido de tempo", db.execution_log.filter((l) => l.action_type === "send_message" && (l.action_payload as Linha).depois_do_pedido_de_tempo).length === 4);

  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, SETE); process.env.LEAD_PEDIU_TEMPO_DISABLED = "1"; await anda("2026-12-27T08:30:00-05:00"); delete process.env.LEAD_PEDIU_TEMPO_DISABLED;
  t("chave de desligar: volta a ser como hoje (três toques)", saidas().length === 3 && numero(2) === "3" && !prompts[0].includes("PEDIU TEMPO") && esperas().length === 0, saidas());

  comeca("2026-12-08T10:01:00-05:00"); cena([["2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso"]], ["2026-12-08T12:01:00-05:00", "2026-12-09T10:01:00-05:00", "2026-12-11T10:01:00-05:00"], { fu: { mode: "manual", manual_steps: [{ delay_minutes: 120 }, { delay_minutes: 1440 }, { delay_minutes: 4320 }] } }); await anda("2026-12-20T00:00:00-05:00");
  t("2 h, 24 h e 72 h: some só o de 2 h", saidas().join() === "09/12 10:01,11/12 10:01", saidas());

  comeca("2026-12-08T10:01:00-05:00"); cena([["2026-12-08T10:00:00-05:00", "Vou falar com meu marido e te aviso"]], ["2026-12-08T10:11:00-05:00", "2026-12-08T11:01:00-05:00", "2026-12-08T13:01:00-05:00"]); await anda("2026-12-20T00:00:00-05:00");
  t("🔴 10 min, 1 h e 3 h: sai um toque só, no dia seguinte às 8h", saidas().join() === "09/12 08:00" && esperas().length === 3 && et(String(esperas()[2].remarcado_para)) === "09/12 08:00" && numero(0) === "1", { s: saidas(), e: esperas() });

  comeca("2026-12-08T09:57:00-05:00"); cena([["2026-12-08T09:56:00-05:00", "Estou no trabalho"]], ["2026-12-08T11:57:00-05:00", "2026-12-09T09:57:00-05:00"]); await anda("2026-12-08T23:00:00-05:00");
  t("no trabalho às 9h56: o toque de 2 h sai às 13h56", saidas().join() === "08/12 13:56" && situacao() === "1:sent 2:pending", { s: saidas(), f: situacao() });

  comeca("2026-12-15T09:18:00-05:00"); cena([["2026-12-15T09:17:00-05:00", "Acho que vou deixar para janeiro. Te aviso. Obrigado!"]], ["2026-12-15T11:18:00-05:00", "2026-12-16T08:00:00-05:00", "2026-12-22T09:18:00-05:00"]); await anda("2027-01-20T00:00:00-05:00");
  t("🔴 “deixar para janeiro”: nada em dezembro, e o último toque sai em 04/01 às 9h", saidas().join() === "04/01 09:00" && prompts[0].includes("terminou em 04/01"), saidas());

  comeca("2026-06-10T10:01:00-04:00"); cena([["2026-06-10T10:00:00-04:00", "Vamos deixar para o ano que vem"]], ["2026-06-10T12:01:00-04:00", "2026-06-11T10:01:00-04:00"]); await anda("2026-08-20T00:00:00-04:00");
  t("“ano que vem”, dito em junho: a sequência termina sem toque e sem ficar girando", enviadas.length === 0 && situacao() === "1:cancelled 2:cancelled" && esperas().length === 2, { f: situacao() });

  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, SETE); await anda("2026-12-26T17:00:00-05:00");
  db.message_queue.push({ id: "mq-novo", agent_id: "ag-1", location_id: "L1", contact_id: "C1", channel: "SMS", message_body: "Oi, consertei o carro", message_direction: "inbound", received_at: new Date().toISOString(), status: "completed" });
  await anda("2027-01-10T00:00:00-05:00");
  t("o lead voltou por conta: a sequência antiga acaba, como sempre foi", enviadas.length === 0 && !situacao().includes("pending"), situacao());

  comeca("2026-12-08T12:01:00-05:00"); cena([["2026-12-08T09:00:00-05:00", "Vou falar com meu marido e te aviso"], ["2026-12-08T12:00:00-05:00", "Ele topou, quanto fica por mês?"]], ["2026-12-08T14:01:00-05:00"]); await anda("2026-12-09T00:00:00-05:00");
  t("voltou com uma pergunta: o toque de 2 h sai normalmente", saidas().join() === "08/12 14:01" && !prompts[0].includes("PEDIU TEMPO") && numero(0) === "1", saidas());

  comeca("2026-12-08T12:01:00-05:00"); cena([["2026-12-08T12:00:00-05:00", "Quero uma cotação"]], ["2026-12-08T14:01:00-05:00"]);
  db.message_queue.push({ ...db.message_queue[0], id: "mq-saida", message_direction: "outbound", message_body: "Vou ver com a equipe e te aviso", received_at: "2026-12-08T17:00:30.000Z" }); await anda("2026-12-09T00:00:00-05:00");
  t("“te aviso” escrito por nós não segura o toque", saidas().join() === "08/12 14:01", saidas());

  comeca("2026-12-08T12:01:00-05:00"); cena([["2026-12-08T12:00:00-05:00", "Tenho 45 anos, moro na Flórida e não fumo"]], ["2026-12-08T14:01:00-05:00", "2026-12-09T12:01:00-05:00"]); await anda("2026-12-10T00:00:00-05:00");
  t("sem pedido de tempo nada muda: hora, número e texto", saidas().join() === "08/12 14:01,09/12 12:01" && numero(1) === "2" && !prompts.join().includes("PEDIU TEMPO") && esperas().length === 0, saidas());

  comeca("2026-12-09T14:42:00-05:00"); cena([["2026-12-09T14:41:00-05:00", "Eu te procuro na semana que vem."]], ["2026-12-09T16:42:00-05:00"], { estado: "California" }); await anda("2026-12-20T00:00:00-05:00");
  t("lead na Califórnia: 9h de segunda no relógio dele (12h ET)", saidas().join() === "14/12 12:00", saidas());

  comeca("2026-12-08T14:01:00-05:00"); cena([["2026-12-08T14:00:00-05:00", "Vou pensar e te aviso"]], ["2026-12-08T16:01:00-05:00"], { canal: "Instagram" }); await anda("2026-12-12T00:00:00-05:00");
  t("Instagram: a espera de 20 h cabe na janela de 24 h, e o toque sai", saidas().join() === "09/12 10:00", { s: saidas(), l: db.execution_log.map((l) => l.action_payload) });
  comeca("2026-12-09T14:01:00-05:00"); cena([["2026-12-09T14:00:00-05:00", "Eu te procuro na semana que vem."]], ["2026-12-09T16:01:00-05:00"], { canal: "Instagram" }); await anda("2026-12-20T00:00:00-05:00");
  t("Instagram, semana que vem: a janela do canal fecha antes, e nada sai", enviadas.length === 0 && situacao() === "1:cancelled", situacao());

  comeca("2026-12-08T10:01:00-05:00"); cena([["2026-12-08T10:00:00-05:00", "Vou pensar e te aviso"]], ["2026-12-08T13:01:00-05:00"], { textos: ["Me manda seus dados rapidinho?"] }); await anda("2026-12-20T00:00:00-05:00");
  t("texto escrito pelo dono da conta também espera", saidas().join() === "09/12 08:00" && prompts[0].includes("Me manda seus dados rapidinho?") && prompts[0].includes("PEDIU TEMPO"), saidas());

  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, [SETE[0]]); quebraFila = true; await anda("2026-12-26T17:00:00-05:00");
  t("leitura do banco falhou: o toque sai como sempre (nunca trava a fila)", saidas().join() === "26/12 16:41", { s: saidas(), f: situacao() });
  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, [SETE[0]]); quebraRemarcacao = true; await anda("2026-12-26T17:00:00-05:00");
  t("remarcação falhou: idem, sem toque preso em processamento", saidas().join() === "26/12 16:41" && situacao() === "1:sent", { s: saidas(), f: situacao() });
  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, [SETE[0]]); quebraRegistro = true; await anda("2026-12-26T17:00:00-05:00");
  t("só o registro falhou: a espera vale do mesmo jeito", enviadas.length === 0 && situacao() === "1:pending", { s: saidas(), f: situacao() });
  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, [SETE[0]]); noMeio = () => { db.scheduled_followups[0].status = "cancelled"; }; await anda("2026-12-28T00:00:00-05:00");
  t("o lead respondeu durante a decisão: o toque cancelado não volta para a fila", enviadas.length === 0 && situacao() === "1:cancelled", situacao());

  comeca("2026-12-26T14:41:00-05:00"); cena(OLIVIO, SETE.slice(0, 3)); comeca("2026-12-27T08:30:00-05:00"); await anda("2026-12-27T08:31:00-05:00");
  t("três toques vencidos de uma vez (fila parada): dois somem e um fica para o fim da espera", enviadas.length === 0 && situacao() === "1:cancelled 2:cancelled 3:pending" && et(String(db.scheduled_followups[2].scheduled_at)) === "27/12 09:49", { f: db.scheduled_followups.map((f) => [f.status, et(String(f.scheduled_at))]) });

  console.log("\n6) O texto que o modelo lê");
  const base = { config: { personality: { name: "Bruna" }, follow_up_config: {} } as never, attemptNumber: 1, locationName: "Conta", currentDate: "28/12/2026", timezone: NY, recentHistory: "LEAD: Falamos assim que eu puder" };
  const sem = buildFollowUpPrompt(base), com = buildFollowUpPrompt({ ...base, pedidoDeTempo: { fala: "Falamos assim\nque eu puder", em: "26/12", ate: "27/12" } });
  const bloco = com.slice(com.indexOf("\n\n## O LEAD PEDIU TEMPO"), com.indexOf("\n\n## DECIDA PRIMEIRO"));
  t("sem pedido, o texto é o de hoje; com pedido, só entra o bloco", com.replace(bloco, "") === sem && !sem.includes("PEDIU TEMPO"));
  t("a frase do lead entra em uma linha só (não vira instrução)", bloco.includes('"Falamos assim que eu puder"'));
  t("sem travessão", !/[\u2014\u2013]/.test(bloco));

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
