/**
 * H148 (20/12/2026): dois follow-ups colados às 8h.
 *
 * Cada toque da sequência era calculado sozinho e depois empurrado para a janela de envio (8h às 21h
 * no relógio do lead). Dois toques que caíam na mesma noite saíam juntos às 8h, com segundos de
 * diferença. Caso real: Hilda (Alves Cury, contato 5ofecE…), sequência criada em 19/12 às 17:52:30 ET;
 * os toques 2 (22:07:30) e 3 (07:45:30) saíram às 08:00:39 e 08:00:53 de 20/12. Em 30 dias, 21 leads
 * de 5 agentes receberam dois toques com menos de 10 min entre eles.
 *
 * Agora o toque fica a 4 h do anterior, ou à distância que tinha antes, se era menor. Só adia, e só o
 * que colaria: o resto da sequência sai como antes.
 *
 *   node --import tsx scripts/test-h148-toques-espacados.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ajustarParaJanela, espacarNaJanela, ESPACO_ENTRE_TOQUES_MS, horaLocal, JANELA_PADRAO } from "@/lib/queue/janela-de-envio";

let falhas = 0;
let total = 0;
function checa(nome: string, cond: boolean, detalhe = "") {
  total++;
  if (!cond) falhas++;
  console.log(`  ${cond ? "ok" : "FALHOU"} ${nome}${detalhe ? `: ${detalhe}` : ""}`);
}

const ET = "America/New_York";
const MIN = 60_000;
const H = 60 * MIN;

/** Cópia da curva de `calculateCumulativeDelay` (follow-up-scheduler.ts). A seção 1 confere a cópia contra as linhas reais. */
function curva(n: number, intensidade: number, maxTentativas: number, minDelay: number, maxDelay: number): number {
  if (maxTentativas <= 1) return minDelay;
  const expoente = 0.3 + ((10 - intensidade) / 9) * 2.7;
  const t = (n - 1) / (maxTentativas - 1);
  return Math.round(minDelay + (maxDelay - minDelay) * Math.pow(t, expoente));
}
/** A Bruna (Alves Cury): ai_auto, intensidade 3, 7 toques, 120 a 10080 min. */
const BRUNA = Array.from({ length: 7 }, (_, i) => curva(i + 1, 3, 7, 120, 10080));

const crusDe = (inicio: Date, delaysMin: number[]) => delaysMin.map((m) => new Date(inicio.getTime() + m * MIN));
const comoEra = (crus: Date[], tz: string) => crus.map((d) => ajustarParaJanela(d, tz));

