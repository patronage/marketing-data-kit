import { createGoogleAdsMutationPlan } from "@patronage/google-ads";
import { describe, expect, it, vi } from "vitest";

import { createGoogleAdsClient } from "../rest/index.js";
import type { GoogleAdsClient, SearchResult } from "../rest/index.js";
import type { SearchOptimizationMutationPlan } from "./validate-search-optimization.js";
import {
  buildSearchOptimizationMutationOperations,
  executeSearchOptimizationMutationPlan,
  validateSearchOptimizationPlan,
} from "./validate-search-optimization.js";

const CUSTOMER_ID = "1234567890";

type DestructivePlan = Extract<
  SearchOptimizationMutationPlan,
  {
    kind:
      | "positive-keyword-pause"
      | "positive-keyword-remove"
      | "positive-keyword-replace";
  }
>;

type ResponsiveSearchAdPlan = Extract<
  SearchOptimizationMutationPlan,
  { kind: "responsive-search-ad-update" }
>;

function clientWithSearchResults(results: SearchResult[]): GoogleAdsClient {
  return {
    mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
      mutateOperationResponses: [],
      requestId: "validate-request",
    }),
    search: vi.fn<GoogleAdsClient["search"]>().mockImplementation(async () => {
      const nextResult = results.shift();
      if (!nextResult) {
        throw new Error("Unexpected search call.");
      }
      return nextResult;
    }),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  };
}

function searchResult(rows: Record<string, unknown>[]): SearchResult {
  return { requestId: "read-request", rows };
}

function keywordRow(input?: {
  conversions?: number;
  criterionId?: string;
  matchType?: string;
  negative?: boolean;
  status?: string;
  text?: string;
}) {
  return {
    adGroup: { id: "200", status: "ENABLED" },
    adGroupCriterion: {
      criterionId: input?.criterionId ?? "300",
      keyword: {
        matchType: input?.matchType ?? "PHRASE",
        text: input?.text ?? "community help",
      },
      negative: input?.negative ?? false,
      status: input?.status ?? "ENABLED",
      type: "KEYWORD",
    },
    campaign: {
      advertisingChannelType: "SEARCH",
      id: "100",
      status: "ENABLED",
    },
    metrics: { conversions: input?.conversions ?? 0 },
  };
}

function destructivePlan(
  kind:
    | "positive-keyword-pause"
    | "positive-keyword-remove"
    | "positive-keyword-replace"
): DestructivePlan {
  const base = {
    adGroupId: "200",
    campaignId: "100",
    candidateId: `candidate-${kind}`,
    criterionId: "300",
    customerId: CUSTOMER_ID,
    expectedConversions: 0,
    expectedMatchType: "PHRASE" as const,
    expectedStatus: "ENABLED" as const,
    expectedText: "community help",
    window: { since: "2026-07-01", until: "2026-07-30" },
  };
  return kind === "positive-keyword-replace"
    ? {
        ...base,
        kind,
        replacement: { matchType: "EXACT", text: "local community help" },
      }
    : { ...base, kind };
}

function responsiveSearchAdPlan(): ResponsiveSearchAdPlan {
  return {
    adGroupId: "200",
    campaignId: "100",
    candidateId: "candidate-rsa",
    customerId: CUSTOMER_ID,
    expected: {
      descriptions: [
        { text: "Help is available in your community today." },
        { text: "Learn about local assistance and next steps." },
      ],
      headlines: [
        { text: "Community Help" },
        { text: "Local Support" },
        { pinnedField: "HEADLINE_3", text: "Get Started" },
      ],
      path1: "support",
      path2: null,
      status: "ENABLED",
    },
    kind: "responsive-search-ad-update",
    update: {
      adId: "400",
      headlines: [
        { text: "Community Help" },
        { text: "Local Support Near You" },
        { pinnedField: "HEADLINE_3", text: "Get Started" },
      ],
    },
  };
}

function responsiveSearchAdRow(
  input: {
    adId?: string;
    descriptions?: { text: string }[];
    headlines?: { pinnedField?: string; text: string }[];
    path1?: string;
    path2?: string;
    status?: string;
    type?: string;
  } = {}
) {
  return {
    adGroup: { id: "200", status: "ENABLED" },
    adGroupAd: {
      ad: {
        id: input.adId ?? "400",
        responsiveSearchAd: {
          descriptions: input.descriptions ?? [
            { text: "Help is available in your community today." },
            { text: "Learn about local assistance and next steps." },
          ],
          headlines: input.headlines ?? [
            { text: "Community Help" },
            { text: "Local Support" },
            { pinnedField: "HEADLINE_3", text: "Get Started" },
          ],
          path1: input.path1 ?? "support",
          path2: input.path2,
        },
        type: input.type ?? "RESPONSIVE_SEARCH_AD",
      },
      status: input.status ?? "ENABLED",
    },
    campaign: {
      advertisingChannelType: "SEARCH",
      id: "100",
      status: "ENABLED",
    },
  };
}

