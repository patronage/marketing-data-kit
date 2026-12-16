import { MetaSocialApiError } from "./meta-social-api-error.js";
import { DEFAULT_META_GRAPH_API_VERSION } from "./provider-version.js";
import {
  INSTAGRAM_BUSINESS_DISCOVERY_FIELDS,
  INSTAGRAM_DISCOVERY_MEDIA_TYPES,
  INSTAGRAM_HASHTAG_MEDIA_FIELDS,
  PAGE_POST_COLLECTIONS,
} from "./types.js";
import type {
  BusinessUseCaseUsage,
  BusinessUseCaseUsageEntry,
  BusinessUseCaseUsageType,
  CommentMutationResult,
  CommentPlatform,
  CommentReplyResult,
  GraphApiError,
  GraphApiPaging,
  GraphPage,
  GraphApiResponse,
  InstagramAccountInsightMetric,
  InstagramBusinessDiscovery,
  InstagramBusinessDiscoveryField,
  InstagramDiscoveryMediaType,
  InstagramHashtag,
  InstagramHashtagMedia,
  InstagramHashtagMediaCollection,
  InstagramHashtagMediaField,
  InstagramInsight,
  InstagramInsightPeriod,
  InstagramMedia,
  InstagramMediaInsightMetric,
  InstagramMediaContainerResult,
  InstagramMediaContainerStatus,
  InstagramMediaPublishResult,
  InstagramTaggedMedia,
  InstagramVideoPublishMediaType,
  MetaComment,
  MetaGraphResponseMetadata,
  MetaGraphResult,
  PageInfo,
  PageInsightMetric,
  PagePhotoPublishResult,
  PagePost,
  PagePostCollection,
  PagePostInsightMetricName,
  PagePostPublishResult,
} from "./types.js";

const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";
// Same read-retry policy as @patronage/meta-ads: reads retry throttling and
// server errors; writes never retry, so a POST is sent at most once.
const GRAPH_RETRY_BASE_DELAY_MS = 500;
const GRAPH_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_PAGE_FIELDS =
  "id,name,category,fan_count,followers_count,link,access_token,instagram_business_account";
const DEFAULT_PAGE_POST_FIELDS =
  "id,created_time,message,permalink_url,status_type,attachments{media_type,type,target,url,title,description},is_published";
const DEFAULT_PAGE_POST_COLLECTION_FIELDS =
  "id,created_time,message,permalink_url,is_published";
/**
 * Defaults use current Page-insights metrics rather than the deprecated
 * `page_impressions` and `page_fan_adds` metrics.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/v27.0/page/insights/
 * @see https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics
 */
const DEFAULT_PAGE_INSIGHT_METRICS = [
  "page_post_engagements",
  "page_media_view",
  "page_total_media_view_unique",
  "page_follows",
];
const DEFAULT_INSTAGRAM_MEDIA_FIELDS =
  "id,caption,timestamp,permalink,media_type,media_url,thumbnail_url";
const DEFAULT_COMMENT_FIELDS =
  "id,message,created_time,from,is_hidden,like_count,can_hide,can_remove,permalink_url,parent,user_likes";
const DEFAULT_INSTAGRAM_CONTAINER_STATUS_ATTEMPTS = 20;
const DEFAULT_INSTAGRAM_CONTAINER_STATUS_INTERVAL_MS = 3000;

export interface CreateMetaSocialClientOptions {
  accessToken: string;
  apiVersion?: string;
  appSecretProof?: string;
  fetch?: typeof fetch;
  graphBaseUrl?: string;
}

export interface MetaSocialRequestOptions {
  accessToken?: string;
  appSecretProof?: string;
}

export interface GraphRequestOptions extends MetaSocialRequestOptions {
  body?: Record<string, unknown>;
  method?: "DELETE" | "GET" | "POST";
  params?: Record<string, boolean | number | string | undefined>;
}

export interface GetPageInsightsInput extends MetaSocialRequestOptions {
  metrics?: string[];
  pageId: string;
  period?: "day" | "days_28" | "lifetime" | "month" | "week";
  since: string | number;
  until: string | number;
}

export interface GetPagePostsInput extends MetaSocialRequestOptions {
  fields?: string;
  limit?: number;
  pageId: string;
  since?: string;
  until?: string;
}

/**
 * The post-insights endpoint accepts these Page-insights metric names.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/v27.0/post/insights/
 * @see https://developers.facebook.com/docs/graph-api/reference/v27.0/page/insights/
 */
export interface GetPostInsightsInput extends MetaSocialRequestOptions {
  metrics: PagePostInsightMetricName[];
  postId: string;
  since?: number | string;
  until?: number | string;
}

export interface ListPagePostsInput extends MetaSocialRequestOptions {
  after?: string;
  before?: string;
  collection: PagePostCollection;
  limit?: number;
  pageId: string;
  since?: number | string;
  until?: number | string;
}

/**
 * Publishes a text/link post immediately or schedules it on a Page feed.
 * Scheduled posts are normalized to `published=false`.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/page/feed
 */
export interface PublishPagePostInput extends MetaSocialRequestOptions {
  link?: string;
  message?: string;
  pageId: string;
  published?: boolean;
  scheduledPublishTime?: number;
}

/**
 * Publishes a Page photo from a publicly reachable URL.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/page/photos
 */
export interface PublishPagePhotoInput extends MetaSocialRequestOptions {
  altText?: string;
  caption?: string;
  pageId: string;
  published?: boolean;
  temporary?: boolean;
  url: string;
}

export interface GetInstagramMediaInput extends MetaSocialRequestOptions {
  fields?: string;
  instagramUserId: string;
  limit?: number;
}

/** @see https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights */
export interface GetInstagramMediaInsightsInput extends MetaSocialRequestOptions {
  breakdown?: "action_type" | "story_navigation_action_type";
  mediaId: string;
  metrics: InstagramMediaInsightMetric[];
  period?: InstagramInsightPeriod;
}

/**
 * Meta documents the shared period values for account insights, while valid
 * metric/period combinations remain metric-specific and are validated by Meta.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights
 */
export interface GetInstagramAccountInsightsInput extends MetaSocialRequestOptions {
  instagramUserId: string;
  metricType?: "time_series" | "total_value";
  metrics: InstagramAccountInsightMetric[];
  period: InstagramInsightPeriod;
  since?: number | string;
  until?: number | string;
}

/**
 * Reads public profile metadata for another Instagram professional account.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user
 */
export interface GetInstagramBusinessDiscoveryInput extends MetaSocialRequestOptions {
  fields?: InstagramBusinessDiscoveryField[];
  instagramUserId: string;
  username: string;
}

/** @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag-search */
export interface SearchInstagramHashtagInput extends MetaSocialRequestOptions {
  instagramUserId: string;
  query: string;
}

