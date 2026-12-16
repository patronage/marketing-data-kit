export interface GraphApiError {
  code?: number;
  error_subcode?: number;
  error_user_msg?: string;
  fbtrace_id?: string;
  message: string;
  type?: string;
}

export interface GraphApiResponse<T> {
  data?: T;
  error?: GraphApiError;
  paging?: GraphApiPaging;
}

export interface GraphApiPaging {
  cursors?: {
    after?: string;
    before?: string;
  };
  next?: string;
  previous?: string;
}

export interface GraphPage<T> {
  data: T[];
  paging?: GraphApiPaging;
}

export type BusinessUseCaseUsageType = string;

export interface BusinessUseCaseUsageEntry {
  adsApiAccessTier?: string;
  callCount?: number;
  estimatedMinutesToRegainAccess?: number;
  totalCpuTime?: number;
  totalTime?: number;
  type: BusinessUseCaseUsageType;
}

export type BusinessUseCaseUsage = Record<string, BusinessUseCaseUsageEntry[]>;

export interface MetaGraphResponseMetadata {
  businessUseCaseUsage?: BusinessUseCaseUsage;
  providerVersion?: string;
}

export interface MetaGraphResult<T> {
  data: T;
  metadata: MetaGraphResponseMetadata;
}

export interface PageInfo {
  access_token?: string;
  category?: string;
  fan_count?: number;
  followers_count?: number;
  id: string;
  instagram_business_account?: { id: string };
  link?: string;
  name: string;
}

export interface PageInsightMetric {
  description?: string;
  name: string;
  period: string;
  title?: string;
  values: {
    end_time?: string;
    start_time?: string;
    value: number | Record<string, unknown>;
  }[];
}

/**
 * Current Page-insights metric names accepted by the post-insights endpoint.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/v27.0/page/insights/
 */
export const PAGE_POST_INSIGHT_METRICS = [
  "post_activity_by_action_type",
  "post_clicks",
  "post_clicks_by_type",
  "post_media_view",
  "post_reactions_by_type_total",
  "post_total_media_view_unique",
] as const;

export type PagePostInsightMetricName =
  (typeof PAGE_POST_INSIGHT_METRICS)[number];

export interface PagePostAttachment {
  description?: string;
  media_type?: string;
  target?: {
    id?: string;
    url?: string;
  };
  title?: string;
  type?: string;
  url?: string;
}

export interface PagePost {
  attachments?: {
    data?: PagePostAttachment[];
  };
  created_time: string;
  id: string;
  is_published?: boolean;
  message?: string;
  permalink_url?: string;
  status_type?: string;
}

/**
 * Page-authored and Page-adjacent post collections have intentionally distinct
 * meanings. `feed` is broad, while `published_posts` and `scheduled_posts` are
 * Page-authored lifecycle views.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/page/feed
 * @see https://developers.facebook.com/docs/graph-api/reference/page/published_posts
 * @see https://developers.facebook.com/docs/graph-api/reference/page/scheduled_posts
 */
export const PAGE_POST_COLLECTIONS = [
  "feed",
  "published_posts",
  "scheduled_posts",
] as const;

export type PagePostCollection = (typeof PAGE_POST_COLLECTIONS)[number];

export interface PagePostPublishResult {
  id: string;
}

export interface PagePhotoPublishResult {
  id: string;
  postId?: string;
}

export type InstagramMediaType =
  | "CAROUSEL_ALBUM"
  | "IMAGE"
  | "REELS"
  | "VIDEO"
  | string;

export interface InstagramMedia {
  caption?: string;
  id: string;
  media_type?: InstagramMediaType;
  media_url?: string;
  permalink?: string;
  thumbnail_url?: string;
  timestamp?: string;
}

export type InstagramPublishMediaType =
  | "IMAGE"
  | "REELS"
  | "STORIES"
  | (string & Record<never, never>);

export type InstagramVideoPublishMediaType = "REELS" | "STORIES";

type InstagramMediaContainerStatusCode =
  | "ERROR"
  | "EXPIRED"
  | "FINISHED"
  | "IN_PROGRESS"
  | "PUBLISHED"
  | (string & Record<never, never>);

export interface InstagramMediaPublishResult {
  creationId: string;
  id: string;
}

export interface InstagramMediaContainerResult {
  id: string;
}

/**
 * Public IG User fields available in business-discovery responses.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user
 */
export const INSTAGRAM_BUSINESS_DISCOVERY_FIELDS = [
  "biography",
  "followers_count",
  "id",
  "media_count",
  "username",
  "website",
] as const;

