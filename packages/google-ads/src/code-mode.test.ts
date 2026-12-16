import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  classifyGoogleCodeModeError,
  googleCodeModeInventory,
} from "./code-mode.js";
import { createGoogleAdsClient } from "./index.js";
import { resolveGeoTarget } from "./resolvers/index.js";
import type { GoogleAdsServiceClient } from "./rest/index.js";

const customerId = "7000000001";
const range = { since: "2026-12-08", until: "2026-12-09" };
const campaign = {
  id: "401",
  resourceName: `customers/${customerId}/campaigns/401`,
  name: "Synthetic campaign",
  status: "ENABLED",
  advertisingChannelType: "SEARCH",
  biddingStrategyType: "MANUAL_CPC",
};
const metrics = { clicks: 4, impressions: 100, conversions: 2, ctr: 0.04 };
const data = {
  campaign,
  campaignBudget: { amountMicros: "25000000" },
  metrics: {
    ...metrics,
    averageCpc: "1875000",
    conversionsValue: 40,
    costMicros: "7500000",
    searchImpressionShare: 0.5,
  },
  adGroup: { id: "501", name: "Synthetic ad group", status: "PAUSED" },
  adGroupCriterion: {
    criterionId: "601",
    keyword: { matchType: "PHRASE", text: "synthetic keyword" },
    negative: false,
    qualityInfo: {
      creativeQualityScore: "AVERAGE",
      postClickQualityScore: "ABOVE_AVERAGE",
      qualityScore: 7,
      searchPredictedCtr: "BELOW_AVERAGE",
    },
    status: "ENABLED",
  },
  segments: { device: "MOBILE" },
  // A provider field no report reads never crosses to the script.
  diagnostic: "hidden",
};
const values = { ...metrics, cost: 7.5 };

function fixture() {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ results: [{ customer: { id: customerId }, campaign }] })
    );
  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "synthetic-access" },
    fetch: transport,
  });
  return { client, transport };
}

const GEO_REASON =
  "No single geo target matched the location name; pass a geo target constant ID.";

/** A real package input error: a location name no geo target matches. */
async function inputError() {
  try {
    await resolveGeoTarget(
      {
        search: async () => ({ requestId: null, rows: [] }),
      } as unknown as GoogleAdsServiceClient,
      { customerId, value: "Synthetic Nowhere" }
    );
  } catch (error) {
    return error;
  }
  throw new Error("Expected a geo target input error");
}

function read(name: keyof typeof googleCodeModeInventory) {
  const method = googleCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return method;
}

