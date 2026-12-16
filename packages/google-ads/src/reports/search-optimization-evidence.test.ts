import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  getCampaignOptimizationScores,
  getCustomerOptimizationScore,
  getResponsiveSearchAdAssetPerformance,
  getResponsiveSearchAdDiagnostics,
  normalizeCampaignOptimizationScoreRow,
  normalizeCustomerOptimizationScoreRow,
  normalizeResponsiveSearchAdAssetPerformanceRow,
  normalizeResponsiveSearchAdDiagnosticRow,
} from "./index.js";

function searchClient(search: GoogleAdsClient["search"]): GoogleAdsClient {
  return { search } as GoogleAdsClient;
}

describe("responsive search ad diagnostics", () => {
  it("normalizes copy, pinning, strength, action items, status, paths, and policy", () => {
    expect(
      normalizeResponsiveSearchAdDiagnosticRow({
        adGroup: {
          id: "2222222222",
          name: "Synthetic ad group",
          resourceName: "customers/1234567890/adGroups/2222222222",
          status: "ENABLED",
        },
        adGroupAd: {
          actionItems: ["Add more unique headlines", "Unpin some assets"],
          ad: {
            id: "3333333333",
            resourceName: "customers/1234567890/ads/3333333333",
            responsiveSearchAd: {
              descriptions: [
                { pinnedField: "DESCRIPTION_1", text: "Synthetic description" },
              ],
              headlines: [
                { pinnedField: "HEADLINE_1", text: "Synthetic headline" },
                { text: "Another synthetic headline" },
              ],
              path1: "example",
              path2: "search",
            },
          },
          adStrength: "POOR",
          policy_summary: {
            approval_status: "APPROVED_LIMITED",
            policy_topic_entries: [
              {
                constraints: [{ countryConstraintList: { countries: ["US"] } }],
                evidences: [{ textList: { texts: ["Synthetic"] } }],
                topic: "EXAMPLE_POLICY",
                type: "LIMITED",
              },
            ],
            review_status: "REVIEWED",
          },
          primaryStatus: "LIMITED",
          primaryStatusReasons: ["AD_GROUP_AD_UNDER_REVIEW"],
          resourceName: "customers/1234567890/adGroupAds/2222222222~3333333333",
          status: "ENABLED",
        },
        campaign: {
          id: "1111111111",
          name: "Synthetic Search",
          resourceName: "customers/1234567890/campaigns/1111111111",
          status: "ENABLED",
        },
      })
    ).toStrictEqual({
      actionItems: ["Add more unique headlines", "Unpin some assets"],
      adGroupId: "2222222222",
      adGroupName: "Synthetic ad group",
      adGroupResourceName: "customers/1234567890/adGroups/2222222222",
      adGroupStatus: "ENABLED",
      adId: "3333333333",
      adResourceName: "customers/1234567890/ads/3333333333",
      adStatus: "ENABLED",
      adStrength: "POOR",
      approvalStatus: "APPROVED_LIMITED",
      campaignId: "1111111111",
      campaignName: "Synthetic Search",
      campaignResourceName: "customers/1234567890/campaigns/1111111111",
      campaignStatus: "ENABLED",
      descriptions: [
        { pinnedField: "DESCRIPTION_1", text: "Synthetic description" },
      ],
      finalUrls: [],
      headlines: [
        { pinnedField: "HEADLINE_1", text: "Synthetic headline" },
        { pinnedField: null, text: "Another synthetic headline" },
      ],
      path1: "example",
      path2: "search",
      policyTopics: [
        {
          constraints: [{ countryConstraintList: { countries: ["US"] } }],
          evidences: [{ textList: { texts: ["Synthetic"] } }],
          topic: "EXAMPLE_POLICY",
          type: "LIMITED",
        },
      ],
      primaryStatus: "LIMITED",
      primaryStatusReasons: ["AD_GROUP_AD_UNDER_REVIEW"],
      resourceName: "customers/1234567890/adGroupAds/2222222222~3333333333",
      reviewStatus: "REVIEWED",
    });
  });

  it("normalizes legacy snake-case rows without inventing omitted values", () => {
    expect(
      normalizeResponsiveSearchAdDiagnosticRow({
        ad_group_ad: {
          action_items: ["Add more headlines"],
          ad: {
            responsive_search_ad: {
              descriptions: [{ pinned_field: "DESCRIPTION_2", text: "Copy" }],
              headlines: [{ text: "Headline" }],
            },
          },
          ad_strength: "AVERAGE",
          policy_summary: {},
          primary_status_reasons: [],
          resource_name: "synthetic-resource",
        },
      })
    ).toMatchObject({
      actionItems: ["Add more headlines"],
      adStrength: "AVERAGE",
      approvalStatus: "UNKNOWN",
      descriptions: [{ pinnedField: "DESCRIPTION_2", text: "Copy" }],
      headlines: [{ pinnedField: null, text: "Headline" }],
      path1: null,
      path2: null,
      policyTopics: [],
      resourceName: "synthetic-resource",
      reviewStatus: "UNKNOWN",
    });
  });

  it("queries supported v24 fields, filters synthetic IDs, paginates, and forwards signals", async () => {
    const { signal } = new AbortController();
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValueOnce({
        nextPageToken: "page-2",
        requestId: "request-1",
        rows: [{ adGroupAd: { resourceName: "first" } }],
      })
      .mockResolvedValueOnce({
        requestId: "request-2",
        rows: [{ adGroupAd: { resourceName: "second" } }],
      });

    await expect(
      getResponsiveSearchAdDiagnostics(searchClient(search), {
        adGroupId: "2222222222",
        campaignId: "1111111111",
        customerId: "1234567890",
        signal,
      })
    ).resolves.toHaveLength(2);

    const query = search.mock.calls[0]?.[0].query ?? "";
    expect(query).toContain("ad_group_ad.action_items");
    expect(query).toContain("ad_group_ad.ad_strength");
    expect(query).toContain("ad_group_ad.ad.final_urls");
    expect(query).toContain("ad_group_ad.ad.responsive_search_ad.headlines");
    expect(query).toContain("ad_group_ad.policy_summary.policy_topic_entries");
    expect(query).toContain("campaign.id = 1111111111");
    expect(query).toContain("ad_group.id = 2222222222");
    expect(search).toHaveBeenNthCalledWith(2, {
      customerId: "1234567890",
      pageToken: "page-2",
      query: expect.any(String),
      signal,
    });
  });
});

