import { describe, expect, it } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { MetaAdsApiError } from "./index.js";
import type { MetaAdsClient } from "./index.js";

describe("Meta Code Mode refusal diagnostics", () => {
  it("cleans controls before filtering sensitive diagnostics", () => {
    const nul = String.fromCodePoint(0);
    const { providerError } = classifyMetaCodeModeError(
      new MetaAdsApiError({
        code: 100,
        error_user_title: `Invalid${nul} schedule\t for\nthis ad set`,
        error_user_msg: `access_to${nul}ken is invalid`,
        message: `Choose${nul} an end time`,
      })
    );
    expect(providerError).toStrictEqual({
      code: 100,
      title: "Invalid schedule for this ad set",
      message: "Choose an end time",
    });
  });

  it.each([1, 2])(
    "keeps refusal text valid for jsonb with %i UTF-16 units left for an emoji",
    (remaining) => {
      const emoji = String.fromCodePoint(0x1_f3_38);
      const prefix = (limit: number) =>
        "Try again. ".repeat(30).slice(0, limit - remaining);
      const { providerError } = classifyMetaCodeModeError(
        new MetaAdsApiError({
          code: 100,
          error_user_title: `${prefix(128)}${emoji} more`,
          error_user_msg: `${prefix(256)}${emoji} more`,
          message: "Invalid parameter",
        })
      );
      const suffix = remaining === 2 ? emoji : "";
      expect(providerError).toStrictEqual({
        code: 100,
        title: prefix(128) + suffix,
        message: prefix(256) + suffix,
      });
    }
  );
});

type Inventory = typeof metaCodeModeInventory;
type MethodName = {
  [K in keyof Inventory]: Inventory[K] extends "excluded" ? never : K;
}[keyof Inventory];

function method(name: MethodName) {
  const value = metaCodeModeInventory[name];
  if (value === "excluded") {
    throw new Error(`${name} is excluded`);
  }
  return value;
}

function invalidMessage(name: MethodName, input: unknown) {
  const { inputSchema, invalidInputMessage } = method(name);
  const parsed = inputSchema.safeParse(input);
  expect(parsed.success).toBeFalsy();
  return parsed.success ? undefined : invalidInputMessage?.(parsed.error);
}

const adSet = {
  campaignId: "103",
  name: "Spring drive",
  billingEvent: "IMPRESSIONS",
  optimizationGoal: "REACH",
  targeting: { geo_locations: { countries: ["CA"] } },
};

// Synthetic Graph objects: ids and accounts are placeholders.
function fakeClient(
  objects: Record<string, Record<string, unknown>>,
  moneyOffset: number | null = 100
) {
  const posts: { method: string; input: Record<string, unknown> }[] = [];
  const read = (key: string) => async (input: Record<string, string>) => {
    const object = objects[input[key] ?? ""];
    if (!object) {
      throw new Error("missing synthetic object");
    }
    return object;
  };
  const write =
    (name: string, reply: Record<string, unknown>) =>
    async (input: Record<string, unknown>) => {
      posts.push({ method: name, input });
      return { ...reply, providerRequestId: `trace-${name}` };
    };
  const client = {
    getAdAccount: async () => ({ account_id: "70001", id: "act_70001" }),
    getCampaign: read("campaignId"),
    getAdSet: read("adSetId"),
    getAd: read("adId"),
    getAdCreative: read("creativeId"),
    ...(moneyOffset ? { getMoneyOffset: () => moneyOffset } : {}),
    updateAd: write("updateAd", { success: true }),
    createCampaign: write("createCampaign", { id: "103" }),
    createAdSet: write("createAdSet", { id: "111" }),
    updateCampaign: write("updateCampaign", { success: true }),
    updateAdSet: write("updateAdSet", { success: true }),
  } as unknown as MetaAdsClient;
  return { client, posts };
}

const paused = { status: "PAUSED", effective_status: "PAUSED" };
const campaignWithBudget = {
  ...paused,
  id: "103",
  account_id: "70001",
  lifetime_budget: "3000",
  special_ad_categories: [],
};
const campaignWithoutBudget = {
  ...paused,
  id: "104",
  account_id: "70001",
  special_ad_categories: [],
};

async function prepared(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown
) {
  const result = await method(name).prepare(client, input, "70001");
  if (!("run" in result)) {
    throw new Error("expected a single write");
  }
  return result;
}

async function written(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown
) {
  const step = await prepared(name, client, input);
  return step.run();
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error_) {
    return classifyMetaCodeModeError(error_);
  }
  throw new Error("expected a refusal");
}

