import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { createMetaAdsClient } from "./index.js";
import type { MetaAdsClient } from "./index.js";

// Review round 1 of #3182: the Page check alone may use the write
// credential, every boost refusal names a reason and keeps a trace, and the
// creative readback keeps a boost's identity. Synthetic ids only.
const ACCOUNT = "70001";
const PAGE = "501";
const INSTAGRAM = "801";
const MEDIA = "8001";
const POST = `${PAGE}_7001`;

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
  const result = await prepared.run();
  return result.value;
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return classifyMetaCodeModeError(error);
  }
  throw new Error("expected a refusal");
}

function graph(body: unknown, trace: string, status = 200) {
  return Response.json(body, { headers: { "x-fb-trace-id": trace }, status });
}

/** A real client whose answers come from `answer`, by path and query. */
function graphClient(answer: (path: string, url: URL) => Response) {
  const paths: string[] = [];
  const fetchMock = vi.fn<typeof fetch>((input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v\d+\.\d+\//u, "");
    paths.push(path);
    return Promise.resolve(answer(path, url));
  });
  const client = createMetaAdsClient({
    accessToken: "synthetic-token",
    adAccountId: `act_${ACCOUNT}`,
    fetch: fetchMock,
  });
  return { client, paths };
}

const managedPage = (entry: Record<string, unknown> = {}) =>
  graph(
    {
      data: [
        {
          access_token: "page-token",
          id: PAGE,
          tasks: ["ADVERTISE"],
          ...entry,
        },
      ],
    },
    "trace-pages"
  );

const accountAnswer = () =>
  graph(
    {
      account_id: ACCOUNT,
      account_status: 1,
      currency: "USD",
      id: `act_${ACCOUNT}`,
      name: "Synthetic account",
      timezone_id: 1,
      timezone_name: "America/Los_Angeles",
      timezone_offset_hours_utc: -8,
    },
    "trace-account"
  );

describe("the Page check credential (review r1 item 1)", () => {
  it("asks only GET /me/accounts with the page access client", async () => {
    const report = graphClient((path) => {
      if (path === `act_${ACCOUNT}`) {
        return accountAnswer();
      }
      return graph({ error: { code: 10, message: "no" } }, "trace-no", 400);
    });
    const write = graphClient((path) =>
      path === "me/accounts"
        ? managedPage()
        : graph({ error: { code: 10, message: "no" } }, "trace-no", 400)
    );
    await expect(
      run(
        "getAdAccount",
        report.client,
        {},
        { instagramUserId: INSTAGRAM, pageAccessClient: write.client }
      )
    ).resolves.toMatchObject({ instagramIdentity: "instagram_account" });
    expect(write.paths).toStrictEqual(["me/accounts"]);
    expect(report.paths).toStrictEqual([`act_${ACCOUNT}`]);
  });

  it("never uses the page access client for an Instagram media source", async () => {
    const report = graphClient((path) => {
      if (path === `act_${ACCOUNT}/instagram_accounts`) {
        return graph({ data: [{ id: INSTAGRAM }] }, "trace-ig-accounts");
      }
      return graph({ id: MEDIA, owner: { id: INSTAGRAM } }, "trace-media");
    });
    const write = graphClient(() => managedPage());
    await expect(
      run(
        "verifyBoostSource",
        report.client,
        { sourceInstagramMediaId: MEDIA },
        { instagramUserId: INSTAGRAM, pageAccessClient: write.client }
      )
    ).resolves.toStrictEqual({
      instagramUserId: INSTAGRAM,
      sourceInstagramMediaId: MEDIA,
    });
    expect(write.paths).toStrictEqual([]);
  });
});

