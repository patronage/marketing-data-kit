/**
 * Proofs for the DDL that adds one Sync Connection to a live tenant.
 *
 * The tenant lane provisions a tenant that holds nothing and refuses the
 * moment any target schema exists. A second provider class arrives later, at a
 * tenant that already holds its own schemas, so this script's refusals are the
 * mirror image of that one's. These tests read the emitted DDL; no test
 * reaches a database.
 */
import { describe, expect, it } from "vitest";

import {
  tenantConnectionGrantMatrix,
  tenantConnectionSchemaSql,
  tenantDestinationGrantMatrix,
  tenantDestinationSchemaSql,
} from "./sql.js";
import type { TenantDestinationPlan } from "./sql.js";

const OWNER = "ads_sync_shared_migration_owner";
const AIRBYTE_WRITER = "tenant_alpha_airbyte_writer";
const REPORTING_READER = "tenant_alpha_reporting_reader";
const CONTROL_SCHEMA = "t_tenant_alpha__ads_sync";
const REPORTING_SCHEMA = "t_tenant_alpha__ads_sync_reporting";
const FINAL_SCHEMA = "t_tenant_alpha__airbyte_google_search_console";
const RAW_SCHEMA = "t_tenant_alpha__airbyte_raw_google_search_console";
const LOCK_KEY = "t_tenant_alpha-ads-sync-tenant-schemas";

const plan: TenantDestinationPlan = {
  airbyteWriter: AIRBYTE_WRITER,
  tenantKey: "tenant-alpha",
  connectionSchemas: [
    {
      finalSchema: FINAL_SCHEMA,
      profile: "google_search_console_default",
      rawSchema: RAW_SCHEMA,
    },
  ],
  controlSchema: CONTROL_SCHEMA,
  lockKey: LOCK_KEY,
  owner: OWNER,
  reportingReader: REPORTING_READER,
  reportingSchema: REPORTING_SCHEMA,
};

describe(tenantConnectionGrantMatrix, () => {
  it("states the writer on both of the connection's schemas and the reader on neither", () => {
    // The reader reads the Reporting Contract views, which read these tables
    // as their owner. A reader grant here would let a reporting query see a
    // generation the contract has not committed (ADR 0061).
    expect(tenantConnectionGrantMatrix(plan)).toStrictEqual([
      {
        principal: "airbyteWriter",
        schema: FINAL_SCHEMA,
        schemaPrivileges: ["USAGE", "CREATE"],
        selectOnAllTables: false,
      },
      {
        principal: "airbyteWriter",
        schema: RAW_SCHEMA,
        schemaPrivileges: ["USAGE", "CREATE"],
        selectOnAllTables: false,
      },
    ]);
  });

  it("leaves the tenant's reporting schema to the provisioning lane", () => {
    // The reporting schema is provisioned once with the tenant. Adding a
    // connection must not restate a grant on it.
    expect(
      tenantConnectionGrantMatrix(plan).map(({ schema }) => schema)
    ).not.toContain(REPORTING_SCHEMA);
    expect(
      tenantDestinationGrantMatrix(plan).map(({ schema }) => schema)
    ).toContain(REPORTING_SCHEMA);
  });

  it("is the connection half of the tenant matrix, exactly", () => {
    // One matrix, two lanes. A grant either lane stops making stops being
    // demanded by both `verify` reports in the same edit.
    expect(tenantDestinationGrantMatrix(plan)).toStrictEqual([
      ...tenantConnectionGrantMatrix(plan),
      {
        principal: "reportingReader",
        schema: REPORTING_SCHEMA,
        schemaPrivileges: ["USAGE"],
        selectOnAllTables: true,
      },
    ]);
  });

  it("never names the shared owner or reaches the control schema", () => {
    for (const grant of tenantConnectionGrantMatrix(plan)) {
      expect(grant.schema).not.toBe(CONTROL_SCHEMA);
      expect(plan[grant.principal]).not.toBe(OWNER);
    }
  });
});

