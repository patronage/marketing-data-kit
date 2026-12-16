/**
 * Graph transport that keeps credentials out of request URLs.
 *
 * Runtimes such as Cloudflare Workers record each outbound request's full URL
 * in their traces, so a token or `appsecret_proof` in a query string can reach
 * a trace store. With this transport, no access token or proof is ever in a
 * URL:
 *
 * - A POST carries `access_token` and `appsecret_proof` as form fields beside
 *   its other parameters, as Meta's Marketing API examples send them
 *   (`curl -F 'access_token=…'`).
 * - A GET or DELETE is sent as a one-request Graph batch: a POST whose body
 *   holds `access_token`, `appsecret_proof`, and
 *   `batch=[{method, relative_url}]`. The batch response is unwrapped back
 *   into that request's own status, headers, and body.
 *   @see https://developers.facebook.com/docs/graph-api/batch-requests/
 *
 * With an app secret, every request carries an `appsecret_proof` computed
 * for its own token, including a Page token a request supplies itself.
 * @see https://developers.facebook.com/docs/graph-api/guides/secure-requests
 */

const CREDENTIAL_PARAMS = ["access_token", "appsecret_proof"] as const;
const VERSION_PATH = /^\/(?<version>v\d+\.\d+)(?<rest>\/.*)?$/u;
const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";

/** A request rewritten for the body transport. */
export interface BodyCredentialRequest {
  /** Whether the response is a one-request batch to unwrap. */
  batched: boolean;
  init: RequestInit;
  url: URL;
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** `appsecret_proof`: the HMAC-SHA256 of the token keyed by the app secret. */
async function computeAppSecretProof(
  accessToken: string,
  appSecret: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"]
  );
  return toHex(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(accessToken))
  );
}

type Fields = [string, string][];

/** A POST with its query and credentials moved into its form body. */
function postRequest(
  bareUrl: URL,
  init: RequestInit,
  fields: Fields
): BodyCredentialRequest {
  if (init.body instanceof FormData) {
    const body = new FormData();
    for (const [key, value] of init.body.entries()) {
      body.append(key, value);
    }
    for (const [key, value] of fields) {
      body.set(key, value);
    }
    return { batched: false, init: { ...init, body }, url: bareUrl };
  }
  const body = new URLSearchParams(
    init.body instanceof URLSearchParams ? init.body : undefined
  );
  for (const [key, value] of fields) {
    body.set(key, value);
  }
  return {
    batched: false,
    init: { ...init, body, headers: { "content-type": FORM_CONTENT_TYPE } },
    url: bareUrl,
  };
}

/** A GET or DELETE as a one-request Graph batch. */
function batchRequest(
  url: URL,
  method: string,
  query: URLSearchParams,
  credentials: Fields
): BodyCredentialRequest {
  const match = VERSION_PATH.exec(url.pathname);
  const version = match?.groups?.version;
  const relativePath = (
    version ? (match?.groups?.rest ?? "/") : url.pathname
  ).replace(/^\//u, "");
  const search = query.toString();
  const body = new URLSearchParams(credentials);
  body.set(
    "batch",
    JSON.stringify([
      {
        method,
        relative_url: search ? `${relativePath}?${search}` : relativePath,
      },
    ])
  );
  body.set("include_headers", "true");
  return {
    batched: true,
    init: {
      body,
      headers: { "content-type": FORM_CONTENT_TYPE },
      method: "POST",
    },
    url: new URL(version ? `/${version}` : "/", url.origin),
  };
}

/**
 * Moves the token, the proof, and every other query parameter of a Graph
 * request into its body. The returned URL carries a path only.
 */
export async function prepareBodyCredentialRequest(
  url: URL,
  init: RequestInit,
  options: { appSecret?: string }
): Promise<BodyCredentialRequest> {
  const query = new URLSearchParams(url.search);
  const accessToken = query.get("access_token");
  let proof = query.get("appsecret_proof");
  for (const param of CREDENTIAL_PARAMS) {
    query.delete(param);
  }
  // A proof the client prepared for its own token is kept, so a request it
  // sends after a caller's final authorization needs no HMAC first.
  if (accessToken && options.appSecret && !proof) {
    proof = await computeAppSecretProof(accessToken, options.appSecret);
  }
  const credentials: Fields = [];
  if (accessToken) {
    credentials.push(["access_token", accessToken]);
  }
  if (proof) {
    credentials.push(["appsecret_proof", proof]);
  }
  const method = (init.method ?? "GET").toUpperCase();
  return method === "POST"
    ? postRequest(new URL(url.pathname, url.origin), init, [
        ...query,
        ...credentials,
      ])
    : batchRequest(url, method, query, credentials);
}

interface BatchItem {
  body?: string;
  code?: number;
  headers?: { name?: string; value?: string }[];
}

function isBatchItem(value: unknown): value is BatchItem {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as BatchItem).code === "number"
  );
}

/**
 * Unwraps a one-request batch into that request's own response. A batch
 * Meta refused as a whole, or an item Meta did not answer, keeps a status
 * that reads as a failure.
 */
const TRACE_HEADERS: ReadonlySet<string> = new Set([
  "x-fb-trace-id",
  "x-fb-request-id",
]);

export async function unwrapBatchResponse(
  response: Response
): Promise<Response> {
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(text, {
      headers: response.headers,
      status: response.status,
    });
  }
  if (!Array.isArray(parsed)) {
    return new Response(text, {
      headers: response.headers,
      status: response.status,
    });
  }
  const [item] = parsed as unknown[];
  if (!isBatchItem(item)) {
    // Meta answers an item it timed out on with null.
    return Response.json(
      {
        error: {
          code: 504,
          message: "Meta Graph batch request returned no response",
          type: "BatchTimeout",
        },
      },
      { headers: response.headers, status: 504 }
    );
  }
  const headers = new Headers();
  for (const { name, value } of item.headers ?? []) {
    if (name && value !== undefined) {
      headers.set(name, value);
    }
  }
  for (const name of [
    "x-fb-trace-id",
    "x-fb-request-id",
    // Throttling evidence Meta may send on the batch rather than the item.
    "retry-after",
    "x-ad-account-usage",
    "x-business-use-case-usage",
  ]) {
    const outer = response.headers.get(name);
    // An empty item trace does not hide the batch's own trace. A throttling
    // header the item sets, even empty, stays the item's: it drives retries.
    const missing = TRACE_HEADERS.has(name)
      ? !headers.get(name)
      : !headers.has(name);
    if (outer && missing) {
      headers.set(name, outer);
    }
  }
  const status = item.code ?? 500;
  return new Response(item.body ?? "null", {
    headers,
    status: status >= 200 && status <= 599 ? status : 500,
  });
}
