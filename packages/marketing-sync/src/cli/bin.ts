#!/usr/bin/env node
/**
 * The `marketing-sync` executable. This is the only Node-only module of the CLI:
 * it reads argv, the environment and the package version, and writes to
 * stdout and stderr.
 * No package entry point imports it (see `entry-isolation.test.ts`).
 */
import { readFileSync } from "node:fs";

import { run } from "./cli.js";

// `src/cli/bin.ts` and the built `dist/cli/bin.mjs` sit at the same depth.
const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf-8")
) as { version: string };

try {
  await run(process.argv.slice(2), {
    env: process.env,
    log: (line) => process.stdout.write(`${line}\n`),
    version,
    warn: (line) => process.stderr.write(`${line}\n`),
  });
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
}
