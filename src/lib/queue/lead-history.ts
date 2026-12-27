/**
 * Lead History Loader — F37 (Pedro 2026-05-29).
 *
 * Antes do queue-processor chamar o LLM, busca o histórico completo do
 * contato no Spark Leads/GHL — msgs anteriores, notas, opportunities, tags.
 * Esse contexto vira input do prompt-builder (buildLeadHistorySection) pro
 * agente saber em que ponto a conversa parou e não perguntar coisas que
 * já foram respondidas.
 *
 * Performance:
 *  - Faz fetches em paralelo via Promise.all
 *  - Cache in-memory 5min por contactId (invalidado quando webhook
 *    recebe novo inbound do mesmo contato)
 *  - Cap defensivo nas listas (notes 5, opps 5, msgs N config) e truncate
 *    body em 300 chars cada
 *
 * Fail-soft: erro de fetch GHL = retorna LeadContext vazio em vez de quebrar
 * o turn do bot. Bot apenas perde o awareness, mas responde.
 */
import { COM_O_LEAD_ESPERANDO, GHLClient } from "@/lib/ghl/client";
import { LIMITE_DA_LEITURA_MS } from "@/lib/ghl/crm-fora";
import { withDeadline } from "@/lib/utils/deadline";
import { isHumanOutboundSource, isChatMessageType } from "@/lib/ghl/message-sources";
import { isAiEcho, extractAiSentTexts, extractAiSentIds, hasUnfilledMergeField, ehEspelhoDeEnvio } from "@/lib/queue/human-takeover";
import { createAdminClient } from "@/lib/supabase/admin";
import type { LeadContext, LeadHistoryConfig } from "@/types/agent";
import { extrairFormularioDoLead } from "@/lib/queue/lead-form";
import { normalizeCrmStartTime } from "@/lib/ai/slot-guard";

const CACHE_TTL_MS = 5 * 60 * 1000;

// H114: nomes dos campos personalizados da conta (id → nome). O nome do campo de
// formulário é a própria pergunta, que é o que dá sentido à resposta no prompt.
// Muda raramente: 1 h de cache por location; falha = mapa vazio (fail-open).
const NOMES_CAMPOS_TTL_MS = 60 * 60 * 1000;
const nomesCamposCache = new Map<string, { value: Map<string, string>; expiresAt: number }>();

