import type { MetaSocialClient } from "./meta-social-client.js";

/**
 * Read-only live verification inventory. Keep this low-volume: make one call
 * per operation, do not retry, and skip unavailable scopes instead of probing
 * them. Publish, reply, moderation, and deletion methods are intentionally
 * excluded: a canary must never mutate a client's Page or Instagram account.
 * The long-lived-token exchange is excluded because it requires separate app
 * credentials and is not an account content read. The generic `request` and
 * `requestWithMetadata` escape hatches are excluded because their caller-set
 * path and method cannot be proven read-only by this runner.
 */
export const META_SOCIAL_READ_VERIFICATION_MATRIX = [
  { endpoint: "/me/accounts", operation: "listManagedPages" },
  {
    endpoint: "/{page-id}/posts",
    operation: "getPagePosts",
    requires: "managed-page",
  },
  {
    endpoint: "/{page-id}/feed",
    operation: "listPageFeed",
    requires: "managed-page",
  },
  {
    endpoint: "/{page-id}/published_posts",
    operation: "listPublishedPagePosts",
    requires: "managed-page",
  },
  {
    endpoint: "/{page-id}/scheduled_posts",
    operation: "listScheduledPagePosts",
    requires: "managed-page",
  },
  {
    endpoint: "/{page-id}/insights",
    operation: "getPageInsights",
    requires: "managed-page",
  },
  {
    endpoint: "/{post-id}/insights",
    operation: "getPostInsights",
    requires: "page-post",
  },
  {
    endpoint: "/{post-id}/comments",
    operation: "listComments",
    requires: "page-post",
  },
  { endpoint: "/{ig-user-id}/media", operation: "getInstagramMedia" },
  {
    endpoint: "/{ig-media-id}/insights",
    operation: "getInstagramMediaInsights",
    requires: "instagram-media",
  },
  {
    endpoint: "/{ig-user-id}/insights",
    operation: "getInstagramAccountInsights",
  },
  {
    endpoint: "/{ig-user-id}?fields=business_discovery...",
    operation: "getInstagramBusinessDiscovery",
    skipReason: "Set a business-discovery username to verify this scoped read.",
  },
  {
    endpoint: "/ig_hashtag_search",
    operation: "searchInstagramHashtag",
    skipReason: "Set a hashtag query to verify hashtag discovery.",
  },
  {
    endpoint: "/{ig-hashtag-id}/top_media",
    operation: "listInstagramTopHashtagMedia",
    requires: "instagram-hashtag",
  },
  {
    endpoint: "/{ig-hashtag-id}/recent_media",
    operation: "listInstagramRecentHashtagMedia",
    requires: "instagram-hashtag",
  },
  { endpoint: "/{ig-user-id}/tags", operation: "listInstagramTaggedMedia" },
] as const;

export type MetaSocialReadCanaryOperation =
  (typeof META_SOCIAL_READ_VERIFICATION_MATRIX)[number]["operation"];

export interface MetaSocialReadCanaryInput {
  businessDiscoveryUsername?: string;
  hashtagQuery?: string;
  instagramUserId: string;
  /** Known credentials that must be removed from serialized error evidence. */
  sensitiveValues?: readonly string[];
  since: number | string;
  until: number | string;
}

export interface MetaSocialReadCanaryResult {
  error?: { message: string; name: string; status?: number };
  operation: MetaSocialReadCanaryOperation;
  reason?: string;
  status: "failed" | "passed" | "skipped";
}

type MetaSocialReadClient = Pick<
  MetaSocialClient,
  | "getInstagramAccountInsights"
  | "getInstagramBusinessDiscovery"
  | "getInstagramMedia"
  | "getInstagramMediaInsights"
  | "getPageInsights"
  | "getPagePosts"
  | "getPostInsights"
  | "listComments"
  | "listInstagramHashtagMedia"
  | "listInstagramTaggedMedia"
  | "listManagedPages"
  | "listPagePosts"
  | "searchInstagramHashtag"
>;

