/**
 * H150: quantas falas houve antes da resposta que a IA vai dar agora.
 *
 * O histórico do CRM já traz a mensagem que o lead ACABOU de mandar. Contando ela, a primeira
 * resposta virava "TURNO 2", o modelo lia "VOCÊ JÁ SE APRESENTOU" e o campo "Como cumprimenta (a
 * primeira fala)" do painel nunca era usado com lead de verdade. No laboratório era: a mensagem
 * atual não entrava na conta, e o dono testava uma apresentação que o lead dele não recebia.
 *
 * Com `personality.greet_first_reply`, sem nenhuma fala NOSSA no histórico (IA, equipe ou
 * automação) a conta é 0: é a primeira. É por agente porque há conta em que a automação cumprimenta
 * segundos depois da IA, e o lead leria duas apresentações (Jussara: 3 de 28 conversas medidas).
 */
export function turnosAntesDaResposta(turnos: ReadonlyArray<{ role: string }>, personality: unknown): number {
  const cumprimenta = (personality as { greet_first_reply?: unknown } | null | undefined)?.greet_first_reply === true;
  return cumprimenta && !turnos.some((t) => t.role === "assistant") ? 0 : turnos.length;
}
