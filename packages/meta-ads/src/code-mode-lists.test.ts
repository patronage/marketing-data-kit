import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { createMetaAdsClient } from "./index.js";

/**
 * Meta Code Mode lists of campaigns, ad sets and ads (#3158), through the
 * real client over synthetic Graph answers. Synthetic ids only.
 */

const ACCOUNT = "70001";
const FOREIGN = "70002";
// A continuation URL that names another host and edge, without the fields,
// limit or status filter. Loop must never request it.
const HOSTILE_NEXT =
  "https://elsewhere.example.test/v27.0/act_70002/campaigns?after=c1";

type Name = "listCampaigns" | "listAdSets" | "listAds";
interface Answer {
  body: unknown;
  status?: number;
  trace?: string;
}

/** A Graph fake: each GET path answers from `routes`, by page cursor. */
function graph(routes: Record<string, Answer | ((url: URL) => Answer)>) {
  const fetchMock = vi.fn<typeof fetch>((input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//u, "");
    const route = routes[path];
    if (!route) {
      return Promise.resolve(
        Response.json(
          {
            error: {
              code: 100,
              message: "Unknown path",
              type: "OAuthException",
            },
          },
          { status: 400 }
        )
      );
    }
    const { body, status, trace } =
      typeof route === "function" ? route(url) : route;
    return Promise.resolve(
      Response.json(body, {
        headers: trace ? { "x-fb-request-id": trace } : {},
        status: status ?? 200,
      })
    );
  });
  const client = createMetaAdsClient({
    accessToken: "synthetic-token",
    adAccountId: `act_${ACCOUNT}`,
    fetch: fetchMock,
    rateLimit: { maxAttempts: 1 },
  });
  const paths = () =>
    fetchMock.mock.calls.map(([input]) =>
      new URL(String(input)).pathname.replace(/^\/v[\d.]+\//u, "")
    );
  const urls = () =>
    fetchMock.mock.calls.map(([input]) => new URL(String(input)));
  return { client, fetchMock, paths, urls };
}

function method(name: Name) {
  const entry = metaCodeModeInventory[name];
  if (entry === "excluded") {
    throw new Error(`${name} is excluded`);
  }
  return entry;
}

async function list(
  name: Name,
  client: ReturnType<typeof createMetaAdsClient>,
  input?: unknown
) {
  const prepared = await method(name).prepare(client, input, ACCOUNT);
  if ("activation" in prepared) {
    throw new Error("A list prepared an activation");
  }
  return { prepared, result: await prepared.run() };
}

const failureOf = async (promise: Promise<unknown>) =>
  classifyMetaCodeModeError(
    await promise.then(
      () => null,
      (error: unknown) => error
    )
  );

const campaign = (id: string, extra: Record<string, unknown> = {}) => ({
  account_id: ACCOUNT,
  effective_status: "PAUSED",
  id,
  name: `Campaign ${id}`,
  status: "PAUSED",
  ...extra,
});

const campaignRead = (id: string, account = ACCOUNT): Answer => ({
  body: {
    account_id: account,
    effective_status: "PAUSED",
    id,
    name: "Parent",
    special_ad_categories: [],
    status: "PAUSED",
  },
  trace: "trace-parent",
});

const adSetRead = (id: string, account = ACCOUNT): Answer => ({
  body: {
    account_id: account,
    campaign_id: "301",
    effective_status: "PAUSED",
    id,
    status: "PAUSED",
  },
  trace: "trace-parent",
});

describe("listCampaigns (#3158)", () => {
  it("lists campaigns in every status except DELETED, with status and budgets", async () => {
    const { client, urls } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: {
          data: [
            campaign("301", { daily_budget: "5000" }),
            campaign("302", {
              effective_status: "ARCHIVED",
              lifetime_budget: "90000",
              status: "ARCHIVED",
            }),
            campaign("303", {
              effective_status: "ACTIVE",
              objective: "OUTCOME_TRAFFIC",
              status: "ACTIVE",
            }),
          ],
        },
        trace: "trace-campaigns",
      },
    });
    const { result } = await list("listCampaigns", client);
    expect(result).toStrictEqual({
      providerRequestId: "trace-campaigns",
      success: true,
      value: {
        limit: 500,
        rowCount: 3,
        rows: [
          {
            daily_budget: "5000",
            effective_status: "PAUSED",
            id: "301",
            name: "Campaign 301",
            status: "PAUSED",
          },
          {
            effective_status: "ARCHIVED",
            id: "302",
            lifetime_budget: "90000",
            name: "Campaign 302",
            status: "ARCHIVED",
          },
          {
            effective_status: "ACTIVE",
            id: "303",
            name: "Campaign 303",
            status: "ACTIVE",
          },
        ],
        truncated: false,
      },
    });
    const [url] = urls();
    expect(url?.pathname).toBe(`/v27.0/act_${ACCOUNT}/campaigns`);
    expect(url?.searchParams.get("limit")).toBe("100");
    // Paused, archived and in-review campaigns are asked for. DELETED is
    // left out by design: a deleted campaign can't be read back or changed.
    expect(
      JSON.parse(url?.searchParams.get("effective_status") ?? "[]")
    ).toStrictEqual([
      "ACTIVE",
      "ARCHIVED",
      "IN_PROCESS",
      "PAUSED",
      "WITH_ISSUES",
    ]);
    expect(url?.searchParams.get("fields")).toBe(
      "id,account_id,name,status,effective_status,daily_budget,lifetime_budget"
    );
  });

  it("returns no rows for an empty account", async () => {
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: { data: [] },
        trace: "trace-empty",
      },
    });
    const { result } = await list("listCampaigns", client, {});
    expect(result.value).toStrictEqual({
      limit: 500,
      rowCount: 0,
      rows: [],
      truncated: false,
    });
    expect(paths()).toStrictEqual([`act_${ACCOUNT}/campaigns`]);
  });

  /**
   * Pages of 100 campaigns, `pages` in all. Each offers the next through its
   * cursor; its raw `next` URL points elsewhere and must not be followed.
   */
  const pagedCampaigns = (pages: number) => (url: URL) => {
    const page = Number(url.searchParams.get("after")?.replace("c", "") ?? "0");
    const data = Array.from({ length: 100 }, (_, index) =>
      campaign(String(1000 + page * 100 + index))
    );
    const more = page + 1 < pages;
    return {
      body: {
        data,
        paging: {
          cursors: { after: `c${page + 1}`, before: `c${page}` },
          ...(more ? { next: HOSTILE_NEXT } : {}),
        },
      },
      trace: `trace-page-${page}`,
    };
  };

  it("follows Meta's pages up to the cap and reports truncated past it", async () => {
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: pagedCampaigns(7),
    });
    const { result } = await list("listCampaigns", client);
    const value = result.value as { rows: { id: string }[] };
    expect(result.value).toMatchObject({
      limit: 500,
      rowCount: 500,
      truncated: true,
    });
    expect(value.rows.at(0)?.id).toBe("1000");
    expect(value.rows.at(-1)?.id).toBe("1499");
    // Five pages reach the cap; the sixth is never read.
    expect(paths()).toHaveLength(5);
    // The first page's trace names the read.
    expect(result.providerRequestId).toBe("trace-page-0");
  });

  it("is not truncated when the last page ends exactly at the cap", async () => {
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: pagedCampaigns(5),
    });
    const { result } = await list("listCampaigns", client);
    expect(result.value).toMatchObject({ rowCount: 500, truncated: false });
    expect(paths()).toHaveLength(5);
  });

  it("refuses a row of another account", async () => {
    const { client } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: {
          data: [campaign("301"), campaign("302", { account_id: FOREIGN })],
        },
        trace: "trace-foreign-row",
      },
    });
    await expect(
      failureOf(list("listCampaigns", client))
    ).resolves.toMatchObject({
      code: "target_unverified",
      hideProviderRequestId: true,
      providerRequestId: "trace-foreign-row",
      refusal: { reason: "listed_object_out_of_scope" },
    });
  });

  it("refuses a row Meta reports in another shape", async () => {
    const { client } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: { data: [{ id: "301", account_id: ACCOUNT }] },
        trace: "trace-shape",
      },
    });
    await expect(
      failureOf(list("listCampaigns", client))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-shape",
      refusal: { reason: "unexpected_response" },
    });
  });

  it("keeps Meta's 4xx refusal and its own trace", async () => {
    const { client } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: {
          error: {
            code: 100,
            fbtrace_id: "trace-list-refused",
            message: "Unsupported get request",
            type: "GraphMethodException",
          },
        },
        status: 400,
      },
    });
    await expect(
      failureOf(list("listCampaigns", client))
    ).resolves.toMatchObject({
      code: "provider_refused",
      providerRequestId: "trace-list-refused",
    });
  });

  it("sends the fixed query and only Meta's cursor on every later page", async () => {
    const { client, urls } = graph({
      [`act_${ACCOUNT}/campaigns`]: pagedCampaigns(3),
    });
    await list("listCampaigns", client);
    const sent = urls();
    expect(sent).toHaveLength(3);
    const [first] = sent;
    for (const [index, url] of sent.entries()) {
      expect(url.origin).toBe("https://graph.facebook.com");
      expect(url.pathname).toBe(`/v27.0/act_${ACCOUNT}/campaigns`);
      for (const key of ["fields", "limit", "effective_status"]) {
        expect(url.searchParams.get(key)).toBe(first?.searchParams.get(key));
      }
      expect(url.searchParams.get("after")).toBe(index ? `c${index}` : null);
    }
  });

  it("refuses a cursor Meta repeats, with that page's trace, instead of looping", async () => {
    let page = 0;
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: () => {
        page += 1;
        return {
          body: {
            data: [],
            paging: { cursors: { after: "same" }, next: HOSTILE_NEXT },
          },
          trace: `trace-empty-${page}`,
        };
      },
    });
    await expect(
      failureOf(list("listCampaigns", client))
    ).resolves.toMatchObject({
      code: "target_unverified",
      providerRequestId: "trace-empty-2",
      refusal: { reason: "unexpected_response" },
    });
    expect(paths()).toHaveLength(2);
  });

  it("stops advancing empty pages at the page bound and reports truncated", async () => {
    let page = 0;
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: () => {
        page += 1;
        return {
          body: {
            data: [],
            paging: { cursors: { after: `c${page}` }, next: HOSTILE_NEXT },
          },
        };
      },
    });
    const { result } = await list("listCampaigns", client);
    expect(result.value).toStrictEqual({
      limit: 500,
      rowCount: 0,
      rows: [],
      truncated: true,
    });
    // ceil(500 / 100) + 1 page requests at most, whatever the rows.
    expect(paths()).toHaveLength(6);
  });

  it.each([
    ["no cursor", { next: HOSTILE_NEXT }],
    [
      "a cursor Loop will not send",
      { cursors: { after: "c1&limit=5000" }, next: HOSTILE_NEXT },
    ],
    ["a next that is not a string", { cursors: { after: "c1" }, next: 7 }],
    ["paging that is not an object", "c1"],
    ["paging that is an array", []],
    ["an empty next", { cursors: { after: "c1" }, next: "" }],
    ["a next that is not a URL", { cursors: { after: "c1" }, next: "invalid" }],
  ])(
    "treats a continuation with %s as contract drift with its page's trace",
    async (_label, paging) => {
      const { client, paths } = graph({
        [`act_${ACCOUNT}/campaigns`]: {
          body: { data: [campaign("301")], paging },
          trace: "trace-bad-paging",
        },
      });
      await expect(
        failureOf(list("listCampaigns", client))
      ).resolves.toMatchObject({
        code: "target_unverified",
        providerRequestId: "trace-bad-paging",
        refusal: { reason: "unexpected_response" },
      });
      expect(paths()).toHaveLength(1);
    }
  );

  it.each([
    ["an empty next", ""],
    ["a next that is not a URL", "invalid"],
  ])(
    "refuses %s beside a valid cursor on page two, with page two's trace",
    async (_label, next) => {
      const { client, paths } = graph({
        [`act_${ACCOUNT}/campaigns`]: (url: URL) => {
          const after = url.searchParams.get("after");
          if (after === "c2") {
            return {
              body: { data: [campaign("303")] },
              trace: "trace-page-three",
            };
          }
          const page = after === "c1" ? "two" : "one";
          return {
            body: {
              data: [campaign(page === "one" ? "301" : "302")],
              paging: {
                cursors: { after: page === "one" ? "c1" : "c2" },
                next: page === "one" ? HOSTILE_NEXT : next,
              },
            },
            trace: `trace-page-${page}`,
          };
        },
      });
      await expect(
        failureOf(list("listCampaigns", client))
      ).resolves.toMatchObject({
        code: "target_unverified",
        providerRequestId: "trace-page-two",
        refusal: { reason: "unexpected_response" },
      });
      expect(paths()).toHaveLength(2);
    }
  );

  /** Five full pages; page five carries `lastPaging`, reaching exactly 500 rows. */
  const fivePagesEndingWith = (lastPaging: unknown) => (url: URL) => {
    const page = Number(url.searchParams.get("after")?.replace("c", "") ?? "0");
    const data = Array.from({ length: 100 }, (_, index) =>
      campaign(String(1000 + page * 100 + index))
    );
    return {
      body: {
        data,
        paging:
          page === 4
            ? lastPaging
            : { cursors: { after: `c${page + 1}` }, next: HOSTILE_NEXT },
      },
      trace: `trace-page-${page}`,
    };
  };

  it.each([
    ["a repeated cursor", { cursors: { after: "c3" }, next: HOSTILE_NEXT }],
    ["no cursor", { next: HOSTILE_NEXT }],
    [
      "a cursor Loop will not send",
      { cursors: { after: "c5&limit=5000" }, next: HOSTILE_NEXT },
    ],
    ["paging that is an array", []],
  ])(
    "refuses %s on the page that reaches exactly 500 rows",
    async (_label, lastPaging) => {
      const { client, paths } = graph({
        [`act_${ACCOUNT}/campaigns`]: fivePagesEndingWith(lastPaging),
      });
      await expect(
        failureOf(list("listCampaigns", client))
      ).resolves.toMatchObject({
        code: "target_unverified",
        providerRequestId: "trace-page-4",
        refusal: { reason: "unexpected_response" },
      });
      expect(paths()).toHaveLength(5);
    }
  );

  /** Page one is valid; page two answers with `second`. */
  const twoPages = (second: unknown) => (url: URL) =>
    url.searchParams.get("after") === "c1"
      ? { body: second, trace: "trace-page-two" }
      : {
          body: {
            data: [campaign("301")],
            paging: { cursors: { after: "c1" }, next: HOSTILE_NEXT },
          },
          trace: "trace-page-one",
        };

  it.each([
    [
      "a row in another shape",
      { data: [campaign("302", { status: "" })] },
      "unexpected_response",
    ],
    [
      "a row of another account",
      { data: [campaign("302", { account_id: FOREIGN })] },
      "listed_object_out_of_scope",
    ],
    ["a null page", null, "unexpected_response"],
  ])(
    "refuses %s on page two with page two's trace",
    async (_label, second, reason) => {
      const { client } = graph({
        [`act_${ACCOUNT}/campaigns`]: twoPages(second),
      });
      await expect(
        failureOf(list("listCampaigns", client))
      ).resolves.toMatchObject({
        code: "target_unverified",
        providerRequestId: "trace-page-two",
        refusal: { reason },
      });
    }
  );

  it("checks a page before asking for the next", async () => {
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: {
          data: [campaign("301", { status: "" })],
          paging: { cursors: { after: "c1" }, next: HOSTILE_NEXT },
        },
        trace: "trace-page-one",
      },
    });
    await expect(
      failureOf(list("listCampaigns", client))
    ).resolves.toMatchObject({ providerRequestId: "trace-page-one" });
    expect(paths()).toHaveLength(1);
  });

  it("drops a name that is the account id, as other reads do", async () => {
    const { client } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: { data: [campaign("301", { name: `act_${ACCOUNT}` })] },
      },
    });
    const { result } = await list("listCampaigns", client);
    expect(JSON.stringify(result.value)).not.toContain(ACCOUNT);
  });

  it("takes no input", () => {
    expect(
      method("listCampaigns").inputSchema.safeParse({ limit: 5 }).success
    ).toBeFalsy();
  });
});

