import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsServiceClient } from "../rest/index.js";
import {
  buildKeywordForecastRequest,
  getAdGroupThemes,
  getKeywordForecastMetrics,
  getKeywordHistoricalMetrics,
  getKeywordIdeas,
} from "./index.js";

describe("keyword research", () => {
  it("uses the Worker-safe service request and normalizes ideas", async () => {
    const client = {
      request: vi.fn<GoogleAdsServiceClient["request"]>().mockResolvedValue({
        data: {
          results: [
            {
              keywordIdeaMetrics: {
                avgMonthlySearches: "10",
                averageCpcMicros: "250000",
              },
              text: "housing plan",
            },
          ],
        },
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsServiceClient["search"]>().mockResolvedValue({
        requestId: "req",
        rows: [
          {
            geoTargetConstant: {
              id: "2840",
              name: "United States",
              resourceName: "geoTargetConstants/2840",
            },
          },
        ],
      }),
    } as unknown as GoogleAdsServiceClient;
    const result = await getKeywordIdeas(client, {
      customerId: "123",
      keywords: ["housing"],
    });
    expect(result[0]).toMatchObject({
      avgCpcCents: 25,
      avgMonthlySearches: 10,
      keyword: "housing plan",
    });
    expect(client.request).toHaveBeenCalledWith(
      expect.objectContaining({ path: "customers/123:generateKeywordIdeas" })
    );
  });
});

// Field names the v24 proto defines for GenerateKeywordForecastMetricsRequest
// and CampaignToForecast, in REST JSON spelling (#3163).
const V24_REQUEST_FIELDS = new Set([
  "campaign",
  "currencyCode",
  "customerId",
  "forecastPeriod",
]);
const V24_CAMPAIGN_FIELDS = new Set([
  "adGroups",
  "biddingStrategy",
  "geoTargetConstants",
  "languageConstants",
]);

function geoClient() {
  return {
    request: vi.fn<GoogleAdsServiceClient["request"]>().mockResolvedValue({
      data: {
        campaignForecastMetrics: {
          averageCpcMicros: "1200000",
          clicks: 50,
          conversions: 2,
          costMicros: "60000000",
          // v23 fields Google no longer sends; never read.
          impressions: 1000,
        },
      },
      requestId: "req",
    }),
    search: vi.fn<GoogleAdsServiceClient["search"]>().mockResolvedValue({
      requestId: "req",
      rows: [
        {
          geoTargetConstant: {
            id: "2840",
            name: "United States",
            resourceName: "geoTargetConstants/2840",
          },
        },
      ],
    }),
  } as unknown as GoogleAdsServiceClient;
}

describe("forecast request semantics", () => {
  it("builds the v24 request: geoTargetConstants, plain keywords, a bidding oneof", async () => {
    const request = await buildKeywordForecastRequest(geoClient(), {
      adGroups: [
        {
          keywords: [
            { matchType: "EXACT", text: " tax help " },
            { text: "free filing" },
          ],
        },
      ],
      campaignMaxCpcDollars: 1.75,
      currencyCode: "usd",
      customerId: "123-456-7890",
      endDate: "2027-08-31",
      language: "en",
      location: "us",
      startDate: "2027-08-01",
    });
    expect(request).toStrictEqual({
      campaign: {
        adGroups: [
          {
            keywords: [
              { matchType: "EXACT", text: "tax help" },
              { matchType: "BROAD", text: "free filing" },
            ],
          },
        ],
        biddingStrategy: {
          manualCpcBiddingStrategy: { maxCpcBidMicros: 1_750_000 },
        },
        geoTargetConstants: ["geoTargetConstants/2840"],
        languageConstants: ["languageConstants/1000"],
      },
      currencyCode: "USD",
      customerId: "1234567890",
      forecastPeriod: { endDate: "2027-08-31", startDate: "2027-08-01" },
    });
    expect(
      Object.keys(request).filter((key) => !V24_REQUEST_FIELDS.has(key))
    ).toStrictEqual([]);
    expect(
      Object.keys(request.campaign as object).filter(
        (key) => !V24_CAMPAIGN_FIELDS.has(key)
      )
    ).toStrictEqual([]);
  });

  it.each([
    [
      { dailyBudgetDollars: 25, maxCpcDollars: 2, type: "MANUAL_CPC" },
      {
        manualCpcBiddingStrategy: {
          dailyBudgetMicros: 25_000_000,
          maxCpcBidMicros: 2_000_000,
        },
      },
    ],
    [
      {
        dailyTargetSpendDollars: 40,
        maxCpcCeilingDollars: 3,
        type: "MAXIMIZE_CLICKS",
      },
      {
        maximizeClicksBiddingStrategy: {
          dailyTargetSpendMicros: 40_000_000,
          maxCpcBidCeilingMicros: 3_000_000,
        },
      },
    ],
    [
      { dailyTargetSpendDollars: 329, type: "MAXIMIZE_CONVERSIONS" },
      {
        maximizeConversionsBiddingStrategy: {
          dailyTargetSpendMicros: 329_000_000,
        },
      },
    ],
  ] as const)("sends %o as v24's bidding oneof", async (strategy, sent) => {
    const request = await buildKeywordForecastRequest(geoClient(), {
      adGroups: [{ keywords: [{ text: "tax help" }] }],
      biddingStrategy: strategy,
      customerId: "123",
      location: "2840",
    });
    expect(
      (request.campaign as Record<string, unknown>).biddingStrategy
    ).toStrictEqual(sent);
  });

  it("reads only the v24 metrics", async () => {
    await expect(
      getKeywordForecastMetrics(geoClient(), {
        adGroups: [{ keywords: [{ text: "tax help" }] }],
        customerId: "123",
        location: "2840",
      })
    ).resolves.toStrictEqual({
      averageCpaCents: null,
      averageCpcCents: 120,
      clicks: 50,
      conversions: 2,
      costCents: 6000,
    });
  });

  it.each([
    ["conversionRate", { conversionRate: 0.03 }, {}, {}],
    [
      "negativeKeywords",
      { negativeKeywords: [{ matchType: "PHRASE", text: "jobs" }] },
      {},
      {},
    ],
    ["adGroups[].maxCpcDollars", {}, { maxCpcDollars: 1.5 }, {}],
    [
      "adGroups[].negativeKeywords",
      {},
      { negativeKeywords: [{ text: "jobs" }] },
      {},
    ],
    ["adGroups[].keywords[].maxCpcDollars", {}, {}, { maxCpcDollars: 1.25 }],
  ])(
    "refuses the v23-only %s by name, before any request",
    async (field, campaign, adGroup, keyword) => {
      const client = geoClient();
      await expect(
        buildKeywordForecastRequest(client, {
          adGroups: [
            { keywords: [{ text: "tax help", ...keyword }], ...adGroup },
          ],
          customerId: "123",
          ...campaign,
        } as never)
      ).rejects.toThrow(`${field}: Google Ads API v24 forecasts take no`);
      expect(client.search).not.toHaveBeenCalled();
    }
  );

  it("refuses biddingStrategy with campaignMaxCpcDollars, and a zero spend", async () => {
    const client = geoClient();
    await expect(
      buildKeywordForecastRequest(client, {
        adGroups: [{ keywords: [{ text: "tax help" }] }],
        biddingStrategy: { maxCpcDollars: 1, type: "MANUAL_CPC" },
        campaignMaxCpcDollars: 1,
        customerId: "123",
      })
    ).rejects.toThrow("not both");
    await expect(
      buildKeywordForecastRequest(client, {
        adGroups: [{ keywords: [{ text: "tax help" }] }],
        biddingStrategy: {
          dailyTargetSpendDollars: 0,
          type: "MAXIMIZE_CONVERSIONS",
        },
        customerId: "123",
      })
    ).rejects.toThrow("greater than zero");
    // A positive spend that rounds to zero micros is zero (#3208 r1).
    await expect(
      buildKeywordForecastRequest(client, {
        adGroups: [{ keywords: [{ text: "tax help" }] }],
        biddingStrategy: {
          dailyTargetSpendDollars: 0.0000001,
          type: "MAXIMIZE_CONVERSIONS",
        },
        customerId: "123",
      })
    ).rejects.toThrow("greater than zero");
    expect(client.search).not.toHaveBeenCalled();
  });
});

describe("volume and themes normalization", () => {
  it("normalizes historical volume rows", async () => {
    const client = {
      request: vi.fn<GoogleAdsServiceClient["request"]>().mockResolvedValue({
        data: {
          results: [
            { keywordMetrics: { avgMonthlySearches: 20 }, text: "tax help" },
          ],
        },
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsServiceClient["search"]>().mockResolvedValue({
        requestId: "req",
        rows: [
          {
            geoTargetConstant: {
              id: "2840",
              name: "US",
              resourceName: "geoTargetConstants/2840",
            },
          },
        ],
      }),
    } as unknown as GoogleAdsServiceClient;
    await expect(
      getKeywordHistoricalMetrics(client, {
        customerId: "123",
        keywords: ["tax help"],
      })
    ).resolves.toMatchObject([{ avgMonthlySearches: 20 }]);
  });

  it("maps REST month-of-year enum names to calendar months", async () => {
    const client = {
      request: vi.fn<GoogleAdsServiceClient["request"]>().mockResolvedValue({
        data: {
          results: [
            {
              keywordMetrics: {
                avgMonthlySearches: "30",
                monthlySearchVolumes: [
                  { month: "SEPTEMBER", monthlySearches: "40", year: "2025" },
                  { month: "JANUARY", monthlySearches: "20", year: "2026" },
                  { month: "UNSPECIFIED", monthlySearches: "5", year: "2026" },
                ],
              },
              text: "community resources",
            },
          ],
        },
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsServiceClient["search"]>().mockResolvedValue({
        requestId: "req",
        rows: [
          {
            geoTargetConstant: {
              id: "2840",
              name: "US",
              resourceName: "geoTargetConstants/2840",
            },
          },
        ],
      }),
    } as unknown as GoogleAdsServiceClient;
    const [metrics] = await getKeywordHistoricalMetrics(client, {
      customerId: "123",
      keywords: ["community resources"],
    });
    expect(metrics?.monthlyVolumes).toStrictEqual([
      { month: 9, searches: 40, year: 2025 },
      { month: 1, searches: 20, year: 2026 },
      { month: 0, searches: 5, year: 2026 },
    ]);
  });

  it("normalizes numeric ad groups and structured suggestions", async () => {
    const client = {
      request: vi.fn<GoogleAdsServiceClient["request"]>().mockResolvedValue({
        data: {
          adGroupKeywordSuggestions: [
            { keywordText: "tax help", suggestedAdGroup: "groups/1" },
          ],
          unusableAdGroups: [],
        },
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsServiceClient["search"]>().mockResolvedValue({
        requestId: "req",
        rows: [
          {
            adGroup: {
              id: "99",
              name: "Tax",
              resourceName: "customers/123/adGroups/99",
            },
          },
        ],
      }),
    } as unknown as GoogleAdsServiceClient;
    await expect(
      getAdGroupThemes(client, {
        adGroups: ["99"],
        customerId: "123",
        keywords: ["tax help"],
      })
    ).resolves.toMatchObject({
      suggestions: [{ keywordText: "tax help" }],
      unusableAdGroups: [],
    });
    expect(client.request).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          adGroups: ["customers/123/adGroups/99"],
        }),
      })
    );
  });
});
