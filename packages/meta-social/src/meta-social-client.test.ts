/* oxlint-disable vitest/require-mock-type-parameters -- Legacy workflow mocks are inferred from their fetch fixtures. */

import { describe, expect, it, vi } from "vitest";

import {
  createMetaSocialClient,
  parseBusinessUseCaseUsageHeader,
} from "./index.js";
import type { MetaSocialApiError } from "./index.js";
import { exchangeLongLivedUserToken } from "./oauth.js";

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return Response.json(body, init);
}

describe(createMetaSocialClient, () => {
  it("lists managed pages through the Graph API with caller auth", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            access_token: "page-token",
            category: "Politician",
            fan_count: 10,
            followers_count: 12,
            id: "111",
            instagram_business_account: { id: "222" },
            link: "https://www.facebook.com/example",
            name: "Example Page",
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(client.listManagedPages()).resolves.toStrictEqual([
      {
        access_token: "page-token",
        category: "Politician",
        fan_count: 10,
        followers_count: 12,
        id: "111",
        instagram_business_account: { id: "222" },
        link: "https://www.facebook.com/example",
        name: "Example Page",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.href).toContain(
      "https://graph.facebook.com/v27.0/me/accounts"
    );
    expect(requestUrl.searchParams.get("access_token")).toBe("user-token");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "id,name,category,fan_count,followers_count,link,access_token,instagram_business_account"
    );
  });

  it("follows managed Page cursors without a local 100-Page cap", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "111", name: "First Page" }],
          paging: {
            next: "https://graph.facebook.com/v27.0/me/accounts?after=after-1&access_token=stale-token&appsecret_proof=stale-proof",
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: [{ id: "222", name: "Second Page" }] })
      );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      appSecretProof: "user-proof",
      fetch: fetchMock,
    });

    await expect(client.listManagedPages()).resolves.toStrictEqual([
      { id: "111", name: "First Page" },
      { id: "222", name: "Second Page" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("after")).toBe("after-1");
    expect(nextUrl.searchParams.get("access_token")).toBe("user-token");
    expect(nextUrl.searchParams.get("appsecret_proof")).toBe("user-proof");
  });

  it("rejects managed-Page paging URLs outside the Graph origin", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [{ id: "111", name: "First Page" }],
        paging: { next: "https://attacker.example/accounts?after=after-1" },
      })
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(client.listManagedPages()).rejects.toThrow(
      "Meta Graph API returned a paging URL with an invalid origin."
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("removes provider paging proof when the caller does not own one", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "111", name: "First Page" }],
          paging: {
            next: "https://graph.facebook.com/v27.0/me/accounts?after=after-1&access_token=stale-token&appsecret_proof=stale-proof",
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await client.listManagedPages();

    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("access_token")).toBe("user-token");
    expect(nextUrl.searchParams.has("appsecret_proof")).toBeFalsy();
  });

  it("fetches page posts with page token overrides and date filters", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            created_time: "2026-03-31T18:00:00+0000",
            id: "111_222",
            message: "Post body",
            permalink_url: "https://www.facebook.com/page/posts/post-1",
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    const posts = await client.getPagePosts({
      accessToken: "page-token",
      limit: 5,
      pageId: "111",
      since: "2026-03-31",
      until: "2026-03-31",
    });

    expect(posts).toHaveLength(1);
    expect(posts[0]?.id).toBe("111_222");

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/111/posts");
    expect(requestUrl.searchParams.get("access_token")).toBe("page-token");
    expect(requestUrl.searchParams.get("limit")).toBe("5");
    expect(requestUrl.searchParams.get("since")).toBe("2026-03-31");
    expect(requestUrl.searchParams.get("until")).toBe("2026-03-31");
    expect(requestUrl.searchParams.get("fields")).toContain("attachments");
  });

  it("reads current Page post insights", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            description: "Clicks on the post",
            name: "post_clicks",
            period: "lifetime",
            title: "Post clicks",
            values: [{ value: { link_clicks: 12, other_clicks: 3 } }],
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.getPostInsights({
        metrics: ["post_clicks", "post_media_view"],
        postId: "111_222",
        since: 1_785_000_000,
        until: 1_786_000_000,
      })
    ).resolves.toStrictEqual([
      {
        description: "Clicks on the post",
        name: "post_clicks",
        period: "lifetime",
        title: "Post clicks",
        values: [{ value: { link_clicks: 12, other_clicks: 3 } }],
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/111_222/insights");
    expect(requestUrl.searchParams.get("metric")).toBe(
      "post_clicks,post_media_view"
    );
    expect(requestUrl.searchParams.get("period")).toBe("lifetime");
  });

  it("validates Page post insight requests", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.getPostInsights({ metrics: [], postId: "111_222" })
    ).rejects.toThrow("Page post insights require at least one metric.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discovers an Instagram professional account by username", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        business_discovery: {
          biography: "Candidate for city council",
          followers_count: 12_345,
          id: "competitor-1",
          media_count: 240,
          username: "public.candidate",
          website: "https://example.com",
        },
        id: "222",
      })
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramBusinessDiscovery({
        fields: ["username", "followers_count", "media_count"],
        instagramUserId: "222",
        username: "public.candidate",
      })
    ).resolves.toStrictEqual({
      biography: "Candidate for city council",
      followers_count: 12_345,
      id: "competitor-1",
      media_count: 240,
      username: "public.candidate",
      website: "https://example.com",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/222");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "business_discovery.username(public.candidate){id,username,followers_count,media_count}"
    );
  });

  it("validates Instagram business discovery inputs and responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ business_discovery: { id: 123 } }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramBusinessDiscovery({
        instagramUserId: "222",
        username: "invalid){id}",
      })
    ).rejects.toThrow("Instagram business discovery username is invalid.");
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.getInstagramBusinessDiscovery({
        instagramUserId: "222",
        username: "public.candidate",
      })
    ).rejects.toThrow(
      "Meta Graph API returned invalid Instagram business discovery id."
    );
  });

  it("searches Instagram hashtag IDs", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: "333" }] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.searchInstagramHashtag({
        instagramUserId: "222",
        query: "voteready",
      })
    ).resolves.toStrictEqual([{ id: "333" }]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/ig_hashtag_search");
    expect(requestUrl.searchParams.get("user_id")).toBe("222");
    expect(requestUrl.searchParams.get("q")).toBe("voteready");
  });

  it("validates Instagram hashtag searches", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: 123 }] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.searchInstagramHashtag({
        instagramUserId: "222",
        query: " ",
      })
    ).rejects.toThrow("Instagram hashtag search query is required.");
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.searchInstagramHashtag({
        instagramUserId: "222",
        query: "voteready",
      })
    ).rejects.toThrow("Meta Graph API returned invalid Instagram hashtag id.");
  });

  it("lists top and recent Instagram hashtag media", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({
          data: [
            {
              comments_count: 84,
              id: "444",
              media_type: "IMAGE",
              permalink: "https://www.instagram.com/p/example/",
            },
          ],
          paging: {
            cursors: { after: "after-2" },
            next: "https://graph.facebook.com/v27.0/333/top_media?after=after-2",
          },
        })
      )
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    for (const collection of ["top", "recent"] as const) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- verifies both documented hashtag media edges.
      const page = await client.listInstagramHashtagMedia({
        after: "after-1",
        collection,
        fields: ["media_type", "comments_count", "permalink"],
        hashtagId: "333",
        instagramUserId: "222",
        limit: 50,
      });
      expect(page.data[0]?.id).toBe("444");
      expect(page.paging?.cursors?.after).toBe("after-2");
    }

    expect(
      fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname)
    ).toStrictEqual(["/v27.0/333/top_media", "/v27.0/333/recent_media"]);
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("user_id")).toBe("222");
    expect(requestUrl.searchParams.get("limit")).toBe("50");
    expect(requestUrl.searchParams.get("after")).toBe("after-1");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "id,media_type,comments_count,permalink"
    );
  });

  it("validates Instagram hashtag media inputs", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.listInstagramHashtagMedia({
        collection: "top",
        hashtagId: "333",
        instagramUserId: "222",
        limit: 51,
      })
    ).rejects.toThrow(
      "Instagram hashtag media limit must be between 1 and 50."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists media that tags an Instagram professional account", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            caption: "At the community forum",
            id: "tagged-444",
            media_type: "IMAGE",
            permalink: "https://www.instagram.com/p/tagged/",
            timestamp: "2026-07-31T19:00:00+0000",
            username: "supporter",
          },
        ],
        paging: { cursors: { after: "after-2", before: "before-2" } },
      })
    );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    const page = await client.listInstagramTaggedMedia({
      after: "after-1",
      instagramUserId: "222",
    });

    expect(page.data[0]?.username).toBe("supporter");
    expect(page.paging?.cursors?.after).toBe("after-2");
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/222/tags");
    expect(requestUrl.searchParams.get("after")).toBe("after-1");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "id,caption,media_type,permalink,timestamp,username"
    );
  });

  it("distinguishes feed, published, and scheduled Page post collections", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({
          data: [
            {
              created_time: "2026-07-31T19:00:00+0000",
              id: "111_222",
              is_published: true,
              message: "Page post",
            },
          ],
          paging: {
            cursors: { after: "after-1", before: "before-1" },
            next: "https://graph.facebook.com/v27.0/111/feed?after=after-1",
          },
        })
      )
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    for (const collection of [
      "feed",
      "published_posts",
      "scheduled_posts",
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each assertion verifies a distinct documented Page edge.
      const page = await client.listPagePosts({
        after: "after-input",
        collection,
        limit: 20,
        pageId: "111",
      });

      expect(page.data[0]?.id).toBe("111_222");
      expect(page.paging?.cursors?.after).toBe("after-1");
    }

    expect(
      fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname)
    ).toStrictEqual([
      "/v27.0/111/feed",
      "/v27.0/111/published_posts",
      "/v27.0/111/scheduled_posts",
    ]);
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("after")).toBe("after-input");
    expect(requestUrl.searchParams.get("limit")).toBe("20");
  });

  it("rejects malformed Page post collection responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: 123 }] }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.listPagePosts({
        collection: "published_posts",
        pageId: "111",
      })
    ).rejects.toThrow("Meta Graph API returned invalid Page post id.");
  });

  it("rejects invalid Page post collections before route construction", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.listPagePosts({
        collection: "../../me/accounts" as never,
        pageId: "111",
      })
    ).rejects.toThrow("Page post collection is invalid.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("publishes immediate and scheduled Page feed posts", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ id: "111_222" }))
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishPagePost({
        link: "https://example.com/action",
        message: "Act now",
        pageId: "111",
      })
    ).resolves.toStrictEqual({ id: "111_222" });
    const scheduledPublishTime = Math.floor(Date.now() / 1000) + 10 * 60 + 1;
    await expect(
      client.publishPagePost({
        message: "Scheduled update",
        pageId: "111",
        scheduledPublishTime,
      })
    ).resolves.toStrictEqual({ id: "111_222" });

    const immediateUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(immediateUrl.pathname).toBe("/v27.0/111/feed");
    const immediateBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...immediateBody.entries()]).toStrictEqual([
      ["link", "https://example.com/action"],
      ["message", "Act now"],
      ["access_token", "page-token"],
    ]);

    const scheduledBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect([...scheduledBody.entries()]).toStrictEqual([
      ["message", "Scheduled update"],
      ["published", "false"],
      ["scheduled_publish_time", String(scheduledPublishTime)],
      ["access_token", "page-token"],
    ]);
  });

  it("rejects invalid Page feed publishing before requests", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(client.publishPagePost({ pageId: "111" })).rejects.toThrow(
      "Page post publish requires a message or link."
    );
    await expect(
      client.publishPagePost({
        message: "Invalid schedule",
        pageId: "111",
        published: true,
        scheduledPublishTime: Math.floor(Date.now() / 1000) + 10 * 60 + 1,
      })
    ).rejects.toThrow("A scheduled Page post cannot set published to true.");
    await expect(
      client.publishPagePost({
        message: "Too soon",
        pageId: "111",
        scheduledPublishTime: Math.floor(Date.now() / 1000) + 10 * 60 - 1,
      })
    ).rejects.toThrow(
      "Page scheduledPublishTime must be between 10 minutes and 75 days from now."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("publishes a Page photo from a URL", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ id: "photo-1", post_id: "111_222" }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishPagePhoto({
        altText: "Volunteers at a canvass launch",
        caption: "Ready to knock doors",
        pageId: "111",
        published: false,
        temporary: true,
        url: "https://cdn.example.com/canvass.jpg",
      })
    ).resolves.toStrictEqual({
      id: "photo-1",
      postId: "111_222",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/111/photos");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...body.entries()]).toStrictEqual([
      ["alt_text_custom", "Volunteers at a canvass launch"],
      ["caption", "Ready to knock doors"],
      ["published", "false"],
      ["temporary", "true"],
      ["url", "https://cdn.example.com/canvass.jpg"],
      ["access_token", "page-token"],
    ]);
  });

  it("validates Page photo publishing inputs and responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ id: 123 }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishPagePhoto({ pageId: "111", url: " " })
    ).rejects.toThrow("Page photo publish requires a URL.");
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.publishPagePhoto({
        pageId: "111",
        url: "https://cdn.example.com/canvass.jpg",
      })
    ).rejects.toThrow("Meta Graph API returned invalid Page photo publish id.");
  });

  it("does not reuse default appsecret proof for overridden tokens", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      appSecretProof: "user-token-proof",
      fetch: fetchMock,
    });

    await client.getPagePosts({
      accessToken: "page-token",
      limit: 5,
      pageId: "111",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("access_token")).toBe("page-token");
    expect(requestUrl.searchParams.has("appsecret_proof")).toBeFalsy();
  });

  it("uses per-request appsecret proof for overridden tokens", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      appSecretProof: "user-token-proof",
      fetch: fetchMock,
    });

    await client.getPagePosts({
      accessToken: "page-token",
      appSecretProof: "page-token-proof",
      limit: 5,
      pageId: "111",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("access_token")).toBe("page-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe(
      "page-token-proof"
    );
  });

  it("fetches page insights with explicit windows", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            name: "page_media_view",
            period: "day",
            values: [{ end_time: "2026-03-31T07:00:00+0000", value: 123 }],
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      appSecretProof: "proof",
      fetch: fetchMock,
    });

    await expect(
      client.getPageInsights({
        pageId: "111",
        since: "1774857600",
        until: "1774943999",
      })
    ).resolves.toStrictEqual([
      {
        name: "page_media_view",
        period: "day",
        values: [{ end_time: "2026-03-31T07:00:00+0000", value: 123 }],
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/111/insights");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("proof");
    expect(requestUrl.searchParams.get("metric")).toBe(
      "page_post_engagements,page_media_view,page_total_media_view_unique,page_follows"
    );
  });

  it("normalizes Instagram media permalinks", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            caption: "Caption",
            id: "ig-1",
            media_type: "REELS",
            permalink: "https://www.instagram.com/reel/example/?utm=x",
            timestamp: "2026-03-31T18:00:00+0000",
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramMedia({ instagramUserId: "222", limit: 3 })
    ).resolves.toStrictEqual([
      {
        caption: "Caption",
        id: "ig-1",
        media_type: "REELS",
        permalink: "https://www.instagram.com/reel/example/",
        timestamp: "2026-03-31T18:00:00+0000",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/222/media");
    expect(requestUrl.searchParams.get("limit")).toBe("3");
    expect(requestUrl.searchParams.get("fields")).toContain("thumbnail_url");
  });

  it("returns Instagram media when a caller narrows fields without permalink", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: "777" }] }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramMedia({
        fields: "id,caption",
        instagramUserId: "222",
      })
    ).resolves.toStrictEqual([{ id: "777" }]);
  });

  it("reads validated Instagram media and account insights", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              description: "Unique accounts reached",
              id: "444/insights/reach/lifetime",
              name: "reach",
              period: "lifetime",
              values: [{ value: 123 }],
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              name: "accounts_engaged",
              period: "day",
              total_value: { value: 45 },
            },
          ],
        })
      );
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramMediaInsights({
        breakdown: "action_type",
        mediaId: "444",
        metrics: ["reach", "likes"],
        period: "lifetime",
      })
    ).resolves.toStrictEqual([
      {
        description: "Unique accounts reached",
        id: "444/insights/reach/lifetime",
        name: "reach",
        period: "lifetime",
        values: [{ value: 123 }],
      },
    ]);
    await expect(
      client.getInstagramAccountInsights({
        instagramUserId: "222",
        metricType: "total_value",
        metrics: ["accounts_engaged"],
        period: "day",
        since: 1_785_000_000,
        until: 1_785_086_400,
      })
    ).resolves.toStrictEqual([
      {
        name: "accounts_engaged",
        period: "day",
        total_value: { value: 45 },
      },
    ]);

    const mediaUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(mediaUrl.pathname).toBe("/v27.0/444/insights");
    expect(mediaUrl.searchParams.get("metric")).toBe("reach,likes");
    expect(mediaUrl.searchParams.get("breakdown")).toBe("action_type");
    const accountUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(accountUrl.pathname).toBe("/v27.0/222/insights");
    expect(accountUrl.searchParams.get("metric_type")).toBe("total_value");
    expect(accountUrl.searchParams.get("since")).toBe("1785000000");
  });

  it("rejects empty Instagram insight metric lists", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.getInstagramMediaInsights({
        mediaId: "444",
        metrics: [],
      })
    ).rejects.toThrow("At least one Instagram insight metric is required.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists Facebook comments with Facebook Comment fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [
          {
            created_time: "2026-05-01T12:00:00+0000",
            from: { id: "user-1", name: "Commenter" },
            id: "555",
            is_hidden: false,
            message: "Great post",
          },
        ],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.listComments({
        accessToken: "moderation-token",
        appSecretProof: "moderation-proof",
        filter: "stream",
        objectId: "111_222",
        order: "reverse_chronological",
        pageSize: 25,
        since: "2026-05-01",
      })
    ).resolves.toStrictEqual([
      {
        created_time: "2026-05-01T12:00:00+0000",
        from: { id: "user-1", name: "Commenter" },
        id: "555",
        is_hidden: false,
        message: "Great post",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/111_222/comments");
    expect(requestUrl.searchParams.get("access_token")).toBe(
      "moderation-token"
    );
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe(
      "moderation-proof"
    );
    expect(requestUrl.searchParams.get("fields")).toBe(
      "id,message,created_time,from,is_hidden,like_count,can_hide,can_remove,permalink_url,parent,user_likes"
    );
    expect(requestUrl.searchParams.get("filter")).toBe("stream");
    expect(requestUrl.searchParams.get("limit")).toBe("25");
    expect(requestUrl.searchParams.get("order")).toBe("reverse_chronological");
    expect(requestUrl.searchParams.get("since")).toBe("2026-05-01");
  });

  it("follows comment pages beyond the requested page size", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            { id: "555", is_hidden: false, message: "One" },
            { id: "556", is_hidden: false, message: "Two" },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/111_222/comments?limit=2&after=abc&access_token=stale-token&appsecret_proof=stale-proof",
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "559", is_hidden: true, message: "Three" }],
        })
      );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      appSecretProof: "page-proof",
      fetch: fetchMock,
    });

    await expect(
      client.listComments({
        maxResults: 3,
        objectId: "111_222",
        pageSize: 2,
      })
    ).resolves.toStrictEqual([
      { id: "555", is_hidden: false, message: "One" },
      { id: "556", is_hidden: false, message: "Two" },
      { id: "559", is_hidden: true, message: "Three" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(firstUrl.searchParams.get("limit")).toBe("2");
    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("after")).toBe("abc");
    expect(nextUrl.searchParams.get("access_token")).toBe("page-token");
    expect(nextUrl.searchParams.get("appsecret_proof")).toBe("page-proof");
  });

  it("removes provider comment-page proof when the caller does not own one", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "555", message: "One" }],
          paging: {
            next: "https://graph.facebook.com/v27.0/111_222/comments?after=abc&access_token=stale-token&appsecret_proof=stale-proof",
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await client.listComments({ objectId: "111_222" });

    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("access_token")).toBe("page-token");
    expect(nextUrl.searchParams.has("appsecret_proof")).toBeFalsy();
  });

  it("caps comment results separately from page size", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            { id: "555", message: "One" },
            { id: "556", message: "Two" },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/111_222/comments?limit=2&after=abc",
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "559", message: "Three" }],
        })
      );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.listComments({
        maxResults: 2,
        objectId: "111_222",
        pageSize: 2,
      })
    ).resolves.toStrictEqual([
      { id: "555", message: "One" },
      { id: "556", message: "Two" },
    ]);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects paging URLs outside the configured Graph origin before adding auth", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [{ id: "555", message: "First comment" }],
        paging: { next: "https://attacker.example/comments?after=after-1" },
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(client.listComments({ objectId: "111_222" })).rejects.toThrow(
      "Meta Graph API returned a paging URL with an invalid origin."
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("lists comments with custom fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [{ id: "555", message: "Great post" }],
      })
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await client.listComments({
      fields: "id,message",
      objectId: "444",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/444/comments");
    expect(requestUrl.searchParams.get("fields")).toBe("id,message");
    expect(requestUrl.searchParams.get("limit")).toBe("100");
  });

  it("hides and unhides comments", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.hideComment({
        accessToken: "moderation-token",
        appSecretProof: "moderation-proof",
        commentId: "555",
      })
    ).resolves.toStrictEqual({ success: true });
    await expect(
      client.moderateComment({
        commentId: "555",
        hidden: false,
      })
    ).resolves.toStrictEqual({ success: true });

    const hideUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(hideUrl.pathname).toBe("/v27.0/555");
    expect(hideUrl.searchParams.has("access_token")).toBeFalsy();
    expect(hideUrl.searchParams.has("appsecret_proof")).toBeFalsy();
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    const hideBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...hideBody.entries()]).toStrictEqual([
      ["is_hidden", "true"],
      ["access_token", "moderation-token"],
      ["appsecret_proof", "moderation-proof"],
    ]);

    const unhideBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect([...unhideBody.entries()]).toStrictEqual([
      ["is_hidden", "false"],
      ["access_token", "page-token"],
    ]);
  });

  it("routes Facebook and Instagram comment replies and deletes comments", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: "reply-1" }))
      .mockResolvedValueOnce(jsonResponse({ id: "reply-2" }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));
    const client = createMetaSocialClient({
      accessToken: "moderation-token",
      appSecretProof: "moderation-proof",
      fetch: fetchMock,
    });

    await expect(
      client.replyToComment({
        commentId: "557",
        message: "Facebook reply",
        platform: "facebook",
      })
    ).resolves.toStrictEqual({ id: "reply-1" });
    await expect(
      client.replyToComment({
        commentId: "558",
        message: "Instagram reply",
        platform: "instagram",
      })
    ).resolves.toStrictEqual({ id: "reply-2" });
    await expect(
      client.deleteComment({ commentId: "558" })
    ).resolves.toStrictEqual({ success: true });

    expect(
      fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname)
    ).toStrictEqual([
      "/v27.0/557/comments",
      "/v27.0/558/replies",
      "/v27.0/558",
    ]);
    const facebookBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    const instagramBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(facebookBody.get("message")).toBe("Facebook reply");
    expect(facebookBody.get("access_token")).toBe("moderation-token");
    expect(instagramBody.get("message")).toBe("Instagram reply");
    expect(instagramBody.get("access_token")).toBe("moderation-token");
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("DELETE");
    const deleteUrl = new URL(String(fetchMock.mock.calls[2]?.[0]));
    expect(deleteUrl.searchParams.get("access_token")).toBe("moderation-token");
    expect(deleteUrl.searchParams.get("appsecret_proof")).toBe(
      "moderation-proof"
    );
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBeUndefined();
  });

  it("rejects malformed comment moderation responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ success: "true" }));
    const client = createMetaSocialClient({
      accessToken: "moderation-token",
      fetch: fetchMock,
    });

    await expect(
      client.moderateComment({ commentId: "555", hidden: true })
    ).rejects.toThrow(
      "Meta Graph API returned an invalid comment moderation response."
    );
  });

  it("rejects blank comment replies before requests", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "moderation-token",
      fetch: fetchMock,
    });

    await expect(
      client.replyToComment({
        commentId: "555",
        message: " ",
        platform: "facebook",
      })
    ).rejects.toThrow("Comment reply message is required.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unsafe Graph IDs before any mutation request", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "moderation-token",
      fetch: fetchMock,
    });

    for (const commentId of ["../../me/feed", "", " "]) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- every unsafe ID must be rejected before a mutation can escape the pinned API version.
      await expect(client.deleteComment({ commentId })).rejects.toThrow(
        "Comment ID must be a Graph object ID."
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("publishes Instagram images through media creation and publish", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: "creation-1" }))
      .mockResolvedValueOnce(jsonResponse({ id: "444" }));
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({
        accessToken: "ig-token",
        appSecretProof: "ig-proof",
        caption: "Launch caption",
        imageUrl: "https://example.com/image.jpg",
        instagramUserId: "222",
      })
    ).resolves.toStrictEqual({
      creationId: "creation-1",
      id: "444",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const creationUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(creationUrl.pathname).toBe("/v27.0/222/media");
    expect(creationUrl.searchParams.has("access_token")).toBeFalsy();
    expect(creationUrl.searchParams.has("appsecret_proof")).toBeFalsy();
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toStrictEqual({
      "content-type": "application/x-www-form-urlencoded",
    });
    const creationBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(creationBody.get("caption")).toBe("Launch caption");
    expect(creationBody.get("access_token")).toBe("ig-token");
    expect(creationBody.get("appsecret_proof")).toBe("ig-proof");
    expect(creationBody.get("image_url")).toBe("https://example.com/image.jpg");
    expect(creationBody.has("video_url")).toBeFalsy();
    expect(creationBody.has("media_type")).toBeFalsy();

    const publishUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(publishUrl.pathname).toBe("/v27.0/222/media_publish");
    expect(publishUrl.searchParams.has("access_token")).toBeFalsy();
    expect(publishUrl.searchParams.has("appsecret_proof")).toBeFalsy();
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    const publishBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect([...publishBody.entries()]).toStrictEqual([
      ["creation_id", "creation-1"],
      ["access_token", "ig-token"],
      ["appsecret_proof", "ig-proof"],
    ]);
  });

  it("creates carousel items and waits for the parent before publishing", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: "661" }))
      .mockResolvedValueOnce(jsonResponse({ id: "662" }))
      .mockResolvedValueOnce(jsonResponse({ id: "777" }))
      .mockResolvedValueOnce(
        jsonResponse({ id: "777", status_code: "IN_PROGRESS" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: "777", status_code: "FINISHED" })
      )
      .mockResolvedValueOnce(jsonResponse({ id: "888" }));
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    const imageItem = await client.createInstagramCarouselItem({
      imageUrl: "https://example.com/first.jpg",
      instagramUserId: "222",
    });
    const videoItem = await client.createInstagramCarouselItem({
      instagramUserId: "222",
      videoUrl: "https://example.com/second.mp4",
    });

    await expect(
      client.publishInstagramMedia({
        caption: "Carousel caption",
        children: [imageItem.id, videoItem.id],
        instagramUserId: "222",
        maxStatusPollAttempts: 2,
        mediaType: "CAROUSEL",
        statusPollIntervalMs: 0,
      })
    ).resolves.toStrictEqual({
      creationId: "777",
      id: "888",
    });

    const imageBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...imageBody.entries()]).toStrictEqual([
      ["image_url", "https://example.com/first.jpg"],
      ["is_carousel_item", "true"],
      ["access_token", "ig-token"],
    ]);
    const videoBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect([...videoBody.entries()]).toStrictEqual([
      ["is_carousel_item", "true"],
      ["media_type", "VIDEO"],
      ["video_url", "https://example.com/second.mp4"],
      ["access_token", "ig-token"],
    ]);
    const parentBody = fetchMock.mock.calls[2]?.[1]?.body as URLSearchParams;
    expect([...parentBody.entries()]).toStrictEqual([
      ["caption", "Carousel caption"],
      ["children", "661,662"],
      ["media_type", "CAROUSEL"],
      ["access_token", "ig-token"],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const parentStatusUrl = new URL(String(fetchMock.mock.calls[3]?.[0]));
    expect(parentStatusUrl.pathname).toBe("/v27.0/777");
    const publishUrl = new URL(String(fetchMock.mock.calls[5]?.[0]));
    expect(publishUrl.pathname).toBe("/v27.0/222/media_publish");
  });

  it("rejects invalid Instagram carousel sizes before requests", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({
        children: ["661"],
        instagramUserId: "222",
        mediaType: "CAROUSEL",
      })
    ).rejects.toThrow(
      "Instagram carousel publish requires between 2 and 10 child containers."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("polls Instagram video containers before publishing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: "creation-1" }))
      .mockResolvedValueOnce(
        jsonResponse({ id: "creation-1", status_code: "IN_PROGRESS" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: "creation-1", status_code: "FINISHED" })
      )
      .mockResolvedValueOnce(jsonResponse({ id: "444" }));
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await client.publishInstagramMedia({
      instagramUserId: "222",
      maxStatusPollAttempts: 3,
      mediaType: "REELS",
      statusPollIntervalMs: 0,
      videoUrl: "https://example.com/reel.mp4",
    });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const creationBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(creationBody.get("video_url")).toBe("https://example.com/reel.mp4");
    expect(creationBody.get("media_type")).toBe("REELS");
    expect(creationBody.has("image_url")).toBeFalsy();
    const statusUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(statusUrl.pathname).toBe("/v27.0/creation-1");
    expect(statusUrl.searchParams.get("fields")).toBe("id,status,status_code");
    const publishUrl = new URL(String(fetchMock.mock.calls[3]?.[0]));
    expect(publishUrl.pathname).toBe("/v27.0/222/media_publish");
  });

  it("rejects failed Instagram video containers before publish", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: "creation-1" }))
      .mockResolvedValueOnce(
        jsonResponse({ id: "creation-1", status_code: "ERROR" })
      );
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({
        instagramUserId: "222",
        maxStatusPollAttempts: 3,
        mediaType: "REELS",
        statusPollIntervalMs: 0,
        videoUrl: "https://example.com/reel.mp4",
      })
    ).rejects.toThrow(
      "Instagram media container creation-1 failed with status ERROR."
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("times out waiting for Instagram video containers before publish", async () => {
    // oxlint-disable-next-line vitest/prefer-mock-return-shorthand, vitest/prefer-mock-promise-shorthand -- each poll needs a fresh Response body.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: "creation-1" }))
      .mockImplementation(async () =>
        jsonResponse({ id: "creation-1", status_code: "IN_PROGRESS" })
      );
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({
        instagramUserId: "222",
        maxStatusPollAttempts: 2,
        mediaType: "REELS",
        statusPollIntervalMs: 0,
        videoUrl: "https://example.com/reel.mp4",
      })
    ).rejects.toThrow(
      "Instagram media container creation-1 was not ready after 2 status checks."
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid Instagram publish sources before requests", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ id: "creation-1" }));
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({ instagramUserId: "222" } as never)
    ).rejects.toThrow("Instagram publish requires imageUrl or videoUrl.");
    await expect(
      client.publishInstagramMedia({
        imageUrl: "https://example.com/image.jpg",
        instagramUserId: "222",
        videoUrl: "https://example.com/video.mp4",
      } as never)
    ).rejects.toThrow(
      "Instagram publish accepts imageUrl or videoUrl, not both."
    );
    await expect(
      client.publishInstagramMedia({
        instagramUserId: "222",
        videoUrl: "https://example.com/video.mp4",
      } as never)
    ).rejects.toThrow(
      "Instagram video publish requires mediaType REELS or STORIES."
    );
    await expect(
      client.publishInstagramMedia({
        instagramUserId: "222",
        mediaType: "VIDEO",
        videoUrl: "https://example.com/video.mp4",
      } as never)
    ).rejects.toThrow(
      "Instagram video publish mediaType must be REELS or STORIES."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects request bodies on non-POST calls", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: "1" }));
    const client = createMetaSocialClient({
      accessToken: "token",
      fetch: fetchMock,
    });

    await expect(
      client.request("/me", { body: { message: "invalid" } })
    ).rejects.toThrow("Meta Social request bodies require POST.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a typed HTTP error when a write receives a non-JSON failure", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response("<html>Bad Gateway</html>", { status: 502 })
      );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishPagePost({ message: "Publish once", pageId: "111" })
    ).rejects.toMatchObject({
      code: 502,
      message: "Meta Graph API request failed: HTTP 502",
      name: "MetaSocialApiError",
      type: "HTTPError",
    } satisfies Partial<MetaSocialApiError>);
  });

  it("surfaces typed Graph version and business usage metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { id: "111" },
        {
          headers: {
            "facebook-api-version": "v27.0",
            "x-business-use-case-usage": JSON.stringify({
              "business-1": [
                {
                  ads_api_access_tier: "standard_access",
                  call_count: 42,
                  estimated_time_to_regain_access: 3,
                  total_cputime: 12,
                  total_time: 15,
                  type: "pages",
                },
              ],
            }),
          },
        }
      )
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.requestWithMetadata<{ id: string }>("/111")
    ).resolves.toStrictEqual({
      data: { id: "111" },
      metadata: {
        businessUseCaseUsage: {
          "business-1": [
            {
              adsApiAccessTier: "standard_access",
              callCount: 42,
              estimatedMinutesToRegainAccess: 3,
              totalCpuTime: 12,
              totalTime: 15,
              type: "pages",
            },
          ],
        },
        providerVersion: "v27.0",
      },
    });
  });

  it("keeps successful requests successful when usage metadata is malformed", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { id: "111_222" },
        {
          headers: { "x-business-use-case-usage": "not-json" },
        }
      )
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishPagePost({ message: "Published once", pageId: "111" })
    ).resolves.toStrictEqual({ id: "111_222" });
    expect(parseBusinessUseCaseUsageHeader("not-json")).toBeUndefined();
  });

  it("accepts unknown and partial business usage metadata", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { id: "111" },
        {
          headers: {
            "x-business-use-case-usage": JSON.stringify({
              "business-1": [
                {
                  call_count: 42,
                  type: "catalog_management",
                },
              ],
            }),
          },
        }
      )
    );
    const client = createMetaSocialClient({
      accessToken: "page-token",
      fetch: fetchMock,
    });

    await expect(
      client.requestWithMetadata<{ id: string }>("/111")
    ).resolves.toStrictEqual({
      data: { id: "111" },
      metadata: {
        businessUseCaseUsage: {
          "business-1": [
            {
              callCount: 42,
              type: "catalog_management",
            },
          ],
        },
      },
    });
  });

  it("does not publish Instagram media when container creation fails", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        error: {
          code: 100,
          message: "Invalid image URL",
          type: "GraphMethodException",
        },
      })
    );
    const client = createMetaSocialClient({
      accessToken: "ig-token",
      fetch: fetchMock,
    });

    await expect(
      client.publishInstagramMedia({
        imageUrl: "https://example.com/not-image",
        instagramUserId: "222",
      })
    ).rejects.toMatchObject({
      code: 100,
      message: "Invalid image URL",
      name: "MetaSocialApiError",
      type: "GraphMethodException",
    } satisfies Partial<MetaSocialApiError>);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("throws structured Graph API errors", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        error: {
          code: 190,
          error_subcode: 460,
          error_user_msg: "Token expired",
          fbtrace_id: "trace-1",
          message: "Invalid OAuth 2.0 Access Token",
          type: "OAuthException",
        },
      })
    );
    const client = createMetaSocialClient({
      accessToken: "expired-token",
      fetch: fetchMock,
    });

    await expect(client.listManagedPages()).rejects.toMatchObject({
      code: 190,
      errorSubcode: 460,
      fbtraceId: "trace-1",
      message: "Invalid OAuth 2.0 Access Token",
      name: "MetaSocialApiError",
      type: "OAuthException",
      userMessage: "Token expired",
    } satisfies Partial<MetaSocialApiError>);
  });

  it("retries throttled and failed reads before succeeding", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 4, message: "Application request limit reached" } },
          { headers: { "retry-after": "0" }, status: 429 }
        )
      )
      .mockResolvedValueOnce(
        new Response("upstream", {
          headers: { "retry-after": "0" },
          status: 503,
        })
      )
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: "111" }] }));
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(client.listManagedPages()).resolves.toStrictEqual([
      { id: "111" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops retrying reads after the attempt limit", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        jsonResponse(
          { error: { code: 2, message: "Service temporarily unavailable" } },
          { headers: { "retry-after": "0" }, status: 503 }
        )
      );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(
      client.request("/me", { params: { fields: "id" } })
    ).rejects.toMatchObject({
      code: 2,
      name: "MetaSocialApiError",
    } satisfies Partial<MetaSocialApiError>);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    {
      label: "POST",
      send: (client: ReturnType<typeof createMetaSocialClient>) =>
        client.replyToComment({
          commentId: "557",
          message: "Reply",
          platform: "facebook",
        }),
    },
    {
      label: "DELETE",
      send: (client: ReturnType<typeof createMetaSocialClient>) =>
        client.deleteComment({ commentId: "557" }),
    },
  ])("never retries a throttled $label write", async ({ send }) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        jsonResponse(
          { error: { code: 4, message: "Application request limit reached" } },
          { headers: { "retry-after": "0" }, status: 429 }
        )
      );
    const client = createMetaSocialClient({
      accessToken: "user-token",
      fetch: fetchMock,
    });

    await expect(send(client)).rejects.toMatchObject({
      code: 4,
      name: "MetaSocialApiError",
    } satisfies Partial<MetaSocialApiError>);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("exchanges short-lived User tokens without reading env", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        access_token: "long-lived-token",
        expires_in: 5_184_000,
        token_type: "bearer",
      })
    );

    await expect(
      exchangeLongLivedUserToken({
        appId: "app-1",
        appSecret: "app-secret",
        fetch: fetchMock,
        shortLivedUserAccessToken: "short-token",
      })
    ).resolves.toStrictEqual({
      accessToken: "long-lived-token",
      expiresIn: 5_184_000,
      tokenType: "bearer",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/oauth/access_token");
    expect(requestUrl.searchParams.get("grant_type")).toBe("fb_exchange_token");
    expect(requestUrl.searchParams.get("client_id")).toBe("app-1");
    expect(requestUrl.searchParams.get("client_secret")).toBe("app-secret");
    expect(requestUrl.searchParams.get("fb_exchange_token")).toBe(
      "short-token"
    );
  });

  it("rejects malformed long-lived User token responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ access_token: "missing-fields" }));

    await expect(
      exchangeLongLivedUserToken({
        appId: "app-1",
        appSecret: "app-secret",
        fetch: fetchMock,
        shortLivedUserAccessToken: "short-token",
      })
    ).rejects.toThrow(
      "Meta Graph API returned an invalid long-lived User token response."
    );
  });

  it("returns a typed HTTP error for non-JSON token exchange failures", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response("<html>Bad Gateway</html>", { status: 502 })
      );

    await expect(
      exchangeLongLivedUserToken({
        appId: "app-1",
        appSecret: "app-secret",
        fetch: fetchMock,
        shortLivedUserAccessToken: "short-token",
      })
    ).rejects.toMatchObject({
      code: 502,
      message: "Meta Graph API request failed: HTTP 502",
      name: "MetaSocialApiError",
      type: "HTTPError",
    } satisfies Partial<MetaSocialApiError>);
  });
});
