/**
 * H149: entrega assinada pelo CRM não passa pelo limite por IP (23/12/2026).
 *
 * Roda a rota de produção com banco e API de chaves falsos no nível do fetch. As assinaturas são de
 * verdade (Ed25519, com um par de chaves criado aqui): a chave pública de teste chega à rota pelo
 * mesmo caminho de uma chave nova do CRM, a busca pelo kid, ou no lugar da chave escrita no código
 * (cena 10). A chave privada do CRM ninguém tem: que a daqui é a dele, quem garante é a cena 9.
 *
 * Não toca rede: qualquer host fora dos falsos lança.
 *   npx tsx scripts/test-h149-webhook-assinado.ts
 */
import { createRequire } from "node:module";
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: "http://sb.fake", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fake", SUPABASE_SERVICE_ROLE_KEY: "fake",
  JWT_SECRET: "fake", OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", CRON_SECRET: "fake",
  GHL_TOKEN_SUPABASE_URL: "http://sb.fake", GHL_TOKEN_SUPABASE_SERVICE_KEY: "fake", NEXT_PUBLIC_GHL_COMPANY_ID: "fake",
  INBOUND_WEBHOOK_CAPTURE: "off", TZ: "UTC",
});
delete process.env.WEBHOOK_REQUIRE_SIGNATURE;

let ok = 0, fail = 0;
process.exitCode = 1; // se algo ficar pendurado, o Node sai calado: sem chegar ao fim, é falha
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ""); }
};

// --- relógio: anda só quando a cena manda ---
const RealDate = Date;
let agora = RealDate.parse("2026-12-23T18:00:00-05:00");
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(agora); else super(...(a as [number])); }
  static now() { return agora; }
} as DateConstructor;

// --- banco falso: guarda o que a rota escreve e conta os hits por IP na janela ---
type Linha = Record<string, unknown>;
let hits: { ip: string; em: number }[] = [], fila: Linha[] = [], idasAoLimite = 0, gasto = 0, bancoFora = false;
const LOC = "CONTA-1", AGENTE = "ag-1";
function banco(url: URL, init?: RequestInit): Response {
  const h = new Headers(init?.headers), metodo = (init?.method || "GET").toUpperCase();
  const tabela = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ""));
  const corpo = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : null;
  const json = { "content-type": "application/json" };
  const linhas = (rows: Linha[]) => (h.get("accept") || "").includes("vnd.pgrst.object+json")
    ? (rows.length ? new Response(JSON.stringify(rows[0]), { status: 200, headers: json }) : new Response(JSON.stringify({ code: "PGRST116", message: "no rows", details: "0 rows" }), { status: 406, headers: json }))
    : new Response(JSON.stringify(rows), { status: 200, headers: json });
  if (tabela === "webhook_rate_limit_hits") {
    idasAoLimite++;
    if (bancoFora) return new Response(JSON.stringify({ message: "banco fora" }), { status: 500, headers: json });
    if (metodo === "POST") { hits.push({ ip: String(corpo.ip), em: agora }); return new Response("", { status: 201 }); }
    const ip = url.searchParams.get("ip")?.replace(/^eq\./, "");
    const n = hits.filter((x) => (!ip || x.ip === ip) && x.em >= agora - 60_000).length;
    return metodo === "HEAD" ? new Response(null, { status: 200, headers: { ...json, "content-range": `0-0/${n}` } }) : linhas([]);
  }
  if (tabela === "message_queue" && metodo === "POST") { fila.push(corpo); return new Response("", { status: 201 }); }
  if (metodo !== "GET") return new Response("", { status: metodo === "POST" ? 201 : 200 });
  const config = {
    agent_id: AGENTE, monthly_spend_cap_usd: 100, debounce_seconds: 15, enabled_channels: ["SMS", "WhatsApp"], targeting_rules: null, deactivation_rules: null,
    working_hours: null, auto_pause_on_human_message: true, handoff_messages: [], automations: [],
  };
  if (tabela === "agents") return linhas(url.searchParams.get("type") === "eq.account_assistant" ? [] : [{ id: AGENTE, type: "sales_agent", status: "active", location_id: LOC, name: "Bruna", created_at: "2026-01-01T00:00:00Z", agent_configs: config }]);
  if (tabela === "agent_configs") return linhas([config]);
  if (tabela === "locations") return linhas([{ location_id: LOC, company_id: "EMPRESA", timezone: "America/New_York", wallet_blocked_at: null }]);
  if (tabela === "usage_records") return linhas(gasto ? [{ total_charge_usd: gasto }] : []);
  return linhas([]);
}

