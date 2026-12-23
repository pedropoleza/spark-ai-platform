/**
 * H143: a renovação da chave do CRM nunca troca sem ter onde gravar, e insiste depois de trocar.
 *
 * Roda: node --import tsx scripts/test-h143-renovacao.ts
 *
 * Nada de rede: o `fetch` é trocado por um mundo falso com os dois bancos e um CRM que troca o
 * refresh_token a cada uso, como o de verdade (medido em 19/12/2026): o refresh_token recém-usado
 * ainda devolve o MESMO par por 30 s; depois disso, e para quem chega no mesmo instante, invalid_grant.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://principal.teste";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "x";
process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
process.env.GHL_TOKEN_SUPABASE_URL = "https://copia.teste";
process.env.GHL_TOKEN_SUPABASE_SERVICE_KEY = "x";
process.env.GHL_CLIENT_ID = "app-chave";
process.env.GHL_CLIENT_SECRET = "segredo";
delete process.env.NEXT_PUBLIC_SENTRY_DSN;

const CO = "EMPRESA";
type Linha = Record<string, unknown> & { access_token: string; refresh_token: string; updated_at: string };
type Modo = "ok" | "recusa" | "trava";
type Op = "ler" | "ensaiar" | "gravar";

// Relógio do teste: anda junto com o de verdade, mais os saltos. "Par recente" e "chave vencida" dependem dele.
const DataReal = Date;
let salto = DataReal.parse("2026-12-20T02:00:00Z") - DataReal.now();
globalThis.Date = class extends DataReal {
  constructor(...a: [] | [string | number | Date]) { super(a.length ? a[0]! : DataReal.now() + salto); }
  static now() { return DataReal.now() + salto; }
} as unknown as DateConstructor;
const HORA = 3_600_000;
const passar = (ms: number) => void (salto += ms);

const jwt = (ms: number) =>
  `h.${Buffer.from(JSON.stringify({ iat: Math.floor(ms / 1000), exp: Math.floor(ms / 1000) + 86399 })).toString("base64url")}.s`;
const par = (nome: string, ms: number): Linha => ({
  access_token: jwt(ms), refresh_token: nome, token_type: "Bearer", expires_in: 86399, scope: "a b",
  updated_at: new Date(ms).toISOString(),
});

interface Mundo {
  principal: Linha | null;
  copia: Linha | null;
  /** O único refresh_token que o CRM aceita agora. */
  valido: string;
  trocas: number;
  pedidosAoCrm: string[];
  sinais: string[];
  ordem: string[];
  noPrincipal: (op: Op, n: number) => Modo;
  naCopia: (op: Op, n: number) => Modo;
  crm?: () => Response;
  /** O que acontece com a resposta da n-ésima troca, depois de o CRM já ter trocado. `sem_rede` = nem chegou lá. */
  linha?: (n: number, ms: number) => "chega" | "cai" | "some" | "atrasa" | "corrida" | "sem_rede";
  atrasoMs?: number;
  /** Enquanto vale a tolerância, o refresh_token usado devolve isto. */
  repete?: { rt: string; corpo: unknown };
  aoLer?: () => void;
}
let m: Mundo;
let vezes: Record<string, number>;
let segurados: Promise<unknown>[] = [];
function mundo(x: Partial<Mundo> = {}, idadeH = 6) {
  passar(30 * HORA);
  segurados = [];
  const p = par("rt-0", Date.now() - idadeH * HORA);
  m = {
    principal: { ...p }, copia: { ...p }, valido: "rt-0", trocas: 0, pedidosAoCrm: [], sinais: [], ordem: [],
    noPrincipal: () => "ok", naCopia: () => "ok", ...x,
  };
  vezes = {};
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const recusa = () =>
  new Response("upstream connect error or disconnect/reset before headers. reset reason: connection timeout", { status: 503 });
const trava = (sinal?: AbortSignal | null) =>
  new Promise<Response>((_, rej) => sinal?.addEventListener("abort", () => rej(sinal.reason ?? new Error("abortado"))));

// O que a Vercel recebe do waitUntil: ela só congela a função depois disto.
(globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] = {
  get: () => ({ waitUntil: (p: Promise<unknown>) => void segurados.push(p) }),
};

let inicioDaTroca = 0;
let gravouEm = 0;
globalThis.fetch = (async (alvo: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof alvo === "string" ? alvo : alvo instanceof URL ? alvo.href : alvo.url);
  const metodo = init.method ?? "GET";
  if (url.pathname === "/oauth/token") {
    const corpo = new URLSearchParams(String(init.body));
    const rt = corpo.get("refresh_token") ?? `codigo:${corpo.get("code")}`;
    m.pedidosAoCrm.push(rt);
    m.ordem.push("crm");
    if (m.crm) return m.crm();
    if (m.pedidosAoCrm.length === 1) { inicioDaTroca = Date.now(); gravouEm = 0; }
    const linha = m.linha?.(m.pedidosAoCrm.length, Date.now() - inicioDaTroca) ?? "chega";
    if (linha === "sem_rede") throw new TypeError("fetch failed");
    if (linha === "corrida") return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
    if (m.repete?.rt !== rt) {
      if (rt !== m.valido) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
      m.trocas++;
      m.valido = `rt-${m.trocas}`;
      const novo = { ...par(m.valido, Date.now()), updated_at: undefined, userType: "Company", companyId: CO, userId: "u", isBulkInstallation: true };
      if (linha === "chega") return json(novo);
      m.repete = { rt, corpo: novo };
    }
    const corpoNovo = m.repete!.corpo;
    if (linha === "cai") throw new TypeError("fetch failed");
    if (linha === "some") return new Promise<Response>(() => {});
    if (linha === "atrasa") return new Promise<Response>((r) => setTimeout(() => r(json(corpoNovo)), m.atrasoMs ?? 90));
    return json(corpoNovo);
  }
  if (url.pathname.endsWith("/admin_signals")) {
    if (metodo === "POST") m.sinais.push(String(init.body));
    return json([]);
  }
  const principal = url.host === "principal.teste";
  if (!principal && url.host !== "copia.teste") throw new Error(`rede de verdade no teste: ${url.host}`);
  const op: Op = metodo === "GET" ? "ler" : metodo === "PATCH" ? "ensaiar" : "gravar";
  const onde = principal ? "principal" : "copia";
  const n = (vezes[`${onde}:${op}`] = (vezes[`${onde}:${op}`] ?? 0) + 1);
  m.ordem.push(`${onde}:${op}`);
  if (op === "gravar") gravouEm ||= Date.now() - inicioDaTroca;
  const modo = (principal ? m.noPrincipal : m.naCopia)(op, n);
  if (modo === "recusa") return recusa();
  if (modo === "trava") return trava(init.signal);
  const umSo = String(new Headers(init.headers).get("accept")).includes("pgrst.object");
  if (op === "ler") {
    const l = m[onde];
    if (principal) m.aoLer?.();
    const linhas = l ? [principal ? { company_id: CO, ...l } : { companyId: CO, ...l }] : [];
    return umSo ? json(linhas[0] ?? null) : json(linhas);
  }
  if (op === "ensaiar") {
    const alvoCarimbo = url.searchParams.get("updated_at")?.replace(/^eq\./, "");
    return json(m.principal && m.principal.updated_at === alvoCarimbo ? [{ company_id: CO }] : []);
  }
  const novo = [JSON.parse(String(init.body))].flat()[0] as Linha;
  if (principal && m.principal) {
    const iat = (t: string) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).iat as number;
    if (iat(novo.access_token) < iat(m.principal.access_token))
      return json({ code: "23514", message: "espelho do company token andaria pra tras" }, 400);
  }
  m[onde] = novo;
  return new Response(null, { status: 201 });
}) as typeof fetch;

