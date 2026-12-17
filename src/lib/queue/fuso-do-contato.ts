/**
 * Fuso do lead gravado no contato do Spark Leads (H140, Alves Cury, 17/12/2026).
 *
 * A confirmação e os lembretes da reunião são do workflow do cliente, e o Spark Leads
 * escreve a hora no fuso gravado NO CONTATO. Sem fuso no contato vale o da conta: a Maria e
 * a Izolismaria (Texas) e a Meire (Utah) combinaram com a IA no horário delas e receberam a
 * confirmação em ET. Quando a equipe marcou à mão um contato com fuso, o mesmo workflow
 * escreveu "04:00 PM no seu fuso horário!", certo.
 *
 * Então, assim que o lead diz o estado, o fuso vai para o contato ANTES de a IA agendar
 * (a confirmação nasce no agendamento). Opt-in: `timezone_config.sync_contact_timezone`.
 * A regra é uma só: o contato fica com o fuso em que a IA fala com o lead, para a
 * confirmação dizer a mesma hora que ele leu na conversa.
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import type { GHLClient } from "@/lib/ghl/client";
import { withDeadline } from "@/lib/utils/deadline";
import {
  desempatarDoisFusos,
  fusoDoEstado,
  fusoNaFalaDoLead,
  lugarNaFalaDoLead,
  mesmoRelogioOAnoTodo,
  type FusoDetectado,
} from "@/lib/queue/lead-timezone";

const ACAO_DO_LOG = "contact_timezone_synced";

/**
 * A gravação fica entre a resposta pronta e o envio. Presa no Spark Leads ela levaria 60 s
 * (3 tentativas de 20 s), o turno inteiro: passou disto, a resposta sai sem ela.
 */
const LIMITE_DA_GRAVACAO_MS = 5_000;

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

/** O que se sabe de onde o lead mora quando o turno começa. */
export interface LugarDoLead {
  /** Estado que ele já disse na conversa. */
  dito: string;
  /** Estado do cadastro (formulário, equipe). */
  doCadastro: string;
  /** Fuso gravado no contato (navegador do lead, equipe ou nós). */
  fusoDoContato: string | null | undefined;
}

/**
 * Siglas que também são estado do Brasil e cairiam em outro fuso (Alagoas, Mato Grosso, Mato
 * Grosso do Sul). O formulário do Facebook traz PR, ES, SP, MG: é o estado de origem, não o
 * de moradia. Ditas pelo lead na conversa, respondendo onde ele mora, valem.
 */
const SIGLA_AMBIGUA = /^\s*(?:AL|MT|MS)\s*$/i;

function fusoDoCadastro(l: LugarDoLead): FusoDetectado | null {
  return SIGLA_AMBIGUA.test(l.doCadastro) ? null : fusoDoEstado(l.doCadastro);
}

/**
 * Estado de dois fusos: o do contato desempata, desde que seja informação nova. Igual ao fuso
 * de um estado que já conhecíamos, ele veio desse estado (quase sempre gravado por nós) e nada
 * diz sobre o novo: quem falou Texas e se corrigiu para Flórida ficaria em CT, porque um canto
 * da Flórida é CT.
 */
function desempatar(det: FusoDetectado | null, l: LugarDoLead): FusoDetectado | null {
  const eco = [fusoDoEstado(l.dito), fusoDoCadastro(l)].some(
    (f) => !!f && !!l.fusoDoContato && mesmoRelogioOAnoTodo(f.tz, l.fusoDoContato),
  );
  return eco ? det : desempatarDoisFusos(det, l.fusoDoContato);
}

export interface FusoDaConversa {
  fuso: FusoDetectado | null;
  /** Veio do estado que o lead disse (e não do cadastro nem de um lugar citado agora)? */
  dito: boolean;
}

/**
 * Em que fuso a IA fala com o lead neste turno: o estado que ele já disse; sem ele, o lugar
 * citado na mensagem de agora (quase sempre a resposta ao "em qual estado você mora?"), o
 * estado do cadastro e, por último, um rótulo de hora ("5 PM PT").
 */
export function fusoDaConversa(l: LugarDoLead, mensagem: string): FusoDaConversa {
  const dito = desempatar(fusoDoEstado(l.dito), l);
  if (dito) return { fuso: dito, dito: true };
  const fuso = desempatar(lugarNaFalaDoLead(mensagem) ?? fusoDoCadastro(l), l) ?? fusoNaFalaDoLead(mensagem);
  return { fuso, dito: false };
}

export interface FusoParaGravar {
  tz: string;
  /** Estado ou cidade que revelou o fuso. */
  origem: string;
  /** O que estava no contato (null = vazio). */
  anterior: string | null;
}

/**
 * Que fuso gravar no contato neste turno; null = nada a fazer. Vale o estado que o lead
 * acabou de dizer, depois o que ele disse antes. O que ninguém confirmou (estado do cadastro,
 * "minha irmã mora no Texas") só vale no turno que agenda, porque aí a IA combinou a hora
 * nesse fuso.
 */
export function fusoParaGravar(p: {
  lugar: LugarDoLead;
  /** Estado que o lead disse neste turno, extraído pela IA. */
  estadoDoTurno: string | null | undefined;
  conversa: FusoDaConversa;
  agendando: boolean;
}): FusoParaGravar | null {
  const doTurno = desempatar(fusoDoEstado(p.estadoDoTurno), p.lugar);
  const alvo = doTurno ?? (p.conversa.dito || p.agendando ? p.conversa.fuso : null);
  if (!alvo) return null;
  const anterior = (p.lugar.fusoDoContato || "").trim() || null;
  if (anterior && mesmoRelogioOAnoTodo(anterior, alvo.tz)) return null;
  return { tz: alvo.tz, origem: alvo.origem, anterior };
}

/**
 * Grava no Spark Leads. Nunca derruba nem prende o turno: a falha vai para o log e o
 * agendamento segue. Se a IA já gravou este mesmo fuso e o contato hoje tem outro, alguém
 * trocou à mão depois: a troca da equipe fica.
 */
export async function gravarFusoDoContato(p: {
  supabase: ReturnType<typeof createAdminClient>;
  ghlClient: Pick<GHLClient, "put">;
  agentId: string;
  locationId: string;
  contactId: string;
  conversationId: string;
  alvo: FusoParaGravar;
  limiteMs?: number;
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
    await withDeadline(
      p.ghlClient.put(`/contacts/${p.contactId}`, { timezone: p.alvo.tz }),
      p.limiteMs ?? LIMITE_DA_GRAVACAO_MS,
      "fuso do contato",
    );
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
