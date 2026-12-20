/**
 * Reserva de chaves de conta (H144): segura os clientes quando a chave da agência morre.
 *
 * Toda chave de conta é emitida com a chave da agência. Sem ela nada fala com o CRM, em nenhuma
 * conta (36 h em 21/09, 14 h em 19/12/2026). Só que cada chave de conta traz a sua PRÓPRIA
 * renovação, que não passa pela da agência: provado em 19/12 na conta da Spark, com a autorização
 * da agência já perdida. Guardamos uma por conta em uso e recorremos a ela só quando a emissão
 * normal falha por queda.
 */
import { waitUntil } from "@vercel/functions";
import { createAdminClient } from "@/lib/supabase/admin";
import { GHL_API_BASE, GHL_API_VERSION } from "@/lib/utils/constants";
import { LIMITE_DA_LEITURA_MS } from "./crm-fora";
import { insistir, PRAZOS, trocar } from "./token-refresher";

const TABELA = "ghl_reserva_de_conta";
/** A chave devolvida vive até 20 min no cache de quem pediu: precisa durar mais do que isso. */
const MARGEM_MS = 30 * 60_000;
/** A cada dia cada conta ganha uma chave nova: a reserva nunca depende de uma renovação antiga. */
const IDADE_PARA_TROCAR_MS = 20 * 3_600_000;
const AO_MESMO_TEMPO = 5;

interface Reserva {
  location_id: string;
  company_id: string;
  access_token: string;
  refresh_token: string;
  expires_at: string;
}
interface ChaveEmitida {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

const resta = (r: Reserva) => Date.parse(r.expires_at) - Date.now();

async function ler(locationId: string): Promise<Reserva | null> {
  const { data, error } = await createAdminClient()
    .from(TABELA)
    .select("location_id, company_id, access_token, refresh_token, expires_at")
    .eq("location_id", locationId)
    .abortSignal(AbortSignal.timeout(PRAZOS.tentativaMs))
    .maybeSingle();
  if (error) throw new Error(`leitura da reserva falhou: ${error.message}`);
  return data as Reserva | null;
}

async function gravar(companyId: string, locationId: string, c: ChaveEmitida, sinal: AbortSignal): Promise<void> {
  const agora = Date.now();
  const { error } = await createAdminClient()
    .from(TABELA)
    .upsert(
      {
        location_id: locationId,
        company_id: companyId,
        access_token: c.access_token,
        refresh_token: c.refresh_token,
        expires_at: new Date(agora + (c.expires_in ?? 86_399) * 1000).toISOString(),
        updated_at: new Date(agora).toISOString(),
      },
      { onConflict: "location_id" },
    )
    .abortSignal(sinal);
  if (error) throw new Error(`gravação da reserva falhou: ${error.message}`);
}

/**
 * Renova a chave da conta com a renovação dela própria. O par novo só existe aqui, então insiste em
 * gravar, mas por trás: a chave recém-emitida já serve para quem está esperando.
 */
async function renovar(r: Reserva): Promise<string> {
  const guardar = (nova: ChaveEmitida) =>
    insistir((sinal) => gravar(r.company_id, r.location_id, nova, sinal), PRAZOS.depoisMs).catch((e) =>
      console.warn(`[GHL] reserva renovada mas não gravada (location=${r.location_id}): ${e?.message}`),
    );
  const nova = await trocar(r.refresh_token, true, guardar, "Location");
  waitUntil(guardar(nova));
  return nova.access_token;
}

/** A chave guardada para a conta, renovada se estiver no fim. `null` = não há reserva que sirva. */
export async function chaveDaReserva(companyId: string, locationId: string): Promise<string | null> {
  const r = await ler(locationId);
  if (!r || r.company_id !== companyId) return null;
  if (resta(r) > MARGEM_MS) return r.access_token;
  try {
    return await renovar(r);
  } catch (e) {
    // Outra instância pode ter renovado na frente: a renovação é de uso único.
    const agora = await ler(locationId);
    if (agora && resta(agora) > 60_000) return agora.access_token;
    throw e;
  }
}

/** Contas com IA de lead ativa ou com alguém usando o SparkBot. */
async function contasEmUso(): Promise<string[]> {
  const sb = createAdminClient();
  const limite = () => AbortSignal.timeout(PRAZOS.tentativaMs);
  const [agentes, reps] = await Promise.all([
    sb.from("agents").select("location_id").eq("status", "active").abortSignal(limite()),
    sb.from("rep_identities").select("active_location_id").not("active_location_id", "is", null).abortSignal(limite()),
  ]);
  if (agentes.error || reps.error) throw new Error(`lista de contas em uso falhou: ${(agentes.error ?? reps.error)!.message}`);
  const ids = [
    ...(agentes.data as { location_id: string }[]).map((a) => a.location_id),
    ...(reps.data as { active_location_id: string }[]).map((r) => r.active_location_id),
  ];
  return [...new Set(ids.filter(Boolean))];
}

/**
 * Guarda uma chave nova para cada conta em uso sem reserva recente. Roda na renovação agendada,
 * depois da chave da agência salva, e para em `ateMs` (o que faltar fica para a próxima).
 */
export async function encherReserva(
  companyId: string,
  chaveDaAgencia: string,
  ateMs: number,
): Promise<{ contas: number; gravadas: number; falhas: number }> {
  const contas = await contasEmUso();
  const { data, error } = await createAdminClient()
    .from(TABELA)
    .select("location_id")
    .gt("updated_at", new Date(Date.now() - IDADE_PARA_TROCAR_MS).toISOString())
    .abortSignal(AbortSignal.timeout(PRAZOS.tentativaMs));
  if (error) throw new Error(`leitura da reserva falhou: ${error.message}`);
  const recentes = new Set((data as { location_id: string }[]).map((r) => r.location_id));
  const fila = contas.filter((c) => !recentes.has(c));
  const placar = { contas: contas.length, gravadas: 0, falhas: 0 };

  await Promise.all(
    Array.from({ length: AO_MESMO_TEMPO }, async () => {
      for (let conta = fila.shift(); conta && Date.now() < ateMs; conta = fila.shift()) {
        try {
          const res = await fetch(`${GHL_API_BASE}/oauth/locationToken`, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/x-www-form-urlencoded",
              Version: GHL_API_VERSION,
              Authorization: `Bearer ${chaveDaAgencia}`,
            },
            body: new URLSearchParams({ companyId, locationId: conta }),
            signal: AbortSignal.timeout(LIMITE_DA_LEITURA_MS),
          });
          if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
          const c = (await res.json()) as ChaveEmitida;
          if (!c.access_token || !c.refresh_token) throw new Error("chave de conta sem renovação própria");
          await gravar(companyId, conta, c, AbortSignal.timeout(PRAZOS.tentativaMs));
          placar.gravadas++;
        } catch (e) {
          // Conta pausada ou sem o app: não tem como ter reserva. O placar vai para o registro do cron.
          placar.falhas++;
          console.warn(`[GHL] reserva da conta ${conta} não gravada: ${e instanceof Error ? e.message : e}`);
        }
      }
    }),
  );
  return placar;
}
