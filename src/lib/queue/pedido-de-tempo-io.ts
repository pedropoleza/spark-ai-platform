/**
 * O lado com I/O do pedido de tempo (H155): lê o que o lead escreveu, decide o toque que
 * venceu e registra. A leitura do texto e a conta das datas são puras (pedido-de-tempo.ts).
 * H159: também decide a volta única da conversa que se encerrou porque o lead adiou.
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import { ajustarParaJanela } from "@/lib/queue/janela-de-envio";
import {
  destinoDoToque,
  ESPERA_MAXIMA_MS,
  recusouJuntoDoPedido,
  TOQUE_DA_VOLTA,
  ultimoPedidoDeTempo,
  voltaUnica,
  type FalaDoLead,
  type PedidoDeTempo,
  type VoltaUnica,
} from "@/lib/queue/pedido-de-tempo";

/** O que chega de `scheduled_followups`. */
export interface ToqueAgendado {
  id: string;
  agent_id: string;
  contact_id: string;
  location_id: string;
  attempt_number: number;
  created_at: string;
}

export interface EsperaDoLead {
  /** O toque não sai agora: já foi pulado ou remarcado aqui. */
  parou: boolean;
  /** O prazo que o lead pediu já passou: este é o toque da volta, e o texto precisa saber. */
  pedido: PedidoDeTempo | null;
  /** Toques desta sequência que saíram de verdade. Os pulados não contam no texto. */
  jaSairam: number;
}

/** Um lead raramente escreve mais que isto entre o pedido e o toque. */
const FALAS_LIDAS = 60;

/** `LEAD_PEDIU_TEMPO_DISABLED=1` desliga a espera (H155) e a volta única (H159). */
export const pedidoDeTempoLigado = () => process.env.LEAD_PEDIU_TEMPO_DISABLED?.trim() !== "1";

async function falasDoLead(
  supabase: ReturnType<typeof createAdminClient>,
  quem: { location_id: string; contact_id: string },
  agora: Date,
): Promise<FalaDoLead[]> {
  const { data, error } = await supabase
    .from("message_queue")
    .select("message_body, received_at")
    .eq("location_id", quem.location_id)
    .eq("contact_id", quem.contact_id)
    .eq("message_direction", "inbound")
    .gte("received_at", new Date(agora.getTime() - ESPERA_MAXIMA_MS).toISOString())
    .order("received_at", { ascending: false })
    .limit(FALAS_LIDAS);
  if (error) throw new Error(error.message);
  return (data || []).map((m) => ({ texto: String(m.message_body || ""), em: String(m.received_at) }));
}

/**
 * H159: a conversa acabou de ser encerrada como "adiou". Cabe um retorno, e quando? Se a leitura
 * falhar, não há volta: é como sempre foi, e silêncio é melhor que chamar quem recusou.
 */
export async function decidirVoltaUnica(
  supabase: ReturnType<typeof createAdminClient>,
  p: { agentId: string; locationId: string; contactId: string; tz: string; janelaDe24h: boolean; agora?: Date },
): Promise<VoltaUnica> {
  const semPedido: VoltaUnica = { para: null, motivo: "sem_pedido" };
  if (!pedidoDeTempoLigado()) return semPedido;
  const agora = p.agora ?? new Date();
  try {
    const falas = await falasDoLead(supabase, { location_id: p.locationId, contact_id: p.contactId }, agora);
    const { data: sairam, error } = await supabase
      .from("scheduled_followups")
      .select("updated_at")
      .eq("agent_id", p.agentId)
      .eq("contact_id", p.contactId)
      .eq("status", "sent")
      .gte("updated_at", new Date(agora.getTime() - ESPERA_MAXIMA_MS).toISOString())
      .order("updated_at", { ascending: false })
      .limit(FALAS_LIDAS);
    if (error) throw new Error(error.message);
    const toques = (sairam || []).map((s) => new Date(String(s.updated_at)));
    return voltaUnica(falas, agora, p.tz, { toques, janelaDe24h: p.janelaDe24h });
  } catch (e) {
    console.warn("[FollowUp] H159: volta única não avaliada, a conversa segue encerrada:", e instanceof Error ? e.message : e);
    return semPedido;
  }
}

