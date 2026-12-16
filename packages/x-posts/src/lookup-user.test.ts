import { describe, expect, it, vi } from "vitest";

import { XApiError } from "./index.js";
import { lookupUser } from "./lookup-user.js";

describe(lookupUser, () => {
  it("looks up a user by username with typed fields and response metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          data: {
            created_at: "2013-12-14T04:35:55.000Z",
            description: "The voice of the X developer platform.",
            id: "2244994945",
            name: "X Developers",
            pinned_post_id: "1346889436626259968",
            public_metrics: {
              followers_count: 583_423,
              following_count: 2048,
              listed_count: 1672,
              like_count: 42,
              media_count: 17,
              post_count: 14_052,
            },
            username: "XDevelopers",
            verified: true,
          },
          includes: {
            posts: [
              {
                created_at: "2021-01-06T18:40:40.000Z",
                id: "1346889436626259968",
                text: "Developer update",
              },
            ],
          },
        },
        {
          headers: {
            "x-rate-limit-limit": "300",
            "x-rate-limit-remaining": "299",
            "x-rate-limit-reset": "1785531600",
          },
        }
      )
    );

    const result = await lookupUser(
      {
        options: {
          expansions: ["pinned_post_id"],
          postFields: ["created_at", "public_metrics"],
          userFields: ["public_metrics", "verified"],
        },
        username: "XDevelopers",
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/users/by/username/XDevelopers"
    );
    expect(requestedUrl.searchParams.get("expansions")).toBe("pinned_post_id");
    expect(requestedUrl.searchParams.get("post.fields")).toBe(
      "created_at,public_metrics"
    );
    expect(requestedUrl.searchParams.get("user.fields")).toBe(
      "public_metrics,verified"
    );
    expect(fetchMock.mock.calls[0]?.[1]).toStrictEqual({
      headers: { Authorization: "Bearer token" },
    });
    expect(result).toMatchObject({
      errors: [],
      includedPosts: [
        {
          created_at: "2021-01-06T18:40:40.000Z",
          createdAt: "2021-01-06T18:40:40.000Z",
          id: "1346889436626259968",
          text: "Developer update",
        },
      ],
      includedUsers: [],
      provider: "x-api",
      rateLimit: {
        limit: 300,
        remaining: 299,
        resetEpochSeconds: 1_785_531_600,
      },
      user: {
        created_at: "2013-12-14T04:35:55.000Z",
        createdAt: "2013-12-14T04:35:55.000Z",
        description: "The voice of the X developer platform.",
        id: "2244994945",
        name: "X Developers",
        pinned_post_id: "1346889436626259968",
        pinnedPostId: "1346889436626259968",
        publicMetrics: {
          followersCount: 583_423,
          followingCount: 2048,
          likeCount: 42,
          listedCount: 1672,
          mediaCount: 17,
          postCount: 14_052,
        },
        username: "XDevelopers",
        verified: true,
      },
    });
    expect(result.user.pinnedPostId).toBe(result.includedPosts[0]?.id);
  });

  it("preserves typed partial errors alongside a successful user lookup", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: {
          id: "2244994945",
          name: "X Developers",
          username: "XDevelopers",
        },
        errors: [
          {
            detail: "The requested pinned Post is unavailable.",
            parameter: "expansions",
            resource_id: "1346889436626259968",
            resource_type: "post",
            status: 404,
            title: "Not Found Error",
            type: "https://api.x.com/2/problems/resource-not-found",
            value: "pinned_post_id",
          },
        ],
      })
    );

    const result = await lookupUser(
      { username: "XDevelopers", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    expect(result.user.username).toBe("XDevelopers");
    expect(result.errors).toStrictEqual([
      {
        detail: "The requested pinned Post is unavailable.",
        parameter: "expansions",
        resource_id: "1346889436626259968",
        resourceId: "1346889436626259968",
        resource_type: "post",
        resourceType: "post",
        status: 404,
        title: "Not Found Error",
        type: "https://api.x.com/2/problems/resource-not-found",
        value: "pinned_post_id",
      },
    ]);
  });

  it("uses the documented user-by-ID route and requests public metrics by default", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: {
          id: "2244994945",
          name: "X Developers",
          public_metrics: {
            followers_count: 1,
            following_count: 2,
            listed_count: 3,
            like_count: 5,
            media_count: 6,
            post_count: 4,
          },
          username: "XDevelopers",
        },
      })
    );

    await lookupUser(
      { id: "2244994945", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/users/2244994945"
    );
    expect(requestedUrl.searchParams.get("user.fields")).toBe("public_metrics");
  });

  it("throws a typed error carrying the status, payload, and rate limit", async () => {
    const payload = {
      detail: "Could not find user with username: [missing].",
      title: "Not Found Error",
      type: "https://api.x.com/2/problems/resource-not-found",
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(payload, {
        headers: {
          "x-rate-limit-limit": "300",
          "x-rate-limit-remaining": "298",
          "x-rate-limit-reset": "1785531600",
        },
        status: 404,
      })
    );

    const thrown: unknown = await lookupUser(
      { username: "missing", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    ).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(XApiError);
    if (!(thrown instanceof XApiError)) {
      throw thrown;
    }
    expect(thrown.message).toBe(payload.detail);
    expect(thrown.payload).toStrictEqual(payload);
    expect(thrown.status).toBe(404);
    expect(thrown.rateLimit.remaining).toBe(298);
  });

  it("preserves typed rate-limit metadata when an error response is not JSON", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>service unavailable</html>", {
        headers: {
          "content-type": "text/html",
          "x-rate-limit-limit": "300",
          "x-rate-limit-remaining": "0",
          "x-rate-limit-reset": "1785531600",
        },
        status: 503,
      })
    );

    await expect(
      lookupUser(
        { username: "XDevelopers", xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({
      message: "X API user lookup returned invalid JSON.",
      name: "XApiError",
      payload: undefined,
      rateLimit: {
        limit: 300,
        remaining: 0,
        resetEpochSeconds: 1_785_531_600,
      },
      status: 503,
    });
  });

  it("rejects malformed success payloads instead of casting them", async () => {
    const payload = {
      data: {
        id: 2_244_994_945,
        name: "X Developers",
        username: "XDevelopers",
      },
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(payload));

    await expect(
      lookupUser(
        { username: "XDevelopers", xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({
      message: "X API user lookup returned an invalid response payload.",
      payload,
      status: 200,
    });
  });

  it("rejects unsupported providers before constructing one", async () => {
    const createProvider =
      vi.fn<
        NonNullable<
          NonNullable<Parameters<typeof lookupUser>[1]>["createProvider"]
        >
      >();

    await expect(
      lookupUser(
        { provider: "xai-grok", username: "XDevelopers" },
        { createProvider }
      )
    ).rejects.toThrow(
      'Provider "xai-grok" does not support the lookup-users operation.'
    );
    expect(createProvider).not.toHaveBeenCalled();
  });
});
