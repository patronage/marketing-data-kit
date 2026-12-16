/**
 * Committed progress and the cross-client sync progress view.
 *
 * The control schema creates the two progress functions, and the progress
 * view inlines the same queries, so both read one definition from here.
 */
import { assertControlIdentifier } from "./identifiers.js";

/**
 * Committed progress, the only watermark (#2353 decision 1).
 *
 * A connection is committed through the latest window end of a succeeded
 * forward run that wrote a state commit. A backfill run re-reads history and
 * never moves it. Runs admitted before the window columns existed carry the
 * window in their workflow params, so the function reads those too.
 *
 * The function runs with the caller's rights, so the row-level policies decide
 * what it sees. A function called from a view also runs as the view's caller,
 * so the progress view inlines the same query instead of calling it.
 */
const committedThroughSql = (connectionId: string) => `SELECT max(coalesce(
    run.window_end,
    (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
  ))
  FROM ads_sync.sync_runs AS run
  WHERE run.connection_id = ${connectionId}
    AND run.status = 'succeeded'
    AND run.backfill_plan_id IS NULL
    AND run.trigger_type NOT IN ('attended_backfill', 'backfill')
    AND EXISTS (
      SELECT 1
      FROM ads_sync.sync_state_commits AS state_commit
      WHERE state_commit.run_id = run.id
    )`;

/**
 * The start of committed report coverage: the earliest date from which every
 * day up to committed progress is held by a succeeded run that wrote a state
 * commit, forward or backfill. Windows are merged into contiguous ranges, and
 * the range that ends latest is the one that reaches committed progress,
 * because a backfill window never ends after it.
 */
const coveredFromSql = (connectionId: string) => `WITH committed AS (
    SELECT
      coalesce(run.window_start, (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz) AS window_start,
      coalesce(run.window_end, (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz) AS window_end
    FROM ads_sync.sync_runs AS run
    WHERE run.connection_id = ${connectionId}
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
  )`;

/** The committed-coverage function the control schema creates. */
export const COVERED_FROM_FUNCTION_SQL = `CREATE OR REPLACE FUNCTION ads_sync.covered_from(target_connection_id text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $covered_from$
  ${coveredFromSql("target_connection_id")}
$covered_from$;`;

/** The committed-progress function the control schema creates. */
export const COMMITTED_THROUGH_FUNCTION_SQL = `CREATE OR REPLACE FUNCTION ads_sync.committed_through(target_connection_id text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $committed_through$
  ${committedThroughSql("target_connection_id")}
$committed_through$;`;

/** The no-login role that owns the cross-client progress view. */
export const SYNC_PROGRESS_VIEW_OWNER = "ads_sync_progress_owner";

/** The policy that lets the view owner read every tenant's progress rows. */
export const SYNC_PROGRESS_POLICY_NAME = "ads_sync_progress_rows";

/** The control tables the progress view reads, and nothing else. */
export const SYNC_PROGRESS_SOURCE_TABLES = [
  "backfill_plans",
  "sync_connections",
  "sync_run_windows",
  "sync_runs",
  "sync_state_commits",
] as const;

/**
 * One row per Sync Connection across every tenant (#2353 decision 5).
 *
 * The view states progress facts only: identity, enablement, the pinned
 * credential ref (a name and a version, never a value), committed progress,
 * the latest forward run, the failure backoff, and the newest backfill plan.
 * It carries no ad data, no source identity, and no state.
 */
const SYNC_PROGRESS_VIEW_SQL = `DROP VIEW IF EXISTS ads_sync.sync_progress;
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
  (${committedThroughSql("connection.id")}) AS committed_through,
  (${coveredFromSql("connection.id")}) AS covered_from,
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
) AS plan_windows ON true;`;

/**
 * Create the progress view and its one reader.
 *
 * Every control table forces row-level security, so a view owned by the
 * migration owner would see no tenant at all. The view is owned instead by a
 * no-login role whose only policy is read-all on the five tables the view
 * reads. The reader identity gets `SELECT` on the view and nothing else: no
 * table grant, so it cannot reach state, source identity, or artifacts.
 *
 * The view is dropped and created rather than replaced, because a replace
 * cannot add a column anywhere but the end. The drop, the create, and the
 * grants share one transaction, so the reader never sees the view missing.
 */
export const syncProgressViewSql = (readerRole: string) => `BEGIN;
${syncProgressViewStatementsSql(readerRole)}
COMMIT;`;

/**
 * The statements of `syncProgressViewSql` without its transaction, for a
 * caller that already holds one, such as `marketing-sync demo seed --tenant`.
 */
export const syncProgressViewStatementsSql = (readerRole: string) => {
  assertControlIdentifier(readerRole, "progress reader identity");
  const owner = SYNC_PROGRESS_VIEW_OWNER;
  const perTable = SYNC_PROGRESS_SOURCE_TABLES.map(
    (table) => `GRANT SELECT ON TABLE ads_sync.${table} TO "${owner}";
DROP POLICY IF EXISTS ${SYNC_PROGRESS_POLICY_NAME} ON ads_sync.${table};
CREATE POLICY ${SYNC_PROGRESS_POLICY_NAME} ON ads_sync.${table}
  FOR SELECT TO "${owner}" USING (true);`
  ).join("\n");
  return `SELECT pg_advisory_xact_lock(hashtext('ads-sync-progress-view'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${owner}') THEN
    CREATE ROLE "${owner}" NOLOGIN;
  END IF;
END $$;
GRANT "${owner}" TO CURRENT_USER WITH SET TRUE;
GRANT USAGE ON SCHEMA ads_sync TO "${owner}";
${perTable}
${SYNC_PROGRESS_VIEW_SQL}
GRANT CREATE ON SCHEMA ads_sync TO "${owner}";
ALTER VIEW ads_sync.sync_progress OWNER TO "${owner}";
REVOKE CREATE ON SCHEMA ads_sync FROM "${owner}";
REVOKE ALL ON ads_sync.sync_progress FROM PUBLIC;
REVOKE ALL ON SCHEMA ads_sync FROM "${readerRole}";
REVOKE ALL ON ALL TABLES IN SCHEMA ads_sync FROM "${readerRole}";
GRANT USAGE ON SCHEMA ads_sync TO "${readerRole}";
GRANT SELECT ON ads_sync.sync_progress TO "${readerRole}";`;
};
