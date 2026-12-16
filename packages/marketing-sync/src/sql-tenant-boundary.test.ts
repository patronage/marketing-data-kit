/**
 * Proofs for the row-level boundary of the shared control schema.
 *
 * A shared warehouse holds every tenant's control rows in one `ads_sync`
 * schema. A table grant alone would let one tenant's runtime read another
 * tenant's runs, so the boundary is row-level security keyed on the Client
 * Key. These tests read the emitted DDL; no test reaches a database.
 */
import { describe, expect, it } from "vitest";

import {
  controlSchemaMigrationLedgerSql,
  controlSchemaSql,
  dropSingleTenantPolicySql,
  SHARED_CONTROL_RUNTIME_GRANTS,
  sharedControlRuntimeGrantSql,
  revokePublicSchemaUsageSql,
  TENANT_SCOPED_CONTROL_TABLES,
} from "./sql.js";

const RUNTIME_IDENTITY = "ads_sync_shared_runtime";

describe("tenant-scoped control tables", () => {
  it("stores artifact lengths beyond the signed integer boundary", () => {
    expect(controlSchemaSql).toContain("byte_length bigint");
    expect(controlSchemaSql).toContain(
      "ALTER COLUMN byte_length TYPE bigint USING byte_length::bigint"
    );
  });

  it("names every table that carries one tenant's rows", () => {
    expect([...TENANT_SCOPED_CONTROL_TABLES]).toStrictEqual([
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
    ]);
  });

  it("leaves the deployment-wide tables out of the boundary", () => {
    // Their rows belong to the deployment, not to a tenant, so a Client Key
    // on them would be a fiction.
    for (const table of ["schema_migrations"]) {
      expect([...TENANT_SCOPED_CONTROL_TABLES]).not.toContain(table);
    }
  });
});

const LEDGER_TABLE = "schema_migrations";

describe("shared control grant matrix", () => {
  it.each(Object.keys(SHARED_CONTROL_RUNTIME_GRANTS))(
    "%s is a table the shared bootstrap creates",
    (table) => {
      // The grant statements run in one transaction. A key for a table the
      // shared bootstrap never creates makes the REVOKE fail, and the whole
      // grant step rolls back.
      const ddl =
        table === LEDGER_TABLE
          ? controlSchemaMigrationLedgerSql
          : controlSchemaSql;
      expect(ddl).toContain(`CREATE TABLE IF NOT EXISTS ads_sync.${table} (`);
    }
  );

  it("creates the migration ledger outside the control schema script", () => {
    // The ledger is created by its own statement, because the shared bootstrap
    // records it in a step of its own after the schema script has run.
    expect(controlSchemaMigrationLedgerSql).toContain(
      `CREATE TABLE IF NOT EXISTS ads_sync.${LEDGER_TABLE} (`
    );
    expect(controlSchemaSql).not.toContain(`ads_sync.${LEDGER_TABLE}`);
  });

  it("keeps the migration ledger reachable by the runtime", () => {
    // The container runtime reads this row before it dispatches a Qualified
    // Run. Without the grant the shared runner fails at dispatch.
    expect(SHARED_CONTROL_RUNTIME_GRANTS[LEDGER_TABLE]).toStrictEqual([
      "SELECT",
    ]);
  });

  it("can update an existing artifact when recording an idempotent retry", () => {
    expect(SHARED_CONTROL_RUNTIME_GRANTS.sync_artifacts).toStrictEqual([
      "SELECT",
      "INSERT",
      "UPDATE",
    ]);
  });

  it("grants the runtime a privilege on every tenant-scoped table", () => {
    // A tenant-scoped table the runtime cannot reach would strand the run
    // path it exists for.
    const granted = Object.keys(SHARED_CONTROL_RUNTIME_GRANTS);
    for (const table of TENANT_SCOPED_CONTROL_TABLES) {
      expect(granted).toContain(table);
    }
  });
});

describe("control schema row-level boundary", () => {
  it.each([...TENANT_SCOPED_CONTROL_TABLES])(
    "%s enables and forces row-level security",
    (table) => {
      expect(controlSchemaSql).toContain(
        `ALTER TABLE ads_sync.${table} ENABLE ROW LEVEL SECURITY;`
      );
      // FORCE applies the policies to the table owner too. Without it the
      // migration identity would silently bypass the boundary.
      expect(controlSchemaSql).toContain(
        `ALTER TABLE ads_sync.${table} FORCE ROW LEVEL SECURITY;`
      );
    }
  );

  it.each([...TENANT_SCOPED_CONTROL_TABLES])(
    "%s admits a row only for the session's tenant",
    (table) => {
      expect(controlSchemaSql).toContain(
        `CREATE POLICY ads_sync_tenant_rows ON ads_sync.${table}
  USING (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))
  WITH CHECK (client_key IS NOT NULL AND client_key = nullif(current_setting('ads_sync.client_key', true), ''))`
      );
    }
  );

  it.each([...TENANT_SCOPED_CONTROL_TABLES])(
    "%s admits an unowned row only under single-tenant tenancy",
    (table) => {
      expect(controlSchemaSql).toContain(
        `CREATE POLICY ads_sync_single_tenant_rows ON ads_sync.${table}
  USING (client_key IS NULL AND coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant') = 'single-tenant')`
      );
    }
  );

  it.each([...TENANT_SCOPED_CONTROL_TABLES])(
    "%s stamps the session's tenant on a row that does not name one",
    (table) => {
      // The default is what lets the existing run path stay unchanged: a
      // statement that never names client_key still lands in its tenant.
      expect(controlSchemaSql).toContain(
        `ALTER TABLE ads_sync.${table}
  ALTER COLUMN client_key SET DEFAULT nullif(current_setting('ads_sync.client_key', true), '');`
      );
    }
  );

  it("drops each policy before it creates it, so a re-run converges", () => {
    for (const policy of [
      "ads_sync_tenant_rows",
      "ads_sync_single_tenant_rows",
    ]) {
      for (const table of TENANT_SCOPED_CONTROL_TABLES) {
        const dropAt = controlSchemaSql.indexOf(
          `DROP POLICY IF EXISTS ${policy} ON ads_sync.${table};`
        );
        const createAt = controlSchemaSql.indexOf(
          `CREATE POLICY ${policy} ON ads_sync.${table}`
        );
        expect(dropAt).toBeGreaterThanOrEqual(0);
        expect(dropAt).toBeLessThan(createAt);
      }
    }
  });

  it("reads an absent tenancy as single-tenant, so a one-off is unaffected", () => {
    expect(controlSchemaSql).toContain(
      "coalesce(nullif(current_setting('ads_sync.tenancy', true), ''), 'single-tenant')"
    );
  });
});

