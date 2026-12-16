import { describe, expect, it, vi } from "vitest";

import { lookupPosts } from "./lookup-posts.js";

describe(lookupPosts, () => {
  it("looks up one Post with typed fields, metrics, expansions, and rate metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          data: {
            attachments: {
              media_keys: ["13_1346889436626259968"],
              poll_ids: ["1199786642791452673"],
            },
            author_id: "2244994945",
            created_at: "2021-01-06T18:40:40.000Z",
            edit_history_post_ids: ["1346889436626259968"],
            geo: { place_id: "01a9a39529b27f36" },
            id: "1346889436626259968",
            non_public_metrics: {
              engagements: 25,
              impression_count: 1000,
              url_link_clicks: 12,
              user_profile_clicks: 7,
            },
            organic_metrics: {
              impression_count: 900,
              like_count: 20,
              reply_count: 3,
              repost_count: 4,
            },
            promoted_metrics: {
              impression_count: 100,
              like_count: 2,
              reply_count: 1,
              repost_count: 1,
            },
            public_metrics: {
              bookmark_count: 5,
              impression_count: 1000,
              like_count: 22,
              quote_count: 2,
              reply_count: 4,
              repost_count: 5,
            },
            referenced_posts: [{ id: "1346889436626259967", type: "quoted" }],
            text: "An expanded Post",
          },
          includes: {
            media: [
              {
                duration_ms: 12_000,
                media_key: "13_1346889436626259968",
                non_public_metrics: {
                  playback_0_count: 100,
                  playback_100_count: 20,
                  playback_25_count: 75,
                  playback_50_count: 50,
                  playback_75_count: 30,
                },
                public_metrics: { view_count: 100 },
                type: "video",
              },
            ],
            posts: [
              {
                created_at: "2021-01-06T18:35:00.000Z",
                edit_history_post_ids: ["1346889436626259967"],
                id: "1346889436626259967",
                text: "Quoted Post",
              },
            ],
            places: [{ id: "01a9a39529b27f36", name: "Manhattan" }],
            polls: [
              {
                id: "1199786642791452673",
                options: [{ label: "Yes", position: 1, votes: 10 }],
              },
            ],
            users: [
              {
                description: "The voice of the X developer platform.",
                id: "2244994945",
                name: "X Developers",
                username: "XDevelopers",
                verified: true,
              },
            ],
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

    const result = await lookupPosts(
      {
        ids: ["1346889436626259968"],
        options: {
          expansions: [
            "author_id",
            "attachments.media_keys",
            "attachments.poll_ids",
            "geo.place_id",
            "referenced_posts",
          ],
          mediaFields: [
            "duration_ms",
            "media_key",
            "non_public_metrics",
            "public_metrics",
            "type",
          ],
          postFields: [
            "attachments",
            "created_at",
            "geo",
            "non_public_metrics",
            "organic_metrics",
            "promoted_metrics",
            "public_metrics",
          ],
          userFields: ["id", "name", "username"],
        },
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/tweets/1346889436626259968"
    );
    expect(requestedUrl.searchParams.get("post.fields")).toBe(
      "attachments,created_at,geo,non_public_metrics,organic_metrics,promoted_metrics,public_metrics"
    );
    expect(requestedUrl.searchParams.get("expansions")).toBe(
      "author_id,attachments.media_keys,attachments.poll_ids,geo.place_id,referenced_posts"
    );
    expect(requestedUrl.searchParams.get("media.fields")).toBe(
      "duration_ms,media_key,non_public_metrics,public_metrics,type"
    );
    expect(requestedUrl.searchParams.get("user.fields")).toBe(
      "id,name,username"
    );
    expect(fetchMock.mock.calls[0]?.[1]).toStrictEqual({
      headers: { Authorization: "Bearer token" },
    });
    expect(result.posts[0]?.publicMetrics).toStrictEqual({
      bookmarkCount: 5,
      impressionCount: 1000,
      likeCount: 22,
      quoteCount: 2,
      replyCount: 4,
      repostCount: 5,
    });
    expect(result.posts[0]?.nonPublicMetrics?.engagements).toBe(25);
    expect(result.posts[0]).toMatchObject({
      author_id: "2244994945",
      authorId: "2244994945",
      created_at: "2021-01-06T18:40:40.000Z",
      createdAt: "2021-01-06T18:40:40.000Z",
      editHistoryPostIds: ["1346889436626259968"],
    });
    expect(result.posts[0]?.referencedPosts).toStrictEqual([
      { id: "1346889436626259967", type: "quoted" },
    ]);
    expect(result.includedMedia[0]?.publicMetrics?.viewCount).toBe(100);
    expect(result.includedPlaces[0]?.id).toBe("01a9a39529b27f36");
    expect(result.includedPolls[0]?.id).toBe("1199786642791452673");
    expect(result.includedPosts[0]).toMatchObject({
      created_at: "2021-01-06T18:35:00.000Z",
      createdAt: "2021-01-06T18:35:00.000Z",
      id: "1346889436626259967",
      text: "Quoted Post",
    });
    expect(result.includedUsers[0]).toMatchObject({
      description: "The voice of the X developer platform.",
      id: "2244994945",
      username: "XDevelopers",
      verified: true,
    });
    expect(result.posts[0]?.authorId).toBe(result.includedUsers[0]?.id);
    expect(result.posts[0]?.referencedPosts[0]?.id).toBe(
      result.includedPosts[0]?.id
    );
    expect(result.rateLimit).toStrictEqual({
      limit: 450,
      remaining: 449,
      resetEpochSeconds: 1_785_531_600,
    });
  });

  it("uses the batch route and preserves partial errors", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [{ id: "1346889436626259968", text: "Available Post" }],
        errors: [{ detail: "A requested Post is unavailable" }],
      })
    );

    const result = await lookupPosts(
      {
        ids: ["1346889436626259968", "1346889436626259969"],
        xApiBearerToken: "token",
      },
      { fetchImpl: fetchMock }
    );

    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe(
      "https://api.x.com/2/tweets"
    );
    expect(requestedUrl.searchParams.get("ids")).toBe(
      "1346889436626259968,1346889436626259969"
    );
    expect(result.posts).toHaveLength(1);
    expect(result.errors).toStrictEqual([
      { detail: "A requested Post is unavailable" },
    ]);
  });

  it("throws a typed error with payload and rate-limit metadata", async () => {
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
      lookupPosts(
        { ids: ["1346889436626259968"], xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({
      message: "Usage cap exceeded.",
      name: "XApiError",
      payload,
      rateLimit: {
        limit: 450,
        remaining: 0,
        resetEpochSeconds: 1_785_531_600,
      },
      status: 429,
    });
  });

  it("validates IDs and typed options before touching fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      lookupPosts(
        { ids: ["not-an-id"], xApiBearerToken: "token" },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow("X Post IDs must contain 1 to 19 digits.");

    await expect(
      lookupPosts(
        {
          ids: ["1346889436626259968"],
          options: {
            postFields: ["totally_made_up_field"] as never,
          },
          xApiBearerToken: "token",
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toThrow(
      'options.postFields contains unsupported value "totally_made_up_field".'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