describe("Meta Code Mode named invalid_input", () => {
  it.each([
    [
      "createAdSet",
      {
        ...adSet,
        targeting: { ...adSet.targeting, publisher_platforms: ["myspace"] },
      },
      /^targeting\.publisher_platforms\[0\]: must be "facebook" or "instagram"/u,
    ],
    [
      "createAdSet",
      {
        ...adSet,
        targeting: { ...adSet.targeting, facebook_positions: ["feed"] },
      },
      /^targeting\.facebook_positions: needs publisher_platforms that includes "facebook"$/u,
    ],
    [
      "createAdSet",
      { ...adSet, bidStrategy: "COST_CAP" },
      /^bidAmount: is required with bidStrategy COST_CAP when the ad set controls bidding\. Under a campaign with a campaign budget, the campaign controls bidding: omit both bidStrategy and bidAmount\.$/u,
    ],
    [
      "createAdSet",
      { ...adSet, bidAmount: 1 },
      /^bidAmount: needs bidStrategy COST_CAP or LOWEST_COST_WITH_BID_CAP when the ad set controls bidding\. Under a campaign with a campaign budget, the campaign controls bidding: omit both bidStrategy and bidAmount\.$/u,
    ],
    [
      "createAdSet",
      {
        ...adSet,
        targeting: {
          ...adSet.targeting,
          targeting_automation: { advantage_audience: true },
        },
      },
      /^targeting\.targeting_automation\.advantage_audience: must be 0 or 1$/u,
    ],
    [
      "createAdSet",
      { ...adSet, targeting: { geo_locations: { countries: ["ZZ"] } } },
      /^targeting\.geo_locations\.countries\[0\]: must be an ISO 3166-1/u,
    ],
    [
      "updateCampaign",
      {
        campaignId: "103",
        status: "ACTIVE",
        bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      },
      /^bidStrategy: cannot change together with status ACTIVE/u,
    ],
    [
      "updateCampaign",
      { campaignId: "103", bidStrategy: "COST_CAP" },
      /^bidStrategy: must be "LOWEST_COST_WITHOUT_CAP"$/u,
    ],
    [
      "updateAdSet",
      { adSetId: "111", targeting: { publisher_platforms: ["facebook"] } },
      /^targeting: placements can only be set when the ad set is created; create a new ad set to change placements$/u,
    ],
    ["updateAd", { adId: "101" }, /^input: set status, creativeId or name$/u],
    [
      "createCampaign",
      { name: "Drive", objective: "OUTCOME_TRAFFIC", dailyBudget: -1 },
      /^dailyBudget: must be greater than 0$/u,
    ],
  ] as const)("%s names the field and rule (%#)", (name, input, expected) => {
    expect(invalidMessage(name, input)).toMatch(expected);
  });

  it("names a plain unknown key but never echoes values or secret-shaped keys", () => {
    const secret = "EAAB1234567890abcdefSECRET";
    const message = invalidMessage("updateCampaign", {
      campaignId: "103",
      lifetimeBudget: 5,
      startTime: secret,
      [secret]: "x",
    });
    expect(message).toContain("startTime: is not a supported field");
    expect(message).toContain("input: has an unsupported field");
    expect(message).toContain("Set startTime and endTime on the ad set");
    expect(message).not.toContain(secret);
  });
});

describe("Meta Code Mode placements", () => {
  it("sends Facebook-only placements on create and verifies them on readback", async () => {
    const objects: Record<string, Record<string, unknown>> = {
      "103": campaignWithoutBudget,
      "111": {
        ...paused,
        id: "111",
        account_id: "70001",
        campaign_id: "103",
        targeting: {
          geo_locations: { countries: ["CA"] },
          publisher_platforms: ["facebook"],
          facebook_positions: ["feed", "marketplace"],
        },
      },
    };
    objects["103"] = { ...campaignWithoutBudget, id: "103" };
    const { client, posts } = fakeClient(objects);
    const targeting = {
      ...adSet.targeting,
      publisher_platforms: ["facebook"],
      facebook_positions: ["marketplace", "feed"],
    };
    const result = await written("createAdSet", client, {
      ...adSet,
      targeting,
    });
    expect(posts[0]?.input.targeting).toMatchObject(targeting);
    expect(result.verification?.field).toBe("publisherPlatforms");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
    objects["111"] = {
      ...objects["111"],
      targeting: { geo_locations: { countries: ["CA"] } },
    };
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "publisherPlatforms"
    );
    objects["111"] = {
      ...objects["111"],
      targeting: {
        publisher_platforms: ["facebook"],
        facebook_positions: ["feed"],
      },
    };
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "facebookPositions"
    );
  });

  it.each([
    { publisher_platforms: ["facebook"] },
    { publisher_platforms: ["facebook"], facebook_positions: ["feed"] },
    {},
  ])("refuses placement changes %o on an existing ad set", (targeting) => {
    expect(invalidMessage("updateAdSet", { adSetId: "111", targeting })).toBe(
      "targeting: placements can only be set when the ad set is created; create a new ad set to change placements"
    );
  });

  it("refuses placements outside the allowlist before any read", () => {
    expect(
      invalidMessage("createAdSet", {
        ...adSet,
        targeting: {
          ...adSet.targeting,
          publisher_platforms: ["facebook"],
          facebook_positions: ["notification"],
        },
      })
    ).toMatch(/^targeting\.facebook_positions\[0\]: must be "feed"/u);
  });
});

