
CREATE SCHEMA IF NOT EXISTS ads_sync;
CREATE SCHEMA IF NOT EXISTS ads_sync_reporting;

-- These deployment-wide tables belonged to the retired hosted one-off
-- runtime. Drop the referencing table first, then its transition ledger.
DROP TABLE IF EXISTS ads_sync.instance_lifecycle;
DROP TABLE IF EXISTS ads_sync.lifecycle_transitions;
DROP TABLE IF EXISTS ads_sync.scheduler_tick_health;
DROP FUNCTION IF EXISTS ads_sync.lifecycle_evidence_is_valid(jsonb);
DROP FUNCTION IF EXISTS ads_sync.lifecycle_waivers_are_valid(jsonb);
DROP FUNCTION IF EXISTS ads_sync.reject_lifecycle_transition_mutation();

CREATE TABLE IF NOT EXISTS ads_sync.sync_connections (
  id text PRIMARY KEY,
  client_key text,
  provider text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  account_id text,
  source_identity jsonb,
  source_config_ref text,
  source_config_fingerprint text,
  state_config_ref text,
  configured_catalog_ref text,
  configured_catalog_hash text,
  selected_streams jsonb NOT NULL DEFAULT '[]'::jsonb,
  stream_group text NOT NULL DEFAULT '',
  stream_name text NOT NULL,
  airbyte_schema text NOT NULL,
  status text NOT NULL DEFAULT 'enabled',
  reporting_enabled boolean NOT NULL DEFAULT false,
  schedule_cron text,
  schedule_every_minutes integer,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_dispatch_succeeded_at timestamptz,
  last_dispatch_failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The tenant a connection belongs to, as a Client Key. It stays nullable so a
-- single-tenant deployment keeps one unowned row set; the multi-tenant
-- dispatch route refuses any connection that states no Client Key.
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '';
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS source_identity jsonb;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS source_config_ref text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS source_config_fingerprint text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS configured_catalog_ref text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS configured_catalog_hash text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS selected_streams jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS stream_group text NOT NULL DEFAULT '';
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS reporting_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS schedule_cron text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS schedule_every_minutes integer;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS state_config_ref text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS next_run_at timestamptz;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS last_run_at timestamptz;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS last_dispatch_succeeded_at timestamptz;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS last_dispatch_failed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS sync_connections_enabled_schema_idx
  ON ads_sync.sync_connections (airbyte_schema)
  WHERE status = 'enabled';

DROP INDEX IF EXISTS ads_sync.sync_connections_reporting_provider_idx;
DROP INDEX IF EXISTS ads_sync.sync_connections_enabled_reporting_provider_idx;

-- One reporting connection per provider, per tenant. A shared warehouse holds
-- many tenants, so uniqueness on the provider alone would refuse the second
-- tenant. A one-off deployment states no Client Key, and its rows keep the
-- original single-tenant rule through the second index.
CREATE UNIQUE INDEX IF NOT EXISTS sync_connections_enabled_reporting_tenant_provider_idx
  ON ads_sync.sync_connections (client_key, provider)
  WHERE reporting_enabled = true AND status = 'enabled' AND client_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sync_connections_enabled_reporting_provider_idx
  ON ads_sync.sync_connections (provider)
  WHERE reporting_enabled = true AND status = 'enabled' AND client_key IS NULL;

CREATE INDEX IF NOT EXISTS sync_connections_due_idx
  ON ads_sync.sync_connections (next_run_at)
  WHERE status = 'enabled';

CREATE TABLE IF NOT EXISTS ads_sync.backfill_plans (
  id text PRIMARY KEY,
  connection_id text NOT NULL REFERENCES ads_sync.sync_connections(id),
  provider text NOT NULL,
  stream_group text,
  status text NOT NULL DEFAULT 'active',
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  window_step_days integer NOT NULL,
  max_windows_per_run integer NOT NULL,
  next_window_start timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  stop_reason text
);

ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS stream_group text;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS max_windows_per_run integer NOT NULL DEFAULT 1;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS next_window_start timestamptz;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS stop_reason text;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;

UPDATE ads_sync.backfill_plans
SET window_end = window_start + interval '1 day'
WHERE window_end <= window_start;

UPDATE ads_sync.backfill_plans
SET window_step_days = 1
WHERE window_step_days <= 0;

UPDATE ads_sync.backfill_plans
SET max_windows_per_run = 1
WHERE max_windows_per_run <= 0;

UPDATE ads_sync.backfill_plans
SET next_window_start = window_start
WHERE next_window_start IS NULL;

ALTER TABLE ads_sync.backfill_plans
  ALTER COLUMN next_window_start SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'backfill_plans_window_order_chk'
  ) THEN
    ALTER TABLE ads_sync.backfill_plans
      ADD CONSTRAINT backfill_plans_window_order_chk CHECK (window_start < window_end);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'backfill_plans_window_step_days_chk'
  ) THEN
    ALTER TABLE ads_sync.backfill_plans
      ADD CONSTRAINT backfill_plans_window_step_days_chk CHECK (window_step_days > 0);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'backfill_plans_max_windows_per_run_chk'
  ) THEN
    ALTER TABLE ads_sync.backfill_plans
      ADD CONSTRAINT backfill_plans_max_windows_per_run_chk CHECK (max_windows_per_run > 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS backfill_plans_active_connection_idx
  ON ads_sync.backfill_plans (connection_id, next_window_start)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS backfill_plans_active_window_idx
  ON ads_sync.backfill_plans (
    connection_id,
    COALESCE(stream_group, ''),
    window_start,
    window_end
  )
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS ads_sync.sync_run_windows (
  id text PRIMARY KEY,
  backfill_plan_id text NOT NULL REFERENCES ads_sync.backfill_plans(id),
  run_id text,
  connection_id text NOT NULL REFERENCES ads_sync.sync_connections(id),
  provider text NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  attempt integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_message text
);

ALTER TABLE ads_sync.sync_run_windows
  ADD COLUMN IF NOT EXISTS run_id text;
ALTER TABLE ads_sync.sync_run_windows
  ADD COLUMN IF NOT EXISTS finished_at timestamptz;
ALTER TABLE ads_sync.sync_run_windows
  ADD COLUMN IF NOT EXISTS error_message text;

UPDATE ads_sync.sync_run_windows
SET window_end = window_start + interval '1 day'
WHERE window_end <= window_start;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sync_run_windows_window_order_chk'
  ) THEN
    ALTER TABLE ads_sync.sync_run_windows
      ADD CONSTRAINT sync_run_windows_window_order_chk CHECK (window_start < window_end);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS sync_run_windows_plan_window_idx
  ON ads_sync.sync_run_windows (
    backfill_plan_id,
    connection_id,
    window_start,
    window_end
  );

