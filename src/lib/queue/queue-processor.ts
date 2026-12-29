import { createAdminClient } from "@/lib/supabase/admin";
import { COM_O_LEAD_ESPERANDO, GHLClient } from "@/lib/ghl/client";
import { buildSystemPrompt, buildRuntimeContext, buildResponseJsonSchema } from "@/lib/ai/sales-prompt-builder";
import { formatAvailableSlots, filterSlotsToBusinessHours } from "@/lib/ai/slots-format";
import { extractSlotIsoList } from "@/lib/ai/slot-guard";
import { extractAiSentTexts, extractAiSentIds, decidirPausaPeloHistorico, precisaDeMaisHistorico, equipeAntesDaIa, JANELA_DIALOGO_MS } from "@/lib/queue/human-takeover";
import { assembleSystemPrompt, isUnifiedMotorEnabled, templateKeyForAgentType } from "@/lib/agent-platform/assembler";
import { processWithAI } from "@/lib/ai/openai-client";
import type { ImageInput, ConversationTurn } from "@/lib/ai/openai-client";
import { compressHistory } from "@/lib/ai/history-compressor";
import { executeActions, findExistingAppointment } from "@/lib/ai/action-executor";
// H103 (2026-10-09): remarcação depois que a equipe assume.
import {
  remarcacaoHabilitada,
  detectarPedidoDeRemarcacao,
  avaliarPreGate,
  confirmarEntrada,
  separarTextoDoLead,
  falaDaReuniao,
  reuniaoEmBreve,
  restringirAcoes,
  rotuloReuniao,
  rotuloFuso,
  ultimaSaidaHumanaEm,
  ultimasSaidas,
  prepararRespostaDaRemarcacao,
  type ModoRemarcacao,
  type PedidoDeRemarcacao,
} from "@/lib/queue/remarcacao-pos-handoff";
import {
  abrirJanelaDeRemarcacao,
  fecharJanelaDeRemarcacao,
  avisarEquipeDaRemarcacao,
} from "@/lib/queue/remarcacao-io";
import { evaluateLeadSilence } from "@/lib/ai/lead-silence";
import { resolveForbiddenTerms } from "@/lib/ai/outbound-sanitizer";
import { transcribeAudioFromUrlVerbose } from "@/lib/ai/audio-transcriber";
import { slotWindowDays } from "@/lib/queue/slot-window";
import { antecedenciaMinima, filtrarAntecedencia, ofereceQuantoAntes } from "@/lib/queue/quanto-antes";
import { horariosJaOferecidos, montarQuantoAntes, ordemLidaPeloLead } from "@/lib/queue/slot-offer-guard";
import { estadoColetado, fusoDaConversa, fusoParaGravar, gravaFusoNoContato, gravarFusoDoContato, type FusoDaConversa, type LugarDoLead } from "@/lib/queue/fuso-do-contato";
import { alertarAtendimento, type MotivoAlerta } from "@/lib/queue/alerta-atendimento";

/**
 * H83 — o catch do laço de grupos não tem a config do agente em mãos (o erro
 * pode ter acontecido ANTES de carregá-la). Busca aqui, fail-soft.
 */
async function alertarTurnoFalhou(
  supabase: ReturnType<typeof createAdminClient>,
  agentId: string,
  locationId: string,
  contactId: string,
  erro: unknown,
): Promise<void> {
  try {
    const { data } = await supabase
      .from("agent_configs")
      .select("notifications")
      .eq("agent_id", agentId)
      .maybeSingle();
    if (!data) return;
    await alertarAtendimento({
      agentId,
      locationId,
      contactId,
      motivo: "turno_falhou",
      detalhe: "A mensagem dele chegou, mas a IA não conseguiu processar e o lead ficou sem resposta.",
      config: data,
    });
  } catch {
    /* observabilidade best-effort */
  }
}

/**
 * `post_booking.behavior = "stop_and_handoff"` quer dizer "depois de agendar, a
 * IA para e passa pra um humano". Isso era só uma frase no prompt — o modelo lia
 * no turno do agendamento e esquecia no seguinte.
 *
 * Fix bug observado em prod 2026-08-07 (caso Liberty Financial): decide de forma
 * determinística se este turno deve pausar a IA pro contato. A checagem de que o
 * agendamento REALMENTE aconteceu fica com o chamador (consulta ao
 * execution_log) — aqui só a política, pra ser testável sem banco.
 *
 * `jaPausado` evita reescrever o carimbo a cada turno (mesma lição do H52: pausa
 * que se renova sozinha vira pausa permanente).
 */
export function devePausarAposAgendamento(p: {
  finalStatus: string;
  behavior?: string;
  jaPausado: boolean;
}): boolean {
  if (p.jaPausado) return false;
  if (p.behavior !== "stop_and_handoff") return false;
  return p.finalStatus === "booked";
}

/**
 * Rótulo cru de nota de voz que o WhatsApp/Spark Leads coloca no corpo da
 * mensagem quando o lead manda áudio. Ex: "🎤 Mensagem de voz (0:17)".
 * (O formato antigo "[audio: url]" já era tratado na agregação.)
 */
const ROTULO_NOTA_DE_VOZ = /^\s*(?:🎤\s*)?(?:mensagem de voz|voice message|audio message)\b.*$/gim;

/** Marca o texto de um áudio que a gente REALMENTE transcreveu (turno e histórico). */
export const PREFIXO_AUDIO_TRANSCRITO = "[Áudio do contato, transcrito]";

/**
 * O que o histórico mostra pra um áudio cujo texto a gente não tem mais (áudio
 * anterior ao fix, ou transcrição que falhou na época).
 *
 * H73: NUNCA deixar o rótulo cru do WhatsApp ("🎤 Mensagem de voz (0:17)")
 * chegar ao modelo. Ele lê isso como "existe uma mídia aqui que eu não
 * consigo abrir" e passa a se declarar incapaz de ouvir áudio — inclusive no
 * turno atual, que veio transcrito. Placeholder de mídia que sobrevive ao
 * processamento vira alucinação de incapacidade (mesma lição do H72).
 */
export const AUDIO_SEM_TEXTO_NO_HISTORICO =
  "[áudio que o contato mandou antes — já foi tratado na hora; não comente que não consegue ouvir]";

/**
 * Limpa rótulos crus de nota de voz do histórico que volta do Spark Leads,
 * trocando pelo texto transcrito quando a gente tem (mapa por id da mensagem)
 * e pelo aviso neutro quando não tem. PURO, exportado pra teste.
 */
export function limpaRotulosDeAudioNoHistorico(
  body: string,
  transcricao?: string,
): string {
  if (transcricao) return transcricao;
  ROTULO_NOTA_DE_VOZ.lastIndex = 0;
  if (!ROTULO_NOTA_DE_VOZ.test(body)) return body;
  ROTULO_NOTA_DE_VOZ.lastIndex = 0;
  return body.replace(ROTULO_NOTA_DE_VOZ, AUDIO_SEM_TEXTO_NO_HISTORICO).trim();
}

/**
 * Troca o rótulo cru do áudio pelo TEXTO dele dentro do corpo agregado do turno.
 *
 * Fix bug observado em prod 2026-08-06 (caso Márcia/Five Star): a transcrição
 * era anexada DEPOIS do rótulo, então o modelo lia "🎤 Mensagem de voz (0:17)"
 * na primeira linha e respondia "não deu pra ouvir seu áudio" mesmo com o texto
 * logo abaixo. Substituindo o rótulo, o modelo nunca vê um marcador de áudio
 * ilegível pra um áudio que a gente REALMENTE transcreveu.
 *
 * Tenta primeiro casar o corpo exato daquela mensagem; se ele não estiver no
 * agregado (mensagem só-mídia, corpo vazio, formato novo), cai pro regex do
 * rótulo; se ainda assim não achar, anexa (comportamento antigo, nunca perde
 * a transcrição). Puro e exportado pra teste.
 */
export function substituirRotuloDeAudio(
  corpoAgregado: string,
  corpoDaMensagem: string,
  substituto: string,
): string {
  const agregado = corpoAgregado || "";
  const cru = (corpoDaMensagem || "").trim();

  if (cru && agregado.includes(cru)) {
    return agregado.replace(cru, substituto);
  }
  ROTULO_NOTA_DE_VOZ.lastIndex = 0;
  if (ROTULO_NOTA_DE_VOZ.test(agregado)) {
    ROTULO_NOTA_DE_VOZ.lastIndex = 0;
    let trocou = false;
    return agregado.replace(ROTULO_NOTA_DE_VOZ, () => {
      if (trocou) return "";
      trocou = true;
      return substituto;
    });
  }
  return [agregado, substituto].filter(Boolean).join("\n");
}
import { processMediaAttachments, type ProcessedMedia } from "@/lib/ai/media-processor";
import type { MediaAttachment } from "@/lib/ai/media-extractor";
import { scheduleFollowUps } from "@/lib/queue/follow-up-scheduler";
import { generateSummaryNote } from "@/lib/queue/summary-note-generator";
import { trackAndCharge } from "@/lib/billing/charge";
import { pickTriggeredDataFieldRules, executeReactionRules } from "@/lib/ai/reaction-engine";
import { pickAgentActivatedRules } from "@/lib/queue/agent-activated-automation";
import {
  checkContactMatchesTargeting,
  checkContactExclusion,
  normalizeTargeting,
} from "@/lib/queue/targeting";
// H88 rodada 2 (caso Alves Cury): 3ª ocorrência da mesma pergunta no turno é
// bloqueada — regra de prompt não segurou (juiz venda-evasiva 31/08).
import { recadoDeRepeticao, stripRepeatedAsks, turnRepeatVerdict } from "@/lib/queue/followup-repeat-guard";
import { isChatMessageType, isHumanOutboundSource } from "@/lib/ghl/message-sources";
import { canalHabilitado } from "@/lib/ghl/channel";
import type { TargetingRules } from "@/types/agent";
// F27.D (Pedro 2026-05-29): detecção de trigger reativo (msg sintética
// enfileirada pelo reactive-trigger.ts quando tag/stage muda no GHL).
import { isReactiveTriggerBody, parseTriggerBody } from "@/lib/account-assistant/proactive/reactive-trigger";
import { isAdContextBody } from "@/lib/queue/ad-context";
// F59 (Fix bug observado em prod 2026-06-04): rede de segurança contra
// cold-start quando o fetch de histórico do Spark Leads falha/vem vazio.
import { reconstructHistoryFromDb } from "@/lib/queue/history-fallback";
import { reportError } from "@/lib/admin-signals/report-error";
import { normalizePhone, resolveLocationDefaultCountry } from "@/lib/account-assistant/identity";
// F37 (Pedro 2026-05-29): Lead awareness + handoff inteligente.
import { loadLeadHistory, invalidateLeadHistoryCache } from "@/lib/queue/lead-history";
import { aplicarGuardasDeAgenda } from "@/lib/queue/agenda-guard";
import { deDataAmericana, formatoDataDoAgente } from "@/lib/queue/data-americana";
import { horarioLivreDoLead } from "@/lib/queue/horario-do-lead";
import { agruparFalas } from "@/lib/queue/escolha-de-horario";
import { agendaComAusencia, falasDaConversa, type AgendaComAusencia } from "@/lib/queue/ausencia-io";
import { tirarLinkRepetido } from "@/lib/queue/link-repeat-guard";
import { tirarEcoDoInicio } from "@/lib/queue/eco-guard";
import { falaSobreOLead, tirarMetaLinguagem } from "@/lib/queue/meta-guard";
import { fusoDoEstado, fusoNaFalaDoLead, leadEmOutroFuso } from "@/lib/queue/lead-timezone";
import { evaluateShouldRespond } from "@/lib/queue/should-respond";
import { getLocationToken } from "@/lib/ghl/auth";
import { CrmForaDoArError, ehCrmForaDoAr, LIMITE_DA_LEITURA_MS, motivoDaQueda } from "@/lib/ghl/crm-fora";
import { criarConferenciaDoCrm, equipeRespondeuNaEspera, espalhar, horaDoTurnoAtrasado, proximaTentativa } from "@/lib/queue/espera-crm";
import { notifyRepViaSparkbot, notifyAutoPauseToRep } from "@/lib/queue/handoff-notify";
import { getLeadHistoryConfig, getHandoffPolicy, esperaDepoisDaEquipeMin } from "@/types/agent";
import { regraQueDesliga, descreveRegra } from "@/lib/queue/deactivation";
import {
  deveIniciarFollowUpsNaEntrada,
  etiquetaAbreEntrada,
  deveSilenciarEntrada,
  entradaJaPassouPeloGate,
  entradaVaiPelaAutomacao,
  etiquetaDaEntrada,
  loteTemMensagemDoLead,
} from "@/lib/queue/entry-by-automation";
import { ultimaFalaNaConversa } from "@/lib/queue/conversa-anterior";
import {
  HOLD_REAVALIA_MS,
  decidirEspera,
  loteSoConfirma,
  deveCalarConfirmacaoDaBoasVindas,
  entradaTemRespostaDoLead,
  lerWelcomeFlow,
} from "@/lib/queue/boas-vindas";
import { agendaLiberadaPorEtiqueta, etiquetasDoContato } from "@/lib/queue/booking-tag-gate";
import type { FollowUpConfig } from "@/types/agent";
import type { DeactivationRule } from "@/types/agent";
import { notifyCriticalError } from "@/lib/utils/notify";
import { DeadlineExceededError, withDeadline } from "@/lib/utils/deadline";
import { withRetry } from "@/lib/utils/retry";
import type { GHLMessage } from "@/types/ghl";
import type { AutomationRule, TargetingRule, WorkingHoursConfig } from "@/types/agent";

export interface QueuedMessage {
  id: string;
  agent_id: string | null;
  location_id: string;
  contact_id: string;
  conversation_id: string;
  message_body: string;
  channel?: string;
  audio_url?: string | null;
  audio_mime_type?: string | null;
  media_attachments?: MediaAttachment[] | null;
  /** H90: quando a mensagem entrou na fila — o gate de entrada conta inbounds anteriores. */
  received_at?: string | null;
  /** inbound (lead), system (gatilho reativo) etc. O claim lê a linha inteira. */
  message_direction?: string | null;
  /** Id da mensagem no CRM (vazio no gatilho reativo). */
  ghl_message_id?: string | null;
}

export interface MessageGroup {
  agentId: string | null;
  locationId: string;
  contactId: string;
  conversationId: string;
  channel: string;
  messages: QueuedMessage[];
  aggregatedBody: string;
  processedMedia: ProcessedMedia[];
  // F27.D (Pedro 2026-05-29): se a entrada veio do reactive-trigger
  // (CONTACTTAGUPDATE / OPPORTUNITYSTAGEUPDATE), processamos como 1ª msg
  // proativa — sem histórico, sem audio, com instrução clara pro LLM.
  syntheticTrigger?: { kind: string; key: string; pipelineId?: string; origem?: string };
  // H61 (caso Five Star/Marcia 2026-08-01): turno cujo conteúdo é SÓ a mensagem
  // de contexto de anúncio (CTWA "📢 Veio de anúncio…", composta pelo gateway
  // no clique — o lead não digitou nada). Com suppress_ad_context_turn no
  // agente, o processGroup pula o turno (o workflow de welcome é dono do 1º
  // toque). Qualquer texto real/mídia do lead no grupo → false.
  adContextOnly?: boolean;
  /**
   * H114: o que o LEAD escreveu no lote (texto, placeholders de mídia e contexto
   * de anúncio), guardado mesmo quando o gatilho reativo troca o aggregatedBody
   * pela instrução proativa. Se o processGroup decidir que o lote é turno normal,
   * é isto que volta a ser o corpo do turno.
   */
  leadBody?: string;
  /** H114: o lote do lead tinha só o contexto de anúncio (mesma regra do adContextOnly). */
  leadSoAnuncio?: boolean;
  /** H141: este lead esperou o CRM voltar. Instante do primeiro adiamento. */
  esperandoCrmDesde?: Date;
  /** H141: começo da queda atual. Vazio quando o CRM já respondeu depois do último adiamento. */
  quedaDesde?: Date;
  /** H141: desde quando só o histórico não vem (o contato responde). */
  semHistoricoDesde?: Date;
  /** H141: neste turno só o histórico não veio. */
  soFaltouHistorico?: boolean;
}

/**
 * Agrupa as linhas da fila por (agente, contato). Sales e recrutamento NUNCA
 * se misturam, mesmo quando o mesmo contato falou com os dois.
 *
 * H114: o gatilho reativo entra sem conversa e com o canal padrão (SMS, que na
 * Alves Cury é o provedor custom que espelha no WhatsApp). Se a mensagem real
 * do lead cai no mesmo lote, o turno responde na conversa e no canal DELE.
 * Antes, a 1ª linha do lote mandava, e a 1ª era o gatilho.
 */
export function agruparMensagensDaFila(pendingMessages: QueuedMessage[]): Map<string, MessageGroup> {
  const groups = new Map<string, MessageGroup>();
  for (const msg of pendingMessages) {
    const key = `${msg.agent_id || msg.location_id}:${msg.contact_id}`;
    if (!groups.has(key)) {
      groups.set(key, {
        agentId: msg.agent_id || null,
        locationId: msg.location_id,
        contactId: msg.contact_id,
        conversationId: msg.conversation_id,
        channel: msg.channel || "SMS",
        messages: [],
        aggregatedBody: "",
        processedMedia: [],
      });
    }
    const g = groups.get(key)!;
    g.messages.push(msg);
    if (!g.conversationId && msg.conversation_id) g.conversationId = msg.conversation_id;
    if (msg.message_direction === "inbound" && msg.channel) g.channel = msg.channel;
  }
  return groups;
}

/** Primeira e última mensagem do lote (o gatilho sintético conta: ele também esperou). */
function limitesDoLote(group: MessageGroup): { primeira: Date; ultima: Date } {
  const ms = group.messages.map((m) => Date.parse(String(m.received_at))).filter((n) => !Number.isNaN(n));
  const agora = Date.now();
  return { primeira: new Date(ms.length ? Math.min(...ms) : agora), ultima: new Date(ms.length ? Math.max(...ms) : agora) };
}

/**
 * H141: este lead já esperou o CRM voltar? Anota no lote o primeiro adiamento e o começo da queda
 * atual. A queda recomeça do zero quando o CRM respondeu no meio (`crm_fora_guardado`): sem isso,
 * quem ficou guardado na sexta para a segunda era dispensado no primeiro tropeço da segunda.
 */
async function anotarEspera(
  supabase: ReturnType<typeof createAdminClient>,
  group: MessageGroup,
): Promise<void> {
  const { data } = await supabase
    .from("execution_log")
    .select("action_type, created_at, action_payload")
    .eq("location_id", group.locationId)
    .eq("contact_id", group.contactId)
    .in("action_type", ["crm_fora_adiado", "crm_fora_guardado"])
    .eq("success", true) // é o que faz a consulta usar o índice idx_exec_log_contact_action
    .gte("created_at", limitesDoLote(group).primeira.toISOString())
    .order("created_at", { ascending: true })
    .limit(1000); // quase sempre 1 a 3; 48 h oscilando a cada volta da fila são umas 600
  const linhas = (data as Array<{ action_type: string; created_at: string; action_payload: { so_historico?: boolean } | null }> | null) ?? [];
  if (linhas.length === 0) return;
  group.esperandoCrmDesde = new Date(linhas[0].created_at);
  const guardado = linhas.map((l) => l.action_type).lastIndexOf("crm_fora_guardado");
  const destaQueda = linhas.slice(guardado + 1);
  const ultima = destaQueda[destaQueda.length - 1];
  group.quedaDesde = destaQueda[0] && new Date(destaQueda[0].created_at);
  // Cada linha é uma mudança, então a última diz o que falta agora e desde quando. Valer a primeira
  // fazia os 5 minutos do histórico já terem vencido na volta de uma queda inteira que veio depois.
  group.semHistoricoDesde = ultima?.action_payload?.so_historico ? new Date(ultima.created_at) : undefined;
}

/**
 * H141: o lead voltou a escrever enquanto esta mensagem esperava o CRM, e a IA já respondeu a
 * mensagem mais nova. Acontece na conta com mais de uma IA: a mensagem da queda ficou guardada na
 * fila de uma, e a nova entrou pela outra. Devolve a hora da resposta.
 *
 * Só conta resposta a uma mensagem MAIS NOVA que as deste lote. Comparar com a hora do envio e nada
 * mais erraria: o turno anterior pode terminar de falar depois que a pergunta nova chegou, e aquela
 * resposta não é para ela.
 */
async function respondidoNaEspera(
  supabase: ReturnType<typeof createAdminClient>,
  group: MessageGroup,
): Promise<string | undefined> {
  const { data: novas } = await supabase
    .from("message_queue")
    .select("received_at")
    .eq("location_id", group.locationId)
    .eq("contact_id", group.contactId)
    .eq("status", "completed")
    .gt("received_at", limitesDoLote(group).ultima.toISOString())
    .order("received_at", { ascending: true })
    .limit(1);
  const maisNova = (novas as Array<{ received_at: string }> | null)?.[0]?.received_at;
  if (!maisNova) return undefined;
  const { data: envios } = await supabase
    .from("execution_log")
    .select("created_at")
    .eq("location_id", group.locationId)
    .eq("contact_id", group.contactId)
    .eq("action_type", "send_message")
    .eq("success", true)
    .gt("created_at", maisNova)
    .order("created_at", { ascending: true })
    .limit(1);
  return (envios as Array<{ created_at: string }> | null)?.[0]?.created_at;
}

/**
 * H141: devolve o lead para a fila até o CRM voltar, sem gastar as 3 repetições dos turnos que
 * falham. Registra quando a queda começa e quando muda o que está fora, tudo ou só o histórico
 * (`crm_fora_adiado`): para saber quem esperou, conte contatos, e não linhas. Depois de 48 h sem CRM,
 * sai da fila com registro e sinal.
 */
async function adiarPorCrmFora(
  supabase: ReturnType<typeof createAdminClient>,
  group: MessageGroup,
  motivo: string,
): Promise<void> {
  const ids = group.messages.map((m) => m.id);
  if (!group.esperandoCrmDesde) await anotarEspera(supabase, group);
  const linha = {
    agent_id: group.agentId,
    location_id: group.locationId,
    contact_id: group.contactId,
    conversation_id: group.conversationId,
  };

  let quando = proximaTentativa((group.soFaltouHistorico ? group.semHistoricoDesde : group.quedaDesde) ?? null);
  if (!quando) {
    // retry_count no teto: a repetição de sempre não traz de volta quem já saiu por aqui.
    await supabase.from("message_queue").update({ status: "failed", retry_count: 3 }).in("id", ids).eq("status", "processing");
    await supabase.from("execution_log").insert({
      ...linha, action_type: "crm_fora_desistiu", success: false, error_message: motivo,
      action_payload: { mensagens: ids.length, esperando_desde: group.esperandoCrmDesde?.toISOString() ?? null },
    });
    reportError({
      title: "Fila: lead saiu sem resposta depois de 48 h com o CRM fora do ar",
      feature: "fila-crm-fora",
      severity: "high",
      description: motivo,
      metadata: { locationId: group.locationId, contactId: group.contactId, agentId: group.agentId },
    });
    return;
  }

  // O lead escreveu enquanto este turno rodava? O webhook junta as mensagens pendentes, mas não
  // enxerga a que está em processamento: a nova seria respondida sozinha e esta sairia depois, em
  // dobro. Vai na mesma hora da nova, e as duas viram um turno só.
  if (group.agentId) {
    const { data: novas } = await supabase
      .from("message_queue")
      .select("process_after")
      .eq("location_id", group.locationId)
      .eq("contact_id", group.contactId)
      .eq("agent_id", group.agentId)
      .eq("status", "pending")
      .order("process_after", { ascending: false })
      .limit(1);
    const daNova = Date.parse(String((novas as Array<{ process_after: string }> | null)?.[0]?.process_after));
    if (daNova < quando.getTime()) quando = new Date(daNova);
  }

  const { error } = await supabase
    .from("message_queue")
    .update({ status: "pending", process_after: quando.toISOString() })
    .in("id", ids)
    .eq("status", "processing");
  if (error) {
    // Continua em 'processing': o reaper devolve em 5 min (ou o finally do laço marca 'failed' e
    // a repetição de sempre cobre). Em nenhum dos dois o lead some.
    console.error(`[Processor] H141: falha ao devolver ${ids.length} msg(s) para a fila: ${error.message}`);
    return;
  }
  console.warn(`[Processor] H141: CRM fora do ar, contact=${group.contactId} volta para a fila até ${quando.toISOString()} (${motivo.slice(0, 120)})`);
  const jaRegistrado = group.soFaltouHistorico ? group.semHistoricoDesde : group.quedaDesde && !group.semHistoricoDesde;
  if (jaRegistrado) return;
  const { error: logErr } = await supabase.from("execution_log").insert({
    ...linha, action_type: "crm_fora_adiado", success: true,
    action_payload: { motivo, mensagens: ids.length, proxima_tentativa: quando.toISOString(), ...(group.soFaltouHistorico && { so_historico: true }) },
  });
  if (logErr) console.warn("[Processor] falha ao auditar H141:", logErr.message);
}

