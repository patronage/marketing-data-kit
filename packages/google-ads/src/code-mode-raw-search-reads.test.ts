import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  classifyGoogleCodeModeError,
  googleCodeModeInventory,
} from "./code-mode.js";
import { createGoogleAdsClient } from "./index.js";

// The reads that replaced raw GAQL search for data no report reached
// (#3124): each is scoped to the connected customer, checks every row's
// owner, refuses with the page's request id, and caps its rows.

const CUSTOMER_ID = "7000000001";
const FOREIGN_ID = "7000000002";
const MANAGER_ID = "7000000009";
const RANGE = { since: "2026-12-01", until: "2026-12-09" };

const NEW_READS = [
  "getAdInventory",
  "getAdPerformance",
  "getConversionActions",
  "getDailyPerformance",
  "getKeywordInventory",
  "getRecommendations",
] as const;
type NewRead = (typeof NEW_READS)[number];
type ReadName = NewRead | "getAdPolicyDiagnostics" | "getChangeEvents";

function read(name: ReadName) {
  const method = googleCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return method;
}

/** Answers each search in turn; records every GAQL query. */
function google(...replies: Response[]) {
  const queries: string[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body)) as { query?: string };
    if (body.query) {
      queries.push(body.query);
    }
    const reply = replies.shift();
    if (!reply) {
      throw new Error(`Unexpected request to ${String(url)}`);
    }
    return reply;
  });
  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "synthetic-access" },
    fetch: transport,
  });
  return { client, queries };
}

// Every resource collection these fixtures name, so a new one must be
// reviewed against the read walker's filtered collections (last tests).
const fixtureCollections = new Set<string>();
const COLLECTION = /customers\/\d+\/(?<collection>[A-Za-z]+)\//gu;
const traced = (
  results: unknown[],
  requestId: string,
  nextPageToken?: string
) => {
  for (const match of JSON.stringify(results).matchAll(COLLECTION)) {
    fixtureCollections.add(match.groups?.collection ?? "");
  }
  return Response.json(
    { results, ...(nextPageToken ? { nextPageToken } : {}) },
    { headers: { "request-id": requestId } }
  );
};
const customerLookup = () =>
  traced([{ customer: { id: CUSTOMER_ID } }], "trace-customer");
const campaignLookup = (campaignId: string) =>
  traced(
    [{ campaign: { id: campaignId }, customer: { id: CUSTOMER_ID } }],
    "trace-campaign"
  );
const adGroupLookup = (adGroupId: string) =>
  traced(
    [
      {
        adGroup: {
          id: adGroupId,
          resourceName: `customers/${CUSTOMER_ID}/adGroups/${adGroupId}`,
        },
        campaign: { id: "401" },
        customer: { id: CUSTOMER_ID },
      },
    ],
    "trace-ad-group"
  );

const campaign = (campaignId = "401", customer = CUSTOMER_ID) => ({
  id: campaignId,
  name: "Synthetic campaign",
  resourceName: `customers/${customer}/campaigns/${campaignId}`,
  status: "ENABLED",
});
const adGroup = (adGroupId = "501") => ({
  id: adGroupId,
  name: "Synthetic ad group",
  resourceName: `customers/${CUSTOMER_ID}/adGroups/${adGroupId}`,
  status: "ENABLED",
});
const metrics = {
  averageCpc: "500000",
  clicks: "4",
  conversions: 1,
  conversionsValue: 25,
  costMicros: "2000000",
  ctr: 0.4,
  impressions: "10",
};

const run = (
  name: ReadName,
  input: unknown,
  client: ReturnType<typeof google>["client"]
) =>
  read(name)
    .prepare(input)
    .run(client, CUSTOMER_ID, new AbortController().signal);

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
    return "succeeded";
  } catch (error) {
    return classifyGoogleCodeModeError(error);
  }
}

describe("the reads that replaced raw search", () => {
  it.each(NEW_READS)("%s is a typed read", (name) => {
    expect(read(name).rwClass).toBe("read");
  });
});

