import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import {
  createMetaAdsClient,
  MetaAdsAmbiguousWriteError,
  MetaAdsApiError,
  MetaAdsRateLimitError,
} from "./index.js";
import type { MetaAdsClient } from "./index.js";

// The fixes #3151 asks for after the paused live create: the region
// readback false alarm, readable ad set targeting, the dry run in the
// ledger, the missing reads and Page-only connections. Synthetic account,
// Page, campaign and ad set ids only. 3847 (California) and 6 (English
// (US)) are Meta's public targeting catalog keys, not tenant identifiers.
const ACCOUNT = "70001";
const FOREIGN_ACCOUNT = "70002";
const PAGE = "501";
const INSTAGRAM = "801";
const PAGE_BACKED = "901";
// What a boost's readback shows when Meta omits the Project's account.
const MISSING_ACTOR =
  'none. The creative has no Instagram account and Loop cannot add one to it: create a new creative with createAdCreative, or use an ad set with publisher_platforms ["facebook"]';
const CALIFORNIA = "3847";
const ENGLISH_US = 6;
const HASHES = ["a", "b"].map((char) => char.repeat(32));

type Inventory = typeof metaCodeModeInventory;
type MethodName = {
  [K in keyof Inventory]: Inventory[K] extends "excluded" ? never : K;
}[keyof Inventory];
type MethodContext = NonNullable<
  Parameters<Exclude<Inventory["createAdSet"], "excluded">["prepare"]>[4]
>;

function method(name: MethodName) {
  const value = metaCodeModeInventory[name];
  if (value === "excluded") {
    throw new Error(`${name} is excluded`);
  }
  return value;
}

interface Call {
  method: string;
  input: unknown;
}

/**
 * Meta's ad set read for a single-region, single-locale ad set: the region
 * as GET /search?type=adgeolocation names it (key, name, country), Meta's
 * default location_types, and the defaults Meta fills in (ages, Advantage+
 * audience, brand safety). Shapes from the Marketing API v25.0 basic
 * targeting and targeting search references, read 2026-11-24; the v26.0
 * and v27.0 changelogs (re-read 2026-12-15, #3159) change none of them.
 */
const californiaEnglishReadback = {
  age_max: 65,
  age_min: 18,
  brand_safety_content_filter_levels: ["FACEBOOK_RELAXED", "AN_RELAXED"],
  geo_locations: {
    location_types: ["home", "recent"],
    regions: [{ country: "US", key: CALIFORNIA, name: "California" }],
  },
  locales: [ENGLISH_US],
  targeting_automation: { advantage_audience: 0 },
};

const californiaEnglish = {
  geo_locations: { regions: [{ key: CALIFORNIA }] },
  locales: [ENGLISH_US],
};

function fakeClient(
  options: {
    adSetTargeting?: unknown;
    adSetCampaignId?: string;
    validation?: "unsuccessful" | "refused" | "ambiguous";
    images?: unknown[];
    searchRows?: unknown[];
    accountId?: string;
    /** The Page's page-backed Instagram account: an id, none, or a refusal. */
    pageBacked?: string | "refused" | "rate-limited";
    pageTasks?: string[];
    adSetPlatforms?: string[];
    /** The creative's instagram_user_id as Meta reads it back, if any. */
    creativeInstagram?: string | null;
  } = {}
) {
  const calls: Call[] = [];
  const record =
    (name: string, reply: (input: unknown) => unknown) =>
    async (input: unknown) => {
      calls.push({ method: name, input });
      return reply(input);
    };
  const created = (newId: string) => () => ({
    id: newId,
    providerRequestId: "trace-create",
  });
  const accountId = options.accountId ?? ACCOUNT;
  const client = {
    getAdAccount: record("getAdAccount", () => ({
      account_id: accountId,
      account_status: 1,
      currency: "USD",
      id: `act_${accountId}`,
      name: "Synthetic account",
      providerRequestId: "trace-account",
      timezone_name: "America/Los_Angeles",
    })),
    getPageAccess: record("getPageAccess", () => ({
      accessToken: "synthetic-page-token",
      id: PAGE,
      tasks: options.pageTasks ?? ["ADVERTISE"],
    })),
    getPageBackedInstagramAccount: record(
      "getPageBackedInstagramAccount",
      () => {
        if (options.pageBacked === "refused") {
          throw new MetaAdsApiError({ code: 100, message: "Unsupported" });
        }
        if (options.pageBacked === "rate-limited") {
          throw new MetaAdsRateLimitError(
            { code: 17, message: "Slow down" },
            { attempts: 1, retryAfterMs: undefined }
          );
        }
        return options.pageBacked ? { id: options.pageBacked } : undefined;
      }
    ),
    findAdImageByHash: record("findAdImageByHash", (input) => ({
      hash: (input as { hash: string }).hash,
    })),
    getCampaign: record("getCampaign", () => ({
      account_id: ACCOUNT,
      effective_status: "PAUSED",
      id: "103",
      name: "Winter",
      special_ad_categories: [],
      status: "PAUSED",
    })),
    getAdSet: record("getAdSet", () => ({
      account_id: ACCOUNT,
      campaign_id: options.adSetCampaignId ?? "103",
      daily_budget: "100",
      effective_status: "PAUSED",
      id: "111",
      status: "PAUSED",
      targeting:
        options.adSetTargeting ??
        (options.adSetPlatforms
          ? { publisher_platforms: options.adSetPlatforms }
          : undefined),
    })),
    getAdCreative: record("getAdCreative", () => {
      const actor = options.creativeInstagram;
      return {
        account_id: ACCOUNT,
        authorization_category: "NONE",
        id: "112",
        object_story_id: `${PAGE}_7001`,
        ...(actor ? { instagram_user_id: actor } : {}),
      };
    }),
    getPagePost: record("getPagePost", (input) => ({
      from: { id: PAGE },
      id: (input as { postId: string }).postId,
      is_eligible_for_promotion: true,
      promotable_id: (input as { postId: string }).postId,
    })),
    validateCreate: record("validateCreate", () => {
      if (options.validation === "refused") {
        throw new MetaAdsApiError({
          code: 100,
          fbtrace_id: "trace-validation",
          message: "Invalid parameter",
        });
      }
      if (options.validation === "ambiguous") {
        throw new MetaAdsAmbiguousWriteError({
          method: "POST",
          path: "campaigns",
          providerRequestId: "trace-validation",
        });
      }
      return {
        providerRequestId: "trace-validation",
        success: options.validation !== "unsuccessful",
      };
    }),
    listAdImages: record("listAdImages", (input) => {
      (input as { onRequestId?: (id: string) => void }).onRequestId?.(
        "trace-images"
      );
      return options.images ?? [];
    }),
    searchAdTargeting: record("searchAdTargeting", (input) => {
      (input as { onRequestId?: (id: string) => void }).onRequestId?.(
        "trace-search"
      );
      return options.searchRows ?? [];
    }),
    updateAd: record("updateAd", () => ({
      providerRequestId: "trace-update",
      success: true,
    })),
    getAd: record("getAd", () => ({
      account_id: ACCOUNT,
      adset_id: "111",
      campaign_id: "103",
      creative: { id: "110" },
      effective_status: "PAUSED",
      id: "101",
      name: "Winter ad",
      status: "PAUSED",
    })),
    createCampaign: record("createCampaign", created("103")),
    createAdSet: record("createAdSet", created("111")),
    createAdCreative: record("createAdCreative", created("112")),
    createAd: record("createAd", created("101")),
    getMoneyOffset: () => 100,
  } as unknown as MetaAdsClient;
  const sent = (name: string) =>
    calls.find((call) => call.method === name)?.input;
  const methods = () => calls.map((call) => call.method);
  return { calls, client, methods, sent };
}

