// core/coherence-gate.ts — "Verdade de execução" (Onda 1, refatoração V2 2026-05-20)
//
// PRINCÍPIO: o bot só pode AFIRMAR uma escrita (salvei/criei/movi/enviei/marquei)
// se a tool correspondente rodou COM SUCESSO neste turno. Antes (processor.ts) o
// detector de alucinação só gerava signal e "não bloqueava a resposta" — agora
// vira um GATE que age (re-run seguro ou reescrita honesta).
//
// Migrado e estendido de processor.ts. Mudanças vs detector antigo:
//   1. Verifica o RESULTADO da tool, não só o nome. Caso Gustavo msg 114:
//      get_contact_notes retornou {status:"not_found"} e create_note nunca rodou
//      → o detector antigo (por nome) já pegava tools=[], mas write que FALHA
//      passava como satisfeita. Agora exige sucesso.
//   2. Separa oportunidade CRIAR vs MOVER/ATUALIZAR. Caso Henry: "Movido pra
//      Policy Delivery" tendo chamado create_opportunity (2 duplicatas) e zero
//      update — o detector antigo considerava create satisfatória pra "movido".
//   3. analyzeCoherence() decide o caminho SEGURO: re-run só quando NÃO houve
//      escrita bem-sucedida no turno (nada a duplicar). Se já houve escrita ok
//      (ex: 4 mensagens enviadas), NUNCA re-executa — reescreve a parte falsa.
//
// Módulo PURO (sem I/O) — testável via scripts/test-coherence-gate.ts.

import { pediuParaParar } from "../pedido-ia-do-lead";

export interface ToolCallRecord {
  name: string;
  input?: unknown;
  result?: unknown;
}

// ── Tools de WRITE (mutação no Spark Leads ou no state do bot) ──
const WRITE_TOOL_NAME_PATTERNS = [
  /^create_/, /^update_/, /^delete_/, /^add_/, /^remove_/, /^complete_/,
  /^send_/, /^schedule_/, /^import_/, /^block_/, /^cancel_/, /^pause_/,
  /^resume_/, /^switch_/, /^confirm_/, /^set_/, /^forget_/, /^accept_/,
  /^reject_/, /^reply_/, /^assign_/, /^move_/,
];

export function isWriteTool(toolName: string): boolean {
  return WRITE_TOOL_NAME_PATTERNS.some((re) => re.test(toolName));
}

/**
 * Heurística de sucesso da tool. Conservadora: na dúvida considera SUCESSO
 * (evita bloquear resposta legítima). Só considera FALHA quando o result
 * declara status de erro explicitamente. {simulated:true} (test mode) = ok.
 */
export function toolSucceeded(result: unknown): boolean {
  if (result === null || result === undefined) return false;
  if (typeof result !== "object") return true;
  const r = result as Record<string, unknown>;
  const status = typeof r.status === "string" ? r.status.toLowerCase() : null;
  if (status && ["error", "not_found", "failed", "fail", "denied", "blocked", "rejected"].includes(status)) {
    return false;
  }
  if (r.error !== undefined && r.error !== null && r.error !== false) return false;
  if (r.ok === false || r.success === false) return false;
  return true;
}

// ── Famílias de claim → tools que satisfazem ──
// opportunity dividida em CREATE vs UPDATE/MOVE (caso Henry).
interface ClaimPattern {
  family: string;
  regex: RegExp;
  satisfying_tools: string[];
}

