/**
 * #2233 round 10b: bounded retries for Google Ads read requests.
 *
 * A read (GoogleAdsService search/searchStream, KeywordPlanIdeaService
 * GenerateKeywordIdeas and GenerateKeywordHistoricalMetrics) that fails with
 * a rate-limit or transient server status is retried a few times, waiting the
 * `retryDelay` the error carries (QuotaErrorDetails.retry_delay, or a
 * google.rpc.RetryInfo detail) plus jitter, with exponential backoff when no
 * delay is given. Mutations are never retried.
 *
 * Sources (checked 2026-09-28):
 * - https://developers.google.com/google-ads/api/docs/productionize/rate-limits
 *   (rate-limited requests fail with RESOURCE_TEMPORARILY_EXHAUSTED)
 * - https://developers.google.com/google-ads/api/reference/rpc/v24/QuotaErrorDetails
 *   (retry_delay: "Backoff period that customers should wait before sending
 *   next request")
 * - https://developers.google.com/google-ads/api/docs/best-practices/error-types
 *   (retryable errors: retry with exponential backoff)
 */

/** Read methods that are safe to repeat. */
const READ_PATH =
  /(?:\/googleAds:search(?:Stream)?|:generateKeywordIdeas|:generateKeywordHistoricalMetrics)$/u;
/** HTTP statuses for RESOURCE_EXHAUSTED, INTERNAL, and UNAVAILABLE. */
const TRANSIENT_STATUSES = new Set([429, 500, 503]);
export const READ_RETRY_MAX_ATTEMPTS = 3;
/** No single wait, nor all waits together, may exceed these. */
const MAXIMUM_WAIT_MS = 15_000;
const MAXIMUM_TOTAL_WAIT_MS = 30_000;
const BASE_BACKOFF_MS = 1000;
const MAXIMUM_JITTER_MS = 250;
const DURATION = /^(?<seconds>\d+(?:\.\d+)?)s$/u;

export function isRetryableReadPath(path: string): boolean {
  return READ_PATH.test(path);
}

export function isTransientStatus(status: number): boolean {
  return TRANSIENT_STATUSES.has(status);
}

function durationMs(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const seconds = DURATION.exec(value.trim())?.groups?.seconds;
  return seconds === undefined ? null : Math.round(Number(seconds) * 1000);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      )
    : [];
}

/**
 * The server's requested delay from an error body: the largest
 * `quotaErrorDetails.retryDelay` in a GoogleAdsFailure, or a
 * google.rpc.RetryInfo `retryDelay`. Null when the body names none.
 */
export function requestedRetryDelayMs(bodyText: string): number | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const error =
    typeof body === "object" && body !== null
      ? (body as { error?: { details?: unknown } }).error
      : undefined;
  const delays = records(error?.details).flatMap((detail) => [
    durationMs(detail.retryDelay),
    ...records(detail.errors).map((failure) => {
      const details = failure.details as
        | { quotaErrorDetails?: { retryDelay?: unknown } }
        | undefined;
      return durationMs(details?.quotaErrorDetails?.retryDelay);
    }),
  ]);
  const known = delays.filter((delay): delay is number => delay !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

/**
 * The wait before retry `attempt` (1-based), or null when the retry would
 * break the per-wait or total bound.
 */
export function readRetryWaitMs(input: {
  attempt: number;
  random: () => number;
  requestedMs: number | null;
  waitedMs: number;
}): number | null {
  const base =
    input.requestedMs ?? BASE_BACKOFF_MS * 2 ** Math.max(0, input.attempt - 1);
  const wait = base + Math.floor(input.random() * MAXIMUM_JITTER_MS);
  if (wait > MAXIMUM_WAIT_MS || input.waitedMs + wait > MAXIMUM_TOTAL_WAIT_MS) {
    return null;
  }
  return wait;
}
