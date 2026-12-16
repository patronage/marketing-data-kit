import { XApiError } from "../internal/x-api-error.js";
import {
  parseXRateLimitMetadata,
  parseXUserLookupResponse,
} from "../internal/x-api-response.js";
import { getProviderCapabilities } from "../provider-capabilities.js";
import type { LookupUserInput, LookupUserResult } from "../types.js";
import type { XUserLookupProvider } from "./provider.js";

export class XApiUserLookupProvider implements XUserLookupProvider {
  readonly capabilities: XUserLookupProvider["capabilities"] =
    getProviderCapabilities("x-api");
  private readonly fetchImpl: typeof fetch;
  private readonly input: LookupUserInput;

  constructor(input: LookupUserInput, fetchImpl: typeof fetch = fetch) {
    this.input = input;
    this.fetchImpl = fetchImpl;
  }

  async lookupUser(): Promise<LookupUserResult> {
    const token = this.input.xApiBearerToken;
    if (!token) {
      throw new Error("x-api provider requires xApiBearerToken.");
    }

    const response = await this.fetchImpl(buildUserLookupUrl(this.input), {
      headers: { Authorization: `Bearer ${token}` },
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
        "X API user lookup returned invalid JSON."
      );
    }

    if (!response.ok) {
      throw new XApiError(response.status, payload, rateLimit);
    }

    const parsed = parseXUserLookupResponse(payload);
    if (!parsed) {
      throw new XApiError(
        response.status,
        payload,
        rateLimit,
        "X API user lookup returned an invalid response payload."
      );
    }

    return { ...parsed, provider: "x-api", rateLimit };
  }
}

function buildUserLookupUrl(input: LookupUserInput): string {
  // GET /2/users/:id and its user-field parameters.
  // https://docs.x.com/x-api/users/get-user-by-id
  // X API plan availability, plus app-only Bearer and OAuth user-token
  // rate-limit contexts, are documented separately.
  // https://docs.x.com/x-api/overview
  // https://docs.x.com/x-api/fundamentals/rate-limits
  const url =
    input.id === undefined
      ? buildUsernameLookupUrl(input.username)
      : new URL(`https://api.x.com/2/users/${input.id}`);
  const { options } = input;

  setListParameter(url, "expansions", options?.expansions);
  setListParameter(url, "post.fields", options?.postFields);
  setListParameter(
    url,
    "user.fields",
    options?.userFields ?? ["public_metrics"]
  );
  return url.toString();
}

function buildUsernameLookupUrl(username: string): URL {
  // GET /2/users/by/username/:username and its user-field parameters.
  // https://docs.x.com/x-api/users/get-user-by-username
  // X API plan availability, plus app-only Bearer and OAuth user-token
  // rate-limit contexts, are documented separately.
  // https://docs.x.com/x-api/overview
  // https://docs.x.com/x-api/fundamentals/rate-limits
  return new URL(
    `https://api.x.com/2/users/by/username/${encodeURIComponent(username)}`
  );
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
