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