CREATE TABLE IF NOT EXISTS ads_sync.sync_runs (
  id text PRIMARY KEY,
  connection_id text REFERENCES ads_sync.sync_connections(id),
  backfill_plan_id text REFERENCES ads_sync.backfill_plans(id),
  run_window_id text REFERENCES ads_sync.sync_run_windows(id),
  workflow_instance_id text,
  admission_identity jsonb,
  workflow_params jsonb,
  schedule_anchor timestamptz,
  trigger_type text NOT NULL,
  requested_providers jsonb NOT NULL,
  status text NOT NULL,
  completion_state_committed boolean,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_type text,
  error_message text
);

ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS connection_id text REFERENCES ads_sync.sync_connections(id);
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS backfill_plan_id text REFERENCES ads_sync.backfill_plans(id);
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS run_window_id text REFERENCES ads_sync.sync_run_windows(id);
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS workflow_instance_id text;
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS admission_identity jsonb;
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS workflow_params jsonb;
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS schedule_anchor timestamptz;
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS completion_state_committed boolean;

CREATE TABLE IF NOT EXISTS ads_sync.sync_stream_runs (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES ads_sync.sync_runs(id),
  connection_id text REFERENCES ads_sync.sync_connections(id),
  provider text NOT NULL,
  stream_name text NOT NULL,
  status text NOT NULL,
  source_record_count integer NOT NULL DEFAULT 0,
  state_count integer NOT NULL DEFAULT 0,
  generation_id bigint,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_type text,
  error_message text
);

