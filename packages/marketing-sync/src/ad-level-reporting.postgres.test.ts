/**
 * Ad-level reporting across platforms, executed on a real Postgres (#2896).
 *
 * `ads_group_daily`, `ads_ad_daily` and `ads_ad_context` are shared views:
 * Google Ads, LinkedIn Ads and Meta Ads each union a branch into them. These
 * tests apply the package's Reporting Contract unmodified, seed Direct Load
 * rows under Direct Load's lower-cased column names, and read the views back
 * for both renderings.
 *
 * Each case seeds its own ids, so cases share one database without reading
 * each other's rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdsSyncConnectionProfileKey } from "./sql.js";
import { startReportingDatabase } from "./test-support/reporting-database.js";
import type {
  ReportingDatabase,
  ReportingDatabaseTarget,
} from "./test-support/reporting-database.js";

const DAY = "2026-11-01";
const EARLIER = "2026-11-02T10:00:00.000Z";
const LATER = "2026-11-02T12:00:00.000Z";
const LATEST = "2026-11-02T14:00:00.000Z";

const TARGETS: readonly (readonly [string, ReportingDatabaseTarget])[] = [
  ["single deployment", { kind: "single-deployment" }],
  [
    "shared-runtime tenant",
    {
      clientKey: "tenant-alpha",
      kind: "tenant",
      profiles: [
        "google_ads_default",
        "linkedin_ads_default",
        "meta_ads_metadata",
        "meta_ads_performance",
      ],
    },
  ],
];

/** The views each shared or Google-owned grain lands in, with its key. */
const VIEW_KEYS = {
  ads_ad_context: "platform, account_id, group_id, ad_id",
  ads_ad_daily: "platform, account_id, date_day, group_id, ad_id",
  ads_group_daily: "platform, account_id, date_day, group_id",
  google_ads_keyword_daily: "account_id, date_day, group_id, keyword_id",
  google_ads_search_term_daily:
    "account_id, date_day, group_id, search_term, keyword_text, keyword_match_type",
} as const;

/** One Google Ads performance row for an ad group, ad, keyword or term. */
const googleDaily = (
  values: Record<string, unknown>,
  costMicros: number
): Record<string, unknown> => ({
  campaign_id: 7_000_000_001,
  campaign_name: "Move off WordPress (synthetic)",
  customer_currency_code: "USD",
  customer_descriptive_name: "Example account",
  customer_id: 1_000_000_001,
  metrics_clicks: 12,
  metrics_conversions: 1,
  metrics_conversions_value: 0,
  metrics_cost_micros: costMicros,
  metrics_impressions: 300,
  segments_date: DAY,
  ...values,
});

/** One LinkedIn creative analytics row, under Direct Load's column names. */
const linkedinCreativeAnalytics = (creativeId: string, spend: number) => ({
  clicks: 9,
  costinlocalcurrency: spend,
  end_date: DAY,
  externalwebsiteconversions: 1,
  impressions: 800,
  oneclickleads: 2,
  pivot: "CREATIVE",
  sponsoredcreative: creativeId,
  start_date: DAY,
  string_of_pivot_values: `urn:li:sponsoredCreative:${creativeId}`,
});

/** One LinkedIn creative, as the `creatives` stream lands it. */
const linkedinCreative = (
  creativeId: string,
  name: string,
  content: Record<string, unknown>
) => ({
  account: "urn:li:sponsoredAccount:5000000001",
  campaign: "urn:li:sponsoredCampaign:6000000001",
  content,
  id: `urn:li:sponsoredCreative:${creativeId}`,
  intendedstatus: "ACTIVE",
  name,
});

