/**
 * H135: a IA espera o roteiro de boas-vindas e não responde o "ok" do meio dele (Márcia, 08/12/2026).
 * Rodar: npx tsx scripts/test-h135-boas-vindas.ts
 */
import {
  ACK_JANELA_MS,
  HOLD_MAX_MS_PADRAO,
  decidirEspera,
  deveCalarConfirmacaoDaBoasVindas,
  ehSoConfirmacao,
  entradaTemRespostaDoLead,
  lerWelcomeFlow,
  type ConfirmacaoInput,
  type EsperaInput,
} from "@/lib/queue/boas-vindas";
import { isReactiveTriggerBody } from "@/lib/account-assistant/proactive/reactive-trigger";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean) => { if (cond) { pass++; console.log(`  ✅ ${nome}`); } else { fail++; console.log(`  ❌ ${nome}`); } };

console.log("\n1) Config (agent_configs.welcome_flow)");
{
  const vazio = lerWelcomeFlow({});
  ok("sem config: tudo desligado", vazio.holdTag === null && vazio.silenceAck === false && vazio.holdMaxMs === HOLD_MAX_MS_PADRAO);
  ok("null e lixo: desligado", lerWelcomeFlow({ welcome_flow: null }).holdTag === null && lerWelcomeFlow({ welcome_flow: "x" }).holdTag === null && lerWelcomeFlow({ welcome_flow: [1] }).holdTag === null);
  const m = lerWelcomeFlow({ welcome_flow: { hold_tag: "  Boas-Vindas em Andamento ", hold_max_seconds: 180, silence_ack_after_welcome: true } });
  ok("etiqueta normalizada (caixa e espaço)", m.holdTag === "boas-vindas em andamento");
  ok("teto em ms", m.holdMaxMs === 180_000);
  ok("silêncio da confirmação ligado", m.silenceAck === true);
  ok("teto absurdo é limitado a 10 min", lerWelcomeFlow({ welcome_flow: { hold_tag: "x", hold_max_seconds: 99999 } }).holdMaxMs === 600_000);
  ok("teto inválido cai no padrão", lerWelcomeFlow({ welcome_flow: { hold_tag: "x", hold_max_seconds: -5 } }).holdMaxMs === HOLD_MAX_MS_PADRAO);
  ok("silence_ack só com true literal", lerWelcomeFlow({ welcome_flow: { silence_ack_after_welcome: "true" } }).silenceAck === false);
}

console.log("\n2) Espera enquanto o roteiro sai (caso f3B3ey, 05/12)");
{
  const agora = new Date("2026-12-05T21:08:58Z");
  const base: EsperaInput = {
    holdTag: "boas-vindas em andamento",
    holdMaxMs: 240_000,
    etiquetasDoContato: ["anuncio", "ai qualification active", "boas-vindas em andamento"],
    maisAntigaRecebidaEm: "2026-12-05T21:08:17Z", // o "Ok" do lead
    entradaEm: "2026-12-05T21:08:11Z",
    agora,
    syntheticTrigger: false,
    manuallyResumed: false,
  };
  const d = decidirEspera(base);
  ok("lead disse 'Ok' no meio do roteiro → segura", d.segurar === true);
  ok("roteiro acabou (etiqueta saiu) → atende", (() => { const r = decidirEspera({ ...base, etiquetasDoContato: ["anuncio", "ai qualification active"] }); return !r.segurar && r.motivo === "sem_etiqueta"; })());
  ok("etiqueta com outra caixa ainda segura", decidirEspera({ ...base, etiquetasDoContato: ["Boas-Vindas em Andamento"] }).segurar === true);
  ok("etiqueta parecida não segura", decidirEspera({ ...base, etiquetasDoContato: ["boas-vindas"] }).segurar === false);
  ok("workflow quebrou e a etiqueta ficou: passa do teto → atende", (() => { const r = decidirEspera({ ...base, agora: new Date("2026-12-05T21:12:18Z") }); return !r.segurar && r.motivo === "teto"; })());
  ok("não leu as etiquetas → atende (fail-open)", (() => { const r = decidirEspera({ ...base, etiquetasDoContato: null }); return !r.segurar && r.motivo === "etiquetas_ilegiveis"; })());
  ok("sem config → nunca segura", decidirEspera({ ...base, holdTag: null }).segurar === false);
  ok("turno proativo nosso não segura", decidirEspera({ ...base, syntheticTrigger: true }).segurar === false);
  ok("'Ativar IA' manual não segura", decidirEspera({ ...base, manuallyResumed: true }).segurar === false);
  ok("sem received_at → conta como 0 e segura (o teto vem da próxima leitura)", decidirEspera({ ...base, maisAntigaRecebidaEm: null }).segurar === true);
  ok("entrada há 2 min e roteiro saindo → segura", decidirEspera({ ...base, entradaEm: "2026-12-05T21:08:11Z" }).segurar === true);
  ok("etiqueta esquecida (entrada há 3 dias) → atende sem esperar", (() => { const r = decidirEspera({ ...base, entradaEm: "2026-12-02T21:08:11Z" }); return !r.segurar && r.motivo === "etiqueta_velha"; })());
  ok("entrada exatamente no limite de 15 min → ainda segura", decidirEspera({ ...base, entradaEm: new Date(agora.getTime() - 15 * 60_000).toISOString() }).segurar === true);
  ok("sem entrada registrada → não espera (etiqueta esquecida não atrasa)", (() => { const r = decidirEspera({ ...base, entradaEm: null }); return !r.segurar && r.motivo === "sem_entrada"; })());
  ok("entrada com data inválida → não espera", decidirEspera({ ...base, entradaEm: "lixo" }).segurar === false);
}

