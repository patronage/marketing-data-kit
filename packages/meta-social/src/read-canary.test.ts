/* oxlint-disable vitest/require-mock-type-parameters -- Canary collaborators are structurally inferred from their fixture results. */

import { describe, expect, it, vi } from "vitest";

import {
  META_SOCIAL_READ_VERIFICATION_MATRIX,
  runMetaSocialReadCanary,
} from "./index.js";

function createClient() {
  return {
    getInstagramAccountInsights: vi.fn().mockResolvedValue([]),
    getInstagramBusinessDiscovery: vi.fn().mockResolvedValue({ id: "444" }),
    getInstagramMedia: vi.fn().mockResolvedValue([{ id: "333" }]),
    getInstagramMediaInsights: vi.fn().mockResolvedValue([]),
    getPageInsights: vi.fn().mockResolvedValue([]),
    getPagePosts: vi.fn().mockResolvedValue([{ id: "111_222" }]),
    getPostInsights: vi.fn().mockResolvedValue([]),
    listComments: vi.fn().mockResolvedValue([]),
    listInstagramHashtagMedia: vi.fn().mockResolvedValue({ data: [] }),
    listInstagramTaggedMedia: vi.fn().mockResolvedValue({ data: [] }),
    listManagedPages: vi.fn().mockResolvedValue([
      {
        access_token: "linked-page-token",
        id: "111",
        instagram_business_account: { id: "222" },
        name: "Example Page",
      },
    ]),
    listPagePosts: vi.fn().mockResolvedValue({ data: [] }),
    searchInstagramHashtag: vi.fn().mockResolvedValue([{ id: "555" }]),
  };
}

