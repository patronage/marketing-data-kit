import { describe, expect, it, vi } from "vitest";

import { runComplianceChecks } from "./compliance/index.js";
import {
  getAdGroupPerformance,
  getAdPolicyDiagnostics,
  getAgeRangePerformance,
  getAssetPerformance,
  getAssetGroupProductGroupPerformance,
  getAssetPolicyDiagnostics,
  getAssetTopCombinations,
  getCampaignLocationCriteria,
  getCampaignNegativeKeywords,
  getCampaignOptimizationScores,
  getCampaignPerformance,
  getCampaignSearchTerms,
  getChangeEvents,
  getChangeStatusChanges,
  getClickDetails,
  getConversionsByAction,
  getCustomerNegativeKeywords,
  getCustomerOptimizationScore,
  getAdInventory,
  getAdPerformance,
  getDailyPerformance,
  getDevicePerformance,
  getGenderPerformance,
  getGeographicPerformance,
  getIncomeRangePerformance,
  getKeywordInventory,
  getKeywordPerformance,
  getLocationCriterionPerformance,
  getReachFrequencyPerformance,
  getResponsiveSearchAdAssetPerformance,
  getResponsiveSearchAdDiagnostics,
  getSearchTerms,
  getSharedSetNegativeKeywords,
  getVideoPerformance,
} from "./reports/index.js";
import {
  resolveAdGroup,
  resolveCampaign,
  resolveGeoTarget,
} from "./resolvers/index.js";
import type { GoogleAdsClient } from "./rest/index.js";
import {
  getCampaignConversionGoals,
  getConversionActions,
  getConversionGoalCampaignConfigs,
  getConversionTrackingAudit,
  getConversionTrackingSetting,
  getCustomConversionGoals,
  getCustomerConversionGoals,
  getProductLinks,
} from "./workflows/conversion-goals.js";
import { getRecommendations } from "./workflows/recommendations.js";
import type { SearchOptimizationMutationPlan } from "./workflows/validate-search-optimization.js";
import { validateSearchOptimizationPlan } from "./workflows/validate-search-optimization.js";

// Google Ads API v24 rejects queries whose WHERE clause references a field
// missing from SELECT (EXPECTED_REFERENCED_FIELD_IN_SELECT_CLAUSE). Core date
// segments used for date ranges are the documented exception:
// https://developers.google.com/google-ads/api/docs/query/structure
const CORE_DATE_SEGMENTS = new Set([
  "segments.date",
  "segments.month",
  "segments.quarter",
  "segments.week",
  "segments.year",
]);

const GAQL_FIELD_PATTERN = /[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+/gu;
const QUOTED_VALUE_PATTERN = /'[^']*'/gu;

function selectedFields(query: string): Set<string> {
  const select = /SELECT(?<fields>[\s\S]+?)FROM/u.exec(query)?.groups?.fields;
  if (!select) {
    throw new Error(`Query has no SELECT clause: ${query}`);
  }
  return new Set(select.split(",").map((field) => field.trim()));
}

function whereFields(query: string): Set<string> {
  const where = /WHERE(?<conditions>[\s\S]+?)(?:ORDER BY|LIMIT|$)/u.exec(query)
    ?.groups?.conditions;
  if (!where) {
    return new Set();
  }
  const withoutValues = where.replaceAll(QUOTED_VALUE_PATTERN, "''");
  return new Set(withoutValues.match(GAQL_FIELD_PATTERN));
}

function missingWhereFields(query: string): string[] {
  const selected = selectedFields(query);
  return [...whereFields(query)].filter(
    (field) => !(CORE_DATE_SEGMENTS.has(field) || selected.has(field))
  );
}

function captureClient(rows: Record<string, unknown>[] = []): {
  client: GoogleAdsClient;
  queries: () => string[];
} {
  const search = vi
    .fn<GoogleAdsClient["search"]>()
    .mockResolvedValue({ requestId: "req", rows });
  return {
    client: { search } as unknown as GoogleAdsClient,
    queries: () => search.mock.calls.map(([request]) => request.query),
  };
}

