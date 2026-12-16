/**
 * `marketing-sync demo seed` on an in-process PGlite standing in for the hosted
 * database. The real postgres.js client against a Postgres wire server is
 * covered by the Reference Deployment's seeded read-path test.
 */
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  discoverReplayFixtures,
  shippedProvidersDirectory,
} from "../../replay-fixtures/index.js";
import { controlSchemaSql } from "../../sql.js";
import { reportingContract } from "../../sql/provider-set.js";
import { run } from "../cli.js";
import type { DemoDeps } from "./demo.js";
import type { HostedDatabase, HostedTarget } from "./hosted.js";
import { demoSeed } from "./seed.js";

const PASSWORD = "synthetic-seed-pass-5b1c";
const HOST = "seed-db.example.invalid";
const URL_VALUE = `postgres://demo_seed_user:${PASSWORD}@${HOST}:6543/demo_seed`;
const NOW = new Date("2026-11-08T12:00:00.000Z");

/** The seed's transaction on PGlite; `failAfter` throws once that many queries ran. */
function pgliteHosted(
  database: PGlite,
  options: { failAfter?: number; failure?: unknown } = {}
): HostedDatabase {
  let queries = 0;
  return {
    close: () => Promise.resolve(),
    transaction: (work) =>
      database.transaction((tx) =>
        work({
          exec: async (text) => {
            await tx.exec(text);
          },
          query: async (text, parameters = []) => {
            queries += 1;
            if (
              options.failAfter !== undefined &&
              queries > options.failAfter
            ) {
              throw options.failure;
            }
            const { rows } = await tx.query<Record<string, unknown>>(text, [
              ...parameters,
            ]);
            return { rows };
          },
        })
      ),
  };
}

async function freshDatabase() {
  const database = await PGlite.create();
  onTestFinished(() => database.close());
  return database;
}

/**
 * Runs the seed. Pass no database to a test that never connects: a PGlite
 * start is the slowest step here, and the default connection refuses then.
 */
async function seed(
  database: PGlite | undefined,
  options: {
    connectHosted?: DemoDeps["connectHosted"];
    databaseUrlEnv?: string;
    env?: Record<string, string>;
  } = {}
) {
  const lines: string[] = [];
  const targets: HostedTarget[] = [];
  await demoSeed(
    { databaseUrlEnv: options.databaseUrlEnv },
    {
      connectHosted:
        options.connectHosted ??
        ((target) => {
          targets.push(target);
          return database
            ? Promise.resolve(pgliteHosted(database))
            : Promise.reject(new Error("This test passed no database."));
        }),
      env: options.env ?? { ADS_SYNC_DEMO_DATABASE_URL: URL_VALUE },
      log: (line) => lines.push(line),
      now: () => NOW,
    }
  );
  return { lines, targets };
}

async function count(database: PGlite, sql: string) {
  const { rows } = await database.query<{ total: number | string }>(sql);
  return Number(rows[0]?.total);
}

async function existingSchemas(database: PGlite) {
  const { rows } = await database.query<{ nspname: string }>(
    "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'ads_sync%' OR nspname = ANY($1) ORDER BY nspname",
    [Object.values(reportingContract.singleDeploymentSchemas)]
  );
  return rows.map(({ nspname }) => nspname);
}

/** Every message, stack and property of an error, as one string. */
const serialized = (error: unknown) =>
  JSON.stringify(error, Object.getOwnPropertyNames(error));

