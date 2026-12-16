/** The `marketing-sync demo` command and its `up`, `down` and `seed` subcommands. */
import { define } from "gunshi";
import { renderUsage } from "gunshi/renderer";

import { demoDown, demoUp } from "./demo.js";
import type { DemoDeps } from "./demo.js";
import {
  DEFAULT_DATABASE_URL_VARIABLE,
  HostedSeedRefusalError,
} from "./hosted.js";
import { demoSeed } from "./seed.js";
import { demoSeedTenant } from "./tenant-seed.js";

export function demoCommand(deps: DemoDeps) {
  const up = define({
    description:
      "Start a local Postgres in Docker on 127.0.0.1, replay every shipped fixture into it, and print how to read it",
    name: "up",
    run: () => demoUp(deps),
  });

  const down = define({
    description: "Remove the demo's Docker container and its volume",
    name: "down",
    run: () => demoDown(deps),
  });

  const seed = define({
    args: {
      airbyteWriter: {
        description:
          "With --tenant: the tenant's existing Airbyte writer role, which the tenant's schemas are granted to",
        type: "string",
      },
      databaseUrlEnv: {
        description: `The environment variable that holds the database's connection string (default ${DEFAULT_DATABASE_URL_VARIABLE})`,
        type: "string",
      },
      progressReader: {
        description:
          "With --tenant: an existing role to grant the cross-tenant progress view, the one Loop reads sync status as",
        type: "string",
      },
      referenceDate: {
        description:
          "With --tenant: the day, as YYYY-MM-DD, that the newest replayed date lands on (default today, UTC)",
        type: "string",
      },
      reportingReader: {
        description:
          "With --tenant: the tenant's existing reporting reader role, the one Loop reads the tenant as",
        type: "string",
      },
      tenant: {
        description:
          "Seed this Loop Client Key's schemas in a shared warehouse, the layout Loop reads, instead of a single-tenant deployment",
        type: "string",
      },
    },
    description:
      "Replay every shipped fixture into a hosted Postgres: a single-tenant deployment, or one tenant of a shared warehouse with --tenant",
    name: "seed",
    run: async (ctx) => {
      const { databaseUrlEnv, tenant, ...tenantOnly } = ctx.values;
      if (tenant !== undefined) {
        await demoSeedTenant({ databaseUrlEnv, tenant, ...tenantOnly }, deps);
        return;
      }
      if (Object.values(tenantOnly).some((value) => value !== undefined)) {
        throw new HostedSeedRefusalError(
          "--airbyte-writer, --progress-reader, --reference-date and --reporting-reader apply only with --tenant"
        );
      }
      await demoSeed({ databaseUrlEnv }, deps);
    },
    toKebab: true,
  });

  // Bare `marketing-sync demo` names no action, so it prints the usage that lists them.
  return define({
    description: "Run the whole CLI against made-up data, with no ad accounts",
    name: "demo",
    run: async (ctx) => {
      deps.log(await renderUsage(ctx));
    },
    subCommands: { down, seed, up },
  });
}