/** Runs every supported read without invoking a provider mutation method. */
export async function runMetaSocialReadCanary(
  client: MetaSocialReadClient,
  input: MetaSocialReadCanaryInput
): Promise<MetaSocialReadCanaryResult[]> {
  let hashtagId: string | undefined;
  let hashtagDiscovery: DiscoveryState = "unresolved";
  let instagramAccessToken: string | undefined;
  let instagramPageDiscovery: DiscoveryState = "unresolved";
  let instagramMediaId: string | undefined;
  let instagramMediaDiscovery: DiscoveryState = "unresolved";
  let pageAccessToken: string | undefined;
  let pageId: string | undefined;
  let pageDiscovery: DiscoveryState = "unresolved";
  let postId: string | undefined;
  let postDiscovery: DiscoveryState = "unresolved";

  const handlers: Record<
    MetaSocialReadCanaryOperation,
    () => Promise<Omit<MetaSocialReadCanaryResult, "operation">>
  > = {
    getInstagramAccountInsights: async () => {
      const prerequisite = requireScopedAccessToken(
        instagramPageDiscovery,
        instagramAccessToken,
        "Page linked to the supplied Instagram account"
      );
      if (prerequisite) {
        return prerequisite;
      }
      await client.getInstagramAccountInsights({
        accessToken: instagramAccessToken,
        instagramUserId: input.instagramUserId,
        metrics: ["reach"],
        period: "day",
        since: input.since,
        until: input.until,
      });
      return passed();
    },
    getInstagramBusinessDiscovery: async () => {
      const username = input.businessDiscoveryUsername?.trim();
      if (!username) {
        return skipped(
          "Business-discovery username was not provided for this scoped read."
        );
      }
      const prerequisite = requireScopedAccessToken(
        instagramPageDiscovery,
        instagramAccessToken,
        "Page linked to the supplied Instagram account"
      );
      if (prerequisite) {
        return prerequisite;
      }
      await client.getInstagramBusinessDiscovery({
        accessToken: instagramAccessToken,
        instagramUserId: input.instagramUserId,
        username,
      });
      return passed();
    },
    getInstagramMedia: async () => {
      const prerequisite = requireScopedAccessToken(
        instagramPageDiscovery,
        instagramAccessToken,
        "Page linked to the supplied Instagram account"
      );
      if (prerequisite) {
        return prerequisite;
      }
      const media = await client.getInstagramMedia({
        accessToken: instagramAccessToken,
        instagramUserId: input.instagramUserId,
        limit: 1,
      });
      instagramMediaId = media[0]?.id;
      instagramMediaDiscovery = instagramMediaId ? "resolved" : "empty";
      return passed();
    },
    getInstagramMediaInsights: async () => {
      const prerequisite = requireDiscovery(
        instagramMediaDiscovery,
        instagramMediaId,
        "Instagram media"
      );
      if (prerequisite) {
        return prerequisite;
      }
      if (!instagramMediaId) {
        return skipped("No Instagram media exists for this scoped read.");
      }
      await client.getInstagramMediaInsights({
        accessToken: instagramAccessToken,
        mediaId: instagramMediaId,
        metrics: ["reach"],
        period: "lifetime",
      });
      return passed();
    },
    getPageInsights: async () => {
      const prerequisite = requireDiscovery(
        pageDiscovery,
        pageId,
        "Managed Page"
      );
      if (prerequisite) {
        return prerequisite;
      }
      if (!pageId) {
        return skipped("No managed Page exists for this scoped read.");
      }
      const authPrerequisite = requireScopedAccessToken(
        pageDiscovery,
        pageAccessToken,
        "Managed Page"
      );
      if (authPrerequisite) {
        return authPrerequisite;
      }
      await client.getPageInsights({
        accessToken: pageAccessToken,
        pageId,
        since: input.since,
        until: input.until,
      });
      return passed();
    },
    getPagePosts: async () => {
      const prerequisite = requireDiscovery(
        pageDiscovery,
        pageId,
        "Managed Page"
      );
      if (prerequisite) {
        return prerequisite;
      }
      if (!pageId) {
        return skipped("No managed Page exists for this scoped read.");
      }
      const authPrerequisite = requireScopedAccessToken(
        pageDiscovery,
        pageAccessToken,
        "Managed Page"
      );
      if (authPrerequisite) {
        return authPrerequisite;
      }
      const posts = await client.getPagePosts({
        accessToken: pageAccessToken,
        limit: 1,
        pageId,
      });
      postId = posts[0]?.id;
      postDiscovery = postId ? "resolved" : "empty";
      return passed();
    },
    getPostInsights: async () => {
      const prerequisite = requireDiscovery(postDiscovery, postId, "Page post");
      if (prerequisite) {
        return prerequisite;
      }
      if (!postId) {
        return skipped("No page post exists for this scoped read.");
      }
      await client.getPostInsights({
        accessToken: pageAccessToken,
        metrics: ["post_clicks"],
        postId,
      });
      return passed();
    },
    listComments: async () => {
      const prerequisite = requireDiscovery(postDiscovery, postId, "Page post");
      if (prerequisite) {
        return prerequisite;
      }
      if (!postId) {
        return skipped("No page post exists for this scoped read.");
      }
      await client.listComments({
        accessToken: pageAccessToken,
        maxResults: 1,
        objectId: postId,
        pageSize: 1,
      });
      return passed();
    },
    listInstagramRecentHashtagMedia: async () => {
      const prerequisite = requireDiscovery(
        hashtagDiscovery,
        hashtagId,
        "Instagram hashtag"
      );
      if (prerequisite) {
        return prerequisite;
      }
      if (!hashtagId) {
        return skipped("No Instagram hashtag exists for this scoped read.");
      }
      await client.listInstagramHashtagMedia({
        accessToken: instagramAccessToken,
        collection: "recent",
        hashtagId,
        instagramUserId: input.instagramUserId,
        limit: 1,
      });
      return passed();
    },
    listInstagramTaggedMedia: async () => {
      const prerequisite = requireScopedAccessToken(
        instagramPageDiscovery,
        instagramAccessToken,
        "Page linked to the supplied Instagram account"
      );
      if (prerequisite) {
        return prerequisite;
      }
      await client.listInstagramTaggedMedia({
        accessToken: instagramAccessToken,
        instagramUserId: input.instagramUserId,
      });
      return passed();
    },
    listInstagramTopHashtagMedia: async () => {
      const prerequisite = requireDiscovery(
        hashtagDiscovery,
        hashtagId,
        "Instagram hashtag"
      );
      if (prerequisite) {
        return prerequisite;
      }
      if (!hashtagId) {
        return skipped("No Instagram hashtag exists for this scoped read.");
      }
      await client.listInstagramHashtagMedia({
        accessToken: instagramAccessToken,
        collection: "top",
        hashtagId,
        instagramUserId: input.instagramUserId,
        limit: 1,
      });
      return passed();
    },
    listManagedPages: async () => {
      const pages = await client.listManagedPages();
      const linkedPage = pages.find(
        (page) => page.instagram_business_account?.id === input.instagramUserId
      );
      const selectedPage = linkedPage ?? pages[0];
      pageId = selectedPage?.id;
      pageAccessToken = normalizeAccessToken(selectedPage?.access_token);
      pageDiscovery = pageId ? "resolved" : "empty";
      instagramAccessToken = normalizeAccessToken(linkedPage?.access_token);
      instagramPageDiscovery = linkedPage ? "resolved" : "empty";
      return passed();
    },
    listPageFeed: () =>
      listPagePosts(client, pageDiscovery, pageId, pageAccessToken, "feed"),
    listPublishedPagePosts: () =>
      listPagePosts(
        client,
        pageDiscovery,
        pageId,
        pageAccessToken,
        "published_posts"
      ),
    listScheduledPagePosts: () =>
      listPagePosts(
        client,
        pageDiscovery,
        pageId,
        pageAccessToken,
        "scheduled_posts"
      ),
    searchInstagramHashtag: async () => {
      const query = input.hashtagQuery?.trim();
      if (!query) {
        hashtagDiscovery = "empty";
        return skipped("Hashtag query was not provided for this scoped read.");
      }
      const prerequisite = requireScopedAccessToken(
        instagramPageDiscovery,
        instagramAccessToken,
        "Page linked to the supplied Instagram account"
      );
      if (prerequisite) {
        return prerequisite;
      }
      const hashtags = await client.searchInstagramHashtag({
        accessToken: instagramAccessToken,
        instagramUserId: input.instagramUserId,
        query,
      });
      hashtagId = hashtags[0]?.id;
      hashtagDiscovery = hashtagId ? "resolved" : "empty";
      return passed();
    },
  };

  const results: MetaSocialReadCanaryResult[] = [];
  for (const { operation } of META_SOCIAL_READ_VERIFICATION_MATRIX) {
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the matrix is deliberately serialized to keep a live canary low-impact and preserve scoped dependencies.
      results.push({ operation, ...(await handlers[operation]()) });
    } catch (error) {
      results.push({
        error: toSafeCanaryError(error, [
          ...(input.sensitiveValues ?? []),
          pageAccessToken,
          instagramAccessToken,
        ]),
        operation,
        status: "failed",
      });
      if (operation === "listManagedPages") {
        return appendAuthenticationFailureSkips(results);
      }
    }
  }
  return results;
}

