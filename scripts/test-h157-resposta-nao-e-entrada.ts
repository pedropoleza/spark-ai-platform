/**
 * H157 (Márcia, 28/12/2026): quem chegou com a IA desligada e responde depois não é chegada nova.
 * Rodar: npx tsx scripts/test-h157-resposta-nao-e-entrada.ts
 */
import { lerWelcomeFlow } from "@/lib/queue/boas-vindas";
import { ultimaFalaNaConversa } from "@/lib/queue/conversa-anterior";
import { JANELA_DA_CONVERSA_MS, ultimaFalaAntesDoLote, type MensagemDaConversa } from "@/lib/queue/entry-by-automation";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ""); }
};

let n = 0;
const msg = (direction: "inbound" | "outbound", dateAdded: string, o: Partial<MensagemDaConversa> = {}): MensagemDaConversa => ({ id: `m${++n}`, direction, dateAdded, messageType: "TYPE_CUSTOM_SMS", ...o });
const menos = (iso: string, ms: number) => new Date(Date.parse(iso) - ms).toISOString();
const MIN = 60_000;

console.log("\n1) Configuração (agent_configs.welcome_flow.reply_is_not_entry)");
ok("sem config, null e lista: desligado", [{}, { welcome_flow: null }, { welcome_flow: [] }].every((c) => lerWelcomeFlow(c).respostaNaoEEntrada === false));
ok("só com true literal", !lerWelcomeFlow({ welcome_flow: { reply_is_not_entry: "true" } }).respostaNaoEEntrada && lerWelcomeFlow({ welcome_flow: { reply_is_not_entry: true } }).respostaNaoEEntrada);
{
  const m = lerWelcomeFlow({ welcome_flow: { hold_tag: "boas-vindas em andamento", hold_max_seconds: 240, silence_ack_after_welcome: true, reply_is_not_entry: true } });
  ok("convive com a espera e o silêncio da confirmação (H135)", m.holdTag === "boas-vindas em andamento" && m.holdMaxMs === 240_000 && m.silenceAck && m.respostaNaoEEntrada, m);
}

console.log("\n2) As conversas do recesso, como estão no CRM");
// Final 6883: chegou em 23/12 à noite com a IA desligada, foi saudado, respondeu; em 28/12 mandou os dados.
const FLAVIN: MensagemDaConversa[] = [
  msg("inbound", "2026-12-24T01:07:30.499Z"),
  msg("outbound", "2026-12-24T01:07:35.196Z", { messageType: "TYPE_ACTIVITY_OPPORTUNITY" }),
  msg("outbound", "2026-12-24T01:07:36.926Z"),
  msg("inbound", "2026-12-24T01:08:33.147Z"),
  msg("inbound", "2026-12-24T01:08:42.077Z"),
  msg("outbound", "2026-12-24T01:08:58.718Z"),
  msg("inbound", "2026-12-24T01:10:46.728Z"),
  msg("outbound", "2026-12-28T13:31:36.757Z"),
  msg("inbound", "2026-12-28T13:33:47.284Z", { id: "Zy8JXaI7" }),
];
const LOTE_FLAVIN = { ids: ["Zy8JXaI7"], desde: "2026-12-28 13:33:48.728+00" };
ok("os dados mandados na volta são resposta", ultimaFalaAntesDoLote(FLAVIN, LOTE_FLAVIN) === "2026-12-24T01:10:46.728Z", ultimaFalaAntesDoLote(FLAVIN, LOTE_FLAVIN));
ok("e a ordem em que o CRM devolve não importa", ultimaFalaAntesDoLote([...FLAVIN].reverse(), LOTE_FLAVIN) === "2026-12-24T01:10:46.728Z");
const ELSA = [msg("inbound", "2026-12-23T09:24:30.478Z"), msg("outbound", "2026-12-23T09:24:37.204Z"), msg("outbound", "2026-12-28T13:34:18.806Z"), msg("inbound", "2026-12-28T13:35:20.860Z", { id: "elsa" })];
ok('um "Ok" de quem só tinha clicado no anúncio também é resposta', ultimaFalaAntesDoLote(ELSA, { ids: ["elsa"], desde: "2026-12-28T13:35:22Z" }) === "2026-12-23T09:24:30.478Z");