export interface ListInstagramHashtagMediaInput extends MetaSocialRequestOptions {
  after?: string;
  collection: InstagramHashtagMediaCollection;
  fields?: InstagramHashtagMediaField[];
  hashtagId: string;
  instagramUserId: string;
  limit?: number;
}

/** @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/tags */
export interface ListInstagramTaggedMediaInput extends MetaSocialRequestOptions {
  after?: string;
  before?: string;
  instagramUserId: string;
}

/** Lists Facebook Comment fields for a Graph object. */
export interface ListCommentsInput extends MetaSocialRequestOptions {
  fields?: string;
  filter?: "stream" | "toplevel";
  maxResults?: number;
  objectId: string;
  order?: "chronological" | "reverse_chronological";
  pageSize?: number;
  since?: number | string;
}

/** Hides or unhides a Facebook Comment using `is_hidden`. */
export interface ModerateCommentInput extends MetaSocialRequestOptions {
  commentId: string;
  hidden: boolean;
}

/**
 * Facebook replies use the comment object's `/comments` edge; Instagram
 * replies use `/replies`.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/object/comments
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies
 */
export interface ReplyToCommentInput extends MetaSocialRequestOptions {
  commentId: string;
  message: string;
  platform: CommentPlatform;
}

/**
 * Deletes a Facebook or Instagram comment by Graph object ID.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/comment
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment
 */
export interface DeleteCommentInput extends MetaSocialRequestOptions {
  commentId: string;
}

export type PublishInstagramMediaInput =
  | PublishInstagramCarouselInput
  | PublishInstagramImageInput
  | PublishInstagramVideoInput;

export type CreateInstagramCarouselItemInput =
  | CreateInstagramCarouselImageInput
  | CreateInstagramCarouselVideoInput;

/**
 * Creates an image child container for a carousel parent.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/content-publishing
 */
export interface CreateInstagramCarouselImageInput extends MetaSocialRequestOptions {
  imageUrl: string;
  instagramUserId: string;
  videoUrl?: never;
}

/**
 * Creates a video child container for a carousel parent.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/content-publishing
 */
export interface CreateInstagramCarouselVideoInput extends MetaSocialRequestOptions {
  imageUrl?: never;
  instagramUserId: string;
  videoUrl: string;
}

/**
 * Publishes a carousel parent from child media container IDs.
 *
 * @see https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
 */
export interface PublishInstagramCarouselInput extends MetaSocialRequestOptions {
  caption?: string;
  children: string[];
  imageUrl?: never;
  instagramUserId: string;
  maxStatusPollAttempts?: number;
  mediaType: "CAROUSEL";
  statusPollIntervalMs?: number;
  videoUrl?: never;
}

interface PublishInstagramImageInput extends MetaSocialRequestOptions {
  caption?: string;
  imageUrl: string;
  instagramUserId: string;
  maxStatusPollAttempts?: never;
  mediaType?: "IMAGE";
  statusPollIntervalMs?: never;
  videoUrl?: never;
}

interface PublishInstagramVideoInput extends MetaSocialRequestOptions {
  caption?: string;
  imageUrl?: never;
  instagramUserId: string;
  maxStatusPollAttempts?: number;
  mediaType: InstagramVideoPublishMediaType;
  statusPollIntervalMs?: number;
  videoUrl: string;
}

export interface MetaSocialClient {
  createInstagramCarouselItem: (
    input: CreateInstagramCarouselItemInput
  ) => Promise<InstagramMediaContainerResult>;
  deleteComment: (input: DeleteCommentInput) => Promise<CommentMutationResult>;
  getInstagramBusinessDiscovery: (
    input: GetInstagramBusinessDiscoveryInput
  ) => Promise<InstagramBusinessDiscovery>;
  getInstagramAccountInsights: (
    input: GetInstagramAccountInsightsInput
  ) => Promise<InstagramInsight[]>;
  getInstagramMedia: (
    input: GetInstagramMediaInput
  ) => Promise<InstagramMedia[]>;
  getInstagramMediaInsights: (
    input: GetInstagramMediaInsightsInput
  ) => Promise<InstagramInsight[]>;
  getPageInsights: (
    input: GetPageInsightsInput
  ) => Promise<PageInsightMetric[]>;
  getPagePosts: (input: GetPagePostsInput) => Promise<PagePost[]>;
  getPostInsights: (
    input: GetPostInsightsInput
  ) => Promise<PageInsightMetric[]>;
  hideComment: (
    input: Omit<ModerateCommentInput, "hidden">
  ) => Promise<{ success: boolean }>;
  listComments: (input: ListCommentsInput) => Promise<MetaComment[]>;
  listInstagramHashtagMedia: (
    input: ListInstagramHashtagMediaInput
  ) => Promise<GraphPage<InstagramHashtagMedia>>;
  listInstagramTaggedMedia: (
    input: ListInstagramTaggedMediaInput
  ) => Promise<GraphPage<InstagramTaggedMedia>>;
  listManagedPages: (options?: MetaSocialRequestOptions) => Promise<PageInfo[]>;
  listPagePosts: (input: ListPagePostsInput) => Promise<GraphPage<PagePost>>;
  moderateComment: (
    input: ModerateCommentInput
  ) => Promise<{ success: boolean }>;
  publishPagePost: (
    input: PublishPagePostInput
  ) => Promise<PagePostPublishResult>;
  publishInstagramMedia: (
    input: PublishInstagramMediaInput
  ) => Promise<InstagramMediaPublishResult>;
  publishPagePhoto: (
    input: PublishPagePhotoInput
  ) => Promise<PagePhotoPublishResult>;
  request: <T>(path: string, options?: GraphRequestOptions) => Promise<T>;
  requestWithMetadata: <T>(
    path: string,
    options?: GraphRequestOptions
  ) => Promise<MetaGraphResult<T>>;
  replyToComment: (input: ReplyToCommentInput) => Promise<CommentReplyResult>;
  searchInstagramHashtag: (
    input: SearchInstagramHashtagInput
  ) => Promise<InstagramHashtag[]>;
}

class FetchMetaSocialClient implements MetaSocialClient {
  private readonly accessToken: string;
  private readonly apiVersion: string;
  private readonly appSecretProof: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly graphBaseUrl: string;

  constructor(options: CreateMetaSocialClientOptions) {
    if (!options.accessToken.trim()) {
      throw new Error("Meta accessToken is required.");
    }

    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (!fetchImpl) {
      throw new Error("A fetch implementation is required.");
    }

    this.accessToken = options.accessToken;
    this.apiVersion = options.apiVersion ?? DEFAULT_META_GRAPH_API_VERSION;
    this.appSecretProof = options.appSecretProof;
    this.fetchImpl = fetchImpl;
    this.graphBaseUrl = options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL;
  }