describe("responsive search ad linked-asset performance", () => {
  it("normalizes identity, text, linkage diagnostics, and metrics", () => {
    expect(
      normalizeResponsiveSearchAdAssetPerformanceRow({
        adGroup: {
          id: "2222222222",
          name: "Synthetic ad group",
          resourceName: "customers/1234567890/adGroups/2222222222",
        },
        adGroupAd: { ad: { id: "3333333333" } },
        adGroupAdAssetView: {
          adGroupAd: "customers/1234567890/adGroupAds/2222222222~3333333333",
          asset: "customers/1234567890/assets/4444444444",
          enabled: true,
          fieldType: "HEADLINE",
          performanceLabel: "GOOD",
          pinnedField: "HEADLINE_2",
          policySummary: {
            approvalStatus: "APPROVED_LIMITED",
            policyTopicEntries: [
              {
                constraints: [],
                evidences: [{ textList: { texts: ["Synthetic"] } }],
                topic: "EXAMPLE_POLICY",
                type: "LIMITED",
              },
            ],
            reviewStatus: "REVIEWED",
          },
          resourceName:
            "customers/1234567890/adGroupAdAssetViews/synthetic-link",
          source: "ADVERTISER",
        },
        asset: {
          id: "4444444444",
          name: "Synthetic text asset",
          resourceName: "customers/1234567890/assets/4444444444",
          textAsset: { text: "Synthetic headline" },
        },
        campaign: {
          id: "1111111111",
          name: "Synthetic Search",
          resourceName: "customers/1234567890/campaigns/1111111111",
        },
        metrics: {
          clicks: "12",
          conversions: "2.5",
          costMicros: "4500000",
          impressions: "300",
        },
      })
    ).toStrictEqual({
      adGroupAdResourceName:
        "customers/1234567890/adGroupAds/2222222222~3333333333",
      adGroupId: "2222222222",
      adGroupName: "Synthetic ad group",
      adGroupResourceName: "customers/1234567890/adGroups/2222222222",
      adId: "3333333333",
      approvalStatus: "APPROVED_LIMITED",
      assetId: "4444444444",
      assetName: "Synthetic text asset",
      assetResourceName: "customers/1234567890/assets/4444444444",
      assetText: "Synthetic headline",
      campaignId: "1111111111",
      campaignName: "Synthetic Search",
      campaignResourceName: "customers/1234567890/campaigns/1111111111",
      clicks: 12,
      conversions: 2.5,
      cost: 4.5,
      enabled: true,
      fieldType: "HEADLINE",
      impressions: 300,
      performanceLabel: "GOOD",
      pinnedField: "HEADLINE_2",
      policyTopics: [
        {
          constraints: [],
          evidences: [{ textList: { texts: ["Synthetic"] } }],
          topic: "EXAMPLE_POLICY",
          type: "LIMITED",
        },
      ],
      resourceName: "customers/1234567890/adGroupAdAssetViews/synthetic-link",
      reviewStatus: "REVIEWED",
      source: "ADVERTISER",
    });
  });

  it("selects the current whole association-policy message without rejected nested members", async () => {
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValue({ requestId: "request", rows: [] });

    await getResponsiveSearchAdAssetPerformance(searchClient(search), {
      campaignId: "1111111111",
      customerId: "1234567890",
      days: 30,
    });

    const query = search.mock.calls[0]?.[0].query ?? "";
    expect(query).toContain("FROM ad_group_ad_asset_view");
    expect(query).toContain("asset.text_asset.text");
    expect(query).toContain("ad_group_ad_asset_view.performance_label");
    expect(query).toContain("ad_group_ad_asset_view.policy_summary");
    expect(query).toContain("metrics.cost_micros");
    expect(query).toContain("segments.date DURING LAST_30_DAYS");
    expect(query).not.toContain(
      "ad_group_ad_asset_view.policy_summary.approval_status"
    );
  });
});

