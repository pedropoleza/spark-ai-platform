-- H135 (2026-12-08, Márcia / Five Star Ricos): a IA espera o roteiro de
-- boas-vindas do workflow terminar e não responde o "ok" que o lead manda no
-- meio dele.
--
-- Em 05/12 o lead respondeu "Ok" à saudação do workflow ("Vou mandar um áudio
-- explicando, tá bom?"); a IA respondeu explicando o produto e pedindo os dados
-- 9 s depois de o workflow pedir os mesmos dados. Para o lead, os dois falaram
-- juntos.
--
-- Config por agente, jsonb:
--   hold_tag                   etiqueta que o workflow põe no começo do roteiro e
--                              tira no fim; enquanto o contato tem, o turno do
--                              lead volta pra fila e é reavaliado a cada 15 s;
--   hold_max_seconds           teto da espera (padrão 240, máximo 600): se o
--                              workflow quebrar e a etiqueta ficar, a IA atende;
--   silence_ack_after_welcome  o 1º turno da IA depois da entrada pela automação
--                              fica calado quando o lead só confirmou ("ok", "tá
--                              bom", "sim"), e a sequência de follow-up recomeça.
-- Aditiva e nullable: nenhum agente muda até alguém preencher.

alter table public.agent_configs
  add column if not exists welcome_flow jsonb;

comment on column public.agent_configs.welcome_flow is
  'H135: {hold_tag, hold_max_seconds, silence_ack_after_welcome}. A IA espera o roteiro de boas-vindas do workflow e cala a confirmação pura logo depois dele. NULL = desligado.';