function searchTermRow(conversions: number) {
  return {
    adGroup: { id: "200", status: "ENABLED" },
    campaign: {
      advertisingChannelType: "SEARCH",
      id: "100",
      status: "ENABLED",
    },
    metrics: { conversions },
    searchTermView: { searchTerm: "unrelated jobs" },
  };
}

function campaignNegativeRow(matchType: string) {
  return {
    campaign: { id: "100" },
    campaignCriterion: {
      criterionId: "5001",
      keyword: { matchType, text: "unrelated jobs" },
      negative: true,
      status: "ENABLED",
      type: "KEYWORD",
    },
  };
}

describe("search optimization provider validation", () => {
  it("exports the exact provider payload for hosted plan materialization", () => {
    expect(
      buildSearchOptimizationMutationOperations(
        destructivePlan("positive-keyword-pause")
      )
    ).toStrictEqual([
      {
        adGroupCriterionOperation: {
          update: {
            resourceName: "customers/1234567890/adGroupCriteria/200~300",
            status: "PAUSED",
          },
          updateMask: "status",
        },
      },
    ]);
  });

  it("selects ad-group status for search-term safety checks", async () => {
    const client = clientWithSearchResults([searchResult([])]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-query-contract",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("received 0");

    const query = vi.mocked(client.search).mock.calls[0]?.[0].query;
    expect(query).toContain("ad_group.status");
  });

  it("selects an exposure metric so zero-conversion evidence is returned", async () => {
    const client = clientWithSearchResults([searchResult([])]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-zero-conversion-query",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "search-term-promotion",
        keyword: { matchType: "EXACT", text: "local tax help" },
        searchTerm: "local tax help",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("received 0");

    const query = vi.mocked(client.search).mock.calls[0]?.[0].query;
    expect(query).toContain("metrics.impressions");
  });

  it("filters the aggregate evidence window without date segmentation", async () => {
    const client = clientWithSearchResults([searchResult([])]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-window-query",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "search-term-promotion",
        keyword: { matchType: "EXACT", text: "local tax help" },
        searchTerm: "local tax help",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("received 0");

    const query = vi.mocked(client.search).mock.calls[0]?.[0].query ?? "";
    const [selectClause = ""] = query.split(" FROM ");
    expect(selectClause).not.toContain("segments.date");
    expect(query).toContain(
      "segments.date BETWEEN '2026-07-01' AND '2026-07-30'"
    );
  });

  it("selects exposure alongside conversions for keyword evidence", async () => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([keywordRow()]),
    ]);

    await validateSearchOptimizationPlan(
      client,
      destructivePlan("positive-keyword-pause")
    );

    const identityQuery = vi.mocked(client.search).mock.calls[0]?.[0].query;
    const query = vi.mocked(client.search).mock.calls[1]?.[0].query;
    expect(identityQuery).toContain("FROM ad_group_criterion");
    expect(identityQuery).not.toContain("segments.date");
    expect(query).toContain("metrics.conversions, metrics.impressions");
    expect(query).toContain("FROM keyword_view");
  });

  it("treats a missing windowed metrics row as zero after an unwindowed identity read", async () => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        destructivePlan("positive-keyword-pause")
      )
    ).resolves.toMatchObject({ validateOnly: true });
    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ partialFailure: false, validateOnly: true })
    );
  });

  it("rejects impossible calendar dates before querying the provider", async () => {
    const client = clientWithSearchResults([]);

    await expect(
      validateSearchOptimizationPlan(client, {
        ...destructivePlan("positive-keyword-pause"),
        window: { since: "2026-02-30", until: "2026-03-01" },
      })
    ).rejects.toThrow("valid calendar dates");
    expect(client.search).not.toHaveBeenCalled();
  });

  it("provider-validates an RSA update after an exact baseline read", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          adGroupAd: {
            ad: {
              id: "400",
              responsiveSearchAd: {
                descriptions: [
                  { text: "Help is available in your community today." },
                  { text: "Learn about local assistance and next steps." },
                ],
                headlines: [
                  { text: "Community Help" },
                  { text: "Local Support" },
                  { pinnedField: "HEADLINE_3", text: "Get Started" },
                ],
                path1: "support",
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
      ]),
    ]);

    const response = await validateSearchOptimizationPlan(client, {
      adGroupId: "200",
      campaignId: "100",
      candidateId: "candidate-rsa",
      customerId: CUSTOMER_ID,
      expected: {
        descriptions: [
          { text: "Help is available in your community today." },
          { text: "Learn about local assistance and next steps." },
        ],
        headlines: [
          { text: "Community Help" },
          { text: "Local Support" },
          { pinnedField: "HEADLINE_3", text: "Get Started" },
        ],
        path1: "support",
        path2: null,
        status: "ENABLED",
      },
      kind: "responsive-search-ad-update",
      update: {
        adId: "400",
        headlines: [
          { text: "Community Help" },
          { text: "Local Support Near You" },
          { pinnedField: "HEADLINE_3", text: "Get Started" },
        ],
      },
    });

    expect(response).toMatchObject({
      candidateId: "candidate-rsa",
      kind: "responsive-search-ad-update",
      validateOnly: true,
    });
    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: CUSTOMER_ID,
        partialFailure: false,
        validateOnly: true,
      })
    );
  });

  it("forces validation-only wire values despite hostile plan flags", async () => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([keywordRow()]),
    ]);
    const hostilePlan = {
      ...destructivePlan("positive-keyword-pause"),
      partialFailure: true,
      validateOnly: false,
    } as unknown as SearchOptimizationMutationPlan;

    const receipt = await validateSearchOptimizationPlan(client, hostilePlan);

    const request = vi.mocked(client.mutate).mock.calls[0]?.[0];
    expect({
      partialFailure: request?.partialFailure,
      validateOnly: request?.validateOnly,
    }).toStrictEqual({ partialFailure: false, validateOnly: true });
    expect(receipt.validateOnly).toBeTruthy();
  });

  it.each([
    [
      "wrong target",
      responsiveSearchAdRow({ adId: "401" }),
      "Responsive search ad readback returned the wrong target.",
    ],
    [
      "wrong ad type",
      responsiveSearchAdRow({ type: "EXPANDED_TEXT_AD" }),
      "Target ad is not a responsive search ad.",
    ],
    [
      "status drift",
      responsiveSearchAdRow({ status: "PAUSED" }),
      "Responsive search ad status changed since proposal review.",
    ],
    [
      "copy drift",
      responsiveSearchAdRow({ headlines: [{ text: "Changed headline" }] }),
      "Responsive search ad copy changed since proposal review.",
    ],
  ] as const)("rejects RSA %s", async (_label, row, message) => {
    const client = clientWithSearchResults([searchResult([row])]);

    await expect(
      validateSearchOptimizationPlan(client, responsiveSearchAdPlan())
    ).rejects.toThrow(message);
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("rejects an ambiguous multi-row RSA readback", async () => {
    const row = responsiveSearchAdRow();
    const client = clientWithSearchResults([searchResult([row, row])]);

    await expect(
      validateSearchOptimizationPlan(client, responsiveSearchAdPlan())
    ).rejects.toThrow("Expected exactly one responsive search ad, received 2.");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("rejects an undefined single-row RSA readback", async () => {
    const client = clientWithSearchResults([
      searchResult([undefined as unknown as Record<string, unknown>]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, responsiveSearchAdPlan())
    ).rejects.toThrow("Expected exactly one responsive search ad.");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["positive-keyword-remove", "remove"],
    ["positive-keyword-pause", "update"],
  ] as const)(
    "validates %s as one candidate-scoped operation",
    async (kind, operation) => {
      const client = clientWithSearchResults([
        searchResult([keywordRow()]),
        searchResult([keywordRow()]),
      ]);

      await validateSearchOptimizationPlan(client, destructivePlan(kind));

      const mutate = vi.mocked(client.mutate).mock.calls[0]?.[0];
      expect(mutate).toMatchObject({
        partialFailure: false,
        validateOnly: true,
      });
      expect(mutate?.operations).toHaveLength(1);
      expect(mutate?.operations[0]).toHaveProperty(
        `adGroupCriterionOperation.${operation}`
      );
    }
  );

  it("validates replacement as one remove-plus-create request after conflict readback", async () => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([keywordRow()]),
      searchResult([keywordRow({ criterionId: "300" })]),
    ]);

    await validateSearchOptimizationPlan(
      client,
      destructivePlan("positive-keyword-replace")
    );

    const mutate = vi.mocked(client.mutate).mock.calls[0]?.[0];
    expect(mutate?.operations).toHaveLength(2);
    expect(mutate?.operations[0]).toHaveProperty(
      "adGroupCriterionOperation.remove"
    );
    expect(mutate?.operations[1]).toHaveProperty(
      "adGroupCriterionOperation.create"
    );
    expect(mutate?.validateOnly).toBeTruthy();
  });

  it("validates a search-term promotion only after current evidence and conflict reads", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 2 },
          searchTermView: { searchTerm: "local tax help" },
        },
      ]),
      searchResult([]),
    ]);

    await validateSearchOptimizationPlan(client, {
      adGroupId: "200",
      campaignId: "100",
      candidateId: "candidate-promotion",
      customerId: CUSTOMER_ID,
      expectedConversions: 2,
      kind: "search-term-promotion",
      keyword: { matchType: "EXACT", text: "local tax help" },
      searchTerm: "local tax help",
      window: { since: "2026-07-01", until: "2026-07-30" },
    });

    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            adGroupCriterionOperation: expect.any(Object),
          }),
        ],
        validateOnly: true,
      })
    );
  });

  it("validates a campaign negative only after conversion, positive, and duplicate checks", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([]),
      searchResult([]),
      // #1818 wider-scope coverage reads: linked account negative-keyword
      // lists and the campaign's attached negative-keyword shared sets.
      searchResult([]),
      searchResult([]),
    ]);

    await validateSearchOptimizationPlan(client, {
      campaignId: "100",
      candidateId: "candidate-negative",
      customerId: CUSTOMER_ID,
      expectedConversions: 0,
      kind: "campaign-negative-keyword-add",
      keyword: { matchType: "PHRASE", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: { since: "2026-07-01", until: "2026-07-30" },
    });

    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            campaignCriterionOperation: expect.any(Object),
          }),
        ],
        validateOnly: true,
      })
    );
    expect(vi.mocked(client.search).mock.calls[1]?.[0].query).toContain(
      "FROM ad_group_criterion"
    );
  });

  it("refuses a campaign negative for a converted search term", async () => {
    const client = clientWithSearchResults([searchResult([searchTermRow(1)])]);

    await expect(
      validateSearchOptimizationPlan(client, {
        campaignId: "100",
        candidateId: "candidate-converted-campaign-negative",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "campaign-negative-keyword-add",
        keyword: { matchType: "PHRASE", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("Refusing to negate a converted search term.");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("preserves ad-group scope when validating a negative keyword", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([]),
      // #1818 wider-scope coverage reads: campaign criteria, the account's
      // linked negative-keyword lists, and the campaign's shared sets.
      searchResult([]),
      searchResult([]),
      searchResult([]),
    ]);

    await validateSearchOptimizationPlan(client, {
      adGroupId: "200",
      campaignId: "100",
      candidateId: "candidate-ad-group-negative",
      customerId: CUSTOMER_ID,
      expectedConversions: 0,
      kind: "ad-group-negative-keyword-add",
      keyword: { matchType: "EXACT", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: { since: "2026-07-01", until: "2026-07-30" },
    });

    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operations: [
          {
            adGroupCriterionOperation: {
              create: {
                adGroup: `customers/${CUSTOMER_ID}/adGroups/200`,
                keyword: { matchType: "EXACT", text: "unrelated jobs" },
                negative: true,
              },
            },
          },
        ],
        validateOnly: true,
      })
    );
  });

  it("refuses an ad-group negative for a converted search term", async () => {
    const client = clientWithSearchResults([searchResult([searchTermRow(1)])]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-converted-ad-group-negative",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("Refusing to negate a converted ad-group search term.");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("fails closed when an ad-group negative already exists", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([
        keywordRow({
          matchType: "EXACT",
          negative: true,
          text: "unrelated jobs",
        }),
      ]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-ad-group-negative",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("already exists");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("reads negative coverage from the criterion inventory", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([]),
      // #1818 wider-scope coverage reads: campaign criteria, the account's
      // linked negative-keyword lists, and the campaign's shared sets.
      searchResult([]),
      searchResult([]),
      searchResult([]),
    ]);

    await validateSearchOptimizationPlan(client, {
      adGroupId: "200",
      campaignId: "100",
      candidateId: "candidate-criterion-inventory",
      customerId: CUSTOMER_ID,
      expectedConversions: 0,
      kind: "ad-group-negative-keyword-add",
      keyword: { matchType: "EXACT", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: { since: "2026-07-01", until: "2026-07-30" },
    });

    const query = vi.mocked(client.search).mock.calls[1]?.[0].query;
    expect(query).toContain("FROM ad_group_criterion");
    expect(query).toContain("ad_group_criterion.type = 'KEYWORD'");
    expect(query).not.toContain("FROM keyword_view");
  });

  // #1818: a term already excluded at a wider scope makes the add redundant.
  // Each refusal names the scope so the operator sees why it was refused.
  const searchTermMatch = () =>
    searchResult([
      {
        adGroup: { id: "200", status: "ENABLED" },
        campaign: {
          advertisingChannelType: "SEARCH",
          id: "100",
          status: "ENABLED",
        },
        metrics: { conversions: 0 },
        searchTermView: { searchTerm: "unrelated jobs" },
      },
    ]);

  const accountLinkRow = () => ({
    customerNegativeCriterion: {
      id: "601",
      negativeKeywordList: {
        sharedSet: `customers/${CUSTOMER_ID}/sharedSets/901`,
      },
      type: "NEGATIVE_KEYWORD_LIST",
    },
  });

  const sharedSetMemberRow = (sharedSetId: string, matchType: string) => ({
    sharedCriterion: {
      criterionId: "7001",
      keyword: { matchType, text: "unrelated jobs" },
      type: "KEYWORD",
    },
    sharedSet: {
      id: sharedSetId,
      name: "Exclusions",
      resourceName: `customers/${CUSTOMER_ID}/sharedSets/${sharedSetId}`,
      status: "ENABLED",
      type: "NEGATIVE_KEYWORDS",
    },
  });

  const campaignSharedSetRow = () => ({
    campaign: { id: "100" },
    campaignSharedSet: {
      sharedSet: `customers/${CUSTOMER_ID}/sharedSets/902`,
      status: "ENABLED",
    },
    sharedSet: {
      id: "902",
      name: "Exclusions",
      resourceName: `customers/${CUSTOMER_ID}/sharedSets/902`,
      status: "ENABLED",
      type: "NEGATIVE_KEYWORDS",
    },
  });

  const adGroupNegativePlan = (candidateId: string) =>
    ({
      adGroupId: "200",
      campaignId: "100",
      candidateId,
      customerId: CUSTOMER_ID,
      expectedConversions: 0,
      kind: "ad-group-negative-keyword-add",
      keyword: { matchType: "EXACT", text: "unrelated jobs" },
      searchTerm: "unrelated jobs",
      window: { since: "2026-07-01", until: "2026-07-30" },
    }) as const;

  it("refuses an ad-group negative already excluded at campaign scope", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([campaignNegativeRow("EXACT")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-campaign-covered")
      )
    ).rejects.toThrow("already excluded at campaign scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses an ad-group negative already excluded at account scope", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([]),
      searchResult([accountLinkRow()]),
      searchResult([sharedSetMemberRow("901", "BROAD")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-account-covered")
      )
    ).rejects.toThrow("already excluded at account scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses an ad-group negative already excluded at shared-set scope", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([]),
      searchResult([]),
      searchResult([campaignSharedSetRow()]),
      searchResult([sharedSetMemberRow("902", "EXACT")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-shared-set-covered")
      )
    ).rejects.toThrow("already excluded at shared-set scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses an ad-group negative a PHRASE campaign negative already excludes", async () => {
    // Coverage is not text-and-match-type equality: a PHRASE negative at a
    // wider scope already excludes the term an EXACT add would target, so the
    // add is redundant and must be refused (#1818).
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([campaignNegativeRow("PHRASE")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-phrase-covered")
      )
    ).rejects.toThrow("already excluded at campaign scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses an ad-group negative when wider-scope coverage has an unrecognized match type", async () => {
    // An unclassifiable coverage row must fail closed at the mutation-time
    // belt, not be silently dropped (#1818).
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([
        {
          campaign: { id: "100" },
          campaignCriterion: {
            criterionId: "5004",
            // Token-reordered, so only the BROAD rule matches "unrelated jobs".
            keyword: { matchType: "UNSPECIFIED", text: "jobs unrelated" },
            negative: true,
            status: "ENABLED",
            type: "KEYWORD",
          },
        },
      ]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-unknown-coverage-match-type")
      )
    ).rejects.toThrow("already excluded at campaign scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("allows an ad-group negative when no wider-scope negative matches the search term", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([
        {
          campaign: { id: "100" },
          campaignCriterion: {
            criterionId: "5003",
            keyword: { matchType: "EXACT", text: "unrelated something else" },
            negative: true,
            status: "ENABLED",
            type: "KEYWORD",
          },
        },
      ]),
      searchResult([]),
      searchResult([]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        adGroupNegativePlan("candidate-wider-scope-does-not-match")
      )
    ).resolves.toMatchObject({ validateOnly: true });
  });

  it("refuses a campaign negative already excluded at account scope", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([]),
      searchResult([accountLinkRow()]),
      searchResult([sharedSetMemberRow("901", "PHRASE")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        campaignId: "100",
        candidateId: "candidate-campaign-account-covered",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "campaign-negative-keyword-add",
        keyword: { matchType: "PHRASE", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("already excluded at account scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses a campaign negative already excluded at shared-set scope", async () => {
    const client = clientWithSearchResults([
      searchTermMatch(),
      searchResult([]),
      searchResult([]),
      searchResult([]),
      searchResult([campaignSharedSetRow()]),
      searchResult([sharedSetMemberRow("902", "PHRASE")]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        campaignId: "100",
        candidateId: "candidate-campaign-shared-set-covered",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "campaign-negative-keyword-add",
        keyword: { matchType: "PHRASE", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("already excluded at shared-set scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  // The existing EXACT negative shares the plan's keyword text but does not
  // exclude the longer source search term, so the PHRASE add is neither a
  // duplicate nor redundant coverage.
  it("does not treat a different negative match type as a duplicate", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs near me" },
        },
      ]),
      searchResult([
        keywordRow({
          matchType: "EXACT",
          negative: true,
          text: "unrelated jobs",
        }),
      ]),
      // #1818 wider-scope coverage reads: campaign criteria, the account's
      // linked negative-keyword lists, and the campaign's shared sets.
      searchResult([]),
      searchResult([]),
      searchResult([]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-distinct-match-type",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "PHRASE", text: "unrelated jobs" },
        searchTerm: "unrelated jobs near me",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).resolves.toMatchObject({ validateOnly: true });
  });

  // #1818: the narrowest scope is where every proposal lands, so its own
  // coverage check cannot be weaker than the wider-scope ones. An existing
  // ad-group BROAD negative already excludes the term the EXACT add targets.
  it("refuses an ad-group negative already excluded by a wider ad-group negative", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([
        keywordRow({ matchType: "BROAD", negative: true, text: "jobs" }),
      ]),
      searchResult([]),
      searchResult([]),
      searchResult([]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-ad-group-scope-covered",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("already excluded at ad-group scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("refuses a campaign negative already excluded by a wider campaign negative", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([]),
      searchResult([
        {
          campaign: { id: "100" },
          campaignCriterion: {
            criterionId: "5002",
            keyword: { matchType: "BROAD", text: "jobs" },
            negative: true,
            status: "ENABLED",
            type: "KEYWORD",
          },
        },
      ]),
      searchResult([]),
      searchResult([]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        campaignId: "100",
        candidateId: "candidate-campaign-scope-covered",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "campaign-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("already excluded at campaign scope");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  // A manager-owned shared set attached to the campaign returns no members to
  // this customer. Treating that as an empty list would approve an add the
  // list already covers (#1818).
  it("refuses when an attached shared set has no readable members", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200", status: "ENABLED" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "unrelated jobs" },
        },
      ]),
      searchResult([]),
      searchResult([]),
      searchResult([]),
      searchResult([
        {
          campaign: { id: "100" },
          campaignSharedSet: {
            sharedSet: `customers/${CUSTOMER_ID}/sharedSets/999`,
            status: "ENABLED",
          },
        },
      ]),
      searchResult([
        {
          sharedCriterion: {
            criterionId: "7001",
            keyword: { matchType: "PHRASE", text: "unrelated jobs" },
            type: "KEYWORD",
          },
          sharedSet: {
            id: "902",
            name: "Exclusions",
            resourceName: `customers/${CUSTOMER_ID}/sharedSets/902`,
            status: "ENABLED",
            type: "NEGATIVE_KEYWORDS",
          },
        },
      ]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        adGroupId: "200",
        campaignId: "100",
        candidateId: "candidate-unresolved-shared-set",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "ad-group-negative-keyword-add",
        keyword: { matchType: "EXACT", text: "unrelated jobs" },
        searchTerm: "unrelated jobs",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("shared set members could not be read");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("fails closed before mutate when destructive conversion evidence changed", async () => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([keywordRow({ conversions: 1 })]),
    ]);

    await expect(
      validateSearchOptimizationPlan(
        client,
        destructivePlan("positive-keyword-remove")
      )
    ).rejects.toThrow("conversion evidence changed");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["text", { text: "different keyword" }],
    ["match-type", { matchType: "EXACT" }],
    ["status", { status: "PAUSED" }],
  ] as const)(
    "rejects positive-keyword %s drift",
    async (_label, rowOverrides) => {
      const client = clientWithSearchResults([
        searchResult([keywordRow(rowOverrides)]),
      ]);

      await expect(
        validateSearchOptimizationPlan(
          client,
          destructivePlan("positive-keyword-pause")
        )
      ).rejects.toThrow(
        "Positive keyword identity changed since proposal review."
      );
      expect(client.mutate).not.toHaveBeenCalled();
    }
  );

  it.each([
    "positive-keyword-pause",
    "positive-keyword-remove",
    "positive-keyword-replace",
  ] as const)("refuses %s for a converted positive keyword", async (kind) => {
    const client = clientWithSearchResults([
      searchResult([keywordRow()]),
      searchResult([keywordRow({ conversions: 1 })]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        ...destructivePlan(kind),
        expectedConversions: 1,
      })
    ).rejects.toThrow(
      "Refusing a destructive change to a converted positive keyword."
    );
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("fails closed before mutate on negative-positive conflict", async () => {
    const client = clientWithSearchResults([
      searchResult([
        {
          adGroup: { id: "200" },
          campaign: {
            advertisingChannelType: "SEARCH",
            id: "100",
            status: "ENABLED",
          },
          metrics: { conversions: 0 },
          searchTermView: { searchTerm: "community help" },
        },
      ]),
      searchResult([keywordRow({ text: "community help" })]),
    ]);

    await expect(
      validateSearchOptimizationPlan(client, {
        campaignId: "100",
        candidateId: "candidate-negative",
        customerId: CUSTOMER_ID,
        expectedConversions: 0,
        kind: "campaign-negative-keyword-add",
        keyword: { matchType: "PHRASE", text: "community help" },
        searchTerm: "community help",
        window: { since: "2026-07-01", until: "2026-07-30" },
      })
    ).rejects.toThrow("conflicts with an existing positive keyword");
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("rejects non-numeric provider identity before any provider call", async () => {
    const client = clientWithSearchResults([]);
    const plan = destructivePlan("positive-keyword-pause");

    await expect(
      validateSearchOptimizationPlan(client, {
        ...plan,
        campaignId: "campaign-100",
      })
    ).rejects.toThrow("campaignId must contain only digits");
    expect(client.search).not.toHaveBeenCalled();
    expect(client.mutate).not.toHaveBeenCalled();
  });

  it("rejects an injected execute mode before any provider call", async () => {
    const client = clientWithSearchResults([]);
    const plan = {
      ...destructivePlan("positive-keyword-pause"),
      mode: "execute",
    } as unknown as SearchOptimizationMutationPlan;

    await expect(validateSearchOptimizationPlan(client, plan)).rejects.toThrow(
      "does not accept a mode"
    );
    expect(client.search).not.toHaveBeenCalled();
    expect(client.mutate).not.toHaveBeenCalled();
  });
});

// Synthetic identities shaped like a live v24 RSA update (#2043).
const EXECUTION_CUSTOMER_ID = "1234567890";
const EXECUTION_AD_GROUP_ID = "197500000001";
const EXECUTION_AD_ID = "818900000001";
const EXECUTION_AD_RESOURCE = `customers/${EXECUTION_CUSTOMER_ID}/ads/${EXECUTION_AD_ID}`;
const EXECUTION_AD_GROUP_AD_RESOURCE = `customers/${EXECUTION_CUSTOMER_ID}/adGroupAds/${EXECUTION_AD_GROUP_ID}~${EXECUTION_AD_ID}`;

const executionHeadlines = [
  { pinnedField: "HEADLINE_1" as const, text: "Community Help" },
  { text: "Local Support Near You" },
  { text: "Get Started Today" },
];
const executionDescriptions = [
  { text: "Help is available in your community today." },
  { text: "Learn about local assistance and next steps." },
];

function executionPlan(): ResponsiveSearchAdPlan {
  return {
    adGroupId: EXECUTION_AD_GROUP_ID,
    campaignId: "100",
    candidateId: "candidate-rsa-execution",
    customerId: EXECUTION_CUSTOMER_ID,
    ensureEnabled: true,
    expected: {
      descriptions: [
        { text: "Help is available in your community." },
        { text: "Learn about local assistance." },
      ],
      headlines: [
        { pinnedField: "HEADLINE_1", text: "Community Help" },
        { text: "Local Support" },
        { text: "Get Started" },
      ],
      path1: "support",
      path2: null,
      status: "PAUSED",
    },
    kind: "responsive-search-ad-update",
    update: {
      adId: EXECUTION_AD_ID,
      descriptions: executionDescriptions,
      headlines: executionHeadlines,
    },
  };
}

/** Live v24 AdTextAsset reads carry output-only fields the update never sent. */
function servedTextAssets(
  assets: { pinnedField?: string; text: string }[]
): Record<string, unknown>[] {
  return assets.map((asset) => ({
    ...asset,
    assetPerformanceLabel: "PENDING",
    policySummaryInfo: {
      approvalStatus: "UNKNOWN",
      reviewStatus: "REVIEW_IN_PROGRESS",
    },
  }));
}

function providerResponse(body: unknown, requestId: string): Response {
  return Response.json(body, {
    headers: { "content-type": "application/json", "request-id": requestId },
    status: 200,
  });
}

/** Wire-level Google Ads REST fake: preflight, validate, execute, read-back. */
function executionFetch(
  appliedHeadlines: { pinnedField?: string; text: string }[]
) {
  const plan = executionPlan();
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (String(url).endsWith("googleAds:mutate")) {
      return body.validateOnly === true
        ? providerResponse({}, "validate-request")
        : providerResponse(
            {
              mutateOperationResponses: [
                { adResult: { resourceName: EXECUTION_AD_RESOURCE } },
                {
                  adGroupAdResult: {
                    resourceName: EXECUTION_AD_GROUP_AD_RESOURCE,
                  },
                },
              ],
            },
            "execute-request"
          );
    }
    const query = String(body.query);
    if (
      query.includes(
        `WHERE ad_group_ad.ad.resource_name = '${EXECUTION_AD_RESOURCE}'`
      )
    ) {
      return providerResponse(
        {
          results: [
            {
              adGroupAd: {
                ad: {
                  resourceName: EXECUTION_AD_RESOURCE,
                  responsiveSearchAd: {
                    descriptions: servedTextAssets(executionDescriptions),
                    headlines: servedTextAssets(appliedHeadlines),
                    path1: "support",
                  },
                },
                resourceName: EXECUTION_AD_GROUP_AD_RESOURCE,
                status: "ENABLED",
              },
            },
          ],
        },
        "readback-ad-request"
      );
    }
    if (
      query.includes(
        `WHERE ad_group_ad.resource_name = '${EXECUTION_AD_GROUP_AD_RESOURCE}'`
      )
    ) {
      return providerResponse(
        {
          results: [
            {
              adGroupAd: {
                resourceName: EXECUTION_AD_GROUP_AD_RESOURCE,
                status: "ENABLED",
              },
            },
          ],
        },
        "readback-association-request"
      );
    }
    return providerResponse(
      {
        results: [
          {
            adGroup: { id: plan.adGroupId, status: "ENABLED" },
            adGroupAd: {
              ad: {
                id: EXECUTION_AD_ID,
                responsiveSearchAd: {
                  descriptions: servedTextAssets(plan.expected.descriptions),
                  headlines: servedTextAssets(plan.expected.headlines),
                  path1: "support",
                },
                type: "RESPONSIVE_SEARCH_AD",
              },
              status: "PAUSED",
            },
            campaign: {
              advertisingChannelType: "SEARCH",
              id: plan.campaignId,
              status: "ENABLED",
            },
          },
        ],
      },
      "preflight-request"
    );
  });
}

async function executeRsaUpdate(
  appliedHeadlines: { pinnedField?: string; text: string }[]
) {
  const expected = executionPlan();
  const plan = await createGoogleAdsMutationPlan({
    operations: [
      {
        kind: "rsa-bundle",
        request: {
          method: "googleAds:mutate",
          operations: buildSearchOptimizationMutationOperations(
            expected
          ) as never,
          partialFailure: false,
        },
      },
    ],
    schemaVersion: "google-ads-mutation-plan.v1",
    source: {
      evidenceSnapshotFingerprint: `sha256:${"1".repeat(64)}`,
      reviewedProposalFingerprint: `sha256:${"2".repeat(64)}`,
    },
    targetAccount: { customerId: EXECUTION_CUSTOMER_ID },
  });
  return executeSearchOptimizationMutationPlan({
    approvalReference: "approval-rsa-execution",
    approvedFingerprint: plan.fingerprint,
    beforeExecute: async () => {},
    client: createGoogleAdsClient({
      auth: { getAccessToken: async () => "synthetic-access-token" },
      fetch: executionFetch(appliedHeadlines),
    }),
    expected,
    plan,
  });
}

describe("search optimization execution read-back", () => {
  it("verifies an applied RSA update despite output-only served asset fields", async () => {
    const receipt = await executeRsaUpdate(executionHeadlines);

    expect(
      receipt.steps.find((step) => step.key === "execution")?.failureDetail
    ).toBeUndefined();
    expect(receipt.verification?.status).toBe("succeeded");
    expect(
      receipt.verification?.resources.map(({ requestId, resourceName }) => ({
        requestId,
        resourceName,
      }))
    ).toStrictEqual([
      { requestId: "readback-ad-request", resourceName: EXECUTION_AD_RESOURCE },
      {
        requestId: "readback-association-request",
        resourceName: EXECUTION_AD_GROUP_AD_RESOURCE,
      },
    ]);
  });

  it("stays unverified when an applied headline differs and keeps the read evidence", async () => {
    const receipt = await executeRsaUpdate(
      executionHeadlines.map((headline, index) =>
        index === 1 ? { text: "A Different Served Headline" } : headline
      )
    );

    expect(receipt.verification?.status).toBe("ambiguous");
    expect(
      receipt.steps.find((step) => step.key === "execution")?.failureDetail
    ).toBe("Applied RSA state differs.");
    expect(
      receipt.verification?.resources.map(({ resourceName }) => resourceName)
    ).toStrictEqual([EXECUTION_AD_RESOURCE]);
  });
});
