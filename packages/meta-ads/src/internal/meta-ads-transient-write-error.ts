import { MetaAdsApiError } from "./meta-ads-api-error.js";
import type { GraphApiError } from "./types.js";

/**
 * Meta answered a sent write with a Graph error it documents as unknown or
 * temporary: code 1, code 2, or any error marked `is_transient`. Meta may
 * not have finished handling the write, so it may have landed. It stays a
 * `MetaAdsApiError`, so a caller that reads only Meta's error keeps its
 * handling; Code Mode reports it as `provider_ambiguous` with the trace in
 * `fbtraceId`, and nothing resends it (#2831).
 * @see https://developers.facebook.com/docs/graph-api/guides/error-handling
 */
export class MetaAdsTransientWriteError extends MetaAdsApiError {
  readonly method: string;
  readonly path: string;
  readonly status: number;

  constructor(
    error: GraphApiError,
    request: { method: string; path: string; status: number }
  ) {
    super(error);
    this.name = "MetaAdsTransientWriteError";
    this.method = request.method;
    this.path = request.path;
    this.status = request.status;
  }
}
