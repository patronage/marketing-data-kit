import { MetaAdsDeadlineError } from "./meta-ads-deadline-error.js";
import { MetaAdsRateLimitError } from "./meta-ads-rate-limit-error.js";
import type { GraphApiError } from "./types.js";

/**
 * Graph error codes Meta answers a throttled call with: 4 (app), 17 (user or
 * ad account), 32 (Page), 613 (custom rate limit), and 80000–80014 (business
 * use case limits, such as 80004 for ads management). See
 * https://developers.facebook.com/docs/graph-api/overview/rate-limiting.
 */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const BUSINESS_USE_CASE_CODES = { first: 80_000, last: 80_014 };

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
const BACKOFF_BASE_MS = 2000;

/** Whether a Graph error code means Meta throttled the call. */
export function isMetaRateLimitCode(code: number | undefined): boolean {
  if (code === undefined) {
    return false;
  }
  return (
    RATE_LIMIT_CODES.has(code) ||
    (code >= BUSINESS_USE_CASE_CODES.first &&
      code <= BUSINESS_USE_CASE_CODES.last)
  );
}

/**
 * Subcodes Meta documents for quotas a retry within seconds or minutes cannot
 * clear (https://developers.facebook.com/docs/marketing-api/overview/rate-limiting):
 * 613/1487632, an ad set budget changed more than 4 times in an hour;
 * 613/1487225, ad creation limited by the account's daily spend limit;
 * 17/1885172, the account spending limit changed more than 10 times in a
 * day. Every other documented rate-limit subcode is a short-term throttle.
 */
const QUOTA_SUBCODES = new Set([1_487_225, 1_487_632, 1_885_172]);

/** 2001-09-09 in epoch milliseconds; a smaller time is likely in seconds. */
const MIN_EPOCH_MS = 1_000_000_000_000;

/** How long a client keeps retrying a throttled or failed call. */
export interface MetaRateLimitPolicy {
  /**
   * A time, in whole epoch milliseconds, at or after which the client sends
   * nothing more, first attempts and resends alike, across every call; a
   * retry wait must end before it. Leave headroom for the last answer to
   * arrive (Loop passes its lease end minus 30 s). Default: none.
   */
  deadlineAt?: number;
  /** Requests sent at most for one throttled call, the first included. Default 4. */
  maxAttempts?: number;
  /**
   * Total time one call spends waiting between attempts, throttled or
   * transient (HTTP 429 or 5xx on a read). Default 30 s.
   */
  maxWaitMs?: number;
}

/** A validated policy, with its defaults applied. */
export interface ResolvedMetaRateLimitPolicy {
  deadlineAt: number | undefined;
  maxAttempts: number;
  maxWaitMs: number;
}

const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_MAX_WAIT_MS = 30_000;

/**
 * Applies the defaults and refuses any value that would remove a bound: a
 * NaN or infinity, a fractional or non-positive attempt count, or a negative
 * wait.
 */
export function resolveMetaRateLimitPolicy(
  policy: MetaRateLimitPolicy | undefined
): ResolvedMetaRateLimitPolicy {
  const maxAttempts = policy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const maxWaitMs = policy?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const deadlineAt = policy?.deadlineAt;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(
      "Meta rateLimit.maxAttempts must be a whole number of at least 1."
    );
  }
  if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0) {
    throw new RangeError(
      "Meta rateLimit.maxWaitMs must be a finite number of at least 0."
    );
  }
  if (
    deadlineAt !== undefined &&
    (!Number.isSafeInteger(deadlineAt) || deadlineAt < MIN_EPOCH_MS)
  ) {
    throw new RangeError(
      "Meta rateLimit.deadlineAt must be a whole time in epoch milliseconds (seconds are refused)."
    );
  }
  return { deadlineAt, maxAttempts, maxWaitMs };
}

function isQuotaExhausted(error: GraphApiError): boolean {
  return (
    error.error_subcode !== undefined && QUOTA_SUBCODES.has(error.error_subcode)
  );
}

