/**
 * H135 (Márcia, 08/12/2026): a IA espera o roteiro de boas-vindas terminar e não
 * responde o "ok" que o lead manda no meio dele.
 *
 * O caso (05/12, lead f3B3ey7m, conversa Xvk2AjLcC9GPGaCo6Ihs):
 *  - 21:07:17 o lead manda a mensagem do anúncio; a IA cala (entrada pela automação, H90);
 *  - 21:07:52 o workflow manda a saudação ("Vou mandar um áudio explicando, tá bom?");
 *  - 21:08:17 o lead responde "Ok";
 *  - 21:08:53 o workflow manda o áudio e, 21:09:06, o pedido dos dados;
 *  - 21:09:15 a IA responde o "Ok" explicando o produto e pedindo os dados DE NOVO,
 *    9 s depois do pedido do workflow. Para o lead, os dois falaram juntos.
 * O mesmo em TZ0D8Pgg (05/12, "Okay! Thx!" no meio da sequência).
 *
 * Duas causas, dois consertos, os dois opt-in por agente (`agent_configs.welcome_flow`):
 *
 *  1. ESPERA. O workflow põe uma etiqueta no começo do roteiro e tira no fim
 *     (`hold_tag`). Enquanto o contato tem a etiqueta, o turno do lead volta para
 *     a fila e é reavaliado alguns segundos depois. Quando o roteiro acaba, a IA
 *     responde com o roteiro inteiro no histórico. Teto (`hold_max_seconds`):
 *     se o workflow quebrar no meio e a etiqueta ficar, o lead não fica mudo.
 *
 *  2. CONFIRMAÇÃO. O 1º turno da IA depois da entrada pela automação era sempre
 *     respondido (o override de 1º turno do MC-9 obriga a falar). Quando o lead só
 *     confirmou ("ok", "tá bom", "sim", "👍", "tudo bem e vc?") logo depois do
 *     roteiro, a resposta da IA é exatamente o pedido de dados repetido. Agora o
 *     turno é silencioso e a sequência de follow-up recomeça a contar dali
 *     (o inbound cancela a sequência da entrada; sem recriar, quem disse "ok" e
 *     sumiu ficava sem toque e sem o vídeo do H124).
 *     Vale só na janela da boas-vindas (`ACK_JANELA_MS` depois da entrada): depois
 *     disso, "oi" é o lead voltando, e a IA atende normal.
 *
 * Decisões PURAS aqui; quem busca etiqueta, fila e estado é o processor.
 */

export interface WelcomeFlowConfig {
  /** Etiqueta que o workflow põe no começo do roteiro e tira no fim. */
  holdTag: string | null;
  /** Teto da espera, contado da mensagem mais antiga do lote. */
  holdMaxMs: number;
  /** Silencia o 1º turno da IA quando o lead só confirmou o roteiro. */
  silenceAck: boolean;
  /** H157: antes de calar a "1ª mensagem", confere na conversa se o lead já tinha escrito. */
  respostaNaoEEntrada: boolean;
  /** H160: a mensagem da equipe conta mesmo antes de a IA falar (celular da equipe, sem usuário no CRM). */
  equipeAntesDaIa: boolean;
}

export const HOLD_MAX_MS_PADRAO = 240_000;
const HOLD_MAX_MS_TETO = 600_000;
/** De quanto em quanto tempo o turno segurado é reavaliado. */
export const HOLD_REAVALIA_MS = 15_000;
/**
 * A espera só vale perto da entrada. Etiqueta que ficou no contato porque o
 * workflow quebrou no meio não pode atrasar 4 min cada resposta dali pra frente.
 */
export const HOLD_RELEVANCIA_DESDE_ENTRADA_MS = 15 * 60_000;
/** Janela da boas-vindas para o silêncio da confirmação, contada da entrada. */
export const ACK_JANELA_MS = 20 * 60_000;

/** Lê `agent_configs.welcome_flow` (jsonb). Ausente ou inválido = tudo desligado. */
export function lerWelcomeFlow(config: { welcome_flow?: unknown } | null | undefined): WelcomeFlowConfig {
  const raw = (config?.welcome_flow ?? null) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { holdTag: null, holdMaxMs: HOLD_MAX_MS_PADRAO, silenceAck: false, respostaNaoEEntrada: false, equipeAntesDaIa: false };
  }
  const tag = typeof raw.hold_tag === "string" ? raw.hold_tag.trim().toLowerCase() : "";
  const seg = Number(raw.hold_max_seconds);
  const holdMaxMs = Number.isFinite(seg) && seg > 0 ? Math.min(seg * 1000, HOLD_MAX_MS_TETO) : HOLD_MAX_MS_PADRAO;
  return {
    holdTag: tag || null,
    holdMaxMs,
    silenceAck: raw.silence_ack_after_welcome === true,
    respostaNaoEEntrada: raw.reply_is_not_entry === true,
    equipeAntesDaIa: raw.team_before_ai === true,
  };
}

