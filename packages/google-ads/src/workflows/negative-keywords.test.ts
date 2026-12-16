import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  addAdGroupNegativeKeywords,
  negativeBlocksKeyword,
  addCampaignNegativeKeywords,
  buildAdGroupNegativeKeywordOperations,
  buildCampaignNegativeKeywordOperations,
  MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST,
} from "./negative-keywords.js";

function buildUniqueKeywords(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    matchType: index % 2 === 0 ? ("PHRASE" as const) : ("EXACT" as const),
    text: `synthetic term ${index}`,
  }));
}

function createMutateClient() {
  return {
    mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
      mutateOperationResponses: [],
      requestId: "req",
    }),
    search: vi.fn<GoogleAdsClient["search"]>(),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  };
}

describe("campaign negative keyword workflow", () => {
  it("builds create operations for campaign-level negative keywords", () => {
    expect(
      buildCampaignNegativeKeywordOperations({
        campaignId: "111",
        customerId: "123-456-7890",
        keywords: [
          { matchType: "PHRASE", text: "bad query" },
          { matchType: "EXACT", text: "irrelevant term" },
        ],
      })
    ).toStrictEqual([
      {
        campaignCriterionOperation: {
          create: {
            campaign: "customers/1234567890/campaigns/111",
            keyword: {
              matchType: "PHRASE",
              text: "bad query",
            },
            negative: true,
          },
        },
      },
      {
        campaignCriterionOperation: {
          create: {
            campaign: "customers/1234567890/campaigns/111",
            keyword: {
              matchType: "EXACT",
              text: "irrelevant term",
            },
            negative: true,
          },
        },
      },
    ]);
  });

  it("fails locally for unsafe or ambiguous keyword inputs", () => {
    expect(() =>
      buildCampaignNegativeKeywordOperations({
        campaignId: "111",
        customerId: "1234567890",
        keywords: [{ matchType: "PHRASE", text: "" }],
      })
    ).toThrow("keyword text");

    expect(() =>
      buildCampaignNegativeKeywordOperations({
        campaignId: "111",
        customerId: "1234567890",
        keywords: [
          { matchType: "PHRASE", text: "duplicate" },
          { matchType: "PHRASE", text: " duplicate " },
        ],
      })
    ).toThrow("duplicate");

    expect(() =>
      buildCampaignNegativeKeywordOperations({
        campaignId: "not-a-number",
        customerId: "1234567890",
        keywords: [{ matchType: "PHRASE", text: "valid" }],
      })
    ).toThrow("campaignId");
  });

  it("rejects empty batches before building operations", () => {
    expect(() =>
      buildCampaignNegativeKeywordOperations({
        campaignId: "111",
        customerId: "1234567890",
        keywords: [],
      })
    ).toThrow("At least one negative keyword");
  });

  it("accepts a batch exactly at the per-request cap with match semantics intact", () => {
    const operations = buildCampaignNegativeKeywordOperations({
      campaignId: "111",
      customerId: "1234567890",
      keywords: buildUniqueKeywords(MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST),
    });

    expect(operations).toHaveLength(MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST);
    expect(operations[0]).toStrictEqual({
      campaignCriterionOperation: {
        create: {
          campaign: "customers/1234567890/campaigns/111",
          keyword: { matchType: "PHRASE", text: "synthetic term 0" },
          negative: true,
        },
      },
    });
    expect(operations.at(-1)).toStrictEqual({
      campaignCriterionOperation: {
        create: {
          campaign: "customers/1234567890/campaigns/111",
          keyword: {
            matchType: "EXACT",
            text: `synthetic term ${MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST - 1}`,
          },
          negative: true,
        },
      },
    });
  });

  it("rejects oversized batches before any provider call in either mode", async () => {
    const client = createMutateClient();
    const keywords = buildUniqueKeywords(
      MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST + 1
    );
    const expectedMessage = `at most ${MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST}`;

    expect(() =>
      buildCampaignNegativeKeywordOperations({
        campaignId: "111",
        customerId: "1234567890",
        keywords,
      })
    ).toThrow(expectedMessage);

    await expect(
      addCampaignNegativeKeywords(client, {
        campaignId: "111",
        customerId: "1234567890",
        keywords,
      })
    ).rejects.toThrow(expectedMessage);

    await expect(
      addCampaignNegativeKeywords(client, {
        campaignId: "111",
        customerId: "1234567890",
        keywords,
        mode: "execute",
      })
    ).rejects.toThrow(expectedMessage);

    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("defaults typed writes to validation mode and requires explicit execution", async () => {
    const client = createMutateClient();

    await addCampaignNegativeKeywords(client, {
      campaignId: "111",
      customerId: "1234567890",
      keywords: [{ matchType: "PHRASE", text: "bad query" }],
    });

    expect(client.mutate).toHaveBeenLastCalledWith({
      customerId: "1234567890",
      operations: expect.any(Array),
      validateOnly: true,
    });

    await addCampaignNegativeKeywords(client, {
      campaignId: "111",
      customerId: "1234567890",
      keywords: [{ matchType: "PHRASE", text: "bad query" }],
      mode: "execute",
    });

    expect(client.mutate).toHaveBeenLastCalledWith({
      customerId: "1234567890",
      operations: expect.any(Array),
      validateOnly: false,
    });
  });
});

function buildAdGroupNegatives(
  adGroupId: string,
  keywords: { matchType: "EXACT" | "PHRASE"; text: string }[]
) {
  return () =>
    buildAdGroupNegativeKeywordOperations({
      adGroupId,
      customerId: "1234567890",
      keywords,
    });
}

describe("ad group negative keywords", () => {
  it("builds negative criteria scoped to one existing ad group", () => {
    expect(
      buildAdGroupNegativeKeywordOperations({
        adGroupId: "789",
        customerId: "123-456-7890",
        keywords: [
          { matchType: "PHRASE", text: " web hosting " },
          { matchType: "EXACT", text: "email" },
        ],
      })
    ).toStrictEqual([
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: "customers/1234567890/adGroups/789",
            keyword: { matchType: "PHRASE", text: "web hosting" },
            negative: true,
          },
        },
      },
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: "customers/1234567890/adGroups/789",
            keyword: { matchType: "EXACT", text: "email" },
            negative: true,
          },
        },
      },
    ]);
  });

  it("applies the same local checks as campaign negatives", () => {
    expect(
      buildAdGroupNegatives("abc", [{ matchType: "PHRASE", text: "x" }])
    ).toThrow("adGroupId");
    expect(buildAdGroupNegatives("789", [])).toThrow(
      "At least one negative keyword"
    );
    expect(
      buildAdGroupNegatives("789", [
        { matchType: "PHRASE", text: "email" },
        { matchType: "PHRASE", text: "Email" },
      ])
    ).toThrow("duplicate negative keyword");
    expect(
      buildAdGroupNegatives("789", [
        { matchType: "BROAD" as "PHRASE", text: "email" },
      ])
    ).toThrow("Unsupported negative keyword matchType");
    expect(
      buildAdGroupNegatives(
        "789",
        buildUniqueKeywords(MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST + 1)
      )
    ).toThrow("Too many negative keywords");
  });

  it("validates only unless execute mode is explicit, after reading the live ad group", async () => {
    const { client, mutate, search } = liveAdGroupClient();
    const input = {
      adGroupId: "789",
      customerId: "1234567890",
      expectedAdGroupName: "Migration",
      keywords: [{ matchType: "PHRASE" as const, text: "email" }],
    };

    await addAdGroupNegativeKeywords(client, input);
    await addAdGroupNegativeKeywords(client, { ...input, mode: "execute" });

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(search.mock.calls[0]?.[0].query).toContain("ad_group.id = 789");
  });

  it.each([
    ["missing", { adGroup: null }, "not found or is removed"],
    [
      "removed",
      { adGroup: { name: "Migration", status: "REMOVED" } },
      "not found or is removed",
    ],
    [
      "named differently",
      { adGroup: { name: "Payload", status: "PAUSED" } },
      'not "Migration"',
    ],
  ] as const)(
    "refuses an ad group that is %s, before any mutate",
    async (_case, live, message) => {
      const { client, mutate } = liveAdGroupClient(live);
      await expect(
        addAdGroupNegativeKeywords(client, {
          adGroupId: "789",
          customerId: "1234567890",
          expectedAdGroupName: "Migration",
          keywords: [{ matchType: "PHRASE", text: "email" }],
          mode: "execute",
        })
      ).rejects.toThrow(message);
      expect(mutate).not.toHaveBeenCalled();
    }
  );

  it("refuses a negative that would block one of the ad group's own keywords, read across pages", async () => {
    const { client, mutate } = liveAdGroupClient({
      keywordPages: [
        ["wordpress migration service"],
        ["website migration service"],
      ],
    });

    await expect(
      addAdGroupNegativeKeywords(client, {
        adGroupId: "789",
        customerId: "1234567890",
        keywords: [{ matchType: "PHRASE", text: "website migration" }],
        mode: "execute",
      })
    ).rejects.toThrow('own keyword "website migration service"');
    expect(mutate).not.toHaveBeenCalled();
  });
});

