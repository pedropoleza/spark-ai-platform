/**
 * Detecção de "humano assumiu a conversa" (handoff) — lógica compartilhada.
 *
 * Usada em dois pontos (DRY — antes a heurística anti-eco vivia inline só no
 * webhook e corria risco de divergir):
 *   1. Webhook /api/webhooks/inbound-message (branch outbound, tempo real) —
 *      depende do GHL assinar OutboundMessage (F51).
 *   2. queue-processor (fallback por histórico, F52) — funciona mesmo sem o
 *      webhook: ao processar um inbound, olha se a última msg outbound da
 *      conversa foi de um humano (não da IA) e pausa antes de responder.
 *
 * Como o GHLMessage não traz userId/source, distinguir "msg da IA" de "msg de
 * humano" é feito por ANTI-ECO: a mensagem bate com algo que a IA registrou ter
 * enviado (execution_log send_message)? Se não bate → humano.
 *
 * `classifyLastOutbound` é a ladder COMPLETA do F52 (anti-eco + source de
 * automação + userId + "IA nunca falou" + mídia). FONTE ÚNICA: chamada tanto pelo
 * runtime (queue-processor, que pausa a IA de verdade) quanto pelo pill "quem
 * dirige a conversa" (contact-controls, read-only) — assim o pill conclui sempre
 * o MESMO que o runtime, sem cópias divergindo.
 */
import { AUTOMATION_SOURCES, isChatMessageType } from "@/lib/ghl/message-sources";