export type InstagramBusinessDiscoveryField =
  (typeof INSTAGRAM_BUSINESS_DISCOVERY_FIELDS)[number];

export interface InstagramBusinessDiscovery {
  biography?: string;
  followers_count?: number;
  id: string;
  media_count?: number;
  username?: string;
  website?: string;
}

export interface InstagramHashtag {
  id: string;
}

export const INSTAGRAM_HASHTAG_MEDIA_COLLECTIONS = ["top", "recent"] as const;

export type InstagramHashtagMediaCollection =
  (typeof INSTAGRAM_HASHTAG_MEDIA_COLLECTIONS)[number];

export const INSTAGRAM_HASHTAG_MEDIA_FIELDS = [
  "caption",
  "children",
  "comments_count",
  "id",
  "like_count",
  "media_type",
  "media_url",
  "permalink",
  "timestamp",
] as const;

export type InstagramHashtagMediaField =
  (typeof INSTAGRAM_HASHTAG_MEDIA_FIELDS)[number];

export const INSTAGRAM_DISCOVERY_MEDIA_TYPES = [
  "CAROUSEL_ALBUM",
  "IMAGE",
  "VIDEO",
] as const;

export type InstagramDiscoveryMediaType =
  (typeof INSTAGRAM_DISCOVERY_MEDIA_TYPES)[number];

export interface InstagramHashtagMedia {
  caption?: string;
  children?: GraphPage<{ id: string }>;
  comments_count?: number;
  id: string;
  like_count?: number;
  media_type?: InstagramDiscoveryMediaType;
  media_url?: string;
  permalink?: string;
  timestamp?: string;
}

export interface InstagramTaggedMedia {
  caption?: string;
  id: string;
  media_type?: InstagramDiscoveryMediaType;
  permalink?: string;
  timestamp?: string;
  username?: string;
}

export interface InstagramMediaContainerStatus {
  error_message?: string;
  id: string;
  status?: string;
  status_code?: InstagramMediaContainerStatusCode;
}

export const INSTAGRAM_INSIGHT_PERIODS = [
  "day",
  "days_28",
  "lifetime",
  "month",
  "total_over_range",
  "week",
] as const;

export type InstagramInsightPeriod = (typeof INSTAGRAM_INSIGHT_PERIODS)[number];

export const INSTAGRAM_MEDIA_INSIGHT_METRICS = [
  "comments",
  "crossposted_views",
  "facebook_views",
  "follows",
  "ig_reels_avg_watch_time",
  "ig_reels_video_view_total_time",
  "likes",
  "link_clicks",
  "navigation",
  "profile_activity",
  "profile_visits",
  "reach",
  "reels_skip_rate",
  "replies",
  "reposts",
  "saved",
  "shares",
  "total_comments",
  "total_interactions",
  "total_likes",
  "total_views",
  "views",
] as const;

export type InstagramMediaInsightMetric =
  (typeof INSTAGRAM_MEDIA_INSIGHT_METRICS)[number];

export const INSTAGRAM_ACCOUNT_INSIGHT_METRICS = [
  "accounts_engaged",
  "comments",
  "engaged_audience_demographics",
  "follower_demographics",
  "follows_and_unfollows",
  "likes",
  "profile_links_taps",
  "reach",
  "replies",
  "reposts",
  "saves",
  "shares",
  "total_interactions",
  "views",
] as const;

export type InstagramAccountInsightMetric =
  (typeof INSTAGRAM_ACCOUNT_INSIGHT_METRICS)[number];

export interface InstagramInsight {
  description?: string;
  id?: string;
  name: string;
  period: string;
  title?: string;
  total_value?: Record<string, unknown>;
  values?: {
    end_time?: string;
    value: unknown;
  }[];
}

/** Facebook Comment fields returned by `listComments`. */
export interface MetaComment {
  can_hide?: boolean;
  can_like?: boolean;
  can_remove?: boolean;
  created_time?: string;
  from?: {
    id?: string;
    name?: string;
    username?: string;
  };
  id: string;
  is_hidden?: boolean;
  like_count?: number;
  message?: string;
  parent?: {
    id?: string;
  };
  permalink_url?: string;
  user_likes?: boolean;
}

const COMMENT_PLATFORMS = ["facebook", "instagram"] as const;

export type CommentPlatform = (typeof COMMENT_PLATFORMS)[number];

export interface CommentMutationResult {
  success: boolean;
}

export interface CommentReplyResult {
  id: string;
}