function liveAdGroupClient(
  live: {
    adGroup?: { name: string; status: string } | null;
    keywordPages?: string[][];
  } = {}
) {
  const adGroup =
    live.adGroup === undefined
      ? { name: "Migration", status: "PAUSED" }
      : live.adGroup;
  const pages = live.keywordPages ?? [["wordpress migration service"]];
  const mutate = vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
    mutateOperationResponses: [],
    requestId: "req",
  });
  const search = vi
    .fn<GoogleAdsClient["search"]>()
    .mockImplementation(async ({ pageToken, query }) => {
      if (query.includes("FROM ad_group ")) {
        return {
          requestId: "search",
          rows: adGroup ? [{ adGroup }] : [],
        } as Awaited<ReturnType<GoogleAdsClient["search"]>>;
      }
      const page = pageToken === undefined ? 0 : Number(pageToken);
      return {
        requestId: "search",
        rows: (pages[page] ?? []).map((text) => ({
          adGroupCriterion: { keyword: { text } },
        })),
        ...(page + 1 < pages.length ? { nextPageToken: String(page + 1) } : {}),
      } as Awaited<ReturnType<GoogleAdsClient["search"]>>;
    });
  return {
    client: {
      mutate,
      search,
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    } as unknown as GoogleAdsClient,
    mutate,
    search,
  };
}

describe(negativeBlocksKeyword, () => {
  it.each([
    [
      { matchType: "PHRASE", text: "hosting" },
      "wordpress hosting migration",
      true,
    ],
    [
      { matchType: "PHRASE", text: "host" },
      "wordpress hosting migration",
      false,
    ],
    [
      { matchType: "PHRASE", text: "migration service" },
      "wordpress migration service",
      true,
    ],
    [
      { matchType: "PHRASE", text: "service migration" },
      "wordpress migration service",
      false,
    ],
    [
      { matchType: "EXACT", text: "wordpress migration" },
      "Wordpress  Migration",
      true,
    ],
    [
      { matchType: "EXACT", text: "wordpress migration" },
      "wordpress migration service",
      false,
    ],
  ] as const)("%o blocks %s: %s", (negative, keyword, blocks) => {
    expect(negativeBlocksKeyword(negative, keyword)).toBe(blocks);
  });
});
