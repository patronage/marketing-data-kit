/**
 * Tenant destination DDL for the schema-per-tenant topology.
 *
 * One PlanetScale database holds many tenants. A tenant owns a set of schemas
 * that share one prefix. Every Sync Connection inside that tenant owns one
 * isolated Airbyte Direct Load schema plus its raw schema. The migration lane
 * runs this DDL before any dispatch, so a connector job never creates a schema
 * and never owns DDL.
 *
 * The caller supplies schema and role identifiers. Every identifier is checked
 * against `POSTGRES_IDENTIFIER_PATTERN` before it reaches the statement text.
 */
import { assertPostgresIdentifier } from "./identifiers.js";
import { CONNECTION_SCHEMA_TOKENS } from "./provider-set.js";
import type { AdsSyncConnectionProfileKey } from "./provider-set.js";

/**
 * Tenant schema naming.
 *
 * A schema name is derived, never typed. The derivation lives beside the
 * statements that create and grant these schemas, so the attended migration
 * lane, the shared runtime, and the tenant descriptor reader all read one
 * definition. The runtime half matters: it runs on a Worker and cannot import
 * the descriptor reader, which reads the filesystem.
 */

/**
 * Every schema a tenant owns starts with this prefix, followed by the tenant
 * key. The prefix keeps a schema name from starting with a digit and makes the
 * tenant boundary readable in `information_schema`.
 */
export const TENANT_SCHEMA_PREFIX = "t_";

/** Separates the tenant boundary from the schema role inside it. */
export const TENANT_SCHEMA_SEPARATOR = "__";

const tenantSchemaSegment = (clientKey: string) =>
  clientKey.replaceAll("-", "_");

export const tenantSchemaPrefix = (clientKey: string) =>
  `${TENANT_SCHEMA_PREFIX}${tenantSchemaSegment(clientKey)}`;

export const tenantSchemaName = (clientKey: string, role: string) =>
  `${tenantSchemaPrefix(clientKey)}${TENANT_SCHEMA_SEPARATOR}${role}`;

export const tenantControlSchema = (clientKey: string) =>
  tenantSchemaName(clientKey, "ads_sync");

export const tenantReportingSchema = (clientKey: string) =>
  tenantSchemaName(clientKey, "ads_sync_reporting");

export const tenantConnectionFinalSchema = (
  clientKey: string,
  profile: AdsSyncConnectionProfileKey
) =>
  tenantSchemaName(clientKey, `airbyte_${CONNECTION_SCHEMA_TOKENS[profile]}`);

export const tenantConnectionRawSchema = (
  clientKey: string,
  profile: AdsSyncConnectionProfileKey
) =>
  tenantSchemaName(
    clientKey,
    `airbyte_raw_${CONNECTION_SCHEMA_TOKENS[profile]}`
  );

export const tenantProvisioningLockKey = (clientKey: string) =>
  `${tenantSchemaPrefix(clientKey)}-ads-sync-tenant-schemas`;

export interface TenantConnectionSchemas {
  /** Airbyte Direct Load schema for one Sync Connection. */
  finalSchema: string;
  /**
   * The connection profile that lands in it.
   *
   * The schema name alone does not say which provider stream group it holds,
   * and the Reporting Contract is rendered per profile. Stating the profile
   * beside the schema keeps the plan the one place that answers both.
   */
  profile: AdsSyncConnectionProfileKey;
  /** Raw records schema for the same Sync Connection. */
  rawSchema: string;
}

export interface TenantDestinationPlan {
  /** The tenant's own Airbyte writer. It reaches this tenant and no other. */
  airbyteWriter: string;
  /** One entry per Sync Connection in the tenant. */
  connectionSchemas: readonly TenantConnectionSchemas[];
  /** Exact Loop Client Key used by shared-control row-level security. */
  tenantKey: string;
  /** Tenant-scoped control schema. */
  controlSchema: string;
  /** Advisory lock subject. One tenant provisions at a time. */
  lockKey: string;
  /**
   * The shared attended owner of every schema in every tenant.
   *
   * Ownership is not the tenant boundary; grants are. One owner keeps the
   * attended lane simple, and no tenant principal ever holds it.
   */
  owner: string;
  /** The tenant's own reporting reader. It reaches this tenant and no other. */
  reportingReader: string;
  /** Tenant-scoped reporting schema. */
  reportingSchema: string;
}

const tenantAirbyteSchemas = (plan: TenantDestinationPlan) =>
  plan.connectionSchemas.flatMap(({ finalSchema, rawSchema }) => [
    finalSchema,
    rawSchema,
  ]);

