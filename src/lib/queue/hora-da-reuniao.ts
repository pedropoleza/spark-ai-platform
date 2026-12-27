/**
 * A hora da reunião que o lead JÁ TEM, escrita de um jeito que o modelo não erra (H156, Alves Cury,
 * 27/12/2026).
 *
 * A automação do cliente confirma e lembra com a hora no fuso do lead ("12/29/2026 10:00 AM *no seu
 * fuso horário!*"), e a lista de horários do turno está no fuso da conta ("10:00 AM ET (9:00 AM CT)").
 * O texto da hora é igual nos dois, e o modelo casa um com o outro: ao lead do Texas com reunião às 10
 * da manhã dele, respondia "às 9 da manhã no seu horário (10 AM ET)", mesmo com a reunião certa no
 * histórico. Com o Claude de produção foram 27 respostas erradas em 36, contando três redações da linha
 * do histórico.
 *
 * Duas coisas no que ele LÊ fazem o erro cair (juntas; sozinhas ainda erram, 5 e 9 em 12):
 * - a reunião escrita ao lado da lista, que é onde ele procura a hora (`textoDaReuniaoMarcada`);
 * - o fuso escrito na hora da confirmação que ele relê (`anotarHoraDaReuniao`).
 *
 * Cair não é acabar: com as duas, 5 de 50 respostas ainda diziam a hora errada. Por isso o que ele
 * ESCREVE é conferido com a reunião antes de sair (`acertarHoraDaReuniao`).
 *
 * Puro e testável: sem I/O; "agora" e os fusos entram por parâmetro.
 */

import type { ConversationTurn } from "@/lib/ai/openai-client";
import { noEstiloDe } from "@/lib/queue/conversao-fuso-guard";
import { citaAlgumDia, falaDeRecusa, horasDitas, normalizarFala, oracoes, relogioNoFuso } from "@/lib/queue/escolha-de-horario";
import { horaEmIngles, horaMinutoNoFuso, mesmoFuso, siglaDoFuso } from "@/lib/queue/lead-timezone";
import { falarHorario, fusoDoRotulo, lerDias, lerHoras, type MencaoDia, type MencaoHora } from "@/lib/queue/slot-offer-guard";

/**
 * As reuniões futuras do lead (ISO), a próxima primeiro. `nossa` é a que a IA acabou de marcar ou mudar e
 * vem na frente: por alguns minutos o CRM ainda não a devolve, ou devolve com a hora antiga (H73).
 */
export function reunioesFuturas(
  doCrm: ReadonlyArray<{ inicioIso: string }> | null | undefined,
  nossa: string | null = null,
  agora: Date = new Date(),
): string[] {
  const futura = (iso: string) => Date.parse(iso) > agora.getTime();
  const crm = (doCrm ?? [])
    .map((r) => r.inicioIso)
    .filter(futura)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return nossa && futura(nossa) ? [nossa, ...crm.filter((iso) => Date.parse(iso) !== Date.parse(nossa))] : crm;
}

/** O que vai junto da lista de horários quando o lead já tem reunião. "" = não tem. */
export function textoDaReuniaoMarcada(inicioIso: string | null, fusoConta: string, fusoLead: string | null | undefined): string {
  const quando = inicioIso ? falarHorario(inicioIso, fusoConta, fusoLead) : "";
  if (!quando) return "";
  return `ESTE LEAD JÁ TEM REUNIÃO: ${quando}. Ao confirmar, lembrar ou repetir a reunião, copie esta linha, não a lista. Não use book_appointment de novo. A lista acima só serve se ELE pedir para mudar.`;
}

/**
 * Hora como a automação escreve ("10:00 AM", sempre com os minutos) e ainda sem fuso ao lado. "10 AM"
 * e "10 da manhã" ficam de fora: são da IA ou da equipe, que já dizem de quem é a hora.
 */
