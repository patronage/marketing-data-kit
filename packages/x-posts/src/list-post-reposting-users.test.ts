import { describe, expect, it, vi } from "vitest";

import { XApiError } from "./index.js";
import { listPostRepostingUsers } from "./list-post-reposting-users.js";
import type { ListPostRepostingUsersDependencies } from "./list-post-reposting-users.js";

describe(listPostRepostingUsers, () => {
  it("lists reposting users with typed options and response metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          data: [
            {
              id: "2244994945",
              name: "X Developers",
              public_metrics: {
                followers_count: 583_423,
                following_count: 2048,
                listed_count: 1672,
                like_count: 42,
                media_count: 17,
                post_count: 14_052,
              },
              username: "XDevelopers",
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
            posts: [{ id: "1951000000000000000", text: "Pinned post" }],
            users: [
              {
                id: "783214",
                name: "X",
                username: "X",
              },
            ],
          },
          meta: {
            next_token: "abc123",
            previous_token: "z9",
            result_count: 1,
          },
        },
        {
          headers: {
            "x-rate-limit-limit": "75",
            "x-rate-limit-remaining": "74",
            "x-rate-limit-reset": "1785531600",
          },
        }
      )
    );

    const result = await listPostRepostingUsers(
      {
        maxResults: 100,
        options: {
          expansions: ["pinned_post_id"],
          postFields: ["created_at", "public_metrics"],
          userFields: ["id", "name", "public_metrics", "username"],
        },
        paginationToken: "AB1234-xyz_=",
        postId: "1951346889436626259",
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/tweets/1951346889436626259/retweeted_by"
    );
    expect(Object.fromEntries(requestedUrl.searchParams)).toStrictEqual({
      expansions: "pinned_post_id",
      max_results: "100",
      pagination_token: "AB1234-xyz_=",
      "post.fields": "created_at,public_metrics",
      "user.fields": "id,name,public_metrics,username",
    });
    expect(fetchMock.mock.calls[0]?.[1]).toStrictEqual({
      headers: { Authorization: "Bearer token" },
      method: "GET",
    });
    expect(result).toMatchObject({
      data: [
        {
          id: "2244994945",
          name: "X Developers",
          publicMetrics: {
            followersCount: 583_423,
            followingCount: 2048,
            likeCount: 42,
            listedCount: 1672,
            mediaCount: 17,
            postCount: 14_052,
          },
          username: "XDevelopers",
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
        posts: [{ id: "1951000000000000000", text: "Pinned post" }],
        users: [{ id: "783214", name: "X", username: "X" }],
      },
      meta: {
        nextToken: "abc123",
        previousToken: "z9",
        resultCount: 1,
      },
      provider: "x-api",
      rateLimit: {
        limit: 75,
        remaining: 74,
        resetEpochSeconds: 1_785_531_600,
      },
      warnings: [],
    });
  });

  it("validates route inputs and typed options before fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      listPostRepostingUsers(
        { postId: "post-1", xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("postId must contain 1 to 19 digits.");
    await expect(
      listPostRepostingUsers(
        {
          maxResults: 101,
          postId: "1951346889436626259",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("maxResults must be an integer from 1 through 100.");
    await expect(
      listPostRepostingUsers(
        {
          paginationToken: " ",
          postId: "1951346889436626259",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("paginationToken must not be empty when provided.");
    await expect(
      listPostRepostingUsers(
        {
          options: { userFields: [] },
          postId: "1951346889436626259",
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("options.userFields must not be empty when provided.");
    const createProvider =
      vi.fn<
        NonNullable<ListPostRepostingUsersDependencies["createProvider"]>
      >();
    await expect(
      listPostRepostingUsers(
        { postId: "1951346889436626259", provider: "xai-grok" },
        { createProvider }
      )
    ).rejects.toThrow(
      'Provider "xai-grok" does not support the list-post-reposting-users operation.'
    );
    expect(createProvider).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws typed API errors and degrades malformed success rows", async () => {
    const errorPayload = {
      detail: "Rate limit exceeded.",
      title: "Too Many Requests",
      type: "about:blank",
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(errorPayload, {
          headers: {
            "x-rate-limit-limit": "75",
            "x-rate-limit-remaining": "0",
            "x-rate-limit-reset": "1785531600",
          },
          status: 429,
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: "2244994945", name: "X Developers", username: "XDevelopers" },
            { id: 2_244_994_945, name: "Malformed user" },
          ],
          errors: [{ title: "Malformed problem without its required type" }],
          meta: { result_count: 2 },
        })
      );

    const thrown: unknown = await listPostRepostingUsers(
      { postId: "1951346889436626259", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    ).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(XApiError);
    expect(thrown).toMatchObject({
      message: "Rate limit exceeded.",
      payload: errorPayload,
      rateLimit: { limit: 75, remaining: 0 },
      status: 429,
    });

    const result = await listPostRepostingUsers(
      { postId: "1951346889436626259", xApiBearerToken: "token" },
      { fetchImpl: fetchMock }
    );

    expect(result).toMatchObject({
      data: [
        { id: "2244994945", name: "X Developers", username: "XDevelopers" },
      ],
      errors: [],
      meta: { resultCount: 2 },
      warnings: [
        "Dropped 1 malformed X API reposting-users data row.",
        "Dropped 1 malformed X API reposting-users errors row.",
      ],
    });
  });
});
