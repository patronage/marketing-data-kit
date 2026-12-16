/**
 * `marketing-sync status` and `marketing-sync report campaigns`, run in process against
 * PGlite served over the Postgres wire on 127.0.0.1. The CLI connects with
 * postgres.js from `ADS_SYNC_DATABASE_URL`, so every read crosses the same
 * wire a deployment's database answers on.
 *
 * Most tests read a stand-in of the single-deployment layout: the control
 * relations and progress functions the CLI reads, and the campaign view as a
 * table, filled with exactly the rows a test needs. Their provider ids are
 * synthetic, so a provider port never edits this file. The real layout,
 * seeded with the shipped fixtures, is read as a role that holds only
 * `pg_read_all_data`.
 */
import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, onTestFinished } from "vitest";

import { supportedProviders } from "../providers.js";
import {
  READ_ALL_ROLE,
  readAsReadAllRole,
  seedFixtures,
  startWireDatabase,
  WIRE_PASSWORD,
} from "../test-support/wire-database.js";
import { run } from "./cli.js";
import { withDatabase } from "./database.js";

/** Mid-afternoon UTC on 2026-11-27: the latest complete day is 2026-11-26. */
const NOW = new Date("2026-11-27T15:00:00Z");
const REPLAYED_AT = new Date("2026-11-08T12:00:00.000Z");

interface StubConnection {
  readonly committedAt: string | null;
  /** The last committed day, inclusive. */
  readonly committedThrough: string | null;
  readonly coveredFrom: string | null;
  readonly displayName: string;
  readonly id: string;
  readonly provider: string;
  readonly status: string;
}

interface StubRow {
  readonly accountId: string | null;
  readonly accountName: string | null;
  readonly campaignId: string | null;
  readonly campaignName: string | null;
  readonly clicks: number | null;
  readonly conversions: number | null;
  readonly currency: string | null;
  readonly date: string;
  readonly impressions: number | null;
  readonly platform: string;
  readonly spend: number | null;
}

const connection = (overrides: Partial<StubConnection>): StubConnection => ({
  committedAt: "2026-11-27T03:00:00.000Z",
  committedThrough: "2026-11-26",
  coveredFrom: "2026-10-01",
  displayName: "Synthetic Alpha",
  id: "synthetic_alpha_default",
  provider: "synthetic_alpha",
  status: "enabled",
  ...overrides,
});

const connections: readonly StubConnection[] = [
  connection({}),
  connection({
    committedAt: "2026-11-26T03:00:00.000Z",
    committedThrough: "2026-11-25",
    displayName: "Synthetic Beta",
    id: "synthetic_beta_default",
    provider: "synthetic_beta",
  }),
  connection({
    committedAt: null,
    committedThrough: "2026-11-20",
    displayName: "Synthetic Gamma",
    id: "synthetic_gamma_default",
    provider: "synthetic_gamma",
    status: "paused",
  }),
  connection({
    committedAt: null,
    committedThrough: null,
    coveredFrom: null,
    displayName: "Synthetic Delta",
    id: "synthetic_delta_default",
    provider: "synthetic_delta",
    status: "disabled",
  }),
];

const row = (overrides: Partial<StubRow>): StubRow => ({
  accountId: "1000000001",
  accountName: "Example account",
  campaignId: "2001",
  campaignName: "Brand search",
  clicks: 10,
  conversions: 1.5,
  currency: "USD",
  date: "2026-11-25",
  impressions: 200,
  platform: "synthetic_alpha",
  spend: 12.1,
  ...overrides,
});