function appendAuthenticationFailureSkips(
  results: MetaSocialReadCanaryResult[]
): MetaSocialReadCanaryResult[] {
  const completed = new Set(results.map(({ operation }) => operation));
  for (const { operation } of META_SOCIAL_READ_VERIFICATION_MATRIX) {
    if (!completed.has(operation)) {
      results.push({
        operation,
        reason:
          "Managed Page discovery failed; canary stopped to avoid cascading authentication errors.",
        status: "skipped",
      });
    }
  }
  return results;
}

type DiscoveryState = "empty" | "resolved" | "unresolved";

function listPagePosts(
  client: MetaSocialReadClient,
  pageDiscovery: DiscoveryState,
  pageId: string | undefined,
  pageAccessToken: string | undefined,
  collection: "feed" | "published_posts" | "scheduled_posts"
): Promise<Omit<MetaSocialReadCanaryResult, "operation">> {
  const prerequisite = requireDiscovery(pageDiscovery, pageId, "Managed Page");
  if (prerequisite) {
    return Promise.resolve(prerequisite);
  }
  if (!pageId) {
    return Promise.resolve(
      skipped("No managed Page exists for this scoped read.")
    );
  }
  const authPrerequisite = requireScopedAccessToken(
    pageDiscovery,
    pageAccessToken,
    "Managed Page"
  );
  if (authPrerequisite) {
    return Promise.resolve(authPrerequisite);
  }
  return client
    .listPagePosts({
      accessToken: pageAccessToken,
      collection,
      limit: 1,
      pageId,
    })
    .then(() => passed());
}