  async request<T>(
    path: string,
    options: GraphRequestOptions = {}
  ): Promise<T> {
    const result = await this.requestWithMetadata<T>(path, options);
    return result.data;
  }

  async requestWithMetadata<T>(
    path: string,
    options: GraphRequestOptions = {}
  ): Promise<MetaGraphResult<T>> {
    const method = options.method ?? "GET";
    const url = this.buildUrl(path, options, method !== "POST");
    if (options.body && method !== "POST") {
      throw new Error("Meta Social request bodies require POST.");
    }
    const body = buildRequestBody(
      method === "POST"
        ? {
            ...options.body,
            ...this.requestAuthentication(options),
          }
        : undefined
    );
    const { json, response } = await this.fetchGraphJson<T>(url, {
      body,
      headers: body
        ? { "content-type": "application/x-www-form-urlencoded" }
        : undefined,
      method,
    });

    const metadata: MetaGraphResponseMetadata = {};
    const providerVersion = response.headers.get("facebook-api-version");
    if (providerVersion) {
      metadata.providerVersion = providerVersion;
    }
    const businessUseCaseUsage = parseBusinessUseCaseUsageHeader(
      response.headers.get("x-business-use-case-usage")
    );
    if (businessUseCaseUsage) {
      metadata.businessUseCaseUsage = businessUseCaseUsage;
    }

    return { data: json, metadata };
  }

  async getInstagramBusinessDiscovery(
    input: GetInstagramBusinessDiscoveryInput
  ): Promise<InstagramBusinessDiscovery> {
    assertGraphObjectId(
      input.instagramUserId,
      "Instagram business discovery user ID"
    );
    if (!/^[A-Za-z0-9._]+$/u.test(input.username)) {
      throw new Error("Instagram business discovery username is invalid.");
    }
    const fields = input.fields ?? [...INSTAGRAM_BUSINESS_DISCOVERY_FIELDS];
    if (fields.length === 0) {
      throw new Error(
        "Instagram business discovery requires at least one field."
      );
    }
    const selectedFields = [...new Set(["id", ...fields])];
    const response = await this.request<unknown>(`/${input.instagramUserId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: {
        fields: `business_discovery.username(${input.username}){${selectedFields.join(",")}}`,
      },
    });

    return parseInstagramBusinessDiscovery(response);
  }

  async searchInstagramHashtag(
    input: SearchInstagramHashtagInput
  ): Promise<InstagramHashtag[]> {
    assertGraphObjectId(
      input.instagramUserId,
      "Instagram hashtag search user ID"
    );
    if (!input.query.trim()) {
      throw new Error("Instagram hashtag search query is required.");
    }
    const response = await this.request<unknown>("/ig_hashtag_search", {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: {
        q: input.query,
        user_id: input.instagramUserId,
      },
    });

    return parseInstagramHashtagSearch(response);
  }

  async listInstagramHashtagMedia(
    input: ListInstagramHashtagMediaInput
  ): Promise<GraphPage<InstagramHashtagMedia>> {
    assertInstagramHashtagMediaInput(input);
    const fields = input.fields ?? [...INSTAGRAM_HASHTAG_MEDIA_FIELDS];
    if (fields.length === 0) {
      throw new Error("Instagram hashtag media requires at least one field.");
    }
    const selectedFields = [...new Set(["id", ...fields])];
    const edge = input.collection === "top" ? "top_media" : "recent_media";
    const response = await this.request<unknown>(
      `/${input.hashtagId}/${edge}`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          after: input.after,
          fields: selectedFields.join(","),
          limit: input.limit,
          user_id: input.instagramUserId,
        },
      }
    );

    return parseInstagramHashtagMediaPage(response);
  }

  async listInstagramTaggedMedia(
    input: ListInstagramTaggedMediaInput
  ): Promise<GraphPage<InstagramTaggedMedia>> {
    assertGraphObjectId(
      input.instagramUserId,
      "Instagram tagged media user ID"
    );
    const response = await this.request<unknown>(
      `/${input.instagramUserId}/tags`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          after: input.after,
          before: input.before,
          fields: "id,caption,media_type,permalink,timestamp,username",
        },
      }
    );

    return parseInstagramTaggedMediaPage(response);
  }

  async replyToComment(
    input: ReplyToCommentInput
  ): Promise<CommentReplyResult> {
    assertGraphObjectId(input.commentId, "Comment ID");
    if (!input.message.trim()) {
      throw new Error("Comment reply message is required.");
    }
    const edge = input.platform === "instagram" ? "replies" : "comments";
    const response = await this.request<unknown>(
      `/${input.commentId}/${edge}`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: { message: input.message },
        method: "POST",
      }
    );
    return { id: readResponseId(response, "comment reply") };
  }

  async deleteComment(
    input: DeleteCommentInput
  ): Promise<CommentMutationResult> {
    assertGraphObjectId(input.commentId, "Comment ID");
    const response = await this.request<unknown>(`/${input.commentId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      method: "DELETE",
    });
    return readMutationResult(response, "comment delete");
  }

  listManagedPages(
    options: MetaSocialRequestOptions = {}
  ): Promise<PageInfo[]> {
    return this.requestPaginated<PageInfo>("/me/accounts", {
      ...options,
      params: { fields: DEFAULT_PAGE_FIELDS },
    });
  }

