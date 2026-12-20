/** Prazos das gravações de chave do CRM (H143). Exportado só para o teste encurtar. */
export const PRAZOS = {
  /** Cada tentativa no banco: travado, ele não responde nem com erro. */
  tentativaMs: 8_000,
  pausaMs: 1_500,
  /** Ler e ensaiar, ANTES da troca: aqui desistir não custa nada, a chave atual vale até 24 h. */
  antesMs: 15_000,
  /** Sem resposta da troca neste tempo, sai outra tentativa (a anterior continua valendo). */
  trocaMs: 10_000,
  /** Gravar, DEPOIS da troca: aqui desistir perde a autorização do app. */
  depoisMs: 60_000,
  /** Com o par salvo no banco principal, quanto ainda se espera pela cópia. */
  folgaDaCopiaMs: 5_000,
};

export const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Repete `fn` até dar certo ou o prazo acabar; aí lança o último erro. */
export async function insistir<T>(fn: (sinal: AbortSignal) => Promise<T>, prazoMs: number): Promise<T> {
  const fim = Date.now() + prazoMs;
  for (;;) {
    try {
      return await fn(AbortSignal.timeout(PRAZOS.tentativaMs));
    } catch (e) {
      if (Date.now() + PRAZOS.pausaMs >= fim) throw e;
      await espera(PRAZOS.pausaMs);
    }
  }
}
