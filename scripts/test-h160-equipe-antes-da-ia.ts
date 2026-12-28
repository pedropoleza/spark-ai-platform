/**
 * H160 (Márcia, 28/12/2026): a mensagem que a equipe manda pelo celular conta mesmo antes de a IA falar.
 * Rodar: npx tsx scripts/test-h160-equipe-antes-da-ia.ts
 */
import { readFileSync } from "node:fs";
import { deveCalarConfirmacaoDaBoasVindas, lerWelcomeFlow, loteSoConfirma } from "@/lib/queue/boas-vindas";
import { classifyLastOutbound, equipeAntesDaIa, JANELA_DIALOGO_MS, saidaQueDecide, type MensagemDoHistoricoGhl } from "@/lib/queue/human-takeover";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ""); }
};
let n = 0;
type M = MensagemDoHistoricoGhl;
const msg = (direction: "inbound" | "outbound", dateAdded: string, source: string, body: string, o: Partial<M> = {}): M => ({ id: `m${++n}`, direction, dateAdded, source, body, messageType: "TYPE_CUSTOM_SMS", ...o });
const NADA = { textos: [], ids: [] };
const desde = (sequencia: string) => Date.parse(sequencia) - JANELA_DIALOGO_MS;

console.log("\n1) Configuração (agent_configs.welcome_flow.team_before_ai)");
ok("sem config, null e lista: desligado", [{}, { welcome_flow: null }, { welcome_flow: [] }].every((c) => lerWelcomeFlow(c).equipeAntesDaIa === false));
ok("só com true literal", !lerWelcomeFlow({ welcome_flow: { team_before_ai: "true" } }).equipeAntesDaIa && lerWelcomeFlow({ welcome_flow: { team_before_ai: true } }).equipeAntesDaIa);
{
  const m = lerWelcomeFlow({ welcome_flow: { hold_tag: "boas-vindas em andamento", silence_ack_after_welcome: true, reply_is_not_entry: true } });
  ok("ligar as outras chaves não liga esta", !m.equipeAntesDaIa && m.respostaNaoEEntrada && m.silenceAck);
}

console.log("\n2) As conversas de 28/12, como estão no CRM");
// Final 0142: boas-vindas em 23/12, a equipe escreveu 8:34, ela disse "Ok", o lembrete saiu às 11:36.
const ROTEIRO = [
  msg("inbound", "2026-12-23T09:24:30Z", "api", "📢 Veio de anúncio (instagram)"),
  msg("outbound", "2026-12-23T09:24:37Z", "workflow", "Oie, tudo bem?"),
  msg("outbound", "2026-12-23T09:25:10Z", "workflow", ""),
  msg("outbound", "2026-12-23T09:26:20Z", "workflow", "Vamos deixar uma cotação pronta, e te chamamos aqui pra apresentar as opções, ok? 🤗"),
];
const DA_EQUIPE = msg("outbound", "2026-12-28T13:34:18Z", "api", "Oie, Elsa! Aqui é da equipe da Márcia e da Roberta. Já voltamos do recesso 😊 Conseguiu ouvir o áudio?");
const ELSA = [...ROTEIRO, DA_EQUIPE, msg("inbound", "2026-12-28T13:35:20Z", "api", "Ok")];
const SEQ = "2026-12-28T13:36:25.481Z";
ok("a regra antiga não via a equipe (o defeito)", !classifyLastOutbound({ lastOutbound: saidaQueDecide(ELSA)!, aiTexts: [], sentIds: [] }).isHuman);
ok("agora vê, e diz qual foi a mensagem", equipeAntesDaIa(ELSA, NADA, desde(SEQ))?.id === DA_EQUIPE.id);
ok("a ordem em que o CRM devolve não importa", equipeAntesDaIa([...ELSA].reverse(), NADA, desde(SEQ))?.id === DA_EQUIPE.id);
ok("áudio da equipe também conta", !!equipeAntesDaIa([...ROTEIRO, msg("outbound", "2026-12-28T13:34:18Z", "api", "")], NADA, desde(SEQ)));
ok("a equipe escreveu DEPOIS de a sequência abrir", !!equipeAntesDaIa([...ROTEIRO, msg("outbound", "2026-12-28T15:00:00Z", "api", "Oi Elsa, conseguiu ouvir?")], NADA, desde(SEQ)));

