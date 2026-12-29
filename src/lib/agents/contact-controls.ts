/**
 * Helpers dos controles do agente injetados na UI do GHL (GU-1, Pedro 2026-06-04).
 * Compartilhado entre /api/agents/contact-status, /contact-pause, /message-feedback.
 *
 * Plano: _planning/ghl-ui-agent-controls/PLANO.md
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GHLClient } from "@/lib/ghl/client";
import {
  classifyLastOutbound,
  extractAiSentTexts,
  extractAiSentIds,
  saidaQueDecide,
  contatoDaEquipe,
  dialogoDaEquipe,
  DIALOGO_NO_TURNO_DO_LEAD,
  HUMANO_VELHO_MS,
} from "@/lib/queue/human-takeover";
import { checkContactMatchesTargeting, normalizeTargeting } from "@/lib/queue/targeting";
import { esperaDepoisDaEquipeMin, type HandoffPolicy, type TargetingRules } from "@/types/agent";

export const LEAD_FACING_TYPES = ["sales_agent", "recruitment_agent", "custom_agent"] as const;

export interface ResolvedAgent {
  id: string;
  name: string;
  type: string;
}

/**
 * Resolve o agente lead-facing relevante pro contato:
 *   1. O que JÁ engaja o contato (tem conversation_state) — é quem responde.
 *   2. Senão, o único agente lead-facing ativo da location.
 *   3. Se há vários e nenhum engajou ainda, pega o primeiro (MVP).
 * Retorna null se a location não tem agente lead-facing ativo (→ não mostra controles).
 */
export async function resolveAgentForContact(
  supabase: SupabaseClient,
  locationId: string,
  contactId: string,
): Promise<ResolvedAgent | null> {
  // 1. Agente que já tem conversa com esse contato
  const { data: states } = await supabase
    .from("conversation_state")
    .select("agent_id")
    .eq("location_id", locationId)
    .eq("contact_id", contactId)
    .limit(1);
  const engagingAgentId = states?.[0]?.agent_id as string | undefined;
  if (engagingAgentId) {
    const { data: a } = await supabase
      .from("agents")
      .select("id, name, type, status")
      .eq("id", engagingAgentId)
      .maybeSingle();
    if (a && a.status === "active" && (LEAD_FACING_TYPES as readonly string[]).includes(a.type)) {
      return { id: a.id, name: a.name || "", type: a.type };
    }
  }

  // 2/3. Agentes lead-facing ativos da location
  const { data: agents } = await supabase
    .from("agents")
    .select("id, name, type")
    .eq("location_id", locationId)
    .eq("status", "active")
    .in("type", LEAD_FACING_TYPES as unknown as string[]);

  if (agents && agents.length > 0) {
    const a = agents[0];
    return { id: a.id, name: a.name || "", type: a.type };
  }
  return null;
}

/** Confere se um agentId pertence à location (defesa: não confiar no client). */
export async function agentBelongsToLocation(
  supabase: SupabaseClient,
  agentId: string,
  locationId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("agents")
    .select("id")
    .eq("id", agentId)
    .eq("location_id", locationId)
    .maybeSingle();
  return !!data;
}

/** Estado de pausa do agente pro contato (lê conversation_state.ai_paused_at). */
export async function getContactPauseState(
  supabase: SupabaseClient,
  agentId: string,
  contactId: string,
): Promise<{ paused: boolean; reason: string | null }> {
  const { data } = await supabase
    .from("conversation_state")
    .select("ai_paused_at, ai_paused_reason")
    .eq("agent_id", agentId)
    .eq("contact_id", contactId)
    .maybeSingle();
  return { paused: !!data?.ai_paused_at, reason: (data?.ai_paused_reason as string | null) ?? null };
}

export type DrivingReason =
  | "active"
  | "paused_manual"
  | "human_handling"
  | "not_targeted"
  | "max_messages"
  | "paused_auto";

export interface DrivingState {
  driving: boolean; // true = IA conduz a conversa (pill LIGADO)
  reason: DrivingReason;
}

