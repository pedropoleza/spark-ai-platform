-- H140 (Alves Cury, 2026-12-17): "pode botar um buffer de 2 horas e ela começar a oferecer
-- reuniões depois de 2 horas". O calendário do cliente aceita agendamento a partir de 1 hora,
-- e mexer nele mudaria também a página pública e quem marca à mão. O corte mora no agente:
-- o turno não enxerga horário que começa antes de agora + N minutos.
-- Knob por agente; NULL = sem corte (frota intacta). Teto de 2880 (2 dias) imposto no código.
ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS slot_min_notice_minutes integer;
COMMENT ON COLUMN agent_configs.slot_min_notice_minutes IS
  'Antecedência mínima (minutos) dos horários que a IA oferece e aceita. NULL = sem corte. H140.';
