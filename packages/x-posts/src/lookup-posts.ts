import { XApiError } from "./internal/x-api-error.js";
import {
  parseXRateLimitMetadata,
  parseXUserRecord,
} from "./internal/x-api-response.js";
import { getProviderCapabilities } from "./provider-capabilities.js";
import { X_POST_FIELDS, X_USER_FIELDS } from "./types.js";
import type {
  XPostField,
  XProviderName,
  XProviderCapabilities,
  XRateLimitMetadata,
  XUserField,
  XUserRecord,
} from "./types.js";

export const X_POST_EXPANSIONS = [
  "article.cover_media",
  "article.media_entities",
  "attachments.media_keys",
  "attachments.media_source_tweet",
  "attachments.poll_ids",
  "author_id",
  "edit_history_post_ids",
  "entities.mentions.username",
  "geo.place_id",
  "in_reply_to_user_id",
  "referenced_posts",
  "username",
] as const;

export type XPostExpansion = (typeof X_POST_EXPANSIONS)[number];

export const X_MEDIA_FIELDS = [
  "alt_text",
  "duration_ms",
  "height",
  "media_key",
  "non_public_metrics",
  "organic_metrics",
  "preview_image_url",
  "promoted_metrics",
  "public_metrics",
  "type",
  "url",
  "variants",
  "width",
] as const;

export type XMediaField = (typeof X_MEDIA_FIELDS)[number];

const POST_EXPANSION_SET: ReadonlySet<string> = new Set(X_POST_EXPANSIONS);
const MEDIA_FIELD_SET: ReadonlySet<string> = new Set(X_MEDIA_FIELDS);
const POST_FIELD_SET: ReadonlySet<string> = new Set(X_POST_FIELDS);
const USER_FIELD_SET: ReadonlySet<string> = new Set(X_USER_FIELDS);

export interface XPostLookupOptions {
  expansions?: readonly XPostExpansion[];
  mediaFields?: readonly XMediaField[];
  postFields?: readonly XPostField[];
  userFields?: readonly XUserField[];
}

export interface LookupPostsInput {
  ids: readonly string[];
  options?: XPostLookupOptions;
  provider?: XProviderName;
  xApiBearerToken?: string;
}

export interface XPostPublicMetrics {
  bookmarkCount?: number;
  impressionCount?: number;
  likeCount?: number;
  quoteCount?: number;
  replyCount?: number;
  repostCount?: number;
}

export interface XPostPrivateMetrics {
  engagements?: number;
  impressionCount?: number;
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
  urlLinkClicks?: number;
  userProfileClicks?: number;
}

export interface XReferencedPost {
  id: string;
  type: "quoted" | "replied_to" | "retweeted";
}

export interface XLookupPost {
  /** X response fields remain available under their original snake-case keys. */
  readonly [key: string]: unknown;
  authorId?: string;
  createdAt?: string;
  editHistoryPostIds: string[];
  id: string;
  inReplyToUserId?: string;
  mediaKeys: string[];
  nonPublicMetrics?: XPostPrivateMetrics;
  organicMetrics?: XPostPrivateMetrics;
  promotedMetrics?: XPostPrivateMetrics;
  publicMetrics?: XPostPublicMetrics;
  referencedPosts: XReferencedPost[];
  text: string;
  username?: string;
}

export interface XMediaPlaybackMetrics {
  playback0Count?: number;
  playback100Count?: number;
  playback25Count?: number;
  playback50Count?: number;
  playback75Count?: number;
  viewCount?: number;
}

export interface XIncludedMedia {
  /** X response fields remain available under their original snake-case keys. */
  readonly [key: string]: unknown;
  durationMs?: number;
  mediaKey: string;
  nonPublicMetrics?: XMediaPlaybackMetrics;
  organicMetrics?: XMediaPlaybackMetrics;
  promotedMetrics?: XMediaPlaybackMetrics;
  publicMetrics?: XMediaPlaybackMetrics;
  type: string;
}

export type XIncludedObject = Readonly<Record<string, unknown>>;

