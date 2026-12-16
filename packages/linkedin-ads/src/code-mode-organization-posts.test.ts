import { describe, expect, it, vi } from "vitest";

import {
  classifyLinkedInCodeModeError,
  linkedInCodeModeInventory,
} from "./code-mode.js";
import { createLinkedInAdsClient } from "./index.js";

const adAccountId = "80001";
const organizationUrn = "urn:li:organization:70001";
const context = { organizationUrn };
const ownAccount = {
  currency: "USD",
  id: Number(adAccountId),
  reference: organizationUrn,
  status: "ACTIVE",
};
const post = {
  author: organizationUrn,
  commentary: "Join urn:li:organization:70001 (page 70001, account 80001).",
  createdAt: 1_765_000_000_000,
  distribution: { feedDistribution: "MAIN_FEED" },
  id: "urn:li:share:90001",
  lastModifiedAt: 1_765_000_100_000,
  lifecycleState: "PUBLISHED",
  publishedAt: 1_765_000_050_000,
  visibility: "PUBLIC",
};
const projected = {
  commentary:
    "Join [redacted-linkedin-identifier] (page [redacted-linkedin-identifier], account [redacted-linkedin-identifier]).",
  createdAt: 1_765_000_000_000,
  id: "urn:li:share:90001",
  lastModifiedAt: 1_765_000_100_000,
  lifecycleState: "PUBLISHED",
  publishedAt: 1_765_000_050_000,
  visibility: "PUBLIC",
};

function fixture() {
  const transport = vi.fn<typeof fetch>();
  const client = createLinkedInAdsClient({
    accessToken: "synthetic-access",
    adAccountId,
    fetch: transport,
  });
  return { client, transport };
}

function method() {
  const entry = linkedInCodeModeInventory.listOrganizationPosts;
  if (typeof entry === "string" || entry.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return entry;
}

function postsPage(elements: unknown[], paging: Record<string, unknown> = {}) {
  return Response.json({ elements, paging });
}

async function refusal(promise: Promise<unknown>) {
  return await promise.then(
    () => {
      throw new Error("Expected a refusal");
    },
    (error: unknown) => classifyLinkedInCodeModeError(error)
  );
}

const signal = () => new AbortController().signal;
const range = (from: number, length: number) =>
  Array.from({ length }, (_, index) => from + index);
const postAt = (position: number) => `urn:li:share:${10_000 + position}`;

/**
 * A synthetic LinkedIn whose posts endpoint answers each offset with the
 * window positions it holds and its next cursor.
 */
function pagedLinkedIn(
  pageOf: (
    offset: number,
    count: number
  ) => { next?: number; positions: number[] }
) {
  const requests: URL[] = [];
  const transport = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname === `/rest/adAccounts/${adAccountId}`) {
      return Response.json(ownAccount);
    }
    if (url.pathname.endsWith("/adCampaigns/401")) {
      return Response.json({
        account: `urn:li:sponsoredAccount:${adAccountId}`,
        id: 401,
        name: "Synthetic campaign",
        status: "ACTIVE",
      });
    }
    const page = pageOf(
      Number(url.searchParams.get("start")),
      Number(url.searchParams.get("count"))
    );
    return postsPage(
      page.positions.map((position) => ({ ...post, id: postAt(position) })),
      page.next === undefined ? {} : nextLink(page.next)
    );
  });
  const client = createLinkedInAdsClient({
    accessToken: "synthetic-access",
    adAccountId,
    fetch: transport,
  });
  return { client, requests };
}

function postRequests(requests: URL[]) {
  return requests
    .filter((url) => url.pathname === "/rest/posts")
    .map((url) => [
      Number(url.searchParams.get("start")),
      Number(url.searchParams.get("count")),
    ]);
}

async function sponsor(
  client: ReturnType<typeof createLinkedInAdsClient>,
  postUrn: string
) {
  const { createCreative } = linkedInCodeModeInventory;
  if (
    typeof createCreative === "string" ||
    createCreative.rwClass !== "write"
  ) {
    throw new TypeError("Expected a write");
  }
  return await createCreative.prepare(
    { accountId: adAccountId, client, organizationUrn },
    { campaignId: "401", postUrn }
  );
}
async function list(client: ReturnType<typeof createLinkedInAdsClient>) {
  const { value } = await method()
    .prepare({})
    .run(client, adAccountId, signal(), context);
  return {
    value: value as {
      rowCount: number;
      rows: { id: string }[];
      truncated: boolean;
    },
  };
}

