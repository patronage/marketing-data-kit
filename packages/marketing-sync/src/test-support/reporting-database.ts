/**
 * A real Postgres for tests of the Reporting Contract: PGlite, in process.
 *
 * The harness applies the package's control schema and reporting views as the
 * package renders them, byte for byte. It never edits the SQL under test. What
 * it adds is only what a deployment would already hold: the Direct Load
 * tables Airbyte creates, the rows it writes, and the committed-run evidence a
 * Qualified Run leaves in the control ledger.
 *
 * Every Direct Load table is derived from package facts, not written by hand,
 * by the same derivation the demo uses (`replay-fixtures/direct-load.ts`). A
 * provider added to the registry gets its tables here with no change to this
 * file.
 *
 * Test support only. It is not a package entry point, and the folder's
 * `.npmignore` keeps it out of the published tarball.
 *
 * PGlite's session user is a superuser, which bypasses row-level security.
 * Reads made through `queryAsReportingReader` drop to the tenant's reporting
 * reader, so grants apply to them. Row-level policies on the control tables
 * do not, because the committed-generation lookup runs as its owner.
 */
import { PGlite } from "@electric-sql/pglite";

import { providerManifests } from "../providers/registry.generated.js";
import {
  directLoadTableSql,
  profileRelations,
} from "../replay-fixtures/direct-load.js";
import {
  CONNECTION_PROFILE_PROVIDERS,
  controlSchemaSql,
  dropSingleTenantPolicySql,
  reportingViewSql,
  TENANT_REPORTING_PUBLISH_FUNCTION,
  tenantConnectionFinalSchema,
  tenantConnectionRawSchema,
  tenantControlSchema,
  tenantDestinationDefaultPrivilegesSql,
  tenantDestinationSchemaSql,
  tenantProvisioningLockKey,
  tenantReportingFillChunks,
  tenantReportingRefreshFor,
  tenantReportingSchema,
  tenantReportingViewsSql,
} from "../sql.js";
import type {
  AdsSyncConnectionProfileKey,
  TenantDestinationPlan,
} from "../sql.js";
import { reportingContract } from "../sql/provider-set.js";

/** Which rendering of the Reporting Contract the database holds. */
export type ReportingDatabaseTarget = (
  | {
      /** A one-off deployment: fixed schema names, every profile enrolled. */
      readonly kind: "single-deployment";
    }
  | {
      /** One shared-runtime tenant, enrolling exactly these profiles. */
      readonly clientKey: string;
      readonly kind: "tenant";
      readonly profiles: readonly AdsSyncConnectionProfileKey[];
    }
) & {
  /**
   * Direct Load relations to leave uncreated, as a deployment holds before a
   * stream's first sync. The views are applied without them, so a test can
   * show a view still builds when a relation is absent.
   */
  readonly absentRelations?: readonly string[];
};

/** One row as Airbyte's Postgres Direct Load destination writes it. */
interface DirectLoadRow {
  /** `_airbyte_extracted_at`, as an ISO timestamp. */
  readonly extractedAt: string;
  /** `_airbyte_generation_id`. */
  readonly generationId: number;
  /** `_airbyte_raw_id`. */
  readonly rawId: string;
  /** The record's columns, keyed by Direct Load column name. */
  readonly values: Readonly<Record<string, unknown>>;
}

/** The status a run or stream run ends in. Only `succeeded` commits. */
type RunStatus = "failed" | "running" | "succeeded";

/** One generation's committed-run evidence in the control ledger. */
export interface GenerationEvidence {
  /** The tenant the ledger rows belong to. Defaults to the target's tenant. */
  readonly clientKey?: string;
  readonly generationId: number;
  readonly profile: AdsSyncConnectionProfileKey;
  /** Defaults to `succeeded`. */
  readonly runStatus?: RunStatus;
  readonly stream: string;
  /** Defaults to `succeeded`. */
  readonly streamRunStatus?: RunStatus;
  /**
   * The run's window. Without one a publish rewrites every day; with one it
   * rewrites only the days the window covers.
   */
  readonly window?: { readonly end: string; readonly start: string };
}

interface QueryResult {
  readonly columns: string[];
  readonly rows: Record<string, unknown>[];
}

