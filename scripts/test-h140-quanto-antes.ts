/**
 * H140 (Alves Cury, 17/12/2026): reunião o quanto antes com 2 horas de antecedência, e o fuso
 * do lead gravado no contato para a confirmação do cliente sair na hora dele.
 * Rodar: npx tsx scripts/test-h140-quanto-antes.ts
 */
import { antecedenciaMinima, filtrarAntecedencia, ofereceQuantoAntes, opcoesMaisProximas } from "@/lib/queue/quanto-antes";
import { estadoColetado, fusoParaGravar, fusoPeloEstado, gravaFusoNoContato, gravarFusoDoContato } from "@/lib/queue/fuso-do-contato";
import { fusoDoEstado, fusoDoEstadoComCadastro, fusoNaFalaDoLead, mesmoRelogioOAnoTodo } from "@/lib/queue/lead-timezone";
import { horariosJaOferecidos, ofertaDeterministica, opcoesFaladas } from "@/lib/queue/slot-offer-guard";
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
  mesma("como se fala com o lead (ET)", opcoesFaladas(agendaDaBruna(et("17", "10:00")), ET, null, { agora: et("17", "10:00"), ...DUAS_HORAS }), ["quinta-feira, 17 de dezembro, às 1 da tarde ET", "quinta-feira, 17 de dezembro, às 6 da noite ET"]);
  {
    const ct = opcoesFaladas(agendaDaBruna(et("17", "10:00")), ET, CT, { agora: et("17", "10:00"), ...DUAS_HORAS });
    ok("lead do Texas: hora dele primeiro, ET entre parênteses", ct[0].includes("meio-dia no seu horário (1 PM ET)") || ct[0].includes("12 da tarde no seu horário (1 PM ET)"), ct);
  }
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
  }
  ok("12/05 é 5 de dezembro", deDataAmericana("hoje, 12/05, às 2 da tarde") === "hoje, 5 de dezembro, às 2 da tarde", deDataAmericana("hoje, 12/05, às 2 da tarde"));
  ok("data com ano, 24/7 e 17/12 ficam", deDataAmericana("em 12/17/2026, 24/7, dia 17/12") === "em 12/17/2026, 24/7, dia 17/12", deDataAmericana("em 12/17/2026, 24/7, dia 17/12"));

  console.log("\n5) Que fuso vai para o contato");
  const gravar = (p: Partial<Parameters<typeof fusoParaGravar>[0]>) => fusoParaGravar({ estadoDoTurno: "", fusoDaConversa: null, conversaPorEstado: false, agendando: false, fusoDoCadastro: null, ...p });
  mesma("lead disse Texas, contato sem fuso", gravar({ estadoDoTurno: "Texas" }), { tz: CT, origem: "Texas", anterior: null });
  ok("contato já no mesmo fuso: nada a fazer", gravar({ estadoDoTurno: "Texas", fusoDoCadastro: CT }) === null && gravar({ estadoDoTurno: "Texas", fusoDoCadastro: "US/Central" }) === null);
  mesma("lead de Utah com o contato em ET: troca", gravar({ estadoDoTurno: "Utah", fusoDoCadastro: ET }), { tz: MT, origem: "Utah", anterior: ET });
  ok("Arizona não é Colorado (horário de verão)", gravar({ estadoDoTurno: "Arizona", fusoDoCadastro: MT })?.tz === AZ && !mesmoRelogioOAnoTodo(AZ, MT));
  ok("Flórida em ET também é gravada (contato de outro lugar viajou)", gravar({ estadoDoTurno: "Flórida", fusoDoCadastro: PT })?.tz === ET);
  ok("Pensacola: estado de dois fusos, o do cadastro fica", gravar({ estadoDoTurno: "Flórida", fusoDoCadastro: CT }) === null && fusoDoEstadoComCadastro("FL", CT)?.tz === CT);
  ok("mas Flórida não vira Pacífico", fusoDoEstadoComCadastro("Florida", PT)?.tz === ET);
  ok("El Paso é fuso da montanha", fusoDoEstado("El Paso, Texas")?.tz === MT && fusoNaFalaDoLead("moro em El Paso")?.tz === MT && fusoDoEstado("Austin, Texas")?.tz === CT);
  ok("estado dito antes na conversa vale em qualquer turno", gravar({ fusoDaConversa: { tz: CT, origem: "Texas" }, conversaPorEstado: true })?.tz === CT);
  ok("lugar citado de passagem só vale quando agenda", gravar({ fusoDaConversa: { tz: CT, origem: "Texas" } }) === null && gravar({ fusoDaConversa: { tz: CT, origem: "Texas" }, agendando: true })?.tz === CT);
  ok("o estado dito agora vence o da conversa", gravar({ estadoDoTurno: "California", fusoDaConversa: { tz: ET, origem: "FL" }, conversaPorEstado: true })?.tz === PT);
  ok("sem estado e sem conversa: nada", gravar({}) === null && gravar({ agendando: true }) === null);
  ok("fuso inválido no cadastro não derruba", gravar({ estadoDoTurno: "Texas", fusoDoCadastro: "Nada/Disso" })?.tz === CT);

  console.log("\n6) O dito na conversa vale mais que o cadastro");
  const pelo = (dito: string, doCadastro: string, fusoDoCadastro: string | null = null) => fusoPeloEstado({ dito, doCadastro, fusoDoCadastro })?.tz ?? null;
  ok("disse Texas, cadastro FL", pelo("Texas", "FL") === CT);
  ok("não disse, cadastro TX", pelo("", "TX") === CT);
  ok("sigla que é estado do Brasil no formulário não decide", pelo("", "MT") === null && pelo("", "AL") === null && pelo("", "MS") === null && pelo("", "PR") === null && pelo("", "SP") === null);
  ok("dita pelo lead, vale", pelo("AL", "") === CT && pelo("Montana", "MT") === MT);
  ok("estado ilegível cai no cadastro", pelo("sim", "TX") === CT);
  ok("as chaves que os agentes usam", estadoColetado({ state: "TX" }) === "TX" && estadoColetado({ estado_onde_mora: "Utah" }) === "Utah" && estadoColetado({ "contact.state": "FL" }) === "" && estadoColetado(null) === "");
  ok("só com a chave ligada", gravaFusoNoContato({ timezone_config: { sync_contact_timezone: true } }) && !gravaFusoNoContato({ timezone_config: {} }) && !gravaFusoNoContato({}) && !gravaFusoNoContato(null));

  console.log("\n7) A gravação no contato");
  {
    type Linha = { action_type: string; action_payload: { para?: string }; success: boolean };
    const monta = (antes: Linha[], put: () => Promise<unknown>) => {
      const puts: Array<{ url: string; corpo: unknown }> = [];
      const linhas: Linha[] = [];
      const filtro = { select: () => filtro, eq: () => filtro, order: () => filtro, limit: async () => ({ data: antes.slice(0, 1) }) };
      const supabase = { from: () => ({ ...filtro, insert: async (l: Linha) => { linhas.push(l); return { error: null }; } }) };
      const ghlClient = { put: async (url: string, corpo: unknown) => { puts.push({ url, corpo }); return put(); } };
      return { puts, linhas, roda: (anterior: string | null) => gravarFusoDoContato({ supabase: supabase as never, ghlClient: ghlClient as never, agentId: "a", locationId: "l", contactId: "c1", conversationId: "v", alvo: { tz: CT, origem: "Texas", anterior } }) };
    };
    const a = monta([], async () => ({}));
    ok("grava e registra", (await a.roda(null)) === "gravado" && a.puts.length === 1 && a.puts[0].url === "/contacts/c1" && JSON.stringify(a.puts[0].corpo) === `{"timezone":"${CT}"}` && a.linhas[0].action_type === "contact_timezone_synced" && a.linhas[0].success, a);
    const b = monta([{ action_type: "contact_timezone_synced", action_payload: { para: CT }, success: true }], async () => ({}));
    ok("a IA já gravou este e o contato hoje tem outro: a equipe trocou, fica", (await b.roda(ET)) === "equipe_trocou" && b.puts.length === 0);
    const c = monta([{ action_type: "contact_timezone_synced", action_payload: { para: ET }, success: true }], async () => ({}));
    ok("o lead mudou de estado depois: grava o novo", (await c.roda(ET)) === "gravado" && c.puts.length === 1);
    const d = monta([], async () => { throw new Error("422 timezone"); });
    ok("falha não derruba o turno e fica registrada", (await d.roda(null)) === "falhou" && d.linhas.length === 1 && d.linhas[0].success === false);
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
    const com = buildRuntimeContext({ ...base, quantoAntes: { opcoes: DUAS, antecedenciaMin: 120 } } as never);
    ok("as 2 opções, em ordem, com a folga explicada", com.includes(`1) ${DUAS[0]}\n2) ${DUAS[1]}`) && com.includes("2 horas depois de agora") && !com.includes("ESPAÇADAS"), com.slice(-1500));
    const so1 = buildRuntimeContext({ ...base, quantoAntes: { opcoes: DUAS.slice(0, 1), antecedenciaMin: 60 } } as never);
    ok("1 opção só", so1.includes("a única que a agenda tem") && so1.includes("1 hora depois de agora") && !so1.includes("2) "));
    const sem = buildRuntimeContext(base as never);
    const vazio = buildRuntimeContext({ ...base, quantoAntes: { opcoes: [], antecedenciaMin: 120 } } as never);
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
      resposta: cedo, slotsIso: slots, fusoLista: ET, fusoLead: PT, mensagemDoLead: "Moro na Califórnia", pularOferta: false, agora, quantoAntes: DUAS_HORAS,
      regenerar: async (d) => { dir = d; return resp(["Tenho sexta-feira, 18 de dezembro, às 9 da manhã no seu horário (12 PM ET) ou às 6 da tarde no seu horário (9 PM ET). Qual prefere?"]); },
    });
    ok("6 da manhã na Califórnia refaz, com as opções certas na diretiva", r.regenerou && dir.includes("antes das 9 da manhã") && dir.includes("(12 PM ET)") && dir.includes("(9 PM ET)"), { dir, n: r.notas });
    const r2 = await aplicarGuardasDeAgenda({
      resposta: cedo, slotsIso: slots, fusoLista: ET, fusoLead: PT, mensagemDoLead: "Só consigo bem cedo", pularOferta: false, agora, quantoAntes: DUAS_HORAS,
      regenerar: async () => { throw new Error("não devia refazer: o lead pediu cedo"); },
    });
    ok("o lead pediu cedo: não refaz", !r2.regenerou, r2.notas);
    const manha = await aplicarGuardasDeAgenda({
      resposta: resp(["Tenho sexta-feira, 18 de dezembro, às 9 da manhã ET ou às 6 da tarde ET. Qual prefere?"]), slotsIso: slots, fusoLista: ET, fusoLead: ET, mensagemDoLead: "Flórida", pularOferta: false, agora, quantoAntes: DUAS_HORAS,
      regenerar: async () => { throw new Error("não devia refazer: 9h no relógio do lead"); },
    });
    ok("9 da manhã no relógio do lead pode", !manha.regenerou, manha.notas);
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