const campaignRows: readonly StubRow[] = [
  row({}),
  row({ clicks: 5, conversions: 0.25, date: "2026-11-26", spend: 0.2 }),
  row({
    campaignId: "2002",
    campaignName: "Awareness",
    clicks: 0,
    conversions: null,
    impressions: 1000,
    spend: 0.1,
  }),
  row({
    accountId: "act_3000",
    accountName: "Example EU account",
    campaignId: "3001",
    campaignName: "Retargeting",
    clicks: 7,
    conversions: 2,
    currency: "EUR",
    impressions: 300,
    platform: "synthetic_beta",
    spend: 9.5,
  }),
  row({
    accountId: "act_4000",
    accountName: null,
    campaignId: null,
    campaignName: null,
    clicks: null,
    conversions: null,
    currency: "USD",
    impressions: null,
    platform: "synthetic_beta",
    spend: 4,
  }),
  // Outside every window these tests read by default.
  row({ campaignName: "Last month", date: "2026-10-01" }),
];

/**
 * The relations and functions the CLI reads, with the progress functions
 * answering from the connection rows. Committed progress is stored as the
 * exclusive midnight after the last committed day, as the real one is.
 */
const STUB_LAYOUT = `
CREATE SCHEMA ads_sync;
CREATE SCHEMA ads_sync_reporting;
CREATE TABLE ads_sync.sync_connections (
  id text PRIMARY KEY, provider text NOT NULL, display_name text NOT NULL,
  status text NOT NULL, progress timestamptz, coverage timestamptz
);
CREATE TABLE ads_sync.sync_runs (
  id text PRIMARY KEY, connection_id text NOT NULL, status text NOT NULL,
  finished_at timestamptz, backfill_plan_id text, trigger_type text NOT NULL
);
CREATE TABLE ads_sync.sync_state_commits (run_id text NOT NULL);
CREATE FUNCTION ads_sync.committed_through(target text) RETURNS timestamptz
  LANGUAGE sql STABLE AS $$ SELECT progress FROM ads_sync.sync_connections WHERE id = target $$;
CREATE FUNCTION ads_sync.covered_from(target text) RETURNS timestamptz
  LANGUAGE sql STABLE AS $$ SELECT coverage FROM ads_sync.sync_connections WHERE id = target $$;
CREATE TABLE ads_sync_reporting.ads_campaign_daily (
  date_day date NOT NULL, platform text NOT NULL,
  account_id text, account_name text, campaign_id text, campaign_name text,
  currency_code text, spend numeric, clicks bigint, impressions bigint,
  conversions numeric
);`;

/**
 * The connection's runs. Only the forward run with a state commit commits
 * progress. Each later one is excluded by exactly one rule of committed
 * progress, so none of them is the last committed run: a failed run, a
 * succeeded run with no state commit, a run of a Backfill Plan, a backfill
 * trigger and an attended backfill trigger.
 */
async function insertRuns(db: PGlite, item: StubConnection) {
  const runs: [string, string, string | null, string, boolean][] = [
    ["failed", "failed", null, "scheduled", true],
    ["stateless", "succeeded", null, "scheduled", false],
    ["planned", "succeeded", "synthetic-plan", "scheduled", true],
    ["backfill", "succeeded", null, "backfill", true],
    ["attended", "succeeded", null, "attended_backfill", true],
  ];
  if (item.committedAt !== null) {
    runs.push(["forward", "succeeded", null, "scheduled", true]);
  }
  for (const [suffix, status, plan, trigger, committed] of runs) {
    const id = `${item.id}-${suffix}`;
    const finishedAt =
      suffix === "forward" ? item.committedAt : "2026-11-27T12:00:00.000Z";
    // oxlint-disable-next-line no-await-in-loop -- rows insert in order.
    await db.query(
      "INSERT INTO ads_sync.sync_runs VALUES ($1, $2, $3, $4, $5, $6)",
      [id, item.id, status, finishedAt, plan, trigger]
    );
    if (committed) {
      // oxlint-disable-next-line no-await-in-loop -- rows insert in order.
      await db.query("INSERT INTO ads_sync.sync_state_commits VALUES ($1)", [
        id,
      ]);
    }
  }
}