/**
 * Processa todas as mensagens prontas na fila.
 *
 * H12 (review 2026-04-28): reaper inline. Antes deste fix, msgs em
 * `status='processing'` ficavam órfãs se o processo morresse (timeout
 * Vercel, SIGKILL, lambda restart) — `finally` não roda em todos cenários.
 * Agora antes de claimar novas, resetamos `processing` > 5min pra pending.
 *
 * H11 (review 2026-04-28): `LIMIT 100` por chamada. O atomic claim em
 * UPDATE...RETURNING garante que mesmo com 60 workers concorrentes (1 por
 * webhook), cada msg é claimada por UM só. Workers que não conseguem
 * claimar nada retornam imediatamente com {processed:0, errors:0}.
 */
export async function processMessageQueue(opts?: {
  /**
   * Teto de tempo REAL do lote (H94). Sem ele o laço de grupos roda até a
   * lambda morrer — e as mensagens que ela já tinha claimado ficam presas em
   * 'processing' até o reaper, 5 min depois.
   */
  orcamentoMs?: number;
}): Promise<{
  processed: number;
  errors: number;
  devolvidas?: number;
  /** H141: mensagens que voltaram para a fila porque o CRM está fora do ar. */
  adiadas?: number;
}> {
  const supabase = createAdminClient();
  let processed = 0;
  let errors = 0;
  let devolvidas = 0;
  let adiadas = 0;

  // H94 (2026-09-21): o claim pega até 100 mensagens da FROTA INTEIRA, mas um
  // turno custa ~6s (p90 8,4s) e a lambda tem 35s. Ou seja: claimamos dezenas
  // de grupos sabendo que só dá pra atender uns 4. Os outros ficavam pendurados
  // em 'processing' até o reaper — 5 min de espera por ciclo, e o ciclo se
  // repete. Medido na conta da Marina: 567 mensagens órfãs em 3 dias e leads
  // esperando de 3 a 5 HORAS, com a mediana da conta em 0,3 min.
  //
  // A correção não é claimar menos (isso quebraria a ordem FIFO entre contas):
  // é DEVOLVER na hora o que não vai dar tempo de atender. Devolvida volta como
  // 'pending' já elegível, então o próximo tick (10s) pega — 5 min viram 10s.
  const fimDoLote = opts?.orcamentoMs ? Date.now() + opts.orcamentoMs : null;
  /** Reserva pra UM turno: p95 medido é 9,5s. Abaixo disso não começa outro. */
  const RESERVA_TURNO_MS = 12_000;

  // 0. Reaper: reseta msgs órfãs em "processing" > 5 min. Se o processo que
  // claimou morreu, essa janela é o teto de delay antes de a msg voltar pra
  // fila e ser processada de novo. Pode causar processamento duplo se a msg
  // FOI processada mas o lambda morreu antes do UPDATE final — aceitável vs
  // perda total. Idempotência via ghl_message_id UNIQUE evita double-send.
  const reaperCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { data: orphans } = await supabase
    .from("message_queue")
    .update({ status: "pending" })
    .eq("status", "processing")
    .lt("updated_at", reaperCutoff)
    .select("id");
  if (orphans && orphans.length > 0) {
    // H92 (2026-09-18): o reaper era console.warn — invisível. Órfã em
    // 'processing' é a assinatura de lambda morta no meio do lote, e foi o que
    // escondeu por semanas a cauda de leads esperando horas (p90 de 46min na
    // Horizon). Agora vira linha de auditoria, que é o que permite responder
    // "por que esse lead demorou" sem adivinhação.
    console.warn(`[Processor] Reaped ${orphans.length} orphan 'processing' messages`);
    try {
      await supabase.from("execution_log").insert({
        agent_id: null,
        location_id: "system",
        contact_id: "system",
        action_type: "queue_orphans_reaped",
        action_payload: { count: orphans.length, cutoff_min: 5 },
        success: true,
      });
    } catch { /* auditoria best-effort */ }
  }

  // 1. ATOMIC: Marcar como "processing" e retornar em uma operação
  // Isso evita race condition onde dois workers pegam a mesma mensagem
  const { data: pendingMessages, error: fetchError } = await supabase
    .from("message_queue")
    .update({ status: "processing" })
    .eq("status", "pending")
    .lte("process_after", new Date().toISOString())
    .select("*")
    .order("received_at", { ascending: true })
    .limit(100);

  // H92: o claim falhando era ENGOLIDO — `fetchError` caía no mesmo return
  // silencioso do "não tem nada pra fazer", então fila parada e fila vazia
  // eram indistinguíveis de fora. 4h de atraso não geraram um único alerta.
  if (fetchError) {
    console.error(`[Processor] CLAIM FALHOU: ${fetchError.message}`);
    notifyCriticalError({
      locationId: "system",
      errorType: "queue_claim_failed",
      message: `Claim da fila falhou: ${fetchError.message}`,
    }).catch(() => {});
    return { processed: 0, errors: 1 };
  }
  if (!pendingMessages || pendingMessages.length === 0) {
    return { processed: 0, errors: 0 };
  }

  // 3. Agrupar por (agent_id, contact_id) — crucial: sales e recrutamento
  // NAO podem ser agrupados juntos mesmo quando o mesmo contato mandou
  // mensagem para os dois.
  const groups = agruparMensagensDaFila(pendingMessages as QueuedMessage[]);

  // MC-6 (review Marcia 2026-07-28): rajada de inbound virava turnos PARALELOS.
  // O debounce só empurra process_after de msgs 'pending'; msg que chega com um
  // turno do MESMO contato in-flight era claimada por outro worker e virava um
  // 2º turno → respostas empilhadas/contraditórias sem inbound entre elas (21
  // pares OUT-OUT <90s em 7d; "Já agendei 9:00 AM" + "Vou agendar 2:00 PM").
  // Fix: se o par (agent,contact) tem OUTRA row 'processing' recente (turno
  // in-flight de outro claim), devolvemos o grupo pra 'pending' com +30s — a
  // msg é absorvida num único turno seguinte, já com o histórico do turno que
  // terminou. Latência extra de até ~30s só pra quem digitou durante um turno.
  if (groups.size > 0) {
    const claimedIds = new Set(pendingMessages.map((m) => m.id as string));
    const contactIds = [...new Set(pendingMessages.map((m) => m.contact_id as string))];
    const { data: inFlightRows } = await supabase
      .from("message_queue")
      .select("id, agent_id, contact_id")
      .eq("status", "processing")
      .in("contact_id", contactIds)
      .gt("updated_at", reaperCutoff); // órfãs velhas não contam (reaper resolve)
    const inFlightPairs = new Set<string>();
    for (const r of inFlightRows || []) {
      const row = r as { id: string; agent_id: string | null; contact_id: string };
      if (claimedIds.has(row.id)) continue; // nossas próprias rows não são "in-flight"
      inFlightPairs.add(`${row.agent_id || ""}:${row.contact_id}`);
    }
    if (inFlightPairs.size > 0) {
      for (const [key, group] of Array.from(groups.entries())) {
        const pairKey = `${group.agentId || ""}:${group.contactId}`;
        if (!inFlightPairs.has(pairKey)) continue;
        const ids = group.messages.map((m) => m.id);
        await supabase
          .from("message_queue")
          .update({ status: "pending", process_after: new Date(Date.now() + 30_000).toISOString() })
          .in("id", ids)
          .eq("status", "processing");
        groups.delete(key);
        console.log(
          `[Processor] MC-6: turno in-flight pra contact=${group.contactId} — ${ids.length} msg(s) adiada(s) 30s pra absorção num turno único`,
        );
      }
    }
  }

  // Agregar bodies (texto puro + placeholders para midia). Audio e imagens
  // sao processados em processGroup onde temos acesso a config/toggles.
  for (const group of Array.from(groups.values())) {
    const parts: string[] = [];
    // H61: conta partes de contexto-de-anúncio × partes reais do lead. Só marca
    // adContextOnly quando o turno inteiro é o clique do anúncio (mídia e
    // qualquer texto digitado contam como real). O body do anúncio continua
    // entrando no aggregatedBody — com o gate OFF nada muda de comportamento.
    let adContextParts = 0;
    let realParts = 0;
    // F27.D: detecção de trigger reativo. Se QUALQUER msg do grupo é sintética,
    // tratamos o grupo todo como trigger (idempotência garante 1 por evento).
    for (const msg of group.messages) {
      const body = msg.message_body.trim();
      if (!body) continue;
      if (isReactiveTriggerBody(body)) {
        const parsed = parseTriggerBody(body);
        if (parsed) {
          group.syntheticTrigger = parsed;
        }
        continue;
      }
      if (isAdContextBody(body)) {
        adContextParts++;
        parts.push(body);
        continue;
      }
      realParts++;
      if (body.startsWith("[audio")) {
        parts.push("[O contato enviou um audio]");
      } else if (body === "[media]") {
        parts.push("[O contato enviou um arquivo/imagem]");
      } else {
        parts.push(body);
      }
    }
    // Áudio/mídia com body vazio não passa pelo loop acima — checa cru pra não
    // engolir um turno que tem voz/imagem real do lead junto do clique.
    const hasRawMedia = group.messages.some(
      (m) => !!m.audio_url || (Array.isArray(m.media_attachments) && m.media_attachments.length > 0),
    );
    // H102: o gatilho de lead novo pode ter sido ADIADO pro expediente do agente,
    // e o lead que escreveu nesse meio-tempo cai no MESMO grupo (o inbound dele
    // também esperou o expediente). O gatilho não pode engolir o que ele disse:
    // vira turno normal, respondendo à mensagem real. Só pra lead novo — os
    // gatilhos antigos (tag/campo/movimentação) seguem como sempre foram.
    if (group.syntheticTrigger?.origem === "opportunity_create" && (realParts > 0 || hasRawMedia)) {
      group.syntheticTrigger = undefined;
    }
    group.leadBody = parts.join("\n");
    group.leadSoAnuncio = adContextParts > 0 && realParts === 0 && !hasRawMedia;
    group.adContextOnly = adContextParts > 0 && realParts === 0 && !hasRawMedia && !group.syntheticTrigger;
    if (group.syntheticTrigger) {
      // Substitui aggregatedBody por instrução clara que o LLM lê como "primeira
      // mensagem proativa". O sales-prompt-builder usa isso como user input.
      const t = group.syntheticTrigger;
      // H102: lead novo não leva o id da etapa (é um UUID que não diz nada ao
      // modelo) nem a palavra "formulário" — a oportunidade pode ter sido criada
      // à mão por alguém da equipe, e "vi que você preencheu" seria inventado.
      const eventDesc =
        t.kind === "tag_added"
          ? `O contato acabou de receber a tag "${t.key}" no Spark Leads`
          : t.kind === "stage_changed" && t.origem === "opportunity_create"
            ? `O contato acabou de chegar como lead novo`
          : t.kind === "stage_changed"
            ? `O contato acabou de entrar na etapa "${t.key}" do funil${t.pipelineId ? ` (pipeline ${t.pipelineId})` : ""}`
            : t.kind === "custom_field_changed"
              ? `O contato acabou de ser ativado para atendimento no Spark Leads`
              : `Evento ${t.kind}: ${t.key}`;
      group.aggregatedBody =
        `[GATILHO REATIVO — sem mensagem do contato. ${eventDesc}. ` +
        `Inicie uma conversa proativa coerente com o propósito do agente. ` +
        `Cumprimente, mencione o motivo do contato (sem citar "tag" ou "funil" diretamente — fale natural), ` +
        `e conduza pra próxima etapa do seu objetivo (qualificar/agendar/etc).]`;
    } else {
      group.aggregatedBody = parts.join("\n");
    }
  }

  // 4. Processar cada grupo
  // H2 (review 2026-04-28): cada grupo é INDEPENDENTE — antes deste fix,
  // o `finally` marcava status do grupo atual baseado em contadores GLOBAIS
  // `errors > processed`, o que dava status errado quando 1 dos N grupos
  // falhava (podia marcar "completed" de grupos que falharam ou "failed" de
  // grupos que passaram). Agora rastreamos sucesso por-grupo.
  const grupos = Array.from(groups.values());

  /**
   * Devolve grupos ainda não atendidos pra 'pending' já elegíveis (H94).
   * É o oposto de deixar morrer em 'processing': lá são 5 min até o reaper,
   * aqui são os 10s do próximo tick.
   */
  const devolverGrupos = async (resto: typeof grupos): Promise<void> => {
    const ids = resto.flatMap((g) => g.messages.map((m) => m.id));
    if (!ids.length) return;
    const { error } = await supabase
      .from("message_queue")
      .update({ status: "pending", process_after: new Date().toISOString() })
      .in("id", ids)
      .eq("status", "processing");
    if (error) {
      // Não devolveu: o reaper ainda cobre em 5 min, mas é exatamente essa
      // espera que este bloco existe pra evitar — tem que gritar.
      console.error(`[Processor] H94: falha ao devolver ${ids.length} msg(s): ${error.message}`);
      notifyCriticalError({
        locationId: "system",
        errorType: "queue_devolucao_falhou",
        message: `Devolução do lote falhou: ${error.message}`,
      }).catch(() => {});
      return;
    }
    devolvidas += ids.length;
    console.warn(`[Processor] H94: ${ids.length} msg(s) devolvida(s) pra fila (${resto.length} grupos)`);
    try {
      await supabase.from("execution_log").insert({
        agent_id: null,
        location_id: "system",
        contact_id: "system",
        action_type: "queue_lote_devolvido",
        action_payload: { mensagens: ids.length, grupos: resto.length, processados: processed },
        success: true,
      });
    } catch { /* auditoria best-effort */ }
  };

  // H94 — trava anti-livelock. O orçamento pode nascer estourado (reaper +
  // claim + MC-6 lentos num pico). Se nesse caso devolvêssemos TUDO, o tick
  // seguinte reclamaria as mesmas mensagens e devolveria de novo, pra sempre —
  // a fila nunca andaria. Então garantimos SEMPRE ao menos um turno por lote e
  // liberamos o resto na hora: no pior caso uma única mensagem fica exposta ao
  // reaper, em vez de o lote inteiro.
  if (fimDoLote && grupos.length > 1 && Date.now() + RESERVA_TURNO_MS > fimDoLote) {
    await devolverGrupos(grupos.slice(1));
    grupos.length = 1;
  }

  // H141: sem o CRM nenhum turno termina (não lê o histórico nem envia), e vários acabavam como
  // "atendidos". Confere uma vez por conta neste lote, antes de gastar qualquer coisa.
  const crmFora = criarConferenciaDoCrm({
    empresaDaConta: async (locationId) => {
      const { data } = await supabase.from("locations").select("company_id").eq("location_id", locationId).maybeSingle();
      return (data as { company_id?: string | null } | null)?.company_id ?? null;
    },
    chaveDaConta: getLocationToken,
  });

  for (let i = 0; i < grupos.length; i++) {
    const group = grupos[i];

    // Acabou o orçamento no meio do lote: devolve o resto e sai. (i > 0 porque
    // o primeiro grupo já foi garantido pela trava anti-livelock acima.)
    if (i > 0 && fimDoLote && Date.now() + RESERVA_TURNO_MS > fimDoLote) {
      await devolverGrupos(grupos.slice(i));
      break;
    }

    const ids = group.messages.map((m) => m.id);
    // O turno normal roda em menos de um minuto e nem consulta: sozinha na fila, a mensagem adiada
    // volta em 60 s ou mais. Com outra chegando atrás, as duas saem na hora da nova.
    if (group.messages.length > 1 || Date.now() - limitesDoLote(group).primeira.getTime() >= 55_000) await anotarEspera(supabase, group);
    const queda = await crmFora(group.locationId);
    if (queda) {
      await adiarPorCrmFora(supabase, group, queda);
      adiadas += ids.length;
      continue;
    }

    let groupSucceeded = false;
    try {
      await processGroup(supabase, group);
      groupSucceeded = true;
      processed++;
    } catch (error) {
      if (error instanceof CrmForaDoArError) {
        // A chave vale, mas o CRM não respondeu ao turno. Nada saiu para o lead ainda (quem lança
        // este erro está antes da IA), então refazer mais tarde não repete mensagem.
        await adiarPorCrmFora(supabase, group, error.message);
        adiadas += ids.length;
        continue;
      }
      console.error(`[Processor] Erro grupo ${group.contactId}:`, error instanceof Error ? error.message : error);
      errors++;
      notifyCriticalError({
        locationId: group.locationId,
        agentId: group.agentId || undefined,
        contactId: group.contactId,
        errorType: "queue_processing_failure",
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => {});
      // H83: o sinal acima é TÉCNICO (vai pro painel de admin). Quem está com o
      // lead parado na mão é a operação do cliente — avisa quem cuida.
      if (group.agentId) {
        void alertarTurnoFalhou(supabase, group.agentId, group.locationId, group.contactId, error);
      }
    } finally {
      // SEMPRE marcar mensagens — evita orfãos em "processing"
      await supabase
        .from("message_queue")
        .update({ status: groupSucceeded ? "completed" : "failed" })
        .in("id", ids)
        .eq("status", "processing");
    }
  }

  // Retry: re-enqueue failed messages from last 2 hours (max 10 per cycle)
  // H141: as 2 h contam da falha (`updated_at`). Contando de quando a mensagem chegou, quem esperou
  // o expediente ou a volta do CRM tinha uma chance só: o modelo falhava uma vez às 9h e o lead das
  // 22h ficava sem resposta para sempre. Os 7 dias são para nunca acordar mensagem antiga.
  try {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const { data: failedMessages } = await supabase
      .from("message_queue")
      .select("id, retry_count, created_at")
      .eq("status", "failed")
      .gte("updated_at", twoHoursAgo)
      .gte("created_at", new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
      .lt("retry_count", 3)
      .order("created_at", { ascending: true })
      .limit(10);

    if (failedMessages && failedMessages.length > 0) {
      for (const msg of failedMessages) {
        const retryCount = (msg.retry_count || 0) + 1;
        // Exponential backoff: 1min, 5min, 15min
        const delayMinutes = retryCount === 1 ? 1 : retryCount === 2 ? 5 : 15;
        const processAfter = new Date(Date.now() + delayMinutes * 60 * 1000).toISOString();

        await supabase
          .from("message_queue")
          .update({
            status: "pending",
            retry_count: retryCount,
            process_after: processAfter,
          })
          .eq("id", msg.id);
      }
      console.log(`[Processor] Retried ${failedMessages.length} failed messages`);
    }
  } catch (retryError) {
    console.error("[Processor] Retry step failed:", retryError instanceof Error ? retryError.message : retryError);
  }

  return { processed, errors, devolvidas, adiadas };
}

/**
 * MC-3v2 (caso Alves Cury 2026-08-31): quando o targeting do agente da fila NÃO
 * casa, tenta os OUTROS agentes lead-facing ativos da location. Se um deles
 * casa (failMode closed — só match positivo re-roteia), as rows do grupo são
 * re-atribuídas pra ele com status pending e o turno roda na vez dele.
 *
 * Sem loop possível: só re-roteia pra agente cujas regras CASARAM — o gate dele
 * vai passar; e o gate atual só chegou aqui porque as regras DESTE não casam
 * (fail-open: erro de fetch nem chega no skip). Dedup extra de 10min por
 * contato cobre corrida de ticks.
 */
async function tentarReRotearTargeting(
  supabase: ReturnType<typeof createAdminClient>,
  group: MessageGroup,
  currentAgentId: string,
  companyId: string,
): Promise<string | null> {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: prev } = await supabase
    .from("execution_log")
    .select("id")
    .eq("location_id", group.locationId)
    .eq("contact_id", group.contactId)
    .eq("action_type", "targeting_reroute")
    .gte("created_at", cutoff)
    .limit(1);
  if (prev && prev.length > 0) return null;

  const { data: others } = await supabase
    .from("agents")
    .select("id, type, agent_configs(targeting_rules, enabled_channels)")
    .eq("location_id", group.locationId)
    .eq("status", "active")
    .in("type", ["sales_agent", "recruitment_agent", "custom_agent"])
    .order("created_at", { ascending: true });

  for (const cand of others || []) {
    const candidato = cand as { id: string; agent_configs: unknown };
    if (candidato.id === currentAgentId) continue;
    const cfg = (Array.isArray(candidato.agent_configs)
      ? candidato.agent_configs[0]
      : candidato.agent_configs) as {
      targeting_rules?: TargetingRules | null;
      enabled_channels?: string[] | null;
    } | null;
    const rules = cfg?.targeting_rules ?? null;
    if (!normalizeTargeting(rules)) continue; // catch-all não entra: o webhook já teria escolhido
    const canais = cfg?.enabled_channels || ["SMS", "WhatsApp"];
    if (group.channel && !canalHabilitado(group.channel, canais)) continue;
    const match = await checkContactMatchesTargeting(
      group.contactId,
      rules,
      companyId,
      group.locationId,
      { messageText: group.aggregatedBody, failMode: "closed" },
    );
    // H141: não deu para avaliar este agente. Seguir daqui calaria o lead com um "não" que ninguém deu.
    if (match.indisponivel) throw new CrmForaDoArError(match.reason || "regra não avaliada");
    if (!match.ok) continue;

    const ids = group.messages.map((m) => m.id);
    const nowIso = new Date().toISOString();
    const { error: moveErr } = await supabase
      .from("message_queue")
      .update({
        agent_id: candidato.id,
        status: "pending",
        process_after: new Date(Date.now() + 2000).toISOString(),
        updated_at: nowIso,
      })
      .in("id", ids);
    if (moveErr) return null;
    await supabase.from("execution_log").insert({
      agent_id: candidato.id,
      location_id: group.locationId,
      contact_id: group.contactId,
      conversation_id: group.conversationId,
      action_type: "targeting_reroute",
      action_payload: { from_agent: currentAgentId, moved_messages: ids.length },
      success: true,
    });
    return candidato.id;
  }
  return null;
}

async function processGroup(
  supabase: ReturnType<typeof createAdminClient>,
  group: MessageGroup
): Promise<void> {
  // Request ID único pra correlacionar todos os logs desta execução com o
  // execution_log, facilita debug de "por que o bot não respondeu" etc.
  const reqId = `req_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 8)}`;
  const log = (level: "log" | "warn" | "error", msg: string) => {
    console[level](`[Processor req=${reqId} contact=${group.contactId.substring(0, 8)}] ${msg}`);
  };
  log("log", `START agent=${group.agentId || "?"} msgs=${group.messages.length}`);

  // 1. Buscar o agente exato gravado na fila. Se agent_id existir,
  // carregamos diretamente por id — sem cair no fallback por location,
  // que misturaria sales com recrutamento. Se nao existir (linha
  // legada pre-migration 00013), usamos fallback por location mas
  // APENAS quando houver 1 agente ativo.
  let agentQuery;
  if (group.agentId) {
    agentQuery = supabase
      .from("agents")
      .select("*, agent_configs(*)")
      .eq("id", group.agentId)
      .eq("status", "active")
      .maybeSingle();
  } else {
    agentQuery = supabase
      .from("agents")
      .select("*, agent_configs(*)")
      .eq("location_id", group.locationId)
      .eq("status", "active")
      .in("type", ["sales_agent", "recruitment_agent", "custom_agent"])
      .limit(1)
      .maybeSingle();
  }
  const { data: agent } = await agentQuery;

  if (!agent) {
    log("log", "SKIP agent not found/inactive");
    return;
  }

  const config = Array.isArray(agent.agent_configs)
    ? agent.agent_configs[0]
    : agent.agent_configs;
  if (!config) {
    log("log", `SKIP no config for agent ${agent.id}`);
    return;
  }

  // H141: o CRM voltou e este lead ficou esperando na fila. Antes de gastar áudio, imagem e IA:
  // confere se ele já não foi respondido, confirma que o CRM responde de verdade (a chave pode valer
  // e o resto continuar fora) e respeita o horário (ninguém recebe resposta atrasada às 3 da manhã).
  if (group.esperandoCrmDesde) {
    const linha = { agent_id: agent.id, conversation_id: group.conversationId || "", contact_id: group.contactId, location_id: group.locationId, success: true };
    const respondidoEm = await respondidoNaEspera(supabase, group);
    if (respondidoEm) {
      log("log", `H141: o lead escreveu de novo e já foi respondido (${respondidoEm}), a mensagem da queda sai sem repetir`);
      // `ai_paused_skip` de propósito (e não um tipo novo): a medição de latência já conta esse tipo
      // como silêncio COM motivo.
      await supabase.from("execution_log").insert({
        ...linha,
        action_type: "ai_paused_skip",
        action_payload: { reason: "crm_fora_ja_respondido", respondido_em: respondidoEm, messages_swallowed: group.messages.length },
      });
      return;
    }

    const [{ data: conta }, { data: conversa }] = await Promise.all([
      supabase.from("locations").select("company_id, timezone").eq("location_id", group.locationId).maybeSingle(),
      supabase.from("conversation_state").select("collected_data").eq("agent_id", agent.id).eq("contact_id", group.contactId).maybeSingle(),
    ]);
    let cadastro: { state?: string | null; timezone?: string | null } = {};
    if (conta?.company_id) {
      try {
        const r = await withDeadline(
          new GHLClient(conta.company_id, group.locationId, COM_O_LEAD_ESPERANDO).get<{ contact?: typeof cadastro }>(`/contacts/${group.contactId}`),
          LIMITE_DA_LEITURA_MS,
          "contato",
        );
        cadastro = r?.contact ?? {};
      } catch (err) {
        if (ehCrmForaDoAr(err)) throw new CrmForaDoArError(motivoDaQueda(err));
      }
    }

    const { fuso } = fusoDaConversa(
      { dito: estadoColetado(conversa?.collected_data as Record<string, string> | null), doCadastro: cadastro.state ?? "", fusoDoContato: cadastro.timezone },
      "",
    );
    const volta = horaDoTurnoAtrasado({
      ultimaDoLead: limitesDoLote(group).ultima,
      expediente: (config as { working_hours?: WorkingHoursConfig | null }).working_hours,
      fuso: fuso?.tz ?? conta?.timezone,
      folgaMs: espalhar(group.contactId),
    });
    if (volta) {
      const { error: esperaErr } = await supabase
        .from("message_queue")
        .update({ status: "pending", process_after: volta.toISOString() })
        .in("id", group.messages.map((m) => m.id))
        .eq("status", "processing");
      if (!esperaErr) {
        log("log", `H141: o CRM voltou fora de hora, o turno sai em ${volta.toISOString()}`);
        await supabase.from("execution_log").insert({
          ...linha,
          action_type: "crm_fora_guardado",
          action_payload: { sai_em: volta.toISOString(), mensagens: group.messages.length },
        });
        return;
      }
      log("warn", `H141: não consegui guardar o turno para a hora certa, segue agora: ${esperaErr.message}`);
    }
  }

  // H114 (caso Alves Cury 03-04/11/2026, Ronaldo, Izolismaria, Sergio): gatilho
  // reativo e mensagem REAL do lead no mesmo lote. O gatilho agora espera a 1ª
  // mensagem (GATILHO_ESPERA_MS no reactive-trigger), então isso virou o caso
  // comum do lead de formulário. O F27.D tratava o lote inteiro como proativo e
  // ENGOLIA o que o lead escreveu; sem a espera, eram dois turnos e a mesma
  // pergunta duas vezes. Agora o lote é turno normal: responde o lead, com o
  // formulário dele no contexto. Agente com entrada pela automação segue no H113
  // (mais abaixo), que além disso cuida do silêncio da entrada.
  if (
    group.syntheticTrigger &&
    (config as { entry_by_automation?: boolean | null }).entry_by_automation !== true &&
    loteTemMensagemDoLead(group.messages, isReactiveTriggerBody)
  ) {
    const t = group.syntheticTrigger;
    log("log", `H114: gatilho (${t.kind}:${t.key}) e mensagem do lead no mesmo lote, o turno responde o lead`);
    const { error: mergeLogErr } = await supabase.from("execution_log").insert({
      agent_id: agent.id,
      conversation_id: group.conversationId,
      contact_id: group.contactId,
      location_id: group.locationId,
      action_type: "trigger_merged_with_lead_message",
      action_payload: { kind: t.kind, key: t.key, origem: t.origem ?? null },
      success: true,
    });
    if (mergeLogErr) console.warn("[Processor] falha ao auditar H114:", mergeLogErr.message);
    group.syntheticTrigger = undefined;
    group.aggregatedBody = group.leadBody ?? "";
    group.adContextOnly = !!group.leadSoAnuncio;
  }

  // Gate de handoff manual + fetch full convState for later use (conversationId cache, collected_data)
  const { data: convState, error: convStateErr } = await supabase
    .from("conversation_state")
    .select("*")
    .eq("agent_id", agent.id)
    .eq("contact_id", group.contactId)
    .maybeSingle();
  // H106 (bug observado em prod 2026-10-17, Alves Cury, lead Mara): o 3º turno
  // de uma conversa ativa em `trigger_once` gravou `targeting_skip` no mesmo
  // minuto de um timeout do banco (15:41:42 UTC, `queue_claim_failed`). O único
  // caminho no código pra isso é esta leitura voltar `data: null`: o supabase-js
  // não lança, o turno segue como 1º contato, o gate re-avalia "Por conta
  // propria" contra a frase do anúncio e a IA cala. Caso C8 do teste reproduz. Sem o estado não dá pra decidir nada (pausa, gate, contagem): o turno
  // falha e a fila tenta de novo (1, 5 e 15 min), como qualquer erro de turno.
  if (convStateErr) {
    throw new Error(`leitura do conversation_state falhou: ${convStateErr.message}`);
  }

  // H103 (2026-10-09, ticket #434 Alves Cury): a equipe assumiu, mas o lead pode
  // estar pedindo pra remarcar/desmarcar a reunião. Com o agente opt-in
  // (`reschedule_after_handoff`), esse turno segue em MODO REMARCAÇÃO em vez de
  // ser engolido; a pausa continua gravada e só esse assunto é tratado. A
  // confirmação (reunião futura neste calendário, humano não conduzindo agora)
  // vem depois do fetch do CRM, mais abaixo.
  let candidatoRemarcacao: {
    via: "pedido" | "janela";
    pedido: PedidoDeRemarcacao | null;
    pausaEm: string | null;
  } | null = null;
  const remarcacaoLigada = remarcacaoHabilitada(
    config as { reschedule_after_handoff?: boolean | null },
  );
  let motivoSemRemarcacao: string | null = null;

  if (convState?.ai_paused_at && remarcacaoLigada && !group.syntheticTrigger) {
    const pedido = detectarPedidoDeRemarcacao(group.aggregatedBody || "");
    const pre = avaliarPreGate({
      habilitado: true,
      motivoPausa: convState.ai_paused_reason,
      pedido,
      janelaAte: (convState as { reschedule_window_until?: string | null }).reschedule_window_until,
      agora: new Date(),
    });
    if (pre.candidato && pre.via) {
      candidatoRemarcacao = { via: pre.via, pedido, pausaEm: convState.ai_paused_at };
      log("log", `H103 candidato a remarcação (${pre.motivo}) na pausa ${convState.ai_paused_reason}`);
    } else {
      motivoSemRemarcacao = pre.motivo;
    }
  }

  if (convState?.ai_paused_at && !candidatoRemarcacao) {
    log("log", `SKIP IA pausada (${convState.ai_paused_reason || "manual"})`);
    // Observabilidade (Fix bug observado em prod 2026-06-18, caso Marina): esse
    // gate era o ÚNICO skip pré-targeting que NÃO logava — "agente mudo durante
    // pausa" ficava invisível no execution_log (foi o que escondeu a perda do
    // "Florida"). Agora audita. A RECUPERAÇÃO da msg engolida é feita no resume
    // via reenqueueInboundsSincePause (não revertemos pra pending aqui — evita
    // busy-loop de re-claim a cada tick enquanto a conversa segue pausada).
    // try/catch (review 2026-06-18): o insert de auditoria NÃO pode derrubar um
    // SKIP benigno — se lançasse, o grupo viraria 'failed' → reaper re-claima →
    // re-skip → loop de failed só por causa do log. Fail-soft.
    try {
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "ai_paused_skip",
        action_payload: {
          reason: convState.ai_paused_reason || "manual",
          messages_swallowed: group.messages.length,
          ...(motivoSemRemarcacao ? { reschedule_check: motivoSemRemarcacao } : {}),
        },
        success: true,
      });
    } catch { /* observabilidade best-effort */ }
    return;
  }

  // Wallet sem saldo (Pedro 2026-07-17, ultra-review P0-2): a location ficou
  // sem crédito → agentes lead-facing param de gastar LLM. O LEAD não recebe
  // aviso (mensagem de saldo é pro dono da conta, nunca pro cliente final); a
  // dona é avisada 1x/24h via SparkBot. Auditado em execution_log. Desbloqueio
  // automático quando a cobrança volta a passar (charge.ts).
  {
    const { isWalletBlocked, notifyWalletBlockOwnerOnce } = await import(
      "@/lib/billing/wallet-block"
    );
    if (await isWalletBlocked(group.locationId)) {
      log("log", `SKIP wallet sem saldo (location ${group.locationId})`);
      try {
        await supabase.from("execution_log").insert({
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId,
          action_type: "wallet_blocked_skip",
          action_payload: { messages_swallowed: group.messages.length },
          success: true,
        });
      } catch { /* observabilidade best-effort */ }
      // H52 R2: await (não fire-and-forget) — a Vercel congela a runtime
      // quando o handler retorna; a promise órfã podia morrer DEPOIS de
      // carimbar o cooldown de 24h e ANTES de entregar o aviso (dona ficaria
      // 1 dia sem saber). A função nunca lança e custa ~1-2s no caminho que
      // já não gasta LLM.
      await notifyWalletBlockOwnerOnce(group.locationId);
      return;
    }
  }

  // F28 (Pedro 2026-05-28): max_messages_per_conversation enforcement.
  // Antes: salvo no agent_configs (validation.ts:106) e UI permitia editar
  // (detail-view CatLimits), mas runtime NUNCA contava nem pausava — rep
  // setava "máx 30" e bot ia até 300. Agora:
  //  - message_count é incrementado em action-executor.ts:402 após cada resposta IA.
  //  - Aqui comparamos antes de chamar IA; se ≥ cap, pausa automática.
  //  - Auto-pausa via ai_paused_at evita re-check em cada msg seguinte (próximo
  //    gate de pause filtra).
  const maxMsgs = (config as { max_messages_per_conversation?: number | null })
    .max_messages_per_conversation;
  if (
    typeof maxMsgs === "number" &&
    maxMsgs > 0 &&
    (convState?.message_count ?? 0) >= maxMsgs
  ) {
    const count = convState?.message_count ?? 0;
    log("log", `SKIP max_messages cap atingido (${count}/${maxMsgs})`);
    if (convState && !convState.ai_paused_at) {
      const nowIso = new Date().toISOString();
      await supabase
        .from("conversation_state")
        .update({
          ai_paused_at: nowIso,
          ai_paused_reason: `max_messages_per_conversation:${count}/${maxMsgs}`,
          updated_at: nowIso,
        })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId);
    }
    await supabase.from("execution_log").insert({
      agent_id: agent.id,
      location_id: group.locationId,
      contact_id: group.contactId,
      conversation_id: group.conversationId,
      action_type: "max_messages_skip",
      action_payload: { count, cap: maxMsgs },
      success: true,
    });
    return;
  }

  // 1b. Processar audio e midia conforme toggles habilitados
  const enableAudio = config.enable_audio_transcription === true;
  const enableImage = config.enable_image_analysis === true;
  const enablePdf = config.enable_pdf_reading === true;

  // Pra cobrar Whisper precisamos de company_id antecipadamente.
  // Buscamos location aqui ao invés de no §2 — evita refactor maior do
  // pipeline. (Mantida cópia abaixo no §2 pra retrocompat dos refs `location`
  // a partir dali.)
  const { data: locationForBilling } = await supabase
    .from("locations")
    .select("company_id, location_id")
    .eq("location_id", group.locationId)
    .single();

  // F27 (Pedro 2026-05-28): targeting_rules enforcement.
  // ANTES: regras salvas no wizard/detail-view (tag/custom_field/pipeline_stage)
  // eram IGNORADAS — agente respondia a TODOS os contatos da location.
  // AGORA: se config.targeting_rules tiver regras, contato precisa bater TODAS
  // (AND) pro agente responder. Fail-OPEN em erro de fetch (ver targeting.ts).
  const targetingRules = (config as { targeting_rules?: TargetingRules | null })
    .targeting_rules;
  // GU-6 (Pedro 2026-06-04): ativação manual pela UI (ai_resumed_at) é override
  // explícito do dono da conversa — a IA atende mesmo fora do targeting.
  const manuallyResumed = !!(convState as { ai_resumed_at?: string | null })?.ai_resumed_at;
  // Fix bug observado em prod 2026-06-18 (caso Marina): conversa já ATIVA (a IA
  // já respondeu ≥1× neste segmento) → folhas type="message" do targeting viram
  // NEUTRAS (gatilho de ativação só vale no 1º contato; follow-up "Florida"/"sim"
  // não repete a frase de abertura). Perfil (tag/cf/stage) segue valendo.
  // last_ai_response_at é o sinal primário (robusto ao segment-reset, que zera
  // message_count mas NÃO last_ai_response_at).
  const conversationActive = !!(
    (convState as { last_ai_response_at?: string | null })?.last_ai_response_at ||
    ((convState as { message_count?: number } | null)?.message_count ?? 0) > 0
  );
  // H51 (Frente B, 2026-07-22): modo de ativação. Em `trigger_once`, o targeting é
  // só GATILHO de entrada (1º contato) — uma vez a conversa ATIVA, quem manda é a
  // conversa até pausa/handoff; NÃO re-avalia targeting. Sem isso, lead ativado por
  // FRASE (anúncio "Tenho interesse...") tem a folha message neutralizada no
  // follow-up e, sem tag de perfil, o grupo dá no_match → targeting_skip → "responde
  // a 1ª e morre" (caso Jussara: 46 conversas travadas). Default `gate_ongoing`
  // re-checa todo turno (agentes que filtram por tag/campo contínuo) = zero regressão.
  const activationMode =
    (config as { activation_mode?: string | null }).activation_mode === "trigger_once"
      ? "trigger_once"
      : "gate_ongoing";
  // H96 (bug observado em prod 2026-09-24, conta da Márcia, contato
  // S6UEuzYfkHXlkwwNBoK8): entrada SUPRIMIDA também é "passou pelo gate", e não
  // contava. Com `entry_by_automation`, a linha de conversation_state nasce só
  // com `entry_suppressed_at` — sem `last_ai_response_at` (a IA não respondeu de
  // propósito) e sem `message_count` — então `conversationActive` era false, o
  // trigger_once NÃO bypassava, e o gate re-avaliava o turno 2 contra a folha
  // `message`. Como o turno 2 é a RESPOSTA do lead ("2", "Quais dados vc
  // precisa?"), ela nunca casa a frase do anúncio → `targeting_skip` → silêncio.
  // Medido: lead de anúncio de 15/09 pediu "Quais dados vc precisa?" em 16/09
  // 20:47 e levou `targeting_skip` 49s depois; só teve resposta 9h mais tarde,
  // quando um humano viu. É a mesma família do H51 ("responde a 1ª e morre"), na
  // única porta que o H51 não cobriu: a que nasce calada de propósito.
  // Deliberadamente NÃO mexo em `conversationActive` cru — ele também gateia a
  // automação `agent_activated` (ramo 11c) e a neutralização da folha `message`;
  // mudar o valor bruto desligaria o `ai_activated` de quem usa os dois juntos.
  const passouPeloGate = entradaJaPassouPeloGate({
    conversationActive,
    entrySuppressedAt: (convState as { entry_suppressed_at?: string | null } | null)?.entry_suppressed_at,
  });
  const targetingIsTriggerOnly = activationMode === "trigger_once" && passouPeloGate;
  // normalizeTargeting cobre array legado E set v2 (Pedro 2026-06-17); null = sem
  // regra efetiva = responde a todos (não chama o gate).
  if (
    !manuallyResumed &&
    !targetingIsTriggerOnly &&
    normalizeTargeting(targetingRules) &&
    locationForBilling?.company_id
  ) {
    const match = await checkContactMatchesTargeting(
      group.contactId,
      targetingRules,
      locationForBilling.company_id,
      group.locationId,
      // Filtro por mensagem (Pedro 2026-06-17): passa o texto do lead. Em fluxo
      // PROATIVO (syntheticTrigger), o aggregatedBody é instrução nossa → a folha
      // message vira NEUTRA (isProactive). conversationActive → folha message
      // neutra em follow-up (gatilho de ativação só no 1º contato).
      { messageText: group.aggregatedBody, isProactive: !!group.syntheticTrigger, conversationActive },
    );
    // H141: o CRM não respondeu, então ninguém disse que este contato está fora da regra.
    if (match.indisponivel) throw new CrmForaDoArError(match.reason || "regra não avaliada");
    if (!match.ok) {
      // MC-3v2 (caso Alves Cury 2026-08-31, Andréia): a fila pode ter
      // enfileirado pro agente ERRADO — o defer do webhook escolhe UM agente e
      // o recheck só avaliava as regras DELE. Antes de calar o lead, tenta os
      // OUTROS agentes ativos da location: se um deles casa este
      // contato/mensagem, as rows são re-atribuídas e o turno roda na vez dele.
      if (!group.syntheticTrigger) {
        try {
          const movedTo = await tentarReRotearTargeting(
            supabase,
            group,
            agent.id,
            locationForBilling.company_id,
          );
          if (movedTo) {
            log("log", `targeting_reroute → agente ${movedTo.substring(0, 8)} (rows voltam pra pending)`);
            return;
          }
        } catch (rerouteErr) {
          if (rerouteErr instanceof CrmForaDoArError) throw rerouteErr;
          console.warn(
            "[Processor] reroute de targeting falhou (segue pro skip):",
            rerouteErr instanceof Error ? rerouteErr.message : rerouteErr,
          );
        }
      }
      log("log", `SKIP outside_targeting (${match.reason || "no match"})`);
      // Audit pra dono ver no execution_log que houve skip por targeting.
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "targeting_skip",
        action_payload: {
          reason: match.reason,
          // v2-aware: array legado → length; set v2 → total de folhas nos grupos.
          rules_count: Array.isArray(targetingRules)
            ? targetingRules.length
            : (normalizeTargeting(targetingRules)?.groups.reduce((n, g) => n + g.rules.length, 0) ?? 0),
        },
        success: true,
      });
      return;
    }
  }

  // H97 (fix bug observado em prod 2026-09-28, conta da Jussara, agente
  // a297dadc): quando o bloco acima NÃO roda (trigger_once com conversa já
  // ativa, ou retomada manual), a EXCLUSÃO do público (folha `negate`, H81)
  // também não rodava. "Não atender quem tem a tag active client" só barrava a
  // primeira mensagem, e quem virou cliente depois de entrar seguia atendido:
  // em 28/09 a IA respondeu clientes com apólice e prometeu coisas a eles.
  // Aqui só a exclusão é avaliada; a inclusão continua pulada como antes (o
  // comportamento de ativação do trigger_once não muda). Ver `avaliarExclusao`.
  //
  // A retomada manual NÃO vence a exclusão, de propósito: `ai_resumed_at` nunca
  // é limpo depois de gravado (38 conversas ativas da Jussara carregam um de
  // julho) e o MC-5 grava o mesmo campo em recuperação AUTOMÁTICA de pausa, então
  // ele não prova que um humano quis a IA falando com um cliente. É o mesmo que o
  // pill do painel já mostra (`computeContactDrivingState`: exclusão = IA fora).
  //
  // Fail-open: erro ao buscar o contato = segue atendendo (nunca cala por erro).
  if (
    (manuallyResumed || targetingIsTriggerOnly) &&
    normalizeTargeting(targetingRules) &&
    locationForBilling?.company_id
  ) {
    const exclusao = await checkContactExclusion(
      group.contactId,
      targetingRules,
      locationForBilling.company_id,
      group.locationId,
    );
    if (exclusao.erro) {
      log("warn", `exclusão do público não avaliada, segue atendendo (fail-open): ${exclusao.erro}`);
    }
    if (exclusao.excluded) {
      log("log", `SKIP exclusão do público (${exclusao.motivos.join(", ")})`);
      // Mesmo padrão do H89 e do closed-opp gate: contato fora do público não
      // recebe o toque que já estava agendado.
      const { error: cancelErr } = await supabase
        .from("scheduled_followups")
        .update({ status: "cancelled" })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId)
        .in("status", ["pending", "processing"]);
      // `targeting_skip` de propósito (e não um tipo novo): a RPC de latência
      // (medir_latencia_resposta) e o vigia de fila já contam esse tipo como
      // silêncio COM motivo. `exclusion: true` separa do skip de entrada.
      const { error: logErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "targeting_skip",
        action_payload: {
          reason: `exclusão do público: ${exclusao.motivos.join(", ")}`,
          exclusion: true,
          excluded_by: exclusao.motivos,
          path: "inbound_turn",
          bypassed_by: targetingIsTriggerOnly ? "trigger_once" : "manual_resume",
          proactive: !!group.syntheticTrigger,
          messages_swallowed: group.messages.length,
          followups_cancel_error: cancelErr?.message ?? null,
        },
        success: true,
      });
      // supabase-js não lança: o {error} é a única pista (anti-pattern do CLAUDE.md).
      if (cancelErr || logErr) {
        reportError({
          title: "Exclusão do público: falha ao cancelar follow-up ou auditar",
          feature: "targeting-exclusion",
          severity: "medium",
          error: cancelErr ?? logErr,
          metadata: { contactId: group.contactId, agentId: agent.id, locationId: group.locationId },
        });
      }
      return;
    }
  }

  // H51 (Frente A): MEMBERSHIP DURÁVEL. Antes, a linha de conversation_state só
  // nascia DEPOIS da 1ª resposta bem-sucedida (action-executor) — então se a 1ª
  // falhava (LLM, timeout, wallet), ou se a ativação era por CONTEÚDO de
  // mensagem, o follow-up (cujo corpo não é o gatilho) voltava a ser avaliado
  // contra o targeting e dropava. É o "responde a 1ª e morre" do caso Marina.
  //
  // O `trigger_once` (Frente B, já no main) bypassa o gate quando a conversa
  // está ativa — mas "ativa" era derivado de last_ai_response_at/message_count,
  // que só existem DEPOIS de uma resposta. Ou seja: o bypass dependia de um
  // estado que o caso de falha nunca criava. Aqui a linha-dono é gravada assim
  // que o contato PASSA o gate, ANTES do trabalho de LLM.
  //
  // Idempotente e fail-soft: só quando ESTE agente ainda não tem estado, com
  // `ignoreDuplicates` sobre a UNIQUE(agent_id, contact_id). NÃO toca
  // message_count / last_ai_response_at / ai_paused_at — quem incrementa segue
  // sendo o action-executor. Erro aqui nunca bloqueia a resposta ao lead.
  //
  // Efeito colateral conhecido (e desejado): o guard anti-reabertura de proativo
  // (`reactive-trigger.ts:hasConversation`) passa a enxergar o contato como "já
  // em conversa" mais cedo — logo, para de abrir conversa proativa com quem o
  // agente já está atendendo.
  if (!convState) {
    try {
      await supabase.from("conversation_state").upsert(
        {
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId || "",
          status: "active",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "agent_id,contact_id", ignoreDuplicates: true },
      );
    } catch (err) {
      log(
        "warn",
        `membership durável falhou (fail-soft): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // H90 — entrada pela automação (ver entry-by-automation.ts). Roda depois do
  // targeting/membership (só contato que o agente atende chega aqui) e ANTES do
  // áudio, do fetch no Spark Leads e do LLM: a 1ª mensagem do lead não custa
  // nada e não gera efeito colateral. Fail-open: flag desligada = nada muda.
  // H90 (fix bug observado em prod 2026-09-04 01:15, 1º lead do fluxo novo):
  // com a entrada pela automação, turno PROATIVO nosso não pode abrir a
  // conversa. O gatilho "tag adicionada → IA age" (H82) disparou quando o
  // workflow pôs a tag, a IA se apresentou e pediu os dados em paralelo com a
  // saudação do workflow, e o turno do clique (que chegou depois) achou a
  // conversa ativa e respondeu de novo: 9 mensagens pro lead. O bloqueio
  // primário está no reactive-trigger (nem enfileira); este é o cinto.
  // H111: com `entry_by_automation_tag`, os dois gates abaixo só valem pro
  // contato que tem a etiqueta. As etiquetas são lidas UMA vez, só quando um
  // gate de fato ia agir (turno proativo ou 1ª mensagem), e lidas na hora do
  // processamento: o workflow põe a etiqueta antes de ligar a IA, e o debounce
  // dá folga pro evento do campo chegar antes da etiqueta sem errar.
  // H135: config do roteiro de boas-vindas (espera e silêncio da confirmação).
  const welcomeFlow = lerWelcomeFlow(config as { welcome_flow?: unknown });
  const etiquetaEntrada = etiquetaDaEntrada(config as { entry_by_automation_tag?: string | null });
  let etiquetasLidas: string[] | null | undefined;
  // Lê as etiquetas do contato UMA vez por turno (H111 e H135 usam a mesma leitura).
  // null = não deu pra ler (quem chama decide pelo fail-open).
  const lerEtiquetasDoContato = async (): Promise<string[] | null> => {
    if (etiquetasLidas === undefined) {
      etiquetasLidas = null;
      if (locationForBilling?.company_id) {
        try {
          const r = await withDeadline(
            new GHLClient(locationForBilling.company_id, group.locationId, COM_O_LEAD_ESPERANDO).get<{
              contact?: { tags?: string[] };
            }>(`/contacts/${group.contactId}`),
            LIMITE_DA_LEITURA_MS,
            "etiquetas",
          );
          etiquetasLidas = Array.isArray(r?.contact?.tags) ? r.contact!.tags! : [];
        } catch (err) {
          log("warn", `não li as etiquetas de ${group.contactId} (a IA atende): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return etiquetasLidas;
  };
  const entradaValeAqui = async (): Promise<boolean> => {
    if (!etiquetaEntrada) return true;
    await lerEtiquetasDoContato();
    const vale = entradaVaiPelaAutomacao(etiquetaEntrada, etiquetasLidas);
    if (!vale) {
      const { error: logErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId,
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "entry_not_by_automation",
        action_payload: {
          etiqueta: etiquetaEntrada,
          motivo: etiquetasLidas === null ? "etiquetas_ilegiveis" : "contato_sem_etiqueta",
          proativo: !!group.syntheticTrigger,
        },
        success: true,
      });
      if (logErr) console.warn("[Processor] falha ao auditar entrada sem etiqueta:", logErr.message);
    }
    return vale;
  };

  // Registra a entrada silenciada (a automação abriu, a IA calou) e, com o opt-in
  // H110, abre a sequência de follow-ups. `via` = o que fez a entrada: a 1ª
  // mensagem do lead (caminho de sempre) ou a etiqueta que chegou depois (H125).
  // H135: instante da entrada registrada NESTE turno (o convState lido no começo está velho).
  let entradaRegistradaNesteTurno: string | null = null;
  const registrarEntradaSilenciada = async (via: "mensagem" | "etiqueta", engoliu = true): Promise<void> => {
    const agoraIso = new Date().toISOString();
    entradaRegistradaNesteTurno = agoraIso;
    const { error: upErr } = await supabase
      .from("conversation_state")
      .upsert(
        {
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId || "",
          status: "active",
          entry_suppressed_at: agoraIso,
          updated_at: agoraIso,
        },
        { onConflict: "agent_id,contact_id" },
      );
    const { error: logErr } = await supabase.from("execution_log").insert({
      agent_id: agent.id,
      conversation_id: group.conversationId,
      contact_id: group.contactId,
      location_id: group.locationId,
      action_type: "entry_suppressed",
      action_payload:
        via === "mensagem"
          ? { messages_swallowed: engoliu ? group.messages.length : 0, body_preview: group.aggregatedBody.slice(0, 120), ...(engoliu ? {} : { turno_segue: "H135: o lote traz resposta do lead além da 1ª mensagem" }) }
          : { via: "etiqueta", trigger: group.syntheticTrigger ? `${group.syntheticTrigger.kind}:${group.syntheticTrigger.key}` : null },
      success: true,
    });
    if (upErr || logErr) {
      reportError({
        title: "Entrada pela automação: falha ao registrar o silêncio da 1ª mensagem",
        feature: "entry-by-automation",
        severity: "medium",
        error: upErr ?? logErr,
        metadata: { contactId: group.contactId, agentId: agent.id, locationId: group.locationId, via },
      });
    }
    // H110: a entrada silenciada abre a sequência de follow-ups (opt-in por
    // agente). Sem isso, o lead que não responde à boas-vindas nunca recebe toque.
    const fuCfg = (config as { follow_up_config?: FollowUpConfig | null }).follow_up_config;
    if (!upErr && deveIniciarFollowUpsNaEntrada(fuCfg)) {
      await scheduleFollowUps({
        agentId: agent.id,
        locationId: group.locationId,
        contactId: group.contactId,
        conversationId: group.conversationId || "",
        followUpConfig: fuCfg,
      });
      const { error: fuLogErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId,
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "followups_scheduled_on_entry",
        action_payload: { mode: fuCfg.mode, steps: fuCfg.mode === "manual" ? fuCfg.manual_steps.length : fuCfg.max_attempts, via },
        success: true,
      });
      if (fuLogErr) console.warn("[Processor] falha ao auditar follow-up na entrada:", fuLogErr.message);
    }
  };

  if (
    (config as { entry_by_automation?: boolean | null }).entry_by_automation === true &&
    group.syntheticTrigger &&
    !manuallyResumed &&
    (await entradaValeAqui()) &&
    loteTemMensagemDoLead(group.messages, isReactiveTriggerBody)
  ) {
    // H113: a mensagem do lead caiu no mesmo lote do gatilho. O gatilho sai e o lote
    // segue como a 1ª mensagem do lead (o bloco abaixo silencia, registra a entrada e
    // abre os follow-ups da entrada, H110).
    log("log", `entrada pela automação: gatilho (${group.syntheticTrigger.kind}:${group.syntheticTrigger.key}) e 1ª mensagem do lead no mesmo lote, o lote segue como entrada`);
    const { error: logErr } = await supabase.from("execution_log").insert({
      agent_id: agent.id,
      conversation_id: group.conversationId,
      contact_id: group.contactId,
      location_id: group.locationId,
      action_type: "proactive_dropped_entry_by_automation",
      action_payload: { kind: group.syntheticTrigger.kind, key: group.syntheticTrigger.key, lote_com_mensagem_do_lead: true },
      success: true,
    });
    if (logErr) console.warn("[Processor] falha ao auditar descarte de proativo:", logErr.message);
    group.syntheticTrigger = undefined;
    group.aggregatedBody = group.messages
      .map((m) => (m.message_body || "").trim())
      .filter((b) => b && !isReactiveTriggerBody(b))
      .join("\n");
  }

  if (
    (config as { entry_by_automation?: boolean | null }).entry_by_automation === true &&
    group.syntheticTrigger &&
    !manuallyResumed &&
    (await entradaValeAqui())
  ) {
    log("log", `entrada pela automação: turno proativo (${group.syntheticTrigger.kind}:${group.syntheticTrigger.key}) descartado — quem abre é o workflow`);
    const { error: logErr } = await supabase.from("execution_log").insert({
      agent_id: agent.id,
      conversation_id: group.conversationId,
      contact_id: group.contactId,
      location_id: group.locationId,
      action_type: "proactive_dropped_entry_by_automation",
      action_payload: { kind: group.syntheticTrigger.kind, key: group.syntheticTrigger.key },
      success: true,
    });
    if (logErr) console.warn("[Processor] falha ao auditar descarte de proativo:", logErr.message);
    // H125 (Márcia, 24/11/2026): a 1ª mensagem do lead foi avaliada ANTES de o
    // workflow pôr a etiqueta de ativação (corrida com o debounce) e levou
    // targeting_skip. Quando a etiqueta chega, este turno é a única chance de
    // registrar a entrada; sem isso o lead que não responde à boas-vindas nunca
    // ganha follow-up (medido: 27 de 31 leads de anúncio pulados em 30 dias).
    // Só com o opt-in de follow-up na entrada e só se a entrada ainda não passou.
    const fuCfgEntrada = (config as { follow_up_config?: FollowUpConfig | null }).follow_up_config;
    if (etiquetaAbreEntrada({ passouPeloGate, startOnEntry: deveIniciarFollowUpsNaEntrada(fuCfgEntrada) })) {
      log("log", `entrada pela automação: a etiqueta chegou depois da 1ª mensagem de ${group.contactId}, registro a entrada e abro os follow-ups (H125)`);
      await registrarEntradaSilenciada("etiqueta");
    }
    return;
  }

  if ((config as { entry_by_automation?: boolean | null }).entry_by_automation === true) {
    const maisAntiga = group.messages
      .map((m) => m.received_at)
      .filter(Boolean)
      .sort()[0];
    let inboundsAnteriores = 0;
    if (maisAntiga) {
      const { count } = await supabase
        .from("message_queue")
        .select("id", { count: "exact", head: true })
        .eq("location_id", group.locationId)
        .eq("contact_id", group.contactId)
        .eq("message_direction", "inbound")
        .lt("received_at", maisAntiga);
      inboundsAnteriores = count ?? 0;
    }
    let silenciar = deveSilenciarEntrada({
      entryByAutomation: true,
      manuallyResumed,
      syntheticTrigger: !!group.syntheticTrigger,
      conversationActive,
      entrySuppressedAt: (convState as { entry_suppressed_at?: string | null } | null)?.entry_suppressed_at,
      inboundsAnteriores,
    });
    // H111: só cala quem a automação vai saudar (tem a etiqueta configurada).
    if (silenciar && !(await entradaValeAqui())) {
      log("log", `entrada pela automação: ${group.contactId} sem a etiqueta "${etiquetaEntrada}", a IA atende a 1ª mensagem`);
      silenciar = false;
    }
    // H157: a fila só conhece o que chegou com a IA ligada. Quem já vinha conversando responde, não chega.
    if (silenciar && welcomeFlow.respostaNaoEEntrada && locationForBilling?.company_id) {
      const jaTinhaEscrito = await ultimaFalaNaConversa(
        new GHLClient(locationForBilling.company_id, group.locationId, COM_O_LEAD_ESPERANDO),
        { locationId: group.locationId, contactId: group.contactId, conversationId: group.conversationId, lote: group.messages },
      );
      if (jaTinhaEscrito) {
        log("log", `entrada pela automação: ${group.contactId} já tinha escrito em ${jaTinhaEscrito}, é resposta e o turno segue (H157)`);
        silenciar = false;
        const { error: logErr } = await supabase.from("execution_log").insert({
          agent_id: agent.id,
          conversation_id: group.conversationId,
          contact_id: group.contactId,
          location_id: group.locationId,
          action_type: "entry_is_reply",
          action_payload: { ultima_mensagem_do_lead: jaTinhaEscrito, messages: group.messages.length, body_preview: group.aggregatedBody.slice(0, 120) },
          success: true,
        });
        if (logErr) console.warn("[Processor] falha ao auditar H157:", logErr.message);
      }
    }
    // H141: com o CRM fora, a 1ª mensagem espera na fila enquanto o workflow saúda e o lead já
    // responde. O mesmo lote traz a entrada e os dados que ele mandou: calar os dois deixaria o lead
    // sem resposta até escrever de novo.
    if (
      silenciar &&
      (welcomeFlow.silenceAck || group.esperandoCrmDesde) &&
      entradaTemRespostaDoLead(group.messages, isReactiveTriggerBody)
    ) {
      // H135: o lote da entrada também traz resposta do lead ao roteiro (dado,
      // pergunta, áudio). A entrada é registrada (follow-ups do H110 incluídos), mas
      // o turno segue: a espera abaixo segura até o roteiro acabar e a IA responde.
      log("log", `entrada pela automação: lote de ${group.contactId} traz resposta do lead além da 1ª mensagem, entrada registrada e o turno segue (H135)`);
      await registrarEntradaSilenciada("mensagem", false);
      silenciar = false;
    }
    if (silenciar) {
      log("log", `entrada pela automação: 1ª mensagem de ${group.contactId} silenciada — a IA assume na resposta do lead`);
      await registrarEntradaSilenciada("mensagem");
      return;
    }
  }

  // H135 (Márcia, 08/12/2026): o roteiro de boas-vindas do workflow e a IA falavam
  // juntos. Ver boas-vindas.ts. Os dois blocos são opt-in (`welcome_flow`) e rodam
  // depois da entrada pela automação: a 1ª mensagem do lead continua sendo calada
  // pelo H90 como sempre; aqui só chegam as respostas do lead.

  // 1) Espera: enquanto o contato tem a etiqueta do roteiro, o turno volta pra fila.
  // Turno proativo e "Ativar IA" manual nunca esperam (nem leem etiqueta à toa).
  if (welcomeFlow.holdTag && !group.syntheticTrigger && !manuallyResumed) {
    const maisAntigaDoLote = group.messages
      .map((m) => m.received_at)
      .filter((x): x is string => !!x)
      .sort()[0];
    const espera = decidirEspera({
      holdTag: welcomeFlow.holdTag,
      holdMaxMs: welcomeFlow.holdMaxMs,
      etiquetasDoContato: await lerEtiquetasDoContato(),
      maisAntigaRecebidaEm: maisAntigaDoLote,
      entradaEm: entradaRegistradaNesteTurno ?? (convState as { entry_suppressed_at?: string | null } | null)?.entry_suppressed_at ?? null,
      agora: new Date(),
      syntheticTrigger: !!group.syntheticTrigger,
      manuallyResumed,
    });
    if (espera.segurar) {
      const reavaliaEm = new Date(Date.now() + HOLD_REAVALIA_MS).toISOString();
      const { error: holdErr } = await supabase
        .from("message_queue")
        .update({ status: "pending", process_after: reavaliaEm })
        .in("id", group.messages.map((m) => m.id))
        .eq("status", "processing");
      if (holdErr) {
        // Não conseguiu devolver pra fila: segue o turno (lead mudo é pior que
        // resposta no meio do roteiro).
        log("warn", `H135 espera da boas-vindas falhou ao devolver o lote, o turno segue: ${holdErr.message}`);
      } else {
        log("log", `H135 roteiro de boas-vindas saindo (etiqueta "${welcomeFlow.holdTag}"), turno reavaliado em ${reavaliaEm}`);
        const { error: logErr } = await supabase.from("execution_log").insert({
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId,
          action_type: "welcome_hold",
          action_payload: { etiqueta: welcomeFlow.holdTag, esperou_s: Math.round(espera.esperouMs / 1000), reavalia_em: reavaliaEm, mensagens: group.messages.length },
          success: true,
        });
        if (logErr) console.warn("[Processor] falha ao auditar H135 espera:", logErr.message);
        return;
      }
    } else if (espera.motivo === "teto" || espera.motivo === "etiquetas_ilegiveis" || espera.motivo === "etiqueta_velha" || espera.motivo === "sem_entrada") {
      log("warn", `H135 espera da boas-vindas encerrada (${espera.motivo}), a IA atende`);
      const { error: logErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "welcome_hold_released",
        action_payload: { motivo: espera.motivo, etiqueta: welcomeFlow.holdTag },
        success: true,
      });
      if (logErr) console.warn("[Processor] falha ao auditar H135 liberação:", logErr.message);
    }
  }

  // 2) Confirmação: o 1º turno da IA depois do roteiro, quando o lead só disse
  // "ok"/"tá bom"/"sim", fica calado. O roteiro acabou de pedir os dados; responder
  // é pedir de novo. A sequência de follow-up recomeça daqui (o inbound cancelaria
  // a da entrada e quem disse "ok" e sumiu ficaria sem toque).
  const entradaParaConfirmacao = {
    silenceAck: welcomeFlow.silenceAck,
    entryByAutomation: (config as { entry_by_automation?: boolean | null }).entry_by_automation === true,
    syntheticTrigger: !!group.syntheticTrigger,
    manuallyResumed,
    entrySuppressedAt: entradaRegistradaNesteTurno ?? (convState as { entry_suppressed_at?: string | null } | null)?.entry_suppressed_at,
    iaJaFalou: conversationActive,
    mensagens: group.messages,
    ehCorpoSintetico: isReactiveTriggerBody,
    agora: new Date(),
  };
  let calarConfirmacao = deveCalarConfirmacaoDaBoasVindas({ ...entradaParaConfirmacao, jaCalouAntes: false });
  if (calarConfirmacao) {
    // Uma vez só: o 2º "ok" (ou "Oi?" depois do silêncio) é atendido. A consulta só
    // roda quando o silêncio ia acontecer. Erro de leitura = atende (fail-open).
    const { count: jaCalou, error: jaCalouErr } = await supabase
      .from("execution_log")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agent.id)
      .eq("contact_id", group.contactId)
      .eq("action_type", "welcome_ack_silenced");
    if (jaCalouErr || (jaCalou ?? 0) > 0) calarConfirmacao = false;
  }
  if (calarConfirmacao) {
    log("log", `H135 lead só confirmou o roteiro ("${group.aggregatedBody.slice(0, 60)}"), a IA não responde`);
    const fuCfgAck = (config as { follow_up_config?: FollowUpConfig | null }).follow_up_config;
    let followupsRecriados = false;
    // Mesmo critério do agendamento depois de um turno normal (seção 10): basta o follow-up ligado.
    if (fuCfgAck?.enabled === true) {
      await scheduleFollowUps({
        agentId: agent.id,
        locationId: group.locationId,
        contactId: group.contactId,
        conversationId: group.conversationId || convState?.conversation_id || "",
        followUpConfig: fuCfgAck,
      });
      followupsRecriados = true;
    }
    const { error: logErr } = await supabase.from("execution_log").insert({
      agent_id: agent.id,
      location_id: group.locationId,
      contact_id: group.contactId,
      conversation_id: group.conversationId,
      action_type: "welcome_ack_silenced",
      action_payload: {
        body_preview: group.aggregatedBody.slice(0, 120),
        mensagens: group.messages.length,
        followups_recriados: followupsRecriados,
      },
      success: true,
    });
    if (logErr) console.warn("[Processor] falha ao auditar H135 confirmação:", logErr.message);
    return;
  }

  // H61 (fix bug observado em prod 2026-08-01, caso Five Star/Marcia): a mensagem
  // de CONTEXTO de anúncio (CTWA "📢 Veio de anúncio…") vem do clique — nas contas
  // onde um workflow de boas-vindas já faz o 1º toque, a IA respondia a explicação
  // completa EM CIMA do bloco da equipe (15-27 leads/dia). v2 (review adversarial
  // 2026-08-01): era SKIP duro, mas o wrapper CTWA carrega o texto REAL que o lead
  // mandou (pre-fill do anúncio OU pergunta/dados que ele DIGITOU — o gateway não
  // distingue), então pular o turno engolia pergunta genuína, consumia a frase de
  // ativação de agente trigger_once-por-frase e tirava o lead da cadeia de
  // follow-up. Agora o turno RODA com instrução determinística injetada no lugar
  // do corpo: não re-apresentar (o workflow é dono do 1º toque), 1 linha pro
  // pre-fill padrão, resposta real se o lead digitou algo próprio. Opt-in por
  // agente (agent_configs.suppress_ad_context_turn, migration 00130). O targeting
  // acima já rodou com o body ORIGINAL (frase de ativação intacta).
  if (
    group.adContextOnly &&
    (config as { suppress_ad_context_turn?: boolean | null }).suppress_ad_context_turn === true
  ) {
    log("log", "ad_context_softened (turno é o clique do anúncio; instrução anti-duplicação injetada)");
    await supabase.from("execution_log").insert({
      agent_id: agent.id,
      location_id: group.locationId,
      contact_id: group.contactId,
      conversation_id: group.conversationId,
      action_type: "ad_context_softened",
      action_payload: {
        messages: group.messages.length,
        body_preview: group.aggregatedBody.slice(0, 120),
      },
      success: true,
    });
    group.aggregatedBody =
      "[CONTEXTO DE ANÚNCIO — esta é a mensagem automática do clique no anúncio. O texto abaixo pode ser " +
      "só o pré-preenchido do anúncio OU algo que o lead digitou. A equipe JÁ envia a apresentação " +
      "automática (áudio + bloco pedindo os dados). NÃO se apresente, NÃO explique o produto e NÃO repita " +
      "o pedido de dados. Se for só o texto padrão do anúncio, responda 1 linha curta de acolhimento; se o " +
      "lead digitou pergunta ou dados próprios, responda APENAS a isso, curto.]\n" +
      group.aggregatedBody;
  }

  // Custom key check (BYO key skipa cobrança)
  let usesCustomKeyForAudio = false;
  if (locationForBilling) {
    try {
      const { data: ls } = await supabase
        .from("location_settings")
        .select("openai_api_key")
        .eq("location_id", group.locationId)
        .maybeSingle();
      usesCustomKeyForAudio = !!ls?.openai_api_key;
    } catch {
      // location_settings ausente — assume sem BYO key
    }
  }

  // Audio: transcrever se toggle ativo
  if (enableAudio) {
    for (const msg of group.messages) {
      let audioUrl = msg.audio_url || null;
      const audioMime = msg.audio_mime_type || undefined;
      if (!audioUrl && msg.message_body.startsWith("[audio: ")) {
        const match = msg.message_body.match(/\[audio:\s*(https?:\/\/[^\]]+)\]/);
        if (match) audioUrl = match[1];
      }
      // H141: o turno que voltou para a fila já tem a transcrição no corpo. Não paga duas vezes.
      if (audioUrl && !msg.message_body.startsWith(PREFIXO_AUDIO_TRANSCRITO)) {
        console.log(`[Processor] Transcribing audio (toggle ON): ${audioUrl.substring(0, 80)}`);
        // Fix bug observado em prod 2026-08-06 (caso Márcia/Five Star, "a IA
        // continua falando que não consegue ouvir áudio"): a transcrição era
        // ANEXADA embaixo do corpo agregado, que continuava com o rótulo cru do
        // WhatsApp ("🎤 Mensagem de voz (0:17)"). O modelo lia a primeira linha
        // como "tem um áudio aqui que eu não acesso" e respondia "não deu pra
        // ouvir seu áudio" com a transcrição logo abaixo. Agora o rótulo é
        // SUBSTITUÍDO pela transcrição — e quando ela falha de verdade, o texto
        // diz isso explicitamente, pra a recusa ser honesta em vez de aleatória.
        const verbose = await transcribeAudioFromUrlVerbose(audioUrl, audioMime);
        if (verbose.ok && verbose.result.text) {
          const result = verbose.result;
          const textoTranscrito = `${PREFIXO_AUDIO_TRANSCRITO} ${result.text}`;
          group.aggregatedBody = substituirRotuloDeAudio(
            group.aggregatedBody,
            msg.message_body,
            textoTranscrito,
          );

          // Fix bug observado em prod 2026-08-07 (H73, caso Márcia): o fix de
          // 06/08 tirou o rótulo do TURNO, mas o histórico que volta do Spark
          // Leads traz os áudios ANTERIORES como "🎤 Mensagem de voz (0:17)"
          // cru — e numa conta onde o lead fala por áudio (50 em 7 dias aqui) o
          // modelo lê a conversa inteira como "tem áudio que eu não acesso" e
          // segue dizendo que não consegue ouvir. Guardar a transcrição na
          // PRÓPRIA linha da fila (já consumida) dá ao histórico o texto real.
          // Best-effort: falhar aqui não pode derrubar o turno.
          try {
            await supabase
              .from("message_queue")
              .update({ message_body: textoTranscrito })
              .eq("id", msg.id);
          } catch (e) {
            console.warn("[Processor] falha ao persistir transcrição (non-blocking):", e instanceof Error ? e.message : e);
          }

          // C3: cobrar Whisper. Antes deste fix, áudio rodava 100% free.
          if (locationForBilling && result.audio_seconds > 0) {
            try {
              await trackAndCharge({
                locationId: group.locationId,
                companyId: locationForBilling.company_id,
                agentId: agent.id,
                contactId: group.contactId,
                actionType: "audio_transcription",
                model: result.model,
                audioSeconds: result.audio_seconds,
                audioModel: result.model,
                usesCustomKey: usesCustomKeyForAudio,
              });
            } catch (e) {
              console.error("[Processor] Whisper billing failed (non-blocking):", e instanceof Error ? e.message : e);
            }
          }
        } else if (!verbose.ok) {
          console.warn(`[Processor] Transcrição falhou (${verbose.code}): ${verbose.message.slice(0, 160)}`);
          // H73 (2026-08-10): a transcrição falhava em SILÊNCIO — só console.warn.
          // Uma credencial inválida derrubou o áudio da frota por dias e quem
          // percebeu foi a cliente, não a gente. Credencial/cota é problema de
          // plataforma e precisa acordar alguém; falha pontual de um arquivo não.
          const ehCredencial = /401|invalid.*api key|incorrect api key|quota|billing|429/i.test(
            `${verbose.code} ${verbose.message}`,
          );
          reportError({
            title: ehCredencial
              ? "Transcrição de áudio fora do ar (credencial/cota do provedor)"
              : "Falha ao transcrever áudio do lead",
            feature: "audio-transcription",
            severity: ehCredencial ? "high" : "low",
            description:
              `${verbose.code}: ${verbose.message.slice(0, 300)}` +
              (ehCredencial
                ? " — a IA está respondendo 'não consegui ouvir seu áudio' pra TODOS os leads que mandam voz. Conferir OPENAI_API_KEY na Vercel (inclusive espaço/quebra-de-linha no valor)."
                : ""),
            metadata: { locationId: group.locationId, agentId: agent.id, contactId: group.contactId, code: verbose.code },
          });
          group.aggregatedBody = substituirRotuloDeAudio(
            group.aggregatedBody,
            msg.message_body,
            "[O contato mandou um áudio que eu não consegui abrir. Peça com naturalidade pra ele repetir por escrito ou reenviar o áudio.]",
          );
        }
      }
    }
  }

  // Midia: processar imagens e docs conforme toggles
  if (enableImage || enablePdf) {
    const allMediaAttachments: MediaAttachment[] = [];
    for (const msg of group.messages) {
      const atts = msg.media_attachments;
      if (Array.isArray(atts) && atts.length > 0) {
        // Filtrar apenas tipos habilitados
        for (const att of atts) {
          const mime = att.contentType.toLowerCase();
          if (mime.startsWith("image/") && enableImage) allMediaAttachments.push(att);
          else if (!mime.startsWith("image/") && enablePdf) allMediaAttachments.push(att);
        }
      }
    }
    if (allMediaAttachments.length > 0) {
      console.log(`[Processor] Processing ${allMediaAttachments.length} media (image=${enableImage}, pdf=${enablePdf})`);
      const processed = await processMediaAttachments(allMediaAttachments);
      group.processedMedia = processed;
      for (const media of processed) {
        if (media.type === "document" && media.extractedText) {
          group.aggregatedBody = [group.aggregatedBody, `[Documento "${media.fileName || "anexo"}"]: ${media.extractedText}`].filter(Boolean).join("\n");
        } else if (media.error) {
          group.aggregatedBody = [group.aggregatedBody, `[${media.type === "image" ? "Imagem" : "Arquivo"}: ${media.error}]`].filter(Boolean).join("\n");
        }
      }
    }
  }

  // 2. Buscar location para pegar companyId
  const { data: location } = await supabase
    .from("locations")
    .select("*")
    .eq("location_id", group.locationId)
    .single();

  if (!location) return;

  // 3. Buscar dados do GHL em paralelo (messages + contact + slots).
  // Pre-step: garantir convId (sequencial, mas só executa se não tiver cache).
  const ghlClient = new GHLClient(location.company_id, group.locationId, COM_O_LEAD_ESPERANDO);
  let convId = convState?.conversation_id || group.conversationId || "";
  if (!convId) {
    try {
      const searchResult = await withDeadline(
        ghlClient.get<{ conversations: { id: string }[] }>(
          "/conversations/search",
          { locationId: group.locationId, contactId: group.contactId }
        ),
        LIMITE_DA_LEITURA_MS,
        "conversa",
      );
      convId = searchResult.conversations?.[0]?.id || "";
    } catch (error) {
      console.error("Erro buscando convId:", error);
    }
  }

  const shouldFetchSlots = !!config.calendar_id && config.objective !== "qualification_only";
  const slotsNow = new Date();
  const slotsStartDate = String(slotsNow.getTime());
  // H80 (caso Marina/Sandra 2026-08-25): janela configurável por agente (era 7d fixo).
  const slotsEndDate = String(
    slotsNow.getTime() + slotWindowDays(config as { slot_window_days?: number | null }) * 24 * 60 * 60 * 1000,
  );

  type MessagesResp = { messages: { messages: GHLMessage[] } };
  type ContactResp = { contact: {
    firstName?: string; lastName?: string; name?: string; email?: string; phone?: string;
    address1?: string; city?: string; state?: string; postalCode?: string; country?: string;
    dateOfBirth?: string; companyName?: string; assignedTo?: string;
    /** H140: fuso gravado no contato; é nele que a confirmação do cliente escreve a hora. */
    timezone?: string;
    customFields?: { id: string; value: string; fieldKey?: string }[];
    // H89: tags + shape legada do custom field, pro gate de desligamento
    // decidir sobre o MESMO GET (zero chamada extra).
    tags?: Array<string | { name?: string }>;
    customField?: { id: string; value: string; fieldKey?: string }[];
  } };
  type SlotsResp = Record<string, unknown>;

  const ghlStart = Date.now();
  type OppsResp = { opportunities?: Array<{ id?: string; status?: string; pipelineId?: string; pipelineStageId?: string }> } | null;
  // H141: cada leitura com limite. O settle espera a mais lenta, então uma só travada segurava o lote.
  const ate = <T>(p: Promise<T>, oQue: string) => withDeadline(p, LIMITE_DA_LEITURA_MS, oQue);
  const [messagesSettled, contactSettled, slotsSettled, oppsSettled] = await Promise.allSettled([
    // F59: retry no fetch de histórico (igual aos slots). Antes era single-shot —
    // uma falha transitória do Spark Leads zerava o contexto e a IA cold-startava.
    convId
      ? ate(withRetry(
          () => ghlClient.get<MessagesResp>(`/conversations/${convId}/messages`, { locationId: group.locationId }),
          { maxRetries: 2, baseDelayMs: 200, label: "conv-messages" },
        ), "histórico")
      : Promise.resolve<MessagesResp | null>(null),
    ate(ghlClient.get<ContactResp>(`/contacts/${group.contactId}`), "contato"),
    shouldFetchSlots
      ? ate(withRetry(
          () => ghlClient.get<SlotsResp>(
            `/calendars/${config.calendar_id}/free-slots`,
            { startDate: slotsStartDate, endDate: slotsEndDate },
          ),
          { maxRetries: 2, baseDelayMs: 200, label: "free-slots" },
        ), "agenda")
      : Promise.resolve<SlotsResp | null>(null),
    // MC-8: opps do contato pro closed-opp gate — 4ª promise no MESMO settle
    // (zero latência extra; o fetch mais lento domina). Fail-open via settled.
    ate(ghlClient.get<OppsResp>(
      `/opportunities/search?location_id=${group.locationId}&contact_id=${group.contactId}&limit=5`,
    ) as Promise<OppsResp>, "oportunidades"),
  ]);
  console.log(`[GHL] parallel fetch done in ${Date.now() - ghlStart}ms`);

  // H141: nem o contato nem o histórico vieram, porque o CRM caiu. Seguir daqui era a IA se
  // apresentar de novo no meio da conversa e o envio falhar no fim. Conta sem conversa gravada
  // (convId vazio) decide só pelo contato.
  if (
    contactSettled.status === "rejected" &&
    ehCrmForaDoAr(contactSettled.reason) &&
    (messagesSettled.status === "rejected" ? ehCrmForaDoAr(messagesSettled.reason) : !convId)
  ) {
    throw new CrmForaDoArError(motivoDaQueda(contactSettled.reason));
  }
  // Um dos dois travou: também espera um minuto. Antes do limite a função morria aqui e o lead
  // voltava em 5 minutos, com o histórico; seguir sem ele seria trocar um atraso por uma gafe.
  if (contactSettled.status === "rejected" && contactSettled.reason instanceof DeadlineExceededError) {
    throw new CrmForaDoArError(motivoDaQueda(contactSettled.reason));
  }
  // Só o histórico não vem: 5 minutos de paciência e segue sem ele, como sempre foi. Quem já esperava
  // o CRM aguarda mesmo que ele falhe na hora: é ali que se vê se a equipe atendeu nesse tempo.
  if (
    messagesSettled.status === "rejected" &&
    (messagesSettled.reason instanceof DeadlineExceededError || (group.esperandoCrmDesde && ehCrmForaDoAr(messagesSettled.reason))) &&
    Date.now() - (group.semHistoricoDesde ?? new Date()).getTime() < 5 * 60_000
  ) {
    group.soFaltouHistorico = true;
    throw new CrmForaDoArError(motivoDaQueda(messagesSettled.reason));
  }

  // H89 — "Regras de desligamento" do agente (Hub → tag/campo), aplicadas AQUI
  // além do webhook. Fix bug observado em prod 2026-09-03 (caso Márcia: "mesmo
  // com a ia desativada, ela continuou mandando mensagem"): a conta desliga a
  // IA por lead com o picklist "AI Status: Inactive", e a regra só valia no
  // webhook — turno que já estava na fila, ou que entrou por outra rota,
  // passava direto. Roda sobre o contato que o turno JÁ buscou (zero chamada
  // extra) e ANTES do histórico, do F37/F52 e do LLM: contato que a equipe
  // desligou não gera aviso de handoff, auto-pausa nem cobrança. Também cancela
  // a sequência de follow-up pendente — era por ela que a IA "continuava
  // mandando" mesmo com o campo marcado. Fail-open: sem regra, segue.
  {
    const regrasDesliga = (config as { deactivation_rules?: DeactivationRule[] | null }).deactivation_rules;
    const contatoDoTurno = contactSettled.status === "fulfilled" ? contactSettled.value?.contact : null;
    const regra = regraQueDesliga(contatoDoTurno, regrasDesliga);
    if (regra) {
      log("log", `IA desligada pra ${group.contactId} por regra (${descreveRegra(regra)}) — turno descartado`);
      const { error: cancelErr } = await supabase
        .from("scheduled_followups")
        .update({ status: "cancelled" })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId)
        .in("status", ["pending", "processing"]);
      const { error: logErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId,
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "deactivated_by_rule_skip",
        action_payload: {
          rule: descreveRegra(regra),
          messages_swallowed: group.messages.length,
          followups_cancel_error: cancelErr?.message ?? null,
        },
        success: true,
      });
      // supabase-js não lança: o {error} é a única pista (anti-pattern do CLAUDE.md).
      if (cancelErr || logErr) {
        reportError({
          title: "Gate de desligamento: falha ao cancelar follow-up ou auditar",
          feature: "deactivation-gate",
          severity: "medium",
          error: cancelErr ?? logErr,
          metadata: { contactId: group.contactId, agentId: agent.id, locationId: group.locationId },
        });
      }
      return;
    }
  }

  // Processar mensagens como turns estruturados (formato nativo do LLM).
  // Ganhos: modelo entende turn boundaries, menos tokens (sem "LEAD:/AGENTE:"),
  // e cache hit melhor — cada turn anterior é byte-exact estável.
  let conversationTurns: ConversationTurn[] = [];
  if (messagesSettled.status === "fulfilled" && messagesSettled.value) {
    const messages = messagesSettled.value.messages?.messages || [];

    // H73: transcrições que a gente guardou pros áudios deste contato, pra
    // reinjetar no histórico (que volta do Spark Leads com o rótulo cru).
    // Fail-soft: sem o mapa, cada rótulo vira o aviso neutro.
    const transcricoes = new Map<string, string>();
    try {
      const { data: audios } = await supabase
        .from("message_queue")
        .select("ghl_message_id,message_body")
        .eq("location_id", group.locationId)
        .eq("contact_id", group.contactId)
        .not("ghl_message_id", "is", null)
        .like("message_body", `${PREFIXO_AUDIO_TRANSCRITO}%`)
        .order("received_at", { ascending: false })
        .limit(50);
      for (const a of audios ?? []) {
        if (a.ghl_message_id) transcricoes.set(String(a.ghl_message_id), String(a.message_body));
      }
    } catch (e) {
      console.warn("[Processor] falha ao carregar transcrições do histórico (non-blocking):", e instanceof Error ? e.message : e);
    }

    conversationTurns = messages
      // Fix prod 2026-07-28 (Alves Cury): atividade do CRM ("Opportunity created")
      // e ligação NÃO são fala de ninguém — entravam como turno "assistant" e o
      // modelo lia isso como coisa que ELE disse (piorava a resposta).
      .filter((m) => isChatMessageType(m.messageType))
      .filter((m) => m.messageType === "TYPE_CUSTOM_SMS" || m.body)
      .sort((a, b) => new Date(a.dateAdded).getTime() - new Date(b.dateAdded).getTime())
      .slice(-30)
      .map((m) => ({
        role: m.direction === "inbound" ? "user" : "assistant" as const,
        content: limpaRotulosDeAudioNoHistorico(
          m.body || "[sem conteudo]",
          m.id ? transcricoes.get(String(m.id)) : undefined,
        ).substring(0, 500),
      }));

    if (!group.conversationId) group.conversationId = convId;
    if (convId && convState && !convState.conversation_id) {
      await supabase.from("conversation_state")
        .update({ conversation_id: convId })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId);
    }
  } else if (messagesSettled.status === "rejected") {
    console.error("Erro ao buscar historico:", messagesSettled.reason);
  }

  // MC-8 (review Marcia 2026-07-28): closed-opp gate STANDALONE, pré-LLM.
  // "Negócio fechado → IA para sozinha", independente do handoff_policy (o gate
  // antigo no should-respond só rodava com handoff ON — false na frota — e era
  // cego pra contas que fecham por ESTÁGIO). Skip só quando TODAS as opps do
  // contato são terminais (≥1 terminal + 0 ativas — opp ativa nova = re-engajou,
  // responde). Fail-open: fetch falhou → segue normal. Rollout: env
  // CLOSED_OPP_GATE_LOG_ONLY=1 audita would_skip sem silenciar.
  {
    const oppsForGate =
      oppsSettled.status === "fulfilled" ? oppsSettled.value?.opportunities : null;
    if (oppsForGate && oppsForGate.length > 0) {
      const { evaluateClosedOppGate, isClosedOppGateLogOnly } = await import("./closed-opp-gate");
      const gateResult = evaluateClosedOppGate(
        oppsForGate,
        (config as { closed_opp_gate?: unknown }).closed_opp_gate,
      );
      if (gateResult.skip) {
        const logOnly = isClosedOppGateLogOnly();
        await supabase.from("execution_log").insert({
          agent_id: agent.id,
          conversation_id: group.conversationId || convId || "",
          contact_id: group.contactId,
          location_id: group.locationId,
          action_type: "opp_closed_skip",
          action_payload: {
            path: "inbound_turn",
            reason: gateResult.reason,
            terminal_count: gateResult.terminal_count,
            would_skip_only: logOnly,
          },
          success: true,
        });
        if (!logOnly) {
          log("log", `MC-8: todas as opps do contato ${group.contactId} são terminais — negócio fechado, IA não responde.`);
          // Cancela follow-ups pendentes (cliente fechado não recebe toque).
          await supabase
            .from("scheduled_followups")
            .update({ status: "cancelled" })
            .eq("agent_id", agent.id)
            .eq("contact_id", group.contactId)
            .in("status", ["pending", "processing"]);
          return;
        }
      }
    }
  }

  // F52 (Fix bug observado em prod 2026-06-04): fallback de handoff por histórico.
  // O auto_pause_on_human_message "oficial" depende do webhook OutboundMessage do
  // GHL (F51) — que pode não estar assinado. Aqui, ANTES de gastar tokens, a gente
  // olha a última mensagem OUTBOUND da conversa: se NÃO for da IA (humano assumiu),
  // pausa e não responde. Resiliente: pega o handoff no próximo inbound do lead
  // mesmo sem o webhook em tempo real.
  //   - outbound sem texto (áudio/mídia) → humano (a IA só manda texto).
  //   - outbound com texto → anti-eco contra o que a IA registrou ter enviado.
  // H105 (2026-10-16, ticket #445): a decisão saiu pra `decidirPausaPeloHistorico`
  // (pura, testada com a linha do tempo real do Thiago) e ganhou o modo "equipe
  // falou, a IA não entra" (`skip_if_team_contacted`, opt-in), que pausa por
  // QUALQUER contato da equipe no histórico, inclusive antes de a IA falar.
  const autoPauseLigado =
    (config as { auto_pause_on_human_message?: boolean }).auto_pause_on_human_message === true;
  const equipeTiraIa =
    (config as { skip_if_team_contacted?: boolean | null }).skip_if_team_contacted === true;
  if (
    (autoPauseLigado || equipeTiraIa) &&
    !convState?.ai_paused_at &&
    messagesSettled.status === "fulfilled" &&
    messagesSettled.value
  ) {
    const histMsgs = messagesSettled.value.messages?.messages || [];
    // Ultra-review 2026-08-03: inclui os 2 send-paths de erro/gate — antes o
    // "posso sugerir outro?" do PRÓPRIO bot não entrava aqui e o F52 pausava a
    // IA lendo a resposta do lead como handoff humano.
    const { data: aiSends } = await supabase
      .from("execution_log")
      .select("action_payload, created_at")
      .eq("location_id", group.locationId)
      .eq("contact_id", group.contactId)
      .in("action_type", ["send_message", "send_error_message", "book_blocked_no_contact"])
      .eq("success", true)
      .order("created_at", { ascending: false })
      .limit(30);

    // GU-6 (Pedro 2026-06-04): override "passa a bola pra IA". Se o rep LIGOU
    // o agente manualmente (pill na UI) DEPOIS dessa resposta humana, a IA
    // assume mesmo assim — não re-pausa. Só re-pausa se o humano respondeu
    // MAIS RECENTE que o ai_resumed_at.
    // Race GU-6×F52 (review 2026-06-05): o convState foi lido lá no início
    // (:303), mas áudio/imagem/LLM levam SEGUNDOS. Se o rep clicou "passa a
    // bola pra IA" (GU-6) DURANTE o processamento, o convState em memória tá
    // stale (ai_resumed_at antigo/null) → re-pausaríamos e desfaríamos o
    // resume manual silenciosamente. Re-lê ai_resumed_at FRESCO agora, no
    // último instante antes de decidir. Read único indexado, fail-soft.
    let freshResumedAt: string | null =
      (convState as { ai_resumed_at?: string | null })?.ai_resumed_at ?? null;
    try {
      const { data: freshState } = await supabase
        .from("conversation_state")
        .select("ai_resumed_at")
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId)
        .maybeSingle();
      if (freshState) freshResumedAt = (freshState as { ai_resumed_at?: string | null }).ai_resumed_at ?? null;
    } catch {
      /* re-read best-effort: cai pro valor do convState inicial */
    }

    // H154: as 20 mensagens da página podem esconder a conversa da equipe (caso Josy). Busca mais
    // só quando isso muda a decisão; se a busca falhar, decide com as 20.
    const turnoDoLead = !group.syntheticTrigger;
    let mensagensDaDecisao = histMsgs;
    if (
      autoPauseLigado && !equipeTiraIa && turnoDoLead && convId &&
      precisaDeMaisHistorico({ mensagens: histMsgs, enviosDaIa: aiSends || [], agoraMs: Date.now() })
    ) {
      try {
        const maior = await ate(
          ghlClient.get<MessagesResp>(`/conversations/${convId}/messages`, { locationId: group.locationId, limit: "100" }),
          "histórico maior",
        );
        const lista = maior?.messages?.messages || [];
        if (lista.length > histMsgs.length) mensagensDaDecisao = lista;
      } catch (e) {
        console.warn("[Processor] H154: histórico maior não veio, decide com a página:", e instanceof Error ? e.message : e);
      }
    }

    // Ladder de discriminação F52 (+ fixes Marcela Lana 2026-06-05 / Alves Cury
    // F56 2026-06-10) e guardas (eco do próprio envio, MC-7 humano velho, GU-6)
    // moram em decidirPausaPeloHistorico. FONTE ÚNICA em human-takeover.ts: o
    // pill "quem dirige a conversa" (contact-controls) usa as mesmas peças.
    const decisao = decidirPausaPeloHistorico({
      mensagens: mensagensDaDecisao,
      enviosDaIa: aiSends || [],
      autoPause: autoPauseLigado,
      estrito: equipeTiraIa,
      retomadaManualEmMs: freshResumedAt ? new Date(freshResumedAt).getTime() : 0,
      agoraMs: Date.now(),
      turnoDoLead,
      esperaMin: esperaDepoisDaEquipeMin(config as { handoff_policy?: import("@/types/agent").HandoffPolicy | null }),
    });

    // H154: a equipe está na conversa agora e a pausa deste agente passa sozinha. Cala só este
    // turno: sem gravar pausa e sem aviso, porque não há o que alguém precise religar.
    if (decisao.equipeHaMin !== null) {
      log("log", `H154: a equipe escreveu há ${decisao.equipeHaMin} min, a IA espera (contato=${group.contactId})`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId || convId || "",
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "should_respond_skip",
        action_payload: { reason: `equipe_conversando:${decisao.equipeHaMin}min`, notify_rep: false, messages_swallowed: group.messages.length },
        success: true,
      });
      return;
    }

    // H160: a equipe pediu os dados à mão e o lead respondeu só "Ok". Quem está com ele é a
    // equipe, e a IA pediria a mesma coisa um minuto depois. Dado ou pergunta ela responde.
    if (
      !decisao.motivo &&
      welcomeFlow.equipeAntesDaIa &&
      !group.syntheticTrigger &&
      loteSoConfirma(group.messages, isReactiveTriggerBody)
    ) {
      const daEquipe = equipeAntesDaIa(
        histMsgs,
        { textos: extractAiSentTexts(aiSends), ids: extractAiSentIds(aiSends) },
        Date.now() - JANELA_DIALOGO_MS,
      );
      const religadaDepois = !!freshResumedAt && Date.parse(String(daEquipe?.dateAdded)) <= Date.parse(freshResumedAt);
      // Uma vez só, como no H135: o "Oi?" depois do silêncio é atendido. Erro de leitura = atende.
      const { count: jaCalou, error: jaCalouErr } =
        daEquipe && !religadaDepois
          ? await supabase
              .from("execution_log")
              .select("id", { count: "exact", head: true })
              .eq("agent_id", agent.id)
              .eq("contact_id", group.contactId)
              .eq("action_type", "team_ack_silenced")
          : { count: null, error: null };
      if (daEquipe && !religadaDepois && !jaCalouErr && !jaCalou) {
        log("log", `H160: a equipe escreveu para ${group.contactId} em ${daEquipe.dateAdded} e o lead só confirmou, a IA não entra`);
        const { error: logErr } = await supabase.from("execution_log").insert({
          agent_id: agent.id,
          conversation_id: group.conversationId || convId || "",
          contact_id: group.contactId,
          location_id: group.locationId,
          action_type: "team_ack_silenced",
          action_payload: { equipe_em: daEquipe.dateAdded, messages_swallowed: group.messages.length, body_preview: group.aggregatedBody.slice(0, 120) },
          success: true,
        });
        if (logErr) console.warn("[Processor] falha ao auditar H160:", logErr.message);
        return;
      }
    }

    // MC-7 (caso Geralda, review Marcia 2026-07-28): humano com mais de 72h não
    // pausa (a Geralda foi pausada em 27/07 por uma msg humana de 30/06). Só registra.
    if (decisao.humanoVelhoEm) {
      log(
        "log",
        `F52: outbound humano de ${decisao.humanoVelhoEm} — velho demais pra takeover, seguindo sem pausar (contato=${group.contactId})`,
      );
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId || convId || "",
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "stale_human_outbound_ignored",
        action_payload: { last_human_outbound_at: decisao.humanoVelhoEm, threshold_hours: 72 },
        success: true,
      });
    }

    if (decisao.motivo) {
      const motivoPausa = decisao.motivo;
      log("log", `${decisao.gatilho}: a equipe assumiu a conversa — pausando contato=${group.contactId}`);
      const nowIso = new Date().toISOString();
      await supabase.from("conversation_state").upsert(
        {
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId || convId || "",
          status: "handed_off",
          ai_paused_at: nowIso,
          ai_paused_reason: motivoPausa,
          updated_at: nowIso,
        },
        { onConflict: "agent_id,contact_id" },
      );
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId || convId || "",
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "ai_paused",
        action_payload: {
          reason: motivoPausa,
          trigger: decisao.gatilho,
          ...decisao.detalhe,
          messages_swallowed: group.messages.length,
        },
        success: true,
      });
      // Fix caso Jussara 2026-07-16: tira o auto-pause do SILÊNCIO. Numa conta
      // Stevo (tudo source="api") esse fallback às vezes pausa por engano e
      // engolia o lead sem a rep saber. Avisa a dona (cooldown 4h por contato,
      // reusa o dedup do handoff). Fail-soft: nunca quebra o pause.
      // 2026-08-14: `.name` sozinho vinha vazio pra lead de anúncio (só tem
      // firstName) → a rep recebia "Pausei a IA na conversa com um contato"
      // sem saber QUAL (Jussara ~20×, Priscila ~30× em 2 semanas). Mesmo
      // fallback do resto do arquivo (linha ~1229) + telefone.
      // H105: o modo estrito NÃO avisa. O aviso existe pra pausa por engano
      // ("parece de outra pessoa, se foi engano responde retoma"); no modo
      // estrito a pausa é o combinado com a conta e quem dispara é a própria
      // equipe escrevendo pro lead, então ela já sabe da conversa.
      if (decisao.gatilho === "F52_history_fallback") {
        const pausedContact =
          contactSettled.status === "fulfilled" ? contactSettled.value?.contact : undefined;
        await notifyAutoPauseToRep({
          agentId: agent.id,
          locationId: group.locationId,
          contactId: group.contactId,
          contactName: pausedContact?.name || pausedContact?.firstName || undefined,
          contactPhone: pausedContact?.phone || undefined,
          assignedUserId: pausedContact?.assignedTo,
        });
      }
      // H103: a equipe acabou de assumir (detectado pelo histórico), mas esta
      // mensagem pode ser o pedido de remarcar. Mesma regra do gate de pausa;
      // a pausa recém-gravada fica, e a confirmação roda logo abaixo.
      if (remarcacaoLigada && !group.syntheticTrigger) {
        const pedidoF52 = detectarPedidoDeRemarcacao(group.aggregatedBody || "");
        const preF52 = avaliarPreGate({
          habilitado: true,
          motivoPausa,
          pedido: pedidoF52,
          janelaAte: null,
          agora: new Date(),
        });
        if (preF52.candidato) {
          candidatoRemarcacao = { via: "pedido", pedido: pedidoF52, pausaEm: nowIso };
          log("log", `H103 candidato a remarcação logo após o F52 (${preF52.motivo})`);
        }
      }
      if (!candidatoRemarcacao) return; // não responde — humano está conduzindo
    }
  }

  // H141: a equipe atendeu na mão enquanto o lead esperava o CRM voltar, e a resposta atrasada da
  // IA entraria por cima. O F52 logo acima não pega este caso quando a IA nunca falou com o lead
  // (uma resposta só pode ser a boas-vindas automática). Cala só este turno, em qualquer agente:
  // aqui a pergunta do lead já foi respondida.
  if (
    group.esperandoCrmDesde &&
    !candidatoRemarcacao &&
    messagesSettled.status === "fulfilled" &&
    messagesSettled.value
  ) {
    const [{ data: enviosDaIa }, { data: conversa }] = await Promise.all([
      supabase
        .from("execution_log")
        .select("action_payload")
        .eq("location_id", group.locationId)
        .eq("contact_id", group.contactId)
        .in("action_type", ["send_message", "send_error_message", "book_blocked_no_contact"])
        .eq("success", true)
        .order("created_at", { ascending: false })
        .limit(30),
      supabase.from("conversation_state").select("ai_resumed_at").eq("agent_id", agent.id).eq("contact_id", group.contactId).maybeSingle(),
    ]);
    const religada = Date.parse(String((conversa as { ai_resumed_at?: string | null } | null)?.ai_resumed_at));
    const equipeEm = equipeRespondeuNaEspera(
      messagesSettled.value.messages?.messages || [],
      { textos: extractAiSentTexts(enviosDaIa), ids: extractAiSentIds(enviosDaIa) },
      { primeiraDoLead: limitesDoLote(group).primeira, religadaEmMs: Number.isNaN(religada) ? 0 : religada },
    );
    if (equipeEm) {
      log("log", `H141: a equipe respondeu durante a queda do CRM (${equipeEm}), a IA não entra por cima`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId || convId || "",
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "ai_paused_skip",
        action_payload: { reason: "crm_fora_equipe_respondeu", equipe_em: equipeEm, messages_swallowed: group.messages.length },
        success: true,
      });
      return;
    }
  }

  // Processar contato
  const contactData: Record<string, string> = {};
  let contactName = group.contactId;
  if (contactSettled.status === "fulfilled" && contactSettled.value?.contact) {
    const c = contactSettled.value.contact;
    contactName = c.name || c.firstName || group.contactId;
    if (c.firstName) contactData["contact.firstName"] = c.firstName;
    if (c.lastName) contactData["contact.lastName"] = c.lastName;
    if (c.name) contactData["contact.name"] = c.name;
    if (c.email) contactData["contact.email"] = c.email;
    if (c.phone) contactData["contact.phone"] = c.phone;
    if (c.address1) contactData["contact.address1"] = c.address1;
    if (c.city) contactData["contact.city"] = c.city;
    if (c.state) contactData["contact.state"] = c.state;
    if (c.postalCode) contactData["contact.postalCode"] = c.postalCode;
    if (c.country) contactData["contact.country"] = c.country;
    if (c.dateOfBirth) contactData["contact.dateOfBirth"] = c.dateOfBirth;
    if (c.companyName) contactData["contact.companyName"] = c.companyName;
    if (c.customFields) {
      for (const cf of c.customFields) {
        if (cf.value) {
          contactData[cf.id] = cf.value;
          if (cf.fieldKey) contactData[cf.fieldKey] = cf.value;
        }
      }
    }
  } else if (contactSettled.status === "rejected") {
    console.error("Erro ao buscar dados do contato:", contactSettled.reason);
  }

  // H103: confirma o modo remarcação com o que o CRM devolveu. A IA só entra se
  // o contato tem reunião FUTURA no calendário deste agente e se ninguém da
  // equipe escreveu dentro da janela de "humano conduzindo" do agente. Pedido
  // solto ("não vou conseguir") ainda precisa de contexto: o lembrete citado,
  // as últimas saídas falando da reunião, ou a reunião nas próximas 36h.
  let modoRemarcacao: ModoRemarcacao | null = null;
  if (candidatoRemarcacao) {
    const tzRemarcacao = location.timezone || "America/New_York";
    const agoraRemarcacao = new Date();
    const reuniao = await findExistingAppointment(ghlClient, group.contactId, group.locationId, undefined, {
      timeZone: tzRemarcacao,
    }).catch(() => null);
    const histRemarcacao =
      messagesSettled.status === "fulfilled" && messagesSettled.value
        ? messagesSettled.value.messages?.messages || []
        : [];
    const { data: enviosDaIa } = await supabase
      .from("execution_log")
      .select("action_payload, created_at")
      .eq("location_id", group.locationId)
      .eq("contact_id", group.contactId)
      .in("action_type", ["send_message", "send_error_message", "book_blocked_no_contact"])
      .eq("success", true)
      .order("created_at", { ascending: false })
      .limit(30);
    const humanoEm = ultimaSaidaHumanaEm(histRemarcacao, {
      textos: extractAiSentTexts(enviosDaIa),
      ids: extractAiSentIds(enviosDaIa),
    });
    const { citado } = separarTextoDoLead(group.aggregatedBody || "");
    const contexto =
      falaDaReuniao(citado) ||
      ultimasSaidas(histRemarcacao, agoraRemarcacao).some(falaDaReuniao) ||
      reuniaoEmBreve(reuniao, agoraRemarcacao);
    const decisao = confirmarEntrada({
      via: candidatoRemarcacao.via,
      pedido: candidatoRemarcacao.pedido,
      reuniao,
      calendarioDoAgente: config.calendar_id || null,
      ultimaSaidaHumanaEm: humanoEm,
      janelaAbertaEm: (convState as { reschedule_window_opened_at?: string | null } | null)
        ?.reschedule_window_opened_at,
      humanoAtivoMin: getHandoffPolicy(
        config as { handoff_policy?: import("@/types/agent").HandoffPolicy | null },
      ).skip_if_human_replied_within_minutes,
      contextoFalaDaReuniao: contexto,
      agora: agoraRemarcacao,
    });
    if (decisao.fecharJanela) await fecharJanelaDeRemarcacao(supabase, agent.id, group.contactId);
    await supabase.from("execution_log").insert({
      agent_id: agent.id,
      location_id: group.locationId,
      contact_id: group.contactId,
      conversation_id: group.conversationId,
      action_type: decisao.entra ? "reschedule_mode_turn" : "reschedule_skip",
      action_payload: {
        via: candidatoRemarcacao.via,
        regra: candidatoRemarcacao.pedido?.regra ?? null,
        motivo: decisao.motivo,
        appointment_id: reuniao?.id ?? null,
        appointment_start: reuniao?.startTime ?? null,
        ultima_saida_humana_em: humanoEm,
        messages_swallowed: decisao.entra ? 0 : group.messages.length,
      },
      success: true,
    });
    if (!decisao.entra || !reuniao) {
      log("log", `H103 SKIP remarcação (${decisao.motivo}) — conversa segue com a equipe`);
      return;
    }
    modoRemarcacao = {
      via: candidatoRemarcacao.via,
      tipo: candidatoRemarcacao.pedido?.tipo ?? null,
      reuniao,
      rotulo: rotuloReuniao(reuniao.startTime, tzRemarcacao),
      fuso: rotuloFuso(tzRemarcacao),
    };
    log("log", `H103 MODO REMARCAÇÃO: reunião ${reuniao.id} (${modoRemarcacao.rotulo})`);
  }

  // 4. Mesclar com conversation_state (dados coletados pela IA têm prioridade)
  const previousCollectedData = (convState?.collected_data as Record<string, string>) || {};
  const collectedData = { ...contactData, ...previousCollectedData };

  // H115 (caso Alves Cury 03/11/2026): fuso do lead. Estado coletado ou do
  // contato primeiro ("Texas (Austin)", "Flórida", "FL"); sem estado, o que ele
  // citou na mensagem deste turno ("2 PM de Austin"). Só com auto_detect ligado.
  // H140: o agente que grava o fuso no contato ouve primeiro o que o lead disse na conversa.
  const gravaFuso = gravaFusoNoContato(config as Parameters<typeof gravaFusoNoContato>[0]);
  const lugarDoLead: LugarDoLead = {
    dito: estadoColetado(previousCollectedData),
    doCadastro: collectedData["contact.state"] || "",
    fusoDoContato: contactSettled.status === "fulfilled" ? contactSettled.value?.contact?.timezone : null,
  };
  let fusoDoTurno: FusoDaConversa = { fuso: null, dito: false };
  if ((config as { timezone_config?: { auto_detect_from_state?: boolean } | null }).timezone_config?.auto_detect_from_state) {
    const fala = group.syntheticTrigger ? "" : separarTextoDoLead(group.aggregatedBody || "").proprio;
    const estado =
      collectedData["contact.state"] || collectedData["state"] || collectedData["estado_onde_mora"] || collectedData["estado"] || "";
    fusoDoTurno = gravaFuso
      ? fusoDaConversa(lugarDoLead, fala)
      : { fuso: fusoDoEstado(estado) ?? fusoNaFalaDoLead(fala), dito: false };
  }
  const fusoLead = fusoDoTurno.fuso;

  // 5. Processar slots (e detectar fail irrecuperável para guardrail)
  let availableSlots = "";
  let slotsFetchFailed = false;
  // H58: lista ISO crua dos slots do turno — vai pro executeActions validar o
  // start_time de book/reschedule (booking fantasma fora da lista = bloqueado).
  // undefined quando shouldFetchSlots=false (sem calendário → back-compat).
  let offeredSlotsIso: string[] | undefined;
  // H128: dias em que o lead disse que está fora (null = nada dito).
  let agendaAusencia: AgendaComAusencia | null = null;
  // H140: antecedência mínima por agente, e o que já oferecemos ao lead (relido do que saiu).
  const antecedencia = antecedenciaMinima(config as Parameters<typeof antecedenciaMinima>[0]);
  const quantoAntesLigado = ofereceQuantoAntes(config as Parameters<typeof ofereceQuantoAntes>[0]);
  const conferirOfertaLida = !quantoAntesLigado && leadEmOutroFuso(fusoLead?.tz, location.timezone || "America/New_York");
  const falasNossas =
    (antecedencia > 0 || quantoAntesLigado || conferirOfertaLida) && messagesSettled.status === "fulfilled"
      ? agruparFalas((messagesSettled.value?.messages?.messages || []).filter((m) => isChatMessageType(m.messageType)), 20, location.timezone || "America/New_York")
      : [];
  const lerFala = formatoDataDoAgente((config as { personality?: unknown }).personality) === "us" ? deDataAmericana : undefined;
  let jaOferecidos: string[] = [];
  if (shouldFetchSlots) {
    if (slotsSettled.status === "fulfilled" && slotsSettled.value) {
      const tz = location.timezone || "America/New_York";
      // F48 (Pedro 2026-06-04): formatter compartilhado. Antes truncava em
      // slice(0,8) → agente só via manhã/início de tarde e mentia sobre o
      // último horário do dia. Agora mostra o dia inteiro (cap 30/dia) sempre
      // incluindo o último slot real.
      // H58 (caso Jussara 2026-07-26): corta o que está FORA DO EXPEDIENTE antes
      // de o modelo ver. O calendário do Spark Leads não conhece a janela da
      // agente (aceita 8h numa operação que atende 9h-21h), então o free-slots
      // devolvia 8h e o agente oferecia de boa fé — a Valeria recebeu "segunda
      // às 8h da manhã" e a Lena foi marcada 28/07 às 08:00 e sumiu. Instrução
      // de prompt não conserta dado errado na ENTRADA; filtrar aqui, sim.
      // Como o slot-guard valida o booking contra ESTA lista, o filtro também
      // impede que um start_time fora da janela seja aceito.
      const noExpediente = filterSlotsToBusinessHours(slotsSettled.value, tz);
      // H140: o horário que já oferecemos continua valendo, senão recusaríamos o próprio
      // convite quando o lead demora a responder.
      jaOferecidos = horariosJaOferecidos(falasNossas, extractSlotIsoList(noExpediente), tz, { fusoLead: fusoLead?.tz, ler: lerFala });
      const comAntecedencia = (s: Record<string, unknown>) => filtrarAntecedencia(s, slotsNow, antecedencia, jaOferecidos);
      let slotsNaJanela = comAntecedencia(noExpediente);
      // H128 (chamado 492): dia em que o lead disse que está fora sai da lista, e com a
      // lista curta demais buscamos a partir da volta dele. Mesma escola do filtro acima.
      {
        const agoraAus = new Date();
        const recebidas = group.messages.map((m) => m.received_at).filter((x): x is string => !!x).sort();
        agendaAusencia = await agendaComAusencia({
          slots: slotsNaJanela,
          falas: await falasDaConversa({
            supabase,
            locationId: group.locationId,
            contactId: group.contactId,
            historico:
              messagesSettled.status === "fulfilled" ? messagesSettled.value?.messages?.messages || [] : [],
            turno:
              group.syntheticTrigger || !group.aggregatedBody
                ? null
                : {
                    texto: group.aggregatedBody,
                    desde: recebidas[0] ?? agoraAus.toISOString(),
                    em: recebidas[recebidas.length - 1] ?? agoraAus.toISOString(),
                  },
            agora: agoraAus,
          }),
          tzLead: fusoLead?.tz ?? tz,
          tzConta: tz,
          agora: agoraAus,
          fimDaJanela: new Date(Number(slotsEndDate)),
          buscarDesde: (desde) =>
            withRetry(
              () =>
                ghlClient.get<SlotsResp>(`/calendars/${config.calendar_id}/free-slots`, {
                  startDate: String(desde.getTime()),
                  endDate: String(
                    desde.getTime() + slotWindowDays(config as { slot_window_days?: number | null }) * 24 * 60 * 60 * 1000,
                  ),
                }),
              { maxRetries: 1, baseDelayMs: 200, label: "free-slots-volta" },
            ),
        });
        slotsNaJanela = comAntecedencia(agendaAusencia.slots);
        if (agendaAusencia.ausencias.length > 0) {
          log("log", `H128 lead fora: ${agendaAusencia.rotulo} (${agendaAusencia.retirados} horários retirados)`);
          const { error: ausErr } = await supabase.from("execution_log").insert({
            agent_id: agent.id,
            location_id: group.locationId,
            contact_id: group.contactId,
            conversation_id: group.conversationId,
            action_type: "lead_absence",
            action_payload: {
              periodo: agendaAusencia.rotulo,
              regras: [...new Set(agendaAusencia.ausencias.map((a) => a.regra))],
              trecho: agendaAusencia.ausencias[agendaAusencia.ausencias.length - 1].trecho,
              horarios_retirados: agendaAusencia.retirados,
              buscou_depois_da_volta: agendaAusencia.buscouMais,
            },
            success: true,
          });
          if (ausErr) console.warn("[Processor] falha ao auditar ausência do lead:", ausErr.message);
        }
      }
      availableSlots = formatAvailableSlots(slotsNaJanela, tz, 30, fusoLead?.tz ?? null);
      offeredSlotsIso = extractSlotIsoList(slotsNaJanela);
      const dayCount = availableSlots ? availableSlots.split("\n").length : 0;
      console.log(`[FreeSlots] Formatted ${dayCount} days`);
      if (dayCount === 0) {
        console.warn(`[FreeSlots] No slots found — calendar may be full or misconfigured`);
      }
    } else {
      slotsFetchFailed = true;
      offeredSlotsIso = []; // fetch falhou → booking bloqueado neste turno (runtime já proíbe)
      console.error(
        `[FreeSlots] All retries failed:`,
        slotsSettled.status === "rejected"
          ? (slotsSettled.reason instanceof Error ? slotsSettled.reason.message : slotsSettled.reason)
          : "unknown",
      );
    }
  } else {
    console.log(`[FreeSlots] Skipped: calendar_id=${config.calendar_id || "NONE"} objective=${config.objective}`);
  }

  // H112: agenda travada por etiqueta (ver booking-tag-gate.ts). Sem a etiqueta
  // exigida, o modelo não recebe horário e a lista do turno fica vazia, o que faz
  // o slot-guard do H58 recusar qualquer book_appointment. Sem config, nada muda.
  let agendaTravada = false;
  {
    const veredito = agendaLiberadaPorEtiqueta(
      (config as { booking_tag_gate?: unknown }).booking_tag_gate,
      etiquetasDoContato(contactSettled.status === "fulfilled" ? contactSettled.value?.contact : null),
    );
    if (!veredito.liberada && shouldFetchSlots) {
      agendaTravada = true;
      availableSlots = "";
      offeredSlotsIso = [];
      log("log", `agenda travada por etiqueta (${veredito.motivo}): horários fora do turno de ${group.contactId}`);
      const { error: gateLogErr } = await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "booking_gate_blocked",
        action_payload: { motivo: veredito.motivo },
        success: true,
      });
      if (gateLogErr) console.warn("[Processor] falha ao auditar agenda travada:", gateLogErr.message);
    }
  }

  // 7. Construir prompt (data/hora no timezone da location, NAO em UTC)
  const locationTz = location.timezone || "America/New_York";
  const currentDateInTz = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: locationTz,
  });
  const currentTimeInTz = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: locationTz,
  });

  // Buscar feedback + knowledge base em paralelo (queries independentes)
  const [{ data: feedbackData }, { data: kbData }] = await Promise.all([
    supabase
      .from("agent_feedback")
      .select("rating, ai_message, suggestion")
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: false })
      .limit(20),
    supabase
      .from("knowledge_base")
      .select("title, type, content, file_name, file_url, description, usage_instructions")
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: true }),
  ]);

  const knowledgeBase = (kbData || []) as import("@/lib/ai/sales-prompt-builder").KnowledgeBaseItem[];

  // Redução de custo lead-facing (2026-07): flag que liga o modo cache-otimizado
  // (reposiciona o volátil pro runtime + TTL 1h no prefixo estável). Default OFF =
  // comportamento de hoje, byte-idêntico. Achado: o carrier RAG por-mensagem
  // vazava pro system e quebrava o cache em 94% dos turnos (net-negativo, +15%).
  // Ver _planning/lead-agents-cost-reduction-2026-07/ESTUDO.md.
  const cacheOptimized = process.env.LEAD_CACHE_OPTIMIZED === "1";
  // Chunks recuperados por RAG (carrier) — no modo otimizado vão pro runtime (user
  // message), NÃO pro system, senão quebram o cache do prefixo estável todo turno.
  const retrievedKnowledge: import("@/lib/ai/sales-prompt-builder").KnowledgeBaseItem[] = [];

  // KB parte B: templates via carrier RAG. Se o agente tem enabled_kbs (NLG/
  // Brazillionaires), recupera chunks relevantes da carrier_knowledge pela
  // mensagem do lead e injeta como conhecimento. Gated + fail-safe (erro =
  // segue sem). Mesma infra do SparkBot (search_carrier_knowledge).
  const enabledKbs = Array.isArray((config as { enabled_kbs?: unknown }).enabled_kbs)
    ? ((config as { enabled_kbs?: string[] }).enabled_kbs as string[])
    : [];
  if (enabledKbs.length > 0 && group.aggregatedBody && group.aggregatedBody.trim().length >= 3) {
    try {
      const { retrieveCarrierKnowledge, carrierLabel } = await import("@/lib/knowledge/carrier-retrieval");
      const chunks = await retrieveCarrierKnowledge(enabledKbs, group.aggregatedBody, 3);
      for (const c of chunks) {
        const item = { title: `[${carrierLabel(c.carrier)}] ${c.title}`, type: "text" as const, content: c.content };
        // Modo otimizado: chunk por-mensagem vai pro runtime (não quebra o cache do
        // system). Modo legado (flag OFF): empilha na KB do system, como hoje.
        if (cacheOptimized) retrievedKnowledge.push(item);
        else knowledgeBase.push(item);
      }
      if (chunks.length > 0) {
        console.log(`[Queue] carrier RAG: +${chunks.length} chunks (${enabledKbs.join(",")}) agent=${agent.id}`);
      }
    } catch (err) {
      console.warn("[Queue] carrier RAG falhou (segue sem):", err instanceof Error ? err.message : err);
    }
  }

  // F37 (Pedro 2026-05-29): Lead awareness + handoff inteligente.
  // Antes de chamar LLM, carrega histórico do Spark Leads (msgs antigas, notas,
  // opp stage, tags) e avalia se bot deve responder OU silenciar+notificar rep.
  // Tudo gated por config — agentes sem flags ON têm comportamento idêntico.
  let leadHistory: import("@/types/agent").LeadContext | undefined;
  const leadHistoryCfg = getLeadHistoryConfig(config as { lead_history_config?: import("@/types/agent").LeadHistoryConfig | null });
  const handoffPol = getHandoffPolicy(config as { handoff_policy?: import("@/types/agent").HandoffPolicy | null });
  // Carrega o histórico do lead se a MEMÓRIA DO LEAD ou o HANDOFF precisarem.
  // Fix review 2026-06-05: antes só carregava com lead_history ON; com handoff ON
  // e lead_history OFF, o gate de handoff (que PRECISA do histórico) nunca
  // disparava — o agente nunca passava a bola pro humano. Pro handoff-only usa um
  // config enxuto (msgs + opps); mas só INJETA no prompt quando a memória do lead
  // está ON de fato (promptCtx.leadHistory abaixo).
  // P1 (review 2026-06-05): invalida o cache do lead-history no início do turno
  // (= a cada novo inbound) — senão o cache de 5min servia histórico STALE pra
  // contatos em conversa ativa (bot perdia o contexto recente). A função
  // invalidateLeadHistoryCache estava exportada mas NUNCA era chamada.
  invalidateLeadHistoryCache(group.contactId);
  const loadHistoryCfg = leadHistoryCfg.enabled
    ? leadHistoryCfg
    : handoffPol.enabled
      ? { ...leadHistoryCfg, enabled: true, include_opportunities: true }
      : null;
  if (loadHistoryCfg && locationForBilling?.company_id) {
    leadHistory = await loadLeadHistory(
      group.contactId,
      locationForBilling.company_id,
      group.locationId,
      loadHistoryCfg,
      locationTz,
    );
    if (leadHistoryCfg.enabled) {
      log("log", `lead_history loaded: msgs=${leadHistory.recent_messages.length} notes=${leadHistory.notes.length} opps=${leadHistory.opportunities.length} (${leadHistory.fetch_ms}ms)`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "lead_history_loaded",
        action_payload: {
          messages: leadHistory.recent_messages.length,
          notes: leadHistory.notes.length,
          opportunities: leadHistory.opportunities.length,
          fetch_ms: leadHistory.fetch_ms,
        },
        success: true,
      });
    }
  }

  // H116 (casos Ricardo, Jorginho, Selis, Walter, Vanide: ativação em lote de
  // 02/11 na Alves Cury). Turno PROATIVO de gatilho em contato que já tem
  // história:
  //  - reunião FUTURA marcada: a IA não entra. O papel dela (qualificar e marcar)
  //    já foi cumprido; abordar só confunde (Ricardo ouviu "conseguiu
  //    participar?" 4 h antes do Zoom).
  //  - conversa anterior com a equipe: o turno é RETOMADA, não 1º contato. Sem
  //    isto a instrução proativa ("cumprimente, mencione o motivo, qualifique")
  //    fazia a IA se reapresentar e perguntar de novo o estado já respondido.
  if (group.syntheticTrigger && leadHistory) {
    const agoraMs = Date.now();
    const futura = (leadHistory.reunioes || []).find((r) => {
      const t = Date.parse(r.inicioIso);
      return t > agoraMs && t - agoraMs < 21 * 86400_000;
    });
    if (futura) {
      log("log", `H116: turno proativo descartado, o lead já tem reunião futura (${futura.inicioIso})`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "proactive_skipped_future_appointment",
        action_payload: { reuniao: futura.inicioIso, titulo: futura.titulo ?? null, kind: group.syntheticTrigger.kind },
        success: true,
      });
      return;
    }
    const conversaAnterior = leadHistory.recent_messages.some(
      (m) => m.direction === "inbound" || isHumanOutboundSource(m.source),
    );
    if (conversaAnterior) {
      group.aggregatedBody +=
        "\n[RETOMADA: este contato JÁ conversou com a nossa equipe (veja o HISTÓRICO). NÃO é primeiro contato: não se apresente como se fosse a primeira vez, não pergunte o que ele já respondeu (estado, profissão, objetivo) e não cobre nada. Retome a partir da ÚLTIMA mensagem da conversa, com naturalidade, e conduza para o próximo passo que ainda falta.]";
      log("log", "H116: turno proativo em contato com histórico, vira retomada");
    }
  }

  // Handoff gate: avalia DEPOIS de carregar histórico (precisa contexto).
  if (handoffPol.enabled && leadHistory) {
    const decision = evaluateShouldRespond(leadHistory, group.aggregatedBody, handoffPol);
    // H103: no modo remarcação a janela de "humano conduzindo" já foi aplicada
    // na confirmação (mesmo `skip_if_human_replied_within_minutes`), e o humano
    // que pausou a conversa É o motivo de a IA estar aqui. "Lead pediu humano"
    // continua barrando.
    const humanoJaAvaliado =
      !!modoRemarcacao && decision.decision === "skip" && decision.reason.startsWith("human_replied_recently");
    if (decision.decision === "skip" && !humanoJaAvaliado) {
      log("log", `SKIP por handoff policy: ${decision.reason}`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "should_respond_skip",
        action_payload: { reason: decision.reason, notify_rep: decision.notify_rep },
        success: true,
      });
      // Se policy pede pra avisar rep, dispara handoff notification.
      if (decision.notify_rep) {
        try {
          const result = await notifyRepViaSparkbot({
            agentId: agent.id,
            locationId: group.locationId,
            contactId: group.contactId,
            decision,
            leadContext: leadHistory,
            currentInboundBody: group.aggregatedBody,
          });
          log("log", `handoff notify: notified=${result.notified} rep=${result.rep_id || "—"} skipped=${result.skipped_reason || "—"}`);
        } catch (err) {
          console.warn("[handoff] notify falhou (não-bloqueante):", err instanceof Error ? err.message : err);
        }
      }
      return;
    }
  }

  // H140: as 2 opções mais próximas, prontas para o modelo. Fica de fora do turno que mexe em
  // reunião marcada e de quem viaja sem dizer até quando (ali a pergunta vem antes da oferta).
  const oQueOLeadLeu = {
    slotsIso: offeredSlotsIso ?? [],
    fusoLista: locationTz,
    fusoLead: fusoLead?.tz ?? null,
    agora: slotsNow,
    // O que saiu depois da mensagem dele, ele ainda não tinha lido.
    falas: falasNossas.filter((f) => !(Date.parse(String(f.em)) > limitesDoLote(group).ultima.getTime())),
    jaOferecidos,
    ler: lerFala,
    citado: separarTextoDoLead(group.aggregatedBody || "").citado,
  };
  // A equipe pode ter marcado na mão: a conversa não fica "booked", mas a reunião existe.
  const semOferta = !!modoRemarcacao || convState?.status === "booked" || !!leadHistory?.reunioes?.some((r) => Date.parse(r.inicioIso) > Date.now()) || (!!agendaAusencia?.semVolta && !agendaAusencia.rotulo);
  const quantoAntes = quantoAntesLigado ? montarQuantoAntes({ ...oQueOLeadLeu, antecedenciaMin: antecedencia, semOferta }) : null;
  // H158: nos outros agentes, só as duas opções que o lead de outro fuso leu (a guarda confere o agendamento).
  const ordemLida = conferirOfertaLida && !semOferta ? ordemLidaPeloLead(oQueOLeadLeu) : null;

  const promptCtx = {
    config,
    // custom_agent (Plataforma Modular) roda no runtime de lead provado, mas com
    // framing NEUTRO (C2-4 ultra-review 2026-05-26): antes era forçado a
    // "sales_agent" e herdava as REGRAS INVIOLÁVEIS DE VENDAS, que brigavam com o
    // custom_instructions de um agente não-comercial. Agora passa o tipo real e o
    // prompt builder dá um enquadramento que defere ao custom_instructions.
    agentType: (agent.type === "recruitment_agent"
      ? "recruitment_agent"
      : agent.type === "custom_agent"
        ? "custom_agent"
        : "sales_agent") as "sales_agent" | "recruitment_agent" | "custom_agent",
    contactName,
    contactId: group.contactId,
    collectedData,
    locationName: location.location_name || "Nossa empresa",
    currentDate: `${currentDateInTz}, ${currentTimeInTz}`,
    timezone: locationTz,
    availableSlots,
    slotsUnavailable: slotsFetchFailed,
    // Agenda consultada OK porém sem dias livres (cheia/bloqueada) → branch
    // anti-stalling no buildRuntimeContext (Pedro 2026-06-28).
    slotsEmpty: shouldFetchSlots && !slotsFetchFailed && !agendaTravada && availableSlots.trim() === "",
    // H112: agenda travada por etiqueta (o runtime avisa no lugar dos horários).
    agendaTravada,
    // H134: data mês/dia + hoje/amanhã para o lead nos EUA (opt-in do agente).
    formatoData: formatoDataDoAgente((config as { personality?: unknown }).personality),
    // H115: fuso do lead (lista anotada + seção FUSO DO LEAD no runtime).
    fusoLead,
    // H140: as 2 opções mais próximas e a nossa última oferta.
    quantoAntes,
    // H128: período em que o lead disse que está fora.
    ausenciaLead: agendaAusencia
      ? { rotulo: agendaAusencia.rotulo || null, semVolta: agendaAusencia.semVolta }
      : null,
    feedback: feedbackData as { rating: "positive" | "negative"; ai_message: string; suggestion?: string }[] || [],
    knowledgeBase: knowledgeBase.length > 0 ? knowledgeBase : undefined,
    priorTurnCount: conversationTurns.length,
    // F37: passa lead history pro prompt-builder injetar buildLeadHistorySection.
    // Só injeta se a memória do lead está ON — o handoff pode ter carregado o
    // leadHistory só pro gate, e isso não deve poluir o prompt. Review 2026-06-05.
    leadHistory: leadHistoryCfg.enabled ? leadHistory : undefined,
    // Redução de custo (2026-07): no modo otimizado, o builder tira o volátil
    // (lead history + carrier RAG) do system e joga no runtime → system estável.
    retrievedKnowledge: cacheOptimized ? retrievedKnowledge : undefined,
    cacheOptimized,
    // H103: turno de remarcação numa conversa da equipe (ausente = prompt igual).
    modoRemarcacao: modoRemarcacao ?? undefined,
  };
  // Plataforma Modular (Fase 2): roteia a montagem do prompt pelo motor unificado
  // quando AGENT_MOTOR_UNIFIED tá ON. Como o assembler delega pro mesmo
  // buildSystemPrompt, o output é idêntico (paridade — test-sales-parity.ts).
  // Flag OFF (default) = caminho legado, byte-a-byte igual.
  const systemPrompt = isUnifiedMotorEnabled()
    ? assembleSystemPrompt({
        templateKey: templateKeyForAgentType(agent.type),
        audience: "lead",
        leadArgs: promptCtx,
      })
    : buildSystemPrompt(promptCtx);
  const runtimeContext = buildRuntimeContext(promptCtx);
  const responseSchema = buildResponseJsonSchema(promptCtx);

  // 6. Chamar OpenAI (com imagens se houver)
  const imageInputs: ImageInput[] = group.processedMedia
    .filter((m) => m.type === "image" && !m.error)
    .map((m) => ({ url: m.url, base64DataUri: m.base64DataUri }));

  // F59 (Fix bug observado em prod 2026-06-04): se o histórico do Spark Leads
  // veio VAZIO (fetch falhou mesmo com retry, ou a API retornou 0 msgs) mas essa
  // já é uma conversa CONHECIDA, reconstrói do nosso próprio DB pra IA não
  // cold-startar ("Oi! Sou Assistente... já tenho seus dados aqui"). Roda só aqui,
  // depois dos gates de skip (F52/targeting/should-respond), pra não gastar query
  // nem emitir signal à toa. Se o DB também não tiver nada, é conversa nova mesmo
  // (vazio é correto, sem dano).
  if (conversationTurns.length === 0) {
    const dbTurns = await reconstructHistoryFromDb({
      supabase,
      locationId: group.locationId,
      contactId: group.contactId,
      limit: 30,
    });
    if (dbTurns.length > 0) {
      conversationTurns = dbTurns;
      const ghlFailed = messagesSettled.status === "rejected";
      log("warn", `F59 history fallback: ${dbTurns.length} turns reconstruídos do DB (Spark Leads ${ghlFailed ? "falhou" : "vazio"})`);
      reportError({
        title: "Lead history vazio do Spark Leads — fallback DB",
        feature: "queue-processor",
        severity: "medium",
        description: `O fetch de histórico do Spark Leads veio vazio (${ghlFailed ? "rejeitado após retry" : "0 msgs"}); reconstruí ${dbTurns.length} turns do nosso DB pra evitar cold-start.`,
        metadata: {
          locationId: group.locationId,
          contactId: group.contactId,
          convId,
          ghlFailed,
          reconstructedTurns: dbTurns.length,
        },
      });
    }
  }

  // Rolling summarization: se histórico passou de threshold, condensar
  // mensagens antigas num resumo reaproveitável (cacheado em conversation_state).
  const compressed = await compressHistory({
    turns: conversationTurns,
    cachedSummary: (convState as { history_summary?: string } | null)?.history_summary,
    cachedCoveredCount: (convState as { history_summary_covers_count?: number } | null)?.history_summary_covers_count,
    billing: {
      locationId: group.locationId,
      companyId: location.company_id,
      agentId: agent.id,
      contactId: group.contactId,
      usesCustomKey: usesCustomKeyForAudio,
    },
  });
  if (compressed.regenerated && compressed.summary) {
    // Persistir summary atualizado. Fire-and-forget para não atrasar a resposta.
    void supabase
      .from("conversation_state")
      .update({
        history_summary: compressed.summary,
        history_summary_covers_count: compressed.coveredCount,
      })
      .eq("agent_id", agent.id)
      .eq("contact_id", group.contactId);
  }

  // Fix CRIT-2 (deep review 2026-05-05): se aggregatedBody=="" (lead mandou
  // só mídia que falhou no parse, ex: PDF com pdf_reading=false), Claude
  // rejeita 400 "text content blocks must be non-empty". Fallback string
  // descritiva pro LLM saber que houve algo enviado.
  const safeNewMessages = group.aggregatedBody && group.aggregatedBody.trim()
    ? group.aggregatedBody
    : "[contato enviou conteúdo não processável (mídia ou anexo)]";

  // Fix MED-7: detectar Claude por prefix em vez de hardcoded version list.
  // Antes: hardcoded ["claude-sonnet-4-6", "claude-haiku-4-5", ...] —
  // quando admin selecionava claude-sonnet-4-7 (ou versão futura), caía em
  // OpenAI client + erro modelo desconhecido. Default Sonnet.
  let aiResult = await processWithAI({
    systemPrompt,
    runtimeContext,
    conversationMessages: compressed.turns,
    conversationHistory: "",
    newMessages: safeNewMessages,
    model: config.ai_model || "claude-sonnet-4-6",
    images: imageInputs.length > 0 ? imageInputs : undefined,
    responseSchema,
    priorTurnCount: conversationTurns.length,
    // Redução de custo (2026-07): 1h no prefixo estável só no modo otimizado
    // (queue é sempre inbound). Flag OFF = undefined = 5m default de hoje.
    cacheTtl: cacheOptimized ? "1h" : undefined,
  });

  if (!aiResult.success || !aiResult.response) {
    throw new Error(aiResult.error || "Falha no processamento AI");
  }

  // F45 (Fix bug observado em prod 2026-06-04): retry-once ANTES de mandar
  // "Desculpa, tive um problema técnico" pro lead.
  // Causa raiz: system_prompt_override de cliente pode instruir o modelo a
  // emitir tokens NÃO-JSON (#Correto, "should_send_message": false "sem JSON")
  // que conflitam com o contrato JSON da plataforma → parseAIResponse falha →
  // lead recebe a genérica. Um único retry com lembrete firme de JSON (anexado
  // à user message pra preservar o cache do system prefix) recupera o slip na
  // quase totalidade dos casos. Se o retry TAMBÉM falhar, segue pra trava de
  // "2 falhas seguidas → pausa" abaixo (lead não recebe genérica em loop).
  if (aiResult.parse_failed) {
    log("warn", "parse_failed — retry 1x com lembrete de JSON antes de cair na genérica");
    const retry = await processWithAI({
      systemPrompt,
      runtimeContext,
      conversationMessages: compressed.turns,
      conversationHistory: "",
      newMessages:
        safeNewMessages +
        '\n\n[SISTEMA: sua resposta anterior não veio no formato JSON exigido. Responda AGORA SOMENTE com o objeto JSON válido especificado, com o campo "message" preenchido com a resposta ao cliente. NÃO use #Correto nem qualquer texto fora do JSON.]',
      model: config.ai_model || "claude-sonnet-4-6",
      images: imageInputs.length > 0 ? imageInputs : undefined,
      responseSchema,
      priorTurnCount: conversationTurns.length,
      cacheTtl: cacheOptimized ? "1h" : undefined,
    });
    if (retry.success && retry.response && !retry.parse_failed) {
      log("log", "retry recuperou JSON válido — lead não recebe a genérica");
      aiResult = retry;
    } else {
      log("error", "retry também falhou no parse — segue pra trava de pausa");
    }
  }

  // Re-narrow pós-retry (o reassign acima alarga o tipo de aiResult.response).
  if (!aiResult.success || !aiResult.response) {
    throw new Error(aiResult.error || "Falha no processamento AI");
  }

  // H88 rodada 2 (juiz venda-evasiva 31/08): pergunta repetida DENTRO da
  // conversa. A regra do prompt ("refaça 1x com palavras diferentes; depois
  // siga sem o dado") vazou — o bot perguntou o estado 3× (2 delas VERBATIM),
  // reproduzindo a classe "pediu nome 5×" que derrubou a conta 2 vezes. A 3ª
  // ocorrência do mesmo pedido é bloqueada: 1 regeneração com diretiva; se
  // repetir de novo, a re-pergunta é REMOVIDA deterministicamente (a parte que
  // responde o lead fica; o fluxo segue sem o dado, como o prompt já mandava).
  const falaDoLead = separarTextoDoLead(group.aggregatedBody || "");
  const historicoDoTurno =
    messagesSettled.status === "fulfilled" ? messagesSettled.value?.messages?.messages || [] : [];
  const ultimasFalas = agruparFalas(historicoDoTurno.filter((m) => isChatMessageType(m.messageType)));
  if (!group.syntheticTrigger) {
    const combinando = { lead: falaDoLead.proprio, falas: ultimasFalas.map((f) => f.texto) };
    const assistantPrior = conversationTurns
      .filter((t) => t.role === "assistant")
      .map((t) => t.content);
    const bolhasCand = Array.isArray(aiResult.response.message)
      ? aiResult.response.message.filter((m): m is string => typeof m === "string")
      : aiResult.response.message
        ? [String(aiResult.response.message)]
        : [];
    const candTexto = bolhasCand.join("\n");
    if (candTexto.trim() && assistantPrior.length >= 2) {
      const veredito = turnRepeatVerdict(candTexto, assistantPrior, combinando);
      const contaAntiga = veredito.repeated ? veredito : turnRepeatVerdict(candTexto, assistantPrior);
      // H146: o registro guarda o rascunho e o que foi feito com ele, inclusive quando a regra soltou.
      let desfecho = contaAntiga.repeated ? "turn_repeat_released" : null;
      if (veredito.repeated) {
        log("warn", `pergunta repetida ${veredito.occurrences}x na conversa — regenerando 1x`);
        const retryRepeat = await processWithAI({
          systemPrompt,
          runtimeContext,
          conversationMessages: compressed.turns,
          conversationHistory: "",
          newMessages:
            `${safeNewMessages}\n\n${recadoDeRepeticao(veredito)}`,
          model: config.ai_model || "claude-sonnet-4-6",
          images: imageInputs.length > 0 ? imageInputs : undefined,
          responseSchema,
          priorTurnCount: conversationTurns.length,
          cacheTtl: cacheOptimized ? "1h" : undefined,
        });
        const retryBolhas =
          retryRepeat.success && retryRepeat.response && !retryRepeat.parse_failed
            ? Array.isArray(retryRepeat.response.message)
              ? retryRepeat.response.message.filter((m): m is string => typeof m === "string")
              : retryRepeat.response.message
                ? [String(retryRepeat.response.message)]
                : []
            : [];
        const retryOk =
          retryBolhas.length > 0 &&
          !falaSobreOLead(retryBolhas.join("\n")) &&
          !turnRepeatVerdict(retryBolhas.join("\n"), assistantPrior, combinando).repeated;
        // strip vazio (a resposta ERA só a re-pergunta) mantém o original: 3ª pergunta ainda é melhor que
        // turno mudo.
        desfecho = "turn_repeat_kept";
        if (retryOk && retryRepeat.success && retryRepeat.response) {
          aiResult = retryRepeat;
          desfecho = "turn_repeat_regenerated";
        } else {
          const strip = stripRepeatedAsks(bolhasCand, assistantPrior, combinando);
          if (strip.stripped && strip.messages.length > 0) {
            aiResult.response.message = strip.messages;
            desfecho = "turn_repeat_stripped";
          }
        }
      }
      if (desfecho) {
        await supabase.from("execution_log").insert({
          agent_id: agent.id,
          location_id: group.locationId,
          contact_id: group.contactId,
          conversation_id: group.conversationId,
          action_type: desfecho,
          action_payload: { matched: (contaAntiga.matched || "").slice(0, 160), occurrences: contaAntiga.occurrences, mesma_oferta: !!veredito.mesmaOferta, rascunho: candTexto.slice(0, 400) },
          success: true,
        });
      }
    }
  }
  if (!aiResult.success || !aiResult.response) {
    throw new Error(aiResult.error || "Falha no processamento AI");
  }

  // H115 (caso Alves Cury 03/11/2026, Izolismaria): guardas de agenda. Cada
  // "dia + hora" oferecido tem que existir na agenda do turno (data errada com o
  // dia certo é corrigida; oferta inventada refaz o turno 1x e, se insistir, vira
  // a oferta determinística), e o agendamento tem que cair no horário que o lead
  // disse no fuso DELE ("2 PM de Austin" não é 2 PM ET). Ver agenda-guard.ts.
  if (!aiResult.parse_failed) {
    const guardaAgenda = await aplicarGuardasDeAgenda({
      resposta: aiResult.response,
      slotsIso: offeredSlotsIso,
      fusoLista: locationTz,
      fusoLead: fusoLead?.tz ?? null,
      mensagemDoLead: group.syntheticTrigger ? "" : falaDoLead.proprio,
      pularOferta: convState?.status === "booked" || !!modoRemarcacao,
      // H128: dias em que o lead disse que está fora (a lista já vem sem eles).
      ausencia:
        agendaAusencia && agendaAusencia.ausencias.length > 0
          ? { ausencias: agendaAusencia.ausencias, tz: fusoLead?.tz ?? locationTz, rotulo: agendaAusencia.rotulo }
          : null,
      // H129 (chamado 527): a reunião que uma ação de agenda moveria. A do histórico
      // já veio neste turno; o CRM só é consultado quando ela não basta.
      citadoPeloLead: falaDoLead.citado,
      falasAnteriores: ultimasFalas,
      reuniaoMarcada: group.syntheticTrigger
        ? undefined
        : async () => {
            if (modoRemarcacao) return { inicioIso: modoRemarcacao.reuniao.startTime };
            const futura = leadHistory?.reunioes?.find((r) => Date.parse(r.inicioIso) > Date.now());
            if (futura) return { inicioIso: futura.inicioIso };
            if (leadHistory?.reunioes && convState?.status !== "booked") return null;
            const noCrm = await findExistingAppointment(ghlClient, group.contactId, group.locationId, undefined, {
              timeZone: locationTz,
              offeredSlotsIso,
            });
            return noCrm ? { inicioIso: noCrm.startTime } : null;
          },
      preferirTardeNoite: (config as { preferred_time_slot?: string | null }).preferred_time_slot === "afternoon_evening",
      quantoAntes,
      ofertaLida: ordemLida && { ordem: ordemLida, jaOferecidos },
      regenerar: async (diretiva) => {
        const r = await processWithAI({
          systemPrompt,
          runtimeContext,
          conversationMessages: compressed.turns,
          conversationHistory: "",
          newMessages: safeNewMessages + "\n\n" + diretiva,
          model: config.ai_model || "claude-sonnet-4-6",
          images: imageInputs.length > 0 ? imageInputs : undefined,
          responseSchema,
          priorTurnCount: conversationTurns.length,
          cacheTtl: cacheOptimized ? "1h" : undefined,
        });
        return r.success && r.response && !r.parse_failed ? r.response : null;
      },
    });
    if (guardaAgenda.notas.length > 0) {
      aiResult.response = guardaAgenda.resposta;
      log("warn", `H115 agenda: ${guardaAgenda.notas.join(" · ")}`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "agenda_guard",
        action_payload: {
          notas: guardaAgenda.notas.slice(0, 8),
          regenerou: guardaAgenda.regenerou,
          oferta_substituida: guardaAgenda.ofertaSubstituida,
          agendamento_retirado: guardaAgenda.agendamentoRetirado,
          movimento_retirado: guardaAgenda.movimentoRetirado,
          ofertas_invalidas: guardaAgenda.ofertasInvalidas.slice(0, 4),
          fuso_lead: fusoLead?.tz ?? null,
        },
        success: true,
      });
    }
  }

  // 6b. Detectar loop de parse failure: se a IA retornou JSON inválido duas
  // vezes seguidas nesta conversa, pausa e alerta em vez de ficar mandando
  // "desculpa, tive um problema técnico" repetidamente.
  if (aiResult.parse_failed) {
    const { data: recentFailures } = await supabase
      .from("execution_log")
      .select("id, action_payload")
      .eq("agent_id", agent.id)
      .eq("contact_id", group.contactId)
      .eq("action_type", "ai_processing")
      .order("created_at", { ascending: false })
      .limit(1);

    const lastWasFailure = recentFailures?.[0]?.action_payload &&
      (recentFailures[0].action_payload as { parse_failed?: boolean }).parse_failed === true;

    if (lastWasFailure) {
      log("error", "PAUSE 2+ parse failures — pausing conversation");
      const nowIso = new Date().toISOString();
      await supabase
        .from("conversation_state")
        .upsert(
          {
            agent_id: agent.id,
            location_id: group.locationId,
            contact_id: group.contactId,
            conversation_id: group.conversationId,
            status: convState?.status || "active",
            ai_paused_at: nowIso,
            ai_paused_reason: "ai_parse_failure_loop",
            updated_at: nowIso,
          },
          { onConflict: "agent_id,contact_id" }
        );
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId,
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "ai_paused",
        action_payload: { reason: "ai_parse_failure_loop" },
        success: true,
      });
      // H83: lead travado de verdade — a conversa foi pausada e ninguém assume
      // se ninguém for avisado.
      void alertarAtendimento({
        agentId: agent.id,
        locationId: group.locationId,
        contactId: group.contactId,
        motivo: "ia_pausada",
        detalhe: "A IA errou o formato da resposta duas vezes seguidas e se pausou. O lead está esperando.",
        config,
      });
      // Sweep F49 2026-06-05: ponto cego real do parse_failed. Reportamos AQUI
      // (lead travou: 2+ JSONs inválidos seguidos → conversa pausada), NÃO em
      // openai-client (que dispararia em toda falha transitória recuperada pelo
      // retry da linha ~1004 = ruído que faz o admin ignorar signals).
      reportError({
        title: "Lead travado: 2+ falhas de parse JSON (conversa pausada)",
        feature: "queue-processor",
        severity: "high",
        description: "A IA retornou JSON inválido 2× seguidas pra este lead; pausei a conversa pra não mandar 'problema técnico' em loop. Lead precisa de atenção humana.",
        metadata: { agentId: agent.id, contactId: group.contactId, locationId: group.locationId },
      });
      return; // Não envia resposta genérica, não executa ações
    }
  }

  // 7. Logar uso de tokens
  await supabase.from("execution_log").insert({
    agent_id: agent.id,
    conversation_id: group.conversationId,
    contact_id: group.contactId,
    location_id: group.locationId,
    action_type: "ai_processing",
    action_payload: {
      request_id: reqId,
      // Modelo que DE FATO respondeu (04/11/2026). Antes era o configurado, e o
      // log não distinguia um turno do Claude de um turno salvo pela reserva.
      model: aiResult.model_used || config.ai_model,
      ...(aiResult.model_used && aiResult.model_used !== config.ai_model
        ? { model_configured: config.ai_model, fallback: true }
        : {}),
      prompt_tokens: aiResult.prompt_tokens,
      completion_tokens: aiResult.completion_tokens,
      cached_tokens: aiResult.cached_tokens,
      cache_hit_ratio: aiResult.cache_hit_ratio,
      parse_failed: aiResult.parse_failed || false,
      // H130: o fuso do lead que este turno usou (no chamado 548 não dava para saber).
      fuso_lead: fusoLead?.tz ?? null,
    },
    ai_model_used: aiResult.model_used || config.ai_model,
    prompt_tokens: aiResult.prompt_tokens,
    completion_tokens: aiResult.completion_tokens,
    duration_ms: aiResult.duration_ms,
    success: true,
  });

  // 7b. Billing — registrar custo e cobrar do wallet
  let usesCustomKey = false;
  try {
    const { data: locationSettings } = await supabase
      .from("location_settings")
      .select("openai_api_key")
      .eq("location_id", group.locationId)
      .maybeSingle();
    usesCustomKey = !!locationSettings?.openai_api_key;
  } catch {
    // location_settings pode nao existir — prosseguir sem custom key
  }

  try {
    // Fix HIGH-2 (deep review 2026-05-05): incluir imageCount no billing.
    // Antes, vision em gpt-4o (~$0.0085/img high detail) NÃO era cobrado
    // em sales/recruitment — só Sparkbot. Agora paridade.
    await trackAndCharge({
      locationId: group.locationId,
      companyId: location.company_id,
      agentId: agent.id,
      contactId: group.contactId,
      actionType: "ai_processing",
      model: config.ai_model || "claude-sonnet-4-6",
      promptTokens: aiResult.prompt_tokens || 0,
      completionTokens: aiResult.completion_tokens || 0,
      cachedTokens: aiResult.cached_tokens || 0,
      cacheCreationTokens: aiResult.cache_creation_tokens ?? 0,
      imageCount: imageInputs.length,
      usesCustomKey,
    });
  } catch (billingError) {
    console.error("[Processor] Billing failed (non-blocking):", billingError instanceof Error ? billingError.message : billingError);
  }

  // MC-9: decisão de silêncio (opt-in agent_configs.allow_silent_turns; sinal
  // explícito do modelo + overrides fail-open-pra-falar). Computada AQUI (tem
  // inbound agregado + turnos) e honrada no executor (suprime só o envio).
  const silenceDecision = evaluateLeadSilence({
    shouldSendMessage: aiResult.response.should_send_message,
    message: aiResult.response.message,
    inboundText: group.aggregatedBody || "",
    priorTurnCount: conversationTurns.length,
    allowSilence: (config as { allow_silent_turns?: boolean }).allow_silent_turns === true,
  });

  // H103: no modo remarcação a IA só move a reunião que existe, não grava dado
  // nenhum no CRM e fica em silêncio se o modelo julgou que a mensagem não era
  // sobre a reunião (o vazio não vira "Pode me contar mais?" aqui).
  let silenceDecisionDoTurno = silenceDecision;
  if (modoRemarcacao) {
    const preparada = prepararRespostaDaRemarcacao(aiResult.response, modoRemarcacao.reuniao);
    aiResult.response.message = preparada.message;
    aiResult.response.actions = preparada.actions;
    aiResult.response.collected_data = {};
    if (preparada.descartadas.length > 0) {
      log("warn", `H103 ações fora do modo remarcação descartadas: ${preparada.descartadas.join(", ")}`);
    }
    silenceDecisionDoTurno = {
      silent: preparada.silencio,
      via: preparada.silencio ? "flag" : null,
      overridden: null,
      gateOn: true,
    };
  }

  // H118 (casos Antonio 21/10 e Adriel 16/10, Alves Cury): o lead mandou OUTRA
  // mensagem enquanto este turno pensava. Responder agora é responder pela
  // metade, e o turno seguinte responde de novo (Antonio: 4 turnos e 7 balões em
  // 77 s, com duas ofertas de horário diferentes). O turno desiste UMA vez: as
  // mensagens dele voltam para a fila no mesmo horário da nova e o próximo turno
  // responde tudo junto. Nada foi executado nem enviado ainda. Não desiste duas
  // vezes em 3 min: quem não para de digitar ainda recebe resposta.
  if (!group.syntheticTrigger && !modoRemarcacao) {
    const recebidasNoLote = group.messages.map((m) => m.received_at).filter((x): x is string => !!x).sort();
    const ultimaDoLote = recebidasNoLote[recebidasNoLote.length - 1];
    if (ultimaDoLote) {
      const { data: novas } = await supabase
        .from("message_queue")
        .select("id, process_after")
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId)
        .eq("status", "pending")
        .eq("message_direction", "inbound")
        .gt("received_at", ultimaDoLote)
        .limit(10);
      if (novas && novas.length > 0) {
        const { count: desistiuAgora } = await supabase
          .from("execution_log")
          .select("id", { count: "exact", head: true })
          .eq("agent_id", agent.id)
          .eq("contact_id", group.contactId)
          .eq("action_type", "turn_superseded")
          .gte("created_at", new Date(Date.now() - 3 * 60_000).toISOString());
        if (!desistiuAgora) {
          const alvo = novas.map((n) => n.process_after as string).filter(Boolean).sort().pop() || new Date().toISOString();
          await supabase
            .from("message_queue")
            .update({ status: "pending", process_after: alvo })
            .in("id", group.messages.map((m) => m.id))
            .eq("status", "processing");
          await supabase.from("execution_log").insert({
            agent_id: agent.id,
            location_id: group.locationId,
            contact_id: group.contactId,
            conversation_id: group.conversationId,
            action_type: "turn_superseded",
            action_payload: { novas: novas.length, reprocessa_em: alvo },
            success: true,
          });
          log("log", `H118: ${novas.length} mensagem(ns) nova(s) do lead durante o turno; o turno desiste e responde tudo junto em ${alvo}`);
          return;
        }
      }
    }
  }

  // H118: link que a IA já mandou em uma das 2 últimas respostas não sai de novo
  // (Bruno mandou o link do vídeo em 3 respostas seguidas no teste de 03/11).
  {
    const bolhasLink = Array.isArray(aiResult.response.message)
      ? aiResult.response.message.filter((m): m is string => typeof m === "string")
      : aiResult.response.message
        ? [String(aiResult.response.message)]
        : [];
    const anteriores = conversationTurns.filter((t) => t.role === "assistant").map((t) => t.content);
    const lr = tirarLinkRepetido(bolhasLink, anteriores, group.syntheticTrigger ? "" : group.aggregatedBody || "");
    if (lr.removidos.length > 0) {
      aiResult.response.message = lr.messages;
      log("log", `H118: link repetido removido (${lr.removidos.join(", ")})`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "link_repeat_removed",
        action_payload: { links: lr.removidos.slice(0, 3) },
        success: true,
      });
    }
  }

  // H120: frase que explica a engrenagem ("o sistema ainda não registrou") sai.
  {
    const bolhasMeta = Array.isArray(aiResult.response.message)
      ? aiResult.response.message.filter((m): m is string => typeof m === "string")
      : aiResult.response.message
        ? [String(aiResult.response.message)]
        : [];
    const meta = tirarMetaLinguagem(bolhasMeta);
    if (meta.removidas.length > 0) {
      aiResult.response.message = meta.messages;
      log("log", `H120: frase de meta-linguagem removida ("${meta.removidas[0].slice(0, 60)}")`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "meta_language_removed",
        action_payload: { frases: meta.removidas.slice(0, 3).map((f) => f.slice(0, 160)) },
        success: true,
      });
    }
  }

  // H119: eco robótico no começo da resposta ("Florida, ótimo." / "Orlando, boa!").
  if (!group.syntheticTrigger) {
    const bolhasEco = Array.isArray(aiResult.response.message)
      ? aiResult.response.message.filter((m): m is string => typeof m === "string")
      : aiResult.response.message
        ? [String(aiResult.response.message)]
        : [];
    const eco = tirarEcoDoInicio(bolhasEco, separarTextoDoLead(group.aggregatedBody || "").proprio);
    if (eco.removido) {
      aiResult.response.message = eco.messages;
      log("log", `H119: eco removido do começo ("${eco.removido.slice(0, 40)}")`);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "echo_removed",
        action_payload: { removido: eco.removido.slice(0, 80) },
        success: true,
      });
    }
  }

  // 7c. H140: fuso do lead no contato, ANTES do agendamento (a confirmação do cliente
  // nasce no agendamento e escreve a hora no fuso do contato).
  if (gravaFuso && contactSettled.status === "fulfilled") {
    const alvo = fusoParaGravar({
      lugar: lugarDoLead,
      estadoDoTurno: estadoColetado(aiResult.response.collected_data),
      conversa: fusoDoTurno,
      agendando: (aiResult.response.actions || []).some(
        (a) => a.type === "book_appointment" || a.type === "reschedule_appointment",
      ),
    });
    if (alvo) {
      const r = await gravarFusoDoContato({
        supabase,
        ghlClient,
        agentId: agent.id,
        locationId: group.locationId,
        contactId: group.contactId,
        conversationId: group.conversationId,
        alvo,
      });
      log("log", `H140 fuso do contato: ${alvo.anterior ?? "vazio"} → ${alvo.tz} (${alvo.origem}): ${r}`);
    }
  }

  // 8. Executar acoes (enviar mensagem, atualizar campos, etc.)
  const resultadoExecucao = await executeActions(aiResult.response, {
    companyId: location.company_id,
    locationId: group.locationId,
    contactId: group.contactId,
    agentId: agent.id,
    conversationId: group.conversationId,
    channel: group.channel,
    calendarId: config.calendar_id || undefined,
    // Gate contact-first (caso Marina): bloqueia book_appointment sem WhatsApp.
    // Mescla o coletado acumulado + o desta resposta (LLM pode coletar e agendar
    // no mesmo turno).
    requireContactBeforeBooking: !!config.post_booking?.require_contact_before_booking,
    collectedData: { ...collectedData, ...(aiResult.response.collected_data || {}) },
    forbiddenTerms: resolveForbiddenTerms(agent.id, config.forbidden_terms),
    silenceDecision: silenceDecisionDoTurno,
    offeredSlotsIso, // H58: gate de slot real no book/reschedule
    timezone: locationTz, // H66: corrige offset do start_time pro fuso da conta
    // H115: confirmação do agendamento no horário do lead (com o da conta entre parênteses).
    fusoLead: fusoLead?.tz ?? undefined,
    // H119: teto de bolhas do agente.
    maxBolhas: (config as { personality?: { max_bubbles?: number | null } | null }).personality?.max_bubbles ?? null,
    // H134: data no formato americano (a troca é a última coisa antes de enviar).
    formatoData: formatoDataDoAgente((config as { personality?: unknown }).personality),
    // C8 (caso Alves Cury 2026-08-31): title default do appointment legível.
    agentLabel: ((config as { personality?: { name?: string } | null }).personality)?.name || undefined,
    leadName: contactName && contactName !== group.contactId ? contactName : undefined,
    // H103: a conversa entrou pausada pela equipe; só uma pausa NOVA suprime.
    remarcacao: modoRemarcacao ? { pausaPreexistenteEm: candidatoRemarcacao?.pausaEm ?? null } : undefined,
  });

  // H103: o turno de remarcação termina aqui. Sem follow-up, sem nota de resumo,
  // sem automação e sem mexer na pausa: a conversa continua com a equipe. O que
  // sobra é a janela (abre no pedido, fecha quando resolve) e o aviso à equipe.
  if (modoRemarcacao) {
    const contatoR = contactSettled.status === "fulfilled" ? contactSettled.value?.contact : undefined;
    const tzR = location.timezone || "America/New_York";
    const avisoBase = {
      supabase,
      ghlClient,
      agentId: agent.id,
      agenteNome:
        (config as { personality?: { name?: string } | null }).personality?.name || agent.name || "IA",
      locationId: group.locationId,
      contactId: group.contactId,
      conversationId: group.conversationId,
      rotuloAntes: modoRemarcacao.rotulo,
      fuso: modoRemarcacao.fuso,
      mensagemDoLead: separarTextoDoLead(group.aggregatedBody || "").proprio,
      contato: {
        name: contatoR?.name || contatoR?.firstName || null,
        phone: contatoR?.phone || null,
        assignedTo: contatoR?.assignedTo || null,
      },
    };
    if (resultadoExecucao.agendouComSucesso) {
      await fecharJanelaDeRemarcacao(supabase, agent.id, group.contactId);
      await avisarEquipeDaRemarcacao({
        ...avisoBase,
        evento: "remarcada",
        rotuloDepois: resultadoExecucao.bookedStartIso
          ? rotuloReuniao(resultadoExecucao.bookedStartIso, tzR)
          : null,
      });
      log("log", "H103 reunião remarcada; janela fechada e equipe avisada");
    } else if (resultadoExecucao.enviou && aiResult.response.conversation_status === "handed_off") {
      await fecharJanelaDeRemarcacao(supabase, agent.id, group.contactId);
      await avisarEquipeDaRemarcacao({ ...avisoBase, evento: "desmarcar" });
      log("log", "H103 lead não quis remarcar; janela fechada e equipe avisada");
    } else if (resultadoExecucao.enviou && modoRemarcacao.via === "pedido") {
      await abrirJanelaDeRemarcacao(supabase, agent.id, group.contactId);
      await avisarEquipeDaRemarcacao({ ...avisoBase, evento: "pedido" });
      log("log", "H103 horários oferecidos; janela de 24h aberta e equipe avisada");
    } else if (!resultadoExecucao.enviou) {
      log("log", "H103 o modelo ficou em silêncio: a mensagem não era sobre a reunião");
    }
    return;
  }

  // 8b. H85 (2026-08-26, caso Marina): a IA fechou o turno em `handed_off` —
  // ou seja, ela DISSE ao lead que alguém retorna. Até aqui isso não avisava
  // ninguém: o toggle `notifications.on_handed_off` é dead-write documentado
  // (F29/C2-3 tirou da UI porque "runtime nunca enviava email"), então a promessa
  // dependia de alguém abrir o painel por acaso. Opt-in por agente
  // (`handoff_policy.notify_rep_on_llm_handoff`, default false = frota intacta).
  // Fail-soft e DEPOIS do envio ao lead: o aviso nunca pode atrapalhar a resposta.
  if (aiResult.response.conversation_status === "handed_off") {
    const politica = getHandoffPolicy(
      config as { handoff_policy?: import("@/types/agent").HandoffPolicy | null },
    );
    if (politica.notify_rep_on_llm_handoff) {
      try {
        const { notifyLlmHandoffToRep } = await import("@/lib/queue/handoff-notify");
        const c =
          contactSettled.status === "fulfilled" ? contactSettled.value?.contact : undefined;
        const r = await notifyLlmHandoffToRep({
          agentId: agent.id,
          locationId: group.locationId,
          contactId: group.contactId,
          contactName: c?.name || c?.firstName || null,
          contactPhone: c?.phone || null,
          assignedUserId: c?.assignedTo || null,
          leadMessage: group.aggregatedBody,
          aiMessage: Array.isArray(aiResult.response.message)
            ? aiResult.response.message.join(" ")
            : String(aiResult.response.message || ""),
        });
        log("log", `H85 aviso de handoff: ${r.notified ? "entregue" : `não (${r.reason})`}`);
      } catch (err) {
        log("warn", `H85 aviso de handoff falhou (fail-soft): ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  // 9. Sincronizar dados coletados pela IA de volta pro GHL
  if (aiResult.response.collected_data && Object.keys(aiResult.response.collected_data).length > 0) {
    await syncCollectedDataToGHL(
      ghlClient,
      group.contactId,
      aiResult.response.collected_data,
      config.data_fields || [],
      supabase,
      { agentId: agent.id, locationId: group.locationId, conversationId: group.conversationId, contactId: group.contactId }
    );
  }

  // 10. Cancelar follow-ups se objetivo foi cumprido
  const finalStatus = aiResult.response.conversation_status;
  const objectiveCompleted = ["qualified", "booked", "disqualified", "handed_off"].includes(finalStatus);
  console.log(`[Processor] Final status: ${finalStatus} | objectiveCompleted: ${objectiveCompleted} | contact: ${group.contactId}`);

  if (objectiveCompleted) {
    // Cancelar todos follow-ups pendentes
    await supabase
      .from("scheduled_followups")
      .update({ status: "cancelled" })
      .eq("agent_id", agent.id)
      .eq("contact_id", group.contactId)
      .eq("status", "pending");

    // Gerar nota de resumo no GHL
    try {
      console.log(`[Processor] Generating summary note for ${group.contactId} (trigger: ${finalStatus})`);
      await generateSummaryNote({
        agentId: agent.id,
        locationId: group.locationId,
        contactId: group.contactId,
        conversationId: group.conversationId,
        companyId: location.company_id,
        triggerReason: finalStatus,
        aiModel: config.ai_model || "gpt-4.1-mini",
      });
    } catch (noteErr) {
      console.error("[Processor] Summary note error:", noteErr instanceof Error ? noteErr.message : noteErr);
    }
  }

  // 10b. post_booking = "stop_and_handoff" → PARA DE VERDADE.
  //
  // Fix bug observado em prod 2026-08-07 (caso Liberty Financial, queixa do
  // cliente "o bot continua mesmo depois de fazer o agendamento"): a config
  // `post_booking.behavior` NUNCA foi enforced no runtime — existia só como
  // texto no prompt ("NAO continue a conversa"), que o modelo lê no MESMO turno
  // do agendamento e esquece no turno seguinte. Provado no contato
  // lWZEh9p46XcuWgITgIWa (Marta, 02/08): agendou 02:45:44, mandou a mensagem de
  // handoff 02:45:47 e seguiu conversando — re-agendou 3× nos 5 minutos
  // seguintes e no dia seguinte abriu uma conversa nova oferecendo horário.
  //
  // A pausa reusa a infra que já existe (o gate de `ai_paused_at` no topo do
  // processGroup + a aba "Pausadas" do painel, onde um humano religa em 1
  // clique) em vez de criar um gate novo pra manter.
  //
  // Só pausa com booking REAL registrado: se o modelo alegou "booked" e o guard
  // H58 barrou a alegação falsa, a conversa continua — pausar aí deixaria o lead
  // sem resposta E sem reunião.
  if (
    devePausarAposAgendamento({
      finalStatus,
      behavior: config.post_booking?.behavior,
      jaPausado: !!convState?.ai_paused_at,
    })
  ) {
    const { data: bookingReal } = await supabase
      .from("execution_log")
      .select("id")
      .eq("agent_id", agent.id)
      .eq("contact_id", group.contactId)
      .in("action_type", ["book_appointment", "reschedule_appointment"])
      .eq("success", true)
      .limit(1);

    if (bookingReal && bookingReal.length > 0) {
      const nowIso = new Date().toISOString();
      await supabase
        .from("conversation_state")
        .update({ ai_paused_at: nowIso, ai_paused_reason: "post_booking:stop_and_handoff", updated_at: nowIso })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        conversation_id: group.conversationId,
        contact_id: group.contactId,
        location_id: group.locationId,
        action_type: "ai_paused",
        action_payload: { reason: "post_booking:stop_and_handoff" },
        success: true,
      });
      log("log", "post_booking=stop_and_handoff → IA pausada pra este contato (reunião agendada)");
    } else {
      log("warn", "status=booked mas nenhum agendamento real no log — NÃO pausando (possível claim falso)");
    }
  }

  // Agendar follow-ups APENAS se conversa ainda ativa e objetivo nao cumprido.
  // MC-9: turno SILENCIOSO não reseta a cadeia de follow-ups — a IA decidiu não
  // falar; re-ancorar o relógio aqui faria o silêncio adiar os toques pra sempre.
  if (
    config.follow_up_config?.enabled &&
    !objectiveCompleted &&
    finalStatus === "active" &&
    !silenceDecision.silent
  ) {
    // H133 (Vivi, 19/11): "saio daqui umas 9 da noite" → nenhum toque antes disso.
    const naoAntesDe = group.syntheticTrigger
      ? null
      : horarioLivreDoLead(separarTextoDoLead(group.aggregatedBody || "").proprio, new Date(), fusoLead?.tz || locationTz);
    if (naoAntesDe) log("log", `H133 follow-up depois de ${naoAntesDe.toISOString()} (o lead disse quando fica livre)`);
    await scheduleFollowUps({
      agentId: agent.id,
      locationId: group.locationId,
      contactId: group.contactId,
      conversationId: group.conversationId,
      followUpConfig: config.follow_up_config,
      naoAntesDe,
    });
  }

  // 11a. Reacoes a dados coletados (on_data_field_set).
  // Aplicado imediatamente apos executeActions, que ja atualizou
  // conversation_state com o novo collected_data.
  if (config.automations && Array.isArray(config.automations) && config.automations.length > 0) {
    const rules = config.automations as AutomationRule[];

    // Dedup COMPARTILHADO entre os ramos (cada regra dispara 1× por conversa).
    // Review H62 (2026-08-03): lido FRESCO aqui (não do convState do início do
    // turno) — com as rotas manuais virando um SEGUNDO escritor de
    // triggered_automations, a base do início do turno (10-60s atrás, LLM no
    // meio) podia (a) não ver um disparo manual → double-fire de ação
    // não-idempotente (send_text) e (b) sobrescrever ids no last-write-wins.
    // Mesmo padrão do re-read fresco de ai_resumed_at (GU-6×F52). Fail-soft:
    // erro na releitura cai pro valor do início do turno (comportamento antigo).
    let alreadyTriggered = new Set<string>(
      Array.isArray(convState?.triggered_automations)
        ? (convState.triggered_automations as string[])
        : []
    );
    try {
      const { data: freshSt } = await supabase
        .from("conversation_state")
        .select("triggered_automations")
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId)
        .maybeSingle();
      if (freshSt && Array.isArray((freshSt as { triggered_automations?: unknown }).triggered_automations)) {
        alreadyTriggered = new Set<string>(
          (freshSt as { triggered_automations: string[] }).triggered_automations
        );
      }
    } catch {
      // fica com a base do início do turno
    }
    const reactionCtx = {
      agentId: agent.id,
      locationId: group.locationId,
      companyId: location.company_id,
      contactId: group.contactId,
      conversationId: group.conversationId,
      channel: group.channel,
      // H95 (2026-09-24): o `pause_ai` do motor de automações precisa da config
      // pra avisar um humano — pausa que ninguém sabe que aconteceu é lead parado.
      config,
    };
    const justExecuted: string[] = [];

    // 11a. Reacoes a dados coletados (on_data_field_set).
    const dataFieldRules = rules.filter((r) => r.trigger?.kind === "on_data_field_set");
    if (dataFieldRules.length > 0) {
      const newCollected = (aiResult.response.collected_data || {}) as Record<string, string>;
      const toFire = pickTriggeredDataFieldRules(
        dataFieldRules,
        previousCollectedData,
        newCollected,
        alreadyTriggered
      );
      if (toFire.length > 0) {
        const { executedRuleIds } = await executeReactionRules(toFire, reactionCtx);
        justExecuted.push(...executedRuleIds);
      }
    }

    // 11b. Automacoes event-based (qualified, booked, etc).
    // C2-2 (ultra-review 2026-05-26): roteado pelo MESMO reaction-engine do ramo
    // de dados — antes ia pro executeAutomations legado, que só tratava 4 das 8
    // acoes (send_text_fixed/send_media/pause_ai/webhook eram descartadas em
    // silencio). Dedup via triggered_automations evita re-disparo a cada turn
    // enquanto o status permanece no evento (essencial p/ send_text/media/webhook
    // nao spammar o lead).
    const eventRules = rules.filter(
      (r) =>
        (!r.trigger || r.trigger.kind === "event") &&
        (r.trigger?.kind === "event" ? r.trigger.event : r.event) === finalStatus &&
        !alreadyTriggered.has(r.id)
    );
    if (eventRules.length > 0) {
      const { executedRuleIds } = await executeReactionRules(eventRules, reactionCtx);
      justExecuted.push(...executedRuleIds);
    }

    // 11c. H62 (Pedro 2026-08-03): trigger "agente ativado pro contato".
    // `conversationActive` foi lido no INÍCIO do turno (antes do executeActions
    // atualizar o estado) — false aqui = este turno é a 1ª vez que ESTE agente
    // assume o contato (a regra de ativação deixou passar), exatamente a mesma
    // transição que o trigger_once (H51) usa. Ativação MANUAL pela UI dispara
    // nas rotas contact-pause/contact-activate (agent-activated-automation.ts);
    // o dedup compartilhado em triggered_automations evita disparo em dobro.
    const activatedRules = pickAgentActivatedRules(rules, alreadyTriggered);
    if (!conversationActive && activatedRules.length > 0) {
      const { executedRuleIds } = await executeReactionRules(activatedRules, reactionCtx);
      justExecuted.push(...executedRuleIds);
      await supabase.from("execution_log").insert({
        agent_id: agent.id,
        location_id: group.locationId,
        contact_id: group.contactId,
        conversation_id: group.conversationId,
        action_type: "agent_activated_automation",
        action_payload: { source: "first_turn", rule_ids: executedRuleIds, attempted: activatedRules.length },
        success: executedRuleIds.length === activatedRules.length,
      });
    }

    // Persiste o dedup uma única vez (merge dos ramos).
    if (justExecuted.length > 0) {
      // Review H62: UNIÃO com releitura fresca imediatamente antes do write —
      // se uma rota manual gravou ids enquanto as ações deste bloco rodavam,
      // o last-write-wins não pode apagá-los (id apagado = regra re-dispara
      // na próxima ativação = mensagem em dobro pro lead). Fail-soft: erro na
      // releitura usa a base já lida no início do bloco.
      let base = alreadyTriggered;
      try {
        const { data: freshSt } = await supabase
          .from("conversation_state")
          .select("triggered_automations")
          .eq("agent_id", agent.id)
          .eq("contact_id", group.contactId)
          .maybeSingle();
        if (freshSt && Array.isArray((freshSt as { triggered_automations?: unknown }).triggered_automations)) {
          base = new Set<string>([
            ...alreadyTriggered,
            ...((freshSt as { triggered_automations: string[] }).triggered_automations),
          ]);
        }
      } catch {
        // fica com a base do início do bloco
      }
      const merged = Array.from(new Set<string>([...base, ...justExecuted]));
      await supabase
        .from("conversation_state")
        .update({ triggered_automations: merged })
        .eq("agent_id", agent.id)
        .eq("contact_id", group.contactId);
    }
  }
}

/**
 * Sincroniza dados coletados pela IA de volta pro contato no GHL.
 * So atualiza campos marcados com sync_to_ghl = true na config.
 */
async function syncCollectedDataToGHL(
  client: GHLClient,
  contactId: string,
  collectedData: Record<string, string>,
  dataFields: { key: string; sync_to_ghl?: boolean; ghl_field_id?: string; ghl_field_key?: string }[],
  supabase: ReturnType<typeof createAdminClient>,
  ctx: { agentId: string; locationId: string; conversationId: string; contactId: string }
): Promise<void> {
  // Separar campos padrao de custom fields
  const standardUpdates: Record<string, string> = {};
  const customFieldUpdates: { id: string; value: string }[] = [];
  // País default da location, resolvido sob demanda (só se houver telefone a
  // gravar) e cacheado — fix telefone BR (caso Marina 2026-07-01).
  let phoneCountry: "US" | "BR" | null = null;

  for (const field of dataFields) {
    if (!field.sync_to_ghl) continue;

    const value = collectedData[field.key];
    if (!value) continue;

    const fieldId = field.ghl_field_id || field.key;

    if (fieldId.startsWith("contact.")) {
      // Campo padrao (contact.firstName, contact.phone, etc.)
      const fieldName = fieldId.replace("contact.", "");
      if (fieldName === "phone") {
        // Normaliza E.164 BR-aware antes do sync: o LLM coleta o número CRU e o
        // Spark Leads formatava como +1 pelo fuso US da location → inválido.
        if (phoneCountry === null) {
          phoneCountry = await resolveLocationDefaultCountry(ctx.locationId);
        }
        standardUpdates[fieldName] = normalizePhone(value, phoneCountry);
      } else {
        standardUpdates[fieldName] = value;
      }
    } else {
      // Custom field
      customFieldUpdates.push({ id: fieldId, value });
    }
  }

  // Atualizar campos padrao
  if (Object.keys(standardUpdates).length > 0) {
    try {
      await client.put(`/contacts/${contactId}`, standardUpdates);
      await supabase.from("execution_log").insert({
        agent_id: ctx.agentId,
        location_id: ctx.locationId,
        conversation_id: ctx.conversationId,
        contact_id: ctx.contactId,
        action_type: "sync_standard_fields",
        action_payload: standardUpdates,
        success: true,
      });
    } catch (error) {
      console.error("Erro ao atualizar campos padrao:", error);
      await supabase.from("execution_log").insert({
        agent_id: ctx.agentId,
        location_id: ctx.locationId,
        conversation_id: ctx.conversationId,
        contact_id: ctx.contactId,
        action_type: "sync_standard_fields",
        action_payload: standardUpdates,
        success: false,
        error_message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Atualizar custom fields
  if (customFieldUpdates.length > 0) {
    try {
      await client.put(`/contacts/${contactId}`, {
        customFields: customFieldUpdates,
      });
      await supabase.from("execution_log").insert({
        agent_id: ctx.agentId,
        location_id: ctx.locationId,
        conversation_id: ctx.conversationId,
        contact_id: ctx.contactId,
        action_type: "sync_custom_fields",
        action_payload: { customFields: customFieldUpdates },
        success: true,
      });
    } catch (error) {
      console.error("Erro ao atualizar custom fields:", error);
      await supabase.from("execution_log").insert({
        agent_id: ctx.agentId,
        location_id: ctx.locationId,
        conversation_id: ctx.conversationId,
        contact_id: ctx.contactId,
        action_type: "sync_custom_fields",
        action_payload: { customFields: customFieldUpdates },
        success: false,
        error_message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
