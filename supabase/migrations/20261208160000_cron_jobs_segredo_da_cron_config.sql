-- 20261208160000_cron_jobs_segredo_da_cron_config.sql (H136, 2026-12-08)
--
-- Por quê: a troca do segredo dos crons (cron_config.proactive_secret = CRON_SECRET
-- da Vercel) precisava mexer em 3 lugares que ninguém lembrava:
--   * process-message-queue, sparkbot-proactive e followup-runner tinham o segredo
--     ESCRITO no comando do pg_cron (cron.job.command), não lido da cron_config.
--     Trocar só a cron_config derrubaria a fila da IA, o proativo e o follow-up.
--   * refresh-ghl-token-6h, signals-alert-5min, vigia-fila-3min,
--     vigia-latencia-diario e vigia-conta-diario se autenticavam só com o header
--     `x-vercel-cron: 1`, que o app aceita sem segredo (qualquer um na internet
--     consegue mandar esse header). Passam a mandar o Bearer da cron_config.
--
-- Depois desta migração, TODO job do pg_cron lê o segredo da cron_config: a troca é
-- um UPDATE só (passo a passo no docs/RUNBOOK.md, "Cron secret rotation").
--
-- Mantém jobid, agenda e as condições WHERE de cada job; só troca URL fixa pela
-- base_url e o header. Usa o nome do job (o jobid muda entre ambientes).

DO $$
DECLARE
  hdr CONSTANT text := $h$jsonb_build_object('Authorization', 'Bearer ' || (SELECT proactive_secret FROM public.cron_config WHERE id = 1), 'Content-Type', 'application/json')$h$;
  j record;
  cmd text;
  novos jsonb := '{}'::jsonb;
  n int;
BEGIN
  SELECT count(*) INTO n FROM cron.job WHERE jobname IN (
    'process-message-queue', 'sparkbot-proactive', 'followup-runner',
    'refresh-ghl-token-6h', 'signals-alert-5min', 'vigia-fila-3min',
    'vigia-latencia-diario', 'vigia-conta-diario');
  IF n <> 8 THEN
    RAISE EXCEPTION 'esperava 8 jobs do pg_cron, achei %', n;
  END IF;

  -- 1ª volta: monta cada comando novo e confere com EXPLAIN (não executa nada).
  -- Erro de sintaxe ou nome aborta o DO inteiro antes de alterar qualquer job.
  FOR j IN SELECT jobid, jobname FROM cron.job WHERE jobname IN (
    'process-message-queue', 'sparkbot-proactive', 'followup-runner',
    'refresh-ghl-token-6h', 'signals-alert-5min', 'vigia-fila-3min',
    'vigia-latencia-diario', 'vigia-conta-diario'
  ) LOOP
    cmd := CASE j.jobname
      WHEN 'process-message-queue' THEN format($c$
        SELECT net.http_post(
          url := (SELECT base_url || '/api/agents/process-batch' FROM public.cron_config WHERE id = 1),
          headers := %s,
          body := '{}'::jsonb
        )
        WHERE EXISTS (
          SELECT 1 FROM message_queue WHERE status = 'pending' AND process_after <= now() LIMIT 1
        ) OR EXISTS (
          SELECT 1 FROM scheduled_followups WHERE status = 'pending' AND scheduled_at <= now() LIMIT 1
        );$c$, hdr)
      WHEN 'sparkbot-proactive' THEN format($c$
        SELECT net.http_post(
          url := (SELECT base_url || '/api/cron/sparkbot-proactive' FROM public.cron_config WHERE id = 1),
          headers := %s,
          body := '{}'::jsonb
        )
        WHERE pg_try_advisory_xact_lock(8675309) -- previne execução paralela (Track 12 C1)
          AND (
            EXISTS (SELECT 1 FROM assistant_scheduled_tasks WHERE status = 'pending' AND next_run_at <= now() LIMIT 1)
            OR EXISTS (SELECT 1 FROM assistant_proactive_rules WHERE enabled = true LIMIT 1) -- inclui reactive (post_meeting)
            OR EXISTS (SELECT 1 FROM bulk_message_recipients WHERE status = 'pending' AND scheduled_at <= now() LIMIT 1)
          );$c$, hdr)
      WHEN 'followup-runner' THEN format($c$
        SELECT net.http_post(
          url := (SELECT base_url || '/api/cron/followup-runner' FROM public.cron_config WHERE id = 1),
          headers := %s,
          body := '{}'::jsonb
        )
        WHERE pg_try_advisory_xact_lock(8675310)
          AND EXISTS (
            SELECT 1 FROM followup_messages fm
            JOIN followup_sequences fs ON fs.id = fm.sequence_id
            WHERE fm.status = 'pending' AND fm.scheduled_at <= now() AND fs.status IN ('scheduled', 'running')
            LIMIT 1
          );$c$, hdr)
      WHEN 'refresh-ghl-token-6h' THEN format($c$
        SELECT net.http_get(
          url := (SELECT base_url || '/api/cron/refresh-ghl-token' FROM public.cron_config WHERE id = 1),
          headers := %s,
          timeout_milliseconds := 25000
        );$c$, hdr)
      WHEN 'signals-alert-5min' THEN format($c$
        SELECT net.http_get(
          url := (SELECT base_url || '/api/cron/signals-alert' FROM public.cron_config WHERE id = 1),
          headers := %s,
          timeout_milliseconds := 25000
        );$c$, hdr)
      WHEN 'vigia-fila-3min' THEN format($c$
        SELECT net.http_get(
          url := (SELECT base_url || '/api/cron/vigia-fila?modo=fila' FROM public.cron_config WHERE id = 1),
          headers := %s,
          timeout_milliseconds := 50000
        );$c$, hdr)
      WHEN 'vigia-latencia-diario' THEN format($c$
        SELECT net.http_get(
          url := (SELECT base_url || '/api/cron/vigia-fila?modo=latencia&horas=24' FROM public.cron_config WHERE id = 1),
          headers := %s,
          timeout_milliseconds := 50000
        );$c$, hdr)
      WHEN 'vigia-conta-diario' THEN format($c$
        SELECT net.http_get(
          url := (SELECT base_url || '/api/cron/vigia-conta?horas=24' FROM public.cron_config WHERE id = 1),
          headers := %s,
          timeout_milliseconds := 55000
        );$c$, hdr)
    END;
    EXECUTE 'EXPLAIN ' || rtrim(btrim(cmd), ';');
    novos := novos || jsonb_build_object(j.jobid::text, cmd);
  END LOOP;

  -- 2ª volta: aplica.
  FOR j IN SELECT key::bigint AS jobid, value AS cmd FROM jsonb_each_text(novos) LOOP
    PERFORM cron.alter_job(j.jobid, command := j.cmd);
  END LOOP;
END $$;
