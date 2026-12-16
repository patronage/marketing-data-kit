import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { createMetaAdsClient } from "./index.js";
import type { MetaAdsClient } from "./index.js";

// The fixes #3179 asks for after the paused live re-run: the region
// location_types false alarm, the getAdAccount and targeting sentence
// refusals, the creative readback and the creative's ledger id. Synthetic
// account, Page, Instagram and object ids only. 3847 (California) and 6
// (English (US)) are Meta's public targeting catalog keys.
const ACCOUNT = "70001";
const PAGE = "501";
const INSTAGRAM = "801";
const CALIFORNIA = "3847";
const ENGLISH_US = 6;
const HASHES = { landscape: "a".repeat(32), square: "b".repeat(32) };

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

async function run(
  name: MethodName,
  client: MetaAdsClient,
  input: unknown,
  context: Parameters<ReturnType<typeof method>["prepare"]>[4] = {}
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
  return { prepared, result: await prepared.run() };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return classifyMetaCodeModeError(error);
  }
  throw new Error("expected a refusal");
}

/** A Graph answer as Meta sends it, with its trace header. */
function graph(body: unknown, trace: string, status = 200) {
  return Response.json(body, {
    headers: { "x-fb-trace-id": trace },
    status,
  });
}

/** A real client whose Graph answers come from `answer`, by path. */
function graphClient(
  answer: (path: string) => Response,
  onProviderRequestId?: (trace: string | undefined) => void
) {
  const fetchMock = vi.fn<typeof fetch>((input) =>
    Promise.resolve(
      answer(new URL(String(input)).pathname.replace(/^\/v\d+\.\d+\//u, ""))
    )
  );
  const client = createMetaAdsClient({
    accessToken: "synthetic-token",
    adAccountId: `act_${ACCOUNT}`,
    fetch: fetchMock,
    ...(onProviderRequestId ? { onProviderRequestId } : {}),
  });
  return { client, fetchMock };
}

const accountAnswer = (accountId = ACCOUNT) =>
  graph(
    {
      account_id: accountId,
      account_status: 1,
      currency: "USD",
      id: `act_${accountId}`,
      name: "Synthetic account",
      timezone_id: 1,
      timezone_name: "America/Los_Angeles",
      timezone_offset_hours_utc: -8,
    },
    "trace-account"
  );

describe("Meta Code Mode region location_types (#3179 item 1)", () => {
  // Meta's ad set readback from the live re-run (trace DNWviTxWTAT): a
  // region ad set sent with no location type reads back frequently_in
  // beside Meta's defaults.
  const liveReadback = {
    age_max: 65,
    age_min: 18,
    geo_locations: {
      location_types: ["frequently_in", "home", "recent"],
      regions: [{ country: "US", key: CALIFORNIA, name: "California" }],
    },
    locales: ["6"],
    publisher_platforms: ["facebook", "instagram"],
    targeting_automation: { advantage_audience: 0 },
  };
  const request = {
    billingEvent: "IMPRESSIONS",
    bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    campaignId: "103",
    dailyBudget: 1,
    destinationType: "WEBSITE",
    name: "California English",
    optimizationGoal: "LINK_CLICKS",
    status: "PAUSED",
    targeting: {
      geo_locations: { regions: [{ key: CALIFORNIA }] },
      locales: [ENGLISH_US],
      publisher_platforms: ["facebook", "instagram"],
      targeting_automation: { advantage_audience: 0 },
    },
  };

  function adSetClient(targeting: unknown) {
    return {
      createAdSet: () => Promise.resolve({ id: "111", providerRequestId: "t" }),
      getAdSet: () =>
        Promise.resolve({
          account_id: ACCOUNT,
          campaign_id: "103",
          daily_budget: "100",
          effective_status: "PAUSED",
          id: "111",
          status: "PAUSED",
          targeting,
        }),
      getCampaign: () =>
        Promise.resolve({
          account_id: ACCOUNT,
          effective_status: "PAUSED",
          id: "103",
          special_ad_categories: [],
          status: "PAUSED",
        }),
      getMoneyOffset: () => 100,
    } as unknown as MetaAdsClient;
  }

  async function verdict(targeting: unknown) {
    const { result } = await run(
      "createAdSet",
      adSetClient(targeting),
      request
    );
    const field = await result.verification?.unverifiedField();
    return { field, mismatch: result.verification?.mismatch?.() };
  }

  it("verifies the live California ad set Meta read back", async () => {
    await expect(verdict(liveReadback)).resolves.toStrictEqual({
      field: undefined,
      mismatch: undefined,
    });
  });

  it.each([
    ["frequently_in alone", ["frequently_in"]],
    ["frequently_in and home", ["home", "frequently_in"]],
  ])("accepts %s", async (_label, types) => {
    await expect(
      verdict({
        ...liveReadback,
        geo_locations: { ...liveReadback.geo_locations, location_types: types },
      })
    ).resolves.toMatchObject({ field: undefined });
  });

  it.each([
    [
      "travel_in beside the live types",
      ["frequently_in", "home", "recent", "travel_in"],
    ],
    ["travel_in alone", ["travel_in"]],
  ])("still refuses %s and names the key", async (_label, types) => {
    await expect(
      verdict({
        ...liveReadback,
        geo_locations: { ...liveReadback.geo_locations, location_types: types },
      })
    ).resolves.toStrictEqual({
      field: "regions",
      mismatch: {
        expected: '["frequently_in","home","recent"]',
        key: "geo_locations.location_types",
        observed: JSON.stringify(types),
      },
    });
  });
});

describe("Meta Code Mode getAdAccount refusals (#3179 item 2)", () => {
  function accountClient(pages: Response, account: Response = accountAnswer()) {
    return graphClient((path) => {
      if (path === `act_${ACCOUNT}`) {
        return account;
      }
      if (path === "me/accounts") {
        return pages;
      }
      if (path === `${PAGE}`) {
        return graph({ id: PAGE }, "trace-page-backed");
      }
      return graph({ error: { code: 100, message: "unexpected" } }, "x", 400);
    });
  }

  it("returns the account and identity when the credential advertises on the Page", async () => {
    const { client } = accountClient(
      graph(
        {
          data: [
            { access_token: "page-token", id: PAGE, tasks: ["ADVERTISE"] },
          ],
        },
        "trace-pages"
      )
    );
    const { result } = await run(
      "getAdAccount",
      client,
      {},
      {
        instagramUserId: INSTAGRAM,
      }
    );
    expect(result.value).toMatchObject({
      currency: "USD",
      instagramIdentity: "instagram_account",
      pageId: PAGE,
    });
  });

  it.each([
    [
      "the credential does not list the Page",
      graph({ data: [] }, "trace-pages"),
      "page_not_managed",
    ],
    [
      "the credential holds the Page without ADVERTISE",
      graph(
        {
          data: [{ access_token: "page-token", id: PAGE, tasks: ["ANALYZE"] }],
        },
        "trace-pages"
      ),
      "page_advertise_task_missing",
    ],
  ])("refuses with the reason when %s", async (_label, pages, reason) => {
    const { client } = accountClient(pages);
    const failure = await refusal(run("getAdAccount", client, {}));
    expect(failure).toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-pages",
      refusal: { quoteTrace: true, reason },
    });
    expect(failure.refusal?.message).toMatch(/GET \/me\/accounts/u);
  });

  it("refuses with Meta's trace when Meta refuses the Page read", async () => {
    const { client } = accountClient(
      graph(
        {
          error: {
            code: 100,
            fbtrace_id: "trace-refused",
            message: "Unsupported get request",
          },
        },
        "trace-refused",
        400
      )
    );
    await expect(
      refusal(run("getAdAccount", client, {}))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-refused",
      refusal: { reason: "page_read_refused" },
    });
  });

  it("refuses another account's answer with its trace", async () => {
    const { client } = accountClient(
      graph({ data: [] }, "trace-pages"),
      accountAnswer("70002")
    );
    await expect(
      refusal(run("getAdAccount", client, {}))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-account",
      refusal: { reason: "account_mismatch" },
    });
  });

  it("asks for the write credential so the Page check matches the write's", () => {
    expect(method("getAdAccount").pageCheckCredential).toBe("campaign-write");
    expect(method("verifyBoostSource").pageCheckCredential).toBe(
      "campaign-write"
    );
    expect(method("getAd").pageCheckCredential).toBeUndefined();
  });
});

