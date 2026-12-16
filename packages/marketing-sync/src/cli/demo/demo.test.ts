/**
 * `marketing-sync demo`. The full path runs on PGlite served over the Postgres
 * wire on 127.0.0.1: replayed fixtures, the committed-generation views, and
 * the CLI reading them through ADS_SYNC_DATABASE_URL. Docker is a recorded
 * double here; a real Docker run is evidence outside this suite.
 */
import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  discoverReplayFixtures,
  shippedProvidersDirectory,
} from "../../replay-fixtures/index.js";
import {
  seedFixtures,
  startWireDatabase,
} from "../../test-support/wire-database.js";
import { run } from "../cli.js";
import { demoDown, demoUp } from "./demo.js";
import type { DemoDatabase } from "./demo.js";
import {
  DEMO_CONTAINER,
  DEMO_POSTGRES_IMAGE,
  DEMO_VOLUME,
  dockerCli,
  isLocalDockerEndpoint,
} from "./docker.js";
import type { DockerRunner } from "./docker.js";

/**
 * The sources whose exact output these tests pin. Discovery loads every
 * provider that ships fixtures, so a later port adds its own and leaves
 * these tables unchanged.
 */
const PINNED_PROVIDERS = new Set([
  "google_ads",
  "google_search_console",
  "meta_ads",
]);
const REPLAYED_AT = new Date("2026-11-08T12:00:00.000Z");
const NOW = new Date("2026-11-09T10:00:00.000Z");

/** The pinned sources replayed into a database the CLI reaches over the wire. */
async function seededDemo() {
  const database = await startWireDatabase((db) =>
    seedFixtures(db, REPLAYED_AT, PINNED_PROVIDERS)
  );
  onTestFinished(() => database.close());
  return database;
}

async function cli(argv: readonly string[], env: Record<string, string> = {}) {
  const lines: string[] = [];
  await run(argv, {
    env,
    log: (line) => lines.push(line),
    now: () => NOW,
  });
  return lines;
}

describe("the demo's full path", () => {
  it("shows the replayed fixtures to `status`", async () => {
    const { url } = await seededDemo();

    await expect(
      cli(["status"], { ADS_SYNC_DATABASE_URL: url })
    ).resolves.toStrictEqual([
      "SOURCE                 PROVIDER               CONNECTION                     STATE    LAST COMMITTED RUN    COMMITTED THROUGH  FRESHNESS",
      "Google Ads             google_ads             google_ads_default             enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
      "Google Search Console  google_search_console  google_search_console_default  enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
      "Meta Ads               meta_ads               meta_ads_metadata              enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
      "Meta Ads               meta_ads               meta_ads_performance           enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
    ]);
  });

  it("shows one campaign table across platforms to `report campaigns`", async () => {
    const { url } = await seededDemo();

    await expect(
      cli(
        ["report", "campaigns", "--from", "2026-11-01", "--to", "2026-11-07"],
        {
          ADS_SYNC_DATABASE_URL: url,
        }
      )
    ).resolves.toStrictEqual([
      "Campaigns from 2026-11-01 to 2026-11-07",
      "",
      "PLATFORM    ACCOUNT                           CAMPAIGN                             IMPRESSIONS  CLICKS       SPEND  CONVERSIONS",
      "google_ads  Demo Outfitters (synthetic)       Demo Performance Max - Rain Jackets        14350     707  504.00 USD           34",
      "google_ads  Demo Outfitters (synthetic)       Demo Search - Trail Shoes                  11550     567  399.00 USD           27",
      "google_ads  Total                             2 campaigns                                25900    1274  903.00 USD           61",
      "meta_ads    Demo Outfitters Meta (synthetic)  Demo Prospecting - Spring Catalog          17780     385  276.50 USD           17",
      "meta_ads    Demo Outfitters Meta (synthetic)  Demo Retargeting - Cart Visitors           21980     469  346.50 USD           24",
      "meta_ads    Total                             2 campaigns                                39760     854  623.00 USD           41",
      "",
      "PLATFORM    COMMITTED THROUGH",
      "google_ads  2026-11-07",
      "meta_ads    2026-11-07",
    ]);
  });

  it("reads one platform", async () => {
    const { url } = await seededDemo();

    const [json = ""] = await cli(
      [
        "report",
        "campaigns",
        "--platform",
        "meta_ads",
        "--json",
        "--from",
        "2026-11-07",
        "--to",
        "2026-11-07",
      ],
      { ADS_SYNC_DATABASE_URL: url }
    );
    expect(
      (JSON.parse(json) as { platforms: { platform: string }[] }).platforms.map(
        ({ platform }) => platform
      )
    ).toStrictEqual(["meta_ads"]);
  });
});