describe(tenantConnectionSchemaSql, () => {
  const sql = tenantConnectionSchemaSql(plan);

  it("creates only the connection's own schemas", () => {
    expect(sql).toContain(`CREATE SCHEMA "${FINAL_SCHEMA}"`);
    expect(sql).toContain(`CREATE SCHEMA "${RAW_SCHEMA}"`);
    expect(sql).not.toContain(`CREATE SCHEMA "${CONTROL_SCHEMA}"`);
    expect(sql).not.toContain(`CREATE SCHEMA "${REPORTING_SCHEMA}"`);
  });

  it("demands the tenant already exists and the connection does not", () => {
    expect(sql).toContain(
      "Ads Sync tenant connection add requires a provisioned tenant"
    );
    expect(sql).toContain(
      "Ads Sync tenant connection add requires the connection schemas to be absent"
    );
    // The tenant's own schemas are the precondition; the connection's are the
    // refusal. Swapping them would provision over a live connection.
    expect(sql).toContain(`'${CONTROL_SCHEMA}', '${REPORTING_SCHEMA}'`);
    expect(sql).toContain(`'${FINAL_SCHEMA}', '${RAW_SCHEMA}'`);
  });

  it("waits on the tenant's provisioning lock before it observes anything", () => {
    const lock = sql.indexOf(`pg_advisory_xact_lock(hashtext('${LOCK_KEY}'))`);
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(sql.indexOf("information_schema.schemata"));
    // One subject for both scripts. A subject of its own would let this script
    // read provisioning's uncommitted schemas as absent and then collide.
    expect(tenantDestinationSchemaSql(plan)).toContain(
      `pg_advisory_xact_lock(hashtext('${LOCK_KEY}'))`
    );
    expect(sql).not.toContain("-connection-add");
  });

  it("grants the writer, and never the reader, inside the same transaction", () => {
    expect(sql).toContain(
      `GRANT USAGE, CREATE ON SCHEMA "${FINAL_SCHEMA}" TO "${AIRBYTE_WRITER}"`
    );
    expect(sql).toContain(
      `GRANT USAGE, CREATE ON SCHEMA "${RAW_SCHEMA}" TO "${AIRBYTE_WRITER}"`
    );
    expect(sql).not.toContain(REPORTING_READER);
    expect(sql.startsWith("BEGIN;")).toBeTruthy();
    expect(sql.endsWith("COMMIT;")).toBeTruthy();
  });

  it("refuses a plan that states more than one connection", () => {
    expect(() =>
      tenantConnectionSchemaSql({
        ...plan,
        connectionSchemas: [
          ...plan.connectionSchemas,
          {
            finalSchema: "t_tenant_alpha__airbyte_meta_ads_performance",
            profile: "meta_ads_performance",
            rawSchema: "t_tenant_alpha__airbyte_raw_meta_ads_performance",
          },
        ],
      })
    ).toThrow(/states exactly one Sync Connection/u);
  });

  it("still refuses a plan the provisioning script would refuse", () => {
    expect(() =>
      tenantConnectionSchemaSql({ ...plan, owner: AIRBYTE_WRITER })
    ).toThrow(/must not name the shared owner as a tenant principal/u);
  });
});

describe(tenantDestinationSchemaSql, () => {
  it("emits the provisioning DDL the tenant lane emitted before the split", () => {
    // `tenantDestinationGrantMatrix` is now the connection matrix plus the
    // reporting-schema grant, and both scripts render through one helper. This
    // is the whole provisioning script, pinned: a refactor that reordered a
    // grant, dropped one, or changed the refusal would change this string.
    expect(tenantDestinationSchemaSql(plan)).toBe(
      `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('${LOCK_KEY}'));
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.schemata
    WHERE schema_name IN ('${CONTROL_SCHEMA}', '${REPORTING_SCHEMA}', '${FINAL_SCHEMA}', '${RAW_SCHEMA}')
  ) THEN
    RAISE EXCEPTION 'Ads Sync tenant provisioning requires all target schemas to be absent';
  END IF;
END $$;
CREATE SCHEMA "${CONTROL_SCHEMA}" AUTHORIZATION "${OWNER}";
CREATE SCHEMA "${REPORTING_SCHEMA}" AUTHORIZATION "${OWNER}";
CREATE SCHEMA "${FINAL_SCHEMA}" AUTHORIZATION "${OWNER}";
CREATE SCHEMA "${RAW_SCHEMA}" AUTHORIZATION "${OWNER}";
GRANT USAGE, CREATE ON SCHEMA "${FINAL_SCHEMA}" TO "${AIRBYTE_WRITER}";
GRANT USAGE, CREATE ON SCHEMA "${RAW_SCHEMA}" TO "${AIRBYTE_WRITER}";
GRANT USAGE ON SCHEMA "${REPORTING_SCHEMA}" TO "${REPORTING_READER}";
GRANT SELECT ON ALL TABLES IN SCHEMA "${REPORTING_SCHEMA}" TO "${REPORTING_READER}";
COMMIT;`
    );
  });

  it("provisions the tenant's own schemas, which the connection script never does", () => {
    const provisioning = tenantDestinationSchemaSql(plan);
    const connection = tenantConnectionSchemaSql(plan);

    for (const schema of [CONTROL_SCHEMA, REPORTING_SCHEMA]) {
      expect(provisioning).toContain(`CREATE SCHEMA "${schema}"`);
      expect(connection).not.toContain(`CREATE SCHEMA "${schema}"`);
    }
  });
});
