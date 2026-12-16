/**
 * Parity between the retired `google_ads_report_run` performance reports and
 * the Code Mode reads that replace them (#3123). The old path left no parity
 * test for these four, so this file pins what it sent and returned:
 *
 * - `OLD_REPORT_GAQL` is the GAQL the report sent at `f3b039f^`
 *   (`apps/loop-server/src/provider-tools/google-ads/reports.ts`), for its
 *   default `limit` of 100. Code Mode asks for one row more than `rowLimit` to
 *   set `truncated`, so `rowLimit: 99` must send the same request byte for
 *   byte.
 * - `OLD_REPORT_ROWS` is the report's row shape for `RAW_ROWS`: the package
 *   normalizer's full row, which the report returned unchanged.
 *
 * Intended differences: Code Mode first proves the connected customer (and a
 * filtered campaign) with one lookup, refuses rows naming another customer's
 * campaign, wraps rows as `{ rows, rowCount, limit, truncated }`, and bounds a
 * since/until span to 1096 days where the report took any span.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { googleCodeModeInventory } from "./code-mode.js";
import { createGoogleAdsClient } from "./index.js";

const CUSTOMER_ID = "7000000001";
const NOW = "2026-12-13T12:00:00.000Z";

const OLD_REPORT_GAQL = {
  // report: "campaign_performance", campaignId: "401", days: 90
  campaign:
    "\n    SELECT\n      campaign.id,\n      campaign.name,\n      campaign.status,\n      campaign.advertising_channel_type,\n      campaign.bidding_strategy_type,\n      campaign_budget.amount_micros,\n      metrics.impressions,\n      metrics.clicks,\n      metrics.ctr,\n      metrics.average_cpc,\n      metrics.cost_micros,\n      metrics.conversions,\n      metrics.conversions_value\n    FROM campaign\n    WHERE segments.date BETWEEN '2026-09-14' AND '2026-12-12'\n      AND campaign.status != 'REMOVED'\n      AND campaign.id = 401\n    ORDER BY metrics.impressions DESC\nLIMIT 100",
  // report: "ad_group_performance", since: "2026-01-01", until: "2026-11-30"
  adGroup:
    "SELECT campaign.id, campaign.name, campaign.status, ad_group.id, ad_group.name, ad_group.status, metrics.impressions, metrics.clicks, metrics.ctr, metrics.cost_micros, metrics.conversions FROM ad_group WHERE segments.date BETWEEN '2026-01-01' AND '2026-11-30' AND campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'  ORDER BY metrics.impressions DESC\nLIMIT 100",
  // report: "device_performance", days: 30, videoOnly: true
  device:
    "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, segments.device, metrics.impressions, metrics.clicks, metrics.ctr, metrics.cost_micros, metrics.conversions FROM campaign WHERE segments.date DURING LAST_30_DAYS AND campaign.status != 'REMOVED'  AND campaign.advertising_channel_type = 'VIDEO' ORDER BY metrics.impressions DESC\nLIMIT 100",
  // report: "keyword_performance", campaignId: "401", days: 7
  keyword:
    "\n    SELECT\n      campaign.id,\n      campaign.name,\n      ad_group.id,\n      ad_group.name,\n      ad_group_criterion.criterion_id,\n      ad_group_criterion.keyword.text,\n      ad_group_criterion.keyword.match_type,\n      ad_group_criterion.negative,\n      ad_group_criterion.status,\n      ad_group_criterion.quality_info.quality_score,\n      ad_group_criterion.quality_info.creative_quality_score,\n      ad_group_criterion.quality_info.search_predicted_ctr,\n      ad_group_criterion.quality_info.post_click_quality_score,\n      metrics.impressions,\n      metrics.clicks,\n      metrics.ctr,\n      metrics.average_cpc,\n      metrics.cost_micros,\n      metrics.conversions,\n      metrics.search_impression_share\n    FROM keyword_view\n    WHERE segments.date DURING LAST_7_DAYS\n      AND ad_group_criterion.status != 'REMOVED'\n      AND campaign.id = 401\n    ORDER BY metrics.impressions DESC\nLIMIT 100",
} as const;

const campaign = (id: string) => ({
  advertisingChannelType: "VIDEO",
  biddingStrategyType: "TARGET_CPA",
  id,
  name: `Synthetic campaign ${id}`,
  resourceName: `customers/${CUSTOMER_ID}/campaigns/${id}`,
  status: "ENABLED",
});

/** Two Google rows per report, in the REST API's camelCase. */
const RAW_ROWS = ["401", "401"].map((campaignId, index) => ({
  adGroup: {
    id: String(501 + index),
    name: `Synthetic ad group ${501 + index}`,
    resourceName: `customers/${CUSTOMER_ID}/adGroups/${501 + index}`,
    status: "ENABLED",
  },
  adGroupCriterion: {
    criterionId: String(601 + index),
    keyword: {
      matchType: index ? "EXACT" : "BROAD",
      text: `synthetic ${index}`,
    },
    negative: index === 1,
    qualityInfo: index
      ? {}
      : {
          creativeQualityScore: "ABOVE_AVERAGE",
          postClickQualityScore: "AVERAGE",
          qualityScore: 8,
          searchPredictedCtr: "AVERAGE",
        },
    status: "ENABLED",
  },
  campaign: campaign(campaignId),
  campaignBudget: { amountMicros: "12500000" },
  metrics: {
    averageCpc: "1250000",
    clicks: String(40 - index),
    conversions: 3 - index,
    conversionsValue: 90.5 - index,
    costMicros: String(50_000_000 - index),
    ctr: 0.04,
    impressions: String(1000 - index),
    searchImpressionShare: index ? undefined : 0.62,
  },
  segments: { device: index ? "DESKTOP" : "MOBILE" },
}));