describe(dropSingleTenantPolicySql, () => {
  it.each([...TENANT_SCOPED_CONTROL_TABLES])(
    "drops the single-tenant policy on %s",
    (table) => {
      expect(dropSingleTenantPolicySql).toContain(
        `DROP POLICY IF EXISTS ads_sync_single_tenant_rows ON ads_sync.${table};`
      );
    }
  );

  it("leaves the tenant policy in place", () => {
    // A shared warehouse holds no unowned rows, so the single-tenant policy is
    // only a way in. The tenant policy is the one that must survive.
    expect(dropSingleTenantPolicySql).not.toContain("ads_sync_tenant_rows");
  });

  it("names every tenant-scoped table and no other", () => {
    const dropped = [
      ...dropSingleTenantPolicySql.matchAll(
        /ON ads_sync\.(?<table>[a-z_]+);/gu
      ),
    ].map((match) => match.groups?.table);
    expect(dropped.toSorted()).toStrictEqual([...TENANT_SCOPED_CONTROL_TABLES]);
  });
});

describe(sharedControlRuntimeGrantSql, () => {
  const sql = sharedControlRuntimeGrantSql(RUNTIME_IDENTITY);

  it("takes back any prior grant before it states the exact set", () => {
    for (const table of Object.keys(SHARED_CONTROL_RUNTIME_GRANTS)) {
      const revokeAt = sql.indexOf(
        `REVOKE ALL ON TABLE ads_sync.${table} FROM "${RUNTIME_IDENTITY}";`
      );
      const grantAt = sql.indexOf(
        `GRANT ${SHARED_CONTROL_RUNTIME_GRANTS[table as keyof typeof SHARED_CONTROL_RUNTIME_GRANTS].join(", ")} ON TABLE ads_sync.${table}`
      );
      expect(revokeAt).toBeGreaterThanOrEqual(0);
      expect(revokeAt).toBeLessThan(grantAt);
    }
  });

  it("gives the runtime no ownership and no table DDL", () => {
    expect(sql).not.toContain("CREATE SCHEMA");
    expect(sql).not.toContain("ALTER TABLE");
    expect(sql).not.toContain("OWNER TO");
    expect(sql).toContain(`GRANT USAGE ON SCHEMA ads_sync TO`);
    expect(sql).not.toContain("GRANT USAGE, CREATE ON SCHEMA ads_sync ");
  });

  it("keeps the deployment ledger read-only for the runtime", () => {
    for (const table of ["schema_migrations"] as const) {
      expect(SHARED_CONTROL_RUNTIME_GRANTS[table]).toStrictEqual(["SELECT"]);
      expect(sql).toContain(
        `GRANT SELECT ON TABLE ads_sync.${table} TO "${RUNTIME_IDENTITY}";`
      );
    }
  });

  it("gives the runtime delete only where a lease is released", () => {
    const deleters = Object.entries(SHARED_CONTROL_RUNTIME_GRANTS)
      .filter(([, privileges]) =>
        (privileges as readonly string[]).includes("DELETE")
      )
      .map(([table]) => table);
    expect(deleters).toStrictEqual(["sync_stream_leases"]);
  });

  it("states no ALTER ROLE, which the migration owner cannot run", () => {
    // A PlanetScale API identity never holds ADMIN OPTION on a sibling
    // identity, so an ALTER ROLE here rolls the whole grant transaction back.
    expect(sql).not.toContain("ALTER ROLE");
  });

  it("runs under one advisory lock, so two operators do not race", () => {
    expect(sql.startsWith("BEGIN;")).toBeTruthy();
    expect(sql).toContain(
      "pg_advisory_xact_lock(hashtext('ads-sync-shared-control-grants'))"
    );
    expect(sql.trimEnd().endsWith("COMMIT;")).toBeTruthy();
  });

  it("refuses an identity that is not a Postgres identifier", () => {
    expect(() =>
      sharedControlRuntimeGrantSql('runtime"; DROP TABLE x')
    ).toThrow(/not a usable Postgres identifier/u);
  });
});

describe(revokePublicSchemaUsageSql, () => {
  it("takes back only the PUBLIC pseudo-role's usage on schema public", () => {
    expect(revokePublicSchemaUsageSql).toBe(
      "REVOKE USAGE ON SCHEMA public FROM PUBLIC;"
    );
  });
});
