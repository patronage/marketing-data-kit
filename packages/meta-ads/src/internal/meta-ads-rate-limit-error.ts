import { MetaAdsApiError } from "./meta-ads-api-error.js";
import type { GraphApiError } from "./types.js";

/**
 * Meta throttled a request and the client stopped retrying it: the attempts
 * or the waiting budget ran out, the wait would pass the caller's deadline,
 * or Meta reported a spent hourly or daily quota. Meta refuses a throttled
 * call before acting on it, so nothing the request asked for was applied.
 */
export class MetaAdsRateLimitError extends MetaAdsApiError {
  /** Requests sent, the first included. */
  readonly attempts: number;
  /**
   * Meta reported an hourly or daily quota as spent (subcode 1487632 or
   * 1885172), which a short retry cannot clear. The subcode stays in
   * `errorSubcode`.
   */
  readonly quotaExhausted: boolean;
  /** How long Meta says to wait before trying again, when it says. */
  readonly retryAfterMs: number | undefined;

  constructor(
    error: GraphApiError,
    evidence: {
      attempts: number;
      quotaExhausted?: boolean;
      retryAfterMs: number | undefined;
    }
  ) {
    super(error);
    this.name = "MetaAdsRateLimitError";
    this.attempts = evidence.attempts;
    this.quotaExhausted = evidence.quotaExhausted === true;
    this.retryAfterMs = evidence.retryAfterMs;
  }
}