describe("listAdSets and listAds (#3158)", () => {
  it("lists a campaign's ad sets after confirming the campaign is the account's", async () => {
    const { client, paths, urls } = graph({
      "301": campaignRead("301"),
      "301/adsets": {
        body: {
          data: [
            {
              account_id: ACCOUNT,
              campaign_id: "301",
              daily_budget: "2000",
              effective_status: "CAMPAIGN_PAUSED",
              id: "311",
              name: "Ad set 311",
              status: "ACTIVE",
            },
          ],
        },
        trace: "trace-adsets",
      },
    });
    const { prepared, result } = await list("listAdSets", client, {
      campaignId: "301",
    });
    expect(prepared).toMatchObject({ objectId: "301" });
    expect(result).toMatchObject({
      providerRequestId: "trace-adsets",
      value: {
        rowCount: 1,
        rows: [
          {
            daily_budget: "2000",
            effective_status: "CAMPAIGN_PAUSED",
            id: "311",
            name: "Ad set 311",
            status: "ACTIVE",
          },
        ],
        truncated: false,
      },
    });
    expect(paths()).toStrictEqual(["301", "301/adsets"]);
    expect(urls()[1]?.searchParams.get("fields")).toBe(
      "id,account_id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget"
    );
  });

  it("lists an ad set's ads without budgets", async () => {
    const { client, paths } = graph({
      "311": adSetRead("311"),
      "311/ads": {
        body: {
          data: [
            {
              account_id: ACCOUNT,
              adset_id: "311",
              campaign_id: "301",
              effective_status: "PENDING_REVIEW",
              id: "321",
              name: "Ad 321",
              status: "ACTIVE",
            },
          ],
        },
      },
    });
    const { result } = await list("listAds", client, { adSetId: "311" });
    expect(result.value).toStrictEqual({
      limit: 500,
      rowCount: 1,
      rows: [
        {
          effective_status: "PENDING_REVIEW",
          id: "321",
          name: "Ad 321",
          status: "ACTIVE",
        },
      ],
      truncated: false,
    });
    expect(paths()).toStrictEqual(["311", "311/ads"]);
  });

  it.each([
    [
      "listAdSets",
      { campaignId: "401" },
      "401",
      campaignRead("401", FOREIGN),
      "campaign_not_in_account",
    ],
    [
      "listAds",
      { adSetId: "411" },
      "411",
      adSetRead("411", FOREIGN),
      "ad_set_not_in_account",
    ],
  ] as const)(
    "%s refuses a parent of another account before any list is sent",
    async (name, input, parentId, answer, reason) => {
      const { client, paths } = graph({ [parentId]: answer });
      const failure = await failureOf(list(name, client, input));
      expect(failure).toMatchObject({
        code: "target_unverified",
        refusal: { reason },
      });
      // The ownership read is the only request: no list was sent.
      expect(paths()).toStrictEqual([parentId]);
      // The fixed reason names no provider value.
      expect(failure.refusal?.message).not.toContain(FOREIGN);
    }
  );

  it.each([
    ["listAdSets", { campaignId: "401" }, "401", "campaign_read_refused"],
    ["listAds", { adSetId: "411" }, "411", "ad_set_read_refused"],
  ] as const)(
    "%s refuses a parent Meta will not read, keeping its trace for the activity log only",
    async (name, input, parentId, reason) => {
      const { client, paths } = graph({
        [parentId]: {
          body: {
            error: {
              code: 100,
              fbtrace_id: "trace-parent-refused",
              message: "Object does not exist",
              type: "GraphMethodException",
            },
          },
          status: 400,
        },
      });
      const failure = await failureOf(list(name, client, input));
      expect(failure).toMatchObject({
        code: "target_unverified",
        hideProviderRequestId: true,
        providerRequestId: "trace-parent-refused",
        refusal: { reason },
      });
      expect(paths()).toStrictEqual([parentId]);
    }
  );

  it("refuses an ad set row that names another campaign", async () => {
    const { client } = graph({
      "301": campaignRead("301"),
      "301/adsets": {
        body: {
          data: [
            {
              account_id: ACCOUNT,
              campaign_id: "302",
              effective_status: "PAUSED",
              id: "311",
              name: "Another campaign's ad set",
              status: "PAUSED",
            },
          ],
        },
      },
    });
    await expect(
      failureOf(list("listAdSets", client, { campaignId: "301" }))
    ).resolves.toMatchObject({
      code: "target_unverified",
      refusal: { reason: "listed_object_out_of_scope" },
    });
  });

  it.each([
    ["listCampaigns", {}, `act_${ACCOUNT}/campaigns`, {}],
    ["listAdSets", { campaignId: "301" }, "301/adsets", { campaign_id: "301" }],
    [
      "listAds",
      { adSetId: "311" },
      "311/ads",
      { adset_id: "311", campaign_id: "301" },
    ],
  ] as const)(
    "%s refuses a row with no name, with that page's trace",
    async (name, input, path, parentFields) => {
      const { name: _name, ...nameless } = campaign("399", parentFields);
      const { client } = graph({
        "301": campaignRead("301"),
        "311": adSetRead("311"),
        [path]: { body: { data: [nameless] }, trace: "trace-nameless" },
      });
      await expect(failureOf(list(name, client, input))).resolves.toMatchObject(
        {
          code: "target_unverified",
          providerRequestId: "trace-nameless",
          refusal: { reason: "unexpected_response" },
        }
      );
    }
  );

  it("refuses an invalid id before any request", async () => {
    expect(
      method("listAdSets").inputSchema.safeParse({ campaignId: "act_1" })
        .success
    ).toBeFalsy();
    expect(
      method("listAds").inputSchema.safeParse({ adSetId: "0" }).success
    ).toBeFalsy();
  });
});

