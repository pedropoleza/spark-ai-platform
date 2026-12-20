/**
 * GHL Token Refresher (Pedro 2026-05-17).
 *
 * Migra refresh do n8n pra Supabase/Vercel cron. Tokens GHL expiram em
 * 24h (expires_in=86399s); fazemos refresh em <23h pra ter margem.
 *
 * Estratégia:
 *   - pg_cron (02, 08, 14 e 20 h UTC) e cron da Vercel (06 h UTC) chamam /api/cron/refresh-ghl-token
 *   - Endpoint lista as companies (espelho no banco principal, depois "Token Refresher")
 *   - Pra cada uma, POST https://services.leadconnectorhq.com/oauth/token
 *     com grant_type=refresh_token + refresh_token salvo
 *   - GHL retorna NOVOS access_token + refresh_token (rotation)
 *   - Grava nos dois bancos (`renovarSemPerder`, H143)
 *
 * Idempotency: cron pode rodar 2x sem problema — refresh sempre dá novo par.
 * Falha em 1 company não bloqueia os outros — agrega erros e reporta.
 *
 * Fallback: se algum endpoint detectar token expirado (401), invalida cache
 * (já existe `invalidateTokenCache`) e a próxima chamada vai pegar token
 * fresco após refresh (eventual consistency).
 */

import { createGHLTokenClient } from "@/lib/supabase/admin";
import { invalidateCompanyTokenCache } from "./company-token-cache";
import {
  ensaiarGravacao,
  gravarTokenEspelho,
  lerTokenEspelhoOuErro,
  listarCompaniesEspelhadas,
  parMaisNovo,
  type TokenEmpresa,
} from "./company-token-store";
import { reportError } from "@/lib/admin-signals/report-error";
import { GHL_API_BASE } from "@/lib/utils/constants";

/** Prazos da renovação (H143). Exportado só para o teste encurtar. */
export const PRAZOS = {
  /** Cada tentativa no banco: travado, ele não responde nem com erro. */
  tentativaMs: 8_000,
  pausaMs: 1_500,
  /** Ler e ensaiar, ANTES da troca: aqui desistir não custa nada, a chave atual vale até 24 h. */
  antesMs: 15_000,
  /** Sem resposta da troca neste tempo, sai outra tentativa (a anterior continua valendo). */
  trocaMs: 10_000,
  /** Gravar, DEPOIS da troca: aqui desistir perde a autorização do app. */
  depoisMs: 60_000,
  /** Com o par salvo no banco principal, quanto ainda se espera pela cópia. */
  folgaDaCopiaMs: 5_000,
};

const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const textoDoErro = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Repete `fn` até dar certo ou o prazo acabar; aí lança o último erro. */
async function insistir<T>(fn: (sinal: AbortSignal) => Promise<T>, prazoMs: number): Promise<T> {
  const fim = Date.now() + prazoMs;
  for (;;) {
    try {
      return await fn(AbortSignal.timeout(PRAZOS.tentativaMs));
    } catch (e) {
      if (Date.now() + PRAZOS.pausaMs >= fim) throw e;
      await espera(PRAZOS.pausaMs);
    }
  }
}

/**
 * Endpoint OAuth do GHL.
 * O base API usa /oauth/locationToken (diferente), mas refresh/exchange
 * de COMPANY token vão pro mesmo host com path /oauth/token.
 */
function oauthTokenUrl(): string {
  // GHL_API_BASE = "https://services.leadconnectorhq.com" (ver constants.ts)
  return `${GHL_API_BASE}/oauth/token`;
}

interface GHLTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
  userType?: string;
  companyId?: string;
  locationId?: string;
  userId?: string;
  refreshTokenId?: string;
  isBulkInstallation?: boolean | string;
}

export interface RefreshResult {
  total: number;
  refreshed: number;
  failed: number;
  failures: Array<{ companyId: string; error: string }>;
}

/**
 * Refresh de 1 token usando o refresh_token salvo.
 * Lança erro em falha (caller agrega).
 */
async function refreshOneToken(refreshToken: string): Promise<GHLTokenResponse> {
  const clientId = process.env.GHL_CLIENT_ID;
  const clientSecret = process.env.GHL_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("GHL_CLIENT_ID/GHL_CLIENT_SECRET não configurados em env");
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    user_type: "Company",
  });

  const r = await fetch(oauthTokenUrl(), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!r.ok) {
    const text = await r.text();
    throw new Error(`refresh failed: ${r.status} — ${text.slice(0, 300)}`);
  }

  return (await r.json()) as GHLTokenResponse;
}

