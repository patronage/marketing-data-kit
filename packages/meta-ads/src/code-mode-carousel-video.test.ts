import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { createMetaAdsClient } from "./index.js";
import type { MetaAdsClient } from "./index.js";

/**
 * Carousel and video creatives and uploadAdVideo (#2908). Synthetic ids,
 * hashes, links and bytes only: no live Meta account, Page, image or video.
 */

type MethodContext = NonNullable<
  Parameters<
    Exclude<
      (typeof metaCodeModeInventory)["createAdCreative"],
      "excluded"
    >["prepare"]
  >[4]
>;

const ACCOUNT = "70001";
const PAGE = "501";
const INSTAGRAM = "801";
const VIDEO = "7301";
const HASHES = ["a", "b", "c", "d"].map((letter) => letter.repeat(32));
const [HASH_A = "", HASH_B = "", HASH_C = ""] = HASHES;
const VIDEO_URL = "https://assets.example.test/clip.mp4";
// The smallest whole MP4 video: ftyp, a moov with one video track, mdat.
const VIDEO_BYTES = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00,
  0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, 0x00, 0x00,
  0x00, 0x39, 0x6d, 0x6f, 0x6f, 0x76, 0x00, 0x00, 0x00, 0x31, 0x74, 0x72, 0x61,
  0x6b, 0x00, 0x00, 0x00, 0x29, 0x6d, 0x64, 0x69, 0x61, 0x00, 0x00, 0x00, 0x21,
  0x68, 0x64, 0x6c, 0x72, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x76,
  0x69, 0x64, 0x65, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x6d, 0x64, 0x61, 0x74, 0x01, 0x02,
  0x03, 0x04,
]);
const SHA256 = "e".repeat(64);

type Name = "createAdCreative" | "uploadAdVideo";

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

/** Graph calls that change state. */
const WRITES = new Set(["createAdCreative", "uploadAdVideo", "validateCreate"]);

/**
 * A synthetic ad account: every image hash and the video 7301 are its own,
 * and a creative reads back as the last create sent it.
 */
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
  const lastSent = () =>
    calls.findLast((call) => call.method === "createAdCreative")?.input as
      | { objectStorySpec?: Record<string, unknown> }
      | undefined;
  const client = {
    getAdAccount: record("getAdAccount", () => ({
      account_id: ACCOUNT,
      id: `act_${ACCOUNT}`,
    })),
    getPageAccess: record("getPageAccess", () => ({
      id: PAGE,
      tasks: ["ADVERTISE"],
    })),
    findAdImageByHash: record("findAdImageByHash", (input) => ({
      hash: (input as { hash: string }).hash,
    })),
    findAdVideoById: record("findAdVideoById", (input) => ({
      providerRequestId: "trace-videos",
      video: {
        id: (input as { videoId: string }).videoId,
        status: { video_status: "ready" },
      },
    })),
    getCampaign: record("getCampaign", () => ({
      account_id: ACCOUNT,
      id: "103",
      name: "Benevoles 2027",
      special_ad_categories: [],
      status: "PAUSED",
    })),
    getAdCreative: record("getAdCreative", () => ({
      account_id: ACCOUNT,
      authorization_category: "NONE",
      id: "9003",
      object_story_spec: lastSent()?.objectStorySpec,
    })),
    createAdCreative: record("createAdCreative", () => ({
      id: "9003",
      providerRequestId: "trace-creative",
    })),
    validateCreate: record("validateCreate", () => ({
      providerRequestId: "trace-validate",
      success: true,
    })),
    uploadAdVideo: record("uploadAdVideo", () => ({
      id: VIDEO,
      providerRequestId: "trace-upload",
    })),
    ...Object.fromEntries(
      Object.entries(overrides).map(([name, reply]) => [
        name,
        record(name, reply as (input: unknown) => unknown),
      ])
    ),
  } as unknown as MetaAdsClient;
  const writes = () => calls.filter((call) => WRITES.has(call.method));
  const sent = () =>
    calls.find((call) => call.method === "createAdCreative")?.input;
  return { calls, client, sent, writes };
}

const context = (overrides: Partial<MethodContext> = {}): MethodContext => ({
  fetchVideo: async () => ({
    bytes: VIDEO_BYTES,
    contentType: "video/mp4",
    sha256: SHA256,
  }),
  instagramUserId: INSTAGRAM,
  ...overrides,
});

async function refusal(promise: Promise<unknown> | undefined) {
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

/**
 * The error the real client raises when Meta answers a sent write with a
 * transient Graph code (1 or 2): Meta may have applied it.
 */
async function transientWriteError(code: 1 | 2): Promise<unknown> {
  const client = createMetaAdsClient({
    accessToken: "token",
    adAccountId: `act_${ACCOUNT}`,
    fetch: vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          error: { code, fbtrace_id: "trace-transient", message: "Temporary" },
        },
        { status: 400 }
      )
    ),
  });
  try {
    await client.createAdCreative({ name: "probe", objectStoryId: "501_1" });
  } catch (error) {
    return error;
  }
  throw new Error("expected a transient write error");
}

