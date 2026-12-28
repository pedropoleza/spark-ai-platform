import { createAdminClient } from "@/lib/supabase/admin";
import { COM_O_LEAD_ESPERANDO, GHLClient } from "@/lib/ghl/client";
import { ehCrmForaDoAr, LIMITE_DA_LEITURA_MS } from "@/lib/ghl/crm-fora";
import { withDeadline } from "@/lib/utils/deadline";
import { isChatMessageType } from "@/lib/ghl/message-sources";
import { channelToMessageType } from "@/lib/ghl/channel";
import { buildFollowUpPrompt } from "@/lib/ai/sales-prompt-builder";
import { sanitizeOutbound, resolveForbiddenTerms } from "@/lib/ai/outbound-sanitizer";
import { condenseFollowUp } from "@/lib/ai/message-splitter";
import { processWithAI } from "@/lib/ai/openai-client";
import { trackAndCharge } from "@/lib/billing/charge";
import { withRetry } from "@/lib/utils/retry";
// F59 (Fix bug observado em prod 2026-06-04): mesma rede de segurança do
// queue-processor — se o histórico do Spark Leads falhar, o follow-up não pode
// virar uma re-apresentação fria. Reconstrói do nosso DB.
import { reconstructHistoryFromDb } from "@/lib/queue/history-fallback";
import {
  classifyLastOutbound,
  extractAiSentTexts,
  extractAiSentIds,
  saidaQueDecide,
  contatoDaEquipe,
} from "@/lib/queue/human-takeover";
import { reportError } from "@/lib/admin-signals/report-error";
import { regraQueDesliga, descreveRegra, type ContatoParaRegras } from "@/lib/queue/deactivation";
import { checkContactExclusion } from "@/lib/queue/targeting";
import type { DeactivationRule, TargetingRules } from "@/types/agent";
import { isWalletBlocked } from "@/lib/billing/wallet-block";
import { executeReactionRules } from "@/lib/ai/reaction-engine";
import type { FollowUpConfig, AutomationRule } from "@/types/agent";
import { ajustarParaJanela, espacarNaJanela } from "@/lib/queue/janela-de-envio";
import { fusoDoEstado } from "@/lib/queue/lead-timezone";
import { pedidoDeTempoLigado, respeitarPedidoDeTempo } from "@/lib/queue/pedido-de-tempo-io";
import { TOQUE_DA_VOLTA } from "@/lib/queue/pedido-de-tempo";
import { formatoDataDoAgente, paraDataAmericana } from "@/lib/queue/data-americana";
// Caso Alves Cury 2026-08-31: guardas determinísticas do follow-up (pergunta
// repetida + rótulo de dia relativo). Regra em prompt não segurou — ver
// _planning/alves-cury-feedbacks-2026-08/RELATORIO-CHURN-2026-08-31.md.
import { isRepeatedAsk, agentLinesFromHistory, toqueOfereceHorario } from "@/lib/queue/followup-repeat-guard";
import { aplicarGuardaDeDataLead } from "@/lib/queue/lead-day-guard";

/**
 * Nº de follow-ups que a sequência planejou: `ai_auto` usa max_attempts (cap 10,
 * igual ao scheduler); `manual` usa o nº de passos. Serve pra reconhecer o toque
 * TERMINAL (attempt_number === total) e então desqualificar o lead.
 */
function plannedFollowUpCount(cfg: FollowUpConfig | undefined | null): number {
  if (!cfg) return 0;
  if (cfg.mode === "manual") return Array.isArray(cfg.manual_steps) ? cfg.manual_steps.length : 0;
  return Math.min(cfg.max_attempts || 0, 10);
}

/**
 * H124 (Márcia, 24/11/2026): evento só do fim da sequência sem resposta.
 * "disqualified" também dispara quando a IA marca o lead que disse "não quero" ou
 * "para de mandar" (queue-processor, evento = status final do turno). Uma
 * automação de nutrição (mover pra etapa que manda vídeo) nesse evento mandaria
 * conteúdo justo pra quem pediu pra parar. Este evento o turno da IA nunca emite
 * (o conversation_status não tem esse valor): só este runner, no toque terminal.
 */
export const NO_REPLY_AFTER_FOLLOWUPS_EVENT = "no_reply_after_followups";

/** Eventos que o toque terminal sem resposta dispara (exportado para teste). */
export function isFinalNoReplyEvent(event: string | undefined): boolean {
  return event === "disqualified" || event === NO_REPLY_AFTER_FOLLOWUPS_EVENT;
}

/**
 * Depois do ÚLTIMO follow-up sair sem o lead responder, marca a conversa como
 * `disqualified` e dispara as automações de evento "disqualified" (tag / mover
 * no funil) que o admin configurou, mais as de "no_reply_after_followups" (H124),
 * que só existem para este caso.
 *
 * NÃO seta `ai_paused_at` — é reversível de propósito: um inbound tardio do lead
 * volta a ser processado normalmente (o should-respond não bloqueia por status
 * disqualified), a IA responde e o status é reavaliado. Dedup por merge no
 * `triggered_automations` (não sobrescreve o que o fluxo de dados já marcou).
 */
async function disqualifyAfterFinalFollowUp(params: {
  supabase: ReturnType<typeof createAdminClient>;
  agentId: string;
  locationId: string;
  companyId: string;
  contactId: string;
  conversationId: string;
  channel?: string;
  automations: unknown;
  triggeredAutomations: unknown;
}): Promise<void> {
  const {
    supabase, agentId, locationId, companyId, contactId,
    conversationId, channel, automations, triggeredAutomations,
  } = params;

  try {
    await supabase
      .from("conversation_state")
      .update({ status: "disqualified", updated_at: new Date().toISOString() })
      .eq("agent_id", agentId)
      .eq("contact_id", contactId);

    await supabase.from("execution_log").insert({
      agent_id: agentId,
      location_id: locationId,
      contact_id: contactId,
      conversation_id: conversationId,
      action_type: "followup_disqualified",
      action_payload: { reason: "no_reply_after_final_followup" },
      success: true,
    });

    const rules = Array.isArray(automations) ? (automations as AutomationRule[]) : [];
    if (rules.length === 0) return;
    const already = new Set<string>(
      Array.isArray(triggeredAutomations) ? (triggeredAutomations as string[]) : [],
    );
    const eventRules = rules.filter(
      (r) =>
        (!r.trigger || r.trigger.kind === "event") &&
        isFinalNoReplyEvent(r.trigger?.kind === "event" ? r.trigger.event : r.event) &&
        !already.has(r.id),
    );
    if (eventRules.length === 0) return;

    const { executedRuleIds } = await executeReactionRules(eventRules, {
      agentId, locationId, companyId, contactId, conversationId, channel,
    });
    if (executedRuleIds.length > 0) {
      const merged = Array.from(new Set<string>([...already, ...executedRuleIds]));
      await supabase
        .from("conversation_state")
        .update({ triggered_automations: merged })
        .eq("agent_id", agentId)
        .eq("contact_id", contactId);
    }
  } catch (err) {
    // Fail-soft: a desqualificação é consequência, não pode derrubar o envio que
    // já saiu pro lead.
    reportError({
      title: "Desqualificação pós-follow-up falhou",
      feature: "follow-up-scheduler",
      severity: "low",
      error: err,
      metadata: { agentId, contactId },
    });
  }
}

// Piso do 1º toque de follow-up em modo ai_auto (healthcheck 2026-07-23, caso
// five star ricos): a cliente viu follow-up disparar ~10 min depois do lead
// escrever ("somente 5 min depois que a pessoa chamou"). Um toque proativo em
// menos de 1h num canal de CONVERSA é atropelo (mesma lição do fix Marina
// 2026-06-18, que subiu o DEFAULT pra 60 — aqui vira PISO, pega config baixo).
// Só ai_auto: modo manual são passos EXPLÍCITOS do admin, respeitados como estão.
const FIRST_TOUCH_FLOOR_MIN = 60;

/**
 * Envia UM follow-up pro lead — sempre UMA mensagem (follow-up é um toque, não
 * uma conversa). Pra texto gerado pela IA, condensa pro tamanho de follow-up
 * (curto e certeiro); pra custom_message do admin, envia como está (texto
 * explícito dele). Devolve o array com a mensagem enviada (shape do execution_log).
 */
async function sendFollowUpMessage(
  client: GHLClient,
  params: { contactId: string; outboundType: string; subject?: string },
  text: string,
  opts?: { condense?: boolean },
): Promise<{ bubbles: string[]; messageId: string | null }> {
  const msg = opts?.condense ? condenseFollowUp(text) : text.trim();
  // 2026-07-23 (caso Marina): captura o messageId que o GHL devolve → o anti-eco
  // do handoff (F52) casa por ID (determinístico), não só por texto.
  const sent = await client.post<{ messageId?: string }>("/conversations/messages", {
    type: params.outboundType,
    contactId: params.contactId,
    message: msg,
    ...(params.subject ? { subject: params.subject } : {}),
  });
  return { bubbles: [msg], messageId: sent?.messageId ?? null };
}

/**
 * Agenda follow-ups para uma conversa que ficou inativa.
 * Chamado apos cada processamento de mensagem.
 */
