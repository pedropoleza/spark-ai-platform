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

let relogio = Date.parse("2026-12-20T02:00:00Z");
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
  /** O que acontece com a resposta da n-ésima troca, depois de o CRM já ter trocado. */
  linha?: (n: number) => "chega" | "cai" | "some" | "atrasa" | "corrida";
  /** Enquanto vale a tolerância, o refresh_token usado devolve isto. */
  repete?: { rt: string; corpo: unknown };
  aoLer?: () => void;
}
let m: Mundo;
let vezes: Record<string, number>;
function mundo(x: Partial<Mundo> = {}) {
  relogio += 6 * 3_600_000;
  const p = par("rt-0", relogio - 6 * 3_600_000);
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

globalThis.fetch = (async (alvo: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof alvo === "string" ? alvo : alvo instanceof URL ? alvo.href : alvo.url);
  const metodo = init.method ?? "GET";
  if (url.pathname === "/oauth/token") {
    const corpo = new URLSearchParams(String(init.body));
    const rt = corpo.get("refresh_token") ?? `codigo:${corpo.get("code")}`;
    m.pedidosAoCrm.push(rt);
    m.ordem.push("crm");
    if (m.crm) return m.crm();
    const linha = m.linha?.(m.pedidosAoCrm.length) ?? "chega";
    if (linha === "corrida") return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
    if (m.repete?.rt !== rt) {
      if (rt !== m.valido) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
      m.trocas++;
      m.valido = `rt-${m.trocas}`;
      relogio += 1_000;
      const novo = { ...par(m.valido, relogio), updated_at: undefined, userType: "Company", companyId: CO, userId: "u", isBulkInstallation: true };
      if (linha === "chega") return json(novo);
      m.repete = { rt, corpo: novo };
    }
    const corpoNovo = m.repete!.corpo;
    if (linha === "cai") throw new TypeError("fetch failed");
    if (linha === "some") return new Promise<Response>(() => {});
    if (linha === "atrasa") return new Promise<Response>((r) => setTimeout(() => r(json(corpoNovo)), 90));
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
  Object.assign(PRAZOS, { tentativaMs: 40, pausaMs: 10, antesMs: 150, trocaMs: 50, depoisMs: 400, folgaDaCopiaMs: 60 });
  const calado = console.warn;
  console.warn = () => {};
  console.error = () => {};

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
  r = await refreshAllCompanyTokens();
  confere("a seguinte também renova", r.refreshed === 1 && m.principal?.refresh_token === "rt-2", r);

  console.log("=== 19/12, 21:00:04: o banco recusa a conexão logo depois da troca ===");
  mundo({ noPrincipal: (op, n) => (op === "gravar" && n <= 4 ? "recusa" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("insiste e salva o par novo", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  confere("trocou uma vez só", m.trocas === 1);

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
  mundo({ linha: () => "cai" });
  r = await refreshAllCompanyTokens();
  confere("não chega nunca: três tentativas e falha, com o motivo", r.failed === 1 && m.pedidosAoCrm.length === 3 && r.failures[0].error === "fetch failed", [r.failures, m.pedidosAoCrm]);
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
  r = await refreshAllCompanyTokens();
  confere("a próxima parte do par da cópia", m.pedidosAoCrm.at(-1) === "rt-1" && r.refreshed === 1, m.pedidosAoCrm);
  confere("e os dois voltam a ficar iguais", m.principal?.refresh_token === "rt-2" && m.copia?.refresh_token === "rt-2");

  console.log("=== a cópia fora não segura nem derruba ===");
  mundo({ naCopia: () => "recusa" });
  const t0 = Date.now();
  r = await refreshAllCompanyTokens();
  confere("renova com a cópia fora", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);
  confere("sem esperar o prazo inteiro dela", Date.now() - t0 < 300, `${Date.now() - t0} ms`);
  mundo({ naCopia: (op) => (op === "gravar" ? "trava" : "ok") });
  r = await refreshAllCompanyTokens();
  confere("cópia travada idem", r.refreshed === 1 && m.principal?.refresh_token === "rt-1", r);

  console.log("=== cópia atrasada (par já usado) não é escolhida ===");
  mundo();
  m.copia = par("rt-velho", relogio - 30 * 3_600_000);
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
    const p = par("rt-da-outra", relogio);
    setTimeout(() => { m.principal = { ...p }; m.copia = { ...p }; }, 0);
  };
  m.naCopia = (op) => (op === "ler" ? "trava" : "ok"); // segura a leitura até a outra gravar
  r = await refreshAllCompanyTokens();
  confere("relê e parte do par da outra", m.pedidosAoCrm.join() === "rt-da-outra" && r.refreshed === 1, m.pedidosAoCrm);

  console.log("=== gravação atrasada perde para uma renovação mais nova ===");
  mundo({ noPrincipal: (op, n) => {
    if (op === "gravar" && n === 1) { m.principal = par("rt-mais-nova", relogio + 60_000); return "recusa"; }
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
  confere("e ela não fica batendo no CRM", /cooldown/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 3);
  const agora = Date.now;
  Date.now = () => agora() + 60_000;
  confere("um minuto depois ainda espera", /cooldown/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 3);
  Date.now = () => agora() + 6 * 60_000;
  confere("seis minutos depois tenta de novo", /invalid_grant/.test(await erroDe(refreshCompanyToken(CO))) && m.pedidosAoCrm.length === 6, m.pedidosAoCrm);
  Date.now = () => agora() + 20 * 60_000;
  mundo({ crm: () => new Response("bad gateway", { status: 502 }) });
  confere("CRM fora: falha comum", /502/.test(await erroDe(refreshCompanyToken(CO))));
  Date.now = () => agora() + 20 * 60_000 + 11_000;
  m.crm = undefined;
  confere("volta a tentar em 10 s", (await refreshCompanyToken(CO)).refresh_token === "rt-1");
  Date.now = agora;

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
