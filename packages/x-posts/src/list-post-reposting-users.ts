import { XApiError } from "./internal/x-api-error.js";
import {
  parseXRateLimitMetadata,
  parseXUserLookupPost,
  parseXUserRecord,
} from "./internal/x-api-response.js";
import { getProviderCapabilities } from "./provider-capabilities.js";
import { X_POST_FIELDS, X_USER_EXPANSIONS, X_USER_FIELDS } from "./types.js";
import type {
  XPostField,
  XProviderName,
  XProviderCapabilities,
  XRateLimitMetadata,
  XUserExpansion,
  XUserField,
  XUserLookupPost,
  XUserRecord,
} from "./types.js";

const POST_ID_PATTERN = /^[0-9]{1,19}$/u;

export interface XPostRepostingUsersOptions {
  expansions?: readonly XUserExpansion[];
  postFields?: readonly XPostField[];
  userFields?: readonly XUserField[];
}

export interface ListPostRepostingUsersInput {
  maxResults?: number;
  options?: XPostRepostingUsersOptions;
  paginationToken?: string;
  postId: string;
  provider?: XProviderName;
  xApiBearerToken?: string;
}

export interface ListPostRepostingUsersDependencies {
  createProvider?: (
    provider: XProviderName,
    input: ListPostRepostingUsersInput
  ) => XPostRepostingUsersProvider;
  fetchImpl?: typeof fetch;
}

interface XPostRepostingUsersProvider {
  readonly capabilities: XProviderCapabilities;
  listPostRepostingUsers: () => Promise<ListPostRepostingUsersResult>;
}

export interface XPostRepostingUsersProblem {
  detail?: string;
  status?: number;
  title: string;
  type: string;
}

export interface XPostRepostingUsersIncludes {
  posts: XUserLookupPost[];
  users: XUserRecord[];
}

export interface XPostRepostingUsersMeta {
  nextToken?: string;
  previousToken?: string;
  resultCount?: number;
}

export interface ListPostRepostingUsersResult {
  data: XUserRecord[];
  errors: XPostRepostingUsersProblem[];
  includes: XPostRepostingUsersIncludes;
  meta: XPostRepostingUsersMeta;
  provider: "x-api";
  rateLimit: XRateLimitMetadata;
  warnings: string[];
}

class XApiPostRepostingUsersProvider implements XPostRepostingUsersProvider {
  readonly capabilities: XPostRepostingUsersProvider["capabilities"] =
    getProviderCapabilities("x-api");
  private readonly fetchImpl: typeof fetch;
  private readonly input: ListPostRepostingUsersInput;

  constructor(
    input: ListPostRepostingUsersInput,
    fetchImpl: typeof fetch = fetch
  ) {
    this.fetchImpl = fetchImpl;
    this.input = input;
  }

  async listPostRepostingUsers(): Promise<ListPostRepostingUsersResult> {
    const token = this.input.xApiBearerToken;
    if (!token) {
      throw new Error("x-api provider requires xApiBearerToken.");
    }

    const response = await this.fetchImpl(buildUrl(this.input), {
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
        "X API reposting users request returned invalid JSON."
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
        "X API reposting users request returned an invalid response payload."
      );
    }
    return { ...parsed, provider: "x-api", rateLimit };
  }
}

export async function listPostRepostingUsers(
  input: ListPostRepostingUsersInput,
  dependencies: ListPostRepostingUsersDependencies = {}
): Promise<ListPostRepostingUsersResult> {
  validateInput(input);
  const provider = input.provider ?? "x-api";
  if (!getProviderCapabilities(provider)["list-post-reposting-users"]) {
    throw new Error(
      `Provider "${provider}" does not support the list-post-reposting-users operation.`
    );
  }
  const providerInstance = dependencies.createProvider
    ? dependencies.createProvider(provider, input)
    : new XApiPostRepostingUsersProvider(input, dependencies.fetchImpl);
  return await providerInstance.listPostRepostingUsers();
}

function buildUrl(input: ListPostRepostingUsersInput): string {
  // GET /2/tweets/:id/retweeted_by and its pagination parameters.
  // https://docs.x.com/x-api/posts/get-reposted-by
  // The endpoint documents a base32hex pagination token. This wrapper deliberately
  // preserves non-empty server-provided tokens without enforcing that format.
  // The published per-app and per-user limit is 75 requests per 15 minutes.
  // https://docs.x.com/x-api/fundamentals/rate-limits
  const url = new URL(
    `https://api.x.com/2/tweets/${input.postId}/retweeted_by`
  );
  setParameter(url, "max_results", input.maxResults);
  setParameter(url, "pagination_token", input.paginationToken);
  setListParameter(url, "expansions", input.options?.expansions);
  setListParameter(url, "post.fields", input.options?.postFields);
  setListParameter(url, "user.fields", input.options?.userFields);
  return url.toString();
}

