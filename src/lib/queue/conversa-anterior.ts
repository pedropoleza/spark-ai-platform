/**
 * H157: lê a conversa no CRM para saber se o lead já tinha escrito antes deste lote.
 * A decisão é pura e mora em `entry-by-automation.ts`; aqui só a leitura.
 */

import { LIMITE_DA_LEITURA_MS } from "@/lib/ghl/crm-fora";
import { ultimaFalaAntesDoLote, type MensagemDaConversa } from "@/lib/queue/entry-by-automation";
import { withDeadline } from "@/lib/utils/deadline";

interface Leitor {
  get<T>(path: string, params?: Record<string, string>): Promise<T>;
}

/**
 * ISO da última mensagem do lead antes do lote; null = é a chegada dele, ou não deu para ler.
 * Sem leitura vale o que a fila disse (a IA cala): quase sempre é chegada de verdade, e falar por
 * cima da saudação da automação é o defeito que a entrada pela automação veio consertar.
 */
export async function ultimaFalaNaConversa(
  crm: Leitor,
  p: {
    locationId: string;
    contactId: string;
    conversationId?: string | null;
    lote: ReadonlyArray<{ ghl_message_id?: string | null; received_at?: string | null }>;
  },
): Promise<string | null> {
  const ler = <T>(rota: string, params: Record<string, string>) => withDeadline(crm.get<T>(rota, params), LIMITE_DA_LEITURA_MS, "conversa anterior");
  try {
    const id =
      p.conversationId ||
      (await ler<{ conversations?: Array<{ id: string }> }>("/conversations/search", { locationId: p.locationId, contactId: p.contactId })).conversations?.[0]?.id;
    if (!id) return null;
    const r = await ler<{ messages?: { messages?: MensagemDaConversa[] } }>(`/conversations/${id}/messages`, { limit: "100" });
    return ultimaFalaAntesDoLote(r.messages?.messages ?? [], {
      ids: p.lote.map((m) => m.ghl_message_id),
      desde: p.lote.map((m) => m.received_at).filter((x): x is string => !!x).sort()[0],
    });
  } catch (err) {
    console.warn(`[Processor] H157 não li a conversa de ${p.contactId}, vale a fila: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