async function nomesDosCampos(client: GHLClient, locationId: string): Promise<Map<string, string>> {
  const hit = nomesCamposCache.get(locationId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const mapa = new Map<string, string>();
  try {
    const r = await withDeadline(
      client.get<{ customFields?: Array<{ id?: string; name?: string }> }>(`/locations/${locationId}/customFields`),
      LIMITE_DA_LEITURA_MS,
      "campos da conta",
    );
    for (const f of r?.customFields || []) {
      if (f?.id && f?.name) mapa.set(f.id, f.name);
    }
    nomesCamposCache.set(locationId, { value: mapa, expiresAt: Date.now() + NOMES_CAMPOS_TTL_MS });
  } catch {
    /* sem os nomes, o bloco do formulário sai só com o nome do formulário */
  }
  return mapa;
}
type CacheEntry = { value: LeadContext; expiresAt: number };
const cache = new Map<string, CacheEntry>();

/** Invalidate cache pra um contato (chamar quando novo inbound chegar). */
export function invalidateLeadHistoryCache(contactId: string): void {
  for (const k of cache.keys()) {
    if (k.includes(`:${contactId}:`)) cache.delete(k);
  }
}

interface GhlContactResp {
  contact?: {
    id?: string;
    firstName?: string;
    lastName?: string;
    name?: string;
    phone?: string;
    email?: string;
    tags?: Array<string | { name?: string }>;
    customFields?: Array<{ id?: string; key?: string; fieldKey?: string; value?: unknown }>;
    customField?: Array<{ id?: string; key?: string; fieldKey?: string; value?: unknown }>;
    assignedTo?: string;
    attributionSource?: Record<string, unknown> | null;
    lastAttributionSource?: Record<string, unknown> | null;
  };
}

interface GhlConversation {
  id: string;
  type?: string;
  lastMessageDate?: string;
}

interface GhlConvSearchResp {
  conversations?: GhlConversation[];
}

interface GhlMessageResp {
  messages?: {
    messages?: Array<{
      id?: string;
      body?: string;
      direction?: string;
      type?: string | number;
      messageType?: string;
      dateAdded?: string;
      source?: string;
      userId?: string;
    }>;
  };
}

interface GhlNote {
  id?: string;
  body?: string;
  dateAdded?: string;
  userId?: string;
}

interface GhlNotesResp {
  notes?: GhlNote[];
}

interface GhlOppResp {
  opportunities?: Array<{
    id?: string;
    name?: string;
    pipelineId?: string;
    pipelineStageId?: string;
    status?: string;
    monetaryValue?: number;
    assignedTo?: string;
  }>;
}

interface GhlPipeline {
  id?: string;
  name?: string;
  stages?: Array<{ id?: string; name?: string }>;
}

interface GhlPipelinesResp {
  pipelines?: GhlPipeline[];
}

function extractTags(contact: GhlContactResp["contact"] | undefined): string[] {
  if (!contact?.tags) return [];
  return contact.tags
    .map((t) => (typeof t === "string" ? t : t?.name || ""))
    .filter((s): s is string => !!s);
}

function extractCustomFields(contact: GhlContactResp["contact"] | undefined): Array<{ key: string; value: string }> {
  const arr = contact?.customFields || contact?.customField || [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((f) => ({
      key: String(f?.key || f?.fieldKey || f?.id || ""),
      value: f?.value != null ? String(f.value).slice(0, 200) : "",
    }))
    .filter((f) => f.key && f.value);
}

const EMPTY_CONTEXT = (contactId: string, fetchMs: number): LeadContext => ({
  contact: { id: contactId, name: "", tags: [], customFields: [] },
  recent_messages: [],
  notes: [],
  opportunities: [],
  last_human_outbound_at: null,
  last_inbound_at: null,
  has_closed_opp: false,
  fetch_ms: fetchMs,
});

/**
 * Esse OUTBOUND foi um HUMANO de verdade (rep digitando no inbox), levando o
 * `userId` em conta quando o `source` falta?
 *
 * O `/conversations/{id}/messages` do GHL NEM SEMPRE devolve `source` (varia por
 * canal/versão). Quando vem, ele decide sozinho: rep no inbox = "app" (humano);
 * api/automação/welcome ficam de fora via {@link isHumanOutboundSource} — preserva
 * e06f409/F56 (automação NÃO é humano MESMO carimbada com userId, porque o
 * workflow do GHL roda "como" um user). Quando o `source` FALTA, caímos no
 * `userId`: um userId real = um USER do GHL mandou manual = humano — EXCETO o eco
 * do próprio envio da IA, que o GHL carimba com o userId do ADMIN da conta
 * (instalador do app). Daí o anti-eco (mesma defesa do F56 em human-takeover.ts):
 * se o corpo bate com algo que a IA registrou ter enviado, é eco da IA, não humano.
 *
 * Espelha o ladder do F52 (queue-processor) pro problema "humano assumiu?", mas SÓ
 * usa userId como fallback positivo quando source está ausente — o source continua
 * sendo o filtro primário.
 *
 * @param aiTexts textos que a IA registrou ter enviado (execution_log). `null` =
 *   não deu pra carregar → fica conservador (NÃO conta como humano) pra honrar o
 *   fail-open do módulo: na dúvida, a IA segue respondendo em vez de emudecer.
 */
export function isHumanOutboundMessage(
  msg: {
    direction?: string;
    source?: string | null;
    body?: string | null;
    userId?: string | null;
    messageType?: string | null;
    id?: string | null;
  },
  aiTexts: string[] | null,
  /**
   * IDs que a IA registrou ter enviado (H56). Paridade com classifyLastOutbound:
   * id bate → é NOSSO, jamais humano. Sem isto, o gate F37 dependia só do
   * anti-eco por TEXTO (que falha quando o canal mangleia o corpo).
   */
  sentIds?: string[],
): boolean {
  if (msg.direction !== "outbound") return false;
  // Fix bug observado em prod 2026-07-28 (Alves Cury, "robô parou do nada"):
  // atividade do CRM ("Opportunity created") e ligação NÃO são alguém assumindo a
  // conversa. Vinham como outbound/source="app" e viravam "humano respondeu",
  // calando a IA por 60min a cada lead novo de anúncio. Ver isChatMessageType.
  if (!isChatMessageType(msg.messageType)) return false;
  // H56 (paridade com classifyLastOutbound): id do nosso envio → nunca humano.
  if (msg.id && sentIds?.includes(String(msg.id))) return false;
  // Automação/api do GHL (welcome/campanha/workflow) NUNCA é humano (Alves Cury).
  const src = String(msg.source || "");
  if (src && !isHumanOutboundSource(src)) return false;
  // ANTI-ECO PRIMEIRO (Fix bug observado em prod 2026-06-18, caso Marina/Vandinha):
  // no Instagram o GHL carimba o NOSSO próprio envio com source="app" — idêntico a
  // um humano digitando no inbox. A lógica antiga deixava o source="app" decidir
  // sozinho (humano), SEM checar anti-eco → o eco do próprio envio da IA virava
  // "humano respondeu", e o gate F37 (should-respond) calava a IA por até 60min.
  // A Vandinha mandou 7 msgs e a IA não respondeu por ler o próprio eco como humano.
  // Agora: se o corpo bate o que a IA registrou ter enviado, é a IA, não humano.
  // aiTexts null = não verificável → conservador (não conta humano, fail-open).
  if (aiTexts === null) return false;
  if (isAiEcho(String(msg.body || ""), aiTexts)) return false;
  // 2b (paridade com classifyLastOutbound, caso Jussara 2026-07-16): merge field
  // não-interpolado ("Oi Nome do Cliente", "{{...}}", "[nome]") = automação, não
  // humano — mesmo com userId (a automação roda "como" um user). Vem ANTES do userId.
  if (hasUnfilledMergeField(String(msg.body || ""))) return false;
  // userId de user do GHL → humano (rep mandou manual). Checado ANTES do disc-4
  // (paridade EXATA com classifyLastOutbound: userId vence aiTexts-vazio) — um rep
  // que escreve pra um lead NOVO (IA ainda não falou) É humano.
  if (msg.userId) return true;
  // disc-4 (Marcela Lana, review 2026-06-18): SEM userId e a IA NUNCA falou
  // (aiTexts vazio) → o outbound é welcome/anúncio/automação de entrada, não há de
  // quem "assumir". NÃO conta como humano (senão o gate F37 calava a IA no 1º
  // contato de lead novo — o auto-silêncio que a Vandinha sofreu).
  if (aiTexts.length === 0) return false;
  // Não é automação, a IA já falou, não é eco, sem userId — source="app" (rep/2º
  // bot no inbox) → OUTRO está atendendo → humano. A recência (a IA só recua se foi
  // recente) é aplicada pelo chamador (should-respond: skip_if_human_replied...).
  if (src) return true;
  return false;
}

/**
 * Carrega o histórico do lead do Spark Leads/GHL. Cacheado 5min por
 * (location, contact, config-hash).
 */
export async function loadLeadHistory(
  contactId: string,
  companyId: string,
  locationId: string,
  config: LeadHistoryConfig,
  /** H116: fuso da conta, para ler o horário das reuniões (o CRM devolve sem offset). */
  fusoConta: string = "America/New_York",
): Promise<LeadContext> {
  if (!contactId || !companyId || !locationId) {
    return EMPTY_CONTEXT(contactId || "", 0);
  }
  // include_tags entra na chave (fix review 2026-06-05): sem ele, um load com
  // tags=true e outro com tags=false colidiam → perda silenciosa de tags (ou
  // tags fantasma). Agora cada combinação de flags tem cache próprio.
  const cacheKey = `${locationId}:${contactId}:${config.messages_count}:${config.include_notes ? 1 : 0}:${config.include_opportunities ? 1 : 0}:${config.include_tags ? 1 : 0}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const start = Date.now();
  const client = new GHLClient(companyId, locationId, COM_O_LEAD_ESPERANDO);
  // H141: a memória é complemento. Uma rota travada não pode segurar a resposta até a função morrer.
  const ler = <T>(rota: string) => withDeadline(client.get<T>(rota), LIMITE_DA_LEITURA_MS, "memória do lead").catch(() => null);
  const msgsCount = Math.max(5, Math.min(50, config.messages_count));

  try {
    // Paralelo: contato + conversations
    const [contactRes, convRes, apptRes] = await Promise.all([
      ler<GhlContactResp>(`/contacts/${contactId}`),
      ler<GhlConvSearchResp>(`/conversations/search?locationId=${locationId}&contactId=${contactId}&limit=5`),
      // H116 (caso Ricardo, Alves Cury 02/11): reuniões do contato. A ativação em
      // lote perguntou "conseguiu participar?" 4 h ANTES do Zoom: a IA não sabia
      // que a reunião existia nem quando era.
      ler<{ events?: Array<{ startTime?: string; title?: string; appointmentStatus?: string }> }>(`/contacts/${contactId}/appointments`),
    ]);

    const contact = contactRes?.contact || {};
    const conversations = convRes?.conversations || [];

    // Conversação principal: a mais recente
    const mainConv = conversations[0];
    const messagesPromise = mainConv
      ? ler<GhlMessageResp>(`/conversations/${mainConv.id}/messages?limit=${msgsCount}`)
      : Promise.resolve(null);

    // Notas (opt)
    const notesPromise = config.include_notes
      ? ler<GhlNotesResp>(`/contacts/${contactId}/notes?limit=5`)
      : Promise.resolve(null);

    // Opps (opt) + pipelines pra resolver nome do stage
    const oppsPromise = config.include_opportunities
      ? ler<GhlOppResp>(`/opportunities/search?location_id=${locationId}&contact_id=${contactId}&limit=5`)
      : Promise.resolve(null);
    const pipelinesPromise = config.include_opportunities
      ? ler<GhlPipelinesResp>(`/opportunities/pipelines?locationId=${locationId}`)
      : Promise.resolve(null);

    const [messagesRes, notesRes, oppsRes, pipelinesRes] = await Promise.all([
      messagesPromise,
      notesPromise,
      oppsPromise,
      pipelinesPromise,
    ]);

    const allMsgs = messagesRes?.messages?.messages || [];
    // Normaliza msgs + ordena (GHL retorna desc; mantemos desc → invertemos pro prompt)
    const recent_messages = allMsgs.slice(0, msgsCount).map((m) => ({
      direction: (m.direction === "inbound" ? "inbound" : "outbound") as "inbound" | "outbound",
      body: String(m.body || "").slice(0, 300),
      dateAdded: String(m.dateAdded || ""),
      source: m.source,
      userId: m.userId,
      messageType: typeof m.messageType === "string" ? m.messageType : undefined,
      // H56 (2026-07-28): id pro anti-eco determinístico no gate F37.
      id: typeof m.id === "string" ? m.id : undefined,
    }));

    // Última msg outbound de HUMANO DE VERDADE (rep digitando no inbox do GHL).
    // Fix bug observado em prod 2026-06-10 (Alves Cury): antes contava QUALQUER
    // outbound com source != "api" como humano — mas automação/workflow do GHL
    // (welcome, re-engajamento) tem source "workflow"/"campaign"/etc. Resultado:
    // a mensagem de boas-vindas da automação virava "humano respondeu" e o
    // should-respond calava a IA em TODO lead novo (mesma raiz da Pergunta 1 do
    // Pedro sobre o welcome). A classificação humano×bot vive em
    // @/lib/ghl/message-sources (fonte ÚNICA — antes cada call-site tinha a sua
    // cópia e elas divergiram). rep no inbox (source "app") continua = humano.
    //
    // Fix review 2026-06-10: o `/conversations/{id}/messages` do GHL NEM SEMPRE
    // devolve `source`. Sem source, a checagem só-por-source dava false e o gate
    // "humano respondeu" do should-respond NUNCA disparava — o rep ligava "pausa
    // quando eu responder" e a IA seguia atropelando. isHumanOutboundMessage cai no
    // `userId` quando o source falta (com anti-eco contra o próprio envio da IA,
    // que o GHL carimba com o userId do ADMIN). aiTexts (o que a IA registrou ter
    // enviado) só é buscado quando há um outbound SEM source mas COM userId — o
    // único caso que precisa do anti-eco. Caminho comum (msgs com source) = 0 query.
    // Fix Marina 2026-06-18: o anti-eco agora roda pra QUALQUER outbound não-
    // automação (inclui source="app" do IG, que é como o GHL carimba o NOSSO
    // envio). Antes só buscava quando faltava source — então no IG o aiTexts ficava
    // vazio e o eco da própria IA passava como humano. Busca aiTexts quando há
    // outbound humano-ish (app/sem-source); api/automação não precisa.
    const needsEchoCheck = recent_messages.some(
      (m) =>
        m.direction === "outbound" &&
        isChatMessageType(m.messageType) &&
        (!m.source || isHumanOutboundSource(m.source)),
    );
    let aiTexts: string[] | null = [];
    let aiIds: string[] = [];
    if (needsEchoCheck) {
      aiTexts = null; // "não verificável" até a query confirmar (fail-open conservador)
      try {
        const supabase = createAdminClient();
        const { data: aiSends } = await supabase
          .from("execution_log")
          .select("action_payload")
          .eq("location_id", locationId)
          .eq("contact_id", contactId)
          .eq("action_type", "send_message")
          .eq("success", true)
          .order("created_at", { ascending: false })
          .limit(30);
        aiTexts = extractAiSentTexts(aiSends);
        aiIds = extractAiSentIds(aiSends);
      } catch {
        // fail-soft: sem aiTexts o anti-eco fica conservador (não conta o eco como
        // humano) e não derruba o resto do histórico já carregado do GHL.
      }
    }
    // H156 (Alves Cury): o lembrete e a confirmação da reunião chegam duas vezes, a automação e a cópia
    // que o SMS da conta faz no WhatsApp ("app", sem usuário). A cópia não é gente.
    const lastHumanOutbound = recent_messages.find(
      (m) => isHumanOutboundMessage(m, aiTexts, aiIds) && !ehEspelhoDeEnvio(m, recent_messages, { soDeAutomacao: true }),
    );
    const lastInbound = recent_messages.find((m) => m.direction === "inbound");

    // Notas
    const notes = config.include_notes
      ? (notesRes?.notes || []).slice(0, 5).map((n) => ({
          body: String(n.body || "").slice(0, 500),
          dateAdded: String(n.dateAdded || ""),
          userId: n.userId,
        }))
      : [];

    // Opps com resolução de nome de stage via pipelines
    const pipelinesMap = new Map<string, { name: string; stages: Map<string, string> }>();
    for (const p of pipelinesRes?.pipelines || []) {
      if (!p.id) continue;
      const stages = new Map<string, string>();
      for (const s of p.stages || []) {
        if (s.id) stages.set(s.id, s.name || s.id);
      }
      pipelinesMap.set(p.id, { name: p.name || p.id, stages });
    }
    const opps = (config.include_opportunities ? (oppsRes?.opportunities || []) : []).slice(0, 5).map((o) => {
      const p = o.pipelineId ? pipelinesMap.get(o.pipelineId) : null;
      const stageName = o.pipelineStageId && p ? p.stages.get(o.pipelineStageId) : undefined;
      return {
        id: String(o.id || ""),
        name: o.name,
        pipelineId: o.pipelineId,
        pipelineStageId: o.pipelineStageId,
        pipelineName: p?.name,
        stageName,
        status: o.status,
        monetaryValue: o.monetaryValue,
        assignedTo: o.assignedTo,
      };
    });

    const has_closed_opp = opps.some((o) =>
      ["won", "lost", "abandoned"].includes((o.status || "").toLowerCase()),
    );

    const fullName = contact.name || `${contact.firstName || ""} ${contact.lastName || ""}`.trim();

    // H114: formulário do lead (nome + respostas). Só busca os nomes dos campos
    // quando o contato tem campo preenchido.
    const temCampo = (contact.customFields || contact.customField || []).some(
      (f) => f && f.value != null && String(f.value).trim() !== "",
    );
    const formulario = extrairFormularioDoLead(
      contact,
      temCampo ? await nomesDosCampos(client, locationId) : new Map<string, string>(),
    );

    const result: LeadContext = {
      contact: {
        id: contactId,
        name: fullName || "",
        phone: contact.phone,
        email: contact.email,
        tags: config.include_tags ? extractTags(contact) : [],
        customFields: extractCustomFields(contact),
        assignedUserId: contact.assignedTo,
      },
      recent_messages,
      notes,
      opportunities: opps,
      last_human_outbound_at: lastHumanOutbound?.dateAdded || null,
      last_inbound_at: lastInbound?.dateAdded || null,
      has_closed_opp,
      fetch_ms: Date.now() - start,
      formulario,
      reunioes: (apptRes?.events || [])
        .filter((e) => e?.startTime && !/cancel|invalid|noshow|no_show/i.test(String(e.appointmentStatus || "")))
        .map((e) => ({
          inicioIso: normalizeCrmStartTime(e.startTime, fusoConta),
          titulo: e.title ? String(e.title).slice(0, 80) : undefined,
          status: e.appointmentStatus || undefined,
        }))
        .filter((r) => !Number.isNaN(Date.parse(r.inicioIso)))
        .sort((a, b) => Date.parse(a.inicioIso) - Date.parse(b.inicioIso))
        .slice(-4),
    };

    cache.set(cacheKey, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
    return result;
  } catch (err) {
    console.warn(
      `[lead-history] fetch falhou (fail-open): ${err instanceof Error ? err.message.slice(0, 200) : err}`,
    );
    return EMPTY_CONTEXT(contactId, Date.now() - start);
  }
}
