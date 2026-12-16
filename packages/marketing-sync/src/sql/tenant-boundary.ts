/**
 * The tenant boundary of the shared control schema: the row-level policies
 * every tenant-scoped control table carries, and the exact grants the shared
 * runtime identity holds on top of them.
 */
import { assertControlIdentifier } from "./identifiers.js";

/**
 * Control tables that carry one tenant's rows.
 *
 * Each one either states a Client Key directly or belongs to exactly one Sync
 * Connection, so every row in them has one tenant. The deployment-wide
 * migration ledger is not here because its rows belong to the deployment.
 */
export const TENANT_SCOPED_CONTROL_TABLES = [
  "backfill_plans",
  "sync_artifacts",
  "sync_catalog_snapshots",
  "sync_connections",
  "sync_errors",
  "sync_generation_ledger",
  "sync_run_windows",
  "sync_runs",
  "sync_state_commits",
  "sync_stream_leases",
  "sync_stream_runs",
] as const;

/** The session setting that names the tenant a control statement acts for. */
export const TENANT_CLIENT_KEY_SETTING = "ads_sync.client_key";

/** The policy that admits a one-off deployment's unowned rows. */
export const SINGLE_TENANT_POLICY_NAME = "ads_sync_single_tenant_rows";

/** The policy that admits one tenant's rows in the shared warehouse. */
export const TENANT_POLICY_NAME = "ads_sync_tenant_rows";

/** The session setting that names which tenancy the caller runs under. */
export const TENANT_TENANCY_SETTING = "ads_sync.tenancy";

/** Reads the session Client Key, treating an empty string as absent. */
const SESSION_CLIENT_KEY = `nullif(current_setting('${TENANT_CLIENT_KEY_SETTING}', true), '')`;

/**
 * Reads the session tenancy. An absent setting reads as `single-tenant`, which
 * is what a one-off deployment has always been. Only the single-tenant policy
 * reads it. The shared bootstrap drops that policy from every control table,
 * so the setting is inert in the shared warehouse. The shared runtime states
 * only the Client Key on each transaction.
 */
const SESSION_TENANCY = `coalesce(nullif(current_setting('${TENANT_TENANCY_SETTING}', true), ''), 'single-tenant')`;

/**
 * The row-level boundary of the shared control schema.
 *
 * A shared warehouse holds every tenant's control rows in one `ads_sync`
 * schema, so a table grant alone would let one tenant's runtime read another
 * tenant's runs. Row-level security keyed on the Client Key is the boundary.
 *
 * Three rules make it work. Every tenant-scoped table defaults `client_key`
 * from the session setting, so a statement stamps the tenant it acts for
 * without naming the column. The tenant policy admits a row only when its
 * Client Key equals the session Client Key. The single-tenant policy admits
 * the unowned rows of a one-off deployment, and only when the session states
 * that tenancy.
 *
 * `FORCE` applies the rules to the table owner too, so the migration identity
 * does not silently bypass them.
 */
export const TENANT_CONTROL_BOUNDARY_SQL = TENANT_SCOPED_CONTROL_TABLES.map(
  (table) => `ALTER TABLE ads_sync.${table}
  ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE ads_sync.${table}
  ALTER COLUMN client_key SET DEFAULT ${SESSION_CLIENT_KEY};
ALTER TABLE ads_sync.${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads_sync.${table} FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ${TENANT_POLICY_NAME} ON ads_sync.${table};
CREATE POLICY ${TENANT_POLICY_NAME} ON ads_sync.${table}
  USING (client_key IS NOT NULL AND client_key = ${SESSION_CLIENT_KEY})
  WITH CHECK (client_key IS NOT NULL AND client_key = ${SESSION_CLIENT_KEY});
DROP POLICY IF EXISTS ${SINGLE_TENANT_POLICY_NAME} ON ads_sync.${table};
CREATE POLICY ${SINGLE_TENANT_POLICY_NAME} ON ads_sync.${table}
  USING (client_key IS NULL AND ${SESSION_TENANCY} = 'single-tenant')
  WITH CHECK (client_key IS NULL AND ${SESSION_TENANCY} = 'single-tenant');
CREATE INDEX IF NOT EXISTS ${table}_client_key_idx
  ON ads_sync.${table} (client_key);`
).join("\n\n");