console.log("\n3) O que continua saindo");
ok("lead novo só com a boas-vindas do workflow", equipeAntesDaIa(ROTEIRO, NADA, desde("2026-12-23T09:25:30Z")) === null);
ok("o aviso de recesso (workflow) não é a equipe", equipeAntesDaIa([...ROTEIRO, msg("outbound", "2026-12-23T10:26:00Z", "workflow", "Estamos em recesso de Natal")], NADA, desde("2026-12-23T09:25:30Z")) === null);
ok("a equipe de mais de 24 h antes da chegada não conta", equipeAntesDaIa([msg("outbound", "2026-12-20T12:00:00Z", "api", "Oi, tudo certo com a sua apólice?"), ...ROTEIRO], NADA, desde("2026-12-23T09:25:30Z")) === null);
ok("auto-resposta em segundos não é a equipe", equipeAntesDaIa([msg("inbound", "2026-12-28T13:00:00Z", "api", "Oi"), msg("outbound", "2026-12-28T13:00:04Z", "api", "Obrigado pela mensagem, já respondemos")], NADA, desde(SEQ)) === null);
ok("mensagem sem data legível não conta", equipeAntesDaIa([msg("outbound", "", "api", "Oi Elsa")], NADA, desde(SEQ)) === null);
ok("oportunidade criada não é mensagem", equipeAntesDaIa([msg("outbound", "2026-12-28T13:34:18Z", "app", "Opportunity created", { messageType: "TYPE_ACTIVITY_OPPORTUNITY" })], NADA, desde(SEQ)) === null);
ok("depois que a IA falou, quem decide é o F52", equipeAntesDaIa(ELSA, { textos: ["Oie! Me manda seus dados"], ids: [] }, desde(SEQ)) === null);
ok("envio nosso pelo id não é a equipe", equipeAntesDaIa([...ROTEIRO, DA_EQUIPE], { textos: [], ids: [String(DA_EQUIPE.id)] }, desde(SEQ)) === null);

console.log("\n4) No turno do lead: \"Ok\" cala, dado e pergunta não");
const nunca = () => false;
const lote = (...corpos: string[]) => corpos.map((message_body) => ({ message_body }));
ok('"Ok" e "👍" são só confirmação', loteSoConfirma(lote("Ok"), nunca) && loteSoConfirma(lote("Ok", "👍"), nunca));
ok("os cinco dados do final 6883 não são", !loteSoConfirma(lote("Oi  Marcia  BoM dia. \nJosé Flávio\nApril 03 1982\n New Jersey  \nNo fumo"), nunca));
ok('"Ok" seguido de um dado também não', !loteSoConfirma(lote("Ok", "Florida"), nunca));
ok("pergunta, áudio e foto não são", !loteSoConfirma(lote("Quanto custa?"), nunca) && !loteSoConfirma([{ message_body: "", audio_url: "https://x/a.ogg" } as never], nunca) && !loteSoConfirma([{ message_body: "ok", media_attachments: [{}] } as never], nunca));
ok("lote vazio ou só de gatilho nosso não é", !loteSoConfirma([], nunca) && !loteSoConfirma(lote("[gatilho]"), (c) => c === "[gatilho]"));
{
  const base = { silenceAck: true, entryByAutomation: true, syntheticTrigger: false, manuallyResumed: false, entrySuppressedAt: "2026-12-28T13:30:00Z", iaJaFalou: false, jaCalouAntes: false, ehCorpoSintetico: nunca, agora: new Date("2026-12-28T13:32:00Z") };
  ok("H135 igual depois de dividir a função", deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "Ok", received_at: "2026-12-28T13:31:00Z" }] }) && !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [{ message_body: "Florida", received_at: "2026-12-28T13:31:00Z" }] }) && !deveCalarConfirmacaoDaBoasVindas({ ...base, mensagens: [] }));
}

console.log("\n5) As duas pontas estão ligadas");
const runner = readFileSync("src/lib/queue/follow-up-scheduler.ts", "utf8"), proc = readFileSync("src/lib/queue/queue-processor.ts", "utf8");
ok("o lembrete consulta a chave e encerra a sequência", /equipeAntesDaIa\) \{[\s\S]{0,400}motivoDoPulo = "team_before_ai"/.test(runner) && runner.indexOf('"team_before_ai"') < runner.indexOf("if (motivoDoPulo) {"));
ok("o turno exige a chave, a confirmação e uma vez só", /welcomeFlow\.equipeAntesDaIa &&\s+!group\.syntheticTrigger &&\s+loteSoConfirma\(/.test(proc) && /!religadaDepois && !jaCalouErr && !jaCalou\)/.test(proc));

console.log(`\n${pass} ok, ${fail} falha(s)`);
if (fail > 0) process.exit(1);