function invalidMessage(input: unknown) {
  const { inputSchema, invalidInputMessage } = method("createAdCreative");
  const parsed = inputSchema.safeParse(input);
  expect(parsed.success).toBeFalsy();
  return parsed.success ? undefined : invalidInputMessage?.(parsed.error);
}

const card = (index: number, hash = HASH_A) => ({
  image_hash: hash,
  link: `https://volunteer.example.test/roles/${index}`,
  name: `Role ${index}`,
});

const carousel = (cards: unknown[]) => ({
  name: "Spring volunteers",
  objectStorySpec: {
    page_id: PAGE,
    link_data: {
      child_attachments: cards,
      link: "https://volunteer.example.test/",
      message: "Give an evening a week.",
    },
  },
});

// The second use case: a Canadian nonprofit recruits volunteers with a
// three-card carousel, one card per role, each opening its own sign-up page.
const volunteerCarousel = {
  name: "Benevoles Montreal",
  objectStorySpec: {
    page_id: PAGE,
    link_data: {
      child_attachments: [
        {
          description: "Two hours a week, Plateau-Mont-Royal",
          image_hash: HASH_A,
          link: "https://volunteer.example.test/ca/fr/tutoring",
          name: "Tutorat",
        },
        {
          image_hash: HASH_B,
          link: "https://volunteer.example.test/ca/fr/food-bank",
          name: "Banque alimentaire",
        },
        {
          description: "Weekends, Verdun",
          image_hash: HASH_C,
          link: "https://volunteer.example.test/ca/fr/drivers?city=verdun",
          name: "Chauffeurs",
        },
      ],
      link: "https://volunteer.example.test/ca/fr",
      message: "Donnez une soiree par semaine a votre quartier.",
    },
  },
  callToAction: { type: "SIGN_UP" },
  campaignId: "103",
  validateFirst: true,
};

