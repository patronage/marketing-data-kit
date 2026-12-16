export interface LinkedInLeadSyncSubscription {
  id?: string;
  leadType: "SPONSORED" | "EVENT" | "COMPANY" | "ORGANIZATION_PRODUCT";
  owner: Record<string, string>;
  versionedFormUrn?: string;
  webhook: string;
}

export interface LinkedInLeadSyncStore {
  claim: (key: string) => Promise<"claimed" | "complete" | "in-progress">;
  complete: (key: string) => Promise<void>;
  release: (key: string) => Promise<void>;
}

export interface LinkedInLeadNotification {
  applicationId?: string;
  id?: string;
  leadAction?: string;
  leadGenFormResponse?: string;
  leadType?: string;
  occurredAt?: number;
  owner?: Record<string, string>;
  [key: string]: unknown;
}

export interface LinkedInLeadIngestionResult {
  accepted: boolean;
  duplicate: boolean;
  key: string;
}

const LEAD_GEN_FORM_RESPONSE_URN_PREFIX = "urn:li:leadGenFormResponse:";

export function validateLinkedInLeadWebhookUrl(webhook: string): URL {
  const url = new URL(webhook);
  if (url.protocol !== "https:") {
    throw new Error("LinkedIn Lead Sync webhooks must use HTTPS.");
  }
  return url;
}

export function readLinkedInLeadChallenge(
  input: URL | string
): string | undefined {
  const url = typeof input === "string" ? new URL(input) : input;
  return (
    url.searchParams.get("challengeCode") ??
    url.searchParams.get("challenge") ??
    undefined
  );
}

export type LinkedInClientSecretResolver = (
  applicationId?: string
) => Promise<string | undefined> | string | undefined;

export async function buildLinkedInLeadChallengeResponse(input: {
  applicationId?: string;
  challengeCode: string;
  clientSecretForApplication: LinkedInClientSecretResolver;
}): Promise<{
  challengeCode: string;
  challengeResponse: string;
}> {
  if (!input.challengeCode.trim()) {
    throw new Error("LinkedIn webhook challenge must not be empty.");
  }
  const secret = await requireClientSecret(
    input.applicationId,
    input.clientSecretForApplication
  );
  return {
    challengeCode: input.challengeCode,
    challengeResponse: await hmacSha256Hex(secret, input.challengeCode),
  };
}

export async function verifyLinkedInLeadSignature(input: {
  applicationId?: string;
  clientSecretForApplication: LinkedInClientSecretResolver;
  rawBody: ArrayBuffer | ArrayBufferView | string;
  signature: string | undefined;
}): Promise<boolean> {
  const signature = input.signature?.trim().toLowerCase();
  const signatureBytes = signature ? hexToBytes(signature) : undefined;
  if (!signatureBytes) {
    return false;
  }
  const secret = await requireClientSecret(
    input.applicationId,
    input.clientSecretForApplication
  );
  const key = await importHmacKey(secret, ["verify"]);
  return crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    toBytesWithPrefix("hmacsha256=", input.rawBody)
  );
}

export async function ingestLinkedInLeadNotification(
  notification: LinkedInLeadNotification,
  store: LinkedInLeadSyncStore,
  onAccepted: (notification: LinkedInLeadNotification) => Promise<void>
): Promise<LinkedInLeadIngestionResult> {
  const responseIdOrUrn = notification.leadGenFormResponse?.trim();
  const { occurredAt } = notification;
  if (
    !responseIdOrUrn ||
    !Number.isSafeInteger(occurredAt) ||
    (occurredAt ?? -1) < 0
  ) {
    throw new Error(
      "LinkedIn lead notification requires leadGenFormResponse and occurredAt epoch milliseconds."
    );
  }
  const leadResponse = responseIdOrUrn.startsWith(
    LEAD_GEN_FORM_RESPONSE_URN_PREFIX
  )
    ? responseIdOrUrn
    : `${LEAD_GEN_FORM_RESPONSE_URN_PREFIX}${responseIdOrUrn}`;
  const dedupeKey = `linkedin:lead:${leadResponse}:${occurredAt}`;
  const claim = await store.claim(dedupeKey);
  if (claim !== "claimed") {
    return { accepted: false, duplicate: true, key: dedupeKey };
  }
  try {
    await onAccepted(notification);
    await store.complete(dedupeKey);
  } catch (error) {
    await store.release(dedupeKey);
    throw error;
  }
  return { accepted: true, duplicate: false, key: dedupeKey };
}

async function requireClientSecret(
  applicationId: string | undefined,
  resolve: LinkedInClientSecretResolver
): Promise<string> {
  const normalizedApplicationId = applicationId?.trim() || undefined;
  const resolvedSecret = await resolve(normalizedApplicationId);
  const secret = resolvedSecret?.trim();
  if (!secret) {
    throw new Error(
      normalizedApplicationId
        ? `No LinkedIn client secret is configured for application ${normalizedApplicationId}.`
        : "No default LinkedIn client secret is configured."
    );
  }
  return secret;
}

async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await importHmacKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function importHmacKey(
  secret: string,
  usages: ("sign" | "verify")[]
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    usages
  );
}

function hexToBytes(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[a-f0-9]{64}$/u.test(value)) {
    return undefined;
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function toBytes(
  value: ArrayBuffer | ArrayBufferView | string
): Uint8Array<ArrayBuffer> {
  if (typeof value === "string") {
    // Copy into a plain ArrayBuffer view: Workers types widen encode()'s buffer.
    return new Uint8Array(new TextEncoder().encode(value));
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.byteLength);
    bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return bytes;
  }
  return new Uint8Array(value);
}

function toBytesWithPrefix(
  prefix: string,
  value: ArrayBuffer | ArrayBufferView | string
): Uint8Array<ArrayBuffer> {
  const prefixBytes = new TextEncoder().encode(prefix);
  const valueBytes = toBytes(value);
  const bytes = new Uint8Array(prefixBytes.length + valueBytes.length);
  bytes.set(prefixBytes);
  bytes.set(valueBytes, prefixBytes.length);
  return bytes;
}

export function boundLinkedInLeadBackfill(input: {
  limit?: number;
  since?: number;
  until?: number;
}): { limit: number; since?: number; until?: number } {
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("LinkedIn lead backfill limit must be between 1 and 1000.");
  }
  if (
    input.since !== undefined &&
    input.until !== undefined &&
    input.since > input.until
  ) {
    throw new Error("LinkedIn lead backfill since must be before until.");
  }
  return {
    limit,
    ...(input.since === undefined ? {} : { since: input.since }),
    ...(input.until === undefined ? {} : { until: input.until }),
  };
}