/** A Docker double that keeps container and volume state and records each call. */
function fakeDocker(
  options: { endpoint?: string; existing?: boolean; stuckVolume?: boolean } = {}
) {
  const calls: string[][] = [];
  const containers = new Set<string>(options.existing ? [DEMO_CONTAINER] : []);
  const volumes = new Set<string>(options.existing ? [DEMO_VOLUME] : []);
  const docker: DockerRunner = (args) => {
    calls.push([...args]);
    const [command, sub] = args;
    if (command === "context") {
      return Promise.resolve(
        `${options.endpoint ?? "unix:///var/run/docker.sock"}\n`
      );
    }
    if (command === "ps") {
      return Promise.resolve(
        [...containers].map((name) => `${name}\n`).join("")
      );
    }
    if (command === "volume" && sub === "ls") {
      return Promise.resolve([...volumes].map((name) => `${name}\n`).join(""));
    }
    if (command === "volume" && sub === "rm") {
      if (!options.stuckVolume) {
        volumes.delete(DEMO_VOLUME);
      }
      return Promise.resolve("");
    }
    if (command === "run") {
      containers.add(DEMO_CONTAINER);
      volumes.add(DEMO_VOLUME);
      return Promise.resolve("container-id\n");
    }
    if (command === "port") {
      return Promise.resolve("127.0.0.1:55432\n");
    }
    if (command === "rm") {
      containers.delete(DEMO_CONTAINER);
      return Promise.resolve("");
    }
    return Promise.reject(new Error(`unexpected docker ${args.join(" ")}`));
  };
  return { calls, containers, docker, volumes };
}

/** An in-process Postgres standing in for the demo container. */
async function pgliteDatabase(): Promise<DemoDatabase> {
  const database = await PGlite.create();
  return {
    close: () => database.close(),
    exec: async (text) => {
      await database.exec(text);
    },
    query: async (text, parameters = []) => {
      const { rows } = await database.query<Record<string, unknown>>(text, [
        ...parameters,
      ]);
      return { rows };
    },
  };
}

/** A Docker CLI that cannot resolve a context, as for an unknown DOCKER_CONTEXT. */
const unresolvableDocker: DockerRunner = () =>
  Promise.reject(
    new Error('docker context failed: context "nope": context not found')
  );

describe(demoUp, () => {
  it("starts the pinned image on 127.0.0.1, seeds it, closes its client, and prints the connection string that reads it", async () => {
    const { calls, docker } = fakeDocker();
    const lines: string[] = [];
    const connected: { password: string; port: number }[] = [];
    let database: DemoDatabase | undefined;
    let closed = false;

    await demoUp({
      connect: async (port, password) => {
        connected.push({ password, port });
        const opened = await pgliteDatabase();
        database = opened;
        onTestFinished(() => opened.close());
        // Kept open after `up` closes it, so the test can read what it left.
        return {
          ...opened,
          close: () => {
            closed = true;
            return Promise.resolve();
          },
        };
      },
      docker,
      env: {},
      log: (line) => lines.push(line),
      now: () => REPLAYED_AT,
    });

    const runCall = calls.find(([command]) => command === "run") ?? [];
    expect(runCall).toContain(DEMO_POSTGRES_IMAGE);
    expect(runCall.join(" ")).toContain("--publish 127.0.0.1::5432/tcp");
    expect(runCall.join(" ")).toContain(
      `--volume ${DEMO_VOLUME}:/var/lib/postgresql/data`
    );
    const [{ password = "", port = 0 } = {}] = connected;
    expect(port).toBe(55_432);
    expect(runCall).toContain(`POSTGRES_PASSWORD=${password}`);
    expect(closed).toBeTruthy();
    const { rows } = (await database?.query(
      "SELECT min(date_day)::text AS first_day, max(date_day)::text AS last_day FROM ads_sync_reporting.ads_campaign_daily"
    )) ?? { rows: [] };
    const [replayed = "", ...printed] = lines.slice(1);
    // Everything `up` prints after it starts the container, and nothing else.
    expect(printed).toStrictEqual([
      "",
      "To read it:",
      `  export ADS_SYNC_DATABASE_URL=postgres://ads_sync_demo:${password}@127.0.0.1:55432/ads_sync_demo`,
      "  marketing-sync status",
      `  marketing-sync report campaigns --from ${String(rows[0]?.first_day)} --to ${String(rows[0]?.last_day)}`,
      "",
      "The database keeps running in Docker; `marketing-sync demo down` removes it.",
    ]);
    for (const { provider } of discoverReplayFixtures(
      shippedProvidersDirectory()
    )) {
      expect(replayed).toContain(`${provider} (`);
    }
  });

  it.each([
    ["a remote endpoint", "tcp://198.51.100.7:2376", /Docker points at tcp:/u],
    ["an ssh endpoint", "ssh://demo@198.51.100.7", /Docker points at ssh:/u],
    ["no endpoint", "", /named no daemon/u],
  ])(
    "refuses when Docker resolves %s, before any other docker command",
    async (_label, endpoint, reason) => {
      const { calls, docker } = fakeDocker({ endpoint });

      await expect(demoUp({ docker, env: {}, log: () => {} })).rejects.toThrow(
        reason
      );
      expect(calls.map(([command]) => command)).toStrictEqual(["context"]);
    }
  );

  it("refuses when Docker cannot resolve a daemon", async () => {
    await expect(
      demoUp({ docker: unresolvableDocker, env: {}, log: () => {} })
    ).rejects.toThrow(
      /could not tell which daemon Docker would use: docker context failed/u
    );
  });

  it("refuses to start over an existing demo database", async () => {
    const { calls, docker } = fakeDocker({ existing: true });

    await expect(demoUp({ docker, env: {}, log: () => {} })).rejects.toThrow(
      /already exists.*marketing-sync demo down/u
    );
    expect(calls.some(([command]) => command === "run")).toBeFalsy();
  });
});

