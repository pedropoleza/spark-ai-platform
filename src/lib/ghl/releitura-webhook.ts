/**
 * H131 (Alves Cury, Diego, 20/11/2026): releitura de mensagem antiga não é
 * mensagem nova.
 *
 * Quando alguém abre a conversa no Spark Leads, o CRM reenvia o webhook
 * InboundMessage da mensagem que estava lá, agora com `status: "read"`. Medido em
 * 10 dias (16 a 27/11, amostra da frota): 965 reenvios "read", 609 com mais de
 * 10 min de idade (até 911 h); TODO envio "delivered" chegou com menos de 2 min.
 * O dedup por `ghl_message_id` só segura quando a mensagem original já tinha
 * entrado na fila. No Diego ela não tinha (a IA não atendia o contato em 15/11);
 * em 20/11 a Taciana abriu a conversa para ligar, o formulário de 15/11 voltou
 * como "read" e a Bruna respondeu 5 dias depois, no meio da ligação.
 *
 * Regra: inbound com status "read" e mais de 30 min entre `dateAdded` (quando a
 * mensagem chegou de verdade) e o envio do webhook é releitura e não entra na
 * fila. Entrega atrasada de verdade chega como "delivered" e segue. O corte é
 * folgado de propósito: "read" de 2 a 10 min (159 na amostra) pode ser a única
 * cópia de uma mensagem cujo "delivered" se perdeu; o caso que doeu tinha 5 dias.
 *
 * Puro, sem I/O.
 */

export const IDADE_MAXIMA_RELEITURA_MS = 30 * 60_000;

export function ehReleituraAntiga(body: Record<string, unknown>, agoraMs: number = Date.now()): boolean {
  const status = String(body.status ?? "").toLowerCase();
  if (status !== "read") return false;
  const chegou = Date.parse(String(body.dateAdded ?? ""));
  if (Number.isNaN(chegou)) return false;
  const enviadoEm = Date.parse(String(body.timestamp ?? ""));
  const ref = Number.isNaN(enviadoEm) ? agoraMs : enviadoEm;
  return ref - chegou > IDADE_MAXIMA_RELEITURA_MS;
}