function parseJson(raw: string | null): unknown {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function retryAfterMs(raw: string | null): number | undefined {
  if (!raw) {
    return undefined;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * MS_PER_SECOND;
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** The longest `estimated_time_to_regain_access` (minutes) across use cases. */
function businessUseCaseWaitMs(raw: string | null): number | undefined {
  const usage = parseJson(raw);
  if (typeof usage !== "object" || usage === null) {
    return undefined;
  }
  let longest: number | undefined;
  for (const entries of Object.values(usage)) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      const minutes = positiveNumber(
        (entry as { estimated_time_to_regain_access?: unknown })
          ?.estimated_time_to_regain_access
      );
      if (minutes !== undefined) {
        longest = Math.max(longest ?? 0, minutes * MS_PER_MINUTE);
      }
    }
  }
  return longest;
}

/** `reset_time_duration` (seconds) from the ad account usage header. */
function adAccountWaitMs(raw: string | null): number | undefined {
  const usage = parseJson(raw);
  const seconds = positiveNumber(
    (usage as { reset_time_duration?: unknown } | undefined)
      ?.reset_time_duration
  );
  return seconds === undefined ? undefined : seconds * MS_PER_SECOND;
}

/**
 * The wait Meta asks for in a throttled response's headers, or undefined
 * when it names none: `retry-after`, else the longest of the business use
 * case and ad account usage headers' reset times.
 */
function metaRateLimitWaitMs(headers: Headers): number | undefined {
  const explicit = retryAfterMs(headers.get("retry-after"));
  if (explicit !== undefined) {
    return explicit;
  }
  const waits = [
    businessUseCaseWaitMs(headers.get("x-business-use-case-usage")),
    adAccountWaitMs(headers.get("x-ad-account-usage")),
  ].filter((wait): wait is number => wait !== undefined);
  return waits.length > 0 ? Math.max(...waits) : undefined;
}

/**
 * One call's retry budget. No request is sent at or after the client's
 * `deadlineAt`, and every wait before a resend, throttled or transient,
 * counts against the call's `maxWaitMs` and must end before `deadlineAt`.
 */
export class MetaRateLimitBudget {
  private sent = 0;
  private throttledAttempts = 0;
  private waitedMs = 0;
  private readonly policy: ResolvedMetaRateLimitPolicy;
  private readonly now: () => number;

  constructor(policy: ResolvedMetaRateLimitPolicy, now: () => number) {
    this.policy = policy;
    this.now = now;
  }

  /**
   * Counts a request about to be sent, or throws MetaAdsDeadlineError,
   * before anything is sent, when the deadline has passed.
   */
  beforeSend(request: { method: string; path: string }): void {
    const { deadlineAt } = this.policy;
    if (deadlineAt !== undefined && this.now() >= deadlineAt) {
      throw new MetaAdsDeadlineError({
        ...request,
        attempts: this.sent,
        deadlineAt,
      });
    }
    this.sent += 1;
  }

  /**
   * Reserves a wait when it fits the call's budget and ends before the
   * deadline, so the resend after it may still be sent.
   */
  reserve(waitMs: number): boolean {
    const { deadlineAt, maxWaitMs } = this.policy;
    const fits =
      this.waitedMs + waitMs <= maxWaitMs &&
      (deadlineAt === undefined || this.now() + waitMs < deadlineAt);
    if (fits) {
      this.waitedMs += waitMs;
    }
    return fits;
  }

  /**
   * The wait before resending a throttled call. Throws MetaAdsRateLimitError
   * instead when the call should stop: a spent hourly or daily quota, its
   * last attempt, or a wait past the budget or the deadline.
   */
  throttled(error: GraphApiError, headers: Headers): number {
    this.throttledAttempts += 1;
    const asked = metaRateLimitWaitMs(headers);
    const evidence = { attempts: this.throttledAttempts, retryAfterMs: asked };
    if (isQuotaExhausted(error)) {
      throw new MetaAdsRateLimitError(error, {
        ...evidence,
        quotaExhausted: true,
      });
    }
    const waitMs = asked ?? BACKOFF_BASE_MS * 2 ** (this.throttledAttempts - 1);
    if (
      this.throttledAttempts >= this.policy.maxAttempts ||
      !this.reserve(waitMs)
    ) {
      throw new MetaAdsRateLimitError(error, evidence);
    }
    return waitMs;
  }
}