// --- API pública de chaves falsa ---
const par = generateKeyPairSync("ed25519"), outro = generateKeyPairSync("ed25519");
const pem = (k: KeyObject) => String(k.export({ type: "spki", format: "pem" }));
const KID = "kid-de-teste_001", KID2 = "kid-de-teste_002";
let buscasSemPrazo = 0, buscas: string[] = [], modoDaApi: "ok" | "fora" | "trava" | "rsa" | "pendura" = "ok";
const chaves: Record<string, string> = { [KID]: pem(par.publicKey) };
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "sb.fake") return banco(url, init);
  if (url.host === "services.leadconnectorhq.com" && url.pathname.startsWith("/marketplace/webhook/verification-key/")) {
    const kid = url.pathname.split("/").pop()!;
    buscas.push(kid);
    if (!init?.signal) buscasSemPrazo++;
    if (modoDaApi === "fora") return new Response("{}", { status: 503 });
    // Só o prazo da própria rota solta esta: sem ele, a entrega ficaria presa para sempre.
    if (modoDaApi === "pendura") return new Promise<Response>((_, recusa) => init?.signal?.addEventListener("abort", () => recusa(init.signal!.reason)));
    if (modoDaApi === "trava") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (modoDaApi === "rsa") return new Response(JSON.stringify({ kid, algorithm: "RSA", publicKey: chaves[KID] }), { status: 200 });
    return chaves[kid]
      ? new Response(JSON.stringify({ kid, algorithm: "Ed25519", publicKey: chaves[kid] }), { status: 200, headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify({ message: "Webhook verification key not found", statusCode: 404 }), { status: 404 });
  }
  if (url.host === "services.leadconnectorhq.com") return new Response(JSON.stringify({ access_token: "x", expires_in: 86399, contact: { id: "C", tags: [] }, messages: { messages: [] } }), { status: 200, headers: { "content-type": "application/json" } });
  throw new Error(`rede real bloqueada no teste: ${url.host}`);
}) as typeof fetch;

