/**
 * The Google service-account access-token exchange (ADR 0054 hybrid custody).
 *
 * A Google Search Console service-account key is a JSON document with an
 * embedded private key. It is larger than a Secrets Store entry, so it rides
 * as a classic Worker secret. It is also far more powerful than one run
 * needs: it signs indefinitely, for every scope the account holds.
 *
 * So the key never reaches a container. Custody exchanges it for one bounded,
 * read-only access token per run and places the token instead. The exchange
 * runs on WebCrypto, so it works unchanged on a Worker.
 */

import type { AccessTokenExchange } from "./provider-contract.js";

/** The only scope an Ads Sync run needs. It reads; it never writes. */
export const GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE =
  "https://www.googleapis.com/auth/webmasters.readonly";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const JWT_BEARER_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** The assertion's own lifetime. Google caps it at one hour. */
const ASSERTION_LIFETIME_SECONDS = 3600;

const MILLISECONDS_PER_SECOND = 1000;

export interface GoogleServiceAccountKey {
  clientEmail: string;
  privateKey: string;
}

export interface MintGoogleAccessTokenOptions {
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Reads the two fields the exchange needs out of a service-account key.
 *
 * The error text names the missing field and never the document, so a
 * malformed key cannot log itself.
 */
export function parseGoogleServiceAccountKey(
  value: string
): GoogleServiceAccountKey {
  let parsed: { client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(value) as typeof parsed;
  } catch {
    throw new Error("A Google service-account key is a JSON document");
  }
  const clientEmail = parsed.client_email;
  const privateKey = parsed.private_key;
  if (typeof clientEmail !== "string" || clientEmail.length === 0) {
    throw new Error("A Google service-account key states a client_email");
  }
  if (typeof privateKey !== "string" || privateKey.length === 0) {
    throw new Error("A Google service-account key states a private_key");
  }
  return { clientEmail, privateKey };
}

/**
 * Exchanges a service-account key for one bounded access token.
 *
 * The token is what reaches the source container. It expires on Google's
 * schedule, so a leaked run artifact ages out on its own; the key that minted
 * it does not.
 */
export async function mintGoogleServiceAccountAccessToken(
  serviceAccountKeyJson: string,
  options: MintGoogleAccessTokenOptions = {}
): Promise<string> {
  const credentials = parseGoogleServiceAccountKey(serviceAccountKeyJson);
  const issuedAt = Math.floor(
    (options.now?.() ?? new Date()).getTime() / MILLISECONDS_PER_SECOND
  );
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const claim = base64UrlJson({
    aud: GOOGLE_TOKEN_ENDPOINT,
    exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
    iat: issuedAt,
    iss: credentials.clientEmail,
    // The scope is not a parameter. A caller that could widen it could mint a
    // token for everything the service account holds, and the exchange exists
    // precisely so a run gets less authority than the key.
    scope: GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE,
  });
  const unsigned = `${header}.${claim}`;
  const signature = await signAssertion(unsigned, credentials.privateKey);
  const response = await (options.fetch ?? fetch)(GOOGLE_TOKEN_ENDPOINT, {
    body: new URLSearchParams({
      assertion: `${unsigned}.${signature}`,
      grant_type: JWT_BEARER_GRANT_TYPE,
    }),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  });
  const body = (await response.json()) as {
    access_token?: unknown;
    error?: unknown;
    error_description?: unknown;
  };
  const accessToken = body.access_token;
  if (!response.ok || typeof accessToken !== "string" || !accessToken) {
    throw new Error(
      `Google service-account token exchange failed (${response.status}): ${
        stringOrUnknown(body.error_description) ??
        stringOrUnknown(body.error) ??
        "no access token"
      }`
    );
  }
  return accessToken;
}

/**
 * The access-token exchange custody runs for a role whose manifest declares
 * one, dispatched on its kind. The Google service-account mint keeps its fixed
 * read-only scope; a manifest's `oauthScope` is declarative, and a test holds
 * it equal to `GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE`.
 */
export function exchangeAccessToken(
  exchange: AccessTokenExchange,
  material: string
): Promise<string> {
  switch (exchange.kind) {
    case "google-service-account": {
      return mintGoogleServiceAccountAccessToken(material);
    }
    default: {
      throw new Error(
        `No access-token exchange of kind ${String(exchange.kind)}`
      );
    }
  }
}

function stringOrUnknown(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function base64UrlJson(value: unknown) {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

const PEM_HEADER = "-----BEGIN PRIVATE KEY-----";
const PEM_FOOTER = "-----END PRIVATE KEY-----";
const PEM_WHITESPACE_PATTERN = /\s/gu;

async function signAssertion(value: string, privateKeyPem: string) {
  const base64 = privateKeyPem
    .replace(PEM_HEADER, "")
    .replace(PEM_FOOTER, "")
    .replaceAll(PEM_WHITESPACE_PATTERN, "");
  let der: Uint8Array<ArrayBuffer>;
  try {
    der = Uint8Array.from(
      atob(base64),
      (character) => character.codePointAt(0) ?? 0
    );
  } catch {
    throw new Error("A Google service-account private key is PKCS#8 PEM");
  }
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(value)
  );
  return base64Url(new Uint8Array(signature));
}

function base64Url(value: Uint8Array) {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
