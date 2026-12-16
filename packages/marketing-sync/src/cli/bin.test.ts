/**
 * The packed `marketing-sync` bin. `pretest` builds `dist/`, so these run the
 * built CLI the tarball ships, as a separate process reaching PGlite over the
 * Postgres wire and a stand-in `pscale` on PATH.
 */
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, describe, expect, it, onTestFinished } from "vitest";

import { supportedProviders } from "../providers.js";
import {
  MINTED_PASSWORD,
  standinPscale,
} from "../test-support/pscale-standin.js";
import {
  seedFixtures,
  startWireDatabase,
  WIRE_PASSWORD,
} from "../test-support/wire-database.js";

const run = promisify(execFile);
const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const manifest = JSON.parse(
  await readFile(path.join(packageDirectory, "package.json"), "utf-8")
) as { bin: Record<string, string>; version: string };
const BUILT_BIN = "dist/cli/bin.mjs";
const BUILT_BIN_PATH = path.join(packageDirectory, BUILT_BIN);
const PACKED_EXECUTABLE_MODE = "755";
const PACK_TIMEOUT_MS = 60_000;

// npm's shared cache may be unwritable on a developer machine or in CI.
const npmCache = await mkdtemp(path.join(tmpdir(), "ads-sync-pack-"));

const runBin = (...argv: string[]) =>
  run(process.execPath, [BUILT_BIN_PATH, ...argv]);

const DATABASE_VARIABLES = new Set([
  "ADS_SYNC_DATABASE_URL",
  "ADS_SYNC_PSCALE",
]);

/** Runs the bin with only the database variables given, none inherited. */
async function runBinWith(env: Record<string, string>, ...argv: string[]) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !DATABASE_VARIABLES.has(name)
    )
  );
  try {
    const { stderr, stdout } = await run(
      process.execPath,
      [BUILT_BIN_PATH, ...argv],
      { env: { ...inherited, ...env } }
    );
    return { code: 0, stderr, stdout };
  } catch (error) {
    return error as { code: number; stderr: string; stdout: string };
  }
}

interface PackedPackage {
  files: { mode: number; path: string }[];
}

describe("marketing-sync bin", () => {
  afterAll(() => rm(npmCache, { force: true, recursive: true }));

  it("maps the marketing-sync bin to the built CLI", () => {
    expect(manifest.bin).toStrictEqual({ "marketing-sync": `./${BUILT_BIN}` });
  });

  it(
    "ships the bin and the built CLI in the packed tarball",
    async () => {
      const { stdout } = await run(
        "npm",
        ["pack", "--dry-run", "--json", "--ignore-scripts"],
        {
          cwd: packageDirectory,
          env: { ...process.env, npm_config_cache: npmCache },
        }
      );
      // npm 11 prints an array of packed packages; npm 12 keys them by name.
      const parsed = JSON.parse(stdout) as
        | PackedPackage[]
        | Record<string, PackedPackage>;
      const [packed] = Array.isArray(parsed) ? parsed : Object.values(parsed);
      const paths = packed?.files.map((file) => file.path) ?? [];

      expect(paths).toContain("package.json");
      expect(paths).toContain(BUILT_BIN);
      expect(
        packed?.files.find((file) => file.path === BUILT_BIN)?.mode.toString(8)
      ).toBe(PACKED_EXECUTABLE_MODE);
    },
    PACK_TIMEOUT_MS
  );

  it("builds an executable Node script", async () => {
    const text = await readFile(BUILT_BIN_PATH, "utf-8");
    const [firstLine] = text.split("\n");

    expect(firstLine).toBe("#!/usr/bin/env node");
    await expect(
      access(BUILT_BIN_PATH, constants.X_OK)
    ).resolves.toBeUndefined();
  });

  it("runs the built CLI and reads the package registry", async () => {
    const { stdout } = await runBin("sources", "--json");
    const { sources } = JSON.parse(stdout) as { sources: { id: string }[] };

    expect(sources.map(({ id }) => id)).toStrictEqual(supportedProviders);
  });

  it("prints the package version", async () => {
    const { stdout } = await runBin("--version");

    expect(stdout.trim()).toBe(manifest.version);
  });

  it("asks for a database and exits non-zero without one", async () => {
    const failure = await runBinWith({}, "status");

    expect(failure).toMatchObject({
      code: 1,
      stderr:
        "Set ADS_SYNC_DATABASE_URL to the database's connection string, or name a PlanetScale branch with --pscale <org>/<database>[/<branch>]\n",
      stdout: "",
    });
  });

  it("reads a database over the wire, and exits non-zero with one scrubbed line on a refused read", async () => {
    const seeded = await startWireDatabase((db) =>
      seedFixtures(db, new Date("2026-11-08T12:00:00.000Z"))
    );
    onTestFinished(() => seeded.close());
    const empty = await startWireDatabase();
    onTestFinished(() => empty.close());

    const read = await runBinWith(
      { ADS_SYNC_DATABASE_URL: seeded.url },
      "status",
      "--json"
    );
    const refused = await runBinWith(
      { EXAMPLE_READ_URL: empty.url },
      "report",
      "campaigns",
      "--database-url-env",
      "EXAMPLE_READ_URL"
    );

    expect(
      (JSON.parse(read.stdout) as { connections: unknown[] }).connections
    ).toHaveLength(7);
    expect(refused).toMatchObject({
      code: 1,
      stderr:
        "The database has no ads_sync_reporting.ads_campaign_daily view; marketing-sync reads a single-deployment Marketing Sync database, with the Reporting Contract views and the ads_sync control schema\n",
      stdout: "",
    });
    expect(`${read.stderr}${refused.stdout}${refused.stderr}`).not.toContain(
      WIRE_PASSWORD
    );
  });

  it("writes a role it could not delete to stderr, keeps --json on stdout, and exits 0", async () => {
    const database = await startWireDatabase((db) =>
      seedFixtures(db, new Date("2026-11-08T12:00:00.000Z"))
    );
    onTestFinished(() => database.close());
    const pscale = standinPscale(database, "delete-fails");

    const result = await runBinWith(
      pscale.env,
      "status",
      "--json",
      "--pscale",
      "example-org/example-db"
    );

    expect(result.code).toBe(0);
    expect(
      (JSON.parse(result.stdout) as { connections: unknown[] }).connections
    ).toHaveLength(7);
    expect(result.stderr).toMatch(
      /^Could not delete PlanetScale role ads-sync-cli-[0-9a-f]{12} on example-org\/example-db\/main; it expires on its own 10m after it was created\n$/u
    );
    expect(`${result.stdout}${result.stderr}`).not.toContain(MINTED_PASSWORD);
  });

  it("exits non-zero and reports an unknown command once", async () => {
    const failure = await runBin("nope").catch(
      (error: unknown) => error as { code: number; stderr: string }
    );

    expect(failure).toMatchObject({
      code: 1,
      stderr: "Command not found: nope\n",
    });
  });
});