const WITH_INSTAGRAM: MethodContext = { instagramUserId: INSTAGRAM };

async function prepare(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown,
  context: MethodContext = WITH_INSTAGRAM
) {
  const prepared = await method(name).prepare(
    client,
    input,
    ACCOUNT,
    PAGE,
    context
  );
  if (!("run" in prepared)) {
    throw new Error("expected a single call");
  }
  return prepared;
}

async function written(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown,
  context?: MethodContext
) {
  const prepared = await prepare(name, client, input, context);
  return prepared.run();
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return classifyMetaCodeModeError(error);
  }
  throw new Error("expected a refusal");
}

const adSet = (targeting: unknown) => ({
  billingEvent: "IMPRESSIONS",
  campaignId: "103",
  dailyBudget: 1,
  name: "California English",
  optimizationGoal: "LINK_CLICKS",
  targeting,
});

/** The readback verdict for a California, English (US) ad set. */
async function verdict(readback: unknown) {
  const { client } = fakeClient({ adSetTargeting: readback });
  const result = await written("createAdSet", client, adSet(californiaEnglish));
  const field = await result.verification?.unverifiedField();
  return { field, mismatch: result.verification?.mismatch?.() };
}

const withGeo = (geo: Record<string, unknown>) => ({
  ...californiaEnglishReadback,
  geo_locations: { ...californiaEnglishReadback.geo_locations, ...geo },
});

describe("Meta Code Mode region readback (#3151)", () => {
  it("verifies Meta's documented single-region, single-locale ad set", async () => {
    await expect(verdict(californiaEnglishReadback)).resolves.toStrictEqual({
      field: undefined,
      mismatch: undefined,
    });
  });

  it.each([
    ["the region key as a number", withGeo({ regions: [{ key: 3847 }] })],
    [
      "the region with the search result's metadata",
      withGeo({
        regions: [
          {
            country_code: "US",
            country_name: "United States",
            key: CALIFORNIA,
            name: "California",
            supports_city: true,
            supports_region: true,
            type: "region",
          },
        ],
      }),
    ],
    [
      "the region twice",
      withGeo({ regions: [{ key: CALIFORNIA }, { key: 3847 }] }),
    ],
    [
      "location_types in another order",
      withGeo({ location_types: ["recent", "home"] }),
    ],
    ["home alone", withGeo({ location_types: ["home"] })],
    [
      "no location_types",
      {
        ...californiaEnglishReadback,
        geo_locations: { regions: [{ key: CALIFORNIA }] },
      },
    ],
    ["an empty countries list", withGeo({ countries: [] })],
    ["empty cities and zips lists", withGeo({ cities: [], zips: [] })],
    ["an empty places object", withGeo({ places: {} })],
    [
      "the locale as a string",
      { ...californiaEnglishReadback, locales: ["6"] },
    ],
  ])("accepts %s", async (_name, readback) => {
    await expect(verdict(readback)).resolves.toMatchObject({
      field: undefined,
    });
  });

  it.each([
    [
      "a city beside the region",
      withGeo({ cities: [{ key: "999003", radius: 10 }] }),
      "geo_locations.cities",
      "absent",
      '[{"key":"999003","radius":10}]',
    ],
    [
      "the country beside the region",
      withGeo({ countries: ["US"] }),
      "geo_locations.countries",
      "absent",
      '["US"]',
    ],
    [
      "travellers as well as residents",
      withGeo({ location_types: ["home", "recent", "travel_in"] }),
      "geo_locations.location_types",
      '["frequently_in","home","recent"]',
      '["home","recent","travel_in"]',
    ],
    [
      "a zip beside the region",
      withGeo({ zips: [{ key: "US:94105" }] }),
      "geo_locations.zips",
      "absent",
      '[{"key":"US:94105"}]',
    ],
    [
      "a country group",
      withGeo({ country_groups: ["worldwide"] }),
      "geo_locations.country_groups",
      "absent",
      '["worldwide"]',
    ],
    [
      "a key Loop does not know",
      withGeo({ location_cluster_ids: [{ key: "1" }] }),
      "geo_locations.location_cluster_ids",
      "absent",
      '[{"key":"1"}]',
    ],
    [
      "another region",
      withGeo({ regions: [{ key: "3848" }] }),
      "geo_locations.regions",
      '["3847"]',
      '[{"key":"3848"}]',
    ],
    [
      "an extra region",
      withGeo({ regions: [{ key: CALIFORNIA }, { key: "3848" }] }),
      "geo_locations.regions",
      '["3847"]',
      '[{"key":"3847"},{"key":"3848"}]',
    ],
    [
      "a region key in a shape Loop cannot read",
      withGeo({ regions: [{ key: { id: CALIFORNIA } }] }),
      "geo_locations.regions",
      '["3847"]',
      '[{"key":{"id":"3847"}}]',
    ],
    [
      "no geo_locations",
      { ...californiaEnglishReadback, geo_locations: undefined },
      "geo_locations",
      '{"regions":[{"key":"3847"}]}',
      "absent",
    ],
  ])(
    "leaves the regions unverified and names the key for %s",
    async (_name, readback, key, expected, observed) => {
      await expect(verdict(readback)).resolves.toStrictEqual({
        field: "regions",
        mismatch: { key, expected, observed },
      });
    }
  );

  it("names a locale that differs", async () => {
    await expect(
      verdict({ ...californiaEnglishReadback, locales: [6, 24] })
    ).resolves.toStrictEqual({
      field: "locales",
      mismatch: {
        key: "targeting.locales",
        expected: "[6]",
        observed: "[6,24]",
      },
    });
  });

  it("names campaign_id when the ad set reads back under another campaign", async () => {
    const { client } = fakeClient({
      adSetCampaignId: "104",
      adSetTargeting: californiaEnglishReadback,
    });
    const result = await written(
      "createAdSet",
      client,
      adSet(californiaEnglish)
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "regions"
    );
    expect(result.verification?.mismatch?.()).toStrictEqual({
      key: "campaign_id",
      expected: '"103"',
      observed: '"104"',
    });
  });

  it("bounds an observed value and keeps it printable", async () => {
    const { mismatch } = await verdict(
      withGeo({
        cities: Array.from({ length: 50 }, (_value, index) => ({
          key: String(900_000 + index),
          name: "São Paulo",
        })),
      })
    );
    expect(mismatch?.observed.length).toBeLessThanOrEqual(200);
    expect(mismatch?.observed).toMatch(/^[\u0020-\u007E]+\.\.\.$/u);
  });

  it("names a key Meta reports with unusual characters as ?", async () => {
    const { mismatch } = await verdict(
      withGeo({ "Weird-Key": [{ key: "1" }] })
    );
    expect(mismatch?.key).toBe("geo_locations.?");
  });
});

