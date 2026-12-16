import type { LinkedInApiErrorBody } from "./types.js";

export class LinkedInAdsApiError extends Error {
  readonly body: LinkedInApiErrorBody | undefined;
  readonly status: number;
  readonly requestId?: string;

  constructor(status: number, body?: LinkedInApiErrorBody, requestId?: string) {
    super(body?.message ?? `LinkedIn API request failed: HTTP ${status}`);
    this.name = "LinkedInAdsApiError";
    this.status = status;
    this.requestId = requestId;
    this.body = body;
  }
}
