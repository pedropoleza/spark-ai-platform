/**
 * H141 (2026-12-19): o lead espera na fila enquanto o CRM está fora do ar.
 *
 * Antes, a queda do CRM tirava o lead da fila como se ele tivesse sido atendido. Agora o turno
 * volta para a fila até o CRM responder. Voltar tarde tem riscos próprios, e as regras deles também
 * moram aqui: falar com o lead de madrugada e entrar por cima da equipe, que nessas horas atende na
 * mão.
 *
 * Puro e testável: quem toca banco e CRM passa as funções (scripts/test-h141-crm-fora.ts).
 */
import type { WorkingHoursConfig } from "@/types/agent";
import { ehCrmForaDoAr, motivoDaQueda } from "@/lib/ghl/crm-fora";
import { isWithinWorkingHours, nextWorkingHourStart } from "./working-hours";
import { ajustarParaJanela } from "./janela-de-envio";
import { contatoDaEquipe, ehRespostaDeRobo, RESPOSTA_HUMANA_MIN_MS, type MensagemDoHistoricoGhl } from "./human-takeover";

/** Nos primeiros 10 minutos tenta a cada minuto (a maioria das falhas passa logo); depois, a cada 5. */
export const QUEDA_CURTA_MS = 10 * 60_000;
const ESPERA_CURTA_MS = 60_000;
const ESPERA_LONGA_MS = 5 * 60_000;
/** Depois disso o assunto do lead já passou: sai da fila com registro, nunca em silêncio. */
export const DESISTE_DEPOIS_MS = 48 * 60 * 60_000;
/** Resposta com atraso maior que este é tratada como contato novo: respeita o horário da conta. */
export const ATRASO_LONGO_MS = 30 * 60_000;

/**
 * O CRM responde para esta conta? Confere a chave da conta, que o turno vai precisar de todo jeito
 * e fica guardada em memória: no dia a dia isto não custa chamada nova. Uma resposta por conta e
 * por lote, e cada conta responde por si (a recusa de duas não condena as outras).
 * Devolve o motivo da queda, ou null quando o turno pode rodar.
 */
export function criarConferenciaDoCrm(deps: {
  empresaDaConta: (locationId: string) => Promise<string | null>;
  chaveDaConta: (companyId: string, locationId: string) => Promise<unknown>;
  pausaMs?: number;
}): (locationId: string) => Promise<string | null> {
  const porConta = new Map<string, string | null>();

  return async (locationId) => {
    const jaSei = porConta.get(locationId);
    if (jaSei !== undefined) return jaSei;

    let motivo: string | null = null;
    const companyId = await deps.empresaDaConta(locationId);
    // Duas tentativas: uma falha de rede isolada não faz o lead esperar.
    for (let tentativa = 1; companyId && tentativa <= 2; tentativa++) {
      try {
        await deps.chaveDaConta(companyId, locationId);
        motivo = null;
        break;
      } catch (err) {
        // Conta inativa e afins não são queda: o turno segue e falha como sempre falhou.
        if (!ehCrmForaDoAr(err)) { motivo = null; break; }
        motivo = motivoDaQueda(err);
        // Chave recusada e CRM travado não mudam em meio segundo, e insistir gasta o tempo do lote.
        if (/: 401\b|^Token nao encontrado|timed? ?out|aborted/i.test(motivo)) break;
        if (tentativa === 1) await new Promise((r) => setTimeout(r, deps.pausaMs ?? 500));
      }
    }
    porConta.set(locationId, motivo);
    return motivo;
  };
}

/**
 * Quando tentar de novo. `quedaDesde` é o primeiro adiamento desta queda (null = é agora), e não a
 * hora da mensagem: quem escreveu na sexta à noite para uma conta que abre na segunda já chega
 * "velho" e não pode ser dispensado na primeira falha. null = desistir.
 */
export function proximaTentativa(quedaDesde: Date | null, agora: Date = new Date()): Date | null {
  const esperou = quedaDesde ? agora.getTime() - quedaDesde.getTime() : 0;
  if (esperou > DESISTE_DEPOIS_MS) return null;
  return new Date(agora.getTime() + (esperou < QUEDA_CURTA_MS ? ESPERA_CURTA_MS : ESPERA_LONGA_MS));
}

/**
 * Atraso próprio de cada contato, de 0 a 15 minutos, sempre o mesmo para o mesmo contato. Quem
 * esperou a noite inteira não sai no mesmo segundo: na medição, 80 turnos soltos às 8h em ponto
 * seguraram a fila por 9 minutos, com lead novo de outra conta esperando atrás.
 */