export interface ReportingDatabase {
  close: () => Promise<void>;
  /** The Direct Load schema one enrolled profile lands in. */
  destinationSchema: (profile: AdsSyncConnectionProfileKey) => string;
  insertRows: (
    profile: AdsSyncConnectionProfileKey,
    stream: string,
    rows: readonly DirectLoadRow[]
  ) => Promise<void>;
  /** A read as the harness superuser. */
  query: (sql: string, parameters?: readonly unknown[]) => Promise<QueryResult>;
  /**
   * A read the way Loop's reporting reader makes one: a read-only
   * transaction, as the tenant's reporting reader, with the search path on
   * the tenant's reporting schema. Tenant targets only.
   */
  queryAsReportingReader: (
    sql: string,
    parameters?: readonly unknown[]
  ) => Promise<QueryResult>;
  recordGeneration: (evidence: GenerationEvidence) => Promise<void>;
  /**
   * Run the tenant's reporting refresh again, as the shared owner, the way the
   * migration lane converges a live tenant. Tenant targets only.
   */
  refreshReportingViews: () => Promise<void>;
  /**
   * Run the same refresh in the pieces the migration lane runs on a tenant
   * with a long history: prepare, one statement per chunk of days per table,
   * then swap. `days` stands in for the days the tenant's runs read.
   */
  refreshReportingViewsInPieces: (options: {
    readonly chunkDays: number;
    readonly days?: {
      readonly lowerBound: string | null;
      readonly upperBound: string | null;
    };
  }) => Promise<number>;
  /**
   * Publish committed generations into the contract tables, as the tenant's
   * Airbyte writer, the way a run does after its success commits. The first
   * read after a write publishes first, so each read checks the tables
   * against the views. Tenant
   * targets only; a single-deployment target has no tables and does nothing.
   */
  publish: () => Promise<void>;
  /** The schema the Reporting Contract views are created in. */
  readonly reportingSchema: string;
}

/** The shared owner every tenant schema is created for. */
const SHARED_OWNER = "ads_sync_shared_migration_owner";

const tenantPlan = (
  clientKey: string,
  profiles: readonly AdsSyncConnectionProfileKey[]
): TenantDestinationPlan => {
  const principal = clientKey.replaceAll("-", "_");
  return {
    airbyteWriter: `${principal}_airbyte_writer`,
    connectionSchemas: profiles.map((profile) => ({
      finalSchema: tenantConnectionFinalSchema(clientKey, profile),
      profile,
      rawSchema: tenantConnectionRawSchema(clientKey, profile),
    })),
    controlSchema: tenantControlSchema(clientKey),
    lockKey: tenantProvisioningLockKey(clientKey),
    owner: SHARED_OWNER,
    reportingReader: `${principal}_reporting_reader`,
    reportingSchema: tenantReportingSchema(clientKey),
    tenantKey: clientKey,
  };
};

/** Objects and arrays travel as JSON text; Postgres casts them to `jsonb`. */
const parameterValue = (value: unknown) =>
  value !== null && typeof value === "object" ? JSON.stringify(value) : value;

const toResult = ({
  fields,
  rows,
}: {
  fields: { name: string }[];
  rows: unknown[];
}): QueryResult => ({
  columns: fields.map(({ name }) => name),
  rows: rows as Record<string, unknown>[],
});

/**
 * Start a database holding the control schema and one rendering of the
 * Reporting Contract, with every enrolled profile's Direct Load tables empty.
 *
 * The order is a deployment's: control schema, destination schemas and
 * grants, the tables Airbyte creates, then the views. Views bind to the
 * tables that exist when they are created, so the tables come first.
 */