/** The rows the report returned for RAW_ROWS. */
const OLD_REPORT_ROWS = {
  adGroup: [
    {
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 40,
      conversions: 3,
      cost: 50,
      ctr: 0.04,
      id: "501",
      impressions: 1000,
      name: "Synthetic ad group 501",
      status: "ENABLED",
    },
    {
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 39,
      conversions: 2,
      cost: 49.999999,
      ctr: 0.04,
      id: "502",
      impressions: 999,
      name: "Synthetic ad group 502",
      status: "ENABLED",
    },
  ],
  campaign: [
    {
      avgCpc: 1.25,
      biddingStrategyType: "TARGET_CPA",
      channelType: "VIDEO",
      clicks: 40,
      conversions: 3,
      conversionsValue: 90.5,
      cost: 50,
      ctr: 0.04,
      dailyBudget: 12.5,
      id: "401",
      impressions: 1000,
      name: "Synthetic campaign 401",
      status: "ENABLED",
    },
    {
      avgCpc: 1.25,
      biddingStrategyType: "TARGET_CPA",
      channelType: "VIDEO",
      clicks: 39,
      conversions: 2,
      conversionsValue: 89.5,
      cost: 49.999999,
      ctr: 0.04,
      dailyBudget: 12.5,
      id: "401",
      impressions: 999,
      name: "Synthetic campaign 401",
      status: "ENABLED",
    },
  ],
  device: [
    {
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 40,
      conversions: 3,
      cost: 50,
      ctr: 0.04,
      device: "MOBILE",
      impressions: 1000,
      status: "ENABLED",
    },
    {
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 39,
      conversions: 2,
      cost: 49.999999,
      ctr: 0.04,
      device: "DESKTOP",
      impressions: 999,
      status: "ENABLED",
    },
  ],
  keyword: [
    {
      adGroupId: "501",
      adGroupName: "Synthetic ad group 501",
      avgCpc: 1.25,
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 40,
      conversions: 3,
      cost: 50,
      creativeQuality: "ABOVE_AVERAGE",
      criterionId: "601",
      ctr: 0.04,
      impressions: 1000,
      keyword: "synthetic 0",
      landingPageExperience: "AVERAGE",
      matchType: "BROAD",
      negative: false,
      qualityScore: 8,
      searchImpressionShare: 0.62,
      searchPredictedCtr: "AVERAGE",
      status: "ENABLED",
    },
    {
      adGroupId: "502",
      adGroupName: "Synthetic ad group 502",
      avgCpc: 1.25,
      campaignId: "401",
      campaignName: "Synthetic campaign 401",
      clicks: 39,
      conversions: 2,
      cost: 49.999999,
      creativeQuality: null,
      criterionId: "602",
      ctr: 0.04,
      impressions: 999,
      keyword: "synthetic 1",
      landingPageExperience: null,
      matchType: "EXACT",
      negative: true,
      qualityScore: null,
      searchImpressionShare: null,
      searchPredictedCtr: null,
      status: "ENABLED",
    },
  ],
} as const;

const CASES = [
  {
    input: { campaignId: "401", days: 90 },
    key: "campaign",
    method: "getCampaignPerformance",
  },
  {
    input: { since: "2026-01-01", until: "2026-11-30" },
    key: "adGroup",
    method: "getAdGroupPerformance",
  },
  {
    input: { days: 30, videoOnly: true },
    key: "device",
    method: "getDevicePerformance",
  },
  {
    input: { campaignId: "401", days: 7 },
    key: "keyword",
    method: "getKeywordPerformance",
  },
] as const;

function read(name: (typeof CASES)[number]["method"]) {
  const method = googleCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return method;
}

function google(rows: unknown[]) {
  const queries: string[] = [];
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    queries.push(query);
    if (queries.length === 1) {
      return Response.json({
        results: [{ campaign: campaign("401"), customer: { id: CUSTOMER_ID } }],
      });
    }
    return Response.json({ results: rows });
  });
  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "synthetic-access" },
    fetch: transport,
  });
  return { client, queries };
}

describe("Google performance reads match the retired report", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(CASES)(
    "$method sends the report's GAQL for $input",
    async ({ input, key, method }) => {
      const { client, queries } = google([]);
      await read(method)
        .prepare({ ...input, rowLimit: 99 })
        .run(client, CUSTOMER_ID, new AbortController().signal);
      // The ownership lookup, then the report's own request.
      expect(queries).toHaveLength(2);
      expect(queries[1]).toBe(OLD_REPORT_GAQL[key]);
    }
  );

  it.each(CASES)(
    "$method returns the report's normalized rows",
    async ({ input, key, method }) => {
      const { client } = google(RAW_ROWS);
      const result = await read(method)
        .prepare(input)
        .run(client, CUSTOMER_ID, new AbortController().signal);
      expect(result.value).toStrictEqual({
        limit: 100,
        rowCount: 2,
        rows: OLD_REPORT_ROWS[key],
        truncated: false,
      });
    }
  );

  it.each(CASES)(
    "$method caps rows and flags the cut",
    async ({ input, key, method }) => {
      const { client, queries } = google(RAW_ROWS);
      const result = await read(method)
        .prepare({ ...input, rowLimit: 1 })
        .run(client, CUSTOMER_ID, new AbortController().signal);
      expect(queries[1]).toMatch(/\nLIMIT 2$/u);
      expect(result.value).toStrictEqual({
        limit: 1,
        rowCount: 1,
        rows: OLD_REPORT_ROWS[key].slice(0, 1),
        truncated: true,
      });
    }
  );
});
