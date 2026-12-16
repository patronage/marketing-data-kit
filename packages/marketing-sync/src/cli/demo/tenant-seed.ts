/**
 * `marketing-sync demo seed --tenant <key>`: replays every shipped fixture into one
 * tenant's hosted schemas in a shared warehouse, the layout Loop reads, with
 * dates moved so the newest one is the reference date (default today).
 *
 * The seed writes only a database it created, by the rules the
 * single-deployment seed applies. The shared control schema must be absent,
 * or carry the marker a tenant seed wrote, or the marker a single-deployment
 * seed wrote, whose schemas are then replaced by the shared layout. Anything
 * else is refused. Every tenant seed re-applies the control schema, so a
 * reseed after a package upgrade migrates what an older seed left.
 *
 * Each tenant starts fresh: its schemas are dropped and its control rows
 * deleted before the load. Other tenants are left as they are. The tenant's
 * reporting reader and Airbyte writer are roles that must already exist; the
 * seed grants them, and never creates or changes a login role. The schemas
 * belong to the seeding identity.
 *
 * With `--progress-reader`, the seed also creates the cross-tenant progress
 * view Loop reads sync status from, by the package's own DDL, and grants it
 * to that existing role. The DDL creates the view's no-login owner the first
 * time, so the seeding identity then needs to be able to create a role.
 *
 * Everything runs in one transaction, so a failed seed leaves the database as
 * it found it.
 */
import type { ReplayFixtureSet } from "../../replay-fixtures/index.js";
import {
  discoverReplayFixtures,
  loadReplayFixtures,
  parseReferenceDate,
  replayFixtureProfiles,
  shiftReplayFixtures,
  shippedProvidersDirectory,
  tenantReplayPlan,
  tenantReplaySchemas,
  tenantReplaySchemaSql,
  tenantReplayTarget,
  utcDay,
} from "../../replay-fixtures/index.js";
import {
  controlSchemaSql,
  dropSingleTenantPolicySql,
  TENANT_CLIENT_KEY_SETTING,
  tenantReportingSchema,
} from "../../sql.js";
import type { TENANT_SCOPED_CONTROL_TABLES } from "../../sql.js";
import {
  POSTGRES_IDENTIFIER_MAX_LENGTH,
  POSTGRES_IDENTIFIER_PATTERN,
} from "../../sql/identifiers.js";
import { syncProgressViewStatementsSql } from "../../sql/sync-progress.js";
import { replayedLine } from "./demo.js";
import type { DemoDeps, DemoSession } from "./demo.js";
import {
  connectHostedPostgres,
  databaseUrlVariable,
  describeHostedFailure,
  hostedTarget,
  HostedSeedRefusalError,
} from "./hosted.js";
import type { HostedDatabase } from "./hosted.js";
import {
  closeQuietly,
  CONTROL_SCHEMA,
  DEMO_SEED_MARKER,
  DEMO_TENANT_SEED_MARKER,
  demoSeedSchemas,
} from "./seed.js";

/** A Loop Client Key: lower-case words joined by single hyphens. */
const CLIENT_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Every tenant-scoped control table, children before parents, so a tenant's
 * rows delete without breaking a foreign key.
 */
export const TENANT_CONTROL_DELETE_ORDER = [
  "sync_errors",
  "sync_catalog_snapshots",
  "sync_artifacts",
  "sync_generation_ledger",
  "sync_state_commits",
  "sync_stream_leases",
  "sync_stream_runs",
  "sync_runs",
  "sync_run_windows",
  "backfill_plans",
  "sync_connections",
] as const satisfies readonly (typeof TENANT_SCOPED_CONTROL_TABLES)[number][];

export interface DemoSeedTenantOptions {
  /** The tenant's Airbyte writer role. */
  readonly airbyteWriter?: string;
  readonly databaseUrlEnv?: string;
  /**
   * The existing role Loop reads every tenant's sync status as. Given, the
   * seed creates the progress view and grants it this role.
   */
  readonly progressReader?: string;
  /** The day the newest replayed date lands on, as `YYYY-MM-DD`. Default today. */
  readonly referenceDate?: string;
  /** The tenant's reporting reader role: the role Loop reads the tenant as. */
  readonly reportingReader?: string;
  /** The tenant's Loop Client Key. */
  readonly tenant: string;
}

const refuse = (message: string) => new HostedSeedRefusalError(message);

const isIdentifier = (value: string) =>
  POSTGRES_IDENTIFIER_PATTERN.test(value) &&
  value.length <= POSTGRES_IDENTIFIER_MAX_LENGTH;

function checkedRole(value: string | undefined, flag: string) {
  if (value === undefined || value === "") {
    throw refuse(
      `--tenant needs ${flag}: the existing role the tenant's schemas are granted to`
    );
  }
  if (!isIdentifier(value)) {
    throw refuse(`${flag} must be a lower-case Postgres role name`);
  }
  return value;
}

