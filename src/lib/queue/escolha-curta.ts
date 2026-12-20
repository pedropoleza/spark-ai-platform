/**
 * "A primeira": qual dos horários da nossa oferta o lead escolheu (H142, Alves Cury, 19/12/2026).
 *
 * Medido no laboratório em 17/12, com a reunião o quanto antes ligada: em 5 de 13 conversas o lead
 * respondeu "a primeira" e a IA perguntou de novo qual dos dois, ou se aquele horário funcionava. No
 * mesmo turno o modelo lia a escolha e a ordem de oferecer as 2 opções mais próximas, e oferecia.
 * A posição é um fato do texto: aponta para um horário da última oferta, na ordem em que ele leu.
 *
 * Só resolve a fala que é escolha e mais nada ("pode ser a primeira, obrigada"). Dia, hora, recusa,
 * dúvida ou qualquer palavra fora disso continua com o modelo, que já entende bem essas.
 *
 * Puro e testável: sem I/O.
 */

import { citaAlgumDia, horasDitas, normalizarFala, oracoes, relogioNoFuso, semMarcadores } from "@/lib/queue/escolha-de-horario";

/** A nossa oferta, na ordem em que foi dita. `null` na posição de um horário que já saiu da agenda. */
export interface OfertaNaMesa {
  opcoes: ReadonlyArray<string | null>;
  /** Está na nossa última fala, que não pergunta mais nada: um "pode ser" responde a ela. */
  recente: boolean;
}

/** `iso: null` = escolheu um horário que já saiu da agenda. */
export interface EscolhaDoLead {
  iso: string | null;
}

type Posicao = "primeira" | "segunda" | "ultima" | "mais_cedo" | "mais_tarde";

/** Palavras que acompanham a escolha sem mudar o que ela diz. Fora desta lista, quem lê é o modelo. */
const ENFEITE = new Set(
  (
    "a o as os um uma e eh de da do das dos na no em para por com que se eu mim voce voces gente entre dois duas " +
    "isso esse essa este esta mesmo mesma sim ss ok okay okey oki claro ta certo certinho beleza blz bora vamos vou " +
    "pode podemos poderia ser seria sera fica ficar fico ficaria quero queria gostaria prefiro preferia escolho acho entao melhor " +
    "opcao opcoes muito horario horarios data reuniao conversa marca marcar marque marcado agenda agendar agende agendado " +
    "confirma confirmar confirme confirmado reserva reservar fechado fechou combinado perfeito perfeita otimo otima bom boa " +
    "legal show maravilha joia tudo bem tranquilo funciona serve consigo favor gentileza obrigado obrigada obg"
  ).split(" "),
);

/** "Obrigada" sozinha não aceita nada; "pode ser" aceita. */
const ACEITE =
  /\b(?:sim|ss|ok|okay|okey|oki|claro|pode|podemos|isso|ess[ea]|est[ea]|fechado|fechou|combinado|perfeit[oa]|otim[oa]|beleza|blz|bora|vamos|quero|certo|certinho|confirm\w*|marca\w*|marque|agend\w*|reserv\w*|serve|funciona|consigo|show|joia|maravilha)\b|[👍👌✅🙌🤝]/u;

/** Oração que só agradece ou pede por favor: não muda a escolha, nem aceita nada sozinha. */
const CORTESIA = /^\W*(?:(?:muito|mt|mto|desde|ja|eu|que|por)\s+)*(?:obrigad[oa]|obg|agradeco|valeu|favor|gentileza)\W*$/;