/**
 * Troca o refresh_token sem perder a resposta no caminho. Por 30 s o CRM responde ao refresh_token
 * já usado com O MESMO par (medido em 19/12/2026: igual aos 9 s, aceito aos 28, recusado aos 35),
 * então repetir é seguro, e é o que salva a autorização quando a conexão cai depois da troca.
 * Repete também a recusa: duas trocas no mesmo instante fazem uma delas ouvir invalid_grant à toa.
 */
async function trocar(refreshToken: string): Promise<GHLTokenResponse> {
  const tentativas: Promise<GHLTokenResponse>[] = [];
  for (let i = 0; i < 3; i++) {
    const esta = refreshOneToken(refreshToken);
    tentativas.push(esta);
    const veio = await Promise.race([
      esta.then(() => true, () => espera(PRAZOS.pausaMs)),
      espera(PRAZOS.trocaMs),
    ]);
    if (veio) break;
  }
  // Nenhuma é abandonada: vale a primeira que responder com o par, mesmo a que demorou.
  return Promise.any(tentativas).catch((e: AggregateError) => {
    throw new Error([...new Set(e.errors.map(textoDoErro))].join(" | "));
  });
}

/** Lê o par da "Token Refresher", a cópia no projeto GHL Token. */
async function lerCopia(companyId: string, sinal: AbortSignal): Promise<TokenEmpresa | null> {
  const { data, error } = await createGHLTokenClient()
    .from("Token Refresher")
    .select("*")
    .eq("companyId", companyId)
    .abortSignal(sinal)
    .maybeSingle();
  if (error) throw new Error(`leitura da cópia falhou: ${error.message}`);
  return (data as TokenEmpresa | null) ?? null;
}

/** Grava o par na "Token Refresher": o OS e o sync do Five Rings leem de lá. */
async function gravarCopia(companyId: string, par: TokenEmpresa, sinal: AbortSignal): Promise<void> {
  const { error } = await createGHLTokenClient()
    .from("Token Refresher")
    .upsert({ companyId, ...par }, { onConflict: "companyId" })
    .abortSignal(sinal);
  if (error) throw new Error(`gravação da cópia falhou: ${error.message}`);
}

/**
 * Guarda o par que o CRM acabou de emitir. Quando chegamos aqui o refresh_token antigo JÁ morreu e
 * o novo só existe nesta variável: por isso insiste nos dois bancos ao mesmo tempo, e um que
 * confirme já salva a autorização (a próxima renovação parte do mais novo dos dois).
 *
 * Usada pela renovação agendada, pela de emergência e pela autorização nova (exchangeAuthCode).
 */
async function guardarPar(companyId: string, tokens: GHLTokenResponse): Promise<void> {
  const par: TokenEmpresa = {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    token_type: tokens.token_type,
    expires_in: tokens.expires_in,
    scope: tokens.scope,
    userType: tokens.userType ?? "Company",
    userId: tokens.userId ?? null,
    refreshTokenId: tokens.refreshTokenId ?? null,
    isBulkInstallation: tokens.isBulkInstallation ? String(tokens.isBulkInstallation) : null,
    updated_at: new Date().toISOString(),
  };
  const noEspelho = insistir(
    (sinal) =>
      gravarTokenEspelho(companyId, par, { sinal }).catch((e: { code?: string }) => {
        // A trava do banco recusa par mais velho que o gravado: outra renovação já passou na frente.
        if (e.code !== "23514") throw e;
      }),
    PRAZOS.depoisMs,
  ).then(() => null, textoDoErro);
  const naCopia = insistir((sinal) => gravarCopia(companyId, par, sinal), PRAZOS.depoisMs).then(
    () => null,
    textoDoErro,
  );

  const erroEspelho = await noEspelho;
  const erroCopia = await (erroEspelho
    ? naCopia
    : Promise.race([naCopia, espera(PRAZOS.folgaDaCopiaMs).then(() => "sem resposta a tempo")]));
  invalidateCompanyTokenCache(companyId);

  if (erroEspelho && erroCopia) {
    throw new Error(
      `PAR NOVO PERDIDO, a próxima renovação dará invalid_grant e o app precisa ser autorizado de novo. ` +
        `Principal: ${erroEspelho}. Cópia: ${erroCopia}`,
    );
  }
  if (erroEspelho) {
    reportError({
      title: "Chave do CRM renovada, mas só a cópia gravou",
      feature: "ghl-auth",
      severity: "high",
      description:
        "O banco principal recusou o par novo até o fim do prazo e ele ficou só na Token Refresher. " +
        "A próxima renovação parte do mais novo dos dois e acerta sozinha.",
      error: new Error(erroEspelho),
      metadata: { companyId },
    });
  } else if (erroCopia) {
    console.warn(`[token-refresher] principal OK, cópia recusou (company=${companyId}): ${erroCopia}`);
  }
}

