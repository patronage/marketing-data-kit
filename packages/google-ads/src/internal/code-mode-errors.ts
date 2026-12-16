import { z } from "zod";

import { GoogleAdsRequestError } from "../rest/index.js";

/**
 * A Code Mode write the package stopped or could not confirm.
 *
 * - `provider_ambiguous`: Google Ads may have applied the write (a server
 *   error, a timeout, a lost connection, or a success reply Loop could not
 *   read). Loop never retries it.
 * - `target_unverified`: Loop could not confirm the target is the Project's.
 * - `invalid_input`: the input passed the schema but conflicts with the live
 *   target. Its message is static guidance that names fields, never the
 *   caller's values.
 */
type GoogleWriteErrorCode =
  | "invalid_input"
  | "provider_ambiguous"
  | "target_unverified";

/**
 * Why Loop refused a target it could not confirm: a fixed snake_case reason
 * and its static message, never a provider value.
 */
export const REFUSAL_REASONS = {
  criterion_mismatch:
    "Google Ads answered with a different ad group criterion than the one Loop asked for, so Loop sent nothing.",
  keyword_unreadable:
    "Google Ads returned an ad group criterion Loop cannot read (no type, blank keyword text or a negative flag that is not true or false), so Loop cannot check it and sent nothing.",
} as const;
export type RefusalReason = keyof typeof REFUSAL_REASONS;

export class GoogleWriteError extends Error {
  override name = "GoogleWriteError";
  readonly code: GoogleWriteErrorCode;
  readonly providerRequestId?: string;
  readonly reason?: RefusalReason;
  constructor(
    code: GoogleWriteErrorCode,
    options: {
      cause?: unknown;
      message?: string;
      providerRequestId?: string;
      reason?: RefusalReason;
    } = {}
  ) {
    super(options.message ?? code, { cause: options.cause });
    this.code = code;
    this.providerRequestId = options.providerRequestId;
    this.reason = options.reason;
  }
}

export const invalidInput = (message: string) =>
  new GoogleWriteError("invalid_input", { message });

export const ambiguousWrite = (cause?: unknown, providerRequestId?: string) =>
  new GoogleWriteError("provider_ambiguous", { cause, providerRequestId });

/**
 * Loop could not confirm the target. After Google answered, the refusal keeps
 * that response's request id for the audit, and a check with a fixed reason
 * names it.
 */
export const unverifiedTarget = (
  providerRequestId?: string,
  reason?: RefusalReason
) =>
  new GoogleWriteError("target_unverified", {
    ...(providerRequestId ? { providerRequestId } : {}),
    ...(reason ? { reason } : {}),
  });

// Errors thrown while a write prepared: its lookups, before any send. Their
// traces stay in the activity log only (#3182).
const beforeSend = new WeakSet<object>();

/** Marks an error as thrown before the write sent anything. */
export function thrownBeforeSend(error: unknown): unknown {
  if (typeof error === "object" && error !== null) {
    beforeSend.add(error);
  }
  return error;
}

export const wasThrownBeforeSend = (error: unknown) =>
  typeof error === "object" && error !== null && beforeSend.has(error);

// The activity ledger's safe-trace rule (apps/loop-server activity/ledger.ts
// safeProviderTraceSchema): a short id with nothing that reads like a
// credential.
const SAFE_TRACE = /^[a-zA-Z0-9_+/=-]{1,100}$/u;
const CREDENTIAL_TRACE = /token|secret|bearer|password|^EAA|^eyJ/iu;

/** The trace when it passes the ledger's safe-trace rule, else undefined. */
export function safeTrace(value: unknown): string | undefined {
  return typeof value === "string" &&
    SAFE_TRACE.test(value) &&
    !CREDENTIAL_TRACE.test(value)
    ? value
    : undefined;
}

// Diagnostics can echo resource names, request bodies, JSON or credentials.
// Discard a suspect message in full before truncating, so a cut cannot hide a
// sensitive suffix. The same filter guards Meta and LinkedIn diagnostics.
function diagnosticText(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > 4096) {
    return;
  }
  // PostgreSQL rejects NUL even inside a JSON string.
  const text = value.replaceAll(/\p{Cc}/gu, (unit) =>
    unit === "\t" || unit === "\n" ? unit : ""
  );
  if (
    /[{}[\]<>@=\\]|https?:|%[a-f0-9]{2}|token|secret|bearer|password|authorization|api[_-]?key|request body|\bya29\.|\beyJ[\w-]+\.|[\w-]{32,}/iu.test(
      text
    )
  ) {
    return;
  }
  // A UTF-16 cut can split an emoji. jsonb rejects unpaired surrogates.
  return (
    text
      .trim()
      .replaceAll(/\s+/gu, " ")
      .slice(0, limit)
      .replaceAll(/\p{Surrogate}/gu, "") || undefined
  );
}

const ERROR_BODY =
  /^Google Ads request failed with status \d{3}: (?<body>.*)$/su;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;
const ERROR_KIND = /^[a-z][A-Za-z]{0,63}$/u;

// A proto field name, as Google spells it in a field path.
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
// A google.rpc.BadRequest field: names and [index] parts joined by dots.
const FIELD_VIOLATION =
  /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\[\d{1,6}\])?(?:\.[A-Za-z][A-Za-z0-9_]{0,63}(?:\[\d{1,6}\])?){0,15}$/u;
const MAX_FIELD_PATH = 256;
// The #3167 sensitive-key filter (meta-ads internal/redact.ts and the host's
// mismatch filter), plus bearer: a field path that names a credential
// anywhere is dropped whole.
const SENSITIVE_PATH =
  /token|secret|bearer|password|passwd|authorization|api[\s_-]*key|signature|credential|appsecret|cookie|session/iu;