describe("getConversionActions", () => {
  const action = (actionId: string, extra: Record<string, unknown> = {}) => ({
    conversionAction: {
      attributionModelSettings: { attributionModel: "GOOGLE_ADS_LAST_CLICK" },
      category: "SUBMIT_LEAD_FORM",
      countingType: "ONE_PER_CLICK",
      id: actionId,
      includeInConversionsMetric: true,
      name: `Synthetic action ${actionId}`,
      origin: "WEBSITE",
      primaryForGoal: true,
      resourceName: `customers/${CUSTOMER_ID}/conversionActions/${actionId}`,
      status: "ENABLED",
      type: "WEBPAGE",
      ...extra,
    },
    metrics: { conversionLastConversionDate: "2026-12-08" },
  });

  it("binds the package reader, capped one past the limit, and keeps the manager out", async () => {
    const { client, queries } = google(
      customerLookup(),
      traced(
        [
          action("801"),
          action("802", { ownerCustomer: `customers/${MANAGER_ID}` }),
          action("803"),
        ],
        "trace-actions"
      )
    );
    const result = await run("getConversionActions", { rowLimit: 2 }, client);
    expect(queries[1]).toContain("FROM conversion_action");
    expect(queries[1]).toContain("WHERE conversion_action.status != 'REMOVED'");
    expect(queries[1]?.trimEnd().endsWith("LIMIT 3")).toBeTruthy();
    expect(result.providerRequestId).toBe("trace-actions");
    const value = result.value as {
      rows: Record<string, unknown>[];
      truncated: boolean;
    };
    expect(value.truncated).toBeTruthy();
    expect(
      value.rows.map((row) => [row.id, row.sharedFromManager])
    ).toStrictEqual([
      ["801", false],
      ["802", true],
    ]);
    expect(JSON.stringify(value)).not.toContain(MANAGER_ID);
    expect(value.rows[0]).not.toHaveProperty("conversions");
  });

  it("adds each action's conversions over the period, 0 for an action with none", async () => {
    const { client, queries } = google(
      customerLookup(),
      traced([action("801"), action("802")], "trace-actions"),
      traced(
        [
          {
            metrics: {
              allConversions: 6,
              conversions: 5,
              conversionsValue: 120,
            },
            segments: {
              conversionAction: `customers/${CUSTOMER_ID}/conversionActions/801`,
              conversionActionCategory: "SUBMIT_LEAD_FORM",
              conversionActionName: "Synthetic action 801",
            },
          },
        ],
        "trace-totals"
      )
    );
    const result = await run(
      "getConversionActions",
      { ...RANGE, includeConversions: true },
      client
    );
    expect(queries[2]).toContain("FROM customer");
    expect(queries[2]).toContain(
      "segments.date BETWEEN '2026-12-01' AND '2026-12-09'"
    );
    const { rows } = result.value as { rows: Record<string, unknown>[] };
    expect(
      rows.map(({ allConversions, conversions, conversionsValue, id }) => ({
        allConversions,
        conversions,
        conversionsValue,
        id,
      }))
    ).toStrictEqual([
      { allConversions: 6, conversions: 5, conversionsValue: 120, id: "801" },
      { allConversions: 0, conversions: 0, conversionsValue: 0, id: "802" },
    ]);
  });

  it("refuses another customer's conversion action with the page's trace", async () => {
    const { client } = google(
      customerLookup(),
      traced(
        [
          {
            conversionAction: {
              id: "801",
              resourceName: `customers/${FOREIGN_ID}/conversionActions/801`,
            },
          },
        ],
        "trace-foreign"
      )
    );
    await expect(
      refusal(run("getConversionActions", {}, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-foreign",
    });
  });

  it.each([
    { days: 30 },
    RANGE,
    { includeConversions: true, since: "2026-12-01" },
    { includeConversions: true, since: "2023-12-13", until: "2026-12-13" },
    { includeTagSnippets: true },
    { rowLimit: 501 },
    { status: "PAUSED" },
  ])("refuses %j as invalid input", (input) => {
    expect(
      read("getConversionActions").inputSchema.safeParse(input).success
    ).toBeFalsy();
  });
});

describe("getRecommendations", () => {
  const recommendation = (
    recommendationId: string,
    owner = CUSTOMER_ID,
    campaignId = "401"
  ) => ({
    campaign: campaign(campaignId, owner),
    recommendation: {
      campaign: `customers/${owner}/campaigns/${campaignId}`,
      dismissed: false,
      impact: {
        baseMetrics: { clicks: 1, impressions: 10 },
        potentialMetrics: { clicks: 3, impressions: 30 },
      },
      keywordRecommendation: { keyword: { text: "synthetic keyword" } },
      resourceName: `customers/${owner}/recommendations/${recommendationId}`,
      type: "KEYWORD",
    },
  });

  it("reads one campaign's recommendations, capped one past the limit", async () => {
    const { client, queries } = google(
      campaignLookup("401"),
      traced(
        [recommendation("r1"), recommendation("r2")],
        "trace-recommendations"
      )
    );
    const result = await run(
      "getRecommendations",
      { campaignId: "401", rowLimit: 1, types: ["KEYWORD"] },
      client
    );
    expect(queries[1]).toContain("campaign.id = 401");
    expect(queries[1]).toContain("recommendation.type IN ('KEYWORD')");
    expect(queries[1]?.trimEnd().endsWith("LIMIT 2")).toBeTruthy();
    expect(result.returnedObjectIds).toStrictEqual(["401"]);
    expect(result.value).toMatchObject({
      limit: 1,
      rowCount: 1,
      rows: [
        {
          campaignId: "401",
          potentialMetrics: { clicks: 3, impressions: 30 },
          type: "KEYWORD",
          typeSpecificPayload: { field: "keywordRecommendation" },
        },
      ],
      truncated: true,
    });
  });

  it.each([
    ["another customer's", recommendation("r1", FOREIGN_ID)],
    ["another campaign's", recommendation("r1", CUSTOMER_ID, "402")],
  ])("refuses %s recommendation with the page's trace", async (_label, row) => {
    const { client } = google(
      campaignLookup("401"),
      traced([row], "trace-recommendations")
    );
    await expect(
      refusal(run("getRecommendations", { campaignId: "401" }, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-recommendations",
    });
  });

  // #3132: a recommendation.campaign value that only starts like a resource
  // name still names its customer and campaign.
  const partial = (text: string) => {
    const row = recommendation("r1");
    return {
      ...row,
      recommendation: { ...row.recommendation, campaign: text },
    };
  };

  it.each([
    `customers/${FOREIGN_ID}/campaigns/401/x`,
    `customers/${CUSTOMER_ID}/campaigns/402/x`,
  ])("refuses a recommendation whose campaign reads %s", async (text) => {
    const { client } = google(
      campaignLookup("401"),
      Response.json(
        { results: [partial(text)] },
        { headers: { "request-id": "trace-partial-campaign" } }
      )
    );
    await expect(
      refusal(run("getRecommendations", { campaignId: "401" }, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-partial-campaign",
    });
  });

  it("offers no way to apply or dismiss", () => {
    expect(
      read("getRecommendations").inputSchema.safeParse({ apply: true }).success
    ).toBeFalsy();
  });
});

describe("getDailyPerformance", () => {
  const day = (date: string, extra: Record<string, unknown>) => ({
    campaign: campaign(),
    customer: { currencyCode: "USD", id: CUSTOMER_ID },
    metrics,
    segments: { date },
    ...extra,
  });

  it.each([
    ["campaign", "FROM campaign", {}, {}],
    [
      "adGroup",
      "FROM ad_group",
      { adGroup: adGroup() },
      { adGroupId: "501", adGroupName: "Synthetic ad group" },
    ],
    [
      "ad",
      "FROM ad_group_ad",
      {
        adGroup: adGroup(),
        adGroupAd: {
          ad: { id: "601", name: "Synthetic ad" },
          status: "PAUSED",
        },
      },
      {
        adGroupId: "501",
        adGroupName: "Synthetic ad group",
        adId: "601",
        adName: "Synthetic ad",
        status: "PAUSED",
      },
    ],
    [
      "keyword",
      "FROM keyword_view",
      {
        adGroup: adGroup(),
        adGroupCriterion: {
          criterionId: "701",
          keyword: { matchType: "PHRASE", text: "synthetic keyword" },
          status: "ENABLED",
        },
      },
      {
        adGroupId: "501",
        adGroupName: "Synthetic ad group",
        criterionId: "701",
        keyword: "synthetic keyword",
        matchType: "PHRASE",
      },
    ],
    [
      "searchTerm",
      "FROM search_term_view",
      {
        adGroup: adGroup(),
        searchTermView: { searchTerm: "synthetic term", status: "NONE" },
      },
      {
        adGroupId: "501",
        adGroupName: "Synthetic ad group",
        searchTerm: "synthetic term",
        status: "NONE",
      },
    ],
  ] as const)(
    "returns one row per day at the %s level",
    async (level, from, extra, expected) => {
      const { client, queries } = google(
        customerLookup(),
        traced(
          [day("2026-12-01", extra), day("2026-12-02", extra)],
          "trace-daily"
        )
      );
      const result = await run(
        "getDailyPerformance",
        { ...RANGE, level },
        client
      );
      expect(queries[1]).toContain(from);
      expect(queries[1]).toContain("segments.date,");
      // Each ORDER BY field appears once.
      const order = (
        /ORDER BY (?<fields>.+)/u.exec(queries[1] ?? "")?.groups?.fields ?? ""
      )
        .split(", ")
        .map((field) => field.trim());
      expect(order[0]).toBe("segments.date");
      expect(new Set(order).size).toBe(order.length);
      expect(queries[1]?.trimEnd().endsWith("LIMIT 101")).toBeTruthy();
      const { rows } = result.value as { rows: unknown[] };
      expect(rows).toStrictEqual(
        ["2026-12-01", "2026-12-02"].map((date) => ({
          adGroupId: null,
          adGroupName: null,
          adId: null,
          adName: null,
          campaignId: "401",
          campaignName: "Synthetic campaign",
          clicks: 4,
          conversions: 1,
          conversionsValue: 25,
          cost: 2,
          criterionId: null,
          currencyCode: "USD",
          date,
          impressions: 10,
          keyword: null,
          level,
          matchType: null,
          searchTerm: null,
          status: "ENABLED",
          ...expected,
        }))
      );
    }
  );

  it("refuses another customer's campaign row with the page's trace", async () => {
    const { client } = google(
      customerLookup(),
      traced(
        [{ ...day("2026-12-01", {}), campaign: campaign("401", FOREIGN_ID) }],
        "trace-daily"
      )
    );
    await expect(
      refusal(
        run("getDailyPerformance", { ...RANGE, level: "campaign" }, client)
      )
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-daily",
    });
  });

  it.each([
    { ...RANGE },
    { ...RANGE, level: "account" },
    { level: "ad", since: "2023-12-13", until: "2026-12-13" },
    { level: "ad", rowLimit: 1001 },
  ])("refuses %j as invalid input", (input) => {
    expect(
      read("getDailyPerformance").inputSchema.safeParse(input).success
    ).toBeFalsy();
  });
});

describe("getAdPerformance", () => {
  const adRow = (adGroupId = "501") => ({
    adGroup: adGroup(adGroupId),
    adGroupAd: {
      ad: { id: "601", name: "Synthetic ad", type: "RESPONSIVE_SEARCH_AD" },
      status: "ENABLED",
    },
    campaign: campaign(),
    customer: { currencyCode: "USD" },
    metrics,
  });

  it("checks the ad group, then returns each ad's metrics with conversion value", async () => {
    const { client, queries } = google(
      adGroupLookup("501"),
      traced([adRow()], "trace-ads")
    );
    const prepared = read("getAdPerformance").prepare({
      ...RANGE,
      adGroupId: "501",
    });
    expect(prepared.objectId).toBe("501");
    const result = await prepared.run(
      client,
      CUSTOMER_ID,
      new AbortController().signal
    );
    expect(queries[0]).toContain("FROM ad_group WHERE ad_group.id = 501");
    expect(queries[1]).toContain("FROM ad_group_ad");
    expect(queries[1]).toContain("ad_group.id = 501");
    expect(result.value).toMatchObject({
      rows: [
        {
          adId: "601",
          adType: "RESPONSIVE_SEARCH_AD",
          avgCpc: 0.5,
          conversionsValue: 25,
          cost: 2,
          currencyCode: "USD",
        },
      ],
      truncated: false,
    });
  });

  it("refuses a row from another ad group with the page's trace", async () => {
    const { client } = google(
      adGroupLookup("501"),
      traced([adRow("502")], "trace-ads")
    );
    await expect(
      refusal(run("getAdPerformance", { ...RANGE, adGroupId: "501" }, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-ads",
    });
  });
});

describe("getAdInventory", () => {
  it("returns creative text for each ad type, null where a type has none", async () => {
    const { client, queries } = google(
      customerLookup(),
      traced(
        [
          {
            adGroup: adGroup(),
            adGroupAd: {
              ad: {
                finalUrls: ["https://example.test/a"],
                id: "601",
                responsiveSearchAd: {
                  descriptions: [{ text: "Synthetic description" }],
                  headlines: [
                    { pinnedField: "HEADLINE_1", text: "Synthetic headline" },
                  ],
                  path1: "path",
                },
                type: "RESPONSIVE_SEARCH_AD",
              },
              status: "ENABLED",
            },
            campaign: { ...campaign(), advertisingChannelType: "SEARCH" },
          },
          {
            adGroup: adGroup(),
            adGroupAd: {
              ad: {
                id: "602",
                responsiveDisplayAd: {
                  descriptions: [{ text: "Display description" }],
                  headlines: [{ text: "Display headline" }],
                  longHeadline: { text: "Display long headline" },
                },
                type: "RESPONSIVE_DISPLAY_AD",
              },
              status: "PAUSED",
            },
            campaign: { ...campaign(), advertisingChannelType: "DISPLAY" },
          },
        ],
        "trace-inventory"
      )
    );
    const result = await run("getAdInventory", {}, client);
    expect(queries[1]).toContain(
      "ad_group_ad.ad.responsive_search_ad.headlines"
    );
    expect(queries[1]?.trimEnd().endsWith("LIMIT 51")).toBeTruthy();
    const { rows } = result.value as { rows: Record<string, unknown>[] };
    expect(rows[0]).toMatchObject({
      channelType: "SEARCH",
      expandedTextAd: null,
      finalUrls: ["https://example.test/a"],
      imageAd: null,
      responsiveDisplayAd: null,
      responsiveSearchAd: {
        descriptions: [{ pinnedField: null, text: "Synthetic description" }],
        headlines: [{ pinnedField: "HEADLINE_1", text: "Synthetic headline" }],
        path1: "path",
        path2: null,
      },
    });
    expect(rows[1]).toMatchObject({
      channelType: "DISPLAY",
      responsiveDisplayAd: {
        descriptions: ["Display description"],
        headlines: ["Display headline"],
        longHeadline: "Display long headline",
      },
      responsiveSearchAd: null,
      status: "PAUSED",
    });
  });
});

describe("getKeywordInventory", () => {
  const keywordRow = (criterionId: string, customer = CUSTOMER_ID) => ({
    adGroup: adGroup(),
    adGroupCriterion: {
      approvalStatus: "DISAPPROVED",
      criterionId,
      keyword: { matchType: "EXACT", text: "synthetic keyword" },
      negative: false,
      resourceName: `customers/${customer}/adGroupCriteria/501~${criterionId}`,
      status: "ENABLED",
      systemServingStatus: "RARELY_SERVED",
      type: "KEYWORD",
    },
    campaign: { ...campaign(), advertisingChannelType: "SEARCH" },
  });

  it("returns approval and serving status for keywords in every channel", async () => {
    const { client, queries } = google(
      campaignLookup("401"),
      traced([keywordRow("701")], "trace-keywords")
    );
    const result = await run(
      "getKeywordInventory",
      { campaignId: "401" },
      client
    );
    expect(queries[1]).toContain("FROM ad_group_criterion");
    expect(queries[1]).toContain("ad_group_criterion.type = 'KEYWORD'");
    expect(queries[1]).not.toContain("advertising_channel_type =");
    expect(result.value).toMatchObject({
      rows: [
        {
          approvalStatus: "DISAPPROVED",
          criterionId: "701",
          keyword: "synthetic keyword",
          systemServingStatus: "RARELY_SERVED",
        },
      ],
    });
  });

  it("refuses another customer's keyword with the page's trace", async () => {
    const { client } = google(
      campaignLookup("401"),
      traced([keywordRow("701", FOREIGN_ID)], "trace-keywords")
    );
    await expect(
      refusal(run("getKeywordInventory", { campaignId: "401" }, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-keywords",
    });
  });
});

// The review replays (#3124 fix round 1): a resource name the known-key check
// missed, and a filter the entity check missed. Each refusal lands on a later
// page, so it must carry that page's request id, not the first page's.
describe("every resource name in a new read's rows is checked", () => {
  const TARGET_UNVERIFIED = (providerRequestId: string) => ({
    code: "target_unverified",
    providerRequestId,
  });
  const ownRecommendation = (recommendationId: string) => ({
    recommendation: {
      resourceName: `customers/${CUSTOMER_ID}/recommendations/${recommendationId}`,
      type: "KEYWORD",
    },
  });

  it("refuses a recommendation payload naming another customer's budget on page 2", async () => {
    const { client } = google(
      customerLookup(),
      traced([ownRecommendation("r1")], "trace-page-1", "page-2"),
      traced(
        [
          {
            recommendation: {
              moveUnusedBudgetRecommendation: {
                excessCampaignBudget: `customers/${FOREIGN_ID}/campaignBudgets/51`,
              },
              resourceName: `customers/${CUSTOMER_ID}/recommendations/r2`,
              type: "MOVE_UNUSED_BUDGET",
            },
          },
        ],
        "trace-page-2"
      )
    );
    await expect(
      refusal(run("getRecommendations", {}, client))
    ).resolves.toStrictEqual(TARGET_UNVERIFIED("trace-page-2"));
  });

  it("refuses the snake_case spelling of the nested field", async () => {
    const { client } = google(
      customerLookup(),
      traced(
        [
          {
            recommendation: {
              move_unused_budget_recommendation: {
                excess_campaign_budget: `customers/${FOREIGN_ID}/campaignBudgets/51`,
              },
              resourceName: `customers/${CUSTOMER_ID}/recommendations/r2`,
              type: "MOVE_UNUSED_BUDGET",
            },
          },
        ],
        "trace-snake"
      )
    );
    await expect(
      refusal(run("getRecommendations", {}, client))
    ).resolves.toStrictEqual(TARGET_UNVERIFIED("trace-snake"));
  });

  it("refuses a recommendation whose own campaign differs from the filter, even when the row's campaign matches", async () => {
    const own = (recommendationId: string, campaignId: string) => ({
      campaign: campaign("401"),
      recommendation: {
        campaign: `customers/${CUSTOMER_ID}/campaigns/${campaignId}`,
        resourceName: `customers/${CUSTOMER_ID}/recommendations/${recommendationId}`,
        type: "KEYWORD",
      },
    });
    const { client } = google(
      campaignLookup("401"),
      traced([own("r1", "401")], "trace-page-1", "page-2"),
      traced([own("r2", "402")], "trace-page-2")
    );
    await expect(
      refusal(run("getRecommendations", { campaignId: "401" }, client))
    ).resolves.toStrictEqual(TARGET_UNVERIFIED("trace-page-2"));
  });

  it("refuses conversion totals naming another customer's action on page 2, rather than reading 0", async () => {
    const total = (customer: string, actionId: string) => ({
      metrics: { allConversions: 6, conversions: 5, conversionsValue: 120 },
      segments: {
        conversionAction: `customers/${customer}/conversionActions/${actionId}`,
      },
    });
    const { client } = google(
      customerLookup(),
      traced(
        [
          {
            conversionAction: {
              category: "SUBMIT_LEAD_FORM",
              id: "801",
              name: "Synthetic action",
              origin: "WEBSITE",
              resourceName: `customers/${CUSTOMER_ID}/conversionActions/801`,
              status: "ENABLED",
              type: "WEBPAGE",
            },
          },
        ],
        "trace-actions"
      ),
      traced([total(CUSTOMER_ID, "801")], "trace-totals-1", "page-2"),
      traced([total(FOREIGN_ID, "801")], "trace-totals-2")
    );
    await expect(
      refusal(
        run(
          "getConversionActions",
          { ...RANGE, includeConversions: true },
          client
        )
      )
    ).resolves.toStrictEqual(TARGET_UNVERIFIED("trace-totals-2"));
  });

  const foreign = (collection: string) =>
    `customers/${FOREIGN_ID}/${collection}/9`;
  const ownRow = {
    adGroup: adGroup(),
    adGroupAd: {
      ad: { id: "601", type: "RESPONSIVE_SEARCH_AD" },
      status: "ENABLED",
    },
    adGroupCriterion: {
      criterionId: "701",
      keyword: { matchType: "EXACT", text: "synthetic keyword" },
      status: "ENABLED",
    },
    campaign: campaign(),
    customer: { currencyCode: "USD", id: CUSTOMER_ID },
    metrics,
    segments: { date: "2026-12-01" },
  };

  // One foreign resource per method, in a Google resource-name field the
  // original known-key list never named, so only the walker can catch it.
  it.each([
    [
      "getDailyPerformance",
      { ...RANGE, level: "campaign" },
      {
        ...ownRow,
        campaign: { ...campaign(), campaignBudget: foreign("campaignBudgets") },
      },
    ],
    [
      "getAdPerformance",
      RANGE,
      {
        ...ownRow,
        adGroupAd: { ...ownRow.adGroupAd, labels: [foreign("labels")] },
      },
    ],
    [
      "getAdInventory",
      {},
      {
        ...ownRow,
        adGroupAd: {
          ...ownRow.adGroupAd,
          ad: {
            ...ownRow.adGroupAd.ad,
            legacyResponsiveDisplayAd: { logoImage: foreign("assets") },
          },
        },
      },
    ],
    [
      "getKeywordInventory",
      {},
      {
        ...ownRow,
        adGroupCriterion: {
          ...ownRow.adGroupCriterion,
          labels: [foreign("labels")],
        },
      },
    ],
    [
      "getRecommendations",
      {},
      {
        recommendation: {
          campaignBudget: foreign("campaignBudgets"),
          resourceName: `customers/${CUSTOMER_ID}/recommendations/r1`,
          type: "CAMPAIGN_BUDGET",
        },
      },
    ],
    [
      "getConversionActions",
      {},
      {
        conversionAction: {
          id: "801",
          resourceName: `customers/${CUSTOMER_ID}/conversionActions/801`,
        },
        customer: {
          callReportingSetting: {
            callConversionAction: foreign("conversionActions"),
          },
          id: CUSTOMER_ID,
        },
      },
    ],
  ] as const)(
    "%s refuses another customer's resource in a nested resource-name field",
    async (name, input, row) => {
      const { client } = google(
        customerLookup(),
        traced([row], `trace-${name}`)
      );
      await expect(refusal(run(name, input, client))).resolves.toStrictEqual(
        TARGET_UNVERIFIED(`trace-${name}`)
      );
    }
  );

  it.each([
    [
      "a search term view under another campaign",
      "getDailyPerformance",
      campaignLookup("401"),
      { ...RANGE, campaignId: "401", level: "searchTerm" },
      {
        ...ownRow,
        searchTermView: {
          resourceName: `customers/${CUSTOMER_ID}/searchTermViews/402~501~term`,
          searchTerm: "term",
        },
      },
    ],
    [
      "an ad under another ad group",
      "getAdPerformance",
      adGroupLookup("501"),
      { ...RANGE, adGroupId: "501" },
      {
        ...ownRow,
        adGroupAd: {
          ...ownRow.adGroupAd,
          resourceName: `customers/${CUSTOMER_ID}/adGroupAds/502~601`,
        },
      },
    ],
    [
      "a keyword under another ad group",
      "getKeywordInventory",
      adGroupLookup("501"),
      { adGroupId: "501" },
      {
        ...ownRow,
        adGroupCriterion: {
          ...ownRow.adGroupCriterion,
          resourceName: `customers/${CUSTOMER_ID}/adGroupCriteria/502~701`,
        },
      },
    ],
  ] as const)(
    "refuses %s than the filter, though the entity fields match",
    async (_label, name, lookup, input, row) => {
      const { client } = google(lookup, traced([row], "trace-filter"));
      await expect(refusal(run(name, input, client))).resolves.toStrictEqual(
        TARGET_UNVERIFIED("trace-filter")
      );
    }
  );

  it("still reads a manager-shared action, whose owner is another customer by design", async () => {
    const { client } = google(
      customerLookup(),
      traced(
        [
          {
            conversionAction: {
              category: "SUBMIT_LEAD_FORM",
              id: "801",
              name: "Synthetic action",
              origin: "WEBSITE",
              ownerCustomer: `customers/${MANAGER_ID}`,
              resourceName: `customers/${CUSTOMER_ID}/conversionActions/801`,
              status: "ENABLED",
              type: "WEBPAGE",
            },
          },
        ],
        "trace-shared"
      )
    );
    const result = await run("getConversionActions", {}, client);
    expect(JSON.stringify(result.value)).not.toContain(MANAGER_ID);
  });
});

// #3129: the walker checks resource-name fields only, at any depth. Free text
// that looks like a resource name is the script's to read; a foreign resource
// however deep in a resource-name field is still refused.
describe("the walker checks resource-name fields at any depth", () => {
  const ownAd = (adGroupAd: Record<string, unknown>) => ({
    adGroup: adGroup(),
    adGroupAd: {
      ad: { id: "601", type: "RESPONSIVE_SEARCH_AD" },
      status: "ENABLED",
      ...adGroupAd,
    },
    campaign: { ...campaign(), advertisingChannelType: "SEARCH" },
  });
  // Policy evidence nested `levels` deep, ending in `leaf`.
  const deepPolicy = (levels: number, leaf: Record<string, unknown>) => {
    let entry: Record<string, unknown> = leaf;
    for (let level = 0; level < levels; level += 1) {
      entry = { evidences: [entry] };
    }
    return { policyTopicEntries: [entry], reviewStatus: "REVIEWED" };
  };

  it("reads an ad whose policy data is nested 20 levels deep", async () => {
    const { client } = google(
      customerLookup(),
      traced(
        [
          ownAd({
            policySummary: deepPolicy(20, {
              textList: { texts: ["customers/2026/retention"] },
              topic: "DESTINATION_NOT_WORKING",
            }),
          }),
        ],
        "trace-deep"
      )
    );
    const result = await run("getAdInventory", {}, client);
    expect(result.providerRequestId).toBe("trace-deep");
    expect(result.value).toMatchObject({ rows: [{ adId: "601" }] });
  });

  it.each([
    ["getAdInventory", {}, "trace-deep-walked"],
    ["getAdPolicyDiagnostics", {}, "trace-deep-customer"],
  ] as const)(
    "%s refuses another customer's asset 20 levels deep",
    async (name, input, requestId) => {
      const { client } = google(
        customerLookup(),
        traced(
          [
            ownAd({
              policySummary: deepPolicy(20, {
                images: [{ asset: `customers/${FOREIGN_ID}/assets/9` }],
              }),
            }),
          ],
          requestId
        )
      );
      await expect(refusal(run(name, input, client))).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: requestId,
      });
    }
  );

  // One past the walker's bound of a million values in a row.
  const WALK_BOUND = 1_000_001;

  it("refuses a row too large to check in full", async () => {
    const { client } = google(
      customerLookup(),
      Response.json(
        {
          results: [
            ownAd({
              policySummary: {
                evidences: Array.from({ length: WALK_BOUND }, () => 0),
              },
            }),
          ],
        },
        { headers: { "request-id": "trace-large" } }
      )
    );
    await expect(
      refusal(run("getAdInventory", {}, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-large",
    });
  });

  it("stops reading a row's values once past the bound", async () => {
    // Counts the entries the walker takes from an oversized array.
    let consumed = 0;
    const labels = Array.from({ length: WALK_BOUND + 100_000 }, () => "x");
    const entries = labels.values.bind(labels);
    Object.defineProperty(labels, Symbol.iterator, {
      *value() {
        for (const label of entries()) {
          consumed += 1;
          yield label;
        }
      },
    });
    const rows = [[{ customer: { id: CUSTOMER_ID } }], [ownAd({ labels })]];
    const client = {
      search: async () => ({ requestId: "trace-bounded", rows: rows.shift() }),
    } as unknown as ReturnType<typeof google>["client"];
    await expect(
      refusal(run("getAdInventory", {}, client))
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-bounded",
    });
    expect(consumed).toBeLessThan(WALK_BOUND);
  });

  // Look-alikes in free text: a name, a keyword and a search term. Untraced,
  // because they deliberately fill fields that are not resource names.
  const freeText = (results: unknown[], requestId: string) =>
    Response.json({ results }, { headers: { "request-id": requestId } });
  const LOOK_ALIKES = [
    "customers/2026/retention",
    `customers/${FOREIGN_ID}/campaigns/9`,
    `customers/${FOREIGN_ID}`,
  ];

  it.each(LOOK_ALIKES)(
    "reads names and a search term that read %s",
    async (text) => {
      const { client } = google(
        campaignLookup("401"),
        freeText(
          [
            {
              adGroup: { ...adGroup(), name: text },
              campaign: { ...campaign(), name: text },
              customer: { currencyCode: "USD", id: CUSTOMER_ID },
              metrics,
              searchTermView: {
                resourceName: `customers/${CUSTOMER_ID}/searchTermViews/401~501~dGVybQ`,
                searchTerm: text,
                status: "NONE",
              },
              segments: { date: "2026-12-01" },
            },
          ],
          "trace-free-text"
        )
      );
      const result = await run(
        "getDailyPerformance",
        { ...RANGE, campaignId: "401", level: "searchTerm" },
        client
      );
      expect(result.value).toMatchObject({
        rows: [{ adGroupName: text, campaignName: text, searchTerm: text }],
      });
    }
  );

  // #3132: in a resource-name field, a value's customers/<id> start decides,
  // whether or not the rest parses. Another customer's start is refused; a
  // value that names no customer, or the read's own customer, reads.
  const logoImage = (text: string) =>
    ownAd({
      ad: {
        id: "601",
        legacyResponsiveDisplayAd: { logoImage: text },
        type: "RESPONSIVE_SEARCH_AD",
      },
    });

  it.each([
    "customers/2026/retention",
    "customers/2026/retention/plan/2027",
    `customers/${FOREIGN_ID}/campaigns/1/x`,
    `customers/${FOREIGN_ID}/`,
    `customers/${FOREIGN_ID}/assets`,
  ])(
    "refuses a resource-name field holding %s, which starts with another customer",
    async (text) => {
      const { client } = google(
        customerLookup(),
        freeText([logoImage(text)], "trace-partial-foreign")
      );
      await expect(
        refusal(run("getAdInventory", {}, client))
      ).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: "trace-partial-foreign",
      });
    }
  );

  it.each([
    "retention/plan/2027",
    "customers/retention",
    `customers/${CUSTOMER_ID}/assets/9/x`,
    `customers/${CUSTOMER_ID}x/assets/9`,
  ])(
    "reads a resource-name field holding %s, which names no other customer",
    async (text) => {
      const { client } = google(
        customerLookup(),
        freeText([logoImage(text)], "trace-partial")
      );
      const result = await run("getAdInventory", {}, client);
      expect(result.value).toMatchObject({ rows: [{ adId: "601" }] });
    }
  );

  it.each(LOOK_ALIKES)("reads keyword text that reads %s", async (text) => {
    const { client } = google(
      customerLookup(),
      freeText(
        [
          {
            adGroup: adGroup(),
            adGroupCriterion: {
              criterionId: "701",
              keyword: { matchType: "EXACT", text },
              resourceName: `customers/${CUSTOMER_ID}/adGroupCriteria/501~701`,
              status: "ENABLED",
              type: "KEYWORD",
            },
            campaign: { ...campaign(), advertisingChannelType: "SEARCH" },
          },
        ],
        "trace-keyword-text"
      )
    );
    const result = await run("getKeywordInventory", {}, client);
    expect(result.value).toMatchObject({ rows: [{ keyword: text }] });
  });
});