/**
 * Renova o par de UMA empresa sem arriscar perdê-lo (H143).
 *
 * O CRM troca o refresh_token a cada uso. Em 19/12/2026, às 21:00:04 ET, ele aceitou a renovação e,
 * no mesmo segundo, o banco principal recusou a conexão: a gravação era tentada uma vez só, a cópia
 * vinha depois dela, e a autorização do app se perdeu.
 *
 *   1. Lê os dois bancos e parte do par mais novo.
 *   2. Ensaia a gravação. Não gravou? Não troca: a chave atual continua valendo.
 *   3. Troca, repetindo se a resposta não vier.
 *   4. Guarda nos dois, insistindo.
 */
async function renovarSemPerder(companyId: string): Promise<GHLTokenResponse> {
  for (let volta = 1; ; volta++) {
    const [espelho, copia] = await Promise.all([
      insistir((sinal) => lerTokenEspelhoOuErro(companyId, sinal), PRAZOS.antesMs).catch((e) => {
        throw new Error(`renovação adiada, o banco principal não respondeu: ${textoDoErro(e)}`);
      }),
      // A cópia fora não impede: com o principal de pé, é dele que se parte.
      lerCopia(companyId, AbortSignal.timeout(PRAZOS.tentativaMs)).catch(() => null),
    ]);
    const par = parMaisNovo(espelho, copia);
    if (!par?.refresh_token) throw new Error(`Sem refresh_token pra companyId=${companyId}`);

    if (espelho?.updated_at) {
      const carimbo = espelho.updated_at;
      const intacta = await insistir((s) => ensaiarGravacao(companyId, carimbo, s), PRAZOS.antesMs).catch((e) => {
        throw new Error(`renovação adiada, o banco principal não está gravando: ${textoDoErro(e)}`);
      });
      // Outra renovação gravou entre a leitura e o ensaio: o que lemos já morreu. Lê de novo.
      if (!intacta && volta < 3) continue;
    }

    const tokens = await trocar(par.refresh_token);
    await guardarPar(companyId, tokens);
    return tokens;
  }
}

/**
 * Refresh INLINE (on-demand) de UM company token + UPSERT — self-heal do
 * SPOF de auth (H38, Pedro 2026-06-10).
 *
 * Usado pelo `auth.ts` quando um locationToken volta 401 porque o company token
 * expirou FORA do cron diário (ex: o cron `/api/cron/refresh-ghl-token` falhou).
 * Antes, a única recuperação era o próximo cron + re-run manual; agora a 1ª call
 * que tropeça no 401 renova o par e re-tenta na hora.
 *
 * Lê o refresh_token salvo, faz POST grant_type=refresh_token e grava o par novo.
 * Lança erro limpo se não houver refresh_token ou se o refresh falhar (caller
 * trata — ex: refresh_token revogado = auth realmente quebrado).
 */
// Anti-thundering-herd (Pedro 2026-06-13, apagão de auth). O refresh_token do
// GHL é de USO ÚNICO — rotaciona a cada refresh bem-sucedido. Quando o company
// token vence, CENTENAS de requests concorrentes caíam aqui ao mesmo tempo, cada
// uma lendo o MESMO refresh_token salvo e fazendo POST /oauth/token. O GHL aceita
// só a 1ª (rotaciona → invalida o refresh_token usado) e responde 401
// invalid_grant pro resto. Sob essa thrash a rotação às vezes se perdia (vencedor
// não salvava antes da próxima onda reler o token já invalidado) → "Token
// Refresher" travava num refresh_token morto e NADA renovava (49k on-demand + 21k
// falhas em ~26h, integração fora). Uma única chamada SERIALIZADA recuperou.
//
// Fix: coalescing in-memory por companyId — refreshes concorrentes NA MESMA
// lambda compartilham UMA Promise (some o herd intra-lambda). Cross-lambda, o
// vencedor salva o token válido e os perdedores re-leem o válido na próxima.
// + cooldown pós-falha: se acabou de FALHAR, não martela o GHL de novo por
// COOLDOWN_MS — se o refresh_token estiver genuinamente revogado (precisa
// re-auth), evita repetir o storm de 401.
const inFlightRefresh = new Map<string, Promise<GHLTokenResponse>>();
const ultimaFalha = new Map<string, { em: number; pausaMs: number }>();
const REFRESH_FAIL_COOLDOWN_MS = 10_000;
/** Autorização perdida não volta por insistência: só com o app autorizado de novo (H143). */
const COOLDOWN_AUTORIZACAO_PERDIDA_MS = 5 * 60_000;

