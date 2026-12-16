/**
 * A stand-in `pscale` for tests: a Node script first on PATH that records
 * every argument array it is run with and answers `role create` with a role
 * that reaches a database on this machine. Nothing here calls PlanetScale.
 *
 * Test support only. It is not a package entry point, and the folder's
 * `.npmignore` keeps it out of the published tarball.
 */
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished } from "vitest";

import type { WireDatabase } from "./wire-database.js";

/** The password the stand-in mints; no output may contain it. */
export const MINTED_PASSWORD = "synthetic-minted-pass-b81e4c";
export const STANDIN_ROLE_ID = "synthetic-role-id-7d2f";

/**
 * The stand-in. `STANDIN_PSCALE_MODE` picks its answer; every run appends its
 * arguments to `STANDIN_PSCALE_LOG` as one JSON line.
 */
const STANDIN = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.STANDIN_PSCALE_LOG, JSON.stringify(args) + "\\n");
const mode = process.env.STANDIN_PSCALE_MODE || "ok";
const [command, action] = args;
if (command === "role" && action === "create") {
  if (mode === "signed-out") {
    process.stderr.write("Error: not authenticated yet. Please run 'pscale auth login'\\n");
    process.exit(1);
  }
  if (mode === "create-fails") {
    process.stderr.write("Error: database example-db \\u001b[31mnot found\\n");
    process.exit(1);
  }
  if (mode === "not-json") {
    process.stdout.write("created " + process.env.STANDIN_PSCALE_PASSWORD + "\\n");
    process.exit(0);
  }
  const role = JSON.parse(process.env.STANDIN_PSCALE_ROLE);
  if (mode === "no-password") {
    delete role.password;
  }
  process.stdout.write(JSON.stringify({ ...role, name: args[4] }));
  process.exit(0);
}
if (command === "role" && action === "delete") {
  if (mode === "delete-fails") {
    process.stderr.write("Error: role is busy\\n");
    process.exit(1);
  }
  process.exit(0);
}
process.exit(2);
`;

export interface Standin {
  readonly calls: () => string[][];
  readonly env: Record<string, string>;
}

/** A directory holding only the stand-in, first on PATH, with node after it. */
export function standinPscale(database?: WireDatabase, mode = "ok"): Standin {
  const directory = mkdtempSync(path.join(tmpdir(), "ads-sync-pscale-"));
  onTestFinished(() => rmSync(directory, { force: true, recursive: true }));
  const bin = path.join(directory, "pscale");
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const log = path.join(directory, "calls.jsonl");
  writeFileSync(log, "");
  return {
    calls: () =>
      readFileSync(log, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
    env: {
      PATH: `${directory}${path.delimiter}${path.dirname(process.execPath)}`,
      STANDIN_PSCALE_LOG: log,
      STANDIN_PSCALE_MODE: mode,
      STANDIN_PSCALE_PASSWORD: MINTED_PASSWORD,
      STANDIN_PSCALE_ROLE: JSON.stringify({
        access_host_url: `${database?.host ?? "127.0.0.1"}:${database?.port ?? 9}`,
        database_name: "postgres",
        id: STANDIN_ROLE_ID,
        password: MINTED_PASSWORD,
        username: "postgres",
      }),
    },
  };
}
