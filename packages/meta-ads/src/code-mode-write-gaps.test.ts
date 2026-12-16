import { describe, expect, it } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import {
  createMetaAdsClient,
  META_LINK_CALL_TO_ACTION_TYPES,
  MetaAdsAmbiguousWriteError,
  MetaAdsApiError,
} from "./index.js";
import type { MetaAdsClient } from "./index.js";

// The write gaps #3142 and #3143 close: validate-only before a create, the
// link creative's button, placement images, the Project's Instagram actor,
// and regional and language targeting. Synthetic ids, hashes and URLs only.
const ACCOUNT = "70001";
const PAGE = "501";
const INSTAGRAM = "801";
const HASHES = ["a", "b", "c", "d", "e"].map((char) => char.repeat(32));
const LANDING = "https://example.test/landing";
const QUEBEC = "999001";
const ONTARIO = "999002";
const FRENCH_CANADA = 99_901;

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

interface Call {
  method: string;
  input: unknown;
}

const campaign = {
  account_id: ACCOUNT,
  effective_status: "PAUSED",
  id: "103",
  name: "Winter",
  special_ad_categories: [],
  status: "PAUSED",
};

function fakeClient(
  options: {
    validation?: "unsuccessful" | "refused" | "ambiguous";
    adSetTargeting?: Record<string, unknown>;
    /** A real client whose dry run and creates replace the fake ones. */
    graph?: MetaAdsClient;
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
  const client = {
    getAdAccount: record("getAdAccount", () => ({
      account_id: ACCOUNT,
      id: `act_${ACCOUNT}`,
    })),
    getPageAccess: record("getPageAccess", () => ({
      id: PAGE,
      tasks: ["ADVERTISE"],
    })),
    // The account holds the first four hashes.
    findAdImageByHash: record("findAdImageByHash", (input) => {
      const { hash } = input as { hash: string };
      return HASHES.slice(0, 4).includes(hash) ? { hash } : undefined;
    }),
    getCampaign: record("getCampaign", () => campaign),
    // The Page has no page-backed Instagram account.
    getPageBackedInstagramAccount: record(
      "getPageBackedInstagramAccount",
      () => {}
    ),
    getAdSet: record("getAdSet", () => ({
      account_id: ACCOUNT,
      campaign_id: "103",
      effective_status: "PAUSED",
      id: "111",
      status: "PAUSED",
      targeting: options.adSetTargeting,
    })),
    getAdCreative: record("getAdCreative", () => ({
      account_id: ACCOUNT,
      authorization_category: "NONE",
      id: "112",
      // The Project's Instagram account, as a creative Loop made carries it.
      instagram_user_id: "801",
    })),
    validateCreate: record("validateCreate", () => {
      if (options.validation === "refused") {
        throw new MetaAdsApiError({
          code: 100,
          error_user_msg: "Choose a budget of at least the minimum",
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
    createCampaign: record("createCampaign", created("103")),
    createAdSet: record("createAdSet", created("111")),
    createAdCreative: record("createAdCreative", created("112")),
    createAd: record("createAd", created("101")),
    getMoneyOffset: () => 100,
  } as unknown as MetaAdsClient;
  const { graph } = options;
  if (graph) {
    const writes = client as unknown as Record<string, unknown>;
    for (const name of [
      "validateCreate",
      "createCampaign",
      "createAdSet",
      "createAdCreative",
      "createAd",
    ] as const) {
      writes[name] = record(name, (input) =>
        (graph[name] as (value: unknown) => Promise<unknown>)(input)
      );
    }
  }
  const methods = () => calls.map((call) => call.method);
  return { calls, client, methods };
}

async function prepare(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown,
  instagramUserId: string | null = INSTAGRAM
) {
  const prepared = await method(name).prepare(
    client,
    input,
    ACCOUNT,
    PAGE,
    instagramUserId ? { instagramUserId } : {}
  );
  if (!("run" in prepared)) {
    throw new Error("expected a single write");
  }
  return prepared;
}

async function written(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown,
  instagramUserId: string | null = INSTAGRAM
) {
  const step = await prepare(name, client, input, instagramUserId);
  return step.run();
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return classifyMetaCodeModeError(error);
  }
  throw new Error("expected a refusal");
}

function invalidMessage(name: MethodName, input: unknown) {
  const { inputSchema, invalidInputMessage } = method(name);
  const parsed = inputSchema.safeParse(input);
  expect(parsed.success).toBeFalsy();
  return parsed.success ? undefined : invalidInputMessage?.(parsed.error);
}

const linkData = {
  link: LANDING,
  message: "Copy",
  name: "Headline",
};
const linkCreative = {
  name: "Winter ad",
  objectStorySpec: {
    page_id: PAGE,
    link_data: { ...linkData, image_hash: HASHES[0] },
  },
};
const adSet = {
  billingEvent: "IMPRESSIONS",
  campaignId: "103",
  name: "Winter ad set",
  optimizationGoal: "LINK_CLICKS",
  targeting: { geo_locations: { countries: ["US"] } },
};

// Each create and the kind deploy_campaign validates it as.
const creates = [
  {
    create: "createCampaign",
    input: { dailyBudget: 50, name: "Winter", objective: "OUTCOME_TRAFFIC" },
    kind: "campaign",
  },
  { create: "createAdSet", input: adSet, kind: "adSet" },
  { create: "createAdCreative", input: linkCreative, kind: "adCreative" },
  {
    create: "createAd",
    input: { adsetId: "111", creativeId: "112", name: "Winter ad" },
    kind: "ad",
  },
] as const;

describe("Meta Code Mode validateFirst", () => {
  it.each(creates)(
    "$create validates exactly the create it then sends",
    async ({ create, input, kind }) => {
      const { calls, client } = fakeClient();
      const step = await prepare(create, client, {
        ...input,
        validateFirst: true,
      });
      const result = await step.run();
      const sent = calls.filter((call) =>
        ["validateCreate", create].includes(call.method)
      );
      expect(sent.map((call) => call.method)).toStrictEqual([
        "validateCreate",
        create,
      ]);
      // The dry run carries the create's own request, never validateFirst.
      expect(sent[0]?.input).toStrictEqual({ input: sent[1]?.input, kind });
      expect(JSON.stringify(sent[1]?.input)).not.toContain("validateFirst");
      // The write keeps the create's trace.
      expect(result.providerRequestId).toBe("trace-create");
    }
  );

  it.each(creates)(
    "$create sends no dry run without validateFirst",
    async ({ create, input }) => {
      const { client, methods } = fakeClient();
      await written(create, client, input);
      expect(methods()).not.toContain("validateCreate");
      expect(methods()).toContain(create);
    }
  );

  it.each(
    creates.flatMap((entry) =>
      (["unsuccessful", "refused"] as const).map((validation) => ({
        ...entry,
        validation,
      }))
    )
  )(
    "$create sends no create when the dry run is $validation",
    async ({ create, input, validation }) => {
      const { client, methods } = fakeClient({ validation });
      const step = await prepare(create, client, {
        ...input,
        validateFirst: true,
      });
      const refused = await refusal(step.run());
      expect(methods()).not.toContain(create);
      expect(refused).toMatchObject({
        code: "provider_refused",
        providerRequestId: "trace-validation",
      });
      expect(refused.providerError?.message).toBe(
        validation === "refused"
          ? "Choose a budget of at least the minimum"
          : "Meta's validate-only check did not report success"
      );
    }
  );

  it("treats a dry run answered with an object id as ambiguous, with no create", async () => {
    const { client, methods } = fakeClient({ validation: "ambiguous" });
    const step = await prepare("createCampaign", client, {
      ...creates[0].input,
      validateFirst: true,
    });
    const refused = await refusal(step.run());
    expect(refused).toStrictEqual({
      code: "provider_ambiguous",
      providerRequestId: "trace-validation",
    });
    expect(methods()).not.toContain("createCampaign");
  });
});

/**
 * A real client whose every Graph answer is a refusal whose body may lack
 * fbtrace_id, with Meta's trace in a header instead.
 */
function refusingGraph(
  error: unknown,
  headers: Record<string, string>,
  status = 400
) {
  return createMetaAdsClient({
    accessToken: "synthetic-meta-token",
    adAccountId: `act_${ACCOUNT}`,
    fetch: async () => Response.json(error, { headers, status }),
    rateLimit: { maxAttempts: 1 },
  });
}

const GRAPH_REFUSAL = {
  error: { code: 100, message: "Invalid parameter", type: "OAuthException" },
};
const TRACE_HEADERS = ["x-fb-trace-id", "x-fb-request-id"] as const;

describe("Meta Code Mode keeps a refusal's header trace", () => {
  it.each(
    creates.flatMap((entry) =>
      TRACE_HEADERS.map((header) => ({ ...entry, header }))
    )
  )(
    "$create keeps $header from a refused dry run and sends no create",
    async ({ create, header, input }) => {
      const { client, methods } = fakeClient({
        graph: refusingGraph(GRAPH_REFUSAL, { [header]: "trace-header" }),
      });
      const step = await prepare(create, client, {
        ...input,
        validateFirst: true,
      });
      const refused = await refusal(step.run());
      expect(refused).toMatchObject({
        code: "provider_refused",
        providerRequestId: "trace-header",
      });
      expect(methods()).not.toContain(create);
    }
  );

  it.each(creates)(
    "$create keeps the header trace when Meta refuses the create itself",
    async ({ create, input }) => {
      const { client } = fakeClient({
        graph: refusingGraph(GRAPH_REFUSAL, {
          "x-fb-request-id": "trace-header",
        }),
      });
      const refused = await refusal(written(create, client, input));
      expect(refused).toMatchObject({
        code: "provider_refused",
        providerRequestId: "trace-header",
      });
    }
  );

  it("prefers the body's fbtrace_id over the header", async () => {
    const { client } = fakeClient({
      graph: refusingGraph(
        { error: { ...GRAPH_REFUSAL.error, fbtrace_id: "trace-body" } },
        { "x-fb-trace-id": "trace-header" }
      ),
    });
    const step = await prepare("createCampaign", client, {
      ...creates[0].input,
      validateFirst: true,
    });
    await expect(refusal(step.run())).resolves.toMatchObject({
      providerRequestId: "trace-body",
    });
  });

  it.each(creates)(
    "$create takes the first nonempty trace when the body's and a header are empty",
    async ({ create, input }) => {
      const { client } = fakeClient({
        graph: refusingGraph(
          { error: { ...GRAPH_REFUSAL.error, fbtrace_id: "" } },
          { "x-fb-request-id": "trace-request", "x-fb-trace-id": "" }
        ),
      });
      const step = await prepare(create, client, {
        ...input,
        validateFirst: true,
      });
      await expect(refusal(step.run())).resolves.toMatchObject({
        code: "provider_refused",
        providerRequestId: "trace-request",
      });
    }
  );

  it.each(creates)(
    "$create stays provider_refused when Meta's error is a bare string",
    async ({ create, input }) => {
      const { client, methods } = fakeClient({
        graph: refusingGraph(
          { error: "Invalid parameter" },
          { "x-fb-trace-id": "trace-header" },
          403
        ),
      });
      const step = await prepare(create, client, {
        ...input,
        validateFirst: true,
      });
      await expect(refusal(step.run())).resolves.toMatchObject({
        code: "provider_refused",
      });
      expect(methods()).not.toContain(create);
    }
  );

  it("keeps the header trace on an HTTP refusal without a Graph error body", async () => {
    const { client } = fakeClient({
      graph: refusingGraph({}, { "x-fb-trace-id": "trace-header" }, 403),
    });
    const step = await prepare("createCampaign", client, {
      ...creates[0].input,
      validateFirst: true,
    });
    await expect(refusal(step.run())).resolves.toMatchObject({
      providerRequestId: "trace-header",
    });
  });
});

describe("Meta Code Mode link creative button", () => {
  it.each(META_LINK_CALL_TO_ACTION_TYPES)(
    "sends a %s button that opens the creative's link",
    async (type) => {
      const { calls, client } = fakeClient();
      await written("createAdCreative", client, {
        ...linkCreative,
        callToAction: { type },
      });
      const sent = calls.find((call) => call.method === "createAdCreative");
      expect(sent?.input).toMatchObject({
        objectStorySpec: {
          link_data: { call_to_action: { type, value: { link: LANDING } } },
        },
      });
    }
  );

  it("accepts the creative's own link on the button", () => {
    const { inputSchema } = method("createAdCreative");
    expect(
      inputSchema.safeParse({
        ...linkCreative,
        callToAction: { link: LANDING, type: "LEARN_MORE" },
      }).success
    ).toBeTruthy();
  });

  it.each(["BOOK_NOW", "SHOP_NOW", "REGISTER_NOW", "learn_more"])(
    "refuses the %s type outside deploy_campaign's allowlist",
    (type) => {
      expect(
        invalidMessage("createAdCreative", {
          ...linkCreative,
          callToAction: { type },
        })
      ).toMatch(/^callToAction\.type: must be "APPLY_NOW"/u);
    }
  );

  it("refuses a nested call_to_action: the button is callToAction", () => {
    expect(
      invalidMessage("createAdCreative", {
        ...linkCreative,
        objectStorySpec: {
          ...linkCreative.objectStorySpec,
          link_data: {
            ...linkCreative.objectStorySpec.link_data,
            call_to_action: { type: "LEARN_MORE" },
          },
        },
      })
    ).toMatch(/call_to_action: is not a supported field/u);
  });
});

/** Placement images: a square for feeds and stories, a landscape column. */
const placementImages = (count: number) =>
  HASHES.slice(0, count).map((imageHash, index) => ({
    imageHash,
    label: `image-${index + 1}`,
    placements:
      index === 0
        ? {
            facebookPositions: ["feed"],
            instagramPositions: ["stream", "story"],
            publisherPlatforms: ["facebook", "instagram"],
          }
        : {
            facebookPositions: [index === 1 ? "right_hand_column" : "search"],
            publisherPlatforms: ["facebook"],
          },
  }));

describe("Meta Code Mode placement images", () => {
  const multiImage = (count: number) => ({
    name: "Winter ad",
    callToAction: { type: "DONATE_NOW" },
    objectStorySpec: { page_id: PAGE, link_data: linkData },
    placementImages: placementImages(count),
  });

  it("sends deploy_campaign's asset feed for two images, with each hash checked", async () => {
    const { calls, client } = fakeClient();
    await written("createAdCreative", client, multiImage(2));
    const checked = calls
      .filter((call) => call.method === "findAdImageByHash")
      .map((call) => (call.input as { hash: string }).hash);
    expect(checked).toStrictEqual(HASHES.slice(0, 2));
    expect(
      calls.find((call) => call.method === "createAdCreative")?.input
    ).toStrictEqual({
      assetFeedSpec: {
        ad_formats: ["SINGLE_IMAGE"],
        asset_customization_rules: [
          {
            customization_spec: {
              facebook_positions: ["feed"],
              instagram_positions: ["stream", "story"],
              publisher_platforms: ["facebook", "instagram"],
            },
            image_label: { name: "image-1" },
            priority: 1,
          },
          {
            customization_spec: {
              facebook_positions: ["right_hand_column"],
              publisher_platforms: ["facebook"],
            },
            image_label: { name: "image-2" },
            priority: 2,
          },
        ],
        bodies: [{ text: "Copy" }],
        call_to_action_types: ["DONATE_NOW"],
        images: [
          { adlabels: [{ name: "image-1" }], hash: HASHES[0] },
          { adlabels: [{ name: "image-2" }], hash: HASHES[1] },
        ],
        link_urls: [{ website_url: LANDING }],
        optimization_type: "PLACEMENT",
        titles: [{ text: "Headline" }],
      },
      destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      name: "Winter ad",
      objectStorySpec: { instagram_user_id: INSTAGRAM, page_id: PAGE },
    });
  });

  it("accepts four images", () => {
    expect(
      method("createAdCreative").inputSchema.safeParse(multiImage(4)).success
    ).toBeTruthy();
  });

  it("refuses a fifth image at the schema", () => {
    expect(invalidMessage("createAdCreative", multiImage(5))).toMatch(
      /^placementImages: must have at most 4 item\(s\)/u
    );
  });

  it("refuses a hash the account does not hold, with no write", async () => {
    const { client, methods } = fakeClient();
    const input = multiImage(2);
    input.placementImages[1] = {
      ...input.placementImages[1],
      imageHash: HASHES[4],
    } as (typeof input.placementImages)[number];
    const refused = await refusal(prepare("createAdCreative", client, input));
    expect(refused.code).toBe("target_unverified");
    expect(methods()).not.toContain("createAdCreative");
  });

  it.each([
    [
      "an image_hash too",
      {
        ...multiImage(2),
        objectStorySpec: {
          page_id: PAGE,
          link_data: { ...linkData, image_hash: HASHES[0] },
        },
      },
      /set exactly one of objectStorySpec\.link_data\.image_hash or placementImages/u,
    ],
    [
      "no title",
      {
        ...multiImage(2),
        objectStorySpec: {
          page_id: PAGE,
          link_data: { link: LANDING, message: "Copy" },
        },
      },
      /objectStorySpec\.link_data\.name: is required with placementImages/u,
    ],
    [
      "a repeated label",
      {
        ...multiImage(2),
        placementImages: placementImages(2).map((image) => ({
          ...image,
          label: "same",
        })),
      },
      /placementImages: must not repeat a label/u,
    ],
    [
      "a post creative",
      {
        name: "Boost",
        objectStoryId: "7001",
        placementImages: placementImages(2),
      },
      /placementImages: applies only to a link creative/u,
    ],
  ])("refuses placementImages with %s", (_name, input, message) => {
    expect(invalidMessage("createAdCreative", input)).toMatch(message);
  });
});

describe("Meta Code Mode Instagram actor on link creatives", () => {
  it("attaches the Project's Instagram account from the connection", async () => {
    const { calls, client } = fakeClient();
    await written("createAdCreative", client, linkCreative);
    expect(
      calls.find((call) => call.method === "createAdCreative")?.input
    ).toMatchObject({ objectStorySpec: { instagram_user_id: INSTAGRAM } });
  });

  it("sends no actor when the Project has no Instagram account", async () => {
    const { calls, client } = fakeClient();
    await written("createAdCreative", client, linkCreative, null);
    const sent = calls.find((call) => call.method === "createAdCreative");
    expect(JSON.stringify(sent?.input)).not.toContain("instagram_user_id");
  });

  it.each([
    [
      "in objectStorySpec",
      {
        ...linkCreative,
        objectStorySpec: {
          ...linkCreative.objectStorySpec,
          instagram_user_id: "802",
        },
      },
    ],
    ["at the top level", { ...linkCreative, instagramUserId: "802" }],
    ["as instagram_actor_id", { ...linkCreative, instagram_actor_id: "802" }],
  ])("refuses a caller-supplied actor %s", (_name, input) => {
    expect(invalidMessage("createAdCreative", input)).toMatch(
      /is not a supported field/u
    );
  });
});

describe("Meta Code Mode regional and language targeting", () => {
  const targeted = (targeting: Record<string, unknown>) => ({
    ...adSet,
    targeting,
  });
  const quebecFrench = {
    geo_locations: { regions: [{ key: QUEBEC }] },
    locales: [FRENCH_CANADA],
  };

  it("sends regions and locales as given and verifies both on readback", async () => {
    const { calls, client } = fakeClient({
      adSetTargeting: {
        geo_locations: {
          regions: [{ country: "CA", key: QUEBEC, name: "Quebec" }],
        },
        locales: [FRENCH_CANADA],
      },
    });
    const result = await written("createAdSet", client, targeted(quebecFrench));
    expect(
      calls.find((call) => call.method === "createAdSet")?.input
    ).toMatchObject({
      targeting: {
        ...quebecFrench,
        targeting_automation: { advantage_audience: 0 },
      },
    });
    expect(result.verification?.field).toBe("regions");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it.each([
    [
      "the whole country in place of the region",
      { geo_locations: { countries: ["CA"] }, locales: [FRENCH_CANADA] },
      "regions",
    ],
    [
      "the country beside the region",
      {
        geo_locations: { countries: ["CA"], regions: [{ key: QUEBEC }] },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a region the request did not name",
      {
        geo_locations: { regions: [{ key: QUEBEC }, { key: ONTARIO }] },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a city beside the region",
      {
        geo_locations: {
          cities: [{ key: "999003" }],
          regions: [{ key: QUEBEC }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a zip beside the region",
      {
        geo_locations: {
          regions: [{ key: QUEBEC }],
          zips: [{ key: "CA:H0H" }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a country group beside the region",
      {
        geo_locations: {
          country_groups: ["worldwide"],
          regions: [{ key: QUEBEC }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a geo key Loop does not know beside the region",
      {
        geo_locations: {
          future_places: [{ key: "999005" }],
          regions: [{ key: QUEBEC }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a geo key named constructor beside the region",
      {
        geo_locations: {
          constructor: [{ key: "999003" }],
          regions: [{ key: QUEBEC }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "a geo key named toString beside the region",
      {
        geo_locations: {
          regions: [{ key: QUEBEC }],
          toString: ["worldwide"],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "travellers in the region as well as residents",
      {
        geo_locations: {
          location_types: ["home", "recent", "travel_in"],
          regions: [{ key: QUEBEC }],
        },
        locales: [FRENCH_CANADA],
      },
      "regions",
    ],
    [
      "geo_locations in a shape Loop cannot read",
      { geo_locations: ["CA"], locales: [FRENCH_CANADA] },
      "regions",
    ],
    [
      "no locales",
      { geo_locations: { regions: [{ key: QUEBEC }] } },
      "locales",
    ],
    [
      "an extra locale",
      {
        geo_locations: { regions: [{ key: QUEBEC }] },
        locales: [FRENCH_CANADA, 99_902],
      },
      "locales",
    ],
    [
      "another locale",
      { geo_locations: { regions: [{ key: QUEBEC }] }, locales: [99_902] },
      "locales",
    ],
  ])(
    "leaves the ad set unverified when Meta reports %s",
    async (_name, readback, field) => {
      const { client } = fakeClient({ adSetTargeting: readback });
      const result = await written(
        "createAdSet",
        client,
        targeted(quebecFrench)
      );
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it("allows Meta's region metadata and default location types", async () => {
    const { client } = fakeClient({
      adSetTargeting: {
        geo_locations: {
          location_types: ["home", "recent"],
          regions: [{ country: "CA", key: QUEBEC, name: "Quebec" }],
        },
        locales: [FRENCH_CANADA],
      },
    });
    const result = await written("createAdSet", client, targeted(quebecFrench));
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it.each([
    ["a region", { countries: ["CA"], regions: [{ key: QUEBEC }] }],
    ["a city", { cities: [{ key: "999003" }], countries: ["CA"] }],
    ["another country", { countries: ["CA", "US"] }],
    ["a country group", { country_groups: ["worldwide"] }],
    ["a key named constructor", { constructor: ["CA"], countries: ["CA"] }],
    ["a key named toString", { countries: ["CA"], toString: ["worldwide"] }],
    [
      "a key named hasOwnProperty",
      { countries: ["CA"], hasOwnProperty: ["worldwide"] },
    ],
  ])(
    "leaves a country ad set unverified when Meta reports %s",
    async (_name, geo) => {
      const { client } = fakeClient({ adSetTargeting: { geo_locations: geo } });
      const result = await written(
        "createAdSet",
        client,
        targeted({ geo_locations: { countries: ["CA"] } })
      );
      expect(result.verification?.field).toBe("countries");
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "countries"
      );
    }
  );

  it("verifies locales alone with country targeting", async () => {
    const { client } = fakeClient({
      adSetTargeting: {
        geo_locations: { countries: ["CA"] },
        locales: [FRENCH_CANADA],
      },
    });
    const result = await written(
      "createAdSet",
      client,
      targeted({
        geo_locations: { countries: ["CA"] },
        locales: [FRENCH_CANADA],
      })
    );
    expect(result.verification?.field).toBe("countries");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  const regions = (count: number) =>
    Array.from({ length: count }, (_value, index) => ({
      key: String(3000 + index),
    }));
  const locales = (count: number) =>
    Array.from({ length: count }, (_value, index) => 1000 + index);

  it("accepts 100 regions and 50 locales", () => {
    expect(
      method("createAdSet").inputSchema.safeParse(
        targeted({
          geo_locations: { regions: regions(100) },
          locales: locales(50),
        })
      ).success
    ).toBeTruthy();
  });

  it.each([
    [
      "101 regions",
      { geo_locations: { regions: regions(101) } },
      /^targeting\.geo_locations\.regions: must have at most 100 item\(s\)/u,
    ],
    [
      "51 locales",
      { geo_locations: { countries: ["CA"] }, locales: locales(51) },
      /^targeting\.locales: must have at most 50 item\(s\)/u,
    ],
    [
      "a region named, not keyed",
      { geo_locations: { regions: [{ key: "Quebec" }] } },
      /^targeting\.geo_locations\.regions\[0\]\.key: has an unsupported format/u,
    ],
    [
      "a region with its name",
      { geo_locations: { regions: [{ key: QUEBEC, name: "Quebec" }] } },
      /name: is not a supported field/u,
    ],
    [
      "a repeated region",
      { geo_locations: { regions: [{ key: QUEBEC }, { key: QUEBEC }] } },
      /^targeting\.geo_locations\.regions: must not repeat a region/u,
    ],
    [
      "a locale name",
      { geo_locations: { countries: ["CA"] }, locales: ["fr_CA"] },
      /^targeting\.locales\[0\]: expected number/u,
    ],
    [
      "an empty locale list",
      { geo_locations: { countries: ["CA"] }, locales: [] },
      /^targeting\.locales: must have at least 1 item\(s\)/u,
    ],
    [
      "no place",
      { geo_locations: {} },
      /^targeting\.geo_locations: set countries, regions or both/u,
    ],
    [
      "cities",
      { geo_locations: { cities: [{ key: "296875" }] } },
      /cities: is not a supported field/u,
    ],
  ])("refuses %s", (_name, targeting, message) => {
    expect(invalidMessage("createAdSet", targeted(targeting))).toMatch(message);
  });
});
