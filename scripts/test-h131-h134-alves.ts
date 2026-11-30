/**
 * H131 a H134: relatos da Alves Cury de 19 e 20/11 e a data mês/dia do chamado
 * #492. Cada caso usa o texto e os horários REAIS de produção.
 * Rodar: npx tsx scripts/test-h131-h134-alves.ts
 */
import { ehReleituraAntiga } from "@/lib/ghl/releitura-webhook";
import { classifyLastOutbound, decidirPausaPeloHistorico, dialogoDaEquipe } from "@/lib/queue/human-takeover";
import { horarioLivreDoLead } from "@/lib/queue/horario-do-lead";
import { paraDataAmericana, formatoDataDoAgente } from "@/lib/queue/data-americana";
import { aplicarGuardaDeDataLead } from "@/lib/queue/lead-day-guard";
import { makeSeed, buildConfigPayload } from "@/app/hub/agents/[agentId]/config-payload";
import { updateAgentConfigSchema } from "@/lib/utils/validation";

let pass = 0,
  fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) {
    pass++;
    console.log(`  ✅ ${nome}`);
  } else {
    fail++;
    console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra) : "");
  }
};
const ET = "America/New_York";

// ---------------------------------------------------------------------------
console.log("\nH131 · Diego, 20/11 10:51 ET: o formulário de 15/11 voltou como 'read'");
{
  const replay = {
    type: "InboundMessage",
    status: "read",
    dateAdded: "2026-11-15T13:18:24.823Z",
    timestamp: "2026-11-20T15:51:18.900Z",
    messageType: "Custom",
    direction: "inbound",
  };
  ok("releitura de mensagem de 5 dias atrás é ignorada", ehReleituraAntiga(replay));
  ok("mensagem nova 'delivered' passa", !ehReleituraAntiga({ ...replay, status: "delivered", dateAdded: "2026-11-20T15:51:18.000Z" }));
  ok("'delivered' atrasado (apagão de webhook) passa", !ehReleituraAntiga({ ...replay, status: "delivered" }));
  ok("'read' com 30 s passa (o dedup por id cuida)", !ehReleituraAntiga({ ...replay, dateAdded: "2026-11-20T15:50:48.900Z" }));
  ok("'read' com 10 min passa (pode ser a única cópia)", !ehReleituraAntiga({ ...replay, dateAdded: "2026-11-20T15:41:18.900Z" }));
  ok("'read' com 40 min é releitura", ehReleituraAntiga({ ...replay, dateAdded: "2026-11-20T15:11:18.900Z" }));
  ok("sem dateAdded passa", !ehReleituraAntiga({ ...replay, dateAdded: undefined }));
}

