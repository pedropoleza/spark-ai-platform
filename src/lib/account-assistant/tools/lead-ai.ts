/**
 * Religar a IA de atendimento na conversa de um lead (H153, 2026-12-27, caso Vergus).
 *
 * O aviso de pausa (`notifyAutoPauseToRep`) termina com 'responde "retoma a IA com X"
 * que eu ligo de volta', e nada atendia essa frase: em 23/12 o rep respondeu
 * exatamente isso e recebeu "registrado pro Pedro", com a IA ainda parada.
 *
 * O lead sai do próprio aviso (que guarda o id do contato), não de uma busca pelo
 * nome: "Laura" era a lead E o nome de uma das IAs da conta, e uma busca no CRM
 * traria todas as Lauras.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { retomarIaDoLead, type ResultadoDaRetomada } from "@/lib/agents/retomar-ia";
import { acharLeadDoAviso, faltouDizerQuem, pediuParaParar, type AvisoDePausa } from "../pedido-ia-do-lead";
import type { ToolResult } from "@/types/account-assistant";
import type { ToolEntry } from "./types";
import { validateGhlId } from "./types";

const JANELA_DOS_AVISOS_MS = 7 * 24 * 60 * 60 * 1000;

async function lerAvisosDePausa(
  supabase: ReturnType<typeof createAdminClient>,
  repId: string,
): Promise<AvisoDePausa[]> {
  const { data, error } = await supabase
    .from("sparkbot_messages")
    .select("content, metadata, created_at")
    .eq("rep_id", repId)
    .eq("role", "agent")
    .eq("metadata->>source", "lead_handoff_notification")
    .gte("created_at", new Date(Date.now() - JANELA_DOS_AVISOS_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  return (data || []).flatMap((m) => {
    const meta = (m.metadata || {}) as Record<string, unknown>;
    if (typeof meta.lead_contact_id !== "string" || !meta.lead_contact_id) return [];
    return [{
      contactId: meta.lead_contact_id,
      nome: typeof meta.lead_name === "string" ? meta.lead_name : null,
      texto: String(m.content || ""),
      em: String(m.created_at),
    }];
  });
}

/** O que o modelo recebe, por desfecho. Só `retomada` autoriza dizer que religou. */
export function contarRetomada(
  r: ResultadoDaRetomada,
  lead: { contactId: string; nome: string | null },
): ToolResult {
  switch (r.tipo) {
    case "retomada":
      return {
        status: "ok",
        data: {
          retomada: true,
          ia: r.ia.nome,
          lead: lead.nome,
          contact_id: lead.contactId,
          quando_ela_fala:
            r.recuperadas > 0
              ? "agora: ela vai responder o que o lead mandou durante a pausa"
              : "na próxima mensagem do lead. O que ele mandou durante a pausa ela não responde: se ficou algo em aberto, o rep responde",
          ...(r.ia.paraSeEquipeEscrever
            ? { avise_o_rep: "essa IA para de novo se alguém da equipe escrever ou mandar áudio para esse lead" }
            : {}),
        },
      };
    case "ja_atende":
      return {
        status: "ok",
        data: {
          retomada: false,
          motivo: `A IA ${r.ia.nome} já está ligada nessa conversa, não havia pausa. Diga que já estava ligada, não que você religou.`,
        },
      };
    case "qual_ia":
      return {
        status: "ok",
        data: {
          retomada: false,
          ai_action: "ASK_USER_AND_RETRY",
          motivo: "Mais de uma IA está pausada com esse lead. Pergunte qual volta e rechame com contact_id e agent_id.",
          contact_id: lead.contactId,
          opcoes: r.opcoes.map((ia) => ({ agent_id: ia.id, ia: ia.nome })),
        },
      };
    case "nunca_conversou":
      return {
        status: "not_found",
        message:
          "Nenhuma IA da conta ativa conversou com esse contato, então não há pausa pra tirar. " +
          "Se o rep tem mais de uma conta, o lead pode ser de outra (list_my_locations).",
      };
    case "outra_ia_atende":
      return recusa(
        `Quem atende esse lead agora é outra IA, a ${r.ia.nome}, e duas não podem falar com o mesmo lead. ` +
          "Trocar de IA não dá por aqui: oriente o rep a falar com o suporte da Spark.",
      );
    case "lead_pediu_para_parar":
      return recusa(
        "Esse lead pediu pra parar de receber mensagens, por isso a IA não pode voltar por aqui. " +
          "Explique ao rep. Se o lead mudou de ideia, quem resolve é o suporte da Spark.",
      );
    case "ia_desligada_na_conta":
      return recusa(
        `A IA ${r.ia.nome} está desligada na conta inteira, não só com esse lead: tirar a pausa não faria ela responder. ` +
          "Pra religar a IA, o rep fala com o suporte da Spark.",
      );
    case "limite_de_mensagens":
      return recusa(
        `Essa conversa chegou ao limite de ${r.ia.limiteDeMensagens} mensagens da IA ${r.ia.nome}: religada, ela pararia de novo na próxima. ` +
          "O limite se muda na configuração da IA, com o suporte da Spark.",
      );
    case "falhou":
      return {
        status: "error",
        message: "Não deu pra religar agora, a gravação falhou. A IA CONTINUA parada: diga isso ao rep e tente de novo.",
        retryable: true,
      };
  }
}

