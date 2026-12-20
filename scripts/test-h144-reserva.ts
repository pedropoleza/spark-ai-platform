/**
 * H144: com a chave da agência morta, cada conta segue pela chave guardada dela.
 *
 * Roda: node --import tsx scripts/test-h144-reserva.ts
 * Nada de rede: o `fetch` é um mundo falso com o banco principal, a cópia e o CRM.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://principal.teste";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "x";
process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
process.env.GHL_TOKEN_SUPABASE_URL = "https://copia.teste";
process.env.GHL_TOKEN_SUPABASE_SERVICE_KEY = "x";
process.env.GHL_CLIENT_ID = "app-chave";
process.env.GHL_CLIENT_SECRET = "segredo";
process.env.CRON_SECRET = "segredo-do-cron";
delete process.env.NEXT_PUBLIC_SENTRY_DSN;

const CO = "EMPRESA";
const HORA = 3_600_000;
const jwt = (ms: number) =>
  `h.${Buffer.from(JSON.stringify({ iat: Math.floor(ms / 1000), exp: Math.floor(ms / 1000) + 86399 })).toString("base64url")}.s`;

interface Conta { location_id: string; company_id: string; access_token: string; refresh_token: string; expires_at: string; updated_at: string }
interface Mundo {
  agencia: { access_token: string; refresh_token: string; updated_at: string; expires_in: number };
  agenciaViva: boolean;
  renovacaoViva: boolean;
  reserva: Map<string, Conta>;
  contas: string[];
  recusaConta: Record<string, [number, string]>;
  rtValidos: Set<string>;
  bancoDaReservaFora: boolean;
  gravarReservaFora: boolean;
  emitidas: string[];
  pedidas: string[];
  renovadas: string[];
  lidasDaReserva: string[];
  sinais: string[];
  juntas: number;
  pico: number;
  demoraMs: number;
  /** Respostas da renovação de conta que se perdem no caminho, depois de o CRM já ter trocado. */
  respostasPerdidas: number;
  /** Contas cuja resposta da renovação nunca chega, e contas que o CRM diz que não estão ativas. */
  semResposta: Set<string>;
  /** A primeira resposta se perde, e quem repete ouve que a renovação já foi usada. */
  perdeEMorre: Set<string>;
  inativas: Set<string>;
  /** As renovações de conta que chegaram ao CRM, aceitas ou não, na ordem. */
  tentadas: string[];
  /** Leituras da lista de contas que o banco ainda vai recusar. */
  listaFora: number;
  /** Depois de recusar a renovação da agência, o banco para de responder a leitura dela. */
  emudece: boolean;
  mudo: boolean;
  aoRenovarConta?: () => void;
}
let m: Mundo;
let seq = 0;
function mundo(x: Partial<Mundo> = {}) {
  const ms = Date.now() - 2 * HORA;
  m = {
    agencia: { access_token: jwt(ms), refresh_token: "rt-agencia", updated_at: new Date(ms).toISOString(), expires_in: 86399 },
    agenciaViva: true, renovacaoViva: true, reserva: new Map(), contas: [], recusaConta: {},
    rtValidos: new Set(), bancoDaReservaFora: false, gravarReservaFora: false, emitidas: [], pedidas: [], renovadas: [], lidasDaReserva: [], sinais: [],
    juntas: 0, pico: 0, demoraMs: 0, respostasPerdidas: 0, semResposta: new Set(), perdeEMorre: new Set(), inativas: new Set(), tentadas: [], listaFora: 0, emudece: false, mudo: false, ...x,
  };
}
function guardar(conta: string, restaMs: number, company = CO, idadeMs = 24 * HORA - restaMs): Conta {
  const rt = `rt-${conta}-${++seq}`;
  m.rtValidos.add(rt);
  const c = {
    location_id: conta, company_id: company, access_token: `guardada-${conta}-${seq}`, refresh_token: rt,
    expires_at: new Date(Date.now() + restaMs).toISOString(), updated_at: new Date(Date.now() - idadeMs).toISOString(),
  };
  m.reserva.set(conta, c);
  return c;
}
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (alvo: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof alvo === "string" ? alvo : alvo instanceof URL ? alvo.href : alvo.url);
  const metodo = init.method ?? "GET";
  const umSo = String(new Headers(init.headers).get("accept")).includes("pgrst.object");
  if (url.pathname === "/oauth/locationToken") {
    const conta = new URLSearchParams(String(init.body)).get("locationId")!;
    m.pico = Math.max(m.pico, ++m.juntas);
    await new Promise((r) => setTimeout(r, m.demoraMs));
    m.juntas--;
    m.pedidas.push(conta);
    if (!m.agenciaViva) return json({ message: "Invalid JWT" }, 401);
    if (m.recusaConta[conta]) return json({ message: m.recusaConta[conta][1] }, m.recusaConta[conta][0]);
    m.emitidas.push(conta);
    const rt = `rt-${conta}-${++seq}`;
    m.rtValidos.add(rt);
    return json({ access_token: `nova-${conta}-${seq}`, refresh_token: conta === "sem-rt" ? undefined : rt, expires_in: 86400, userType: "Location", locationId: conta });
  }
  if (url.pathname === "/oauth/token") {
    const c = new URLSearchParams(String(init.body));
    const rt = c.get("refresh_token")!;
    if (c.get("user_type") === "Company") {
      m.mudo = m.emudece;
      if (!m.renovacaoViva) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
      return json({ access_token: jwt(Date.now()), refresh_token: "rt-agencia-2", expires_in: 86399, scope: "a", userType: "Company", companyId: CO });
    }
    m.aoRenovarConta?.();
    const daConta = rt.split("-")[1];
    if (!m.tentadas.includes(daConta)) m.tentadas.push(daConta);
    if (m.inativas.has(daConta)) return json({ error: "invalid_grant", error_description: "Location is not active" }, 400);
    if (m.perdeEMorre.has(daConta) && m.rtValidos.delete(rt)) throw new TypeError("fetch failed");
    const novo = `${rt}+`;
    // Por 30 s o CRM devolve o mesmo par a quem repete (medido em 19/12/2026).
    if (!m.rtValidos.delete(rt) && !m.renovadas.includes(rt)) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
    if (!m.renovadas.includes(rt)) m.renovadas.push(rt);
    m.rtValidos.add(novo);
    if (m.respostasPerdidas-- > 0 || m.semResposta.has(daConta)) throw new TypeError("fetch failed");
    return json({ access_token: `renovada-${rt}`, refresh_token: novo, expires_in: 86399, userType: "Location" });
  }
  const tabela = decodeURIComponent(url.pathname.split("/").pop()!);
  if (tabela === "admin_signals") {
    if (metodo === "POST") m.sinais.push(String(init.body));
    return json([]);
  }
  if (tabela === "ghl_company_tokens" || tabela === "Token Refresher") {
    if (m.mudo && metodo === "GET") return new Promise((_, cai) => init.signal?.addEventListener("abort", () => cai(init.signal!.reason)));
    if (metodo === "PATCH") return json([{ company_id: CO }]);
    if (metodo === "POST") return new Response(null, { status: 201 });
    const l = { company_id: CO, companyId: CO, ...m.agencia };
    return umSo ? json(l) : json([l]);
  }
  if (tabela === "locations") {
    if (m.listaFora-- > 0) return new Response("upstream connect error", { status: 503 });
    const dela = url.searchParams.get("company_id") === `eq.${CO}`;
    return json([...m.contas, ...(dela ? [] : ["de-outra-agencia"])].map((location_id) => ({ location_id })));
  }
  if (tabela === "ghl_reserva_de_conta") {
    if (m.bancoDaReservaFora) return new Response("upstream connect error", { status: 503 });
    if (metodo === "POST") {
      if (m.gravarReservaFora) return new Response("upstream connect error", { status: 503 });
      const c = [JSON.parse(String(init.body))].flat()[0] as Conta;
      m.reserva.set(c.location_id, c);
      return new Response(null, { status: 201 });
    }
    const filtro = (c: string) => url.searchParams.get(c)?.replace(/^eq\./, "");
    const linhas = [...m.reserva.values()].filter((r) => r.company_id === (filtro("company_id") ?? r.company_id) && r.location_id === (filtro("location_id") ?? r.location_id));
    if (metodo === "PATCH") return m.gravarReservaFora ? new Response("upstream connect error", { status: 503 }) : json(linhas);
    if (filtro("location_id")) m.lidasDaReserva.push(filtro("location_id")!);
    return json(umSo ? (linhas[0] ?? null) : linhas);
  }
  throw new Error(`rede de verdade no teste: ${url.href}`);
}) as typeof fetch;