export async function refreshCompanyToken(
  companyId: string,
): Promise<GHLTokenResponse> {
  const inFlight = inFlightRefresh.get(companyId);
  if (inFlight) return inFlight; // junta na chamada em voo — não dispara outra

  const falha = ultimaFalha.get(companyId);
  if (falha && Date.now() - falha.em < falha.pausaMs) {
    throw new Error(
      `refresh em cooldown pra companyId=${companyId} (falhou há menos de ${falha.pausaMs}ms: ` +
        `provável refresh_token revogado: precisa RE-AUTORIZAR o app, não adianta retry)`,
    );
  }

  const p = renovarSemPerder(companyId);
  inFlightRefresh.set(companyId, p);
  try {
    const tokens = await p;
    ultimaFalha.delete(companyId);
    return tokens;
  } catch (e) {
    const perdida = /invalid_grant|refresh token is invalid/i.test(textoDoErro(e));
    ultimaFalha.set(companyId, {
      em: Date.now(),
      pausaMs: perdida ? COOLDOWN_AUTORIZACAO_PERDIDA_MS : REFRESH_FAIL_COOLDOWN_MS,
    });
    throw e;
  } finally {
    inFlightRefresh.delete(companyId);
  }
}

/**
 * Refresh de TODOS os company tokens em "Token Refresher".
 * Chamado pelo cron Vercel diário.
 */
export async function refreshAllCompanyTokens(): Promise<RefreshResult> {
  const result: RefreshResult = {
    total: 0,
    refreshed: 0,
    failed: 0,
    failures: [],
  };

  // H93: espelho primeiro. O cron de 21/09 crashou em `Token Refresher read
  // failed: connection timeout` e por isso o token venceu sem renovação.
  const limite = () => AbortSignal.timeout(PRAZOS.tentativaMs);
  let empresas = (await listarCompaniesEspelhadas(limite()).catch(() => [])).map((r) => r.companyId);
  if (empresas.length === 0) {
    const { data, error } = await createGHLTokenClient()
      .from("Token Refresher")
      .select('"companyId"')
      .abortSignal(limite());
    if (error) {
      throw new Error(`Token Refresher read failed: ${error.message}`);
    }
    empresas = ((data || []) as Array<{ companyId: string }>).map((r) => r.companyId);
  }

  result.total = empresas.length;

  for (const companyId of empresas) {
    try {
      await renovarSemPerder(companyId);
      result.refreshed++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      result.failed++;
      result.failures.push({ companyId, error: msg.slice(0, 500) });
      console.error(`[token-refresher] FAIL company=${companyId}: ${msg.slice(0, 300)}`);
    }
  }

  return result;
}

/**
 * Exchange inicial: troca um authorization_code (novo install / nova sessão)
 * por access_token + refresh_token. UPSERT na tabela.
 *
 * Pedro 2026-05-17: usado quando rep gera um auth code novo via
 * marketplace install flow.
 */
export async function exchangeAuthCode(params: {
  code: string;
  redirectUri: string;
}): Promise<GHLTokenResponse> {
  const clientId = process.env.GHL_CLIENT_ID;
  const clientSecret = process.env.GHL_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("GHL_CLIENT_ID/GHL_CLIENT_SECRET não configurados");
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    code: params.code,
    user_type: "Company",
    redirect_uri: params.redirectUri,
  });

  const r = await fetch(oauthTokenUrl(), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!r.ok) {
    const text = await r.text();
    throw new Error(`exchange failed: ${r.status} — ${text.slice(0, 500)}`);
  }

  const tokens = (await r.json()) as GHLTokenResponse;

  if (!tokens.companyId) {
    throw new Error("OAuth response sem companyId — não dá pra UPSERT na tabela");
  }

  await guardarPar(tokens.companyId, tokens);

  return tokens;
}
