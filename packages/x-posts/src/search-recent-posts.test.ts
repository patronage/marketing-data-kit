import { describe, expect, it, vi } from "vitest";

import { searchRecentPosts } from "./search-recent-posts.js";

describe(searchRecentPosts, () => {
  it("searches recent posts with typed options, partial errors, and rate metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          data: [
            {
              attachments: { media_keys: ["3_1"] },
              author_id: "2244994945",
              created_at: "2026-07-31T18:00:00Z",
              id: "1951346889436626259",
              public_metrics: {
                like_count: 10,
                quote_count: 2,
                reply_count: 4,
                repost_count: 5,
                some_future_metric: { value: "opaque" },
              },
              referenced_posts: [{ id: "1951000000000000000", type: "quoted" }],
              text: "A documented recent-search result",
            },
          ],
          errors: [
            {
              detail: "One expansion was unavailable.",
              status: 404,
              title: "Not Found Error",
              type: "https://api.x.com/2/problems/resource-not-found",
            },
          ],
          includes: {
            media: [{ media_key: "3_1", type: "video" }],
            posts: [{ id: "1951000000000000000", text: "The quoted post" }],
            users: [
              {
                id: "2244994945",
                name: "X Developers",
                username: "XDevelopers",
              },
            ],
          },
          meta: {
            newest_id: "1951346889436626259",
            result_count: 1,
          },
        },
        {
          headers: {
            "x-rate-limit-limit": "450",
            "x-rate-limit-remaining": "449",
            "x-rate-limit-reset": "1785531600",
          },
        }
      )
    );

    const result = await searchRecentPosts(
      {
        endTime: "2026-07-31T19:00:00Z",
        maxResults: 100,
        nextToken: "next-page",
        options: {
          expansions: [
            "author_id",
            "attachments.media_keys",
            "referenced_posts",
          ],
          mediaFields: ["media_key", "public_metrics", "type"],
          postFields: ["attachments", "created_at", "public_metrics"],
          userFields: ["id", "name", "username"],
        },
        query: "(from:XDevelopers OR @XDevelopers) -is:retweet",
        sortOrder: "recency",
        startTime: "2026-07-31T18:00:00Z",
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/tweets/search/recent"
    );
    expect(Object.fromEntries(requestedUrl.searchParams)).toStrictEqual({
      end_time: "2026-07-31T19:00:00Z",
      expansions: "author_id,attachments.media_keys,referenced_posts",
      max_results: "100",
      "media.fields": "media_key,public_metrics,type",
      next_token: "next-page",
      query: "(from:XDevelopers OR @XDevelopers) -is:retweet",
      sort_order: "recency",
      start_time: "2026-07-31T18:00:00Z",
      "post.fields": "attachments,created_at,public_metrics",
      "user.fields": "id,name,username",
    });
    expect(fetchMock.mock.calls[0]?.[1]).toStrictEqual({
      headers: { Authorization: "Bearer token" },
      method: "GET",
    });
    expect(result.provider).toBe("x-api");
    expect(result.data[0]).toStrictEqual(
      expect.objectContaining({
        id: "1951346889436626259",
        public_metrics: {
          like_count: 10,
          quote_count: 2,
          reply_count: 4,
          repost_count: 5,
        },
        text: "A documented recent-search result",
      })
    );
    expect(result.errors).toHaveLength(1);
    expect(result.includes.posts[0]?.id).toBe("1951000000000000000");
    expect(result.rateLimit).toStrictEqual({
      limit: 450,
      remaining: 449,
      resetEpochSeconds: 1_785_531_600,
    });
  });

  it("returns a valid empty page when no posts match", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ meta: { result_count: 0 } }));

    const result = await searchRecentPosts(
      { query: "no-results-query", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    expect(result).toMatchObject({
      data: [],
      errors: [],
      meta: { result_count: 0 },
      provider: "x-api",
      rateLimit: {},
      warnings: [],
    });
  });

  it("validates inputs before calling X", async () => {
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      searchRecentPosts(
        {
          maxResults: 9,
          query: "valid query",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("maxResults must be an integer from 10 through 100.");
    await expect(
      searchRecentPosts(
        { query: "x".repeat(513), xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow(
      "query must contain at most 512 characters for self-serve access."
    );
    await expect(
      searchRecentPosts(
        {
          endTime: "2026-07-31T18:00:00Z",
          query: "valid query",
          startTime: "2026-07-31T19:00:00Z",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("startTime must be earlier than endTime.");
    await expect(
      searchRecentPosts(
        {
          options: { expansions: [] },
          query: "valid query",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("options.expansions must not be empty when provided.");
    await expect(
      searchRecentPosts(
        {
          query: "valid query",
          sinceId: "1951000000000000000",
          startTime: "2026-07-31T18:00:00Z",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("Provide at most one of startTime and sinceId.");
    await expect(
      searchRecentPosts(
        {
          endTime: "2026-07-31T19:00:00Z",
          query: "valid query",
          untilId: "1951000000000000001",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("Provide at most one of endTime and untilId.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows the documented 4,096-character Enterprise query limit", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ meta: { result_count: 0 } }));

    await searchRecentPosts(
      {
        accessLevel: "enterprise",
        query: "x".repeat(4096),
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("accepts fractional-second and offset RFC 3339 search windows", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ meta: { result_count: 0 } }));

    await searchRecentPosts(
      {
        endTime: "2026-07-31T18:00:00+00:00",
        query: "from:XDevelopers",
        startTime: "2026-07-31T17:00:00.000Z",
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("throws a typed API error with the payload and rate metadata", async () => {
    const payload = {
      detail: "Usage cap exceeded.",
      title: "UsageCapExceeded",
      type: "https://api.x.com/2/problems/usage-capped",
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(payload, {
        headers: {
          "x-rate-limit-limit": "450",
          "x-rate-limit-remaining": "0",
          "x-rate-limit-reset": "1785531600",
        },
        status: 429,
      })
    );

    await expect(
      searchRecentPosts(
        { query: "from:XDevelopers", xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({
      name: "XApiError",
      message: "Usage cap exceeded.",
      payload,
      rateLimit: { limit: 450, remaining: 0 },
      status: 429,
    });
  });

  it("drops malformed rows while retaining valid rows and explicit warnings", async () => {
    const payload = {
      data: [
        { id: "1951346889436626259", text: "Valid Post" },
        {
          id: "1951346889436626260",
          public_metrics: { like_count: "not-a-number" },
          text: "Malformed metric",
        },
      ],
      errors: [{ title: "Malformed problem without its required type" }],
      meta: { result_count: 2 },
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(payload));

    const result = await searchRecentPosts(
      { query: "from:XDevelopers", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    expect(result).toMatchObject({
      data: [{ id: "1951346889436626259", text: "Valid Post" }],
      errors: [],
      meta: { result_count: 2 },
      warnings: [
        "Dropped 1 malformed X API recent-search data row.",
        "Dropped 1 malformed X API recent-search errors row.",
      ],
    });
  });

  it("drops rows with malformed snowflake arrays", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [
          {
            edit_history_post_ids: ["not-a-snowflake"],
            id: "1951346889436626259",
            text: "Malformed edit history",
          },
        ],
        meta: { result_count: 1 },
      })
    );

    const result = await searchRecentPosts(
      { query: "from:XDevelopers", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    expect(result.data).toStrictEqual([]);
    expect(result.warnings).toStrictEqual([
      "Dropped 1 malformed X API recent-search data row.",
    ]);
  });
});