// Fix round 1 (#3129): a key that holds a resource name under one message can
// hold free text under another. A page feed asset's labels group its URLs, so
// change history that carries one reads, while a campaign's labels are still
// checked.
describe("the walker decides by a field's position, not its key", () => {
  const changeEvent = (
    snapshot: string,
    resource: Record<string, unknown>
  ) => ({
    changeEvent: {
      changeResourceName: `customers/${CUSTOMER_ID}/assets/123`,
      changeResourceType: "ASSET",
      resourceChangeOperation: "UPDATE",
      resourceName: `customers/${CUSTOMER_ID}/changeEvents/1797210290000000~0~0`,
      [snapshot]: resource,
    },
  });
  const pageFeed = (spelling: "camel" | "snake", label: string) => ({
    asset: {
      resourceName: `customers/${CUSTOMER_ID}/assets/123`,
      type: "PAGE_FEED",
      ...(spelling === "camel"
        ? {
            pageFeedAsset: {
              labels: [label],
              pageUrl: "https://example.test/",
            },
          }
        : {
            page_feed_asset: {
              labels: [label],
              page_url: "https://example.test/",
            },
          }),
    },
  });
  const LABELS = [
    `customers/${FOREIGN_ID}`,
    `customers/${FOREIGN_ID}/campaigns/9`,
  ];
  const CASES = [
    "newResource",
    "oldResource",
    "new_resource",
    "old_resource",
  ].flatMap((snapshot) =>
    (["camel", "snake"] as const).flatMap((spelling) =>
      LABELS.map((label) => [snapshot, spelling, label] as const)
    )
  );
  const changeHistory = (row: unknown) =>
    google(
      customerLookup(),
      Response.json(
        { results: [row] },
        { headers: { "request-id": "trace-change" } }
      )
    ).client;

  it.each(CASES)(
    "reads a page feed label in the %s snapshot (%s) that reads %s",
    async (snapshot, spelling, label) => {
      const result = await run(
        "getChangeEvents",
        { days: 7 },
        changeHistory(changeEvent(snapshot, pageFeed(spelling, label)))
      );
      expect(result.providerRequestId).toBe("trace-change");
    }
  );

  it.each([
    ["newResource", "campaign", "labels"],
    ["oldResource", "campaign", "labels"],
    ["new_resource", "campaign", "labels"],
    ["old_resource", "campaign", "labels"],
  ] as const)(
    "refuses another customer's campaign label in the %s snapshot",
    async (snapshot, resource, field) => {
      await expect(
        refusal(
          run(
            "getChangeEvents",
            { days: 7 },
            changeHistory(
              changeEvent(snapshot, {
                [resource]: {
                  [field]: [`customers/${FOREIGN_ID}/labels/9`],
                  resourceName: `customers/${CUSTOMER_ID}/campaigns/401`,
                },
              })
            )
          )
        )
      ).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: "trace-change",
      });
    }
  );

  it("refuses the snake_case spelling of a campaign label", async () => {
    await expect(
      refusal(
        run(
          "getChangeEvents",
          { days: 7 },
          changeHistory(
            changeEvent("new_resource", {
              campaign: {
                labels: [`customers/${FOREIGN_ID}/labels/9`],
                resource_name: `customers/${CUSTOMER_ID}/campaigns/401`,
              },
            })
          )
        )
      )
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-change",
    });
  });

  it("reads a custom audience member's keyword that reads a resource name", async () => {
    const result = await run(
      "getChangeEvents",
      { days: 7 },
      changeHistory(
        changeEvent("newResource", {
          customAudience: {
            members: [{ keyword: `customers/${FOREIGN_ID}/campaigns/9` }],
          },
        })
      )
    );
    expect(result.providerRequestId).toBe("trace-change");
  });
});