const CLAIM_PATTERNS: ClaimPattern[] = [
  {
    family: "note",
    regex: /\b(nota\s+(salva|criada|adicionada)|notas?\s+(salvas?|criadas?|adicionadas?)|anotei|anota[çc][oõ]es?\s+salvas?|coloquei\s+nas?\s+notas?|salvei\s+a\s+nota|salvei.*como\s+nota|anotado\s+(nos?\s+)?notes?)\b/i,
    satisfying_tools: ["create_note", "update_note"],
  },
  {
    family: "task",
    regex: /\b(task\s+(criada|adicionada|salva|completada|conclu[ií]da)|tarefa\s+(criada|adicionada|salva|completada|conclu[ií]da)|marquei\s+(a\s+)?task)\b/i,
    satisfying_tools: ["create_task", "update_task", "complete_task"],
  },
  {
    family: "tag",
    regex: /\btags?\s+(adicionada|aplicada|colocada|removida|tirada|posta)s?\b/i,
    satisfying_tools: ["add_tag", "remove_tag"],
  },
  {
    family: "reminder",
    regex: /\blembrete\s+(agendado|marcado|criado|salvo|cancelado|removido)s?\b/i,
    // schedule_recurring_reminder NÃO existe (fix 2026-06-23): recorrência é o
    // PARÂMETRO `recurrence` de schedule_reminder, não uma tool separada.
    satisfying_tools: ["schedule_reminder", "cancel_reminder"],
  },
  {
    family: "appointment",
    regex: /\b(appointment|reuni[aã]o|agenda\s+do\s+cliente)\s+(marcad[ao]|agendad[ao]|criad[ao]|reagendad[ao]|cancelad[ao]|movid[ao])s?\b|\b(marquei|agendei|reagendei|cancelei)\s+(a\s+)?(reuni[aã]o|appointment|encontro)/i,
    satisfying_tools: ["create_appointment", "update_appointment", "delete_appointment", "block_calendar_slot"],
  },
  {
    family: "message",
    // regex pega também "N mensagens agendadas" — frase exata da falsa
    // confirmação da Jussara (estudo 2026-06-24, fix 2.1). commit_draft /
    // apply_flow_to_contacts / send_media_to_contact (orquestrador H41) agora
    // contam como tools satisfatórias — antes a frase casava a regex mas o gate
    // não conhecia a tool do fluxo, e o "8 mensagens agendadas ✅" escapava da
    // rede anti-alucinação.
    regex: /\b(mensagem|msg|whatsapp|sms|email|mensagens|msgs|fluxo|sequ[eê]ncia)\s+(enviad[ao]|mandad[ao]|dispar[aá]d[ao]|agendad[ao]|cancelad[ao]|criad[ao])s?\b|\b(mandei|enviei|disparei|despachei|agendei)\s+(a\s+|o\s+|as\s+|os\s+)?(mensagem|msg|whatsapp|sms|email|texto|mensagens|fluxo|sequ[eê]ncia)\b/i,
    satisfying_tools: ["send_message_to_contact", "schedule_message_to_contact", "schedule_bulk_message", "cancel_scheduled_message", "pause_bulk_message", "resume_bulk_message", "cancel_bulk_message", "commit_draft", "apply_flow_to_contacts", "send_media_to_contact"],
  },
  {
    family: "contact",
    regex: /\b(contato|lead|cliente)\s+(criad[ao]|adicionad[ao]|atualizad[ao]|alterad[ao]|deletad[ao]|apagad[ao]|removid[ao]|mergead[ao]|cadastrad[ao])s?\b|\b(criei|adicionei|atualizei|alterei|deletei|apaguei)\s+(o\s+)?(contato|lead|cliente)\b/i,
    satisfying_tools: ["create_contact", "update_contact", "delete_contact"],
  },
  {
    // CRIAÇÃO de opportunity — só create satisfaz.
    family: "opportunity_create",
    regex: /\b(oportunidade|opp|opportunity|deal|neg[oó]cio|pipeline)\s+(criad[ao]|adicionad[ao])s?\b|\b(criei)\s+(a\s+|o\s+|uma\s+|um\s+)?(oportunidade|opp|deal|neg[oó]cio|pipeline)\b/i,
    satisfying_tools: ["create_opportunity"],
  },
  {
    // MOVER/ATUALIZAR opportunity — create NÃO satisfaz (caso Henry).
    family: "opportunity_update",
    regex: /\b(oportunidade|opp|opportunity|deal|neg[oó]cio|pipeline)\s+(atualizad[ao]|movid[ao]|fechad[ao]|trocad[ao]|atribu[ií]d[ao]|abandonad[ao]|perdid[ao]|ganh[ao])s?\b|\b(movi|fechei|atualizei|atribu[ií])\s+(a\s+|o\s+)?(oportunidade|opp|deal|neg[oó]cio|pipeline)\b|\b(movid[ao]|mov[ií])\s+(pra|para|pro)\s+(M[0-9]|stage|[A-Z][a-z]+)/i,
    satisfying_tools: ["update_opportunity", "update_opportunity_status", "move_opportunity"],
  },
  {
    // H153 (caso Vergus, 23/12/2026): dizer que a IA do lead voltou sem ter
    // religado deixa o lead sem resposta e o rep achando que está tudo certo.
    family: "lead_ai",
    regex: /\b(retomei|religuei|reativei|despausei|liguei)\s+(de\s+volta\s+)?a\s+IA\b|\bIA\s+(foi\s+|est[aá]\s+|j[aá]\s+est[aá]\s+)?(retomada|religada|reativada|despausada)\b/i,
    satisfying_tools: ["resume_lead_ai"],
  },
  {
    // H78 (caso Bianca/Precious Planning, ticket #95): promessa em FUTURO de
    // parar de mandar avisos ("não vou mais te mandar/lembrar") — o catch-all
    // genérico só vê pretérito, e a promessa sem tool é a mesma mentira.
    family: "proactivity_off",
    // "mais" é OBRIGATÓRIO (antes ou depois do verbo): "não vou mandar nada
    // agora" fala de um envio específico, não de desligar avisos — sem o "mais"
    // o FP seria constante.
    regex: /\bn[aã]o\s+vou\s+(mais\s+(te\s+)?(mandar|enviar|avisar|lembrar|incomodar|cobrar)|(te\s+)?(mandar|enviar|avisar|lembrar|incomodar|cobrar)\s+mais)\b/i,
    satisfying_tools: [
      "set_proactivity", "set_daily_briefing", "cancel_reminder", "cancel_scheduled_message",
      "cancel_followup", "pause_followup", "pause_bulk_job", "cancel_bulk_job", "cancel_guided_outreach",
    ],
  },
];

