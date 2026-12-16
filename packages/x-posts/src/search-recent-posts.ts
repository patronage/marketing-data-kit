import { XApiError } from "./internal/x-api-error.js";
import { parseXRateLimitMetadata } from "./internal/x-api-response.js";
import { getProviderCapabilities } from "./provider-capabilities.js";
import { X_POST_FIELDS, X_USER_FIELDS } from "./types.js";
import type {
  XPostField,
  XProviderName,
  XProviderCapabilities,
  XRateLimitMetadata,
  XUserField,
} from "./types.js";

const POST_ID_PATTERN = /^[0-9]{1,19}$/u;
// The endpoint documents UTC timestamps with second granularity. This validator
// deliberately accepts valid RFC 3339 fractional-second and offset forms too.
// https://docs.x.com/x-api/posts/search-recent-posts
const RFC3339_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const POST_METRIC_FIELDS = [
  "bookmark_count",
  "engagements",
  "impression_count",
  "like_count",
  "quote_count",
  "reply_count",
  "repost_count",
  "url_link_clicks",
  "user_profile_clicks",
] as const;

export const X_RECENT_SEARCH_EXPANSIONS = [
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

export type XRecentSearchExpansion =
  (typeof X_RECENT_SEARCH_EXPANSIONS)[number];

export const X_RECENT_SEARCH_MEDIA_FIELDS = [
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

export type XRecentSearchMediaField =
  (typeof X_RECENT_SEARCH_MEDIA_FIELDS)[number];

export const X_RECENT_SEARCH_POLL_FIELDS = [
  "duration_minutes",
  "end_datetime",
  "id",
  "options",
  "voting_status",
] as const;

export type XRecentSearchPollField =
  (typeof X_RECENT_SEARCH_POLL_FIELDS)[number];

export const X_RECENT_SEARCH_PLACE_FIELDS = [
  "contained_within",
  "country",
  "country_code",
  "full_name",
  "geo",
  "id",
  "name",
  "place_type",
] as const;

export type XRecentSearchPlaceField =
  (typeof X_RECENT_SEARCH_PLACE_FIELDS)[number];

export type XRecentSearchAccessLevel = "enterprise" | "self-serve";
export type XRecentSearchSortOrder = "recency" | "relevancy";

export interface XRecentSearchOptions {
  expansions?: readonly XRecentSearchExpansion[];
  mediaFields?: readonly XRecentSearchMediaField[];
  placeFields?: readonly XRecentSearchPlaceField[];
  pollFields?: readonly XRecentSearchPollField[];
  postFields?: readonly XPostField[];
  userFields?: readonly XUserField[];
}

export interface SearchRecentPostsInput {
  accessLevel?: XRecentSearchAccessLevel;
  endTime?: string;
  maxResults?: number;
  nextToken?: string;
  options?: XRecentSearchOptions;
  provider?: XProviderName;
  query: string;
  sinceId?: string;
  sortOrder?: XRecentSearchSortOrder;
  startTime?: string;
  untilId?: string;
  xApiBearerToken?: string;
}

export interface SearchRecentPostsDependencies {
  createProvider?: (
    provider: XProviderName,
    input: SearchRecentPostsInput
  ) => XRecentSearchProvider;
  fetchImpl?: typeof fetch;
}

interface XRecentSearchProvider {
  readonly capabilities: XProviderCapabilities;
  searchRecentPosts: () => Promise<SearchRecentPostsResult>;
}

export interface XRecentSearchAttachments {
  readonly [key: string]: unknown;
  readonly media_keys?: readonly string[];
  readonly poll_ids?: readonly string[];
}

export type XRecentSearchMetrics = Readonly<Record<string, number>>;

export interface XRecentSearchReference {
  readonly [key: string]: unknown;
  readonly id: string;
  readonly type: "quoted" | "replied_to" | "retweeted";
}

export interface XRecentSearchPost {
  readonly [key: string]: unknown;
  readonly attachments?: XRecentSearchAttachments;
  readonly author_id?: string;
  readonly conversation_id?: string;
  readonly created_at?: string;
  readonly edit_history_post_ids?: readonly string[];
  readonly id: string;
  readonly in_reply_to_user_id?: string;
  readonly lang?: string;
  readonly non_public_metrics?: XRecentSearchMetrics;
  readonly organic_metrics?: XRecentSearchMetrics;
  readonly possibly_sensitive?: boolean;
  readonly promoted_metrics?: XRecentSearchMetrics;
  readonly public_metrics?: XRecentSearchMetrics;
  readonly referenced_posts?: readonly XRecentSearchReference[];
  readonly text: string;
}

export interface XRecentSearchProblem {
  readonly [key: string]: unknown;
  readonly detail?: string;
  readonly status?: number;
  readonly title: string;
  readonly type: string;
}

export type XRecentSearchIncludeObject = Readonly<Record<string, unknown>>;

export interface XRecentSearchIncludes {
  media: XRecentSearchIncludeObject[];
  places: XRecentSearchIncludeObject[];
  polls: XRecentSearchIncludeObject[];
  topics: XRecentSearchIncludeObject[];
  posts: XRecentSearchPost[];
  users: XRecentSearchIncludeObject[];
}

export interface XRecentSearchMeta {
  readonly [key: string]: unknown;
  readonly newest_id?: string;
  readonly next_token?: string;
  readonly oldest_id?: string;
  readonly result_count?: number;
}

export interface SearchRecentPostsResult {
  data: XRecentSearchPost[];
  errors: XRecentSearchProblem[];
  includes: XRecentSearchIncludes;
  meta: XRecentSearchMeta;
  provider: "x-api";
  rateLimit: XRateLimitMetadata;
  warnings: string[];
}

class XApiRecentSearchProvider implements XRecentSearchProvider {
  readonly capabilities: XRecentSearchProvider["capabilities"] =
    getProviderCapabilities("x-api");
  private readonly fetchImpl: typeof fetch;
  private readonly input: SearchRecentPostsInput;

  constructor(input: SearchRecentPostsInput, fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
    this.input = input;
  }

  async searchRecentPosts(): Promise<SearchRecentPostsResult> {
    const token = this.input.xApiBearerToken;
    if (!token) {
      throw new Error("x-api provider requires xApiBearerToken.");
    }

    const response = await this.fetchImpl(buildSearchUrl(this.input), {
      headers: { Authorization: `Bearer ${token}` },
      method: "GET",
    });
    const rateLimit = parseXRateLimitMetadata(response.headers);
    let payload: unknown;

    try {
      payload = await response.json();
    } catch {
      throw new XApiError(
        response.status,
        undefined,
        rateLimit,
        "X API recent search returned invalid JSON."
      );
    }

    if (!response.ok) {
      throw new XApiError(response.status, payload, rateLimit);
    }

    const parsed = parseResponse(payload);
    if (!parsed) {
      throw new XApiError(
        response.status,
        payload,
        rateLimit,
        "X API recent search returned an invalid response payload."
      );
    }

    return { ...parsed, provider: "x-api", rateLimit };
  }
}

const EXPANSION_SET: ReadonlySet<string> = new Set(X_RECENT_SEARCH_EXPANSIONS);
const MEDIA_FIELD_SET: ReadonlySet<string> = new Set(
  X_RECENT_SEARCH_MEDIA_FIELDS
);
const PLACE_FIELD_SET: ReadonlySet<string> = new Set(
  X_RECENT_SEARCH_PLACE_FIELDS
);
const POLL_FIELD_SET: ReadonlySet<string> = new Set(
  X_RECENT_SEARCH_POLL_FIELDS
);
const POST_FIELD_SET: ReadonlySet<string> = new Set(X_POST_FIELDS);
const USER_FIELD_SET: ReadonlySet<string> = new Set(X_USER_FIELDS);

export async function searchRecentPosts(
  input: SearchRecentPostsInput,
  dependencies: SearchRecentPostsDependencies = {}
): Promise<SearchRecentPostsResult> {
  validateInput(input);
  const provider = input.provider ?? "x-api";
  if (!getProviderCapabilities(provider)["search-recent-posts"]) {
    throw new Error(
      `Provider "${provider}" does not support the search-recent-posts operation.`
    );
  }

  const providerInstance = dependencies.createProvider
    ? dependencies.createProvider(provider, input)
    : new XApiRecentSearchProvider(input, dependencies.fetchImpl);
  return await providerInstance.searchRecentPosts();
}

function buildSearchUrl(input: SearchRecentPostsInput): string {
  // GET /2/tweets/search/recent and its field and expansion parameters.
  // https://docs.x.com/x-api/posts/search-recent-posts
  // Recent search availability and the 512-character self-serve / 4,096-character
  // Enterprise query limits are documented separately.
  // https://docs.x.com/x-api/posts/search/introduction
  // non_public_metrics, organic_metrics, and promoted_metrics require User Context.
  // https://docs.x.com/x-api/posts/lookup/integrate
  const url = new URL("https://api.x.com/2/tweets/search/recent");
  url.searchParams.set("query", input.query);
  setNumberParameter(url, "max_results", input.maxResults);
  setParameter(url, "start_time", input.startTime);
  setParameter(url, "end_time", input.endTime);
  setParameter(url, "since_id", input.sinceId);
  setParameter(url, "until_id", input.untilId);
  setParameter(url, "next_token", input.nextToken);
  setParameter(url, "sort_order", input.sortOrder);
  setListParameter(url, "post.fields", input.options?.postFields);
  setListParameter(url, "expansions", input.options?.expansions);
  setListParameter(url, "media.fields", input.options?.mediaFields);
  setListParameter(url, "poll.fields", input.options?.pollFields);
  setListParameter(url, "user.fields", input.options?.userFields);
  setListParameter(url, "place.fields", input.options?.placeFields);
  return url.toString();
}

function parseResponse(
  payload: unknown
): Omit<SearchRecentPostsResult, "provider" | "rateLimit"> | undefined {
  if (
    !isRecord(payload) ||
    (payload.data === undefined &&
      payload.errors === undefined &&
      payload.meta === undefined)
  ) {
    return undefined;
  }

  const data = parseArrayField(payload, "data", parsePost);
  const errors = parseArrayField(payload, "errors", parseProblem);
  const includes = parseIncludes(payload.includes);
  const meta = parseMeta(payload.meta);
  if (!(data && errors && includes && meta)) {
    return undefined;
  }

  return {
    data: data.items,
    errors: errors.items,
    includes: includes.value,
    meta,
    warnings: [
      ...droppedRowWarning("data", data.droppedCount),
      ...droppedRowWarning("errors", errors.droppedCount),
      ...includes.warnings,
    ],
  };
}

function parsePost(value: unknown): XRecentSearchPost | undefined {
  if (!isRecord(value) || !hasValidPostScalars(value)) {
    return undefined;
  }

  const attachments = parseOptionalObject(value.attachments, parseAttachments);
  const nonPublicMetrics = parseOptionalObject(
    value.non_public_metrics,
    parseMetrics
  );
  const organicMetrics = parseOptionalObject(
    value.organic_metrics,
    parseMetrics
  );
  const promotedMetrics = parseOptionalObject(
    value.promoted_metrics,
    parseMetrics
  );
  const publicMetrics = parseOptionalObject(value.public_metrics, parseMetrics);
  const references = parseOptionalArray(value.referenced_posts, parseReference);

  if (
    !attachments.valid ||
    !nonPublicMetrics.valid ||
    !organicMetrics.valid ||
    !promotedMetrics.valid ||
    !publicMetrics.valid ||
    !references.valid
  ) {
    return undefined;
  }

  return {
    ...value,
    ...(attachments.value === undefined
      ? {}
      : { attachments: attachments.value }),
    ...(nonPublicMetrics.value === undefined
      ? {}
      : { non_public_metrics: nonPublicMetrics.value }),
    ...(organicMetrics.value === undefined
      ? {}
      : { organic_metrics: organicMetrics.value }),
    ...(promotedMetrics.value === undefined
      ? {}
      : { promoted_metrics: promotedMetrics.value }),
    ...(publicMetrics.value === undefined
      ? {}
      : { public_metrics: publicMetrics.value }),
    ...(references.value === undefined
      ? {}
      : { referenced_posts: references.value }),
    id: value.id,
    text: value.text,
  };
}

interface ValidPostScalars extends Record<string, unknown> {
  id: string;
  text: string;
}

function hasValidPostScalars(
  value: Record<string, unknown>
): value is ValidPostScalars {
  return (
    isPostId(value.id) &&
    typeof value.text === "string" &&
    isOptionalPostId(value.author_id) &&
    isOptionalPostId(value.conversation_id) &&
    isOptionalString(value.created_at) &&
    isOptionalPostId(value.in_reply_to_user_id) &&
    isOptionalString(value.lang) &&
    isOptionalBoolean(value.possibly_sensitive) &&
    isOptionalSnowflakeArray(value.edit_history_post_ids)
  );
}

function parseAttachments(
  value: unknown
): XRecentSearchAttachments | undefined {
  if (
    !isRecord(value) ||
    !isOptionalSnowflakeArray(value.media_keys, false) ||
    !isOptionalSnowflakeArray(value.poll_ids)
  ) {
    return undefined;
  }

  return {
    ...value,
    ...(value.media_keys === undefined ? {} : { media_keys: value.media_keys }),
    ...(value.poll_ids === undefined ? {} : { poll_ids: value.poll_ids }),
  };
}

function parseMetrics(value: unknown): XRecentSearchMetrics | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const metrics: Record<string, number> = {};
  for (const key of POST_METRIC_FIELDS) {
    const metric = value[key];
    if (metric === undefined) {
      continue;
    }
    if (!isNonNegativeInteger(metric)) {
      return undefined;
    }
    metrics[key] = metric;
  }
  return metrics;
}

function parseReference(value: unknown): XRecentSearchReference | undefined {
  if (
    !isRecord(value) ||
    !isPostId(value.id) ||
    (value.type !== "quoted" &&
      value.type !== "replied_to" &&
      value.type !== "retweeted")
  ) {
    return undefined;
  }
  return { ...value, id: value.id, type: value.type };
}

function parseProblem(value: unknown): XRecentSearchProblem | undefined {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    typeof value.type !== "string" ||
    !isOptionalString(value.detail) ||
    (value.status !== undefined && !isNonNegativeInteger(value.status))
  ) {
    return undefined;
  }
  return {
    ...value,
    ...(value.detail === undefined ? {} : { detail: value.detail }),
    ...(value.status === undefined ? {} : { status: value.status }),
    title: value.title,
    type: value.type,
  };
}

