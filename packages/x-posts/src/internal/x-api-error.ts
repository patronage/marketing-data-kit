import type { XRateLimitMetadata } from "../types.js";

export class XApiError extends Error {
  readonly payload: unknown;
  readonly rateLimit: XRateLimitMetadata;
  readonly status: number;

  constructor(
    status: number,
    payload: unknown,
    rateLimit: XRateLimitMetadata,
    message?: string
  ) {
    super(
      message ??
        findErrorDetail(payload) ??
        `X API request failed: HTTP ${status}`
    );
    this.name = "XApiError";
    this.payload = payload;
    this.rateLimit = rateLimit;
    this.status = status;
  }
}

function findErrorDetail(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }

  if (typeof payload.detail === "string") {
    return payload.detail;
  }

  if (typeof payload.message === "string") {
    return payload.message;
  }

  if (!Array.isArray(payload.errors)) {
    return undefined;
  }

  for (const error of payload.errors) {
    if (isRecord(error) && typeof error.detail === "string") {
      return error.detail;
    }
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