function classifyPauseReason(reason: string | null): DrivingReason {
  const r = (reason || "").toLowerCase();
  if (r.startsWith("manual")) return "paused_manual";
  if (r.includes("human_message") || r.includes("auto_pause:human")) return "human_handling";
  if (r.includes("max_messages")) return "max_messages";
  return "paused_auto";
}

/**
 * Estado REAL de "quem dirige a conversa" (GU-6, Pedro 2026-06-04).
 * OFF se: ai_paused_at (manual/auto), OU humano respondeu por ÚLTIMO (anti-eco
 * live, mais recente que ai_resumed_at), OU targeting exclui o contato.
 * ON caso contrário. Fail-open: erro no GHL não trava o pill.
 */
export async function computeContactDrivingState(args: {
  supabase: SupabaseClient;
  ghlClient: GHLClient;
  agentId: string;
  contactId: string;
  locationId: string;
  companyId: string;
}): Promise<DrivingState> {
  const { supabase, ghlClient, agentId, contactId, locationId, companyId } = args;

  // 1. Pausa (manual ou auto) — fonte da verdade persistida.
  const { data: cs } = await supabase
    .from("conversation_state")
    .select("ai_paused_at, ai_paused_reason, ai_resumed_at, conversation_id")
    .eq("agent_id", agentId)
    .eq("contact_id", contactId)
    .maybeSingle();
  const convState = cs as
    | { ai_paused_at: string | null; ai_paused_reason: string | null; ai_resumed_at: string | null; conversation_id: string | null }
    | null;
  if (convState?.ai_paused_at) {
    return { driving: false, reason: classifyPauseReason(convState.ai_paused_reason) };
  }

  // 2. Config (auto_pause + targeting).
  const { data: cfg } = await supabase
    .from("agent_configs")
    .select("auto_pause_on_human_message, skip_if_team_contacted, targeting_rules, handoff_policy")
    .eq("agent_id", agentId)
    .maybeSingle();
  const autoPause = (cfg as { auto_pause_on_human_message?: boolean } | null)?.auto_pause_on_human_message === true;
  // H105: modo "equipe falou, a IA não entra" — o pill conclui igual ao runtime.
  const estrito = (cfg as { skip_if_team_contacted?: boolean | null } | null)?.skip_if_team_contacted === true;
  const targetingRules = (cfg as { targeting_rules?: TargetingRules } | null)?.targeting_rules ?? null;
  // H154: até quando a mensagem da equipe segura a IA, igual ao runtime: 72 h (MC-7), ou a espera do
  // agente quando a pausa passa sozinha. O modo estrito não tem prazo.
  const esperaMin = esperaDepoisDaEquipeMin((cfg as { handoff_policy?: HandoffPolicy | null } | null) ?? {});
  const seguraAteMs = estrito ? Infinity : Math.min(HUMANO_VELHO_MS, (esperaMin ?? Infinity) * 60_000);

  // 3. Humano assumiu? (última outbound do GHL não é da IA, mais recente que o
  //    "ligar manual"). Só quando a conta quer auto-pause-on-human. Fail-open.
  if (autoPause || estrito) {
    try {
      const human = await lastOutboundIsHuman({
        supabase,
        ghlClient,
        contactId,
        locationId,
        conversationId: convState?.conversation_id || null,
        estrito,
      });
      if (human?.isHuman) {
        const resumedAt = convState?.ai_resumed_at ? new Date(convState.ai_resumed_at).getTime() : 0;
        const outboundAt = human.at ? new Date(human.at).getTime() : 0;
        const passou = !!human.at && Date.now() - outboundAt > seguraAteMs;
        if ((!resumedAt || outboundAt > resumedAt) && !passou) {
          return { driving: false, reason: "human_handling" };
        }
      }
    } catch {
      /* fail-open */
    }
  }

  // 4. Targeting exclui? (checkContactMatchesTargeting é fail-open por dentro)
  // Fix review 2026-06-18: usa normalizeTargeting (cobre array legado E set v2) em
  // vez de `.length` — um targeting v2 ({version,groups}) não tem .length, então o
  // pill IGNORAVA a exclusão e reportava "IA dirigindo" pra contato que o v2 exclui.
  if (normalizeTargeting(targetingRules)) {
    const match = await checkContactMatchesTargeting(contactId, targetingRules, companyId, locationId);
    if (!match.ok) return { driving: false, reason: "not_targeted" };
  }

  return { driving: true, reason: "active" };
}