let ok = 0;
let falhas = 0;
function confere(nome: string, cond: boolean, extra: unknown = "") {
  if (cond) { ok++; console.log(`  ✓ ${nome}`); }
  else { falhas++; console.log(`  ✗ ${nome} ${typeof extra === "string" ? extra : JSON.stringify(extra)}`); }
}
const erroDe = (p: Promise<unknown>) => p.then((v) => `devolveu ${v}`, (e: Error) => e.message);
const folga = () => new Promise((r) => setTimeout(r, 20));

async function main() {
  setInterval(() => {}, 1_000);
  const { PRAZOS } = await import("@/lib/ghl/token-refresher");
  Object.assign(PRAZOS, { tentativaMs: 60, pausaMs: 5, antesMs: 60, antesComClienteMs: 40, trocaMs: 40, quedaMs: 40, caladoMs: 200, depoisMs: 120, folgaMs: 30 });
  const { getLocationToken } = await import("@/lib/ghl/auth");
  const { cuidarDaReserva, RITMO } = await import("@/lib/ghl/reserva-de-conta");
  RITMO.cicloMs = 1;
  const { ehCrmForaDoAr } = await import("@/lib/ghl/crm-fora");
  const { invalidateCompanyTokenCache } = await import("@/lib/ghl/company-token-cache");
  const { GET } = await import("@/app/api/cron/refresh-ghl-token/route");
  const log = console.log;
  const avisos: string[] = [];
  console.warn = (...x: unknown[]) => { avisos.push(x.join(" ")); };
  console.error = () => {};
  // Cada cena usa uma conta diferente: a chave fica 20 min na memória.
  const pedir = (conta: string) => { invalidateCompanyTokenCache(); return getLocationToken(CO, conta); };

  console.log("=== chave da agência em dia ===");
  mundo();
  guardar("c1", 20 * HORA);
  confere("usa a emissão normal e nem olha a reserva", (await pedir("c1")).startsWith("nova-c1") && m.lidasDaReserva.length === 0);

  console.log("=== chave da agência morta ===");
  mundo({ agenciaViva: false, renovacaoViva: false });
  const g = guardar("c2", 20 * HORA);
  confere("a conta segue pela chave guardada", (await pedir("c2")) === g.access_token);
  await folga();
  confere("e fica registrado", m.sinais.some((s) => /veio da reserva/.test(s)), m.sinais);
  confere("sem reserva: o erro é o de queda, e o lead espera na fila (H141)", ehCrmForaDoAr(new Error(await erroDe(pedir("c3")))), await erroDe(pedir("c3")));
  guardar("c4", 20 * HORA, "OUTRA");
  confere("reserva de outra agência não serve", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c4"))));
  guardar("c5", 10 * 60_000);
  confere("nem a que vence antes de sair da memória de quem pediu", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c5"))));
  confere("quem atende nunca troca chave de conta", m.renovadas.length === 0);
  const g2 = guardar("c6", 40 * 60_000);
  confere("enquanto durar mais que isso, serve", (await pedir("c6")) === g2.access_token);
  await folga();
  confere("e o aviso não se repete a cada conta", m.sinais.filter((s) => /veio da reserva/.test(s)).length === 1, m.sinais.length);

  console.log("=== quando a reserva NÃO entra ===");
  mundo({ recusaConta: { c10: [403, "The token does not have access to this location"], c11: [400, "Location is inactive"] } });
  guardar("c10", 20 * HORA);
  guardar("c11", 20 * HORA);
  confere("conta sem acesso recebe o erro dela", /403/.test(await erroDe(pedir("c10"))) && m.lidasDaReserva.length === 0);
  confere("conta inativa idem", /400/.test(await erroDe(pedir("c11"))) && m.lidasDaReserva.length === 0);
  mundo({ agenciaViva: false, renovacaoViva: false, bancoDaReservaFora: true });
  confere("banco da reserva fora: o erro original, não o da reserva", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c12"))));
  confere("e o motivo fica no log", avisos.some((x) => /reserva indisponível \(location=c12\): leitura da reserva falhou/.test(x)), avisos.slice(-3));

  const prazo = (ms = 5_000) => Date.now() + ms;
  const placar = (p: unknown) => Object.values(p as object).join();
  console.log("=== encher: a chave da agência emite ===");
  mundo({ contas: ["a", "b", "c", "pausada"], recusaConta: { pausada: [400, "Location is not active"] } });
  guardar("a", 18 * HORA); // a da passagem de 6 h atrás
  const recente = guardar("c", 20 * HORA); // a de 4 h atrás
  let p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("só quem não tem uma recente, e só as contas desta agência", m.pedidas.sort().join() === "a,b,pausada" && m.reserva.get("c") === recente, m.pedidas);
  confere("conta pausada não é falha", placar(p) === "4,2,1,0,0", p);
  confere("guarda a renovação e a validade", !!m.reserva.get("b")?.refresh_token && Date.parse(m.reserva.get("b")!.expires_at) > Date.now() + 23 * HORA && m.reserva.get("b")!.company_id === CO, m.reserva.get("b"));
  confere("sem gastar a renovação de ninguém", m.renovadas.length === 0);
  mundo({ contas: ["a", "sem-rt"] });
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("chave sem renovação própria não serve de reserva", placar(p) === "2,1,0,1,0" && !m.reserva.has("sem-rt"), p);
  mundo({ contas: ["a", "b"], recusaConta: { a: [429, "Too many requests"], b: [502, "Bad gateway"] } });
  guardar("a", HORA); guardar("b", HORA);
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("limite de pedidos e erro do CRM são falha, e a chave da conta não é gasta por isso", placar(p) === "2,0,0,2,2" && m.renovadas.length === 0, p);
  mundo({ contas: ["a", "b"], recusaConta: { a: [401, "The token is not authorized for this scope"] } });
  guardar("a", HORA);
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("401 que é só daquela conta não condena a chave da agência", placar(p) === "2,1,1,0,0" && m.renovadas.length === 0, p);
  mundo({ contas: Array.from({ length: 40 }, (_, i) => `n${i}`), demoraMs: 15 });
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("no máximo 5 pedidos ao CRM por vez", m.pico === 5 && p.novas === 40, [m.pico, p]);
  mundo({ contas: Array.from({ length: 40 }, (_, i) => `n${i}`), demoraMs: 30 });
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo(70));
  confere("para no prazo, e as que não deu tempo de ver contam como falha", p.novas >= 5 && p.novas <= 20 && p.falhas === 40 - p.novas, p);
  RITMO.cicloMs = 50;
  mundo({ contas: Array.from({ length: 15 }, (_, i) => `n${i}`) });
  const t0 = Date.now();
  await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("e no ritmo: 15 contas, 5 por vez, são 3 ciclos", Date.now() - t0 >= 145, Date.now() - t0);
  RITMO.cicloMs = 1;
  mundo({ contas: ["a", "b", "c", "d"] });
  guardar("a", 10 * HORA); guardar("b", 2 * HORA); guardar("c", 5 * HORA);
  RITMO.aoMesmoTempo = 1;
  await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("primeiro as que vencem antes", m.pedidas.join() === "d,b,c,a", m.pedidas);
  RITMO.aoMesmoTempo = 5;
  mundo({ contas: ["a", "b"], listaFora: 1 });
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("o banco recusou a lista uma vez: lê de novo", placar(p) === "2,2,0,0,0", p);
  mundo({ contas: ["a", "b", "c"], agenciaViva: false });
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("recusada logo no primeiro enchimento: as três são falha, não falta de acesso", placar(p) === "3,0,0,3,0", p);

  console.log("=== a chave da agência morreu: cada conta se renova ===");
  mundo({ contas: ["a", "b"] });
  p = await cuidarDaReserva(CO, null, prazo());
  confere("e a reserva nunca encheu: é falha de todas", placar(p) === "2,0,0,2,0", p);
  mundo({ contas: ["a", "b", "nunca-teve"], agenciaViva: false, renovacaoViva: false });
  const a = guardar("a", 13 * HORA);
  const b = guardar("b", 20 * HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("troca a que está no prazo, guarda o par novo e a validade nova", m.reserva.get("a")!.refresh_token === `${a.refresh_token}+` && m.reserva.get("a")!.access_token === `renovada-${a.refresh_token}` && Date.parse(m.reserva.get("a")!.expires_at) > Date.now() + 23 * HORA, m.reserva.get("a"));
  confere("deixa a recente em paz, e quem nunca teve não é falha", m.reserva.get("b") === b && placar(p) === "3,1,1,0,0", p);
  confere("nem pergunta à chave da agência", m.pedidas.length === 0);
  guardar("a", -5 * HORA);
  confere("mesmo já vencida ela se renova", placar(await cuidarDaReserva(CO, null, prazo())) === "3,1,1,0,0");
  mundo({ contas: ["a", "b", "c", "d", "e", "f"], agenciaViva: false });
  for (const c of m.contas) guardar(c, HORA);
  p = await cuidarDaReserva(CO, m.agencia.access_token, prazo());
  confere("dentro da validade, mas recusada: as contas também se renovam, e as seguintes nem perguntam", p.novas === 6 && m.pedidas.length === 5, [p, m.pedidas]);

  mundo({ contas: ["a", "parada"], inativas: new Set(["parada"]) });
  guardar("a", HORA); guardar("parada", HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("conta que o CRM diz que não está ativa não é falha", placar(p) === "2,1,1,0,0", p);

  console.log("=== a renovação é de uso único ===");
  mundo({ contas: ["a"], gravarReservaFora: true });
  const x = guardar("a", HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("o banco não grava: nem troca", placar(p) === "1,0,0,1,1" && m.rtValidos.has(x.refresh_token), p);
  mundo({ contas: ["a"] });
  const y = guardar("a", HORA);
  m.aoRenovarConta = () => { m.gravarReservaFora = true; setTimeout(() => { m.gravarReservaFora = false; }, 60); };
  p = await cuidarDaReserva(CO, null, prazo());
  confere("o banco caiu logo depois da troca: insiste até gravar", placar(p) === "1,1,0,0,0" && m.reserva.get("a")!.refresh_token === `${y.refresh_token}+`, [p, m.reserva.get("a")]);
  mundo({ contas: ["a"], respostasPerdidas: 1 });
  const z = guardar("a", HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("a resposta se perdeu no caminho: repete e recebe o mesmo par", placar(p) === "1,1,0,0,0" && m.reserva.get("a")!.refresh_token === `${z.refresh_token}+`, p);
  mundo({ contas: ["a", "b"] });
  const morta = guardar("a", HORA); guardar("b", HORA);
  m.rtValidos.delete(morta.refresh_token);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("uma morta de vez não derruba a outra, e fica como estava", placar(p) === "2,1,0,1,1" && m.reserva.get("a") === morta, p);
  mundo({ contas: ["a", "b"] });
  for (const c of m.contas) m.rtValidos.delete(guardar(c, c === "a" ? 12 * HORA : 14 * HORA).refresh_token);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("falhou, mas ainda tem duas passagens pela frente: não está vencendo", placar(p) === "2,0,0,2,1", p);
  const doze = Array.from({ length: 12 }, (_, i) => `n${i}`);
  mundo({ contas: doze, semResposta: new Set(doze) });
  for (const c of doze) guardar(c, HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("o CRM troca e a resposta nunca chega: para logo, e quem não foi tentado segue com a sua chave", m.tentadas.length <= 7 && doze.filter((c) => m.rtValidos.has(m.reserva.get(c)!.refresh_token)).length >= 5 && p.falhas === 12, [m.tentadas, p]);
  mundo({ contas: doze, perdeEMorre: new Set(doze) });
  for (const c of doze) guardar(c, HORA);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("idem quando a repetição já ouve que a renovação foi usada", m.tentadas.length <= 7 && m.rtValidos.size >= 5 && p.falhas === 12, [m.tentadas, p]);
  mundo({ contas: doze });
  for (const c of doze) m.rtValidos.delete(guardar(c, HORA).refresh_token);
  p = await cuidarDaReserva(CO, null, prazo());
  confere("recusada é resposta: essas não param a passagem", m.tentadas.length === 12 && p.falhas === 12, [m.tentadas, p]);
  RITMO.aoMesmoTempo = 1;
  mundo({ contas: doze, semResposta: new Set(doze.filter((_, i) => i % 3 !== 2)) });
  doze.forEach((c, i) => guardar(c, HORA + i * 60_000));
  p = await cuidarDaReserva(CO, null, prazo());
  confere("nem as que se perdem salteadas: só três seguidas", m.tentadas.length === 12 && placar(p) === "12,4,0,8,8", [m.tentadas, p]);
  RITMO.aoMesmoTempo = 5;

  console.log("=== a rotina agendada ===");
  const chamar = async () => {
    invalidateCompanyTokenCache();
    console.log = () => {};
    const r = await GET(new Request("https://x/api/cron/refresh-ghl-token", { headers: { authorization: "Bearer segredo-do-cron" } }));
    console.log = log;
    return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
  };
  const naoEncheu = () => m.sinais.filter((s) => /não encheu/.test(s)).length;
  mundo({ contas: ["r1"] });
  let r = await chamar();
  confere("renova e enche", r.status === 200 && r.corpo.refreshed === 1 && m.reserva.has("r1") && naoEncheu() === 0, r);
  confere("a resposta não leva chave nenhuma", !/rt-|nova-|h\.ey/.test(JSON.stringify(r.corpo)), r.corpo);
  mundo({ contas: ["r1"], renovacaoViva: false });
  r = await chamar();
  confere("a renovação falhou, mas a chave atual ainda emite: enche com ela", r.status === 500 && m.reserva.get("r1")?.access_token.startsWith("nova-") === true, r);
  mundo({ contas: ["r1"], agenciaViva: false, renovacaoViva: false });
  m.agencia.updated_at = new Date(Date.now() - 25 * HORA).toISOString();
  guardar("r1", 13 * HORA);
  r = await chamar();
  confere("a chave da agência venceu: a conta se renova sozinha", r.status === 500 && m.renovadas.length === 1 && m.pedidas.length === 0 && m.reserva.get("r1")!.access_token.startsWith("renovada-"), r);
  mundo({ contas: ["r1"], bancoDaReservaFora: true });
  r = await chamar();
  await folga();
  confere("reserva falhando avisa, e não vira falha da renovação", r.status === 200 && r.corpo.ok === true && naoEncheu() === 1, [r, m.sinais]);
  mundo({ contas: Array.from({ length: 20 }, (_, i) => `n${i}`), recusaConta: { n0: [502, "x"], n1: [502, "x"] } });
  await chamar();
  await folga();
  confere("duas falhas em vinte: fica para a próxima passagem, sem aviso", naoEncheu() === 0 && m.reserva.size === 18, m.reserva.size);
  mundo({ contas: Array.from({ length: 20 }, (_, i) => `n${i}`), recusaConta: { n0: [502, "x"], n1: [502, "x"], n2: [502, "x"] } });
  await chamar();
  await folga();
  confere("três em vinte: avisa", naoEncheu() === 1, m.sinais.length);
  confere("e o aviso leva o placar como erro, que vai também para o Sentry", m.sinais.some((x) => /"error":"reserva de contas: \{/.test(x)), m.sinais);
  const vinte = Array.from({ length: 20 }, (_, i) => `n${i}`);
  mundo({ contas: vinte, recusaConta: { n0: [502, "x"] } });
  guardar("n0", 12 * HORA);
  await chamar();
  await folga();
  confere("uma só, mas pela terceira vez seguida: avisa antes de ela parar", naoEncheu() === 1, m.sinais.length);
  mundo({ contas: ["r1"], renovacaoViva: false, emudece: true });
  guardar("r1", 13 * HORA);
  r = await Promise.race([chamar(), new Promise<never>((_, cai) => setTimeout(cai, 3_000, new Error("a rota travou")))]);
  confere("o banco emudeceu na leitura da chave da agência: a conta se renova por conta própria", m.renovadas.length === 1 && m.pedidas.length === 0, [r, m.renovadas]);

  console.log(`\n${ok} ok, ${falhas} falhas`);
  process.exit(falhas ? 1 : 0);
}
main().catch((e) => { console.log("QUEBROU", e); process.exit(1); });
