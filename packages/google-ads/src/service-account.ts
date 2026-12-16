/**
 * Google Ads access through a Google Cloud service account (#2042).
 *
 * The key signs an RS256 JWT-bearer assertion on WebCrypto, so the adapter
 * runs unchanged on a Worker. The assertion is exchanged for an access token
 * scoped to the Google Ads API alone, and the token is cached until shortly
 * before Google says it expires.
 *
 * Nothing the adapter throws carries the key, the signed assertion, or a
 * token-endpoint body.
 */
import type { GoogleAdsAuthProvider } from "./rest/index.js";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const JWT_BEARER_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/** Google refuses an assertion that lives longer than one hour. */
const ASSERTION_LIFETIME_SECONDS = 3600;
const EXPIRY_SKEW_MS = 60_000;
const MILLISECONDS_PER_SECOND = 1000;

const GOOGLE_ADS_SERVICE_ACCOUNT_SCOPE =
  "https://www.googleapis.com/auth/adwords";

/**
 * The only scope the adapter will request. It is not widenable: a caller that
 * could name a scope could mint a token for everything the account holds.
 */
export type GoogleAdsServiceAccountScope =
  typeof GOOGLE_ADS_SERVICE_ACCOUNT_SCOPE;

export type GoogleServiceAccountAuthErrorKind =
  | "invalid-key"
  | "invalid-response"
  | "provider"
  | "transport";

export class GoogleServiceAccountAuthError extends Error {
  readonly code: string | undefined;
  readonly kind: GoogleServiceAccountAuthErrorKind;
  readonly providerRequestId: string | undefined;
  readonly status: number | undefined;

  constructor(input: {
    code?: string;
    kind: GoogleServiceAccountAuthErrorKind;
    message: string;
    providerRequestId?: string;
    status?: number;
  }) {
    super(input.message);
    this.name = "GoogleServiceAccountAuthError";
    this.code = input.code;
    this.kind = input.kind;
    this.providerRequestId = input.providerRequestId;
    this.status = input.status;
  }
}

export interface CreateGoogleServiceAccountAuthAdapterOptions {
  fetch?: typeof fetch;
  /** The service-account key document exactly as Google Cloud issues it. */
  keyJson: string;
  now?: () => number;
  scope?: GoogleAdsServiceAccountScope;
}

interface CachedAccessToken {
  expiresAtMs: number;
  token: string;
}

/**
 * Build a Google Ads auth provider from a service-account key.
 *
 * The key is parsed here, so a malformed key is refused before any request.
 */