/** Normaliza pra comparação tolerante (colapsa espaços, lower-case). */
function normalize(s: string): string {
  return (s || "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * `body` é eco de ALGUMA mensagem que a IA enviou?
 *
 * Match tolerante (fix ultra-review 2026-05-26): além de igualdade exata, aceita
 * prefixo/contém quando ambos têm ≥20 chars — o canal pode truncar, alterar
 * emoji ou anexar sufixo em trânsito, e só-exato gerava FALSO-POSITIVO de
 * "humano" (pausa indevida). <20 chars exige match exato (evita falso-eco curto).
 */
export function isAiEcho(body: string, aiMessages: string[]): boolean {
  const bodyNorm = normalize(body);
  if (!bodyNorm) return false;
  for (const ai of aiMessages) {
    const cn = normalize(ai);
    if (!cn) continue;
    if (cn === bodyNorm) return true;
    const shorter = Math.min(cn.length, bodyNorm.length);
    if (shorter < 20) continue;
    if (
      cn.startsWith(bodyNorm) ||
      bodyNorm.startsWith(cn) ||
      cn.includes(bodyNorm) ||
      bodyNorm.includes(cn)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extrai os textos que a IA enviou a partir de linhas de execution_log
 * (action_type='send_message'). O payload.message pode ser string ou string[].
 */
export function extractAiSentTexts(
  rows: Array<{ action_payload: unknown }> | null | undefined,
): string[] {
  const out: string[] = [];
  for (const row of rows || []) {
    const msg = (row?.action_payload as { message?: unknown } | null)?.message;
    if (Array.isArray(msg)) {
      out.push(...msg.filter((m): m is string => typeof m === "string"));
    } else if (typeof msg === "string") {
      out.push(msg);
    }
  }
  return out;
}

/**
 * IDs das mensagens GHL que a IA registrou ter enviado (2026-07-23, caso Marina).
 * O `action-executor`/`follow-up-scheduler` gravam `message_ids` no payload do
 * send_message (o `sendMessageToContact` retorna o messageId do GHL). Se o último
 * outbound da conversa tem um desses ids → fomos NÓS, com certeza — sem depender
 * do anti-eco por texto (que falha em IG: canal mangleia o corpo + userId vazio).
 */
export function extractAiSentIds(
  rows: Array<{ action_payload: unknown }> | null | undefined,
): string[] {
  const out: string[] = [];
  for (const row of rows || []) {
    const ids = (row?.action_payload as { message_ids?: unknown } | null)?.message_ids;
    if (Array.isArray(ids)) {
      out.push(...ids.filter((x): x is string => typeof x === "string" && !!x));
    }
  }
  return out;
}

/**
 * Campos do último OUTBOUND que a ladder consome. O GHLMessage NÃO tipa
 * `userId`/`source` (chegam via cast nos call sites), por isso são opcionais aqui
 * — quando ausentes, a ladder cai nos discriminadores que não dependem deles.
 */
export interface LastOutboundForClassify {
  /**
   * ID da mensagem no GHL (2026-07-23): sinal DETERMINÍSTICO de "fui eu que
   * enviei". Se este id está entre os que a IA registrou ter enviado (sentIds),
   * a msg é NOSSA com certeza — imune ao problema do anti-eco por texto (em IG o
   * canal mangleia o corpo e `userId` nunca vem, então o texto falhava e a IA se
   * auto-pausava achando que um humano assumiu — caso Marina, 152 falsos).
   */
  id?: string | null;
  body?: string | null;
  userId?: string | null;
  source?: string | null;
  /** Quando a mensagem entrou no CRM — usado pra atribuir mídia à nossa automação. */
  dateAdded?: string | null;
}

// AUTOMATION_SOURCES (fontes de automação do GHL — welcome/campanha/bulk; NÃO é
// handoff humano mesmo carimbado com userId) vem da fonte ÚNICA em
// @/lib/ghl/message-sources, compartilhada com o gate do should-respond e o
// rótulo do histórico no prompt. Fix bug observado em prod 2026-06-10 (Alves
// Cury): o welcome da automação tinha userId → era lido como humano e pausava a
// IA em todo lead novo. Ver discriminador 1 da ladder abaixo.

/**
 * Ladder de discriminação F52 — "humano assumiu a conversa?" a partir do ÚLTIMO
 * outbound da conversa + os textos que a IA registrou ter enviado (anti-eco).
 *
 * Sinal PRIMÁRIO = ANTI-ECO, NÃO userId (Fix bug observado em prod 2026-06-18,
 * caso Marina): neste canal (Instagram via Stevo) o GHL carimba TUDO — nosso envio,
 * o do 2º atendente e o humano — como source="app" SEM userId. Então userId não
 * discrimina nada aqui. O que separa "fui eu" de "foi outro" é o anti-eco contra o
 * que a IA registrou ter enviado. (O commit c2ee2a6 exigiu userId pra pausar — ERRADO
 * pra esse canal: como userId nunca vem, a IA deixou de recuar do 2º atendente e
 * passou a atropelá-lo. Revertido.)
 *
 * Discriminadores, em ordem de confiança:
 *   1. source = automação → NÃO é humano (welcome/campanha/workflow). Alves Cury.
 *   2. eco da própria IA (anti-eco) → NÃO é humano. É o que impede a IA de se
 *      auto-pausar pelo próprio envio multi-parte (caso das 39 / Vandinha).
 *   2b. MERGE FIELD NÃO-INTERPOLADO ("Oi Nome do Cliente", "{{contact.name}}",
 *      "[nome]") → NÃO é humano. É automação/workflow do GHL com o campo
 *      quebrado — humano nunca digita isso. Vem ANTES do userId porque a
 *      automação roda "como" um user (caso Jussara 2026-07-16: numa conta
 *      Stevo tudo é source="api", então o passo 1 não pega a automação e o
 *      "Oi Nome do Cliente" caía no userId → humano → auto-pause indevido).
 *   3. userId de user do GHL presente → humano (sinal forte; reforço, não requisito).
 *   4. IA NUNCA falou nesta conversa (aiTexts vazio) → NÃO pausa: é lead de anúncio/
 *      automação de entrada, não há de quem "assumir". Marcela Lana 2026-06-05.
 *   5. outbound sem texto (mídia/áudio) DEPOIS da IA já ativa → humano (a IA só texto).
 *   6. caso geral (a IA já falou, tem texto, NÃO bate eco) → OUTRO assumiu (humano
 *      OU 2ª automação) → recua. É a regra que faz a IA não atropelar quem já atende.
 *
 * Recência é aplicada pelos CHAMADORES: should-respond usa
 * skip_if_human_replied_within_minutes; o webhook F51 reforça com janela anti-eco
 * (se a IA enviou nos ~90s, presume eco e não pausa). Assim, outbound antigo de
 * outro não cala a IA pra sempre — só recua quando o outro falou recentemente.
 */
/**
 * `true` se o corpo tem um MERGE FIELD não-interpolado — sinal forte de automação
 * do GHL com o campo quebrado ("Oi Nome do Cliente", "{{contact.name}}", "[nome]").
 * Humano digitando no inbox nunca manda isso. Conservador: só tokens conhecidos +
 * `{{...}}` (handlebars), pra ZERO falso-positivo de humano de verdade.
 */
export function hasUnfilledMergeField(body: string): boolean {
  if (!body) return false;
  if (/\{\{[^}]{1,60}\}\}/.test(body)) return true; // {{contact.name}} etc
  if (/\bnome do cliente\b/i.test(body)) return true; // default PT do GHL quando 1º nome vazio
  if (/\[(nome|nome do cliente|name|first_name|primeiro_nome)\]/i.test(body)) return true;
  return false;
}

/** Janela em que uma mídia outbound ainda é atribuível à nossa automação. */
export const JANELA_NOSSA_MIDIA_MS = 10 * 60_000;

/** O outbound sem corpo saiu junto de uma automação nossa? PURO, testável. */
export function ehNossaMidia(
  outboundAtIso: string | undefined | null,
  ourMediaAtIso?: string[],
): boolean {
  if (!outboundAtIso || !ourMediaAtIso?.length) return false;
  const t = Date.parse(String(outboundAtIso));
  if (Number.isNaN(t)) return false;
  return ourMediaAtIso.some((iso) => {
    const m = Date.parse(String(iso));
    return !Number.isNaN(m) && Math.abs(m - t) <= JANELA_NOSSA_MIDIA_MS;
  });
}

export function classifyLastOutbound(args: {
  lastOutbound: LastOutboundForClassify;
  aiTexts: string[];
  /**
   * IDs das msgs que a IA registrou ter enviado (2026-07-23). Discriminador de
   * MAIOR confiança: se o id do último outbound está aqui, fomos nós — decide
   * ANTES do anti-eco por texto (imune ao mangle do IG). Opcional: callers
   * antigos que não passam caem no comportamento anterior (só texto).
   */
  sentIds?: string[];
  /**
   * Instantes (ISO) em que a NOSSA automação mandou mídia pra este contato —
   * áudio de abertura, PDF, foto. Elas saem por outro caminho que o
   * `send_message` da IA, então não estão em `sentIds` nem em `aiTexts`, e
   * chegam ao histórico como outbound de corpo VAZIO "de um user do CRM".
   *
   * Fix bug observado em prod 2026-08-09 (H73, caso Márcia): o áudio de
   * abertura que a própria conta dispara era lido como "um humano assumiu a
   * conversa" e CANCELAVA a sequência de follow-up inteira no primeiro toque.
   * 46 leads em 14 dias nessa conta — e ela é justamente a que usa áudio na
   * abertura, então praticamente nenhum follow-up dela saía.
   */
  ourMediaAtIso?: string[];
  /**
   * H132 (Alves Cury, Maicon, 20/11/2026): a equipe está CONVERSANDO com o lead
   * (respondeu mensagens dele pelo menos 2 vezes nas últimas 24 h) num contato
   * onde a IA nunca falou. Sem isto a regra "IA nunca falou → não é humano"
   * (Marcela Lana, boas-vindas automática) tratava a conversa da equipe pelo app
   * do Instagram como automação, e a IA entrou no meio. Quem calcula é quem tem o
   * histórico (`dialogoDaEquipe`).
   */
  dialogoDaEquipe?: boolean;
}): { isHuman: boolean } {
  const { lastOutbound, aiTexts, sentIds, ourMediaAtIso } = args;
  const body = (lastOutbound.body || "").trim();
  const sentByGhlUser = !!lastOutbound.userId;
  const outboundSource = String(lastOutbound.source || "").toLowerCase();
  const isAutomationOutbound = AUTOMATION_SOURCES.has(outboundSource);
  // Match determinístico por ID (2026-07-23, caso Marina/152 falsos): o último
  // outbound é uma mensagem que NÓS enviamos → NUNCA é handoff humano.
  const idEcho = !!lastOutbound.id && !!sentIds?.includes(String(lastOutbound.id));
  // Mídia NOSSA: outbound sem corpo que saiu junto com uma automação nossa
  // (±10min). A janela é o que distingue o áudio de abertura de um áudio que a
  // pessoa da equipe mandou de verdade horas depois — esse continua pausando.
  const nossaMidia = !body && !!lastOutbound.dateAdded && ehNossaMidia(lastOutbound.dateAdded, ourMediaAtIso);
  const aiEcho = idEcho || (!!body && isAiEcho(body, aiTexts));

  let isHuman: boolean;
  if (idEcho) {
    isHuman = false; // certeza: é uma msg NOSSA (id bate com o que a IA enviou)
  } else if (nossaMidia) {
    isHuman = false; // áudio/mídia disparado pela nossa própria automação
  } else if (isAutomationOutbound) {
    isHuman = false; // automação/workflow do GHL não é humano (mesmo com userId)
  } else if (aiEcho) {
    isHuman = false; // é a própria msg da IA → NÃO auto-pausa pelo próprio eco
  } else if (hasUnfilledMergeField(body)) {
    // 2b (caso Jussara 2026-07-16): merge field quebrado = automação, não humano.
    // ANTES do userId porque a automação roda "como" um user (source="api" na conta
    // Stevo, então o passo 1 não pega). Sem isto, "Oi Nome do Cliente" auto-pausava.
    isHuman = false;
  } else if (sentByGhlUser) {
    isHuman = true; // user GHL mandou manual (sinal forte de humano)
  } else if (aiTexts.length === 0) {
    // IA nunca falou → ad/automação de entrada, não pausa (Marcela Lana). Exceto
    // quando a equipe já está numa conversa de vai e volta com o lead (H132).
    isHuman = !!args.dialogoDaEquipe;
  } else if (!body) {
    isHuman = true; // mídia/áudio depois da IA já ativa = outro atende
  } else {
    isHuman = true; // texto, IA já falou, não bate eco → OUTRO assumiu → recua
  }
  return { isHuman };
}

// ─────────────────────────────────────────────────────────────────────────────
// H105 (2026-10-16, ticket #445, caso Jussara/Thiago): quem conduz a conversa
// ─────────────────────────────────────────────────────────────────────────────
//
// Fix bug observado em prod 2026-10-16: a IA seguiu falando com o Thiago depois
// que a Thamires (equipe) ligou, mandou a ficha e MARCOU a reunião (15/10 22:50
// a 22:53 UTC), e no dia seguinte o follow-up perguntou "posso te mandar uma
// cotação hoje?" com a reunião marcada pra 12pm. Três furos, todos medidos no
// histórico dele:
//  1. Só a ÚLTIMA saída era classificada. A reunião marcada dispara o fluxo de
//     confirmação (source "workflow"), que vira a última saída e esconde a
//     mensagem da equipe logo antes dela. O lembrete do Zoom fez o mesmo com o
//     "não sei por que o robô te mandou essa mensagem" das 13:10.
//  2. O guarda de eco (≤120s depois de um envio nosso) engolia a equipe que
//     entra pra corrigir o robô, que é exatamente quando ela escreve rápido:
//     "Pode desconsiderar essas mensagens, elas estão sendo mandadas pelo robô"
//     saiu 1s depois da IA e foi lido como eco da própria IA.
//  3. A equipe da Jussara responde pelo CELULAR. O Spark OS espelha essa
//     mensagem no Spark Leads como saída `api` SEM userId (postOutbound do
//     spark-os/src/lib/wa/ghl.ts), e o webhook F51 descarta toda saída `api`.

/** Campos que as funções de histórico abaixo leem de cada mensagem do Spark Leads. */
export interface MensagemDoHistoricoGhl extends LastOutboundForClassify {
  direction?: string;
  messageType?: string;
}

/** Ligação (feita ou recebida). Não é mensagem de chat, mas é contato humano. */
function ehLigacao(messageType?: string | null): boolean {
  const mt = String(messageType || "").toUpperCase();
  return mt.includes("CALL");
}

/**
 * A saída é de AUTOMAÇÃO (não diz nada sobre quem conduz a conversa)?
 * Fluxo/campanha do Spark Leads, merge field quebrado (automação com campo
 * vazio) e a mídia que a nossa própria automação mandou (±10min).
 */
export function ehSaidaAutomatica(m: MensagemDoHistoricoGhl, ourMediaAtIso?: string[]): boolean {
  if (AUTOMATION_SOURCES.has(String(m.source || "").toLowerCase())) return true;
  const body = (m.body || "").trim();
  if (body && hasUnfilledMergeField(body)) return true;
  if (!body && !!m.dateAdded && ehNossaMidia(m.dateAdded, ourMediaAtIso)) return true;
  return false;
}

/**
 * A saída que DECIDE quem conduz agora: a mais recente saída de CHAT que não é
 * automação. É ela que vai pra `classifyLastOutbound` (furo 1 acima). Atividade
 * do CRM e ligação ficam de fora, como já era (`isChatMessageType`).
 */
export function saidaQueDecide<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  opts?: { ourMediaAtIso?: string[] },
): T | undefined {
  return [...mensagens]
    .filter((m) => m.direction === "outbound" && isChatMessageType(m.messageType))
    .sort((a, b) => Date.parse(String(b.dateAdded)) - Date.parse(String(a.dateAdded)))
    .find((m) => !ehSaidaAutomatica(m, opts?.ourMediaAtIso) && !ehEspelhoDeEnvio(m, mensagens));
}

/** Janela em que a cópia do provedor custom chega depois do envio original. */
export const JANELA_ESPELHO_MS = 180_000;

function textoNormal(s?: string | null): string {
  return String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * H117 (casos Ma e Antonio, Alves Cury): a saída é a CÓPIA que o provedor de SMS
 * custom da conta faz no WhatsApp? Na Alves Cury o canal "SMS" é um app que
 * entrega pelo WhatsApp e registra uma 2ª mensagem (WHATSAPP, source "app", sem
 * user) com o MESMO texto. Quando o original é da automação do CRM (a
 * confirmação do agendamento), a cópia passava por "a equipe escreveu" e a IA se
 * pausava logo depois de agendar, engolindo o "Perfeito" do lead. Cópia = mesmo
 * texto de uma saída de automação ou da API até 3 min antes.
 */
export function ehEspelhoDeEnvio<T extends MensagemDoHistoricoGhl>(m: T, mensagens: T[]): boolean {
  const corpo = textoNormal(m.body);
  if (!corpo || corpo.length < 12) return false;
  const t = Date.parse(String(m.dateAdded));
  if (Number.isNaN(t)) return false;
  return mensagens.some((o) => {
    if (o === m || o.direction !== "outbound") return false;
    const fonte = String(o.source || "").toLowerCase();
    if (!AUTOMATION_SOURCES.has(fonte) && fonte !== "api") return false;
    if (textoNormal(o.body) !== corpo) return false;
    const to = Date.parse(String(o.dateAdded));
    return !Number.isNaN(to) && to <= t + 5_000 && t - to <= JANELA_ESPELHO_MS;
  });
}

/** Janela em que uma saída logo depois de um envio nosso pode ser o eco dele. */
export const JANELA_ECO_DO_ENVIO_MS = 120_000;

/**
 * A saída chegou logo depois de um envio nosso: dá pra presumir que é o eco
 * dele? (guarda do F52, Fix review 2026-06-18)
 *
 * O guarda existe pro eco que o classificador não reconhece (canal que mexe no
 * corpo, envio sem id no log). Quando a saída TEM texto e o nosso último envio
 * gravou os ids, não há o que presumir: se fosse eco, o id teria batido (o
 * classificador confere id antes de tudo). Id diferente é outra pessoa
 * escrevendo, e foi assim que a equipe da Jussara ficou invisível (furo 2).
 * Sem texto (mídia) ou sem ids no log, o guarda segue como era.
 */
export function pareceEcoDoEnvio(args: {
  saida: { id?: string | null; body?: string | null; dateAdded?: string | null };
  ultimoEnvioEmMs: number;
  idsDoUltimoEnvio: string[];
  janelaMs?: number;
}): boolean {
  const { saida, ultimoEnvioEmMs, idsDoUltimoEnvio } = args;
  if (!ultimoEnvioEmMs) return false;
  const t = Date.parse(String(saida.dateAdded));
  if (Number.isNaN(t)) return false;
  const delta = t - ultimoEnvioEmMs;
  if (delta > (args.janelaMs ?? JANELA_ECO_DO_ENVIO_MS) || delta < -5_000) return false;
  if (!(saida.body || "").trim()) return true;
  if (saida.id && idsDoUltimoEnvio.length > 0) return false;
  return true;
}

/** O envio só é registrado depois de todas as bolhas, e a função dura no máximo 60 s. */
export const REGISTRO_DEPOIS_DA_MENSAGEM_MS = 120_000;

/**
 * H151 (caso Ellen, Alves Cury, 24/12/2026): o aviso de saída fala de uma mensagem
 * que já conhecemos, e por isso não diz nada sobre quem conduz a conversa agora?
 *
 * O CRM avisa a mesma saída a cada status (sent, delivered), e às vezes com muito
 * atraso: dois avisos da resposta da IA à Ellen chegaram 19 min depois dela, com o
 * "app + dono do lead" de sempre. O webhook (F51) só comparava com os envios dos
 * últimos 90 s, leu a mensagem da própria IA como "a equipe assumiu" e pausou a
 * conversa. Em 45 dias foram 6 leads da conta, no meio de 43 pausas certas.
 *
 * - "envio_da_ia": o id está no registro da IA. Sem id lá (2ª bolha de um follow-up,
 *   cópia que o SMS da conta faz no WhatsApp), vale o texto, mas só contra envio
 *   registrado em volta da hora em que a MENSAGEM entrou no CRM (`dateAdded`, nunca
 *   a hora do aviso): quem repete o texto da IA mais tarde continua sendo gente.
 * - "antes_de_religar": alguém religou a IA depois dessa mensagem (GU-6), e o aviso
 *   atrasado dela não desfaz a escolha. É a mesma regra do F52.
 */
export function saidaJaConhecida(args: {
  saida: { id?: string | null; body?: string | null; dateAdded?: string | null };
  enviosDaIa: Array<{ action_payload: unknown; created_at?: string | null }>;
  /** `ai_resumed_at` da conversa (null = nunca religada à mão). */
  religadaEm?: string | null;
}): "envio_da_ia" | "antes_de_religar" | null {
  const { saida, enviosDaIa, religadaEm } = args;
  if (saida.id && extractAiSentIds(enviosDaIa).includes(String(saida.id))) return "envio_da_ia";
  const entrouEm = Date.parse(String(saida.dateAdded));
  if (Number.isNaN(entrouEm)) return null;
  const emVolta = enviosDaIa.filter((e) => {
    const depois = Date.parse(String(e.created_at)) - entrouEm;
    return depois >= -JANELA_ESPELHO_MS && depois <= REGISTRO_DEPOIS_DA_MENSAGEM_MS;
  });
  if (isAiEcho(saida.body || "", extractAiSentTexts(emVolta))) return "envio_da_ia";
  if (religadaEm && entrouEm <= Date.parse(religadaEm)) return "antes_de_religar";
  return null;
}

/**
 * Modo "equipe falou, a IA não entra" (`agent_configs.skip_if_team_contacted`,
 * opt-in por agente): existe QUALQUER contato da equipe no histórico visível?
 *
 * Mais duro que o F52 de propósito, porque é o combinado com a conta (Jussara,
 * 16/10: "ficou acordado que ela não iria mais entrar em conversas que já
 * tiveram interação nossa"):
 *  - vale ANTES de a IA falar (o F52 não pausa quando a IA nunca falou, pra não
 *    confundir a boas-vindas de automação com humano);
 *  - não tem prazo de validade (o F52 ignora humano com mais de 72h);
 *  - conta ligação feita por alguém da equipe (o F52 não conta, a IA é dona do
 *    texto e ligação não cala ela).
 * Fica de fora: automação (`ehSaidaAutomatica`), atividade do CRM e o que é
 * nosso (id ou texto de um envio que a IA registrou).
 * `ignora` tira do caminho o que o chamador sabe que não é pessoa (H141).
 */
export function contatoDaEquipe<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  ia: { textos: string[]; ids: string[]; midiaNossaEm?: string[] },
  ignora?: (m: T) => boolean,
): T | null {
  const saidas = [...mensagens]
    .filter((m) => m.direction === "outbound")
    .sort((a, b) => Date.parse(String(b.dateAdded)) - Date.parse(String(a.dateAdded)));
  for (const m of saidas) {
    if (ignora?.(m)) continue;
    if (ehLigacao(m.messageType)) {
      if (m.userId) return m;
      continue;
    }
    if (ehEspelhoDeEnvio(m, mensagens)) continue; // H117: cópia do provedor custom
    if (!isChatMessageType(m.messageType)) continue;
    if (ehSaidaAutomatica(m, ia.midiaNossaEm)) continue;
    if (m.id && ia.ids.includes(String(m.id))) continue;
    const body = (m.body || "").trim();
    if (body && isAiEcho(body, ia.textos)) continue;
    return m;
  }
  return null;
}

/** Janela em que o vai e volta da equipe com o lead conta como conversa (H132). */
export const JANELA_DIALOGO_MS = 24 * 60 * 60 * 1000;

/**
 * H154 (caso Josy, Alves Cury, 26/12/2026): no turno em que o LEAD escreve, a conversa da equipe
 * vale por 30 dias e conta também o que ela digita no celular ou no CRM, que nas contas do nosso
 * motor chega como "api". Quem fala com a equipe há uma semana não vira lead novo porque passou um
 * dia. Turno proativo (alguém pediu a IA por etiqueta ou etapa) segue com a leitura curta do H132.
 */
export const DIALOGO_NO_TURNO_DO_LEAD = { janelaMs: 30 * 24 * 60 * 60 * 1000, contaApi: true };
/** Resposta mais rápida que isto é robô (auto-resposta, fluxo "espera a resposta"), não pessoa. */
export const RESPOSTA_HUMANA_MIN_MS = 15_000;

/** A saída é auto-resposta: sem usuário do CRM e segundos depois de o lead escrever (H141)? */
export function ehRespostaDeRobo<T extends MensagemDoHistoricoGhl>(m: T, mensagens: T[]): boolean {
  if (m.userId || ehLigacao(m.messageType)) return false;
  const t = Date.parse(String(m.dateAdded));
  return mensagens.some((o) => {
    const depois = t - Date.parse(String(o.dateAdded));
    return o.direction === "inbound" && depois >= 0 && depois < RESPOSTA_HUMANA_MIN_MS;
  });
}

/**
 * H132: a equipe respondeu o lead pelo menos 2 vezes nas últimas 24 h (cada
 * resposta = saída de chat, que não é automação, espelho nem envio nosso, logo
 * depois de uma entrada do lead). A boas-vindas automática do anúncio responde
 * 1 vez à 1ª mensagem; conversa de verdade tem vai e volta.
 * Não conta: resposta em menos de 15 s depois do lead (robô de "espera a
 * resposta") e saída de fonte "api" (integração de terceiro; o espelho do celular
 * da equipe Stevo já é coberto pelo modo estrito do H105). `leitura` muda a janela
 * e a fonte "api" (H154, DIALOGO_NO_TURNO_DO_LEAD).
 */
export function dialogoDaEquipe<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  ia: { textos: string[]; ids: string[] },
  agoraMs: number = Date.now(),
  leitura: { janelaMs: number; contaApi: boolean } = { janelaMs: JANELA_DIALOGO_MS, contaApi: false },
): boolean {
  const ordenadas = [...mensagens]
    .filter((m) => isChatMessageType(m.messageType))
    .filter((m) => {
      const t = Date.parse(String(m.dateAdded));
      return !Number.isNaN(t) && agoraMs - t <= leitura.janelaMs;
    })
    .sort((a, b) => Date.parse(String(a.dateAdded)) - Date.parse(String(b.dateAdded)));
  let respostas = 0;
  let leadFalouEm: number | null = null;
  for (const m of ordenadas) {
    if (m.direction === "inbound") {
      leadFalouEm = Date.parse(String(m.dateAdded));
      continue;
    }
    if (m.direction !== "outbound") continue;
    if (ehSaidaAutomatica(m) || ehEspelhoDeEnvio(m, mensagens)) continue;
    if (!leitura.contaApi && String(m.source || "").toLowerCase() === "api") continue;
    if (m.id && ia.ids.includes(String(m.id))) continue;
    const body = (m.body || "").trim();
    if (body && isAiEcho(body, ia.textos)) continue;
    if (leadFalouEm !== null && Date.parse(String(m.dateAdded)) - leadFalouEm >= RESPOSTA_HUMANA_MIN_MS) {
      respostas++;
      leadFalouEm = null;
      if (respostas >= 2) return true;
    }
  }
  return false;
}

/**
 * H160 (Márcia, 28/12/2026): a equipe escreveu para o lead ANTES de a IA falar com ele?
 *
 * Onde a IA nunca falou, a ladder do F52 lê a última saída como automação de entrada (Marcela
 * Lana), porque o celular da equipe chega ao CRM como "api" sem usuário, igual a uma integração.
 * Na conta em que a boas-vindas é um workflow do CRM essa dúvida não existe: ela vem marcada como
 * "workflow", e o que sobra é a equipe. Sem isto o lembrete de 3 h saiu por cima da mensagem que
 * a equipe tinha mandado à mão, quase com o mesmo texto (final 0142).
 *
 * Só responde enquanto a IA não falou: depois disso quem decide é o F52. `desdeMs` deixa de fora a
 * conversa velha (o cliente antigo que clica num anúncio), e a auto-resposta de segundos não conta.
 */
export function equipeAntesDaIa<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  ia: { textos: string[]; ids: string[]; midiaNossaEm?: string[] },
  desdeMs: number,
): T | null {
  if (ia.textos.length > 0) return null;
  return contatoDaEquipe(mensagens, ia, (m) => !(Date.parse(String(m.dateAdded)) >= desdeMs) || ehRespostaDeRobo(m, mensagens));
}

/** MC-7 (caso Geralda, 2026-07-28): humano com mais de 72h não pausa no F52. */
export const HUMANO_VELHO_MS = 72 * 60 * 60 * 1000;

export interface DecisaoDePausa {
  /** `ai_paused_reason` a gravar; null = a IA segue. */
  motivo: string | null;
  gatilho: "H105_team_contact" | "F52_history_fallback" | null;
  detalhe: Record<string, unknown>;
  /** F52 achou humano mas velho demais (MC-7): o processor só registra. */
  humanoVelhoEm: string | null;
  /** H154: a equipe escreveu há estes minutos e a pausa passa sozinha: cala só este turno. */
  equipeHaMin: number | null;
}

/** Quantas mensagens o CRM devolve por página sem `limit`. */
export const PAGINA_DO_CRM = 20;

/**
 * H154: a página de 20 pode esconder a conversa da equipe? O lead que escreve bastante empurra as
 * respostas dela para trás, e a decisão ficava só com o que sobrou (caso Josy). Vale buscar mais
 * quando a página veio cheia, a IA nunca falou ali e o que falta ainda pode mudar a decisão.
 */
export function precisaDeMaisHistorico(args: {
  mensagens: MensagemDoHistoricoGhl[];
  enviosDaIa: Array<{ action_payload: unknown }>;
  agoraMs: number;
}): boolean {
  const { mensagens, enviosDaIa, agoraMs } = args;
  if (mensagens.length < PAGINA_DO_CRM) return false;
  const textos = extractAiSentTexts(enviosDaIa);
  if (textos.length > 0) return false;
  const saida = saidaQueDecide(mensagens);
  if (saida?.userId) return false; // já é a equipe, com ou sem conversa
  // Sem saída da equipe na página, só interessa se ela alcança menos que o prazo do MC-7.
  const datas = mensagens.map((m) => Date.parse(String(m.dateAdded))).filter((t) => !Number.isNaN(t));
  const referencia = saida ? Date.parse(String(saida.dateAdded)) : Math.min(...datas);
  if (!(agoraMs - referencia <= HUMANO_VELHO_MS)) return false;
  return !dialogoDaEquipe(mensagens, { textos, ids: extractAiSentIds(enviosDaIa) }, agoraMs, DIALOGO_NO_TURNO_DO_LEAD);
}

/**
 * Decisão PURA da pausa pelo histórico, antes de gastar tokens (F52 + H105).
 * O queue-processor busca os dados e grava; a decisão mora aqui pra o teste
 * rodar o mesmo código da produção (scripts/test-equipe-assumiu.ts).
 *
 * `enviosDaIa` em ordem decrescente (o 1º é o envio mais recente), com
 * `created_at`: é dele que sai a janela do guarda de eco.
 */
export function decidirPausaPeloHistorico(args: {
  mensagens: MensagemDoHistoricoGhl[];
  enviosDaIa: Array<{ action_payload: unknown; created_at?: string | null }>;
  autoPause: boolean;
  estrito: boolean;
  /** `ai_resumed_at` em ms (0 = nunca religada à mão). GU-6: religou depois, a IA fala. */
  retomadaManualEmMs: number;
  agoraMs: number;
  /** H154: foi o lead quem escreveu (e não um gatilho nosso)? Lê a conversa da equipe mais longe. */
  turnoDoLead?: boolean;
  /** H154: `esperaDepoisDaEquipeMin` do agente. null = a pausa é definitiva, como sempre foi. */
  esperaMin?: number | null;
}): DecisaoDePausa {
  const { mensagens, enviosDaIa, autoPause, estrito, retomadaManualEmMs, agoraMs } = args;
  const segue: DecisaoDePausa = { motivo: null, gatilho: null, detalhe: {}, humanoVelhoEm: null, equipeHaMin: null };
  const textos = extractAiSentTexts(enviosDaIa);
  const ids = extractAiSentIds(enviosDaIa);
  const religadaDepois = (iso?: string | null) =>
    retomadaManualEmMs > 0 && Date.parse(String(iso)) <= retomadaManualEmMs;

  if (estrito) {
    const equipe = contatoDaEquipe(mensagens, { textos, ids });
    if (equipe && !religadaDepois(equipe.dateAdded)) {
      return {
        motivo: "auto_pause:human_message:team_contact",
        gatilho: "H105_team_contact",
        detalhe: { team_contact_at: equipe.dateAdded, team_contact_kind: String(equipe.messageType || "") },
        humanoVelhoEm: null,
        equipeHaMin: null,
      };
    }
  }

  if (!autoPause) return segue;
  const saida = saidaQueDecide(mensagens);
  if (!saida) return segue;
  const { isHuman } = classifyLastOutbound({
    lastOutbound: saida,
    aiTexts: textos,
    sentIds: ids,
    dialogoDaEquipe:
      textos.length === 0 &&
      dialogoDaEquipe(mensagens, { textos, ids }, agoraMs, args.turnoDoLead ? DIALOGO_NO_TURNO_DO_LEAD : undefined),
  });
  if (!isHuman) return segue;
  const ultimoEnvioEmMs = enviosDaIa[0]?.created_at ? Date.parse(String(enviosDaIa[0].created_at)) : 0;
  const eco = pareceEcoDoEnvio({
    saida,
    ultimoEnvioEmMs: Number.isNaN(ultimoEnvioEmMs) ? 0 : ultimoEnvioEmMs,
    idsDoUltimoEnvio: extractAiSentIds(enviosDaIa.slice(0, 1)),
  });
  if (eco || religadaDepois(saida.dateAdded)) return segue;
  const haMs = agoraMs - Date.parse(String(saida.dateAdded));
  if (haMs > HUMANO_VELHO_MS) {
    return { ...segue, humanoVelhoEm: saida.dateAdded ? String(saida.dateAdded) : null };
  }
  if (args.esperaMin != null) {
    return haMs <= args.esperaMin * 60_000 ? { ...segue, equipeHaMin: Math.max(0, Math.round(haMs / 60_000)) } : segue;
  }
  return { ...segue, motivo: "auto_pause:human_message:history", gatilho: "F52_history_fallback" };
}