function checkedTenant(options: DemoSeedTenantOptions) {
  if (!CLIENT_KEY.test(options.tenant)) {
    throw refuse(
      "--tenant takes a Loop Client Key: lower-case letters and digits, joined by single hyphens"
    );
  }
  const airbyteWriter = checkedRole(options.airbyteWriter, "--airbyte-writer");
  const reportingReader = checkedRole(
    options.reportingReader,
    "--reporting-reader"
  );
  const progressReader =
    options.progressReader === undefined
      ? undefined
      : checkedRole(options.progressReader, "--progress-reader");
  const roles = [airbyteWriter, reportingReader, progressReader].filter(
    (role) => role !== undefined
  );
  if (new Set(roles).size !== roles.length) {
    throw refuse(
      "--airbyte-writer, --reporting-reader and --progress-reader must name different roles"
    );
  }
  return {
    airbyteWriter,
    progressReader,
    reportingReader,
    roles,
    tenantKey: options.tenant,
  };
}

function referenceDateOf(options: DemoSeedTenantOptions, now: Date) {
  if (options.referenceDate === undefined) {
    return utcDay(now);
  }
  try {
    return parseReferenceDate(options.referenceDate);
  } catch (error) {
    throw refuse(error instanceof Error ? error.message : String(error));
  }
}

/** Existing schemas among `names`, with the comment each carries. */
async function existing(session: DemoSession, names: readonly string[]) {
  const { rows } = await session.query(
    `SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS note
FROM pg_namespace AS n
WHERE n.nspname IN (SELECT jsonb_array_elements_text($1::jsonb))`,
    [JSON.stringify(names)]
  );
  return rows.map(({ name, note }) => ({
    name: String(name),
    note: typeof note === "string" ? note : undefined,
  }));
}

const dropSchemas = (names: readonly string[]) =>
  `DROP SCHEMA IF EXISTS ${names.map((name) => `"${name}"`).join(", ")} CASCADE;`;

/**
 * Brings the shared control schema up to this package's version. The DDL is
 * written to apply over any earlier version of itself, so a tenant seed after
 * a package upgrade migrates the schema an older seed left.
 */
async function applyControlSchema(session: DemoSession) {
  await session.exec(controlSchemaSql);
  // `controlSchemaSql` states the single-tenant policy again; a shared
  // warehouse admits a control row only by its Client Key.
  await session.exec(dropSingleTenantPolicySql);
}

/**
 * Makes the shared control schema ready for tenants: brought up to date when
 * a tenant seed made it, created on an empty database or over a
 * single-deployment seed, and refused otherwise. Says whether it was there
 * already.
 */
async function claimWarehouse(session: DemoSession, variable: string) {
  const shared = await existing(session, demoSeedSchemas());
  const control = shared.find(({ name }) => name === CONTROL_SCHEMA);
  if (control?.note === DEMO_TENANT_SEED_MARKER) {
    await applyControlSchema(session);
    return { seededBefore: true };
  }
  if (shared.length > 0 && control?.note !== DEMO_SEED_MARKER) {
    throw refuse(
      `The database in ${variable} already holds Ads Sync schemas that marketing-sync demo seed did not create. The seed writes only an empty database or one it seeded before.`
    );
  }
  if (shared.length > 0) {
    await session.exec(dropSchemas(shared.map(({ name }) => name)));
  }
  await applyControlSchema(session);
  await session.exec(
    `COMMENT ON SCHEMA ${CONTROL_SCHEMA} IS '${DEMO_TENANT_SEED_MARKER}';`
  );
  return { seededBefore: false };
}

/** Drops the tenant's schemas and deletes its control rows. */
async function clearTenant(
  session: DemoSession,
  tenantKey: string,
  seededBefore: boolean,
  variable: string
) {
  const schemas = await existing(session, tenantReplaySchemas(tenantKey));
  if (schemas.length > 0) {
    if (!seededBefore) {
      throw refuse(
        `The database in ${variable} already holds schemas for tenant ${tenantKey} that marketing-sync demo seed did not create.`
      );
    }
    await session.exec(dropSchemas(schemas.map(({ name }) => name)));
  }
  for (const table of TENANT_CONTROL_DELETE_ORDER) {
    // oxlint-disable-next-line no-await-in-loop -- children go before parents.
    await session.query(
      `DELETE FROM ${CONTROL_SCHEMA}.${table} WHERE client_key = $1`,
      [tenantKey]
    );
  }
}