const POSICOES: Array<[Posicao, RegExp]> = [
  ["mais_cedo", /\b(?:o|a|opcao|horario)\s+mais\s+(?:cedo|proxim[oa]|perto)\b/g],
  ["mais_tarde", /\b(?:o|a|opcao|horario)\s+mais\s+tarde\b/g],
  ["primeira", /\bprimeir[oa]\b|\b1\s?[ªº]|\b1[ao]\b|\b1\s+opcao\b|\b(?:opcao|numero)\s+(?:1|uma?)\b/g],
  // "segunda" sem artigo é o dia da semana ("pode ser segunda"), e fica com o modelo.
  ["segunda", /\bsegundo\b|\bsegunda\s+opcao\b|\b(?:a|essa|esta)\s+segunda\b(?!\s+feira)|\b2\s?[ªº]|\b2[ao]\b|\b2\s+opcao\b|\b(?:opcao|numero)\s+(?:2|dois|duas)\b/g],
  ["ultima", /\bultim[oa]\b/g],
];
/** "Primeiro eu quero saber o preço": sem artigo, nome nem número, no meio de outra fala, é advérbio. */
const APONTA = /\b(?:o|a|no|na|do|da|pro|pra|ess[ea]|est[ea]|opcao|horario|numero|reuniao)\b|\d/;
/** Frase que parou no meio ("a última é no"): o resto vem na próxima mensagem. */
const PELA_METADE = /\b(?:a|o|as|os|um|uma|e|de|da|do|das|dos|na|no|em|para|por|com|que|se|entre)\W*$/;
/** Formas de dizer a 2ª que não se confundem com a segunda-feira. */
const SEGUNDA_CLARA = /\bsegundo\b|\bsegunda\s+opcao\b|\b2/;

/** A oração é só uma escolha? Devolve a posição, "aceite" ("pode ser") ou null (diz mais alguma coisa). */
function lerOracao(oracao: string): Posicao | "aceite" | null {
  if (PELA_METADE.test(oracao)) return null;
  let resto = oracao.replace(/[^\p{L}\p{N}ªº\s]/gu, " ").replace(/\s+/g, " ");
  const achadas: Posicao[] = [];
  for (const [posicao, re] of POSICOES) {
    resto = resto.replace(re, () => {
      if (!achadas.includes(posicao)) achadas.push(posicao);
      return " ";
    });
  }
  if (resto.split(/\s+/).some((p) => p && !ENFEITE.has(p))) return null;
  if (achadas.length > 0) return achadas.length === 1 ? achadas[0] : null;
  return ACEITE.test(oracao) ? "aceite" : null;
}

/**
 * O horário que o lead escolheu respondendo à nossa oferta; null = não é uma escolha clara, e o
 * turno segue como sempre.
 */
export function escolhaDoLead(
  mensagem: string,
  mesa: OfertaNaMesa | null,
  fusos: { fusoLista: string; fusoLead?: string | null },
): EscolhaDoLead | null {
  if (!mesa || mesa.opcoes.length === 0) return null;
  const { opcoes } = mesa;
  const partes = oracoes(normalizarFala(semMarcadores(mensagem))).filter((p) => !CORTESIA.test(p.texto));
  if (partes.length === 0 || partes.some((p) => p.recusa || p.hesita)) return null;

  const lidas = partes.map((p) => lerOracao(p.texto));
  // O resto da fala pode ser conversa ("vai ser por Zoom?"), mas não outro dia, outra hora ou "nenhum".
  const outras = partes.filter((_, i) => lidas[i] === null).map((p) => p.texto);
  if (outras.some((o) => citaAlgumDia(o) || horasDitas(o).length > 0 || /\b(?:outr[oa]s?|nenhum\w*|qualquer)\b/.test(o))) return null;

  const posicoes = [...new Set(lidas.filter((l): l is Posicao => l !== null && l !== "aceite"))];
  if (posicoes.length > 1) return null;
  if (posicoes.length === 0) {
    const soAceitou = outras.length === 0 && lidas.includes("aceite");
    return soAceitou && mesa.recente && opcoes.length === 1 ? { iso: opcoes[0] } : null;
  }

  const posicao = posicoes[0];
  if (outras.length > 0 && !partes.some((p, i) => lidas[i] === posicao && APONTA.test(p.texto))) return null;
  if (posicao === "mais_cedo" || posicao === "mais_tarde") {
    const livres = opcoes.filter((o): o is string => o !== null).sort((a, b) => Date.parse(a) - Date.parse(b));
    if (livres.length < opcoes.length) return null; // uma já saiu: não dá para saber qual era a mais cedo
    return { iso: posicao === "mais_cedo" ? livres[0] : livres[livres.length - 1] };
  }
  const i = posicao === "primeira" ? 0 : posicao === "segunda" ? 1 : opcoes.length - 1;
  if (i >= opcoes.length) return null;
  if (posicao === "segunda" && !partes.some((p) => SEGUNDA_CLARA.test(p.texto))) {
    // "A segunda" também é segunda-feira: só vale a posição se nenhuma opção cair nesse dia ou se for ela mesma.
    const caiNaSegunda = (iso: string | null) =>
      !!iso &&
      [fusos.fusoLista, fusos.fusoLead].some((tz) => {
        if (!tz) return false;
        const r = relogioNoFuso(new Date(iso), tz);
        return new Date(Date.UTC(r.y, r.m - 1, r.d)).getUTCDay() === 1;
      });
    if (opcoes.some(caiNaSegunda) && !caiNaSegunda(opcoes[i])) return null;
  }
  return { iso: opcoes[i] };
}

