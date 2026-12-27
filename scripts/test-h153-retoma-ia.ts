/**
 * H153: "retoma a IA com X", a frase que o aviso de pausa manda o rep responder, passa a funcionar (Vergus, 23/12/2026).
 *
 * Partes 1 e 2: as regras puras (qual IA volta, de qual lead o rep fala). Parte 3: a ferramenta inteira, pelo
 * executeTool, com banco falso no nível do fetch e o aviso como chegou. Partes 4 e 5: a espera de 60 min depois de
 * a equipe escrever e a trava de "disse que fez e não fez". Não toca rede: host fora do falso lança.
 *   npx tsx scripts/test-h153-retoma-ia.ts
 */
import { evaluateShouldRespond } from "@/lib/queue/should-respond";
import type { HandoffPolicy, LeadContext } from "@/types/agent";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake", TZ: "UTC",
});

let ok = 0, fail = 0;
process.exitCode = 1; // sem chegar ao fim, é falha
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

type Linha = Record<string, unknown>;
const LOC = "CONTA-VERGUS", REP = "rep-1", BIA = "ag-bia", LAURA_IA = "ag-laura", HELENA = "ag-helena";
const LAURA = "JERiocLeadLaura00001", OUTRA_LAURA = "OutraLauraLead000002", MARILZE = "MarilzeLead000000003", SEM_NOME = "SemNomeLead000000004";
const POR_GENTE = "auto_pause:human_message:history";
const aviso = (em: string, lead: string, nome: string | null, fone: string): Linha => ({
  rep_id: REP, role: "agent", created_at: em,
  content: `🤖 Pausei a IA na conversa com ${nome ? `*${nome}* (${fone})` : `o contato ${fone}`} porque apareceu uma resposta que parece de outra pessoa/automação (nessa conta o WhatsApp não distingue bem quem enviou). Se foi engano, responde "retoma a IA com ${nome || fone}" que eu ligo de volta.`,
  metadata: { source: "lead_handoff_notification", task_type: "auto_pause", handoff_reason: POR_GENTE, lead_contact_id: lead, lead_name: nome, agent_id: BIA },
});
const conversa = (agent_id: string, contact_id: string, motivo: string | null, extra: Linha = {}): Linha => ({
  agent_id, contact_id, location_id: LOC, conversation_id: "conv", status: motivo ? "handed_off" : "active", message_count: 6, triggered_automations: [],
  ai_paused_at: motivo ? "2026-12-24T03:07:12.000Z" : null, ai_paused_reason: motivo, ai_resumed_at: null, ...extra,
});