export interface LookupPostsResult {
  errors: unknown[];
  includedMedia: XIncludedMedia[];
  includedPlaces: XIncludedObject[];
  includedPolls: XIncludedObject[];
  includedPosts: XLookupPost[];
  includedUsers: XUserRecord[];
  posts: XLookupPost[];
  provider: "x-api";
  rateLimit: XRateLimitMetadata;
}

export interface LookupPostsDependencies {
  createProvider?: (
    provider: "x-api",
    input: LookupPostsInput
  ) => XPostLookupProvider;
  fetchImpl?: typeof fetch;
}

interface XPostLookupProvider {
  readonly capabilities: XProviderCapabilities;
  lookupPosts: () => Promise<LookupPostsResult>;
}

class XApiPostLookupProvider implements XPostLookupProvider {
  readonly capabilities: XPostLookupProvider["capabilities"] =
    getProviderCapabilities("x-api");
  private readonly fetchImpl: typeof fetch;
  private readonly input: LookupPostsInput;

  constructor(input: LookupPostsInput, fetchImpl: typeof fetch = fetch) {
    this.input = input;
    this.fetchImpl = fetchImpl;
  }

  async lookupPosts(): Promise<LookupPostsResult> {
    const token = this.input.xApiBearerToken;
    if (!token) {
      throw new Error("x-api provider requires xApiBearerToken.");
    }

    const response = await this.fetchImpl(buildLookupUrl(this.input), {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await readPayload(response);
    const rateLimit = parseXRateLimitMetadata(response.headers);
    if (!response.ok) {
      throw new XApiError(response.status, payload, rateLimit);
    }

    const result = parseLookupResponse(payload);
    if (!result) {
      throw new XApiError(
        response.status,
        payload,
        rateLimit,
        "X API Post lookup returned an invalid response payload."
      );
    }

    return { ...result, provider: "x-api", rateLimit };
  }
}

export async function lookupPosts(
  input: LookupPostsInput,
  dependencies: LookupPostsDependencies = {}
): Promise<LookupPostsResult> {
  validateInput(input);
  const provider = input.provider ?? "x-api";
  if (provider !== "x-api") {
    throw new Error(
      `Provider "${provider}" does not support the lookup-posts operation.`
    );
  }

  const providerInstance = dependencies.createProvider
    ? dependencies.createProvider(provider, input)
    : new XApiPostLookupProvider(input, dependencies.fetchImpl);
  return await providerInstance.lookupPosts();
}

function buildLookupUrl(input: LookupPostsInput): URL {
  const url =
    input.ids.length === 1
      ? buildSingleLookupUrl(input.ids[0] ?? "")
      : buildBatchLookupUrl(input.ids);
  setListParameter(url, "post.fields", input.options?.postFields);
  setListParameter(url, "expansions", input.options?.expansions);
  setListParameter(url, "media.fields", input.options?.mediaFields);
  setListParameter(url, "user.fields", input.options?.userFields);
  return url;
}

function buildSingleLookupUrl(id: string): URL {
  // GET /2/tweets/{id} and its typed field parameters.
  // https://docs.x.com/x-api/posts/get-post-by-id
  // X API plan availability, plus app-only Bearer and OAuth user-token
  // rate-limit contexts, are documented separately.
  // https://docs.x.com/x-api/overview
  // https://docs.x.com/x-api/fundamentals/rate-limits
  return new URL(`https://api.x.com/2/tweets/${id}`);
}

function buildBatchLookupUrl(ids: readonly string[]): URL {
  // GET /2/tweets accepts 1-100 IDs and its typed field parameters.
  // https://docs.x.com/x-api/posts/get-posts-by-ids
  // X API plan availability, plus app-only Bearer and OAuth user-token
  // rate-limit contexts, are documented separately.
  // https://docs.x.com/x-api/overview
  // https://docs.x.com/x-api/fundamentals/rate-limits
  const url = new URL("https://api.x.com/2/tweets");
  url.searchParams.set("ids", ids.join(","));
  return url;
}

function setListParameter(
  url: URL,
  key: string,
  values: readonly string[] | undefined
): void {
  if (values && values.length > 0) {
    url.searchParams.set(key, values.join(","));
  }
}

function validateInput(input: LookupPostsInput): void {
  if (input.ids.length < 1 || input.ids.length > 100) {
    throw new Error("X Post lookup requires between 1 and 100 IDs.");
  }
  for (const id of input.ids) {
    if (!/^\d{1,19}$/u.test(id)) {
      throw new Error("X Post IDs must contain 1 to 19 digits.");
    }
  }
  validateOptionList(
    "options.expansions",
    input.options?.expansions,
    POST_EXPANSION_SET
  );
  validateOptionList(
    "options.mediaFields",
    input.options?.mediaFields,
    MEDIA_FIELD_SET
  );
  validateOptionList(
    "options.postFields",
    input.options?.postFields,
    POST_FIELD_SET
  );
  validateOptionList(
    "options.userFields",
    input.options?.userFields,
    USER_FIELD_SET
  );
}

function validateOptionList(
  key: string,
  values: readonly string[] | undefined,
  allowedValues: ReadonlySet<string>
): void {
  if (values === undefined) {
    return;
  }
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error(`${key} must not be empty when provided.`);
  }

  const seen = new Set<string>();
  for (const value of values) {
    if (!allowedValues.has(value)) {
      throw new Error(`${key} contains unsupported value "${value}".`);
    }
    if (seen.has(value)) {
      throw new Error(`${key} must not contain duplicate values.`);
    }
    seen.add(value);
  }
}

async function readPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function parseLookupResponse(
  payload: unknown
): Omit<LookupPostsResult, "provider" | "rateLimit"> | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }

  const posts = parsePrimaryPosts(payload.data);
  const errors = parseErrors(payload.errors);
  const includes = parseIncludes(payload.includes);
  if (!posts || !errors || !includes) {
    return undefined;
  }

  return { errors, posts, ...includes };
}