describe("Meta Code Mode carousel creatives", () => {
  it("creates a Canadian volunteer-recruitment carousel in card order and reads it back", async () => {
    const { calls, client, sent } = fakeClient();
    const result = await run("createAdCreative", client, volunteerCarousel);
    const urlTags =
      "utm_source=facebook&utm_medium=paid_social&utm_campaign=Benevoles%202027&utm_content=Benevoles%20Montreal";
    const [tutoring, foodBank, drivers] =
      volunteerCarousel.objectStorySpec.link_data.child_attachments;
    const button = (link: string | undefined) => ({
      type: "SIGN_UP",
      value: { link },
    });
    expect(sent()).toStrictEqual({
      destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      name: "Benevoles Montreal",
      objectStorySpec: {
        instagram_user_id: INSTAGRAM,
        link_data: {
          child_attachments: [
            { call_to_action: button(tutoring?.link), ...tutoring },
            { call_to_action: button(foodBank?.link), ...foodBank },
            { call_to_action: button(drivers?.link), ...drivers },
          ],
          link: "https://volunteer.example.test/ca/fr",
          message: "Donnez une soiree par semaine a votre quartier.",
          multi_share_optimized: false,
        },
        page_id: PAGE,
      },
      urlTags,
    });
    // Every card's image is the account's, checked before the write.
    expect(
      calls
        .filter((call) => call.method === "findAdImageByHash")
        .map((call) => (call.input as { hash: string }).hash)
    ).toStrictEqual([HASH_A, HASH_B, HASH_C]);
    // validateFirst dry-runs exactly the create first.
    expect(calls.map((call) => call.method)).toContain("validateCreate");
    expect(result.value).toStrictEqual({ id: "9003", urlTags });
    expect(result.createdObjectId).toBe("9003");
    expect(result.verification?.field).toBe("childAttachments");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("leaves a card's link alone when it already carries a UTM key", async () => {
    const { sent, client } = fakeClient();
    await run("createAdCreative", client, {
      ...carousel([
        card(1),
        { ...card(2), link: "https://volunteer.example.test/r?utm_source=x" },
      ]),
      campaignId: "103",
    });
    // url_tags apply to every link, so no card's own key is overridden.
    expect((sent() as { urlTags?: string }).urlTags).toBe(
      "utm_medium=paid_social&utm_campaign=Benevoles%202027&utm_content=Spring%20volunteers"
    );
  });

  it.each([
    ["one card", 1],
    ["six cards, past Meta's fixed-order limit", 6],
    ["ten cards, Meta's limit only for an optimized order", 10],
    ["51 cards", 51],
    ["no cards", 0],
  ])(
    "refuses %s with the fixed reason and no Graph call",
    async (_label, count) => {
      const input = carousel(
        Array.from({ length: count }, (_, index) => card(index))
      );
      const { calls, client } = fakeClient();
      const expected = {
        code: "invalid_input",
        inputMessage:
          "A carousel in a fixed card order takes 2 to 5 cards (object_story_spec.link_data.child_attachments with multi_share_optimized false, Graph API v27.0).",
        refusal: {
          message:
            "A carousel in a fixed card order takes 2 to 5 cards (object_story_spec.link_data.child_attachments with multi_share_optimized false, Graph API v27.0).",
          reason: "carousel_card_count",
        },
      };
      // The schema sets no count, so the fixed reason decides every count.
      expect(
        method("createAdCreative").inputSchema.safeParse(input).success
      ).toBeTruthy();
      // Before any Graph request, the host's own lookups included.
      await expect(
        refusal(
          method("createAdCreative").checkBeforeGraph?.(input, PAGE, context())
        )
      ).resolves.toStrictEqual(expected);
      // And again in prepare, for a host that skips that check.
      await expect(
        refusal(run("createAdCreative", client, input))
      ).resolves.toStrictEqual(expected);
      expect(calls).toStrictEqual([]);
    }
  );

  it.each([2, 5])("accepts exactly %i cards", async (count) => {
    const { client, sent } = fakeClient();
    await run(
      "createAdCreative",
      client,
      carousel(Array.from({ length: count }, (_, index) => card(index)))
    );
    expect(
      (
        sent() as {
          objectStorySpec: { link_data: { child_attachments: unknown[] } };
        }
      ).objectStorySpec.link_data.child_attachments
    ).toHaveLength(count);
  });

  it.each([
    [
      "cards in another order",
      (cards: ReturnType<typeof card>[]) => [cards[1], cards[0], cards[2]],
      {
        key: "child_attachments.0.link",
        expected: '"https://volunteer.example.test/roles/0"',
        observed: '"https://volunteer.example.test/roles/1"',
      },
    ],
    [
      "a card missing",
      (cards: ReturnType<typeof card>[]) => cards.slice(0, 2),
      { key: "child_attachments", expected: "3", observed: "2" },
    ],
    [
      "another headline",
      (cards: ReturnType<typeof card>[]) => [
        cards[0],
        { ...cards[1], name: "Other" },
        cards[2],
      ],
      {
        key: "child_attachments.1.name",
        expected: '"Role 1"',
        observed: '"Other"',
      },
    ],
    [
      "another image",
      (cards: ReturnType<typeof card>[]) => [
        cards[0],
        cards[1],
        { ...cards[2], image_hash: HASH_A },
      ],
      {
        key: "child_attachments.2.image_hash",
        expected: `"${HASH_C}"`,
        observed: `"${HASH_A}"`,
      },
    ],
    [
      "no readable cards",
      () => {},
      { key: "child_attachments", expected: "3", observed: "absent" },
    ],
  ] as const)(
    "reports a readback with %s as ambiguous",
    async (_label, change, expected) => {
      const cards = [card(0, HASH_A), card(1, HASH_B), card(2, HASH_C)];
      const { client } = fakeClient({
        getAdCreative: () => ({
          account_id: ACCOUNT,
          id: "9003",
          object_story_spec: {
            link_data: { child_attachments: change(cards) },
            page_id: PAGE,
          },
        }),
      });
      const result = await run("createAdCreative", client, carousel(cards));
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "childAttachments"
      );
      expect(result.verification?.mismatch?.()).toStrictEqual(expected);
    }
  );

  // The reviewer's replay: links are compared raw, and redacted only where
  // they are shown.
  const sessionCard = (session: string) => ({
    ...card(0, HASH_A),
    link: `https://volunteer.example.test/join?session=${session}`,
  });
  const readsBack = (cards: unknown[]) =>
    fakeClient({
      getAdCreative: () => ({
        account_id: ACCOUNT,
        id: "9003",
        object_story_spec: {
          link_data: { child_attachments: cards },
          page_id: PAGE,
        },
      }),
    }).client;

  it("verifies an exact echo of a card link that carries a sensitive key", async () => {
    const cards = [sessionCard("sample"), card(1, HASH_B)];
    const result = await run(
      "createAdCreative",
      readsBack(cards),
      carousel(cards)
    );
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("reports a different sensitive value as ambiguous and shows neither value", async () => {
    const result = await run(
      "createAdCreative",
      readsBack([sessionCard("different"), card(1, HASH_B)]),
      carousel([sessionCard("[redacted]"), card(1, HASH_B)])
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "childAttachments"
    );
    const shown = result.verification?.mismatch?.();
    expect(shown).toStrictEqual({
      key: "child_attachments.0.link",
      expected: '"https://volunteer.example.test/join?session=[redacted]"',
      observed: '"https://volunteer.example.test/join?session=[redacted]"',
    });
    expect(JSON.stringify(shown)).not.toMatch(/different/u);
  });

  it("keeps a sent sensitive value out of the mismatch", async () => {
    const result = await run(
      "createAdCreative",
      readsBack([card(5, HASH_A), card(1, HASH_B)]),
      carousel([sessionCard("sample"), card(1, HASH_B)])
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "childAttachments"
    );
    const shown = result.verification?.mismatch?.();
    expect(shown?.expected).toBe(
      '"https://volunteer.example.test/join?session=[redacted]"'
    );
    expect(JSON.stringify(shown)).not.toMatch(/sample/u);
  });

  it("accepts a readback that omits a card's image hash", async () => {
    const cards = [card(0), card(1)];
    const { client } = fakeClient({
      getAdCreative: () => ({
        account_id: ACCOUNT,
        id: "9003",
        object_story_spec: {
          link_data: {
            child_attachments: cards.map(({ link, name }) => ({ link, name })),
          },
          page_id: PAGE,
        },
      }),
    });
    const result = await run("createAdCreative", client, carousel(cards));
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("reports a transient create error as ambiguous, sent once", async () => {
    const { client, writes } = fakeClient({
      createAdCreative: async () => {
        throw await transientWriteError(2);
      },
    });
    const failure = await refusal(
      run("createAdCreative", client, carousel([card(1), card(2)]))
    );
    expect(failure).toStrictEqual({
      code: "provider_ambiguous",
      providerRequestId: "trace-transient",
    });
    expect(writes()).toHaveLength(1);
  });

  it("refuses a card image outside the account before any write", async () => {
    const { client, writes } = fakeClient({
      findAdImageByHash: (input: unknown) =>
        (input as { hash: string }).hash === HASH_B
          ? undefined
          : { hash: (input as { hash: string }).hash },
    });
    const failure = await refusal(
      run(
        "createAdCreative",
        client,
        carousel([card(1, HASH_A), card(2, HASH_B)])
      )
    );
    expect(failure.code).toBe("target_unverified");
    expect(writes()).toStrictEqual([]);
  });

  it.each([
    [
      "a link_data image_hash",
      { image_hash: HASH_A },
      /^objectStorySpec\.link_data\.image_hash: is set on each card/u,
    ],
    [
      "a link_data headline",
      { name: "Headline" },
      /^objectStorySpec\.link_data\.name: is set on each card/u,
    ],
  ])("refuses a carousel with %s", (_label, extra, message) => {
    const input = carousel([card(1), card(2)]);
    expect(
      invalidMessage({
        ...input,
        objectStorySpec: {
          ...input.objectStorySpec,
          link_data: { ...input.objectStorySpec.link_data, ...extra },
        },
      })
    ).toMatch(message);
  });

  it("refuses a carousel button link: each card's button opens its own", () => {
    expect(
      invalidMessage({
        ...carousel([card(1), card(2)]),
        callToAction: {
          link: "https://volunteer.example.test/",
          type: "SIGN_UP",
        },
      })
    ).toMatch(/^callToAction\.link: must be left off on a carousel/u);
  });

  it("refuses placementImages with a carousel", () => {
    expect(
      invalidMessage({
        ...carousel([card(1), card(2)]),
        placementImages: [
          {
            imageHash: HASH_A,
            label: "feed",
            placements: { publisherPlatforms: ["facebook"] },
          },
          {
            imageHash: HASH_B,
            label: "story",
            placements: { publisherPlatforms: ["instagram"] },
          },
        ],
      })
    ).toMatch(
      /^placementImages: applies only to a single-image link creative/u
    );
  });

  it("refuses a card with an http link or an unknown field", () => {
    expect(
      invalidMessage(
        carousel([card(1), { ...card(2), link: "http://x.test/" }])
      )
    ).toMatch(/child_attachments\[1\]\.link/u);
    expect(
      invalidMessage(carousel([card(1), { ...card(2), video_id: VIDEO }]))
    ).toBeDefined();
  });
});

const videoCreative = {
  name: "Volunteer story",
  objectStorySpec: {
    page_id: PAGE,
    video_data: {
      image_hash: HASH_A,
      message: "Meet the drivers who deliver every Saturday.",
      title: "Drive with us",
      video_id: VIDEO,
    },
  },
  callToAction: {
    link: "https://volunteer.example.test/ca/en/drivers",
    type: "SIGN_UP",
  },
  campaignId: "103",
};

describe("Meta Code Mode video creatives", () => {
  it("creates a video creative from the account's ready video and reads its id back", async () => {
    const { calls, client, sent } = fakeClient();
    const result = await run("createAdCreative", client, videoCreative);
    expect(sent()).toStrictEqual({
      destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      name: "Volunteer story",
      objectStorySpec: {
        instagram_user_id: INSTAGRAM,
        page_id: PAGE,
        video_data: {
          call_to_action: {
            type: "SIGN_UP",
            value: { link: "https://volunteer.example.test/ca/en/drivers" },
          },
          image_hash: HASH_A,
          message: "Meet the drivers who deliver every Saturday.",
          title: "Drive with us",
          video_id: VIDEO,
        },
      },
      urlTags:
        "utm_source=facebook&utm_medium=paid_social&utm_campaign=Benevoles%202027&utm_content=Volunteer%20story",
    });
    expect(
      calls.find((call) => call.method === "findAdVideoById")?.input
    ).toStrictEqual({ videoId: VIDEO });
    expect(result.verification?.field).toBe("videoId");
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
  });

  it("refuses a video outside the account before any write", async () => {
    const { client, writes } = fakeClient({
      findAdVideoById: () => ({
        providerRequestId: "trace-last-page",
        video: undefined,
      }),
    });
    const failure = await refusal(
      run("createAdCreative", client, videoCreative)
    );
    // The last library page read decided, and its trace stays activity-only.
    expect(failure).toMatchObject({
      code: "target_unverified",
      hideProviderRequestId: true,
      providerRequestId: "trace-last-page",
      refusal: { reason: "video_not_in_account" },
    });
    expect(failure.refusal?.quoteTrace).toBeUndefined();
    expect(writes()).toStrictEqual([]);
  });

  it.each([
    ["processing", "video_not_ready", /retry once it is ready/u],
    ["error", "video_unusable", /upload the video again/u],
    ["expired", "video_unusable", /upload the video again/u],
    [undefined, "video_unusable", /upload the video again/u],
  ])(
    "refuses a video whose status is %s before any write",
    async (status, reason, advice) => {
      const { client, writes } = fakeClient({
        findAdVideoById: () => ({
          providerRequestId: "trace-video-row",
          video: {
            id: VIDEO,
            ...(status ? { status: { video_status: status } } : {}),
          },
        }),
      });
      const failure = await refusal(
        run("createAdCreative", client, videoCreative)
      );
      // The page holding the video decided; its trace is activity-only.
      expect(failure).toMatchObject({
        code: "invalid_input",
        hideProviderRequestId: true,
        providerRequestId: "trace-video-row",
        refusal: { reason },
      });
      expect(failure.refusal?.message).toMatch(advice);
      expect(failure.refusal?.quoteTrace).toBeUndefined();
      expect(writes()).toStrictEqual([]);
    }
  );

  it.each([
    [
      "another video in the story spec",
      { page_id: PAGE, video_data: { video_id: "7302" } },
      undefined,
      "video_data.video_id",
    ],
    ["no video", { page_id: PAGE }, undefined, "video_data.video_id"],
    [
      "another top-level video",
      { page_id: PAGE, video_data: { video_id: VIDEO } },
      "7302",
      "video_id",
    ],
  ])(
    "reports a readback with %s as ambiguous",
    async (_label, storySpec, topLevel, key) => {
      const { client } = fakeClient({
        getAdCreative: () => ({
          account_id: ACCOUNT,
          id: "9003",
          object_story_spec: storySpec,
          ...(topLevel ? { video_id: topLevel } : {}),
        }),
      });
      const result = await run("createAdCreative", client, videoCreative);
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "videoId"
      );
      expect(result.verification?.mismatch?.()?.key).toBe(key);
    }
  );

  it.each([
    [
      "no button",
      { callToAction: undefined },
      /^callToAction\.type: is required on a video creative/u,
    ],
    [
      "a button without its link",
      { callToAction: { type: "SIGN_UP" } },
      /^callToAction\.link: is required on a video creative/u,
    ],
    [
      "an image_url thumbnail",
      {
        objectStorySpec: {
          page_id: PAGE,
          video_data: {
            image_url: "https://assets.example.test/thumb.png",
            message: "Copy",
            video_id: VIDEO,
          },
        },
      },
      /video_data/u,
    ],
    [
      "both link_data and video_data",
      {
        objectStorySpec: {
          ...videoCreative.objectStorySpec,
          link_data: { link: "https://volunteer.example.test/", message: "x" },
        },
      },
      /^objectStorySpec: set exactly one of link_data or video_data/u,
    ],
  ])("refuses a video creative with %s", (_label, change, message) => {
    expect(invalidMessage({ ...videoCreative, ...change })).toMatch(message);
  });

  // The reviewer's replay: only the returned Page differs.
  it.each([
    ["a carousel", () => carousel([card(0), card(1)])],
    ["a video creative", () => videoCreative],
  ])(
    "reports %s read back on another Page as ambiguous",
    async (_label, input) => {
      const { client } = fakeClient();
      const sent = client.createAdCreative;
      let story: object | undefined;
      const wrapped = {
        ...client,
        createAdCreative: async (args: Parameters<typeof sent>[0]) => {
          story = args.objectStorySpec;
          return sent(args);
        },
        getAdCreative: async () => ({
          account_id: ACCOUNT,
          id: "9003",
          object_story_spec: { ...story, page_id: "999" },
        }),
      } as MetaAdsClient;
      const result = await run("createAdCreative", wrapped, input());
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "pageId"
      );
      expect(result.verification?.mismatch?.()).toStrictEqual({
        key: "page_id",
        expected: `"${PAGE}"`,
        observed: '"999"',
      });
    }
  );

  /** A client whose creative reads back as sent, then changed by change. */
  const readsBackChanged = (
    change: (story: Record<string, unknown>) => Record<string, unknown>
  ) => {
    const { client } = fakeClient();
    const sent = client.createAdCreative;
    let story: Record<string, unknown> = {};
    return {
      ...client,
      createAdCreative: async (args: Parameters<typeof sent>[0]) => {
        story = structuredClone(args.objectStorySpec) as unknown as Record<
          string,
          unknown
        >;
        return sent(args);
      },
      getAdCreative: async () => ({
        account_id: ACCOUNT,
        id: "9003",
        object_story_spec: change(structuredClone(story)),
      }),
    } as MetaAdsClient;
  };
  const longLink = `https://volunteer.example.test/${"a".repeat(2100)}`;
  const linkData = (story: Record<string, unknown>) =>
    story.link_data as {
      link: string;
      child_attachments: { name: string }[];
    };
  const videoData = (story: Record<string, unknown>) =>
    story.video_data as {
      video_id: string;
      call_to_action: { value: { link: string } };
    };

  it.each([
    ["a carousel", () => carousel([card(0), card(1)])],
    ["a video creative", () => videoCreative],
  ])(
    "reports %s read back with no Page as ambiguous",
    async (_label, input) => {
      const client = readsBackChanged(({ page_id: _page, ...rest }) => rest);
      const result = await run("createAdCreative", client, input());
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "pageId"
      );
    }
  );

  // The reviewer's round-2 replay: an unreadable sibling field neither
  // hides a matching Page nor is blamed on it.
  it.each([
    [
      "a carousel with a null actor",
      () => carousel([card(0), card(1)]),
      (story: Record<string, unknown>) => ({
        ...story,
        instagram_user_id: null,
      }),
      undefined,
    ],
    [
      "a video creative with a null actor",
      () => videoCreative,
      (story: Record<string, unknown>) => ({
        ...story,
        instagram_user_id: null,
      }),
      undefined,
    ],
    [
      "a carousel with an over-limit parent link",
      () => carousel([card(0), card(1)]),
      (story: Record<string, unknown>) => {
        linkData(story).link = longLink;
        return story;
      },
      undefined,
    ],
    [
      "a video creative with an over-limit button link",
      () => videoCreative,
      (story: Record<string, unknown>) => {
        videoData(story).call_to_action.value.link = longLink;
        return story;
      },
      undefined,
    ],
    [
      "a carousel with a null actor and a changed headline",
      () => carousel([card(0), card(1)]),
      (story: Record<string, unknown>) => {
        const [first] = linkData(story).child_attachments;
        if (first) {
          first.name = "Changed";
        }
        return { ...story, instagram_user_id: null };
      },
      ["childAttachments", "child_attachments.0.name"],
    ],
    [
      "a video creative with a null actor and a changed video",
      () => videoCreative,
      (story: Record<string, unknown>) => {
        videoData(story).video_id = "7302";
        return { ...story, instagram_user_id: null };
      },
      ["videoId", "video_data.video_id"],
    ],
  ] as const)(
    "reads the Page on its own for %s",
    async (_label, input, change, expected) => {
      const result = await run(
        "createAdCreative",
        readsBackChanged(change),
        input()
      );
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        expected?.[0]
      );
      expect(result.verification?.mismatch?.()?.key).toBe(expected?.[1]);
    }
  );

  it("returns a video creative's id and a carousel's cards on getAdCreative", async () => {
    const read = metaCodeModeInventory.getAdCreative;
    if (read === "excluded") {
      throw new Error("getAdCreative is excluded");
    }
    const { client } = fakeClient({
      getAdCreative: () => ({
        account_id: ACCOUNT,
        authorization_category: "NONE",
        id: "9003",
        object_story_spec: {
          link_data: {
            child_attachments: [card(1), card(2)],
            link: "https://volunteer.example.test/",
          },
          page_id: PAGE,
        },
        video_id: VIDEO,
      }),
    });
    const prepared = await read.prepare(
      client,
      { creativeId: "9003" },
      ACCOUNT,
      PAGE,
      context()
    );
    if (!("run" in prepared)) {
      throw new Error("expected a read");
    }
    const { value } = await prepared.run();
    expect(value).toMatchObject({
      cards: [
        { imageHash: HASH_A, link: card(1).link, name: "Role 1" },
        { imageHash: HASH_A, link: card(2).link, name: "Role 2" },
      ],
      videoId: VIDEO,
    });
  });
});

describe("Meta Code Mode uploadAdVideo", () => {
  it("uploads the checked bytes and reads the video back in the account", async () => {
    const { calls, client } = fakeClient();
    const result = await run("uploadAdVideo", client, {
      label: "drivers",
      sha256: SHA256,
      videoUrl: VIDEO_URL,
    });
    expect(result.value).toStrictEqual({ videoId: VIDEO });
    expect(result.providerRequestId).toBe("trace-upload");
    const upload = calls.find((call) => call.method === "uploadAdVideo")
      ?.input as { bytes: ArrayBuffer; filename: string };
    expect(upload.filename).toBe(`drivers-${SHA256.slice(0, 12)}.mp4`);
    expect([...new Uint8Array(upload.bytes)]).toStrictEqual([...VIDEO_BYTES]);
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
    expect(
      calls.find((call) => call.method === "findAdVideoById")?.input
    ).toStrictEqual({ videoId: VIDEO });
  });

  it("names a QuickTime upload .mov", async () => {
    const { calls, client } = fakeClient();
    await run(
      "uploadAdVideo",
      client,
      { sha256: SHA256, videoUrl: VIDEO_URL },
      context({
        fetchVideo: async () => ({
          bytes: VIDEO_BYTES,
          contentType: "video/quicktime",
          sha256: SHA256,
        }),
      })
    );
    const upload = calls.find((call) => call.method === "uploadAdVideo")
      ?.input as { filename?: string } | undefined;
    expect(upload?.filename).toBe(`video-${SHA256.slice(0, 12)}.mov`);
  });

  it("keeps the upload's trace when the account does not list the video", async () => {
    const { client } = fakeClient({
      findAdVideoById: () => ({ video: undefined }),
    });
    const result = await run("uploadAdVideo", client, {
      sha256: SHA256,
      videoUrl: VIDEO_URL,
    });
    expect(result.providerRequestId).toBe("trace-upload");
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "videoId"
    );
  });

  it.each([
    [
      "a video the host will not fetch (type, size or signature)",
      context({
        fetchVideo: () =>
          Promise.reject(new Error("The creative must be an MP4 video.")),
      }),
      SHA256,
      "videoUrl",
    ],
    ["changed bytes", context(), "f".repeat(64), "sha256"],
  ])(
    "refuses %s with the fixed reason and no Graph call",
    async (_label, methodContext, sha256, field) => {
      const input = { sha256, videoUrl: VIDEO_URL };
      const { calls, client } = fakeClient();
      const message = `${field}: Loop uploads only an MP4 or QuickTime (MOV) video of at most 8 MB from a public https URL whose bytes match sha256.`;
      const expected = {
        code: "invalid_input",
        inputMessage: message,
        refusal: { message, reason: "video_unsupported" },
      };
      await expect(
        refusal(
          method("uploadAdVideo").checkBeforeGraph?.(input, PAGE, methodContext)
        )
      ).resolves.toStrictEqual(expected);
      await expect(
        refusal(run("uploadAdVideo", client, input, methodContext))
      ).resolves.toStrictEqual(expected);
      expect(calls).toStrictEqual([]);
    }
  );

  it("refuses an upload with no video fetcher", async () => {
    const { calls, client } = fakeClient();
    const failure = await refusal(
      run(
        "uploadAdVideo",
        client,
        { sha256: SHA256, videoUrl: VIDEO_URL },
        context({ fetchVideo: undefined })
      )
    );
    expect(failure.code).toBe("invalid_input");
    expect(calls).toStrictEqual([]);
  });

  it("refuses an http URL or an unknown field at the schema", () => {
    const { inputSchema } = method("uploadAdVideo");
    expect(
      inputSchema.safeParse({ sha256: SHA256, videoUrl: "http://x.test/a.mp4" })
        .success
    ).toBeFalsy();
    expect(
      inputSchema.safeParse({ sha256: SHA256, url: VIDEO_URL }).success
    ).toBeFalsy();
  });

  it("reports a transient upload error as ambiguous, sent once", async () => {
    const { client, writes } = fakeClient({
      uploadAdVideo: async () => {
        throw await transientWriteError(1);
      },
    });
    const failure = await refusal(
      run("uploadAdVideo", client, { sha256: SHA256, videoUrl: VIDEO_URL })
    );
    expect(failure.code).toBe("provider_ambiguous");
    expect(writes()).toHaveLength(1);
  });

  it("reports an upload answered without a video id as ambiguous", async () => {
    const { client } = fakeClient({ uploadAdVideo: () => ({}) });
    const failure = await refusal(
      run("uploadAdVideo", client, { sha256: SHA256, videoUrl: VIDEO_URL })
    );
    expect(failure.code).toBe("provider_ambiguous");
  });
});

