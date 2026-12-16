/**
 * Microsoft Ads' branch of `ads_campaign_daily`, executed on a real Postgres.
 *
 * The harness applies the package's Reporting Contract unmodified and creates
 * the Direct Load tables from the catalog, with Direct Load's lower-cased
 * column names. Each case seeds its own campaign ids, so cases share one
 * database without reading each other's rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startReportingDatabase } from "../../test-support/reporting-database.js";
import type {
  GenerationEvidence,
  ReportingDatabase,
  ReportingDatabaseTarget,
} from "../../test-support/reporting-database.js";
import { normalizeMicrosoftAdsCampaignDailyRecord } from "./normalizers.js";

const PROFILE = "microsoft_ads_default";
const STREAM = "campaign_daily_performance";
const CLIENT_KEY = "tenant-alpha";
const SIBLING_KEY = "tenant-beta";
const ACCOUNT_ID = "9000000001";
const DAY = "2026-11-01";
const NEXT_DAY = "2026-11-02";

/** A committed extract, and a later one that must win. */
const EARLIER = "2026-11-03T10:00:00.000Z";
const LATER = "2026-11-03T12:00:00.000Z";
/** Later than every committed extract, so a leaked row would win. */
const LATEST = "2026-11-03T14:00:00.000Z";

const TARGETS: readonly (readonly [string, ReportingDatabaseTarget])[] = [
  ["single deployment", { kind: "single-deployment" }],
  [
    "shared-runtime tenant",
    { clientKey: CLIENT_KEY, kind: "tenant", profiles: [PROFILE] },
  ],
];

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

/** One report row as the source sends it: every value is text. */
const report = (
  campaignId: string,
  overrides: Record<string, string> = {}
): Record<string, string> => ({
  AccountId: ACCOUNT_ID,
  AccountName: "Demo Advertiser (synthetic)",
  CampaignId: campaignId,
  CampaignName: "Demo campaign (synthetic)",
  CampaignStatus: "Active",
  Clicks: "20",
  Conversions: "2",
  CurrencyCode: "USD",
  Impressions: "1000",
  Revenue: "40.00",
  Spend: "10.00",
  TimePeriod: DAY,
  ...overrides,
});

/** A numeric view column as a number, so it compares with the normalizer. */
const asNumber = (value: unknown) => (value === null ? null : Number(value));

/** The same row under Direct Load's lower-cased column names. */
const directLoad = (values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(values).map(([column, value]) => [
      column.toLowerCase(),
      value,
    ])
  );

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

  /** A fresh campaign id for one case. */
  const campaignKey = () => {
    nextKey += 1;
    return String(9_000_200_000 + nextKey);
  };

  /** Write one row in a fresh generation and record the evidence asked for. */
  const seed = async (
    values: Record<string, string>,
    row: { extractedAt: string; rawId: string },
    evidence: Uncommitted = {}
  ) => {
    nextGeneration += 1;
    const generationId = nextGeneration;
    await database.insertRows(PROFILE, STREAM, [
      {
        extractedAt: row.extractedAt,
        generationId,
        rawId: row.rawId,
        values: directLoad(values),
      },
    ]);
    if (evidence !== null) {
      await database.recordGeneration({
        ...evidence,
        generationId,
        profile: PROFILE,
        stream: STREAM,
      });
    }
    return generationId;
  };

  const campaignRows = async (campaignId: string) => {
    const { rows } = await database.query(
      `SELECT raw_record_id, account_id, account_name, date_day::text AS date_day,
  campaign_id, campaign_name, campaign_status, impressions::text AS impressions,
  clicks::text AS clicks, spend::text AS spend, conversions::text AS conversions,
  conversions_value::text AS conversions_value, currency_code, source_table
FROM ${database.reportingSchema}.ads_campaign_daily
WHERE platform = 'microsoft_ads' AND campaign_id = $1
ORDER BY date_day`,
      [campaignId]
    );
    return rows;
  };

  const destinationSchema = () => database.destinationSchema(PROFILE);

  return { campaignKey, campaignRows, destinationSchema, seed };
};

