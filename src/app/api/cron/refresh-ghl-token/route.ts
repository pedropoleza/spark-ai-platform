/**
 * Cron endpoint — refresh de todos os GHL company tokens.
 *
 * Pedro 2026-05-17: migra refresh do n8n pra Vercel cron. Roda 1x/dia
 * (1AM ET, configurado em vercel.json). Tokens duram 24h, refresh em
 * <24h mantém sempre válido.
 *
 * Segurança: requer header `Authorization: Bearer <CRON_SECRET>` (o Vercel Cron
 * manda sozinho; o `x-vercel-cron` sozinho não vale desde o H136).
 *
 * Idempotente — pode rodar várias vezes sem problema (cada call dá novo
 * par access+refresh).
 */

import { NextResponse } from "next/server";
import { refreshAllCompanyTokens } from "@/lib/ghl/token-refresher";
import { encherReserva } from "@/lib/ghl/reserva-de-conta";
import { reportError } from "@/lib/admin-signals/report-error";
import { isAuthorizedCron } from "@/lib/utils/cron-auth";

export const dynamic = "force-dynamic";
// H143: tem que caber a soma dos prazos da renovação (PRAZOS). Morrer entre a troca e a gravação
// perde a autorização do app.
export const maxDuration = 300;
/** Depois disto a reserva para de encher e a resposta sai: o que faltar entra na próxima rodada. */
const PRAZO_DA_RESERVA_MS = 200_000;

export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const startTs = Date.now();
  try {
    const result = await refreshAllCompanyTokens();
    const durationMs = Date.now() - startTs;
    console.log(
      `[cron:refresh-ghl-token] ${result.refreshed}/${result.total} refreshed, ` +
        `${result.failed} failed in ${durationMs}ms`,
    );

    // H144: com a chave da agência em dia, guarda uma chave própria para cada conta em uso. É o que
    // segura os clientes se a da agência morrer. Falha aqui nunca vira falha da renovação.
    const reserva = [];
    for (const { companyId, accessToken } of result.renovadas) {
      const placar = await encherReserva(companyId, accessToken, startTs + PRAZO_DA_RESERVA_MS).catch((e) => ({
        erro: e instanceof Error ? e.message : String(e),
      }));
      reserva.push({ companyId, ...placar });
      console.log(`[cron:refresh-ghl-token] reserva de contas: ${JSON.stringify(placar)}`);
    }

    // Fix silent-failure 2026-06-10: refreshAllCompanyTokens() agrega os erros
    // por company e RETORNA NORMAL — então até "0/N renovados" caía aqui no
    // caminho de sucesso (200, ok:true) e o reportError do catch NUNCA rodava.
    // Resultado: falha TOTAL ficava muda até os tokens expirarem (~24h) e todo o
    // data plane (SparkBot + agentes lead-facing) começar a dar 401 em
    // /oauth/locationToken, sem nenhum alerta ligando o apagão ao refresh que
    // falhou. Agora alertamos no resultado AGREGADO (não só em crash). A
    // agregação em token-refresher.ts segue intacta — 1 company ruim não bloqueia
    // as outras; só passamos a reagir ao placar final.
    const totalFailure = result.total > 0 && result.refreshed === 0;
    const partialFailure = result.refreshed > 0 && result.failed > 0;

    if (totalFailure) {
      reportError({
        // Title ESTÁVEL (sem o N variável) pra clusterizar no /hub/admin/health.
        title: "Cron refresh-ghl-token: 0 tokens renovados — tokens GHL vão expirar",
        feature: "cron-refresh-ghl-token",
        severity: "critical",
        description:
          `0/${result.total} company tokens renovados (${result.failed} falharam). ` +
          `Tokens GHL expiram em ~24h → SparkBot + agentes lead-facing vão começar a ` +
          `falhar /oauth/locationToken com 401. Checar GHL_CLIENT_ID/GHL_CLIENT_SECRET ` +
          `e o endpoint OAuth do GHL.`,
        // Error sintético só pra dar exception (+stack) ao Sentry/paging — o
        // detalhe por company vai no metadata.failures.
        error: new Error(
          `refresh-ghl-token: 0/${result.total} renovados. Ex: ${result.failures[0]?.error ?? "?"}`,
        ),
        metadata: {
          total: result.total,
          refreshed: result.refreshed,
          failed: result.failed,
          failures: result.failures.slice(0, 20), // trunca pra não estourar o signal
        },
      });
    } else if (partialFailure) {
      reportError({
        title: "Cron refresh-ghl-token: refresh parcial — alguns tokens GHL falharam",
        feature: "cron-refresh-ghl-token",
        // SignalSeverity não tem "warning" — parcial entra como "high" (abaixo de
        // "critical", mas é outage garantido em ~24h pros companies que falharam).
        severity: "high",
        description:
          `${result.refreshed}/${result.total} renovados, ${result.failed} falharam. ` +
          `Os companies que falharam vão expirar em ~24h se não recuperarem no próximo run.`,
        metadata: {
          total: result.total,
          refreshed: result.refreshed,
          failed: result.failed,
          failures: result.failures.slice(0, 20),
        },
      });
    }

    return NextResponse.json(
      {
        ok: !totalFailure,
        total: result.total,
        refreshed: result.refreshed,
        failed: result.failed,
        failures: result.failures,
        reserva,
        duration_ms: durationMs,
      },
      // 500 em falha total → Vercel cron loga o run como failed também (não fica
      // só no signal). Parcial segue 200 (algo passou); o warning cobre o resto.
      { status: totalFailure ? 500 : 200 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[cron:refresh-ghl-token] FATAL:", msg);
    reportError({ title: "Cron refresh-ghl-token: crash (tokens GHL podem expirar → tudo quebra)", feature: "cron-refresh-ghl-token", severity: "critical", error: err });
    return NextResponse.json(
      { ok: false, error: msg, duration_ms: Date.now() - startTs },
      { status: 500 },
    );
  }
}

// Permite POST também (alguns schedulers preferem)
export async function POST(req: Request) {
  return GET(req);
}