export async function scheduleFollowUps(params: {
  agentId: string;
  locationId: string;
  contactId: string;
  conversationId: string;
  followUpConfig: FollowUpConfig;
  /**
   * H133: o lead disse que só fica livre a partir deste instante ("saio às 9 da
   * noite"). A sequência inteira é empurrada para o 1º toque sair 1 h depois
   * disso (e a janela noturna leva para a manhã seguinte).
   */
  naoAntesDe?: Date | null;
  /**
   * H159: a conversa se encerrou porque o lead adiou. Em vez da sequência, um toque
   * só, nesta hora (na janela de envio), com o número `TOQUE_DA_VOLTA`.
   */
  umaVezEm?: Date;
}): Promise<void> {
  const { agentId, locationId, contactId, conversationId, followUpConfig } = params;

  if (!followUpConfig.enabled) return;

  const supabase = createAdminClient();

  try {
    // MC-2 (F47, caso Marcia 2026-07-28): o reset de relógio por turno é o
    // comportamento DESEJADO, mas cancelar+recriar acumulava lixo sem limite
    // (3.726 rows 'cancelled' só na Marcia, 130 num contato). Agora:
    //  (1) 'processing' do par → cancelled: fecha o buraco em que um zumbi de
    //      claim morto sobrevivia ao reset pra sempre (o cancel antigo só
    //      pegava 'pending').
    //  (2) 'pending' do par → DELETE (não UPDATE): fim do churn de rows mortas.
    //      Os 'cancelled' gravados pelo RUNNER (DND/lead respondeu/objetivo
    //      cumprido) continuam como audit — só o reset por turno deixa de gerar lixo.
    // F46/F47 (fix review 2026-06-05): supabase-js NÃO lança — devolve {error}.
    // Se a limpeza falhar e a gente recriar mesmo assim, a sequência ACUMULA
    // (N novos por cima dos N antigos = spam ao lead). Erro → NÃO recria + sinaliza.
    const { error: cancelProcErr } = await supabase
      .from("scheduled_followups")
      .update({ status: "cancelled" })
      .eq("agent_id", agentId)
      .eq("contact_id", contactId)
      .eq("status", "processing");
    const { error: delErr } = cancelProcErr
      ? { error: cancelProcErr }
      : await supabase
          .from("scheduled_followups")
          .delete()
          .eq("agent_id", agentId)
          .eq("contact_id", contactId)
          .eq("status", "pending");
    if (delErr) {
      reportError({
        title: "Follow-up: falha ao limpar sequência anterior (abortado p/ não duplicar)",
        feature: "followup-scheduler",
        severity: "high",
        error: delErr,
        metadata: { agentId, contactId, locationId },
      });
      return;
    }

    // Fix bug observado em prod 2026-08-06 (caso Márcia, (862) 371-8457: "a
    // mensagem foi meia-noite"): o toque proativo era agendado como agora+delay,
    // sem checagem de horário. Agora todo `scheduled_at` é empurrado pra dentro
    // da janela de envio no fuso REAL da conta. Fuso vem de `locations` (mesma
    // fonte do resto do agendamento) e cai em ET se a location sumir.
    const { data: locFuso } = await supabase
      .from("locations")
      .select("timezone")
      .eq("location_id", locationId)
      .maybeSingle();
    const tzConta = (locFuso?.timezone as string) || "America/New_York";
    // H123 (revisão Alves Cury 04/11, SIS-17): a janela de envio vale no relógio
    // do LEAD quando o estado dele é conhecido. A Simone (Califórnia) recebeu um
    // toque às 5 da manhã porque o adiamento noturno usava o fuso da conta (ET).
    let tzJanela = tzConta;
    try {
      const { data: estadoConv } = await supabase
        .from("conversation_state")
        .select("collected_data")
        .eq("agent_id", agentId)
        .eq("contact_id", contactId)
        .maybeSingle();
      const cd = (estadoConv?.collected_data || {}) as Record<string, string>;
      const fuso = fusoDoEstado(cd["state"] || cd["contact.state"] || cd["estado"] || cd["estado_onde_mora"] || "");
      if (fuso?.tz) tzJanela = fuso.tz;
    } catch {
      /* sem o estado, a janela segue no fuso da conta */
    }
    // H133: deslocamento da sequência quando o lead disse a hora em que fica livre.
    let deslocamentoMs = 0;
    const primeiroDelayMin =
      followUpConfig.mode === "manual"
        ? followUpConfig.manual_steps[0]?.delay_minutes ?? null
        : Math.max(followUpConfig.min_delay_minutes || 60, FIRST_TOUCH_FLOOR_MIN);
    if (params.naoAntesDe && primeiroDelayMin !== null) {
      const alvo = params.naoAntesDe.getTime() + 60 * 60_000;
      const primeiro = Date.now() + primeiroDelayMin * 60_000;
      if (primeiro < alvo) deslocamentoMs = alvo - primeiro;
    }
    // H148: a sequência inteira vai para a janela de uma vez, sem dois toques colados às 8h.
    const agora = Date.now();
    const naJanela = (delaysMin: number[]) =>
      espacarNaJanela(delaysMin.map((m) => new Date(agora + m * 60_000 + deslocamentoMs)), tzJanela).map((d) => d.toISOString());

    // Monta a sequência nova e insere em LOTE (era N inserts separados).
    const rows: Array<Record<string, unknown>> = [];
    if (params.umaVezEm) {
      rows.push({
        agent_id: agentId,
        location_id: locationId,
        contact_id: contactId,
        conversation_id: conversationId,
        attempt_number: TOQUE_DA_VOLTA,
        scheduled_at: espacarNaJanela([params.umaVezEm], tzJanela)[0].toISOString(),
        custom_message: null,
        status: "pending",
      });
    } else if (followUpConfig.mode === "manual") {
      const quando = naJanela(followUpConfig.manual_steps.map((step) => step.delay_minutes));
      for (let i = 0; i < followUpConfig.manual_steps.length; i++) {
        const step = followUpConfig.manual_steps[i];
        rows.push({
          agent_id: agentId,
          location_id: locationId,
          contact_id: contactId,
          conversation_id: conversationId,
          attempt_number: i + 1,
          scheduled_at: quando[i],
          custom_message: step.custom_message || null,
          status: "pending",
        });
      }
    } else {
      // Modo ai_auto: distribui pela intensidade entre min/max.
      const maxAttempts = Math.min(followUpConfig.max_attempts, 10);
      const intensity = followUpConfig.intensity;
      // Fix Marina 2026-06-18: default 10min era atropelo garantido num canal de
      // conversa (follow-up disparava 10min depois da nossa própria resposta).
      // Sobe pra 60min. O gate de decisão no runner é a proteção real; isto só
      // evita o toque cedo demais quando o agente não setou delay próprio.
      // Piso de 1h no 1º toque (healthcheck 2026-07-23): mesmo com config baixo
      // (ex: min_delay_minutes=10, causa do "5 min depois" reportado), o primeiro
      // follow-up nunca sai antes de 1h. attempt 1 usa exatamente minDelay
      // (t=0 na curva), então floor aqui já resolve o toque cedo demais.
      const minDelay = Math.max(followUpConfig.min_delay_minutes || 60, FIRST_TOUCH_FLOOR_MIN);
      const maxDelay = followUpConfig.max_delay_minutes || 10080; // 7 dias
      const quando = naJanela(
        Array.from({ length: maxAttempts }, (_, i) => calculateCumulativeDelay(i + 1, intensity, maxAttempts, minDelay, maxDelay)),
      );
      for (let i = 0; i < maxAttempts; i++) {
        rows.push({
          agent_id: agentId,
          location_id: locationId,
          contact_id: contactId,
          conversation_id: conversationId,
          attempt_number: i + 1,
          scheduled_at: quando[i],
          status: "pending",
        });
      }
    }

    if (rows.length === 0) return;
    let { error: insErr } = await supabase.from("scheduled_followups").insert(rows);
    // MC-2: corrida delete→insert entre 2 turnos simultâneos bate no UNIQUE
    // parcial (migration 00128, code 23505). Retry ÚNICO do ciclo: re-limpa os
    // pending do par e re-insere — o perdedor da corrida vira o vencedor da
    // sequência mais nova (latest-wins, que é a semântica do reset de relógio).
    if (insErr?.code === "23505") {
      await supabase
        .from("scheduled_followups")
        .delete()
        .eq("agent_id", agentId)
        .eq("contact_id", contactId)
        .eq("status", "pending");
      ({ error: insErr } = await supabase.from("scheduled_followups").insert(rows));
    }
    if (insErr) {
      reportError({
        title: "Follow-up: falha ao agendar sequência",
        feature: "followup-scheduler",
        severity: "high",
        error: insErr,
        metadata: { agentId, contactId, locationId, attempts: rows.length },
      });
    }
  } catch (err) {
    reportError({
      title: "Follow-up: exceção ao agendar",
      feature: "followup-scheduler",
      severity: "high",
      error: err,
      metadata: { agentId, contactId, locationId },
    });
  }
}

