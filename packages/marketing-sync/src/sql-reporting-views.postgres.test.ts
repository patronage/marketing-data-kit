/**
 * The Reporting Contract views, executed on a real Postgres.
 *
 * `sql-reporting-views.test.ts` reads the emitted DDL. These tests apply it
 * unmodified and read the views back over seeded Direct Load rows and
 * committed-run evidence, for both renderings: the one-off deployment, which
 * joins its own ledger, and a shared-runtime tenant, which reads its
 * committed generations through its reporting schema's lookup function.
 *
 * Each case seeds its own key (campaign, or Search Console query), so cases
 * share one database without reading each other's rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdsSyncConnectionProfileKey } from "./sql.js";
import { startReportingDatabase } from "./test-support/reporting-database.js";
import type {
  GenerationEvidence,
  ReportingDatabase,
  ReportingDatabaseTarget,
} from "./test-support/reporting-database.js";

const CLIENT_KEY = "tenant-alpha";
const SIBLING_KEY = "tenant-beta";
const DAY = "2026-11-01";

/** A committed extract, and a later one that must win. */
const EARLIER = "2026-11-02T10:00:00.000Z";
const LATER = "2026-11-02T12:00:00.000Z";
/** Later than every committed extract, so a leaked row would win dedupe. */
const LATEST = "2026-11-02T14:00:00.000Z";

const TARGETS: readonly (readonly [string, ReportingDatabaseTarget])[] = [
  ["single deployment", { kind: "single-deployment" }],
  [
    "shared-runtime tenant",
    {
      clientKey: CLIENT_KEY,
      kind: "tenant",
      profiles: [
        "google_ads_default",
        "google_search_console_default",
        "meta_ads_performance",
      ],
    },
  ],
];

interface Source {
  readonly profile: AdsSyncConnectionProfileKey;
  readonly stream: string;
  /** One record for the seeded key, carrying a spend that marks the row. */
  readonly values: (key: string, spend: number) => Record<string, unknown>;
}

const CAMPAIGN_SOURCES = {
  google_ads: {
    profile: "google_ads_default",
    stream: "campaign_daily_performance",
    values: (campaignId, spend) => ({
      campaign_id: Number(campaignId),
      campaign_name: "Example campaign",
      campaign_status: "ENABLED",
      customer_currency_code: "USD",
      customer_descriptive_name: "Example account",
      customer_id: 1_000_000_001,
      metrics_clicks: 12,
      metrics_conversions: 1.5,
      metrics_conversions_value: 30,
      metrics_cost_micros: spend * 1_000_000,
      metrics_impressions: 340,
      segments_date: DAY,
    }),
  },
  meta_ads: {
    profile: "meta_ads_performance",
    stream: "customcampaign_daily_performance",
    values: (campaignId, spend) => ({
      account_currency: "USD",
      account_id: "act_0000000001",
      account_name: "Example account",
      actions: [
        { action_type: "lead", value: "2" },
        { action_type: "link_click", value: "9" },
      ],
      campaign_id: campaignId,
      campaign_name: "Example campaign",
      clicks: "12",
      date_start: DAY,
      impressions: "340",
      spend: String(spend),
    }),
  },
} as const satisfies Record<string, Source>;

const SEARCH_CONSOLE: Source = {
  profile: "google_search_console_default",
  stream: "search_analytics_query_page",
  values: (query, clicks) => ({
    clicks,
    ctr: 0.05,
    date: DAY,
    impressions: 200,
    page: "https://www.example.com/",
    position: 3.2,
    query,
    search_type: "web",
    site_url: "sc-domain:example.com",
  }),
};

/** Ways a generation fails to be committed, with the evidence each leaves. */
type Uncommitted = Omit<
  GenerationEvidence,
  "generationId" | "profile" | "stream"
> | null;

const UNCOMMITTED_FORMS: readonly (readonly [string, Uncommitted, boolean])[] =
  [
    ["has no ledger row", null, false],
    ["belongs to a run that did not succeed", { runStatus: "failed" }, false],
    [
      "belongs to a stream run that did not succeed",
      { streamRunStatus: "failed" },
      false,
    ],
    // Only a tenant reads the shared ledger, where another tenant's rows sit.
    ["is committed only for another tenant", { clientKey: SIBLING_KEY }, true],
  ];

