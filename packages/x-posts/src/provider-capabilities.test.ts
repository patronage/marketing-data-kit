import { describe, expect, it } from "vitest";

import { getProviderCapabilities } from "./provider-capabilities.js";
import { X_POSTS_OPERATIONS } from "./types.js";

describe(getProviderCapabilities, () => {
  it("declares every operation for every provider", () => {
    for (const provider of ["x-api", "xai-grok"] as const) {
      expect(
        Object.keys(getProviderCapabilities(provider)).toSorted()
      ).toStrictEqual([...X_POSTS_OPERATIONS].toSorted());
    }
  });

  it("returns immutable-by-convention provider capability declarations", () => {
    expect(getProviderCapabilities("x-api")["list-recent-posts"]).toBeTruthy();
    expect(getProviderCapabilities("x-api")["lookup-users"]).toBeTruthy();
    expect(getProviderCapabilities("x-api")["lookup-posts"]).toBeTruthy();
    expect(
      getProviderCapabilities("x-api")["list-post-reposting-users"]
    ).toBeTruthy();
    expect(
      getProviderCapabilities("x-api")["search-recent-posts"]
    ).toBeTruthy();
    expect(getProviderCapabilities("x-api")["create-post"]).toBeFalsy();
    expect(getProviderCapabilities("x-api")["delete-post"]).toBeFalsy();
    expect(getProviderCapabilities("x-api")["upload-media"]).toBeFalsy();
    expect(getProviderCapabilities("xai-grok")["lookup-users"]).toBeFalsy();
    expect(
      getProviderCapabilities("xai-grok")["list-post-reposting-users"]
    ).toBeFalsy();
    expect(getProviderCapabilities("xai-grok")["create-post"]).toBeFalsy();
  });
});
