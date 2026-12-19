/**
 * H141 (2026-12-19): o lead espera na fila enquanto o CRM está fora do ar.
 *
 * Antes, a queda do CRM tirava o lead da fila como se ele tivesse sido atendido. Agora o turno
 * volta para a fila até o CRM responder. Voltar tarde tem dois riscos próprios, e as duas regras
 * deles também moram aqui: falar com o lead de madrugada e entrar por cima da equipe, que nessas
 * horas atende na mão.
 *
 * Puro e testável: quem toca banco e CRM passa as funções (scripts/test-h141-crm-fora.ts).
 */
import type { WorkingHoursConfig } from "@/types/agent";
import { ehCrmForaDoAr, motivoDaQueda } from "@/lib/ghl/crm-fora";
import { isWithinWorkingHours, nextWorkingHourStart } from "./working-hours";
import { ajustarParaJanela } from "./janela-de-envio";
import { contatoDaEquipe, type MensagemDoHistoricoGhl } from "./human-takeover";

/** Nos primeiros 10 minutos tenta a cada minuto (a maioria das falhas passa logo); depois, a cada 5. */
const COMECO_DA_QUEDA_MS = 10 * 60_000;
const ESPERA_CURTA_MS = 60_000;
const ESPERA_LONGA_MS = 5 * 60_000;
/** Depois disso o assunto do lead já passou: sai da fila com registro, nunca em silêncio. */
export const DESISTE_DEPOIS_MS = 48 * 60 * 60_000;
/** Resposta com atraso maior que este é tratada como contato novo: respeita o horário da conta. */
export const ATRASO_LONGO_MS = 30 * 60_000;

/**
 * O CRM responde para esta conta? Confere a chave da conta, que o turno vai precisar de todo jeito
 * e fica guardada em memória: no dia a dia isto não custa chamada nova. Uma resposta por conta e
 * por lote. Recusa em duas contas diferentes é a chave da agência, e aí vale para todas; em uma só
 * pode ser a conta, e as outras não esperam por causa dela.
 * Devolve o motivo da queda, ou null quando o turno pode rodar.
 */
export function criarConferenciaDoCrm(deps: {
  empresaDaConta: (locationId: string) => Promise<string | null>;
  chaveDaConta: (companyId: string, locationId: string) => Promise<unknown>;
  pausaMs?: number;
}): (locationId: string) => Promise<string | null> {
  const porConta = new Map<string, string | null>();
  const recusas = new Map<string, string[]>();

  return async (locationId) => {
    const jaSei = porConta.get(locationId);
    if (jaSei !== undefined) return jaSei;

    let motivo: string | null = null;
    const companyId = await deps.empresaDaConta(locationId);
    const recusadas = recusas.get(companyId ?? "") ?? [];
    if (recusadas.length >= 2) {
      motivo = recusadas[0];
    } else if (companyId) {
      // Duas tentativas: uma falha de rede isolada não faz o lead esperar.
      for (let tentativa = 1; tentativa <= 2; tentativa++) {
        try {
          await deps.chaveDaConta(companyId, locationId);
          motivo = null;
          break;
        } catch (err) {
          // Conta inativa e afins não são queda: o turno segue e falha como sempre falhou.
          if (!ehCrmForaDoAr(err)) { motivo = null; break; }
          motivo = motivoDaQueda(err);
          if (/: 401\b|^Token nao encontrado/.test(motivo)) { recusas.set(companyId, [...recusadas, motivo]); break; }
          if (tentativa === 1) await new Promise((r) => setTimeout(r, deps.pausaMs ?? 500));
        }
      }
    }
    porConta.set(locationId, motivo);
    return motivo;
  };
}

/**
 * Quando tentar de novo. `esperandoDesde` é o primeiro adiamento deste lead (null = é agora), e não
 * a hora da mensagem: quem escreveu na sexta à noite para uma conta que abre na segunda já chega
 * "velho" e não pode ser dispensado na primeira falha. null = desistir.
 */
export function proximaTentativa(esperandoDesde: Date | null, agora: Date = new Date()): Date | null {
  const esperou = esperandoDesde ? agora.getTime() - esperandoDesde.getTime() : 0;
  if (esperou > DESISTE_DEPOIS_MS) return null;
  return new Date(agora.getTime() + (esperou < COMECO_DA_QUEDA_MS ? ESPERA_CURTA_MS : ESPERA_LONGA_MS));
}

/**
 * O CRM voltou, e a resposta está atrasada. Sai agora (null) ou espera o dia? Quem escreveu há
 * pouco está acordado; quem escreveu há horas não deve receber mensagem às 3 da manhã. Vale o
 * expediente do agente quando ele tem um; sem expediente, a mesma janela dos follow-ups (8h às 21h).
 */
export function horaDoTurnoAtrasado(args: {
  ultimaDoLead: Date;
  expediente?: WorkingHoursConfig | null;
  fuso?: string | null;
  agora?: Date;
}): Date | null {
  const agora = args.agora ?? new Date();
  if (agora.getTime() - args.ultimaDoLead.getTime() < ATRASO_LONGO_MS) return null;
  if (args.expediente?.enabled) {
    if (isWithinWorkingHours(args.expediente, agora)) return null;
    const abre = nextWorkingHourStart(args.expediente, agora);
    return abre ? new Date(abre) : null;
  }
  const janela = ajustarParaJanela(agora, args.fuso || "America/New_York");
  return janela.getTime() > agora.getTime() ? janela : null;
}

/**
 * Alguém da conta já respondeu este lead enquanto ele esperava na fila? A regra normal de pausa
 * (F52/H132) deixa passar uma única resposta da equipe quando a IA nunca falou com o lead, porque
 * no dia a dia ela pode ser a boas-vindas automática. Na volta de uma queda é o contrário: a equipe
 * passou horas atendendo na mão, e a resposta atrasada da IA entraria por cima.
 *
 * `pessoa` = foi gente com certeza (ligação, ou mensagem digitada num aplicativo). Saída por
 * integração ("api") tanto é a equipe pelo celular quanto um robô de terceiro: cala este turno, mas
 * não é prova para desligar a IA na conversa.
 */
export function equipeRespondeuNaEspera<T extends MensagemDoHistoricoGhl>(
  mensagens: T[],
  ia: { textos: string[]; ids: string[] },
  ultimaDoLead: Date,
): { em: string; pessoa: boolean } | null {
  const equipe = contatoDaEquipe(mensagens, ia);
  const em = Date.parse(String(equipe?.dateAdded));
  if (!equipe || Number.isNaN(em) || em <= ultimaDoLead.getTime()) return null;
  const ligacao = String(equipe.messageType || "").toUpperCase().includes("CALL");
  return { em: new Date(em).toISOString(), pessoa: ligacao || String(equipe.source || "").toLowerCase() !== "api" };
}