export function espalhar(contactId: string): number {
  let n = 0;
  for (const letra of contactId) n = (n * 31 + letra.charCodeAt(0)) % 900;
  return n * 1000;
}

/**
 * O CRM voltou, e a resposta está atrasada. Sai agora (null) ou espera o dia? Quem escreveu há
 * pouco está acordado; quem escreveu há horas não deve receber mensagem às 3 da manhã. Vale a mesma
 * janela dos follow-ups (8h às 21h no relógio do lead) E o expediente do agente, quando ele tem um:
 * agente de plantão 24 horas responde na hora quem escreve de madrugada, mas não com horas de atraso.
 */
export function horaDoTurnoAtrasado(args: {
  ultimaDoLead: Date;
  expediente?: WorkingHoursConfig | null;
  /** Fuso do lead quando o estado dele é conhecido, senão o da conta. */
  fuso?: string | null;
  /** Atraso próprio do contato depois da abertura (`espalhar`). */
  folgaMs?: number;
  agora?: Date;
}): Date | null {
  const agora = args.agora ?? new Date();
  if (agora.getTime() - args.ultimaDoLead.getTime() < ATRASO_LONGO_MS) return null;

  const naJanela = (d: Date) => ajustarParaJanela(d, args.fuso || "America/New_York");
  const noExpediente = (d: Date) => {
    const wh = args.expediente;
    if (!wh?.enabled || isWithinWorkingHours(wh, d)) return d;
    // Sem abertura nos próximos 7 dias, ou num modo que a conta não calcula (`only_outside` devolve
    // um horário já vencido), não inventa espera: o turno ficaria voltando para a fila sem fim.
    const abre = Date.parse(String(nextWorkingHourStart(wh, d)));
    return abre > d.getTime() ? new Date(abre) : d;
  };

  let quando = agora;
  for (let i = 0; ; i++) {
    const proximo = noExpediente(naJanela(quando));
    if (proximo.getTime() === quando.getTime()) break;
    quando = proximo;
    // Expediente que nunca cruza com a janela (plantão só de madrugada): vale o expediente.
    if (i === 8) { quando = noExpediente(agora); break; }
  }
  if (quando.getTime() <= agora.getTime()) return null;

  const comFolga = new Date(quando.getTime() + (args.folgaMs ?? 0));
  return noExpediente(naJanela(comFolga)).getTime() === comFolga.getTime() ? comFolga : quando;
}

/**
 * Alguém da conta já respondeu este lead enquanto ele esperava na fila? A regra de todo dia
 * (F52/H132) deixa passar uma única resposta da equipe quando a IA nunca falou com o lead, porque
 * ela pode ser a boas-vindas automática. Depois de uma queda longa é o contrário: a equipe passou
 * horas atendendo na mão, e a resposta atrasada da IA entraria por cima. Cala só este turno: quem
 * pausa a conversa continua sendo a regra de todo dia.
 *
 * Conta a partir da PRIMEIRA mensagem que ficou sem resposta: se a equipe respondeu às 11h e o lead
 * falou com ela às 11h05, a conversa é da equipe. Ficam de fora a auto-resposta do WhatsApp e o que
 * veio antes de alguém religar a IA na mão. A auto-resposta sai segundos depois da PRIMEIRA mensagem
 * ou repete o mesmo texto: quem atende depressa um "alguém aí?" é gente.
 *
 * Devolve a hora da resposta da equipe, ou null.
 */
export function equipeRespondeuNaEspera<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  ia: { textos: string[]; ids: string[] },
  args: { primeiraDoLead: Date; religadaEmMs?: number; agora?: Date },
): string | null {
  const desde = args.primeiraDoLead.getTime();
  // Tropeço curto do CRM não muda a regra: foi um dia normal com um minuto de atraso.
  if ((args.agora ?? new Date()).getTime() - desde < QUEDA_CURTA_MS) return null;
  const primeiras = mensagens.filter((m) => m.direction !== "inbound" || Date.parse(String(m.dateAdded)) <= desde + RESPOSTA_HUMANA_MIN_MS);
  const texto = (m: T) => (m.body || "").trim();
  const repetido = (m: T) => !!texto(m) && mensagens.some((o) => o !== m && o.direction === "outbound" && texto(o) === texto(m));
  const equipe = contatoDaEquipe(mensagens, ia, (m) => ehRespostaDeRobo(m, repetido(m) ? mensagens : primeiras));
  const em = Date.parse(String(equipe?.dateAdded));
  return em > Math.max(desde, args.religadaEmMs ?? 0) ? new Date(em).toISOString() : null;
}
