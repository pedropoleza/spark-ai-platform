/**
 * H140 (Alves Cury, 17/12/2026): reunião o quanto antes com 2 horas de antecedência, e o fuso
 * do lead gravado no contato para a confirmação do cliente sair na hora dele.
 * Rodar: npx tsx scripts/test-h140-quanto-antes.ts
 */
import { antecedenciaMinima, filtrarAntecedencia, ofereceQuantoAntes, opcoesMaisProximas } from "@/lib/queue/quanto-antes";
import { estadoColetado, fusoDaConversa, fusoParaGravar, gravaFusoNoContato, gravarFusoDoContato } from "@/lib/queue/fuso-do-contato";
import { fusoDoEstado, fusoNaFalaDoLead, mesmoRelogioOAnoTodo } from "@/lib/queue/lead-timezone";
import { horariosJaOferecidos, montarQuantoAntes, ofertaDeterministica, ultimaOfertaLivre } from "@/lib/queue/slot-offer-guard";
import { deDataAmericana, paraDataAmericana } from "@/lib/queue/data-americana";
import { aplicarGuardasDeAgenda } from "@/lib/queue/agenda-guard";
import { buildRuntimeContext, buildSystemPrompt } from "@/lib/ai/sales-prompt-builder";
import { updateAgentConfigSchema } from "@/lib/utils/validation";
import { makeSeed, buildConfigPayload } from "@/app/hub/agents/[agentId]/config-payload";
import type { AIResponse } from "@/types/ai";

let pass = 0, fail = 0;
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✅ ${nome}`); }
  else { fail++; console.log(`  ❌ ${nome}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ""); }
};

const ET = "America/New_York", CT = "America/Chicago", MT = "America/Denver", PT = "America/Los_Angeles", AZ = "America/Phoenix";
const et = (dia: string, hm: string) => new Date(`2026-12-${dia}T${hm}:00-05:00`);

