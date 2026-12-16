import { MetaSocialApiError } from "./meta-social-api-error.js";
import { DEFAULT_META_GRAPH_API_VERSION } from "./provider-version.js";
import type { GraphApiError } from "./types.js";

const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";

export interface ExchangeLongLivedUserTokenInput {
  apiVersion?: string;
  appId: string;
  appSecret: string;
  fetch?: typeof fetch;
  graphBaseUrl?: string;
  shortLivedUserAccessToken: string;
}

export interface LongLivedUserAccessToken {
  accessToken: string;
  expiresIn: number;
  tokenType: "bearer";
}

/**
 * Exchanges a valid short-lived Facebook User token for a long-lived token.
 * App credentials and fetch are caller-owned; this helper never reads env.
 *
 * @see https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived
 */
export async function exchangeLongLivedUserToken(
  input: ExchangeLongLivedUserTokenInput
): Promise<LongLivedUserAccessToken> {
  assertInput(input);
  const fetchImpl = input.fetch ?? globalThis.fetch;
  if (!fetchImpl) {
    throw new Error("A fetch implementation is required.");
  }

  const url = new URL(
    `${input.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${input.apiVersion ?? DEFAULT_META_GRAPH_API_VERSION}/oauth/access_token`
  );
  url.searchParams.set("client_id", input.appId);
  url.searchParams.set("client_secret", input.appSecret);
  url.searchParams.set("fb_exchange_token", input.shortLivedUserAccessToken);
  url.searchParams.set("grant_type", "fb_exchange_token");

  const response = await fetchImpl(url, { method: "GET" });
  const json = await readJsonResponse(response);
  const graphError = parseGraphError(json);
  if (graphError) {
    throw new MetaSocialApiError(graphError);
  }
  if (!response.ok) {
    throw new MetaSocialApiError({
      code: response.status,
      message: `Meta Graph API request failed: HTTP ${response.status}`,
      type: "HTTPError",
    });
  }
  if (json === undefined) {
    throw new TypeError(
      "Meta Graph API returned an invalid long-lived User token response."
    );
  }
  if (
    !isRecord(json) ||
    typeof json.access_token !== "string" ||
    typeof json.expires_in !== "number" ||
    json.token_type !== "bearer"
  ) {
    throw new TypeError(
      "Meta Graph API returned an invalid long-lived User token response."
    );
  }

  return {
    accessToken: json.access_token,
    expiresIn: json.expires_in,
    tokenType: json.token_type,
  };
}

async function readJsonResponse(
  response: Response
): Promise<unknown | undefined> {
  const text = await response.text();
  if (!text.trim()) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function assertInput(input: ExchangeLongLivedUserTokenInput): void {
  if (!input.appId.trim()) {
    throw new Error("Meta appId is required.");
  }
  if (!input.appSecret.trim()) {
    throw new Error("Meta appSecret is required.");
  }
  if (!input.shortLivedUserAccessToken.trim()) {
    throw new Error("Meta shortLivedUserAccessToken is required.");
  }
}

function parseGraphError(value: unknown): GraphApiError | undefined {
  if (!isRecord(value) || !isRecord(value.error)) {
    return undefined;
  }
  const { error } = value;
  if (typeof error.message !== "string") {
    return undefined;
  }
  const parsed: GraphApiError = { message: error.message };
  assignOptionalNumber(parsed, "code", error.code);
  assignOptionalNumber(parsed, "error_subcode", error.error_subcode);
  assignOptionalString(parsed, "error_user_msg", error.error_user_msg);
  assignOptionalString(parsed, "fbtrace_id", error.fbtrace_id);
  assignOptionalString(parsed, "type", error.type);
  return parsed;
}

function assignOptionalNumber(
  target: GraphApiError,
  field: "code" | "error_subcode",
  value: unknown
): void {
  if (typeof value === "number") {
    target[field] = value;
  }
}

function assignOptionalString(
  target: GraphApiError,
  field: "error_user_msg" | "fbtrace_id" | "type",
  value: unknown
): void {
  if (typeof value === "string") {
    target[field] = value;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