function captureWorkflowClient(resultSets: Record<string, unknown>[][]): {
  client: GoogleAdsClient;
  queries: () => string[];
} {
  const remaining = [...resultSets];
  const search = vi
    .fn<GoogleAdsClient["search"]>()
    .mockImplementation(async () => ({
      requestId: "req",
      rows: remaining.shift() ?? [],
    }));
  const mutate = vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
    mutateOperationResponses: [],
    requestId: "validate-request",
  });
  return {
    client: { mutate, search } as unknown as GoogleAdsClient,
    queries: () => search.mock.calls.map(([request]) => request.query),
  };
}

const REPORT_INPUT = { campaignId: "77", customerId: "123", days: 30 } as const;
const CLICK_DATE = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const EVIDENCE_WINDOW = { since: "2026-07-01", until: "2026-07-30" } as const;

function keywordRow(): Record<string, unknown> {
  return {
    adGroup: { id: "200", status: "ENABLED" },
    adGroupCriterion: {
      criterionId: "300",
      keyword: { matchType: "PHRASE", text: "community help" },
      negative: false,
      status: "ENABLED",
      type: "KEYWORD",
    },
    campaign: {
      advertisingChannelType: "SEARCH",
      id: "100",
      status: "ENABLED",
    },
    metrics: { conversions: 0, impressions: 10 },
  };
}

function searchTermRow(conversions = 0): Record<string, unknown> {
  return {
    adGroup: { id: "200", status: "ENABLED" },
    campaign: {
      advertisingChannelType: "SEARCH",
      id: "100",
      status: "ENABLED",
    },
    metrics: { conversions, impressions: 10 },
    searchTermView: { searchTerm: "unrelated jobs" },
  };
}

const SEARCH_OPTIMIZATION_BASE = {
  candidateId: "candidate-contract",
  customerId: "1234567890",
} as const;

interface SearchOptimizationQueryDriver {
  name: string;
  plan: SearchOptimizationMutationPlan;
  resultSets: Record<string, unknown>[][];
}

