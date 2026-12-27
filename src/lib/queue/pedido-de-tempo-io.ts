/**
 * O lado com I/O do pedido de tempo (H155): lê o que o lead escreveu, decide o toque que
 * venceu e registra. A leitura do texto e a conta das datas são puras (pedido-de-tempo.ts).
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import { ajustarParaJanela } from "@/lib/queue/janela-de-envio";
import { destinoDoToque, ESPERA_MAXIMA_MS, ultimoPedidoDeTempo, type PedidoDeTempo } from "@/lib/queue/pedido-de-tempo";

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
  if (process.env.LEAD_PEDIU_TEMPO_DISABLED?.trim() === "1") return segue;
  const agora = opts.agora ?? new Date();
  try {
    const { data, error } = await supabase
      .from("message_queue")
      .select("message_body, received_at")
      .eq("location_id", toque.location_id)
      .eq("contact_id", toque.contact_id)
      .eq("message_direction", "inbound")
      .gte("received_at", new Date(agora.getTime() - ESPERA_MAXIMA_MS).toISOString())
      .order("received_at", { ascending: false })
      .limit(FALAS_LIDAS);
    if (error) throw new Error(error.message);
    const falas = (data || []).map((m) => ({ texto: String(m.message_body || ""), em: String(m.received_at) }));
    const pedido = ultimoPedidoDeTempo(falas, agora, opts.tz);
    if (!pedido) return segue;

    if (pedido.ate <= agora) {
      const { count } = await supabase
        .from("scheduled_followups")
        .select("id", { count: "exact", head: true })
        .eq("agent_id", toque.agent_id)
        .eq("contact_id", toque.contact_id)
        .eq("status", "sent")
        .gte("created_at", toque.created_at);
      return { parou: false, pedido, jaSairam: count ?? toque.attempt_number - 1 };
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