/**
 * Calcula o delay cumulativo para cada follow-up distribuindo entre min e max.
 *
 * A intensidade controla como os follow-ups sao distribuidos no intervalo:
 * - Intensidade 10 (agressivo): intervalos curtos, concentrados no inicio
 * - Intensidade 1 (leve): intervalos longos, espacados uniformemente
 *
 * minDelay = tempo do 1o follow-up (default 10 min)
 * maxDelay = tempo total ate o ultimo follow-up (default 7 dias = 10080 min)
 */
function calculateCumulativeDelay(
  attemptNumber: number,
  intensity: number,
  maxAttempts: number,
  minDelay: number,
  maxDelay: number
): number {
  if (maxAttempts <= 1) return minDelay;

  // Fator de progressao: intensidade alta = progressao lenta (intervalos curtos),
  // intensidade baixa = progressao rapida (intervalos longos no inicio)
  // Expoente: 0.3 (agressivo) a 3.0 (leve)
  const exponent = 0.3 + ((10 - intensity) / 9) * 2.7;

  // Posicao normalizada do attempt (0 a 1)
  const t = (attemptNumber - 1) / (maxAttempts - 1);

  // Curva exponencial entre minDelay e maxDelay
  const delay = minDelay + (maxDelay - minDelay) * Math.pow(t, exponent);

  return Math.round(delay);
}

/**
 * Canais com JANELA de sessão: o Instagram (e o WhatsApp) só aceitam mensagem
 * proativa até 24h depois da ÚLTIMA mensagem do lead. SMS/Email não têm janela.
 */
function channelHasSessionWindow(channel?: string): boolean {
  return channel === "Instagram" || channel === "WhatsApp" || channel === "Facebook";
}

/** H159: depois de 24 h não há por onde chamar (no WhatsApp com a saída pelo SMS, H123, há). */
export function canalFechaEm24h(
  channel: string | undefined,
  config: { follow_up_config?: unknown; enabled_channels?: unknown },
): boolean {
  const pelaConta =
    (config.follow_up_config as { fallback_sms_after_window?: boolean } | null)?.fallback_sms_after_window === true &&
    Array.isArray(config.enabled_channels) &&
    (config.enabled_channels as string[]).includes("SMS");
  return channelHasSessionWindow(channel) && !(channel === "WhatsApp" && pelaConta);
}

const diaEMes = (d: Date, tz: string) => d.toLocaleDateString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit" });

/**
 * Processa follow-ups agendados que estao prontos
 * Chamado pelo cron job
 */