describe("boost refusals name a reason and keep a trace (review r1 item 3)", () => {
  function postClient(pages: Response, post: Response) {
    return graphClient((path) => (path === "me/accounts" ? pages : post));
  }

  it("refuses a Page with ADVERTISE but no Page token, quoting the Page trace", async () => {
    const { client } = postClient(
      managedPage({ access_token: undefined }),
      graph({}, "unused")
    );
    await expect(
      refusal(run("verifyBoostSource", client, { objectStoryId: POST }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-pages",
      refusal: { quoteTrace: true, reason: "page_token_missing" },
    });
  });

  it("refuses a post missing promotion evidence with the post's trace", async () => {
    const { client } = postClient(
      managedPage(),
      graph({ from: { id: PAGE }, id: POST }, "trace-post")
    );
    await expect(
      refusal(run("verifyBoostSource", client, { objectStoryId: POST }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-post",
      refusal: { quoteTrace: true, reason: "post_promotion_unconfirmed" },
    });
  });

  it("refuses a post another Page published without quoting its trace", async () => {
    const { client } = postClient(
      managedPage(),
      graph(
        {
          from: { id: "999" },
          id: POST,
          is_eligible_for_promotion: true,
          promotable_id: POST,
        },
        "trace-foreign-post"
      )
    );
    const failure = await refusal(
      run("verifyBoostSource", client, { objectStoryId: POST })
    );
    expect(failure).toMatchObject({
      providerRequestId: "trace-foreign-post",
      refusal: { reason: "post_not_on_page" },
    });
    expect(failure.refusal).not.toHaveProperty("quoteTrace");
    expect(failure.refusal?.message).not.toContain("trace-foreign-post");
  });

  it("refuses a post Meta will not read with the reason", async () => {
    const { client } = postClient(
      managedPage(),
      graph(
        { error: { code: 100, fbtrace_id: "trace-refused", message: "no" } },
        "trace-refused",
        400
      )
    );
    await expect(
      refusal(run("verifyBoostSource", client, { objectStoryId: POST }))
    ).resolves.toMatchObject({
      providerRequestId: "trace-refused",
      refusal: { reason: "post_read_refused" },
    });
  });

  it("refuses media another account owns, keeping its trace out of the message", async () => {
    const { client } = graphClient((path) =>
      path.endsWith("instagram_accounts")
        ? graph({ data: [{ id: INSTAGRAM }] }, "trace-ig-accounts")
        : graph({ id: MEDIA, owner: { id: "999" } }, "trace-foreign-media")
    );
    const failure = await refusal(
      run(
        "verifyBoostSource",
        client,
        { sourceInstagramMediaId: MEDIA },
        { instagramUserId: INSTAGRAM }
      )
    );
    expect(failure).toMatchObject({
      providerRequestId: "trace-foreign-media",
      refusal: { reason: "instagram_media_not_owned" },
    });
    expect(failure.refusal).not.toHaveProperty("quoteTrace");
  });

  it("names the page of instagram_accounts that decided", async () => {
    const { client } = graphClient((_path, url) =>
      url.searchParams.get("after") === "p2"
        ? graph({ data: [{ id: "803" }] }, "trace-ig-page-2")
        : graph(
            {
              data: [{ id: "802" }],
              paging: {
                next: `https://graph.facebook.com/v23.0/act_${ACCOUNT}/instagram_accounts?after=p2`,
              },
            },
            "trace-ig-page-1"
          )
    );
    await expect(
      refusal(
        run(
          "verifyBoostSource",
          client,
          { sourceInstagramMediaId: MEDIA },
          { instagramUserId: INSTAGRAM }
        )
      )
    ).resolves.toMatchObject({
      providerRequestId: "trace-ig-page-2",
      refusal: { quoteTrace: true, reason: "instagram_account_not_listed" },
    });
  });

  it.each([
    [
      "on the second page",
      [{ id: "600" }],
      [{ id: PAGE, tasks: ["ANALYZE"] }],
      "trace-p2",
    ],
    [
      "on the first page",
      [{ id: PAGE, tasks: ["ANALYZE"] }],
      [{ id: "600" }],
      "trace-p1",
    ],
  ])(
    "reports the trace of the me/accounts page that listed the Page %s",
    async (_label, first, second, trace) => {
      const { client } = graphClient((path, url) => {
        if (path === `act_${ACCOUNT}`) {
          return accountAnswer();
        }
        return url.searchParams.get("after") === "p2"
          ? graph({ data: second }, "trace-p2")
          : graph(
              {
                data: first,
                paging: {
                  next: "https://graph.facebook.com/v23.0/me/accounts?after=p2",
                },
              },
              "trace-p1"
            );
      });
      await expect(
        refusal(run("getAdAccount", client, {}))
      ).resolves.toMatchObject({
        providerRequestId: trace,
        refusal: { reason: "page_advertise_task_missing" },
      });
    }
  );
});

describe("creative readback on boosts (review r1 item 5)", () => {
  function creativeClient(creative: Record<string, unknown>) {
    return graphClient(() =>
      graph(
        {
          account_id: ACCOUNT,
          authorization_category: "NONE",
          id: "9003",
          ...creative,
        },
        "trace-creative"
      )
    ).client;
  }

  it("names the Page of an Instagram boost from object_id", async () => {
    await expect(
      run(
        "getAdCreative",
        creativeClient({
          instagram_user_id: INSTAGRAM,
          object_id: PAGE,
          source_instagram_media_id: MEDIA,
        }),
        { creativeId: "9003" }
      )
    ).resolves.toMatchObject({
      instagramUserId: INSTAGRAM,
      pageId: PAGE,
      sourceInstagramMediaId: MEDIA,
    });
  });

  it("returns a Facebook boost's effective story apart from object_story_id", async () => {
    const value = await run(
      "getAdCreative",
      creativeClient({ effective_object_story_id: POST, object_id: PAGE }),
      { creativeId: "9003" }
    );
    expect(value).toMatchObject({ effectiveObjectStoryId: POST, pageId: PAGE });
    expect(value).not.toHaveProperty("objectStoryId");
  });

  it("leaves out a name longer than createAdCreative accepts", async () => {
    const value = await run(
      "getAdCreative",
      creativeClient({ name: "n".repeat(5000) }),
      { creativeId: "9003" }
    );
    expect(value).not.toHaveProperty("name");
  });

  it("redacts a credential-named query parameter in links and url_tags", async () => {
    const value = await run(
      "getAdCreative",
      creativeClient({
        object_story_spec: {
          link_data: {
            call_to_action: {
              type: "LEARN_MORE",
              value: { link: "https://example.org/?Access_Token=abc&x=1" },
            },
            link: "https://example.org/a?utm_source=meta&api-key=k#session_id=s",
          },
          page_id: PAGE,
        },
        url_tags: "utm_source=meta&client%5Fsecret=s",
      }),
      { creativeId: "9003" }
    );
    expect(value).toMatchObject({
      callToAction: {
        link: "https://example.org/?Access_Token=[redacted]&x=1",
        type: "LEARN_MORE",
      },
      link: "https://example.org/a?utm_source=meta&api-key=[redacted]#session_id=[redacted]",
      urlTags: "utm_source=meta&client%5Fsecret=[redacted]",
    });
  });
});

describe("targeting sentence rows (review r1 item 5)", () => {
  it("returns only content and children", async () => {
    const { client } = graphClient(() =>
      graph(
        {
          id: "101/targetingsentencelines",
          targetingsentencelines: [
            { children: ["18 - 65+"], content: "Age:", extra: "leak" },
          ],
        },
        "trace-lines"
      )
    );
    await expect(
      client.listAdTargetingSentenceLines({ adId: "101" })
    ).resolves.toStrictEqual([{ children: ["18 - 65+"], content: "Age:" }]);
  });
});

describe("traces and reasons after review round 2", () => {
  /** Meta's answer with no trace header at all. */
  const untraced = (body: unknown) => Response.json(body);

  it("keeps a matched Page's missing trace empty, never the next page's", async () => {
    const { client } = graphClient((path, url) => {
      if (path !== "me/accounts") {
        return graph({}, "trace-unused");
      }
      return url.searchParams.get("after") === "p2"
        ? graph({ data: [{ id: "601", tasks: ["ADVERTISE"] }] }, "page-two")
        : untraced({
            data: [{ id: PAGE, tasks: ["ADVERTISE"] }],
            paging: {
              next: "https://graph.facebook.com/v23.0/me/accounts?after=p2",
            },
          });
    });
    const failure = await refusal(
      run("verifyBoostSource", client, { objectStoryId: POST })
    );
    expect(failure).toMatchObject({
      refusal: { reason: "page_token_missing" },
    });
    expect(failure.providerRequestId).toBeUndefined();
  });

  it("keeps an untraced post's refusal traceless after a traced Page list", async () => {
    const { client } = graphClient((path) =>
      path === "me/accounts"
        ? managedPage()
        : untraced({ from: { id: PAGE }, id: POST })
    );
    const failure = await refusal(
      run("verifyBoostSource", client, { objectStoryId: POST })
    );
    expect(failure).toMatchObject({
      refusal: { reason: "post_promotion_unconfirmed" },
    });
    expect(failure.providerRequestId).toBeUndefined();
  });

  it("refuses a post id naming another Page with a fixed reason and no request", async () => {
    const { client, paths } = graphClient(() => managedPage());
    const failure = await refusal(
      run("verifyBoostSource", client, { objectStoryId: "502_7001" })
    );
    expect(failure).toMatchObject({
      code: "target_unverified",
      refusal: { reason: "post_not_on_page" },
    });
    expect(failure.providerRequestId).toBeUndefined();
    expect(paths).toStrictEqual([]);
  });

  it.each([
    [
      "explicitly ineligible",
      { is_eligible_for_promotion: false },
      "post_not_promotable",
      /can't be promoted/u,
    ],
    [
      "promoted under another id",
      { is_eligible_for_promotion: true, promotable_id: `${PAGE}_7002` },
      "post_promoted_under_other_id",
      /promotes this post under its promotable_id/u,
    ],
  ])(
    "keeps invalid_input guidance for an owned post %s, with its reason and trace",
    async (_label, post, reason, guidance) => {
      const { client } = graphClient((path) =>
        path === "me/accounts"
          ? managedPage()
          : graph({ from: { id: PAGE }, id: POST, ...post }, "trace-post")
      );
      const failure = await refusal(
        run("verifyBoostSource", client, { objectStoryId: POST })
      );
      expect(failure).toMatchObject({
        code: "invalid_input",
        providerRequestId: "trace-post",
        refusal: { quoteTrace: true, reason },
      });
      expect(failure.inputMessage).toMatch(guidance);
      expect(failure.refusal?.message).toBe(failure.inputMessage);
    }
  );
});
