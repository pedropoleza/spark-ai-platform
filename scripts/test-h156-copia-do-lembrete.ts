/**
 * H156: a cópia que o SMS da conta faz de um lembrete automático não é "a equipe respondeu" (Alves Cury).
 *
 * Parte 1: a regra pura. Parte 2: `loadLeadHistory` + `evaluateShouldRespond`, como o processor chama, com
 * CRM e banco falsos no nível do fetch. Horário, fonte e usuário das mensagens da Maryane e da Ellen são os
 * reais (24 e 27/12/2026). Qualquer host fora dos falsos lança.
 *   npx tsx scripts/test-h156-copia-do-lembrete.ts
 */
import { ehEspelhoDeEnvio, decidirPausaPeloHistorico, type MensagemDoHistoricoGhl } from "@/lib/queue/human-takeover";
import { ultimaSaidaHumanaEm } from "@/lib/queue/remarcacao-pos-handoff";
import { evaluateShouldRespond } from "@/lib/queue/should-respond";
import { DEFAULT_HANDOFF_POLICY, type HandoffPolicy, type LeadHistoryConfig } from "@/types/agent";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "CO", TZ: "UTC",
});

let ok = 0, fail = 0;
process.exitCode = 1; // sem chegar ao fim, é falha
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

type M = MensagemDoHistoricoGhl & { id: string; dateAdded: string };
const LOC = "CONTA-1", MARCOS = "user-marcos", TACIANA = "user-taciana";
let n = 0;
const lead = (dateAdded: string, body: string): M => ({ id: `m${++n}`, direction: "inbound", messageType: "TYPE_WHATSAPP", source: "app", body, dateAdded });
const saida = (dateAdded: string, source: string, body: string, userId = "", messageType = source === "app" ? "TYPE_WHATSAPP" : "TYPE_CUSTOM_SMS"): M =>
  ({ id: `m${++n}`, direction: "outbound", messageType, source, userId, body, dateAdded });

// Maryane, 27/12: a IA marcou, a confirmação saiu pela automação e a conta copiou no WhatsApp 1 s depois.
const FECHADO = "Fechado, Maryane! Terça-feira, 12/29, às 10 da manhã no seu horário (11 AM ET). A confirmação chega por aqui. 😊";
const CONFIRMA = "Olá Maryane! Gostaria de confirmar nosso encontro agendado para: 12/29/2026 10:00 AM *no seu fuso horário!*\n\nAqui está o link para nossa videochamada: https://us06web.zoom.us/j/123";
const maryane = (): { ia: M; msgs: M[] } => {
  const ia = saida("2026-12-27T19:33:41.000Z", "app", FECHADO, MARCOS);
  return { ia, msgs: [
    lead("2026-12-27T19:33:10.000Z", "Terça as 10 am"),
    ia,
    saida("2026-12-27T19:33:49.000Z", "workflow", CONFIRMA, MARCOS),
    saida("2026-12-27T19:33:50.000Z", "workflow", "Prezado(a) Maryane, gostaríamos de confirmar o agendamento.", MARCOS, "TYPE_EMAIL"),
    saida("2026-12-27T19:33:50.000Z", "app", CONFIRMA),
    lead("2026-12-27T19:36:58.000Z", "Agora São 1:36 pm no Texas"),
  ] };
};
// Ellen, 27/12: o lembrete da véspera sai às 9:31 e ela avisa que não vai poder.
const LEMBRETE = "Olá Ellen! Lembrete: nosso encontro está agendado para amanhã às 9:30 AM. Aqui está o link para nossa videochamada: https://us06web.zoom.us/j/456";
const ellen = (): { ia: M; msgs: M[] } => {
  const ia = saida("2026-12-24T11:56:20.000Z", "app", "Fechado, Ellen! Segunda-feira, 12/28, às 9:30 da manhã ET. A confirmação chega por aqui. 😊", MARCOS);
  return { ia, msgs: [
    lead("2026-12-24T11:55:49.000Z", "Fica ótimo!"),
    ia,
    saida("2026-12-27T14:31:15.000Z", "workflow", LEMBRETE, MARCOS),
    saida("2026-12-27T14:31:18.000Z", "app", LEMBRETE),
    lead("2026-12-27T14:58:23.000Z", "Olá não vou conseguir tive uma emergência familiar, preciso remarcar."),
  ] };
};