console.log("\n3) O que é só confirmação");
const confirma = [
  "Ok", "ok", "Okay! \nThx!", "Tá bom", "ta bom 🙏", "Sim", "sim!", "👍", "🙏🏻🙏🏻", "Obrigada", "Beleza",
  "Tudo bem e vc?", "Tudo sim, e você?", "Oi", "Oie, tudo bem?", "Bom dia", "Combinado 🤗", "Entendi",
  "Vou ouvir o áudio", "Já te mando os dados", "ok, obrigado", "Perfeito!", "Claro", "Pode ser",
  "e vc?", "Tudo ótimo, e você?", "Oi, tudo bem?", "👍🏻", "🙏🏽🙏🏽", "❤️", "🤗😊",
];
for (const t of confirma) ok(`"${t.replace(/\n/g, " ")}" é confirmação`, ehSoConfirmacao(t));
const naoConfirma = [
  "Não", "nao quero", "Quanto custa?", "Como funciona?", "Rita de Cássia Thomáz Fitch \nData do Nascimento. \nMarch 11, 1955",
  "Residência : \nLowell Ma", "Não fumante", "Sim, sou fumante", "Florida", "05/03/1980", "Sou casada", "Quero saber mais",
  "Moro em Massachusetts", "ok mas qual o valor?", "", "   ",
  "ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok ok",
  "Me liga amanhã", "Pode me ligar?", "No",
  // revisão independente (08/12): pergunta com palavra da lista não é confirmação
  "E o áudio?", "Mando os dados aqui?", "Envio aqui?", "Dados?", "Oi?", "Pode ser?", "🤔", "ok 🤔", "❓", "😕",
];
for (const t of naoConfirma) ok(`"${t.replace(/\n/g, " ").slice(0, 40)}" NÃO é confirmação`, !ehSoConfirmacao(t));