// The walker matches a filter against these collections' ids; every other
// collection is checked for its customer only. A fixture that names a new
// collection fails here until someone decides which list it belongs to and
// the walker's FILTERED_IDS agrees.
const FILTERED_COLLECTIONS = new Set([
  "adGroupAds",
  "adGroupCriteria",
  "adGroups",
  "campaignCriteria",
  "campaigns",
  "keywordViews",
  "searchTermViews",
]);
const CUSTOMER_ONLY_COLLECTIONS = new Set([
  "assets",
  "campaignBudgets",
  "conversionActions",
  "labels",
  "recommendations",
]);

describe("resource collections in these fixtures", () => {
  it("are each reviewed as filtered or customer-only", () => {
    const unreviewed = [...fixtureCollections].filter(
      (collection) =>
        !FILTERED_COLLECTIONS.has(collection) &&
        !CUSTOMER_ONLY_COLLECTIONS.has(collection)
    );
    expect(unreviewed).toStrictEqual([]);
    expect(fixtureCollections.size).toBeGreaterThan(0);
  });
});

// A resource name in a field missing from the walker's positions goes
// unchecked. COVERAGE_ROWS holds the resource-name fields these reads return,
// in place; each position in it is probed with another customer's resource,
// nested in a recommendation, and must be refused. A field added here that
// the positions do not cover fails the test. It reads no other test's state.
const own = (path: string) => `customers/${CUSTOMER_ID}/${path}`;
const COVERAGE_ROWS: unknown[] = [
  {
    adGroup: {
      campaign: own("campaigns/401"),
      labels: [own("labels/1")],
      resourceName: own("adGroups/501"),
    },
    adGroupAd: {
      ad: {
        legacyResponsiveDisplayAd: { logoImage: own("assets/2") },
        resourceName: own("ads/601"),
        responsiveDisplayAd: { marketingImages: [{ asset: own("assets/3") }] },
      },
      adGroup: own("adGroups/501"),
      labels: [own("labels/1")],
      resourceName: own("adGroupAds/501~601"),
    },
    adGroupCriterion: {
      adGroup: own("adGroups/501"),
      labels: [own("labels/1")],
      resourceName: own("adGroupCriteria/501~701"),
    },
    campaign: {
      biddingStrategy: own("biddingStrategies/55"),
      campaignBudget: own("campaignBudgets/51"),
      labels: [own("labels/1")],
      resourceName: own("campaigns/401"),
    },
    customer: {
      callReportingSetting: {
        callConversionAction: own("conversionActions/801"),
      },
      resourceName: own(""),
    },
    searchTermView: {
      adGroup: own("adGroups/501"),
      resourceName: own("searchTermViews/401~501~dGVybQ"),
    },
    segments: {
      adGroup: own("adGroups/501"),
      conversionAction: own("conversionActions/801"),
      keyword: { adGroupCriterion: own("adGroupCriteria/501~701") },
    },
  },
  {
    conversionAction: { resourceName: own("conversionActions/801") },
    segments: { conversion_action: own("conversionActions/801") },
  },
  {
    recommendation: {
      adGroup: own("adGroups/501"),
      campaign: own("campaigns/401"),
      campaignBudget: own("campaignBudgets/51"),
      campaigns: [own("campaigns/401")],
      moveUnusedBudgetRecommendation: {
        excessCampaignBudget: own("campaignBudgets/52"),
      },
      move_unused_budget_recommendation: {
        excess_campaign_budget: own("campaignBudgets/52"),
      },
      resourceName: own("recommendations/r1"),
    },
  },
  {
    changeEvent: {
      adGroup: own("adGroups/501"),
      asset: own("assets/123"),
      campaign: own("campaigns/401"),
      changeResourceName: own("campaigns/401"),
      newResource: {
        campaign: { campaignBudget: own("campaignBudgets/51") },
      },
      oldResource: { asset: { resourceName: own("assets/123") } },
      resourceName: own("changeEvents/1797210290000000~0~0"),
    },
  },
];