describe(runMetaSocialReadCanary, () => {
  it("exercises the complete read matrix without a mutation method", async () => {
    const client = createClient();

    const result = await runMetaSocialReadCanary(client, {
      businessDiscoveryUsername: "public.example",
      hashtagQuery: "community",
      instagramUserId: "222",
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(result.map(({ operation }) => operation)).toStrictEqual(
      META_SOCIAL_READ_VERIFICATION_MATRIX.map(({ operation }) => operation)
    );
    expect(result.every(({ status }) => status === "passed")).toBeTruthy();
    expect(client.getPostInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      metrics: ["post_clicks"],
      postId: "111_222",
    });
    expect(client.getInstagramMediaInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      mediaId: "333",
      metrics: ["reach"],
      period: "lifetime",
    });
    expect(client.listInstagramHashtagMedia).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      collection: "top",
      hashtagId: "555",
      instagramUserId: "222",
      limit: 1,
    });
  });

  it("uses the matching Instagram-linked Page token for every scoped read", async () => {
    const client = createClient();
    client.listManagedPages.mockResolvedValue([
      {
        access_token: "unrelated-page-token",
        id: "101",
        instagram_business_account: { id: "999" },
        name: "Unrelated Page",
      },
      {
        access_token: "linked-page-token",
        id: "202",
        instagram_business_account: { id: "222" },
        name: "Linked Page",
      },
    ]);

    const result = await runMetaSocialReadCanary(client, {
      businessDiscoveryUsername: "public.example",
      hashtagQuery: "community",
      instagramUserId: "222",
      sensitiveValues: ["user-token"],
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(result.every(({ status }) => status === "passed")).toBeTruthy();
    expect(client.getPagePosts).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      limit: 1,
      pageId: "202",
    });
    expect(client.listPagePosts).toHaveBeenNthCalledWith(1, {
      accessToken: "linked-page-token",
      collection: "feed",
      limit: 1,
      pageId: "202",
    });
    expect(client.listPagePosts).toHaveBeenNthCalledWith(2, {
      accessToken: "linked-page-token",
      collection: "published_posts",
      limit: 1,
      pageId: "202",
    });
    expect(client.listPagePosts).toHaveBeenNthCalledWith(3, {
      accessToken: "linked-page-token",
      collection: "scheduled_posts",
      limit: 1,
      pageId: "202",
    });
    expect(client.getPageInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      pageId: "202",
      since: "2026-07-30",
      until: "2026-07-31",
    });
    expect(client.getPostInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      metrics: ["post_clicks"],
      postId: "111_222",
    });
    expect(client.listComments).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      maxResults: 1,
      objectId: "111_222",
      pageSize: 1,
    });
    expect(client.getInstagramMedia).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      instagramUserId: "222",
      limit: 1,
    });
    expect(client.getInstagramMediaInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      mediaId: "333",
      metrics: ["reach"],
      period: "lifetime",
    });
    expect(client.getInstagramAccountInsights).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      instagramUserId: "222",
      metrics: ["reach"],
      period: "day",
      since: "2026-07-30",
      until: "2026-07-31",
    });
    expect(client.getInstagramBusinessDiscovery).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      instagramUserId: "222",
      username: "public.example",
    });
    expect(client.searchInstagramHashtag).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      instagramUserId: "222",
      query: "community",
    });
    expect(client.listInstagramHashtagMedia).toHaveBeenNthCalledWith(1, {
      accessToken: "linked-page-token",
      collection: "top",
      hashtagId: "555",
      instagramUserId: "222",
      limit: 1,
    });
    expect(client.listInstagramHashtagMedia).toHaveBeenNthCalledWith(2, {
      accessToken: "linked-page-token",
      collection: "recent",
      hashtagId: "555",
      instagramUserId: "222",
      limit: 1,
    });
    expect(client.listInstagramTaggedMedia).toHaveBeenCalledWith({
      accessToken: "linked-page-token",
      instagramUserId: "222",
    });
    expect(JSON.stringify(result)).not.toContain("linked-page-token");
    expect(JSON.stringify(result)).not.toContain("unrelated-page-token");
    expect(JSON.stringify(result)).not.toContain("user-token");
  });

  it("skips Instagram reads when no managed Page links the requested account", async () => {
    const client = createClient();
    client.listManagedPages.mockResolvedValue([
      {
        access_token: "unrelated-page-token",
        id: "101",
        instagram_business_account: { id: "999" },
        name: "Unrelated Page",
      },
    ]);

    const result = await runMetaSocialReadCanary(client, {
      businessDiscoveryUsername: "public.example",
      hashtagQuery: "community",
      instagramUserId: "222",
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(client.getPagePosts).toHaveBeenCalledWith({
      accessToken: "unrelated-page-token",
      limit: 1,
      pageId: "101",
    });
    expect(client.getInstagramMedia).not.toHaveBeenCalled();
    expect(client.getInstagramMediaInsights).not.toHaveBeenCalled();
    expect(client.getInstagramAccountInsights).not.toHaveBeenCalled();
    expect(client.getInstagramBusinessDiscovery).not.toHaveBeenCalled();
    expect(client.searchInstagramHashtag).not.toHaveBeenCalled();
    expect(client.listInstagramHashtagMedia).not.toHaveBeenCalled();
    expect(client.listInstagramTaggedMedia).not.toHaveBeenCalled();
    expect(
      result
        .filter(({ operation }) => operation.startsWith("getInstagram"))
        .every(({ status }) => status === "skipped")
    ).toBeTruthy();
  });

  it("never falls back to the discovery token when a Page token is missing", async () => {
    const client = createClient();
    client.listManagedPages.mockResolvedValue([
      {
        id: "111",
        instagram_business_account: { id: "222" },
        name: "Page without a token",
      },
    ]);

    const result = await runMetaSocialReadCanary(client, {
      businessDiscoveryUsername: "public.example",
      hashtagQuery: "community",
      instagramUserId: "222",
      sensitiveValues: ["user-token"],
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(client.getPagePosts).not.toHaveBeenCalled();
    expect(client.listPagePosts).not.toHaveBeenCalled();
    expect(client.getPageInsights).not.toHaveBeenCalled();
    expect(client.getInstagramMedia).not.toHaveBeenCalled();
    expect(client.getInstagramAccountInsights).not.toHaveBeenCalled();
    expect(client.getInstagramBusinessDiscovery).not.toHaveBeenCalled();
    expect(client.searchInstagramHashtag).not.toHaveBeenCalled();
    expect(client.listInstagramTaggedMedia).not.toHaveBeenCalled();
    expect(
      result.slice(1).every(({ status }) => status === "skipped")
    ).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain("user-token");
  });

  it("skips reads whose scopes are unavailable or not configured", async () => {
    const client = createClient();
    client.getInstagramMedia.mockResolvedValue([]);
    client.listManagedPages.mockResolvedValue([]);

    const result = await runMetaSocialReadCanary(client, {
      instagramUserId: "222",
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(
      result.filter(({ status }) => status === "skipped")
    ).not.toHaveLength(0);
    expect(client.getPostInsights).not.toHaveBeenCalled();
    expect(client.getInstagramMediaInsights).not.toHaveBeenCalled();
    expect(client.getInstagramBusinessDiscovery).not.toHaveBeenCalled();
    expect(client.searchInstagramHashtag).not.toHaveBeenCalled();
  });

  it("continues after an independent read failure and records safe evidence", async () => {
    const client = createClient();
    const providerError = Object.assign(
      new Error("provider rejected linked-page-token and user-token"),
      { name: "Meta user-token error", status: 503 }
    );
    client.listInstagramTaggedMedia.mockRejectedValue(providerError);

    const result = await runMetaSocialReadCanary(client, {
      businessDiscoveryUsername: "public.example",
      hashtagQuery: "community",
      instagramUserId: "222",
      sensitiveValues: ["user-token"],
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(result).toHaveLength(META_SOCIAL_READ_VERIFICATION_MATRIX.length);
    expect(
      result.find(({ operation }) => operation === "listInstagramTaggedMedia")
    ).toMatchObject({
      error: {
        message: "provider rejected [REDACTED] and [REDACTED]",
        name: "Meta [REDACTED] error",
        status: 503,
      },
      status: "failed",
    });
    expect(JSON.stringify(result)).not.toContain("linked-page-token");
    expect(JSON.stringify(result)).not.toContain("user-token");
    expect(client.listManagedPages).toHaveBeenCalledOnce();
  });

  it("stops after managed Page discovery fails to avoid authentication-error cascades", async () => {
    const client = createClient();
    client.listManagedPages.mockRejectedValue(new Error("invalid token"));

    const result = await runMetaSocialReadCanary(client, {
      instagramUserId: "222",
      since: "2026-07-30",
      until: "2026-07-31",
    });

    expect(result).toHaveLength(META_SOCIAL_READ_VERIFICATION_MATRIX.length);
    expect(result[0]).toMatchObject({
      error: { message: "invalid token" },
      operation: "listManagedPages",
      status: "failed",
    });
    expect(
      result.slice(1).every(({ status }) => status === "skipped")
    ).toBeTruthy();
    expect(client.getInstagramMedia).not.toHaveBeenCalled();
  });
});