export async function startReportingDatabase(
  target: ReportingDatabaseTarget
): Promise<ReportingDatabase> {
  const database = await PGlite.create();
  const isTenant = target.kind === "tenant";
  const profiles = isTenant
    ? target.profiles
    : (Object.keys(
        reportingContract.singleDeploymentSchemas
      ) as AdsSyncConnectionProfileKey[]);
  const plan = isTenant ? tenantPlan(target.clientKey, target.profiles) : null;
  const destinationSchema = (profile: AdsSyncConnectionProfileKey) => {
    if (!profiles.includes(profile)) {
      throw new Error(`The harness database does not enroll ${profile}`);
    }
    return plan === null
      ? reportingContract.singleDeploymentSchemas[profile]
      : tenantConnectionFinalSchema(plan.tenantKey, profile);
  };

  await database.exec(controlSchemaSql);
  if (plan === null) {
    for (const profile of profiles) {
      // oxlint-disable-next-line no-await-in-loop -- one session applies DDL in order.
      await database.exec(`CREATE SCHEMA ${destinationSchema(profile)};`);
    }
  } else {
    await database.exec(
      `CREATE ROLE ${plan.owner};
CREATE ROLE ${plan.airbyteWriter};
CREATE ROLE ${plan.reportingReader};`
    );
    await database.exec(dropSingleTenantPolicySql);
    await database.exec(tenantDestinationSchemaSql(plan));
    // The shared owner reads the control ledger through the SECURITY DEFINER
    // generation lookup. On PlanetScale it inherits that reach from the
    // database owner; here it is stated, and nothing else is, so the owner's
    // read of Direct Load tables rests on the grants the package makes.
    await database.exec(
      `GRANT USAGE ON SCHEMA ads_sync TO ${plan.owner};
GRANT SELECT ON ALL TABLES IN SCHEMA ads_sync TO ${plan.owner};
ALTER ROLE ${plan.owner} BYPASSRLS;
GRANT CREATE ON DATABASE postgres TO ${plan.owner};`
    );
  }
  // Each phase runs as the principal that runs it in a deployment: the writer
  // creates the connector's tables and sets their default privileges, and the
  // shared owner creates the views. Ownership decides what a view can read.
  const asRole = async (role: string | undefined, sql: string) =>
    await database.exec(
      role === undefined ? sql : `SET ROLE ${role};\n${sql}\nRESET ROLE;`
    );
  const absent = new Set(target.absentRelations);
  const declared = new Set(profiles.flatMap(profileRelations));
  for (const relation of absent) {
    if (!declared.has(relation)) {
      throw new Error(`No enrolled profile reads a relation named ${relation}`);
    }
  }
  for (const profile of profiles) {
    for (const relation of profileRelations(profile)) {
      if (absent.has(relation)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one session applies DDL in order.
      await asRole(
        plan?.airbyteWriter,
        directLoadTableSql(destinationSchema(profile), profile, relation)
      );
    }
  }
  if (plan === null) {
    await database.exec(reportingViewSql);
  } else {
    await asRole(
      plan.airbyteWriter,
      tenantDestinationDefaultPrivilegesSql(plan)
    );
    await asRole(plan.owner, tenantReportingViewsSql(plan));
  }

  let evidenceCount = 0;
  // A run publishes after it commits; the harness publishes before the first
  // read after a write, so every read checks the tables against the views.
  let unpublished = false;
  const publish = async () => {
    unpublished = false;
    if (plan !== null) {
      await asRole(
        plan.airbyteWriter,
        `SELECT ${plan.reportingSchema}.${TENANT_REPORTING_PUBLISH_FUNCTION}();`
      );
    }
  };

  return {
    close: () => database.close(),
    destinationSchema,
    insertRows: async (profile, stream, rows) => {
      unpublished = true;
      const schema = destinationSchema(profile);
      for (const row of rows) {
        const columns = Object.keys(row.values);
        const names = [
          "_airbyte_raw_id",
          "_airbyte_extracted_at",
          "_airbyte_meta",
          "_airbyte_generation_id",
          ...columns.map((column) => `"${column}"`),
        ];
        const values = [
          row.rawId,
          row.extractedAt,
          "{}",
          row.generationId,
          ...columns.map((column) => parameterValue(row.values[column])),
        ];
        // oxlint-disable-next-line no-await-in-loop -- rows land in order.
        await database.query(
          `INSERT INTO ${schema}.${stream} (${names.join(", ")})
VALUES (${values.map((_, index) => `$${index + 1}`).join(", ")})`,
          values
        );
      }
    },
    publish,
    query: async (sql, parameters = []) => {
      if (unpublished) {
        await publish();
      }
      return toResult(await database.query(sql, [...parameters]));
    },
    queryAsReportingReader: async (sql, parameters = []) => {
      if (plan === null) {
        throw new Error("Only a tenant database has a reporting reader");
      }
      if (unpublished) {
        await publish();
      }
      return await database.transaction(async (transaction) => {
        await transaction.exec(
          "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
        );
        await transaction.exec(`SET LOCAL ROLE ${plan.reportingReader}`);
        await transaction.query("SELECT set_config('search_path', $1, true)", [
          plan.reportingSchema,
        ]);
        return toResult(await transaction.query(sql, [...parameters]));
      });
    },
    recordGeneration: async ({
      clientKey = plan?.tenantKey ?? null,
      generationId,
      profile,
      runStatus = "succeeded",
      stream,
      streamRunStatus = "succeeded",
      window,
    }) => {
      evidenceCount += 1;
      unpublished = true;
      const provider = CONNECTION_PROFILE_PROVIDERS[profile];
      const runId = `run-${evidenceCount}`;
      const streamRunId = `stream-run-${evidenceCount}`;
      // A live run always belongs to a Sync Connection; a test that never
      // recorded one gets a bare row for it. Evidence for another tenant
      // names no connection, so this tenant's publish never counts it.
      const connectionId =
        plan !== null && clientKey === plan.tenantKey
          ? `${clientKey}/${profile}`
          : null;
      await database.transaction(async (transaction) => {
        if (connectionId !== null) {
          await transaction.query(
            `INSERT INTO ads_sync.sync_connections
  (id, client_key, provider, stream_name, airbyte_schema)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (id) DO NOTHING`,
            [
              connectionId,
              clientKey,
              provider,
              stream,
              destinationSchema(profile),
            ]
          );
        }
        await transaction.query(
          // The run finishes now, so a publish counts it like a live run.
          `INSERT INTO ads_sync.sync_runs
  (id, client_key, connection_id, trigger_type, requested_providers, status, finished_at, window_start, window_end)
VALUES (
  $1, $2,
  $5,
  'scheduled', $3, $4, clock_timestamp(), $6::timestamptz, $7::timestamptz
)`,
          [
            runId,
            clientKey,
            JSON.stringify([provider]),
            runStatus,
            connectionId,
            window?.start ?? null,
            window?.end ?? null,
          ]
        );
        await transaction.query(
          `INSERT INTO ads_sync.sync_stream_runs (id, client_key, run_id, provider, stream_name, status, generation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            streamRunId,
            clientKey,
            runId,
            provider,
            stream,
            streamRunStatus,
            generationId,
          ]
        );
        await transaction.query(
          `INSERT INTO ads_sync.sync_generation_ledger
  (id, client_key, run_id, stream_run_id, destination_schema, provider, stream_name, generation_id, sync_id, minimum_generation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0)`,
          [
            `generation-${evidenceCount}`,
            clientKey,
            runId,
            streamRunId,
            destinationSchema(profile),
            provider,
            stream,
            generationId,
          ]
        );
      });
    },
    refreshReportingViews: async () => {
      if (plan === null) {
        throw new Error("Only a tenant database has a reporting refresh");
      }
      await asRole(plan.owner, tenantReportingViewsSql(plan));
    },
    refreshReportingViewsInPieces: async ({ chunkDays, days }) => {
      if (plan === null) {
        throw new Error("Only a tenant database has a reporting refresh");
      }
      const refresh = tenantReportingRefreshFor(
        providerManifests.map(({ id }) => id),
        plan
      );
      await database.exec(refresh.lockSql);
      await asRole(plan.owner, refresh.prepareSql);
      const known = await database.query(refresh.runDaysSql);
      const runDays =
        days ??
        (known.rows[0] as {
          lowerBound: string | null;
          upperBound: string | null;
        });
      let statements = 0;
      for (const table of refresh.tables) {
        for (const chunk of tenantReportingFillChunks(
          table,
          runDays,
          chunkDays
        )) {
          statements += 1;
          // oxlint-disable-next-line no-await-in-loop -- the lane copies one piece at a time.
          await asRole(plan.owner, refresh.fillStatement(table, chunk));
        }
      }
      await asRole(plan.owner, refresh.swapSql);
      await database.exec(refresh.unlockSql);
      return statements;
    },
    reportingSchema: plan?.reportingSchema ?? "ads_sync_reporting",
  };
}