interface Position {
  parent: string;
  key: string;
}

function resourcePositions(
  value: unknown,
  parent = "",
  key = "",
  found: Position[] = []
): Position[] {
  if (typeof value === "string") {
    if (value.startsWith("customers/")) {
      found.push({ key, parent });
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      resourcePositions(entry, parent, key, found);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [childKey, entry] of Object.entries(value)) {
      resourcePositions(entry, key, childKey, found);
    }
  }
  return found;
}

describe("resource-name fields these reads return", () => {
  it("are each checked by the walker", async () => {
    const positions = resourcePositions(COVERAGE_ROWS);
    expect(positions).toContainEqual({
      key: "excess_campaign_budget",
      parent: "move_unused_budget_recommendation",
    });
    const outcomes = await Promise.all(
      positions.map(({ parent, key }) => {
        const { client } = google(
          customerLookup(),
          Response.json(
            {
              results: [
                {
                  recommendation: {
                    probe: {
                      [parent]: {
                        [key]: `customers/${FOREIGN_ID}/campaigns/9`,
                      },
                    },
                    resourceName: own("recommendations/r1"),
                    type: "KEYWORD",
                  },
                },
              ],
            },
            { headers: { "request-id": "trace-probe" } }
          )
        );
        return refusal(run("getRecommendations", {}, client));
      })
    );
    const unchecked = positions
      .filter((_position, index) => outcomes[index] === "succeeded")
      .map(({ parent, key }) => `${parent}.${key}`);
    expect(unchecked).toStrictEqual([]);
  });
});