const nextLink = (start: number) => ({
  links: [{ href: `/rest/posts?start=${start}`, rel: "next" }],
});

describe("LinkedIn Code Mode listOrganizationPosts", () => {
  it("checks the Page owns the account, then projects and redacts each post", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(ownAccount))
      .mockResolvedValueOnce(postsPage([post]));
    const result = await method()
      .prepare({})
      .run(client, adAccountId, signal(), context);
    expect(result).toStrictEqual({
      value: { rowCount: 1, rows: [projected], truncated: false },
    });
    const url = new URL(String(transport.mock.calls[1]?.[0]));
    expect(url.pathname).toBe("/rest/posts");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      author: organizationUrn,
      count: "100",
      q: "author",
      start: "0",
    });
  });

  it("refuses without a Company Page before any LinkedIn call", async () => {
    const { client, transport } = fixture();
    const { run } = method().prepare({});
    await expect(
      refusal(run(client, adAccountId, signal(), {}))
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("no Company Page"),
    });
    await expect(
      refusal(run(client, adAccountId, signal()))
    ).resolves.toMatchObject({ code: "invalid_input" });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    ["another Page", { ...ownAccount, reference: "urn:li:organization:70002" }],
    ["no Page", { ...ownAccount, reference: undefined }],
    ["another account", { ...ownAccount, id: 80_002 }],
  ])(
    "refuses an ad account that belongs to %s without listing posts",
    async (_label, account) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(Response.json(account));
      await expect(
        refusal(
          method().prepare({}).run(client, adAccountId, signal(), context)
        )
      ).resolves.toStrictEqual({ code: "target_unverified" });
      expect(transport).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ["another author", { ...post, author: "urn:li:organization:70002" }],
    ["no author", { ...post, author: undefined }],
  ])("refuses a page holding a post by %s", async (_label, foreign) => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(ownAccount))
      .mockResolvedValueOnce(postsPage([post, foreign]));
    await expect(
      refusal(method().prepare({}).run(client, adAccountId, signal(), context))
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("names the schema field of a malformed post", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(ownAccount))
      .mockResolvedValueOnce(
        postsPage([{ ...post, id: "urn:li:sponsoredAccount:80001" }])
      );
    await expect(
      refusal(method().prepare({}).run(client, adAccountId, signal(), context))
    ).resolves.toStrictEqual({ code: "invalid_output", field: "id" });
  });

  it.each([
    { count: 10 },
    { start: 0 },
    { nextStart: 10 },
    { author: organizationUrn },
  ])("takes no paging or other input: refuses %j", (input) => {
    expect(method().inputSchema.safeParse(input).success).toBeFalsy();
  });

  it("walks LinkedIn's cursor to the 500-post cap in one call and flags the older posts", async () => {
    const { client, requests } = pagedLinkedIn((offset, count) => ({
      next: offset + count,
      positions: range(offset, count),
    }));
    const { value } = await list(client);
    expect(value.rowCount).toBe(500);
    expect(value.rows.at(-1)?.id).toBe(postAt(499));
    expect(value.truncated).toBeTruthy();
    expect(value).not.toHaveProperty("nextStart");
    expect(postRequests(requests)).toStrictEqual(
      range(0, 5).map((page) => [page * 100, 100])
    );
  });

  it("reports no truncation when LinkedIn's posts end inside the window", async () => {
    const { client } = pagedLinkedIn((offset) =>
      offset === 0
        ? { next: 100, positions: range(0, 100) }
        : { positions: range(100, 30) }
    );
    const { value } = await list(client);
    expect(value).toMatchObject({ rowCount: 130, truncated: false });
  });

  /** Fixtures where LinkedIn's offsets drift from the posts it returns. */
  const DRIFT = {
    // Full pages to offset 400, then 99 posts whose cursor jumps to 500: the
    // 500th post (position 499) sits at LinkedIn offset 500.
    "a short page across the cutoff": {
      firstExcluded: 500,
      pageOf: (offset: number, count: number) => {
        if (offset < 400) {
          return { next: offset + count, positions: range(offset, count) };
        }
        if (offset === 400) {
          return { next: 500, positions: range(400, 99) };
        }
        return { next: offset + count, positions: range(offset - 1, count) };
      },
      rowCount: 500,
      truncated: true,
    },
    // The reviewer's probe: a short page, then an empty page whose cursor
    // still points forward, then more posts LinkedIn never reaches.
    "a short page, then an empty page with a forward cursor": {
      firstExcluded: 24,
      pageOf: (offset: number, count: number) => {
        if (offset === 0) {
          return { next: 25, positions: range(0, 24) };
        }
        if (offset === 25) {
          return { next: 26, positions: [] };
        }
        return { next: offset + count, positions: range(offset - 2, count) };
      },
      rowCount: 24,
      truncated: true,
    },
    // Short pages of 99, then a page that returns 100 posts for 5 requested.
    "a page with more posts than requested": {
      firstExcluded: 500,
      pageOf: (offset: number) =>
        offset >= 495
          ? { next: offset + 100, positions: range(offset, 100) }
          : { next: offset + 99, positions: range(offset, 99) },
      rowCount: 500,
      truncated: true,
    },
  } as const;

  it.each(Object.entries(DRIFT))(
    "lists exactly the posts createCreative accepts after %s",
    async (_label, { firstExcluded, pageOf, rowCount, truncated }) => {
      const { client } = pagedLinkedIn(pageOf);
      const { value } = await list(client);
      expect(value).toMatchObject({ rowCount, truncated });
      const listed = value.rows.map((row) => row.id);
      expect(listed).toStrictEqual(range(0, rowCount).map(postAt));
      // Every listed post is accepted, including the last one at the cap.
      const accepted = await Promise.all(
        listed.map(async (postUrn) =>
          (await sponsor(client, postUrn)) ? postUrn : undefined
        )
      );
      expect(accepted).toStrictEqual(listed);
      // The first post past the window is refused.
      await expect(
        refusal(sponsor(client, postAt(firstExcluded)))
      ).resolves.toMatchObject({
        code: "invalid_input",
        inputMessage: expect.stringContaining("500 most recent posts"),
      });
    }
  );

  it("trims a page that returns more posts than requested", async () => {
    const { client, requests } = pagedLinkedIn(
      DRIFT["a page with more posts than requested"].pageOf
    );
    const { value } = await list(client);
    expect(value.rowCount).toBe(500);
    expect(value.rows.at(-1)?.id).toBe(postAt(499));
    expect(postRequests(requests).at(-1)).toStrictEqual([495, 5]);
  });

  it("lists a post once when a page larger than requested overlaps the next", async () => {
    // The first page returns 150 posts for 100 requested; the next page
    // starts at offset 100 and repeats 100 to 149.
    const { client, requests } = pagedLinkedIn((offset) =>
      offset === 0
        ? { next: 100, positions: range(0, 150) }
        : { positions: range(100, 100) }
    );
    const { value } = await list(client);
    expect(value.rows.map((row) => row.id)).toStrictEqual(
      range(0, 200).map(postAt)
    );
    expect(value).toMatchObject({ rowCount: 200, truncated: false });
    expect(postRequests(requests)).toStrictEqual([
      [0, 100],
      [100, 100],
    ]);
  });

  // The #3119 review's replay: the second page repeats only posts the first
  // page already returned, and its cursor leads on to more posts.
  const repeatThenMore = (offset: number) => {
    if (offset === 0) {
      return { next: 100, positions: range(0, 150) };
    }
    if (offset === 100) {
      return { next: 150, positions: range(100, 50) };
    }
    return { positions: range(150, 50) };
  };

  it("walks past a page of repeats while its cursor moves forward", async () => {
    const { client, requests } = pagedLinkedIn(repeatThenMore);
    const { value } = await list(client);
    expect(value.rows.map((row) => row.id)).toStrictEqual(
      range(0, 200).map(postAt)
    );
    expect(value).toMatchObject({ rowCount: 200, truncated: false });
    expect(postRequests(requests)).toStrictEqual([
      [0, 100],
      [100, 100],
      [150, 100],
    ]);
  });

  it("lets createCreative sponsor a post past a page of repeats", async () => {
    const { client } = pagedLinkedIn(repeatThenMore);
    await expect(sponsor(client, postAt(150))).resolves.toBeTruthy();
    await expect(sponsor(client, postAt(199))).resolves.toBeTruthy();
    await expect(refusal(sponsor(client, postAt(200)))).resolves.toMatchObject({
      code: "invalid_input",
    });
  });

  it("ends the walk when LinkedIn repeats the same posts forever", async () => {
    // Every page repeats the first ten posts and points one page further.
    const { client, requests } = pagedLinkedIn((offset, count) => ({
      next: offset + count,
      positions: range(0, 10),
    }));
    const { value } = await list(client);
    expect(value.rows.map((row) => row.id)).toStrictEqual(
      range(0, 10).map(postAt)
    );
    // The cursor still points forward, so the walk reports more posts.
    expect(value).toMatchObject({ rowCount: 10, truncated: true });
    // The first page, then three pages with no new post.
    expect(postRequests(requests)).toHaveLength(4);
    await expect(refusal(sponsor(client, postAt(10)))).resolves.toMatchObject({
      code: "invalid_input",
    });
  });

  it("refuses an overlapping page that repeats a post's URN under another author", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(ownAccount))
      .mockResolvedValueOnce(postsPage([post], nextLink(1)))
      .mockResolvedValueOnce(
        postsPage([{ ...post, author: "urn:li:organization:70002" }])
      );
    await expect(
      refusal(method().prepare({}).run(client, adAccountId, signal(), context))
    ).resolves.toStrictEqual({ code: "target_unverified" });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it("counts each post once toward the 500-post cap when every page overlaps", async () => {
    // Each page returns 50 posts past the count it was asked for, and the
    // cursor advances only by that count.
    const { client, requests } = pagedLinkedIn((offset, count) => ({
      next: offset + count,
      positions: range(offset, count + 50),
    }));
    const { value } = await list(client);
    expect(value.rows.map((row) => row.id)).toStrictEqual(
      range(0, 500).map(postAt)
    );
    expect(value).toMatchObject({ rowCount: 500, truncated: true });
    expect(postRequests(requests)).toStrictEqual([
      [0, 100],
      [100, 100],
      [200, 100],
      [300, 100],
      [400, 50],
    ]);
    // createCreative walks the same window: the last listed post is
    // accepted, the next one refused.
    await expect(sponsor(client, postAt(499))).resolves.toBeTruthy();
    await expect(refusal(sponsor(client, postAt(500)))).resolves.toMatchObject({
      code: "invalid_input",
    });
  });

  it("is not truncated at exactly 500 posts when LinkedIn offers no further page", async () => {
    const { client } = pagedLinkedIn((offset, count) =>
      offset < 400
        ? { next: offset + count, positions: range(offset, count) }
        : { positions: range(offset, count) }
    );
    const { value } = await list(client);
    expect(value).toMatchObject({ rowCount: 500, truncated: false });
    expect(method().description).toContain(
      "truncated is true only on evidence of more posts"
    );
  });

  it("ends the walk when the cursor does not move forward", async () => {
    const { client, requests } = pagedLinkedIn(() => ({
      next: 0,
      positions: range(0, 3),
    }));
    const { value } = await list(client);
    expect(value).toStrictEqual({
      rowCount: 3,
      rows: range(0, 3).map((position) =>
        expect.objectContaining({ id: postAt(position) })
      ),
      truncated: false,
    });
    expect(postRequests(requests)).toHaveLength(1);
  });

  it("points createCreative at this read, not the retiring report", () => {
    const { createCreative } = linkedInCodeModeInventory;
    if (typeof createCreative === "string") {
      throw new TypeError("Expected a method");
    }
    expect(createCreative.description).toContain("listOrganizationPosts");
    expect(createCreative.description).not.toContain("linkedin_ads_report_run");
  });
});