describe("Meta client video lookup and upload trace", () => {
  const ADVIDEOS = "https://graph.facebook.com/v27.0/act_70001/advideos";
  const page = (
    trace: string,
    ids: readonly string[],
    next?: string,
    status = "ready"
  ) =>
    Response.json(
      {
        data: ids.map((videoId) => ({
          id: videoId,
          status: { video_status: status },
        })),
        ...(next ? { paging: { next } } : {}),
      },
      { headers: { "x-fb-request-id": trace } }
    );
  const clientWith = (fetchMock: typeof fetch) =>
    createMetaAdsClient({
      accessToken: "token",
      adAccountId: `act_${ACCOUNT}`,
      fetch: fetchMock,
    });

  it("finds the account's video and reads no page after the one holding it", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        page("trace-videos-1", ["7300"], `${ADVIDEOS}?after=p2`)
      )
      .mockResolvedValueOnce(
        page("trace-videos-2", [VIDEO], `${ADVIDEOS}?after=p3`)
      );
    await expect(
      clientWith(fetchMock).findAdVideoById({ videoId: VIDEO })
    ).resolves.toStrictEqual({
      providerRequestId: "trace-videos-2",
      video: { id: VIDEO, status: { video_status: "ready" } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(first.pathname).toBe(`/v27.0/act_${ACCOUNT}/advideos`);
    expect(first.searchParams.get("fields")).toBe("id,status");
  });

  it("finds no video another account holds, naming the last page read", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        page("trace-videos-1", ["7300"], `${ADVIDEOS}?after=p2`)
      )
      .mockResolvedValueOnce(page("trace-videos-2", ["7302"]));
    await expect(
      clientWith(fetchMock).findAdVideoById({ videoId: VIDEO })
    ).resolves.toStrictEqual({
      providerRequestId: "trace-videos-2",
      video: undefined,
    });
  });

  // The reviewer's replay: 99 rows, then pages of 100, the video at row 1,001.
  it("never accepts a video past the 1,000-row bound", async () => {
    let pages = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      pages += 1;
      const ids = Array.from({ length: pages === 1 ? 99 : 100 }, (_, index) =>
        pages === 11 && index === 1 ? VIDEO : "7300"
      );
      return page(
        `trace-videos-${pages}`,
        ids,
        `${ADVIDEOS}?after=p${pages + 1}`
      );
    });
    const found = await clientWith(fetchMock).findAdVideoById({
      videoId: VIDEO,
    });
    expect(found.video).toBeUndefined();
    expect(pages).toBe(11);
  });

  it("accepts the video at row 1,000, the last inside the bound", async () => {
    let pages = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      pages += 1;
      const ids = Array.from({ length: pages === 1 ? 99 : 100 }, (_, index) =>
        pages === 11 && index === 0 ? VIDEO : "7300"
      );
      return page(
        `trace-videos-${pages}`,
        ids,
        `${ADVIDEOS}?after=p${pages + 1}`
      );
    });
    await expect(
      clientWith(fetchMock).findAdVideoById({ videoId: VIDEO })
    ).resolves.toMatchObject({
      providerRequestId: "trace-videos-11",
      video: { id: VIDEO },
    });
  });

  // Reads that run together each keep their own trace: the image check's
  // answer never becomes the video refusal's.
  it("refuses a processing video with the deciding page's trace while the image read runs alongside", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith("/adimages")) {
        return Response.json(
          { data: [{ hash: HASH_A }] },
          { headers: { "x-fb-request-id": "trace-images" } }
        );
      }
      return searchParams.get("after") === "p2"
        ? page("trace-videos-2", [VIDEO], undefined, "processing")
        : page("trace-videos-1", ["7300"], `${ADVIDEOS}?after=p2`);
    });
    const real = clientWith(fetchMock);
    const { client, writes } = fakeClient({
      findAdImageByHash: (input: unknown) =>
        real.findAdImageByHash(input as { hash: string }),
      findAdVideoById: (input: unknown) =>
        real.findAdVideoById(input as { videoId: string }),
    });
    const failure = await refusal(
      run("createAdCreative", client, videoCreative)
    );
    expect(failure).toMatchObject({
      code: "invalid_input",
      hideProviderRequestId: true,
      providerRequestId: "trace-videos-2",
      refusal: { reason: "video_not_ready" },
    });
    expect(writes()).toStrictEqual([]);
  });

  it("keeps Meta's trace on a byte upload", async () => {
    const client = clientWith(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            { id: VIDEO },
            { headers: { "x-fb-request-id": "trace-upload" } }
          )
        )
    );
    await expect(
      client.uploadAdVideo({ bytes: VIDEO_BYTES.buffer, filename: "a.mp4" })
    ).resolves.toStrictEqual({ id: VIDEO, providerRequestId: "trace-upload" });
  });

  it("never takes a trace from the upload answer's own body", async () => {
    const client = clientWith(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ id: VIDEO, providerRequestId: "from-body" })
        )
    );
    await expect(
      client.uploadAdVideo({ bytes: VIDEO_BYTES.buffer, filename: "a.mp4" })
    ).resolves.toStrictEqual({ id: VIDEO });
  });

  // The reviewer's replay: HTTP 200 with null or no id, with and without a
  // trace, is ambiguous and sent once.
  it.each([
    ["null", null, undefined],
    ["null with a trace", null, "trace-upload"],
    ["an object with no id", {}, undefined],
    ["a numeric id", { id: 7301 }, "trace-upload"],
  ])(
    "reports an upload answered with %s as ambiguous, sent once",
    async (_label, body, trace) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            body,
            trace ? { headers: { "x-fb-request-id": trace } } : {}
          )
        );
      const { client, writes } = fakeClient({
        uploadAdVideo: (input: unknown) =>
          clientWith(fetchMock).uploadAdVideo(
            input as Parameters<MetaAdsClient["uploadAdVideo"]>[0]
          ),
      });
      const failure = await refusal(
        run("uploadAdVideo", client, { sha256: SHA256, videoUrl: VIDEO_URL })
      );
      expect(failure.code).toBe("provider_ambiguous");
      expect(failure.providerRequestId).toBe(trace);
      expect(writes()).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );
});

describe("Meta Code Mode carousel and video destination (#3159)", () => {
  it.each([
    ["a carousel", () => carousel([card(1), card(2)])],
    ["a video", () => videoCreative],
  ])(
    "leaves %s ambiguous when its cards match but Meta reports the shop default",
    async (_name, input) => {
      const { client } = fakeClient();
      const base = client.getAdCreative.bind(client);
      client.getAdCreative = async (args) => ({
        ...(await base(args)),
        destination_spec: { destination_type: "WEBSITE_AND_SHOP" },
      });
      const result = await run("createAdCreative", client, input());
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "destinationSpec"
      );
    }
  );
});