// Data de nascimento não é dia de reunião ("15 de setembro de 68", "01/21/1963", "ago/28/1990").
const NASCIMENTO =
  /\b(?:dia\s+)?(?:(?:[a-z]{3,9}|\d{1,2})[\s\/.,-]*(?:de\s+)?(?:[a-z]{3,9}|\d{1,2})[\s\/.,-]*(?:de\s+)?(?:19\d{2}|20(?:[01]\d|2[0-5]))|\d{1,2}\s+de\s+[a-z]{4,9}\s+de\s+\d{2})\b/g;

const RE_FALA_DE_HORARIO =
  /\b(?:horarios?|horas?|agenda\w*|quando|dia|semana|cedo|manha|tarde|noite|meio[ -]?dia|almoco|marca\w*|re ?marc\w*|re ?agend\w*|encaix\w*|disponiv\w*|disponibilidade|livre|folga)\b/;

/** O lead falou de quando pode conversar (dia, hora, período, agenda)? */
export function falaDeHorario(mensagem: string): boolean {
  const t = normalizarFala(semMarcadores(mensagem)).replace(NASCIMENTO, " ");
  return RE_FALA_DE_HORARIO.test(t) || citaAlgumDia(t) || horasDitas(t).length > 0;
}

const RE_PERGUNTA_DE_HORARIO =
  /\b(?:horarios?|quando|(?:que|qual|melhor|outro) dia|op(?:cao|coes)|d[oa]s d(?:ois|uas)|prefer\w*|funciona\w*|encaix\w*|confirm\w*|reserv\w*|marc[ao]\w*|agend\w*|fica (?:bom|boa|melhor)|serve|da certo|pode ser)\b/;
const RE_PEDE_DADO =
  /\b(?:e ?-?mail|nome|sobrenome|telefone|numero|whatsapp|celular|estado|cidade|nascimento|nasceu|idade|anos|fuma\w*|endereco|social|permit|autorizacao|trabalha\w*|profissao)\b/;

/** A nossa frase pergunta ou oferece QUANDO conversar? Pedir nome, e-mail ou estado não é isso. */
export function perguntaDeHorario(frase: string): boolean {
  const t = normalizarFala(frase);
  if (RE_PEDE_DADO.test(t)) return false;
  return RE_PERGUNTA_DE_HORARIO.test(t) || citaAlgumDia(t) || horasDitas(t).length > 0;
}

/** As perguntas de um texto nosso. */
export const perguntasDe = (texto: string): string[] => String(texto ?? "").match(/[^.!?\n]*\?/g) ?? [];

/**
 * A oferta ainda está valendo para a resposta de agora? Ela tem que estar na nossa última fala, ou
 * na anterior quando a última só continuou o assunto ("É por Zoom! Qual dos dois fica melhor?").
 */
export function ofertaNaMesa(
  dita: { opcoes: ReadonlyArray<string | null>; fala: number } | null,
  nossasFalas: ReadonlyArray<{ texto: string }>,
): OfertaNaMesa | null {
  if (!dita || dita.fala > 1) return null;
  const perguntas = perguntasDe(nossasFalas[0]?.texto ?? "");
  const soHorario = perguntas.every(perguntaDeHorario);
  if (dita.fala === 1 && !soHorario) return null;
  return { opcoes: dita.opcoes, recente: dita.fala === 0 && soHorario && perguntas.length <= 1 };
}