function parsePrimaryPosts(value: unknown): XLookupPost[] | undefined {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value)
    ? parseArray(value, parsePost)
    : parseArray([value], parsePost);
}

function parseErrors(value: unknown): unknown[] | undefined {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : undefined;
}

function parseIncludes(value: unknown):
  | {
      includedMedia: XIncludedMedia[];
      includedPlaces: XIncludedObject[];
      includedPolls: XIncludedObject[];
      includedPosts: XLookupPost[];
      includedUsers: XUserRecord[];
    }
  | undefined {
  if (value === undefined) {
    return {
      includedMedia: [],
      includedPlaces: [],
      includedPolls: [],
      includedPosts: [],
      includedUsers: [],
    };
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const includedMedia = parseOptionalArray(value.media, parseMedia);
  const includedPlaces = parseOptionalArray(value.places, parseIncludeObject);
  const includedPolls = parseOptionalArray(value.polls, parseIncludeObject);
  const includedPosts = parseOptionalArray(value.posts, parsePost);
  const includedUsers = parseOptionalArray(value.users, parseXUserRecord);
  if (
    !includedMedia ||
    !includedPlaces ||
    !includedPolls ||
    !includedPosts ||
    !includedUsers
  ) {
    return undefined;
  }
  return {
    includedMedia,
    includedPlaces,
    includedPolls,
    includedPosts,
    includedUsers,
  };
}

function parsePost(value: unknown): XLookupPost | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.text !== "string"
  ) {
    return undefined;
  }

  const linkage = parsePostLinkage(value);
  const metrics = parsePostMetrics(value);
  if (!linkage || !metrics) {
    return undefined;
  }

  return buildLookupPost(value, value.id, value.text, linkage, metrics);
}

interface ParsedPostLinkage {
  authorId?: string;
  createdAt?: string;
  editHistoryPostIds: string[];
  inReplyToUserId?: string;
  mediaKeys: string[];
  referencedPosts: XReferencedPost[];
  username?: string;
}