describe("Meta Code Mode listAdTargetingSentenceLines (#3179 item 3)", () => {
  const ownAd = {
    account_id: ACCOUNT,
    adset_id: "111",
    campaign_id: "103",
    creative: { id: "112" },
    effective_status: "PAUSED",
    id: "101",
    status: "PAUSED",
  };

  it("reads Meta's single-object answer for the Project's own ad", async () => {
    const lines = [
      { children: ["United States: California"], content: "Location:" },
      { children: ["18 - 65+"], content: "Age:" },
    ];
    const { client } = graphClient((path) =>
      path === "101"
        ? graph(ownAd, "trace-ad")
        : graph(
            { id: "101/targetingsentencelines", targetingsentencelines: lines },
            "trace-lines"
          )
    );
    const { result } = await run("listAdTargetingSentenceLines", client, {
      adId: "101",
    });
    expect(result.value).toStrictEqual({
      limit: 100,
      rowCount: 2,
      rows: lines,
      truncated: false,
    });
  });

  it("refuses an answer it cannot read with the reason and Meta's trace", async () => {
    const { client } = graphClient((path) =>
      path === "101"
        ? graph(ownAd, "trace-ad")
        : graph({ data: [{ id: "line-1" }] }, "trace-lines")
    );
    await expect(
      refusal(run("listAdTargetingSentenceLines", client, { adId: "101" }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-lines",
      refusal: { reason: "unexpected_response" },
    });
  });

  it("refuses another account's ad with the reason and Meta's trace", async () => {
    const { client } = graphClient(() =>
      graph({ ...ownAd, account_id: "70002" }, "trace-foreign")
    );
    await expect(
      refusal(run("listAdTargetingSentenceLines", client, { adId: "101" }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-foreign",
      refusal: { reason: "ad_not_in_account" },
    });
    // Another account's object keeps its trace out of the message.
    const failure = await refusal(
      run("listAdTargetingSentenceLines", client, { adId: "101" })
    );
    expect(failure.refusal?.message).not.toContain("trace-foreign");
    expect(failure.refusal).not.toHaveProperty("quoteTrace");
  });

  it("refuses an ad Meta will not read with the reason and Meta's trace", async () => {
    const { client } = graphClient(() =>
      graph(
        { error: { code: 100, fbtrace_id: "trace-gone", message: "no" } },
        "trace-gone",
        400
      )
    );
    await expect(
      refusal(run("getAdPreviews", client, { adFormat: "X", adId: "101" }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-gone",
      refusal: { reason: "ad_read_refused" },
    });
  });
});

describe("Meta Code Mode getAdCreative readback (#3179 item 4)", () => {
  // A placement creative as the live run created it: a LEARN_MORE button,
  // a landscape image for Facebook feed and a square one for Instagram
  // stream, on the Project Page with its Instagram actor. Meta adds an id
  // to each label it echoes.
  const placementCreative = {
    account_id: ACCOUNT,
    asset_feed_spec: {
      ad_formats: ["SINGLE_IMAGE"],
      asset_customization_rules: [
        {
          customization_spec: {
            facebook_positions: ["feed"],
            publisher_platforms: ["facebook"],
          },
          image_label: { id: "9001", name: "landscape" },
          priority: 1,
        },
        {
          customization_spec: {
            instagram_positions: ["stream"],
            publisher_platforms: ["instagram"],
          },
          image_label: { id: "9002", name: "square" },
          priority: 2,
        },
      ],
      bodies: [{ text: "Synthetic copy" }],
      call_to_action_types: ["LEARN_MORE"],
      images: [
        {
          adlabels: [{ id: "9001", name: "landscape" }],
          hash: HASHES.landscape,
        },
        { adlabels: [{ id: "9002", name: "square" }], hash: HASHES.square },
      ],
      link_urls: [
        {
          url_tags: "utm_source=facebook&utm_medium=paid_social",
          website_url: "https://example.org/",
        },
      ],
      optimization_type: "PLACEMENT",
    },
    authorization_category: "NONE",
    id: "112",
    instagram_user_id: INSTAGRAM,
    name: "Synthetic creative",
    object_story_spec: { instagram_user_id: INSTAGRAM, page_id: PAGE },
  };

  function creativeClient(creative: unknown) {
    return graphClient(() => graph(creative, "trace-creative")).client;
  }

  it("returns the button, the image per placement, the Instagram actor and the Page", async () => {
    const { result } = await run(
      "getAdCreative",
      creativeClient(placementCreative),
      { creativeId: "112" }
    );
    expect(result.value).toStrictEqual({
      callToAction: { link: "https://example.org/", type: "LEARN_MORE" },
      id: "112",
      instagramUserId: INSTAGRAM,
      link: "https://example.org/",
      name: "Synthetic creative",
      pageId: PAGE,
      placementImages: [
        {
          imageHash: HASHES.landscape,
          label: "landscape",
          placements: {
            facebookPositions: ["feed"],
            publisherPlatforms: ["facebook"],
          },
        },
        {
          imageHash: HASHES.square,
          label: "square",
          placements: {
            instagramPositions: ["stream"],
            publisherPlatforms: ["instagram"],
          },
        },
      ],
      urlTags: "utm_source=facebook&utm_medium=paid_social",
    });
  });

  it("returns a single-image link creative's button and image", async () => {
    const { result } = await run(
      "getAdCreative",
      creativeClient({
        account_id: ACCOUNT,
        authorization_category: "NONE",
        id: "112",
        object_story_spec: {
          link_data: {
            call_to_action: {
              type: "SIGN_UP",
              value: { link: "https://example.org/join" },
            },
            image_hash: HASHES.square,
            link: "https://example.org/join",
          },
          page_id: PAGE,
        },
        url_tags: "utm_source=facebook",
      }),
      { creativeId: "112" }
    );
    expect(result.value).toStrictEqual({
      callToAction: { link: "https://example.org/join", type: "SIGN_UP" },
      id: "112",
      imageHash: HASHES.square,
      instagramUserId: null,
      link: "https://example.org/join",
      pageId: PAGE,
      urlTags: "utm_source=facebook",
    });
  });

  it("requests the story spec, asset feed and url_tags", async () => {
    const { client, fetchMock } = graphClient(() =>
      graph(placementCreative, "trace-creative")
    );
    await run("getAdCreative", client, { creativeId: "112" });
    const fields = new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams
      .get("fields")
      ?.split(",");
    expect(fields).toStrictEqual(
      expect.arrayContaining([
        "object_story_spec",
        "asset_feed_spec",
        "url_tags",
        "instagram_user_id",
        "call_to_action_type",
      ])
    );
  });

  it("leaves out a part Meta reports in a shape Loop cannot read", async () => {
    const { result } = await run(
      "getAdCreative",
      creativeClient({
        ...placementCreative,
        asset_feed_spec: { asset_customization_rules: "not-a-list" },
        instagram_user_id: undefined,
        object_story_spec: { page_id: "not-an-id" },
      }),
      { creativeId: "112" }
    );
    expect(result.value).toStrictEqual({
      callToAction: null,
      id: "112",
      instagramUserId: null,
      name: "Synthetic creative",
      pageId: null,
    });
  });
});

describe("Meta Code Mode creative ledger id (#3179 item 5)", () => {
  it("names the created creative, not the Page, as the created object", async () => {
    const client = {
      createAdCreative: () =>
        Promise.resolve({ id: "29001", providerRequestId: "trace-create" }),
      findAdImageByHash: (input: { hash: string }) =>
        Promise.resolve({ hash: input.hash }),
      getPageAccess: () =>
        Promise.resolve({ accessToken: "p", id: PAGE, tasks: ["ADVERTISE"] }),
    } as unknown as MetaAdsClient;
    const { prepared, result } = await run(
      "createAdCreative",
      client,
      {
        name: "Synthetic creative",
        objectStorySpec: {
          link_data: {
            image_hash: HASHES.square,
            link: "https://example.org/",
            message: "Synthetic copy",
          },
          page_id: PAGE,
        },
      },
      { instagramUserId: INSTAGRAM }
    );
    // Before the write the Page is the only target the ledger can name.
    expect(prepared).toMatchObject({ objectId: PAGE });
    expect(result).toMatchObject({
      createdObjectId: "29001",
      returnedObjectIds: ["29001"],
      success: true,
    });
  });
});

describe("Meta client traces (#3179 item 6, #3182 r3)", () => {
  /**
   * A client whose hook keeps only what it heard last, as the Loop host
   * does, with Code Mode's one attempt per throttled call.
   */
  function hearingClient(
    answer: (path: string) => Response | Promise<Response>
  ) {
    const heard = { last: "unset" as string | undefined };
    const client = createMetaAdsClient({
      accessToken: "synthetic-token",
      adAccountId: `act_${ACCOUNT}`,
      fetch: vi.fn<typeof fetch>((input) =>
        Promise.resolve(
          answer(new URL(String(input)).pathname.replace(/^\/v\d+\.\d+\//u, ""))
        )
      ),
      onProviderRequestId: (trace) => {
        heard.last = trace;
      },
      rateLimit: { maxAttempts: 1 },
    });
    return { client, heard };
  }

  const throttle = (trace?: string) =>
    Response.json(
      { error: { code: 4, message: "Application request limit reached" } },
      { headers: trace ? { "x-fb-request-id": trace } : {}, status: 400 }
    );
  const unreadable = (trace?: string) =>
    new Response("<html>not json</html>", {
      headers: trace ? { "x-fb-request-id": trace } : {},
    });

  it("hears successful answers only; a Graph error keeps its own trace", async () => {
    const { client, heard } = hearingClient((path) =>
      path === `act_${ACCOUNT}`
        ? accountAnswer()
        : graph(
            {
              error: { code: 100, fbtrace_id: "trace-error", message: "no" },
            },
            "trace-header",
            400
          )
    );
    await client.getAdAccount();
    expect(heard.last).toBe("trace-account");
    await expect(client.getAd({ adId: "101" })).rejects.toMatchObject({
      fbtraceId: "trace-error",
    });
    // The failure never reaches the hook: its trace is on its error.
    expect(heard.last).toBe("trace-account");
  });

  it.each([
    ["an untraced throttle", () => throttle(), undefined],
    ["a traced throttle", () => throttle("trace-throttle"), "trace-throttle"],
    ["an untraced unreadable body", () => unreadable(), undefined],
    ["a traced unreadable body", () => unreadable("trace-html"), "trace-html"],
    [
      "a transport failure",
      () => Promise.reject(new TypeError("network down")),
      undefined,
    ],
  ])(
    "carries %s's own trace on its error, never the earlier request's",
    async (_label, second, expected) => {
      const { client, heard } = hearingClient((path) =>
        path === `act_${ACCOUNT}` ? accountAnswer() : second()
      );
      await client.getAdAccount();
      const failure = await client.listInstagramAccounts().then(
        () => {
          throw new Error("expected the read to fail");
        },
        (error: unknown) => error
      );
      expect(classifyMetaCodeModeError(failure).providerRequestId).toBe(
        expected
      );
      // Only the successful answer was heard.
      expect(heard.last).toBe("trace-account");
    }
  );

  it("drops a credential-echoing trace before the error or the hook sees it", async () => {
    const accessToken = "opaque-fixture";
    const heard: (string | undefined)[] = [];
    const client = createMetaAdsClient({
      accessToken,
      adAccountId: `act_${ACCOUNT}`,
      credentialTransport: "body",
      fetch: (input) =>
        Promise.resolve(
          new URL(String(input)).pathname.endsWith(`act_${ACCOUNT}`)
            ? Response.json(
                { account_id: ACCOUNT, id: `act_${ACCOUNT}` },
                { headers: { "x-fb-request-id": `${accessToken}-echo` } }
              )
            : Response.json(
                { error: { code: 4, fbtrace_id: accessToken, message: "x" } },
                { headers: { "x-fb-request-id": accessToken }, status: 400 }
              )
        ),
      onProviderRequestId: (trace) => heard.push(trace),
      rateLimit: { maxAttempts: 1 },
    });
    await client.getAdAccount().catch(() => null);
    await expect(client.listInstagramAccounts()).rejects.toMatchObject({
      fbtraceId: undefined,
      name: "MetaAdsRateLimitError",
    });
    expect(heard.join(" ")).not.toContain(accessToken);
  });
});

describe("one filtered trace per answer (#3182 r5)", () => {
  const TOKEN = "synthetic-token";
  const POST = `${PAGE}_7001`;
  /** The deciding answer's trace: one echoing the credential, or ordinary. */
  const traces = [
    ["a credential echo", `${TOKEN}-echo`, undefined],
    ["an ordinary id", "trace-ok", "trace-ok"],
  ] as const;

  function client(
    decidingPath: string,
    decidingAnswer: (trace: string) => Response,
    trace: string
  ) {
    const heard: (string | undefined)[] = [];
    const { client: built } = graphClient(
      (path) => {
        if (path === decidingPath) {
          return decidingAnswer(trace);
        }
        return path === `act_${ACCOUNT}`
          ? accountAnswer()
          : graph({}, "trace-other");
      },
      (value) => heard.push(value)
    );
    return { client: built, heard };
  }

  const pageList =
    (tasks: string[], token = false) =>
    (trace: string) =>
      graph(
        {
          data: [
            {
              ...(token ? { access_token: "page-token" } : {}),
              id: PAGE,
              tasks,
            },
          ],
        },
        trace
      );

  it.each(
    traces.flatMap(([label, trace, expected]) =>
      (
        [
          ["verifyBoostSource", { objectStoryId: POST }, "page_token_missing"],
          [
            "createAdCreative",
            { name: "Boost", objectStoryId: POST },
            "page_token_missing",
          ],
          ["getAdAccount", {}, "page_advertise_task_missing"],
        ] as const
      ).map(
        ([name, input, reason]) =>
          [name, label, trace, expected, input, reason] as const
      )
    )
  )(
    "gives %s's refusal, the event and the hook one value for %s",
    async (name, _label, trace, expected, input, reason) => {
      const tasks =
        reason === "page_token_missing" ? ["ADVERTISE"] : ["ANALYZE"];
      const { client: built, heard } = client(
        "me/accounts",
        pageList(tasks),
        trace
      );
      const failure = await refusal(run(name, built, input));
      expect(failure.refusal?.reason).toBe(reason);
      // The receipt and the event both take the classified trace.
      expect(failure.providerRequestId).toBe(expected);
      expect(heard).toContain(expected);
      expect(heard.join(" ")).not.toContain(TOKEN);
    }
  );

  it.each(traces)(
    "gives an acknowledged ad set update and the hook one value for %s",
    async (_label, trace, expected) => {
      const { client: built, heard } = client(
        "201",
        (value) => graph({ success: true }, value),
        trace
      );
      const result = await built.updateAdSet({
        adSetId: "201",
        status: "PAUSED",
      });
      expect(result.providerRequestId).toBe(expected);
      expect(heard).toStrictEqual([expected]);
    }
  );

  it.each(traces)(
    "gives an HTTP 400 without a Graph error envelope one value for %s",
    async (_label, trace, expected) => {
      const { client: built, heard } = client(
        "201",
        (value) => graph({}, value, 400),
        trace
      );
      const failure = await built
        .updateAdSet({ adSetId: "201", status: "PAUSED" })
        .then(
          () => {
            throw new Error("expected a refusal");
          },
          (error: unknown) => error
        );
      expect(failure).toMatchObject({ fbtraceId: expected, type: "HTTPError" });
      expect(classifyMetaCodeModeError(failure).providerRequestId).toBe(
        expected
      );
      // A failed answer never reaches the hook.
      expect(heard).toStrictEqual([]);
    }
  );
});
