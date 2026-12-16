import type {
  XRateLimitMetadata,
  XUserPublicMetrics,
  XUserRecord,
  XUserLookupPost,
  XUserLookupProblem,
} from "../types.js";

export interface ParsedXUserLookupResponse {
  errors: XUserLookupProblem[];
  includedPosts: XUserLookupPost[];
  includedUsers: XUserRecord[];
  user: XUserRecord;
}

export function parseXRateLimitMetadata(headers: Headers): XRateLimitMetadata {
  return {
    ...parseHeader("limit", headers.get("x-rate-limit-limit")),
    ...parseHeader("remaining", headers.get("x-rate-limit-remaining")),
    ...parseHeader("resetEpochSeconds", headers.get("x-rate-limit-reset")),
  };
}

export function parseXUserLookupResponse(
  payload: unknown
): ParsedXUserLookupResponse | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }

  const user = parseXUserRecord(payload.data);
  const errors = parseArray(payload.errors, parseXUserLookupProblem);
  if (!user || !errors) {
    return undefined;
  }

  const { includes } = payload;
  if (includes === undefined) {
    return { errors, includedPosts: [], includedUsers: [], user };
  }
  if (!isRecord(includes)) {
    return undefined;
  }

  const includedPosts = parseArray(includes.posts, parseXUserLookupPost);
  const includedUsers = parseArray(includes.users, parseXUserRecord);
  if (!includedPosts || !includedUsers) {
    return undefined;
  }

  return { errors, includedPosts, includedUsers, user };
}

function parseArray<T>(
  value: unknown,
  parseItem: (item: unknown) => T | undefined
): T[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const parsed: T[] = [];
  for (const item of value) {
    const parsedItem = parseItem(item);
    if (!parsedItem) {
      return undefined;
    }
    parsed.push(parsedItem);
  }
  return parsed;
}

function parseHeader(
  key: keyof XRateLimitMetadata,
  value: string | null
): Partial<XRateLimitMetadata> {
  if (!value || !/^\d+$/u.test(value)) {
    return {};
  }

  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? { [key]: parsed } : {};
}

function parsePublicMetrics(value: unknown): XUserPublicMetrics | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const followersCount = value.followers_count;
  const followingCount = value.following_count;
  const likeCount = value.like_count;
  const listedCount = value.listed_count;
  const mediaCount = value.media_count;
  const postCount = value.post_count;
  if (
    !isNonNegativeNumber(followersCount) ||
    !isNonNegativeNumber(followingCount) ||
    !isNonNegativeNumber(likeCount) ||
    !isNonNegativeNumber(listedCount) ||
    !isNonNegativeNumber(mediaCount) ||
    !isNonNegativeNumber(postCount)
  ) {
    return undefined;
  }

  return {
    followersCount,
    followingCount,
    likeCount,
    listedCount,
    mediaCount,
    postCount,
  };
}

export function parseXUserLookupPost(
  value: unknown
): XUserLookupPost | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.text !== "string"
  ) {
    return undefined;
  }

  if (!isOptionalString(value.created_at)) {
    return undefined;
  }

  return {
    ...value,
    ...(value.created_at === undefined ? {} : { createdAt: value.created_at }),
    id: value.id,
    text: value.text,
  };
}

export function parseXUserRecord(value: unknown): XUserRecord | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.username !== "string"
  ) {
    return undefined;
  }

  if (
    !isOptionalString(value.created_at) ||
    !isOptionalString(value.description) ||
    !isOptionalString(value.most_recent_post_id) ||
    !isOptionalString(value.pinned_post_id) ||
    !isOptionalBoolean(value.verified)
  ) {
    return undefined;
  }

  const affiliationUserIds = parseAffiliationUserIds(value.affiliation);
  if (!affiliationUserIds.valid) {
    return undefined;
  }

  const fields: ParsedXUserFields = {
    createdAt: value.created_at,
    description: value.description,
    id: value.id,
    mostRecentPostId: value.most_recent_post_id,
    name: value.name,
    pinnedPostId: value.pinned_post_id,
    username: value.username,
    verified: value.verified,
  };

  if (value.public_metrics === undefined) {
    return buildUserRecord(value, fields, affiliationUserIds.value);
  }

  const publicMetrics = parsePublicMetrics(value.public_metrics);
  if (!publicMetrics) {
    return undefined;
  }

  return buildUserRecord(
    value,
    fields,
    affiliationUserIds.value,
    publicMetrics
  );
}

interface ParsedXUserFields {
  createdAt?: string;
  description?: string;
  id: string;
  mostRecentPostId?: string;
  name: string;
  pinnedPostId?: string;
  username: string;
  verified?: boolean;
}

function buildUserRecord(
  value: Record<string, unknown>,
  fields: ParsedXUserFields,
  affiliationUserIds?: string[],
  publicMetrics?: XUserPublicMetrics
): XUserRecord {
  return {
    ...value,
    ...(affiliationUserIds === undefined ? {} : { affiliationUserIds }),
    ...(fields.createdAt === undefined ? {} : { createdAt: fields.createdAt }),
    ...(fields.description === undefined
      ? {}
      : { description: fields.description }),
    id: fields.id,
    ...(fields.mostRecentPostId === undefined
      ? {}
      : { mostRecentPostId: fields.mostRecentPostId }),
    name: fields.name,
    ...(fields.pinnedPostId === undefined
      ? {}
      : { pinnedPostId: fields.pinnedPostId }),
    ...(publicMetrics === undefined ? {} : { publicMetrics }),
    username: fields.username,
    ...(fields.verified === undefined ? {} : { verified: fields.verified }),
  };
}

function parseXUserLookupProblem(
  value: unknown
): XUserLookupProblem | undefined {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    typeof value.type !== "string" ||
    !isOptionalString(value.detail) ||
    !isOptionalString(value.parameter) ||
    !isOptionalString(value.resource_id) ||
    !isOptionalString(value.resource_type) ||
    !isOptionalNonNegativeInteger(value.status) ||
    !isOptionalString(value.value)
  ) {
    return undefined;
  }

  return {
    ...value,
    ...(value.detail === undefined ? {} : { detail: value.detail }),
    ...(value.parameter === undefined ? {} : { parameter: value.parameter }),
    ...(value.resource_id === undefined
      ? {}
      : { resourceId: value.resource_id }),
    ...(value.resource_type === undefined
      ? {}
      : { resourceType: value.resource_type }),
    ...(value.status === undefined ? {} : { status: value.status }),
    title: value.title,
    type: value.type,
    ...(value.value === undefined ? {} : { value: value.value }),
  };
}

interface OptionalParse<T> {
  valid: boolean;
  value?: T;
}

function parseAffiliationUserIds(value: unknown): OptionalParse<string[]> {
  if (value === undefined) {
    return { valid: true };
  }
  if (!isRecord(value)) {
    return { valid: false };
  }
  if (value.user_id === undefined) {
    return { valid: true };
  }
  if (
    !Array.isArray(value.user_id) ||
    value.user_id.some((item) => typeof item !== "string")
  ) {
    return { valid: false };
  }
  return { valid: true, value: value.user_id };
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function isOptionalNonNegativeInteger(
  value: unknown
): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0)
  );
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