// ---------------------------------------------------------------------------
console.log("\nH132 · Maicon, 20/11 09:34 ET: a equipe conversava pelo Instagram e a IA entrou");
{
  const ig = (hhmmss: string, direction: string, body: string) => ({
    id: `m${hhmmss}`,
    direction,
    body,
    dateAdded: `2026-11-20T14:${hhmmss}.000Z`,
    messageType: "TYPE_INSTAGRAM",
    source: direction === "outbound" ? "app" : undefined,
    userId: "",
  });
  // Linha do tempo real (GHL), 09:27 a 09:34 ET.
  const hist = [
    { id: "old", direction: "outbound", body: "Oi Maicon, tudo bem? Aqui é o Marcos, da Alves Cury Financial.", dateAdded: "2026-11-17T02:37:03.000Z", messageType: "TYPE_WHATSAPP", source: "app", userId: "" },
    ig("27:46", "inbound", "Oi"),
    ig("27:47", "inbound", "Td"),
    ig("28:39", "outbound", "Vi que voce nos segue por aqui, é um prazer tê-lo conosco"),
    ig("28:47", "outbound", "Voce fala de qual estado?"),
    ig("30:25", "inbound", "CT tudo bem queria mais informações sobre seguro e opções sou F1 com 4 F2 dependentes"),
    ig("31:53", "outbound", "Que incrível Maicon. Vamos marcar uma call pelo Zoom"),
    ig("32:12", "outbound", "Como está sua agenda pra gente se falar hoje? Está tranquilo agora pela manhã?"),
    ig("33:47", "inbound", "Estamos bem corrido. Mas se puder me passar os planos me manda em meu WhatsApp"),
    ig("34:13", "outbound", "Claro! Você pode me passar a sua data de nascimento completa?"),
    ig("34:27", "outbound", "Preciso dessas informações pra rodar opções"),
    ig("34:29", "inbound", "19 maio 1988"),
  ];
  const agora = Date.parse("2026-11-20T14:34:50Z");
  ok("vai e volta da equipe é diálogo", dialogoDaEquipe(hist, { textos: [], ids: [] }, agora));
  const d = decidirPausaPeloHistorico({ mensagens: hist, enviosDaIa: [], autoPause: true, estrito: false, retomadaManualEmMs: 0, agoraMs: agora });
  ok("F52 pausa: a equipe está conduzindo (a IA não entra)", d.motivo === "auto_pause:human_message:history", d);

  // Marcela Lana: 1 boas-vindas automática depois da 1ª mensagem não é diálogo.
  const ad = [
    { id: "a1", direction: "inbound", body: "Olá! Tenho interesse", dateAdded: "2026-11-20T14:00:00.000Z", messageType: "TYPE_WHATSAPP" },
    { id: "a2", direction: "outbound", body: "Que bom que vc chegou até aqui! 😊", dateAdded: "2026-11-20T14:00:02.000Z", messageType: "TYPE_WHATSAPP", source: "app", userId: "" },
    { id: "a3", direction: "outbound", body: "Já já alguém te responde", dateAdded: "2026-11-20T14:00:03.000Z", messageType: "TYPE_WHATSAPP", source: "app", userId: "" },
    { id: "a4", direction: "inbound", body: "Quero saber do seguro", dateAdded: "2026-11-20T14:01:00.000Z", messageType: "TYPE_WHATSAPP" },
  ];
  const t = Date.parse("2026-11-20T14:01:10Z");
  ok("boas-vindas automática (mesmo em 2 bolhas) não é diálogo", !dialogoDaEquipe(ad, { textos: [], ids: [] }, t));
  const d2 = decidirPausaPeloHistorico({ mensagens: ad, enviosDaIa: [], autoPause: true, estrito: false, retomadaManualEmMs: 0, agoraMs: t });
  ok("e a IA responde o lead do anúncio (Marcela Lana segue igual)", d2.motivo === null, d2);
  // Envios da própria IA (id no log) não contam como equipe.
  const nossos = [
    { id: "n1", direction: "inbound", body: "oi", dateAdded: "2026-11-20T14:00:00.000Z", messageType: "TYPE_INSTAGRAM" },
    { id: "n2", direction: "outbound", body: "Oi! Aqui é a Bruna", dateAdded: "2026-11-20T14:00:20.000Z", messageType: "TYPE_INSTAGRAM", source: "app", userId: "" },
    { id: "n3", direction: "inbound", body: "Florida", dateAdded: "2026-11-20T14:01:00.000Z", messageType: "TYPE_INSTAGRAM" },
    { id: "n4", direction: "outbound", body: "E hoje, você trabalha com o quê?", dateAdded: "2026-11-20T14:01:20.000Z", messageType: "TYPE_INSTAGRAM", source: "app", userId: "" },
  ];
  ok("envios da IA (id no log) não viram diálogo da equipe", !dialogoDaEquipe(nossos, { textos: [], ids: ["n2", "n4"] }, Date.parse("2026-11-20T14:02:00Z")));
  // Robô de "espera a resposta" (responde em segundos) e integração via API não são a equipe.
  const robo = [
    { id: "r1", direction: "inbound", body: "oi", dateAdded: "2026-11-20T14:00:00.000Z", messageType: "TYPE_INSTAGRAM" },
    { id: "r2", direction: "outbound", body: "Qual seu nome?", dateAdded: "2026-11-20T14:00:03.000Z", messageType: "TYPE_INSTAGRAM", source: "app", userId: "" },
    { id: "r3", direction: "inbound", body: "Ana", dateAdded: "2026-11-20T14:01:00.000Z", messageType: "TYPE_INSTAGRAM" },
    { id: "r4", direction: "outbound", body: "Qual seu estado?", dateAdded: "2026-11-20T14:01:02.000Z", messageType: "TYPE_INSTAGRAM", source: "app", userId: "" },
    { id: "r5", direction: "inbound", body: "Florida", dateAdded: "2026-11-20T14:02:00.000Z", messageType: "TYPE_INSTAGRAM" },
  ];
  ok("robô que responde em 2 s não é a equipe", !dialogoDaEquipe(robo, { textos: [], ids: [] }, Date.parse("2026-11-20T14:02:10Z")));
  const api = robo.map((m) => (m.direction === "outbound" ? { ...m, source: "api", dateAdded: m.dateAdded.replace(/:0[23]\./, ":40.") } : m));
  ok("saída de fonte 'api' não conta como equipe", !dialogoDaEquipe(api, { textos: [], ids: [] }, Date.parse("2026-11-20T14:02:10Z")));
  ok("diálogo com mais de 24 h não conta", !dialogoDaEquipe(hist, { textos: [], ids: [] }, Date.parse("2026-11-21T15:00:00Z")));
  ok("classifyLastOutbound sem o sinal segue a regra antiga", classifyLastOutbound({ lastOutbound: { body: "x", userId: "", source: "app" }, aiTexts: [] }).isHuman === false);
}

