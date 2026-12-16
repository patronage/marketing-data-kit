/**
 * `marketing-sync demo up` and `marketing-sync demo down`.
 *
 * `up` starts a local Postgres in Docker, published on `127.0.0.1` only,
 * applies the package's control schema and reporting views, replays every
 * provider's shipped fixtures, and prints the line that points
 * `marketing-sync status` and `marketing-sync report` at it. It serves nothing, and no Airbyte
 * container runs. `down` removes the container and its volume.
 *
 * Docker, the database client, and the clock are injectable at this one
 * side-effect boundary; the defaults are the real ones.
 */
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import type {
  ReplayDatabase,
  ReplayFixtureSet,
} from "../../replay-fixtures/index.js";
import {
  discoverReplayFixtures,
  loadReplayFixtures,
  replayDatabaseSchemaSql,
  shippedProvidersDirectory,
} from "../../replay-fixtures/index.js";
import {
  assertLocalDocker,
  DEMO_CONTAINER,
  DEMO_DATABASE,
  DEMO_USER,
  DEMO_VOLUME,
  dockerCli,
  removeDemoContainer,
  startDemoContainer,
} from "./docker.js";
import type { DockerRunner } from "./docker.js";
import type { HostedDatabase, HostedTarget } from "./hosted.js";

/** The only address the demo database is published on. */
const DEMO_HOST = "127.0.0.1";

/** A session on a demo database: statement-at-a-time queries, plus DDL. */
export interface DemoSession extends ReplayDatabase {
  /** Runs a script of one or more statements without parameters. */
  exec: (text: string) => Promise<void>;
}

/** The local demo database: a session that the demo closes. */
export interface DemoDatabase extends DemoSession {
  close: () => Promise<void>;
}

export interface DemoDeps {
  /** Connects to the demo database on `127.0.0.1:<port>`. */
  readonly connect?: (port: number, password: string) => Promise<DemoDatabase>;
  /** Connects to the hosted database `demo seed` writes. */
  readonly connectHosted?: (target: HostedTarget) => Promise<HostedDatabase>;
  readonly docker?: DockerRunner;
  /** The environment the `docker` CLI runs with, and so the daemon it resolves. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  readonly now?: () => Date;
  /** Waits between readiness probes. */
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

const PASSWORD_BYTES = 18;
const JSON_OID = 114;
const JSONB_OID = 3802;
const READY_ATTEMPTS = 120;
const READY_INTERVAL_MS = 500;

/**
 * The loader sends JSON as text (the `ReplayDatabase` contract), as PGlite
 * takes it. postgres.js would stringify that text a second time for a json or
 * jsonb parameter, so text passes through unchanged.
 */
export const JSON_TEXT_TYPES = {
  jsonText: {
    from: [JSON_OID, JSONB_OID],
    parse: (value: string) => JSON.parse(value) as unknown,
    serialize: (value: unknown) =>
      typeof value === "string" ? value : JSON.stringify(value),
    to: JSONB_OID,
  },
};

/** The real client, postgres.js, loaded only when the demo runs. */
async function connectPostgres(
  port: number,
  password: string
): Promise<DemoDatabase> {
  const { default: postgres } = await import("postgres");
  const sql = postgres({
    connect_timeout: 5,
    database: DEMO_DATABASE,
    host: DEMO_HOST,
    // The control schema's `IF EXISTS` drops raise notices on a fresh
    // database; the server keeps them to itself.
    connection: { client_min_messages: "warning" },
    max: 1,
    password,
    port,
    types: JSON_TEXT_TYPES,
    username: DEMO_USER,
  });
  return {
    close: () => sql.end(),
    exec: async (text) => {
      await sql.unsafe(text);
    },
    query: async (text, parameters = []) => ({
      rows: await sql.unsafe(text, parameters as never[]),
    }),
  };
}

/**
 * Probes until Postgres answers. The image restarts once after `initdb`, and
 * listens on TCP only after that, so the first answer means it is ready.
 */
async function waitForDatabase(
  database: DemoDatabase,
  sleep: (milliseconds: number) => Promise<void>
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < READY_ATTEMPTS; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each probe waits on the last.
      await database.query("SELECT 1");
      return;
    } catch (error) {
      lastError = error;
      // oxlint-disable-next-line no-await-in-loop -- each probe waits on the last.
      await sleep(READY_INTERVAL_MS);
    }
  }
  throw new Error(
    `The demo database did not start: ${lastError instanceof Error ? lastError.message : String(lastError)}`
  );
}