describe("Meta Code Mode getAdSet targeting (#3151)", () => {
  it("returns the audience an operator verifies", async () => {
    const { client } = fakeClient({
      adSetTargeting: {
        ...californiaEnglishReadback,
        facebook_positions: ["feed"],
        publisher_platforms: ["facebook", "instagram"],
        instagram_positions: ["stream", "story"],
      },
    });
    const result = await written("getAdSet", client, { adSetId: "111" });
    expect(result.value).toMatchObject({
      targeting: {
        age_max: 65,
        age_min: 18,
        facebook_positions: ["feed"],
        geo_locations: {
          location_types: ["home", "recent"],
          regions: [{ country: "US", key: CALIFORNIA, name: "California" }],
        },
        instagram_positions: ["stream", "story"],
        locales: ["6"],
        publisher_platforms: ["facebook", "instagram"],
        targeting_automation: { advantage_audience: 0 },
      },
    });
    // Fields an operator does not need stay out.
    expect(JSON.stringify(result.value)).not.toContain("brand_safety");
  });

  it("names any other geo inclusion in otherKeys", async () => {
    const { client } = fakeClient({
      adSetTargeting: withGeo({ cities: [{ key: "999003" }], zips: [] }),
    });
    const result = await written("getAdSet", client, { adSetId: "111" });
    expect(result.value).toMatchObject({
      targeting: { geo_locations: { otherKeys: ["cities"] } },
    });
  });

  it("leaves out a field in an unexpected shape and keeps the rest", async () => {
    const { client } = fakeClient({
      adSetTargeting: { ...californiaEnglishReadback, age_min: "eighteen" },
    });
    const result = await written("getAdSet", client, { adSetId: "111" });
    const { targeting } = result.value as {
      targeting: Record<string, unknown>;
    };
    expect(targeting.age_min).toBeUndefined();
    expect(targeting.age_max).toBe(65);
  });

  it.each([
    ["absent", {}],
    ["undefined", { targeting: undefined }],
  ])("omits targeting when Meta reports none (%s)", async (_name, extra) => {
    const { client } = fakeClient();
    const base = await client.getAdSet({ adSetId: "111" });
    const { targeting: _targeting, ...withoutTargeting } = base;
    const reported = { ...withoutTargeting, ...extra };
    const result = await written(
      "getAdSet",
      { ...client, getAdSet: async () => reported } as MetaAdsClient,
      { adSetId: "111" }
    );
    expect((result.value as { targeting?: unknown }).targeting).toBeUndefined();
  });

  it("returns empty targeting for targeting in another shape", async () => {
    const { client } = fakeClient({ adSetTargeting: "unexpected" });
    const result = await written("getAdSet", client, { adSetId: "111" });
    expect(result.value).toMatchObject({ targeting: {} });
  });
});

describe("Meta Code Mode dry runs in the activity detail (#3151)", () => {
  const creates = [
    ["createCampaign", { name: "Winter", objective: "OUTCOME_TRAFFIC" }],
    ["createAdSet", adSet(californiaEnglish)],
    ["createAd", { adsetId: "111", creativeId: "112", name: "Winter ad" }],
    [
      "createAdCreative",
      {
        name: "Winter ad",
        objectStorySpec: {
          link_data: {
            image_hash: HASHES[0],
            link: "https://example.test/landing",
            message: "Copy",
          },
          page_id: PAGE,
        },
      },
    ],
  ] as const;

  it.each(creates)(
    "%s records a passed dry run and its trace",
    async (name, input) => {
      const audit = vi.fn<NonNullable<MethodContext["audit"]>>();
      const { client } = fakeClient({ creativeInstagram: INSTAGRAM });
      await written(
        name,
        client,
        { ...input, validateFirst: true },
        { audit, instagramUserId: INSTAGRAM }
      );
      expect(audit).toHaveBeenCalledWith({
        validateOnly: "passed",
        validateOnlyRequestId: "trace-validation",
      });
    }
  );

  it.each([
    ["refused", "refused"],
    ["unsuccessful", "unsuccessful"],
    ["ambiguous", "ambiguous"],
  ] as const)(
    "records a %s dry run and sends no create",
    async (validation, outcome) => {
      const audit = vi.fn<NonNullable<MethodContext["audit"]>>();
      const { calls, client } = fakeClient({ validation });
      const step = await prepare(
        "createCampaign",
        client,
        { name: "Winter", objective: "OUTCOME_TRAFFIC", validateFirst: true },
        { audit }
      );
      await expect(step.run()).rejects.toThrow(Error);
      expect(audit).toHaveBeenCalledWith({
        validateOnly: outcome,
        validateOnlyRequestId: "trace-validation",
      });
      expect(calls.map((call) => call.method)).not.toContain("createCampaign");
    }
  );

  it("records nothing without validateFirst", async () => {
    const audit = vi.fn<NonNullable<MethodContext["audit"]>>();
    const { client } = fakeClient();
    await written(
      "createCampaign",
      client,
      { name: "Winter", objective: "OUTCOME_TRAFFIC" },
      { audit }
    );
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("Meta Code Mode listAdImages (#3151)", () => {
  const own = (hash: string, extra: Record<string, unknown> = {}) => ({
    account_id: ACCOUNT,
    created_time: "2026-12-01T10:00:00-0800",
    hash,
    height: 628,
    name: "square.png",
    status: "ACTIVE",
    width: 1200,
    ...extra,
  });

  it("lists the account's images with hash, name and dimensions", async () => {
    const { client, sent } = fakeClient({ images: [own(HASHES[0] ?? "")] });
    const result = await written("listAdImages", client, {
      hashes: [HASHES[0]],
      limit: 10,
    });
    expect(sent("listAdImages")).toMatchObject({
      hashes: [HASHES[0]],
      maxResults: 10,
    });
    expect(result.value).toStrictEqual({
      imageCount: 1,
      images: [
        {
          createdTime: "2026-12-01T10:00:00-0800",
          height: 628,
          imageHash: HASHES[0],
          name: "square.png",
          status: "ACTIVE",
          width: 1200,
        },
      ],
      limit: 10,
      truncated: false,
    });
  });

  it.each([
    ["another account's image", { account_id: FOREIGN_ACCOUNT }],
    ["an image with no account", { account_id: undefined }],
    ["an image with a malformed hash", { hash: "not-a-hash" }],
  ])("refuses %s", async (_name, extra) => {
    const { client } = fakeClient({
      images: [own(HASHES[0] ?? ""), own(HASHES[1] ?? "", extra)],
    });
    const refused = await refusal(written("listAdImages", client, {}));
    expect(refused.code).toBe("target_unverified");
  });

  it("refuses a hash that is not an image hash before any request", () => {
    const parsed = method("listAdImages").inputSchema.safeParse({
      hashes: ["abc"],
    });
    expect(parsed.success).toBeFalsy();
  });
});

describe("Meta Code Mode searchAdTargeting (#3151)", () => {
  it("returns region keys in the shape createAdSet takes", async () => {
    const { client, sent } = fakeClient({
      searchRows: [
        {
          country_code: "US",
          country_name: "United States",
          key: CALIFORNIA,
          name: "California",
          supports_city: true,
          supports_region: true,
          type: "region",
        },
        { key: "US", name: "United States", type: "country" },
        { key: "not a key", name: "Bad", type: "region" },
      ],
    });
    const result = await written("searchAdTargeting", client, {
      countryCode: "US",
      kind: "region",
      query: "Calif",
    });
    expect(sent("searchAdTargeting")).toStrictEqual({
      countryCode: "US",
      kind: "region",
      limit: 25,
      onRequestId: expect.any(Function),
      query: "Calif",
    });
    expect(result.value).toStrictEqual({
      matchCount: 1,
      matches: [
        {
          countryCode: "US",
          countryName: "United States",
          key: CALIFORNIA,
          name: "California",
        },
      ],
    });
    // The key passes createAdSet's own schema.
    expect(
      method("createAdSet").inputSchema.safeParse(
        adSet({ geo_locations: { regions: [{ key: CALIFORNIA }] } })
      ).success
    ).toBeTruthy();
  });

  it("returns locale keys as numbers", async () => {
    const { client } = fakeClient({
      searchRows: [
        { key: 6, name: "English (US)" },
        { key: "24", name: "English (UK)" },
      ],
    });
    const result = await written("searchAdTargeting", client, {
      kind: "locale",
      query: "English",
    });
    expect(result.value).toStrictEqual({
      matchCount: 2,
      matches: [
        { key: 6, name: "English (US)" },
        { key: 24, name: "English (UK)" },
      ],
    });
  });

  it("refuses countryCode with a locale search", () => {
    expect(
      method("searchAdTargeting").inputSchema.safeParse({
        countryCode: "US",
        kind: "locale",
        query: "English",
      }).success
    ).toBeFalsy();
  });

  it("sends Meta's documented search parameters", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: `act_${ACCOUNT}`,
      fetch: fetchMock,
    });
    await client.searchAdTargeting({
      countryCode: "US",
      kind: "region",
      query: "Calif",
    });
    await client.searchAdTargeting({ kind: "locale", query: "English" });
    const [region, locale] = fetchMock.mock.calls.map(
      (call) => new URL(String(call[0]))
    );
    expect(region?.pathname).toBe("/v27.0/search");
    expect(Object.fromEntries(region?.searchParams ?? [])).toMatchObject({
      country_code: "US",
      location_types: '["region"]',
      q: "Calif",
      type: "adgeolocation",
    });
    expect(Object.fromEntries(locale?.searchParams ?? [])).toMatchObject({
      q: "English",
      type: "adlocale",
    });
    expect(locale?.searchParams.has("location_types")).toBeFalsy();
  });

  it("lists images from the connected account's own edge", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: `act_${ACCOUNT}`,
      fetch: fetchMock,
    });
    await client.listAdImages({ hashes: [HASHES[0] ?? ""], pageSize: 10 });
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe(`/v27.0/act_${ACCOUNT}/adimages`);
    expect(url.searchParams.get("fields")).toContain("account_id");
    expect(url.searchParams.get("hashes")).toBe(JSON.stringify([HASHES[0]]));
  });
});