/** Refuses a plan whose names or principals would cross the tenant boundary. */
export const assertTenantDestinationPlan = (plan: TenantDestinationPlan) => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(plan.tenantKey)) {
    throw new Error("Tenant destination plan requires a safe Client Key.");
  }
  assertPostgresIdentifier(plan.controlSchema, "controlSchema");
  assertPostgresIdentifier(plan.reportingSchema, "reportingSchema");
  if (
    plan.controlSchema !== tenantControlSchema(plan.tenantKey) ||
    plan.reportingSchema !== tenantReportingSchema(plan.tenantKey)
  ) {
    throw new Error("Tenant destination schemas must match the Client Key.");
  }
  if (plan.connectionSchemas.length === 0) {
    throw new Error(
      "Tenant destination plan requires at least one Sync Connection schema."
    );
  }
  assertPostgresIdentifier(plan.owner, "owner");
  assertPostgresIdentifier(plan.airbyteWriter, "airbyteWriter");
  assertPostgresIdentifier(plan.reportingReader, "reportingReader");
  if (plan.airbyteWriter === plan.reportingReader) {
    throw new Error(
      "Tenant destination plan must name two distinct tenant principals; a writer that also reads is one principal."
    );
  }
  if (
    plan.owner === plan.airbyteWriter ||
    plan.owner === plan.reportingReader
  ) {
    throw new Error(
      "Tenant destination plan must not name the shared owner as a tenant principal."
    );
  }
  for (const schema of tenantAirbyteSchemas(plan)) {
    assertPostgresIdentifier(schema, "connectionSchema");
  }
  for (const { profile } of plan.connectionSchemas) {
    if (!Object.hasOwn(CONNECTION_SCHEMA_TOKENS, profile)) {
      throw new Error(
        `Tenant destination plan names an unknown connection profile: ${profile}`
      );
    }
  }
  const schemas = [
    plan.controlSchema,
    plan.reportingSchema,
    ...tenantAirbyteSchemas(plan),
  ];
  if (new Set(schemas).size !== schemas.length) {
    throw new Error("Tenant destination schemas must be unique.");
  }
  if (plan.lockKey.length === 0) {
    throw new Error("Tenant destination plan requires a lock key.");
  }
};

/** The two principals a tenant's grants are stated for. */
export type TenantPrincipalRole = "airbyteWriter" | "reportingReader";

/** One principal's grants on one of a tenant's schemas. */
export interface TenantSchemaGrant {
  /** Which of the tenant's two principals holds it. */
  principal: TenantPrincipalRole;
  /** The schema the grant is on. */
  schema: string;
  /** Privileges held on the schema itself. */
  schemaPrivileges: readonly ("CREATE" | "USAGE")[];
  /** Whether the principal also holds `SELECT` on every table in it. */
  selectOnAllTables: boolean;
}

const tenantOwnedSchemas = (plan: TenantDestinationPlan) => [
  plan.controlSchema,
  plan.reportingSchema,
  ...tenantAirbyteSchemas(plan),
];

/**
 * The grants one Sync Connection's two Airbyte schemas carry.
 *
 * A tenant's provisioning makes these for every declared connection at once.
 * The connection-add lane makes exactly one connection's set, so both lanes
 * render their DDL and read their `verify` back from this one matrix.
 *
 * Every grant one tenant's provisioning makes, as data.
 *
 * This is the single source of truth for the tenant grant boundary. The DDL is
 * rendered from it and the migration lane's `verify` reads it back, so the SQL
 * that runs and the check that passes it cannot drift apart.
 *
 * What the matrix does not say is as load-bearing as what it says. The writer
 * creates the connector's tables and never reads through a grant of its own.
 * The reader reads the Reporting Contract and nothing beneath it: it holds no
 * grant on an Airbyte schema, so a reporting query cannot see a generation the
 * contract has not committed (ADR 0061). The views still read those tables,
 * because a view checks its owner's privileges, not its caller's. Neither
 * principal reaches the tenant control schema, and neither is named on any
 * other tenant's schema at all.
 */
export const tenantConnectionGrantMatrix = (
  plan: TenantDestinationPlan
): readonly TenantSchemaGrant[] =>
  tenantAirbyteSchemas(plan).map((schema) => ({
    principal: "airbyteWriter" as const,
    schema,
    schemaPrivileges: ["USAGE", "CREATE"] as const,
    selectOnAllTables: false,
  }));

export const tenantDestinationGrantMatrix = (
  plan: TenantDestinationPlan
): readonly TenantSchemaGrant[] => [
  ...tenantConnectionGrantMatrix(plan),
  {
    principal: "reportingReader" as const,
    schema: plan.reportingSchema,
    schemaPrivileges: ["USAGE"] as const,
    selectOnAllTables: true,
  },
];

/** Render one grant matrix as DDL, in matrix order. */
const renderTenantGrants = (
  plan: TenantDestinationPlan,
  matrix: readonly TenantSchemaGrant[]
) =>
  matrix
    .map((grant) => {
      const principal = plan[grant.principal];
      const lines = [
        `GRANT ${grant.schemaPrivileges.join(", ")} ON SCHEMA "${grant.schema}" TO "${principal}";`,
      ];
      if (grant.selectOnAllTables) {
        lines.push(
          `GRANT SELECT ON ALL TABLES IN SCHEMA "${grant.schema}" TO "${principal}";`
        );
      }
      return lines.join("\n");
    })
    .join("\n");

