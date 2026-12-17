/**
 * Fuso do lead gravado no contato do Spark Leads (H140, Alves Cury, 17/12/2026).
 *
 * A confirmação e os lembretes da reunião são do workflow do cliente, e o Spark Leads
 * escreve a hora no fuso gravado NO CONTATO. Sem fuso no contato vale o da conta: a Maria e
 * a Izolismaria (Texas) e a Meire (Utah) combinaram com a IA no horário delas e receberam a
 * confirmação em ET. Quando a equipe marcou à mão um contato com fuso, o mesmo workflow
 * escreveu "04:00 PM no seu fuso horário!", certo.
 *
 * Então, assim que o estado é conhecido, o fuso vai para o contato ANTES de a IA agendar
 * (a confirmação nasce no agendamento). Opt-in: `timezone_config.sync_contact_timezone`.
 * A regra é uma só: o contato fica com o fuso em que a IA fala com o lead, para a
 * confirmação dizer a mesma hora que ele leu na conversa.
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import type { GHLClient } from "@/lib/ghl/client";
import { fusoDoEstadoComCadastro, mesmoRelogioOAnoTodo, type FusoDetectado } from "@/lib/queue/lead-timezone";

const ACAO_DO_LOG = "contact_timezone_synced";

export function gravaFusoNoContato(
  config: { timezone_config?: { sync_contact_timezone?: boolean } | null } | null | undefined,
): boolean {
  return config?.timezone_config?.sync_contact_timezone === true;
}

/** O estado onde o lead mora, nas chaves que os agentes usam. */
export function estadoColetado(dados: Record<string, string> | null | undefined): string {
  if (!dados) return "";
  return dados["state"] || dados["estado_onde_mora"] || dados["estado"] || "";
}

/**
 * Siglas que também são estado do Brasil e cairiam em outro fuso (Alagoas, Mato Grosso, Mato
 * Grosso do Sul). O formulário do Facebook traz PR, ES, SP, MG: é o estado de origem, não o
 * de moradia. Ditas pelo lead na conversa, respondendo onde ele mora, valem.
 */
const SIGLA_AMBIGUA = /^\s*(?:AL|MT|MS)\s*$/i;

/**
 * Fuso do lead pelo estado, para o agente que sincroniza o contato: o que ele disse na
 * conversa vale mais do que o cadastro.
 */
export function fusoPeloEstado(p: {
  dito: string;
  doCadastro: string;
  fusoDoCadastro: string | null | undefined;
}): FusoDetectado | null {
  const dito = fusoDoEstadoComCadastro(p.dito, p.fusoDoCadastro);
  if (dito || SIGLA_AMBIGUA.test(p.doCadastro)) return dito;
  return fusoDoEstadoComCadastro(p.doCadastro, p.fusoDoCadastro);
}

export interface FusoParaGravar {
  tz: string;
  /** Estado ou cidade que revelou o fuso. */
  origem: string;
  /** O que estava no contato (null = vazio). */
  anterior: string | null;
}

/**
 * Que fuso gravar no contato neste turno; null = nada a fazer. Ordem: o estado que o lead
 * acabou de dizer, depois o fuso em que a conversa já corre (estado dito antes ou do
 * cadastro). Lugar citado de passagem ("minha irmã mora no Texas") só vale no turno que
 * agenda, porque aí a IA confirmou a hora nesse fuso.
 */
export function fusoParaGravar(p: {
  estadoDoTurno: string | null | undefined;
  fusoDaConversa: FusoDetectado | null;
  /** `fusoDaConversa` veio de estado (e não de um lugar citado na mensagem)? */
  conversaPorEstado: boolean;
  agendando: boolean;
  fusoDoCadastro: string | null | undefined;
}): FusoParaGravar | null {
  const doTurno = fusoDoEstadoComCadastro(p.estadoDoTurno, p.fusoDoCadastro);
  const alvo = doTurno ?? (p.conversaPorEstado || p.agendando ? p.fusoDaConversa : null);
  if (!alvo) return null;
  const anterior = (p.fusoDoCadastro || "").trim() || null;
  if (anterior && mesmoRelogioOAnoTodo(anterior, alvo.tz)) return null;
  return { tz: alvo.tz, origem: alvo.origem, anterior };
}

/**
 * Grava no Spark Leads. Nunca derruba o turno: a falha vai para o log e o agendamento segue.
 * Se a IA já gravou este mesmo fuso e o contato hoje tem outro, alguém trocou à mão depois:
 * a troca da equipe fica.
 */
export async function gravarFusoDoContato(p: {
  supabase: ReturnType<typeof createAdminClient>;
  ghlClient: Pick<GHLClient, "put">;
  agentId: string;
  locationId: string;
  contactId: string;
  conversationId: string;
  alvo: FusoParaGravar;
}): Promise<"gravado" | "equipe_trocou" | "falhou"> {
  const registro = {
    agent_id: p.agentId,
    location_id: p.locationId,
    contact_id: p.contactId,
    conversation_id: p.conversationId,
    action_type: ACAO_DO_LOG,
  };
  const payload = { de: p.alvo.anterior, para: p.alvo.tz, origem: p.alvo.origem };
  try {
    const { data: antes } = await p.supabase
      .from("execution_log")
      .select("action_payload")
      .eq("location_id", p.locationId)
      .eq("contact_id", p.contactId)
      .eq("action_type", ACAO_DO_LOG)
      .eq("success", true)
      .order("created_at", { ascending: false })
      .limit(1);
    const ultimo = (antes?.[0]?.action_payload as { para?: string } | null)?.para;
    if (p.alvo.anterior && ultimo === p.alvo.tz) return "equipe_trocou";
    await p.ghlClient.put(`/contacts/${p.contactId}`, { timezone: p.alvo.tz });
    await p.supabase.from("execution_log").insert({ ...registro, action_payload: payload, success: true });
    return "gravado";
  } catch (e) {
    const erro = e instanceof Error ? e.message : String(e);
    console.warn("[FusoDoContato] não gravou (segue sem):", erro);
    try {
      await p.supabase
        .from("execution_log")
        .insert({ ...registro, action_payload: payload, success: false, error_message: erro.slice(0, 500) });
    } catch {
      /* o log é o último recurso; o turno segue */
    }
    return "falhou";
  }
}