describe.each(TARGETS)("ad-level reporting on Postgres: %s", (_, target) => {
  let database: ReportingDatabase;
  let nextGeneration = 0;
  let nextId = 0;

  beforeAll(async () => {
    database = await startReportingDatabase(target);
  });

  afterAll(async () => {
    await database.close();
  });

  const uniqueId = () => {
    nextId += 1;
    return String(8_000_000_000 + nextId);
  };

  /** Write rows in one fresh generation, committed unless told otherwise. */
  const seed = async (
    profile: AdsSyncConnectionProfileKey,
    stream: string,
    rows: readonly {
      extractedAt: string;
      rawId: string;
      values: Record<string, unknown>;
    }[],
    committed = true
  ) => {
    nextGeneration += 1;
    const generationId = nextGeneration;
    await database.insertRows(
      profile,
      stream,
      rows.map((row) => ({ ...row, generationId }))
    );
    if (committed) {
      await database.recordGeneration({ generationId, profile, stream });
    }
  };

  const select = async (sql: string, parameters: readonly unknown[] = []) => {
    const result = await database.query(sql, parameters);
    return result.rows;
  };

  const view = (name: string) => `${database.reportingSchema}.${name}`;

  describe("ads_group_daily", () => {
    it("keeps one row per Google ad group and day, the newest committed extract", async () => {
      const groupId = uniqueId();
      const row = (costMicros: number) =>
        googleDaily(
          {
            ad_group_id: Number(groupId),
            ad_group_name: "Message: em dash",
            ad_group_status: "ENABLED",
          },
          costMicros
        );
      await seed("google_ads_default", "ad_group_daily_performance", [
        { extractedAt: EARLIER, rawId: "g-1", values: row(5_000_000) },
      ]);
      await seed("google_ads_default", "ad_group_daily_performance", [
        { extractedAt: LATER, rawId: "g-2", values: row(7_500_000) },
      ]);
      await seed(
        "google_ads_default",
        "ad_group_daily_performance",
        [{ extractedAt: LATEST, rawId: "g-3", values: row(99_000_000) }],
        false
      );

      const rows = await select(
        `SELECT platform, group_name, group_status, spend::text AS spend,
                reach, actions, raw_record_id
         FROM ${view("ads_group_daily")} WHERE group_id = $1`,
        [groupId]
      );

      expect(rows).toStrictEqual([
        {
          actions: null,
          group_name: "Message: em dash",
          group_status: "ENABLED",
          platform: "google_ads",
          raw_record_id: "g-2",
          reach: null,
          spend: "7.5000000000000000",
        },
      ]);
    });

    it("unions Meta's ad sets with Google's ad groups", async () => {
      const adSetId = uniqueId();
      await seed("meta_ads_performance", "customadset_daily_performance", [
        {
          extractedAt: EARLIER,
          rawId: "m-group",
          values: {
            account_id: "act_1",
            adset_id: adSetId,
            adset_name: "Message: em dash",
            campaign_id: "c-1",
            date_start: DAY,
            impressions: "1000",
            spend: "4.20",
          },
        },
      ]);

      const rows = await select(
        `SELECT platform, group_name FROM ${view("ads_group_daily")} WHERE group_id = $1`,
        [adSetId]
      );

      expect(rows).toStrictEqual([
        { group_name: "Message: em dash", platform: "meta_ads" },
      ]);
    });
  });

  describe("ads_ad_daily", () => {
    it("keeps one row per Google ad and day within its ad group", async () => {
      const adId = uniqueId();
      const row = (groupId: number, costMicros: number) =>
        googleDaily(
          {
            ad_group_ad_ad_id: Number(adId),
            ad_group_ad_ad_name: "",
            ad_group_ad_status: "ENABLED",
            ad_group_id: groupId,
            ad_group_name: `Group ${groupId}`,
          },
          costMicros
        );
      await seed("google_ads_default", "ad_daily_performance", [
        { extractedAt: EARLIER, rawId: "a-1", values: row(11, 1_000_000) },
        { extractedAt: EARLIER, rawId: "a-2", values: row(12, 2_000_000) },
      ]);
      await seed("google_ads_default", "ad_daily_performance", [
        { extractedAt: LATER, rawId: "a-3", values: row(11, 3_000_000) },
      ]);

      const rows = await select(
        `SELECT group_id, ad_name, ad_status, spend::text AS spend, raw_record_id
         FROM ${view("ads_ad_daily")} WHERE ad_id = $1 ORDER BY group_id`,
        [adId]
      );

      expect(rows).toStrictEqual([
        {
          ad_name: null,
          ad_status: "ENABLED",
          group_id: "11",
          raw_record_id: "a-3",
          spend: "3.0000000000000000",
        },
        {
          ad_name: null,
          ad_status: "ENABLED",
          group_id: "12",
          raw_record_id: "a-2",
          spend: "2.0000000000000000",
        },
      ]);
    });

    it("names each LinkedIn creative's day from its newest committed creative row", async () => {
      const creativeId = uniqueId();
      await seed("linkedin_ads_default", "creatives", [
        {
          extractedAt: EARLIER,
          rawId: "li-c-1",
          values: linkedinCreative(creativeId, "Old name", {}),
        },
      ]);
      await seed("linkedin_ads_default", "creatives", [
        {
          extractedAt: LATER,
          rawId: "li-c-2",
          values: linkedinCreative(creativeId, "Message: em dash", {}),
        },
      ]);
      await seed("linkedin_ads_default", "ad_creative_analytics", [
        {
          extractedAt: EARLIER,
          rawId: "li-a-1",
          values: linkedinCreativeAnalytics(creativeId, 3),
        },
      ]);
      await seed("linkedin_ads_default", "ad_creative_analytics", [
        {
          extractedAt: LATER,
          rawId: "li-a-2",
          values: linkedinCreativeAnalytics(creativeId, 4),
        },
      ]);

      const rows = await select(
        `SELECT platform, account_id, campaign_id, group_id, ad_name, ad_status,
                spend::text AS spend, conversions::text AS conversions, raw_record_id
         FROM ${view("ads_ad_daily")} WHERE ad_id = $1`,
        [creativeId]
      );

      expect(rows).toStrictEqual([
        {
          account_id: "5000000001",
          ad_name: "Message: em dash",
          ad_status: "ACTIVE",
          campaign_id: "6000000001",
          conversions: "3",
          group_id: null,
          platform: "linkedin_ads",
          raw_record_id: "li-a-2",
          spend: "4",
        },
      ]);
    });

    it("still reports a LinkedIn creative's day before its creative row lands", async () => {
      const creativeId = uniqueId();
      await seed("linkedin_ads_default", "ad_creative_analytics", [
        {
          extractedAt: EARLIER,
          rawId: "li-bare",
          values: linkedinCreativeAnalytics(creativeId, 2),
        },
      ]);

      const rows = await select(
        `SELECT ad_name, spend::text AS spend FROM ${view("ads_ad_daily")} WHERE ad_id = $1`,
        [creativeId]
      );

      expect(rows).toStrictEqual([{ ad_name: null, spend: "2" }]);
    });
  });

  describe("ads_ad_context", () => {
    it("reads a Google responsive search ad's copy and link", async () => {
      const adId = uniqueId();
      const headlines = [
        JSON.stringify({ pinned_field: "HEADLINE_1", text: "Leave WordPress" }),
        JSON.stringify({ text: "Move in a week" }),
      ];
      const record = (name: string) => ({
        ad_group_ad_ad_final_urls: ["https://www.example.com/move?v=emdash"],
        ad_group_ad_ad_id: Number(adId),
        ad_group_ad_ad_name: name,
        ad_group_ad_ad_responsive_search_ad_descriptions: [
          JSON.stringify({ text: "We migrate your site." }),
        ],
        ad_group_ad_ad_responsive_search_ad_headlines: headlines,
        ad_group_ad_ad_type: "RESPONSIVE_SEARCH_AD",
        ad_group_ad_status: "ENABLED",
        ad_group_id: 21,
        campaign_id: 7_000_000_001,
        customer_id: 1_000_000_001,
      });
      await seed("google_ads_default", "ads", [
        { extractedAt: EARLIER, rawId: "ctx-1", values: record("") },
      ]);
      await seed("google_ads_default", "ads", [
        { extractedAt: LATER, rawId: "ctx-2", values: record("") },
      ]);

      const rows = await select(
        `SELECT platform, ad_type, headline, body, destination_url, thumbnail_url,
                headlines, descriptions, raw_record_id
         FROM ${view("ads_ad_context")} WHERE ad_id = $1`,
        [adId]
      );

      expect(rows).toStrictEqual([
        {
          ad_type: "RESPONSIVE_SEARCH_AD",
          body: "We migrate your site.",
          descriptions: ["We migrate your site."],
          destination_url: "https://www.example.com/move?v=emdash",
          headline: "Leave WordPress",
          headlines: ["Leave WordPress", "Move in a week"],
          platform: "google_ads",
          raw_record_id: "ctx-2",
          thumbnail_url: null,
        },
      ]);
    });

    it("reads a LinkedIn text ad inline and leaves sponsored content's post copy null", async () => {
      const textAdId = uniqueId();
      const sponsoredId = uniqueId();
      await seed("linkedin_ads_default", "creatives", [
        {
          extractedAt: EARLIER,
          rawId: "li-text",
          values: linkedinCreative(textAdId, "Text ad", {
            textAd: {
              description: "Get off WordPress",
              headline: "Move this week",
              landingPage: "https://www.example.com/move",
            },
          }),
        },
        {
          extractedAt: EARLIER,
          rawId: "li-sponsored",
          values: linkedinCreative(sponsoredId, "Message: em dash", {
            reference: "urn:li:share:1",
          }),
        },
      ]);

      const rows = await select(
        `SELECT ad_id, ad_name, ad_type, headline, body, destination_url
         FROM ${view("ads_ad_context")}
         WHERE platform = 'linkedin_ads' AND ad_id = ANY($1)
         ORDER BY ad_id`,
        [[textAdId, sponsoredId]]
      );

      expect(rows).toStrictEqual([
        {
          ad_id: textAdId,
          ad_name: "Text ad",
          ad_type: "TEXT_AD",
          body: "Get off WordPress",
          destination_url: "https://www.example.com/move",
          headline: "Move this week",
        },
        {
          ad_id: sponsoredId,
          ad_name: "Message: em dash",
          ad_type: "SPONSORED_CONTENT",
          body: null,
          destination_url: null,
          headline: null,
        },
      ]);
    });

    it("reads a Meta ad's name with its creative's copy, link and thumbnail", async () => {
      const adId = uniqueId();
      const creativeId = uniqueId();
      await seed("meta_ads_metadata", "ads", [
        {
          extractedAt: EARLIER,
          rawId: "m-ad",
          values: {
            account_id: "act_1",
            adset_id: "s-1",
            campaign_id: "c-1",
            creative: { id: creativeId },
            id: adId,
            name: "Message: em dash",
            status: "ACTIVE",
          },
        },
      ]);
      await seed("meta_ads_metadata", "ad_creatives", [
        {
          extractedAt: EARLIER,
          rawId: "m-creative",
          values: {
            body: "Get off WordPress",
            id: creativeId,
            link_url: "https://www.example.com/move",
            object_type: "SHARE",
            thumbnail_url: "https://cdn.example.com/thumb.jpg",
            title: "Move this week",
          },
        },
      ]);

      const rows = await select(
        `SELECT platform, group_id, ad_name, ad_type, headline, body,
                destination_url, thumbnail_url
         FROM ${view("ads_ad_context")} WHERE ad_id = $1`,
        [adId]
      );

      expect(rows).toStrictEqual([
        {
          ad_name: "Message: em dash",
          ad_type: "SHARE",
          body: "Get off WordPress",
          destination_url: "https://www.example.com/move",
          group_id: "s-1",
          headline: "Move this week",
          platform: "meta_ads",
          thumbnail_url: "https://cdn.example.com/thumb.jpg",
        },
      ]);
    });
  });

  describe("Google keyword and search term views", () => {
    it("keeps one row per keyword and day with its serving status", async () => {
      const keywordId = uniqueId();
      const row = (costMicros: number) =>
        googleDaily(
          {
            ad_group_criterion_approval_status: "APPROVED",
            ad_group_criterion_criterion_id: Number(keywordId),
            ad_group_criterion_keyword_match_type: "PHRASE",
            ad_group_criterion_keyword_text: "leave wordpress",
            ad_group_criterion_status: "ENABLED",
            ad_group_criterion_system_serving_status: "RARELY_SERVED",
            ad_group_id: 31,
            ad_group_name: "Message: em dash",
          },
          costMicros
        );
      await seed("google_ads_default", "keyword_daily_performance", [
        { extractedAt: EARLIER, rawId: "k-1", values: row(1_000_000) },
      ]);
      await seed("google_ads_default", "keyword_daily_performance", [
        { extractedAt: LATER, rawId: "k-2", values: row(2_000_000) },
      ]);

      const rows = await select(
        `SELECT keyword_text, match_type, system_serving_status,
                spend::text AS spend, raw_record_id
         FROM ${view("google_ads_keyword_daily")} WHERE keyword_id = $1`,
        [keywordId]
      );

      expect(rows).toStrictEqual([
        {
          keyword_text: "leave wordpress",
          match_type: "PHRASE",
          raw_record_id: "k-2",
          spend: "2.0000000000000000",
          system_serving_status: "RARELY_SERVED",
        },
      ]);
    });

    it("keeps one row per search term, matching keyword and day", async () => {
      const term = `move off wordpress ${uniqueId()}`;
      const row = (keyword: string, costMicros: number) =>
        googleDaily(
          {
            ad_group_id: 41,
            ad_group_name: "Message: em dash",
            search_term_view_search_term: term,
            search_term_view_status: "NONE",
            segments_keyword_info_match_type: "BROAD",
            segments_keyword_info_text: keyword,
          },
          costMicros
        );
      await seed("google_ads_default", "search_term_daily_performance", [
        { extractedAt: EARLIER, rawId: "t-1", values: row("wordpress", 1) },
        { extractedAt: EARLIER, rawId: "t-2", values: row("leave", 1) },
      ]);
      await seed("google_ads_default", "search_term_daily_performance", [
        { extractedAt: LATER, rawId: "t-3", values: row("wordpress", 1) },
      ]);

      const rows = await select(
        `SELECT keyword_text, raw_record_id
         FROM ${view("google_ads_search_term_daily")}
         WHERE search_term = $1 ORDER BY keyword_text`,
        [term]
      );

      expect(rows).toStrictEqual([
        { keyword_text: "leave", raw_record_id: "t-2" },
        { keyword_text: "wordpress", raw_record_id: "t-3" },
      ]);
    });
  });

  it("answers which message did best, by platform, from the reporting views alone", async () => {
    await seed("meta_ads_performance", "customad_daily_performance", [
      {
        extractedAt: EARLIER,
        rawId: "m-ad-day",
        values: {
          account_id: "act_1",
          ad_id: uniqueId(),
          ad_name: "Message: em dash",
          adset_id: "s-1",
          campaign_id: "c-1",
          date_start: DAY,
          impressions: "900",
          spend: "3.10",
        },
      },
    ]);
    const rows = await select(
      `SELECT platform, message, sum(spend)::text AS spend
       FROM (
         SELECT platform, group_name AS message, spend
         FROM ${view("ads_group_daily")} WHERE platform = 'google_ads'
         UNION ALL
         SELECT daily.platform, COALESCE(daily.ad_name, context.ad_name), daily.spend
         FROM ${view("ads_ad_daily")} AS daily
         LEFT JOIN ${view("ads_ad_context")} AS context
           USING (platform, account_id, ad_id)
         WHERE daily.platform <> 'google_ads'
       ) AS messages
       WHERE message = 'Message: em dash'
       GROUP BY platform, message
       ORDER BY platform`
    );

    expect(rows.map(({ platform }) => platform)).toStrictEqual([
      "google_ads",
      "linkedin_ads",
      "meta_ads",
    ]);
  });

  it.each(Object.entries(VIEW_KEYS))(
    "%s holds no duplicate key across every seeded generation",
    async (name, key) => {
      const [counts] = await select(
        `SELECT count(*)::int AS total,
                count(DISTINCT (${key}))::int AS distinct_keys
         FROM ${view(name)}`
      );

      expect(counts?.total).toBeGreaterThan(0);
      expect(counts?.distinct_keys).toBe(counts?.total);
    }
  );
});
