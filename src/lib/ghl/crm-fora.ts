/**
 * H141 (2026-12-19): o CRM inteiro está fora do ar, ou foi só este pedido que deu errado?
 *
 * Fix bug observado em prod 2026-12-19: a chave de agência venceu às 03:00 ET e ninguém
 * conseguiu renovar até 17:17. Nesse meio tempo a busca do contato falhava, o erro virava
 * "contato não casa a regra" e o lead saía da fila como atendido (`targeting_skip`), ou nem
 * entrava nela (`no_agent_matched_targeting`). A pergunta que faltava no código era esta:
 * quem responde "não" é o contato, ou é o CRM que não respondeu?
 *
 * Queda = ninguém consegue falar com o CRM e o pedido vale a pena ser refeito mais tarde.
 * Conta inativa, contato apagado, campo inválido e rota sem permissão NÃO são queda: refazer
 * daria o mesmo erro, e o lead ficaria preso na fila à toa.
 */

/**
 * Quanto uma leitura espera antes de o CRM ser dado como travado. Sem isto, uma leitura que não volta
 * tenta 3 vezes de 20 s, a função morre aos 60 s e leva junto a mensagem do lead que ainda não estava
 * na fila. Medido em produção (114 turnos, 12 a 19/12): mediana de 0,5 s e 4 s na pior.
 */
export const LIMITE_DA_LEITURA_MS = 10_000;

/** Lançado quando o turno não tem como seguir sem o CRM. Quem roda a fila devolve o lead para ela. */
export class CrmForaDoArError extends Error {
  constructor(motivo: string) {
    super(`CRM fora do ar: ${motivo}`);
    this.name = "CrmForaDoArError";
  }
}

/**
 * 401 e 5xx que são limite de UMA rota ou de UMA conta: a chave funciona para o resto.
 * Texto real de produção (19/12): "This route is not yet supported by the IAM Service".
 */
const RECUSA_LOCALIZADA = /\bIAM\b|scope|does not have access|not authorized/i;

/** Sem resposta nenhuma: rede, DNS, tempo esgotado (o cliente corta em 20 s com AbortError). */
const SEM_RESPOSTA = /fetch failed|network|aborted|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up/i;

export function ehCrmForaDoAr(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof CrmForaDoArError) return true;
  const msg = err instanceof Error ? err.message : String(err);

  // ghl/auth.ts: nem o espelho nem a tabela original devolveram a chave de agência.
  if (msg.startsWith("Token nao encontrado")) return true;

  // ghl/client.ts ("GHL API 401 after token refresh: …", "GHL API 502: …") e
  // ghl/auth.ts ("Falha ao gerar location token: 401 - …").
  const status = Number(msg.match(/^(?:GHL API|Falha ao gerar location token:) (\d{3})\b/)?.[1] ?? 0);
  if (status) {
    if (status === 429) return true;
    return (status === 401 || status >= 500) && !RECUSA_LOCALIZADA.test(msg);
  }

  const nome = err instanceof Error ? err.name : "";
  return ["AbortError", "TimeoutError", "DeadlineExceededError"].includes(nome) || SEM_RESPOSTA.test(msg);
}

/** Motivo curto para o registro, sem despejar o corpo inteiro da resposta. */
export function motivoDaQueda(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}