console.log("\n4) Silêncio do 1º turno depois do roteiro");
{
  const entrada = "2026-12-05T21:08:11Z";
  const base: ConfirmacaoInput = {
    silenceAck: true,
    entryByAutomation: true,
    syntheticTrigger: false,
    manuallyResumed: false,
    entrySuppressedAt: entrada,
    iaJaFalou: false,
    jaCalouAntes: false,
    mensagens: [{ message_body: "Ok", received_at: "2026-12-05T21:08:17Z" }],
    ehCorpoSintetico: isReactiveTriggerBody,
    agora: new Date("2026-12-05T21:10:30Z"),
  };
  ok("caso f3B3ey: 'Ok' depois da entrada → a IA cala", deveCalarConfirmacaoDaBoasVindas(base));
  ok("caso TZ0D8: 'Okay! Thx!' → cala", deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "Okay! \nThx!", received_at: "2026-12-05T21:08:35Z" }] }));
  ok("lead mandou os dados → a IA atende (vai pro agendamento)", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [
    { message_body: "Rita de Cássia Thomáz Fitch \nData do Nascimento. \nMarch 11, 1955", received_at: "2026-12-05T21:12:41Z" },
    { message_body: "Residência : \nLowell Ma", received_at: "2026-12-05T21:13:16Z" },
    { message_body: "Não fumante", received_at: "2026-12-05T21:13:29Z" },
  ] }));
  ok("'ok' junto com dado no mesmo lote → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [
    { message_body: "Ok", received_at: "2026-12-05T21:08:17Z" },
    { message_body: "Ana Souza, maio 3 1980, Florida, não fumo", received_at: "2026-12-05T21:09:40Z" },
  ] }));
  ok("pergunta → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "Quanto custa?", received_at: "2026-12-05T21:09:00Z" }] }));
  ok("áudio do lead → atende (pode ter os dados)", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "🎤 Mensagem de voz (0:17)", audio_url: "https://x/a.ogg", received_at: "2026-12-05T21:09:00Z" }] }));
  ok("foto do lead → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "ok", media_attachments: [{ url: "x" }], received_at: "2026-12-05T21:09:00Z" }] }));
  ok("a IA já falou com o lead → atende (não é mais a entrada)", !deveCalarConfirmacaoDaBoasVindas({ ...base, iaJaFalou: true }));
  ok("sem entrada pela automação registrada → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, entrySuppressedAt: null }));
  ok("'oi' 2 dias depois (lead voltando) → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "Oi", received_at: "2026-12-07T15:00:00Z" }], agora: new Date("2026-12-07T15:01:00Z") }));
  ok(`'ok' no limite da janela (${ACK_JANELA_MS / 60000} min) → cala`, deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "ok", received_at: new Date(Date.parse(entrada) + ACK_JANELA_MS).toISOString() }] }));
  ok("'ok' 1 s depois da janela → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "ok", received_at: new Date(Date.parse(entrada) + ACK_JANELA_MS + 1000).toISOString() }] }));
  ok("opt-in desligado → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, silenceAck: false }));
  ok("agente sem entrada pela automação → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, entryByAutomation: false }));
  ok("'Ativar IA' manual → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, manuallyResumed: true }));
  ok("turno proativo → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, syntheticTrigger: true }));
  ok("lote só com o gatilho sintético → não cala (não há fala do lead)", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "__reactive_trigger__:tag_added:anuncio", received_at: "2026-12-05T21:08:17Z" }] }));
  ok("gatilho + 'ok' no mesmo lote → cala", deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [
    { message_body: "__reactive_trigger__:tag_added:ai qualification active", received_at: "2026-12-05T21:08:15Z" },
    { message_body: "ok", received_at: "2026-12-05T21:08:17Z" },
  ] }));
  ok("entrada com data inválida → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, entrySuppressedAt: "lixo" }));
  ok("já calou um 'ok' deste lead → o 2º é atendido (uma vez só)", !deveCalarConfirmacaoDaBoasVindas({ ...base, jaCalouAntes: true }));
  ok("'E o áudio?' → atende", !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "E o áudio?", received_at: "2026-12-05T21:09:00Z" }] }));
}

console.log("\n5) Lote da entrada com resposta do lead além do anúncio");
{
  const anuncio = { message_body: "📢 Veio de anúncio (instagram): \"Márcia Oliveira\"\nhttps://www.instagram.com/p/Da5ygCPMXFx/\n\nQuero entender como funciona o seguro com benefício em vida.", received_at: "2026-12-05T21:07:17Z" };
  const gatilho = { message_body: "__reactive_trigger__:tag_added:anuncio", received_at: "2026-12-05T21:07:18Z" };
  ok("só o anúncio → a automação abre, a IA cala (H90 de sempre)", !entradaTemRespostaDoLead([anuncio, gatilho], isReactiveTriggerBody));
  ok("anúncio + 'tudo bem e vc?' + 'ok' → cala tudo", !entradaTemRespostaDoLead([anuncio, gatilho, { message_body: "Tudo bem e vc?", received_at: "2026-12-05T21:07:30Z" }, { message_body: "ok", received_at: "2026-12-05T21:08:00Z" }], isReactiveTriggerBody));
  ok("anúncio + dados no mesmo lote → a IA responde (não engole os dados)", entradaTemRespostaDoLead([anuncio, { message_body: "ok", received_at: "2026-12-05T21:07:40Z" }, { message_body: "Maria Silva, 05/03/1980, Florida, não fumo", received_at: "2026-12-05T21:08:30Z" }], isReactiveTriggerBody));
  ok("anúncio + pergunta → responde", entradaTemRespostaDoLead([anuncio, { message_body: "Quanto custa?", received_at: "2026-12-05T21:07:40Z" }], isReactiveTriggerBody));
  ok("anúncio + áudio → responde", entradaTemRespostaDoLead([anuncio, { message_body: "🎤 Mensagem de voz (0:12)", audio_url: "https://x/a.ogg", received_at: "2026-12-05T21:07:40Z" }], isReactiveTriggerBody));
  ok("ordem da fila não importa (o mais antigo é o anúncio)", entradaTemRespostaDoLead([{ message_body: "Quanto custa?", received_at: "2026-12-05T21:07:40Z" }, anuncio], isReactiveTriggerBody));
  ok("lote vazio → nada", !entradaTemRespostaDoLead([], isReactiveTriggerBody));
}

console.log(`\n${pass} passaram, ${fail} falharam`);
process.exit(fail === 0 ? 0 : 1);
