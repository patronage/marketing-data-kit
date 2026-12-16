import { describe, expect, it } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { MetaAdsApiError, MetaAdsRateLimitError } from "./index.js";
import type { MetaAdsClient } from "./index.js";

type MethodContext = NonNullable<
  Parameters<
    Exclude<
      (typeof metaCodeModeInventory)["createAdCreative"],
      "excluded"
    >["prepare"]
  >[4]
>;

// Synthetic ids, hashes and URLs only: no live Meta account, Page or image.
const ACCOUNT = "70001";
const PAGE = "501";
const INSTAGRAM = "801";
const FOREIGN_INSTAGRAM = "802";
const IMAGE_HASH = "a".repeat(32);
const IMAGE_URL = "https://assets.example.test/meta-square.png";
const IMAGE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHA256 = "b".repeat(64);

type Name = "createAdCreative" | "uploadAdImage" | "verifyBoostSource";

function method(name: Name) {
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

function fakeClient(
  overrides: Partial<Record<keyof MetaAdsClient, unknown>> = {}
) {
  const calls: Call[] = [];
  const record =
    (name: string, reply: (input: unknown) => unknown) =>
    async (input: unknown) => {
      calls.push({ method: name, input });
      return reply(input);
    };
  const client = {
    getAdAccount: record("getAdAccount", () => ({
      account_id: ACCOUNT,
      id: `act_${ACCOUNT}`,
    })),
    getPageAccess: record("getPageAccess", () => ({
      accessToken: "synthetic-page-token",
      id: PAGE,
      tasks: ["ADVERTISE"],
    })),
    findAdImageByHash: record("findAdImageByHash", () => ({
      hash: IMAGE_HASH,
    })),
    getCampaign: record("getCampaign", () => ({
      account_id: ACCOUNT,
      id: "103",
      name: "Winter",
      special_ad_categories: [],
      status: "PAUSED",
    })),
    getPagePost: record("getPagePost", (input) => ({
      from: { id: PAGE },
      id: (input as { postId: string }).postId,
      is_eligible_for_promotion: true,
      promotable_id: (input as { postId: string }).postId,
    })),
    listInstagramAccounts: record("listInstagramAccounts", () => [
      { id: INSTAGRAM },
    ]),
    getInstagramMedia: record("getInstagramMedia", (input) => ({
      id: (input as { mediaId: string }).mediaId,
      owner: { id: INSTAGRAM },
    })),
    // Meta reads a creative back with the actor the last create sent.
    getAdCreative: record("getAdCreative", () => {
      const sent = calls.findLast((call) => call.method === "createAdCreative")
        ?.input as { instagramUserId?: string } | undefined;
      return {
        account_id: ACCOUNT,
        authorization_category: "NONE",
        id: "9003",
        object_story_id: `${PAGE}_7001`,
        ...(sent?.instagramUserId
          ? { instagram_user_id: sent.instagramUserId }
          : {}),
      };
    }),
    createAdCreative: record("createAdCreative", () => ({
      id: "9003",
      providerRequestId: "trace-creative",
    })),
    uploadAdImage: record("uploadAdImage", () => ({
      images: { "square.png": { hash: IMAGE_HASH } },
      providerRequestId: "trace-upload",
    })),
    // An override is recorded like any other call.
    ...Object.fromEntries(
      Object.entries(overrides).map(([name, reply]) => [
        name,
        record(name, reply as (input: unknown) => unknown),
      ])
    ),
  } as unknown as MetaAdsClient;
  const writes = () => calls.filter((call) => WRITES.has(call.method));
  return { calls, client, writes };
}

const context = (overrides: Partial<MethodContext> = {}): MethodContext => ({
  fetchImage: async () => ({
    bytes: IMAGE,
    contentType: "image/png",
    sha256: SHA256,
  }),
  instagramUserId: INSTAGRAM,
  ...overrides,
});

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return classifyMetaCodeModeError(error);
  }
  throw new Error("expected a refusal");
}

async function run(
  name: Name,
  client: MetaAdsClient,
  input: unknown,
  methodContext: MethodContext = context()
) {
  const prepared = await method(name).prepare(
    client,
    input,
    ACCOUNT,
    PAGE,
    methodContext
  );
  if (!("run" in prepared)) {
    throw new Error("expected a single write");
  }
  return prepared.run();
}

