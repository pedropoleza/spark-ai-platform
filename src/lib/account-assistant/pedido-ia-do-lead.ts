/**
 * O que o rep pediu sobre a IA de atendimento de um lead (H153): parar ou voltar, e com quem.
 *
 * Módulo PURO: a tool `resume_lead_ai` e o coherence-gate leem a mesma fala do mesmo jeito.
 */
import { deburr, looksLikePhone, nameScore, nameTokens, phoneDigits, phoneSuffixScore, tokenSim } from "./contact-resolver/normalize";

export interface AvisoDePausa {
  contactId: string;
  nome: string | null;
  texto: string;
  em: string;
}

export type LeadDoAviso =
  | { tipo: "achou"; contactId: string; nome: string | null }
  | { tipo: "varios"; opcoes: AvisoDePausa[] }
  | { tipo: "nenhum" };

/** Sem nome, só vale o aviso recente: "retoma a IA" fala do que acabou de chegar. */
const JANELA_SEM_NOME_MS = 24 * 60 * 60 * 1000;

// As duas travas abaixo leem a fala do rep porque, no laboratório de 27/12/2026, o modelo reserva (gpt-4.1)
// religou um lead que ninguém citou e chamou esta tool para "PAUSA a IA com a Marilze".
const RELIGA =
  /\b(?:retom\w*|relig\w*|reativ\w*|despaus\w*|engano|resume|unpause)\b|\b(?:tir|desfa|desfe|remov|cancel|deslig)\w*\s+(?:(?:a|essa|esta|da)\s+)?pausa\b/;
const RELIGA_FRACO = /\b(?:volt\w*|lig(?:a|ar|ue)|ativ(?:a|ar|e)|liber\w*|solt(?:a|ar|e)|continu\w*)\b/;
const PAUSA =
  /(?<!\b(?:nao|de|a|essa|esta|da|na|uma|em|sua)\s)\b(?:paus(?:a|ar|e|em)|deslig(?:a|ar|ue)|desativ(?:a|ar|e)|suspend(?:e|er|a))\b[^\n.!?]{0,25}?\b(?:ia|robo|bot|agente|com)\b|\btirar?\b[^\n.!?]{0,25}?\b(?:ia|robo|bot)\b|(?<!\bnao\s)\bpar(?:a|ar|e)\s+(?:a\s+ia|o\s+robo|o\s+bot|de\s+(?:atender|responder|falar|escrever|conversar))\b/;
/** Resposta a uma pergunta nossa ("sim, religa", "as duas", "a primeira"): quem sabe de quem é, é o modelo. */
const RESPOSTA = /^(?:sim|isso|quero|claro|confirm\w*)\b|\b(?:duas|dois|tod[ao]s|amb[ao]s|primeir[ao]|segund[ao]|ultim[ao])\b/;

/** O rep quer a IA PARADA? Decide a linha mais recente dele que fala de parar ou de voltar. */
export function pediuParaParar(fala: string | null | undefined): boolean {
  for (const linha of deburr(fala).split(/\n+/).reverse()) {
    if (RELIGA.test(linha)) return false;
    if (PAUSA.test(linha)) return true;
    if (RELIGA_FRACO.test(linha)) return false;
  }
  return false;
}

/** Pediu "pode voltar a IA" sem dizer de quem, e o nome que veio na chamada é escolha do modelo? */
export function faltouDizerQuem(dito: string, fala: string | null | undefined): boolean {
  const linhas = deburr(fala).split(/\n+/);
  const ultima = linhas[linhas.length - 1];
  if (!(RELIGA.test(ultima) || RELIGA_FRACO.test(ultima)) || RESPOSTA.test(ultima)) return false;
  const nomes = nameTokens(dito).filter((n) => !/^(?:de|da|do|dos|das)$/.test(n));
  const cita = (linha: string) =>
    looksLikePhone(dito)
      ? phoneDigits(linha).includes(phoneDigits(dito).slice(-4))
      : nameTokens(linha).some((p) => nomes.some((n) => tokenSim(n, p) >= 0.8 || (p.length >= 3 && n.startsWith(p))));
  // Nome citado antes só vale se a conversa era sobre a IA: "marca com a Marilze" não é "religa com a Marilze".
  return !linhas.some((l) => cita(l) && (l === ultima || /\b(?:ia|robo|bot|paus\w*)\b/.test(l)));
}

/** De qual lead o rep está falando, pelos avisos que ele recebeu (puro, testável). */
export function acharLeadDoAviso(
  avisos: AvisoDePausa[],
  dito: string | null | undefined,
  agoraMs: number = Date.now(),
  semDizerQuem = false,
): LeadDoAviso {
  // Do mais novo pro mais velho, um por contato: dois avisos do mesmo lead não são dúvida.
  const porContato = new Map<string, AvisoDePausa>();
  for (const a of [...avisos].sort((x, y) => Date.parse(y.em) - Date.parse(x.em))) {
    if (!porContato.has(a.contactId)) porContato.set(a.contactId, a);
  }
  const unicos = [...porContato.values()];
  const quem = (dito || "").trim();

  let achados: AvisoDePausa[];
  if (!quem) {
    achados = unicos.filter((a) => agoraMs - Date.parse(a.em) <= JANELA_SEM_NOME_MS);
  } else if (looksLikePhone(quem)) {
    // Lead sem nome no cadastro: o aviso cita o telefone.
    achados = unicos.filter((a) =>
      (a.texto.match(/\+?\d[\d\s().-]{6,}\d/g) || []).some((t) => phoneSuffixScore(phoneDigits(t), quem) >= 0.9),
    );
  } else {
    // O rep repete o nome do aviso: igual vence parecido ("Laura" não é "Laura Mendes").
    const iguais = unicos.filter((a) => a.nome && deburr(a.nome) === deburr(quem));
    achados = iguais.length > 0 ? iguais : unicos.filter((a) => a.nome && nameScore(quem, a.nome) >= 0.8);
  }
  if (quem && semDizerQuem && unicos.length > 1) achados = unicos;

  if (achados.length === 0) return { tipo: "nenhum" };
  if (achados.length > 1) return { tipo: "varios", opcoes: achados.slice(0, 5) };
  return { tipo: "achou", contactId: achados[0].contactId, nome: achados[0].nome };
}