const RE_HORA_DA_AUTOMACAO =
  /(?<![\d:])(\d{1,2}):([0-5]\d) ?([AP])M(?![\p{L}\d])(?!\s*\(?\s*(?:[ECMP][SD]?T|AK[SD]?T|HS?T|BRT)(?![\p{L}]))/gu;

const comMinutos = ({ h, min }: { h: number; min: number }) => `${h % 12 || 12}:${String(min).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;

/**
 * Escreve o fuso na hora da reunião que aparece nas mensagens nossas: "10:00 AM" vira "10:00 AM CT
 * (11:00 AM ET)". Quem diz de que fuso é a hora é a reunião de verdade, não o texto da automação: só
 * entra a hora que bate com ela em um dos dois relógios. Vale só para o que o modelo lê; nada é
 * reenviado nem regravado.
 */
export function anotarHoraDaReuniao(
  turnos: ConversationTurn[],
  inicioIso: string | null,
  fusoConta: string,
  fusoLead: string | null | undefined,
): ConversationTurn[] {
  if (!inicioIso || !fusoLead || mesmoFuso(fusoLead, fusoConta, new Date(inicioIso))) return turnos;
  const conta = horaMinutoNoFuso(inicioIso, fusoConta);
  const lead = horaMinutoNoFuso(inicioIso, fusoLead);
  if (!conta || !lead) return turnos;
  const anotada = (deQuem: typeof conta, fuso: string, outra: typeof conta, outroFuso: string) =>
    `${comMinutos(deQuem)} ${siglaDoFuso(fuso)} (${comMinutos(outra)} ${siglaDoFuso(outroFuso)})`;
  return turnos.map((t) => {
    if (t.role !== "assistant") return t;
    const content = t.content.replace(RE_HORA_DA_AUTOMACAO, (trecho, hh: string, mm: string, ap: string) => {
      const h = (parseInt(hh, 10) % 12) + (ap === "P" ? 12 : 0);
      const min = parseInt(mm, 10);
      if (h === lead.h && min === lead.min) return anotada(lead, fusoLead, conta, fusoConta);
      if (h === conta.h && min === conta.min) return anotada(conta, fusoConta, lead, fusoLead);
      return trecho;
    });
    return content === t.content ? t : { ...t, content };
  });
}

// ---------------------------------------------------------------------------
// O que ele escreve
// ---------------------------------------------------------------------------

/** Uma reunião e os relógios em que se fala dela. */
export interface ReuniaoNoRelogio {
  iso: string;
  fusoLista: string;
  fusoLead: string | null;
  agora: Date;
}

const relogiosDe = (r: ReuniaoNoRelogio): string[] => (r.fusoLead ? [r.fusoLista, r.fusoLead] : [r.fusoLista]);

/** O dia dito é o desta reunião, no relógio da conta ou no do lead? Data ambígua ("01/04") vale nas duas ordens. */
export function ehODiaDaReuniao(d: MencaoDia, r: ReuniaoNoRelogio): boolean {
  return relogiosDe(r).some((tz) => {
    const [dela, hoje] = [relogioNoFuso(new Date(r.iso), tz), relogioNoFuso(r.agora, tz)];
    if (d.data) return (d.data.d === dela.d && d.data.m === dela.m) || (d.data.d === dela.m && d.data.m === dela.d);
    const dia = Date.UTC(dela.y, dela.m - 1, dela.d);
    if (d.diaSemana !== null) return d.diaSemana === new Date(dia).getUTCDay();
    return d.relativo === Math.round((dia - Date.UTC(hoje.y, hoje.m - 1, hoje.d)) / 86_400_000);
  });
}

/** A hora dita é a desta reunião? `fuso` é o escrito ao lado dela; sem nenhum, vale qualquer um dos relógios. */
export function ehAHoraDaReuniao(x: Pick<MencaoHora, "leituras" | "min">, r: ReuniaoNoRelogio, fuso: string | null = null): boolean {
  return (fuso ? [fuso] : relogiosDe(r)).some((tz) => {
    const hm = horaMinutoNoFuso(r.iso, tz);
    return !!hm && x.leituras.includes(hm.h) && x.min === hm.min;
  });
}

/** Minúsculas e sem acento: só para procurar palavras. */
const plano = (t: string): string => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// "está marcada", "te vejo", "até terça", "sua reunião é": a frase fala da reunião que existe.
const RE_JA_MARCADA =
  /\b(?:marcad|agendad|confirmad|combinad|fechad)[oa]s?\b|\bte (?:vej|esper|encontr|aguard)\w*|\ba gente se (?:ve|fala)\b|\bnos vemos\b|\bate (?:la|logo|hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|dia)\b|\b(?:reuniao|conversa|encontro|chamada|call|zoom) (?:e|eh|sera|esta|ficou|fica|continua|segue)\b|\btem (?:uma |a |sua )?(?:reuniao|conversa|encontro)\b/;
// Outro horário na mesa, ou a mudança dada como feita (quem cuida disso é a guarda 4).
const RE_OUTRO_HORARIO =
  /\b(?:tenho|temos|tem|consigo|consegue|posso|podemos|pode ser|da para|que tal|prefer\w*|opc\w*|disponiv\w*|livres?|vagas?|encaix\w*|funciona|remarc\w*|reagend\w*|mud(?:ei|ou|amos)|transferi\w*|adiei|adiad[oa])\b/;
// A frase conta a mudança, ou a hora antiga ("estava marcada para as 12").
const RE_MUDOU = /\b(?:remarc\w*|reagend\w*|mud(?:ei|ou|amos)|transferi\w*|adiei|adiad[oa]|estava|tava|era)\b/;
const RE_PERGUNTA_HORARIO =
  /\b(?:qual (?:fica|deles|dos|das|dia|horario|funciona|prefere|e melhor|seria)|prefere|preferir|fica (?:bom|boa|melhor)|funciona|pode ser|serve|encaixa|(?:posso|vamos) (?:confirmar|marcar|agendar|deixar))\b[^?]*\?/;
// Hora de outra coisa: o lembrete, a ligação da equipe, até quando dura.
const RE_OUTRO_ASSUNTO = /\b(?:lembr\w*|avis\w*|mand\w*|envi\w*|lig(?:o|ar|amos|a|acao)|retorn\w*|respond\w*|cheg\w*|atend\w*|agora)\b/;
const RE_INTERVALO = /(?:\b(?:ate|antes|depois|termina|acaba|a partir)(?: d?as?)?,?|\bdas? \d{1,2}(?:[:h]\d{0,2})?(?: d[ae] (?:manha|tarde|noite))?)\s*$/;
const RE_SO_CONFIRMA = /\b(?:certo|ok|combinado|fechado|ne|ta|tudo bem|beleza)\s*\?+\s*$/;

const RE_QUER_MUDAR =
  /\b(?:re ?marc\w*|re ?agend\w*|mud(?:ar|a|o|amos)|troc(?:ar|a|o)|adi(?:ar|a)|antecip\w*|transfer\w*|alter(?:ar|a)|outr[oa]s? (?:hora|horario|dia|data)|mais (?:cedo|tarde))\b/;
const RE_PEDE =
  /\b(?:pode|posso|podemos|poderia|da para|daria|tem|teria|consegue|consigo|prefiro|preferia|quero|queria|gostaria|melhor|passa\w*|marcar?|agendar?|bora|vamos)\b/;

/** O lead disse que não vai ou que quer mudar? */
const querMudar = (mensagem: string): boolean => falaDeRecusa(mensagem) || RE_QUER_MUDAR.test(normalizarFala(mensagem));

/** O lead pediu ESTA hora? "É 10 ou 11?" pergunta pela reunião; "pode ser às 3?" e "3 da tarde" pedem. A hora da própria reunião não é pedido. */
function leadPediuAHora(mensagem: string, x: MencaoHora, r: ReuniaoNoRelogio): boolean {
  return oracoes(normalizarFala(mensagem)).some(
    (o) =>
      !/\bagora\b/.test(o.texto) &&
      horasDitas(o.texto).some((h) => h.leituras.some((l) => x.leituras.includes(l)) && !ehAHoraDaReuniao(h, r)) &&
      (!mensagem.includes("?") || RE_PEDE.test(o.texto)),
  );
}

interface HoraRotulada extends MencaoHora {
  fuso: string | null;
}

/** Cada hora da frase com o fuso escrito ao lado dela. "às 9 (10 AM ET)": a que não diz é a do lead. */
function horasComRotulo(frase: string, { fusoLista, fusoLead, agora }: Omit<ReuniaoNoRelogio, "iso">): HoraRotulada[] {
  const horas: HoraRotulada[] = lerHoras(frase).map((x, i, todas) => ({ ...x, fuso: fusoDoRotulo(frase.slice(x.fim, todas[i + 1]?.inicio), fusoLead) }));
  const daConta = (h?: HoraRotulada) => !!h?.fuso && mesmoFuso(h.fuso, fusoLista, agora);
  return horas.map((h, i) => {
    if (h.fuso || !fusoLead) return h;
    const abre = daConta(horas[i + 1]) && /^\s*\(\s*$/.test(frase.slice(h.fim, horas[i + 1].inicio));
    const dentro = daConta(horas[i - 1]) && /\(\s*$/.test(frase.slice(horas[i - 1].fim, h.inicio));
    return abre || dentro ? { ...h, fuso: fusoLead } : h;
  });
}

export interface AcertoInput extends Omit<ReuniaoNoRelogio, "iso"> {
  /** As reuniões futuras do lead (ISO). */
  reunioes: readonly string[];
  mensagemDoLead: string;
}

/**
 * Acerta a hora da reunião que o lead já tem quando a resposta diz outra. Só mexe em frase que AFIRMA a
 * reunião, no dia dela: oferta, pergunta, hora que o lead pediu, lembrete e duração ficam como estão, e
 * com o lead querendo mudar nada é tocado. O pior caso é dizer ao lead a hora que está na agenda.
 */
export function acertarHoraDaReuniao(bolhas: readonly string[], input: AcertoInput): { messages: string[]; correcoes: string[] } {
  const { fusoLista, agora, mensagemDoLead } = input;
  const reunioes = input.reunioes.map((iso): ReuniaoNoRelogio => ({ iso, fusoLista, agora, fusoLead: input.fusoLead }));
  const correcoes: string[] = [];
  if (reunioes.length === 0 || querMudar(mensagemDoLead)) {
    return { messages: [...bolhas], correcoes };
  }
  const perguntaHorario = bolhas.some((b) => RE_PERGUNTA_HORARIO.test(plano(b)));

  const messages = bolhas.map((original) => {
    // "9 a.m.": o ponto quebraria a frase no meio da hora.
    const b = original.replace(/(\d\s*[ap])\.\s?m\.?(?![\p{L}])/giu, "$1m");
    const trocas: Array<{ ini: number; fim: number; novo: string }> = [];
    for (const f of b.matchAll(/[^.!?\n]+[.!?]*/g)) {
      const frase = f[0];
      if (frase.includes("?") && !RE_SO_CONFIRMA.test(plano(frase))) continue;
      const horas = horasComRotulo(frase, input);
      const dias = lerDias(frase);
      const noDia = reunioes.filter((r) => dias.every((d) => ehODiaDaReuniao(d, r)));
      if (horas.length === 0 || noDia.length !== 1) continue;
      const [reuniao] = noDia;
      // Duas horas no mesmo relógio: é uma lista, não a reunião.
      const porRelogio = new Map<string, Set<string>>();
      for (const h of horas) porRelogio.set(h.fuso ?? "", (porRelogio.get(h.fuso ?? "") ?? new Set()).add(`${h.leituras}:${h.min}`));
      if ([...porRelogio.values()].some((s) => s.size > 1)) continue;

      const erradas = horas
        .filter((h) => !ehAHoraDaReuniao(h, reuniao, h.fuso))
        .map((h) => ({ h, antes: plano(frase.slice(0, h.inicio)) }))
        .map((x) => ({ ...x, afirma: RE_JA_MARCADA.test(x.antes) }));
      // Basta uma ser de outra coisa para a frase inteira ficar: trocar só a outra daria "às 9 (11 AM ET)".
      const deOutraCoisa = erradas.some(
        ({ h, antes, afirma }) =>
          RE_INTERVALO.test(antes) ||
          leadPediuAHora(mensagemDoLead, h, reuniao) ||
          (!afirma && (RE_OUTRO_ASSUNTO.test(antes) || RE_OUTRO_HORARIO.test(plano(frase)) || perguntaHorario)),
      );
      if (deOutraCoisa || RE_MUDOU.test(plano(frase))) continue;
      const temRotulo = horas.some((h) => h.fuso);
      for (const { h, afirma } of erradas) {
        // Sem fuso escrito em lugar nenhum da frase, só a que fala mesmo da reunião; com fuso, a solta é duração.
        if (!h.fuso && (temRotulo || !afirma)) continue;
        const fuso = h.fuso ?? reuniao.fusoLead ?? fusoLista;
        const certa = horaMinutoNoFuso(reuniao.iso, fuso);
        const daConta = horaMinutoNoFuso(reuniao.iso, fusoLista);
        if (!certa || !daConta) continue;
        const escrita = frase.slice(h.inicio, h.fim);
        const outroRelogio = !h.fuso && !mesmoFuso(fuso, fusoLista, new Date(reuniao.iso));
        const nova = noEstiloDe(escrita, certa) + (outroRelogio ? ` no seu horário (${horaEmIngles(daConta.h, daConta.min)} ${siglaDoFuso(fusoLista)})` : "");
        // "ao meio-dia" vira "às 11 da manhã"
        const ao = /(?<![\p{L}])ao\s+$/iu.exec(frase.slice(0, h.inicio));
        trocas.push({ ini: f.index! + h.inicio - (ao?.[0].length ?? 0), fim: f.index! + h.fim, novo: (ao ? "às " : "") + nova });
        correcoes.push(`"${escrita}" não é a hora da reunião dele: "${nova}"`);
      }
    }
    if (trocas.length === 0) return original;
    return trocas.sort((a, z) => z.ini - a.ini).reduce((t, { ini, fim, novo }) => t.slice(0, ini) + novo + t.slice(fim), b);
  });
  return { messages, correcoes };
}

/** O lead falou de outro dia ou de outra hora, e não desta reunião? */
function falouDeOutra(mensagem: string, r: ReuniaoNoRelogio): boolean {
  const partes = oracoes(normalizarFala(mensagem)).map((o) => o.texto);
  const dias = lerDias(mensagem);
  const outroDia = dias.length > 0 ? dias.some((d) => !ehODiaDaReuniao(d, r)) : partes.some(citaAlgumDia);
  return outroDia || partes.some((o) => !/\bagora\b/.test(o) && horasDitas(o).some((h) => !ehAHoraDaReuniao(h, r)));
}

/**
 * "Está marcada" é verdade neste texto sem agendar nada agora? É quando o lead já tem a reunião e o dia e a
 * hora ditos são os dela. Sem hora no texto ("tá confirmado!"), só se ele não falou de mudar nem de outro
 * horário: aí o "confirmado" seria o do pedido dele.
 */
export function confirmaReuniaoQueExiste(texto: string, input: AcertoInput): boolean {
  const { fusoLista, fusoLead, agora, mensagemDoLead } = input;
  const horas = horasComRotulo(texto, input);
  const dias = lerDias(texto);
  return input.reunioes.some((iso) => {
    const r: ReuniaoNoRelogio = { iso, fusoLista, fusoLead, agora };
    if (!horas.every((h) => ehAHoraDaReuniao(h, r, h.fuso)) || !dias.every((d) => ehODiaDaReuniao(d, r))) return false;
    return horas.length > 0 || !(querMudar(mensagemDoLead) || falouDeOutra(mensagemDoLead, r));
  });
}
