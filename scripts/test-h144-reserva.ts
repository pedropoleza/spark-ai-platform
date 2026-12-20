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
  agentes: string[];
  reps: string[];
  recusaConta: Record<string, [number, string]>;
  rtValidos: Set<string>;
  bancoDaReservaFora: boolean;
  gravarReservaFora: boolean;
  emitidas: string[];
  renovadas: string[];
  lidasDaReserva: string[];
  sinais: string[];
  juntas: number;
  pico: number;
  demoraMs: number;
  demoraDaRenovacaoMs: number;
  aoRenovarConta?: () => void;
}
let m: Mundo;
let seq = 0;
function mundo(x: Partial<Mundo> = {}) {
  const ms = Date.now() - 2 * HORA;
  m = {
    agencia: { access_token: jwt(ms), refresh_token: "rt-agencia", updated_at: new Date(ms).toISOString(), expires_in: 86399 },
    agenciaViva: true, renovacaoViva: true, reserva: new Map(), agentes: [], reps: [], recusaConta: {},
    rtValidos: new Set(), bancoDaReservaFora: false, gravarReservaFora: false, emitidas: [], renovadas: [], lidasDaReserva: [], sinais: [],
    juntas: 0, pico: 0, demoraMs: 0, demoraDaRenovacaoMs: 0, ...x,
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
      if (!m.renovacaoViva) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
      return json({ access_token: jwt(Date.now()), refresh_token: "rt-agencia-2", expires_in: 86399, scope: "a", userType: "Company", companyId: CO });
    }
    m.aoRenovarConta?.();
    const novo = `${rt}+`;
    // Por 30 s o CRM devolve o mesmo par a quem repete (medido em 19/12/2026).
    if (!m.rtValidos.delete(rt) && !m.renovadas.includes(rt)) return json({ error: "invalid_grant", error_description: "This refresh token is invalid" }, 400);
    if (!m.renovadas.includes(rt)) m.renovadas.push(rt);
    m.rtValidos.add(novo);
    await new Promise((r) => setTimeout(r, m.demoraDaRenovacaoMs));
    return json({ access_token: `renovada-${rt}`, refresh_token: novo, expires_in: 86399, userType: "Location" });
  }
  const tabela = decodeURIComponent(url.pathname.split("/").pop()!);
  if (tabela === "admin_signals") {
    if (metodo === "POST") m.sinais.push(String(init.body));
    return json([]);
  }
  if (tabela === "ghl_company_tokens" || tabela === "Token Refresher") {
    if (metodo === "PATCH") return json([{ company_id: CO }]);
    if (metodo === "POST") return new Response(null, { status: 201 });
    const l = { company_id: CO, companyId: CO, ...m.agencia };
    return umSo ? json(l) : json([l]);
  }
  if (tabela === "agents")
    return json([...m.agentes, ...(url.searchParams.get("status") === "eq.active" ? [] : ["de-agente-desligado"])].map((location_id) => ({ location_id })));
  if (tabela === "rep_identities") return json(m.reps.map((active_location_id) => ({ active_location_id })));
  if (tabela === "ghl_reserva_de_conta") {
    if (m.bancoDaReservaFora) return new Response("upstream connect error", { status: 503 });
    if (metodo === "POST") {
      if (m.gravarReservaFora) return new Response("upstream connect error", { status: 503 });
      const c = [JSON.parse(String(init.body))].flat()[0] as Conta;
      m.reserva.set(c.location_id, c);
      return new Response(null, { status: 201 });
    }
    const conta = url.searchParams.get("location_id")?.replace(/^eq\./, "");
    if (conta) { m.lidasDaReserva.push(conta); const r = m.reserva.get(conta); return r ? json(umSo ? r : [r]) : json(umSo ? null : []); }
    const desde = Date.parse(url.searchParams.get("updated_at")!.replace(/^gt\./, ""));
    return json([...m.reserva.values()].filter((c) => Date.parse(c.updated_at) > desde).map((c) => ({ location_id: c.location_id })));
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
  const { encherReserva } = await import("@/lib/ghl/reserva-de-conta");
  const { ehCrmForaDoAr } = await import("@/lib/ghl/crm-fora");
  const { invalidateCompanyTokenCache } = await import("@/lib/ghl/company-token-cache");
  const { GET } = await import("@/app/api/cron/refresh-ghl-token/route");
  const log = console.log;
  console.warn = () => {};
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
  confere("sem gastar a renovação dela", m.renovadas.length === 0);
  await folga();
  confere("e fica registrado", m.sinais.some((s) => /veio da reserva/.test(s)), m.sinais);
  confere("sem reserva: o erro é o de queda, e o lead espera na fila (H141)", ehCrmForaDoAr(new Error(await erroDe(pedir("c3")))), await erroDe(pedir("c3")));
  guardar("c4", 20 * HORA, "OUTRA");
  confere("reserva de outra agência não serve", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c4"))));

  console.log("=== a chave guardada está no fim ===");
  const v = guardar("c5", 10 * 60_000);
  confere("renova pela renovação da própria conta", (await pedir("c5")) === `renovada-${v.refresh_token}`);
  await folga();
  confere("e guarda o par novo, com validade nova", m.reserva.get("c5")!.refresh_token === `${v.refresh_token}+` && Date.parse(m.reserva.get("c5")!.expires_at) - Date.now() > 23 * HORA, m.reserva.get("c5"));
  const w = guardar("c6", -5 * HORA);
  confere("mesmo já vencida", (await pedir("c6")) === `renovada-${w.refresh_token}`);
  const x = guardar("c7", 10 * 60_000);
  m.gravarReservaFora = true;
  confere("banco não grava: atende com a chave recém-emitida", (await pedir("c7")) === `renovada-${x.refresh_token}`);
  await folga();
  m.gravarReservaFora = false;
  await folga();
  confere("e insiste em gravar até conseguir, sem prender o atendimento", m.reserva.get("c7")!.refresh_token === `${x.refresh_token}+`, m.reserva.get("c7"));
  m.demoraDaRenovacaoMs = 260;
  const t = guardar("c13", -HORA), ainda = guardar("c14", 20 * 60_000);
  confere("CRM calado na renovação: o atendimento não espera para sempre", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c13"))));
  confere("e segue com a guardada enquanto ela valer", (await pedir("c14")) === ainda.access_token);
  m.demoraDaRenovacaoMs = 0;
  await new Promise((r) => setTimeout(r, 160));
  confere("e o par que chegou tarde fica guardado", m.reserva.get("c13")!.refresh_token === `${t.refresh_token}+`, m.reserva.get("c13"));
  const y = guardar("c8", 10 * 60_000);
  m.aoRenovarConta = () => { m.rtValidos.delete(y.refresh_token); m.reserva.set("c8", { ...y, access_token: "da-outra-instancia", expires_at: new Date(Date.now() + 23 * HORA).toISOString() }); };
  confere("outra instância renovou na frente: usa a dela", (await pedir("c8")) === "da-outra-instancia");
  m.aoRenovarConta = undefined;
  const z = guardar("c9", -HORA);
  m.rtValidos.delete(z.refresh_token);
  confere("guardada morta de vez: o erro de queda aparece", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c9"))));

  console.log("=== quando a reserva NÃO entra ===");
  mundo({ recusaConta: { c10: [403, "The token does not have access to this location"], c11: [400, "Location is inactive"] } });
  guardar("c10", 20 * HORA);
  guardar("c11", 20 * HORA);
  confere("conta sem acesso recebe o erro dela", /403/.test(await erroDe(pedir("c10"))) && m.lidasDaReserva.length === 0);
  confere("conta inativa idem", /400/.test(await erroDe(pedir("c11"))) && m.lidasDaReserva.length === 0);
  mundo({ agenciaViva: false, renovacaoViva: false, bancoDaReservaFora: true });
  confere("banco da reserva fora: o erro original, não o da reserva", /^Falha ao gerar location token: 401/.test(await erroDe(pedir("c12"))));

  console.log("=== encher a reserva ===");
  mundo({ agentes: ["a", "b", "b"], reps: ["b", "c", "pausada"], recusaConta: { pausada: [400, "Location is inactive"] } });
  guardar("c", 10 * HORA, CO, 2 * HORA);   // recente
  guardar("a", 2 * HORA, CO, 22 * HORA);   // velha
  let p = await encherReserva(CO, m.agencia.access_token, Date.now() + 5_000);
  confere("uma por conta em uso, sem repetir", m.emitidas.sort().join() === "a,b", m.emitidas);
  confere("conta pausada não derruba as outras", p.contas === 4 && p.gravadas === 2 && p.falhas === 1, p);
  confere("guarda a renovação e a validade", !!m.reserva.get("b")?.refresh_token && Date.parse(m.reserva.get("b")!.expires_at) > Date.now() + 23 * HORA && m.reserva.get("b")!.company_id === CO, m.reserva.get("b"));
  p = await encherReserva(CO, m.agencia.access_token, Date.now() + 5_000);
  confere("na rodada seguinte não refaz o que é recente", p.gravadas === 0 && m.emitidas.length === 2, p);
  mundo({ agentes: ["a", "sem-rt"] });
  p = await encherReserva(CO, m.agencia.access_token, Date.now() + 5_000);
  confere("chave sem renovação própria não serve de reserva", p.contas === 2 && p.gravadas === 1 && p.falhas === 1 && !m.reserva.has("sem-rt"), p);
  mundo({ agentes: Array.from({ length: 40 }, (_, i) => `n${i}`), demoraMs: 15 });
  p = await encherReserva(CO, m.agencia.access_token, Date.now() + 5_000);
  confere("no máximo 5 pedidos ao CRM por vez", m.pico === 5 && p.gravadas === 40, [m.pico, p]);
  mundo({ agentes: Array.from({ length: 40 }, (_, i) => `n${i}`), demoraMs: 30 });
  p = await encherReserva(CO, m.agencia.access_token, Date.now() + 70);
  confere("para no prazo", p.gravadas >= 5 && p.gravadas <= 20, p);

  console.log("=== a rotina agendada ===");
  const chamar = async () => {
    console.log = () => {};
    const r = await GET(new Request("https://x/api/cron/refresh-ghl-token", { headers: { authorization: "Bearer segredo-do-cron" } }));
    console.log = log;
    return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
  };
  mundo({ agentes: ["r1"] });
  let r = await chamar();
  confere("renova e enche", r.status === 200 && r.corpo.refreshed === 1 && m.reserva.has("r1"), r);
  confere("a resposta não leva chave nenhuma", !/rt-|nova-|h\.ey/.test(JSON.stringify(r.corpo)), r.corpo);
  mundo({ agentes: ["r1"], bancoDaReservaFora: true });
  r = await chamar();
  confere("reserva falhando não vira falha da renovação", r.status === 200 && r.corpo.ok === true, r);
  mundo({ agentes: ["r1"], renovacaoViva: false });
  r = await chamar();
  confere("sem renovar não enche", r.status === 500 && m.reserva.size === 0, r);

  console.log(`\n${ok} ok, ${falhas} falhas`);
  process.exit(falhas ? 1 : 0);
}
main().catch((e) => { console.log("QUEBROU", e); process.exit(1); });
