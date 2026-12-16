/**
 * The demo script (#2517, first shown as the five-source demo), end to end: `marketing-sync sources`, then
 * `marketing-sync demo up`, then `marketing-sync status` and `marketing-sync report campaigns`
 * with exactly the connection string and window `up` printed.
 *
 * `up` runs its real path, postgres.js included, against PGlite served over
 * the Postgres wire on 127.0.0.1: it applies the control schema and reporting
 * views and replays every fixture the provider folders ship (unfiltered, so a
 * source that stops shipping turns this red). The reads then connect to the
 * printed connection string as a person would. Docker is a double that
 * publishes the wire server's port; the real Docker run is the transcript on
 * the PR.
 */
import { describe, expect, it, onTestFinished } from "vitest";

import { startWireDatabase } from "../test-support/wire-database.js";
import { run } from "./cli.js";
import { demoUp } from "./demo/demo.js";
import type { DockerRunner } from "./demo/docker.js";

// Replaying the five-source demo into Postgres stays under 5 s alone but
// misses Vitest's 5 s default when every package's tests run in parallel
// (pr:verify on a busy machine, #2697). The limit covers that load, not a hang.
const DEMO_REPLAY_TEST_TIMEOUT_MS = 20_000;

const REPLAYED_AT = new Date("2026-11-08T12:00:00.000Z");
const NOW = new Date("2026-11-09T10:00:00.000Z");
const COLUMN_GAP = /\s{2,}/u;

/** A local Docker with no demo resources, whose container answers on `port`. */
const localDocker =
  (port: number): DockerRunner =>
  ([command]) => {
    if (command === "context") {
      return Promise.resolve("unix:///var/run/docker.sock\n");
    }
    if (command === "port") {
      return Promise.resolve(`127.0.0.1:${port}\n`);
    }
    return Promise.resolve(command === "run" ? "container-id\n" : "");
  };

async function cli(argv: readonly string[], env: Record<string, string> = {}) {
  const lines: string[] = [];
  await run(argv, { env, log: (line) => lines.push(line), now: () => NOW });
  return lines;
}

/** Runs `demo up` and returns what it printed for the reader to run next. */
async function demoUpPrinted() {
  const database = await startWireDatabase();
  onTestFinished(() => database.close());
  const lines: string[] = [];
  await demoUp({
    docker: localDocker(database.port),
    env: {},
    log: (line) => lines.push(line),
    now: () => REPLAYED_AT,
  });
  const printed = (prefix: string) =>
    lines.find((line) => line.startsWith(prefix))?.slice(prefix.length);
  return {
    databaseUrl: printed("  export ADS_SYNC_DATABASE_URL=") ?? "",
    lines,
    report: printed("  marketing-sync report campaigns ")?.split(" ") ?? [],
  };
}