describe("Google Ads Code Mode reporting", () => {
  // The retired google_ads_report_run returned these full normalized rows
  // (#3123); the reads drop only provider fields no normalizer reads.
  it.each([
    [
      "getCampaignPerformance",
      {
        ...values,
        avgCpc: 1.875,
        biddingStrategyType: "MANUAL_CPC",
        channelType: "SEARCH",
        conversionsValue: 40,
        dailyBudget: 25,
        id: "401",
        name: "Synthetic campaign",
        status: "ENABLED",
      },
    ],
    [
      "getAdGroupPerformance",
      {
        ...values,
        campaignId: "401",
        campaignName: "Synthetic campaign",
        id: "501",
        name: "Synthetic ad group",
        status: "PAUSED",
      },
    ],
    [
      "getKeywordPerformance",
      {
        ...values,
        adGroupId: "501",
        adGroupName: "Synthetic ad group",
        avgCpc: 1.875,
        campaignId: "401",
        campaignName: "Synthetic campaign",
        creativeQuality: "AVERAGE",
        criterionId: "601",
        keyword: "synthetic keyword",
        landingPageExperience: "ABOVE_AVERAGE",
        matchType: "PHRASE",
        negative: false,
        qualityScore: 7,
        searchImpressionShare: 0.5,
        searchPredictedCtr: "BELOW_AVERAGE",
        status: "ENABLED",
      },
    ],
    [
      "getDevicePerformance",
      {
        ...values,
        campaignId: "401",
        campaignName: "Synthetic campaign",
        device: "MOBILE",
        status: "ENABLED",
      },
    ],
  ] as const)("returns the report's full rows from %s", async (name, row) => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json({ results: [data] }));
    const { run } = read(name).prepare({ ...range, rowLimit: 10 });
    const result = await run(client, customerId, new AbortController().signal);
    expect(result.value).toStrictEqual({
      rows: [row],
      limit: 10,
      rowCount: 1,
      truncated: false,
    });
    expect(result.returnedObjectIds).toStrictEqual(["401"]);
    const method = read(name);
    expect(method.description).toContain("100 rows");
    expect(z.toJSONSchema(method.inputSchema, { io: "input" })).toMatchObject({
      properties: {
        days: {
          anyOf: [{ const: 7 }, { const: 14 }, { const: 30 }, { const: 90 }],
        },
        rowLimit: { default: 100, maximum: 1000 },
      },
    });
  });

  it("flags a cut at the default limit without counting the lookahead campaign", async () => {
    const { client, transport } = fixture();
    const results = Array.from({ length: 150 }, (_, i) => ({
      ...data,
      campaign: {
        id: String(i + 1),
        resourceName: `customers/${customerId}/campaigns/${i + 1}`,
      },
    }));
    transport.mockImplementationOnce(async (_, init) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      const limit = Number(
        /LIMIT (?<limit>[0-9]+)/u.exec(query)?.groups?.limit
      );
      return Response.json({ results: results.slice(0, limit) });
    });
    const result = await read("getCampaignPerformance")
      .prepare(range)
      .run(client, customerId, new AbortController().signal);
    expect(result.value).toMatchObject({
      limit: 100,
      rowCount: 100,
      truncated: true,
    });
    expect((result.value as { rows: unknown[] }).rows).toHaveLength(100);
    expect(result.returnedObjectIds).toStrictEqual(
      results.slice(0, 100).map(({ campaign: item }) => item.id)
    );
  });

  it.each([false, true])(
    "distinguishes an exact limit from a further page (more=%s)",
    async (more) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(
          Response.json({
            results: [data],
            nextPageToken: more ? "next" : undefined,
          })
        )
        .mockResolvedValueOnce(Response.json({ results: [data] }));
      const result = await read("getKeywordPerformance")
        .prepare({ ...range, rowLimit: 1 })
        .run(client, customerId, new AbortController().signal);
      expect(result.value).toMatchObject({
        rowCount: 1,
        limit: 1,
        truncated: more,
      });
      expect((result.value as { rows: unknown[] }).rows).toHaveLength(1);
    }
  );

  it("rejects a different campaign in the same customer", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({
        results: [
          {
            ...data,
            campaign: {
              id: "402",
              resourceName: `customers/${customerId}/campaigns/402`,
            },
          },
        ],
      })
    );
    const { run } = read("getCampaignPerformance").prepare({
      ...range,
      campaignId: "401",
    });
    await expect(
      run(client, customerId, new AbortController().signal).catch(
        classifyGoogleCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("refuses a foreign resource on a later page before normalization", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(
        Response.json({ results: [data], nextPageToken: "next" })
      )
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              ...data,
              campaign: {
                ...campaign,
                resourceName: "customers/7000000002/campaigns/401",
              },
            },
          ],
        })
      );
    const { run } = read("getCampaignPerformance").prepare({
      ...range,
      campaignId: "401",
    });
    await expect(
      run(client, customerId, new AbortController().signal).catch(
        classifyGoogleCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("keeps provider refusal details out of the error code", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json(
        { error: { message: "hidden" } },
        { status: 403, headers: { "request-id": "trace-denied" } }
      )
    );
    const { run } = read("getCampaignPerformance").prepare(range);
    await expect(
      run(client, customerId, new AbortController().signal).catch(
        classifyGoogleCodeModeError
      )
    ).resolves.toStrictEqual({
      code: "provider_permission_denied",
      providerRequestId: "trace-denied",
    });
  });

  it.each([
    { rowLimit: 0 },
    { rowLimit: 1001 },
    { campaignId: "1 OR 2" },
    { since: "2026-02-29" },
    { since: "2026-12-10" },
    { days: 60 },
    { days: 30 },
    // One day over the bound: 1097 days, both ends counted.
    { since: "2023-12-09" },
    { since: undefined },
  ])("refuses invalid report parameters %j", (invalid) => {
    expect(
      read("getCampaignPerformance").inputSchema.safeParse({
        ...range,
        ...invalid,
      }).success
    ).toBeFalsy();
  });

  it.each([
    {},
    { days: 90 },
    { since: "2026-01-01", until: "2026-12-09" },
    // The longest span: 1096 days, both ends counted.
    { since: "2023-12-14", until: "2026-12-13" },
  ])("accepts the report's date options %j", (dates) => {
    for (const name of [
      "getCampaignPerformance",
      "getAdGroupPerformance",
      "getDevicePerformance",
      "getKeywordPerformance",
    ] as const) {
      expect(read(name).inputSchema.safeParse(dates).success).toBeTruthy();
    }
  });

  it.each([
    [{ days: 90 }, /segments\.date BETWEEN '2026-09-14' AND '2026-12-12'/u],
    [{}, /segments\.date DURING LAST_30_DAYS/u],
    [
      { since: "2024-01-01", until: "2026-11-30" },
      /segments\.date BETWEEN '2024-01-01' AND '2026-11-30'/u,
    ],
  ] as const)("sends the report's date range for %j", async (dates, clause) => {
    vi.useFakeTimers({ now: new Date("2026-12-13T12:00:00.000Z") });
    try {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(Response.json({ results: [] }));
      await read("getKeywordPerformance")
        .prepare(dates)
        .run(client, customerId, new AbortController().signal);
      const { query } = JSON.parse(
        String(transport.mock.calls[1]?.[1]?.body)
      ) as { query: string };
      expect(query).toMatch(clause);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ] as const)(
    "filters device performance to Video campaigns only when videoOnly is %s",
    async (videoOnly, filtered) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(Response.json({ results: [] }));
      await read("getDevicePerformance")
        .prepare({ ...range, videoOnly })
        .run(client, customerId, new AbortController().signal);
      const { query } = JSON.parse(
        String(transport.mock.calls[1]?.[1]?.body)
      ) as { query: string };
      expect(query.includes("advertising_channel_type = 'VIDEO'")).toBe(
        filtered
      );
    }
  );

  it.each([
    "getCampaignPerformance",
    "getAdGroupPerformance",
    "getDevicePerformance",
    "getKeywordPerformance",
  ] as const)(
    "carries the refusing page's request id when %s meets a foreign row",
    async (name) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(
        Response.json(
          {
            results: [
              {
                ...data,
                campaign: {
                  ...campaign,
                  resourceName: "customers/7000000002/campaigns/401",
                },
              },
            ],
          },
          { headers: { "request-id": "trace-foreign-page" } }
        )
      );
      await expect(
        read(name)
          .prepare(range)
          .run(client, customerId, new AbortController().signal)
          .catch(classifyGoogleCodeModeError)
      ).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: "trace-foreign-page",
      });
    }
  );

  it("carries the page's request id when a row names another campaign of the customer", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json(
        {
          results: [
            {
              ...data,
              campaign: {
                ...campaign,
                id: "402",
                resourceName: `customers/${customerId}/campaigns/402`,
              },
            },
          ],
        },
        { headers: { "request-id": "trace-other-campaign" } }
      )
    );
    await expect(
      read("getKeywordPerformance")
        .prepare({ ...range, campaignId: "401" })
        .run(client, customerId, new AbortController().signal)
        .catch(classifyGoogleCodeModeError)
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-other-campaign",
    });
  });

  it.each([
    "getCampaignPerformance",
    "getAdGroupPerformance",
    "getDevicePerformance",
    "getKeywordPerformance",
  ] as const)(
    "maps a package input error from %s to invalid_input, as the other reads do",
    async (name) => {
      const search = vi
        .fn<GoogleAdsServiceClient["search"]>()
        .mockResolvedValueOnce({
          requestId: "trace-lookup",
          rows: [{ customer: { id: customerId } }],
        })
        .mockRejectedValueOnce(await inputError());
      const client = {
        mutate: vi.fn<GoogleAdsServiceClient["mutate"]>(),
        request: vi.fn<GoogleAdsServiceClient["request"]>(),
        search,
        searchStream: vi.fn<GoogleAdsServiceClient["searchStream"]>(),
      } satisfies GoogleAdsServiceClient;
      await expect(
        read(name)
          .prepare(range)
          .run(client, customerId, new AbortController().signal)
          .catch(classifyGoogleCodeModeError)
      ).resolves.toStrictEqual({
        code: "invalid_input",
        inputMessage: GEO_REASON,
      });
    }
  );
});