// ---------------------------------------------------------------------------
console.log("\nH133 · Vivi, 19/11 10:19 ET: 'Eu saio daqui umas 9 da noite'");
{
  const agora = new Date("2026-11-19T15:19:30Z"); // 10:19 ET
  const t = horarioLivreDoLead("Wu said daqui tarde e por isso Que Estou procurando outra area de trab\nEu saio daqui umas 9 da noite", agora, ET);
  ok("lê 21:00 ET de hoje", t?.toISOString() === "2026-11-20T02:00:00.000Z", t?.toISOString());
  ok("'só consigo ver depois das 21h' também", horarioLivreDoLead("só consigo ver depois das 21h", agora, ET)?.toISOString() === "2026-11-20T02:00:00.000Z");
  ok("'vejo à noite' sem hora = 19h", horarioLivreDoLead("vejo à noite", agora, ET)?.toISOString() === "2026-11-20T00:00:00.000Z");
  ok("hora sem pista de disponibilidade não conta ('pode ser às 3?')", horarioLivreDoLead("pode ser às 3 da tarde?", agora, ET) === null);
  ok("hora que já passou não conta", horarioLivreDoLead("saio às 9 da manhã", agora, ET) === null);
  ok("'saio daqui a 2 horas' é duração, não 2 da tarde", horarioLivreDoLead("saio daqui a 2 horas", agora, ET) === null);
  ok("'só consigo amanhã às 9' não vira 21h de hoje", horarioLivreDoLead("só consigo amanhã às 9", agora, ET) === null);
  ok("lead da Califórnia: '9 da noite' no relógio dele (00:00 ET)", horarioLivreDoLead("saio às 9 da noite", agora, "America/Los_Angeles")?.toISOString() === "2026-11-20T05:00:00.000Z");
}