  async getPageInsights(
    input: GetPageInsightsInput
  ): Promise<PageInsightMetric[]> {
    assertGraphObjectId(input.pageId, "Page ID");
    const result = await this.request<GraphApiResponse<PageInsightMetric[]>>(
      `/${input.pageId}/insights`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          metric: (input.metrics ?? DEFAULT_PAGE_INSIGHT_METRICS).join(","),
          period: input.period ?? "day",
          since: input.since,
          until: input.until,
        },
      }
    );

    return result.data ?? [];
  }

  async getPagePosts(input: GetPagePostsInput): Promise<PagePost[]> {
    assertGraphObjectId(input.pageId, "Page ID");
    const result = await this.request<GraphApiResponse<PagePost[]>>(
      `/${input.pageId}/posts`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields ?? DEFAULT_PAGE_POST_FIELDS,
          limit: input.limit ?? 10,
          since: input.since,
          until: input.until,
        },
      }
    );

    return result.data ?? [];
  }

  async getPostInsights(
    input: GetPostInsightsInput
  ): Promise<PageInsightMetric[]> {
    assertGraphObjectId(input.postId, "Page post ID");
    if (input.metrics.length === 0) {
      throw new Error("Page post insights require at least one metric.");
    }
    const response = await this.request<unknown>(`/${input.postId}/insights`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: {
        metric: input.metrics.join(","),
        period: "lifetime",
        since: input.since,
        until: input.until,
      },
    });

    return parsePageInsightMetrics(response, "Page post insights");
  }

  async listPagePosts(input: ListPagePostsInput): Promise<GraphPage<PagePost>> {
    assertGraphObjectId(input.pageId, "Page ID");
    assertPagePostCollection(input.collection);
    const response = await this.request<unknown>(
      `/${input.pageId}/${input.collection}`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          after: input.after,
          before: input.before,
          fields: DEFAULT_PAGE_POST_COLLECTION_FIELDS,
          limit: input.limit ?? 25,
          since: input.since,
          until: input.until,
        },
      }
    );

    return parsePagePostPage(response);
  }

  async publishPagePost(
    input: PublishPagePostInput
  ): Promise<PagePostPublishResult> {
    assertGraphObjectId(input.pageId, "Page ID");
    assertPagePostPublishInput(input);
    const isScheduled = input.scheduledPublishTime !== undefined;
    const response = await this.request<unknown>(`/${input.pageId}/feed`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: {
        link: input.link,
        message: input.message,
        published: isScheduled ? false : input.published,
        scheduled_publish_time: input.scheduledPublishTime,
      },
      method: "POST",
    });

    return { id: readResponseId(response, "Page post publish") };
  }

  async publishPagePhoto(
    input: PublishPagePhotoInput
  ): Promise<PagePhotoPublishResult> {
    assertGraphObjectId(input.pageId, "Page ID");
    if (!input.url.trim()) {
      throw new Error("Page photo publish requires a URL.");
    }
    const response = await this.request<unknown>(`/${input.pageId}/photos`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: {
        alt_text_custom: input.altText,
        caption: input.caption,
        published: input.published,
        temporary: input.temporary,
        url: input.url,
      },
      method: "POST",
    });

    return parsePagePhotoPublishResult(response);
  }

  async getInstagramMedia(
    input: GetInstagramMediaInput
  ): Promise<InstagramMedia[]> {
    assertGraphObjectId(input.instagramUserId, "Instagram user ID");
    const result = await this.request<GraphApiResponse<InstagramMedia[]>>(
      `/${input.instagramUserId}/media`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields ?? DEFAULT_INSTAGRAM_MEDIA_FIELDS,
          limit: input.limit ?? 10,
        },
      }
    );

    return (result.data ?? []).map((media) => {
      if (!media.permalink) {
        return media;
      }
      return {
        ...media,
        permalink: normalizePermalink(media.permalink),
      };
    });
  }

  async getInstagramMediaInsights(
    input: GetInstagramMediaInsightsInput
  ): Promise<InstagramInsight[]> {
    assertGraphObjectId(input.mediaId, "Instagram media ID");
    assertInsightMetrics(input.metrics);
    const response = await this.request<unknown>(`/${input.mediaId}/insights`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: {
        breakdown: input.breakdown,
        metric: input.metrics.join(","),
        period: input.period,
      },
    });
    return parseInstagramInsights(response);
  }

  async getInstagramAccountInsights(
    input: GetInstagramAccountInsightsInput
  ): Promise<InstagramInsight[]> {
    assertGraphObjectId(input.instagramUserId, "Instagram user ID");
    assertInsightMetrics(input.metrics);
    const response = await this.request<unknown>(
      `/${input.instagramUserId}/insights`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          metric: input.metrics.join(","),
          metric_type: input.metricType,
          period: input.period,
          since: input.since,
          until: input.until,
        },
      }
    );
    return parseInstagramInsights(response);
  }

  listComments(input: ListCommentsInput): Promise<MetaComment[]> {
    assertGraphObjectId(input.objectId, "Comment object ID");
    return this.requestAllPages<MetaComment>(
      `/${input.objectId}/comments`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields ?? DEFAULT_COMMENT_FIELDS,
          filter: input.filter,
          limit: input.pageSize ?? 100,
          order: input.order,
          since: input.since,
        },
      },
      { maxResults: input.maxResults }
    );
  }

  async moderateComment(
    input: ModerateCommentInput
  ): Promise<{ success: boolean }> {
    assertGraphObjectId(input.commentId, "Comment ID");
    const response = await this.request<unknown>(`/${input.commentId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: { is_hidden: input.hidden },
      method: "POST",
    });
    return readMutationResult(response, "comment moderation");
  }

  hideComment(
    input: Omit<ModerateCommentInput, "hidden">
  ): Promise<{ success: boolean }> {
    return this.moderateComment({ ...input, hidden: true });
  }

  async createInstagramCarouselItem(
    input: CreateInstagramCarouselItemInput
  ): Promise<InstagramMediaContainerResult> {
    assertGraphObjectId(input.instagramUserId, "Instagram user ID");
    assertInstagramCarouselItemInput(input);
    const response = await this.request<unknown>(
      `/${input.instagramUserId}/media`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: {
          image_url: input.imageUrl,
          is_carousel_item: true,
          media_type: input.videoUrl ? "VIDEO" : undefined,
          video_url: input.videoUrl,
        },
        method: "POST",
      }
    );

    return { id: readResponseId(response, "Instagram carousel item") };
  }

  async publishInstagramMedia(
    input: PublishInstagramMediaInput
  ): Promise<InstagramMediaPublishResult> {
    assertGraphObjectId(input.instagramUserId, "Instagram user ID");
    assertInstagramPublishInput(input);

    const creation = await this.request<{ id: string }>(
      `/${input.instagramUserId}/media`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: {
          caption: input.caption,
          children:
            input.mediaType === "CAROUSEL"
              ? input.children.join(",")
              : undefined,
          image_url: input.imageUrl,
          media_type: input.mediaType,
          video_url: input.videoUrl,
        },
        method: "POST",
      }
    );

    if (input.videoUrl || input.mediaType === "CAROUSEL") {
      await this.waitForInstagramContainer(input, creation.id);
    }

    const published = await this.request<{ id: string }>(
      `/${input.instagramUserId}/media_publish`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: {
          creation_id: creation.id,
        },
        method: "POST",
      }
    );

    return {
      creationId: creation.id,
      id: published.id,
    };
  }

  private async waitForInstagramContainer(
    input: MetaSocialRequestOptions & {
      maxStatusPollAttempts?: number;
      statusPollIntervalMs?: number;
    },
    creationId: string
  ): Promise<void> {
    const attempts =
      input.maxStatusPollAttempts ??
      DEFAULT_INSTAGRAM_CONTAINER_STATUS_ATTEMPTS;
    const intervalMs =
      input.statusPollIntervalMs ??
      DEFAULT_INSTAGRAM_CONTAINER_STATUS_INTERVAL_MS;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each status poll depends on the prior container state (#507).
      const status = await this.request<InstagramMediaContainerStatus>(
        `/${creationId}`,
        {
          accessToken: input.accessToken,
          appSecretProof: input.appSecretProof,
          params: { fields: "id,status,status_code" },
        }
      );

      if (status.status_code === "FINISHED") {
        return;
      }

      if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
        throw new Error(
          `Instagram media container ${creationId} failed with status ${status.status_code}.`
        );
      }

      if (attempt < attempts) {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- polling delay must complete before the next status request (#507).
        await delay(intervalMs);
      }
    }

    throw new Error(
      `Instagram media container ${creationId} was not ready after ${attempts} status checks.`
    );
  }

  private buildUrl(
    path: string,
    options: GraphRequestOptions,
    includeAuthentication = true
  ): URL {
    const url = new URL(`${this.graphBaseUrl}/${this.apiVersion}${path}`);
    if (includeAuthentication) {
      for (const [key, value] of Object.entries(
        this.requestAuthentication(options)
      )) {
        url.searchParams.set(key, value);
      }
    }

    for (const [key, value] of Object.entries(options.params ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  private requestAuthentication(options: MetaSocialRequestOptions): {
    access_token: string;
    appsecret_proof?: string;
  } {
    // Secure Requests documents appsecret_proof. POST requests carry these
    // fields in their form body; Meta's official SDK transports encode DELETE
    // parameters in the query string.
    // https://developers.facebook.com/docs/graph-api/guides/secure-requests
    // https://github.com/facebook/facebook-python-business-sdk/blob/25.0.3/facebook_business/api.py
    const accessToken = options.accessToken ?? this.accessToken;
    const authentication: {
      access_token: string;
      appsecret_proof?: string;
    } = {
      access_token: accessToken,
    };
    const appSecretProof =
      options.appSecretProof ??
      (accessToken === this.accessToken ? this.appSecretProof : undefined);
    if (appSecretProof) {
      authentication.appsecret_proof = appSecretProof;
    }
    return authentication;
  }

  private async requestPaginated<T>(
    path: string,
    options: GraphRequestOptions = {}
  ): Promise<T[]> {
    const all: T[] = [];
    let nextUrl: string | undefined = this.buildUrl(path, options).toString();
    const limit =
      options.params?.limit === undefined
        ? Number.POSITIVE_INFINITY
        : Number(options.params.limit);

    while (nextUrl) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the next request depends on the prior page cursor or mutation result (#507).
      const page: { json: GraphApiResponse<T[]> } = await this.fetchGraphJson<
        GraphApiResponse<T[]>
      >(new URL(nextUrl), { method: options.method ?? "GET" });
      const graphResponse = page.json;

      if (graphResponse.data) {
        all.push(...graphResponse.data);
      }

      if (all.length >= limit) {
        return all.slice(0, limit);
      }

      nextUrl = graphResponse.paging?.next
        ? this.buildNextPageUrl(graphResponse.paging.next, options).toString()
        : undefined;
    }

    return all;
  }

  private async requestAllPages<T>(
    path: string,
    options: GraphRequestOptions = {},
    pagination: { maxResults?: number } = {}
  ): Promise<T[]> {
    const all: T[] = [];
    let nextUrl: string | undefined = this.buildUrl(path, options).toString();

    while (nextUrl) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the next request depends on the prior page cursor (#507).
      const page: { json: GraphApiResponse<T[]> } = await this.fetchGraphJson<
        GraphApiResponse<T[]>
      >(new URL(nextUrl), { method: options.method ?? "GET" });
      const graphResponse = page.json;

      if (graphResponse.data) {
        all.push(...graphResponse.data);
      }

      if (
        pagination.maxResults !== undefined &&
        all.length >= pagination.maxResults
      ) {
        return all.slice(0, pagination.maxResults);
      }

      nextUrl = graphResponse.paging?.next
        ? this.buildNextPageUrl(graphResponse.paging.next, options).toString()
        : undefined;
    }

    return all;
  }

  /**
   * The single Graph transport for this client. Reads retry HTTP 429 and 5xx
   * up to GRAPH_RETRY_MAX_ATTEMPTS, honouring Retry-After. Writes are sent once
   * and never retried, because Meta may have applied a write that returned an
   * error status.
   */
  private async fetchGraphJson<T>(
    url: URL,
    init: RequestInit
  ): Promise<{ json: T; response: Response }> {
    const method = (init.method ?? "GET").toUpperCase();
    const maxAttempts =
      method === "GET" || method === "HEAD" ? GRAPH_RETRY_MAX_ATTEMPTS : 1;

    for (let attempt = 1; ; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- retries are sequential and depend on the prior response.
      const response = await this.fetchImpl(url, init);
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the retry decision needs the parsed body.
      const json = await readJsonResponse(response);

      if (isRetryableGraphStatus(response.status) && attempt < maxAttempts) {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- backoff must finish before the next attempt.
        await delay(resolveGraphRetryDelayMs(response, attempt));
        continue;
      }

      if (isGraphApiErrorResponse<T>(json)) {
        throw new MetaSocialApiError(json.error);
      }

      if (!response.ok) {
        throw new MetaSocialApiError({
          code: response.status,
          message: `Meta Graph API request failed: HTTP ${response.status}`,
          type: "HTTPError",
        });
      }
      if (json === undefined) {
        throw new TypeError(
          "Meta Graph API returned an invalid JSON response."
        );
      }

      return { json: json as T, response };
    }
  }

  private buildNextPageUrl(
    nextUrl: string,
    options: MetaSocialRequestOptions
  ): URL {
    const url = new URL(nextUrl);
    // Graph API uses graph.facebook.com; reject an unexpected paging origin
    // before adding caller credentials.
    // https://developers.facebook.com/docs/graph-api/overview/
    if (url.origin !== new URL(this.graphBaseUrl).origin) {
      throw new Error(
        "Meta Graph API returned a paging URL with an invalid origin."
      );
    }
    const authentication = this.requestAuthentication(options);
    url.searchParams.set("access_token", authentication.access_token);
    if (authentication.appsecret_proof) {
      url.searchParams.set("appsecret_proof", authentication.appsecret_proof);
    } else {
      url.searchParams.delete("appsecret_proof");
    }

    return url;
  }
}

export function createMetaSocialClient(
  options: CreateMetaSocialClientOptions
): MetaSocialClient {
  return new FetchMetaSocialClient(options);
}

function isGraphApiErrorResponse<T>(
  json: unknown
): json is GraphApiResponse<T> & { error: GraphApiError } {
  return (
    isRecord(json) &&
    isRecord(json.error) &&
    typeof json.error.message === "string"
  );
}

function isRetryableGraphStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function resolveGraphRetryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000;
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.max(0, retryAt - Date.now());
    }
  }

  return GRAPH_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
}

async function readJsonResponse(
  response: Response
): Promise<unknown | undefined> {
  // Meta documents a JSON Graph error envelope. Returning undefined for a
  // non-JSON body is a package fallback so callers still receive a typed HTTP
  // error rather than a JSON parsing failure.
  // https://developers.facebook.com/docs/graph-api/guides/error-handling
  const text = await response.text();
  if (!text.trim()) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function assertInsightMetrics(metrics: readonly string[]): void {
  if (metrics.length === 0) {
    throw new Error("At least one Instagram insight metric is required.");
  }
}

function parseInstagramInsights(value: unknown): InstagramInsight[] {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram insights response."
    );
  }
  return value.data.map(parseInstagramInsight);
}

function parseInstagramBusinessDiscovery(
  value: unknown
): InstagramBusinessDiscovery {
  if (!isRecord(value) || !isRecord(value.business_discovery)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram business discovery response."
    );
  }
  const discovery = value.business_discovery;
  const result: InstagramBusinessDiscovery = {
    id: readRequiredString(discovery, "id", "Instagram business discovery"),
  };
  const biography = readOptionalString(
    discovery,
    "biography",
    "Instagram business discovery"
  );
  const followersCount = readOptionalNumber(
    discovery,
    "followers_count",
    "Instagram business discovery"
  );
  const mediaCount = readOptionalNumber(
    discovery,
    "media_count",
    "Instagram business discovery"
  );
  const username = readOptionalString(
    discovery,
    "username",
    "Instagram business discovery"
  );
  const website = readOptionalString(
    discovery,
    "website",
    "Instagram business discovery"
  );
  if (biography !== undefined) {
    result.biography = biography;
  }
  if (followersCount !== undefined) {
    result.followers_count = followersCount;
  }
  if (mediaCount !== undefined) {
    result.media_count = mediaCount;
  }
  if (username !== undefined) {
    result.username = username;
  }
  if (website !== undefined) {
    result.website = website;
  }
  return result;
}

function parseInstagramHashtagSearch(value: unknown): InstagramHashtag[] {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram hashtag search response."
    );
  }
  return value.data.map((hashtag) => {
    if (!isRecord(hashtag)) {
      throw new TypeError(
        "Meta Graph API returned an invalid Instagram hashtag."
      );
    }
    return {
      id: readRequiredString(hashtag, "id", "Instagram hashtag"),
    };
  });
}

function assertInstagramHashtagMediaInput(
  input: ListInstagramHashtagMediaInput
): void {
  assertGraphObjectId(input.hashtagId, "Instagram hashtag ID");
  assertGraphObjectId(input.instagramUserId, "Instagram user ID");
  if (input.collection !== "top" && input.collection !== "recent") {
    throw new Error("Instagram hashtag media collection is invalid.");
  }
  if (
    input.limit !== undefined &&
    (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 50)
  ) {
    throw new Error("Instagram hashtag media limit must be between 1 and 50.");
  }
}

function assertPagePostCollection(value: string): void {
  if (!PAGE_POST_COLLECTIONS.some((collection) => collection === value)) {
    throw new Error("Page post collection is invalid.");
  }
}

function parseInstagramHashtagMediaPage(
  value: unknown
): GraphPage<InstagramHashtagMedia> {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram hashtag media response."
    );
  }
  const page: GraphPage<InstagramHashtagMedia> = {
    data: value.data.map(parseInstagramHashtagMedia),
  };
  const paging = parseGraphApiPaging(value.paging);
  if (paging) {
    page.paging = paging;
  }
  return page;
}

function parseInstagramHashtagMedia(value: unknown): InstagramHashtagMedia {
  if (!isRecord(value)) {
    throw new TypeError(
      "Meta Graph API returned invalid Instagram hashtag media."
    );
  }
  const media: InstagramHashtagMedia = {
    id: readRequiredString(value, "id", "Instagram hashtag media"),
  };
  for (const field of [
    "caption",
    "media_url",
    "permalink",
    "timestamp",
  ] as const) {
    const fieldValue = readOptionalString(
      value,
      field,
      "Instagram hashtag media"
    );
    if (fieldValue !== undefined) {
      media[field] = fieldValue;
    }
  }
  for (const field of ["comments_count", "like_count"] as const) {
    const fieldValue = readOptionalNumber(
      value,
      field,
      "Instagram hashtag media"
    );
    if (fieldValue !== undefined) {
      media[field] = fieldValue;
    }
  }
  const mediaType = readOptionalString(
    value,
    "media_type",
    "Instagram hashtag media"
  );
  if (mediaType !== undefined) {
    if (!isInstagramDiscoveryMediaType(mediaType)) {
      throw new TypeError(
        "Meta Graph API returned invalid Instagram hashtag media media_type."
      );
    }
    media.media_type = mediaType;
  }
  if (value.children !== undefined) {
    media.children = parseInstagramHashtagChildren(value.children);
  }
  return media;
}

function isInstagramDiscoveryMediaType(
  value: string
): value is InstagramDiscoveryMediaType {
  return INSTAGRAM_DISCOVERY_MEDIA_TYPES.some((type) => type === value);
}

function parseInstagramHashtagChildren(
  value: unknown
): GraphPage<{ id: string }> {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned invalid Instagram hashtag media children."
    );
  }
  const page: GraphPage<{ id: string }> = {
    data: value.data.map((child) => {
      if (!isRecord(child)) {
        throw new TypeError(
          "Meta Graph API returned invalid Instagram hashtag media child."
        );
      }
      return {
        id: readRequiredString(child, "id", "Instagram hashtag media child"),
      };
    }),
  };
  const paging = parseGraphApiPaging(value.paging);
  if (paging) {
    page.paging = paging;
  }
  return page;
}

function parseInstagramTaggedMediaPage(
  value: unknown
): GraphPage<InstagramTaggedMedia> {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram tagged media response."
    );
  }
  const page: GraphPage<InstagramTaggedMedia> = {
    data: value.data.map(parseInstagramTaggedMedia),
  };
  const paging = parseGraphApiPaging(value.paging);
  if (paging) {
    page.paging = paging;
  }
  return page;
}

function parseInstagramTaggedMedia(value: unknown): InstagramTaggedMedia {
  if (!isRecord(value)) {
    throw new TypeError(
      "Meta Graph API returned invalid Instagram tagged media."
    );
  }
  const media: InstagramTaggedMedia = {
    id: readRequiredString(value, "id", "Instagram tagged media"),
  };
  for (const field of [
    "caption",
    "permalink",
    "timestamp",
    "username",
  ] as const) {
    const fieldValue = readOptionalString(
      value,
      field,
      "Instagram tagged media"
    );
    if (fieldValue !== undefined) {
      media[field] = fieldValue;
    }
  }
  const mediaType = readOptionalString(
    value,
    "media_type",
    "Instagram tagged media"
  );
  if (mediaType !== undefined) {
    if (!isInstagramDiscoveryMediaType(mediaType)) {
      throw new TypeError(
        "Meta Graph API returned invalid Instagram tagged media media_type."
      );
    }
    media.media_type = mediaType;
  }
  return media;
}

function parseInstagramInsight(value: unknown): InstagramInsight {
  if (!isRecord(value)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram insight."
    );
  }
  const insight: InstagramInsight = {
    name: readRequiredString(value, "name", "Instagram insight"),
    period: readRequiredString(value, "period", "Instagram insight"),
  };
  for (const field of ["description", "id", "title"] as const) {
    const fieldValue = readOptionalString(value, field, "Instagram insight");
    if (fieldValue !== undefined) {
      insight[field] = fieldValue;
    }
  }
  if (value.total_value !== undefined) {
    if (!isRecord(value.total_value)) {
      throw new TypeError(
        "Meta Graph API returned invalid Instagram insight total_value."
      );
    }
    insight.total_value = value.total_value;
  }
  if (value.values !== undefined) {
    if (!Array.isArray(value.values)) {
      throw new TypeError(
        "Meta Graph API returned invalid Instagram insight values."
      );
    }
    insight.values = value.values.map(parseInstagramInsightValue);
  }
  return insight;
}

function parseInstagramInsightValue(value: unknown): {
  end_time?: string;
  value: unknown;
} {
  if (!isRecord(value) || !("value" in value)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Instagram insight value."
    );
  }
  const result: { end_time?: string; value: unknown } = {
    value: value.value,
  };
  const endTime = readOptionalString(value, "end_time", "Instagram insight");
  if (endTime !== undefined) {
    result.end_time = endTime;
  }
  return result;
}

function parsePagePostPage(value: unknown): GraphPage<PagePost> {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Page post collection response."
    );
  }

  const paging = parseGraphApiPaging(value.paging);
  const page: GraphPage<PagePost> = {
    data: value.data.map(parsePagePost),
  };
  if (paging) {
    page.paging = paging;
  }
  return page;
}

function parsePageInsightMetrics(
  value: unknown,
  scope: string
): PageInsightMetric[] {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new TypeError(
      `Meta Graph API returned an invalid ${scope} response.`
    );
  }
  return value.data.map((metric) => parsePageInsightMetric(metric, scope));
}

function parsePageInsightMetric(
  value: unknown,
  scope: string
): PageInsightMetric {
  if (!isRecord(value) || !Array.isArray(value.values)) {
    throw new TypeError(`Meta Graph API returned an invalid ${scope} metric.`);
  }
  const metric: PageInsightMetric = {
    name: readRequiredString(value, "name", scope),
    period: readRequiredString(value, "period", scope),
    values: value.values.map((insightValue) =>
      parsePageInsightValue(insightValue, scope)
    ),
  };
  const description = readOptionalString(value, "description", scope);
  const title = readOptionalString(value, "title", scope);
  if (description !== undefined) {
    metric.description = description;
  }
  if (title !== undefined) {
    metric.title = title;
  }
  return metric;
}

function parsePageInsightValue(
  value: unknown,
  scope: string
): PageInsightMetric["values"][number] {
  if (!isRecord(value)) {
    throw new TypeError(`Meta Graph API returned an invalid ${scope} value.`);
  }
  const metricValue = value.value;
  if (typeof metricValue !== "number" && !isRecord(metricValue)) {
    throw new TypeError(`Meta Graph API returned an invalid ${scope} value.`);
  }
  const result: PageInsightMetric["values"][number] = { value: metricValue };
  const endTime = readOptionalString(value, "end_time", scope);
  const startTime = readOptionalString(value, "start_time", scope);
  if (endTime !== undefined) {
    result.end_time = endTime;
  }
  if (startTime !== undefined) {
    result.start_time = startTime;
  }
  return result;
}

function assertPagePostPublishInput(input: PublishPagePostInput): void {
  if (!input.message?.trim() && !input.link?.trim()) {
    throw new Error("Page post publish requires a message or link.");
  }
  if (input.scheduledPublishTime !== undefined) {
    const now = Math.floor(Date.now() / 1000);
    const minimum = now + 10 * 60;
    const maximum = now + 75 * 24 * 60 * 60;
    if (
      !Number.isSafeInteger(input.scheduledPublishTime) ||
      input.scheduledPublishTime < minimum ||
      input.scheduledPublishTime > maximum
    ) {
      throw new Error(
        "Page scheduledPublishTime must be between 10 minutes and 75 days from now."
      );
    }
  }
  if (input.scheduledPublishTime !== undefined && input.published === true) {
    throw new Error("A scheduled Page post cannot set published to true.");
  }
}

function readResponseId(value: unknown, scope: string): string {
  if (!isRecord(value)) {
    throw new TypeError(
      `Meta Graph API returned an invalid ${scope} response.`
    );
  }
  return readRequiredString(value, "id", scope);
}

function parsePagePhotoPublishResult(value: unknown): PagePhotoPublishResult {
  if (!isRecord(value)) {
    throw new TypeError(
      "Meta Graph API returned an invalid Page photo publish response."
    );
  }
  const result: PagePhotoPublishResult = {
    id: readRequiredString(value, "id", "Page photo publish"),
  };
  const postId = readOptionalString(value, "post_id", "Page photo publish");
  if (postId !== undefined) {
    result.postId = postId;
  }
  return result;
}

function readMutationResult(
  value: unknown,
  scope: string
): CommentMutationResult {
  if (!isRecord(value) || typeof value.success !== "boolean") {
    throw new TypeError(
      `Meta Graph API returned an invalid ${scope} response.`
    );
  }
  return { success: value.success };
}

function parsePagePost(value: unknown): PagePost {
  if (!isRecord(value)) {
    throw new TypeError("Meta Graph API returned an invalid Page post.");
  }

  const id = readRequiredString(value, "id", "Page post");
  const createdTime = readRequiredString(value, "created_time", "Page post");
  const post: PagePost = { created_time: createdTime, id };
  const message = readOptionalString(value, "message", "Page post");
  const permalinkUrl = readOptionalString(value, "permalink_url", "Page post");
  const isPublished = readOptionalBoolean(value, "is_published", "Page post");
  if (message !== undefined) {
    post.message = message;
  }
  if (permalinkUrl !== undefined) {
    post.permalink_url = permalinkUrl;
  }
  if (isPublished !== undefined) {
    post.is_published = isPublished;
  }
  return post;
}

function parseGraphApiPaging(value: unknown): GraphApiPaging | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new TypeError("Meta Graph API returned invalid paging metadata.");
  }

  const paging: GraphApiPaging = {};
  const next = readOptionalString(value, "next", "paging metadata");
  const previous = readOptionalString(value, "previous", "paging metadata");
  if (next !== undefined) {
    paging.next = next;
  }
  if (previous !== undefined) {
    paging.previous = previous;
  }

  if (value.cursors !== undefined) {
    if (!isRecord(value.cursors)) {
      throw new TypeError("Meta Graph API returned invalid paging cursors.");
    }
    const after = readOptionalString(value.cursors, "after", "paging cursors");
    const before = readOptionalString(
      value.cursors,
      "before",
      "paging cursors"
    );
    paging.cursors = {};
    if (after !== undefined) {
      paging.cursors.after = after;
    }
    if (before !== undefined) {
      paging.cursors.before = before;
    }
  }

  return paging;
}

function readRequiredString(
  record: Record<string, unknown>,
  field: string,
  scope: string
): string {
  const value = record[field];
  if (typeof value !== "string") {
    throw new TypeError(`Meta Graph API returned invalid ${scope} ${field}.`);
  }
  return value;
}

function readOptionalString(
  record: Record<string, unknown>,
  field: string,
  scope: string
): string | undefined {
  const value = record[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new TypeError(`Meta Graph API returned invalid ${scope} ${field}.`);
  }
  return value;
}

function readOptionalNumber(
  record: Record<string, unknown>,
  field: string,
  scope: string
): number | undefined {
  const value = record[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`Meta Graph API returned invalid ${scope} ${field}.`);
  }
  return value;
}

function readOptionalBoolean(
  record: Record<string, unknown>,
  field: string,
  scope: string
): boolean | undefined {
  const value = record[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new TypeError(`Meta Graph API returned invalid ${scope} ${field}.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses Meta's per-business-object usage header into stable camel-case fields.
 *
 * @see https://developers.facebook.com/docs/graph-api/overview/rate-limiting
 */
export function parseBusinessUseCaseUsageHeader(
  header: string | null
): BusinessUseCaseUsage | undefined {
  if (!header?.trim()) {
    return undefined;
  }

  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const usage: BusinessUseCaseUsage = {};
  for (const [businessObjectId, entries] of Object.entries(value)) {
    if (!Array.isArray(entries)) {
      return undefined;
    }
    const parsedEntries: BusinessUseCaseUsageEntry[] = [];
    for (const entry of entries) {
      const parsedEntry = parseBusinessUseCaseUsageEntry(entry);
      if (!parsedEntry) {
        return undefined;
      }
      parsedEntries.push(parsedEntry);
    }
    usage[businessObjectId] = parsedEntries;
  }
  return usage;
}

function parseBusinessUseCaseUsageEntry(
  value: unknown
): BusinessUseCaseUsageEntry | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const type = readBusinessUseCaseUsageType(value.type);
  if (!type) {
    return undefined;
  }
  const entry: BusinessUseCaseUsageEntry = {
    type,
  };
  const adsApiAccessTier = readUsageString(value, "ads_api_access_tier");
  const callCount = readUsageNumber(value, "call_count");
  const estimatedMinutesToRegainAccess = readUsageNumber(
    value,
    "estimated_time_to_regain_access"
  );
  const totalCpuTime = readUsageNumber(value, "total_cputime");
  const totalTime = readUsageNumber(value, "total_time");
  if (adsApiAccessTier !== undefined) {
    entry.adsApiAccessTier = adsApiAccessTier;
  }
  if (callCount !== undefined) {
    entry.callCount = callCount;
  }
  if (estimatedMinutesToRegainAccess !== undefined) {
    entry.estimatedMinutesToRegainAccess = estimatedMinutesToRegainAccess;
  }
  if (totalCpuTime !== undefined) {
    entry.totalCpuTime = totalCpuTime;
  }
  if (totalTime !== undefined) {
    entry.totalTime = totalTime;
  }
  return entry;
}

function readUsageNumber(
  value: Record<string, unknown>,
  field: string
): number | undefined {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue)) {
    return undefined;
  }
  return fieldValue;
}

