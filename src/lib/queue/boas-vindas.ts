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
    return { holdTag: null, holdMaxMs: HOLD_MAX_MS_PADRAO, silenceAck: false };
  }
  const tag = typeof raw.hold_tag === "string" ? raw.hold_tag.trim().toLowerCase() : "";
  const seg = Number(raw.hold_max_seconds);
  const holdMaxMs = Number.isFinite(seg) && seg > 0 ? Math.min(seg * 1000, HOLD_MAX_MS_TETO) : HOLD_MAX_MS_PADRAO;
  return { holdTag: tag || null, holdMaxMs, silenceAck: raw.silence_ack_after_welcome === true };
}

export interface EsperaInput {
  holdTag: string | null;
  holdMaxMs: number;
  /** Etiquetas do contato lidas na hora do turno. null = não deu pra ler. */
  etiquetasDoContato: readonly string[] | null;
  /** received_at da mensagem mais antiga do lote (ISO). */
  maisAntigaRecebidaEm: string | null | undefined;
  /** conversation_state.entry_suppressed_at (ISO). Sem entrada registrada, vale só o teto do lote. */
  entradaEm?: string | null;
  agora: Date;
  syntheticTrigger: boolean;
  manuallyResumed: boolean;
}

export type EsperaDecisao =
  | { segurar: true; esperouMs: number }
  | { segurar: false; motivo: "sem_config" | "proativo" | "retomada_manual" | "sem_etiqueta" | "etiquetas_ilegiveis" | "teto" | "etiqueta_velha" };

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
  const entrada = i.entradaEm ? Date.parse(i.entradaEm) : NaN;
  if (Number.isFinite(entrada) && i.agora.getTime() - entrada > HOLD_RELEVANCIA_DESDE_ENTRADA_MS) {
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
  const norm = normalizarTexto(bruto);
  if (!norm) return /\p{Extended_Pictographic}/u.test(bruto); // só emoji
  const palavras = norm.split(" ");
  if (palavras.length > 8) return false;
  return palavras.every((p) => PALAVRAS_DE_CONFIRMACAO.has(p));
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

/**
 * Silencia o 1º turno da IA depois da entrada pela automação quando o lote do
 * lead é só confirmação, dentro da janela da boas-vindas.
 */
export function deveCalarConfirmacaoDaBoasVindas(i: ConfirmacaoInput): boolean {
  if (!i.silenceAck || !i.entryByAutomation) return false;
  if (i.syntheticTrigger || i.manuallyResumed) return false;
  if (!i.entrySuppressedAt || i.iaJaFalou) return false;
  const entrada = Date.parse(i.entrySuppressedAt);
  if (!Number.isFinite(entrada)) return false;
  const doLead = i.mensagens.filter((m) => {
    const corpo = (m.message_body ?? "").trim();
    return !(corpo && i.ehCorpoSintetico(corpo) && !m.audio_url && !(m.media_attachments?.length));
  });
  if (doLead.length === 0) return false;
  for (const m of doLead) {
    if (m.audio_url) return false;
    if (Array.isArray(m.media_attachments) && m.media_attachments.length > 0) return false;
    if (!ehSoConfirmacao(m.message_body)) return false;
  }
  const ultima = doLead
    .map((m) => (m.received_at ? Date.parse(m.received_at) : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => b - a)[0];
  const referencia = Number.isFinite(ultima) ? (ultima as number) : i.agora.getTime();
  return referencia - entrada <= ACK_JANELA_MS;
}
