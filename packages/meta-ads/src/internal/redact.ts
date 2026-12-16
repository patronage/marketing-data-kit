// One filter for every value Code Mode returns, formats or hands to the
// activity record from a provider read: a value under a sensitive key name
// (such as access_token) and a credential-shaped string are replaced,
// wherever they sit in the value.

export const REDACTED = "[redacted]";

// Matched against the original key, before any display form: a sensitive
// word anywhere, in any case, with space, - or _ between words
// (access_token, "access_token ", page_access_token, "api key", api-key,
// clientSecret, "authorization:"). The host's mismatch filter in
// apps/loop-server/src/mcp/code-mode-connectors.ts uses the same pattern.
const SENSITIVE_KEY =
  /token|secret|password|passwd|authorization|api[\s_-]*key|signature|credential|appsecret|cookie|session/iu;
// A credential parameter already redacted by redactQueryKeys passes.
const SENSITIVE_VALUE =
  /\bEAA[\w-]{4,}|\beyJ[\w-]+\.|^\s*bearer\s|(?:access_?token|client_secret|appsecret_proof)=(?!\[redacted\](?:[&#;]|$))/iu;
const MAX_DEPTH = 8;

/** A key name whose value is a credential, such as access_token. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/** The value with every sensitive key's value and credential string redacted. */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return SENSITIVE_VALUE.test(value) ? REDACTED : value;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSensitiveKey(key) ? REDACTED : redactSensitive(item, depth + 1),
    ])
  );
}

// One query or fragment parameter: its separator, key and value.
const QUERY_PARAMETER =
  /(?<separator>^|[?&#;])(?<key>[^=&?#;]+)=(?<value>[^&#;]*)/gu;

function decodedKey(key: string) {
  try {
    return decodeURIComponent(key.replaceAll("+", " "));
  } catch {
    return key;
  }
}

/**
 * A URL or a query string (such as url_tags) with the value of every
 * parameter under a sensitive key name replaced, by the same key policy as
 * redactSensitive. Every other character is kept as Meta returned it.
 */
export function redactQueryKeys(value: string): string {
  return value.replaceAll(
    QUERY_PARAMETER,
    (parameter, separator: string, key: string) =>
      isSensitiveKey(decodedKey(key))
        ? `${separator}${key}=${REDACTED}`
        : parameter
  );
}