function requireScopedAccessToken(
  discovery: DiscoveryState,
  accessToken: string | undefined,
  scope: string
): Omit<MetaSocialReadCanaryResult, "operation"> | undefined {
  if (discovery === "unresolved") {
    return skipped(`${scope} discovery failed; scoped access is unknown.`);
  }
  if (discovery === "empty") {
    return skipped(`No ${scope.toLocaleLowerCase()} exists for this read.`);
  }
  if (!accessToken) {
    return skipped(`${scope} did not return a Page Access Token.`);
  }
  return undefined;
}

function requireDiscovery(
  discovery: DiscoveryState,
  id: string | undefined,
  scope: string
): Omit<MetaSocialReadCanaryResult, "operation"> | undefined {
  if (discovery === "unresolved") {
    return skipped(`${scope} discovery failed; dependent scope is unknown.`);
  }
  if (!id) {
    return skipped(
      `No ${scope.toLocaleLowerCase()} exists for this scoped read.`
    );
  }
  return undefined;
}

function passed(): Omit<MetaSocialReadCanaryResult, "operation"> {
  return { status: "passed" };
}

function skipped(
  reason: string
): Omit<MetaSocialReadCanaryResult, "operation"> {
  return { reason, status: "skipped" };
}

function normalizeAccessToken(value: string | undefined): string | undefined {
  const token = value?.trim();
  return token || undefined;
}

function toSafeCanaryError(
  error: unknown,
  sensitiveValues: readonly (string | undefined)[]
): {
  message: string;
  name: string;
  status?: number;
} {
  if (!(error instanceof Error)) {
    return {
      message: redactSensitiveValues(String(error), sensitiveValues),
      name: "UnknownError",
    };
  }
  const status =
    "status" in error && typeof error.status === "number"
      ? error.status
      : undefined;
  return {
    message: redactSensitiveValues(error.message, sensitiveValues),
    name: redactSensitiveValues(error.name, sensitiveValues),
    status,
  };
}

function redactSensitiveValues(
  value: string,
  sensitiveValues: readonly (string | undefined)[]
): string {
  let redacted = value;
  for (const sensitiveValue of sensitiveValues) {
    if (sensitiveValue) {
      redacted = redacted.replaceAll(sensitiveValue, "[REDACTED]");
    }
  }
  return redacted;
}