/** A agenda da Bruna de 17/12 a 23/12: seg a qui 13h às 22h, sex e sáb 7h às 22h, de meia em meia hora. */
function agendaDaBruna(desde: Date): string[] {
  const out: string[] = [];
  for (let d = 17; d <= 23; d++) {
    const semana = new Date(Date.UTC(2026, 11, d)).getUTCDay();
    if (semana === 0) continue;
    const abre = semana === 5 || semana === 6 ? 9 : 13; // 7 e 8 da manhã já caem no corte de expediente
    for (let m = abre * 60; m <= 21 * 60; m += 30) {
      const iso = `2026-12-${d}T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00-05:00`;
      if (Date.parse(iso) > desde.getTime()) out.push(iso);
    }
  }
  return out;
}
const DUAS_HORAS = { antecedenciaMin: 120 };
const hora = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)} ${iso.slice(11, 16)}` : null);
const opcoes = (agora: Date, tz = ET) => {
  const o = opcoesMaisProximas(agendaDaBruna(agora), tz, { agora, ...DUAS_HORAS });
  return [hora(o?.primeira), hora(o?.segunda)];
};
const mesma = (nome: string, veio: unknown, queria: unknown) => ok(nome, JSON.stringify(veio) === JSON.stringify(queria), { veio, queria });

async function main() {
  console.log("\n1) Configuração: quem não liga fica igual");
  ok("sem o campo, zero", antecedenciaMinima({}) === 0 && antecedenciaMinima(null) === 0 && antecedenciaMinima({ slot_min_notice_minutes: null }) === 0);
  ok("valor válido passa, fração trunca, teto de 2 dias", antecedenciaMinima({ slot_min_notice_minutes: 120 }) === 120 && antecedenciaMinima({ slot_min_notice_minutes: 90.7 }) === 90 && antecedenciaMinima({ slot_min_notice_minutes: 99999 }) === 2880);
  ok("negativo, NaN e texto viram zero", antecedenciaMinima({ slot_min_notice_minutes: -5 }) === 0 && antecedenciaMinima({ slot_min_notice_minutes: NaN }) === 0 && antecedenciaMinima({ slot_min_notice_minutes: "120" as never }) === 0);
  ok("'O quanto antes' ligado no painel, sem folga dita: 2 horas; folga dita (até zero) vale", antecedenciaMinima({ preferred_time_slot: "soonest" }) === 120 && antecedenciaMinima({ preferred_time_slot: "soonest", slot_min_notice_minutes: 0 }) === 0 && antecedenciaMinima({ preferred_time_slot: "soonest", slot_min_notice_minutes: 60 }) === 60 && antecedenciaMinima({ preferred_time_slot: "any" }) === 0);
  ok("só 'soonest' oferece o quanto antes", ofereceQuantoAntes({ preferred_time_slot: "soonest" }) && !ofereceQuantoAntes({ preferred_time_slot: "afternoon_evening" }) && !ofereceQuantoAntes({ preferred_time_slot: "any" }) && !ofereceQuantoAntes(null));

  console.log("\n2) Antecedência mínima na lista de horários");
  {
    const agora = et("17", "12:10");
    const resp = { traceId: "x", "2026-12-17": { slots: ["2026-12-17T13:00:00-05:00", "2026-12-17T13:30:00-05:00", "2026-12-17T14:00:00-05:00", "2026-12-17T14:30:00-05:00"] }, "2026-12-18": { slots: ["2026-12-18T09:00:00-05:00"] } };
    const f = filtrarAntecedencia(resp, agora, 120) as typeof resp;
    mesma("12h10 com 2 horas: 13h, 13h30 e 14h saem, 14h30 fica", f["2026-12-17"].slots, ["2026-12-17T14:30:00-05:00"]);
    ok("o dia seguinte e o traceId ficam", f["2026-12-18"].slots.length === 1 && f.traceId === "x");
    const f2 = filtrarAntecedencia(resp, agora, 120, ["2026-12-17T14:00:00-05:00"]) as typeof resp;
    mesma("o horário que já oferecemos continua valendo", f2["2026-12-17"].slots, ["2026-12-17T14:00:00-05:00", "2026-12-17T14:30:00-05:00"]);
    ok("sem antecedência, a mesma resposta de sempre", filtrarAntecedencia(resp, agora, 0) === resp);
    ok("dia que esvazia sai da lista", !("2026-12-17" in filtrarAntecedencia(resp, et("17", "20:00"), 120)));
    const lista = { "2026-12-17": ["2026-12-17T13:00:00-05:00", "2026-12-17T16:00:00-05:00"] };
    ok("formato antigo (dia = lista) também", JSON.stringify(filtrarAntecedencia(lista, agora, 120)).includes("16:00") && !JSON.stringify(filtrarAntecedencia(lista, agora, 120)).includes("13:00"));
    ok("exatamente 2 horas depois vale", (filtrarAntecedencia({ "2026-12-17": { slots: ["2026-12-17T14:00:00-05:00"] } }, et("17", "12:00"), 120) as typeof resp)["2026-12-17"].slots.length === 1);
  }

  console.log("\n3) As 2 opções mais próximas, com a agenda real da Bruna");
  mesma("quinta 10h: hoje às 13h e hoje às 18h", opcoes(et("17", "10:00")), ["17 13:00", "17 18:00"]);
  mesma("quinta 13h45: hoje às 16h e hoje às 18h", opcoes(et("17", "13:45")), ["17 16:00", "17 18:00"]);
  mesma("quinta 15h20: hoje às 17h30 e hoje à noite, com 2 horas de distância", opcoes(et("17", "15:20")), ["17 17:30", "17 19:30"]);
  mesma("quinta 16h40: hoje às 19h e amanhã de manhã", opcoes(et("17", "16:40")), ["17 19:00", "18 09:00"]);
  mesma("quinta 19h10: não cabe mais hoje, amanhã cedo e amanhã à noite", opcoes(et("17", "19:10")), ["18 09:00", "18 18:00"]);
  mesma("sábado 20h30: segunda às 13h e segunda às 18h", opcoes(et("19", "20:30")), ["21 13:00", "21 18:00"]);
  mesma("domingo 11h: segunda", opcoes(et("20", "11:00")), ["21 13:00", "21 18:00"]);
  mesma("lead da Califórnia, quinta 10h ET: 10 da manhã e 6 da tarde no relógio dele", opcoes(et("17", "10:00"), PT), ["17 13:00", "17 21:00"]);
  mesma("lead da Califórnia, quinta à noite: sexta às 9 dele (meio-dia ET), nunca 6 da manhã", opcoes(et("17", "19:10"), PT), ["18 12:00", "18 21:00"]);
  {
    const um = ["2026-12-17T19:00:00-05:00"];
    const o = opcoesMaisProximas(um, ET, { agora: et("17", "10:00"), ...DUAS_HORAS });
    ok("agenda com 1 horário: 1 opção", o?.primeira === um[0] && o.segunda === null, o);
    ok("agenda vazia: nada", opcoesMaisProximas([], ET, { agora: et("17", "10:00"), ...DUAS_HORAS }) === null);
    ok("só horário dentro das 2 horas: nada", opcoesMaisProximas(um, ET, { agora: et("17", "18:00"), ...DUAS_HORAS }) === null);
    const longe = ["2026-12-17T13:00:00-05:00", "2026-12-17T13:30:00-05:00", "2026-12-18T14:00:00-05:00", "2026-12-21T19:00:00-05:00"];
    mesma("o outro turno só daqui a 4 dias: vale a próxima, não a da noite", [hora(opcoesMaisProximas(longe, ET, { agora: et("17", "10:00"), ...DUAS_HORAS })?.segunda)], ["18 14:00"]);
  }
  const montar = (agora: Date, p: Partial<Parameters<typeof montarQuantoAntes>[0]> = {}) =>
    montarQuantoAntes({ slotsIso: agendaDaBruna(agora), fusoLista: ET, fusoLead: null, agora, ...DUAS_HORAS, falas: [], jaOferecidos: [], semOferta: false, ...p });
  mesma("como se fala com o lead (ET)", montar(et("17", "10:00")).opcoes, ["quinta-feira, 17 de dezembro, às 1 da tarde ET", "quinta-feira, 17 de dezembro, às 6 da noite ET"]);
  {
    const ct = montar(et("17", "10:00"), { fusoLead: CT }).opcoes;
    ok("lead do Texas: hora dele primeiro, ET entre parênteses", ct[0].includes("meio-dia no seu horário (1 PM ET)") || ct[0].includes("12 da tarde no seu horário (1 PM ET)"), ct);
  }
  ok("turno sem oferta (reunião marcada, lead viajando): nada a sugerir", montar(et("17", "10:00"), { semOferta: true }).opcoes.length === 0);
  {
    const of = ofertaDeterministica(agendaDaBruna(et("17", "13:45")), ET, { agora: et("17", "13:45"), quantoAntes: DUAS_HORAS });
    ok("a oferta do código segue a mesma escolha", !!of && of.includes("17 de dezembro, às 4 da tarde ET") && of.includes("17 de dezembro, às 6 da noite ET"), of);
    const velha = ofertaDeterministica(agendaDaBruna(et("17", "13:45")), ET, { agora: et("17", "13:45"), preferirTardeNoite: true });
    ok("agente sem 'soonest': dias diferentes, como antes", !!velha && velha.includes("17 de dezembro") && velha.includes("18 de dezembro"), velha);
  }

  console.log("\n4) O horário já oferecido, relido do que saiu");
  {
    const agora = et("17", "12:10");
    const saiu = paraDataAmericana(["Tenho quinta-feira, 17 de dezembro, às 2 da tarde ET ou quinta-feira, 17 de dezembro, às 6 da tarde ET. Qual fica melhor?"], ET, et("17", "11:50")).messages[0];
    ok("sai como 'hoje, 12/17'", saiu.includes("hoje, 12/17"), saiu);
    const lidos = horariosJaOferecidos([{ texto: saiu, em: et("17", "11:50").toISOString() }], agendaDaBruna(agora), ET, { agora, ler: deDataAmericana });
    mesma("relê as 2 opções", lidos.map(hora).sort(), ["17 14:00", "17 18:00"]);
    const f = filtrarAntecedencia({ "2026-12-17": { slots: agendaDaBruna(agora).filter((s) => s.includes("-17T")) } }, agora, 120, lidos) as Record<string, { slots: string[] }>;
    ok("o 'hoje às 2' aceito às 12h10 ainda é aceito por nós", f["2026-12-17"].slots.includes("2026-12-17T14:00:00-05:00") && !f["2026-12-17"].slots.includes("2026-12-17T13:30:00-05:00"), f);
    const ontem = horariosJaOferecidos([{ texto: "Tenho amanhã às 2 da tarde ET ou amanhã às 7 da noite ET.", em: et("17", "20:00").toISOString() }], agendaDaBruna(et("18", "12:30")), ET, { agora: et("18", "12:30") });
    ok("'amanhã' dito ontem é hoje", ontem.map(hora).includes("18 14:00") && !ontem.map(hora).includes("19 14:00"), ontem);
    const ct = horariosJaOferecidos([{ texto: "Tenho hoje, 12/17, às 1 da tarde no seu horário (2 PM ET).", em: et("17", "11:50").toISOString() }], agendaDaBruna(agora), ET, { agora, fusoLead: CT, ler: deDataAmericana });
    mesma("no horário do lead também", ct.map(hora), ["17 14:00"]);
    ok("conversa sem oferta: nada", horariosJaOferecidos([{ texto: "Oi! Em qual estado você mora?", em: agora.toISOString() }], agendaDaBruna(agora), ET, { agora }).length === 0);

    // O dia e a hora em frases ou bolhas separadas (as 3 primeiras são formatos que a frota já mandou).
    const relido = (texto: string, em = et("17", "11:50")) => horariosJaOferecidos([{ texto, em: em.toISOString() }], agendaDaBruna(agora), ET, { agora, ler: deDataAmericana }).map(hora);
    mesma("Priscila, 17/12: 'para hoje' numa frase, as horas na outra", relido("Temos horários disponíveis para hoje, 17 de dezembro, mesmo.\n\nQue tal às 2 da tarde ou às 4 da tarde (horário do leste, ET)? Qual fica melhor para você?"), ["17 14:00", "17 16:00"]);
    mesma("lista com marcador", relido("Tenho esses horários hoje, 12/17:\n• 2:00 PM ET\n• 6:00 PM ET\nQual fica melhor pra vc?"), ["17 14:00", "17 18:00"]);
    mesma("exclamação entre o dia e as horas", relido("Hoje, 12/17, então! 2:00 PM ou 6:00 PM ET, qual fica melhor?"), ["17 14:00", "17 18:00"]);
    mesma("o dia só depois das horas", relido("Às 2 da tarde ou às 6 da noite ET? Isso amanhã, 12/18."), ["18 14:00", "18 18:00"]);
    mesma("sem dia nenhum ('hoje dá?' foi o lead): é o dia em que saiu", relido("Consigo sim! Às 2 da tarde ET ou às 6 da noite ET?"), ["17 14:00", "17 18:00"]);
    mesma("o dia de amanhã não vira hoje", relido("Consigo te encaixar amanhã, 12/18.\nÀs 2 da tarde ou às 6 da noite ET?"), ["18 14:00", "18 18:00"]);
    mesma("cada hora com o último dia dito", relido("Hoje, 12/17, às 6 da noite ET.\nOu amanhã, 12/18. Pode ser às 2 da tarde ET?"), ["17 18:00", "18 14:00"]);
  }
  {
    // Data com o dia até 12: em mês/dia, "12/10" seria lido como 12 de outubro.
    const dez = (h: string) => `2026-12-10T${h}:00-05:00`;
    const lidos = (ler?: (t: string) => string) => horariosJaOferecidos([{ texto: "Tem hoje, 12/10, às 2 da tarde ET ou às 6 da noite ET.", em: dez("11:50") }], [dez("14:00"), dez("18:00")], ET, { agora: new Date(dez("12:10")), ler }).map(hora);
    mesma("12/10 de quem escreve mês/dia é 10 de dezembro", lidos(deDataAmericana), ["10 14:00", "10 18:00"]);
    ok("e sem desfazer o formato não seria lido (por isso o `ler`)", lidos().length === 0, lidos());
  }

  console.log("\n4b) 'A primeira' é a que ele leu");
  {
    const oferta = (texto: string, em: Date) => [{ texto, em: em.toISOString() }];
    const duas = "Tem hoje, 12/17, às 2 da tarde ET ou às 6 da noite ET. Qual fica melhor?";
    const volta = (agora: Date, falas = oferta(duas, et("17", "11:50")), p: Partial<Parameters<typeof montarQuantoAntes>[0]> = {}) => {
      const todos = agendaDaBruna(agora);
      const ja = horariosJaOferecidos(falas, todos, ET, { agora, ler: deDataAmericana });
      const slotsIso = todos.filter((s) => Date.parse(s) >= agora.getTime() + 7_200_000 || ja.includes(s));
      return montar(agora, { slotsIso, falas, jaOferecidos: ja, ler: deDataAmericana, ...p });
    };
    const logo = volta(et("17", "12:10"));
    ok("20 min depois: as mais próximas mudaram, e a última oferta vai junto, na ordem", logo.opcoes[0].includes("às 2:30 da tarde") && logo.ultimaOferta?.length === 2 && logo.ultimaOferta[0].includes("às 2 da tarde") && logo.ultimaOferta[1].includes("às 6 da noite"), logo);
    ok("na mesma meia hora nada mudou: não repete", volta(et("17", "11:58")).ultimaOferta === null, volta(et("17", "11:58")));
    const tarde = volta(et("17", "15:00"));
    ok("a das 2 já passou: só a das 6 continua", tarde.ultimaOferta?.length === 1 && tarde.ultimaOferta[0].includes("às 6 da noite"), tarde);
    ok("nenhuma livre: avisa (lista vazia)", JSON.stringify(volta(et("18", "10:00")).ultimaOferta) === "[]", volta(et("18", "10:00")));
    ok("sem oferta na conversa: nada a lembrar", volta(et("17", "12:10"), oferta("Oi! Em qual estado você mora?", et("17", "11:50"))).ultimaOferta === null);
    const conversa = [{ texto: "Boa pergunta! É sem custo.", em: et("17", "12:05").toISOString() }, ...oferta(duas, et("17", "11:50")), ...oferta("Tem quarta, 12/16, às 7 da noite ET.", et("16", "15:00"))];
    ok("vale a oferta mais nova, mesmo com outra fala no meio", volta(et("17", "12:10"), conversa).ultimaOferta?.[0].includes("às 2 da tarde") === true, volta(et("17", "12:10"), conversa));
    ok("hora sem dia nenhum não vira 'última oferta'", ultimaOfertaLivre(oferta("Atendemos até às 9 da noite.", et("17", "11:50")), agendaDaBruna(et("17", "12:10")), ET, { agora: et("17", "12:10") }) === null);
  }
  ok("12/05 é 5 de dezembro", deDataAmericana("hoje, 12/05, às 2 da tarde") === "hoje, 5 de dezembro, às 2 da tarde", deDataAmericana("hoje, 12/05, às 2 da tarde"));
  ok("data com ano, 24/7 e 17/12 ficam", deDataAmericana("em 12/17/2026, 24/7, dia 17/12") === "em 12/17/2026, 24/7, dia 17/12", deDataAmericana("em 12/17/2026, 24/7, dia 17/12"));

  console.log("\n5) Em que fuso a IA fala com o lead");
  const lugar = (p: Partial<{ dito: string; doCadastro: string; fusoDoContato: string | null }> = {}) => ({ dito: "", doCadastro: "", fusoDoContato: null, ...p });
  const fala = (p: Parameters<typeof lugar>[0], mensagem = "") => fusoDaConversa(lugar(p), mensagem);
  ok("disse Texas, cadastro FL: Texas", fala({ dito: "Texas", doCadastro: "FL" }).fuso?.tz === CT && fala({ dito: "Texas", doCadastro: "FL" }).dito);
  ok("respondeu agora, e o cadastro diz outro: vale a resposta, no mesmo turno", fala({ doCadastro: "TX" }, "Moro na Flórida").fuso?.tz === ET && !fala({ doCadastro: "TX" }, "Moro na Flórida").dito);
  ok("não disse, cadastro TX", fala({ doCadastro: "TX" }, "oi").fuso?.tz === CT && !fala({ doCadastro: "TX" }, "oi").dito);
  ok("rótulo na hora não passa por cima do cadastro", fala({ doCadastro: "TX" }, "pode ser 5 PM ET").fuso?.tz === CT && fala({}, "pode ser 5 PM PT").fuso?.tz === PT);
  ok("sigla que é estado do Brasil no formulário não decide", ["MT", "AL", "MS", "PR", "SP"].every((uf) => fala({ doCadastro: uf }).fuso === null));
  ok("dita pelo lead, vale", fala({ dito: "AL" }).fuso?.tz === CT && fala({ dito: "Montana", doCadastro: "MT" }).fuso?.tz === MT);
  ok("estado ilegível cai no cadastro", fala({ dito: "sim", doCadastro: "TX" }).fuso?.tz === CT);
  ok("El Paso é fuso da montanha", fusoDoEstado("El Paso, Texas")?.tz === MT && fusoNaFalaDoLead("moro em El Paso")?.tz === MT && fusoDoEstado("Austin, Texas")?.tz === CT);
  ok("as chaves que os agentes usam", estadoColetado({ state: "TX" }) === "TX" && estadoColetado({ estado_onde_mora: "Utah" }) === "Utah" && estadoColetado({ "contact.state": "FL" }) === "" && estadoColetado(null) === "");
  ok("só com a chave ligada", gravaFusoNoContato({ timezone_config: { sync_contact_timezone: true } }) && !gravaFusoNoContato({ timezone_config: {} }) && !gravaFusoNoContato({}) && !gravaFusoNoContato(null));

  console.log("\n5b) Estado de dois fusos: o do contato só desempata quando é informação nova");
  ok("Pensacola: o navegador diz CT, o lead diz Flórida", fala({ dito: "Florida", fusoDoContato: CT }).fuso?.tz === CT && fala({ fusoDoContato: "US/Central" }, "Flórida").fuso?.tz === CT);
  ok("mas Flórida não vira Pacífico", fala({ dito: "Florida", fusoDoContato: PT }).fuso?.tz === ET);
  ok("Tennessee com o contato em ET: ET já na primeira resposta, e nas seguintes", fala({ fusoDoContato: ET }, "Tennessee").fuso?.tz === ET && fala({ dito: "Tennessee", fusoDoContato: ET }).fuso?.tz === ET);
  ok("cidade reconhecida não é desempatada", fala({ fusoDoContato: ET }, "Nashville").fuso?.tz === CT);
  ok("cadastro TX com o contato em CT, e ele mora na Flórida: ET", fala({ dito: "Florida", doCadastro: "TX", fusoDoContato: CT }).fuso?.tz === ET && fala({ doCadastro: "TX", fusoDoContato: CT }, "Moro na Flórida").fuso?.tz === ET);

  console.log("\n6) Que fuso vai para o contato");
  const gravar = (p: { lugar?: Parameters<typeof lugar>[0]; turno?: string; mensagem?: string; agendando?: boolean } = {}) =>
    fusoParaGravar({ lugar: lugar(p.lugar), estadoDoTurno: p.turno ?? "", conversa: fala(p.lugar, p.mensagem), agendando: p.agendando ?? false });
  mesma("lead disse Texas, contato sem fuso", gravar({ turno: "Texas", mensagem: "Texas" }), { tz: CT, origem: "Texas", anterior: null });
  ok("contato já no mesmo fuso: nada a fazer", gravar({ turno: "Texas", lugar: { fusoDoContato: CT } }) === null && gravar({ turno: "Texas", lugar: { fusoDoContato: "US/Central" } }) === null);
  mesma("lead de Utah com o contato em ET: troca", gravar({ turno: "Utah", lugar: { fusoDoContato: ET } }), { tz: MT, origem: "Utah", anterior: ET });
  ok("Arizona não é Colorado (horário de verão)", gravar({ turno: "Arizona", lugar: { fusoDoContato: MT } })?.tz === AZ && !mesmoRelogioOAnoTodo(AZ, MT));
  ok("Flórida também é gravada (contato de outro lugar)", gravar({ turno: "Flórida", lugar: { fusoDoContato: PT } })?.tz === ET);
  ok("Pensacola: o do contato fica", gravar({ turno: "Flórida", lugar: { fusoDoContato: CT } }) === null);
  ok("estado dito antes vale em qualquer turno", gravar({ lugar: { dito: "Texas" } })?.tz === CT);
  ok("estado só do cadastro espera o lead dizer ou o agendamento", gravar({ lugar: { doCadastro: "TX" } }) === null && gravar({ lugar: { doCadastro: "TX" }, agendando: true })?.tz === CT);
  ok("lugar citado de passagem só vale quando agenda", gravar({ mensagem: "minha irmã mora no Texas" }) === null && gravar({ mensagem: "minha irmã mora no Texas", agendando: true })?.tz === CT);
  ok("sem estado e sem conversa: nada", gravar() === null && gravar({ agendando: true }) === null);
  ok("fuso inválido no contato não derruba", gravar({ turno: "Texas", lugar: { fusoDoContato: "Nada/Disso" } })?.tz === CT);
  for (const [antes, agora, certo] of [["Texas", "Flórida", ET], ["Florida", "Tennessee", CT], ["Colorado", "Texas", CT], ["Texas", "New Jersey", ET], ["Tennessee", "Kentucky", ET]] as const) {
    const nosso = fusoDoEstado(antes)!.tz; // o que nós gravamos quando ele disse o primeiro
    const g = gravar({ lugar: { dito: antes, fusoDoContato: nosso }, turno: agora, mensagem: `na verdade ${agora}` });
    ok(`corrigiu de ${antes} para ${agora}: ${certo}`, (g?.tz ?? nosso) === certo, { nosso, g });
  }

  console.log("\n7) A gravação no contato");
  {
    type Linha = { action_type: string; action_payload: { para?: string }; success: boolean };
    const monta = (antes: Linha[], put: () => Promise<unknown>) => {
      const puts: Array<{ url: string; corpo: unknown }> = [];
      const linhas: Linha[] = [];
      const filtro = { select: () => filtro, eq: () => filtro, order: () => filtro, limit: async () => ({ data: antes.slice(0, 1) }) };
      const supabase = { from: () => ({ ...filtro, insert: async (l: Linha) => { linhas.push(l); return { error: null }; } }) };
      const ghlClient = { put: async (url: string, corpo: unknown) => { puts.push({ url, corpo }); return put(); } };
      return { puts, linhas, roda: (anterior: string | null, limiteMs?: number) => gravarFusoDoContato({ limiteMs, supabase: supabase as never, ghlClient: ghlClient as never, agentId: "a", locationId: "l", contactId: "c1", conversationId: "v", alvo: { tz: CT, origem: "Texas", anterior } }) };
    };
    const a = monta([], async () => ({}));
    ok("grava e registra", (await a.roda(null)) === "gravado" && a.puts.length === 1 && a.puts[0].url === "/contacts/c1" && JSON.stringify(a.puts[0].corpo) === `{"timezone":"${CT}"}` && a.linhas[0].action_type === "contact_timezone_synced" && a.linhas[0].success, a);
    const b = monta([{ action_type: "contact_timezone_synced", action_payload: { para: CT }, success: true }], async () => ({}));
    ok("a IA já gravou este e o contato hoje tem outro: a equipe trocou, fica", (await b.roda(ET)) === "equipe_trocou" && b.puts.length === 0);
    const c = monta([{ action_type: "contact_timezone_synced", action_payload: { para: ET }, success: true }], async () => ({}));
    ok("o lead mudou de estado depois: grava o novo", (await c.roda(ET)) === "gravado" && c.puts.length === 1);
    const d = monta([], async () => { throw new Error("422 timezone"); });
    ok("falha não derruba o turno e fica registrada", (await d.roda(null)) === "falhou" && d.linhas.length === 1 && d.linhas[0].success === false);
    const e = monta([], () => new Promise(() => {}));
    const inicio = Date.now();
    ok("Spark Leads que não responde não prende o turno", (await e.roda(null, 50)) === "falhou" && Date.now() - inicio < 1000 && e.linhas[0].success === false, { ms: Date.now() - inicio });
  }

  console.log("\n8) O que o modelo lê");
  {
    const base = {
      config: { calendar_id: "cal", preferred_time_slot: "soonest", timezone_config: { auto_detect_from_state: true }, personality: {}, data_fields: [] } as never,
      agentType: "sales_agent" as const,
      contactName: "Ana", collectedData: {}, locationName: "Alves Cury", currentDate: "Thursday", timezone: ET,
      availableSlots: "Thursday, December 17: 4:00 PM, 4:30 PM, 6:00 PM", priorTurnCount: 4,
    };
    const DUAS = ["quinta-feira, 17 de dezembro, às 4 da tarde ET", "quinta-feira, 17 de dezembro, às 6 da tarde ET"];
    const com = buildRuntimeContext({ ...base, quantoAntes: { opcoes: DUAS, antecedenciaMin: 120, ultimaOferta: null } } as never);
    ok("as 2 opções, em ordem, com a folga explicada", com.includes(`1) ${DUAS[0]}\n2) ${DUAS[1]}`) && com.includes("2 horas depois de agora") && !com.includes("ESPAÇADAS") && !com.includes("ÚLTIMA OFERTA"), com.slice(-1500));
    const lembra = (ultimaOferta: string[]) => buildRuntimeContext({ ...base, quantoAntes: { opcoes: DUAS, antecedenciaMin: 120, ultimaOferta } } as never);
    ok("a última oferta que ainda vale", lembra(["quinta-feira, 17 de dezembro, às 3 da tarde ET"]).includes("DA SUA ÚLTIMA OFERTA ainda está livre: quinta-feira, 17 de dezembro, às 3 da tarde ET. Se ele aceitar"), lembra(["x"]).slice(-1500));
    ok("a última oferta que já passou", lembra([]).includes("SUA ÚLTIMA OFERTA já saíram da lista"), lembra([]).slice(-1500));
    const horaDoLead = (timezone_config: object, extra: object = {}) => buildRuntimeContext({ ...base, collectedData: { "contact.state": "MT" }, config: { ...(base.config as object), timezone_config }, ...extra } as never).match(/Agora no timezone do lead: ([^\n]+)/)?.[1];
    const relogio = (tz: string) => new Date().toLocaleString("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: true });
    ok("'MT' do formulário não vira a hora de Montana", horaDoLead({ auto_detect_from_state: true, sync_contact_timezone: true })?.endsWith(relogio(ET)) === true && horaDoLead({ auto_detect_from_state: true })?.endsWith(relogio(MT)) === true, horaDoLead({ auto_detect_from_state: true, sync_contact_timezone: true }));
    const so1 = buildRuntimeContext({ ...base, quantoAntes: { opcoes: DUAS.slice(0, 1), antecedenciaMin: 60, ultimaOferta: null } } as never);
    ok("1 opção só", so1.includes("a única que a agenda tem") && so1.includes("1 hora depois de agora") && !so1.includes("2) "));
    const sem = buildRuntimeContext(base as never);
    const vazio = buildRuntimeContext({ ...base, quantoAntes: { opcoes: [], antecedenciaMin: 120, ultimaOferta: null } } as never);
    ok("sem opções ou sem a preferência: o texto de sempre", sem.includes("2 opções ESPAÇADAS") && sem === vazio);
    const regra = (slot: string) => buildSystemPrompt({ ...base, agentType: "recruitment_agent", config: { ...(base.config as object), preferred_time_slot: slot, objective: "qualification_and_booking" } } as never);
    ok("recrutamento: regra das mais próximas, sem 'só tarde ou noite'", regra("soonest").includes("MAIS PROXIMAS") && !regra("soonest").includes("APENAS horarios de TARDE"));
    ok("recrutamento de tarde/noite: igual a antes", regra("afternoon_evening").includes("APENAS horarios de TARDE") && !regra("afternoon_evening").includes("MAIS PROXIMAS"));
  }

  console.log("\n9) Guarda: cedo demais no relógio do lead");
  {
    const agora = et("17", "19:10");
    const slots = agendaDaBruna(agora);
    const resp = (message: string[]): AIResponse => ({ message, should_send_message: true, actions: [], internal_notes: "", collected_data: {}, conversation_status: "active" });
    const cedo = resp(["Tenho sexta-feira, 18 de dezembro, às 6 da manhã no seu horário (9 AM ET) ou às 9 da manhã no seu horário (12 PM ET). Qual prefere?"]);
    let dir = "";
    const r = await aplicarGuardasDeAgenda({
      resposta: cedo, slotsIso: slots, fusoLista: ET, fusoLead: PT, mensagemDoLead: "Moro na Califórnia", pularOferta: false, agora, quantoAntes: { ...DUAS_HORAS, jaOferecidos: [] },
      regenerar: async (d) => { dir = d; return resp(["Tenho sexta-feira, 18 de dezembro, às 9 da manhã no seu horário (12 PM ET) ou às 6 da tarde no seu horário (9 PM ET). Qual prefere?"]); },
    });
    ok("6 da manhã na Califórnia refaz, com as opções certas na diretiva", r.regenerou && dir.includes("antes das 9 da manhã") && dir.includes("(12 PM ET)") && dir.includes("(9 PM ET)"), { dir, n: r.notas });
    const r2 = await aplicarGuardasDeAgenda({
      resposta: cedo, slotsIso: slots, fusoLista: ET, fusoLead: PT, mensagemDoLead: "Só consigo bem cedo", pularOferta: false, agora, quantoAntes: { ...DUAS_HORAS, jaOferecidos: [] },
      regenerar: async () => { throw new Error("não devia refazer: o lead pediu cedo"); },
    });
    ok("o lead pediu cedo: não refaz", !r2.regenerou, r2.notas);
    const manha = await aplicarGuardasDeAgenda({
      resposta: resp(["Tenho sexta-feira, 18 de dezembro, às 9 da manhã ET ou às 6 da tarde ET. Qual prefere?"]), slotsIso: slots, fusoLista: ET, fusoLead: ET, mensagemDoLead: "Flórida", pularOferta: false, agora, quantoAntes: { ...DUAS_HORAS, jaOferecidos: [] },
      regenerar: async () => { throw new Error("não devia refazer: 9h no relógio do lead"); },
    });
    ok("9 da manhã no relógio do lead pode", !manha.regenerou, manha.notas);
    // Lead do Texas: 8 da manhã dele é 9h ET, e sexta tem 9h ET livre.
    const oito = "sexta-feira, 18 de dezembro, às 8 da manhã no seu horário (9 AM ET)";
    const refez = async (mensagemDoLead: string, jaOferecidos: string[] = []) =>
      (await aplicarGuardasDeAgenda({
        resposta: resp([`Então fica ${oito}. Me passa o seu telefone?`]), slotsIso: slots, fusoLista: ET, fusoLead: CT, mensagemDoLead, pularOferta: false, agora, quantoAntes: { ...DUAS_HORAS, jaOferecidos },
        regenerar: async () => resp(["Tenho sexta-feira, 18 de dezembro, às 9 da manhã no seu horário (10 AM ET)."]),
      })).regenerou;
    ok("8 da manhã que a IA escolheu sozinha refaz", await refez("Texas"));
    ok("8 da manhã que o lead disse fica", !(await refez("sexta às 8 pode ser, antes de eu entrar")) && !(await refez("8h tem?")) && !(await refez("só antes das 9")) && !(await refez("antes do trabalho")));
    ok("8 da manhã que já estava na mesa fica", !(await refez("pode ser", ["2026-12-18T09:00:00-05:00"])));
    ok("o lead disse outra hora: continua refazendo", await refez("às 10 tem?"));
  }

  console.log("\n10) O painel não apaga as chaves novas");
  {
    const v = updateAgentConfigSchema.safeParse({ slot_min_notice_minutes: 120, preferred_time_slot: "soonest", timezone_config: { auto_detect_from_state: true, sync_contact_timezone: true } });
    const d = v.success ? (v.data as { slot_min_notice_minutes?: number; preferred_time_slot?: string; timezone_config?: { sync_contact_timezone?: boolean } }) : null;
    ok("o validador aceita e mantém as três", d?.slot_min_notice_minutes === 120 && d.preferred_time_slot === "soonest" && d.timezone_config?.sync_contact_timezone === true, v);
    ok("acima de 2 dias é recusado", !updateAgentConfigSchema.safeParse({ slot_min_notice_minutes: 5000 }).success);
    const p = buildConfigPayload(makeSeed({ preferred_time_slot: "soonest", slot_min_notice_minutes: 120, timezone_config: { sync_contact_timezone: true }, personality: {} }), new Set()) as Record<string, unknown>;
    ok("o Salvar do painel devolve 'soonest' e não manda antecedência nem fuso (ficam como no banco)", p.preferred_time_slot === "soonest" && !("slot_min_notice_minutes" in p) && !("timezone_config" in p), Object.keys(p));
  }

  console.log(`\n${pass} ok · ${fail} falhas`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