describe("optimization score reads", () => {
  it("preserves null and omitted provider scores", () => {
    expect(
      normalizeCustomerOptimizationScoreRow({
        customer: {
          descriptive_name: "Synthetic account",
          id: "1234567890",
          manager: "false",
          optimization_score: null,
          optimization_score_weight: "0",
        },
      })
    ).toStrictEqual({
      customerId: "1234567890",
      customerName: "Synthetic account",
      manager: false,
      score: null,
      weight: 0,
    });

    expect(
      normalizeCampaignOptimizationScoreRow({
        campaign: {
          advertisingChannelType: "SEARCH",
          id: "1111111111",
          name: "Synthetic Search",
          resourceName: "customers/1234567890/campaigns/1111111111",
          status: "ENABLED",
        },
      })
    ).toStrictEqual({
      campaignId: "1111111111",
      campaignName: "Synthetic Search",
      campaignResourceName: "customers/1234567890/campaigns/1111111111",
      channelType: "SEARCH",
      score: null,
      status: "ENABLED",
    });
  });

  it("returns null for an omitted customer row and paginates campaign scores", async () => {
    const customerSearch = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValue({ requestId: "request", rows: [] });
    await expect(
      getCustomerOptimizationScore(searchClient(customerSearch), {
        customerId: "1234567890",
      })
    ).resolves.toBeNull();

    const campaignSearch = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValueOnce({
        nextPageToken: "page-2",
        requestId: "request-1",
        rows: [{ campaign: { id: "1111111111", optimizationScore: 1 } }],
      })
      .mockResolvedValueOnce({
        requestId: "request-2",
        rows: [{ campaign: { id: "2222222222" } }],
      });

    await expect(
      getCampaignOptimizationScores(searchClient(campaignSearch), {
        customerId: "1234567890",
      })
    ).resolves.toStrictEqual([
      expect.objectContaining({ campaignId: "1111111111", score: 1 }),
      expect.objectContaining({ campaignId: "2222222222", score: null }),
    ]);
    expect(campaignSearch).toHaveBeenNthCalledWith(2, {
      customerId: "1234567890",
      pageToken: "page-2",
      query: expect.stringContaining("campaign.optimization_score"),
    });
  });

  it("rejects malformed filters locally and preserves provider read errors", async () => {
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockRejectedValue(new Error("synthetic provider failure"));
    const client = searchClient(search);

    await expect(
      getCampaignOptimizationScores(client, {
        campaignId: "not-an-id",
        customerId: "1234567890",
      })
    ).rejects.toThrow("campaignId must contain only digits");
    expect(search).not.toHaveBeenCalled();

    await expect(
      getCustomerOptimizationScore(client, { customerId: "1234567890" })
    ).rejects.toThrow("synthetic provider failure");
  });
});
