/**
 * H149 (23/12/2026): a entrega assinada pelo CRM é do CRM, e não passa pelo limite por IP.
 *
 * O CRM manda os webhooks da frota inteira por poucos IPs. O limite de 50 por minuto por IP recusava
 * entrega legítima com 429, cada recusa voltava em até 12 novas tentativas e, com menos de 90% de
 * sucesso em 3 dias, ele pausou a entrega: as IAs de lead ficaram surdas quatro vezes (09/11 a 21/12).
 *
 * Cada entrega vem com `X-GHL-Signature` (Ed25519 do corpo cru, em base64) e `X-GHL-Signature-Kid`
 * (qual chave assinou). As chaves são públicas e trocam: a última troca foi em 21/12/2026, 07:30 UTC.
 * Por isso há dois caminhos: a chave atual, escrita aqui, que resolve sem rede; e, para um kid que
 * ela não assina, a API pública de chaves (uma chave emitida nunca muda, então fica na memória).
 *
 * Isto só LIBERA. Entrega sem assinatura válida continua no limite por IP, como sempre foi, então
 * uma troca de chave que a gente não consiga ler volta ao comportamento antigo em vez de recusar tudo.
 *
 * Guia: https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide/
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";

const API_DE_CHAVES = "https://services.leadconnectorhq.com/marketplace/webhook/verification-key";

/** Assina desde 21/12/2026, 07:30 UTC. A anterior foi aposentada e não deve voltar para cá. */
const CHAVE_ATUAL = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=
-----END PUBLIC KEY-----`;

const FORMATO_DO_KID = /^[A-Za-z0-9_-]{16}$/;
const BYTES_DA_ASSINATURA = 64;
/** O CRM espera a resposta: a busca não pode segurar a entrega. */
const PRAZO_DA_BUSCA_MS = 1_500;
/** O kid vem de fora: sem teto, chamadas forjadas virariam uma busca cada uma. */
const BUSCAS_POR_MINUTO = 5;
const ESPERA_KID_INEXISTENTE_MS = 10 * 60_000;
const ESPERA_FALHA_DA_BUSCA_MS = 30_000;
const TETO_DA_MEMORIA = 50;

export type MotivoDaAssinatura = "ok" | "sem_assinatura" | "chave_desconhecida" | "nao_confere";
export interface ResultadoDaAssinatura {
  ok: boolean;
  motivo: MotivoDaAssinatura;
  kid: string | null;
}

let chaveAtual: KeyObject | null = null;
const chavesPorKid = new Map<string, KeyObject>();
const kidEmEspera = new Map<string, number>();
const buscasNoAr = new Map<string, Promise<KeyObject | null>>();
let janelaDeBuscas = { ate: 0, feitas: 0 };

function confere(corpo: Uint8Array, chave: KeyObject, assinatura: Buffer): boolean {
  try {
    return verify(null, corpo, chave, assinatura);
  } catch {
    return false;
  }
}

/** A chave de um kid pela API pública. `null` quando ele não existe, a API não responde ou o teto estourou. */
async function chaveDoKid(kid: string): Promise<KeyObject | null> {
  const guardada = chavesPorKid.get(kid);
  if (guardada) return guardada;
  const agora = Date.now();
  if ((kidEmEspera.get(kid) ?? 0) > agora) return null;
  const noAr = buscasNoAr.get(kid);
  if (noAr) return noAr;

  if (agora >= janelaDeBuscas.ate) janelaDeBuscas = { ate: agora + 60_000, feitas: 0 };
  if (janelaDeBuscas.feitas >= BUSCAS_POR_MINUTO) return null;
  janelaDeBuscas.feitas++;

  const espera = (ms: number) => {
    if (kidEmEspera.size >= TETO_DA_MEMORIA) kidEmEspera.clear();
    kidEmEspera.set(kid, Date.now() + ms);
    return null;
  };
  const busca = (async () => {
    try {
      const r = await fetch(`${API_DE_CHAVES}/${kid}`, {
        headers: { Accept: "application/json", "User-Agent": "spark-leads" },
        signal: AbortSignal.timeout(PRAZO_DA_BUSCA_MS),
        cache: "no-store",
      });
      if (r.status === 404) return espera(ESPERA_KID_INEXISTENTE_MS);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { algorithm, publicKey } = (await r.json()) as { algorithm?: string; publicKey?: string };
      if (algorithm !== "Ed25519" || !publicKey) throw new Error(`algoritmo ${algorithm}`);
      const chave = createPublicKey(publicKey);
      if (chave.asymmetricKeyType !== "ed25519") throw new Error(`chave ${chave.asymmetricKeyType}`);
      if (chavesPorKid.size >= TETO_DA_MEMORIA) chavesPorKid.clear();
      chavesPorKid.set(kid, chave);
      return chave;
    } catch (err) {
      console.warn(`[Webhook:assinatura] chave ${kid} não veio:`, err instanceof Error ? err.message.slice(0, 120) : err);
      return espera(ESPERA_FALHA_DA_BUSCA_MS);
    } finally {
      buscasNoAr.delete(kid);
    }
  })();
  buscasNoAr.set(kid, busca);
  return busca;
}

/** `corpo` são os bytes como chegaram: JSON lido e escrito de novo não bate com a assinatura. */
export async function conferirAssinaturaDoCrm(corpo: Uint8Array, cabecalhos: Headers): Promise<ResultadoDaAssinatura> {
  const texto = cabecalhos.get("x-ghl-signature")?.trim();
  const kid = cabecalhos.get("x-ghl-signature-kid")?.trim() || null;
  if (!texto || texto === "N/A") return { ok: false, motivo: "sem_assinatura", kid };

  const assinatura = Buffer.from(texto, "base64");
  if (assinatura.length !== BYTES_DA_ASSINATURA) return { ok: false, motivo: "nao_confere", kid };

  chaveAtual ??= createPublicKey(CHAVE_ATUAL);
  if (confere(corpo, chaveAtual, assinatura)) return { ok: true, motivo: "ok", kid };

  if (!kid || !FORMATO_DO_KID.test(kid)) return { ok: false, motivo: "nao_confere", kid: null };
  const chave = await chaveDoKid(kid);
  if (!chave) return { ok: false, motivo: "chave_desconhecida", kid };
  return confere(corpo, chave, assinatura) ? { ok: true, motivo: "ok", kid } : { ok: false, motivo: "nao_confere", kid };
}

/** Só para teste: esquece chaves, esperas e o teto de buscas. `atual` faz o papel da chave escrita no código. */
export function esquecerChavesDoCrm(atual = CHAVE_ATUAL): void {
  chaveAtual = createPublicKey(atual);
  chavesPorKid.clear();
  kidEmEspera.clear();
  buscasNoAr.clear();
  janelaDeBuscas = { ate: 0, feitas: 0 };
}