/** Refuses a role that does not exist; the seed never creates one. */
async function requireRoles(session: DemoSession, roles: readonly string[]) {
  const { rows } = await session.query(
    "SELECT rolname FROM pg_roles WHERE rolname IN (SELECT jsonb_array_elements_text($1::jsonb))",
    [JSON.stringify(roles)]
  );
  const found = new Set(rows.map(({ rolname }) => String(rolname)));
  const missing = roles.filter((role) => !found.has(role));
  if (missing.length > 0) {
    throw refuse(
      `No role named ${missing.join(" or ")} exists. Create the tenant's roles first; the seed only grants them.`
    );
  }
}

/** The seeding identity, which owns the tenant's schemas. */
async function seedingOwner(session: DemoSession, roles: readonly string[]) {
  const { rows } = await session.query("SELECT current_user AS owner");
  const owner = String(rows[0]?.owner ?? "");
  if (!isIdentifier(owner)) {
    throw refuse(
      "The connection's user is not a lower-case Postgres role name, so it cannot own the tenant's schemas"
    );
  }
  if (roles.includes(owner)) {
    throw refuse(
      "Connect as a role other than the tenant's reader and writer; the seeding identity owns the tenant's schemas"
    );
  }
  return owner;
}

/** The newest `emitted_at` in the sets: when the replayed run finished. */
const finishedAt = (sets: readonly ReplayFixtureSet[]) =>
  new Date(
    Math.max(
      ...sets.flatMap(({ streams }) =>
        streams.flatMap(({ records }) =>
          records.map(({ emittedAt }) => emittedAt)
        )
      )
    )
  );

/** The span of campaign days the tenant's reporting schema shows. */
async function tenantCampaignDays(session: DemoSession, tenantKey: string) {
  const { rows } = await session.query(
    `SELECT min(date_day)::text AS first_day, max(date_day)::text AS last_day FROM ${tenantReportingSchema(tenantKey)}.ads_campaign_daily`
  );
  const [row] = rows;
  return typeof row?.first_day === "string" && typeof row.last_day === "string"
    ? { from: row.first_day, to: row.last_day }
    : undefined;
}

/** Seeds one tenant of the shared warehouse named by an environment variable. */
export async function demoSeedTenant(
  options: DemoSeedTenantOptions,
  deps: DemoDeps
) {
  const variable = databaseUrlVariable(options.databaseUrlEnv);
  const tenant = checkedTenant(options);
  const referenceDate = referenceDateOf(
    options,
    (deps.now ?? (() => new Date()))()
  );
  const target = hostedTarget(variable, deps.env);
  const sets = shiftReplayFixtures(
    discoverReplayFixtures(shippedProvidersDirectory()),
    referenceDate
  );
  const { roles } = tenant;
  let database: HostedDatabase | undefined;
  let days: Awaited<ReturnType<typeof tenantCampaignDays>>;
  try {
    database = await (deps.connectHosted ?? connectHostedPostgres)(target);
    days = await database.transaction(async (session) => {
      const owner = await seedingOwner(session, roles);
      await requireRoles(session, roles);
      const { seededBefore } = await claimWarehouse(session, variable);
      // Under row-level security, a control row is reached and stamped by
      // the session's Client Key.
      await session.query("SELECT set_config($1, $2, true)", [
        TENANT_CLIENT_KEY_SETTING,
        tenant.tenantKey,
      ]);
      await clearTenant(session, tenant.tenantKey, seededBefore, variable);
      const plan = tenantReplayPlan(
        {
          airbyteWriter: tenant.airbyteWriter,
          owner,
          reportingReader: tenant.reportingReader,
          tenantKey: tenant.tenantKey,
        },
        replayFixtureProfiles(sets)
      );
      for (const statement of tenantReplaySchemaSql(plan)) {
        // oxlint-disable-next-line no-await-in-loop -- DDL applies in order.
        await session.exec(statement);
      }
      await loadReplayFixtures(session, sets, {
        now: finishedAt(sets),
        target: tenantReplayTarget(tenant.tenantKey),
      });
      if (tenant.progressReader !== undefined) {
        await session.exec(
          syncProgressViewStatementsSql(tenant.progressReader)
        );
      }
      return tenantCampaignDays(session, tenant.tenantKey);
    });
  } catch (error) {
    throw describeHostedFailure(error, target, `the database in ${variable}`);
  } finally {
    await closeQuietly(database);
  }
  deps.log(replayedLine(sets));
  deps.log(
    `Seeded tenant ${tenant.tenantKey} in the database in ${variable}, with dates ending ${referenceDate}.`
  );
  deps.log(
    `Its reporting reader ${tenant.reportingReader} reads ${tenantReportingSchema(tenant.tenantKey)}${days === undefined ? "." : `, with campaign days from ${days.from} to ${days.to}.`}`
  );
  if (tenant.progressReader !== undefined) {
    deps.log(
      `The progress reader ${tenant.progressReader} reads every tenant's sync status from ads_sync.sync_progress.`
    );
  }
}