describe("Meta Code Mode getAdAccount (#3151)", () => {
  it("returns the currency, Page and Instagram account the connection holds", async () => {
    const { client } = fakeClient();
    const result = await written("getAdAccount", client, {});
    expect(result.value).toStrictEqual({
      accountStatus: 1,
      currency: "USD",
      instagramIdentity: "instagram_account",
      instagramUserId: INSTAGRAM,
      name: "Synthetic account",
      pageId: PAGE,
      timezoneName: "America/Los_Angeles",
    });
    expect(result.providerRequestId).toBe("trace-account");
  });

  it.each([
    [PAGE_BACKED, "page_backed_instagram_account", PAGE_BACKED],
    [undefined, "none", null],
  ] as const)(
    "reports a Page-only connection's identity (Page-backed %s)",
    async (pageBacked, identity, instagramUserId) => {
      const { client } = fakeClient(pageBacked ? { pageBacked } : {});
      const result = await written("getAdAccount", client, undefined, {});
      expect(result.value).toMatchObject({
        instagramIdentity: identity,
        instagramUserId,
        pageId: PAGE,
      });
    }
  );

  it("refuses when Meta reports another account", async () => {
    const { client } = fakeClient({ accountId: FOREIGN_ACCOUNT });
    const refused = await refusal(written("getAdAccount", client, {}));
    expect(refused.code).toBe("target_unverified");
  });
});

