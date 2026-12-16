/**
 * The `marketing-sync` command tree. It is built from a manifest list, line
 * writers, and the environment and clock a database read uses, so tests can
 * run it in process and capture output. Node-only wiring (argv, stdout,
 * stderr, `process.env`, exit codes) lives in `bin.ts`.
 */
import { cli, define } from "gunshi";
import { renderUsage } from "gunshi/renderer";

import { providerManifests, supportedProviders } from "../providers.js";
import type { ProviderManifest } from "../providers.js";
import { databaseArgs, withDatabase } from "./database.js";
import type { DatabaseDeps } from "./database.js";
import { demoCommand } from "./demo/command.js";
import { readCampaignDaily, readStatus } from "./reads.js";
import { reportJson, reportTable, reportWindow } from "./report.js";
import { sourcesJson, sourcesTable } from "./sources.js";
import { statusJson, statusTable } from "./status.js";

export interface CliDeps extends DatabaseDeps {
  /** The manifests to describe. Defaults to the package registry. */
  readonly manifests?: readonly ProviderManifest[];
  /** The clock freshness and `--last` count from. Defaults to the system clock. */
  readonly now?: () => Date;
  /** Printed by `--version`. */
  readonly version?: string;
}

/** A provider id: lower case, digits and underscores. */
const PROVIDER_ID = /^[a-z][a-z0-9_]{0,63}$/u;

const logEach = (log: (line: string) => void, lines: readonly string[]) => {
  for (const line of lines) {
    log(line);
  }
};

function createCommands(deps: CliDeps) {
  const manifests = deps.manifests ?? providerManifests;
  const now = deps.now ?? (() => new Date());

  const sources = define({
    args: {
      json: {
        description: "Print the sources as JSON",
        type: "boolean",
      },
    },
    description:
      "List every supported source: runner image, streams, credential roles and report families",
    name: "sources",
    run: (ctx) => {
      if (ctx.values.json) {
        deps.log(sourcesJson(manifests));
        return;
      }
      logEach(deps.log, sourcesTable(manifests));
    },
  });

  const status = define({
    args: databaseArgs,
    description:
      "Show each sync connection of a deployment: last committed run, committed-through day and freshness",
    name: "status",
    run: async (ctx) => {
      const connections = await withDatabase(ctx.values, deps, readStatus);
      const at = now();
      if (ctx.values.json) {
        deps.log(statusJson(connections, at));
        return;
      }
      logEach(deps.log, statusTable(connections, at));
    },
    toKebab: true,
  });

  const campaigns = define({
    args: {
      ...databaseArgs,
      from: {
        description: "The first day of the window (YYYY-MM-DD), with --to",
        type: "string",
      },
      last: {
        description:
          "The last N complete UTC days, ending yesterday, such as 30d (default 7d)",
        type: "string",
      },
      platform: {
        description: "Read one platform only, by provider id",
        type: "string",
      },
      to: {
        description: "The last day of the window (YYYY-MM-DD), inclusive",
        type: "string",
      },
    },
    description:
      "Print one campaign table across platforms, with a total and the committed-through day per platform",
    name: "campaigns",
    run: async (ctx) => {
      // Options are checked before anything connects or any role is minted.
      const window = reportWindow(ctx.values, now());
      const { platform } = ctx.values;
      // Any well-formed id, so a source a newer deployment runs can be read.
      if (platform !== undefined && !PROVIDER_ID.test(platform)) {
        throw new Error(
          `--platform takes a provider id, such as ${supportedProviders.join(", ")}`
        );
      }
      const report = await withDatabase(ctx.values, deps, (query) =>
        readCampaignDaily(query, { ...window, platform })
      );
      if (ctx.values.json) {
        deps.log(reportJson(report, window));
        return;
      }
      logEach(deps.log, reportTable(report, window));
    },
    toKebab: true,
  });

  // Bare `marketing-sync report` names no report, so it prints the usage that lists them.
  const report = define({
    description: "Print a report read from a deployment's database",
    name: "report",
    run: async (ctx) => {
      deps.log(await renderUsage(ctx));
    },
    subCommands: { campaigns },
  });

  const demo = demoCommand({ env: deps.env, log: deps.log, now: deps.now });

  return { demo, report, sources, status };
}

const CLI_NAME = "marketing-sync";
const CLI_DESCRIPTION =
  "Inspect Marketing Sync sources, and read status and reports from a deployment's database";

export function run(argv: readonly string[], deps: CliDeps) {
  const subCommands = createCommands(deps);
  // Bare `marketing-sync` names no command, so it prints the usage that lists them.
  const entry = define({
    description: CLI_DESCRIPTION,
    name: CLI_NAME,
    run: async (ctx) => {
      deps.log(await renderUsage(ctx));
    },
  });
  return cli([...argv], entry, {
    description: CLI_DESCRIPTION,
    name: CLI_NAME,
    // gunshi prints a banner before every command by default; it would land
    // in front of --json output.
    renderHeader: null,
    // gunshi would print each validation error and then throw it; the caller
    // reports the thrown error once.
    renderValidationErrors: null,
    // An unknown option is an error, not silently ignored.
    strict: true,
    subCommands,
    version: deps.version,
  });
}