// ---------------------------------------------------------------------------
console.log("\nH134 · #492 mês/dia e 'hoje' (sexta 06/11, 09:48 ET)");
{
  const AGORA = new Date("2026-11-06T14:48:00Z");
  // O que saiu em 06/11, depois da data por extenso do H127 (como roda no executor).
  const saiu = "Tem sexta, 06/11, às 2 da tarde ET ou segunda, 09/11, às 5 da tarde ET. Qual funciona melhor para você?";
  const ext = aplicarGuardaDeDataLead([saiu], ET, AGORA).messages;
  ok("H127 escreve por extenso", ext[0].includes("sexta, 6 de novembro") && ext[0].includes("segunda, 9 de novembro"), ext[0]);
  const r = paraDataAmericana(ext, ET, AGORA);
  ok("sexta de hoje → 'hoje, 11/06'", r.messages[0].includes("Tem hoje, 11/06, às 2 da tarde ET"), r.messages[0]);
  ok("segunda → 'segunda, 11/09'", r.messages[0].includes("segunda, 11/09, às 5 da tarde ET"), r.messages[0]);
  const r2 = paraDataAmericana(["Fechado: sábado, 7 de novembro, às 10 da manhã (ET)."], ET, AGORA);
  ok("amanhã → 'amanhã, 11/07'", r2.messages[0] === "Fechado: amanhã, 11/07, às 10 da manhã (ET).", r2.messages[0]);
  const r3 = paraDataAmericana(["Fechado: quinta-feira, 19 de novembro, às 5 da tarde (ET). Atendemos 24/7."], ET, AGORA);
  ok("data por extenso vira mês/dia e o resto fica", r3.messages[0] === "Fechado: quinta-feira, 11/19, às 5 da tarde (ET). Atendemos 24/7.", r3.messages[0]);
  const r4 = paraDataAmericana(["Nasci em 19 de maio de 1988 e marcamos dia 1º de dezembro."], ET, AGORA);
  ok("data com ano fica; 'dia 1º de dezembro' → 'dia 12/01'", r4.messages[0] === "Nasci em 19 de maio de 1988 e marcamos dia 12/01.", r4.messages[0]);
  const r5 = paraDataAmericana(["Tenho segunda, 4 de janeiro, às 3 da tarde."], ET, new Date("2026-12-28T15:00:00Z"));
  ok("virada de ano: 'segunda, 01/04'", r5.messages[0] === "Tenho segunda, 01/04, às 3 da tarde.", r5.messages[0]);
  const r6 = paraDataAmericana(["Tem quinta, 6 de novembro, às 2 da tarde."], ET, AGORA);
  ok("dia da semana que não bate com a data não vira 'hoje'", r6.messages[0] === "Tem quinta, 11/06, às 2 da tarde.", r6.messages[0]);
  const r7 = paraDataAmericana(["Sexta, 6 de novembro, às 11 da noite no seu horário (2 AM ET)."], "America/Los_Angeles", new Date("2026-11-07T05:30:00Z"));
  ok("'hoje' no relógio do lead (Califórnia, 21h30 de sexta)", r7.messages[0].startsWith("Hoje, 11/06"), r7.messages[0]);
  // Laboratório 30/11 (pós-deploy): o modelo escreve "hoje, segunda, 30 de novembro".
  const SEG = new Date("2026-11-30T16:00:00Z");
  const r8 = paraDataAmericana(["Tem sim! O especialista pode te receber hoje, segunda, 30 de novembro, às 3 da tarde ou amanhã, terça, 1º de dezembro, às 2 da tarde (ET)."], ET, SEG);
  ok("'hoje, segunda, 30 de novembro' → 'hoje, 11/30' (sem 'hoje, hoje')", r8.messages[0] === "Tem sim! O especialista pode te receber hoje, 11/30, às 3 da tarde ou amanhã, 12/01, às 2 da tarde (ET).", r8.messages[0]);
  const r9 = paraDataAmericana(["Faz sentido.\n\nsegunda, 30 de novembro, ainda tem às 3 da tarde. Qual fica melhor?"], ET, SEG);
  ok("começo de linha: 'Hoje, 11/30'", r9.messages[0] === "Faz sentido.\n\nHoje, 11/30, ainda tem às 3 da tarde. Qual fica melhor?", r9.messages[0]);
  const r10 = paraDataAmericana(["Então ainda dá para hoje (segunda, 30 de novembro)."], ET, SEG);
  ok("'hoje (segunda, 30 de novembro)' → 'hoje (11/30)'", r10.messages[0] === "Então ainda dá para hoje (11/30).", r10.messages[0]);
  ok("aplicar 2 vezes não troca de novo", paraDataAmericana(r.messages, ET, AGORA).trocas.length === 0);
  ok("formato padrão é br; 'us' só com personality.date_format", formatoDataDoAgente({}) === "br" && formatoDataDoAgente({ date_format: "us" }) === "us");
  // O Salvar do painel não pode apagar o campo (lição do H119/H124).
  const linha = { personality: { name: "Bruna", identity_mode: "human", greeting_style: "", farewell_style: "", language: "pt-BR", persona_description: "x", max_bubbles: 2, date_format: "us" } };
  const payload = buildConfigPayload(makeSeed(linha), new Set()) as { personality?: { date_format?: string } };
  const parsed = updateAgentConfigSchema.safeParse(payload);
  ok(
    "Salvar do painel preserva personality.date_format = us",
    payload.personality?.date_format === "us" && parsed.success && (parsed.data as { personality?: { date_format?: string } }).personality?.date_format === "us",
    { payload: payload.personality, erro: parsed.success ? null : parsed.error.issues },
  );
  const semCampo = buildConfigPayload(makeSeed({ personality: { ...linha.personality, date_format: undefined } }), new Set()) as { personality?: Record<string, unknown> };
  ok("sem o campo no banco, o Salvar não inventa date_format", !("date_format" in (semCampo.personality || {})), semCampo.personality);
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
if (fail > 0) process.exit(1);
