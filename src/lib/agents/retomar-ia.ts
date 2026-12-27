/**
 * Devolver para a IA a conversa de UM lead (H153, 2026-12-27).
 *
 * Fonte única do "retomar": a aba Pausadas do /hub (`/api/conversations/resume`) e o
 * comando "retoma a IA com X" do SparkBot (`resume_lead_ai`) passam por aqui e fazem
 * a mesma coisa. O que muda é quem escolhe a IA: a tela já sabe qual é, o SparkBot
 * só tem o lead, e por isso existe `escolherIaParaRetomar`.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import { LEAD_FACING_TYPES } from "@/lib/agents/contact-controls";
import { runAgentActivatedAutomations } from "@/lib/queue/agent-activated-automation";
import { reenqueueInboundsSincePause } from "@/lib/queue/resume-reenqueue";
import { withDeadline } from "@/lib/utils/deadline";

type Banco = ReturnType<typeof createAdminClient>;

/**
 * Tira a pausa desta IA neste contato: limpa ai_paused_at/ai_paused_reason, volta o
 * status pra 'active', roda as automações de ativação e recupera o que o lead mandou
 * durante a pausa. Quem chama já conferiu que a IA é da conta.
 */
export async function religarIaNaConversa(
  supabase: Banco,
  args: { agentId: string; locationId: string; contactId: string },
): Promise<{ ok: true; recuperadas: number } | { ok: false; erro: string }> {
  const { agentId, locationId, contactId } = args;

  // Captura a janela de pausa ANTES de limpar, pra recuperar inbounds engolidos
  // durante a pausa (Fix bug observado em prod 2026-06-18, caso Marina).
  const { data: antes } = await supabase
    .from("conversation_state")
    .select("ai_paused_at, ai_paused_reason")
    .eq("agent_id", agentId)
    .eq("contact_id", contactId)
    .eq("location_id", locationId)
    .maybeSingle();

  const agora = new Date().toISOString();
  const { error } = await supabase
    .from("conversation_state")
    // ai_resumed_at: override "passa a bola pra IA" (GU-6). Também faz a IA
    // atender a msg recuperada mesmo que o targeting (folha message) não bata.
    .update({ status: "active", ai_paused_at: null, ai_paused_reason: null, ai_resumed_at: agora, updated_at: agora })
    .eq("agent_id", agentId)
    .eq("contact_id", contactId)
    .eq("location_id", locationId);
  if (error) return { ok: false, erro: error.message };

  // H62: retomar à mão também é "ativação" do agente pro contato: dispara as
  // automações de trigger agent_activated (dedup no runner; fail-soft).
  // ANTES do reenqueue: o dedup precisa persistir antes de um worker pegar o
  // turno recuperado (senão o ramo 11c re-dispara).
  await withDeadline(
    runAgentActivatedAutomations({ agentId, locationId, contactId, source: "manual_resume" }),
    12_000,
    "agent-activated-automation",
  ).catch((err) => console.warn("[retomar-ia] automação de ativação estourou o deadline:", err));

  // Recupera inbounds que chegaram durante a pausa e foram engolidos (marcados
  // completed sem resposta). Fail-soft: não quebra o resume. Pausa porque a equipe
  // escreveu não recupera nada: alguém já pode ter respondido.
  const { requeued } = await reenqueueInboundsSincePause(supabase, {
    agentId,
    contactId,
    pausedSince: antes?.ai_paused_at,
    pausedReason: antes?.ai_paused_reason,
  });
  return { ok: true, recuperadas: requeued };
}

export interface LinhaDaConversa {
  agent_id: string;
  ai_paused_at: string | null;
  ai_paused_reason: string | null;
  message_count: number | null;
}

export interface IaDaConta {
  id: string;
  nome: string;
  /** `agents.status === "active"`: a IA está ligada na conta. */
  ligada: boolean;
  limiteDeMensagens: number | null;
  /** Ela se pausa de novo quando alguém da equipe fala com o lead. */
  paraSeEquipeEscrever: boolean;
}

export type EscolhaDaIa =
  | { tipo: "retomar"; ia: IaDaConta }
  | { tipo: "nunca_conversou" }
  | { tipo: "ja_atende"; ia: IaDaConta }
  | { tipo: "outra_ia_atende"; ia: IaDaConta }
  | { tipo: "lead_pediu_para_parar" }
  | { tipo: "ia_desligada_na_conta"; ia: IaDaConta }
  | { tipo: "limite_de_mensagens"; ia: IaDaConta }
  | { tipo: "qual_ia"; opcoes: IaDaConta[] };

/**
 * Qual IA volta a atender este lead, e o que impede (puro, testável).
 *
 * Medido em 27/12/2026: 163 contatos têm linha de mais de uma IA. Quase sempre as
 * outras foram pausadas pelo seletor ("liga esta, desliga as outras"), e essa pausa
 * não é a que o rep quer desfazer.
 */
