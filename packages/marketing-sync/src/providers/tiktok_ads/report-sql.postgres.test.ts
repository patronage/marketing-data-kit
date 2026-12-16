/**
 * TikTok Ads' branch of `ads_campaign_daily`, executed on a real Postgres.
 *
 * The harness applies the package's Reporting Contract unmodified and creates
 * the Direct Load tables from the catalog, with Direct Load's lower-cased
 * column names. Each case seeds its own campaign and account ids, so cases
 * share one database without reading each other's rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startReportingDatabase } from "../../test-support/reporting-database.js";
import type {
  GenerationEvidence,
  ReportingDatabase,
  ReportingDatabaseTarget,
} from "../../test-support/reporting-database.js";

const PROFILE = "tiktok_ads_default";
const CLIENT_KEY = "tenant-alpha";
const SIBLING_KEY = "tenant-beta";
const DAY = "2026-11-01";

/** A committed extract, and a later one that must win. */
const EARLIER = "2026-11-02T10:00:00.000Z";
const LATER = "2026-11-02T12:00:00.000Z";
/** Later than every committed extract, so a leaked row would win. */
const LATEST = "2026-11-02T14:00:00.000Z";

const TARGETS: readonly (readonly [string, ReportingDatabaseTarget])[] = [
  ["single deployment", { kind: "single-deployment" }],
  [
    "shared-runtime tenant",
    { clientKey: CLIENT_KEY, kind: "tenant", profiles: [PROFILE] },
  ],
];

type Stream = "advertisers" | "campaigns" | "campaigns_reports_daily";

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

/** One report row, as Direct Load writes it: metrics stay a JSON object. */
const report = (campaignId: string, spend: number) => ({
  campaign_id: campaignId,
  dimensions: { campaign_id: campaignId, stat_time_day: `${DAY} 00:00:00` },
  metrics: {
    campaign_name: null,
    clicks: "20",
    conversion: "5",
    impressions: "1000",
    spend: String(spend),
  },
  stat_time_day: `${DAY} 00:00:00`,
});

const campaign = (campaignId: string, accountId: string, name: string) => ({
  advertiser_id: accountId,
  campaign_id: campaignId,
  campaign_name: name,
  operation_status: "ENABLE",
});

const account = (accountId: string, name: string) => ({
  advertiser_id: accountId,
  currency: "USD",
  name,
});

const harness = (target: ReportingDatabaseTarget) => {
  let database: ReportingDatabase;
  let nextGeneration = 0;
  let nextKey = 0;

  beforeAll(async () => {
    database = await startReportingDatabase(target);
  });

  afterAll(async () => {
    await database.close();
  });

  /** A fresh campaign id and account id for one case. */
  const keys = () => {
    nextKey += 1;
    return {
      accountId: String(7_000_000_000_000_000_000n + BigInt(nextKey)),
      campaignId: String(7_000_000_000_000_100_000n + BigInt(nextKey)),
    };
  };

  /** Write one row in a fresh generation and record the evidence asked for. */
  const seed = async (
    stream: Stream,
    values: Record<string, unknown>,
    row: { extractedAt: string; rawId: string },
    evidence: Uncommitted = {}
  ) => {
    nextGeneration += 1;
    const generationId = nextGeneration;
    await database.insertRows(PROFILE, stream, [
      { extractedAt: row.extractedAt, generationId, rawId: row.rawId, values },
    ]);
    if (evidence !== null) {
      await database.recordGeneration({
        ...evidence,
        generationId,
        profile: PROFILE,
        stream,
      });
    }
  };

  const campaignRows = async (campaignId: string) => {
    const { rows } = await database.query(
      `SELECT raw_record_id, account_id, account_name, campaign_name,
  campaign_status, currency_code, spend::text AS spend,
  conversions::text AS conversions, source_table
FROM ${database.reportingSchema}.ads_campaign_daily
WHERE platform = 'tiktok_ads' AND campaign_id = $1`,
      [campaignId]
    );
    return rows;
  };

  const destinationSchema = () => database.destinationSchema(PROFILE);

  return { campaignRows, destinationSchema, keys, seed };
};

