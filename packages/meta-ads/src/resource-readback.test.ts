import { describe, expect, it, vi } from "vitest";

import { createMetaAdsClient } from "./index.js";

const fixtures = {
  ad: {
    id: "400",
    account_id: "123",
    status: "PAUSED",
    effective_status: "CAMPAIGN_PAUSED",
    campaign_id: "100",
    adset_id: "200",
    creative: { id: "300" },
  },
  adSet: {
    id: "200",
    account_id: "123",
    status: "PAUSED",
    effective_status: "CAMPAIGN_PAUSED",
    campaign_id: "100",
    lifetime_budget: "12345",
    targeting: {
      geo_locations: { countries: ["US"] },
      publisher_platforms: ["facebook"],
    },
    billing_event: "IMPRESSIONS",
    optimization_goal: "LINK_CLICKS",
  },
  campaign: {
    id: "100",
    account_id: "123",
    status: "PAUSED",
    effective_status: "PAUSED",
    objective: "OUTCOME_TRAFFIC",
    special_ad_categories: [],
    name: "Reviewed campaign",
  },
  creative: {
    id: "300",
    account_id: "123",
    image_hash: "image-hash-7",
    object_story_id: "500_600",
  },
};

type Kind = keyof typeof fixtures;
function read(
  client: ReturnType<typeof createMetaAdsClient>,
  kind: Kind,
  id = fixtures[kind].id
) {
  switch (kind) {
    case "ad": {
      return client.getAd({ adId: id });
    }
    case "adSet": {
      return client.getAdSet({ adSetId: id });
    }
    case "campaign": {
      return client.getCampaign({ campaignId: id });
    }
    case "creative": {
      return client.getAdCreative({ creativeId: id });
    }
    default: {
      throw new Error("Unknown fixture kind");
    }
  }
}

function setup(body: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(body, {
      status,
      headers: { "x-fb-trace-id": "trace-readback" },
    })
  );
  return {
    client: createMetaAdsClient({
      accessToken: "synthetic-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    }),
    fetchMock,
  };
}

const verificationFields = {
  ad: ["creative{id}", "campaign_id", "adset_id", "status", "effective_status"],
  adSet: [
    "campaign_id",
    "lifetime_budget",
    "start_time",
    "end_time",
    "targeting",
    "billing_event",
    "optimization_goal",
    "status",
    "effective_status",
  ],
  campaign: [
    "objective",
    "special_ad_categories",
    "start_time",
    "stop_time",
    "status",
    "effective_status",
  ],
  creative: [
    "object_story_id",
    "effective_object_story_id",
    "image_hash",
    "video_id",
    "destination_spec",
  ],
};
const kinds: Kind[] = ["ad", "adSet", "campaign", "creative"];
describe("account-scoped deployment readback", () => {
  it.each(kinds)(
    "reads %s by fixed-field GET and preserves provider evidence",
    async (kind) => {
      const { client, fetchMock } = setup(fixtures[kind]);
      await expect(read(client, kind)).resolves.toStrictEqual(fixtures[kind]);
      const [call] = fetchMock.mock.calls;
      if (!call) {
        throw new Error("Expected a resource read");
      }
      const [input, init] = call;
      const url = new URL(String(input));
      expect(url.pathname).toBe(`/v27.0/${fixtures[kind].id}`);
      expect(init?.method ?? "GET").toBe("GET");
      expect(url.searchParams.get("fields")?.split(",")).toStrictEqual(
        expect.arrayContaining(["id", "account_id"])
      );
      expect(url.searchParams.get("fields")?.split(",")).toStrictEqual(
        expect.arrayContaining(verificationFields[kind])
      );
    }
  );

  it.each(kinds)("rejects %s from another account", async (kind) => {
    const { client } = setup({ ...fixtures[kind], account_id: "999" });
    await expect(read(client, kind)).rejects.toMatchObject({
      name: "MetaAdsContractDriftError",
      providerRequestId: "trace-readback",
    });
  });

  it.each(kinds)("rejects a mismatched %s resource ID", async (kind) => {
    const { client } = setup({ ...fixtures[kind], id: "999" });
    await expect(read(client, kind)).rejects.toMatchObject({
      name: "MetaAdsContractDriftError",
    });
  });

  it.each(kinds)("rejects path injection before reading %s", async (kind) => {
    const { client, fetchMock } = setup(fixtures[kind]);
    await expect(read(client, kind, "100?fields=access_token")).rejects.toThrow(
      "Resource ID"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["ad", { ...fixtures.ad, creative: {} }],
    ["ad", { ...fixtures.ad, status: undefined }],
    ["adSet", { ...fixtures.adSet, targeting: [] }],
    ["adSet", { ...fixtures.adSet, lifetime_budget: 12_345 }],
    ["campaign", { ...fixtures.campaign, effective_status: null }],
    ["campaign", { ...fixtures.campaign, special_ad_categories: [123] }],
    ["creative", { ...fixtures.creative, image_hash: 123 }],
    ["creative", { ...fixtures.creative, destination_spec: "WEBSITE" }],
  ] satisfies [Kind, unknown][])(
    "rejects malformed %s readback",
    async (kind, body) => {
      const { client } = setup(body);
      await expect(read(client, kind)).rejects.toMatchObject({
        name: "MetaAdsContractDriftError",
      });
    }
  );

  it("reads a creative's destination_spec back as Meta reports it (#3159)", async () => {
    const body = {
      ...fixtures.creative,
      destination_spec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
    };
    const { client } = setup(body);
    await expect(read(client, "creative")).resolves.toStrictEqual(body);
  });

  it("does not invent missing creative identity", async () => {
    const { client } = setup({ id: "300", account_id: "123" });
    await expect(
      client.getAdCreative({ creativeId: "300" })
    ).resolves.toStrictEqual({
      id: "300",
      account_id: "123",
    });
  });

  it("preserves provider permission failure and does not retry it", async () => {
    const { client, fetchMock } = setup(
      {
        error: {
          message: "Permission denied",
          code: 200,
          fbtrace_id: "provider-trace",
        },
      },
      403
    );
    await expect(
      client.getCampaign({ campaignId: "100" })
    ).rejects.toMatchObject({
      name: "MetaAdsApiError",
      code: 200,
      fbtraceId: "provider-trace",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
