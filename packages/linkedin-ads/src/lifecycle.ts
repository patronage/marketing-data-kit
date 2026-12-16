export interface LinkedInTokenSet {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  refreshTokenExpiresAt?: number;
  scopes: string[];
}

export type LinkedInTokenLifecycleResult =
  | { status: "current"; tokens: LinkedInTokenSet }
  | { status: "refreshed"; tokens: LinkedInTokenSet }
  | {
      status: "reauthorization-required";
      reason: "refresh-token-unavailable" | "refresh-token-expired";
    };

export interface LinkedInTokenLifecycleOptions {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: number;
  refreshSkewMs?: number;
  token: LinkedInTokenSet;
}

interface LinkedInRefreshResponseBody {
  access_token?: string;
  error?: string;
  error_description?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

/** What kind of body a refresh response carried, never the body itself. */
export type LinkedInRefreshContentType = "html" | "json" | "other";

/**
 * A refresh LinkedIn did not complete and did not reject as a bad refresh
 * token: a refusal page, a body that is not JSON, or any other OAuth error.
 * The refresh token may still be good, so callers must not ask for a new
 * sign-in. `oauthError` is LinkedIn's own `error` value, when it sent one.
 */
export class LinkedInTokenRefreshError extends Error {
  readonly contentType: LinkedInRefreshContentType;
  readonly oauthError: string | undefined;
  readonly status: number;

  constructor(input: {
    contentType: LinkedInRefreshContentType;
    description?: string;
    oauthError?: string;
    status: number;
  }) {
    super(
      `LinkedIn token refresh failed: ${input.oauthError ?? `HTTP ${input.status}`}${input.description ? ` — ${input.description}` : ""}`
    );
    this.name = "LinkedInTokenRefreshError";
    this.contentType = input.contentType;
    this.oauthError = input.oauthError;
    this.status = input.status;
  }
}

/**
 * LinkedIn documents a bad refresh token as HTTP 400 `invalid_request` with
 * this message; RFC 6749 names the same case `invalid_grant`.
 */
const REJECTED_REFRESH_TOKEN = /refresh token is invalid, expired or revoked/iu;

function refreshTokenRejected(
  status: number,
  body: LinkedInRefreshResponseBody
): boolean {
  if (status !== 400 && status !== 401) {
    return false;
  }
  return (
    body.error === "invalid_grant" ||
    (body.error === "invalid_request" &&
      REJECTED_REFRESH_TOKEN.test(body.error_description ?? ""))
  );
}

function refreshContentType(response: Response): LinkedInRefreshContentType {
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (type.includes("json")) {
    return "json";
  }
  return type.includes("html") ? "html" : "other";
}

const REFRESH_STRING_FIELDS = [
  "access_token",
  "error",
  "error_description",
  "refresh_token",
  "scope",
] as const;
const REFRESH_NUMBER_FIELDS = [
  "expires_in",
  "refresh_token_expires_in",
] as const;

/**
 * The decoded JSON object with each known field kept only when it has its
 * documented type, or null when the body is not an object. A field of any
 * other type reads as absent, so no array or object reaches classification
 * or an error message.
 */
async function readRefreshResponse(
  response: Response
): Promise<LinkedInRefreshResponseBody | null> {
  let decoded: unknown;
  try {
    decoded = await response.json();
  } catch {
    return null;
  }
  if (
    decoded === null ||
    typeof decoded !== "object" ||
    Array.isArray(decoded)
  ) {
    return null;
  }
  const body: LinkedInRefreshResponseBody = {};
  for (const field of REFRESH_STRING_FIELDS) {
    const value: unknown = Reflect.get(decoded, field);
    if (typeof value === "string") {
      body[field] = value;
    }
  }
  for (const field of REFRESH_NUMBER_FIELDS) {
    const value: unknown = Reflect.get(decoded, field);
    if (typeof value === "number" && Number.isFinite(value)) {
      body[field] = value;
    }
  }
  return body;
}

/** Returns a current token until it enters the caller-controlled refresh window. */
// oxlint-disable-next-line eslint/complexity -- each branch is a distinct provider token-state transition kept visible in one state machine.
export async function refreshLinkedInToken(
  options: LinkedInTokenLifecycleOptions
): Promise<LinkedInTokenLifecycleResult> {
  const now = options.now ?? Date.now();
  const refreshSkewMs = options.refreshSkewMs ?? 300_000;
  if (!Number.isFinite(refreshSkewMs) || refreshSkewMs < 0) {
    throw new Error("LinkedIn token refreshSkewMs must be non-negative.");
  }
  if (options.token.expiresAt > now + refreshSkewMs) {
    return { status: "current", tokens: options.token };
  }
  if (!options.token.refreshToken) {
    return {
      status: "reauthorization-required",
      reason: "refresh-token-unavailable",
    };
  }
  if (
    options.token.refreshTokenExpiresAt !== undefined &&
    options.token.refreshTokenExpiresAt <= now
  ) {
    return {
      status: "reauthorization-required",
      reason: "refresh-token-expired",
    };
  }
  const response = await (options.fetch ?? globalThis.fetch)(
    "https://www.linkedin.com/oauth/v2/accessToken",
    {
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        grant_type: "refresh_token",
        refresh_token: options.token.refreshToken,
      }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      method: "POST",
    }
  );
  const body = await readRefreshResponse(response);
  if (!response.ok || !body?.access_token || !body.expires_in) {
    if (body && refreshTokenRejected(response.status, body)) {
      return {
        status: "reauthorization-required",
        reason: "refresh-token-unavailable",
      };
    }
    throw new LinkedInTokenRefreshError({
      contentType: refreshContentType(response),
      oauthError: body?.error,
      status: response.status,
      ...(body?.error_description
        ? { description: body.error_description }
        : {}),
    });
  }
  const tokens: LinkedInTokenSet = {
    accessToken: body.access_token,
    expiresAt: now + body.expires_in * 1000,
    scopes: body.scope?.split(" ").filter(Boolean) ?? options.token.scopes,
  };
  if (body.refresh_token) {
    tokens.refreshToken = body.refresh_token;
  } else if (options.token.refreshToken) {
    tokens.refreshToken = options.token.refreshToken;
  }
  if (body.refresh_token_expires_in) {
    tokens.refreshTokenExpiresAt = now + body.refresh_token_expires_in * 1000;
  } else if (options.token.refreshTokenExpiresAt) {
    tokens.refreshTokenExpiresAt = options.token.refreshTokenExpiresAt;
  }
  return { status: "refreshed", tokens };
}