// ── Família NOVA (loop de qualidade 2026-07-06) — atrás de flag COHERENCE_PIPELINE_FAMILY (default OFF) ──
// GAP achado lendo conversas reais: caso Leidy 2026-07-03 (rep 2dbd9d0a) —
//   user: "adicione ela a prospects e new leads"
//   bot:  "Feito! ✅ *Leidy Eder 3T* adicionada ao funil *1- Prospects*, stage *New Leads*."  (tools=[])
// Falsa confirmação de escrita no pipeline que NENHUMA família pegava, porque:
//   (1) a palavra user-facing "funil" (o que o bot realmente fala) não está nas
//       famílias opportunity_* (que só citam oportunidade/opp/deal/negócio/pipeline);
//   (2) a estrutura é participle-first ("adicionad[ao] ao funil"), enquanto as
//       famílias opportunity_* são noun-first ("pipeline adicionada") e o catch-all
//       GENERIC só cobre verbos em 1ª pessoa ("adicionei", não "adicionada").
// Empírico (30d): casa 5 confirmações REAIS (todas com create/move/update_opportunity
// → satisfeitas, zero violação) + a 1 falsa (Leidy, tools=[] → viola). Os proativos
// "bom dia pra movimentar o pipeline" usam infinitivo → não casam. FP observado = 0.
// Mantido atrás de flag até o Pedro validar 1 conversa real (regra "nunca piore").
const PIPELINE_ADD_PATTERN: ClaimPattern = {
  family: "pipeline_add",
  regex:
    /\b(adicionad[ao]|inclu[ií]d[ao]|colocad[ao]|inserid[ao])\s+(a|ao|no|na|à)\s+(funil|pipeline|est[aá]gio|etapa|stage)\b|\b(adicionei|inclu[ií]|coloquei|inseri)\s+(a\s+|o\s+|ela\s+|ele\s+|el[ea]s\s+)?(no|na|ao|à|pro|pra)\s+(funil|pipeline|est[aá]gio|etapa|stage)\b/i,
  satisfying_tools: ["create_opportunity", "move_opportunity", "update_opportunity", "update_opportunity_status"],
};