describe("Meta Code Mode campaign bidding", () => {
  it("defaults the bid strategy only for a campaign budget", async () => {
    const { client, posts } = fakeClient({});
    const base = { name: "Drive", objective: "OUTCOME_TRAFFIC" };
    await written("createCampaign", client, base);
    await written("createCampaign", client, { ...base, lifetimeBudget: 7 });
    expect(posts[0]?.input).not.toHaveProperty("bidStrategy");
    expect(posts[1]?.input).toMatchObject({
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      lifetimeBudget: 7,
    });
  });

  it("sets and verifies the campaign bid strategy, and getCampaign returns it", async () => {
    const objects: Record<string, Record<string, unknown>> = {
      "103": campaignWithBudget,
    };
    const { client, posts } = fakeClient(objects);
    const result = await written("updateCampaign", client, {
      campaignId: "103",
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(posts[0]?.input).toMatchObject({
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(result.verification?.field).toBe("bidStrategy");
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "bidStrategy"
    );
    objects["103"] = {
      ...campaignWithBudget,
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    };
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
    const read = await written("getCampaign", client, { campaignId: "103" });
    expect(read.value).toMatchObject({
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    });
  });

  it("refuses a campaign bid strategy without a campaign budget", async () => {
    const { client, posts } = fakeClient({ "104": campaignWithoutBudget });
    const failure = await refusal(
      prepared("updateCampaign", client, {
        campaignId: "104",
        bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      })
    );
    expect(failure).toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringMatching(/^bidStrategy: applies only/u),
    });
    expect(posts).toHaveLength(0);
  });

  it.each([
    [{ bidStrategy: "LOWEST_COST_WITHOUT_CAP" }, "bidStrategy"],
    [{ bidStrategy: "COST_CAP", bidAmount: 2 }, "bidStrategy"],
    [{ bidStrategy: "LOWEST_COST_WITH_BID_CAP", bidAmount: 2 }, "bidStrategy"],
  ])(
    "refuses ad set bidding %o under a campaign budget",
    async (bid, field) => {
      const { client, posts } = fakeClient({ "103": campaignWithBudget });
      const failure = await refusal(
        prepared("createAdSet", client, { ...adSet, ...bid })
      );
      expect(failure).toStrictEqual({
        code: "invalid_input",
        inputMessage: expect.stringMatching(
          new RegExp(
            `^${field}: the campaign has a campaign budget, so the campaign controls bidding`,
            "u"
          )
        ),
      });
      expect(posts).toHaveLength(0);
    }
  );

  it.each([{ bidAmount: 1 }, { bidStrategy: "COST_CAP" }])(
    "tells a caller with an incomplete bid %o to omit both fields under a campaign budget",
    (bid) => {
      expect(invalidMessage("createAdSet", { ...adSet, ...bid })).toContain(
        "the campaign controls bidding: omit both bidStrategy and bidAmount"
      );
    }
  );

  it("keeps ad set bidding under a campaign without a budget", async () => {
    const { client, posts } = fakeClient({
      "104": campaignWithoutBudget,
    });
    await written("createAdSet", client, {
      ...adSet,
      campaignId: "104",
      bidStrategy: "COST_CAP",
      bidAmount: 2,
    });
    expect(posts[0]?.input).toMatchObject({ bidAmount: 2 });
  });
});

describe("Meta Code Mode in-place edit history", () => {
  const ad = {
    ...paused,
    id: "101",
    account_id: "70001",
    adset_id: "111",
    campaign_id: "103",
    creative: { id: "112" },
    name: "Spring ad",
  };
  const creative = {
    id: "102",
    account_id: "70001",
    authorization_category: "NONE",
  };
  const adSetObject = {
    ...paused,
    id: "111",
    account_id: "70001",
    campaign_id: "103",
    daily_budget: "1500",
    start_time: "2026-12-01T00:00:00-0800",
    end_time: "1969-12-31T15:59:59-0800",
  };

  it("records the replaced creative, name and status of an ad", async () => {
    const { client } = fakeClient({
      "101": ad,
      "102": creative,
      "103": campaignWithBudget,
      // A Facebook-only ad set: the replacement needs no Instagram identity.
      "111": {
        ...adSetObject,
        targeting: { publisher_platforms: ["facebook"] },
      },
    });
    const step = await prepared("updateAd", client, {
      adId: "101",
      creativeId: "102",
      name: "Spring ad v2",
    });
    expect(step.history).toStrictEqual({
      creativeIdBefore: "112",
      creativeIdAfter: "102",
      nameBefore: "Spring ad",
      nameAfter: "Spring ad v2",
    });
    const archived = await prepared("updateAd", client, {
      adId: "101",
      status: "ARCHIVED",
    });
    expect(archived.history).toStrictEqual({
      statusBefore: "PAUSED",
      statusAfter: "ARCHIVED",
    });
  });

  it("records campaign budget, status and bid strategy in currency units", async () => {
    const { client } = fakeClient({
      "103": { ...campaignWithBudget, daily_budget: "1500" },
    });
    const step = await prepared("updateCampaign", client, {
      campaignId: "103",
      dailyBudget: 25,
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    });
    expect(step.history).toStrictEqual({
      dailyBudgetBefore: 15,
      dailyBudgetAfter: 25,
      bidStrategyBefore: null,
      bidStrategyAfter: "LOWEST_COST_WITHOUT_CAP",
    });
    const archived = await prepared("updateCampaign", client, {
      campaignId: "103",
      status: "ARCHIVED",
    });
    expect(archived.history).toStrictEqual({
      statusBefore: "PAUSED",
      statusAfter: "ARCHIVED",
    });
  });

  it("records an ad set schedule with Graph offsets normalized and placeholders as unset", async () => {
    const { client } = fakeClient({
      "103": campaignWithBudget,
      "111": adSetObject,
    });
    const step = await prepared("updateAdSet", client, {
      adSetId: "111",
      lifetimeBudget: 42,
      startTime: "2027-01-02T00:00:00Z",
      endTime: "2027-01-09T00:00:00Z",
    });
    expect(step.history).toStrictEqual({
      lifetimeBudgetBefore: null,
      lifetimeBudgetAfter: 42,
      startTimeBefore: "2026-12-01T00:00:00-08:00",
      startTimeAfter: "2027-01-02T00:00:00Z",
      endTimeBefore: null,
      endTimeAfter: "2027-01-09T00:00:00Z",
    });
  });

  it("omits an unreadable prior value but keeps unset ones as null", async () => {
    const { client } = fakeClient({
      "103": campaignWithBudget,
      "111": {
        ...adSetObject,
        daily_budget: "unknown",
        lifetime_budget: "0",
        start_time: "invalid",
        end_time: undefined,
      },
    });
    const step = await prepared("updateAdSet", client, {
      adSetId: "111",
      dailyBudget: 20,
      startTime: "2027-01-02T00:00:00Z",
      endTime: "2027-01-09T00:00:00Z",
    });
    expect(step.history).toStrictEqual({
      dailyBudgetAfter: 20,
      startTimeAfter: "2027-01-02T00:00:00Z",
      endTimeBefore: null,
      endTimeAfter: "2027-01-09T00:00:00Z",
    });
  });

  it("refuses a name with a split character but accepts a whole emoji", () => {
    const emoji = String.fromCodePoint(0x1_f6_00);
    expect(
      invalidMessage("updateAd", { adId: "101", name: `Spring ${emoji[0]}` })
    ).toBe(
      "name: must not contain a split character (an unpaired UTF-16 surrogate)"
    );
    expect(
      method("updateAd").inputSchema.safeParse({
        adId: "101",
        name: `Spring ${emoji}`,
      }).success
    ).toBeTruthy();
  });

  it("omits a budget pair when the client has no currency offset", async () => {
    const { client } = fakeClient(
      { "103": campaignWithBudget, "111": adSetObject },
      null
    );
    const step = await prepared("updateAdSet", client, {
      adSetId: "111",
      dailyBudget: 20,
      status: "PAUSED",
    });
    expect(step.history).toStrictEqual({
      statusBefore: "PAUSED",
      statusAfter: "PAUSED",
    });
  });
});