describe(demoSeed, () => {
  it("seeds an empty database over TLS and prints the window, never the connection string", async () => {
    const database = await freshDatabase();

    const { lines, targets } = await seed(database);

    expect(targets).toStrictEqual([
      {
        database: "demo_seed",
        host: HOST,
        password: PASSWORD,
        port: 6543,
        ssl: "verify-full",
        username: "demo_seed_user",
      },
    ]);
    const providers = await database.query<{ provider: string }>(
      "SELECT DISTINCT provider FROM ads_sync.sync_connections ORDER BY provider"
    );
    expect(providers.rows.map(({ provider }) => provider)).toStrictEqual(
      discoverReplayFixtures(shippedProvidersDirectory())
        .map(({ provider }) => provider)
        .toSorted()
    );
    const { rows } = await database.query<{ first: string; last: string }>(
      "SELECT min(date_day)::text AS first, max(date_day)::text AS last FROM ads_sync_reporting.ads_campaign_daily"
    );
    expect(lines).toContain(
      `  marketing-sync report campaigns --from ${rows[0]?.first} --to ${rows[0]?.last}`
    );
    expect(lines).toContain(
      "Seeded the database in ADS_SYNC_DEMO_DATABASE_URL."
    );
    expect(lines.join("\n")).not.toMatch(
      /seed-db|synthetic-seed-pass|demo_seed_user|6543|ADS_SYNC_DATABASE_URL=/u
    );
  });

  it("seeds again over its own earlier seed, replacing rather than adding", async () => {
    const database = await freshDatabase();
    await seed(database);
    const rowsBefore = await count(
      database,
      "SELECT count(*) AS total FROM ads_sync_reporting.ads_campaign_daily"
    );

    await seed(database);

    expect(rowsBefore).toBeGreaterThan(0);
    await expect(
      count(
        database,
        "SELECT count(*) AS total FROM ads_sync_reporting.ads_campaign_daily"
      )
    ).resolves.toBe(rowsBefore);
    await expect(
      count(database, "SELECT count(*) AS total FROM ads_sync.sync_runs")
    ).resolves.toBe(
      await count(
        database,
        "SELECT count(*) AS total FROM ads_sync.sync_connections"
      )
    );
  });

  it("refuses a database whose control schema it did not create, and leaves it as it was", async () => {
    const database = await freshDatabase();
    await database.exec(controlSchemaSql);
    const before = await existingSchemas(database);

    await expect(seed(database)).rejects.toThrow(
      "The database in ADS_SYNC_DEMO_DATABASE_URL already holds Ads Sync schemas that marketing-sync demo seed did not create. The seed writes only an empty database or one it seeded before."
    );
    await expect(existingSchemas(database)).resolves.toStrictEqual(before);
    await expect(
      count(database, "SELECT count(*) AS total FROM ads_sync.sync_connections")
    ).resolves.toBe(0);
  });

  it("refuses a database that already holds one of the profile schemas it creates", async () => {
    const database = await freshDatabase();
    const [schema = ""] = Object.values(
      reportingContract.singleDeploymentSchemas
    );
    await database.exec(`CREATE SCHEMA ${schema};`);

    await expect(seed(database)).rejects.toThrow(/did not create/u);
    await expect(existingSchemas(database)).resolves.toStrictEqual([schema]);
  });

  it("leaves nothing behind when the replay fails partway", async () => {
    const database = await freshDatabase();
    const failure = Object.assign(
      new Error(
        `insert into ${HOST} as demo_seed_user with ${PASSWORD} failed`
      ),
      { code: "23505", severity: "ERROR" }
    );

    const thrown = await seed(database, {
      connectHosted: () =>
        Promise.resolve(pgliteHosted(database, { failAfter: 20, failure })),
    }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(
      "The database in ADS_SYNC_DEMO_DATABASE_URL refused the seed (SQLSTATE 23505): insert into [redacted] as [redacted] with [redacted] failed"
    );
    expect((thrown as Error).cause).toBeUndefined();
    await expect(existingSchemas(database)).resolves.toStrictEqual([]);
  });

  it("reports a network failure by its code alone", async () => {
    const failure = Object.assign(
      new Error(`connect ECONNREFUSED ${HOST}:6543`),
      { code: "ECONNREFUSED" }
    );

    const thrown = await seed(undefined, {
      connectHosted: () => Promise.reject(failure),
    }).catch((error: unknown) => error);

    expect((thrown as Error).message).toBe(
      "Could not reach the database in ADS_SYNC_DEMO_DATABASE_URL (ECONNREFUSED)"
    );
    expect(serialized(thrown)).not.toMatch(/seed-db|6543|synthetic-seed-pass/u);
  });

  it("reads the variable --database-url-env names, and connects to a local host without TLS", async () => {
    const database = await freshDatabase();

    const { lines, targets } = await seed(database, {
      databaseUrlEnv: "DEMO_SEED_TARGET",
      env: {
        DEMO_SEED_TARGET: `postgresql://demo_seed_user:${PASSWORD}@[::1]/demo_seed`,
      },
    });

    expect(targets[0]).toMatchObject({ host: "::1", port: 5432, ssl: false });
    expect(lines).toContain("Seeded the database in DEMO_SEED_TARGET.");
  });

  it.each([
    ["no connection string", {}, /^Set ADS_SYNC_DEMO_DATABASE_URL to/u],
    [
      "a value that is not a URL",
      { ADS_SYNC_DEMO_DATABASE_URL: `${PASSWORD} ${HOST}` },
      /is not a postgres:\/\/ URL$/u,
    ],
    [
      "another scheme",
      { ADS_SYNC_DEMO_DATABASE_URL: `mysql://u:${PASSWORD}@${HOST}/demo_seed` },
      /is not a postgres:\/\/ URL$/u,
    ],
    [
      "several hosts",
      {
        ADS_SYNC_DEMO_DATABASE_URL: `postgres://u:${PASSWORD}@${HOST},replica.example.invalid/demo_seed`,
      },
      /must name exactly one host$/u,
    ],
    [
      "a host query parameter",
      {
        ADS_SYNC_DEMO_DATABASE_URL: `postgres://u:${PASSWORD}@localhost/demo_seed?host=${HOST}`,
      },
      /must name exactly one host$/u,
    ],
    [
      "no database",
      { ADS_SYNC_DEMO_DATABASE_URL: `postgres://u:${PASSWORD}@${HOST}` },
      /must name a user and a database$/u,
    ],
    [
      "TLS turned off for a remote host",
      {
        ADS_SYNC_DEMO_DATABASE_URL: `${URL_VALUE}?sslmode=disable`,
      },
      /without TLS \(sslmode=disable\); a database that is not on this machine needs TLS$/u,
    ],
    [
      "TLS left optional for a remote host",
      { ADS_SYNC_DEMO_DATABASE_URL: `${URL_VALUE}?sslmode=prefer` },
      /needs TLS$/u,
    ],
  ])(
    "refuses %s before connecting, naming no part of it",
    async (_label, env, message) => {
      const connected: HostedTarget[] = [];

      const thrown = await seed(undefined, {
        connectHosted: (target) => {
          connected.push(target);
          return Promise.reject(new Error("must not connect"));
        },
        env,
      }).catch((error: unknown) => error);

      expect((thrown as Error).message).toMatch(message);
      expect(serialized(thrown)).not.toMatch(
        /seed-db|synthetic-seed-pass|replica/u
      );
      expect(connected).toStrictEqual([]);
    }
  );

  it("refuses a connection string pasted into --database-url-env without echoing it", async () => {
    const thrown = await seed(undefined, {
      databaseUrlEnv: URL_VALUE,
    }).catch((error: unknown) => error);

    expect((thrown as Error).message).toBe(
      "--database-url-env takes the name of an environment variable, not a connection string"
    );
  });
});

describe("marketing-sync demo seed", () => {
  it("is listed under demo and refuses to run without a connection string", async () => {
    const lines: string[] = [];
    const cli = (argv: string[]) =>
      run(argv, { env: {}, log: (line) => lines.push(line) });

    await cli(["demo"]);
    expect(lines.join("\n")).toContain("seed <OPTIONS>");
    await expect(cli(["demo", "seed"])).rejects.toThrow(
      "Set ADS_SYNC_DEMO_DATABASE_URL to the connection string of the database to seed"
    );
  });
});