function readUsageString(
  value: Record<string, unknown>,
  field: string
): string | undefined {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : undefined;
}

function readBusinessUseCaseUsageType(
  value: unknown
): BusinessUseCaseUsageType | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function buildRequestBody(
  body: Record<string, unknown> | undefined
): URLSearchParams | undefined {
  if (!body) {
    return undefined;
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return params;
}

function assertInstagramPublishInput(input: PublishInstagramMediaInput): void {
  if (input.mediaType === "CAROUSEL") {
    if (input.children.length < 2 || input.children.length > 10) {
      throw new Error(
        "Instagram carousel publish requires between 2 and 10 child containers."
      );
    }
    if (input.children.some((child) => !isGraphObjectId(child))) {
      throw new Error(
        "Instagram carousel child container IDs must be Graph object IDs."
      );
    }
    return;
  }
  if (!input.imageUrl && !input.videoUrl) {
    throw new Error("Instagram publish requires imageUrl or videoUrl.");
  }
  if (input.imageUrl && input.videoUrl) {
    throw new Error(
      "Instagram publish accepts imageUrl or videoUrl, not both."
    );
  }
  if (input.videoUrl && !input.mediaType) {
    throw new Error(
      "Instagram video publish requires mediaType REELS or STORIES."
    );
  }
  if (
    input.videoUrl &&
    input.mediaType !== "REELS" &&
    input.mediaType !== "STORIES"
  ) {
    throw new Error(
      "Instagram video publish mediaType must be REELS or STORIES."
    );
  }
}

function assertInstagramCarouselItemInput(
  input: CreateInstagramCarouselItemInput
): void {
  if (!input.imageUrl && !input.videoUrl) {
    throw new Error("Instagram carousel item requires imageUrl or videoUrl.");
  }
  if (input.imageUrl && input.videoUrl) {
    throw new Error(
      "Instagram carousel item accepts imageUrl or videoUrl, not both."
    );
  }
}

function assertGraphObjectId(value: string, label: string): void {
  // Meta does not document a client-side object-ID validation pattern. This
  // package limits caller-supplied route segments to Graph-style IDs so they
  // cannot escape the pinned version path during URL construction.
  if (!isGraphObjectId(value)) {
    throw new Error(`${label} must be a Graph object ID.`);
  }
}

function isGraphObjectId(value: string): boolean {
  return /^[0-9_]+$/u.test(value);
}

function normalizePermalink(url: string): string {
  return url.split("?")[0] ?? url;
}

function delay(ms: number): Promise<void> {
  // eslint-disable-next-line promise/avoid-new -- Read-retry backoff and Instagram video container polling need a small timer primitive.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