describe("Meta Code Mode Page-only connection (#3151)", () => {
  const pageOnly: MethodContext = {};
  const link = {
    link: "https://example.test/landing",
    message: "Copy",
    name: "Headline",
  };
  const singleImage = {
    name: "Winter ad",
    objectStorySpec: {
      link_data: { ...link, image_hash: HASHES[0] },
      page_id: PAGE,
    },
    validateFirst: true,
  };
  const placementImages = (secondPlatforms: string[]) => ({
    name: "Winter ad",
    objectStorySpec: { link_data: link, page_id: PAGE },
    placementImages: [
      {
        imageHash: HASHES[0],
        label: "feed",
        placements: {
          facebookPositions: ["feed"],
          publisherPlatforms: ["facebook"],
        },
      },
      {
        imageHash: HASHES[1],
        label: "second",
        placements: { publisherPlatforms: secondPlatforms },
      },
    ],
  });
  const ad = { adsetId: "111", creativeId: "112", name: "Winter ad" };
  const noIdentity =
    /^placements: no Instagram identity\. .*Create a Page-backed Instagram account in Ads Manager.*drop Instagram placements/u;

  describe("with a Page-backed Instagram account", () => {
    it("reads it through the Project Page's own token and sends it on a link creative", async () => {
      const { calls, client, sent } = fakeClient({ pageBacked: PAGE_BACKED });
      await written("createAdCreative", client, singleImage, pageOnly);
      expect(
        calls.find((call) => call.method === "getPageBackedInstagramAccount")
          ?.input
      ).toStrictEqual({
        accessToken: "synthetic-page-token",
        pageId: PAGE,
      });
      expect(sent("createAdCreative")).toMatchObject({
        objectStorySpec: { instagram_user_id: PAGE_BACKED, page_id: PAGE },
      });
    });

    it("sends it on placement images that name Instagram", async () => {
      const { client, sent } = fakeClient({ pageBacked: PAGE_BACKED });
      await written(
        "createAdCreative",
        client,
        placementImages(["instagram"]),
        pageOnly
      );
      expect(JSON.stringify(sent("createAdCreative"))).toContain(
        `"instagram_user_id":"${PAGE_BACKED}"`
      );
    });

    it("sends it on a Page post boost", async () => {
      const { client, sent } = fakeClient({ pageBacked: PAGE_BACKED });
      const result = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        pageOnly
      );
      expect(sent("createAdCreative")).toStrictEqual({
        instagramUserId: PAGE_BACKED,
        name: "Boost",
        objectStoryId: `${PAGE}_7001`,
      });
      await expect(
        result.verification?.unverifiedField()
      ).resolves.toBeUndefined();
    });

    it("verifies a Page post boost Meta reads back without the Page-backed actor, and sends a Facebook-only ad", async () => {
      // The Page-backed account is not the Project's own, so its readback
      // is not required: Facebook-only placements need no identity.
      const { client, methods, sent } = fakeClient({
        adSetPlatforms: ["facebook"],
        creativeInstagram: null,
        pageBacked: PAGE_BACKED,
      });
      const creative = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        pageOnly
      );
      expect(sent("createAdCreative")).toMatchObject({
        instagramUserId: PAGE_BACKED,
      });
      await expect(
        creative.verification?.unverifiedField()
      ).resolves.toBeUndefined();
      const result = await written("createAd", client, ad, pageOnly);
      expect(result.success).toBeTruthy();
      expect(methods().filter((name) => name === "createAd")).toHaveLength(1);
    });

    it("creates an ad under automatic placements whose creative carries it", async () => {
      const { client } = fakeClient({
        creativeInstagram: PAGE_BACKED,
        pageBacked: PAGE_BACKED,
      });
      const result = await written("createAd", client, ad, pageOnly);
      expect(result.success).toBeTruthy();
    });
  });

  describe("with the Project's own Instagram account (#3170)", () => {
    it("sends it on a Page post boost, with no Page-backed read", async () => {
      const { client, methods, sent } = fakeClient({
        creativeInstagram: INSTAGRAM,
        pageBacked: PAGE_BACKED,
      });
      const result = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        WITH_INSTAGRAM
      );
      expect(sent("createAdCreative")).toStrictEqual({
        instagramUserId: INSTAGRAM,
        name: "Boost",
        objectStoryId: `${PAGE}_7001`,
      });
      expect(methods()).not.toContain("getPageBackedInstagramAccount");
      await expect(
        result.verification?.unverifiedField()
      ).resolves.toBeUndefined();
    });

    // The reviewer's three readbacks of the actor a boost sent (#3205 r1).
    it.each([
      {
        createAdSends: 1,
        observed: INSTAGRAM,
        unverified: undefined,
      },
      {
        createAdSends: 0,
        observed: "999",
        unverified: { expected: `"${INSTAGRAM}"`, observed: '"999"' },
      },
      {
        createAdSends: 0,
        observed: null,
        unverified: { expected: `"${INSTAGRAM}"`, observed: MISSING_ACTOR },
      },
    ] as const)(
      "boosts the Page post into automatic placements only when Meta reads back the sent actor ($observed)",
      async ({ createAdSends, observed, unverified }) => {
        const { client, methods } = fakeClient({ creativeInstagram: observed });
        const creative = await written(
          "createAdCreative",
          client,
          { name: "Boost", objectStoryId: "7001" },
          WITH_INSTAGRAM
        );
        const field = await creative.verification?.unverifiedField();
        expect(field).toBe(unverified ? "instagramUserId" : undefined);
        expect(creative.verification?.mismatch?.()).toStrictEqual(
          unverified ? { key: "instagram_user_id", ...unverified } : undefined
        );
        // The script stops at an unverified creative, as Code Mode's host
        // does; a verified one goes on to the ad.
        const sentAd = field
          ? undefined
          : await written("createAd", client, ad, WITH_INSTAGRAM);
        expect(sentAd?.success ?? false).toBe(field === undefined);
        expect(methods().filter((name) => name === "createAd")).toHaveLength(
          createAdSends
        );
        expect(methods()).not.toContain("getPageBackedInstagramAccount");
      }
    );

    it("returns the create-new-creative advice on the boost's own ambiguous result when Meta omits the actor", async () => {
      const { calls, client, methods } = fakeClient({
        creativeInstagram: null,
      });
      const creative = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        WITH_INSTAGRAM
      );
      // The write succeeded with its own POST trace; only the readback is
      // unverified, and nothing is sent again.
      expect(creative.success).toBeTruthy();
      expect(creative.providerRequestId).toBe("trace-create");
      await expect(creative.verification?.unverifiedField()).resolves.toBe(
        "instagramUserId"
      );
      const unverified = creative.verification?.mismatch?.();
      expect(unverified?.observed).toMatch(
        /create a new creative with createAdCreative, or use an ad set with publisher_platforms \["facebook"\]/u
      );
      // As the host shows it to the caller (code-mode-connectors.ts).
      expect(
        `provider_ambiguous: instagramUserId (${unverified?.key}: expected ${unverified?.expected}, observed ${unverified?.observed})`
      ).toBe(
        `provider_ambiguous: instagramUserId (instagram_user_id: expected "${INSTAGRAM}", observed ${MISSING_ACTOR})`
      );
      expect(
        calls.filter((call) => call.method === "createAdCreative")
      ).toHaveLength(1);
      expect(methods()).not.toContain("createAd");
    });

    it("reads back the observed value, not advice, for another account", async () => {
      const { client } = fakeClient({ creativeInstagram: "999" });
      const creative = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        WITH_INSTAGRAM
      );
      await creative.verification?.unverifiedField();
      expect(creative.verification?.mismatch?.()?.observed).toBe('"999"');
    });

    it("refuses an ad from a boost creative read back with no actor, with the existing advice", async () => {
      const { client, methods } = fakeClient({ creativeInstagram: null });
      const refused = await refusal(prepare("createAd", client, ad));
      expect(refused.code).toBe("invalid_input");
      expect(refused.inputMessage).toMatch(
        /^creativeId: the creative has no Instagram identity, and Loop cannot add one to a creative that already exists\. Create a new creative with createAdCreative/u
      );
      expect(methods()).not.toContain("createAd");
    });

    it("checks no actor on a boost that sent none (no Instagram identity)", async () => {
      const { client, sent } = fakeClient({ creativeInstagram: "999" });
      const creative = await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        pageOnly
      );
      expect(sent("createAdCreative")).not.toHaveProperty("instagramUserId");
      await expect(
        creative.verification?.unverifiedField()
      ).resolves.toBeUndefined();
    });
  });

  describe("with no Page-backed Instagram account", () => {
    it("creates a single-image link creative with no actor", async () => {
      const { client, sent } = fakeClient();
      const result = await written(
        "createAdCreative",
        client,
        singleImage,
        pageOnly
      );
      expect(result.success).toBeTruthy();
      expect(JSON.stringify(sent("createAdCreative"))).not.toContain(
        "instagram_user_id"
      );
    });

    it("creates Facebook-only placement images with no actor", async () => {
      const { client, sent } = fakeClient();
      await written(
        "createAdCreative",
        client,
        placementImages(["facebook"]),
        pageOnly
      );
      expect(JSON.stringify(sent("createAdCreative"))).not.toContain(
        "instagram_user_id"
      );
    });

    it("refuses placement images that name Instagram before any write", async () => {
      const { client, methods } = fakeClient();
      const refused = await refusal(
        prepare(
          "createAdCreative",
          client,
          { ...placementImages(["instagram"]), validateFirst: true },
          pageOnly
        )
      );
      expect(refused).toMatchObject({ code: "invalid_input" });
      expect(refused.inputMessage).toMatch(noIdentity);
      expect(methods()).not.toContain("validateCreate");
      expect(methods()).not.toContain("createAdCreative");
    });

    it("boosts a Page post with no actor", async () => {
      const { client, sent } = fakeClient();
      await written(
        "createAdCreative",
        client,
        { name: "Boost", objectStoryId: "7001" },
        pageOnly
      );
      expect(sent("createAdCreative")).toStrictEqual({
        name: "Boost",
        objectStoryId: `${PAGE}_7001`,
      });
    });

    it.each([
      ["automatic placements", undefined],
      ["Instagram among the platforms", ["facebook", "instagram"]],
    ])("refuses an ad under %s before any write", async (_name, platforms) => {
      const { client, methods } = fakeClient(
        platforms ? { adSetPlatforms: platforms } : {}
      );
      const refused = await refusal(
        prepare("createAd", client, { ...ad, validateFirst: true }, pageOnly)
      );
      expect(refused.inputMessage).toMatch(noIdentity);
      expect(methods()).not.toContain("validateCreate");
      expect(methods()).not.toContain("createAd");
    });

    it("creates a Facebook-only ad with no Page-backed read", async () => {
      const { client, methods } = fakeClient({ adSetPlatforms: ["facebook"] });
      const result = await written("createAd", client, ad, pageOnly);
      expect(result.success).toBeTruthy();
      expect(methods()).not.toContain("getPageBackedInstagramAccount");
    });

    it("creates an Instagram ad whose creative carries its own Instagram account", async () => {
      const { client } = fakeClient({
        adSetPlatforms: ["instagram"],
        creativeInstagram: INSTAGRAM,
      });
      const result = await written("createAd", client, ad, pageOnly);
      expect(result.success).toBeTruthy();
    });

    it("treats a Page-backed read Meta refuses as none", async () => {
      const { client } = fakeClient({ pageBacked: "refused" });
      const refused = await refusal(prepare("createAd", client, ad, pageOnly));
      expect(refused.inputMessage).toMatch(noIdentity);
    });

    it("stops on a rate-limited Page-backed read with Meta's refusal", async () => {
      const { client } = fakeClient({ pageBacked: "rate-limited" });
      const refused = await refusal(prepare("createAd", client, ad, pageOnly));
      expect(refused.code).toBe("provider_refused");
    });

    it("reads nothing of a Page the token may not advertise for", async () => {
      const { client, methods } = fakeClient({
        pageBacked: PAGE_BACKED,
        pageTasks: ["ANALYZE"],
      });
      const refused = await refusal(prepare("createAd", client, ad, pageOnly));
      expect(refused.code).toBe("target_unverified");
      expect(methods()).not.toContain("getPageBackedInstagramAccount");
    });
  });

  it("uses the Project's own Instagram account without a Page-backed read", async () => {
    const { client, methods, sent } = fakeClient({
      creativeInstagram: INSTAGRAM,
      pageBacked: PAGE_BACKED,
    });
    await written("createAdCreative", client, singleImage);
    await written("createAd", client, ad);
    expect(methods()).not.toContain("getPageBackedInstagramAccount");
    expect(sent("createAdCreative")).toMatchObject({
      objectStorySpec: { instagram_user_id: INSTAGRAM },
    });
  });

  it("guides agents to the Page-backed account or Facebook-only placements", () => {
    const { description } = method("createAdSet");
    expect(description).toContain("Page-backed Instagram account");
    expect(description).toContain("Use Facebook Page");
    expect(description).not.toMatch(/without an Instagram account needs this/u);
  });
});