const rowCount = ({ streams }: ReplayFixtureSet) =>
  streams.reduce((total, { records }) => total + records.length, 0);

/** The span of days the replayed campaign data covers, read back through the views. */
export async function campaignDays(database: ReplayDatabase) {
  const { rows } = await database.query(
    "SELECT min(date_day)::text AS first_day, max(date_day)::text AS last_day FROM ads_sync_reporting.ads_campaign_daily"
  );
  const [row] = rows;
  return typeof row?.first_day === "string" && typeof row.last_day === "string"
    ? { from: row.first_day, to: row.last_day }
    : undefined;
}

/** Prepares an empty demo database and replays every shipped fixture into it. */
export async function seedDemoDatabase(
  database: DemoSession,
  sets: readonly ReplayFixtureSet[],
  now: Date
) {
  for (const statement of replayDatabaseSchemaSql()) {
    // oxlint-disable-next-line no-await-in-loop -- DDL applies in order.
    await database.exec(statement);
  }
  await loadReplayFixtures(database, sets, { now });
}

/** The line that names what was replayed. */
export const replayedLine = (sets: readonly ReplayFixtureSet[]) =>
  `Replayed ${sets.map((set) => `${set.provider} (${rowCount(set)} records)`).join(", ")}.`;

/** The CLI reads to run next; the report covers the replayed days. */
export function readCommands(days: { from: string; to: string } | undefined) {
  return [
    "  marketing-sync status",
    ...(days === undefined
      ? []
      : [
          `  marketing-sync report campaigns --from ${days.from} --to ${days.to}`,
        ]),
  ];
}

/**
 * The demo database's connection string. It holds the password generated
 * for this container, which accepts connections on `127.0.0.1` only; it is
 * the one connection string the CLI prints.
 */
const demoDatabaseUrl = (port: number, password: string) =>
  `postgres://${DEMO_USER}:${encodeURIComponent(password)}@${DEMO_HOST}:${port}/${DEMO_DATABASE}`;

function printInstructions(
  log: (line: string) => void,
  sets: readonly ReplayFixtureSet[],
  url: string,
  days: { from: string; to: string } | undefined
) {
  log(replayedLine(sets));
  log("");
  log("To read it:");
  log(`  export ADS_SYNC_DATABASE_URL=${url}`);
  for (const line of readCommands(days)) {
    log(line);
  }
  log("");
  log(
    "The database keeps running in Docker; `marketing-sync demo down` removes it."
  );
}

/** Stands the demo database up, seeds it, and prints how to read it. */
export async function demoUp(deps: DemoDeps): Promise<void> {
  const docker = deps.docker ?? dockerCli(deps.env);
  const sets = discoverReplayFixtures(shippedProvidersDirectory());
  await assertLocalDocker(docker);
  const password = randomBytes(PASSWORD_BYTES).toString("base64url");
  deps.log(
    `Starting Postgres in Docker (container ${DEMO_CONTAINER}, volume ${DEMO_VOLUME})...`
  );
  const port = await startDemoContainer(docker, password);
  let database: DemoDatabase | undefined;
  try {
    database = await (deps.connect ?? connectPostgres)(port, password);
    await waitForDatabase(database, deps.sleep ?? wait);
    await seedDemoDatabase(database, sets, (deps.now ?? (() => new Date()))());
    const days = await campaignDays(database);
    await database.close();
    database = undefined;
    printInstructions(deps.log, sets, demoDatabaseUrl(port, password), days);
  } catch (error) {
    await database?.close();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${detail}\nThe demo database is still in Docker; run \`marketing-sync demo down\` to remove it`,
      { cause: error }
    );
  }
}

/** Removes the demo container and its volume from the local Docker daemon. */
export async function demoDown(deps: DemoDeps) {
  const docker = deps.docker ?? dockerCli(deps.env);
  // The same refusal as `up`: a remote daemon's resources are not this demo's.
  await assertLocalDocker(docker);
  const removed = await removeDemoContainer(docker);
  deps.log(
    removed.length === 0
      ? "No demo database to remove."
      : `Removed ${removed.join(" and ")}.`
  );
}