function isPipelineFamilyEnabled(): boolean {
  return process.env.COHERENCE_PIPELINE_FAMILY === "1";
}

/** Famílias ativas: base + pipeline_add só quando a flag está ON (default OFF = comportamento idêntico ao de hoje). */
function activeClaimPatterns(): ClaimPattern[] {
  return isPipelineFamilyEnabled() ? [...CLAIM_PATTERNS, PIPELINE_ADD_PATTERN] : CLAIM_PATTERNS;
}

// Verbos de write em 1ª pessoa pretérito — catch-all genérico.
// H78 (caso Bianca 05/08, ticket #95): rep mandou "Stop", bot respondeu "Tudo
// certo, parei" com tools=[] e os avisos continuaram — "parei"/"desativei"/
// "desliguei"/"silenciei" faltavam aqui, então a mentira não tinha família NEM
// catch-all. Qualquer write de verdade (set_proactivity, pause_*, cancel_*)
// satisfaz o genérico, então o custo de falso-positivo é ~zero.
const GENERIC_WRITE_VERB_REGEX =
  /\b(criei|criamos|agendei|agendamos|marquei|marcamos|salvei|salvamos|anotei|anotamos|registrei|registramos|removi|removemos|adicionei|adicionamos|mandei|mandamos|enviei|enviamos|disparei|disparamos|atualizei|atualizamos|atribu[ií]|atribu[ií]mos|deletei|deletamos|apaguei|apagamos|completei|completamos|fechei|fechamos|movi|movemos|troquei|trocamos|bloqueei|bloqueamos|cancelei|cancelamos|pausei|pausamos|configurei|configuramos|confirmei|confirmamos|inseri|inserimos|despachei|despachamos|cadastrei|cadastramos|importei|importamos|sincronizei|sincronizamos|reagendei|reagendamos|reatribu[ií]|reatribu[ií]mos|parei|paramos|desativei|desativamos|desliguei|desligamos|silenciei|silenciamos|retomei|retomamos|religuei|religamos|reativei|reativamos|despausei|despausamos)\b/i;

// H153: não existe tool que pause a IA de um lead, e "A IA foi pausada" (ou "está pausada", sem ter conferido) saía
// mesmo assim. A 1ª pessoa, "pausei", o genérico já pega. Só conta quando o rep PEDIU pra pausar: explicar uma pausa
// que já existe é verdade.
const DISSE_QUE_PAUSOU = /\bIA\s+(?:(?:foi|j[aá]|agora|est[aá]|ficou)\s+){0,2}(?:pausada|desligada|parada)\b/i;

/**
 * Checa se o match está em contexto NEGATIVO ou PREVIEW (reduz falsos-positivos).
 * Copiado verbatim de processor.ts (fix H32.7 + H33.1) — 8 heurísticas.
 */
