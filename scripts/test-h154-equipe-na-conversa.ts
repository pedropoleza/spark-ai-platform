/**
 * H154 (2026-12-27): a IA não entra na conversa que a equipe já está levando, e a pausa pode passar
 * sozinha (`handoff_policy.resume_after_human_silence`).
 *
 *   npx tsx scripts/test-h154-equipe-na-conversa.ts
 *
 * As 7 conversas de `fixtures/h154-conversas-da-equipe.json` são reais: horário, origem e tipo de
 * cada mensagem vieram do Spark Leads, na ordem em que o CRM devolve (mais nova primeiro), até o
 * segundo em que a IA entrou. O texto foi trocado por um código (igual quando a mensagem repete).
 * Sem rede, sem banco.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decidirPausaPeloHistorico,
  dialogoDaEquipe,
  precisaDeMaisHistorico,
  DIALOGO_NO_TURNO_DO_LEAD,
  PAGINA_DO_CRM,
  type MensagemDoHistoricoGhl,
} from "../src/lib/queue/human-takeover";
import { computeContactDrivingState } from "../src/lib/agents/contact-controls";
import { evaluateShouldRespond } from "../src/lib/queue/should-respond";
import { DEFAULT_HANDOFF_POLICY, esperaDepoisDaEquipeMin, type HandoffPolicy, type LeadContext } from "../src/types/agent";
import { updateAgentConfigSchema } from "../src/lib/utils/validation";
import { buildConfigPayload, makeSeed } from "../src/app/hub/agents/[agentId]/config-payload";

let passou = 0;
let falhou = 0;
function ok(nome: string, cond: boolean, veio?: unknown) {
  if (cond) {
    passou++;
    console.log(`  ✓ ${nome}`);
  } else {
    falhou++;
    console.log(`  ✗ ${nome}${veio === undefined ? "" : ` (veio ${JSON.stringify(veio)})`}`);
  }
}

type M = MensagemDoHistoricoGhl & { id: string; dateAdded: string };
type Crua = [string, 0 | 1, string, 0 | 1, string, string];
const cru = JSON.parse(readFileSync(join(__dirname, "fixtures/h154-conversas-da-equipe.json"), "utf8")) as Record<
  string,
  { agora: string; msgs: Crua[] }
>;
const conversa = (nome: string): { agora: number; msgs: M[] } => ({
  agora: Date.parse(cru[nome].agora),
  msgs: cru[nome].msgs.map(([em, entrada, source, user, tipo, body], i) => ({
    id: `${nome}-${i}`,
    dateAdded: `20${em}Z`,
    direction: entrada ? "inbound" : "outbound",
    source,
    userId: user ? "u-equipe" : "",
    messageType: `TYPE_${tipo}`,
    body,
  })),
});
const decide = (
  mensagens: M[],
  agoraMs: number,
  o: Partial<Parameters<typeof decidirPausaPeloHistorico>[0]> = {},
) =>
  decidirPausaPeloHistorico({
    mensagens, enviosDaIa: [], autoPause: true, estrito: false, retomadaManualEmMs: 0, agoraMs, turnoDoLead: true, ...o,
  });
const PAUSA = "auto_pause:human_message:history";
const min = (n: number) => n * 60_000;

// ---------------------------------------------------------------------------
console.log("\nAs 7 entradas da IA por cima da equipe (03/12 a 26/12)");
for (const nome of Object.keys(cru)) {
  const { agora, msgs } = conversa(nome);
  const pagina = msgs.slice(0, PAGINA_DO_CRM);
  ok(`${nome}: a regra antiga deixava a IA entrar`, decide(pagina, agora, { turnoDoLead: false }).motivo === null);
  const buscaMais = precisaDeMaisHistorico({ mensagens: pagina, enviosDaIa: [], agoraMs: agora });
  ok(`${nome}: agora a IA não entra${buscaMais ? " (com a busca maior)" : ""}`, decide(buscaMais ? msgs : pagina, agora).motivo === PAUSA);
}
{
  const { agora, msgs } = conversa("Josy");
  const pagina = msgs.slice(0, PAGINA_DO_CRM);
  ok("Josy: a página de 20 não mostra a conversa, por isso busca mais", precisaDeMaisHistorico({ mensagens: pagina, enviosDaIa: [], agoraMs: agora }));
  ok("Josy: se a busca maior falhar, segue como antes (não trava)", decide(pagina, agora).motivo === null);
}

// ---------------------------------------------------------------------------
console.log("\nQuem continua sendo atendido pela IA");
{
  const { agora, msgs } = conversa("Ana");
  const ultimaDaEquipe = Date.parse(msgs.find((m) => m.direction === "outbound")!.dateAdded);
  ok("alguém ligou a IA à mão depois da equipe: ela fala", decide(msgs, agora, { retomadaManualEmMs: ultimaDaEquipe + 1000 }).motivo === null);
  ok("turno proativo (etiqueta ou etapa) segue com a leitura curta", decide(msgs, agora, { turnoDoLead: false }).motivo === null);
  ok("agente sem a pausa ligada não muda", decide(msgs, agora, { autoPause: false }).motivo === null);
  const velho = decide(msgs, ultimaDaEquipe + 73 * 3600_000);
  ok("equipe calada há mais de 72 h: a IA responde e só registra (MC-7)", velho.motivo === null && velho.humanoVelhoEm !== null, velho);
}
{
  const dia = (d: string, h: string) => `2026-12-${d}T${h}Z`;
  const linha = (id: string, em: string, direction: string, source: string, body = `texto ${id} da conversa`, messageType = "TYPE_WHATSAPP"): M => ({ id, dateAdded: em, direction, source, body, userId: "", messageType });
  const agora = Date.parse(dia("20", "15:00:00"));
  const boasVindas = [
    linha("a1", dia("06", "14:00:00"), "inbound", "app"),
    linha("a2", dia("06", "14:00:03"), "outbound", "app"),
    linha("a3", dia("20", "14:59:00"), "inbound", "app"),
    linha("a4", dia("20", "14:59:03"), "outbound", "app"),
    linha("a5", dia("20", "14:59:50"), "inbound", "app"),
  ];
  ok("boas-vindas automática em duas visitas não é conversa da equipe", decide(boasVindas, agora).motivo === null);
  const robo = boasVindas.map((m) => ({ ...m, source: "api" }));
  ok("robô de fora que responde em 3 s também não", decide(robo, agora).motivo === null);
  const umaSo = [
    linha("b1", dia("19", "14:00:00"), "inbound", "api"),
    linha("b2", dia("19", "14:20:00"), "outbound", "api"),
    linha("b3", dia("20", "14:59:50"), "inbound", "api"),
  ];
  ok("a equipe respondeu 1 vez só: a IA entra, como antes", decide(umaSo, agora).motivo === null);
  const fluxo = [
    linha("c1", dia("18", "14:00:00"), "inbound", "app"),
    linha("c2", dia("18", "14:10:00"), "outbound", "workflow", "Sua reunião está confirmada"),
    linha("c3", dia("18", "14:10:04"), "outbound", "app", "Sua reunião está confirmada"),
    linha("c4", dia("19", "14:00:00"), "inbound", "app"),
    linha("c5", dia("19", "14:10:00"), "outbound", "workflow", "Lembrete da sua reunião de amanhã"),
    linha("c6", dia("19", "14:10:04"), "outbound", "app", "Lembrete da sua reunião de amanhã"),
    linha("c7", dia("20", "14:59:50"), "inbound", "app"),
  ];
  ok("confirmação e lembrete automáticos (e a cópia no WhatsApp) não são a equipe", decide(fluxo, agora).motivo === null);
  const campanha = fluxo.map((m) => ({ ...m, dateAdded: m.dateAdded.replace("2026-12", "2026-10") }));
  ok("conversa de mais de 30 dias não conta", !dialogoDaEquipe(campanha.map((m) => ({ ...m, source: "app", body: m.id })), { textos: [], ids: [] }, agora, DIALOGO_NO_TURNO_DO_LEAD));
}

// ---------------------------------------------------------------------------
console.log("\nQuando vale buscar mais histórico");
{
  const agora = Date.parse("2026-12-20T15:00:00Z");
  const em = (h: number) => new Date(agora - h * 3600_000).toISOString();
  const lista = (n: number, passoH: number, feito: (i: number) => Partial<M> = () => ({})): M[] =>
    Array.from({ length: n }, (_, i) => ({ id: `p${i}`, dateAdded: em(i * passoH), direction: "inbound", source: "app", userId: "", messageType: "TYPE_WHATSAPP", body: `m${i}`, ...feito(i) }));
  const pede = (mensagens: M[], enviosDaIa: Array<{ action_payload: unknown }> = []) => precisaDeMaisHistorico({ mensagens, enviosDaIa, agoraMs: agora });
  const saida = (k: number, extra: Partial<M> = {}) => (i: number) => (i === k ? { direction: "outbound", ...extra } : {});
  ok("página incompleta é a conversa inteira", !pede(lista(19, 1, saida(3))));
  ok("a IA já falou com este contato", !pede(lista(20, 1, saida(3)), [{ action_payload: { message: "Oi!" } }]));
  ok("a última saída já tem usuário do CRM (decide sozinha)", !pede(lista(20, 1, saida(3, { userId: "u" }))));
  ok("última mensagem da equipe com mais de 72 h não muda nada", !pede(lista(20, 5, saida(16))));
  ok("equipe escreveu há 3 h e a página está cheia: busca", pede(lista(20, 1, saida(3))));
  ok("nenhuma saída na página, que só cobre 19 h: busca", pede(lista(20, 1)));
  ok("nenhuma saída na página, que cobre 95 h: não busca", !pede(lista(20, 5)));
  ok("a conversa da equipe já aparece na página: não busca", !pede(lista(20, 1, (i) => (i % 2 ? { direction: "outbound" } : {}))));
}

// ---------------------------------------------------------------------------
console.log("\nPausa que passa sozinha (Vergus)");
const politica = (p: Partial<HandoffPolicy>) => ({ handoff_policy: p as HandoffPolicy });
{
  ok("sem a chave: pausa definitiva", esperaDepoisDaEquipeMin(politica({ enabled: true, skip_if_human_replied_within_minutes: 60 })) === null);
  ok("sem política nenhuma: pausa definitiva", esperaDepoisDaEquipeMin({}) === null && esperaDepoisDaEquipeMin({ handoff_policy: null }) === null);
  ok("ligada: vale o tempo da tela", esperaDepoisDaEquipeMin(politica({ enabled: true, resume_after_human_silence: true, skip_if_human_replied_within_minutes: 45 })) === 45);
  ok("ligada sem tempo gravado: 60 min", esperaDepoisDaEquipeMin(politica({ enabled: true, resume_after_human_silence: true })) === 60);
  ok("handoff desligado na tela: volta à pausa definitiva", esperaDepoisDaEquipeMin(politica({ enabled: false, resume_after_human_silence: true })) === null);

  // Vergus, 18/12: a IA conversava e alguém da equipe mandou um áudio pelo celular às 21:16:47.
  const vergus = (id: string, h: string, direction: string, body: string): M => ({ id, dateAdded: `2026-12-18T${h}Z`, direction, source: "api", userId: "", messageType: "TYPE_CUSTOM_SMS", body });
  const enviosDaIa = [
    { action_payload: { message: ["Perfeito, já anotei aqui.", "E você trabalha com o quê hoje?"], message_ids: ["v5", "v6"] }, created_at: "2026-12-18T21:16:40Z" },
    { action_payload: { message: ["Oi! Aqui é a Bia."], message_ids: ["v2"] }, created_at: "2026-12-18T21:15:04Z" },
  ];
  const msgs = [
    vergus("v1", "21:14:34", "inbound", "Quero saber mais"),
    vergus("v2", "21:15:03", "outbound", "Oi! Aqui é a Bia."),
    vergus("v3", "21:16:12", "inbound", "Moro na Flórida"),
    vergus("v5", "21:16:37", "outbound", "Perfeito, já anotei aqui."),
    vergus("v6", "21:16:39", "outbound", "E você trabalha com o quê hoje?"),
    vergus("v7", "21:16:47", "outbound", "🎤 Mensagem de voz (0:21)"),
    vergus("v8", "21:17:22", "inbound", "60 anos eu, ele 60"),
  ];
  const equipe = Date.parse("2026-12-18T21:16:47Z");
  const com = (depois: number, esperaMin: number | null) => decide(msgs, equipe + depois, { enviosDaIa, esperaMin });
  ok("hoje: o áudio da equipe pausa de vez", com(min(1), null).motivo === PAUSA);
  const naEspera = com(min(1), 60);
  ok("com a espera: cala só este turno, sem pausa", naEspera.motivo === null && naEspera.equipeHaMin === 1, naEspera);
  ok("59 min depois ainda espera", com(min(59), 60).equipeHaMin === 59);
  ok("60 min em ponto ainda espera", com(min(60), 60).equipeHaMin === 60);
  const voltou = com(min(61), 60);
  ok("61 min depois a IA volta sozinha", voltou.motivo === null && voltou.equipeHaMin === null, voltou);
  ok("espera 0 = a IA nunca espera", com(min(1), 0).equipeHaMin === null && com(min(1), 0).motivo === null);
  const voltouEFalou = [...msgs, vergus("v9", "22:20:00", "outbound", "E qual seria o melhor horário?"), vergus("v10", "22:21:00", "inbound", "Amanhã")];
  const envios2 = [{ action_payload: { message: ["E qual seria o melhor horário?"], message_ids: ["v9"] }, created_at: "2026-12-18T22:20:02Z" }, ...enviosDaIa];
  const seguiu = decide(voltouEFalou, Date.parse("2026-12-18T22:21:10Z"), { enviosDaIa: envios2, esperaMin: 60 });
  ok("depois que a IA voltou, ela segue a conversa", seguiu.motivo === null && seguiu.equipeHaMin === null, seguiu);
  ok("a pausa com mais de 72 h segue só registrada", com(min(73 * 60), 60).humanoVelhoEm !== null);
  ok("religada à mão depois do áudio: fala já", decide(msgs, equipe + min(1), { enviosDaIa, esperaMin: 60, retomadaManualEmMs: equipe + 1000 }).equipeHaMin === null);
  const marilze = conversa("Marilze");
  ok("a IA nunca falou e a equipe conversa (Marilze): também espera", decide(marilze.msgs, marilze.agora, { esperaMin: 60 }).equipeHaMin !== null);
  ok("modo estrito (Jussara) continua definitivo", decide(msgs, equipe + min(1), { enviosDaIa, esperaMin: 60, estrito: true }).motivo === "auto_pause:human_message:team_contact");

  // O outro silêncio de 60 min (should-respond) avisava o dono a cada turno: "Você respondeu há pouco...".
  const lead = { last_human_outbound_at: "2026-12-18T21:16:47Z", recent_messages: [], opportunities: [], notes: [] } as unknown as LeadContext;
  const outro = (texto: string, resume_after_human_silence?: boolean) =>
    evaluateShouldRespond(lead, texto, { ...DEFAULT_HANDOFF_POLICY, enabled: true, resume_after_human_silence }, "2026-12-18T21:26:47Z");
  const semAviso = outro("60 anos eu, ele 60", true);
  ok("com a espera, o outro silêncio também não avisa ninguém", semAviso.decision === "skip" && semAviso.notify_rep === false, semAviso);
  const comAviso = outro("60 anos eu, ele 60");
  ok("sem a espera, ele avisa como sempre", comAviso.decision === "skip" && comAviso.notify_rep === true, comAviso);
  lead.last_human_outbound_at = null;
  const pediu = outro("quero falar com alguém da equipe", true);
  ok("o lead pediu uma pessoa: o aviso vai, com ou sem a espera", pediu.decision === "skip" && pediu.notify_rep === true, pediu);
}

// ---------------------------------------------------------------------------
console.log("\nSalvar o agente na tela não apaga a chave");
{
  const base = { enabled: true, skip_if_human_replied_within_minutes: 60, skip_if_lead_requested_human: true, notify_rep_via_sparkbot: true, notify_on_opp_stage_closed: true, custom_keywords_handoff: ["humano"] };
  const ida = (hp: Record<string, unknown>) =>
    updateAgentConfigSchema.parse({ handoff_policy: buildConfigPayload(makeSeed({ handoff_policy: hp }), new Set()).handoff_policy }).handoff_policy as Record<string, unknown>;
  ok("ligada continua ligada", ida({ ...base, resume_after_human_silence: true }).resume_after_human_silence === true);
  ok("desligada continua desligada", ida({ ...base, resume_after_human_silence: false }).resume_after_human_silence === false);
  ok("quem não tem a chave não ganha", !("resume_after_human_silence" in ida(base)));
}

// ---------------------------------------------------------------------------
async function botaoDaConversa() {
  console.log("\nO botão da conversa diz o mesmo que a IA faz");
  type Linha = Record<string, unknown>;
  const banco = (config: Linha, estado: Linha | null, envios: Linha[]) =>
    ({
      from(tabela: string) {
        const dado = tabela === "agent_configs" ? config : tabela === "conversation_state" ? estado : null;
        const cadeia: Record<string, unknown> = {
          maybeSingle: async () => ({ data: dado }),
          limit: async () => ({ data: tabela === "execution_log" ? envios : [] }),
        };
        for (const f of ["select", "eq", "in", "order"]) cadeia[f] = () => cadeia;
        return cadeia;
      },
    }) as never;
  const pedidos: Array<Record<string, string>> = [];
  const crm = (msgs: M[]) =>
    ({
      get: async (_p: string, q: Record<string, string>) => {
        pedidos.push(q);
        return { messages: { messages: msgs.slice(0, Number(q.limit ?? PAGINA_DO_CRM)) } };
      },
    }) as never;
  const estado = async (config: Linha, msgs: M[], envios: Linha[] = [], conv: Linha = {}) =>
    computeContactDrivingState({
      supabase: banco(config, { conversation_id: "c", ai_paused_at: null, ai_resumed_at: null, ...conv }, envios),
      ghlClient: crm(msgs), agentId: "a", contactId: "x", locationId: "l", companyId: "e",
    });
  const ha = (m: number) => new Date(Date.now() - min(m)).toISOString();
  const conversaComIa = (minutos: number): M[] => [
    { id: "e", dateAdded: ha(minutos), direction: "outbound", source: "api", userId: "", messageType: "TYPE_CUSTOM_SMS", body: "🎤 Mensagem de voz (0:21)" },
    { id: "i", dateAdded: ha(minutos + 5), direction: "outbound", source: "api", userId: "", messageType: "TYPE_CUSTOM_SMS", body: "Oi! Aqui é a Bia." },
    { id: "l", dateAdded: ha(minutos + 6), direction: "inbound", source: "api", userId: "", messageType: "TYPE_CUSTOM_SMS", body: "Oi" },
  ];
  const envios = [{ action_payload: { message: ["Oi! Aqui é a Bia."], message_ids: ["i"] } }];
  const espera = { auto_pause_on_human_message: true, handoff_policy: { enabled: true, resume_after_human_silence: true, skip_if_human_replied_within_minutes: 60 } };
  ok("a equipe escreveu há 10 min: DESLIGADO", (await estado(espera, conversaComIa(10), envios)).reason === "human_handling");
  ok("há 61 min, com a espera: LIGADO", (await estado(espera, conversaComIa(61), envios)).driving === true);
  ok("há 61 min, sem a espera: DESLIGADO, como sempre", (await estado({ auto_pause_on_human_message: true }, conversaComIa(61), envios)).reason === "human_handling");
  ok("há 71 h, sem a espera: DESLIGADO", (await estado({ auto_pause_on_human_message: true }, conversaComIa(71 * 60), envios)).reason === "human_handling");
  ok("há 73 h: LIGADO, porque a IA já volta a responder (MC-7)", (await estado({ auto_pause_on_human_message: true }, conversaComIa(73 * 60), envios)).driving === true);
  ok("espera maior que 72 h também acaba nas 72 h", (await estado({ ...espera, handoff_policy: { ...espera.handoff_policy, skip_if_human_replied_within_minutes: 99_999 } }, conversaComIa(73 * 60), envios)).driving === true);
  ok("há 61 min no modo estrito: DESLIGADO", (await estado({ ...espera, skip_if_team_contacted: true }, conversaComIa(61), envios)).reason === "human_handling");
  ok("há 73 h no modo estrito: DESLIGADO, ele não tem prazo", (await estado({ ...espera, skip_if_team_contacted: true }, conversaComIa(73 * 60), envios)).reason === "human_handling");
  ok("o modo estrito continua lendo a página de 20", pedidos[pedidos.length - 1].limit === undefined);
  // Josy com o relógio trazido para agora: a conversa da equipe está fora da página de 20.
  const josy = conversa("Josy");
  const agora = Date.now();
  const hoje = josy.msgs.map((m) => ({ ...m, dateAdded: new Date(agora - (josy.agora - Date.parse(m.dateAdded))).toISOString() }));
  ok("Josy: o botão mostra que a equipe está conduzindo", (await estado({ auto_pause_on_human_message: true }, hoje)).reason === "human_handling");
}

// ---------------------------------------------------------------------------
function ligacoes() {
  console.log("\nLigações (o que só existe dentro do turno e do webhook)");
  const fonte = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\s+/g, " ");
  const turno = fonte("src/lib/queue/queue-processor.ts");
  const bloco = turno.slice(turno.indexOf("const turnoDoLead ="), turno.indexOf("MC-7 (caso Geralda, review Marcia 2026-07-28): humano com mais"));
  ok("o turno sabe quando foi o lead quem escreveu", bloco.startsWith("const turnoDoLead = !group.syntheticTrigger;") && /turnoDoLead, esperaMin: esperaDepoisDaEquipeMin\(/.test(bloco));
  ok("a busca maior pede 100 e fica fora do modo estrito", /autoPauseLigado && !equipeTiraIa && turnoDoLead && convId && precisaDeMaisHistorico\(/.test(bloco) && /limit: "100"/.test(bloco));
  ok("a decisão usa o histórico maior", /mensagensDaDecisao = lista/.test(bloco) && /mensagens: mensagensDaDecisao/.test(bloco));
  const calado = bloco.slice(bloco.indexOf("if (decisao.equipeHaMin !== null)"));
  ok("na espera, registra e sai sem pausar nem avisar", /should_respond_skip/.test(calado) && /notify_rep: false/.test(calado) && /return; \}/.test(calado) && !/ai_paused_at|notifyAutoPauseToRep/.test(calado));
  const rota = fonte("src/app/api/webhooks/inbound-message/route.ts");
  ok("o webhook não grava pausa em agente com a espera", /auto_pause_on_human_message === true && esperaDepoisDaEquipeMin\(outboundConfig\) === null;/.test(rota));
  ok("e lê a política nos dois caminhos que acham o agente", (rota.match(/auto_pause_on_human_message, handoff_policy\)/g) || []).length === 2);
}

botaoDaConversa().then(() => {
  ligacoes();
  console.log(`\n${passou} ok · ${falhou} falhas`);
  if (falhou > 0) process.exit(1);
});