describe.each(TARGETS)(
  "Reporting Contract views on Postgres: %s",
  (_, target) => {
    let database: ReportingDatabase;
    let nextGeneration = 0;
    let nextKey = 0;

    beforeAll(async () => {
      database = await startReportingDatabase(target);
    });

    afterAll(async () => {
      await database.close();
    });

    const uniqueKey = () => {
      nextKey += 1;
      return String(9000 + nextKey);
    };

    /** Write one row in a fresh generation and record the evidence asked for. */
    const seed = async (
      source: Source,
      key: string,
      row: { extractedAt: string; rawId: string; spend: number },
      evidence: Uncommitted = {}
    ) => {
      nextGeneration += 1;
      const generationId = nextGeneration;
      await database.insertRows(source.profile, source.stream, [
        {
          extractedAt: row.extractedAt,
          generationId,
          rawId: row.rawId,
          values: source.values(key, row.spend),
        },
      ]);
      if (evidence !== null) {
        await database.recordGeneration({
          ...evidence,
          generationId,
          profile: source.profile,
          stream: source.stream,
        });
      }
    };

    const campaignRows = async (platform: string, campaignId: string) => {
      const { rows } = await database.query(
        `SELECT raw_record_id, spend::text AS spend, conversions::text AS conversions
FROM ${database.reportingSchema}.ads_campaign_daily
WHERE platform = $1 AND campaign_id = $2`,
        [platform, campaignId]
      );
      return rows;
    };

    const searchConsoleRows = async (query: string) => {
      const { rows } = await database.query(
        `SELECT raw_record_id, clicks::text AS clicks
FROM ${database.reportingSchema}.gsc_query_page_daily
WHERE query = $1`,
        [query]
      );
      return rows;
    };

    const uncommittedForms = UNCOMMITTED_FORMS.filter(
      (form) => !form[2] || target.kind === "tenant"
    ).map(([form, evidence]) => [form, evidence] as const);

    describe.each(Object.entries(CAMPAIGN_SOURCES))(
      "ads_campaign_daily from %s",
      (platform, source) => {
        it("keeps the latest committed extract of a campaign day", async () => {
          const campaignId = uniqueKey();
          // The later extract is written first and has the lower raw id, so it
          // wins only by extraction time, not by write order or raw id.
          await seed(source, campaignId, {
            extractedAt: LATER,
            rawId: "raw-a",
            spend: 20,
          });
          await seed(source, campaignId, {
            extractedAt: EARLIER,
            rawId: "raw-b",
            spend: 10,
          });

          const rows = await campaignRows(platform, campaignId);

          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({ raw_record_id: "raw-a" });
          expect(Number(rows[0]?.spend)).toBe(20);
        });

        it.each(uncommittedForms)(
          "excludes a later extract whose generation %s",
          async (_form, evidence) => {
            const campaignId = uniqueKey();
            await seed(source, campaignId, {
              extractedAt: EARLIER,
              rawId: "raw-committed",
              spend: 10,
            });
            await seed(
              source,
              campaignId,
              { extractedAt: LATEST, rawId: "raw-uncommitted", spend: 99 },
              evidence
            );

            const rows = await campaignRows(platform, campaignId);

            expect(rows).toStrictEqual([
              expect.objectContaining({ raw_record_id: "raw-committed" }),
            ]);
            expect(Number(rows[0]?.spend)).toBe(10);
          }
        );
      }
    );

    it("counts Meta conversions from the configured lead and purchase actions", async () => {
      const campaignId = uniqueKey();
      await seed(CAMPAIGN_SOURCES.meta_ads, campaignId, {
        extractedAt: EARLIER,
        rawId: "raw-meta",
        spend: 10,
      });

      const rows = await campaignRows("meta_ads", campaignId);

      // `lead` counts; `link_click` is not a conversion action.
      expect(Number(rows[0]?.conversions)).toBe(2);
    });

    describe("gsc_query_page_daily", () => {
      it("keeps the latest committed extract of a query, page and day", async () => {
        const query = `example query ${uniqueKey()}`;
        await seed(SEARCH_CONSOLE, query, {
          extractedAt: LATER,
          rawId: "raw-a",
          spend: 20,
        });
        await seed(SEARCH_CONSOLE, query, {
          extractedAt: EARLIER,
          rawId: "raw-b",
          spend: 10,
        });

        const rows = await searchConsoleRows(query);

        expect(rows).toStrictEqual([{ clicks: "20", raw_record_id: "raw-a" }]);
      });

      it.each(uncommittedForms)(
        "excludes a later extract whose generation %s",
        async (_form, evidence) => {
          const query = `example query ${uniqueKey()}`;
          await seed(SEARCH_CONSOLE, query, {
            extractedAt: EARLIER,
            rawId: "raw-committed",
            spend: 10,
          });
          await seed(
            SEARCH_CONSOLE,
            query,
            { extractedAt: LATEST, rawId: "raw-uncommitted", spend: 99 },
            evidence
          );

          const rows = await searchConsoleRows(query);

          expect(rows).toStrictEqual([
            { clicks: "10", raw_record_id: "raw-committed" },
          ]);
        }
      );
    });
  }
);

describe("a campaign branch whose Direct Load table is absent", () => {
  it("still builds ads_campaign_daily from the branches that are present", async () => {
    // Google Ads is enrolled but has not synced, so its table does not exist.
    const database = await startReportingDatabase({
      absentRelations: ["campaign_daily_performance"],
      kind: "single-deployment",
    });
    try {
      await database.insertRows(
        CAMPAIGN_SOURCES.meta_ads.profile,
        CAMPAIGN_SOURCES.meta_ads.stream,
        [
          {
            extractedAt: EARLIER,
            generationId: 1,
            rawId: "raw-meta",
            values: CAMPAIGN_SOURCES.meta_ads.values("4242", 10),
          },
        ]
      );
      await database.recordGeneration({
        generationId: 1,
        profile: CAMPAIGN_SOURCES.meta_ads.profile,
        stream: CAMPAIGN_SOURCES.meta_ads.stream,
      });

      const { rows } = await database.query(
        `SELECT platform, campaign_id FROM ${database.reportingSchema}.ads_campaign_daily`
      );

      expect(rows).toStrictEqual([
        { campaign_id: "4242", platform: "meta_ads" },
      ]);
    } finally {
      await database.close();
    }
  });
});