describe("Meta Code Mode review round 1 (#3151)", () => {
  const ad = { adsetId: "111", creativeId: "112", name: "Winter ad" };
  const link = {
    link: "https://example.test/landing",
    message: "Copy",
    name: "Headline",
  };
  const imagesWith = (second: Record<string, unknown>) => ({
    name: "Winter ad",
    objectStorySpec: { link_data: link, page_id: PAGE },
    placementImages: [
      {
        imageHash: HASHES[0],
        label: "feed",
        placements: { publisherPlatforms: ["facebook"] },
      },
      { imageHash: HASHES[1], label: "second", placements: second },
    ],
    validateFirst: true,
  });

  describe("placements are consistent before any send", () => {
    it.each([
      [
        "Instagram positions on Facebook",
        { instagramPositions: ["story"], publisherPlatforms: ["facebook"] },
      ],
      [
        "Messenger positions on Facebook",
        {
          messengerPositions: ["messenger_home"],
          publisherPlatforms: ["facebook"],
        },
      ],
      [
        "Audience Network positions on Instagram",
        {
          audienceNetworkPositions: ["classic"],
          publisherPlatforms: ["instagram"],
        },
      ],
    ])("refuses placement images with %s", (_name, placements) => {
      const parsed = method("createAdCreative").inputSchema.safeParse(
        imagesWith(placements)
      );
      expect(parsed.success).toBeFalsy();
      expect(JSON.stringify(parsed.error?.issues)).toMatch(
        /needs publisher_platforms that includes/u
      );
    });

    it.each([
      ["an empty platform list", { publisher_platforms: [] }],
      [
        "Instagram positions on Facebook",
        { instagram_positions: ["story"], publisher_platforms: ["facebook"] },
      ],
      [
        "an empty position list",
        { facebook_positions: [], publisher_platforms: ["facebook"] },
      ],
      ["unreadable platforms", { publisher_platforms: "facebook" }],
    ])(
      "leaves a parent ad set with %s unverified, never Facebook-only",
      async (_name, targeting) => {
        const { client, methods } = fakeClient({
          adSetTargeting: targeting,
          creativeInstagram: INSTAGRAM,
        });
        const refused = await refusal(
          prepare("createAd", client, { ...ad, validateFirst: true })
        );
        expect(refused.code).toBe("target_unverified");
        expect(methods()).not.toContain("validateCreate");
        expect(methods()).not.toContain("createAd");
      }
    );
  });

  // Graph API v26.0 removed the Instagram Explore Feed placement and
  // Messenger Stories (#3159).
  describe("placements Graph API v26.0 removed", () => {
    it.each([
      [
        "instagramPositions",
        {
          instagramPositions: ["explore"],
          publisherPlatforms: ["instagram"],
        },
      ],
      [
        "messengerPositions",
        { messengerPositions: ["story"], publisherPlatforms: ["messenger"] },
      ],
    ])("refuses placement images naming one in %s", (name, placements) => {
      const parsed = method("createAdCreative").inputSchema.safeParse(
        imagesWith(placements)
      );
      expect(parsed.success).toBeFalsy();
      expect(
        parsed.error?.issues.some((issue) =>
          issue.path.join(".").endsWith(`placements.${name}.0`)
        )
      ).toBeTruthy();
    });

    it("keeps Instagram Explore home, which v26.0 did not remove", () => {
      const parsed = method("createAdCreative").inputSchema.safeParse(
        imagesWith({
          instagramPositions: ["explore_home"],
          publisherPlatforms: ["instagram"],
        })
      );
      expect(parsed.success).toBeTruthy();
    });

    it.each([
      [
        "Instagram Explore Feed",
        {
          instagram_positions: ["stream", "explore"],
          publisher_platforms: ["facebook", "instagram"],
        },
      ],
      [
        "Messenger Stories",
        {
          messenger_positions: ["messenger_home", "story"],
          publisher_platforms: ["facebook", "messenger"],
        },
      ],
    ])(
      "still reads a parent ad set created earlier with %s",
      async (_name, targeting) => {
        const { client, methods } = fakeClient({
          adSetTargeting: targeting,
          creativeInstagram: INSTAGRAM,
        });
        const result = await written("createAd", client, ad);
        expect(result.success).toBeTruthy();
        expect(methods()).toContain("createAd");
      }
    );
  });

  describe("an existing creative under Instagram placements", () => {
    const existing =
      /^creativeId: the creative has no Instagram identity, and Loop cannot add one to a creative that already exists\. Create a new creative with createAdCreative/u;

    it.each([
      ["a Page-backed account", { pageBacked: PAGE_BACKED }, {}],
      ["the Project's own account", {}, WITH_INSTAGRAM],
    ])(
      "refuses an actorless creative even with %s",
      async (_name, options, context) => {
        const { client, methods } = fakeClient(options);
        const refused = await refusal(
          prepare("createAd", client, { ...ad, validateFirst: true }, context)
        );
        expect(refused.code).toBe("invalid_input");
        expect(refused.inputMessage).toMatch(existing);
        expect(methods()).not.toContain("validateCreate");
      }
    );

    it("keeps a new creative that carries the actor apart", async () => {
      const { client, sent } = fakeClient({ pageBacked: PAGE_BACKED });
      await written(
        "createAdCreative",
        {
          ...client,
        } as MetaAdsClient,
        {
          name: "Winter ad",
          objectStorySpec: {
            link_data: { ...link, image_hash: HASHES[0] },
            page_id: PAGE,
          },
        },
        {}
      );
      expect(sent("createAdCreative")).toMatchObject({
        objectStorySpec: { instagram_user_id: PAGE_BACKED },
      });
    });

    it("refuses replacing an ad's creative with an actorless one", async () => {
      const { client, methods } = fakeClient({ pageBacked: PAGE_BACKED });
      const refused = await refusal(
        prepare("updateAd", client, { adId: "101", creativeId: "112" }, {})
      );
      expect(refused.inputMessage).toMatch(existing);
      expect(methods()).not.toContain("updateAd");
    });

    it("lets a Facebook-only ad set take an actorless creative", async () => {
      const { client } = fakeClient({ adSetPlatforms: ["facebook"] });
      const result = await written("createAd", client, ad, {});
      expect(result.success).toBeTruthy();
    });
  });

  describe("the Page check does not depend on the actor", () => {
    it.each([
      ["with", WITH_INSTAGRAM],
      ["without", {}],
    ])(
      "refuses getAdAccount for a Page without ADVERTISE %s an Instagram account",
      async (_name, context) => {
        const { client } = fakeClient({
          pageBacked: PAGE_BACKED,
          pageTasks: ["ANALYZE"],
        });
        const refused = await refusal(
          prepare("getAdAccount", client, {}, context).then((step) =>
            step.run()
          )
        );
        expect(refused.code).toBe("target_unverified");
      }
    );

    it("refuses createAd under Instagram placements for that Page even with an Instagram account", async () => {
      const { client, methods } = fakeClient({ pageTasks: ["ANALYZE"] });
      const refused = await refusal(prepare("createAd", client, ad));
      expect(refused.code).toBe("target_unverified");
      expect(methods()).not.toContain("createAd");
    });
  });

  describe("redaction does not depend on where a value sits", () => {
    it.each([
      ["a value under a sensitive key", { access_token: "synthetic-example" }],
      [
        "a sensitive key nested in an inclusion",
        { cities: [{ access_token: "synthetic-example", key: "999003" }] },
      ],
      [
        "a credential-shaped value",
        { cities: [{ key: "EAA_SYNTHETIC_ONLY" }] },
      ],
    ])("redacts %s in the mismatch", async (_name, geo) => {
      const { mismatch } = await verdict(withGeo(geo));
      expect(mismatch).toBeDefined();
      expect(JSON.stringify(mismatch)).not.toMatch(
        /synthetic-example|EAA_SYNTHETIC/u
      );
      expect(JSON.stringify(mismatch)).toContain("[redacted]");
    });

    it("redacts credential-shaped readback text in getAdSet", async () => {
      const { client } = fakeClient({
        adSetTargeting: withGeo({
          regions: [
            { country: "US", key: CALIFORNIA, name: "EAA_SYNTHETIC_ONLY" },
          ],
        }),
      });
      const result = await written("getAdSet", client, { adSetId: "111" });
      expect(JSON.stringify(result.value)).not.toContain("EAA_SYNTHETIC");
      expect(JSON.stringify(result.value)).toContain("[redacted]");
    });
  });

  describe("geo diagnostics", () => {
    it.each(["hasOwnProperty", "toString", "constructor", "FutureCities"])(
      "names %s and fails",
      async (key) => {
        const shape = withGeo({ [key]: [{ key: "999003" }] });
        const { field, mismatch } = await verdict(shape);
        expect(field).toBe("regions");
        expect(mismatch?.key).toBe(`geo_locations.${key}`);
        const { client } = fakeClient({ adSetTargeting: shape });
        const view = await written("getAdSet", client, { adSetId: "111" });
        expect(
          (
            view.value as {
              targeting: { geo_locations: { otherKeys: string[] } };
            }
          ).targeting.geo_locations.otherKeys
        ).toContain(key);
      }
    );

    it("fails and names an unknown key reported empty", async () => {
      const shape = withGeo({ future_places: {} });
      const { mismatch } = await verdict(shape);
      expect(mismatch?.key).toBe("geo_locations.future_places");
      const { client } = fakeClient({ adSetTargeting: shape });
      const view = await written("getAdSet", client, { adSetId: "111" });
      expect(JSON.stringify(view.value)).toContain("future_places");
    });

    it("still accepts a documented inclusion reported empty", async () => {
      await expect(verdict(withGeo({ zips: {} }))).resolves.toMatchObject({
        field: undefined,
      });
    });
  });

  it.each([
    ["listAdImages", {}, "trace-images"],
    ["searchAdTargeting", { kind: "locale", query: "English" }, "trace-search"],
  ] as const)("%s returns Meta's request ID", async (name, input, trace) => {
    const { client } = fakeClient();
    const result = await written(name, client, input, {});
    expect(result.providerRequestId).toBe(trace);
  });
});