describe(dockerCli, () => {
  it("reports Docker's stderr on failure, never the command line or its password", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "fake-docker-"));
    const previousPath = process.env.PATH;
    onTestFinished(() => {
      process.env.PATH = previousPath;
      rmSync(directory, { force: true, recursive: true });
    });
    const script = path.join(directory, "docker");
    writeFileSync(
      script,
      "#!/bin/sh\necho 'port is already allocated' >&2\nexit 125\n"
    );
    chmodSync(script, 0o755);
    process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;

    const failure = await dockerCli()([
      "run",
      "--env",
      "POSTGRES_PASSWORD=synthetic-password-91f3",
    ]).catch((error: unknown) => error as Error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "docker run failed: port is already allocated"
    );
    expect((failure as Error).cause).toBeUndefined();
    expect(
      JSON.stringify(failure, Object.getOwnPropertyNames(failure))
    ).not.toContain("synthetic-password-91f3");
  });
});

/**
 * A stand-in `docker` executable on PATH, for the real `dockerCli` runner.
 * Its `context inspect` answers the way the Docker CLI resolves a daemon
 * (checked against Docker 29.8.2): a nonempty `DOCKER_HOST` wins, and
 * otherwise the active context's endpoint, here `FAKE_ACTIVE_CONTEXT_HOST`.
 * Every call is logged, so a test can show nothing else ran. Other commands
 * print nothing, as a daemon with no demo resources would.
 */