const MAX_FIELD_PATH_ELEMENTS = 16;

const failureSchema = z.object({
  error: z.object({
    details: z
      .array(
        z.object({
          errors: z
            .array(
              z.object({
                errorCode: z.record(z.string(), z.unknown()).optional(),
                location: z
                  .object({
                    fieldPathElements: z.array(z.unknown()).optional(),
                  })
                  .optional(),
                message: z.unknown().optional(),
              })
            )
            .optional(),
          fieldViolations: z
            .array(
              z.object({
                description: z.unknown().optional(),
                field: z.unknown().optional(),
              })
            )
            .optional(),
          requestId: z.unknown().optional(),
        })
      )
      .optional(),
    message: z.unknown().optional(),
    status: z.unknown().optional(),
  }),
});

const fieldPathElement = z.object({
  fieldName: z.string().regex(FIELD_NAME),
  index: z.int().min(0).max(999_999).optional(),
});

/**
 * A GoogleAdsFailure location as one path, such as
 * `operations[0].create.keyword.text`. Any element Loop cannot read as a
 * plain field name and index drops the whole path.
 */
function failurePath(elements: unknown[] | undefined) {
  if (!elements?.length || elements.length > MAX_FIELD_PATH_ELEMENTS) {
    return;
  }
  const parts: string[] = [];
  for (const element of elements) {
    const parsed = fieldPathElement.safeParse(element);
    if (!parsed.success) {
      return;
    }
    const { fieldName, index } = parsed.data;
    parts.push(index === undefined ? fieldName : `${fieldName}[${index}]`);
  }
  const path = parts.join(".");
  return path.length <= MAX_FIELD_PATH && !SENSITIVE_PATH.test(path)
    ? path
    : undefined;
}

/** A BadRequest field violation's path, when it is only names and indexes. */
function violationPath(field: unknown) {
  return typeof field === "string" &&
    field.length <= MAX_FIELD_PATH &&
    FIELD_VIOLATION.test(field) &&
    !SENSITIVE_PATH.test(field)
    ? field
    : undefined;
}

/**
 * Google's first GoogleAdsFailure error: its code (such as DUPLICATE_NAME),
 * the kind that carries it (such as campaignError) as the title, the HTTP
 * status, a bounded message, the field path it names and Google's request
 * id. A 400 that never reached Google Ads, such as a request body Google
 * cannot parse, carries no GoogleAdsFailure: its RPC status (such as
 * INVALID_ARGUMENT) is the code, and its first field violation gives the
 * message and path. Never the request or the raw body.
 */
export function googleProviderError(error: GoogleAdsRequestError): {
  code?: string;
  fieldPath?: string;
  requestId?: string;
  status?: number;
  title?: string;
  message?: string;
} {
  let body: unknown;
  try {
    body = JSON.parse(ERROR_BODY.exec(error.message)?.groups?.body ?? "");
  } catch {
    body = undefined;
  }
  const failure = failureSchema.safeParse(body).data?.error;
  const { code, fieldPath, message, title } = failure
    ? describeFailure(failure)
    : {};
  const requestId = responseTrace(error, failure);
  const safeCode = code !== undefined && ERROR_CODE.test(code);
  return {
    ...(safeCode ? { code } : {}),
    ...(fieldPath ? { fieldPath } : {}),
    ...(requestId ? { requestId } : {}),
    ...(Number.isSafeInteger(error.status) ? { status: error.status } : {}),
    ...(safeCode && title ? { title } : {}),
    ...(message ? { message } : {}),
  };
}

type GoogleFailure = z.output<typeof failureSchema>["error"];

/**
 * One response's trace: the request-id header, else the GoogleAdsFailure
 * body's requestId, whichever first passes the ledger's safe-trace rule.
 */
function responseTrace(
  error: GoogleAdsRequestError,
  failure: GoogleFailure | undefined
) {
  return (
    safeTrace(error.requestId) ??
    failure?.details
      ?.map((detail) => safeTrace(detail.requestId))
      .find((value) => value !== undefined)
  );
}

/** The first GoogleAdsFailure error, else the RPC status and its violation. */
function describeFailure(failure: GoogleFailure): {
  code?: string;
  fieldPath?: string;
  message?: string;
  title?: string;
} {
  const details = failure.details ?? [];
  const [first] = details.flatMap((detail) => detail.errors ?? []);
  if (first) {
    const [kind, value] = Object.entries(first.errorCode ?? {})[0] ?? [];
    return {
      code: typeof value === "string" ? value : undefined,
      fieldPath: failurePath(first.location?.fieldPathElements),
      message: diagnosticText(first.message, 256),
      title: kind !== undefined && ERROR_KIND.test(kind) ? kind : undefined,
    };
  }
  const [violation] = details.flatMap((detail) => detail.fieldViolations ?? []);
  return {
    code: typeof failure.status === "string" ? failure.status : undefined,
    fieldPath: violationPath(violation?.field),
    message: diagnosticText(violation?.description ?? failure.message, 256),
  };
}

/**
 * Sends one write. A 4xx other than a timeout means Google refused it (a
 * rate limit included) and nothing changed: Loop always sends partialFailure false, so
 * a mutate applies all of its operations or none. Every other failure leaves
 * the outcome unknown.
 */
export async function send<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      error instanceof GoogleAdsRequestError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      throw error;
    }
    throw ambiguousWrite(
      error,
      error instanceof GoogleAdsRequestError
        ? (error.requestId ?? undefined)
        : undefined
    );
  }
}
