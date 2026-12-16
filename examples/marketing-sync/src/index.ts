/**
 * Replays the synthetic demo week with the `marketing-sync` CLI and checks
 * every row against fixtures/week.json: the sources, the campaign report and
 * the three SQL results. It starts the demo database, and removes it only if
 * it started it. Exits 1 on any difference.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

import postgres from "postgres";

import { sources } from "../fixtures/sources.js";
import week from "../fixtures/week.json" with { type: "json" };

const run = promisify(execFile);
const FROM = "2026-11-01";
const TO = "2026-11-07";
const DATABASE_URL = /export ADS_SYNC_DATABASE_URL=(?<url>\S+)/u;

async function cli(args: string[], env: NodeJS.ProcessEnv = process.env) {
  try {
    const { stdout } = await run("marketing-sync", args, { env });
    return stdout;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `marketing-sync ${args.join(" ")} failed: ${stderr || String(error)}`,
      { cause: error }
    );
  }
}

const problems: string[] = [];
function expectEqual(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`ok    ${label}`);
  } else {
    problems.push(label);
    console.log(`DIFF  ${label}\n      expected ${e}\n      actual   ${a}`);
  }
}

// 1. Sources, read from the package alone: no database, no credentials.
const listed = JSON.parse(await cli(["sources", "--json"])) as {
  sources: { id: string; displayName: string; streams: string[] }[];
};
expectEqual(
  "six sources and their streams",
  listed.sources.map(({ id, displayName, streams }) => ({
    id,
    displayName,
    streams,
  })),
  sources
);

// 2. A local demo database on 127.0.0.1, with the synthetic week replayed.
const started = await cli(["demo", "up"]);
console.log("ok    demo up");

try {
  // The printed connection string holds the demo's password: never echo it.
  const url = DATABASE_URL.exec(started)?.groups?.url;
  if (!url) {
    throw new Error("demo up printed no ADS_SYNC_DATABASE_URL line.");
  }
  const env = { ...process.env, ADS_SYNC_DATABASE_URL: url };

  // 3. The campaign report, as the CLI computes it.
  const report = JSON.parse(
    await cli(
      ["report", "campaigns", "--json", "--from", FROM, "--to", TO],
      env
    )
  ) as {
    platforms: {
      platform: string;
      total: {
        clicks: number;
        impressions: number;
        spend: { amount: number; currency: string | null }[];
      };
    }[];
  };
  const byPlatform = (rows: { platform: string }[]) =>
    rows.toSorted((a, b) => a.platform.localeCompare(b.platform));
  expectEqual(
    "campaign report totals, five paid channels",
    byPlatform(
      report.platforms.map(({ platform, total }) => ({
        platform,
        clicks: total.clicks,
        impressions: total.impressions,
        // One spend total per currency: the week must be USD only.
        spend: total.spend,
      }))
    ),
    byPlatform(
      week.paid.map(({ platform, clicks, impressions, spend_usd }) => ({
        platform,
        clicks,
        impressions,
        spend: [{ amount: spend_usd, currency: "USD" }],
      }))
    )
  );

  // 4. The same week in SQL, on the committed reporting views.
  // Keep `date` columns as YYYY-MM-DD text, not a Date in the local time zone.
  const sql = postgres(url, {
    max: 1,
    // The demo database prints no notices worth showing.
    types: {
      date: {
        from: [1082],
        parse: (value: string) => value,
        serialize: (value: string) => value,
        to: 1082,
      },
    },
  });
  try {
    const text = await readFile(
      new URL("../fixtures/reports.sql", import.meta.url),
      "utf-8"
    );
    const results = (await sql.unsafe(text).simple()) as unknown as Record<
      string,
      unknown
    >[][];
    const [paid, organic, daily] = results.filter((rows) => rows.length > 0);
    const numbers = (rows: Record<string, unknown>[] | undefined) =>
      (rows ?? []).map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value)
              ? Number(value)
              : value,
          ])
        )
      );
    expectEqual(
      "SQL: paid channels, weighted CPC",
      numbers(paid),
      week.paid
        .map((row) => ({
          ...row,
          cpc_usd: Math.round((row.spend_usd / row.clicks) * 100) / 100,
        }))
        .toSorted(
          (a, b) =>
            a.cpc_usd - b.cpc_usd || a.platform.localeCompare(b.platform)
        )
    );
    expectEqual("SQL: organic queries", numbers(organic), week.organic);
    expectEqual(
      "SQL: daily paid and organic clicks",
      numbers(daily),
      week.daily
    );
  } finally {
    await sql.end();
  }
} finally {
  // 5. Remove the container and volume that `demo up` created. A refused
  // `demo up` throws before this block, so an existing demo is left alone.
  await cli(["demo", "down"]);
  console.log("ok    demo down");
}

if (problems.length > 0) {
  console.log(`\n${problems.length} check(s) differ from fixtures/week.json.`);
  process.exitCode = 1;
} else {
  console.log("\nAll 15 rows match fixtures/week.json.");
}