const searchOptimizationDrivers: SearchOptimizationQueryDriver[] = [
  {
    name: "responsive search ad update",
    plan: {
      ...SEARCH_OPTIMIZATION_BASE,
      adGroupId: "200",
      campaignId: "100",
      expected: {
        descriptions: [{ text: "Synthetic description" }],
        headlines: [{ text: "Synthetic headline" }],
        path1: null,
        path2: null,
        status: "ENABLED",
      },
      kind: "responsive-search-ad-update",
      update: {
        adId: "400",
        headlines: [
          { text: "Updated headline one" },
          { text: "Updated headline two" },
          { text: "Updated headline three" },
        ],
      },
    },
    resultSets: [
      [
        {
          adGroup: { id: "200", status: "ENABLED" },
          adGroupAd: {
            ad: {
              id: "400",
              responsiveSearchAd: {
                descriptions: [{ text: "Synthetic description" }],
                headlines: [{ text: "Synthetic headline" }],
              },
              type: "RESPONSIVE_SEARCH_AD",
            },
            status: "ENABLED",
          },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
        },
      ],
    ],
  },
  ...(["positive-keyword-pause", "positive-keyword-remove"] as const).map(
    (kind) => ({
      name: kind,
      plan: {
        ...SEARCH_OPTIMIZATION_BASE,
        adGroupId: "200",
        campaignId: "100",
        criterionId: "300",
        expectedConversions: 0,
        expectedMatchType: "PHRASE" as const,
        expectedStatus: "ENABLED" as const,
        expectedText: "community help",
        kind,
        window: EVIDENCE_WINDOW,
      },
      resultSets: [[keywordRow()]],
    })
  ),
  {
    name: "positive keyword replacement",
    plan: {
      ...SEARCH_OPTIMIZATION_BASE,
      adGroupId: "200",
      campaignId: "100",
      criterionId: "300",
      expectedConversions: 0,
      expectedMatchType: "PHRASE",
      expectedStatus: "ENABLED",
      expectedText: "community help",
      kind: "positive-keyword-replace",
      replacement: { matchType: "EXACT", text: "local community help" },
      window: EVIDENCE_WINDOW,
    },
    resultSets: [[keywordRow()], []],
  },
  {
    name: "search term promotion",
    plan: {
      ...SEARCH_OPTIMIZATION_BASE,
      adGroupId: "200",
      campaignId: "100",
      expectedConversions: 2,
      kind: "search-term-promotion",
      keyword: { matchType: "EXACT", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: EVIDENCE_WINDOW,
    },
    resultSets: [[searchTermRow(2)], []],
  },
  {
    name: "campaign negative keyword",
    plan: {
      ...SEARCH_OPTIMIZATION_BASE,
      campaignId: "100",
      expectedConversions: 0,
      kind: "campaign-negative-keyword-add",
      keyword: { matchType: "PHRASE", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: EVIDENCE_WINDOW,
    },
    resultSets: [[searchTermRow()], [], []],
  },
  {
    name: "ad-group negative keyword",
    plan: {
      ...SEARCH_OPTIMIZATION_BASE,
      adGroupId: "200",
      campaignId: "100",
      expectedConversions: 0,
      kind: "ad-group-negative-keyword-add",
      keyword: { matchType: "EXACT", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: EVIDENCE_WINDOW,
    },
    resultSets: [[searchTermRow()], []],
  },
];

interface QueryDriver {
  name: string;
  rows?: Record<string, unknown>[];
  run: (client: GoogleAdsClient) => Promise<unknown>;
}

const drivers: QueryDriver[] = [
  {
    name: "campaign performance report",
    run: (client) => getCampaignPerformance(client, REPORT_INPUT),
  },
  {
    name: "ad-group performance report",
    run: (client) => getAdGroupPerformance(client, REPORT_INPUT),
  },
  {
    name: "device performance report (video-only)",
    run: (client) =>
      getDevicePerformance(client, { ...REPORT_INPUT, videoOnly: true }),
  },
  {
    name: "keyword performance report",
    run: (client) => getKeywordPerformance(client, REPORT_INPUT),
  },
  {
    name: "search terms report",
    run: (client) => getSearchTerms(client, REPORT_INPUT),
  },
  ...(["ad", "adGroup", "campaign", "keyword", "searchTerm"] as const).map(
    (level) => ({
      name: `daily performance at the ${level} level`,
      run: (client: GoogleAdsClient) =>
        getDailyPerformance(client, { ...REPORT_INPUT, level }),
    })
  ),
  {
    name: "ad performance report",
    run: (client) =>
      getAdPerformance(client, { ...REPORT_INPUT, adGroupId: "88" }),
  },
  {
    name: "ad inventory",
    run: (client) =>
      getAdInventory(client, {
        adGroupId: "88",
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "keyword inventory",
    run: (client) =>
      getKeywordInventory(client, {
        adGroupId: "88",
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "search terms report with the matched keyword",
    run: (client) =>
      getSearchTerms(client, { ...REPORT_INPUT, matchedKeyword: true }),
  },
  {
    name: "campaign search terms report",
    run: (client) => getCampaignSearchTerms(client, REPORT_INPUT),
  },
  {
    name: "asset group product group performance report",
    run: (client) => getAssetGroupProductGroupPerformance(client, REPORT_INPUT),
  },
  {
    name: "click details report",
    run: (client) =>
      getClickDetails(client, {
        adGroupId: "88",
        campaignId: "77",
        customerId: "123",
        date: CLICK_DATE,
        gclid: "test-gclid",
      }),
  },
  {
    name: "video performance report",
    run: (client) => getVideoPerformance(client, REPORT_INPUT),
  },
  {
    name: "age range performance report",
    run: (client) => getAgeRangePerformance(client, REPORT_INPUT),
  },
  {
    name: "gender performance report",
    run: (client) => getGenderPerformance(client, REPORT_INPUT),
  },
  {
    name: "income range performance report",
    run: (client) => getIncomeRangePerformance(client, REPORT_INPUT),
  },
  {
    name: "geographic performance report",
    run: (client) => getGeographicPerformance(client, REPORT_INPUT),
  },
  {
    name: "campaign location criteria report",
    run: (client) =>
      getCampaignLocationCriteria(client, {
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "campaign negative keywords report",
    run: (client) => getCampaignNegativeKeywords(client, { customerId: "123" }),
  },
  {
    // Seeded so the linked-shared-set join query also runs and is checked.
    name: "account negative keywords report",
    rows: [
      {
        customerNegativeCriterion: {
          id: "501",
          negativeKeywordList: { sharedSet: "customers/123/sharedSets/901" },
          type: "NEGATIVE_KEYWORD_LIST",
        },
      },
    ],
    run: (client) => getCustomerNegativeKeywords(client, { customerId: "123" }),
  },
  {
    // Seeded so the shared-criterion member query also runs and is checked.
    name: "shared set negative keywords report",
    rows: [
      {
        campaign: { id: "77" },
        campaignSharedSet: {
          sharedSet: "customers/123/sharedSets/902",
          status: "ENABLED",
        },
        sharedSet: {
          id: "902",
          name: "Brand exclusions",
          status: "ENABLED",
          type: "NEGATIVE_KEYWORDS",
        },
      },
    ],
    run: (client) =>
      getSharedSetNegativeKeywords(client, { customerId: "123" }),
  },
  {
    name: "location criterion performance report",
    run: (client) => getLocationCriterionPerformance(client, REPORT_INPUT),
  },
  {
    name: "reach & frequency performance report",
    run: (client) => getReachFrequencyPerformance(client, REPORT_INPUT),
  },
  {
    name: "asset performance report",
    run: (client) =>
      getAssetPerformance(client, { ...REPORT_INPUT, assetGroupId: "88" }),
  },
  {
    name: "asset top combinations report",
    run: (client) =>
      getAssetTopCombinations(client, { ...REPORT_INPUT, assetGroupId: "88" }),
  },
  {
    name: "change events report",
    run: (client) =>
      getChangeEvents(client, {
        customerId: "123",
        days: 30,
        resourceTypes: ["CAMPAIGN"],
      }),
  },
  {
    name: "change status report",
    run: (client) =>
      getChangeStatusChanges(client, {
        customerId: "123",
        days: 30,
        resourceTypes: ["CAMPAIGN"],
      }),
  },
  {
    name: "ad policy diagnostics report",
    run: (client) =>
      getAdPolicyDiagnostics(client, {
        adGroupId: "88",
        approvalStatuses: ["DISAPPROVED"],
        campaignId: "77",
        customerId: "123",
        reviewStatuses: ["REVIEWED"],
      }),
  },
  {
    name: "asset policy diagnostics report",
    run: (client) =>
      getAssetPolicyDiagnostics(client, {
        approvalStatuses: ["DISAPPROVED"],
        customerId: "123",
      }),
  },
  {
    name: "responsive search ad diagnostics report",
    run: (client) =>
      getResponsiveSearchAdDiagnostics(client, {
        adGroupId: "88",
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "responsive search ad linked-asset performance report",
    run: (client) =>
      getResponsiveSearchAdAssetPerformance(client, {
        adGroupId: "88",
        campaignId: "77",
        customerId: "123",
        days: 30,
      }),
  },
  {
    name: "customer optimization score report",
    run: (client) =>
      getCustomerOptimizationScore(client, { customerId: "123" }),
  },
  {
    name: "campaign optimization scores report",
    run: (client) =>
      getCampaignOptimizationScores(client, {
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "Ad Grant compliance checks",
    run: (client) => runComplianceChecks(client, { customerId: "123" }),
  },
  {
    name: "recommendations (campaign filter)",
    run: (client) =>
      getRecommendations(client, {
        campaignId: "77",
        customerId: "123",
        types: ["KEYWORD"],
      }),
  },
  {
    name: "conversion actions",
    run: (client) => getConversionActions(client, { customerId: "123" }),
  },
  {
    name: "conversion actions (removed + tag snippets)",
    run: (client) =>
      getConversionActions(client, {
        customerId: "123",
        includeRemoved: true,
        includeTagSnippets: true,
      }),
  },
  {
    name: "conversion goal campaign configs (campaign filter)",
    run: (client) =>
      getConversionGoalCampaignConfigs(client, {
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "custom conversion goals",
    run: (client) => getCustomConversionGoals(client, { customerId: "123" }),
  },
  {
    name: "conversion tracking setting",
    rows: [{ customer: { id: "123" } }],
    run: (client) =>
      getConversionTrackingSetting(client, { customerId: "123" }),
  },
  {
    name: "product links",
    run: (client) => getProductLinks(client, { customerId: "123" }),
  },
  {
    name: "conversions by action (account)",
    run: (client) =>
      getConversionsByAction(client, { customerId: "123", days: 30 }),
  },
  {
    name: "conversions by action (campaign filter)",
    run: (client) => getConversionsByAction(client, REPORT_INPUT),
  },
  {
    name: "conversion tracking audit",
    rows: [{ customer: { id: "123" } }],
    run: (client) =>
      getConversionTrackingAudit(client, {
        adGrants: true,
        customerId: "123",
        dateRange: { days: 30 },
        referenceDate: "2026-09-27",
      }),
  },
  {
    name: "customer conversion goals",
    run: (client) => getCustomerConversionGoals(client, { customerId: "123" }),
  },
  {
    name: "campaign conversion goals",
    run: (client) =>
      getCampaignConversionGoals(client, {
        campaignId: "77",
        customerId: "123",
      }),
  },
  {
    name: "campaign resolver",
    rows: [
      {
        campaign: {
          id: "77",
          name: "Brand",
          resourceName: "customers/123/campaigns/77",
        },
      },
    ],
    run: (client) =>
      resolveCampaign(client, { customerId: "123", value: "Brand" }),
  },
  {
    name: "ad-group resolver",
    rows: [
      {
        adGroup: {
          id: "88",
          name: "Core",
          resourceName: "customers/123/adGroups/88",
        },
      },
    ],
    run: (client) =>
      resolveAdGroup(client, { customerId: "123", value: "Core" }),
  },
  {
    name: "geo target resolver",
    rows: [
      {
        geoTargetConstant: {
          id: "1014044",
          name: "California",
          resourceName: "geoTargetConstants/1014044",
        },
      },
    ],
    run: (client) =>
      resolveGeoTarget(client, { customerId: "123", value: "California" }),
  },
];

describe("GAQL v24 WHERE/SELECT contract", () => {
  it.each(drivers)(
    "$name selects every WHERE-referenced field",
    async ({ rows, run }) => {
      const { client, queries } = captureClient(rows);
      await run(client);
      const captured = queries();
      expect(captured.length).toBeGreaterThan(0);
      for (const query of captured) {
        expect(
          missingWhereFields(query),
          `WHERE fields missing from SELECT in: ${query}`
        ).toStrictEqual([]);
      }
    }
  );

  it.each(searchOptimizationDrivers)(
    "search optimization $name selects every WHERE-referenced field",
    async ({ plan, resultSets }) => {
      const { client, queries } = captureWorkflowClient(resultSets);
      await validateSearchOptimizationPlan(client, plan);
      const captured = queries();
      expect(captured.length).toBeGreaterThan(0);
      for (const query of captured) {
        expect(
          missingWhereFields(query),
          `WHERE fields missing from SELECT in: ${query}`
        ).toStrictEqual([]);
      }
    }
  );

  it("keeps the compliance keyword queries selecting the filtered criterion status", async () => {
    const { client, queries } = captureClient();
    await runComplianceChecks(client, {
      checks: ["cpc", "quality", "single-word"],
      customerId: "123",
    });
    for (const query of queries()) {
      expect(selectedFields(query)).toContain("ad_group_criterion.status");
    }
  });

  it("selects campaign_criterion.type in the campaign location criteria query", async () => {
    const { client, queries } = captureClient();
    await getCampaignLocationCriteria(client, { customerId: "123" });
    expect(selectedFields(queries()[0] ?? "")).toContain(
      "campaign_criterion.type"
    );
  });

  it("adds campaign.id to the recommendations SELECT only with the campaign filter", async () => {
    const filtered = captureClient();
    await getRecommendations(filtered.client, {
      campaignId: "77",
      customerId: "123",
    });
    expect(selectedFields(filtered.queries()[0] ?? "")).toContain(
      "campaign.id"
    );

    const unfiltered = captureClient();
    await getRecommendations(unfiltered.client, { customerId: "123" });
    const query = unfiltered.queries()[0] ?? "";
    expect(selectedFields(query)).not.toContain("campaign.id");
    expect(query).not.toContain("WHERE");
  });
});