describe.each(TARGETS)(
  "TikTok Ads campaign rows on Postgres: %s",
  (_, target) => {
    const { campaignRows, destinationSchema, keys, seed } = harness(target);
    const uncommittedForms = UNCOMMITTED_FORMS.filter(
      (form) => !form[2] || target.kind === "tenant"
    ).map(([form, evidence]) => [form, evidence] as const);

    it("keeps the latest committed extract of a campaign day", async () => {
      const { campaignId } = keys();
      await seed("campaigns_reports_daily", report(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-earlier`,
      });
      await seed("campaigns_reports_daily", report(campaignId, 20), {
        extractedAt: LATER,
        rawId: `${campaignId}-later`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { raw_record_id: `${campaignId}-later`, spend: "20" },
      ]);
    });

    it.each(uncommittedForms)(
      "excludes a report row whose generation %s",
      async (_form, evidence) => {
        const { campaignId } = keys();
        await seed("campaigns_reports_daily", report(campaignId, 10), {
          extractedAt: EARLIER,
          rawId: `${campaignId}-committed`,
        });
        await seed(
          "campaigns_reports_daily",
          report(campaignId, 99),
          { extractedAt: LATEST, rawId: `${campaignId}-uncommitted` },
          evidence
        );

        await expect(campaignRows(campaignId)).resolves.toMatchObject([
          { raw_record_id: `${campaignId}-committed`, spend: "10" },
        ]);
      }
    );

    it("joins the campaign and its advertiser", async () => {
      const { accountId, campaignId } = keys();
      await seed("campaigns_reports_daily", report(campaignId, 45.5), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });
      await seed(
        "campaigns",
        campaign(campaignId, accountId, "Demo campaign (synthetic)"),
        { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
      );
      await seed(
        "advertisers",
        account(accountId, "Demo account (synthetic)"),
        {
          extractedAt: EARLIER,
          rawId: `${accountId}-account`,
        }
      );

      await expect(campaignRows(campaignId)).resolves.toStrictEqual([
        {
          account_id: accountId,
          account_name: "Demo account (synthetic)",
          campaign_name: "Demo campaign (synthetic)",
          campaign_status: "ENABLE",
          conversions: "5",
          currency_code: "USD",
          raw_record_id: `${campaignId}-analytics`,
          source_table: `${destinationSchema()}.campaigns_reports_daily`,
          spend: "45.5",
        },
      ]);
    });

    it("reads metric text that is not a number as null", async () => {
      const { campaignId } = keys();
      const row = report(campaignId, 12);
      await seed(
        "campaigns_reports_daily",
        { ...row, metrics: { ...row.metrics, conversion: "n/a" } },
        { extractedAt: EARLIER, rawId: `${campaignId}-analytics` }
      );

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { conversions: null, spend: "12" },
      ]);
    });

    it("prefers the report's campaign name and nulls TikTok's placeholder", async () => {
      const { accountId, campaignId } = keys();
      const row = report(campaignId, 12);
      await seed(
        "campaigns_reports_daily",
        {
          ...row,
          metrics: {
            ...row.metrics,
            campaign_name: "Report name (synthetic)",
            conversion: "-",
          },
        },
        { extractedAt: EARLIER, rawId: `${campaignId}-analytics` }
      );
      await seed(
        "campaigns",
        campaign(campaignId, accountId, "Metadata name (synthetic)"),
        { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
      );

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        {
          campaign_name: "Report name (synthetic)",
          conversions: null,
          spend: "12",
        },
      ]);
    });

    it("names an advertiser by its latest committed row", async () => {
      const { accountId, campaignId } = keys();
      await seed("campaigns_reports_daily", report(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "Old campaign"), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-campaign-old`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "New campaign"), {
        extractedAt: LATER,
        rawId: `${campaignId}-campaign-new`,
      });
      await seed("advertisers", account(accountId, "Old account"), {
        extractedAt: EARLIER,
        rawId: `${accountId}-account-old`,
      });
      await seed("advertisers", account(accountId, "New account"), {
        extractedAt: LATER,
        rawId: `${accountId}-account-new`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { account_name: "New account", campaign_name: "New campaign" },
      ]);
    });

    it.each(uncommittedForms)(
      "ignores a campaign or advertiser row whose generation %s",
      async (_form, evidence) => {
        const { accountId, campaignId } = keys();
        await seed("campaigns_reports_daily", report(campaignId, 10), {
          extractedAt: EARLIER,
          rawId: `${campaignId}-analytics`,
        });
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Committed campaign"),
          { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
        );
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Leaked campaign"),
          { extractedAt: LATEST, rawId: `${campaignId}-campaign-leak` },
          evidence
        );
        await seed("advertisers", account(accountId, "Committed account"), {
          extractedAt: EARLIER,
          rawId: `${accountId}-account`,
        });
        await seed(
          "advertisers",
          account(accountId, "Leaked account"),
          { extractedAt: LATEST, rawId: `${accountId}-account-leak` },
          evidence
        );

        await expect(campaignRows(campaignId)).resolves.toMatchObject([
          {
            account_name: "Committed account",
            campaign_name: "Committed campaign",
          },
        ]);
      }
    );
  }
);

describe.each(TARGETS)(
  "TikTok Ads campaign rows before the metadata streams sync: %s",
  (_, target) => {
    const { campaignRows, keys, seed } = harness({
      ...target,
      absentRelations: ["campaigns", "advertisers"],
    });

    it("still builds the view and leaves the joined columns null", async () => {
      const { campaignId } = keys();
      await seed("campaigns_reports_daily", report(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        {
          account_id: null,
          account_name: null,
          campaign_name: null,
          campaign_status: null,
          currency_code: null,
          raw_record_id: `${campaignId}-analytics`,
          spend: "10",
        },
      ]);
    });
  }
);