export async function processScheduledFollowUps(): Promise<{ sent: number; errors: number }> {
  const supabase = createAdminClient();
  let sent = 0;
  let errors = 0;
  const t0 = Date.now();

  // Reaper de 'processing' órfão (MC-1, caso Marcia 2026-07-28): coortes criadas
  // em lote vencem no MESMO segundo; um tick claimava 20 e a lambda morria por
  // timeout no meio do loop (LLM + 3 calls GHL por row ÷ 60s compartilhados) →
  // 16 rows presas em 'processing' pra sempre desde 24/07 (claim só re-pega
  // 'pending' e o cancel por-turno também só pega 'pending'). Vai pra 'failed'
  // e NÃO 'pending': a lambda pode ter morrido ENTRE o envio GHL e o update de
  // status — re-enfileirar reenviaria o toque duplicado ao lead.
  const reapCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { data: reaped } = await supabase
    .from("scheduled_followups")
    .update({ status: "failed" })
    .eq("status", "processing")
    .lt("updated_at", reapCutoff)
    .select("id");
  if (reaped && reaped.length > 0) {
    reportError({
      title: `Follow-up: ${reaped.length} row(s) órfã(s) em 'processing' encerradas pelo reaper`,
      feature: "followup-scheduler",
      severity: "medium",
      error: new Error("lambda provavelmente morreu no meio do loop de follow-up (timeout)"),
      metadata: { reaped: reaped.length, cutoff: reapCutoff },
    });
  }

  // ATOMIC: marcar como processing e retornar em uma operação.
  // MC-1: limit 20→5 — o tick roda a cada poucos segundos; 5/tick dá vazão de
  // sobra e garante que o lote cabe no budget da lambda (era o vetor dos zumbis).
  const { data: pending } = await supabase
    .from("scheduled_followups")
    .update({ status: "processing" })
    .eq("status", "pending")
    .lte("scheduled_at", new Date().toISOString())
    .select("*")
    .order("scheduled_at", { ascending: true })
    .limit(5);

  if (!pending || pending.length === 0) return { sent: 0, errors: 0 };

  // MC-1: time-budget — se o loop passar de 40s, devolve as rows AINDA NÃO
  // INICIADAS pra 'pending' e para (o próximo tick continua). Evita morrer com
  // rows claimadas.
  const BUDGET_MS = 40_000;
  let budgetExceededAt = -1;

  for (let fuIdx = 0; fuIdx < pending.length; fuIdx++) {
    const followUp = pending[fuIdx];
    if (Date.now() - t0 > BUDGET_MS) {
      budgetExceededAt = fuIdx;
      break;
    }
    try {
      // Verificar se o objetivo ja foi cumprido (cancelar se sim).
      // Buscamos também collected_data e conversation_id para personalizar o follow-up.
      // Fix MED-2 + HIGH-6 (deep review 2026-05-05):
      //  - Inclui "stale" em completedStatuses (antes não cancelava — bot
      //    encerrava conversa mas follow-ups continuavam).
      //  - Checa ai_paused_at: se admin pausou IA pra handoff humano,
      //    follow-ups bot NÃO devem disparar.
      const { data: convState } = await supabase
        .from("conversation_state")
        .select("status, collected_data, conversation_id, ai_paused_at")
        .eq("agent_id", followUp.agent_id)
        .eq("contact_id", followUp.contact_id)
        .single();

      const completedStatuses = ["qualified", "booked", "disqualified", "handed_off", "stale"];
      // H159: a volta única nasce com a conversa já encerrada como "adiou". Só ela passa: os
      // toques antigos da sequência continuam sendo cancelados aqui.
      const ehVolta = followUp.attempt_number === TOQUE_DA_VOLTA;
      const adiouComVolta = ehVolta && convState?.status === "stale" && pedidoDeTempoLigado();
      if (convState && completedStatuses.includes(convState.status) && !adiouComVolta) {
        // Objetivo cumprido, cancelar todos os follow-ups
        await supabase
          .from("scheduled_followups")
          .update({ status: "cancelled" })
          .eq("agent_id", followUp.agent_id)
          .eq("contact_id", followUp.contact_id)
          .in("status", ["pending", "processing"]);
        continue;
      }

      // ai_paused_at: humano assumiu, bot fica em silêncio.
      // Fix bug observado em prod 2026-07-17 (ultra-review P1-8): este era o
      // ÚNICO branch do loop que dava `continue` SEM atualizar o status — a row
      // ficava presa em 'processing' PRA SEMPRE (o claim só pega 'pending'):
      // 11 zumbis em prod, follow-up que nem envia, nem cancela, nem retry.
      // Agora cancela SÓ este toque (não a sequência): se a IA despausar antes
      // do próximo irmão, os toques seguintes ainda saem; se seguir pausada,
      // cada irmão é cancelado lazy na sua vez — sem zumbi.
      if (convState && (convState as { ai_paused_at?: string }).ai_paused_at) {
        console.log(
          `[FollowUp] IA pausada pra contact=${followUp.contact_id} — cancelando este toque.`,
        );
        await supabase
          .from("scheduled_followups")
          .update({ status: "cancelled" })
          .eq("id", followUp.id);
        continue;
      }

      // Wallet sem saldo (H52 review adversarial 2026-07-17): o follow-up gera
      // turno LLM + mensagem pro lead — location bloqueada NÃO gasta nem envia.
      // Roda DEPOIS dos checks de cancelamento (objetivo cumprido/ai_paused
      // cancelam mesmo com wallet bloqueada — não gastam LLM) e ANTES do DND
      // (chamada externa). ADIA o toque em +2h (volta pra pending): a sequência
      // retoma sozinha após a recarga. Teto anti-zumbi (R2): sequência com
      // >30 dias de vida numa location que nunca recarrega é CANCELADA — senão
      // o ciclo claim→defer roda pra sempre e, numa reativação meses depois,
      // follow-ups fantasmas de conversas mortas acordariam de uma vez.
      if (await isWalletBlocked(followUp.location_id)) {
        const createdMs = followUp.created_at ? new Date(followUp.created_at as string).getTime() : Date.now();
        if (Date.now() - createdMs > 30 * 24 * 60 * 60 * 1000) {
          await supabase
            .from("scheduled_followups")
            .update({ status: "cancelled" })
            .eq("id", followUp.id);
        } else {
          await supabase
            .from("scheduled_followups")
            .update({
              status: "pending",
              scheduled_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
            })
            .eq("id", followUp.id);
        }
        continue;
      }

      // Verificar DND/opted-out no GHL antes de enviar
      const { data: locData } = await supabase
        .from("locations")
        .select("company_id, timezone")
        .eq("location_id", followUp.location_id)
        .single();

      // H89: o contato buscado pro DND é reaproveitado pelo gate de desligamento
      // mais abaixo (mesmo GET; antes o gate fazia um 3º GET por toque).
      let contatoDoTick: ContatoParaRegras | null = null;
      if (locData) {
        try {
          const dndClient = new GHLClient(locData.company_id, followUp.location_id, COM_O_LEAD_ESPERANDO);
          const contactCheck = await withDeadline(
            dndClient.get<{
              contact: { dnd?: boolean; dndSettings?: { all?: { status?: string } } } & ContatoParaRegras;
            }>(`/contacts/${followUp.contact_id}`),
            LIMITE_DA_LEITURA_MS,
            "contato",
          );
          contatoDoTick = contactCheck.contact ?? null;

          const isDND = contactCheck.contact?.dnd ||
            contactCheck.contact?.dndSettings?.all?.status === "active";

          if (isDND) {
            console.log(`[FollowUp] Contact ${followUp.contact_id} is DND, cancelling`);
            await supabase
              .from("scheduled_followups")
              .update({ status: "cancelled" })
              .eq("agent_id", followUp.agent_id)
              .eq("contact_id", followUp.contact_id)
              .in("status", ["pending", "processing"]);
            continue;
          }

          // MC-8 (closed-opp gate no RUNNER — o caminho de maior risco real):
          // deal fecha na LIGAÇÃO, nenhum inbound novo chega (nada invalida a
          // sequência) e os toques pendentes cobrariam dados de cotação de um
          // CLIENTE. Nenhum gate do processGroup cobre este caminho. Fail-open:
          // erro de fetch → envia normal.
          try {
            const [{ data: gateCfg }, oppsResp] = await Promise.all([
              supabase
                .from("agent_configs")
                .select("closed_opp_gate")
                .eq("agent_id", followUp.agent_id)
                .maybeSingle(),
              dndClient.get<{ opportunities?: Array<{ id?: string; status?: string; pipelineId?: string; pipelineStageId?: string }> }>(
                `/opportunities/search?location_id=${followUp.location_id}&contact_id=${followUp.contact_id}&limit=5`,
              ),
            ]);
            const { evaluateClosedOppGate, isClosedOppGateLogOnly } = await import("./closed-opp-gate");
            const gateResult = evaluateClosedOppGate(
              oppsResp?.opportunities,
              (gateCfg as { closed_opp_gate?: unknown } | null)?.closed_opp_gate,
            );
            if (gateResult.skip) {
              const logOnly = isClosedOppGateLogOnly();
              await supabase.from("execution_log").insert({
                agent_id: followUp.agent_id,
                conversation_id: followUp.conversation_id || "",
                contact_id: followUp.contact_id,
                location_id: followUp.location_id,
                action_type: "opp_closed_skip",
                action_payload: {
                  path: "followup_runner",
                  reason: gateResult.reason,
                  terminal_count: gateResult.terminal_count,
                  would_skip_only: logOnly,
                },
                success: true,
              });
              if (!logOnly) {
                console.log(`[FollowUp] Opp fechada pra contact=${followUp.contact_id} — cancelando sequência.`);
                await supabase
                  .from("scheduled_followups")
                  .update({ status: "cancelled" })
                  .eq("agent_id", followUp.agent_id)
                  .eq("contact_id", followUp.contact_id)
                  .in("status", ["pending", "processing"]);
                continue;
              }
            }
          } catch (gateErr) {
            // Fail-open: gate indisponível nunca segura follow-up legítimo.
            console.warn(`[FollowUp] closed-opp gate falhou (fail-open):`, gateErr);
          }
        } catch (err) {
          // Fix bug observado em prod 2026-07-17 (ultra-review P1-9): contato
          // DELETADO do CRM (GHL 400 "Contact not found") caía aqui e falhava
          // attempt por attempt — os irmãos pending refalhavam dias depois (22
          // ocorrências do sinal, 27 rows failed). Contato deletado nunca
          // volta: cancela a sequência INTEIRA do (agent, contact) de uma vez.
          const errMsg = err instanceof Error ? err.message : String(err);
          if (/contact\s+not\s+found/i.test(errMsg)) {
            console.log(
              `[FollowUp] Contato ${followUp.contact_id} deletado do CRM — cancelando sequência inteira.`,
            );
            await supabase
              .from("scheduled_followups")
              .update({ status: "cancelled" })
              .eq("agent_id", followUp.agent_id)
              .eq("contact_id", followUp.contact_id)
              .in("status", ["pending", "processing"]);
            continue;
          }
          // H141 (fix bug observado em prod 2026-12-19): com o CRM fora do ar o toque virava
          // 'failed' e o último da sequência nunca saía. Volta para a fila e tenta de novo em 15
          // min, na janela de envio do relógio do lead. Os testes de sempre (lead respondeu, IA
          // pausada, janela de 24 h do canal) rodam de novo na volta. Teto de 30 dias, igual ao da
          // carteira sem saldo.
          const idadeMs = followUp.created_at ? Date.now() - Date.parse(followUp.created_at as string) : 0;
          if (ehCrmForaDoAr(err) && idadeMs < 30 * 24 * 60 * 60 * 1000) {
            const dados = (convState?.collected_data || {}) as Record<string, string>;
            const doLead = fusoDoEstado(dados["state"] || dados["contact.state"] || dados["estado"] || dados["estado_onde_mora"] || "");
            const novaHora = ajustarParaJanela(
              new Date(Date.now() + 15 * 60 * 1000),
              doLead?.tz || (locData.timezone as string | null) || "America/New_York",
            );
            // O próximo toque já está chegando? Este dá lugar a ele, como sempre foi. Sem isto, numa
            // queda longa todos os toques vencidos sairiam juntos na volta.
            const { data: proximos } = await supabase
              .from("scheduled_followups")
              .select("scheduled_at")
              .eq("agent_id", followUp.agent_id)
              .eq("contact_id", followUp.contact_id)
              .in("status", ["pending", "processing"])
              .gt("attempt_number", followUp.attempt_number)
              .order("scheduled_at", { ascending: true })
              .limit(1);
            const proximo = Date.parse(String((proximos as Array<{ scheduled_at: string }> | null)?.[0]?.scheduled_at));
            if (!(proximo - novaHora.getTime() < 60 * 60 * 1000)) {
              console.warn(`[FollowUp] H141: CRM fora do ar, toque de ${followUp.contact_id} adiado para ${novaHora.toISOString()}`);
              const { error: adiaErr } = await supabase
                .from("scheduled_followups")
                .update({ status: "pending", scheduled_at: novaHora.toISOString() })
                .eq("id", followUp.id)
                // Se o lead respondeu nesse meio tempo, o toque já foi cancelado e não volta.
                .eq("status", "processing");
              if (!adiaErr) continue;
              console.warn("[FollowUp] H141: falha ao adiar o toque:", adiaErr.message);
            }
          }
          // Se não conseguiu verificar DND, não enviar por segurança
          console.warn("[FollowUp] Could not verify DND, skipping");
          await supabase.from("scheduled_followups").update({ status: "failed" }).eq("id", followUp.id);
          // Sweep F49 2026-06-05: skip defensivo (não viola DND), mas o follow-up
          // não saiu. Severidade baixa (fail-safe esperado em hiccup de GHL).
          reportError({ title: "Follow-up scheduler: verificação de DND falhou", feature: "followup-scheduler", severity: "low", error: err });
          errors++;
          continue;
        }
      }

      // Verificar se o lead respondeu desde que o follow-up foi AGENDADO (cancelar se sim).
      // Fix bug observado em prod 2026-06-21 (análise Marina): antes a âncora era
      // `scheduled_at` (o horário FUTURO de disparo) → perdia a resposta que chegou
      // ENTRE o agendamento e o disparo. Isso acontece muito no caso de COLISÃO:
      // o lead responde, a SDR/outra automação atende, o nosso agente NÃO reprocessa
      // (should_respond skip → scheduleFollowUps não roda → não cancela), e o
      // follow-up velho dispara por cima da conversa viva ("sem pressa, me dá um
      // toque" pra quem acabou de responder). Ancorando em `created_at`, qualquer
      // inbound do lead depois que esta sequência foi criada cancela o toque.
      const { data: recentMessages } = await supabase
        .from("message_queue")
        .select("id")
        .eq("location_id", followUp.location_id)
        .eq("contact_id", followUp.contact_id)
        .eq("message_direction", "inbound")
        .gt("received_at", followUp.created_at)
        .limit(1);

      // H159: "obrigada 🙏" depois do pedido não é resposta. Para a volta única, quem diz se o lead
      // voltou é a leitura do pedido, logo abaixo.
      if (recentMessages && recentMessages.length > 0 && !ehVolta) {
        // Lead respondeu → cancelar TODA a sequência pendente deste contato (não só
        // o toque atual). Fix 2026-06-21: antes só cancelava status="processing"
        // (o atual), deixando os pending irmãos vivos pra reprocessar/atropelar nos
        // próximos ticks. Um inbound novo re-agenda a sequência do zero quando o
        // nosso agente processar o turno.
        await supabase
          .from("scheduled_followups")
          .update({ status: "cancelled" })
          .eq("agent_id", followUp.agent_id)
          .eq("contact_id", followUp.contact_id)
          .in("status", ["pending", "processing"]);
        continue;
      }

      // Buscar config do agente (so processa se ativo)
      const { data: agent } = await supabase
        .from("agents")
        .select("*, agent_configs(*)")
        .eq("id", followUp.agent_id)
        .eq("status", "active")
        .maybeSingle();

      if (!agent) {
        // Agente nao encontrado ou desativado — cancelar follow-up
        await supabase.from("scheduled_followups").update({ status: "cancelled" }).eq("id", followUp.id);
        continue;
      }

      const config = Array.isArray(agent.agent_configs) ? agent.agent_configs[0] : agent.agent_configs;
      if (!config) {
        await supabase.from("scheduled_followups").update({ status: "failed" }).eq("id", followUp.id);
        errors++;
        continue;
      }

      // H89 — "Regras de desligamento" do agente valem pro follow-up também.
      // Fix bug observado em prod 2026-09-03 (caso Márcia): a regra só era
      // honrada no webhook; a equipe marcava "AI Status: Inactive" e os toques
      // já agendados saíam do mesmo jeito. Decide sobre o contato do DND
      // (zero chamada extra). Fail-open: sem contato ou sem regra, segue.
      {
        const regra = regraQueDesliga(contatoDoTick, (config as { deactivation_rules?: DeactivationRule[] | null }).deactivation_rules);
        if (regra) {
          const { error: cancelErr } = await supabase
            .from("scheduled_followups")
            .update({ status: "cancelled" })
            .eq("agent_id", followUp.agent_id)
            .eq("contact_id", followUp.contact_id)
            .in("status", ["pending", "processing"]);
          const { error: logErr } = await supabase.from("execution_log").insert({
            agent_id: followUp.agent_id,
            conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
            contact_id: followUp.contact_id,
            location_id: followUp.location_id,
            action_type: "followup_skipped",
            action_payload: { attempt_number: followUp.attempt_number, reason: "deactivated_by_rule", rule: descreveRegra(regra) },
            success: true,
          });
          if (cancelErr || logErr) {
            reportError({
              title: "Follow-up: falha ao cancelar sequência desligada por regra",
              feature: "followup-runner",
              severity: "medium",
              error: cancelErr ?? logErr,
              metadata: { followUpId: followUp.id, contactId: followUp.contact_id },
            });
          }
          continue;
        }
      }

      // H97: a EXCLUSÃO do público (folha `negate`, H81) vale pro follow-up.
      // Fix bug observado em prod 2026-09-28 (conta da Jussara): o runner nunca
      // olhou o targeting, então o toque agendado quando o contato ainda era
      // lead saía depois de ele virar cliente. Decide sobre o contato do DND
      // (zero chamada extra pra tag/campo/origem) e cancela a sequência INTEIRA,
      // no padrão do closed-opp gate: a exclusão é do contato, não do toque. Só
      // a exclusão é avaliada (a inclusão segue sem valer aqui, como sempre).
      // Fail-open: sem regra, sem contato ou erro de leitura = envia como antes.
      {
        const exclusao = await checkContactExclusion(
          followUp.contact_id,
          (config as { targeting_rules?: TargetingRules | null }).targeting_rules,
          locData?.company_id,
          followUp.location_id,
          { contact: contatoDoTick },
        );
        if (exclusao.erro) {
          console.warn(
            `[FollowUp] exclusão do público não avaliada pra contact=${followUp.contact_id}, segue (fail-open): ${exclusao.erro}`,
          );
        }
        if (exclusao.excluded) {
          console.log(
            `[FollowUp] contact=${followUp.contact_id} fora do público (${exclusao.motivos.join(", ")}): cancelando sequência.`,
          );
          const { error: cancelErr } = await supabase
            .from("scheduled_followups")
            .update({ status: "cancelled" })
            .eq("agent_id", followUp.agent_id)
            .eq("contact_id", followUp.contact_id)
            .in("status", ["pending", "processing"]);
          const { error: logErr } = await supabase.from("execution_log").insert({
            agent_id: followUp.agent_id,
            conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
            contact_id: followUp.contact_id,
            location_id: followUp.location_id,
            action_type: "targeting_skip",
            action_payload: {
              path: "followup_runner",
              reason: `exclusão do público: ${exclusao.motivos.join(", ")}`,
              exclusion: true,
              excluded_by: exclusao.motivos,
              attempt_number: followUp.attempt_number,
              followups_cancel_error: cancelErr?.message ?? null,
            },
            success: true,
          });
          if (cancelErr || logErr) {
            reportError({
              title: "Follow-up: falha ao cancelar sequência de contato fora do público",
              feature: "followup-runner",
              severity: "medium",
              error: cancelErr ?? logErr,
              metadata: { followUpId: followUp.id, contactId: followUp.contact_id },
            });
          }
          continue;
        }
      }

      // H155 (Alves Cury, caso Olivio 2026-12-26): o lead pediu tempo e a IA espera. Com o carro
      // quebrado ele escreveu "falamos assim que eu puder" e recebeu três toques em 18 h. O prompt
      // já mandava ficar quieto, mas em 60 dias o modelo só obedeceu 18 vezes. O toque que vence
      // dentro da espera é pulado, ou remarcado se for o último.
      const dadosDoLead = (convState?.collected_data || {}) as Record<string, string>;
      const espera = await respeitarPedidoDeTempo(supabase, followUp, {
        tz:
          fusoDoEstado(dadosDoLead["state"] || dadosDoLead["contact.state"] || dadosDoLead["estado"] || dadosDoLead["estado_onde_mora"] || "")?.tz ||
          (locData?.timezone as string | null) ||
          "America/New_York",
        conversationId: (convState as { conversation_id?: string } | null)?.conversation_id || "",
      });
      if (espera.parou) continue;
      // H159: a volta só sai com o pedido na mão. Sem ele (o lead retomou o assunto, a leitura
      // falhou ou a chave foi desligada), a conversa segue encerrada, como sempre foi.
      if (ehVolta && !espera.pedido) {
        await supabase.from("scheduled_followups").update({ status: "cancelled" }).eq("id", followUp.id);
        await supabase.from("execution_log").insert({
          agent_id: followUp.agent_id,
          conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
          contact_id: followUp.contact_id,
          location_id: followUp.location_id,
          action_type: "followup_skipped",
          action_payload: { attempt_number: followUp.attempt_number, reason: "volta_sem_pedido" },
          success: true,
        });
        continue;
      }
      // O texto conta os toques que o lead recebeu, e não os que a espera pulou: sem isto o
      // primeiro toque da volta sairia com o tom de despedida do #4.
      const numeroNoTexto = espera.pedido ? espera.jaSairam + 1 : followUp.attempt_number;

      // === Canal correto + janela de sessão (Fix bug observado em prod 2026-06-16) ===
      // Antes o follow-up saía SEMPRE como type:"SMS" hardcoded — no Instagram
      // (e WhatsApp) isso quebrava: canal errado, lead sem telefone, ou o
      // proativo era recusado por estar FORA da janela de 24h. Agora derivamos o
      // canal do ÚLTIMO inbound do lead (1 query serve canal + âncora da janela).
      const { data: lastInbound } = await supabase
        .from("message_queue")
        .select("channel, received_at")
        .eq("location_id", followUp.location_id)
        .eq("contact_id", followUp.contact_id)
        .eq("message_direction", "inbound")
        .order("received_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const channel =
        (lastInbound?.channel as string | undefined) ||
        (Array.isArray(config.enabled_channels) ? (config.enabled_channels[0] as string) : undefined) ||
        "SMS";
      let outboundType = channelToMessageType(channel);
      // Email exige `subject` no GHL (os outros canais não); sem ele o POST
      // type:"Email" cai no vácuo. Follow-up não tem assunto próprio → genérico
      // de retomada. (Regressão pega na review 2026-06-16: o fix de canal expôs
      // o Email, que antes saía — errado — como SMS hardcoded.)
      const outboundSubject = outboundType === "Email" ? "Continuando nossa conversa" : undefined;

      // Janela 24h (Instagram/WhatsApp): fora dela o provedor recusa e o toque
      // some no vácuo. Cancela a sequência pendente — um novo inbound do lead
      // re-agenda do zero (re-ancorando a janela). Sem isso, o modo ai_auto com
      // maxDelay de 7 dias dispararia direto numa janela já fechada.
      // H123 (SIS-16): agente com `follow_up_config.fallback_sms_after_window` (Alves
      // Cury: o canal "SMS" da conta é um provedor que entrega no WhatsApp, sem a
      // janela de 24 h) manda o toque pelo SMS em vez de cancelar a sequência. Os
      // toques 2 e 3 de quem respondeu pelo WhatsApp sumiam em silêncio.
      let canalDoToque = channel;
      const fallbackSms =
        (config.follow_up_config as { fallback_sms_after_window?: boolean } | null)?.fallback_sms_after_window === true &&
        Array.isArray(config.enabled_channels) &&
        (config.enabled_channels as string[]).includes("SMS");
      if (channelHasSessionWindow(channel) && lastInbound?.received_at) {
        const ageMs = Date.now() - new Date(lastInbound.received_at as string).getTime();
        if (ageMs >= 24 * 60 * 60 * 1000 && fallbackSms && channel === "WhatsApp") {
          canalDoToque = "SMS";
          outboundType = channelToMessageType(canalDoToque);
          console.log(`[FollowUp] H123: janela 24h fechada no WhatsApp, toque vai pelo SMS da conta (contact=${followUp.contact_id})`);
        } else if (ageMs >= 24 * 60 * 60 * 1000) {
          console.log(
            `[FollowUp] Janela 24h fechada (${channel}) pra contact=${followUp.contact_id} — cancelando sequência pendente.`,
          );
          await supabase
            .from("scheduled_followups")
            .update({ status: "cancelled" })
            .eq("agent_id", followUp.agent_id)
            .eq("contact_id", followUp.contact_id)
            .in("status", ["pending", "processing"]);
          // H123 (SIS-16): o cancelamento só aparecia no console.
          await supabase.from("execution_log").insert({
            agent_id: followUp.agent_id,
            location_id: followUp.location_id,
            contact_id: followUp.contact_id,
            action_type: "followup_skipped",
            action_payload: { reason: "janela_24h_fechada", channel, attempt_number: followUp.attempt_number },
            success: true,
          });
          continue;
        }
      }

      // Buscar location
      const { data: location } = await supabase
        .from("locations")
        .select("*")
        .eq("location_id", followUp.location_id)
        .single();

      if (!location) {
        await supabase.from("scheduled_followups").update({ status: "failed" }).eq("id", followUp.id);
        errors++;
        continue;
      }

      const client = new GHLClient(location.company_id, followUp.location_id);

      // GU-3/F52 (Fix bug observado em prod 2026-06-04): captura o texto enviado
      // pra LOGAR no execution_log depois. Sem esse log o follow-up fica
      // INVISÍVEL: o loader (👍/👎) e o anti-eco do F52 identificam "mensagem da
      // IA" por execution_log.send_message — era o "não mostra thumbs no follow-up".
      let sentText: string | null = null;
      let sentBubbles: string[] | null = null;
      // 2026-07-23 (caso Marina): id do GHL do follow-up enviado → o anti-eco do
      // F52 casa por id (determinístico), não só por texto.
      let sentMessageId: string | null = null;
      // Fix Marina 2026-06-18: a IA pode DECIDIR não fazer follow-up (lead adiou/
      // recusou/acabamos de responder) retornando message vazia. Antes o prompt
      // mandava "SEMPRE envie" → virava o "já voltou do Brasil?" 10min depois.
      let aiDecidedSkip = false;

      // Fix bug observado em prod 2026-08-11 (H73, caso Márcia — "o cliente
      // passou os dados e a IA ficou num looping de tentar pegar os dados
      // dele"): o texto fixo do admin era enviado CRU aqui, num `if` antes de
      // tudo — sem histórico, sem o gate de "1 dono por conversa", sem olhar o
      // que já tinha sido coletado. E como o relógio da sequência RESETA a cada
      // turno, o passo #1 ("Me manda seus dados rapidinho?") era reagendado e
      // disparava 1 hora depois de o lead ter mandado nome, nascimento, estado
      // e fumante — provado no contato DfVDzxNrxvHsGpmlhtoc (08/08 11:32 o lead
      // entregou tudo, 12:32 a IA pediu de novo). Mesma origem da queixa "a IA
      // oferece relatos que nunca foram enviados": o passo #2 prometia material.
      //
      // Agora o texto do admin é a mensagem PREFERIDA e passa pelo mesmo caminho
      // do follow-up gerado: os gates rodam e o modelo só reescreve quando a
      // conversa andou. Se a chamada falhar, o literal é enviado do mesmo jeito
      // (fail-open — perder o toque seria pior que mandar o texto de sempre).
      {
        // Buscar contexto recente (últimas 10 msgs + nome) para personalizar o follow-up.
        // Dois fetches em paralelo para minimizar latência do scheduler.
        const convId = (convState as { conversation_id?: string } | null)?.conversation_id || "";
        const [historyResult, contactResult] = await Promise.allSettled([
          convId
            ? withRetry(
                () =>
                  client.get<{ messages: { messages: { id?: string; direction: string; body?: string; dateAdded: string; messageType?: string; source?: string | null; userId?: string | null }[] } }>(
                    `/conversations/${convId}/messages`,
                    { locationId: followUp.location_id },
                  ),
                { maxRetries: 2, baseDelayMs: 200, label: "followup-conv-messages" },
              )
            : Promise.resolve(null),
          client.get<{ contact: { firstName?: string; name?: string } }>(`/contacts/${followUp.contact_id}`),
        ]);

        let recentHistory = "";
        if (historyResult.status === "fulfilled" && historyResult.value) {
          const msgs = historyResult.value.messages?.messages || [];
          recentHistory = msgs
            .filter((m) => isChatMessageType(m.messageType))
            .filter((m) => m.messageType === "TYPE_CUSTOM_SMS" || m.body)
            .sort((a, b) => new Date(a.dateAdded).getTime() - new Date(b.dateAdded).getTime())
            .slice(-10)
            .map((m) => {
              const dir = m.direction === "inbound" ? "LEAD" : "AGENTE";
              return `${dir}: ${(m.body || "").substring(0, 300)}`;
            })
            .join("\n");
        }

        // F59 (Fix bug observado em prod 2026-06-04): se o histórico do Spark
        // Leads veio vazio/falhou (mesmo com retry), reconstrói do nosso DB pro
        // follow-up não sair FRIO ("Oi! Sou Assistente..." numa conversa que já
        // estava avançada). Mesma rede de segurança do queue-processor.
        if (!recentHistory.trim()) {
          const dbTurns = await reconstructHistoryFromDb({
            supabase,
            locationId: followUp.location_id,
            contactId: followUp.contact_id,
            limit: 10,
          });
          if (dbTurns.length > 0) {
            recentHistory = dbTurns
              .map((t) => `${t.role === "user" ? "LEAD" : "AGENTE"}: ${t.content.substring(0, 300)}`)
              .join("\n");
            console.warn(
              `[FollowUp] F59 history fallback: ${dbTurns.length} turns do DB pra contact=${followUp.contact_id}`,
            );
          }
        }

        // === Gate "1 DONO POR CONVERSA" (Fix prod 2026-06-21, análise Marina/colisão) ===
        // Se o ÚLTIMO outbound da conversa NÃO foi nosso (a SDR humana ou outra
        // automação assumiu o thread), NÃO dispara o follow-up por cima — recua e
        // cancela a sequência (o lead tem 1 dono; um inbound novo re-agenda quando
        // o nosso agente voltar a processar). Reusa a MESMA ladder do gate de inbound
        // (classifyLastOutbound/F52) → comportamento idêntico e já validado em prod.
        // GLOBAL + FAIL-OPEN: pra agente SEM sistema concorrente, o último outbound é
        // sempre o nosso → o anti-eco bate → isHuman=false → NUNCA pula. Se o histórico
        // do Spark Leads não carregar, segue normal (não silencia à toa).
        // H105 (2026-10-16, ticket #445): a saída que decide pula a automação. O
        // 2º toque do Thiago saiu 2min depois do lembrete do Zoom (source
        // "workflow"), que escondia o "não sei por que o robô te mandou essa
        // mensagem" da equipe. E atividade do CRM/ligação ficam de fora, igual ao
        // gate do inbound (antes "Opportunity created" cancelava a sequência).
        if (historyResult.status === "fulfilled" && historyResult.value) {
          const ghlMsgs = historyResult.value.messages?.messages || [];
          const { data: sentRows } = await supabase
            .from("execution_log")
            .select("action_payload")
            .eq("location_id", followUp.location_id)
            .eq("contact_id", followUp.contact_id)
            .in("action_type", ["send_message", "send_error_message", "book_blocked_no_contact"])
            .eq("success", true)
            .order("created_at", { ascending: false })
            .limit(30);
          const aiTexts = extractAiSentTexts(sentRows);
          const sentIds = extractAiSentIds(sentRows);
          // H73 (caso Márcia): as automações NOSSAS que mandam mídia (áudio de
          // abertura, PDF) chegam ao histórico como outbound de corpo vazio e
          // eram lidas como "humano assumiu" — o que CANCELAVA a sequência
          // inteira no 1º toque, justamente nas contas que abrem com áudio.
          const { data: midiaRows } = await supabase
            .from("execution_log")
            .select("created_at")
            .eq("location_id", followUp.location_id)
            .eq("contact_id", followUp.contact_id)
            .in("action_type", ["agent_activated_automation", "send_media", "reaction_executed"])
            .order("created_at", { ascending: false })
            .limit(10);
          const ourMediaAtIso = (midiaRows ?? []).map((r) => String(r.created_at));

          let motivoDoPulo: string | null = null;
          // H105: modo "equipe falou, a IA não entra" — qualquer contato da equipe
          // no histórico encerra a sequência (o F52 do turno pausa a conversa).
          if ((config as { skip_if_team_contacted?: boolean | null }).skip_if_team_contacted === true) {
            const equipe = contatoDaEquipe(ghlMsgs, { textos: aiTexts, ids: sentIds, midiaNossaEm: ourMediaAtIso });
            if (equipe) motivoDoPulo = "team_contact";
          }
          if (!motivoDoPulo) {
            const lastOutbound = saidaQueDecide(ghlMsgs, { ourMediaAtIso });
            if (lastOutbound) {
              const { isHuman } = classifyLastOutbound({
                ourMediaAtIso,
                // 2026-07-23 (caso Marina): +id no lastOutbound e sentIds → o gate de
                // "humano assumiu" antes de mandar follow-up também casa por ID (não
                // cancela a sequência achando falso-handoff em IG).
                lastOutbound: {
                  id: lastOutbound.id,
                  body: lastOutbound.body,
                  userId: lastOutbound.userId,
                  source: lastOutbound.source,
                  dateAdded: lastOutbound.dateAdded,
                },
                aiTexts,
                sentIds,
              });
              if (isHuman) motivoDoPulo = "another_owner_active";
            }
          }
          if (motivoDoPulo) {
            await supabase
              .from("scheduled_followups")
              .update({ status: "cancelled" })
              .eq("agent_id", followUp.agent_id)
              .eq("contact_id", followUp.contact_id)
              .in("status", ["pending", "processing"]);
            await supabase.from("execution_log").insert({
              agent_id: followUp.agent_id,
              conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
              contact_id: followUp.contact_id,
              location_id: followUp.location_id,
              action_type: "followup_skipped",
              action_payload: { attempt_number: followUp.attempt_number, reason: motivoDoPulo },
              success: true,
            });
            continue;
          }
        }

        // H105 (2026-10-16, ticket #445): lead com reunião FUTURA não recebe
        // follow-up. Quando a IA agenda, o status "booked" já cancela a sequência;
        // quando é a EQUIPE que marca, nada avisava o follow-up — o Thiago, com
        // reunião às 12pm, recebeu "posso te mandar uma cotação hoje?" às 8am.
        // Fail-open: se a agenda não responder, segue (perder o toque é pior que
        // travar o runner).
        {
          const { findExistingAppointment } = await import("@/lib/ai/action-executor");
          const reuniao = await findExistingAppointment(client, followUp.contact_id, followUp.location_id, undefined, {
            timeZone: location.timezone || "America/New_York",
          }).catch(() => null);
          if (reuniao) {
            await supabase
              .from("scheduled_followups")
              .update({ status: "cancelled" })
              .eq("agent_id", followUp.agent_id)
              .eq("contact_id", followUp.contact_id)
              .in("status", ["pending", "processing"]);
            await supabase.from("execution_log").insert({
              agent_id: followUp.agent_id,
              conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
              contact_id: followUp.contact_id,
              location_id: followUp.location_id,
              action_type: "followup_skipped",
              action_payload: {
                attempt_number: followUp.attempt_number,
                reason: "upcoming_appointment",
                appointment_id: reuniao.id,
                appointment_start: reuniao.startTime,
              },
              success: true,
            });
            continue;
          }
        }

        let contactName: string | undefined;
        if (contactResult.status === "fulfilled" && contactResult.value?.contact) {
          const c = contactResult.value.contact;
          contactName = c.name || c.firstName || undefined;
        }

        const collectedData = (convState as { collected_data?: Record<string, string> } | null)?.collected_data || {};

        const followUpPrompt = buildFollowUpPrompt({
          config,
          agentType: agent.type as "sales_agent" | "recruitment_agent",
          attemptNumber: numeroNoTexto,
          locationName: location.location_name || "Nossa empresa",
          currentDate: new Date().toLocaleDateString("pt-BR"),
          timezone: location.timezone || "America/New_York",
          contactName,
          collectedData,
          recentHistory,
          mensagemSugerida: followUp.custom_message || undefined,
          pedidoDeTempo: espera.pedido
            ? {
                fala: espera.pedido.fala,
                em: diaEMes(espera.pedido.em, location.timezone || "America/New_York"),
                ate: diaEMes(espera.pedido.ate, location.timezone || "America/New_York"),
                unico: ehVolta,
              }
            : undefined,
        });

        const result = await processWithAI({
          systemPrompt: followUpPrompt,
          conversationHistory: "",
          newMessages: `Follow-up #${numeroNoTexto} para o lead. Gere uma unica mensagem de follow-up.`,
          model: config.ai_model || "gpt-4.1-mini",
        });

        // C3: cobrar follow-up. Antes deste fix rodava 100% free.
        // Estimativa: 30% leads × 5 follow-ups × $0.005 = $22.50/mês/location.
        try {
          let usesCustomKey = false;
          try {
            const { data: ls } = await supabase
              .from("location_settings")
              .select("openai_api_key")
              .eq("location_id", followUp.location_id)
              .maybeSingle();
            usesCustomKey = !!ls?.openai_api_key;
          } catch { /* sem location_settings */ }

          await trackAndCharge({
            locationId: followUp.location_id,
            companyId: location.company_id,
            agentId: followUp.agent_id,
            contactId: followUp.contact_id,
            actionType: "follow_up",
            model: config.ai_model || "gpt-4.1-mini",
            promptTokens: result.prompt_tokens || 0,
            completionTokens: result.completion_tokens || 0,
            cachedTokens: result.cached_tokens || 0,
            usesCustomKey,
          });
        } catch (e) {
          console.error("[FollowUp] Billing failed (non-blocking):", e instanceof Error ? e.message : e);
        }

        if (result.success && result.response?.message) {
          // Fix HIGH-5 (deep review 2026-05-05): normalizar message — pode
          // vir como string OU array. Antes mandava o array serializado
          // direto pra GHL (400 ou comportamento estranho).
          const msgRaw = result.response.message;
          let msgText = Array.isArray(msgRaw)
            ? msgRaw.filter((s) => typeof s === "string" && s.trim()).join("\n\n")
            : String(msgRaw);

          // Guarda determinística de pergunta repetida (caso Alves Cury
          // 2026-08-31): a regra "nunca repita pergunta ignorada" era só prompt
          // e vazou — 3 leads receberam "em qual estado?" 3× cada. Se o texto
          // repete um pedido que a IA já fez, regenera 1x com proibição
          // explícita; repetiu de novo → cancela o toque (silêncio > robô).
          if (msgText.trim() && !/\[\[\s*NAO_ENVIAR\s*\]\]/i.test(msgText)) {
            const priorAi = agentLinesFromHistory(recentHistory);
            // H107 (2026-10-26, caso Márcia, chamado #455): o texto que o admin
            // escreveu pra este toque não pode ser vetado como "pergunta
            // repetida" pelo próprio roteiro dele. O passo 3 dela era lido como
            // repetição do passo 2 e o 3º toque não saía desde 31/08.
            const textoDoAdmin = (followUp.custom_message as string | null) || null;
            const vereditoPergunta = isRepeatedAsk(msgText, priorAi, { textoDoAdmin });
            // H122: re-oferta de dia + hora específicos também refaz (o roteiro proíbe).
            const horarioNoToque = textoDoAdmin ? null : toqueOfereceHorario(msgText);
            const veredito = vereditoPergunta.repeated
              ? vereditoPergunta
              : horarioNoToque
                ? { ...vereditoPergunta, repeated: true, matched: horarioNoToque }
                : vereditoPergunta;
            if (veredito.repeated) {
              const constraint =
                `\n\n## PERGUNTA JÁ FEITA (PROIBIDO REPETIR — regra dura)\n` +
                `Você já pediu isso antes e o lead NÃO respondeu: "${(veredito.matched || "").slice(0, 200)}".\n` +
                `PROIBIDO pedir esse dado ou reoferecer a mesma escolha de novo, em qualquer formulação.\n` +
                `Use OUTRO ângulo pro toque #${numeroNoTexto}: o valor concreto do próximo passo ` +
                `(conversa rápida de ~30 min no Zoom com especialista, sem compromisso) OU um convite direto ` +
                `deixando a porta aberta. Se nenhum ângulo novo fizer sentido, responda "[[NAO_ENVIAR]]".`;
              const retry = await processWithAI({
                systemPrompt: followUpPrompt + constraint,
                conversationHistory: "",
                newMessages: `Follow-up #${numeroNoTexto} para o lead. Gere uma unica mensagem de follow-up.`,
                model: config.ai_model || "gpt-4.1-mini",
              });
              try {
                await trackAndCharge({
                  locationId: followUp.location_id,
                  companyId: location.company_id,
                  agentId: followUp.agent_id,
                  contactId: followUp.contact_id,
                  actionType: "follow_up",
                  model: config.ai_model || "gpt-4.1-mini",
                  promptTokens: retry.prompt_tokens || 0,
                  completionTokens: retry.completion_tokens || 0,
                  cachedTokens: retry.cached_tokens || 0,
                  usesCustomKey: false,
                });
              } catch { /* billing best-effort no retry */ }
              const retryRaw = retry.success ? retry.response?.message : null;
              const retryText = Array.isArray(retryRaw)
                ? retryRaw.filter((s) => typeof s === "string" && s.trim()).join("\n\n")
                : retryRaw != null
                  ? String(retryRaw)
                  : "";
              const retryOk =
                retryText.trim() &&
                !/\[\[\s*NAO_ENVIAR\s*\]\]/i.test(retryText) &&
                !isRepeatedAsk(retryText, priorAi, { textoDoAdmin }).repeated;
              if (retryOk) {
                msgText = retryText;
                console.log(
                  `[FollowUp] pergunta repetida regenerada (contact=${followUp.contact_id}, via=${veredito.via})`,
                );
              } else {
                // Cancela SÓ este toque — o próximo irmão re-avalia na vez dele.
                await supabase.from("scheduled_followups").update({ status: "cancelled" }).eq("id", followUp.id);
                await supabase.from("execution_log").insert({
                  agent_id: followUp.agent_id,
                  conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
                  contact_id: followUp.contact_id,
                  location_id: followUp.location_id,
                  action_type: "followup_skipped",
                  action_payload: {
                    attempt_number: followUp.attempt_number,
                    reason: "repeated_question",
                    matched: (veredito.matched || "").slice(0, 160),
                    via: veredito.via,
                  },
                  success: true,
                });
                console.log(
                  `[FollowUp] toque cancelado: repetiria pergunta ignorada (contact=${followUp.contact_id})`,
                );
                continue;
              }
            }
          }
          // Sentinela do gate de decisão (Fix P0 review 2026-06-18): a IA marca
          // "não vale follow-up" com [[NAO_ENVIAR]]. NÃO dá pra usar message:""
          // porque parseAIResponse (openai-client.ts:520) reescreve string vazia
          // pra "Pode me contar mais?" ANTES daqui — o gate via msg vazia era
          // MORTO e o bot mandava "Pode me contar mais?" pra quem recusou/adiou.
          const decidedNoSend = /\[\[\s*NAO_ENVIAR\s*\]\]/i.test(msgText);
          if (!decidedNoSend && msgText.trim()) {
            // Bloqueio determinístico de termos proibidos (caso Marina) no follow-up.
            const san = sanitizeOutbound([msgText.trim()], resolveForbiddenTerms(followUp.agent_id, config.forbidden_terms));
            let finalMsg = san.messages.join("\n\n");
            if (san.redacted) console.warn("[Sanitizer/followup] Redacted:", san.hits.join(", "));
            // Guarda de data (caso Alves Cury 2026-08-31): "hoje/amanhã" colado
            // em horário vira absoluto/é corrigido — follow-up recicla texto de
            // horas atrás e o rótulo relativo envelhece mal.
            const dg = aplicarGuardaDeDataLead([finalMsg], (location.timezone as string) || "America/New_York");
            if (dg.changed) finalMsg = dg.messages[0];
            // H134: data mês/dia para o agente com lead nos EUA (última troca antes de enviar).
            if (formatoDataDoAgente((config as { personality?: unknown }).personality) === "us") {
              finalMsg = paraDataAmericana([finalMsg], (location.timezone as string) || "America/New_York").messages[0] || finalMsg;
            }
            if (dg.notes.length > 0) console.log(`[FollowUp] day-guard: ${dg.notes.join(" · ")}`);
            // Condensa pro tamanho de follow-up (curto e certeiro) antes de enviar
            // (healthcheck 2026-07-23). No-op pra follow-up já curto (o normal).
            const r = await sendFollowUpMessage(
              client,
              { contactId: followUp.contact_id, outboundType, subject: outboundSubject },
              finalMsg,
              { condense: true },
            );
            sentBubbles = r.bubbles;
            sentMessageId = r.messageId;
            sentText = sentBubbles.join("\n\n");
          } else {
            aiDecidedSkip = true; // sentinela OU vazio = a IA optou por NÃO mandar
          }
        } else if (result.success) {
          aiDecidedSkip = true; // sucesso sem campo message = decidiu não mandar
        } else if (followUp.custom_message) {
          // H73: a chamada FALHOU (timeout, provedor fora) e existe texto do
          // admin — manda o literal. Perder o toque por falha técnica é pior que
          // mandar o texto de sempre; só a decisão de NÃO mandar é do modelo.
          console.warn(
            `[FollowUp] geração falhou (${result.error ?? "sem detalhe"}) — enviando o texto do admin como está`,
          );
          const r = await sendFollowUpMessage(
            client,
            { contactId: followUp.contact_id, outboundType, subject: outboundSubject },
            followUp.custom_message,
          );
          sentBubbles = r.bubbles;
          sentMessageId = r.messageId;
          sentText = sentBubbles.join("\n\n");
        }
      }

      // GU-3/F52/F59: registra o envio do follow-up no execution_log com o MESMO
      // shape do fluxo principal (action_payload.message = string[]). Resolve 3
      // coisas de uma vez: (1) o loader passa a mostrar 👍/👎 no follow-up,
      // (2) o anti-eco do F52 reconhece como envio da IA (não pausa falso no
      // próximo inbound), (3) o histórico reconstruído (F59) inclui o follow-up.
      if (sentText && sentText.trim()) {
        await supabase.from("execution_log").insert({
          agent_id: followUp.agent_id,
          conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
          contact_id: followUp.contact_id,
          location_id: followUp.location_id,
          action_type: "send_message",
          action_payload: {
            // Bolhas efetivamente enviadas (o texto longo pode ter virado várias);
            // fallback pro texto único preserva o shape mesmo sem sentBubbles.
            message: sentBubbles && sentBubbles.length ? sentBubbles : [sentText.trim()],
            // message_ids (Onda D, caso Marina): anti-eco do handoff casa por ID.
            ...(sentMessageId ? { message_ids: [sentMessageId] } : {}),
            source: "follow_up",
            attempt_number: followUp.attempt_number,
            ...(espera.pedido ? { depois_do_pedido_de_tempo: espera.pedido.em.toISOString() } : {}),
          },
          success: true,
        });
        await supabase.from("scheduled_followups").update({ status: "sent" }).eq("id", followUp.id);
        sent++;

        // 3b: se ESTE foi o último toque da sequência e o lead não respondeu,
        // marca disqualified e dispara as automações de evento "disqualified"
        // (tag / mover no funil) que o admin configurou. Chegar aqui no toque
        // terminal já prova "sem resposta" — todos os gates acima teriam
        // cancelado a sequência se o lead tivesse respondido. Só em ENVIO real.
        //
        // É o ÚNICO ponto onde isso pode disparar: sem um inbound, o
        // queue-processor (que roda as automações de evento) nunca roda — ou
        // seja, a automação "Lead desqualificado" que o admin configurou nunca
        // disparava justamente pro lead que simplesmente sumiu, que é o caso
        // que ela existe pra cobrir.
        //
        // Gate opt-in por agente: default OFF, não muda nada pra quem não pediu.
        const fuCfg = config.follow_up_config as FollowUpConfig | undefined;
        const plannedMax = plannedFollowUpCount(fuCfg);
        if (fuCfg?.disqualify_after_final && plannedMax > 0 && followUp.attempt_number >= plannedMax) {
          await disqualifyAfterFinalFollowUp({
            supabase,
            agentId: followUp.agent_id,
            locationId: followUp.location_id,
            companyId: location.company_id,
            contactId: followUp.contact_id,
            conversationId: (convState as { conversation_id?: string } | null)?.conversation_id || "",
            channel,
            automations: config.automations,
            triggeredAutomations: (convState as { triggered_automations?: unknown } | null)?.triggered_automations,
          });
        }
      } else if (aiDecidedSkip) {
        // A IA leu o contexto e decidiu que NÃO vale follow-up agora (lead adiou
        // "volto semana que vem", recusou, ou a última msg foi nossa). Cancela ESTE
        // toque (os próximos da sequência re-avaliam quando chegarem) + audita.
        await supabase.from("scheduled_followups").update({ status: "cancelled" }).eq("id", followUp.id);
        await supabase.from("execution_log").insert({
          agent_id: followUp.agent_id,
          conversation_id: (convState as { conversation_id?: string } | null)?.conversation_id || "",
          contact_id: followUp.contact_id,
          location_id: followUp.location_id,
          action_type: "followup_skipped",
          action_payload: { attempt_number: followUp.attempt_number, reason: "ai_decided_no_followup" },
          success: true,
        });
      } else {
        // Sem texto e sem decisão explícita de skip (custom_message vazio ou
        // geração sem message recuperável): mantém comportamento anterior — marca
        // sent pra não reprocessar em loop.
        await supabase.from("scheduled_followups").update({ status: "sent" }).eq("id", followUp.id);
        sent++;
      }
    } catch (error) {
      console.error("Erro no follow-up:", error);
      // F49 (review 2026-06-05): falha do runner não pode ser silenciosa.
      reportError({
        title: "Follow-up runner: falha ao processar/enviar",
        feature: "followup-runner",
        severity: "medium",
        error,
        metadata: {
          followUpId: followUp.id,
          contactId: followUp.contact_id,
          locationId: followUp.location_id,
          attempt: followUp.attempt_number,
        },
      });
      await supabase.from("scheduled_followups").update({ status: "failed" }).eq("id", followUp.id);
      errors++;
    }
  }

  // MC-1: budget estourou → devolve as rows AINDA NÃO INICIADAS pra 'pending'
  // (o próximo tick continua de onde parou; nada fica zumbi).
  if (budgetExceededAt >= 0) {
    const untouchedIds = pending.slice(budgetExceededAt).map((f) => f.id);
    if (untouchedIds.length > 0) {
      await supabase
        .from("scheduled_followups")
        .update({ status: "pending" })
        .in("id", untouchedIds)
        .eq("status", "processing");
      console.warn(
        `[followup] time-budget de ${BUDGET_MS}ms estourado — ${untouchedIds.length} row(s) devolvida(s) pra pending.`,
      );
    }
  }

  return { sent, errors };
}