describe("the demo script", () => {
  it("1. `marketing-sync sources` lists six sources", async () => {
    const [header, ...rows] = await cli(["sources"]);

    expect(header?.split(COLUMN_GAP).slice(0, 2)).toStrictEqual([
      "SOURCE",
      "ID",
    ]);
    expect(rows.map((row) => row.split(COLUMN_GAP).slice(0, 2))).toStrictEqual([
      ["Google Ads", "google_ads"],
      ["Google Search Console", "google_search_console"],
      ["LinkedIn Ads", "linkedin_ads"],
      ["Meta Ads", "meta_ads"],
      ["Microsoft Ads", "microsoft_ads"],
      ["TikTok Ads", "tiktok_ads"],
    ]);
  });

  it(
    "2. `demo up`, then `status` shows six sources in seven connections",
    async () => {
      const demo = await demoUpPrinted();

      expect(demo.lines).toContain(
        "Replayed google_ads (72 records), google_search_console (21 records), linkedin_ads (33 records), meta_ads (46 records), microsoft_ads (14 records), tiktok_ads (17 records)."
      );
      expect(demo.databaseUrl).toMatch(
        /^postgres:\/\/ads_sync_demo:[\w-]+@127\.0\.0\.1:\d+\/ads_sync_demo$/u
      );
      await expect(
        cli(["status"], { ADS_SYNC_DATABASE_URL: demo.databaseUrl })
      ).resolves.toStrictEqual([
        "SOURCE                 PROVIDER               CONNECTION                     STATE    LAST COMMITTED RUN    COMMITTED THROUGH  FRESHNESS",
        "Google Ads             google_ads             google_ads_default             enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "Google Search Console  google_search_console  google_search_console_default  enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "LinkedIn Ads           linkedin_ads           linkedin_ads_default           enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "Meta Ads               meta_ads               meta_ads_metadata              enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "Meta Ads               meta_ads               meta_ads_performance           enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "Microsoft Ads          microsoft_ads          microsoft_ads_default          enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
        "TikTok Ads             tiktok_ads             tiktok_ads_default             enabled  2026-11-08 12:00 UTC  2026-11-07         1 day behind",
      ]);
    },
    DEMO_REPLAY_TEST_TIMEOUT_MS
  );

  it("3. the `report campaigns` command `up` prints shows five ad platforms in one table", async () => {
    const demo = await demoUpPrinted();

    expect(demo.report).toStrictEqual([
      "--from",
      "2026-11-01",
      "--to",
      "2026-11-07",
    ]);
    await expect(
      cli(["report", "campaigns", ...demo.report], {
        ADS_SYNC_DATABASE_URL: demo.databaseUrl,
      })
    ).resolves.toStrictEqual([
      "Campaigns from 2026-11-01 to 2026-11-07",
      "",
      "PLATFORM       ACCOUNT                           CAMPAIGN                                              IMPRESSIONS  CLICKS       SPEND  CONVERSIONS",
      "google_ads     Demo Outfitters (synthetic)       Demo Performance Max - Rain Jackets                         14350     707  504.00 USD           34",
      "google_ads     Demo Outfitters (synthetic)       Demo Search - Trail Shoes                                   11550     567  399.00 USD           27",
      "google_ads     Total                             2 campaigns                                                 25900    1274  903.00 USD           61",
      "linkedin_ads   Demo Nonprofit (synthetic)        Demo Lead Gen - Newsletter Signups (synthetic)              11200     203  336.00 USD           21",
      "linkedin_ads   Demo Nonprofit (synthetic)        Demo Sponsored Content - Volunteer Drive (synthetic)         8400     168  266.00 USD           14",
      "linkedin_ads   Total                             2 campaigns                                                 19600     371  602.00 USD           35",
      "meta_ads       Demo Outfitters Meta (synthetic)  Demo Prospecting - Spring Catalog                           17780     385  276.50 USD           17",
      "meta_ads       Demo Outfitters Meta (synthetic)  Demo Retargeting - Cart Visitors                            21980     469  346.50 USD           24",
      "meta_ads       Total                             2 campaigns                                                 39760     854  623.00 USD           41",
      "microsoft_ads  Demo Advertiser (synthetic)       Demo Brand campaign (synthetic)                              3500      72  119.00 USD           11",
      "microsoft_ads  Demo Advertiser (synthetic)       Demo Search campaign (synthetic)                             7700     156  245.00 USD           18",
      "microsoft_ads  Total                             2 campaigns                                                 11200     228  364.00 USD           29",
      "tiktok_ads     Demo Nonprofit (synthetic)        Demo In-Feed - Volunteer Drive (synthetic)                   8318     214  221.53 USD            9",
      "tiktok_ads     Demo Nonprofit (synthetic)        Demo Spark Ads - Year-End Appeal (synthetic)                 9597     184  258.55 USD           13",
      "tiktok_ads     Total                             2 campaigns                                                 17915     398  480.08 USD           22",
      "",
      "PLATFORM       COMMITTED THROUGH",
      "google_ads     2026-11-07",
      "linkedin_ads   2026-11-07",
      "meta_ads       2026-11-07",
      "microsoft_ads  2026-11-07",
      "tiktok_ads     2026-11-07",
    ]);
  });
});
