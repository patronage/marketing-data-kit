BEGIN;
SELECT pg_advisory_xact_lock(hashtext('ads-sync-progress-view'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ads_sync_progress_owner') THEN
    CREATE ROLE "ads_sync_progress_owner" NOLOGIN;
  END IF;
END $$;
GRANT "ads_sync_progress_owner" TO CURRENT_USER WITH SET TRUE;
GRANT USAGE ON SCHEMA ads_sync TO "ads_sync_progress_owner";
GRANT SELECT ON TABLE ads_sync.backfill_plans TO "ads_sync_progress_owner";
DROP POLICY IF EXISTS ads_sync_progress_rows ON ads_sync.backfill_plans;
CREATE POLICY ads_sync_progress_rows ON ads_sync.backfill_plans
  FOR SELECT TO "ads_sync_progress_owner" USING (true);
GRANT SELECT ON TABLE ads_sync.sync_connections TO "ads_sync_progress_owner";
DROP POLICY IF EXISTS ads_sync_progress_rows ON ads_sync.sync_connections;
CREATE POLICY ads_sync_progress_rows ON ads_sync.sync_connections
  FOR SELECT TO "ads_sync_progress_owner" USING (true);
GRANT SELECT ON TABLE ads_sync.sync_run_windows TO "ads_sync_progress_owner";
DROP POLICY IF EXISTS ads_sync_progress_rows ON ads_sync.sync_run_windows;
CREATE POLICY ads_sync_progress_rows ON ads_sync.sync_run_windows
  FOR SELECT TO "ads_sync_progress_owner" USING (true);
GRANT SELECT ON TABLE ads_sync.sync_runs TO "ads_sync_progress_owner";
DROP POLICY IF EXISTS ads_sync_progress_rows ON ads_sync.sync_runs;
CREATE POLICY ads_sync_progress_rows ON ads_sync.sync_runs
  FOR SELECT TO "ads_sync_progress_owner" USING (true);
GRANT SELECT ON TABLE ads_sync.sync_state_commits TO "ads_sync_progress_owner";
DROP POLICY IF EXISTS ads_sync_progress_rows ON ads_sync.sync_state_commits;
CREATE POLICY ads_sync_progress_rows ON ads_sync.sync_state_commits
  FOR SELECT TO "ads_sync_progress_owner" USING (true);
DROP VIEW IF EXISTS ads_sync.sync_progress;
CREATE VIEW ads_sync.sync_progress AS
SELECT
  connection.client_key,
  connection.id AS connection_id,
  connection.provider,
  connection.airbyte_schema AS destination_schema,
  connection.property,
  connection.connection_version,
  connection.credential_ref_name,
  connection.credential_ref_version,
  connection.status = 'enabled' AS enabled,
  connection.status AS connection_status,
  (SELECT max(coalesce(
    run.window_end,
    (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
  ))
  FROM ads_sync.sync_runs AS run
  WHERE run.connection_id = connection.id
    AND run.status = 'succeeded'
    AND run.backfill_plan_id IS NULL
    AND run.trigger_type NOT IN ('attended_backfill', 'backfill')
    AND EXISTS (
      SELECT 1
      FROM ads_sync.sync_state_commits AS state_commit
      WHERE state_commit.run_id = run.id
    )) AS committed_through,
  (WITH committed AS (
    SELECT
      coalesce(run.window_start, (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz) AS window_start,
      coalesce(run.window_end, (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz) AS window_end
    FROM ads_sync.sync_runs AS run
    WHERE run.connection_id = connection.id
      AND run.status = 'succeeded'
      AND EXISTS (
        SELECT 1
        FROM ads_sync.sync_state_commits AS state_commit
        WHERE state_commit.run_id = run.id
      )
  ),
  ordered AS (
    SELECT window_start, window_end,
      max(window_end) OVER (
        ORDER BY window_start, window_end
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS reached
    FROM committed
    WHERE window_start IS NOT NULL AND window_end IS NOT NULL
  ),
  ranges AS (
    SELECT window_start, window_end,
      sum(CASE WHEN reached IS NULL OR window_start > reached THEN 1 ELSE 0 END)
        OVER (ORDER BY window_start, window_end) AS range_id
    FROM ordered
  )
  SELECT min(window_start)
  FROM ranges
  WHERE range_id = (
    SELECT range_id FROM ranges ORDER BY window_end DESC LIMIT 1
  )) AS covered_from,
  latest.id AS latest_run_id,
  latest.status AS latest_run_status,
  latest.started_at AS latest_run_started_at,
  latest.finished_at AS latest_run_finished_at,
  latest.error_type AS latest_run_error_type,
  connection.consecutive_failures,
  connection.next_run_at,
  plan.id AS backfill_plan_id,
  plan.status AS backfill_status,
  plan.window_start AS backfill_window_start,
  plan.window_end AS backfill_window_end,
  coalesce(plan_windows.done, 0) AS backfill_windows_done,
  CASE WHEN plan.id IS NULL THEN NULL ELSE ceil(
    extract(epoch FROM plan.window_end - plan.window_start)
      / (86400 * plan.window_step_days)
  )::integer END AS backfill_windows_total,
  plan.covered_back_to AS backfill_covered_back_to,
  plan.stop_reason AS backfill_stop_reason,
  plan.last_error_type AS backfill_last_error_type
FROM ads_sync.sync_connections AS connection
LEFT JOIN LATERAL (
  SELECT run.id, run.status, run.started_at, run.finished_at, run.error_type
  FROM ads_sync.sync_runs AS run
  WHERE run.connection_id = connection.id
    AND run.backfill_plan_id IS NULL
    AND run.trigger_type NOT IN ('attended_backfill', 'backfill')
    AND run.status <> 'no_new_final_data'
  ORDER BY run.started_at DESC
  LIMIT 1
) AS latest ON true
LEFT JOIN LATERAL (
  SELECT candidate.*
  FROM ads_sync.backfill_plans AS candidate
  WHERE candidate.connection_id = connection.id
  ORDER BY candidate.created_at DESC
  LIMIT 1
) AS plan ON true
LEFT JOIN LATERAL (
  SELECT count(*)::integer AS done
  FROM ads_sync.sync_run_windows AS run_window
  WHERE run_window.backfill_plan_id = plan.id
    AND run_window.status = 'succeeded'
) AS plan_windows ON true;
GRANT CREATE ON SCHEMA ads_sync TO "ads_sync_progress_owner";
ALTER VIEW ads_sync.sync_progress OWNER TO "ads_sync_progress_owner";
REVOKE CREATE ON SCHEMA ads_sync FROM "ads_sync_progress_owner";
REVOKE ALL ON ads_sync.sync_progress FROM PUBLIC;
REVOKE ALL ON SCHEMA ads_sync FROM "ads_sync_progress_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA ads_sync FROM "ads_sync_progress_reader";
GRANT USAGE ON SCHEMA ads_sync TO "ads_sync_progress_reader";
GRANT SELECT ON ads_sync.sync_progress TO "ads_sync_progress_reader";
COMMIT;