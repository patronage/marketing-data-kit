import { afterEach, describe, expect, it, vi } from "vitest";

describe("connector safety contract", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("loads the root export without fetch access or runtime bootstrap", async () => {
    const fetchTrap = vi.fn<typeof fetch>(() => {
      throw new Error("root import must not touch fetch");
    });

    vi.stubGlobal("fetch", fetchTrap);

    vi.resetModules();
    await import("./index.js");

    expect(fetchTrap).not.toHaveBeenCalled();
  });

  it("does not require global fetch when callers inject fetch", async () => {
    vi.stubGlobal("fetch", undefined as never);

    vi.resetModules();
    const root = await import("./index.js");
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [] }));
    const client = root.createMetaSocialClient({
      accessToken: "token",
      fetch: fetchMock,
    });

    await client.listManagedPages();

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("loads capability entry points without fetch access", async () => {
    const fetchTrap = vi.fn<typeof fetch>(() => {
      throw new Error("capability imports must not touch fetch");
    });
    vi.stubGlobal("fetch", fetchTrap);

    const [comments, instagram, oauth, pages] = await Promise.all([
      import("./comments.js"),
      import("./instagram.js"),
      import("./oauth.js"),
      import("./pages.js"),
    ]);

    expect(Object.keys(comments)).toStrictEqual(["createMetaCommentsClient"]);
    expect(Object.keys(instagram).toSorted()).toStrictEqual([
      "INSTAGRAM_ACCOUNT_INSIGHT_METRICS",
      "INSTAGRAM_BUSINESS_DISCOVERY_FIELDS",
      "INSTAGRAM_DISCOVERY_MEDIA_TYPES",
      "INSTAGRAM_HASHTAG_MEDIA_COLLECTIONS",
      "INSTAGRAM_HASHTAG_MEDIA_FIELDS",
      "INSTAGRAM_INSIGHT_PERIODS",
      "INSTAGRAM_MEDIA_INSIGHT_METRICS",
      "createMetaInstagramClient",
    ]);
    expect(Object.keys(oauth)).toStrictEqual(["exchangeLongLivedUserToken"]);
    expect(Object.keys(pages).toSorted()).toStrictEqual([
      "PAGE_POST_COLLECTIONS",
      "PAGE_POST_INSIGHT_METRICS",
      "createMetaPagesClient",
    ]);
    expect(fetchTrap).not.toHaveBeenCalled();
  });
});