function fakeDockerCli(env: Readonly<Record<string, string>>) {
  const directory = mkdtempSync(path.join(tmpdir(), "fake-docker-cli-"));
  onTestFinished(() => rmSync(directory, { force: true, recursive: true }));
  const log = path.join(directory, "calls.log");
  const script = path.join(directory, "docker");
  writeFileSync(
    script,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
if [ "$1" = context ]; then
  if [ -n "$DOCKER_HOST" ]; then echo "$DOCKER_HOST"; else echo "$FAKE_ACTIVE_CONTEXT_HOST"; fi
fi
`
  );
  chmodSync(script, 0o755);
  writeFileSync(log, "");
  return {
    calls: () =>
      readFileSync(log, "utf-8")
        .split("\n")
        .filter((line) => line !== ""),
    env: {
      ...process.env,
      ...env,
      PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
    },
  };
}

const INSPECT = "context inspect --format {{.Endpoints.docker.Host}}";

describe("the local-daemon guard, through the docker CLI", () => {
  it.each([
    [
      "up",
      (env: Record<string, string | undefined>) =>
        demoUp({ env, log: () => {} }),
    ],
    [
      "down",
      (env: Record<string, string | undefined>) =>
        demoDown({ env, log: () => {} }),
    ],
  ])(
    "%s refuses an empty DOCKER_HOST with a remote context active, running only the inspect",
    async (_command, start) => {
      const docker = fakeDockerCli({
        DOCKER_HOST: "",
        FAKE_ACTIVE_CONTEXT_HOST: "tcp://198.51.100.7:2376",
      });

      await expect(start(docker.env)).rejects.toThrow(
        "The demo runs only against a local Docker daemon; Docker points at tcp://198.51.100.7:2376"
      );
      expect(docker.calls()).toStrictEqual([INSPECT]);
    }
  );

  it("down still works with an empty DOCKER_HOST and a local context", async () => {
    const docker = fakeDockerCli({
      DOCKER_HOST: "",
      FAKE_ACTIVE_CONTEXT_HOST: "unix:///var/run/docker.sock",
    });
    const lines: string[] = [];

    await demoDown({ env: docker.env, log: (line) => lines.push(line) });

    expect(lines).toStrictEqual(["No demo database to remove."]);
    expect(docker.calls()[0]).toBe(INSPECT);
  });
});

describe(isLocalDockerEndpoint, () => {
  it.each([
    ["", false],
    ["unix:///var/run/docker.sock", true],
    ["npipe:////./pipe/docker_engine", true],
    ["tcp://127.0.0.1:2375", true],
    ["tcp://localhost:2375", true],
    ["tcp://[::1]:2375", true],
    ["tcp://198.51.100.7:2376", false],
    ["ssh://demo@example.com", false],
    ["not a url", false],
  ])("%s is local: %s", (endpoint, local) => {
    expect(isLocalDockerEndpoint(endpoint)).toBe(local);
  });
});

describe(demoDown, () => {
  it("removes the container and its volume and leaves neither behind", async () => {
    const { containers, docker, volumes } = fakeDocker({ existing: true });
    const lines: string[] = [];

    await demoDown({ docker, log: (line) => lines.push(line) });

    expect([...containers, ...volumes]).toStrictEqual([]);
    expect(lines).toStrictEqual([
      `Removed container ${DEMO_CONTAINER} and volume ${DEMO_VOLUME}.`,
    ]);
  });

  it("refuses a Docker daemon on another machine before removing anything", async () => {
    const { calls, docker } = fakeDocker({
      endpoint: "tcp://198.51.100.7:2376",
      existing: true,
    });

    await expect(demoDown({ docker, log: () => {} })).rejects.toThrow(
      /only against a local Docker daemon/u
    );
    expect(
      calls.some(([command]) => command === "rm" || command === "volume")
    ).toBeFalsy();
  });

  it("says so when there is nothing to remove", async () => {
    const { docker } = fakeDocker();
    const lines: string[] = [];

    await demoDown({ docker, log: (line) => lines.push(line) });

    expect(lines).toStrictEqual(["No demo database to remove."]);
  });

  it("fails when Docker still lists the volume", async () => {
    const { docker } = fakeDocker({ existing: true, stuckVolume: true });

    await expect(demoDown({ docker, log: () => {} })).rejects.toThrow(
      /still lists the demo container or volume/u
    );
  });
});

describe("marketing-sync demo", () => {
  it("lists up and down", async () => {
    const [usage = ""] = await cli(["demo"]);

    expect(usage).toContain("up <OPTIONS>");
    expect(usage).toContain("down <OPTIONS>");
  });
});

describe("the built bin", () => {
  // `pretest` builds dist/. The demo is bundled into a chunk at another
  // depth than its source, so discovery must still find the shipped
  // fixtures. A remote DOCKER_HOST stops `up` just after discovery, so the
  // error names Docker only when every fixture was found and read.
  it("finds the shipped fixtures from dist/ before it checks Docker", async () => {
    const bin = fileURLToPath(
      new URL("../../../dist/cli/bin.mjs", import.meta.url)
    );
    const failure = await promisify(execFile)(
      process.execPath,
      [bin, "demo", "up"],
      {
        env: fakeDockerCli({
          DOCKER_HOST: "tcp://198.51.100.7:2376",
          FAKE_ACTIVE_CONTEXT_HOST: "unix:///var/run/docker.sock",
        }).env,
      }
    ).catch((error: unknown) => error as { code: number; stderr: string });

    expect(failure).toMatchObject({
      code: 1,
      stderr:
        "The demo runs only against a local Docker daemon; Docker points at tcp://198.51.100.7:2376\n",
    });
  });
});
