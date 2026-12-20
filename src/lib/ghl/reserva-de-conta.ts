/**
 * Reserva de chaves de conta (H144): segura os clientes quando a chave da agência morre.
 *
 * Toda chave de conta é emitida com a chave da agência. Sem ela nada fala com o CRM, em nenhuma
 * conta (36 h em 21/09, 14 h em 19/12/2026). Só que cada chave de conta traz a sua PRÓPRIA
 * renovação, que não passa pela da agência: provado em 19/12 na conta da Spark, com a autorização
 * da agência já perdida.
 *
 * Quem cuida da reserva é a rotina agendada. Enquanto a chave da agência emite, guarda uma nova por
 * conta; quando ela morre, renova cada uma por conta própria. Quem atende só LÊ: trocar chave com
 * cliente esperando prendia o turno, e uma chave morta era tentada de novo a cada pedido.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { GHL_API_BASE, GHL_API_VERSION } from "@/lib/utils/constants";
import { ehCrmForaDoAr, LIMITE_DA_LEITURA_MS } from "./crm-fora";
import { insistir, PRAZOS, trocar } from "./token-refresher";

const TABELA = "ghl_reserva_de_conta";
/** Com cliente esperando, o banco tem este tempo para devolver a chave guardada. */
const LEITURA_MS = 3_000;
/** A chave devolvida fica até 20 min na memória de quem pediu: precisa durar mais do que isso. */
const MARGEM_MS = 25 * 60_000;
/** A chave vale 24 h e a rotina passa a cada 6 h, no máximo: se uma passagem falhar, sobram três. */
const RENOVAR_COM_MS = 19 * 3_600_000;
/** O CRM aceita 100 pedidos a cada 10 s por agência, e o atendimento usa os mesmos. Aqui vão 50. */
export const RITMO = { aoMesmoTempo: 5, cicloMs: 1_000 };

interface Guardada {
  location_id: string;
  refresh_token: string;
  expires_at: string;
}
interface ChaveEmitida {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}
export interface PlacarDaReserva {
  contas: number;
  /** Ganharam chave agora. As que já tinham uma recente não entram em nenhuma das três. */
  novas: number;
  /** O CRM recusa a conta (pausada, apagada, sem o app), ou ela nunca teve chave guardada. */
  semAcesso: number;
  falhas: number;
}

const limite = () => AbortSignal.timeout(PRAZOS.tentativaMs);
const resta = (r?: { expires_at: string }) => (r ? Date.parse(r.expires_at) - Date.now() : 0);

/** A chave guardada para a conta, se ainda servir. Só lê. */
export async function chaveDaReserva(companyId: string, locationId: string): Promise<string | null> {
  const { data, error } = await createAdminClient()
    .from(TABELA)
    .select("access_token, expires_at")
    .eq("location_id", locationId)
    .eq("company_id", companyId)
    .abortSignal(AbortSignal.timeout(LEITURA_MS))
    .maybeSingle();
  if (error) throw new Error(`leitura da reserva falhou: ${error.message}`);
  return data && resta(data) > MARGEM_MS ? data.access_token : null;
}

async function gravar(companyId: string, locationId: string, c: ChaveEmitida, sinal: AbortSignal): Promise<void> {
  if (!c.access_token || !c.refresh_token) throw new Error("chave de conta sem renovação própria");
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

/** Uma chave nova para a conta, com a chave da agência. Não gasta a anterior. */
async function emitir(companyId: string, locationId: string, chaveDaAgencia: string): Promise<ChaveEmitida> {
  const res = await fetch(`${GHL_API_BASE}/oauth/locationToken`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Version: GHL_API_VERSION,
      Authorization: `Bearer ${chaveDaAgencia}`,
    },
    body: new URLSearchParams({ companyId, locationId }),
    signal: AbortSignal.timeout(LIMITE_DA_LEITURA_MS),
  });
  if (res.ok) return (await res.json()) as ChaveEmitida;
  const erro = new Error(`Falha ao gerar location token: ${res.status} - ${(await res.text()).slice(0, 120)}`);
  throw Object.assign(erro, { status: res.status });
}

/**
 * A conta renova a própria chave. A renovação é de uso único e o par novo só existe aqui até ser
 * gravado: ensaia a gravação antes de gastar a antiga, e insiste nela depois (a lição do H143).
 */
async function renovarPelaPropria(companyId: string, r: Guardada): Promise<void> {
  const { data, error } = await createAdminClient()
    .from(TABELA)
    .update({ company_id: companyId })
    .eq("location_id", r.location_id)
    .select("location_id")
    .abortSignal(limite());
  if (error || !data?.length) throw new Error(`o banco não está gravando: ${error?.message ?? "a linha sumiu"}`);
  const guardar = (c: ChaveEmitida) =>
    insistir((sinal) => gravar(companyId, r.location_id, c, sinal), PRAZOS.depoisMs);
  await guardar(await trocar(r.refresh_token, true, guardar, "Location"));
}

/**
 * Deixa cada conta da agência com uma chave guardada que dure. `chaveDaAgencia` nula = ela já não
 * emite. Não começa conta nova depois de `ateMs`: o que faltar fica para a próxima passagem.
 */
export async function cuidarDaReserva(
  companyId: string,
  chaveDaAgencia: string | null,
  ateMs: number,
): Promise<PlacarDaReserva> {
  const sb = createAdminClient();
  const [todas, guardadas] = await Promise.all([
    sb.from("locations").select("location_id").eq("company_id", companyId).abortSignal(limite()),
    sb.from(TABELA).select("location_id, refresh_token, expires_at").eq("company_id", companyId).abortSignal(limite()),
  ]);
  const erro = todas.error ?? guardadas.error;
  if (erro) throw new Error(`leitura da reserva falhou: ${erro.message}`);
  const reserva = new Map((guardadas.data as Guardada[]).map((r) => [r.location_id, r]));
  const contas = (todas.data as { location_id: string }[]).map((l) => l.location_id);
  const fila = contas.filter((c) => resta(reserva.get(c)) <= RENOVAR_COM_MS);
  const placar: PlacarDaReserva = { contas: contas.length, novas: 0, semAcesso: 0, falhas: 0 };

  let agencia = chaveDaAgencia;
  const umaConta = async (conta: string): Promise<"novas" | "semAcesso" | "falhas"> => {
    try {
      if (agencia) {
        try {
          await gravar(companyId, conta, await emitir(companyId, conta, agencia), limite());
          return "novas";
        } catch (e) {
          const status = (e as { status?: number }).status ?? 0;
          if (status !== 401 || !ehCrmForaDoAr(e)) {
            if (status >= 400 && status < 500 && status !== 429) return "semAcesso";
            throw e;
          }
          agencia = null; // dentro da validade, mas recusada: daqui em diante cada conta se renova
        }
      }
      const r = reserva.get(conta);
      if (!r) return "semAcesso";
      await renovarPelaPropria(companyId, r);
      return "novas";
    } catch (e) {
      console.warn(`[GHL] reserva da conta ${conta} não renovada: ${e instanceof Error ? e.message : e}`);
      return "falhas";
    }
  };

  await Promise.all(
    Array.from({ length: RITMO.aoMesmoTempo }, async () => {
      for (let conta = fila.shift(); conta && Date.now() < ateMs; conta = fila.shift()) {
        const ciclo = new Promise((r) => setTimeout(r, RITMO.cicloMs));
        placar[await umaConta(conta)]++;
        await ciclo;
      }
    }),
  );
  return placar;
}