console.log("\n1) A regra");
{
  const { msgs } = maryane(), copia = msgs[4];
  t("a cópia da confirmação é cópia de automação", ehEspelhoDeEnvio(copia, msgs, { soDeAutomacao: true }));
  t("sem a opção, tudo como antes", ehEspelhoDeEnvio(copia, msgs));
  const doCrm = [saida("2026-12-27T15:55:09.000Z", "api", "Oi Ellen, sem problema nenhum, espero que esteja tudo bem", MARCOS), saida("2026-12-27T15:55:11.000Z", "app", "Oi Ellen, sem problema nenhum, espero que esteja tudo bem")];
  t("cópia do que alguém digitou no CRM: para a pausa é cópia (ela lê o original)", ehEspelhoDeEnvio(doCrm[1], doCrm));
  t("🔴 e para o 'respondeu há pouco' é gente (ele não lê o original)", !ehEspelhoDeEnvio(doCrm[1], doCrm, { soDeAutomacao: true }));
  const tarde = saida("2026-12-27T19:38:00.000Z", "app", CONFIRMA);
  t("🔴 o mesmo texto 4 min depois é de alguém", !ehEspelhoDeEnvio(tarde, [...msgs, tarde], { soDeAutomacao: true }));
  // Modo remarcação (H103): com a conversa nas mãos da equipe, quem responde ao lembrete pedindo para remarcar.
  const e = ellen(), daIa = { textos: [e.ia.body!], ids: [e.ia.id] };
  t("🔴 modo remarcação: a cópia do lembrete não é a equipe escrevendo", ultimaSaidaHumanaEm(e.msgs, daIa) === null, ultimaSaidaHumanaEm(e.msgs, daIa));
  t("🔴 e o que alguém escreveu antes dele continua valendo", ultimaSaidaHumanaEm([saida("2026-12-27T14:10:00.000Z", "app", "Oi Ellen, aqui é o Marcos, tudo bem?"), ...e.msgs], daIa) === "2026-12-27T14:10:00.000Z");
  t("nem o que alguém digitou no CRM, que também vem com cópia", ultimaSaidaHumanaEm([...e.msgs, ...doCrm], daIa) === "2026-12-27T15:55:09.000Z");
}