function parsePostLinkage(
  value: Record<string, unknown>
): ParsedPostLinkage | undefined {
  const mediaKeys = parsePostMediaKeys(value.attachments);
  const editHistoryPostIds = parseOptionalStringArray(
    value.edit_history_post_ids
  );
  const referencedPosts = parseReferencedPosts(value.referenced_posts);
  if (
    !mediaKeys ||
    !editHistoryPostIds ||
    !referencedPosts ||
    !isOptionalString(value.author_id) ||
    !isOptionalString(value.created_at) ||
    !isOptionalString(value.in_reply_to_user_id) ||
    !isOptionalString(value.username)
  ) {
    return undefined;
  }

  return {
    authorId: value.author_id,
    createdAt: value.created_at,
    editHistoryPostIds,
    inReplyToUserId: value.in_reply_to_user_id,
    mediaKeys,
    referencedPosts,
    username: value.username,
  };
}

function parsePostMediaKeys(value: unknown): string[] | undefined {
  if (value === undefined) {
    return [];
  }
  return isRecord(value)
    ? parseOptionalStringArray(value.media_keys)
    : undefined;
}

interface ParsedPostMetrics {
  nonPublicMetrics?: XPostPrivateMetrics;
  organicMetrics?: XPostPrivateMetrics;
  promotedMetrics?: XPostPrivateMetrics;
  publicMetrics?: XPostPublicMetrics;
}

function parsePostMetrics(
  value: Record<string, unknown>
): ParsedPostMetrics | undefined {
  const publicMetrics = parsePublicMetrics(value.public_metrics);
  const nonPublicMetrics = parsePrivateMetrics(value.non_public_metrics);
  const organicMetrics = parsePrivateMetrics(value.organic_metrics);
  const promotedMetrics = parsePrivateMetrics(value.promoted_metrics);
  if (
    (value.public_metrics !== undefined && !publicMetrics) ||
    (value.non_public_metrics !== undefined && !nonPublicMetrics) ||
    (value.organic_metrics !== undefined && !organicMetrics) ||
    (value.promoted_metrics !== undefined && !promotedMetrics)
  ) {
    return undefined;
  }

  return { nonPublicMetrics, organicMetrics, promotedMetrics, publicMetrics };
}

function buildLookupPost(
  value: Record<string, unknown>,
  id: string,
  text: string,
  linkage: ParsedPostLinkage,
  metrics: ParsedPostMetrics
): XLookupPost {
  return {
    ...value,
    ...(linkage.authorId === undefined ? {} : { authorId: linkage.authorId }),
    ...(linkage.createdAt === undefined
      ? {}
      : { createdAt: linkage.createdAt }),
    editHistoryPostIds: linkage.editHistoryPostIds,
    id,
    ...(linkage.inReplyToUserId === undefined
      ? {}
      : { inReplyToUserId: linkage.inReplyToUserId }),
    mediaKeys: linkage.mediaKeys,
    ...(metrics.nonPublicMetrics
      ? { nonPublicMetrics: metrics.nonPublicMetrics }
      : {}),
    ...(metrics.organicMetrics
      ? { organicMetrics: metrics.organicMetrics }
      : {}),
    ...(metrics.promotedMetrics
      ? { promotedMetrics: metrics.promotedMetrics }
      : {}),
    ...(metrics.publicMetrics ? { publicMetrics: metrics.publicMetrics } : {}),
    referencedPosts: linkage.referencedPosts,
    text,
    ...(linkage.username === undefined ? {} : { username: linkage.username }),
  };
}

function parseMedia(value: unknown): XIncludedMedia | undefined {
  if (
    !isRecord(value) ||
    typeof value.media_key !== "string" ||
    typeof value.type !== "string"
  ) {
    return undefined;
  }

  const durationMs = optionalNumber(value.duration_ms);
  const publicMetrics = parsePlaybackMetrics(value.public_metrics);
  const nonPublicMetrics = parsePlaybackMetrics(value.non_public_metrics);
  const organicMetrics = parsePlaybackMetrics(value.organic_metrics);
  const promotedMetrics = parsePlaybackMetrics(value.promoted_metrics);
  if (
    (value.duration_ms !== undefined && durationMs === undefined) ||
    (value.public_metrics !== undefined && !publicMetrics) ||
    (value.non_public_metrics !== undefined && !nonPublicMetrics) ||
    (value.organic_metrics !== undefined && !organicMetrics) ||
    (value.promoted_metrics !== undefined && !promotedMetrics)
  ) {
    return undefined;
  }

  return {
    ...value,
    ...(durationMs === undefined ? {} : { durationMs }),
    mediaKey: value.media_key,
    ...(nonPublicMetrics ? { nonPublicMetrics } : {}),
    ...(organicMetrics ? { organicMetrics } : {}),
    ...(promotedMetrics ? { promotedMetrics } : {}),
    ...(publicMetrics ? { publicMetrics } : {}),
    type: value.type,
  };
}