export function escolherIaParaRetomar(
  linhas: LinhaDaConversa[],
  ias: IaDaConta[],
  agentIdPedido?: string | null,
): EscolhaDaIa {
  const porId = new Map(ias.map((ia) => [ia.id, ia]));
  const conversas = linhas.flatMap((linha) => {
    const ia = porId.get(linha.agent_id);
    return ia ? [{ ia, linha, motivo: (linha.ai_paused_reason || "").toLowerCase() }] : [];
  });
  if (conversas.length === 0) return { tipo: "nunca_conversou" };

  // Compliance: quem mandou PARAR não volta a receber por um comando de WhatsApp.
  // A tela continua podendo, porque lá o motivo aparece escrito.
  if (conversas.some((c) => c.linha.ai_paused_at && c.motivo.startsWith("opt_out"))) {
    return { tipo: "lead_pediu_para_parar" };
  }

  const pausadas = conversas.filter((c) => c.linha.ai_paused_at);
  const atendendo = conversas.find((c) => !c.linha.ai_paused_at && c.ia.ligada);

  let alvo: (typeof conversas)[number] | undefined;
  if (agentIdPedido) {
    alvo = conversas.find((c) => c.ia.id === agentIdPedido);
    if (!alvo) return { tipo: "nunca_conversou" };
  } else {
    const foraDaTroca = pausadas.filter((c) => !c.motivo.startsWith("manual_ui:switch"));
    const candidatas = foraDaTroca.length > 0 ? foraDaTroca : atendendo ? [] : pausadas;
    // IA desligada na conta não entra na pergunta: escolher ela não resolveria nada.
    const ligadas = candidatas.filter((c) => c.ia.ligada);
    if (ligadas.length > 1) return { tipo: "qual_ia", opcoes: ligadas.map((c) => c.ia) };
    alvo = ligadas[0] ?? candidatas[0] ?? atendendo ?? conversas[0];
  }

  if (!alvo.ia.ligada) return { tipo: "ia_desligada_na_conta", ia: alvo.ia };
  if (!alvo.linha.ai_paused_at) return { tipo: "ja_atende", ia: alvo.ia };
  // GU-7: nunca duas IAs no mesmo contato.
  if (atendendo) return { tipo: "outra_ia_atende", ia: atendendo.ia };
  // O processador compara com `message_count >= limite` e pausaria de novo na
  // próxima mensagem do lead: dizer que religou seria prometer o que não acontece.
  const limite = alvo.ia.limiteDeMensagens;
  if (limite && limite > 0 && (alvo.linha.message_count ?? 0) >= limite) {
    return { tipo: "limite_de_mensagens", ia: alvo.ia };
  }
  return { tipo: "retomar", ia: alvo.ia };
}

export type ResultadoDaRetomada =
  | Exclude<EscolhaDaIa, { tipo: "retomar" }>
  | { tipo: "retomada"; ia: IaDaConta; recuperadas: number }
  | { tipo: "falhou"; erro: string };

interface ConfigDaIa {
  max_messages_per_conversation?: number | null;
  auto_pause_on_human_message?: boolean | null;
  skip_if_team_contacted?: boolean | null;
}

/** Acha a IA que atendia este lead nesta conta e devolve a conversa para ela. */
export async function retomarIaDoLead(
  supabase: Banco,
  args: { locationId: string; contactId: string; agentId?: string | null },
): Promise<ResultadoDaRetomada> {
  const { locationId, contactId, agentId } = args;

  const { data: linhas, error: erroLinhas } = await supabase
    .from("conversation_state")
    .select("agent_id, ai_paused_at, ai_paused_reason, message_count")
    .eq("location_id", locationId)
    .eq("contact_id", contactId);
  if (erroLinhas) return { tipo: "falhou", erro: erroLinhas.message };
  if (!linhas || linhas.length === 0) return { tipo: "nunca_conversou" };

  const { data: agentes, error: erroAgentes } = await supabase
    .from("agents")
    .select(
      "id, name, status, agent_configs(max_messages_per_conversation, auto_pause_on_human_message, skip_if_team_contacted)",
    )
    .eq("location_id", locationId)
    .in("type", [...LEAD_FACING_TYPES])
    .in("id", linhas.map((l) => l.agent_id as string));
  if (erroAgentes) return { tipo: "falhou", erro: erroAgentes.message };

  const ias = (agentes || []).map((a): IaDaConta => {
    // O PostgREST devolve objeto ou lista, conforme reconhece a chave única.
    const cfg = ([a.agent_configs].flat()[0] || {}) as ConfigDaIa;
    return {
      id: a.id as string,
      nome: (a.name as string | null) || "IA de atendimento",
      ligada: a.status === "active",
      limiteDeMensagens: cfg.max_messages_per_conversation ?? null,
      paraSeEquipeEscrever: cfg.auto_pause_on_human_message === true || cfg.skip_if_team_contacted === true,
    };
  });

  const escolha = escolherIaParaRetomar(linhas as LinhaDaConversa[], ias, agentId);
  if (escolha.tipo !== "retomar") return escolha;

  const r = await religarIaNaConversa(supabase, { agentId: escolha.ia.id, locationId, contactId });
  if (!r.ok) return { tipo: "falhou", erro: r.erro };
  return { tipo: "retomada", ia: escolha.ia, recuperadas: r.recuperadas };
}