// #3132: the walker's position table is held to a vendored v24 reference,
// so a resource-name field the table leaves out fails here.
// scripts/vendor-v24-resource-fields.mjs (pnpm vendor:v24-resource-fields)
// refreshes it from a googleapis checkout and Google's public field
// reference.
interface VendoredReference {
  fieldReference: string[];
  protoPositions: string[];
  source: {
    fieldReference: { fetchedOn: string; url: string };
    protos: { commit: string; path: string; repository: string };
  };
}

const V24_REFERENCE = JSON.parse(
  readFileSync(
    new URL("internal/v24-resource-name-fields.json", import.meta.url),
    "utf-8"
  )
) as VendoredReference;

// Positions neither source types as a resource name, checked on purpose.
const ADDED_BY_HAND = [
  // Its comment says only "the Simply resource"; it holds the changed
  // resource's name.
  "changeEvent.changeResourceName",
];

const camelCase = (name: string) =>
  name.replaceAll(/_(?<letter>[a-z0-9])/gu, (_match, letter: string) =>
    letter.toUpperCase()
  );

// A field reference path names its position by its last two parts:
// segments.budget_campaign_association_status.campaign is
// budgetCampaignAssociationStatus.campaign to the walker. resourceName is
// checked under any parent, so it is left out.
const referencePosition = (path: string) => {
  const [parent = "", key = ""] = path.split(".").slice(-2).map(camelCase);
  return key === "resourceName" ? [] : [`${parent}.${key}`];
};