/**
 * Add one Sync Connection's schemas and grants to a provisioned tenant.
 *
 * The plan states exactly one connection. This is the difference that matters
 * against `tenantDestinationSchemaSql`: that script provisions a tenant that
 * holds nothing and creates the control and reporting schemas itself, so it
 * refuses the moment any of them exists. A live tenant already holds both, and
 * a second provider class arrives later, in its own attended window (ADR 0054
 * decision 6). So this script creates the connection's two schemas only, and
 * its refusals are the mirror image: the tenant's own schemas must be present,
 * and the connection's must be absent.
 *
 * The lock subject is the tenant's provisioning key, not a subject of its own.
 * Provisioning creates every schema this script would create, so a separate
 * subject would let the two run at once: this script would read the other's
 * uncommitted schemas as absent and then collide on the create. One subject
 * makes adding a connection wait for provisioning, and makes two adds wait for
 * each other.
 */
export const tenantConnectionSchemaSql = (plan: TenantDestinationPlan) => {
  assertTenantDestinationPlan(plan);
  if (plan.connectionSchemas.length !== 1) {
    throw new Error(
      "Tenant connection plan states exactly one Sync Connection; one attended window adds one provider class."
    );
  }
  const connectionSchemas = tenantAirbyteSchemas(plan);
  const schemaList = connectionSchemas.map((name) => `'${name}'`).join(", ");
  const tenantSchemaList = [plan.controlSchema, plan.reportingSchema]
    .map((name) => `'${name}'`)
    .join(", ");
  const creates = connectionSchemas
    .map((name) => `CREATE SCHEMA "${name}" AUTHORIZATION "${plan.owner}";`)
    .join("\n");
  const grants = renderTenantGrants(plan, tenantConnectionGrantMatrix(plan));
  return `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('${plan.lockKey}'));
DO $$
BEGIN
  IF (
    SELECT count(*) FROM information_schema.schemata
    WHERE schema_name IN (${tenantSchemaList})
  ) <> 2 THEN
    RAISE EXCEPTION 'Ads Sync tenant connection add requires a provisioned tenant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.schemata
    WHERE schema_name IN (${schemaList})
  ) THEN
    RAISE EXCEPTION 'Ads Sync tenant connection add requires the connection schemas to be absent';
  END IF;
END $$;
${creates}
${grants}
COMMIT;`;
};

/**
 * Provision one tenant's schemas and grants.
 *
 * The script is one transaction. It takes the tenant advisory lock, then
 * refuses inside that lock when any target schema already exists, so a
 * concurrent apply cannot provision over a live tenant.
 *
 * Separation is enforced by Postgres, not by application routing. The shared
 * owner owns the schemas; the two tenant principals hold grants on this
 * tenant's schemas and on no other tenant's. The database is shared, so no
 * grant is made at database scope, and the shared control-runtime identity
 * receives nothing here at all.
 */
export const tenantDestinationSchemaSql = (plan: TenantDestinationPlan) => {
  assertTenantDestinationPlan(plan);
  const ownedSchemas = tenantOwnedSchemas(plan);
  const schemaList = ownedSchemas.map((name) => `'${name}'`).join(", ");
  const refuseExisting = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.schemata
    WHERE schema_name IN (${schemaList})
  ) THEN
    RAISE EXCEPTION 'Ads Sync tenant provisioning requires all target schemas to be absent';
  END IF;
END $$;`;
  const creates = ownedSchemas
    .map((name) => `CREATE SCHEMA "${name}" AUTHORIZATION "${plan.owner}";`)
    .join("\n");
  const grants = renderTenantGrants(plan, tenantDestinationGrantMatrix(plan));
  return `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('${plan.lockKey}'));
${refuseExisting}
${creates}
${grants}
COMMIT;`;
};

/**
 * Give the shared owner read access to the connector's tables, now and later,
 * and take back any the reporting reader holds.
 *
 * The owner owns the Reporting Contract views, and a view reads its sources
 * with its owner's privileges. So the owner is the one principal that must
 * read Direct Load tables. On PlanetScale the owner already inherits
 * `pg_read_all_data`; stating the grant keeps the views working on any
 * Postgres. The reader loses the reach an earlier version of this script gave
 * it: the revokes are idempotent, so a live tenant converges by running the
 * same text.
 *
 * This runs on the tenant's Airbyte connection, as the principal that owns
 * those tables and is therefore the only one that can grant or revoke on them,
 * in its own advisory-locked transaction.
 */
export const tenantDestinationDefaultPrivilegesSql = (
  plan: TenantDestinationPlan
) => {
  assertTenantDestinationPlan(plan);
  const statements = tenantAirbyteSchemas(plan)
    .map(
      (name) => `ALTER DEFAULT PRIVILEGES IN SCHEMA "${name}"
  REVOKE ALL ON TABLES FROM "${plan.reportingReader}";
REVOKE ALL ON ALL TABLES IN SCHEMA "${name}" FROM "${plan.reportingReader}";
ALTER DEFAULT PRIVILEGES IN SCHEMA "${name}"
  GRANT SELECT ON TABLES TO "${plan.owner}";
GRANT SELECT ON ALL TABLES IN SCHEMA "${name}" TO "${plan.owner}";`
    )
    .join("\n");
  return `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('${plan.lockKey}-default-privileges'));
${statements}
COMMIT;`;
};