export interface EsperaInput {
  holdTag: string | null;
  holdMaxMs: number;
  /** Etiquetas do contato lidas na hora do turno. null = não deu pra ler. */
  etiquetasDoContato: readonly string[] | null;
  /** received_at da mensagem mais antiga do lote (ISO). */
  maisAntigaRecebidaEm: string | null | undefined;
  /** conversation_state.entry_suppressed_at (ISO). Sem entrada registrada, não espera. */
  entradaEm?: string | null;
  agora: Date;
  syntheticTrigger: boolean;
  manuallyResumed: boolean;
}

export type EsperaDecisao =
  | { segurar: true; esperouMs: number }
  | { segurar: false; motivo: "sem_config" | "proativo" | "retomada_manual" | "sem_etiqueta" | "etiquetas_ilegiveis" | "teto" | "etiqueta_velha" | "sem_entrada" };

/**
 * Segura o turno enquanto o roteiro de boas-vindas está saindo?
 * Fail-open: sem etiqueta legível, ou passado o teto, a IA atende.
 */
export function decidirEspera(i: EsperaInput): EsperaDecisao {
  if (!i.holdTag) return { segurar: false, motivo: "sem_config" };
  if (i.syntheticTrigger) return { segurar: false, motivo: "proativo" };
  if (i.manuallyResumed) return { segurar: false, motivo: "retomada_manual" };
  if (i.etiquetasDoContato === null) return { segurar: false, motivo: "etiquetas_ilegiveis" };
  const alvo = i.holdTag;
  const tem = i.etiquetasDoContato.some((t) => (t ?? "").trim().toLowerCase() === alvo);
  if (!tem) return { segurar: false, motivo: "sem_etiqueta" };
  // Sem entrada registrada não há roteiro desta entrada pra esperar (o workflow só
  // roda uma vez por contato e a entrada é registrada antes de qualquer resposta).
  // Sem isto, etiqueta esquecida atrasaria toda resposta em até o teto, sem fim.
  const entrada = i.entradaEm ? Date.parse(i.entradaEm) : NaN;
  if (!Number.isFinite(entrada)) return { segurar: false, motivo: "sem_entrada" };
  if (i.agora.getTime() - entrada > HOLD_RELEVANCIA_DESDE_ENTRADA_MS) {
    return { segurar: false, motivo: "etiqueta_velha" };
  }
  const desde = i.maisAntigaRecebidaEm ? Date.parse(i.maisAntigaRecebidaEm) : NaN;
  const esperouMs = Number.isFinite(desde) ? Math.max(0, i.agora.getTime() - desde) : 0;
  if (esperouMs >= i.holdMaxMs) return { segurar: false, motivo: "teto" };
  return { segurar: true, esperouMs };
}

// ---------------------------------------------------------------------------
// Confirmação pura
// ---------------------------------------------------------------------------

/**
 * Palavras que, sozinhas ou combinadas, só confirmam ou cumprimentam. Fica de
 * fora de propósito: "não"/"nao"/"no" (recusa), qualquer número (data, ano,
 * idade), palavra de dado ("fumante", estado, nome próprio) e de pergunta
 * ("quanto", "como", "qual"). Uma palavra fora da lista basta para a IA atender.
 */