async function main() {
  const req = createRequire(process.cwd() + "/package.json");
  const nh = req("next/headers");
  Object.defineProperty(nh, "cookies", { value: async () => ({ get: () => undefined, getAll: () => [], set() {} }), configurable: true, writable: true });
  const { NextRequest } = req("next/server");
  const { POST } = await import("@/app/api/webhooks/inbound-message/route");
  const { conferirAssinaturaDoCrm, esquecerChavesDoCrm } = await import("@/lib/webhooks/assinatura-crm");

  const avisos: string[] = [];
  const calado = async <T,>(f: () => Promise<T>): Promise<T> => {
    const { log: l, warn: w, error: e } = console;
    console.log = () => {}; console.warn = console.error = (...a: unknown[]) => { avisos.push(a.map(String).join(" ")); };
    try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; }
  };
  const zera = () => { hits = []; fila = []; idasAoLimite = 0; gasto = 0; bancoFora = false; buscas = []; modoDaApi = "ok"; avisos.length = 0; esquecerChavesDoCrm(); agora += 3_600_000; };
  const assina = (corpo: string | Uint8Array, chave = par.privateKey) => sign(null, typeof corpo === "string" ? Buffer.from(corpo, "utf8") : corpo, chave).toString("base64");
  let seq = 0;
  const evento = (extra: Linha = {}) => JSON.stringify({ type: "ContactUpdate", locationId: LOC, id: `c-${++seq}`, timestamp: new RealDate(agora).toISOString(), webhookId: `wh-${seq}`, ...extra });
  const mensagem = (texto: string) => evento({ type: "InboundMessage", messageType: "SMS", direction: "inbound", contactId: `lead-${seq + 1}`, conversationId: "conv", body: texto, messageId: `m-${seq + 1}`, dateAdded: new RealDate(agora).toISOString(), status: "delivered" });
  const manda = async (corpo: string | Uint8Array, cab: Record<string, string> = {}, ip = "34.1.1.1") => {
    const r: Response = await calado(() => POST(new NextRequest("http://hub.fake/api/webhooks/inbound-message", { method: "POST", body: corpo as BodyInit, headers: { "content-type": "application/json", "x-forwarded-for": ip, ...cab } })));
    return { status: r.status, corpo: (await r.json()) as Linha };
  };
  const assinado = (corpo: string, kid = KID, chave = par.privateKey) => ({ "x-ghl-signature": assina(corpo, chave), "x-ghl-signature-kid": kid });

  console.log("\n1) Entrega assinada nunca é recusada");
  zera();
  {
    const s: number[] = [];
    for (let i = 0; i < 200; i++) { const b = evento(); s.push((await manda(b, assinado(b))).status); }
    t("🔴 200 entregas do mesmo IP no mesmo minuto: todas 200", s.every((x) => x === 200), s.filter((x) => x !== 200).length);
    t("nenhuma ida à tabela do limite (menos carga no banco)", idasAoLimite === 0, idasAoLimite);
    t("a chave é buscada uma vez só", buscas.length === 1, buscas);
  }

  console.log("\n2) Sem assinatura, o limite de sempre");
  zera();
  {
    const s: number[] = [];
    for (let i = 0; i < 60; i++) s.push((await manda(evento())).status);
    t("as 50 primeiras passam e as 10 seguintes levam 429", s.slice(0, 50).every((x) => x === 200) && s.slice(50).every((x) => x === 429), s);
    const b = evento();
    t("assinada passa no mesmo minuto e no mesmo IP que estourou", (await manda(b, assinado(b))).status === 200);
    t("outro IP sem assinatura passa", (await manda(evento(), {}, "34.2.2.2")).status === 200);
    agora += 61_000;
    t("um minuto depois, o IP volta a passar", (await manda(evento())).status === 200);
    t("nenhuma busca de chave para quem não assina", buscas.length === 1, buscas);
  }

  console.log("\n3) Assinatura que não vale cai no limite, não em recusa");
  zera();
  {
    const b = evento(), alheio = evento();
    const casos: Array<[string, string, Record<string, string>, string]> = [
      ["corpo trocado depois de assinado", b, assinado(alheio), "nao_confere"],
      ["assinada por outra chave", b, assinado(b, KID, outro.privateKey), "nao_confere"],
      ["kid que não existe", b, assinado(b, "naoexiste_000001"), "chave_desconhecida"],
      ["kid fora do formato (tentativa de caminho)", b, assinado(b, "../../oauth/token"), "nao_confere"],
      ["sem kid", b, { "x-ghl-signature": assina(b) }, "nao_confere"],
      ["cabeçalho N/A", b, { "x-ghl-signature": "N/A", "x-ghl-signature-kid": KID }, "sem_assinatura"],
      ["assinatura curta", b, { "x-ghl-signature": "YWJj", "x-ghl-signature-kid": KID }, "nao_confere"],
      ["assinatura que não é base64", b, { "x-ghl-signature": "%%%", "x-ghl-signature-kid": KID }, "nao_confere"],
    ];
    for (const [nome, corpo, cab, motivo] of casos) {
      const antes = hits.length, r = await calado(() => conferirAssinaturaDoCrm(Buffer.from(corpo), new Headers(cab))), rota = await manda(corpo, cab);
      t(`${nome}: ${motivo}, conta no limite e responde 200`, !r.ok && r.motivo === motivo && rota.status === 200 && hits.length === antes + 1, { r, rota: rota.status });
    }
    t("kid fora do formato nunca vira pedido de rede", buscas.every((k) => /^[\w-]{16}$/.test(k)), buscas);
    t("o aviso diz o motivo", avisos.some((a) => a.includes("sem assinatura válida (nao_confere)")), avisos.slice(0, 2));
    t("a chave aposentada em 21/12 não está mais no código", !(await import("node:fs")).readFileSync("src/lib/webhooks/assinatura-crm.ts", "utf8").includes("Ai2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg"));
  }

  console.log("\n4) Troca de chave e API de chaves fora do ar");
  zera();
  {
    const a = evento();
    t("chave do dia passa", (await manda(a, assinado(a))).status === 200 && hits.length === 0);
    chaves[KID2] = pem(outro.publicKey);
    const b = evento();
    t("🔴 chave nova, que o código nunca viu: passa sem publicar nada", (await manda(b, assinado(b, KID2, outro.privateKey))).status === 200 && hits.length === 0);
    t("uma busca por chave", buscas.join() === `${KID},${KID2}`, buscas);
    for (const modo of ["fora", "trava", "rsa"] as const) {
      zera(); modoDaApi = modo;
      const c = evento(), r = await manda(c, assinado(c));
      t(`API de chaves ${modo}: cai no limite (200), não em erro`, r.status === 200 && hits.length === 1, r);
      const d = evento(); await manda(d, assinado(d));
      t(`API de chaves ${modo}: não insiste a cada entrega`, buscas.length === 1, buscas);
      modoDaApi = "ok"; agora += 31_000;
      const e = evento(), h = hits.length;
      t(`API de chaves ${modo}: 30 s depois tenta de novo e libera`, (await manda(e, assinado(e))).status === 200 && hits.length === h, { buscas, hits: hits.length });
    }
    zera();
    for (let i = 0; i < 40; i++) { const c = evento(); await manda(c, assinado(c, `forjado_${String(i).padStart(8, "0")}`), "9.9.9.9"); }
    t("40 kids forjados no minuto viram no máximo 5 buscas", buscas.length === 5, buscas.length);
    {
      agora += 61_000;
      const c = evento(), h = hits.length;
      t("🔴 passado o minuto dos forjados, a chave nova de verdade é buscada e libera", (await manda(c, assinado(c))).status === 200 && hits.length === h && buscas.at(-1) === KID, buscas.slice(-2));
    }
    zera();
    {
      const fantasma = "naoexiste_000002", pede = async () => { const c = evento(); await manda(c, assinado(c, fantasma)); return buscas.length; };
      const n1 = await pede(); agora += 9 * 60_000; const n2 = await pede(); agora += 2 * 60_000; const n3 = await pede();
      t("kid que não existe: nova busca só depois de 10 minutos", n1 === 1 && n2 === 1 && n3 === 2, [n1, n2, n3]);
    }
    zera(); modoDaApi = "pendura";
    {
      const c = evento(), t0 = performance.now();
      const r = await Promise.race([manda(c, assinado(c)), new Promise<null>((fim) => setTimeout(() => fim(null), 6_000))]);
      const ms = Math.round(performance.now() - t0);
      t("🔴 API de chaves pendurada: a entrega responde em cerca de 1,5 s e cai no limite", r?.status === 200 && ms >= 1_300 && ms < 3_500 && hits.length === 1, { ms, r });
    }
    zera();
    const juntos = await calado(() => Promise.all(Array.from({ length: 30 }, () => { const c = evento(); return conferirAssinaturaDoCrm(Buffer.from(c), new Headers(assinado(c))); })));
    t("30 entregas ao mesmo tempo com a chave fria: uma busca, todas conferidas", buscas.length === 1 && juntos.every((r) => r.ok), { buscas: buscas.length });
  }

  console.log("\n5) O corpo é conferido byte a byte");
  zera();
  {
    for (const [nome, corpo] of [
      ["acento, emoji e aspas", mensagem('Olá, "João" 😊 ação €')],
      ["espaços e quebras de linha do remetente", `{\n  "type" : "ContactUpdate",\r\n  "locationId":"${LOC}"  , "id":"c-x" }\n`],
      ["unicode escapado", `{"type":"ContactUpdate","locationId":"${LOC}","id":"c-y","n":"Jo\\u00e3o"}`],
    ] as const) t(nome, (await manda(corpo, assinado(corpo))).status === 200 && hits.length === 0, hits.length);
    const comBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(evento())]);
    const r = await manda(new Uint8Array(comBom), { "x-ghl-signature": assina(comBom), "x-ghl-signature-kid": KID });
    t("com BOM no começo, lê e confere", r.status === 200 && hits.length === 0, r);
    t("corpo que não é JSON segue 400", (await manda("oi", assinado("oi"))).status === 400);
  }

  console.log("\n6) A mensagem do lead segue o caminho dela");
  zera();
  {
    const b = mensagem("Oi, sim. Estou no Texas");
    const r = await manda(b, assinado(b));
    t("🔴 assinada entra na fila da IA com o texto certo", r.corpo.queued === true && fila.length === 1 && fila[0].message_body === "Oi, sim. Estou no Texas" && fila[0].agent_id === AGENTE, { r, fila });
    const c = mensagem("Olá 😊 não");
    const s = await manda(c);
    t("sem assinatura também entra, como antes", s.corpo.queued === true && fila[1]?.message_body === "Olá 😊 não", s);
    const d = evento();
    t("evento que não é mensagem: 200 e fora da fila", (await manda(d, assinado(d))).corpo.skipped === "not_a_real_message" && fila.length === 2);
  }

  console.log("\n7) Conta no teto de gasto e banco fora");
  zera(); gasto = 150;
  {
    const b = mensagem("oi");
    const r = await manda(b, assinado(b));
    t("🔴 assinada: 200 com o motivo, e a mensagem não gasta IA", r.status === 200 && r.corpo.skipped === "cost_cap_reached" && fila.length === 0, r);
    const s = await manda(mensagem("oi"));
    t("sem assinatura: a mesma resposta", s.status === 200 && s.corpo.skipped === "cost_cap_reached" && fila.length === 0, s);
    gasto = 0; bancoFora = true;
    t("banco do limite fora: sem assinatura também passa (como antes)", (await manda(evento())).status === 200);
  }

  console.log("\n8) A flag de exigir assinatura");
  zera(); process.env.WEBHOOK_REQUIRE_SIGNATURE = "true";
  {
    const b = evento();
    t("ligada: sem assinatura leva 401", (await manda(evento())).status === 401);
    t("ligada: assinada passa", (await manda(b, assinado(b))).status === 200);
    delete process.env.WEBHOOK_REQUIRE_SIGNATURE;
    process.env.GHL_WEBHOOK_SECRET = "qualquer";
    const c = evento();
    t("🔴 GHL_WEBHOOK_SECRET configurado por engano não derruba mais a entrega", (await manda(c, assinado(c))).status === 200 && (await manda(evento())).status === 200);
    delete process.env.GHL_WEBHOOK_SECRET;
  }

  console.log("\n9) A chave escrita no código é a que o CRM publicou");
  {
    // Copiada do guia do CRM em 23/12/2026. Se o CRM trocar de novo, mude aqui e no módulo.
    const DO_GUIA = "MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=";
    const fonte = (await import("node:fs")).readFileSync("src/lib/webhooks/assinatura-crm.ts", "utf8");
    const p = fonte.match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g) ?? [];
    t("uma chave só, Ed25519, igual à do guia", p.length === 1 && createPublicKey(p[0]).asymmetricKeyType === "ed25519" && p[0].split("\n")[1] === DO_GUIA, p);
    t("é ela que o módulo usa ao subir", /chaveAtual \?\?= createPublicKey\(CHAVE_ATUAL\)/.test(fonte));
  }

  console.log("\n10) A chave escrita no código resolve sem rede, que é o caminho do dia a dia");
  zera(); esquecerChavesDoCrm(pem(par.publicKey)); modoDaApi = "fora";
  {
    const s: number[] = [];
    for (let i = 0; i < 80; i++) { const b = evento(); s.push((await manda(b, assinado(b, KID2))).status); }
    t("🔴 80 entregas no minuto com a API de chaves fora: todas 200, nenhuma busca, nenhuma no limite", s.every((x) => x === 200) && buscas.length === 0 && hits.length === 0, { buscas: buscas.length, hits: hits.length });
    const b = evento();
    t("sem o kid também passa: quem prova é a assinatura", (await manda(b, { "x-ghl-signature": assina(b) })).status === 200 && hits.length === 0);
    esquecerChavesDoCrm();
    const c = evento(); await manda(c, assinado(c, KID2));
    t("com a chave de verdade no lugar, a de teste volta a não valer", hits.length === 1 && buscas.length === 1, { hits: hits.length, buscas });
  }

  console.log("\n11) Corpo estranho não derruba a rota");
  zera();
  {
    for (const [nome, id] of [["número", 123], ["objeto", { a: 1 }], ["lista", ["x"]], ["verdadeiro", true], ["vazio", ""], ["nulo", null]] as const) {
      const r = await manda(evento({ locationId: id as never }));
      t(`locationId ${nome}, sem assinatura: 200, como antes`, r.status === 200, r);
    }
  }

  t("nenhuma busca de chave saiu sem prazo", buscasSemPrazo === 0, buscasSemPrazo);

  console.log(`\n${ok} ok · ${fail} falhas`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
