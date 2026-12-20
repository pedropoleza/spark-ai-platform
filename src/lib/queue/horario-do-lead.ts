/**
 * H133 (Alves Cury, Vivi, 19/11/2026): o follow-up espera o horário que o lead
 * disse que fica livre.
 *
 * A lead escreveu às 10h19 "Eu saio daqui umas 9 da noite". O Bruno respondeu
 * "quando você sair, mais tarde, assiste o vídeo... depois me avisa", e o 1º
 * toque (2 h) saiu às 12h19 perguntando "assistiu o vídeo?". O dono: "a mulher
 * avisou que só saía 9pm e o robô em 2hrs já perguntou de novo se ela assistiu".
 *
 * Aqui só se LÊ o horário: hora dita pelo lead junto de uma pista de
 * disponibilidade ("saio", "chego", "depois das", "a partir das", "só consigo",
 * "assisto", "vejo"...), ou "à noite" sem hora (19h). Vale para HOJE, no fuso do
 * lead, e só se ainda não passou. Quem decide o que fazer com isso é o
 * agendador (empurra a sequência para depois desse horário; a janela noturna
 * leva o toque para a manhã seguinte).
 *
 * Puro, sem I/O.
 */

import { horariosCitados } from "@/lib/queue/lead-timezone";

function semAcento(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

const RE_PISTA =
  /\b(sai[or]?|saio|sair|saindo|chego|chegar|chegando|largo|termino|terminar|acabo|acabar|livre|disponivel|depois\s+d[aeo]s?|a\s+partir\s+d[aeo]s?|so\s+(?:consigo|posso|vou|da)|assist\w*|vejo|ver\s+o\s+video|olho|olhar|respondo)\b/;
const RE_NOITE = /\b(a|de|pela|hoje\s+a)\s+noite\b/;

/** Instante (hoje, no fuso `tz`) em hora:minuto de parede. */
function hojeAs(agora: Date, tz: string, h: number, min: number): Date {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(agora);
  const g = (t: string) => parseInt(p.find((x) => x.type === t)?.value || "0", 10);
  const agoraParede = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"));
  const alvoParede = Date.UTC(g("year"), g("month") - 1, g("day"), h, min);
  const agoraNoMinuto = agora.getTime() - (agora.getTime() % 60_000);
  return new Date(agoraNoMinuto + (alvoParede - agoraParede));
}

/**
 * Quando o lead disse que fica livre hoje (no fuso `tz`), ou null. Só devolve
 * horário pelo menos 30 min no futuro.
 */
export function horarioLivreDoLead(texto: string | null | undefined, agora: Date, tz: string): Date | null {
  if (!texto) return null;
  const norm = semAcento(texto);
  if (!RE_PISTA.test(norm) && !RE_NOITE.test(norm)) return null;
  // "amanhã às 9" fala de outro dia: não é o horário de hoje (e não empurra nada).
  if (/\bamanha\b/.test(norm)) return null;
  const limite = agora.getTime() + 30 * 60_000;
  const candidatos: Date[] = [];
  if (RE_PISTA.test(norm)) {
    for (const hc of horariosCitados(texto)) {
      // duração, não relógio: "daqui a 2 horas", "em 2h", "por 3 horas"
      const idx = texto.indexOf(hc.trecho);
      if (idx >= 0 && /\b(daqui\s+a|daqui|em|por|h[áa]|uns|umas|mais)\s*$/i.test(texto.slice(Math.max(0, idx - 12), idx)) && /hora|\dh/i.test(hc.trecho) && !/noite|tarde|manh|pm|am/i.test(hc.trecho)) continue;
      for (const h of hc.leituras) {
        const t = hojeAs(agora, tz, h, hc.min);
        if (t.getTime() > limite) {
          candidatos.push(t);
          break;
        }
      }
    }
  }
  if (candidatos.length === 0 && RE_NOITE.test(norm)) {
    const t = hojeAs(agora, tz, 19, 0);
    if (t.getTime() > limite) candidatos.push(t);
  }
  if (candidatos.length === 0) return null;
  return candidatos.sort((a, b) => a.getTime() - b.getTime())[0];
}