/** Graph calls that change state. */
const WRITES = new Set([
  "createAdCreative",
  "createAdSet",
  "createCampaign",
  "uploadAdImage",
]);

const linkCreative = {
  name: "Winter ad",
  objectStorySpec: {
    page_id: PAGE,
    link_data: {
      image_hash: IMAGE_HASH,
      link: "https://example.test/landing",
      message: "Copy",
      name: "Headline",
    },
  },
};

describe("Meta Code Mode uploadAdImage", () => {
  it("uploads the checked bytes under deploy_campaign's filename", async () => {
    const { calls, client } = fakeClient();
    const result = await run("uploadAdImage", client, {
      imageUrl: IMAGE_URL,
      label: "square",
      sha256: SHA256,
    });
    expect(result.value).toStrictEqual({ imageHash: IMAGE_HASH });
    const upload = calls.find((call) => call.method === "uploadAdImage");
    const input = upload?.input as { bytes: ArrayBuffer; filename: string };
    expect(input.filename).toBe(`square-${SHA256.slice(0, 12)}.png`);
    expect([...new Uint8Array(input.bytes)]).toStrictEqual([...IMAGE]);
    // Meta's trace for the POST stays with the result, through readback.
    expect(result.providerRequestId).toBe("trace-upload");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("keeps the upload's trace when the readback finds no image", async () => {
    const { client } = fakeClient({ findAdImageByHash: async () => null });
    const result = await run("uploadAdImage", client, {
      imageUrl: IMAGE_URL,
      sha256: SHA256,
    });
    expect(result.providerRequestId).toBe("trace-upload");
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "imageHash"
    );
  });

  it("checks changed bytes before any Graph request, the host's included", async () => {
    const { calls } = fakeClient();
    const refused = await refusal(
      method("uploadAdImage").checkBeforeGraph?.(
        { imageUrl: IMAGE_URL, sha256: "c".repeat(64) },
        PAGE,
        context()
      ) ?? Promise.resolve()
    );
    expect(refused.code).toBe("invalid_input");
    expect(calls).toStrictEqual([]);
  });

  it("refuses changed bytes before any upload or account read", async () => {
    const { calls, client, writes } = fakeClient();
    const refused = await refusal(
      run("uploadAdImage", client, {
        imageUrl: IMAGE_URL,
        sha256: "c".repeat(64),
      })
    );
    expect(refused).toStrictEqual({
      code: "invalid_input",
      inputMessage: "sha256: does not match the image at imageUrl",
    });
    expect(writes()).toStrictEqual([]);
    expect(calls).toStrictEqual([]);
  });

  it("refuses an image the host will not fetch, such as an oversize one", async () => {
    const { client, writes } = fakeClient();
    const refused = await refusal(
      run(
        "uploadAdImage",
        client,
        { imageUrl: IMAGE_URL, sha256: SHA256 },
        context({
          fetchImage: () =>
            Promise.reject(new Error("The creative is larger than 5 MB.")),
        })
      )
    );
    expect(refused.code).toBe("invalid_input");
    expect(writes()).toStrictEqual([]);
  });

  it("refuses a non-https URL at the schema", () => {
    const parsed = method("uploadAdImage").inputSchema.safeParse({
      imageUrl: "http://assets.example.test/meta-square.png",
      sha256: SHA256,
    });
    expect(parsed.success).toBeFalsy();
  });

  it("refuses an upload with no image fetcher", async () => {
    const { client, writes } = fakeClient();
    const refused = await refusal(
      run(
        "uploadAdImage",
        client,
        { imageUrl: IMAGE_URL, sha256: SHA256 },
        context({ fetchImage: undefined })
      )
    );
    expect(refused.code).toBe("invalid_input");
    expect(writes()).toStrictEqual([]);
  });

  it("reports a missing upload hash as ambiguous", async () => {
    const { client } = fakeClient({
      uploadAdImage: async () => ({ images: {} }),
    });
    const refused = await refusal(
      run("uploadAdImage", client, { imageUrl: IMAGE_URL, sha256: SHA256 })
    );
    expect(refused.code).toBe("provider_ambiguous");
  });
});

/** The link creative as sent: the Project's Instagram actor attached. */
const linkSpecWithActor = {
  ...linkCreative.objectStorySpec,
  instagram_user_id: INSTAGRAM,
};

describe("Meta Code Mode createAdCreative url_tags", () => {
  const sent = (calls: Call[]) =>
    calls.find((call) => call.method === "createAdCreative")?.input;

  it("tags the link as deploy_campaign does when campaignId is set", async () => {
    const { calls, client } = fakeClient();
    const result = await run("createAdCreative", client, {
      ...linkCreative,
      campaignId: "103",
    });
    const urlTags =
      "utm_source=facebook&utm_medium=paid_social&utm_campaign=Winter&utm_content=Winter%20ad";
    expect(sent(calls)).toStrictEqual({
      destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      name: "Winter ad",
      objectStorySpec: linkSpecWithActor,
      urlTags,
    });
    expect(result.value).toStrictEqual({ id: "9003", urlTags });
  });

  it("puts the Project defaults under the request's own values", async () => {
    const { calls, client } = fakeClient();
    await run(
      "createAdCreative",
      client,
      { ...linkCreative, campaignId: "103", tracking: { content: "Variant" } },
      context({ linkTracking: { medium: "social", source: "meta" } })
    );
    expect(sent(calls)).toMatchObject({
      urlTags:
        "utm_source=meta&utm_medium=social&utm_campaign=Winter&utm_content=Variant",
    });
  });

  it.each([
    ["no campaignId", {}],
    ["tracking false", { campaignId: "103", tracking: false }],
  ])("sends no url_tags with %s", async (_name, extra) => {
    const { calls, client } = fakeClient();
    await run("createAdCreative", client, { ...linkCreative, ...extra });
    expect(sent(calls)).toStrictEqual({
      destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      name: "Winter ad",
      objectStorySpec: linkSpecWithActor,
    });
    expect(calls.some((call) => call.method === "getCampaign")).toBeFalsy();
  });

  it("refuses tracking without campaignId at the schema", () => {
    const { inputSchema, invalidInputMessage } = method("createAdCreative");
    const parsed = inputSchema.safeParse({
      ...linkCreative,
      tracking: { source: "meta" },
    });
    expect(parsed.success).toBeFalsy();
    expect(
      parsed.success ? undefined : invalidInputMessage?.(parsed.error)
    ).toMatch(/^tracking: needs campaignId/u);
  });

  it("refuses a political campaign before tagging", async () => {
    const { client, writes } = fakeClient({
      getCampaign: async () => ({
        account_id: ACCOUNT,
        id: "103",
        name: "Winter",
        special_ad_categories: ["ISSUES_ELECTIONS_POLITICS"],
        status: "PAUSED",
      }),
    });
    const refused = await refusal(
      run("createAdCreative", client, { ...linkCreative, campaignId: "103" })
    );
    expect(refused.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });
});

describe("Meta Code Mode post and Instagram creatives", () => {
  it("creates a Facebook post creative with its button and reads it back", async () => {
    const { calls, client } = fakeClient();
    const result = await run("createAdCreative", client, {
      callToAction: { link: "https://example.test/join", type: "SIGN_UP" },
      name: "Boost",
      objectStoryId: "7001",
    });
    expect(
      calls.find((call) => call.method === "createAdCreative")?.input
    ).toStrictEqual({
      callToAction: {
        type: "SIGN_UP",
        value: { link: "https://example.test/join" },
      },
      // The Project's own Instagram account, so the boost can serve in
      // Instagram placements (#3170).
      instagramUserId: INSTAGRAM,
      name: "Boost",
      objectStoryId: `${PAGE}_7001`,
    });
    expect(result.verification?.field).toBe("objectStoryId");
    // The fake creative has no button, so the readback names the field.
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "objectStoryId"
    );
  });

  it("refuses a post id on another Page before any Graph call", async () => {
    const { calls, client } = fakeClient();
    const refused = await refusal(
      run("createAdCreative", client, {
        name: "Boost",
        objectStoryId: "502_7001",
      })
    );
    expect(refused.code).toBe("target_unverified");
    expect(calls).toStrictEqual([]);
  });

  it.each(["createAdCreative", "verifyBoostSource"] as const)(
    "%s refuses a post id on another Page in its check before Graph",
    async (name) => {
      const named = name === "createAdCreative" ? { name: "Boost" } : {};
      const refused = await refusal(
        method(name).checkBeforeGraph?.(
          { ...named, objectStoryId: "502_7001" },
          PAGE,
          context()
        ) ?? Promise.resolve()
      );
      expect(refused.code).toBe("target_unverified");
      // A Project without a Page cannot boost a post.
      const unconfigured = await refusal(
        method(name).checkBeforeGraph?.(
          { ...named, objectStoryId: "7001" },
          undefined,
          context()
        ) ?? Promise.resolve()
      );
      expect(unconfigured.code).toBe("page_not_configured");
    }
  );

  it("refuses a post another Page published", async () => {
    const { client, writes } = fakeClient({
      getPagePost: async () => ({
        from: { id: "502" },
        id: `${PAGE}_7001`,
        is_eligible_for_promotion: true,
        promotable_id: `${PAGE}_7001`,
      }),
    });
    const refused = await refusal(
      run("createAdCreative", client, {
        name: "Boost",
        objectStoryId: `${PAGE}_7001`,
      })
    );
    expect(refused.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });

  it.each([
    [{ is_eligible_for_promotion: false }, "invalid_input"],
    [{ promotable_id: `${PAGE}_7002` }, "invalid_input"],
    [{ is_eligible_for_promotion: undefined }, "target_unverified"],
  ])(
    "refuses a post Meta does not promote under that id: %o",
    async (post, code) => {
      const { client, writes } = fakeClient({
        getPagePost: async () => ({
          from: { id: PAGE },
          id: `${PAGE}_7001`,
          is_eligible_for_promotion: true,
          promotable_id: `${PAGE}_7001`,
          ...post,
        }),
      });
      const refused = await refusal(
        run("createAdCreative", client, {
          name: "Boost",
          objectStoryId: `${PAGE}_7001`,
        })
      );
      expect(refused.code).toBe(code);
      expect(writes()).toStrictEqual([]);
    }
  );

  it("creates an Instagram media creative on the Project's account", async () => {
    const { calls, client } = fakeClient({
      getAdCreative: async () => ({
        account_id: ACCOUNT,
        authorization_category: "NONE",
        id: "9003",
        instagram_user_id: INSTAGRAM,
        object_id: PAGE,
        source_instagram_media_id: "8001",
      }),
    });
    const result = await run("createAdCreative", client, {
      name: "Boost",
      sourceInstagramMediaId: "8001",
    });
    expect(
      calls.find((call) => call.method === "createAdCreative")?.input
    ).toStrictEqual({
      instagramUserId: INSTAGRAM,
      name: "Boost",
      objectId: PAGE,
      sourceInstagramMediaId: "8001",
    });
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("refuses media Meta reports under another Instagram account", async () => {
    const { client, writes } = fakeClient({
      getInstagramMedia: async () => ({
        id: "8002",
        owner: { id: FOREIGN_INSTAGRAM },
      }),
    });
    const refused = await refusal(
      run("createAdCreative", client, {
        name: "Boost",
        sourceInstagramMediaId: "8002",
      })
    );
    expect(refused.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });

  it("refuses when the ad account may not advertise as the Project's Instagram account", async () => {
    const { client, writes } = fakeClient({
      listInstagramAccounts: async () => [{ id: FOREIGN_INSTAGRAM }],
    });
    const refused = await refusal(
      run("createAdCreative", client, {
        name: "Boost",
        sourceInstagramMediaId: "8001",
      })
    );
    expect(refused.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });

  it.each([
    [
      "Meta refuses the media read",
      () =>
        Promise.reject(new MetaAdsApiError({ code: 10, message: "denied" })),
    ],
    ["Meta reports no owner", async () => ({ id: "8001" })],
  ])("refuses with no write when %s", async (_case, getInstagramMedia) => {
    const { calls, client, writes } = fakeClient({ getInstagramMedia });
    const creative = await refusal(
      run("createAdCreative", client, {
        name: "Boost",
        sourceInstagramMediaId: "8001",
      })
    );
    const verified = await refusal(
      run("verifyBoostSource", client, { sourceInstagramMediaId: "8001" })
    );
    expect([creative.code, verified.code]).toStrictEqual([
      "target_unverified",
      "target_unverified",
    ]);
    expect(writes()).toStrictEqual([]);
    // Only the ownership reads run before the refusal.
    expect(calls.map((call) => call.method)).toStrictEqual([
      "listInstagramAccounts",
      "getInstagramMedia",
      "listInstagramAccounts",
      "getInstagramMedia",
    ]);
  });

  // Each ownership read Meta refuses returns one code, whichever read it
  // is; a rate limit keeps Meta's refusal so the caller can retry.
  it.each([
    ["getPageAccess", { objectStoryId: "7001" }],
    ["getPagePost", { objectStoryId: "7001" }],
    ["listInstagramAccounts", { sourceInstagramMediaId: "8001" }],
    ["getInstagramMedia", { sourceInstagramMediaId: "8001" }],
  ] as const)(
    "refuses as target_unverified when Meta refuses %s",
    async (read, source) => {
      const { client, writes } = fakeClient({
        [read]: () =>
          Promise.reject(new MetaAdsApiError({ code: 10, message: "denied" })),
      });
      const creative = await refusal(
        run("createAdCreative", client, { name: "Boost", ...source })
      );
      const verified = await refusal(run("verifyBoostSource", client, source));
      expect([creative.code, verified.code]).toStrictEqual([
        "target_unverified",
        "target_unverified",
      ]);
      expect(writes()).toStrictEqual([]);
    }
  );

  it("keeps Meta's refusal when an ownership read is rate limited", async () => {
    const { client, writes } = fakeClient({
      listInstagramAccounts: () =>
        Promise.reject(
          new MetaAdsRateLimitError(
            { code: 17, message: "User request limit reached" },
            { attempts: 3, retryAfterMs: undefined }
          )
        ),
    });
    const verified = await refusal(
      run("verifyBoostSource", client, { sourceInstagramMediaId: "8001" })
    );
    expect(verified.code).toBe("provider_refused");
    expect(writes()).toStrictEqual([]);
  });

  it("refuses an Instagram creative without a Project Instagram account", async () => {
    const { calls, client } = fakeClient();
    const refused = await refusal(
      run(
        "createAdCreative",
        client,
        { name: "Boost", sourceInstagramMediaId: "8001" },
        context({ instagramUserId: undefined })
      )
    );
    expect(refused.code).toBe("page_not_configured");
    expect(calls).toStrictEqual([]);
  });

  it.each([
    [{ name: "Boost" }, /^input: set exactly one of/u],
    [{ ...linkCreative, objectStoryId: "7001" }, /^input: set exactly one of/u],
    [
      { name: "Boost", objectStoryId: "7001", campaignId: "103" },
      /^campaignId: applies only to a link creative/u,
    ],
    [
      {
        ...linkCreative,
        callToAction: { link: "https://example.test", type: "SIGN_UP" },
      },
      /^callToAction\.link: must equal objectStorySpec\.link_data\.link/u,
    ],
    [
      {
        name: "Boost",
        objectStoryId: "7001",
        callToAction: { link: "https://example.test", type: "CONTACT_US" },
      },
      /^callToAction\.type: on a post or Instagram creative must be/u,
    ],
    [
      {
        name: "Boost",
        objectStoryId: "7001",
        callToAction: { type: "SIGN_UP" },
      },
      /^callToAction\.link: is required on a post or Instagram creative/u,
    ],
    [
      {
        name: "Boost",
        objectStoryId: "7001",
        callToAction: { link: "http://example.test", type: "SIGN_UP" },
      },
      /^callToAction\.link: must be an https URL/u,
    ],
  ])("names the conflicting source fields: %o", (input, message) => {
    const { inputSchema, invalidInputMessage } = method("createAdCreative");
    const parsed = inputSchema.safeParse(input);
    expect(parsed.success).toBeFalsy();
    expect(
      parsed.success ? undefined : invalidInputMessage?.(parsed.error)
    ).toMatch(message);
  });
});

describe("Meta Code Mode verifyBoostSource", () => {
  it("confirms a Project Page post with reads only", async () => {
    const { calls, client, writes } = fakeClient();
    const result = await run("verifyBoostSource", client, {
      objectStoryId: "7001",
    });
    expect(result.value).toStrictEqual({ objectStoryId: `${PAGE}_7001` });
    expect(calls.map((call) => call.method)).toStrictEqual([
      "getPageAccess",
      "getPagePost",
    ]);
    expect(writes()).toStrictEqual([]);
  });

  it("confirms the Project's Instagram media with the two ownership reads", async () => {
    const { calls, client } = fakeClient();
    const result = await run("verifyBoostSource", client, {
      sourceInstagramMediaId: "8001",
    });
    expect(result.value).toStrictEqual({
      instagramUserId: INSTAGRAM,
      sourceInstagramMediaId: "8001",
    });
    expect(result.returnedObjectIds).toStrictEqual(["8001"]);
    expect(calls.map((call) => call.method)).toStrictEqual([
      "listInstagramAccounts",
      "getInstagramMedia",
    ]);
  });

  it("refuses another account's media with no write", async () => {
    const { client, writes } = fakeClient({
      getInstagramMedia: async () => ({
        id: "8002",
        owner: { id: FOREIGN_INSTAGRAM },
      }),
    });
    const refused = await refusal(
      run("verifyBoostSource", client, { sourceInstagramMediaId: "8002" })
    );
    expect(refused.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });

  it.each([{}, { objectStoryId: "7001", sourceInstagramMediaId: "8001" }])(
    "takes exactly one source: %o",
    (input) => {
      expect(
        method("verifyBoostSource").inputSchema.safeParse(input).success
      ).toBeFalsy();
    }
  );
});

describe("Meta Code Mode createAdSet for a boost", () => {
  const boostAdSet = {
    billingEvent: "IMPRESSIONS",
    campaignId: "103",
    destinationType: "ON_POST",
    name: "Boost ad set",
    optimizationGoal: "POST_ENGAGEMENT",
    targeting: {
      geo_locations: { countries: ["US"] },
      publisher_platforms: ["facebook"],
    },
  };

  it("promotes the Project Page with a destination type", async () => {
    const { calls, client } = fakeClient({
      createAdSet: async (input: unknown) => {
        calls.push({ method: "createAdSet", input });
        return { id: "9002" };
      },
    });
    const adSetMethod = metaCodeModeInventory.createAdSet;
    if (adSetMethod === "excluded") {
      throw new Error("createAdSet is excluded");
    }
    const prepared = await adSetMethod.prepare(
      client,
      boostAdSet,
      ACCOUNT,
      PAGE
    );
    if (!("run" in prepared)) {
      throw new Error("expected a single write");
    }
    await prepared.run();
    expect(
      calls.find((call) => call.method === "createAdSet")?.input
    ).toMatchObject({
      destinationType: "ON_POST",
      promotedObject: { page_id: PAGE },
    });
  });

  it("refuses a destination type without a Project Page before any read", async () => {
    const { calls, client } = fakeClient();
    const adSetMethod = metaCodeModeInventory.createAdSet;
    if (adSetMethod === "excluded") {
      throw new Error("createAdSet is excluded");
    }
    const refused = await refusal(
      adSetMethod.prepare(client, boostAdSet, ACCOUNT, undefined)
    );
    expect(refused.code).toBe("page_not_configured");
    expect(calls).toStrictEqual([]);
  });
});

describe("Meta Code Mode website destination (Graph API v26.0, #3159)", () => {
  const sentOf = (calls: Call[]) =>
    calls.find((call) => call.method === "createAdCreative")?.input as
      | Record<string, unknown>
      | undefined;

  it("sends the shop opt-out on a link creative and passes a readback that reports it", async () => {
    const { calls, client } = fakeClient({
      getAdCreative: () => ({
        account_id: ACCOUNT,
        destination_spec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
        id: "9003",
      }),
    });
    const result = await run("createAdCreative", client, linkCreative);
    expect(sentOf(calls)?.destinationSpec).toStrictEqual({
      destination_type: "WEBSITE_AND_SHOP_OPT_OUT",
    });
    expect(result.verification?.field).toBe("destinationSpec");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("leaves a link creative ambiguous when Meta reports the shop default", async () => {
    const { client } = fakeClient({
      getAdCreative: () => ({
        account_id: ACCOUNT,
        destination_spec: { destination_type: "WEBSITE_AND_SHOP" },
        id: "9003",
      }),
    });
    const result = await run("createAdCreative", client, linkCreative);
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "destinationSpec"
    );
    expect(result.verification?.mismatch?.()).toStrictEqual({
      expected: '"WEBSITE_AND_SHOP_OPT_OUT"',
      key: "destination_spec.destination_type",
      observed: '"WEBSITE_AND_SHOP"',
    });
  });

  it.each([
    ["a Page post", { objectStoryId: "7001" }],
    ["an Instagram post", { sourceInstagramMediaId: "8001" }],
  ])("sends no destination on a boost of %s", async (_name, source) => {
    const { calls, client } = fakeClient();
    await run("createAdCreative", client, { name: "Boost", ...source });
    expect(sentOf(calls)).not.toHaveProperty("destinationSpec");
  });
});