// --- relógio, CRM e banco falsos, e rede fechada ---
const RealDate = Date;
let agora = 0;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agora); else super(...(a as [number])); }
  static now() { return agora; }
} as DateConstructor;
const JSONH = { "content-type": "application/json" };
let conversa: M[] = [], registro: M[] = [];
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const r = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: JSONH });
  if (url.host === "sb.fake") {
    const tabela = url.pathname.replace(/^\/rest\/v1\//, "");
    if (tabela === "execution_log") return r(200, registro.map((m) => ({ action_payload: { message: [m.body], message_ids: [m.id] } })));
    const token = { company_id: "CO", access_token: "e", refresh_token: "r", expires_in: 86399, updated_at: new RealDate(agora).toISOString() };
    const um = (new Headers(init?.headers).get("accept") || "").includes("vnd.pgrst.object+json");
    return tabela === "ghl_company_tokens" ? r(200, um ? token : [token]) : r(200, um ? {} : []);
  }
  if (url.host === "services.leadconnectorhq.com") {
    if (url.pathname === "/oauth/locationToken") return r(201, { access_token: "conta", expires_in: 86399 });
    if (url.pathname === "/conversations/search") return r(200, { conversations: [{ id: "conv" }] });
    // O CRM devolve da mais nova para a mais velha e respeita o `limit`.
    if (url.pathname.endsWith("/messages")) return r(200, { messages: { messages: [...conversa].reverse().slice(0, Number(url.searchParams.get("limit") || 20)) } });
    if (url.pathname.startsWith("/contacts/") && url.pathname.split("/").length === 3) return r(200, { contact: { id: "C1", name: "Lead", tags: [] } });
    return r(200, {});
  }
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const { loadLeadHistory, invalidateLeadHistoryCache } = await import("@/lib/queue/lead-history");
  // A configuração da Bruna e do Bruno: 30 mensagens, espera de 60 min depois da equipe.
  const cfg: LeadHistoryConfig = { enabled: true, messages_count: 30, include_notes: false, include_opportunities: false, include_tags: true };
  const politica: HandoffPolicy = { ...DEFAULT_HANDOFF_POLICY, enabled: true, skip_if_human_replied_within_minutes: 60 };
  const turno = async (iso: string, msgs: M[], enviosDaIa: M[], config: Partial<LeadHistoryConfig> = {}) => {
    agora = RealDate.parse(iso); conversa = msgs; registro = enviosDaIa;
    invalidateLeadHistoryCache("C1"); // cada cena lê o CRM de novo
    const { log: l, warn: w, error: e } = console;
    console.log = console.warn = console.error = () => {};
    try {
      const h = await loadLeadHistory("C1", "CO", LOC, { ...cfg, ...config });
      const d = evaluateShouldRespond(h, msgs[msgs.length - 1].body || "", politica);
      return { lidas: h.recent_messages.length, humano: h.last_human_outbound_at, decisao: d.decision, motivo: d.decision === "skip" ? d.reason : null };
    } finally { console.log = l; console.warn = w; console.error = e; }
  };
  const fala = (r: Awaited<ReturnType<typeof turno>>) => r.lidas > 0 && r.decisao === "respond" && r.humano === null;

  console.log("\n2) Os dois casos de 27/12");
  {
    const { ia, msgs } = maryane();
    const r = await turno("2026-12-27T19:37:17.000Z", msgs, [ia]);
    t("🔴 Maryane: a IA responde, porque ninguém da equipe escreveu", fala(r), r);
  }
  {
    const { ia, msgs } = ellen();
    const r = await turno("2026-12-27T14:58:43.000Z", msgs, [ia]);
    t("🔴 Ellen: a IA responde quem avisa da emergência 27 min depois do lembrete", fala(r), r);
  }

  console.log("\n3) A equipe de verdade continua segurando a IA");
  const depois = "2026-12-27T19:45:00.000Z";
  const comEquipe = (...extra: M[]) => { const { ia, msgs } = maryane(); return { ia, msgs: [...msgs, ...extra, lead("2026-12-27T19:44:40.000Z", "Ok, combinado então")] }; };
  const espera = (r: Awaited<ReturnType<typeof turno>>, em: string) => r.decisao === "skip" && String(r.motivo).startsWith("human_replied_recently") && r.humano === em;
  {
    const { ia, msgs } = comEquipe(saida("2026-12-27T19:38:01.000Z", "app", "Isso. Marquei 10am pra você que será 11am pra mim"));
    const r = await turno(depois, msgs, [ia]);
    t("🔴 Marcos responde pelo celular: a IA espera", espera(r, "2026-12-27T19:38:01.000Z"), r);
  }
  {
    const TEXTO = "O horário que vai a mensagem é no seu fuso mesmo";
    const { ia, msgs } = comEquipe(saida("2026-12-27T19:38:10.000Z", "api", TEXTO, MARCOS), saida("2026-12-27T19:38:13.000Z", "app", TEXTO));
    const r = await turno(depois, msgs, [ia]);
    t("🔴 Marcos responde pelo CRM (original 'api' e cópia no WhatsApp): a IA espera", espera(r, "2026-12-27T19:38:13.000Z"), r);
  }
  {
    const { ia, msgs } = comEquipe(saida("2026-12-27T19:38:01.000Z", "app", ""));
    const r = await turno(depois, msgs, [ia]);
    t("🔴 áudio de Marcos (sem texto): a IA espera", espera(r, "2026-12-27T19:38:01.000Z"), r);
  }
  {
    const { ia, msgs } = comEquipe(saida("2026-12-27T19:43:30.000Z", "app", CONFIRMA, TACIANA));
    const r = await turno(depois, msgs, [ia]);
    t("🔴 alguém reenvia a confirmação à mão, 10 min depois: a IA espera", espera(r, "2026-12-27T19:43:30.000Z"), r);
  }
  {
    // A equipe escreveu ANTES do lembrete: a cópia não pode esconder a resposta dela.
    const { ia, msgs } = ellen();
    const marcos = saida("2026-12-27T14:20:00.000Z", "app", "Ellen, tudo certo para amanhã?");
    const r = await turno("2026-12-27T14:58:43.000Z", [msgs[0], msgs[1], marcos, ...msgs.slice(2)], [ia]);
    t("🔴 a equipe escreveu 38 min antes e o lembrete saiu no meio: a IA espera", espera(r, "2026-12-27T14:20:00.000Z"), r);
  }

  console.log("\n4) O que não muda");
  {
    const { ia, msgs } = ellen();
    const r = await turno("2026-12-27T15:40:00.000Z", [...msgs.slice(0, 4), lead("2026-12-27T15:39:40.000Z", "Oi")], [ia]);
    t("mais de 60 min depois do lembrete: a IA respondia e continua respondendo", r.lidas > 0 && r.decisao === "respond", r);
  }
  {
    // Só cabe a cópia na leitura (o original ficou uma mensagem para trás): espera, como antes.
    const { ia, msgs } = maryane();
    const r = await turno("2026-12-27T19:37:17.000Z", [...msgs.slice(0, 5), ...Array.from({ length: 4 }, (_, i) => lead(`2026-12-27T19:36:5${i}.000Z`, `parte ${i}`))], [ia], { messages_count: 5 });
    t("leitura curta que só alcança a cópia: na dúvida, espera", r.decisao === "skip", r);
  }
  {
    const { ia, msgs } = maryane();
    const d = decidirPausaPeloHistorico({ mensagens: [...msgs].reverse(), enviosDaIa: [{ action_payload: { message: [ia.body], message_ids: [ia.id] }, created_at: ia.dateAdded }], autoPause: true, estrito: false, retomadaManualEmMs: 0, agoraMs: RealDate.parse("2026-12-27T19:37:17.000Z") });
    t("a pausa já não caía nessa cópia (H117)", d.motivo === null, d);
  }

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.error("quebrou:", e); process.exitCode = 1; });