function parseIncludes(
  value: unknown
): { value: XRecentSearchIncludes; warnings: string[] } | undefined {
  if (value === undefined) {
    return { value: emptyIncludes(), warnings: [] };
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const media = parseArrayField(value, "media", parseIncludeObject);
  const places = parseArrayField(value, "places", parseIncludeObject);
  const polls = parseArrayField(value, "polls", parseIncludeObject);
  const topics = parseArrayField(value, "topics", parseIncludeObject);
  const posts = parseArrayField(value, "posts", parsePost);
  const users = parseArrayField(value, "users", parseIncludeObject);
  if (!(media && places && polls && topics && posts && users)) {
    return undefined;
  }
  return {
    value: {
      media: media.items,
      places: places.items,
      polls: polls.items,
      topics: topics.items,
      posts: posts.items,
      users: users.items,
    },
    warnings: [
      ...droppedRowWarning("includes.media", media.droppedCount),
      ...droppedRowWarning("includes.places", places.droppedCount),
      ...droppedRowWarning("includes.polls", polls.droppedCount),
      ...droppedRowWarning("includes.topics", topics.droppedCount),
      ...droppedRowWarning("includes.posts", posts.droppedCount),
      ...droppedRowWarning("includes.users", users.droppedCount),
    ],
  };
}

function emptyIncludes(): XRecentSearchIncludes {
  return {
    media: [],
    places: [],
    polls: [],
    topics: [],
    posts: [],
    users: [],
  };
}

function parseIncludeObject(
  value: unknown
): XRecentSearchIncludeObject | undefined {
  return isRecord(value) ? { ...value } : undefined;
}

function parseMeta(value: unknown): XRecentSearchMeta | undefined {
  if (value === undefined) {
    return {};
  }
  if (
    !isRecord(value) ||
    !isOptionalPostId(value.newest_id) ||
    !isOptionalString(value.next_token) ||
    !isOptionalPostId(value.oldest_id) ||
    (value.result_count !== undefined &&
      !isNonNegativeInteger(value.result_count))
  ) {
    return undefined;
  }
  return {
    ...value,
    ...(value.newest_id === undefined ? {} : { newest_id: value.newest_id }),
    ...(value.next_token === undefined ? {} : { next_token: value.next_token }),
    ...(value.oldest_id === undefined ? {} : { oldest_id: value.oldest_id }),
    ...(value.result_count === undefined
      ? {}
      : { result_count: value.result_count }),
  };
}

function parseArrayField<T>(
  record: Readonly<Record<string, unknown>>,
  key: string,
  parser: (value: unknown) => T | undefined
): ParsedArray<T> | undefined {
  const value = record[key];
  if (value === undefined) {
    return { droppedCount: 0, items: [] };
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parsed: T[] = [];
  let droppedCount = 0;
  for (const item of value) {
    const parsedItem = parser(item);
    if (parsedItem === undefined) {
      droppedCount += 1;
      continue;
    }
    parsed.push(parsedItem);
  }
  return { droppedCount, items: parsed };
}

interface ParsedArray<T> {
  droppedCount: number;
  items: T[];
}

function droppedRowWarning(source: string, droppedCount: number): string[] {
  return droppedCount === 0
    ? []
    : [
        `Dropped ${droppedCount} malformed X API recent-search ${source} row${droppedCount === 1 ? "" : "s"}.`,
      ];
}

interface OptionalParse<T> {
  valid: boolean;
  value?: T;
}

function parseOptionalArray<T>(
  value: unknown,
  parser: (item: unknown) => T | undefined
): OptionalParse<T[]> {
  if (value === undefined) {
    return { valid: true };
  }
  if (!Array.isArray(value)) {
    return { valid: false };
  }
  const parsed: T[] = [];
  for (const item of value) {
    const parsedItem = parser(item);
    if (parsedItem === undefined) {
      return { valid: false };
    }
    parsed.push(parsedItem);
  }
  return { valid: true, value: parsed };
}

function parseOptionalObject<T>(
  value: unknown,
  parser: (item: unknown) => T | undefined
): OptionalParse<T> {
  if (value === undefined) {
    return { valid: true };
  }
  const parsed = parser(value);
  return parsed === undefined
    ? { valid: false }
    : { valid: true, value: parsed };
}

function validateInput(input: SearchRecentPostsInput): void {
  validateRequiredInput(input);
  validateQueryOptions(input);
  validateSearchWindow(input);
  validateCursorOptions(input);
  validateFieldOptions(input.options);
}

function validateRequiredInput(input: SearchRecentPostsInput): void {
  if (!input.xApiBearerToken?.trim()) {
    throw new Error("x-api provider requires xApiBearerToken.");
  }
  if (!input.query.trim()) {
    throw new Error("query is required.");
  }
}

function validateQueryOptions(input: SearchRecentPostsInput): void {
  const accessLevel = input.accessLevel ?? "self-serve";
  const queryLimit = accessLevel === "enterprise" ? 4096 : 512;
  if ([...input.query].length > queryLimit) {
    throw new Error(
      `query must contain at most ${queryLimit} characters for ${accessLevel} access.`
    );
  }
  if (
    input.maxResults !== undefined &&
    (!Number.isInteger(input.maxResults) ||
      input.maxResults < 10 ||
      input.maxResults > 100)
  ) {
    throw new Error("maxResults must be an integer from 10 through 100.");
  }
}

function validateSearchWindow(input: SearchRecentPostsInput): void {
  if (input.startTime !== undefined && input.sinceId !== undefined) {
    throw new Error("Provide at most one of startTime and sinceId.");
  }
  if (input.endTime !== undefined && input.untilId !== undefined) {
    throw new Error("Provide at most one of endTime and untilId.");
  }
  const startTime = validateTimestamp("startTime", input.startTime);
  const endTime = validateTimestamp("endTime", input.endTime);
  if (
    startTime !== undefined &&
    endTime !== undefined &&
    startTime >= endTime
  ) {
    throw new Error("startTime must be earlier than endTime.");
  }
}

function validateCursorOptions(input: SearchRecentPostsInput): void {
  validatePostId("sinceId", input.sinceId);
  validatePostId("untilId", input.untilId);
  if (input.nextToken !== undefined && !input.nextToken.trim()) {
    throw new Error("nextToken must not be empty when provided.");
  }
  if (
    input.sortOrder !== undefined &&
    input.sortOrder !== "recency" &&
    input.sortOrder !== "relevancy"
  ) {
    throw new Error('sortOrder must be "recency" or "relevancy".');
  }
}

function validateFieldOptions(options: XRecentSearchOptions | undefined): void {
  validateOptionList("options.expansions", options?.expansions, EXPANSION_SET);
  validateOptionList(
    "options.mediaFields",
    options?.mediaFields,
    MEDIA_FIELD_SET
  );
  validateOptionList(
    "options.placeFields",
    options?.placeFields,
    PLACE_FIELD_SET
  );
  validateOptionList("options.pollFields", options?.pollFields, POLL_FIELD_SET);
  validateOptionList("options.postFields", options?.postFields, POST_FIELD_SET);
  validateOptionList("options.userFields", options?.userFields, USER_FIELD_SET);
}

function validateTimestamp(
  key: string,
  value: string | undefined
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  if (!RFC3339_TIMESTAMP_PATTERN.test(value) || !Number.isFinite(timestamp)) {
    throw new Error(`${key} must use a valid RFC 3339 timestamp.`);
  }
  return timestamp;
}

function validatePostId(key: string, value: string | undefined): void {
  if (value !== undefined && !isPostId(value)) {
    throw new Error(`${key} must contain 1 to 19 digits.`);
  }
}

function validateOptionList(
  key: string,
  values: readonly string[] | undefined,
  allowedValues: ReadonlySet<string>
): void {
  if (values === undefined) {
    return;
  }
  if (values.length === 0) {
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

function setParameter(url: URL, key: string, value: string | undefined): void {
  if (value !== undefined) {
    url.searchParams.set(key, value);
  }
}

function setNumberParameter(
  url: URL,
  key: string,
  value: number | undefined
): void {
  if (value !== undefined) {
    url.searchParams.set(key, String(value));
  }
}

function setListParameter(
  url: URL,
  key: string,
  values: readonly string[] | undefined
): void {
  if (values !== undefined) {
    url.searchParams.set(key, values.join(","));
  }
}

function isOptionalPostId(value: unknown): value is string | undefined {
  return value === undefined || isPostId(value);
}

function isPostId(value: unknown): value is string {
  return typeof value === "string" && POST_ID_PATTERN.test(value);
}

function isOptionalSnowflakeArray(
  value: unknown,
  requireSnowflakeIds = true
): value is string[] | undefined {
  if (value === undefined) {
    return true;
  }
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every(
    (item) =>
      typeof item === "string" &&
      (requireSnowflakeIds ? isPostId(item) : item.length > 0)
  );
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === "number" && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
