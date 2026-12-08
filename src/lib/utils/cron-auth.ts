/**
 * Auth helper centralizado pra endpoints /api/cron/* e /api/agents/process-batch.
 *
 * Antes (review 2026-04-28 C4): cada endpoint duplicava o check
 * `authHeader !== 'Bearer ${cronSecret}'`. Migration 00032 tinha o secret
 * HARDCODED em git (commit 753b6a1). Rotacionado em 00041 — este helper
 * rejeita explicitamente o valor antigo se alguém tentar usar.
 *
 * Troca sem derrubar nada (H136, 2026-12-08): aceita o segredo ATUAL
 * (`CRON_SECRET`) e, durante a troca, o ANTERIOR (`CRON_SECRET_PREVIOUS`). Quem
 * chama com o anterior é registrado no log ("[cron-auth] segredo ANTERIOR"), e a
 * troca só termina (apagar CRON_SECRET_PREVIOUS) quando esse registro zera.
 * Passo a passo no docs/RUNBOOK.md, seção "Cron secret rotation".
 *
 * Uso:
 *   import { isAuthorizedCron } from "@/lib/utils/cron-auth";
 *   export async function GET(request: NextRequest) {
 *     if (!isAuthorizedCron(request)) {
 *       return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
 *     }
 *     ...
 *   }
 */

/**
 * Valor antigo conhecido (queimado em commit 753b6a1, exposto em git history
 * + migration 00032 + STATUS.md). Após rotação em 00041, qualquer Bearer
 * com este valor é rejeitado mesmo que CRON_SECRET local ainda contenha
 * (defesa em profundidade).
 */
const KNOWN_LEAKED_SECRETS = new Set([
  "spark-cron-secret-2026",
]);

/** Comparação em tempo constante (mesmo tamanho; tamanho diferente já é false). */
function iguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/** Qual segredo o Bearer bate: "atual", "anterior" ou null. Exportado para teste. */
export function segredoQueBate(provided: string): "atual" | "anterior" | null {
  const atual = process.env.CRON_SECRET?.trim() || "";
  const anterior = process.env.CRON_SECRET_PREVIOUS?.trim() || "";
  // Avalia os dois sempre (não curto-circuita) para o tempo não dizer qual bateu.
  const bateAtual = atual !== "" && iguais(provided, atual);
  const bateAnterior = anterior !== "" && anterior !== atual && iguais(provided, anterior);
  if (bateAtual) return "atual";
  if (bateAnterior) return "anterior";
  return null;
}

function rotulo(request: Request): string {
  let path = "?";
  try {
    path = new URL(request.url).pathname;
  } catch {
    /* url relativa em teste */
  }
  const ua = (request.headers.get("user-agent") || "").slice(0, 40);
  return `path=${path} ua=${ua}`;
}

/**
 * Valida o header Authorization (Bearer com o segredo atual ou, durante a troca, o
 * anterior). O header `x-vercel-cron` NÃO autentica mais (H136, 2026-12-08): qualquer
 * um consegue mandá-lo, e a Vercel não o remove de quem chama de fora. Antes de
 * fechar, provado em produção: os jobs do pg_cron mandam o Bearer da cron_config
 * (migration 20261208160000) e o Vercel Cron manda o Bearer do CRON_SECRET sozinho
 * (`vercel crons run` deu 200 sem passar pelo header). Quem chega só com o header
 * leva 401 e fica no log.
 */
export function isAuthorizedCron(request: Request): boolean {
  const authHeader = request.headers.get("authorization");
  const provided =
    authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";

  if (provided) {
    // Defesa: secret antigo conhecido nunca é aceito mesmo que ENV esteja
    // desatualizado (force operadores a rotacionar).
    if (KNOWN_LEAKED_SECRETS.has(provided) && process.env.ALLOW_LEAKED_CRON_SECRET !== "1") {
      console.error(
        "[cron-auth] Rejected request with KNOWN-LEAKED secret. Rotate CRON_SECRET (Vercel) and cron_config.proactive_secret (Supabase).",
      );
      return false;
    }
    const qual = segredoQueBate(provided);
    if (qual === "anterior") {
      console.warn(`[cron-auth] segredo ANTERIOR aceito (CRON_SECRET_PREVIOUS) ${rotulo(request)}`);
      return true;
    }
    if (qual === "atual") return true;
  }

  if (request.headers.get("x-vercel-cron")) {
    console.warn(`[cron-auth] x-vercel-cron SEM Bearer válido: recusado (H136) ${rotulo(request)}`);
    return false;
  }

  if (!process.env.CRON_SECRET?.trim()) console.error("[cron-auth] CRON_SECRET env var não configurada");
  return false;
}