function parsePublicMetrics(value: unknown): XPostPublicMetrics | undefined {
  const metrics = parseMetricObject(value, [
    "bookmark_count",
    "impression_count",
    "like_count",
    "quote_count",
    "reply_count",
    "repost_count",
  ]);
  return metrics
    ? {
        bookmarkCount: metrics.bookmark_count,
        impressionCount: metrics.impression_count,
        likeCount: metrics.like_count,
        quoteCount: metrics.quote_count,
        replyCount: metrics.reply_count,
        repostCount: metrics.repost_count,
      }
    : undefined;
}

function parsePrivateMetrics(value: unknown): XPostPrivateMetrics | undefined {
  const metrics = parseMetricObject(value, [
    "engagements",
    "impression_count",
    "like_count",
    "reply_count",
    "repost_count",
    "url_link_clicks",
    "user_profile_clicks",
  ]);
  return metrics
    ? {
        engagements: metrics.engagements,
        impressionCount: metrics.impression_count,
        likeCount: metrics.like_count,
        replyCount: metrics.reply_count,
        repostCount: metrics.repost_count,
        urlLinkClicks: metrics.url_link_clicks,
        userProfileClicks: metrics.user_profile_clicks,
      }
    : undefined;
}

function parsePlaybackMetrics(
  value: unknown
): XMediaPlaybackMetrics | undefined {
  const metrics = parseMetricObject(value, [
    "playback_0_count",
    "playback_100_count",
    "playback_25_count",
    "playback_50_count",
    "playback_75_count",
    "view_count",
  ]);
  return metrics
    ? {
        playback0Count: metrics.playback_0_count,
        playback100Count: metrics.playback_100_count,
        playback25Count: metrics.playback_25_count,
        playback50Count: metrics.playback_50_count,
        playback75Count: metrics.playback_75_count,
        viewCount: metrics.view_count,
      }
    : undefined;
}

function parseMetricObject(
  value: unknown,
  fields: readonly string[]
): Record<string, number> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const result: Record<string, number> = {};
  for (const field of fields) {
    const metric = value[field];
    if (metric === undefined) {
      continue;
    }
    const parsedMetric = optionalNumber(metric);
    if (parsedMetric === undefined) {
      return undefined;
    }
    result[field] = parsedMetric;
  }
  return result;
}

function parseReferencedPosts(value: unknown): XReferencedPost[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  return parseArray(value, (item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      (item.type !== "quoted" &&
        item.type !== "replied_to" &&
        item.type !== "retweeted")
    ) {
      return;
    }
    return { id: item.id, type: item.type };
  });
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return undefined;
  }
  return value;
}

function parseOptionalStringArray(value: unknown): string[] | undefined {
  return value === undefined ? [] : parseStringArray(value);
}

function parseIncludeObject(value: unknown): XIncludedObject | undefined {
  return isRecord(value) ? { ...value } : undefined;
}

function parseOptionalArray<T>(
  value: unknown,
  parser: (item: unknown) => T | undefined
): T[] | undefined {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? parseArray(value, parser) : undefined;
}

function parseArray<T>(
  values: readonly unknown[],
  parser: (item: unknown) => T | undefined
): T[] | undefined {
  const result: T[] = [];
  for (const value of values) {
    const parsed = parser(value);
    if (!parsed) {
      return undefined;
    }
    result.push(parsed);
  }
  return result;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