// --- relógio, banco falso (com os filtros que decidem) e rede fechada ---
const RealDate = Date;
const AGORA = RealDate.parse("2026-12-24T03:13:28.000Z"); // 23/12 às 22:13 ET, quando o rep respondeu
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(AGORA); else super(...(a as [number])); }
  static now() { return AGORA; }
} as DateConstructor;
let db: Record<string, Linha[]> = {};
let escritas: string[] = [];
let foraDoAr: string | null = null;
const json = { "content-type": "application/json" };
globalThis.fetch = (async (entrada: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(entrada instanceof Request ? entrada.url : entrada));
  if (url.host !== "sb.fake") throw new Error(`rede proibida no teste: ${url.host}`);
  const metodo = (init?.method || "GET").toUpperCase(), tabela = url.pathname.replace(/^\/rest\/v1\//, "");
  if (foraDoAr === `${metodo} ${tabela}`) return new Response(JSON.stringify({ message: "banco fora" }), { status: 500, headers: json });
  const campo = (l: Linha, k: string) => (k.includes("->>") ? (l[k.split("->>")[0]] as Linha)?.[k.split("->>")[1]] : l[k]);
  let linhas = (db[tabela] || []).filter((l) => [...url.searchParams].every(([k, v]) => {
    if (["select", "order", "limit", "columns"].includes(k)) return true;
    const x = campo(l, k);
    if (v.startsWith("eq.")) return String(x) === v.slice(3);
    if (v.startsWith("in.(")) return v.slice(4, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
    if (v.startsWith("gte.")) return RealDate.parse(String(x)) >= RealDate.parse(v.slice(4));
    throw new Error(`filtro que o banco falso não conhece: ${k}=${v}`);
  }));
  if (metodo === "PATCH") {
    const patch = JSON.parse(String(init!.body)) as Linha;
    linhas.forEach((l) => Object.assign(l, patch));
    escritas.push(`${tabela}:${linhas.length}`);
  } else if (metodo === "POST" && tabela === "admin_signals") {
    escritas.push("admin_signals");
    return new Response("", { status: 201 });
  } else if (metodo !== "GET") throw new Error(`escrita que o teste não espera: ${metodo} ${tabela}`);
  if (url.searchParams.get("order") === "created_at.desc") linhas = linhas.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  linhas = linhas.slice(0, Number(url.searchParams.get("limit") || 1000));
  if ((new Headers(init?.headers).get("accept") || "").includes("vnd.pgrst.object+json"))
    return linhas.length ? new Response(JSON.stringify(linhas[0]), { status: 200, headers: json })
      : new Response(JSON.stringify({ code: "PGRST116", message: "no rows", details: "0 rows" }), { status: 406, headers: json });
  return new Response(JSON.stringify(linhas), { status: 200, headers: json });
}) as typeof fetch;

const ia = (id: string, name: string, status = "active", cfg: Linha = {}): Linha => ({
  id, name, status, type: id === LAURA_IA ? "recruitment_agent" : "sales_agent", location_id: LOC,
  agent_configs: { max_messages_per_conversation: 50, auto_pause_on_human_message: true, skip_if_team_contacted: false, ...cfg },
});
/** O estado de 23/12: três avisos, a Bia pausada com as duas leads, a Helena desligada na conta. */
function vergus() {
  escritas = []; foraDoAr = null;
  db = {
    agents: [ia(BIA, "Bia"), ia(LAURA_IA, "Laura", "active", { max_messages_per_conversation: 30 }), ia(HELENA, "Helena", "inactive")],
    agent_configs: [{ agent_id: BIA, automations: [] }, { agent_id: LAURA_IA, automations: null }],
    conversation_state: [conversa(BIA, LAURA, POR_GENTE), conversa(BIA, MARILZE, POR_GENTE)],
    message_queue: [
      { id: "m1", agent_id: BIA, contact_id: LAURA, message_direction: "inbound", status: "completed", received_at: "2026-12-24T03:07:40.000Z" },
      { id: "m2", agent_id: BIA, contact_id: LAURA, message_direction: "inbound", status: "completed", received_at: "2026-12-24T03:09:00.000Z" },
    ],
    sparkbot_messages: [
      aviso("2026-12-24T03:07:16.000Z", LAURA, "Laura", "+14075550882"),
      aviso("2026-12-23T22:40:00.000Z", MARILZE, "Marilze Souza", "+16175550943"),
      { rep_id: REP, role: "user", created_at: "2026-12-24T03:13:28.000Z", content: "Retoma a IA com Laura", metadata: { source: "sparkzap" } },
    ],
  };
}

async function main() {
  const { escolherIaParaRetomar } = await import("@/lib/agents/retomar-ia");
  const { acharLeadDoAviso, pediuParaParar, faltouDizerQuem } = await import("@/lib/account-assistant/pedido-ia-do-lead");
  const { executeTool, getAllToolDefinitions, TOOL_REGISTRY } = await import("@/lib/account-assistant/tools");
  const { analyzeCoherence } = await import("@/lib/account-assistant/core/coherence-gate");
  const { safeToolNames } = await import("@/lib/account-assistant/webhook-commands/run");

  console.log("\n1) Qual IA volta");
  {
    const IA = { bia: { id: BIA, nome: "Bia", ligada: true, limiteDeMensagens: 50, paraSeEquipeEscrever: true }, laura: { id: LAURA_IA, nome: "Laura", ligada: true, limiteDeMensagens: 30, paraSeEquipeEscrever: true }, helena: { id: HELENA, nome: "Helena", ligada: false, limiteDeMensagens: null, paraSeEquipeEscrever: false } };
    const todas = Object.values(IA);
    const l = (agent_id: string, motivo: string | null, message_count = 6) => ({ agent_id, ai_paused_at: motivo ? "2026-12-24T03:07:12Z" : null, ai_paused_reason: motivo, message_count });
    const e = (linhas: ReturnType<typeof l>[], pedido?: string) => {
      const r = escolherIaParaRetomar(linhas, todas, pedido);
      return "ia" in r ? `${r.tipo}:${r.ia.nome}` : r.tipo === "qual_ia" ? `qual_ia:${r.opcoes.map((o) => o.nome).join("+")}` : r.tipo;
    };
    t("pausada porque a equipe escreveu: volta", e([l(BIA, POR_GENTE)]) === "retomar:Bia");
    t("pausada depois de agendar: volta, foi o rep que pediu", e([l(BIA, "post_booking:stop_and_handoff")]) === "retomar:Bia");
    t("a outra foi desligada pelo seletor: volta a que a equipe interrompeu", e([l(LAURA_IA, "manual_ui:switch:user_x"), l(BIA, POR_GENTE)]) === "retomar:Bia");
    t("a única linha é a do seletor: volta ela", e([l(BIA, "manual_ui:switch:user_x")]) === "retomar:Bia");
    t("a outra está desligada na conta: não vira pergunta", e([l(HELENA, POR_GENTE), l(BIA, POR_GENTE)]) === "retomar:Bia");
    t("as duas interrompidas: pergunta qual", e([l(BIA, POR_GENTE), l(LAURA_IA, POR_GENTE)]) === "qual_ia:Bia+Laura");
    t("o rep escolheu: volta a escolhida", e([l(BIA, POR_GENTE), l(LAURA_IA, POR_GENTE)], LAURA_IA) === "retomar:Laura");
    t("🔴 escolheu uma, mas a outra está atendendo: duas não", e([l(BIA, null), l(LAURA_IA, POR_GENTE)], LAURA_IA) === "outra_ia_atende:Bia");
    t("🔴 sem escolha, com outra atendendo: duas não", e([l(BIA, null), l(LAURA_IA, POR_GENTE)]) === "outra_ia_atende:Bia");
    t("uma atende e a outra saiu pelo seletor: já está ligada", e([l(BIA, null), l(LAURA_IA, "manual_ui:switch:user_x")]) === "ja_atende:Bia");
    t("não estava pausada: já está ligada", e([l(BIA, null)]) === "ja_atende:Bia");
    t("🔴 o lead mandou parar: não volta", e([l(BIA, "opt_out:parar")]) === "lead_pediu_para_parar");
    t("🔴 o lead mandou parar para uma das IAs: nenhuma volta", e([l(LAURA_IA, "opt_out:stop"), l(BIA, POR_GENTE)]) === "lead_pediu_para_parar");
    t("IA desligada na conta: tirar a pausa não adianta", e([l(HELENA, POR_GENTE)]) === "ia_desligada_na_conta:Helena");
    t("não pausada, mas desligada na conta", e([l(HELENA, null)]) === "ia_desligada_na_conta:Helena");
    t("chegou ao limite de mensagens: pararia de novo", e([l(BIA, "max_messages_per_conversation:50/50", 50)]) === "limite_de_mensagens:Bia");
    t("uma antes do limite ainda volta", e([l(BIA, POR_GENTE, 49)]) === "retomar:Bia");
    t("nunca conversou com IA nenhuma", e([]) === "nunca_conversou");
    t("linha de IA que não é de lead não conta", e([l("ag-sparkbot", POR_GENTE)]) === "nunca_conversou");
    t("pediu uma IA que não conhece esse lead", e([l(BIA, POR_GENTE)], LAURA_IA) === "nunca_conversou");
  }

  console.log("\n2) De qual lead o rep está falando");
  {
    const a = (em: string, contactId: string, nome: string | null, fone = "+14075550882") => ({ contactId, nome, em, texto: `🤖 Pausei a IA na conversa com ${nome || `o contato ${fone}`} ... "retoma a IA com ${nome || fone}"` });
    const hoje = "2026-12-24T03:07:16Z", ontem = "2026-12-22T22:40:00Z";
    const quem = (lista: ReturnType<typeof a>[], dito?: string | null) => { const r = acharLeadDoAviso(lista, dito, AGORA); return r.tipo === "achou" ? r.contactId : r.tipo === "varios" ? `varios:${r.opcoes.length}` : r.tipo; };
    t("o nome do aviso", quem([a(hoje, LAURA, "Laura"), a(ontem, MARILZE, "Marilze Souza")], "Laura") === LAURA);
    t("sem acento e em minúscula", quem([a(hoje, LAURA, "Láura")], "laura") === LAURA);
    t("só o primeiro nome", quem([a(hoje, LAURA, "Laura"), a(ontem, MARILZE, "Marilze Souza")], "marilze") === MARILZE);
    t("letra trocada", quem([a(ontem, MARILZE, "Marilze Souza")], "Marilse") === MARILZE);
    t("igual vence parecido", quem([a(ontem, OUTRA_LAURA, "Laura Mendes"), a(hoje, LAURA, "Laura")], "Laura") === LAURA);
    t("🔴 duas leads com o mesmo nome: pergunta", quem([a(hoje, LAURA, "Laura"), a(ontem, OUTRA_LAURA, "Laura")], "Laura") === "varios:2");
    t("dois avisos da mesma lead não são dúvida", quem([a(hoje, LAURA, "Laura"), a(ontem, LAURA, "Laura")], "Laura") === LAURA);
    t("🔴 nome que não está em aviso nenhum: não chuta", quem([a(hoje, LAURA, "Laura")], "Maristela") === "nenhum");
    t("lead sem nome: vale o telefone do aviso", quem([a(hoje, SEM_NOME, null, "+16175550943"), a(hoje, LAURA, "Laura")], "+1 (617) 555-0943") === SEM_NOME);
    t("telefone que não está em aviso nenhum", quem([a(hoje, SEM_NOME, null, "+16175550943")], "+1 (617) 555-0000") === "nenhum");
    t("só 'retoma a IA', com um aviso recente", quem([a(hoje, LAURA, "Laura"), a("2026-12-20T10:00:00Z", MARILZE, "Marilze Souza")]) === LAURA);
    t("🔴 só 'retoma a IA', com dois avisos recentes: pergunta", quem([a(hoje, LAURA, "Laura"), a("2026-12-23T22:40:00Z", MARILZE, "Marilze Souza")], "") === "varios:2");
    t("🔴 só 'retoma a IA', com aviso de dias atrás: não chuta", quem([a("2026-12-20T10:00:00Z", MARILZE, "Marilze Souza")]) === "nenhum");
  }

  console.log("\n2b) O que o rep escreveu manda mais do que o modelo entendeu");
  {
    for (const f of ["pausa a IA com a Marilze, eu vou falar com ela", "Pausa a IA com a Marilze que eu vou ligar pra ela", "para a IA com a Marilze", "desliga a IA com a Marilze", "desativa o robô pra Marilze",
      "tira a IA da conversa da Marilze", "pode pausar com a Marilze", "para de responder a Marilze", "retoma a IA com a Laura\npausa a IA com a Marilze", "pausa a IA com a Marilze\nobrigado"])
      t(`🔴 quer parar: "${f.replace(/\n/g, " ⏎ ")}"`, pediuParaParar(f));
    for (const f of ["Retoma a IA com Laura", "Eu ja pedi para vc nao interferir na conversa das minhas ias… pq vc continua?\nRetoma a IA com Laura", "pode voltar a ia", "liga a IA de volta com a Maristela", "tira a pausa da Laura",
      "tira essa pausa da ia", "desliga a pausa com a Laura", "essa pausa foi engano", "não pausa a IA com a Laura", "para de pausar a IA!", "pausa a IA com a Marilze\nretoma com a Laura", "pausa a IA com a Marilze\npode voltar a ia", "pausa o disparo\nsim",
      "manda mensagem para a Marilze com o link\nsim", "desliga o lembrete das 8h\npode", "me tira essa dúvida com a Marilze\nsim", "", "sim, pra Laura"])
      t(`não quer parar: "${f.replace(/\n/g, " ⏎ ")}"`, !pediuParaParar(f));
    t("sem a fala em mãos, não barra", !pediuParaParar(null) && !faltouDizerQuem("Laura", null));

    for (const [dito, f] of [["Marilze Souza", "pode voltar a ia"], ["Laura", "Vc sabe qtos whatsapp da para vincular?\nretoma a IA"], ["Marilze", "marca a reunião com a Marilze amanhã\npode voltar a ia"], ["+1 617 555-0943", "religa a ia"], ["Maria de Souza", "retoma a IA de atendimento"]])
      t(`🔴 "${f.replace(/\n/g, " ⏎ ")}" não disse que é ${dito}`, faltouDizerQuem(dito, f));
    for (const [dito, f] of [["Laura", "Retoma a IA com Laura"], ["Laura", "retoma com a Lau"], ["Marilze Souza", "liga a ia com a marilse"], ["Laura", "a IA está pausada com a Laura?\npode religar"], ["Laura", "pode voltar a ia\nas duas"],
      ["Laura", "pode voltar a ia\na primeira"], ["Laura", "pode voltar a ia\nsim, pode religar"], ["Laura", "pode voltar a ia\nsim"], ["+1 (617) 555-0943", "retoma a ia com o 617 555 0943"], ["+16175550943", "retoma a ia com o final 0943"]])
      t(`"${f.replace(/\n/g, " ⏎ ")}" disse que é ${dito}`, !faltouDizerQuem(dito, f));
  }

  console.log("\n3) A ferramenta, do pedido à gravação");
  const ctx = { rep: { id: REP, phone: "+15550001", ghl_users: [] }, locationId: LOC, companyId: "cia", ghlClient: {}, confirmationMode: "high_only" } as never;
  type R = { status: string; message?: string; retryable?: boolean; data?: Linha; candidates?: { id: string; label: string }[] };
  const pede = async (args: Linha, c: unknown = ctx) => (await executeTool("resume_lead_ai", args, c as never)) as unknown as R;
  const da = (agente: string, lead: string) => db.conversation_state.find((l) => l.agent_id === agente && l.contact_id === lead)!;

  vergus();
  let r = await pede({ lead_name: "Laura" });
  t("🔴 'Retoma a IA com Laura': religa a Bia com a LEAD Laura", r.status === "ok" && r.data?.retomada === true && r.data?.ia === "Bia" && r.data?.contact_id === LAURA, r);
  t("a pausa saiu, e ficou gravado quem religou e quando", da(BIA, LAURA).ai_paused_at === null && da(BIA, LAURA).ai_paused_reason === null && da(BIA, LAURA).status === "active" && da(BIA, LAURA).ai_resumed_at === "2026-12-24T03:13:28.000Z", da(BIA, LAURA));
  t("só a conversa da Laura mudou", escritas.join() === "conversation_state:1" && da(BIA, MARILZE).ai_paused_at !== null, escritas);
  t("a equipe já tinha falado: não responde o que ficou para trás", db.message_queue.every((m) => m.status === "completed") && String(r.data?.quando_ela_fala).startsWith("na próxima mensagem"), r.data);
  t("avisa que ela para de novo se a equipe escrever", String(r.data?.avise_o_rep).includes("para de novo"));
  escritas = [];
  r = await pede({ lead_name: "Laura" });
  t("pedir de novo não grava nada e diz que já estava ligada", r.status === "ok" && r.data?.retomada === false && escritas.length === 0 && String(r.data?.motivo).includes("já está ligada"), r);

  vergus(); da(BIA, LAURA).ai_paused_reason = "ai_parse_failure_loop";
  r = await pede({ contact_id: LAURA });
  t("pausa por erro nosso: recupera as 2 mensagens que ficaram sem resposta", db.message_queue.every((m) => m.status === "pending") && String(r.data?.quando_ela_fala).startsWith("agora"), r);
  vergus(); db.agents[0] = ia(BIA, "Bia", "active", { auto_pause_on_human_message: false });
  r = await pede({ lead_name: "Laura" });
  t("com a regra de parar desligada, não fala dela", r.data?.retomada === true && !("avise_o_rep" in r.data!), r);
  vergus(); db.agents[0].agent_configs = [db.agents[0].agent_configs];
  t("configuração em lista (como o banco às vezes devolve)", String((await pede({ lead_name: "Laura" })).data?.avise_o_rep).includes("para de novo"));

  const recusa = async (nome: string, arruma: () => void, args: Linha, trecho: string, status = "error") => {
    vergus(); arruma();
    const x = await pede(args);
    await new Promise((r) => setTimeout(r, 15)); // o alerta interno sai sem ninguém esperar por ele
    t(`${nome}: recusa, explica, não grava e não vira alerta de erro`, x.status === status && String(x.message).includes(trecho) && escritas.length === 0, { x, escritas });
  };
  await recusa("🔴 lead pediu para parar", () => { da(BIA, LAURA).ai_paused_reason = "opt_out:parar"; }, { lead_name: "Laura" }, "pediu pra parar");
  await recusa("IA desligada na conta", () => { db.agents[0].status = "inactive"; }, { lead_name: "Laura" }, "desligada na conta inteira");
  await recusa("limite de mensagens", () => { da(BIA, LAURA).message_count = 50; }, { lead_name: "Laura" }, "limite de 50 mensagens");
  await recusa("outra IA atendendo", () => { db.conversation_state.push(conversa(LAURA_IA, LAURA, null)); }, { lead_name: "Laura" }, "outra IA, a Laura");
  await recusa("lead sem aviso", () => {}, { lead_name: "Maristela" }, "search_contacts", "not_found");
  await recusa("🔴 lead de outra conta", () => { da(BIA, LAURA).location_id = "OUTRA-CONTA"; }, { contact_id: LAURA }, "conta ativa", "not_found");
  await recusa("🔴 aviso que foi para outro rep", () => { db.sparkbot_messages.forEach((m) => { m.rep_id = "rep-2"; }); }, { lead_name: "Laura" }, "Não avisei", "not_found");
  await recusa("id inventado", () => {}, { contact_id: "laura" }, "inválido");
  await recusa("banco fora na hora de gravar", () => { foraDoAr = "PATCH conversation_state"; }, { lead_name: "Laura" }, "CONTINUA parada");
  await recusa("banco fora na hora de ler o aviso", () => { foraDoAr = "GET sparkbot_messages"; }, { lead_name: "Laura" }, "CONTINUA parada");

  vergus(); db.sparkbot_messages.push(aviso("2026-12-23T12:00:00.000Z", OUTRA_LAURA, "Laura", "+15085550001"));
  r = await pede({ lead_name: "Laura" });
  t("🔴 duas Lauras avisadas: devolve as duas e não grava", r.status === "ambiguous" && r.candidates?.map((c) => c.id).join() === `${LAURA},${OUTRA_LAURA}` && escritas.length === 0, r);
  vergus(); db.conversation_state.push(conversa(LAURA_IA, LAURA, POR_GENTE));
  r = await pede({ lead_name: "Laura" });
  t("duas IAs pausadas com ela: pergunta qual e não grava", r.data?.ai_action === "ASK_USER_AND_RETRY" && (r.data?.opcoes as Linha[]).length === 2 && escritas.length === 0, r);
  r = await pede({ contact_id: LAURA, agent_id: LAURA_IA });
  t("com a escolha, religa só a escolhida", r.data?.ia === "Laura" && da(LAURA_IA, LAURA).ai_paused_at === null && da(BIA, LAURA).ai_paused_at !== null, r);

  const falou = (repMessage: string) => ({ ...(ctx as object), repMessage });
  vergus();
  r = await pede({ lead_name: "Marilze Souza" }, falou("pode voltar a ia"));
  t("🔴 laboratório: o modelo escolheu a Marilze sozinho, e a tool devolve a pergunta", r.status === "ambiguous" && r.candidates?.length === 2 && escritas.length === 0, r);
  r = await pede({ lead_name: "Marilze Souza" }, falou("pode voltar a ia\na marilze"));
  t("com a resposta dele, religa a Marilze", r.data?.retomada === true && r.data?.contact_id === MARILZE, r);
  vergus(); db.sparkbot_messages = [db.sparkbot_messages[0]];
  r = await pede({ lead_name: "Laura" }, falou("pode voltar a ia"));
  t("com um aviso só, não há o que perguntar", r.data?.retomada === true && r.data?.contact_id === LAURA, r);
  vergus(); db.sparkbot_messages = [db.sparkbot_messages[0]];
  r = await pede({ lead_name: "Maristela" }, falou("pode voltar a ia"));
  t("🔴 com um aviso só, e o nome da chamada é outro: não religa quem sobrou", r.status === "not_found" && escritas.length === 0, r);
  for (const args of [{ lead_name: "Marilze" }, { contact_id: MARILZE }]) {
    vergus();
    r = await pede(args, falou("pausa a IA com a Marilze, eu vou falar com ela"));
    t(`🔴 laboratório: pediu para PAUSAR e o modelo chamou esta tool (${Object.keys(args)[0]}): continua pausada`, r.status === "error" && String(r.message).includes("PARAR") && da(BIA, MARILZE).ai_paused_at !== null && escritas.length === 0, r);
  }

  vergus();
  r = await pede({ lead_name: "Laura" }, { ...(ctx as object), testSessionId: "sessao-de-teste" });
  t("🔴 em sessão de teste não grava", r.data?.simulated === true && escritas.length === 0, r);
  r = await pede({ lead_name: "Laura" }, { ...(ctx as object), confirmationMode: "always" });
  t("conta que confirma tudo: pergunta antes", r.status === "error" && String(r.message).includes("confirma") && escritas.length === 0, r);
  t("no catálogo do robô, com risco médio", getAllToolDefinitions().some((d) => d.name === "resume_lead_ai") && TOOL_REGISTRY.resume_lead_ai.def.risk === "medium");
  t("🔴 automação não consegue religar por comando", !safeToolNames().includes("resume_lead_ai"));

  console.log("\n4) Religada, ela não fica mais 60 min calada");
  {
    const politica = { enabled: true, skip_if_human_replied_within_minutes: 60, skip_if_lead_requested_human: true, notify_rep_via_sparkbot: true, custom_keywords_handoff: ["atendente"] } as unknown as HandoffPolicy;
    const d = (humano: string | null, religada: string | null | undefined, texto = "Oi, ainda dá para marcar?") =>
      evaluateShouldRespond({ last_human_outbound_at: humano, recent_messages: [], opportunities: [], notes: [] } as unknown as LeadContext, texto, politica, "2026-11-19T21:58:00.000Z", religada).decision;
    t("a equipe escreveu há 3 min e ninguém religou: espera, como hoje", d("2026-11-19T21:54:50.000Z", null) === "skip" && d("2026-11-19T21:54:50.000Z", undefined) === "skip");
    t("🔴 religada depois da mensagem da equipe (Alves Cury, 19/11): fala", d("2026-11-19T21:54:50.000Z", "2026-11-19T21:55:10.000Z") === "respond");
    t("🔴 a equipe escreveu de novo depois de religar: espera", d("2026-11-19T21:56:30.000Z", "2026-11-19T21:55:10.000Z") === "skip");
    t("religada há semanas não vale para a mensagem de hoje", d("2026-11-19T21:54:50.000Z", "2026-11-04T02:28:00.000Z") === "skip");
    t("data que não dá para ler: espera", d("2026-11-19T21:54:50.000Z", "ontem") === "skip");
    t("religada, mas o lead pediu uma pessoa: não fala", d("2026-11-19T21:54:50.000Z", "2026-11-19T21:55:10.000Z", "quero falar com um atendente") === "skip");
    t("sem mensagem da equipe: fala", d(null, "2026-11-19T21:55:10.000Z") === "respond" && d(null, null) === "respond");
  }

  console.log("\n5) Dizer que religou sem ter religado não passa");
  {
    const fez = [{ name: "resume_lead_ai", result: { status: "ok", data: { retomada: true } } }];
    const recusou = [{ name: "resume_lead_ai", result: { status: "error", message: "A IA continua como estava." } }];
    const outra = [{ name: "add_tag", result: { status: "ok", data: {} } }];
    const passa = (texto: string, chamadas: { name: string; result: unknown }[]) => analyzeCoherence(texto, chamadas as never).coherent;
    for (const frase of ["Pronto, retomei a IA com a Laura!", "Religuei a IA nessa conversa ✅", "Liguei de volta a IA com a Laura.", "A IA foi retomada com a Laura.", "IA já está religada 👍"]) {
      t(`"${frase}"`, passa(frase, fez) && !passa(frase, []) && !passa(frase, recusou) && !passa(frase, outra), { fez: passa(frase, fez), nada: passa(frase, []), recusou: passa(frase, recusou), outra: passa(frase, outra) });
    }
    for (const frase of ["A IA ainda está pausada com a Laura.", "Quer que eu religue a IA com a Laura?", "Não consegui retomar a IA agora, ela continua parada.", "Eu ia te avisar da reunião das 15h.", "Liguei os pontos aqui: a reunião é amanhã."])
      t(`não confunde: "${frase}"`, passa(frase, []), analyzeCoherence(frase, []).violations);
  }

  console.log("\n6) Dizer que pausou também não");
  {
    const passa = (texto: string, fala?: string | null) => analyzeCoherence(texto, [], fala).coherent;
    const pediu = "pausa a IA com a Marilze, eu vou falar com ela";
    for (const frase of ["A IA foi pausada na conversa com a *Marilze*. Pode falar direto com ela agora.", "IA pausada na conversa com a Marilze ✅", "Pronto, a IA agora está desligada com ela.", "A IA está pausada na conversa com a Marilze.", "A IA já está pausada com ela."])
      t(`🔴 laboratório: "${frase}"`, !passa(frase, pediu));
    t("a frase honesta passa", passa("Por aqui ainda não dá pra pausar. Desliga no botão da IA, na conversa da Marilze.", pediu) && passa("A IA não está pausada com a Marilze, e por aqui eu não consigo pausar.", pediu));
    t("explicar uma pausa que já existe não é mentira", passa("A IA foi pausada com a Laura porque apareceu uma resposta da equipe.", "por que a IA parou com a Laura?") && passa("A IA foi pausada com a Laura.", null) && passa("A IA foi pausada com a Laura."));
  }

  console.log(`\n${fail === 0 ? "✅" : "❌"} ${ok}/${ok + fail} passaram`);
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch((e) => { console.error("ERRO:", e); process.exit(1); });