const PALAVRAS_DE_CONFIRMACAO = new Set([
  // confirmação
  "ok", "okay", "oki", "okey", "okk", "okok", "blz", "beleza", "ta", "sim", "s", "ss", "sss", "certo", "certinho",
  "entendi", "entendido", "perfeito", "show", "otimo", "otima", "combinado", "claro", "legal", "top", "joia",
  "uhum", "aham", "pode", "ser", "isso", "bacana", "massa", "demais", "maravilha", "tranquilo", "tranquila",
  "opa", "eba", "ah", "ahh", "certeza", "entao",
  // agradecimento
  "obrigado", "obrigada", "obg", "brigado", "brigada", "grato", "grata", "agradeco", "agradecida", "agradecido",
  "valeu", "vlw", "thx", "thanks", "thank", "you", "amem", "deus", "gracas",
  // cumprimento e "tudo bem e vc?"
  "oi", "oie", "oii", "ola", "hello", "hi", "hey", "bom", "boa", "dia", "tarde", "noite", "tudo", "td", "bem",
  "e", "vc", "voce", "tu", "com", "contigo", "tb", "tbm", "tambem", "muito", "mt", "mto",
  // "vou ouvir o áudio", "já te mando os dados"
  "vou", "ja", "te", "mando", "mandar", "envio", "enviar", "passo", "passar", "daqui", "pouco", "logo", "o", "os",
  "a", "meus", "dados", "aqui", "audio", "ouvir", "ouvi", "escutar", "escutei", "vi", "recebi", "aguardo",
  "aguardando", "fico",
  // inglês curto e riso
  "yes", "yeah", "sure", "great", "good", "fine", "and", "nice", "cool", "kk", "kkk", "kkkk", "rs", "rsrs",
]);

function normalizarTexto(s: string): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // emoji, pontuação e símbolos viram espaço; letras e dígitos ficam
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * O texto só confirma ou cumprimenta? ("ok", "Tá bom 🙏", "sim", "👍",
 * "Tudo bem e vc?", "Okay! Thx!"). Número, palavra fora da lista ou texto longo
 * = não é confirmação (a IA atende). Só emoji também é confirmação.
 */
export function ehSoConfirmacao(texto: string | null | undefined): boolean {
  const bruto = (texto ?? "").trim();
  if (!bruto) return false;
  if (bruto.length > 60) return false;
  if (/\d/.test(bruto)) return false;
  if (EMOJI_DE_DUVIDA.test(bruto)) return false;
  const norm = normalizarTexto(bruto);
  if (!norm) return soEmojiPositivo(bruto);
  const palavras = norm.split(" ");
  if (palavras.length > 8) return false;
  // Pergunta não é confirmação ("E o áudio?", "Mando aqui?", "Oi?", "Pode ser?").
  // A única exceção é o cumprimento de volta ("Tudo bem e vc?", "Oie, tudo bem?").
  if (/[?¿]/.test(bruto)) return ehCumprimentoDeVolta(palavras);
  return palavras.every((p) => PALAVRAS_DE_CONFIRMACAO.has(p));
}

const PALAVRAS_DE_CUMPRIMENTO = new Set([
  "oi", "oie", "oii", "ola", "tudo", "td", "bem", "sim", "otimo", "otima", "e", "vc", "voce", "tu", "contigo",
  "com", "bom", "boa", "dia", "tarde", "noite", "por", "ai", "aqui",
]);

/** "Tudo bem e vc?", "Oie, tudo bem?", "e você?": pergunta que só devolve o cumprimento. */
function ehCumprimentoDeVolta(palavras: string[]): boolean {
  if (!palavras.every((p) => PALAVRAS_DE_CUMPRIMENTO.has(p))) return false;
  const devolve = palavras.includes("e") && palavras.some((p) => p === "vc" || p === "voce" || p === "tu" || p === "contigo");
  return palavras.includes("tudo") || palavras.includes("td") || devolve;
}

/** Emoji de dúvida ou estranhamento nunca é confirmação. */
const EMOJI_DE_DUVIDA = /[\u{1F914}\u{2753}\u{2754}\u{1F9D0}\u{1F615}\u{1F928}\u{1F612}\u{1F644}\u{1F610}\u{1F611}\u{1F636}\u{1F61F}\u{1F641}\u{2639}]/u;

/** Só emoji, e todos de confirmação/carinho (👍 🙏 😊 🤗 ❤️ 👏 ✅ 👌 ...). */
const EMOJI_POSITIVO = new Set([
  0x1f44d, 0x1f64f, 0x1f60a, 0x1f917, 0x2764, 0x2665, 0x1f44f, 0x1f970, 0x1f60d, 0x2705, 0x1f44c, 0x1f642,
  0x1f600, 0x1f603, 0x1f604, 0x1f601, 0x1faf6, 0x1f49b, 0x1f499, 0x1f49a, 0x1f49c, 0x1f9e1, 0x1f90d, 0x1f496,
  0x1f495, 0x1f618, 0x263a, 0x1f64c, 0x1f4aa, 0x1f339, 0x1f337, 0x2728, 0x1f609, 0x1f91d, 0x270c, 0x1f970,
  0x1f60c, 0x1f607, 0x1f973, 0x1f389, 0x1f44b,
]);
function soEmojiPositivo(bruto: string): boolean {
  const limpo = bruto.replace(/[\u{FE0F}\u{FE0E}\u{200D}\u{1F3FB}-\u{1F3FF}\s]/gu, "");
  if (!limpo) return false;
  for (const ch of limpo) {
    if (!EMOJI_POSITIVO.has(ch.codePointAt(0) ?? 0)) return false;
  }
  return true;
}

