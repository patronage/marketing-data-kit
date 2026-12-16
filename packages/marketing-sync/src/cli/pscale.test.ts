/**
 * `--pscale`: a short-lived, read-only PlanetScale role per command. A
 * stand-in `pscale` on PATH records every argument array it is run with and
 * answers `role create` with a role that reaches PGlite on 127.0.0.1, served
 * over the Postgres wire as a role that holds only `pg_read_all_data`.
 * Nothing here calls PlanetScale.
 */
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  MINTED_PASSWORD,
  STANDIN_ROLE_ID as ROLE_ID,
  standinPscale,
} from "../test-support/pscale-standin.js";
import {
  readAsReadAllRole,
  seedFixtures,
  startWireDatabase,
} from "../test-support/wire-database.js";
import { run } from "./cli.js";
import { withDatabase } from "./database.js";

// Replaying the five-source demo into Postgres stays under 5 s alone but
// misses Vitest's 5 s default when every package's tests run in parallel
// (pr:verify on a busy machine, #2697). The limit covers that load, not a hang.
const DEMO_REPLAY_TEST_TIMEOUT_MS = 20_000;

const NOW = new Date("2026-11-09T10:00:00.000Z");
const REPLAYED_AT = new Date("2026-11-08T12:00:00.000Z");
const ROLE_NAME = /^ads-sync-cli-[0-9a-f]{12}$/u;

/** The demo, read as a role that holds only `pg_read_all_data`. */
async function seededBranch() {
  const database = await startWireDatabase(async (db) => {
    await seedFixtures(db, REPLAYED_AT);
    await readAsReadAllRole(db);
  });
  onTestFinished(() => database.close());
  return database;
}

async function exec(argv: readonly string[], env: Record<string, string>) {
  const lines: string[] = [];
  const warnings: string[] = [];
  const thrown = await run(argv, {
    env,
    log: (line) => lines.push(line),
    now: () => NOW,
    warn: (line) => warnings.push(line),
  }).then(
    () => null,
    (error: unknown) => error as Error
  );
  const everything = [...lines, ...warnings, thrown?.message ?? ""].join("\n");
  return { error: thrown, everything, lines, warnings };
}

const createArgs = (database: string, branch: string, ttl: string) => [
  "role",
  "create",
  database,
  branch,
  expect.stringMatching(ROLE_NAME),
  "--org",
  "example-org",
  "--ttl",
  ttl,
  "--inherited-roles",
  "pg_read_all_data",
  "--format",
  "json",
];

const deleteArgs = (database: string, branch: string) => [
  "role",
  "delete",
  database,
  branch,
  ROLE_ID,
  "--org",
  "example-org",
  "--force",
];