describe("the v24 resource-name reference", () => {
  it("names its sources", () => {
    const { fieldReference, protos } = V24_REFERENCE.source;
    expect(protos.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(protos.path).toBe("google/ads/googleads/v24");
    expect(fieldReference.url).toMatch(/\/fields\/v24$/u);
    expect(V24_REFERENCE.protoPositions.length).toBeGreaterThan(0);
    expect(V24_REFERENCE.fieldReference.length).toBeGreaterThan(0);
  });

  it("has every position checked by the walker", async () => {
    const positions = [
      ...new Set([
        ...V24_REFERENCE.protoPositions,
        ...V24_REFERENCE.fieldReference.flatMap(referencePosition),
        ...ADDED_BY_HAND,
      ]),
    ].toSorted((left, right) => left.localeCompare(right));
    expect(positions).toContain("segments.campaign");
    const outcomes = await Promise.all(
      positions.map((position) => {
        const [parent = "", key = ""] = position.split(".");
        const { client } = google(
          customerLookup(),
          Response.json(
            {
              results: [
                {
                  recommendation: {
                    probe: {
                      [parent]: {
                        [key]: `customers/${FOREIGN_ID}/campaigns/9`,
                      },
                    },
                    resourceName: own("recommendations/r1"),
                    type: "KEYWORD",
                  },
                },
              ],
            },
            { headers: { "request-id": "trace-v24-probe" } }
          )
        );
        return refusal(run("getRecommendations", {}, client));
      })
    );
    const unchecked = positions.filter(
      (_position, index) => outcomes[index] === "succeeded"
    );
    expect(unchecked).toStrictEqual([]);
  });
});