/**
 * What the shared runtime identity may do on each control table.
 *
 * The list is exact. The runtime reads and writes run state; it never holds
 * DDL, ownership, or write on the deployment ledger. A table absent from this
 * map is a table the runtime cannot reach at all.
 *
 * Every key must be a table the bootstrap creates before it states the grants.
 * `controlSchemaSql` creates all of them except `schema_migrations`, which
 * `controlSchemaMigrationLedgerSql` creates. The grant statements run in one
 * transaction, so a key for an absent table rolls the whole grant step back.
 *
 * `schema_migrations` is read-only here and it is not optional. The container
 * runtime reads that row before it dispatches a Qualified Run, and a runtime
 * that cannot read it refuses to dispatch.
 */
export const SHARED_CONTROL_RUNTIME_GRANTS = {
  backfill_plans: ["SELECT", "INSERT", "UPDATE"],
  schema_migrations: ["SELECT"],
  sync_artifacts: ["SELECT", "INSERT", "UPDATE"],
  sync_catalog_snapshots: ["SELECT", "INSERT"],
  sync_connections: ["SELECT", "INSERT", "UPDATE"],
  sync_errors: ["SELECT", "INSERT"],
  sync_generation_ledger: ["SELECT", "INSERT"],
  sync_run_windows: ["SELECT", "INSERT", "UPDATE"],
  sync_runs: ["SELECT", "INSERT", "UPDATE"],
  sync_state_commits: ["SELECT", "INSERT"],
  sync_stream_leases: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  sync_stream_runs: ["SELECT", "INSERT", "UPDATE"],
} as const satisfies Record<string, readonly string[]>;

/**
 * Remove the single-tenant policy from the shared warehouse.
 *
 * `controlSchemaSql` states both policies, because a one-off deployment runs
 * the same DDL and its rows carry no Client Key. A shared warehouse has no
 * such rows, so the policy is only a way in: a session that states no Client
 * Key would satisfy it. Dropping it leaves the tenant policy as the only way
 * to reach a control row, whatever any session sets.
 */
export const dropSingleTenantPolicySql = TENANT_SCOPED_CONTROL_TABLES.map(
  (table) =>
    `DROP POLICY IF EXISTS ${SINGLE_TENANT_POLICY_NAME} ON ads_sync.${table};`
).join("\n");

/**
 * Take back the schema `public` USAGE that Postgres grants to every role.
 *
 * A new database gives `PUBLIC` USAGE on schema `public`, so the shared
 * runtime reaches that schema without any grant of its own. The shared
 * warehouse holds tenant data, so the runtime must reach the control schema
 * and nothing else.
 */
export const revokePublicSchemaUsageSql =
  "REVOKE USAGE ON SCHEMA public FROM PUBLIC;";

/**
 * Grant the shared runtime identity its exact control-table rights.
 *
 * The statements are idempotent, and the revokes state the boundary rather
 * than assume it: a prior blanket grant is taken back before the exact set is
 * given. Row-level security still applies on top of every grant here.
 */
export const sharedControlRuntimeGrantSql = (runtimeRole: string) => {
  assertControlIdentifier(runtimeRole, "runtime identity");
  const perTable = Object.entries(SHARED_CONTROL_RUNTIME_GRANTS)
    .map(
      ([
        table,
        privileges,
      ]) => `REVOKE ALL ON TABLE ads_sync.${table} FROM "${runtimeRole}";
GRANT ${privileges.join(", ")} ON TABLE ads_sync.${table} TO "${runtimeRole}";`
    )
    .join("\n");
  return `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('ads-sync-shared-control-grants'));
REVOKE ALL ON SCHEMA ads_sync FROM "${runtimeRole}";
REVOKE ALL ON SCHEMA ads_sync_reporting FROM "${runtimeRole}";
GRANT USAGE ON SCHEMA ads_sync TO "${runtimeRole}";
GRANT USAGE ON SCHEMA ads_sync_reporting TO "${runtimeRole}";
REVOKE ALL ON ALL TABLES IN SCHEMA ads_sync FROM "${runtimeRole}";
${perTable}
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ads_sync TO "${runtimeRole}";
COMMIT;`;
};