describe("--pscale", () => {
  it(
    "creates a role with a TTL and only pg_read_all_data, reads the demo with it, and deletes it",
    async () => {
      const database = await seededBranch();
      const pscale = standinPscale(database);

      const status = await exec(
        ["status", "--pscale", "example-org/example-db"],
        pscale.env
      );
      const report = await exec(
        [
          "report",
          "campaigns",
          "--pscale",
          "example-org/example-db",
          "--from",
          "2026-11-01",
          "--to",
          "2026-11-07",
        ],
        pscale.env
      );

      expect(status.error).toBeNull();
      expect(status.lines).toHaveLength(8);
      expect(
        status.lines.slice(1).map((line) => line.split(/\s{2,}/u)[2])
      ).toStrictEqual([
        "google_ads_default",
        "google_search_console_default",
        "linkedin_ads_default",
        "meta_ads_metadata",
        "meta_ads_performance",
        "microsoft_ads_default",
        "tiktok_ads_default",
      ]);
      expect(report.error).toBeNull();
      expect(report.lines.slice(-6)).toStrictEqual([
        "PLATFORM       COMMITTED THROUGH",
        "google_ads     2026-11-07",
        "linkedin_ads   2026-11-07",
        "meta_ads       2026-11-07",
        "microsoft_ads  2026-11-07",
        "tiktok_ads     2026-11-07",
      ]);
      const calls = pscale.calls();
      expect(calls).toStrictEqual([
        createArgs("example-db", "main", "10m"),
        deleteArgs("example-db", "main"),
        createArgs("example-db", "main", "10m"),
        deleteArgs("example-db", "main"),
      ]);
      // Each command mints its own role.
      expect(calls[0]?.[4]).not.toBe(calls[2]?.[4]);
      expect(`${status.everything}\n${report.everything}`).not.toContain(
        MINTED_PASSWORD
      );
    },
    DEMO_REPLAY_TEST_TIMEOUT_MS
  );

  it("reads the branch from ADS_SYNC_PSCALE, and the TTL from --pscale-ttl", async () => {
    const database = await seededBranch();
    const pscale = standinPscale(database);

    const { error } = await exec(["status", "--json", "--pscale-ttl", "90s"], {
      ...pscale.env,
      ADS_SYNC_PSCALE: "example-org/example-db/dev-branch",
    });

    expect(error).toBeNull();
    expect(pscale.calls()).toStrictEqual([
      createArgs("example-db", "dev-branch", "90s"),
      deleteArgs("example-db", "dev-branch"),
    ]);
  });

  it("cannot write through the minted role's connection, and still deletes the role", async () => {
    const database = await seededBranch();
    const pscale = standinPscale(database);

    await expect(
      withDatabase(
        { pscale: "example-org/example-db" },
        { env: pscale.env, log: () => {} },
        (query) => query("CREATE TABLE ads_sync.written (id int)")
      )
    ).rejects.toThrow(
      "The PlanetScale branch example-org/example-db/main refused the read (SQLSTATE 25006): cannot execute CREATE TABLE in a read-only transaction"
    );
    expect(pscale.calls().at(-1)).toStrictEqual(
      deleteArgs("example-db", "main")
    );
  });

  it("deletes the role when the read fails, and never prints the minted password", async () => {
    const database = await startWireDatabase();
    onTestFinished(() => database.close());
    const pscale = standinPscale(database);

    const { error, everything } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      pscale.env
    );

    expect(error?.message).toMatch(/^The database has no ads_sync_reporting/u);
    expect(pscale.calls().at(-1)).toStrictEqual(
      deleteArgs("example-db", "main")
    );
    expect(everything).not.toContain(MINTED_PASSWORD);
  });

  it("says in one line that a role it could not delete expires on its own, and keeps the command's result", async () => {
    const database = await seededBranch();
    const pscale = standinPscale(database, "delete-fails");

    const { error, lines, warnings } = await exec(
      [
        "status",
        "--json",
        "--pscale",
        "example-org/example-db",
        "--pscale-ttl",
        "5m",
      ],
      pscale.env
    );

    expect(error).toBeNull();
    expect(() => JSON.parse(lines.join("\n")) as unknown).not.toThrow();
    expect(warnings).toStrictEqual([
      expect.stringMatching(
        /^Could not delete PlanetScale role ads-sync-cli-[0-9a-f]{12} on example-org\/example-db\/main; it expires on its own 5m after it was created$/u
      ),
    ]);
    expect(warnings[0]).toContain(pscale.calls()[0]?.[4] ?? "missing");
  });

  it("says pscale is not installed when it is not on PATH", async () => {
    const { error } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      {
        PATH: path.dirname(process.execPath),
      }
    );

    expect(error?.message).toBe(
      "pscale, the PlanetScale CLI, is not installed or not on PATH; install it and run `pscale auth login`"
    );
  });

  it("says pscale is not signed in, and runs nothing else", async () => {
    const pscale = standinPscale(undefined, "signed-out");

    const { error } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      pscale.env
    );

    expect(error?.message).toBe(
      "pscale is not signed in; run `pscale auth login`, or set a PlanetScale service token, and try again"
    );
    expect(pscale.calls()).toHaveLength(1);
  });

  it("reports another create failure by pscale's first line, made printable", async () => {
    const pscale = standinPscale(undefined, "create-fails");

    const { error } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      pscale.env
    );

    expect(error?.message).toBe(
      "pscale could not create a role on example-org/example-db/main (exit 1): Error: database example-db �[31mnot found"
    );
  });

  it("names a created role it cannot read, without printing what pscale wrote", async () => {
    const pscale = standinPscale(undefined, "not-json");

    const { error, everything } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      pscale.env
    );

    expect(error?.message).toMatch(
      /^pscale created role ads-sync-cli-[0-9a-f]{12} on example-org\/example-db\/main but returned no role this CLI can read; it expires on its own after 10m$/u
    );
    expect(everything).not.toContain(MINTED_PASSWORD);
  });

  it("deletes a created role that came back without a password, then refuses", async () => {
    const pscale = standinPscale(undefined, "no-password");

    const { error } = await exec(
      ["status", "--pscale", "example-org/example-db"],
      pscale.env
    );

    expect(error?.message).toMatch(
      /^pscale returned role ads-sync-cli-[0-9a-f]{12} without a host, user and password this CLI can use$/u
    );
    expect(pscale.calls().at(-1)).toStrictEqual(
      deleteArgs("example-db", "main")
    );
  });

  it.each([
    "example-org",
    "example-org/example-db/main/extra",
    "-example-org/example-db",
    "example-org/--api-url=https:",
    "example-org/example db",
    `postgres://u:${MINTED_PASSWORD}@db.example.invalid/ads`,
  ])(
    "refuses --pscale %s without running pscale or echoing it",
    async (spec) => {
      const pscale = standinPscale();

      const { error } = await exec(["status", `--pscale=${spec}`], pscale.env);

      expect(error?.message).toBe(
        "--pscale and ADS_SYNC_PSCALE take <org>/<database>[/<branch>], each a PlanetScale name"
      );
      expect(pscale.calls()).toStrictEqual([]);
    }
  );

  it.each(["0m", "10", "10d", "-5m", "5 m"])(
    "refuses --pscale-ttl %s without running pscale",
    async (ttl) => {
      const pscale = standinPscale();

      const { error } = await exec(
        ["status", "--pscale", "example-org/example-db", `--pscale-ttl=${ttl}`],
        pscale.env
      );

      expect(error?.message).toBe(
        "--pscale-ttl takes a whole number of seconds, minutes or hours, such as 10m"
      );
      expect(pscale.calls()).toStrictEqual([]);
    }
  );
});
