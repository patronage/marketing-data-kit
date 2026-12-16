/**
 * `marketing-sync demo seed`: replays every shipped fixture into a hosted Postgres
 * that a single-tenant deployment reads, so the CLI can be shown against a
 * real URL with no ad accounts.
 *
 * The seed writes only a database it created. It runs when none of the
 * schemas it creates exists, or when the control schema carries the marker a
 * previous seed wrote; then it drops those schemas and seeds again. Anything
 * else is refused. The check, the schema, the fixtures and the marker share
 * one transaction, so a failed seed leaves the database as it found it.
 *
 * The fixtures keep their fixed dates. The seed prints the window to report
 * on, and never the connection string.
 */
import {
  discoverReplayFixtures,
  shippedProvidersDirectory,
} from "../../replay-fixtures/index.js";
import { reportingContract } from "../../sql/provider-set.js";
import {
  campaignDays,
  readCommands,
  replayedLine,
  seedDemoDatabase,
} from "./demo.js";
import type { DemoDeps, DemoSession } from "./demo.js";
import {
  connectHostedPostgres,
  databaseUrlVariable,
  describeHostedFailure,
  hostedTarget,
  HostedSeedRefusalError,
} from "./hosted.js";
import type { HostedDatabase } from "./hosted.js";

export const CONTROL_SCHEMA = "ads_sync";
const REPORTING_SCHEMA = "ads_sync_reporting";
/** The comment the seed leaves on the control schema, and looks for. */
export const DEMO_SEED_MARKER =
  "Written by ads-sync demo seed: synthetic replay fixtures, not a real deployment";
/** The comment a tenant seed leaves on the shared control schema instead. */
export const DEMO_TENANT_SEED_MARKER =
  "Written by ads-sync demo seed --tenant: synthetic replay fixtures for demo tenants, not a real warehouse";

/** Every schema the seed creates: the control and reporting schemas, and each profile's. */
export const demoSeedSchemas = (): readonly string[] => [
  CONTROL_SCHEMA,
  REPORTING_SCHEMA,
  ...new Set(Object.values(reportingContract.singleDeploymentSchemas)),
];

/**
 * Refuses a database that holds any schema the seed creates, unless a
 * previous seed marked it; a marked one is cleared for the new seed.
 */
async function claimDatabase(session: DemoSession, variable: string) {
  const schemas = demoSeedSchemas();
  const { rows } = await session.query(
    `SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS note
FROM pg_namespace AS n
WHERE n.nspname IN (SELECT jsonb_array_elements_text($1::jsonb))`,
    [JSON.stringify(schemas)]
  );
  if (rows.length === 0) {
    return;
  }
  const marked = rows.some(
    ({ name, note }) => name === CONTROL_SCHEMA && note === DEMO_SEED_MARKER
  );
  const tenants = rows.some(
    ({ name, note }) =>
      name === CONTROL_SCHEMA && note === DEMO_TENANT_SEED_MARKER
  );
  if (tenants) {
    throw new HostedSeedRefusalError(
      `The database in ${variable} holds demo tenants that marketing-sync demo seed --tenant wrote. Seed it again with --tenant, or use an empty database.`
    );
  }
  if (!marked) {
    throw new HostedSeedRefusalError(
      `The database in ${variable} already holds Ads Sync schemas that marketing-sync demo seed did not create. The seed writes only an empty database or one it seeded before.`
    );
  }
  await session.exec(
    `DROP SCHEMA IF EXISTS ${rows.map(({ name }) => `"${String(name)}"`).join(", ")} CASCADE;`
  );
}

/**
 * Ends the client. A failure to close says nothing about the seed, and its
 * message would name the host, so it is dropped.
 */
export async function closeQuietly(database: HostedDatabase | undefined) {
  try {
    await database?.close();
  } catch {
    // Dropped on purpose; see above.
  }
}

/** Seeds the hosted database named by an environment variable. */
export async function demoSeed(
  options: { readonly databaseUrlEnv?: string },
  deps: DemoDeps
) {
  const variable = databaseUrlVariable(options.databaseUrlEnv);
  const target = hostedTarget(variable, deps.env);
  const sets = discoverReplayFixtures(shippedProvidersDirectory());
  const now = (deps.now ?? (() => new Date()))();
  let database: HostedDatabase | undefined;
  let days: Awaited<ReturnType<typeof campaignDays>>;
  try {
    database = await (deps.connectHosted ?? connectHostedPostgres)(target);
    days = await database.transaction(async (session) => {
      await claimDatabase(session, variable);
      await seedDemoDatabase(session, sets, now);
      await session.exec(
        `COMMENT ON SCHEMA ${CONTROL_SCHEMA} IS '${DEMO_SEED_MARKER}';`
      );
      return campaignDays(session);
    });
  } catch (error) {
    throw describeHostedFailure(error, target, `the database in ${variable}`);
  } finally {
    await closeQuietly(database);
  }
  deps.log(replayedLine(sets));
  deps.log(`Seeded the database in ${variable}.`);
  deps.log("");
  deps.log(
    "To read it, set ADS_SYNC_DATABASE_URL to its connection string, or ADS_SYNC_PSCALE to its PlanetScale <org>/<database>[/<branch>]:"
  );
  for (const line of readCommands(days)) {
    deps.log(line);
  }
}
