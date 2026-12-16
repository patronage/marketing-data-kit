export type XProviderName = "x-api" | "xai-grok";

export const X_USER_FIELDS = [
  "confirmed_email",
  "connection_status",
  "created_at",
  "description",
  "entities",
  "id",
  "is_identity_verified",
  "location",
  "name",
  "parody",
  "profile_banner_url",
  "profile_image_url",
  "protected",
  "public_metrics",
  "receives_your_dm",
  "subscription",
  "subscription_type",
  "subscriber_count",
  "subscribes_to_you",
  "url",
  "username",
  "verified",
  "verified_followers_count",
  "verified_type",
  "withheld",
] as const;

export type XUserField = (typeof X_USER_FIELDS)[number];

export const X_USER_EXPANSIONS = [
  "affiliation",
  "most_recent_post_id",
  "pinned_post_id",
] as const;

export type XUserExpansion = (typeof X_USER_EXPANSIONS)[number];

export const X_POST_FIELDS = [
  "article",
  "article_title",
  "attachments",
  "card_uri",
  "community_id",
  "context_annotations",
  "conversation_id",
  "created_at",
  "display_text_range",
  "edit_controls",
  "entities",
  "geo",
  "id",
  "lang",
  "matched_media_notes",
  "media_metadata",
  "non_public_metrics",
  "note_request_suggestions",
  "note_post",
  "organic_metrics",
  "paid_partnership",
  "possibly_sensitive",
  "promoted_metrics",
  "public_metrics",
  "reply_settings",
  "scopes",
  "source",
  "suggested_source_links",
  "suggested_source_links_with_counts",
  "text",
  "withheld",
] as const;

export type XPostField = (typeof X_POST_FIELDS)[number];

export const X_POSTS_OPERATIONS = [
  "list-recent-posts",
  "lookup-users",
  "lookup-posts",
  "list-post-reposting-users",
  "search-recent-posts",
  "create-post",
  "delete-post",
  "upload-media",
] as const;

export type XPostsOperation = (typeof X_POSTS_OPERATIONS)[number];

export type XProviderCapabilities = Readonly<Record<XPostsOperation, boolean>>;

export interface XPostMetrics {
  likeCount?: number;
  quoteCount?: number;
  replyCount?: number;
  repostCount?: number;
  viewCount?: number;
}

export interface XPostRecord {
  handle: string;
  hasVideo: boolean;
  id: string;
  isQuote: boolean;
  isReply: boolean;
  isRetweet: boolean;
  mediaTypes: string[];
  metrics?: XPostMetrics;
  provider: XProviderName;
  publishedAt: string;
  sharedUrls: string[];
  text: string;
  url: string;
  warnings: string[];
}

export interface XRateLimitMetadata {
  limit?: number;
  remaining?: number;
  resetEpochSeconds?: number;
}

export interface XUserPublicMetrics {
  followersCount: number;
  followingCount: number;
  likeCount: number;
  listedCount: number;
  mediaCount: number;
  postCount: number;
}

export interface XUserRecord {
  /** X response fields remain available under their original snake-case keys. */
  readonly [key: string]: unknown;
  affiliationUserIds?: string[];
  createdAt?: string;
  description?: string;
  id: string;
  mostRecentPostId?: string;
  name: string;
  pinnedPostId?: string;
  publicMetrics?: XUserPublicMetrics;
  username: string;
  verified?: boolean;
}

export interface XUserLookupPost {
  /** X response fields remain available under their original snake-case keys. */
  readonly [key: string]: unknown;
  createdAt?: string;
  id: string;
  text: string;
}

export interface XUserLookupProblem {
  readonly [key: string]: unknown;
  detail?: string;
  parameter?: string;
  resourceId?: string;
  resourceType?: string;
  status?: number;
  title: string;
  type: string;
  value?: string;
}

export interface XUserLookupOptions {
  expansions?: readonly XUserExpansion[];
  postFields?: readonly XPostField[];
  userFields?: readonly XUserField[];
}

export type XUserLookupTarget =
  | { id: string; username?: never }
  | { id?: never; username: string };

export type LookupUserInput = XUserLookupTarget & {
  options?: XUserLookupOptions;
  provider?: XProviderName;
  xApiBearerToken?: string;
};

export interface LookupUserResult {
  errors: XUserLookupProblem[];
  includedPosts: XUserLookupPost[];
  includedUsers: XUserRecord[];
  provider: XProviderName;
  rateLimit: XRateLimitMetadata;
  user: XUserRecord;
}

export interface ListRecentPostsInput {
  handle: string;
  limit?: number;
  provider?: XProviderName;
  since: string;
  until: string;
  xAiApiKey?: string;
  xAiModel?: string;
  xApiBearerToken?: string;
}

export interface ListRecentPostsResult {
  handle: string;
  posts: XPostRecord[];
  provider: XProviderName;
  since: string;
  until: string;
  warnings: string[];
}

export interface CompareProvidersInput {
  handle: string;
  limit?: number;
  since: string;
  until: string;
  xAiApiKey?: string;
  xAiModel?: string;
  xApiBearerToken?: string;
}

export interface ProviderComparison {
  metricsAvailability: Record<XProviderName, number>;
  overlapUrls: string[];
  videoAgreement: {
    matched: number;
    mismatched: number;
  };
  xAiOnlyUrls: string[];
  xApiOnlyUrls: string[];
}

export interface CompareProvidersResult {
  capabilities: Record<XProviderName, XProviderCapabilities>;
  comparison: ProviderComparison;
  handle: string;
  results: Partial<Record<XProviderName, ListRecentPostsResult>>;
  since: string;
  until: string;
  warnings: string[];
}
