import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsRow } from "../core/index.js";
import type { GoogleAdsClient } from "../rest/index.js";
import {
  getSearchAdGroupInventory,
  getCustomerNegativeKeywordCoverage,
  getDetailedSharedSetNegativeKeywords,
  getSearchAdInventory,
  getSearchCampaignLanguageCriteria,
  getSearchCampaignLocationCriteria,
  getSearchCampaignPerformance,
  getSearchCampaignSettings,
  getSearchKeywordInventory,
  getTargetSpendBiddingStrategies,
  normalizeSearchAdInventoryRow,
  normalizeSearchCampaignLanguageCriterionRow,
  normalizeSearchCampaignSettingsRow,
  normalizeTargetSpendBiddingStrategyRow,
} from "./index.js";

function client(rows: GoogleAdsRow[]): GoogleAdsClient {
  return {
    mutate: vi.fn<GoogleAdsClient["mutate"]>(),
    search: vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValue({ requestId: "request", rows }),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  } as GoogleAdsClient;
}

describe("Search campaign inventory", () => {
  it("preserves absent account settings instead of inventing defaults", () => {
    expect(
      normalizeSearchCampaignSettingsRow({
        campaign: { id: "1", name: "Search", status: "ENABLED" },
      })
    ).toStrictEqual({
      biddingStrategyResourceName: null,
      biddingStrategyType: null,
      dailyBudget: null,
      endDate: null,
      id: "1",
      maxCpcUsd: null,
      name: "Search",
      network: {
        content: null,
        googleSearch: null,
        searchPartners: null,
      },
      startDate: null,
      status: "ENABLED",
    });
  });

  it("normalizes current settings and language criteria", () => {
    expect(
      normalizeSearchCampaignSettingsRow({
        campaign: {
          biddingStrategy: "customers/1/biddingStrategies/9",
          biddingStrategyType: "MAXIMIZE_CLICKS",
          endDateTime: "2026-12-31 23:59:59",
          id: "1",
          name: "Search",
          targetSpend: { cpcBidCeilingMicros: "2000000" },
          networkSettings: {
            targetContentNetwork: false,
            targetGoogleSearch: true,
            targetSearchNetwork: false,
          },
          startDateTime: "2026-01-01 00:00:00",
          status: "ENABLED",
        },
        campaignBudget: { amountMicros: "12000000" },
      })
    ).toMatchObject({
      biddingStrategyResourceName: "customers/1/biddingStrategies/9",
      dailyBudget: 12,
      endDate: "2026-12-31",
      maxCpcUsd: 2,
      network: {
        content: false,
        googleSearch: true,
        searchPartners: false,
      },
      startDate: "2026-01-01",
    });
    expect(
      normalizeSearchCampaignSettingsRow({
        campaign: {
          end_date_time: "2026-12-31 23:59:59",
          id: "2",
          name: "Snake Search",
          start_date_time: "2026-01-01 00:00:00",
          status: "PAUSED",
        },
      })
    ).toMatchObject({
      endDate: "2026-12-31",
      startDate: "2026-01-01",
    });
    expect(
      normalizeSearchCampaignSettingsRow({
        campaign: {
          endDateTime: "2026-12-31 23:59:59",
          id: "3",
          name: "Timed Search",
          startDateTime: "2026-07-31 14:42:11",
          status: "PAUSED",
        },
      })
    ).toMatchObject({
      endDate: "2026-12-31",
      startDate: "2026-07-31",
    });

    expect(
      normalizeSearchAdInventoryRow({
        adGroup: { id: "3" },
        adGroupAd: {
          ad: {
            finalUrls: ["https://example.org/help"],
            id: "4",
            type: "RESPONSIVE_SEARCH_AD",
          },
          status: "ENABLED",
        },
        campaign: { id: "1" },
      })
    ).toStrictEqual({
      adGroupId: "3",
      campaignId: "1",
      finalUrls: ["https://example.org/help"],
      id: "4",
      status: "ENABLED",
      type: "RESPONSIVE_SEARCH_AD",
    });
    expect(
      normalizeSearchCampaignLanguageCriterionRow({
        campaign: { id: "1", name: "Search" },
        campaignCriterion: {
          criterionId: "2",
          language: { languageConstant: "languageConstants/1000" },
          negative: false,
          status: "ENABLED",
        },
      })
    ).toStrictEqual({
      campaignId: "1",
      campaignName: "Search",
      criterionId: "2",
      languageConstant: "languageConstants/1000",
      negative: false,
      status: "ENABLED",
    });
  });

  it("reads portfolio Maximize Clicks ceilings from the owning strategy", async () => {
    expect(
      normalizeTargetSpendBiddingStrategyRow({
        biddingStrategy: {
          resourceName: "customers/1/biddingStrategies/9",
          targetSpend: { cpcBidCeilingMicros: "3500000" },
        },
      })
    ).toStrictEqual({
      maxCpcUsd: 3.5,
      resourceName: "customers/1/biddingStrategies/9",
    });

    const strategies = client([]);
    await getTargetSpendBiddingStrategies(strategies, {
      customerId: "1234567890",
      rowLimit: 25,
    });
    expect(strategies.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /FROM bidding_strategy[\s\S]*type = 'TARGET_SPEND'[\s\S]*LIMIT 25/u
      ),
    });
    const strategyQuery = vi.mocked(strategies.search).mock.calls[0]?.[0].query;
    expect(strategyQuery).toContain("bidding_strategy.id");
    expect(strategyQuery).toContain("ORDER BY bidding_strategy.id");
    expect(strategyQuery).not.toContain(
      "ORDER BY bidding_strategy.resource_name"
    );
    expect(strategies.mutate).not.toHaveBeenCalled();
  });

  it("uses bounded read-only queries for settings, groups, and languages", async () => {
    const settings = client([]);
    const groups = client([]);
    const ads = client([]);
    const languages = client([]);

    await getSearchCampaignSettings(settings, {
      customerId: "1234567890",
      rowLimit: 25,
    });
    await getSearchAdGroupInventory(groups, {
      customerId: "1234567890",
      rowLimit: 25,
    });
    await getSearchAdInventory(ads, {
      customerId: "1234567890",
      rowLimit: 25,
    });
    await getSearchCampaignLanguageCriteria(languages, {
      customerId: "1234567890",
      rowLimit: 25,
    });

    expect(settings.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /network_settings\.target_google_search[\s\S]*LIMIT 25/u
      ),
    });
    const settingsQuery = vi.mocked(settings.search).mock.calls[0]?.[0].query;
    expect(settingsQuery).toContain("campaign.start_date_time");
    expect(settingsQuery).toContain("campaign.end_date_time");
    expect(settingsQuery).not.toMatch(/campaign\.(?:start|end)_date(?:,|\s)/u);
    expect(settingsQuery).toContain(
      "campaign.target_spend.cpc_bid_ceiling_micros"
    );

    expect(groups.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(/FROM ad_group[\s\S]*LIMIT 25/u),
    });
    expect(ads.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /ad_group_ad\.ad\.final_urls[\s\S]*LIMIT 25/u
      ),
    });
    expect(languages.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /campaign_criterion\.type = 'LANGUAGE'[\s\S]*LIMIT 25/u
      ),
    });
    expect(settings.mutate).not.toHaveBeenCalled();
    expect(groups.mutate).not.toHaveBeenCalled();
    expect(ads.mutate).not.toHaveBeenCalled();
    expect(languages.mutate).not.toHaveBeenCalled();
  });

  it("uses Search-only location, performance, and keyword inventory queries", async () => {
    const locations = client([]);
    const performance = client([]);
    const keywords = client([]);

    await getSearchCampaignLocationCriteria(locations, {
      customerId: "1234567890",
      rowLimit: 100,
    });
    await getSearchCampaignPerformance(performance, {
      customerId: "1234567890",
      rowLimit: 100,
      since: "2026-08-21",
      until: "2026-09-19",
    });
    await getSearchKeywordInventory(keywords, {
      customerId: "1234567890",
      rowLimit: 100,
    });

    expect(locations.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /advertising_channel_type = 'SEARCH'[\s\S]*type = 'LOCATION'[\s\S]*LIMIT 100/u
      ),
    });
    expect(performance.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /segments.date BETWEEN '2026-08-21' AND '2026-09-19'[\s\S]*advertising_channel_type = 'SEARCH'[\s\S]*LIMIT 100/u
      ),
    });
    expect(keywords.search).toHaveBeenCalledWith({
      customerId: "1234567890",
      query: expect.stringMatching(
        /FROM keyword_view[\s\S]*advertising_channel_type = 'SEARCH'[\s\S]*campaign.status != 'REMOVED'[\s\S]*LIMIT 100/u
      ),
    });
  });

  it("exposes per-subquery caps for account negative coverage", async () => {
    const provider = client([]);
    vi.mocked(provider.search)
      .mockResolvedValueOnce({
        requestId: "links",
        rows: [
          {
            customerNegativeCriterion: {
              negativeKeywordList: {
                sharedSet: "customers/1/sharedSets/2",
              },
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "members",
        rows: [
          {
            sharedCriterion: {
              criterionId: "3",
              keyword: { matchType: "EXACT", text: "blocked" },
            },
            sharedSet: {
              id: "2",
              name: "Account negatives",
              resourceName: "customers/1/sharedSets/2",
            },
          },
        ],
      });

    const result = await getCustomerNegativeKeywordCoverage(provider, {
      customerId: "1234567890",
      rowLimit: 1,
    });

    expect(result.reads).toStrictEqual([
      {
        itemCount: 1,
        key: "account-negative-links",
        limit: 1,
        truncated: true,
      },
      {
        itemCount: 1,
        key: "account-negative-members",
        limit: 1,
        truncated: true,
      },
    ]);
  });

  it("exposes per-subquery caps for shared negative coverage", async () => {
    const provider = client([]);
    vi.mocked(provider.search)
      .mockResolvedValueOnce({
        requestId: "attachments",
        rows: [
          {
            campaign: { id: "1" },
            campaignSharedSet: { sharedSet: "customers/1/sharedSets/2" },
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "members",
        rows: [
          {
            sharedCriterion: {
              criterionId: "3",
              keyword: { matchType: "EXACT", text: "blocked" },
            },
            sharedSet: {
              id: "2",
              name: "Negatives",
              resourceName: "customers/1/sharedSets/2",
            },
          },
        ],
      });

    const result = await getDetailedSharedSetNegativeKeywords(provider, {
      customerId: "1234567890",
      rowLimit: 1,
    });

    expect(result.reads).toStrictEqual([
      {
        itemCount: 1,
        key: "campaign-negative-attachments",
        limit: 1,
        truncated: true,
      },
      {
        itemCount: 1,
        key: "campaign-negative-members",
        limit: 1,
        truncated: true,
      },
    ]);
  });
});