async function fillStub(
  db: PGlite,
  stubConnections: readonly StubConnection[],
  rows: readonly StubRow[]
) {
  await db.exec(STUB_LAYOUT);
  for (const item of stubConnections) {
    // oxlint-disable-next-line no-await-in-loop -- rows insert in order.
    await db.query(
      `INSERT INTO ads_sync.sync_connections VALUES ($1, $2, $3, $4,
        $5::date + 1, $6::date)`,
      [
        item.id,
        item.provider,
        item.displayName,
        item.status,
        item.committedThrough,
        item.coveredFrom,
      ]
    );
    // oxlint-disable-next-line no-await-in-loop -- rows insert in order.
    await insertRuns(db, item);
  }
  for (const item of rows) {
    // oxlint-disable-next-line no-await-in-loop -- rows insert in order.
    await db.query(
      `INSERT INTO ads_sync_reporting.ads_campaign_daily VALUES
        ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        item.date,
        item.platform,
        item.accountId,
        item.accountName,
        item.campaignId,
        item.campaignName,
        item.currency,
        item.spend,
        item.clicks,
        item.impressions,
        item.conversions,
      ]
    );
  }
}

async function stubDatabase(
  stubConnections: readonly StubConnection[] = connections,
  rows: readonly StubRow[] = campaignRows
) {
  const database = await startWireDatabase((db) =>
    fillStub(db, stubConnections, rows)
  );
  onTestFinished(() => database.close());
  return database;
}

/** Runs the CLI; resolves with what it printed, or the error it threw. */
async function exec(
  argv: readonly string[],
  env: Record<string, string | undefined> = {}
) {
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
  return { error: thrown, lines, output: lines.join("\n"), warnings };
}

/** Runs the CLI against `url` and expects it to succeed. */
async function read(argv: readonly string[], url: string) {
  const result = await exec(argv, { ADS_SYNC_DATABASE_URL: url });
  expect(result.error).toBeNull();
  return result.output;
}

/** Each platform of a `report campaigns --json` document with its committed-through day. */
const platformsOf = (json: string) =>
  (
    JSON.parse(json) as {
      platforms: { committedThrough: string; platform: string }[];
    }
  ).platforms.map(({ committedThrough, platform }) => [
    platform,
    committedThrough,
  ]);

/** Every control character except a line break. */
const controlCharactersIn = (text: string) =>
  [...text].filter(
    (character) => character !== "\n" && /\p{Cc}/u.test(character)
  );

const bothRefusal = (variable: string) =>
  `Name the database one way: a connection string in ${variable}, or a PlanetScale branch with --pscale or ADS_SYNC_PSCALE, not both`;

describe("marketing-sync status", () => {
  it("prints one row per connection, by id, with freshness counted from the latest complete UTC day", async () => {
    const { url } = await stubDatabase();

    await expect(read(["status"], url)).resolves.toBe(
      [
        "SOURCE           PROVIDER         CONNECTION               STATE     LAST COMMITTED RUN    COMMITTED THROUGH  FRESHNESS",
        "Synthetic Alpha  synthetic_alpha  synthetic_alpha_default  enabled   2026-11-27 03:00 UTC  2026-11-26         current",
        "Synthetic Beta   synthetic_beta   synthetic_beta_default   enabled   2026-11-26 03:00 UTC  2026-11-25         1 day behind",
        "Synthetic Delta  synthetic_delta  synthetic_delta_default  disabled  -                     -                  never committed",
        "Synthetic Gamma  synthetic_gamma  synthetic_gamma_default  paused    -                     2026-11-20         6 days behind",
      ].join("\n")
    );
  });

  it("prints a stable JSON shape with --json", async () => {
    const { url } = await stubDatabase();

    await expect(read(["status", "--json"], url)).resolves.toMatchSnapshot();
  });

  it("says so when the deployment has no connections", async () => {
    const { url } = await stubDatabase([], []);

    await expect(read(["status"], url)).resolves.toBe("No sync connections");
  });
});

describe("marketing-sync report campaigns", () => {
  const window = ["--from", "2026-11-20", "--to", "2026-11-26"];

  it("prints campaign rows, a total per platform, and each platform's committed-through day", async () => {
    const { url } = await stubDatabase();

    await expect(
      read(["report", "campaigns", ...window], url)
    ).resolves.toMatchSnapshot();
  });

  it("prints a stable JSON shape with --json", async () => {
    const { url } = await stubDatabase();

    await expect(
      read(["report", "campaigns", "--json", ...window], url)
    ).resolves.toMatchSnapshot();
  });

  it("sums a campaign's days without float noise and never adds spend across currencies", async () => {
    const { url } = await stubDatabase(
      [connection({})],
      [
        row({ spend: 0.1 }),
        row({ date: "2026-11-26", spend: 0.2 }),
        row({ campaignId: "2003", currency: "EUR", spend: 1 }),
      ]
    );
    const output = await read(
      ["report", "campaigns", "--json", ...window],
      url
    );
    const [json = ""] = output.split("\n\n");
    const [platform] = (
      JSON.parse(json) as {
        platforms: {
          campaigns: { spend: number }[];
          total: { spend: unknown };
        }[];
      }
    ).platforms;

    expect(platform?.campaigns.map(({ spend }) => spend)).toStrictEqual([
      0.3, 1,
    ]);
    expect(platform?.total.spend).toStrictEqual([
      { amount: 1, currency: "EUR" },
      { amount: 0.3, currency: "USD" },
    ]);
  });

  it("reads the 7 complete days ending yesterday by default, and the window --last names", async () => {
    const { url } = await stubDatabase();

    const byDefault = await read(["report", "campaigns"], url);
    const lastMonth = await read(["report", "campaigns", "--last", "60d"], url);

    expect(byDefault.split("\n")[0]).toBe(
      "Campaigns from 2026-11-20 to 2026-11-26"
    );
    expect(byDefault).not.toContain("Last month");
    expect(lastMonth.split("\n")[0]).toBe(
      "Campaigns from 2026-09-28 to 2026-11-26"
    );
    expect(lastMonth).toContain("Last month");
  });

  it("filters the rows and the committed days to --platform", async () => {
    // --platform takes a Supported Provider, so this test reads two of them.
    const [first = "", second = ""] = supportedProviders;
    const { url } = await stubDatabase(
      [
        connection({ id: `${first}_one`, provider: first }),
        connection({
          committedThrough: "2026-11-24",
          id: `${second}_one`,
          provider: second,
        }),
      ],
      [row({ platform: first }), row({ platform: second })]
    );

    const all = await read(["report", "campaigns", "--json", ...window], url);
    const one = await read(
      ["report", "campaigns", "--json", "--platform", first, ...window],
      url
    );

    expect(platformsOf(all)).toStrictEqual([
      [first, "2026-11-26"],
      [second, "2026-11-24"],
    ]);
    expect(platformsOf(one)).toStrictEqual([[first, "2026-11-26"]]);
  });

  it("reads a platform this package does not know with --platform, as the unfiltered report shows it", async () => {
    const { url } = await stubDatabase();

    const one = await read(
      [
        "report",
        "campaigns",
        "--json",
        "--platform",
        "synthetic_beta",
        ...window,
      ],
      url
    );

    expect(platformsOf(one)).toStrictEqual([["synthetic_beta", "2026-11-25"]]);
  });

  it("says so when the window has no rows", async () => {
    const { url } = await stubDatabase([], []);

    await expect(read(["report", "campaigns", ...window], url)).resolves.toBe(
      [
        "Campaigns from 2026-11-20 to 2026-11-26",
        "",
        "No campaign rows in this window",
      ].join("\n")
    );
  });

  it("refuses a window that holds more rows than one report reads, rather than cutting it short", async () => {
    const { db, url } = await stubDatabase([connection({})], []);
    await db.exec(`INSERT INTO ads_sync_reporting.ads_campaign_daily
      (date_day, platform, campaign_id, impressions)
      SELECT DATE '2026-11-25', 'synthetic_alpha', n::text, 1
      FROM generate_series(1, 50001) AS n`);

    const { error, output } = await exec(["report", "campaigns", ...window], {
      ADS_SYNC_DATABASE_URL: url,
    });

    expect(output).toBe("");
    expect(error?.message).toBe(
      "The window holds more than 50000 campaign rows; read a shorter window, or one platform with --platform"
    );
  });
});

describe("the real layout, read as a role that holds only pg_read_all_data", () => {
  async function seeded(grant: boolean) {
    const database = await startWireDatabase(async (db) => {
      await seedFixtures(db, REPLAYED_AT);
      if (grant) {
        await readAsReadAllRole(db);
        return;
      }
      await db.exec(
        "CREATE ROLE synthetic_no_grant LOGIN; SET ROLE synthetic_no_grant;"
      );
    });
    onTestFinished(() => database.close());
    return database;
  }

  it("reads status and the campaign report through the control schema's row policies", async () => {
    const { db, url } = await seeded(true);

    const status = await read(["status", "--json"], url);
    const report = await read(
      [
        "report",
        "campaigns",
        "--json",
        "--from",
        "2026-11-01",
        "--to",
        "2026-11-07",
      ],
      url
    );

    const { rows: who } = await db.query<{ who: string }>(
      "SELECT current_user AS who"
    );
    expect(who).toStrictEqual([{ who: READ_ALL_ROLE }]);
    expect(
      (JSON.parse(status) as { connections: unknown[] }).connections
    ).toHaveLength(7);
    expect(
      (
        JSON.parse(report) as {
          platforms: { committedThrough: string; platform: string }[];
        }
      ).platforms.map(({ committedThrough, platform }) => [
        platform,
        committedThrough,
      ])
    ).toStrictEqual([
      ["google_ads", "2026-11-07"],
      ["linkedin_ads", "2026-11-07"],
      ["meta_ads", "2026-11-07"],
      ["microsoft_ads", "2026-11-07"],
      ["tiktok_ads", "2026-11-07"],
    ]);
  });

  it("is refused by the database for a role without it", async () => {
    const { url } = await seeded(false);

    const { error } = await exec(["status"], { ADS_SYNC_DATABASE_URL: url });

    expect(error?.message).toMatch(
      /^The database in ADS_SYNC_DATABASE_URL refused the read \(SQLSTATE 42501\): permission denied/u
    );
  });
});

describe("a read-only connection", () => {
  it("refuses a write through the CLI's own connection, and the database is left unchanged", async () => {
    const { db, url } = await stubDatabase();

    const write = withDatabase(
      {},
      { env: { ADS_SYNC_DATABASE_URL: url }, log: () => {} },
      (query) => query("CREATE TABLE ads_sync.written (id int)")
    );

    await expect(write).rejects.toThrow(
      "The database in ADS_SYNC_DATABASE_URL refused the read (SQLSTATE 25006): cannot execute CREATE TABLE in a read-only transaction"
    );
    const { rows } = await db.query(
      "SELECT to_regclass('ads_sync.written') IS NULL AS absent"
    );
    expect(rows).toStrictEqual([{ absent: true }]);
  });
});

describe("where the connection comes from", () => {
  it("reads the variable --database-url-env names", async () => {
    const { url } = await stubDatabase();

    const { error, output } = await exec(
      ["status", "--database-url-env", "EXAMPLE_READ_URL"],
      { EXAMPLE_READ_URL: url }
    );

    expect(error).toBeNull();
    expect(output).toContain("synthetic_alpha_default");
  });

  it("asks for a connection string or a PlanetScale branch when given neither", async () => {
    const { error } = await exec(["status"], {});

    expect(error?.message).toBe(
      "Set ADS_SYNC_DATABASE_URL to the database's connection string, or name a PlanetScale branch with --pscale <org>/<database>[/<branch>]"
    );
  });

  const URL_VALUE = `postgres://u:${WIRE_PASSWORD}@127.0.0.1:9/db`;

  it.each([
    [
      "ADS_SYNC_DATABASE_URL and --pscale",
      ["--pscale", "example-org/example-db"],
      { ADS_SYNC_DATABASE_URL: URL_VALUE },
      "ADS_SYNC_DATABASE_URL",
    ],
    [
      "ADS_SYNC_DATABASE_URL and ADS_SYNC_PSCALE",
      [],
      {
        ADS_SYNC_DATABASE_URL: URL_VALUE,
        ADS_SYNC_PSCALE: "example-org/example-db",
      },
      "ADS_SYNC_DATABASE_URL",
    ],
    [
      "--database-url-env and --pscale",
      [
        "--database-url-env",
        "EXAMPLE_READ_URL",
        "--pscale",
        "example-org/example-db",
      ],
      {},
      "EXAMPLE_READ_URL",
    ],
    [
      "--database-url-env and ADS_SYNC_PSCALE",
      ["--database-url-env", "EXAMPLE_READ_URL"],
      { ADS_SYNC_PSCALE: "example-org/example-db" },
      "EXAMPLE_READ_URL",
    ],
    [
      "ADS_SYNC_DATABASE_URL and --pscale-ttl",
      ["--pscale-ttl", "5m"],
      { ADS_SYNC_DATABASE_URL: URL_VALUE },
      "ADS_SYNC_DATABASE_URL",
    ],
  ])(
    "refuses %s together, before it runs pscale or connects",
    async (_label, args, env, variable) => {
      // An empty PATH: running pscale would fail with a different message.
      const { error } = await exec(["status", ...args], { PATH: "", ...env });

      expect(error?.message).toBe(bothRefusal(variable));
    }
  );

  it("refuses --pscale-ttl without a branch", async () => {
    const { error } = await exec(["status", "--pscale-ttl", "5m"], {});

    expect(error?.message).toBe(
      "--pscale-ttl needs a PlanetScale branch from --pscale or ADS_SYNC_PSCALE"
    );
  });

  it("refuses a connection string pasted into --last without echoing it", async () => {
    const { error } = await exec(["report", "campaigns", "--last", URL_VALUE]);

    expect(error?.message).toBe("--last takes a number of days such as 7d");
  });

  it("refuses a connection string pasted into --database-url-env without echoing it", async () => {
    const { error } = await exec(["status", "--database-url-env", URL_VALUE]);

    expect(error?.message).toBe(
      "--database-url-env takes the name of an environment variable, not a connection string"
    );
  });

  it("refuses a database elsewhere that allows a connection without TLS, naming no part of it", async () => {
    const { error } = await exec(["status"], {
      ADS_SYNC_DATABASE_URL: `postgres://reader:${WIRE_PASSWORD}@db.example.invalid/ads?sslmode=disable`,
    });

    expect(error?.message).toBe(
      "The connection string in ADS_SYNC_DATABASE_URL allows a connection without TLS (sslmode=disable); a database that is not on this machine needs TLS"
    );
  });

  it("reports a database it cannot reach by the variable and an error code alone", async () => {
    const { error } = await exec(["status"], {
      ADS_SYNC_DATABASE_URL: `postgres://reader:${WIRE_PASSWORD}@127.0.0.1:9/ads`,
    });

    expect(error?.message).toBe(
      "Could not reach the database in ADS_SYNC_DATABASE_URL (ECONNREFUSED)"
    );
  });

  it("refuses a database without the Reporting Contract's campaign view", async () => {
    const database = await startWireDatabase();
    onTestFinished(() => database.close());

    const { error } = await exec(["status"], {
      ADS_SYNC_DATABASE_URL: database.url,
    });

    expect(error?.message).toBe(
      "The database has no ads_sync_reporting.ads_campaign_daily view; marketing-sync reads a single-deployment Marketing Sync database, with the Reporting Contract views and the ads_sync control schema"
    );
  });
});

describe("options are checked before anything connects", () => {
  it.each([
    [["--from", "2026-11-01"], "Give --from and --to together"],
    [
      ["--from", "2026-11-01", "--to", "2026-11-31"],
      "--from and --to each take a day such as 2026-11-01",
    ],
    [
      ["--from", "2026-11-02", "--to", "2026-11-01"],
      "--from must be on or before --to",
    ],
    [
      ["--from", "2025-01-01", "--to", "2026-01-02"],
      "The window spans 367 days; read at most 366 at a time",
    ],
    [
      ["--last", "367d"],
      "The window spans 367 days; read at most 366 at a time",
    ],
    [["--last", "week"], "--last takes a number of days such as 7d"],
    [
      ["--last", "200000000d"],
      "The window spans 200000000 days; read at most 366 at a time",
    ],
    [
      ["--last", "7d", "--from", "2026-11-01", "--to", "2026-11-02"],
      "Give --last, or --from with --to, not both",
    ],
    [
      ["--platform", "Synthetic Alpha"],
      `--platform takes a provider id, such as ${supportedProviders.join(", ")}`,
    ],
  ])("refuses %j", async (args, message) => {
    // No database is named: the option is refused before that is noticed.
    const { error } = await exec(["report", "campaigns", ...args], {});

    expect(error?.message).toBe(message);
  });
});

describe("database text", () => {
  // Every C0 control, DEL and every C1 control.
  const CONTROL = [
    ...Array.from({ length: 32 }, (_, code) => String.fromCodePoint(code)),
    ...Array.from({ length: 33 }, (_, offset) =>
      String.fromCodePoint(0x7f + offset)
    ),
  ]
    .filter((character) => character !== "\0")
    .join("");
  const hostile = `Synthetic${CONTROL}Name`;
  const visible = `Synthetic${"�".repeat(CONTROL.length)}Name`;

  it("prints every control character in a status cell as U+FFFD", async () => {
    const { url } = await stubDatabase(
      [connection({ displayName: hostile })],
      []
    );

    const output = await read(["status"], url);

    expect(output).toContain(visible);
    expect(controlCharactersIn(output)).toStrictEqual([]);
  });

  it("prints every control character in a campaign or account name as U+FFFD", async () => {
    const { url } = await stubDatabase(
      [connection({})],
      [row({ accountName: hostile, campaignName: hostile })]
    );

    const output = await read(
      ["report", "campaigns", "--from", "2026-11-20", "--to", "2026-11-26"],
      url
    );

    expect(output).toContain(visible);
    expect(controlCharactersIn(output)).toStrictEqual([]);
  });

  it("escapes every control character in --json, with the parsed value unchanged", async () => {
    const { url } = await stubDatabase(
      [connection({ displayName: hostile })],
      []
    );

    const output = await read(["status", "--json"], url);

    expect(controlCharactersIn(output)).toStrictEqual([]);
    expect(
      (JSON.parse(output) as { connections: { displayName: string }[] })
        .connections[0]?.displayName
    ).toBe(hostile);
  });

  it("prints a server error's control characters as U+FFFD and scrubs the password it echoes", async () => {
    const { db, url } = await stubDatabase();
    await db.exec(`CREATE OR REPLACE FUNCTION ads_sync.committed_through(target text)
      RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
      BEGIN RAISE EXCEPTION E'refused \\x1b[2J for ${WIRE_PASSWORD}'; END $$;`);

    const { error } = await exec(["status"], { ADS_SYNC_DATABASE_URL: url });

    expect(error?.message).toBe(
      "The database in ADS_SYNC_DATABASE_URL refused the read (SQLSTATE P0001): refused �[2J for [redacted]"
    );
  });
});