ALTER TABLE ads_sync.sync_stream_runs
  ADD COLUMN IF NOT EXISTS connection_id text REFERENCES ads_sync.sync_connections(id);

CREATE TABLE IF NOT EXISTS ads_sync.sync_state_commits (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES ads_sync.sync_runs(id),
  stream_run_id text NOT NULL REFERENCES ads_sync.sync_stream_runs(id),
  connection_id text REFERENCES ads_sync.sync_connections(id),
  provider text NOT NULL,
  stream_name text NOT NULL,
  source_config_hash text,
  configured_catalog_hash text,
  state_json jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ads_sync.sync_state_commits
  ADD COLUMN IF NOT EXISTS source_config_hash text;

ALTER TABLE ads_sync.sync_state_commits
  ADD COLUMN IF NOT EXISTS configured_catalog_hash text;

ALTER TABLE ads_sync.sync_state_commits
  ADD COLUMN IF NOT EXISTS connection_id text REFERENCES ads_sync.sync_connections(id);

CREATE TABLE IF NOT EXISTS ads_sync.sync_generation_ledger (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES ads_sync.sync_runs(id),
  stream_run_id text NOT NULL REFERENCES ads_sync.sync_stream_runs(id),
  connection_id text REFERENCES ads_sync.sync_connections(id),
  destination_schema text,
  provider text NOT NULL,
  stream_name text NOT NULL,
  generation_id bigint NOT NULL,
  sync_id bigint NOT NULL,
  minimum_generation_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ads_sync.sync_generation_ledger
  ADD COLUMN IF NOT EXISTS connection_id text REFERENCES ads_sync.sync_connections(id);

ALTER TABLE ads_sync.sync_generation_ledger
  ADD COLUMN IF NOT EXISTS destination_schema text;

UPDATE ads_sync.sync_generation_ledger AS generation
SET destination_schema = connection.airbyte_schema
FROM ads_sync.sync_connections AS connection
WHERE generation.destination_schema IS NULL
  AND generation.connection_id = connection.id;

CREATE TABLE IF NOT EXISTS ads_sync.sync_artifacts (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES ads_sync.sync_runs(id),
  stream_run_id text REFERENCES ads_sync.sync_stream_runs(id),
  provider text,
  artifact_kind text NOT NULL,
  r2_key text NOT NULL,
  content_type text,
  byte_length bigint,
  sha256 text,
  line_count integer,
  record_count integer,
  state_count integer,
  log_count integer,
  trace_count integer,
  first_record_emitted_at timestamptz,
  last_record_emitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS sha256 text;
ALTER TABLE ads_sync.sync_artifacts
  ALTER COLUMN byte_length TYPE bigint USING byte_length::bigint;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS line_count integer;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS record_count integer;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS state_count integer;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS log_count integer;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS trace_count integer;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS first_record_emitted_at timestamptz;
ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS last_record_emitted_at timestamptz;

CREATE TABLE IF NOT EXISTS ads_sync.sync_catalog_snapshots (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES ads_sync.sync_runs(id),
  stream_run_id text REFERENCES ads_sync.sync_stream_runs(id),
  provider text NOT NULL,
  stream_name text NOT NULL,
  catalog_hash text,
  catalog_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ads_sync.sync_errors (
  id text PRIMARY KEY,
  run_id text REFERENCES ads_sync.sync_runs(id),
  stream_run_id text REFERENCES ads_sync.sync_stream_runs(id),
  provider text,
  error_type text NOT NULL,
  error_message text NOT NULL,
  error_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ads_sync.sync_stream_leases (
  lease_key text PRIMARY KEY,
  run_id text NOT NULL,
  stream_run_id text NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sync_stream_runs_run_started_idx
  ON ads_sync.sync_stream_runs (run_id, started_at);

CREATE INDEX IF NOT EXISTS sync_stream_runs_provider_stream_status_idx
  ON ads_sync.sync_stream_runs (provider, stream_name, status);

CREATE INDEX IF NOT EXISTS sync_state_commits_provider_stream_hash_idx
  ON ads_sync.sync_state_commits (
    provider,
    stream_name,
    source_config_hash,
    configured_catalog_hash,
    committed_at DESC
  );

CREATE UNIQUE INDEX IF NOT EXISTS sync_state_commits_stream_run_idx
  ON ads_sync.sync_state_commits (stream_run_id);

CREATE INDEX IF NOT EXISTS sync_artifacts_run_stream_idx
  ON ads_sync.sync_artifacts (run_id, stream_run_id);

CREATE INDEX IF NOT EXISTS sync_errors_run_stream_created_idx
  ON ads_sync.sync_errors (run_id, stream_run_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS sync_catalog_snapshots_stream_run_idx
  ON ads_sync.sync_catalog_snapshots (stream_run_id)
  WHERE stream_run_id IS NOT NULL;

-- A generation id is a millisecond timestamp, so uniqueness across every
-- tenant on provider and stream refused a second tenant's run that started in
-- the same millisecond, and that run's rows never became visible. A
-- generation is unique per connection and stream, which the index below holds.
DROP INDEX IF EXISTS ads_sync.sync_generation_ledger_provider_stream_generation_idx;

CREATE UNIQUE INDEX IF NOT EXISTS sync_generation_ledger_connection_stream_generation_idx
  ON ads_sync.sync_generation_ledger (connection_id, stream_name, generation_id)
  WHERE connection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sync_generation_ledger_reporting_visibility_idx
  ON ads_sync.sync_generation_ledger (provider, destination_schema, generation_id)
  WHERE destination_schema IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sync_artifacts_stream_kind_idx
  ON ads_sync.sync_artifacts (stream_run_id, artifact_kind)
  WHERE stream_run_id IS NOT NULL;

-- The runtime keeps itself current, so the connection row carries what a run
-- needs to resolve custody: the pinned credential ref and the registry
-- version it was pinned at. Both are names, never values (ADR 0054).
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS connection_version integer NOT NULL DEFAULT 1;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS property text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS credential_ref_name text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS credential_ref_version text;
ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0;

-- The window a run reads. The checker plans it; committed progress is the
-- latest window end of a forward run that committed state.
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS window_start timestamptz;
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS window_end timestamptz;
-- When a run's outcome counted toward its connection or plan, so a retried
-- bookkeeping step counts it once.
ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS outcome_recorded_at timestamptz;

CREATE INDEX IF NOT EXISTS sync_runs_connection_started_idx
  ON ads_sync.sync_runs (connection_id, started_at DESC);

ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS covered_back_to timestamptz;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0;
ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS last_error_type text;

CREATE OR REPLACE FUNCTION ads_sync.committed_through(target_connection_id text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $committed_through$
  SELECT max(coalesce(
    run.window_end,
    (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
  ))
  FROM ads_sync.sync_runs AS run
  WHERE run.connection_id = target_connection_id
    AND run.status = 'succeeded'
    AND run.backfill_plan_id IS NULL
    AND run.trigger_type NOT IN ('attended_backfill', 'backfill')
    AND EXISTS (
      SELECT 1
      FROM ads_sync.sync_state_commits AS state_commit
      WHERE state_commit.run_id = run.id
    )
$committed_through$;

CREATE OR REPLACE FUNCTION ads_sync.covered_from(target_connection_id text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $covered_from$
  WITH committed AS (
    SELECT
      coalesce(run.window_start, (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz) AS window_start,
      coalesce(run.window_end, (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz) AS window_end
    FROM ads_sync.sync_runs AS run
    WHERE run.connection_id = target_connection_id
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
  )
$covered_from$;

ALTER TABLE ads_sync.backfill_plans
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.backfill_plans
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.backfill_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.backfill_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.backfill_plans;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.backfill_plans
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.backfill_plans;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.backfill_plans
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS backfill_plans_client_key_idx
  ON ads_sync.backfill_plans (client_key);

ALTER TABLE ads_sync.sync_artifacts
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_artifacts
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_artifacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_artifacts;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_artifacts
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_artifacts;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_artifacts
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_artifacts_client_key_idx
  ON ads_sync.sync_artifacts (client_key);

ALTER TABLE ads_sync.sync_catalog_snapshots
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_catalog_snapshots
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_catalog_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_catalog_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_catalog_snapshots;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_catalog_snapshots
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_catalog_snapshots;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_catalog_snapshots
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_catalog_snapshots_client_key_idx
  ON ads_sync.sync_catalog_snapshots (client_key);

ALTER TABLE ads_sync.sync_connections
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_connections
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_connections;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_connections
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_connections;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_connections
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_connections_client_key_idx
  ON ads_sync.sync_connections (client_key);

ALTER TABLE ads_sync.sync_errors
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_errors
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_errors ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_errors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_errors;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_errors
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_errors;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_errors
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_errors_client_key_idx
  ON ads_sync.sync_errors (client_key);

ALTER TABLE ads_sync.sync_generation_ledger
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_generation_ledger
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_generation_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_generation_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_generation_ledger;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_generation_ledger
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_generation_ledger;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_generation_ledger
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_generation_ledger_client_key_idx
  ON ads_sync.sync_generation_ledger (client_key);

ALTER TABLE ads_sync.sync_run_windows
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_run_windows
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_run_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_run_windows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_run_windows;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_run_windows
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_run_windows;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_run_windows
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_run_windows_client_key_idx
  ON ads_sync.sync_run_windows (client_key);

ALTER TABLE ads_sync.sync_runs
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_runs
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_runs;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_runs
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_runs;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_runs
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_runs_client_key_idx
  ON ads_sync.sync_runs (client_key);

ALTER TABLE ads_sync.sync_state_commits
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_state_commits
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_state_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_state_commits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_state_commits;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_state_commits
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_state_commits;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_state_commits
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_state_commits_client_key_idx
  ON ads_sync.sync_state_commits (client_key);

ALTER TABLE ads_sync.sync_stream_leases
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_stream_leases
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_stream_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_stream_leases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_stream_leases;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_stream_leases
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_stream_leases;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_stream_leases
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_stream_leases_client_key_idx
  ON ads_sync.sync_stream_leases (client_key);

ALTER TABLE ads_sync.sync_stream_runs
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.sync_stream_runs
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');
ALTER TABLE ads_sync.sync_stream_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.sync_stream_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ads_sync_tenant_rows ON ads_sync.sync_stream_runs;
CREATE POLICY ads_sync_tenant_rows ON ads_sync.sync_stream_runs
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''));
DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.sync_stream_runs;
CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.sync_stream_runs
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')
  WITH CHECK (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant');
CREATE INDEX IF NOT EXISTS sync_stream_runs_client_key_idx
  ON ads_sync.sync_stream_runs (client_key);


SELECT jsonb_build_object(
  'schemas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', namespace.nspname,
      'owner', pg_get_userbyid(namespace.nspowner),
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(namespace.nspacl) AS acl
      ), '[]'::jsonb)
    ) ORDER BY namespace.nspname)
    FROM pg_namespace AS namespace
    WHERE namespace.nspname IN (
      'ads_sync',
      'ads_sync_reporting',
      'airbyte_internal',
      'airbyte_google_ads',
      'airbyte_meta_ads',
      'airbyte_meta_ads_metadata'
    )
  ), '[]'::jsonb),
  'relations', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'name', relation.relname,
      'kind', relation.relkind,
      'owner', pg_get_userbyid(relation.relowner),
      'persistence', relation.relpersistence,
      'rowSecurity', relation.relrowsecurity,
      'forceRowSecurity', relation.relforcerowsecurity,
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(relation.relacl) AS acl
      ), '[]'::jsonb),
      'viewDefinition', CASE
        WHEN relation.relkind IN ('v', 'm') THEN pg_get_viewdef(relation.oid, true)
        ELSE NULL
      END
    ) ORDER BY namespace.nspname, relation.relname)
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
  ), '[]'::jsonb),
  'columns', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'position', attribute.attnum,
      'name', attribute.attname,
      'type', pg_catalog.format_type(attribute.atttypid, attribute.atttypmod),
      'notNull', attribute.attnotnull,
      'identity', attribute.attidentity,
      'generated', attribute.attgenerated,
      'default', pg_get_expr(default_value.adbin, default_value.adrelid),
      'collation', CASE
        WHEN attribute.attcollation = 0 THEN NULL
        ELSE collation_namespace.nspname || '.' || collation_row.collname
      END
    ) ORDER BY namespace.nspname, relation.relname, attribute.attnum)
    FROM pg_attribute AS attribute
    JOIN pg_class AS relation ON relation.oid = attribute.attrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    LEFT JOIN pg_attrdef AS default_value
      ON default_value.adrelid = attribute.attrelid
      AND default_value.adnum = attribute.attnum
    LEFT JOIN pg_collation AS collation_row
      ON collation_row.oid = attribute.attcollation
    LEFT JOIN pg_namespace AS collation_namespace
      ON collation_namespace.oid = collation_row.collnamespace
    WHERE namespace.nspname = 'ads_sync'
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ), '[]'::jsonb),
  'constraints', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'name', constraint_row.conname,
      'type', constraint_row.contype,
      'definition', pg_get_constraintdef(constraint_row.oid, true),
      'validated', constraint_row.convalidated,
      'deferrable', constraint_row.condeferrable,
      'deferred', constraint_row.condeferred
    ) ORDER BY namespace.nspname, relation.relname, constraint_row.conname)
    FROM pg_constraint AS constraint_row
    JOIN pg_class AS relation ON relation.oid = constraint_row.conrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'indexes', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'name', index_relation.relname,
      'definition', pg_get_indexdef(index_row.indexrelid),
      'valid', index_row.indisvalid,
      'ready', index_row.indisready,
      'live', index_row.indislive
    ) ORDER BY namespace.nspname, relation.relname, index_relation.relname)
    FROM pg_index AS index_row
    JOIN pg_class AS relation ON relation.oid = index_row.indrelid
    JOIN pg_class AS index_relation ON index_relation.oid = index_row.indexrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'functions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'name', procedure_row.proname,
      'identityArguments', pg_get_function_identity_arguments(procedure_row.oid),
      'owner', pg_get_userbyid(procedure_row.proowner),
      'definition', pg_get_functiondef(procedure_row.oid)
    ) ORDER BY namespace.nspname, procedure_row.proname, pg_get_function_identity_arguments(procedure_row.oid))
    FROM pg_proc AS procedure_row
    JOIN pg_namespace AS namespace ON namespace.oid = procedure_row.pronamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'defaultPrivileges', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'owner', owner.rolname,
      'objectType', default_acl.defaclobjtype,
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(default_acl.defaclacl) AS acl
      ), '[]'::jsonb)
    ) ORDER BY namespace.nspname, owner.rolname, default_acl.defaclobjtype)
    FROM pg_default_acl AS default_acl
    JOIN pg_namespace AS namespace ON namespace.oid = default_acl.defaclnamespace
    JOIN pg_roles AS owner ON owner.oid = default_acl.defaclrole
    WHERE namespace.nspname IN (
      'ads_sync',
      'ads_sync_reporting',
      'airbyte_internal',
      'airbyte_google_ads',
      'airbyte_meta_ads',
      'airbyte_meta_ads_metadata'
    )
  ), '[]'::jsonb)
) AS catalog_snapshot