/**
 * Última msg OUTBOUND do GHL é de humano (não da IA)? + quando.
 * Delega pra `classifyLastOutbound` (mesma ladder F52 do runtime que pausa a IA),
 * pra o pill concluir EXATAMENTE o que o queue-processor concluiria — sem cópia
 * divergente. Busca `userId`/`source` do outbound (não só body/direction/data):
 * são discriminadores da ladder (welcome/campanha do GHL e envio manual de user
 * só são distinguíveis com eles). Anti-eco/mídia já vêm dentro da função.
 */
async function lastOutboundIsHuman(args: {
  supabase: SupabaseClient;
  ghlClient: GHLClient;
  contactId: string;
  locationId: string;
  conversationId: string | null;
  /** H105: `skip_if_team_contacted` — qualquer contato da equipe no histórico conta. */
  estrito?: boolean;
}): Promise<{ isHuman: boolean; at: string | null } | null> {
  const { supabase, ghlClient, contactId, locationId } = args;
  let convId = args.conversationId;
  if (!convId) {
    const search = await ghlClient
      .get<{ conversations?: Array<{ id: string }> }>("/conversations/search", { locationId, contactId })
      .catch(() => null);
    convId = search?.conversations?.[0]?.id || null;
  }
  if (!convId) return null;
  const resp = await ghlClient
    .get<{ messages?: { messages?: Array<{ id?: string; direction: string; body?: string; dateAdded: string; userId?: string; source?: string; messageType?: string }> } }>(
      `/conversations/${convId}/messages`,
      // H154: a mesma distância que o runtime alcança (o modo estrito segue com a página de 20).
      args.estrito ? { locationId } : { locationId, limit: "100" },
    )
    .catch(() => null);
  const msgs = resp?.messages?.messages || [];
  // Fix prod 2026-07-28: atividade do CRM/ligação não é outbound de conversa.
  // H105: e a automação não esconde a equipe (mesma `saidaQueDecide` do runtime).
  const lastOutbound = saidaQueDecide(msgs);
  if (!lastOutbound && !args.estrito) return null;
  // Anti-eco precisa dos textos que a IA enviou — busca SEMPRE (mesmo sem body,
  // mídia/áudio), igual ao runtime: a ladder decide via aiTexts, não o !body cru.
  const { data: aiSends } = await supabase
    .from("execution_log")
    .select("action_payload")
    .eq("location_id", locationId)
    .eq("contact_id", contactId)
    // Ultra-review 2026-08-03: paridade com o runtime — os send-paths de
    // erro/gate também são envios NOSSOS (o F52 pausava lendo o próprio
    // "posso sugerir outro?" como humano).
    .in("action_type", ["send_message", "send_error_message", "book_blocked_no_contact"])
    .eq("success", true)
    .order("created_at", { ascending: false })
    .limit(30);
  const aiTexts = extractAiSentTexts(aiSends || []);
  const sentIds = extractAiSentIds(aiSends || []);
  if (args.estrito) {
    const equipe = contatoDaEquipe(msgs, { textos: aiTexts, ids: sentIds });
    if (equipe) return { isHuman: true, at: equipe.dateAdded };
  }
  if (!lastOutbound) return null;
  const { isHuman } = classifyLastOutbound({
    lastOutbound,
    aiTexts,
    // H56: paridade com o runtime — id do nosso envio nunca é "humano".
    sentIds,
    // H132/H154: paridade com o runtime (equipe conversando onde a IA nunca falou).
    dialogoDaEquipe:
      aiTexts.length === 0 && dialogoDaEquipe(msgs, { textos: aiTexts, ids: sentIds }, Date.now(), DIALOGO_NO_TURNO_DO_LEAD),
  });
  return { isHuman, at: lastOutbound.dateAdded };
}