describe.each(TARGETS)(
  "Microsoft Ads campaign rows on Postgres: %s",
  (_, target) => {
    const { campaignKey, campaignRows, destinationSchema, seed } =
      harness(target);
    const uncommittedForms = UNCOMMITTED_FORMS.filter(
      (form) => !form[2] || target.kind === "tenant"
    ).map(([form, evidence]) => [form, evidence] as const);

    it("maps every report column onto one row per campaign day", async () => {
      const campaignId = campaignKey();
      await seed(report(campaignId, { Spend: "45.50" }), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-day-1`,
      });
      await seed(report(campaignId, { TimePeriod: NEXT_DAY }), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-day-2`,
      });

      await expect(campaignRows(campaignId)).resolves.toStrictEqual([
        {
          account_id: ACCOUNT_ID,
          account_name: "Demo Advertiser (synthetic)",
          campaign_id: campaignId,
          campaign_name: "Demo campaign (synthetic)",
          campaign_status: "Active",
          clicks: "20",
          conversions: "2",
          conversions_value: "40.00",
          currency_code: "USD",
          date_day: DAY,
          impressions: "1000",
          raw_record_id: `${campaignId}-day-1`,
          source_table: `${destinationSchema()}.${STREAM}`,
          spend: "45.50",
        },
        expect.objectContaining({
          date_day: NEXT_DAY,
          raw_record_id: `${campaignId}-day-2`,
        }),
      ]);
    });

    it("keeps the latest committed extract of a campaign day", async () => {
      const campaignId = campaignKey();
      await seed(report(campaignId, { Spend: "10.00" }), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-earlier`,
      });
      await seed(report(campaignId, { Spend: "20.00" }), {
        extractedAt: LATER,
        rawId: `${campaignId}-later`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { raw_record_id: `${campaignId}-later`, spend: "20.00" },
      ]);
    });

    it.each(uncommittedForms)(
      "excludes a row whose generation %s",
      async (_form, evidence) => {
        const campaignId = campaignKey();
        await seed(report(campaignId, { Spend: "10.00" }), {
          extractedAt: EARLIER,
          rawId: `${campaignId}-committed`,
        });
        await seed(
          report(campaignId, { Spend: "99.00" }),
          { extractedAt: LATEST, rawId: `${campaignId}-uncommitted` },
          evidence
        );

        await expect(campaignRows(campaignId)).resolves.toMatchObject([
          { raw_record_id: `${campaignId}-committed`, spend: "10.00" },
        ]);
      }
    );

    it("reads thousands separators and -- as the report writes them", async () => {
      const campaignId = campaignKey();
      await seed(
        report(campaignId, {
          Conversions: "--",
          Impressions: "1,234,567",
          Spend: "2,345.67",
        }),
        { extractedAt: EARLIER, rawId: `${campaignId}-formatted` }
      );

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { conversions: null, impressions: "1234567", spend: "2345.67" },
      ]);
    });

    it("agrees with the normalizer on the same record", async () => {
      const campaignId = campaignKey();
      const values = report(campaignId, {
        Conversions: "--",
        Impressions: "1,025",
        Revenue: "42.50",
      });
      const generationId = await seed(values, {
        extractedAt: EARLIER,
        rawId: `${campaignId}-agree`,
      });
      const normalized = normalizeMicrosoftAdsCampaignDailyRecord({
        ...values,
        _airbyte_generation_id: generationId,
        _airbyte_raw_id: `${campaignId}-agree`,
      });

      const [viewRow] = await campaignRows(campaignId);
      expect({
        account_id: viewRow?.account_id,
        campaign_status: viewRow?.campaign_status,
        clicks: asNumber(viewRow?.clicks),
        conversions: asNumber(viewRow?.conversions),
        conversions_value: asNumber(viewRow?.conversions_value),
        date_day: viewRow?.date_day,
        impressions: asNumber(viewRow?.impressions),
        spend: asNumber(viewRow?.spend),
      }).toStrictEqual({
        account_id: normalized.account_id,
        campaign_status: normalized.campaign_status,
        clicks: normalized.clicks,
        conversions: normalized.conversions,
        conversions_value: normalized.conversions_value,
        date_day: normalized.date_day,
        impressions: normalized.impressions,
        spend: normalized.spend,
      });
    });
  }
);