console.log("\n3) O que continua sendo chegada");
const T = "2026-12-27T17:18:58.000Z";
const chegou = (ms: MensagemDaConversa[], desde = T, ids: (string | null)[] = ["a"]) => ultimaFalaAntesDoLote(ms, { ids, desde }) === null;
ok("o clique no anúncio, sozinho na conversa", chegou([msg("inbound", T, { id: "a" })]));
ok("a saudação saiu antes de a IA ler o lote", chegou([msg("inbound", T, { id: "a" }), msg("outbound", "2026-12-27T17:19:04Z")]));
ok("a automação do formulário escreveu primeiro: o lead ainda não tinha dito nada", chegou([msg("outbound", menos(T, 10 * MIN)), msg("inbound", T, { id: "a" })]));
ok('o clique e o "oi" de 1 min depois são a mesma chegada, mesmo que o aviso do clique tenha se perdido', chegou([msg("inbound", menos(T, MIN)), msg("inbound", T, { id: "a" })]));
ok("o aviso chegou 20 min atrasado: a hora que vale é a da mensagem", chegou([msg("inbound", menos(T, 20 * MIN), { id: "a" })]));
ok("lote com o clique e a resposta, os dois com aviso atrasado", chegou([msg("inbound", menos(T, 25 * MIN), { id: "a" }), msg("inbound", menos(T, 20 * MIN), { id: "b" })], T, ["b", "a"]));
ok("voltou por outro anúncio 73 dias depois (final 4769)", chegou([msg("inbound", "2026-08-25T01:49:00Z"), msg("inbound", "2026-11-06T21:40:15Z", { id: "a" })], "2026-11-06T21:40:16Z"));
ok("ligação e atividade do CRM não são fala do lead", chegou([msg("inbound", menos(T, 60 * MIN), { messageType: "TYPE_CALL" }), msg("inbound", menos(T, 50 * MIN), { messageType: "TYPE_ACTIVITY_CONTACT" }), msg("inbound", T, { id: "a" })]));
ok("conversa vazia, data ilegível e lote sem hora", chegou([]) && chegou([msg("inbound", "lixo")]) && ultimaFalaAntesDoLote(FLAVIN, { ids: ["Zy8JXaI7"], desde: null }) === null);

console.log("\n4) Os limites");
ok("4 min antes já é outra fala dele", !chegou([msg("inbound", menos(T, 4 * MIN)), msg("inbound", T, { id: "a" })]));
ok("29 dias antes ainda é a mesma conversa; 31, não", !chegou([msg("inbound", menos(T, JANELA_DA_CONVERSA_MS - 86_400_000))]) && chegou([msg("inbound", menos(T, JANELA_DA_CONVERSA_MS + 86_400_000))]));
ok("clicou de novo no anúncio 4 horas depois: a automação não saúda duas vezes, quem responde é a IA (final 8225)", !chegou([msg("inbound", menos(T, 4 * 60 * MIN)), msg("outbound", menos(T, 4 * 60 * MIN - 1000)), msg("inbound", T, { id: "a" })]));
ok("sem o id no lote, vale a hora do aviso", ultimaFalaAntesDoLote(FLAVIN, { ids: [null], desde: LOTE_FLAVIN.desde }) === "2026-12-24T01:10:46.728Z");

async function main() {
  console.log("\n5) A leitura no CRM");
  const chamadas: string[] = [];
  const crm = (o: { conversas?: { id: string }[]; mensagens?: MensagemDaConversa[]; erro?: boolean }) => ({
    get: async <R>(rota: string, params?: Record<string, string>): Promise<R> => {
      chamadas.push(`${rota}?${new URLSearchParams(params)}`);
      if (o.erro) throw new Error("GHL 503");
      return (rota.endsWith("/search") ? { conversations: o.conversas ?? [] } : { messages: { messages: o.mensagens ?? [] } }) as R;
    },
  });
  const pedido = { locationId: "loc", contactId: "c1", conversationId: "conv1", lote: [{ ghl_message_id: "Zy8JXaI7", received_at: LOTE_FLAVIN.desde }] };
  ok("com a conversa conhecida, uma leitura só", (await ultimaFalaNaConversa(crm({ mensagens: FLAVIN }), pedido)) === "2026-12-24T01:10:46.728Z" && chamadas.join() === "/conversations/conv1/messages?limit=100", chamadas);
  chamadas.length = 0;
  ok("sem ela, procura pelo contato", (await ultimaFalaNaConversa(crm({ conversas: [{ id: "conv9" }], mensagens: FLAVIN }), { ...pedido, conversationId: "" })) === "2026-12-24T01:10:46.728Z" && chamadas.length === 2 && chamadas[0].includes("contactId=c1") && chamadas[1].startsWith("/conversations/conv9/"), chamadas);
  ok("contato sem conversa: vale a fila", (await ultimaFalaNaConversa(crm({}), { ...pedido, conversationId: null })) === null);
  const warn = console.warn; let avisos = 0; console.warn = () => { avisos++; };
  const caiu = await ultimaFalaNaConversa(crm({ erro: true }), pedido);
  console.warn = warn;
  ok("CRM fora do ar: vale a fila, sem derrubar o turno, e fica no log", caiu === null && avisos === 1);
  const lote = [{ ghl_message_id: "b", received_at: "2026-12-27T17:20:30Z" }, { ghl_message_id: "a", received_at: "2026-12-27T17:19:00Z" }];
  ok("lote com duas mensagens: conta da mais antiga", (await ultimaFalaNaConversa(crm({ mensagens: [msg("inbound", "2026-12-27T17:18:58Z", { id: "a" }), msg("inbound", "2026-12-27T17:20:28Z", { id: "b" })] }), { ...pedido, lote })) === null);

  console.log(`\n${pass} ok, ${fail} falha(s)`);
  if (fail > 0) process.exit(1);
}
void main();