describe("a nonprofit finds its paused draft campaign by name, then its ad sets (#3158)", () => {
  it("lists campaigns, picks the paused draft by name, and lists its ad sets", async () => {
    const { client, paths } = graph({
      [`act_${ACCOUNT}/campaigns`]: {
        body: {
          data: [
            campaign("501", {
              effective_status: "ACTIVE",
              name: "Food bank: holiday drive",
              status: "ACTIVE",
            }),
            campaign("502", {
              daily_budget: "1500",
              name: "Food bank: volunteer recruitment (draft)",
            }),
          ],
        },
      },
      "502": campaignRead("502"),
      "502/adsets": {
        body: {
          data: [
            {
              account_id: ACCOUNT,
              campaign_id: "502",
              effective_status: "CAMPAIGN_PAUSED",
              id: "512",
              name: "Volunteers 18-65, county",
              status: "PAUSED",
            },
          ],
        },
      },
    });
    const listed = await list("listCampaigns", client);
    const campaigns = listed.result.value as {
      rows: { id: string; name?: string; status: string }[];
    };
    const draft = campaigns.rows.find(
      (row) =>
        row.status === "PAUSED" && row.name?.includes("volunteer recruitment")
    );
    expect(draft?.id).toBe("502");
    const children = await list("listAdSets", client, {
      campaignId: draft?.id,
    });
    const adSets = children.result.value;
    expect(adSets).toMatchObject({
      rowCount: 1,
      rows: [{ id: "512", status: "PAUSED" }],
      truncated: false,
    });
    expect(paths()).toStrictEqual([
      `act_${ACCOUNT}/campaigns`,
      "502",
      "502/adsets",
    ]);
  });
});