export interface ConfirmacaoInput {
  silenceAck: boolean;
  entryByAutomation: boolean;
  syntheticTrigger: boolean;
  manuallyResumed: boolean;
  /** conversation_state.entry_suppressed_at: a automação abriu a conversa. */
  entrySuppressedAt: string | null | undefined;
  /** A IA já falou com este lead (last_ai_response_at ou message_count > 0). */
  iaJaFalou: boolean;
  /** Já houve um `welcome_ack_silenced` deste agente para este contato: o silêncio vale uma vez só. */
  jaCalouAntes: boolean;
  mensagens: ReadonlyArray<{
    message_body?: string | null;
    audio_url?: string | null;
    media_attachments?: unknown[] | null;
    received_at?: string | null;
  }>;
  /** Corpo sintético de gatilho reativo (não conta como texto do lead). */
  ehCorpoSintetico: (corpo: string) => boolean;
  agora: Date;
}

/** O lote sem o corpo sintético dos gatilhos reativos. */
function falasDoLead(mensagens: ConfirmacaoInput["mensagens"], ehCorpoSintetico: (corpo: string) => boolean) {
  return mensagens.filter((m) => {
    const corpo = (m.message_body ?? "").trim();
    return !(corpo && ehCorpoSintetico(corpo) && !m.audio_url && !(m.media_attachments?.length));
  });
}

/** O lead só confirmou ("Ok", "👍")? Dado, pergunta, áudio ou anexo = não. */
export function loteSoConfirma(mensagens: ConfirmacaoInput["mensagens"], ehCorpoSintetico: (corpo: string) => boolean): boolean {
  const doLead = falasDoLead(mensagens, ehCorpoSintetico);
  return doLead.length > 0 && doLead.every((m) => !m.audio_url && !(m.media_attachments?.length) && ehSoConfirmacao(m.message_body));
}

/**
 * Silencia o 1º turno da IA depois da entrada pela automação quando o lote do
 * lead é só confirmação, dentro da janela da boas-vindas.
 */
export function deveCalarConfirmacaoDaBoasVindas(i: ConfirmacaoInput): boolean {
  if (!i.silenceAck || !i.entryByAutomation) return false;
  if (i.syntheticTrigger || i.manuallyResumed) return false;
  if (!i.entrySuppressedAt || i.iaJaFalou || i.jaCalouAntes) return false;
  const entrada = Date.parse(i.entrySuppressedAt);
  if (!Number.isFinite(entrada)) return false;
  if (!loteSoConfirma(i.mensagens, i.ehCorpoSintetico)) return false;
  const ultima = falasDoLead(i.mensagens, i.ehCorpoSintetico)
    .map((m) => (m.received_at ? Date.parse(m.received_at) : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => b - a)[0];
  const referencia = Number.isFinite(ultima) ? (ultima as number) : i.agora.getTime();
  return referencia - entrada <= ACK_JANELA_MS;
}

/**
 * O lote da ENTRADA (o que o H90 cala) traz, além da 1ª mensagem do lead, algo que
 * precisa de resposta (dado, pergunta, áudio, foto)? Com o debounce reiniciando a
 * cada mensagem, quem responde ao roteiro em intervalos curtos fica com tudo no
 * mesmo lote da entrada, e o H90 engolia até os dados. A 1ª mensagem (o anúncio)
 * continua sendo da automação; confirmação e cumprimento também.
 */
export function entradaTemRespostaDoLead(
  mensagens: ConfirmacaoInput["mensagens"],
  ehCorpoSintetico: (corpo: string) => boolean,
): boolean {
  const doLead = mensagens
    .filter((m) => {
      const corpo = (m.message_body ?? "").trim();
      return !(corpo && ehCorpoSintetico(corpo) && !m.audio_url && !(m.media_attachments?.length));
    })
    .slice()
    .sort((a, b) => (a.received_at ?? "").localeCompare(b.received_at ?? ""));
  return doLead.slice(1).some((m) => {
    if (m.audio_url) return true;
    if (Array.isArray(m.media_attachments) && m.media_attachments.length > 0) return true;
    const corpo = (m.message_body ?? "").trim();
    return !!corpo && !ehSoConfirmacao(corpo);
  });
}