/** "12-20 08:00:00" no relógio de Nova York, igual ao que o banco mostra. */
function et(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ET, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute}:${p.second}`;
}
const lista = (ds: Date[]) => ds.map(et).join(" | ");

// ── 1. Casos reais da Bruna, de scheduled_followups (created_at → scheduled_at, em ET) ──────────
console.log("\n1. O cálculo antigo reproduz as linhas reais, e o novo só mexe no toque que colava");

const casos: Array<{ nome: string; inicio: string; banco: string[]; novo: string[] }> = [
  {
    nome: "Hilda (5ofecE), criada 19/12 17:52:30 ET",
    inicio: "2026-12-19T22:52:30Z",
    banco: ["12-19 19:52:30", "12-20 08:00:00", "12-20 08:00:00", "12-21 08:00:00", "12-22 10:36:30", "12-24 08:00:00", "12-26 17:52:30"],
    novo: ["12-19 19:52:30", "12-20 08:00:00", "12-20 12:00:00", "12-21 08:00:00", "12-22 10:36:30", "12-24 08:00:00", "12-26 17:52:30"],
  },
  {
    nome: "Deysia (BEyzOJ), criada 20/12 16:45:05 ET, ainda pendente",
    inicio: "2026-12-20T21:45:05Z",
    banco: ["12-20 18:45:05", "12-21 08:00:00", "12-21 08:00:00", "12-22 08:00:00", "12-23 09:29:05", "12-25 08:00:00", "12-27 16:45:05"],
    novo: ["12-20 18:45:05", "12-21 08:00:00", "12-21 12:00:00", "12-22 08:00:00", "12-23 09:29:05", "12-25 08:00:00", "12-27 16:45:05"],
  },
  {
    nome: "O8ZGQf, criada 17/12 20:11:06 ET (toques 1 e 2 colados)",
    inicio: "2026-12-18T01:11:06Z",
    banco: ["12-18 08:00:00", "12-18 08:00:00", "12-18 10:04:06", "12-19 08:00:00", "12-20 12:55:06", "12-22 09:21:06", "12-24 20:11:06"],
    novo: ["12-18 08:00:00", "12-18 10:15:00", "12-18 14:15:00", "12-19 08:00:00", "12-20 12:55:06", "12-22 09:21:06", "12-24 20:11:06"],
  },
  {
    nome: "SKHQ59, criada 17/12 23:11:04 ET (toques 1 e 2 colados)",
    inicio: "2026-12-18T04:11:04Z",
    banco: ["12-18 08:00:00", "12-18 08:00:00", "12-18 13:04:04", "12-19 08:38:04", "12-20 15:55:04", "12-22 12:21:04", "12-25 08:00:00"],
    novo: ["12-18 08:00:00", "12-18 10:15:00", "12-18 14:15:00", "12-19 08:38:04", "12-20 15:55:04", "12-22 12:21:04", "12-25 08:00:00"],
  },
  {
    nome: "Livia (oRH2eo), criada 20/12 09:30:17 ET, sem toque colado: nada muda",
    inicio: "2026-12-20T14:30:17Z",
    banco: ["12-20 11:30:17", "12-20 13:45:17", "12-21 08:00:00", "12-21 18:57:17", "12-23 08:00:00", "12-25 08:00:00", "12-27 09:30:17"],
    novo: ["12-20 11:30:17", "12-20 13:45:17", "12-21 08:00:00", "12-21 18:57:17", "12-23 08:00:00", "12-25 08:00:00", "12-27 09:30:17"],
  },
];

for (const c of casos) {
  console.log(`\n  ${c.nome}`);
  const crus = crusDe(new Date(c.inicio), BRUNA);
  const antes = comoEra(crus, ET);
  const depois = espacarNaJanela(crus, ET);
  checa("cálculo antigo = as 7 linhas do banco", lista(antes) === c.banco.join(" | "), lista(antes));
  checa("cálculo novo = o esperado", lista(depois) === c.novo.join(" | "), lista(depois));
  const mudaram = depois.filter((d, i) => d.getTime() !== antes[i].getTime()).length;
  const colavam = antes.filter((d, i) => i > 0 && d.getTime() - antes[i - 1].getTime() < 10 * MIN).length;
  checa(colavam ? "só mudou o toque que colava e o que ficaria colado nele" : "nada mudou", colavam ? mudaram >= colavam && mudaram <= 2 : mudaram === 0, `${mudaram} mudaram, ${colavam} colavam`);
}

// ── 2. Regras, em sequências aleatórias e em vários fusos ──────────────────────────────────────
console.log("\n2. Sequências aleatórias (curva da IA e passos manuais), 8 fusos, datas com troca de horário");

const FUSOS = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix",
  "America/Los_Angeles", "Pacific/Honolulu", "America/Sao_Paulo", "Asia/Kolkata",
];
let semente = 148;
const sorteio = () => {
  semente = (semente * 1103515245 + 12345) % 2147483648;
  return semente / 2147483648;
};
const inteiro = (a: number, b: number) => a + Math.floor(sorteio() * (b - a + 1));

const quebras = { antecipou: 0, foraDaJanela: 0, colou: 0, mexeuSemColar: 0, desordenou: 0 };
const exemplos: string[] = [];
let mudouAlguma = 0;
const N = 4000;
for (let k = 0; k < N; k++) {
  const tz = FUSOS[k % FUSOS.length];
  // 2026-01-01 a 2028-12-31, com peso nas semanas da troca de horário (março e novembro).
  const base = k % 3 === 0
    ? Date.UTC(2026 + inteiro(0, 2), [2, 10][inteiro(0, 1)], inteiro(1, 14), inteiro(0, 23), inteiro(0, 59), inteiro(0, 59))
    : Date.UTC(2026, 0, 1) + sorteio() * 3 * 365 * 24 * H;
  let delays: number[];
  if (k % 2 === 0) {
    const tentativas = inteiro(2, 10);
    const min = inteiro(10, 240);
    const max = min + inteiro(60, 14 * 1440);
    const intensidade = inteiro(1, 10);
    delays = Array.from({ length: tentativas }, (_, i) => curva(i + 1, intensidade, tentativas, min, max));
  } else {
    delays = [];
    let acc = 0;
    for (let i = 0, n = inteiro(1, 6); i < n; i++) delays.push((acc += inteiro(1, 3 * 1440)));
  }
  const crus = crusDe(new Date(base), delays);
  const antes = comoEra(crus, tz);
  const depois = espacarNaJanela(crus, tz);
  const anota = (q: keyof typeof quebras, i: number) => {
    quebras[q]++;
    if (exemplos.length < 6) exemplos.push(`${q} ${tz} toque ${i + 1}: crus ${crus.map((d) => d.toISOString()).join(",")}`);
  };
  let semColagemAntes = true;
  depois.forEach((d, i) => {
    if (d.getTime() < antes[i].getTime()) anota("antecipou", i);
    const h = horaLocal(d, tz);
    if (h < JANELA_PADRAO.inicioHora || h >= JANELA_PADRAO.fimHora) anota("foraDaJanela", i);
    if (i > 0) {
      const cru = crus[i].getTime() - crus[i - 1].getTime();
      const minimo = Math.min(cru, ESPACO_ENTRE_TOQUES_MS);
      if (cru > 0 && d.getTime() - depois[i - 1].getTime() < minimo) anota("colou", i);
      if (cru > 0 && antes[i].getTime() - antes[i - 1].getTime() < minimo) semColagemAntes = false;
      if (cru > 0 && d.getTime() < depois[i - 1].getTime()) anota("desordenou", i);
    }
  });
  const mudou = depois.some((d, i) => d.getTime() !== antes[i].getTime());
  if (mudou) mudouAlguma++;
  if (semColagemAntes && mudou) anota("mexeuSemColar", 0);
}
checa("nenhum toque sai antes do que sairia", quebras.antecipou === 0, String(quebras.antecipou));
checa("todo toque cai entre 8h e 21h no fuso do lead", quebras.foraDaJanela === 0, String(quebras.foraDaJanela));
checa("toque seguinte a 4 h do anterior, ou à distância original se era menor", quebras.colou === 0, String(quebras.colou));
checa("sequência sem toque colado sai idêntica à de antes", quebras.mexeuSemColar === 0, String(quebras.mexeuSemColar));
checa("a ordem dos toques se mantém", quebras.desordenou === 0, String(quebras.desordenou));
checa("o sorteio produz sequências que colavam (o teste não passa em branco)", mudouAlguma > N / 20, `${mudouAlguma} de ${N} mudaram`);
if (exemplos.length) console.log(exemplos.map((e) => `    ${e}`).join("\n"));

// ── 3. Bordas ──────────────────────────────────────────────────────────────────────────────────
console.log("\n3. Bordas");
{
  const vazio = espacarNaJanela([], ET);
  checa("sequência vazia", vazio.length === 0);
  const um = new Date("2026-12-21T03:00:00Z"); // 22:00 ET
  checa("um toque só: igual ao ajuste de sempre", espacarNaJanela([um], ET)[0].getTime() === ajustarParaJanela(um, ET).getTime());
  // Passos manuais fora de ordem (ninguém deveria configurar, mas o banco aceita): sai como sempre saiu.
  const foraDeOrdem = [new Date("2026-12-21T04:00:00Z"), new Date("2026-12-21T01:00:00Z")]; // 23:00 e 20:00 ET de 20/12
  const fo = espacarNaJanela(foraDeOrdem, ET);
  const foAntes = comoEra(foraDeOrdem, ET);
  checa("passos fora de ordem: nada muda", fo.every((d, i) => d.getTime() === foAntes[i].getTime()), lista(fo));
  // Três toques na mesma madrugada: escadinha dentro da manhã, nenhum colado.
  const madrugada = crusDe(new Date("2026-12-21T05:00:00Z"), [0, 30, 60]); // 00:00, 00:30 e 01:00 ET
  const esc = espacarNaJanela(madrugada, ET);
  checa("três na madrugada: 08:00, 08:30 e 09:00", lista(esc) === "12-21 08:00:00 | 12-21 08:30:00 | 12-21 09:00:00", lista(esc));
  // Toque empurrado para o dia seguinte quando o anterior está perto do fechamento.
  const fim = crusDe(new Date("2026-12-21T23:30:00Z"), [0, 5]); // 18:30 e 18:35 ET; o espaço de 5 min já existe
  checa("distância curta original é respeitada, não aumentada", lista(espacarNaJanela(fim, ET)) === lista(comoEra(fim, ET)));
  const noite = [new Date("2026-12-22T01:00:00Z"), new Date("2026-12-22T03:30:00Z")]; // 20:00 e 22:30 ET
  checa("20:00 e 22:30: o segundo vai para 08:00 do dia seguinte", lista(espacarNaJanela(noite, ET)) === "12-21 20:00:00 | 12-22 08:00:00", lista(espacarNaJanela(noite, ET)));
  const colaNaAbertura = [new Date("2026-12-22T02:30:00Z"), new Date("2026-12-22T12:00:00Z")]; // 21:30 e 07:00 ET
  checa("21:30 e 07:00: 08:00 e 12:00", lista(espacarNaJanela(colaNaAbertura, ET)) === "12-22 08:00:00 | 12-22 12:00:00", lista(espacarNaJanela(colaNaAbertura, ET)));
}

// ── 4. O agendador usa a sequência inteira nos dois modos ──────────────────────────────────────
console.log("\n4. O agendador (follow-up-scheduler.ts)");
{
  const fonte = readFileSync(join(process.cwd(), "src/lib/queue/follow-up-scheduler.ts"), "utf-8");
  const ini = fonte.indexOf("export async function scheduleFollowUps(");
  const fim = fonte.indexOf("\nfunction calculateCumulativeDelay(");
  const corpo = fonte.slice(ini, fim);
  checa("achei o scheduleFollowUps", ini > 0 && fim > ini);
  checa("modo manual: a sequência inteira passa por naJanela", /const quando = naJanela\(followUpConfig\.manual_steps\.map\(\(step\) => step\.delay_minutes\)\)/.test(corpo));
  checa("modo IA: a sequência inteira passa por naJanela", /const quando = naJanela\(\s*Array\.from\(\{ length: maxAttempts \}, \(_, i\) => calculateCumulativeDelay\(i \+ 1, intensity, maxAttempts, minDelay, maxDelay\)\),?\s*\)/.test(corpo));
  checa("os dois modos gravam o horário espaçado", (corpo.match(/scheduled_at: quando\[i\]/g) || []).length === 2);
  checa("naJanela usa espacarNaJanela no fuso do lead e com o deslocamento do H133", /espacarNaJanela\(delaysMin\.map\(\(m\) => new Date\(agora \+ m \* 60_000 \+ deslocamentoMs\)\), tzJanela\)/.test(corpo));
  checa("nenhum toque é ajustado sozinho no agendamento", !/ajustarParaJanela\(/.test(corpo));
  checa("a cópia da curva no teste confere com a do código", fonte.includes("const exponent = 0.3 + ((10 - intensity) / 9) * 2.7;") && fonte.includes("const delay = minDelay + (maxDelay - minDelay) * Math.pow(t, exponent);"));
}

console.log(`\n${total - falhas} de ${total} ok${falhas ? `, ${falhas} FALHARAM` : ""}`);
process.exit(falhas ? 1 : 0);