let ok = 0;
let falhas = 0;
function confere(nome: string, cond: boolean, extra: unknown = "") {
  if (cond) { ok++; console.log(`  ✓ ${nome}`); }
  else { falhas++; console.log(`  ✗ ${nome} ${typeof extra === "string" ? extra : JSON.stringify(extra)}`); }
}
const erroDe = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

async function main() {
  setInterval(() => {}, 1_000); // AbortSignal.timeout não segura o processo; aqui não há conexão aberta que segure
  const { PRAZOS, refreshAllCompanyTokens, refreshCompanyToken, exchangeAuthCode } = await import("@/lib/ghl/token-refresher");
  const { getCompanyToken } = await import("@/lib/ghl/auth");
  const { invalidateCompanyTokenCache } = await import("@/lib/ghl/company-token-cache");
  const { maxDuration } = await import("@/app/api/cron/refresh-ghl-token/route");
  const calado = console.warn;
  console.warn = () => {};
  console.error = () => {};

  console.log("=== os prazos de produção ===");
  const P = { ...PRAZOS };
  const soma = 2 * P.tentativaMs + 2 * (P.antesMs + P.tentativaMs) + (P.quedaMs + P.trocaMs + P.caladoMs) + (P.depoisMs + P.tentativaMs);
  confere("cabem na função agendada", soma <= maxDuration * 1000, `${soma / 1000} s em ${maxDuration} s`);
  confere("depois da troca insiste por tempo de uma queda de banco", P.depoisMs >= 45_000);
  confere("a troca insiste enquanto o CRM repete o par (30 s)", P.quedaMs >= 20_000 && P.quedaMs < 30_000 && 2 * (P.trocaMs + P.pausaMs) < 28_000);
  confere("um banco lento, mas de pé, ainda responde", P.tentativaMs >= 5_000);
  confere("com o par salvo num banco e cliente esperando, pouca espera pelo outro", P.folgaMs <= 10_000 && P.antesComClienteMs <= 5_000);
  Object.assign(PRAZOS, { tentativaMs: 40, pausaMs: 10, antesMs: 150, antesComClienteMs: 40, trocaMs: 50, quedaMs: 160, caladoMs: 120, depoisMs: 400, folgaMs: 60 });

  console.log("=== dia normal ===");
  mundo();
  let r = await refreshAllCompanyTokens();
  confere("renova uma vez", r.refreshed === 1 && r.failed === 0 && m.trocas === 1, r);
  confere("os dois bancos ficam com o par novo", m.principal?.refresh_token === "rt-1" && m.copia?.refresh_token === "rt-1");
  confere("grava todos os campos na cópia", m.copia?.companyId === CO && m.copia?.userType === "Company" && m.copia?.isBulkInstallation === "true", m.copia);
  confere("grava todos os campos no principal", m.principal?.company_id === CO && m.principal?.user_type === "Company" && m.principal?.is_bulk_installation === "true", m.principal);
  confere("ensaia antes de trocar", m.ordem.indexOf("principal:ensaiar") >= 0 && m.ordem.indexOf("principal:ensaiar") < m.ordem.indexOf("crm"), m.ordem);
  confere("um ensaio só, que achou a linha", vezes["principal:ensaiar"] === 1, vezes);
  confere("nenhum sinal", m.sinais.length === 0, m.sinais);
  passar(6 * HORA);
  r = await refreshAllCompanyTokens();
  confere("a seguinte também renova", r.refreshed === 1 && m.principal?.refresh_token === "rt-2", r);

  console.log("=== outra instância acabou de renovar ===");
  mundo();
  m.principal = m.copia = par("rt-da-outra", Date.now() - 20_000);
  r = await refreshAllCompanyTokens();
  confere("usa o par dela, sem trocar de novo", r.refreshed === 1 && m.pedidosAoCrm.length === 0 && m.principal?.refresh_token === "rt-da-outra", [r, m.pedidosAoCrm]);
  mundo();
  m.copia = par("rt-da-outra", Date.now() - 20_000);
  invalidateCompanyTokenCache();
  const daOutra = await refreshCompanyToken(CO);
  confere("gravado só na cópia também vale", daOutra.refresh_token === "rt-da-outra" && m.pedidosAoCrm.length === 0);
  confere("e já atende com a chave dela", (await getCompanyToken(CO)).access_token === m.copia.access_token);
  mundo();
  m.principal = m.copia = par("rt-0", Date.now() - 70_000);
  r = await refreshAllCompanyTokens();
  confere("passado um minuto, renova", r.refreshed === 1 && m.trocas === 1, m.pedidosAoCrm);
  mundo();
  m.principal = m.copia = { ...par("rt-0", Date.now() - 6 * HORA), updated_at: new Date(Date.now() + 2 * HORA).toISOString() };
  r = await refreshAllCompanyTokens();
  confere("gravado por um relógio adiantado não trava a renovação", r.refreshed === 1 && m.trocas === 1, m.pedidosAoCrm);

  console.log("=== 19/12, 21:00:04: o banco recusa a conexão logo depois da troca ===");
  mundo({ noPrincipal: (op, n) => (op === "gravar" && n <= 4 ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("insiste e salva o par novo", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  confere("trocou uma vez só", m.trocas === 1);
  confere("a cópia é gravada ao mesmo tempo, não depois", m.ordem.indexOf("copia:gravar") < m.ordem.indexOf("principal:gravar", m.ordem.indexOf("principal:gravar") + 1), m.ordem);

  console.log("=== o banco trava sem responder ===");
  mundo({ noPrincipal: (op, n) => (op === "gravar" && n <= 3 ? "trava" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("a tentativa presa é abandonada e refeita", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  mundo({ noPrincipal: (op, n) => ((op === "ler" && n <= 3) || (op === "ensaiar" && n === 1) ? "trava" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("presa na leitura e no ensaio também", r.refreshed === 1 && m.trocas === 1 && m.principal?.refresh_token === "rt-1", r);

  console.log("=== a resposta da troca não chega ===");
  for (const [nome, linha] of [
    ["a conexão cai depois de o CRM trocar", (n: number) => (n === 1 ? "cai" : "chega")],
    ["a resposta nunca vem", (n: number) => (n === 1 ? "some" : "chega")],
    ["cai duas vezes", (n: number) => (n <= 2 ? "cai" : "chega")],
    ["duas renovações no mesmo instante: a recusa é falsa", (n: number) => (n === 1 ? "corrida" : "chega")],
  ] as const) {
    mundo({ linha });
    r = await refreshAllCompanyTokens();
    confere(`${nome}: pede de novo e salva o par`, r.refreshed === 1 && m.trocas === 1 && m.principal?.refresh_token === "rt-1" && m.copia?.refresh_token === "rt-1", [r, m.pedidosAoCrm]);
  }
  mundo({ linha: (n) => (n === 1 ? "atrasa" : "corrida") });
  r = await refreshAllCompanyTokens();
  confere("a primeira demora e as seguintes são recusadas: vale a primeira", r.refreshed === 1 && m.principal?.refresh_token === "rt-1" && m.pedidosAoCrm.length > 1, [r, m.pedidosAoCrm]);
  // A resposta atrasada chega aos 90 ms: com a segunda tentativa no ar, e depois no meio da pausa.
  for (const [nome, trocaMs, pausaMs, pedidos] of [["com a segunda calada", 70, 10, 2], ["durante a pausa", 50, 80, 1]] as const) {
    Object.assign(PRAZOS, { trocaMs, pausaMs });
    mundo({ linha: (n) => (n === 1 ? "atrasa" : "some") });
    r = await refreshAllCompanyTokens();
    confere(`a primeira chega ${nome}: grava na hora`, r.refreshed === 1 && m.pedidosAoCrm.length === pedidos && gravouEm < 125, [m.pedidosAoCrm, gravouEm]);
  }
  Object.assign(PRAZOS, { trocaMs: 50, pausaMs: 10 });
  mundo({ linha: (n, ms) => (n === 1 ? "cai" : ms < 100 ? "sem_rede" : "chega") });
  r = await refreshAllCompanyTokens();
  confere("agendada: a rede fica fora mais que três tentativas e volta: salva", r.refreshed === 1 && m.pedidosAoCrm.length > 4 && m.principal?.refresh_token === "rt-1", [r, m.pedidosAoCrm.length]);
  mundo({ linha: () => "cai" });
  r = await refreshAllCompanyTokens();
  confere("agendada: não volta nunca, falha com o motivo", r.failed === 1 && m.pedidosAoCrm.length > 4 && r.failures[0].error === "fetch failed", [r.failures, m.pedidosAoCrm.length]);
  mundo({ linha: () => "cai" });
  confere("atendendo: três tentativas e devolve o turno", (await erroDe(refreshCompanyToken(CO))) === "fetch failed" && m.pedidosAoCrm.length === 3, m.pedidosAoCrm);
  // Três pedidos, cada um respondido em 260 ms: o turno desiste aos 220, e o par chega aos 260.
  mundo({ linha: () => "atrasa", atrasoMs: 260 });
  confere("atendendo, CRM lento demais: devolve o turno", (await erroDe(refreshCompanyToken(CO))) === "o CRM não respondeu" && m.principal?.refresh_token === "rt-0");
  await Promise.all(segurados);
  confere("e o par que chegou depois é guardado nos dois", m.principal?.refresh_token === "rt-1" && m.copia?.refresh_token === "rt-1", [m.principal?.refresh_token, m.copia?.refresh_token]);
  passar(HORA);
  PRAZOS.caladoMs = 500;
  mundo({ linha: () => "some" });
  let t0 = Date.now();
  confere("atendendo, CRM calado: não espera o prazo da agendada", (await erroDe(refreshCompanyToken(CO))) === "o CRM não respondeu" && Date.now() - t0 < 400, `${Date.now() - t0} ms`);
  PRAZOS.caladoMs = 120;
  passar(HORA);
  mundo({ linha: () => "some" });
  t0 = Date.now();
  r = await refreshAllCompanyTokens();
  confere("CRM calado do começo ao fim: desiste e diz", r.failed === 1 && r.failures[0].error === "o CRM não respondeu" && Date.now() - t0 < 600, [r.failures, Date.now() - t0]);
  mundo();
  r = await refreshAllCompanyTokens();
  confere("chegou de primeira: um pedido só", m.pedidosAoCrm.length === 1 && r.refreshed === 1, m.pedidosAoCrm);
  let n502 = 0;
  mundo();
  m.crm = () => { if (++n502 === 1) m.crm = undefined; return new Response("bad gateway", { status: 502 }); };
  r = await refreshAllCompanyTokens();
  confere("erro do servidor do CRM: tenta de novo", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  mundo();
  let pedidos = 0;
  m.crm = () => (++pedidos === 1
    ? new Response("bad gateway", { status: 502 })
    : json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400));
  r = await refreshAllCompanyTokens();
  confere("resposta do próprio CRM: três vezes bastam", m.pedidosAoCrm.length === 4, m.pedidosAoCrm);
  mundo();
  let cheio = 0;
  m.crm = () => { if (++cheio === 4) m.crm = undefined; return json({ message: "Too Many Requests" }, 429); };
  const limitado = await refreshAllCompanyTokens();
  confere("limite de pedidos não é decisão: insiste", limitado.refreshed === 1 && m.pedidosAoCrm.length === 5, m.pedidosAoCrm);
  confere("falhas diferentes: os dois motivos aparecem, uma vez cada", /502/.test(r.failures[0].error) && r.failures[0].error.split("invalid_grant").length === 2, r.failures);

  console.log("=== banco fora ANTES da troca: não troca ===");
  mundo({ noPrincipal: (op) => (op === "ensaiar" ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("não grava: não pede chave nova ao CRM", r.failed === 1 && m.pedidosAoCrm.length === 0, m.pedidosAoCrm);
  confere("diz que adiou e por quê", /renovação adiada/.test(r.failures[0]?.error ?? "") && /upstream connect error/.test(r.failures[0]?.error ?? ""), r.failures);
  confere("a chave guardada segue viva", m.principal?.refresh_token === m.valido);
  m.noPrincipal = () => "ok";
  r = await refreshAllCompanyTokens();
  confere("na próxima renova normalmente", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);

  for (const [nome, idadeH, curto] of [["com a chave atual servindo, o turno segue com ela logo", 23, true], ["com ela vencida, insiste", 25, false]] as const) {
    mundo({ noPrincipal: (op) => (op === "ensaiar" ? "recusa" : "ok") }, idadeH);
    const ini = Date.now();
    const erro = await erroDe(refreshCompanyToken(CO));
    confere(`atendendo, ${nome}`, /renovação adiada/.test(erro) && m.pedidosAoCrm.length === 0 && Date.now() - ini < 100 === curto, `${Date.now() - ini} ms ${erro}`);
  }

  mundo({ noPrincipal: () => "recusa" });
  r = await refreshAllCompanyTokens();
  confere("não lê: também não troca, mesmo com a cópia de pé", r.failed === 1 && m.pedidosAoCrm.length === 0, r);

  mundo({ noPrincipal: (op, n) => ((op === "ler" || op === "ensaiar") && n <= 3 ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("engasgo curto antes da troca não adia", r.refreshed === 1, r);

  console.log("=== o principal não volta, a cópia salva ===");
  mundo({ noPrincipal: (op) => (op === "gravar" ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("conta como renovada: o par está na cópia", r.refreshed === 1 && m.copia?.refresh_token === "rt-1" && m.principal?.refresh_token === "rt-0", r);
  await new Promise((f) => setTimeout(f, 30));
  confere("e avisa", m.sinais.some((s) => /só a cópia gravou/.test(s)), m.sinais);
  m.noPrincipal = () => "ok";
  passar(6 * HORA);
  r = await refreshAllCompanyTokens();
  confere("a próxima parte do par da cópia", m.pedidosAoCrm.at(-1) === "rt-1" && r.refreshed === 1, m.pedidosAoCrm);
  confere("e os dois voltam a ficar iguais", m.principal?.refresh_token === "rt-2" && m.copia?.refresh_token === "rt-2");

  console.log("=== o par vivo está só na cópia, e o do principal parece tão novo quanto ===");
  for (const [nome, naCopia] of [
    ["os dois foram emitidos no mesmo segundo", () => "ok"],
    ["a cópia recusa a primeira leitura", (op: Op, n: number) => (op === "ler" && n === 1 ? "recusa" : "ok")],
    ["a cópia trava a primeira leitura", (op: Op, n: number) => (op === "ler" && n === 1 ? "trava" : "ok")],
    ["a cópia recusa três leituras", (op: Op, n: number) => (op === "ler" && n <= 3 ? "recusa" : "ok")],
  ] as Array<[string, Mundo["naCopia"]]>) {
    mundo({ naCopia, valido: "rt-vivo" });
    m.copia = { ...m.principal!, refresh_token: "rt-vivo" };
    r = await refreshAllCompanyTokens();
    confere(`${nome}: recusado o primeiro, usa o outro`, r.refreshed === 1 && m.principal?.refresh_token === "rt-1" && m.copia?.refresh_token === "rt-1", [r, m.pedidosAoCrm]);
  }
  mundo({ valido: "rt-vivo" });
  m.copia = { ...m.principal!, refresh_token: "rt-vivo" };
  m.crm = () => { m.crm = undefined; return new Response(`<html>${"<!-- página de erro -->".repeat(20)}</html>`, { status: 502 }); };
  r = await refreshAllCompanyTokens();
  confere("a recusa é vista mesmo atrás de uma página de erro comprida", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", [r, m.pedidosAoCrm]);
  mundo({ valido: "rt-vivo", noPrincipal: (op, n) => (op === "ensaiar" && n > 1 ? "recusa" : "ok") });
  m.copia = { ...m.principal!, refresh_token: "rt-vivo" };
  r = await refreshAllCompanyTokens();
  confere("a segunda troca também só sai depois de um ensaio", r.failed === 1 && /não está gravando/.test(r.failures[0].error) && !m.pedidosAoCrm.includes("rt-vivo"), [r.failures, m.pedidosAoCrm]);
  mundo({ valido: "rt-vivo", naCopia: (op) => (op === "ler" ? "recusa" : "ok") });
  m.copia = { ...m.principal!, refresh_token: "rt-vivo" };
  const semCopia = await erroDe(refreshCompanyToken(CO));
  confere("recusado e com a cópia calada: adia, não diz que perdeu", /renovação adiada, .*a cópia não respondeu/.test(semCopia) && !/invalid_grant/.test(semCopia), semCopia);
  passar(11_000);
  confere("espera um minuto, sem mandar autorizar de novo", /menos de 60 s/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 3, m.pedidosAoCrm);
  passar(50_000);
  m.naCopia = () => "ok";
  confere("a cópia voltou: renova com o par dela", (await refreshCompanyToken(CO)).refresh_token === "rt-1");
  mundo({ valido: "nenhum" });
  m.copia = { ...m.principal!, refresh_token: "rt-x" };
  r = await refreshAllCompanyTokens();
  confere("os dois recusados: falha, sem rodar para sempre", r.failed === 1 && /invalid_grant/.test(r.failures[0].error) && m.pedidosAoCrm.length === 6, m.pedidosAoCrm);

  console.log("=== a cópia fora não segura nem derruba ===");
  mundo({ naCopia: () => "recusa" });
  t0 = Date.now();
  r = await refreshAllCompanyTokens();
  confere("renova com a cópia fora", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  confere("e sem insistir nela antes da troca", inicioDaTroca - t0 < 100, `${inicioDaTroca - t0} ms`);
  confere("sem esperar o prazo inteiro dela", Date.now() - t0 < 300, `${Date.now() - t0} ms`);
  mundo({ naCopia: (op) => (op === "gravar" ? "trava" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("cópia travada idem", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);

  console.log("=== cópia atrasada (par já usado) não é escolhida ===");
  mundo();
  m.copia = par("rt-velho", Date.now() - 30 * HORA);
  r = await refreshAllCompanyTokens();
  confere("usa o par mais novo", m.pedidosAoCrm[0] === "rt-0" && r.refreshed === 1, m.pedidosAoCrm);

  console.log("=== os dois bancos fora depois da troca ===");
  mundo({ noPrincipal: (op) => (op === "gravar" ? "recusa" : "ok"), naCopia: (op) => (op === "gravar" ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("falha alto, com a palavra que o alarme do OS entende", r.failed === 1 && /PAR NOVO PERDIDO/.test(r.failures[0].error) && /invalid_grant/.test(r.failures[0].error), r.failures);
  confere("insistiu várias vezes em cada um", vezes["principal:gravar"] > 5 && vezes["copia:gravar"] > 5, vezes);

  console.log("=== outra renovação passa na frente entre a leitura e o ensaio ===");
  mundo();
  let trocou = false;
  m.aoLer = () => {
    // A outra grava logo depois de a nossa ter lido (a lista lê antes, por isso a 2ª leitura).
    if (trocou || vezes["principal:ler"] !== 2) return;
    trocou = true;
    m.valido = "rt-da-outra";
    const p = par("rt-da-outra", Date.now() - 2 * 60_000);
    setTimeout(() => { m.principal = { ...p }; m.copia = { ...p }; }, 0);
  };
  m.naCopia = (op) => (op === "ler" ? "trava" : "ok"); // segura a leitura até a outra gravar
  r = await refreshAllCompanyTokens();
  confere("relê e parte do par da outra", m.pedidosAoCrm.join() === "rt-da-outra" && r.refreshed === 1, m.pedidosAoCrm);

  console.log("=== gravação atrasada perde para uma renovação mais nova ===");
  mundo({ noPrincipal: (op, n) => {
    if (op === "gravar" && n === 1) { m.principal = par("rt-mais-nova", Date.now() + 60_000); return "recusa"; }
    return "ok";
  } });
  r = await refreshAllCompanyTokens();
  confere("a trava do banco não vira falha nem insistência", r.refreshed === 1 && m.principal?.refresh_token === "rt-mais-nova" && vezes["principal:gravar"] === 2, [r, vezes]);

  console.log("=== renovação de emergência (401 no meio do atendimento) ===");
  mundo();
  const [a, b] = await Promise.all([refreshCompanyToken(CO), refreshCompanyToken(CO)]);
  confere("dois pedidos juntos, uma troca", m.trocas === 1 && a.refresh_token === b.refresh_token);
  mundo({ valido: "outro" });
  confere("autorização perdida: o erro do CRM aparece", /invalid_grant/.test(await erroDe(refreshCompanyToken(CO))));
  confere("e ela não fica batendo no CRM", /cooldown.*RE-AUTORIZAR/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 3);
  t0 = Date.now();
  await Promise.all(segurados);
  confere("recusada de vez, nada segura a função depois da resposta", segurados.length > 0 && Date.now() - t0 < 60, `${Date.now() - t0} ms`);
  passar(6 * 60_000);
  PRAZOS.caladoMs = 400;
  mundo({ linha: (n) => (n === 1 ? "some" : "corrida") });
  await erroDe(refreshCompanyToken(CO));
  t0 = Date.now();
  await Promise.all(segurados);
  confere("com uma tentativa ainda no ar, a função espera por ela", Date.now() - t0 > 250, `${Date.now() - t0} ms`);
  PRAZOS.caladoMs = 120;
  passar(60_000);
  confere("um minuto depois ainda espera", /cooldown/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 3);
  passar(5 * 60_000);
  confere("seis minutos depois tenta de novo", /invalid_grant/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 6, m.pedidosAoCrm);
  mundo({ crm: () => new Response("bad gateway", { status: 502 }) });
  confere("CRM fora: falha comum", /502/.test(await erroDe(refreshCompanyToken(CO))));
  const espere = await erroDe(refreshCompanyToken(CO));
  confere("e a espera não manda autorizar de novo à toa", /cooldown/.test(espere) && !/RE-AUTORIZAR/.test(espere), espere);
  passar(11_000);
  m.crm = undefined;
  confere("volta a tentar em 10 s", (await refreshCompanyToken(CO)).refresh_token === "rt-1");

  console.log("=== atendendo: o cliente não espera o banco que não volta ===");
  for (const [nome, fora] of [["recusa", "recusa"], ["trava", "trava"]] as const) {
    mundo({ noPrincipal: (op) => (op === "gravar" ? fora : "ok") });
    invalidateCompanyTokenCache();
    t0 = Date.now();
    const novo = await refreshCompanyToken(CO);
    confere(`o principal ${nome} gravar: libera logo que a cópia confirma`, novo.refresh_token === "rt-1" && Date.now() - t0 < 250, `${Date.now() - t0} ms`);
    confere("a instância já usa a chave nova", (await getCompanyToken(CO)).access_token === novo.access_token);
    let soltos = false;
    void Promise.all(segurados).then(() => (soltos = true));
    await new Promise((f) => setTimeout(f, 5));
    confere("e a Vercel fica avisada de que o principal ainda está sendo tentado", segurados.length >= 2 && !soltos, segurados.length);
    await Promise.all(segurados);
  }
  mundo({ naCopia: (op) => (op === "gravar" ? "recusa" : "ok") });
  t0 = Date.now();
  confere("a cópia recusa: idem", (await refreshCompanyToken(CO)).refresh_token === "rt-1" && Date.now() - t0 < 250, `${Date.now() - t0} ms`);

  console.log("=== a chave do principal venceu e a nova ficou só na cópia ===");
  const pede = async () => { invalidateCompanyTokenCache(); return (await getCompanyToken(CO)).access_token; };
  mundo({}, 25);
  m.copia = par("rt-1", Date.now() - HORA);
  confere("outra instância atende com a da cópia, quantas vezes pedir", (await pede()) === m.copia.access_token && (await pede()) === m.copia.access_token);
  mundo({}, 2);
  m.copia = par("rt-velho", Date.now() - HORA);
  vezes = {};
  confere("com a do principal valendo, nem olha a cópia", (await pede()) === m.principal?.access_token && !vezes["copia:ler"], vezes);
  mundo({}, 25);
  m.copia = par("rt-velho", Date.now() - 26 * HORA);
  confere("as duas vencidas: fica a do principal", (await pede()) === m.principal?.access_token);
  await pede(); await pede();
  confere("e a cópia não é relida a cada pedido", vezes["copia:ler"] === 1, vezes);
  passar(31_000);
  await pede();
  confere("só meio minuto depois", vezes["copia:ler"] === 2, vezes);
  mundo({ naCopia: () => "recusa" }, 25);
  confere("a cópia fora: fica a do principal", (await pede()) === m.principal?.access_token);
  mundo({ naCopia: () => "trava" }, 25);
  t0 = Date.now();
  confere("a cópia travada segura o pedido por 3 s, não mais", (await pede()) === m.principal?.access_token && Date.now() - t0 < 4_500, `${Date.now() - t0} ms`);

  console.log("=== primeira vez e autorização nova ===");
  mundo();
  m.principal = null;
  r = await refreshAllCompanyTokens();
  confere("sem linha no principal, parte da cópia e cria", r.refreshed === 1 && m.principal !== null && (m.principal as Linha).refresh_token === "rt-1", r);
  mundo({ valido: "codigo:abc", noPrincipal: (op, n) => (op === "gravar" && n <= 3 ? "recusa" : "ok") });
  const t = await exchangeAuthCode({ code: "abc", redirectUri: "https://www.google.com/" });
  confere("autorização nova também insiste para gravar", m.principal?.refresh_token === t.refresh_token && m.copia?.refresh_token === t.refresh_token);

  mundo({ crm: () => json({ error: "UnAuthorized!", error_description: "Invalid client credentials!" }, 401) });
  r = await refreshAllCompanyTokens();
  confere("credencial trocada: o texto do CRM chega inteiro ao alarme", /Invalid client credentials!/.test(r.failures[0]?.error ?? ""), r.failures);
  confere("e nada é gravado", m.principal?.refresh_token === "rt-0" && !m.ordem.includes("principal:gravar"));

  console.warn = calado;
  console.log(`\n${ok} ok, ${falhas} falhas`);
  process.exit(falhas ? 1 : 0);
}
main().catch((e) => { console.log("QUEBROU", e); process.exit(1); });