function parseResponse(
  payload: unknown
): Omit<ListPostRepostingUsersResult, "provider" | "rateLimit"> | undefined {
  if (
    !isRecord(payload) ||
    (payload.data === undefined &&
      payload.errors === undefined &&
      payload.meta === undefined)
  ) {
    return undefined;
  }
  const data = parseArray(payload.data, parseXUserRecord);
  const errors = parseArray(payload.errors, parseProblem);
  const includes = parseIncludes(payload.includes);
  const meta = parseMeta(payload.meta);
  return data && errors && includes && meta
    ? {
        data: data.items,
        errors: errors.items,
        includes: includes.value,
        meta,
        warnings: [
          ...droppedRowWarning("data", data.droppedCount),
          ...droppedRowWarning("errors", errors.droppedCount),
          ...includes.warnings,
        ],
      }
    : undefined;
}

function parseIncludes(
  value: unknown
): { value: XPostRepostingUsersIncludes; warnings: string[] } | undefined {
  if (value === undefined) {
    return { value: { posts: [], users: [] }, warnings: [] };
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const posts = parseArray(value.posts, parseXUserLookupPost);
  const users = parseArray(value.users, parseXUserRecord);
  return posts && users
    ? {
        value: { posts: posts.items, users: users.items },
        warnings: [
          ...droppedRowWarning("includes.posts", posts.droppedCount),
          ...droppedRowWarning("includes.users", users.droppedCount),
        ],
      }
    : undefined;
}

function parseProblem(value: unknown): XPostRepostingUsersProblem | undefined {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    typeof value.type !== "string" ||
    !isOptionalString(value.detail) ||
    !isOptionalNonNegativeInteger(value.status)
  ) {
    return undefined;
  }
  return {
    ...(value.detail === undefined ? {} : { detail: value.detail }),
    ...(value.status === undefined ? {} : { status: value.status }),
    title: value.title,
    type: value.type,
  };
}

function parseMeta(value: unknown): XPostRepostingUsersMeta | undefined {
  if (value === undefined) {
    return {};
  }
  if (
    !isRecord(value) ||
    !isOptionalString(value.next_token) ||
    !isOptionalString(value.previous_token) ||
    !isOptionalNonNegativeInteger(value.result_count)
  ) {
    return undefined;
  }
  return {
    ...(value.next_token === undefined ? {} : { nextToken: value.next_token }),
    ...(value.previous_token === undefined
      ? {}
      : { previousToken: value.previous_token }),
    ...(value.result_count === undefined
      ? {}
      : { resultCount: value.result_count }),
  };
}

function parseArray<T>(
  value: unknown,
  parseItem: (item: unknown) => T | undefined
): ParsedArray<T> | undefined {
  if (value === undefined) {
    return { droppedCount: 0, items: [] };
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parsed: T[] = [];
  let droppedCount = 0;
  for (const item of value) {
    const parsedItem = parseItem(item);
    if (!parsedItem) {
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
        `Dropped ${droppedCount} malformed X API reposting-users ${source} row${droppedCount === 1 ? "" : "s"}.`,
      ];
}

const POST_FIELD_SET: ReadonlySet<string> = new Set(X_POST_FIELDS);
const USER_EXPANSION_SET: ReadonlySet<string> = new Set(X_USER_EXPANSIONS);
const USER_FIELD_SET: ReadonlySet<string> = new Set(X_USER_FIELDS);

function validateInput(input: ListPostRepostingUsersInput): void {
  if (!POST_ID_PATTERN.test(input.postId)) {
    throw new Error("postId must contain 1 to 19 digits.");
  }
  if (
    input.maxResults !== undefined &&
    (!Number.isSafeInteger(input.maxResults) ||
      input.maxResults < 1 ||
      input.maxResults > 100)
  ) {
    throw new Error("maxResults must be an integer from 1 through 100.");
  }
  if (input.paginationToken !== undefined && !input.paginationToken.trim()) {
    throw new Error("paginationToken must not be empty when provided.");
  }
  validateOption(
    "options.expansions",
    input.options?.expansions,
    USER_EXPANSION_SET
  );
  validateOption(
    "options.postFields",
    input.options?.postFields,
    POST_FIELD_SET
  );
  validateOption(
    "options.userFields",
    input.options?.userFields,
    USER_FIELD_SET
  );
}

function validateOption(
  key: string,
  values: readonly string[] | undefined,
  allowed: ReadonlySet<string>
): void {
  if (values === undefined) {
    return;
  }
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error(`${key} must not be empty when provided.`);
  }
  const seen = new Set<string>();
  for (const value of values) {
    if (!allowed.has(value)) {
      throw new Error(`${key} contains unsupported value "${value}".`);
    }
    if (seen.has(value)) {
      throw new Error(`${key} must not contain duplicate values.`);
    }
    seen.add(value);
  }
}

function setParameter(
  url: URL,
  key: string,
  value: number | string | undefined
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

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isOptionalNonNegativeInteger(
  value: unknown
): value is number | undefined {
  return (
    value === undefined || (Number.isSafeInteger(value) && Number(value) >= 0)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