export function createGoogleServiceAccountAuthAdapter(
  options: CreateGoogleServiceAccountAuthAdapterOptions
): GoogleAdsAuthProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (!fetchImpl) {
    throw new Error("A fetch implementation is required.");
  }
  const scope = options.scope ?? GOOGLE_ADS_SERVICE_ACCOUNT_SCOPE;
  if (scope !== GOOGLE_ADS_SERVICE_ACCOUNT_SCOPE) {
    throw new Error(
      "A Google Ads service-account token is scoped to the Google Ads API only."
    );
  }
  const now = options.now ?? Date.now;
  const key = parseServiceAccountKey(options.keyJson);
  const sensitiveValues = [key.clientEmail, key.privateKeyPem];
  let signingKey: Promise<CryptoKey> | undefined;
  let cached: CachedAccessToken | undefined;
  let exchange: Promise<CachedAccessToken> | undefined;

  return {
    async getAccessToken() {
      if (cached && cached.expiresAtMs - EXPIRY_SKEW_MS > now()) {
        return cached.token;
      }
      exchange ??= exchangeAssertion();
      try {
        cached = await exchange;
        return cached.token;
      } finally {
        exchange = undefined;
      }
    },
  };

  async function exchangeAssertion(): Promise<CachedAccessToken> {
    const assertion = await signAssertion();
    let response: Response;
    try {
      response = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        body: new URLSearchParams({
          assertion,
          grant_type: JWT_BEARER_GRANT_TYPE,
        }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        method: "POST",
      });
    } catch {
      throw new GoogleServiceAccountAuthError({
        kind: "transport",
        message:
          "Google service-account token exchange failed during transport.",
      });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw invalidTokenResponse(response);
    }
    if (!response.ok) {
      throw new GoogleServiceAccountAuthError({
        code: isRecord(body)
          ? safeProviderErrorCode(body.error, [...sensitiveValues, assertion])
          : undefined,
        kind: "provider",
        message: "Google service-account token exchange was rejected.",
        providerRequestId: googleRequestId(response),
        status: response.status,
      });
    }
    if (!isTokenSuccessBody(body)) {
      throw invalidTokenResponse(response);
    }
    return {
      expiresAtMs:
        now() + Math.max(body.expires_in, 0) * MILLISECONDS_PER_SECOND,
      token: body.access_token,
    };
  }

  async function signAssertion(): Promise<string> {
    // An unimportable key fails the same way every time, so the rejection is
    // cached along with a successful import.
    signingKey ??= importSigningKey(key.der);
    const issuedAt = Math.floor(now() / MILLISECONDS_PER_SECOND);
    const unsigned = `${base64UrlJson({ alg: "RS256", typ: "JWT" })}.${base64UrlJson(
      {
        aud: GOOGLE_TOKEN_ENDPOINT,
        exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
        iat: issuedAt,
        iss: key.clientEmail,
        scope,
      }
    )}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      await signingKey,
      new TextEncoder().encode(unsigned)
    );
    return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
  }
}

interface ParsedServiceAccountKey {
  clientEmail: string;
  der: Uint8Array<ArrayBuffer>;
  privateKeyPem: string;
}

const PEM_HEADER = "-----BEGIN PRIVATE KEY-----";
const PEM_FOOTER = "-----END PRIVATE KEY-----";
const PEM_WHITESPACE_PATTERN = /\s/gu;
const PEM_BODY_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;

function invalidKey(message: string): GoogleServiceAccountAuthError {
  return new GoogleServiceAccountAuthError({ kind: "invalid-key", message });
}

/** The messages name the defect, never the document. */
function parseServiceAccountKey(keyJson: string): ParsedServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(keyJson) as unknown;
  } catch {
    throw invalidKey("A Google service-account key is a JSON document.");
  }
  if (!isRecord(parsed)) {
    throw invalidKey("A Google service-account key is a JSON object.");
  }
  const { client_email: clientEmail, private_key: privateKeyPem } = parsed;
  if (typeof clientEmail !== "string" || clientEmail.trim().length === 0) {
    throw invalidKey("A Google service-account key states a client_email.");
  }
  if (typeof privateKeyPem !== "string" || privateKeyPem.length === 0) {
    throw invalidKey("A Google service-account key states a private_key.");
  }
  const start = privateKeyPem.indexOf(PEM_HEADER);
  const end = privateKeyPem.indexOf(PEM_FOOTER);
  const body =
    start === -1 || end <= start
      ? ""
      : privateKeyPem
          .slice(start + PEM_HEADER.length, end)
          .replaceAll(PEM_WHITESPACE_PATTERN, "");
  if (!PEM_BODY_PATTERN.test(body)) {
    throw invalidKey(
      "A Google service-account private_key is a PKCS#8 PEM private key."
    );
  }
  const binary = atob(body);
  const der = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    der[index] = binary.codePointAt(index) ?? 0;
  }
  return { clientEmail, der, privateKeyPem };
}

async function importSigningKey(
  der: Uint8Array<ArrayBuffer>
): Promise<CryptoKey> {
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      der,
      { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" },
      false,
      ["sign"]
    );
  } catch {
    throw invalidKey(
      "A Google service-account private_key is not an importable RSA key."
    );
  }
}

const PROVIDER_ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;

function safeProviderErrorCode(
  code: unknown,
  sensitiveValues: readonly string[]
): string | undefined {
  if (typeof code !== "string" || !PROVIDER_ERROR_CODE_PATTERN.test(code)) {
    return;
  }
  // The pattern admits no `@`, `.`, or `-`, so a code can only echo a secret
  // by being a fragment of one.
  return sensitiveValues.join("\n").includes(code) ? undefined : code;
}

function invalidTokenResponse(
  response: Response
): GoogleServiceAccountAuthError {
  return new GoogleServiceAccountAuthError({
    kind: "invalid-response",
    message:
      "Google service-account token exchange returned an invalid response.",
    providerRequestId: googleRequestId(response),
    status: response.status,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTokenSuccessBody(
  body: unknown
): body is { access_token: string; expires_in: number } {
  return (
    isRecord(body) &&
    typeof body.access_token === "string" &&
    body.access_token.length > 0 &&
    typeof body.expires_in === "number" &&
    Number.isFinite(body.expires_in)
  );
}

function googleRequestId(response: Response): string | undefined {
  return response.headers.get("x-request-id") ?? undefined;
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