describe("Meta Code Mode review round 2 (#3151)", () => {
  const ad = {
    adsetId: "111",
    creativeId: "112",
    name: "Winter ad",
    validateFirst: true,
  };
  const marker = "synthetic-example";

  describe("a sensitive key is classified before it is shown", () => {
    it.each([
      "_access_token",
      "user_account_page_business_manager_access_token",
      "api-key",
      "clientSecret",
      "access_token",
      "access_token ",
      "access_token\n",
      "api key",
      "token#",
      "authorization:",
    ])("redacts the value under %j", async (key) => {
      const { mismatch } = await verdict(withGeo({ [key]: marker }));
      expect(mismatch).toBeDefined();
      expect(JSON.stringify(mismatch)).not.toContain(marker);
      expect(mismatch?.observed).toBe('"[redacted]"');
    });

    it("redacts an api key nested under an unknown geo key", async () => {
      const { mismatch } = await verdict(
        withGeo({ future_places: { "api key": marker } })
      );
      expect(mismatch?.key).toBe("geo_locations.future_places");
      expect(JSON.stringify(mismatch)).not.toContain(marker);
      expect(mismatch?.observed).toContain("[redacted]");
    });

    it("redacts both values under any key shown as ?", async () => {
      const { mismatch } = await verdict(withGeo({ "Weird-Key": marker }));
      expect(mismatch).toStrictEqual({
        expected: '"[redacted]"',
        key: "geo_locations.?",
        observed: '"[redacted]"',
      });
    });

    it("keeps the marker out of the error text", async () => {
      const { client } = fakeClient({
        adSetTargeting: withGeo({ _access_token: marker }),
      });
      const result = await written(
        "createAdSet",
        client,
        adSet(californiaEnglish)
      );
      const message = String(
        (await result.verification?.unverifiedField()) ?? ""
      );
      expect(result.verification?.mismatch?.()?.key).toBe("geo_locations.?");
      expect(JSON.stringify(result.verification?.mismatch?.())).not.toContain(
        marker
      );
      expect(message).not.toContain(marker);
    });
  });

  describe("placement and actor values are validated before deciding", () => {
    it.each([
      ["an empty platform", { publisher_platforms: [""] }],
      ["a padded platform", { publisher_platforms: ["instagram "] }],
      [
        "an empty Facebook position",
        { facebook_positions: [""], publisher_platforms: ["facebook"] },
      ],
      [
        "an unknown Instagram position",
        { instagram_positions: ["Stream"], publisher_platforms: ["instagram"] },
      ],
    ])(
      "refuses a parent ad set with %s before any send",
      async (_name, targeting) => {
        const { client, methods } = fakeClient({
          adSetTargeting: targeting,
          creativeInstagram: INSTAGRAM,
        });
        const refused = await refusal(prepare("createAd", client, ad));
        expect(refused.code).toBe("target_unverified");
        expect(methods()).not.toContain("validateCreate");
        expect(methods()).not.toContain("createAd");
      }
    );

    it.each([" ", "801 ", "abc"])(
      "does not count %j as an existing creative's actor",
      async (actor) => {
        const { client, methods } = fakeClient({
          creativeInstagram: actor,
          pageBacked: PAGE_BACKED,
        });
        const refused = await refusal(prepare("createAd", client, ad, {}));
        expect(refused.code).toBe("invalid_input");
        expect(methods()).not.toContain("validateCreate");
      }
    );

    it.each([" ", "801 "])(
      "refuses a configured Instagram account %j on a new creative before any send",
      async (instagramUserId) => {
        const { client, methods } = fakeClient({ pageBacked: PAGE_BACKED });
        const refused = await refusal(
          prepare(
            "createAdCreative",
            client,
            {
              name: "Winter ad",
              objectStorySpec: {
                link_data: {
                  image_hash: HASHES[0],
                  link: "https://example.test/landing",
                  message: "Copy",
                },
                page_id: PAGE,
              },
              validateFirst: true,
            },
            { instagramUserId }
          )
        );
        expect(refused.code).toBe("target_unverified");
        expect(methods()).not.toContain("validateCreate");
        expect(methods()).not.toContain("createAdCreative");
      }
    );

    it.each([
      ["publisherPlatforms", { publisherPlatforms: ["instagram "] }],
      ["publisherPlatforms", { publisherPlatforms: [""] }],
      [
        "facebookPositions",
        { facebookPositions: [""], publisherPlatforms: ["facebook"] },
      ],
    ])("refuses placement images with a malformed %s", (name, placements) => {
      const input = (second: Record<string, unknown>) => ({
        name: "Winter ad",
        objectStorySpec: {
          link_data: {
            link: "https://example.test/landing",
            message: "Copy",
            name: "Headline",
          },
          page_id: PAGE,
        },
        placementImages: [
          {
            imageHash: HASHES[0],
            label: "feed",
            placements: { publisherPlatforms: ["facebook"] },
          },
          { imageHash: HASHES[1], label: "second", placements: second },
        ],
      });
      const { inputSchema } = method("createAdCreative");
      // The same creative with valid placements parses, so the refusal is
      // the malformed placement value's.
      expect(
        inputSchema.safeParse(
          input({
            facebookPositions: ["feed"],
            publisherPlatforms: ["facebook"],
          })
        ).success
      ).toBeTruthy();
      const parsed = inputSchema.safeParse(input(placements));
      expect(parsed.success).toBeFalsy();
      expect(
        parsed.error?.issues.some((issue) =>
          issue.path.join(".").endsWith(`placements.${name}.0`)
        )
      ).toBeTruthy();
    });

    it.each([
      ["automatic placements", undefined],
      ["valid Facebook-only placements", { publisher_platforms: ["facebook"] }],
    ])("keeps %s working", async (_name, targeting) => {
      const { client } = fakeClient({
        adSetTargeting: targeting,
        creativeInstagram: INSTAGRAM,
      });
      const result = await written("createAd", client, ad);
      expect(result.success).toBeTruthy();
    });
  });

  describe("raw own keys are checked before parsing drops any", () => {
    const withProto = () =>
      JSON.parse(
        JSON.stringify(californiaEnglishReadback).replace(
          '"geo_locations":{',
          '"geo_locations":{"__proto__":{},'
        )
      ) as Record<string, unknown>;

    it("fails on an own __proto__ key and shows it as ?", async () => {
      const shape = withProto();
      expect(
        Object.hasOwn(shape.geo_locations as object, "__proto__")
      ).toBeTruthy();
      const { field, mismatch } = await verdict(shape);
      expect(field).toBe("regions");
      expect(mismatch?.key).toBe("geo_locations.?");
    });

    it("names it in getAdSet otherKeys", async () => {
      const { client } = fakeClient({ adSetTargeting: withProto() });
      const view = await written("getAdSet", client, { adSetId: "111" });
      expect(
        (
          view.value as {
            targeting: { geo_locations: { otherKeys: string[] } };
          }
        ).targeting.geo_locations.otherKeys
      ).toStrictEqual(["?"]);
    });
  });
});