export function isNegatedOrPreviewContext(text: string, matchIndex: number): boolean {
  const lookBehind = text.slice(Math.max(0, matchIndex - 80), matchIndex).toLowerCase();
  if (lookBehind.length === 0) return false;
  if (/\b(n[aã]o|nenhum[ao]?|jamais|nunca)\s+(automaticamente\s+|ainda\s+|mais\s+|tem\s+|tenho\s+|temos\s+|h[aá]\s+|existe\s+|existem\s+|nenhum[ao]?\s+)?[\w\s,]{0,15}$/i.test(lookBehind)) return true;
  if (/\b(n[aã]o\s+(tem|tenho|temos|h[aá]|existe|existem|preciso|consegui|consigo|d[aá]|posso)|sem\s+nenhum[ao]?|nem\s+)[\w\s,]{0,60}$/i.test(lookBehind)) return true;
  if (/(mensagem|texto|template|preview)\s+(que\s+)?(vai|ser[aá]|vou)\s+[\w\s,]{0,30}$/i.test(lookBehind)) return true;
  if (/(disparo|mensagem|texto)\s+(que\s+(vou\s+)?(mandar|enviar|disparar|ser[aá]|vai))/i.test(lookBehind)) return true;
  if (/\b(que|os\s+que|disparos?\s+que|tarefas?\s+que|notas?\s+que|reuni[aã]o\s+que)\s+(j[aá]\s+)?$/i.test(lookBehind)) return true;
  if (/\b(atendimento\s+em\s+andamento|status|nota\s+mais\s+recente|resumo\s+das?\s+notas?|primeira\s+reuni[aã]o|segunda\s+reuni[aã]o|terceira\s+reuni[aã]o)[\w\s,—\-:.]{0,60}$/i.test(lookBehind)) return true;
  if (/\b(sugest[aã]o|sugiro|recomendo|pr[oó]ximo[s]?\s+passo|acompanhar|criar\s+task)[\w\s,—\-:.]{0,60}$/i.test(lookBehind)) return true;
  if (/(^|\n)\s*\*?\s*\d+\.\s*\*?[^\n]{0,40}\*?\s*\n[\w\s,—\-:.]{0,60}$/i.test(lookBehind)) return true;
  const lookBehindFull = text.slice(Math.max(0, matchIndex - 200), matchIndex);
  const lastQuote = Math.max(lookBehindFull.lastIndexOf('"'), lookBehindFull.lastIndexOf("'"), lookBehindFull.lastIndexOf("“"));
  if (lastQuote >= 0) {
    const afterQuote = lookBehindFull.slice(lastQuote + 1);
    if (!/["'”]/.test(afterQuote)) return true;
  }
  return false;
}

export interface CoherenceViolation {
  family: string;
  matched_text: string;
  detector: "specific" | "generic";
}

/**
 * Retrocompat: detector por NOME de tool (igual processor.ts antigo). Mantido
 * para o caminho de signal-only. Prefira analyzeCoherence() para o gate.
 */
export function detectHallucination(responseText: string, toolsCalled: string[]): CoherenceViolation[] {
  const found: CoherenceViolation[] = [];
  for (const pattern of activeClaimPatterns()) {
    const match = responseText.match(pattern.regex);
    if (!match || match.index === undefined) continue;
    if (isNegatedOrPreviewContext(responseText, match.index)) continue;
    if (!pattern.satisfying_tools.some((t) => toolsCalled.includes(t))) {
      found.push({ family: pattern.family, matched_text: match[0], detector: "specific" });
    }
  }
  const generic = responseText.match(GENERIC_WRITE_VERB_REGEX);
  if (generic && generic.index !== undefined && !isNegatedOrPreviewContext(responseText, generic.index)) {
    if (toolsCalled.filter(isWriteTool).length === 0) {
      if (!found.some((f) => f.matched_text === generic[0])) {
        found.push({ family: "generic_write", matched_text: generic[0], detector: "generic" });
      }
    }
  }
  return found;
}

export type CoherenceAction = "ok" | "rerun" | "rewrite";

export interface CoherenceResult {
  coherent: boolean;
  violations: CoherenceViolation[];
  /** true se alguma tool de WRITE rodou com sucesso neste turno → re-run NÃO é seguro (risco de duplicar). */
  hadSuccessfulWrite: boolean;
  /** Ação recomendada: 'ok' | 'rerun' (seguro) | 'rewrite' (não re-executar). */
  action: CoherenceAction;
  /** Diretiva corretiva para injetar num re-run seguro. */
  correctiveDirective: string;
  /** Reescrita honesta de fallback fixo (quando re-run não resolve ou falha). */
  safeRewrite: string;
  /** Diretiva para reescrita SEM tools (caso 'rewrite' — não re-executa nada). */
  rewriteDirective: string;
}

/**
 * Gate de coerência: cruza o texto afirmado com os tool_calls (nome + RESULTADO)
 * e decide o caminho SEGURO conforme D1 (re-run + reescrever), sem nunca arriscar
 * duplicar uma ação de cliente já executada com sucesso.
 */
/**
 * Fingerprint estável do fallback honesto (safeRewrite). O loop-breaker do
 * processor usa isto pra detectar "já mandei o fallback no turno anterior" sem
 * string mágica duplicada que pode driftar (review 2026-06-05).
 */
export const HONEST_FALLBACK_FINGERPRINT = "ainda não consegui concluir isso aqui";

/**
 * O texto do re-run está falando com o REP ou respondendo à diretiva INTERNA?
 * (review de uso 2026-08-25 — casos Luciano 14/08 e Gustavo 24/08)
 *
 * A diretiva de correção entra na conversa como `{ role: "user" }` e começa com
 * "[verificação interna do sistema — não exponha isto ao usuário]". Isso é uma
 * REGRA DE PROMPT: vale no turno em que o modelo lê e não sobrevive à tentação
 * de "responder ao usuário que acabou de falar". Em 13 dias, 4 respostas
 * chegaram ao WhatsApp do rep tratando a auditoria como fala dele:
 *
 *   "Boa observação do sistema - esse trecho era parte do resumo do histórico,
 *    não uma ação que eu executei."
 *   "Correto - não executei nenhuma ferramenta de envio neste turno."
 *   "Luciano, só uma correção no que falei: quando mencionei ... estava
 *    descrevendo o que o sistema é capaz de rastrear."
 *
 * O rep tinha perguntado outra coisa; recebeu contabilidade de tool call.
 *
 * A classe é a mesma do H73 (config que só existe no prompt): a instrução
 * precisa de uma trava determinística atrás. Aqui a trava é este detector — se
 * o re-run fala do próprio maquinário, ele não é resposta e é descartado.
 *
 * O detector procura META-DISCURSO SOBRE EXECUÇÃO (turno, ferramenta, sistema
 * que sinalizou), não palavras soltas: "não consegui fazer isso" segue passando,
 * porque é honestidade voltada pro rep.
 */
// Os padrões são de PRIMEIRA PESSOA sobre a execução DESTE turno. Dois padrões
// mais largos foram testados contra as 1.094 msgs reais de 13→25/08 e caíram
// por falso positivo — ficam anotados pra ninguém reintroduzir:
//
//   ❌ /o sistema (sinalizou|apontou|...)/  → barrava o aviso LEGÍTIMO do
//      advisor de bulk ("o sistema sinalizou risco alto pra Cláudia - 19 msgs
//      sem resposta"), que é exatamente o que o rep precisa ler.
//   ❌ /(ferramenta|tool)s? .{0,30}(executad|rodad)/ → barrava o fallback
//      determinístico do anti-timeout ("algumas tools podem ter rodado com
//      sucesso, outras não"), que apareceu 10× no período e é honesto.
//
// Regra: "o bot está negando/contabilizando execução SUA neste turno" vaza;
// "o bot está explicando o produto pro rep" não.
const META_LEAK_PATTERNS: RegExp[] = [
  /\bn[ea]ss?e\s+turno\b/i,
  /\bturno\s+(anterior|atual)\b/i,
  /\bobserva[çc][ãa]o\s+do\s+sistema\b/i,
  /\bverifica[çc][ãa]o\s+interna\b/i,
  /\bestava\s+descrevendo\s+o\s+que\s+o\s+sistema\b/i,
  /\bn[ãa]o\s+(executei|chamei|rodei|acionei)\s+(nenhuma\s+)?(ferramenta|tool)/i,
  /\bn[ãa]o\s+(foi\s+)?uma\s+a[çc][ãa]o\s+que\s+eu\s+executei\b/i,
  /\bnada\s+foi\s+(criado|executado|feito)\s+n[ea]ss?e\s+turno\b/i,
  /\bs[óo]\s+uma\s+corre[çc][ãa]o\s+no\s+que\s+(falei|disse|escrevi)\b/i,
  /\bdeixa\s+eu\s+corrigir\s*:/i,
];

/**
 * true = o texto é resposta à auditoria interna, não ao rep. Nunca deve sair.
 */
export function leaksInternalCheck(text: string | null | undefined): boolean {
  if (!text) return false;
  return META_LEAK_PATTERNS.some((rx) => rx.test(text));
}

export function analyzeCoherence(
  responseText: string,
  toolCalls: ToolCallRecord[],
  falaDoRep?: string | null,
): CoherenceResult {
  const successfulToolNames = toolCalls.filter((tc) => toolSucceeded(tc.result)).map((tc) => tc.name);
  const hadSuccessfulWrite = toolCalls.some((tc) => isWriteTool(tc.name) && toolSucceeded(tc.result));

  const violations: CoherenceViolation[] = [];
  for (const pattern of activeClaimPatterns()) {
    const match = responseText.match(pattern.regex);
    if (!match || match.index === undefined) continue;
    if (isNegatedOrPreviewContext(responseText, match.index)) continue;
    // Satisfeita SÓ se a tool exata da família rodou COM SUCESSO.
    if (!pattern.satisfying_tools.some((t) => successfulToolNames.includes(t))) {
      violations.push({ family: pattern.family, matched_text: match[0], detector: "specific" });
    }
  }
  const generic = responseText.match(GENERIC_WRITE_VERB_REGEX);
  if (generic && generic.index !== undefined && !isNegatedOrPreviewContext(responseText, generic.index)) {
    // Genérico só dispara se NENHUMA write rodou com sucesso (afirmação sem lastro).
    if (toolCalls.filter((tc) => isWriteTool(tc.name) && toolSucceeded(tc.result)).length === 0) {
      if (!violations.some((v) => v.matched_text === generic[0])) {
        violations.push({ family: "generic_write", matched_text: generic[0], detector: "generic" });
      }
    }
  }

  const pausou = pediuParaParar(falaDoRep) ? responseText.match(DISSE_QUE_PAUSOU) : null;
  if (pausou) violations.push({ family: "lead_ai_pause", matched_text: pausou[0], detector: "specific" });

  const coherent = violations.length === 0;
  // Re-run SÓ é seguro quando não houve escrita bem-sucedida (nada a duplicar).
  const action: CoherenceAction = coherent ? "ok" : hadSuccessfulWrite ? "rewrite" : "rerun";

  const claims = violations.map((v) => `"${v.matched_text}"`).join(", ");
  const correctiveDirective =
    `[verificação interna do sistema — não exponha isto ao usuário] Você afirmou ${claims}, mas nenhuma ferramenta de escrita correspondente foi executada com sucesso neste turno. ` +
    `Se a ação ainda não foi feita, EXECUTE a ferramenta agora. Se você se enganou ou a ação não é possível, responda com a informação correta SEM afirmar que fez algo que não aconteceu.`;

  const safeRewrite = hadSuccessfulWrite
    // Quando JÁ houve escrita, dizer "não fiz nada" seria a mentira inversa: o
    // rep ia repetir uma ação que já entrou. Honesto aqui é admitir o parcial.
    ? `Fiz parte do que falei, mas ${HONEST_FALLBACK_FINGERPRINT} — não quero te dar uma confirmação que não confere. Me pergunta o status que eu confiro item por item.`
    : `Na real, ${HONEST_FALLBACK_FINGERPRINT} — não quero te dizer que fiz algo que não foi feito. Pode confirmar pra eu tentar de novo?`;

  const rewriteDirective =
    "[verificação interna do sistema — não exponha isto ao usuário] Reescreva sua última resposta com total honestidade. " +
    `Ferramentas realmente executadas com sucesso neste turno: ${successfulToolNames.join(", ") || "nenhuma"}. ` +
    `NÃO afirme que fez ${claims || "a ação"} — isso não foi concluído. Diga o que de fato aconteceu e, para o que não foi feito, ` +
    "fale com naturalidade que ainda não conseguiu (ou pergunte se quer que tente de novo). NÃO chame nenhuma ferramenta agora; apenas reescreva o texto.";

  return { coherent, violations, hadSuccessfulWrite, action, correctiveDirective, safeRewrite, rewriteDirective };
}