/**
 * Fail-open: se a leitura ou a remarcação falhar, o toque segue como sempre foi. Desliga
 * tudo com LEAD_PEDIU_TEMPO_DISABLED=1.
 */
export async function respeitarPedidoDeTempo(
  supabase: ReturnType<typeof createAdminClient>,
  toque: ToqueAgendado,
  opts: { tz: string; conversationId: string; agora?: Date },
): Promise<EsperaDoLead> {
  const segue: EsperaDoLead = { parou: false, pedido: null, jaSairam: 0 };
  if (!pedidoDeTempoLigado()) return segue;
  const agora = opts.agora ?? new Date();
  try {
    const falas = await falasDoLead(supabase, toque, agora);
    const pedido = ultimoPedidoDeTempo(falas, agora, opts.tz);
    if (!pedido) return segue;
    // H159: ele recusou depois de a volta estar marcada. Sem o pedido, o runner cancela a volta.
    if (toque.attempt_number === TOQUE_DA_VOLTA && recusouJuntoDoPedido(falas, pedido)) return segue;

    if (pedido.ate <= agora) {
      const { count } = await supabase
        .from("scheduled_followups")
        .select("id", { count: "exact", head: true })
        .eq("agent_id", toque.agent_id)
        .eq("contact_id", toque.contact_id)
        .eq("status", "sent")
        .gte("created_at", toque.created_at);
      return { parou: false, pedido, jaSairam: count ?? Math.max(0, toque.attempt_number - 1) };
    }

    const { data: proximos } = await supabase
      .from("scheduled_followups")
      .select("scheduled_at")
      .eq("agent_id", toque.agent_id)
      .eq("contact_id", toque.contact_id)
      .in("status", ["pending", "processing"])
      .gt("attempt_number", toque.attempt_number)
      .order("scheduled_at", { ascending: true })
      .limit(1);
    const proximoIso = (proximos as Array<{ scheduled_at: string }> | null)?.[0]?.scheduled_at;
    const destino = destinoDoToque(pedido, agora, proximoIso ? new Date(proximoIso) : null);
    if (destino.acao === "enviar") return segue;

    const para = destino.acao === "adiar" ? ajustarParaJanela(destino.para, opts.tz) : null;
    const { error: erroDoToque } = await supabase
      .from("scheduled_followups")
      .update(para ? { status: "pending", scheduled_at: para.toISOString() } : { status: "cancelled" })
      .eq("id", toque.id)
      // Se o lead respondeu nesse meio tempo, o toque já foi cancelado e não volta.
      .eq("status", "processing");
    if (erroDoToque) throw new Error(erroDoToque.message);

    const { error: erroDoRegistro } = await supabase.from("execution_log").insert({
      agent_id: toque.agent_id,
      conversation_id: opts.conversationId,
      contact_id: toque.contact_id,
      location_id: toque.location_id,
      action_type: "followup_skipped",
      action_payload: {
        attempt_number: toque.attempt_number,
        reason: "lead_pediu_tempo",
        grau: pedido.grau,
        pedido_em: pedido.em.toISOString(),
        ate: pedido.ate.toISOString(),
        remarcado_para: para?.toISOString() ?? null,
        trecho: pedido.trecho,
      },
      success: true,
    });
    if (erroDoRegistro) console.warn("[FollowUp] H155: falha ao registrar a espera:", erroDoRegistro.message);
    return { parou: true, pedido, jaSairam: 0 };
  } catch (e) {
    console.warn("[FollowUp] H155: pedido de tempo não avaliado, o toque segue:", e instanceof Error ? e.message : e);
    return segue;
  }
}
