/**
 * H150: a conta de "é a primeira resposta?" e a opção que não se perde no Salvar do painel.
 * O turno inteiro (produção e laboratório) está na seção 10 de test-h140-turno-completo.ts, e o
 * corte da saudação em test-sanitizer.ts.
 *   npx tsx scripts/test-h150-primeira-fala.ts
 */
import { turnosAntesDaResposta } from "@/lib/ai/turnos-anteriores";
import { buildConfigPayload, makeSeed } from "@/app/hub/agents/[agentId]/config-payload";
import { updateAgentConfigSchema } from "@/lib/utils/validation";
import { DEFAULT_PERSONALITY } from "@/types/agent";

let ok = 0, fail = 0;
const t = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { ok++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ""); }
};
const lead = { role: "user" }, nossa = { role: "assistant" }, LIGADA = { greet_first_reply: true };

console.log("\n1) A conta");
t("só mensagens do lead: é a primeira", turnosAntesDaResposta([lead], LIGADA) === 0 && turnosAntesDaResposta([lead, lead, lead], LIGADA) === 0);
t("histórico vazio: é a primeira, com ou sem a opção", turnosAntesDaResposta([], LIGADA) === 0 && turnosAntesDaResposta([], {}) === 0);
t("qualquer fala nossa antes: não é", turnosAntesDaResposta([nossa, lead], LIGADA) === 2 && turnosAntesDaResposta([lead, nossa, lead], LIGADA) === 3);
for (const [nome, p] of [["sem a opção", {}], ["desligada", { greet_first_reply: false }], ["texto no lugar de true", { greet_first_reply: "true" }], ["sem personality", null], ["indefinida", undefined]] as const) {
  t(`${nome}: a conta de antes`, turnosAntesDaResposta([lead], p) === 1 && turnosAntesDaResposta([lead, nossa, lead], p) === 3);
}

console.log("\n2) O Salvar do painel");
for (const valor of [true, false]) {
  const payload = buildConfigPayload(makeSeed({ personality: { ...DEFAULT_PERSONALITY, name: "Laura", greet_first_reply: valor } }), new Set()) as { personality?: Record<string, unknown> };
  const lido = updateAgentConfigSchema.safeParse(payload);
  t(`greet_first_reply = ${valor} sobrevive`, payload.personality?.greet_first_reply === valor && lido.success && (lido.data as { personality?: { greet_first_reply?: boolean } }).personality?.greet_first_reply === valor, lido.success ? payload.personality : lido.error?.issues);
}
const semCampo = buildConfigPayload(makeSeed({ personality: { ...DEFAULT_PERSONALITY, greet_first_reply: undefined } }), new Set()) as { personality?: Record<string, unknown> };
t("agente antigo, sem o campo: o Salvar não liga sozinho", !("greet_first_reply" in (semCampo.personality ?? {})), semCampo.personality);

console.log(`\n${ok} ok · ${fail} falhas`);
process.exit(fail > 0 ? 1 : 0);