function recusa(message: string): ToolResult {
  return { status: "error", message: `A IA continua como estava. ${message}`, retryable: false, code: "lead_ai_refused" };
}

const resumeLeadAi: ToolEntry = {
  def: {
    name: "resume_lead_ai",
    description:
      "Religa a IA de atendimento (a que conversa com os LEADS da conta, não você) numa conversa em que ela está pausada. " +
      "USE quando o rep responder ao aviso 'Pausei a IA na conversa com X' com 'retoma a IA com X', ou pedir pra IA voltar a atender alguém. " +
      "X é sempre o LEAD, mesmo que a IA da conta tenha o mesmo nome. " +
      "Pra lead que você avisou, passe só `lead_name`, sem search_contacts: a tool acha pelo aviso. " +
      "Se o rep não disse de quem é, chame sem `lead_name`, não escolha por ele. NÃO serve pra pausar. " +
      "Só diga que religou se vier `retomada: true`, e conte `quando_ela_fala` e `avise_o_rep` em uma frase curta.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        lead_name: {
          type: "string",
          description: "Nome (ou telefone) do lead como o rep escreveu. Omita se ele só disse 'retoma a IA'.",
        },
        contact_id: { type: "string", description: "ID do contato, se você já resolveu. Tem prioridade sobre lead_name." },
        agent_id: { type: "string", description: "Só quando a tool devolver `opcoes`: a IA que o rep escolheu." },
      },
    },
  },
  handler: async (ctx, args) => {
    if (pediuParaParar(ctx.repMessage)) {
      return recusa(
        "O rep pediu pra PARAR a IA, e esta tool só religa. Parar por aqui ainda não dá: diga isso e oriente a " +
          "desligar no botão da IA que fica na conversa do lead, no Spark Leads.",
      );
    }
    const supabase = createAdminClient();
    const dito = args.lead_name ? String(args.lead_name).trim() : null;
    let contactId = args.contact_id ? String(args.contact_id).trim() : "";
    let nome: string | null = dito;

    if (contactId) {
      const invalido = validateGhlId(contactId, "contact");
      if (invalido) return invalido;
    } else {
      let avisos: AvisoDePausa[];
      try {
        avisos = await lerAvisosDePausa(supabase, ctx.rep.id);
      } catch (err) {
        return contarRetomada({ tipo: "falhou", erro: String(err) }, { contactId, nome });
      }
      const achado = acharLeadDoAviso(avisos, dito, Date.now(), !!dito && faltouDizerQuem(dito, ctx.repMessage));
      if (achado.tipo === "varios") {
        return {
          status: "ambiguous",
          entity_type: "contact",
          original_query: dito || "retoma a IA",
          candidates: achado.opcoes.map((a) => ({
            id: a.contactId,
            label: a.nome || "sem nome",
            metadata: { avisado_em: a.em, aviso: a.texto.slice(0, 120) },
          })),
        };
      }
      if (achado.tipo === "nenhum") {
        return {
          status: "not_found",
          message:
            "Não avisei de pausa com esse lead nos últimos 7 dias. Ache o contato com search_contacts e rechame com contact_id. " +
            "Se o rep não disse quem é, pergunte.",
        };
      }
      contactId = achado.contactId;
      nome = achado.nome ?? dito;
    }

    const agentId = args.agent_id ? String(args.agent_id).trim() : null;
    const r = await retomarIaDoLead(supabase, { locationId: ctx.locationId, contactId, agentId });
    console.log(`[resume_lead_ai] ${r.tipo} | rep=${ctx.rep.id} contact=${contactId}${"ia" in r ? ` agent=${r.ia.id}` : ""}`);
    if (r.tipo === "falhou") console.warn(`[resume_lead_ai] ${r.erro}`);
    return contarRetomada(r, { contactId, nome });
  },
};

export const LEAD_AI_TOOLS: ToolEntry[] = [resumeLeadAi];
