import type { LinkTrackingDefaults } from "@patronage/connector-lifecycle";
import type { z } from "zod";

import type { MetaAdsClient } from "./meta-ads-client.js";

export type RestrictionCode =
  | "page_not_configured"
  | "target_unverified"
  | "political_creative"
  | "tree_too_large"
  | "invalid_input";

/**
 * Why Loop refused a target it could not confirm, as a fixed code with a
 * static message: never a provider value or the caller's input.
 */
export const REFUSAL_REASONS = {
  account_mismatch:
    "Meta answered for a different ad account than the Project's connection names.",
  ad_not_in_account:
    "Meta reports this ad in another ad account, or its read did not match the request.",
  ad_read_refused: "Meta refused the read of this ad.",
  ad_set_not_in_account:
    "Meta reports this ad set in another ad account, or its read did not match the request.",
  ad_set_read_refused: "Meta refused the read of this ad set.",
  campaign_not_in_account:
    "Meta reports this campaign in another ad account, or its read did not match the request.",
  campaign_read_refused: "Meta refused the read of this campaign.",
  carousel_card_count:
    "A carousel in a fixed card order takes 2 to 5 cards (object_story_spec.link_data.child_attachments with multi_share_optimized false, Graph API v27.0).",
  instagram_account_invalid:
    "The Project's configured Instagram account id is not a valid Meta id.",
  instagram_account_not_listed:
    "Meta does not list the Project's Instagram account among the ad account's Instagram accounts (GET /act_<id>/instagram_accounts).",
  instagram_accounts_read_refused:
    "Meta refused the read of the ad account's Instagram accounts (GET /act_<id>/instagram_accounts).",
  instagram_media_not_owned:
    "Meta does not report the Project's Instagram account as the owner of this media.",
  instagram_media_read_refused:
    "Meta refused the read of this Instagram media.",
  listed_object_out_of_scope:
    "Meta listed a campaign, ad set or ad outside the Project's ad account or the requested parent.",
  page_advertise_task_missing:
    "The credential Loop used holds the Project Page without the ADVERTISE task (GET /me/accounts).",
  page_not_managed:
    "The credential Loop used does not list the Project Page in GET /me/accounts. The Page check uses the Project's campaign-write credential when Code Mode writes are on for the caller, and its report-read credential otherwise.",
  page_read_refused:
    "Meta refused the read of the Project Page's access (GET /me/accounts).",
  page_token_missing:
    "GET /me/accounts lists the Project Page with the ADVERTISE task but returns no Page token, which Loop needs to read the post.",
  post_not_on_page:
    "The post is not the Project Page's: its id names another Page, or Meta does not report the Project Page as its publisher.",
  post_not_promotable: "Meta says this post can't be promoted.",
  post_promoted_under_other_id:
    "Meta promotes this post under another id (promotable_id).",
  post_promotion_unconfirmed:
    "Meta did not report that the post can be promoted and under which id (is_eligible_for_promotion and promotable_id).",
  post_read_refused: "Meta refused the read of this post.",
  unexpected_response:
    "Meta's answer did not have the shape Loop reads, so the target stays unconfirmed.",
  video_not_in_account:
    "Meta does not list this video among the ad account's videos (GET /act_<id>/advideos).",
  video_not_ready:
    "Meta is still processing this video (status.video_status is processing), so a creative cannot use it yet; retry once it is ready.",
  video_unsupported:
    "Loop uploads only an MP4 or QuickTime (MOV) video of at most 8 MB from a public https URL whose bytes match sha256.",
  video_unusable:
    "Meta does not report this video as ready or processing (status.video_status is error, another value or absent), so a creative cannot use it; upload the video again.",
} as const;

export type RefusalReason = keyof typeof REFUSAL_REASONS;

// With invalid_input, the input passed the schema but conflicts with the
// live target. Its message is static guidance that names fields, never the
// caller's values. Another code may carry a refusal reason and the trace of
// the Meta answer behind the refusal.
export class RestrictedTargetError extends Error {
  override name = "RestrictedTargetError";
  readonly code: RestrictionCode;
  readonly reason?: RefusalReason;
  readonly providerRequestId?: string;

  constructor(
    code: RestrictionCode = "target_unverified",
    message?: string,
    evidence: { reason?: RefusalReason; providerRequestId?: string } = {}
  ) {
    super(
      message ?? (evidence.reason ? REFUSAL_REASONS[evidence.reason] : code)
    );
    this.code = code;
    if (evidence.reason) {
      this.reason = evidence.reason;
    }
    if (evidence.providerRequestId) {
      this.providerRequestId = evidence.providerRequestId;
    }
  }
}

/** A target_unverified refusal that says why, with Meta's trace if known. */
export function unverifiedTarget(
  reason: RefusalReason,
  providerRequestId?: string
): RestrictedTargetError {
  return new RestrictedTargetError("target_unverified", undefined, {
    reason,
    ...(providerRequestId ? { providerRequestId } : {}),
  });
}

/**
 * An input that conflicts with the live target. A provider-backed decision
 * also names its fixed reason and the trace of the answer that decided it,
 * while the message stays the static guidance.
 */
export function invalidInput(
  message: string,
  evidence: { reason?: RefusalReason; providerRequestId?: string } = {}
): RestrictedTargetError {
  return new RestrictedTargetError("invalid_input", message, evidence);
}

const MAX_NAMED_ISSUES = 3;
const MAX_INPUT_MESSAGE = 512;
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
// A key the caller invented is named only when it cannot carry a secret.
const NAMEABLE_UNKNOWN_KEY = /^[A-Za-z][A-Za-z_]{0,39}$/u;

function fieldPath(path: readonly PropertyKey[]) {
  let text = "";
  for (const segment of path) {
    if (typeof segment === "number") {
      text += `[${segment}]`;
    } else if (typeof segment === "string" && SAFE_KEY.test(segment)) {
      text += text ? `.${segment}` : segment;
    } else {
      text += text ? ".?" : "?";
    }
  }
  return text || "input";
}

const formatRules: Record<string, string> = {
  date: "must be a date (YYYY-MM-DD)",
  datetime: "must be an ISO 8601 date-time with a UTC offset",
  regex: "has an unsupported format",
  url: "must be an https URL",
};

function sizeRule(
  bound: "at least" | "at most",
  issue: { origin: string; inclusive?: boolean },
  limit: number | bigint
) {
  if (issue.origin === "array") {
    return `must have ${bound} ${limit} item(s)`;
  }
  if (issue.origin === "string") {
    return `must have ${bound} ${limit} character(s)`;
  }
  if (issue.inclusive === false) {
    return `must be ${bound === "at least" ? "greater" : "less"} than ${limit}`;
  }
  return `must be ${bound} ${limit}`;
}

// Rules come from the schema, never from the caller's values.
function issueRule(issue: z.core.$ZodIssue) {
  switch (issue.code) {
    case "invalid_type": {
      return `expected ${issue.expected}`;
    }
    case "too_small": {
      return sizeRule("at least", issue, issue.minimum);
    }
    case "too_big": {
      return sizeRule("at most", issue, issue.maximum);
    }
    case "invalid_value": {
      return `must be ${issue.values.map((value) => JSON.stringify(value)).join(" or ")}`;
    }
    case "invalid_format": {
      return formatRules[issue.format] ?? `must be a valid ${issue.format}`;
    }
    case "custom": {
      return issue.message;
    }
    default: {
      return "is invalid";
    }
  }
}

function describeIssue(issue: z.core.$ZodIssue, nameUnknownKeys: boolean) {
  if (issue.code === "unrecognized_keys") {
    const parent = issue.path.length ? `${fieldPath(issue.path)}.` : "";
    return issue.keys
      .map((key) =>
        nameUnknownKeys && NAMEABLE_UNKNOWN_KEY.test(key)
          ? `${parent}${key}: is not a supported field`
          : `${fieldPath(issue.path)}: has an unsupported field`
      )
      .join("; ");
  }
  return `${fieldPath(issue.path)}: ${issueRule(issue)}`;
}

/** Names each failed field and rule. Never echoes the caller's values. */
export function namedInputMessage(
  error: z.ZodError,
  { nameUnknownKeys = true }: { nameUnknownKeys?: boolean } = {}
): string {
  const named = [
    ...new Set(
      error.issues
        .slice(0, MAX_NAMED_ISSUES)
        .map((issue) => describeIssue(issue, nameUnknownKeys))
    ),
  ].join("; ");
  const more =
    error.issues.length > MAX_NAMED_ISSUES
      ? `; ${error.issues.length - MAX_NAMED_ISSUES} more`
      : "";
  return `${named}${more}`.slice(0, MAX_INPUT_MESSAGE);
}

// Activating a parent can start delivery on ads that are already ACTIVE.
// Check descendants even when only the parent will receive a write.
export interface ActivationTree {
  target: { campaignId: string } | { adSetId: string };
  campaign: { id: string; status: string };
  adSets: {
    id: string;
    status: string;
    ads: { id: string; status: string }[];
  }[];
}

/**
 * Activity metadata a read records: counts, ids and field names only, never
 * a provider value such as a lead's answer.
 */
type ReadAudit = Record<string, string | number | boolean>;

/**
 * Why a readback left a field unverified: the provider key that differs,
 * with the expected and observed values as bounded JSON text. Built from
 * the request and Meta's targeting readback, never from a credential.
 */
export interface VerificationMismatch {
  key: string;
  expected: string;
  observed: string;
}

/**
 * Activity metadata a write's dry run records: Meta's validate-only answer
 * and its trace, so the ledger shows that the check ran.
 */
export type ValidateOnlyOutcome =
  | "passed"
  | "unsuccessful"
  | "refused"
  | "ambiguous";

// Before/after pairs an in-place edit records. null means the field was unset.
export type HistoryValue = string | number | null;
export type History = Record<string, HistoryValue>;

/** Non-secret Project facts a method may need beyond the ad account. */
export interface MethodContext {
  businessId?: string;
  /**
   * Fetches an https image within the run's deadline. The host owns the
   * network policy: only a PNG, JPEG or GIF of at most 5 MB, every redirect
   * checked. Without it, an image upload refuses.
   */
  fetchImage?: (url: string) => Promise<{
    bytes: Uint8Array;
    contentType: "image/gif" | "image/jpeg" | "image/png";
    /** Lowercase hex SHA-256 of `bytes`. */
    sha256: string;
  }>;
  /**
   * Fetches an https video within the run's deadline, under the same
   * network policy as fetchImage: only an MP4 or QuickTime video of at most
   * 8 MB, every redirect checked. Without it, a video upload refuses.
   */
  fetchVideo?: (url: string) => Promise<{
    bytes: Uint8Array;
    contentType: "video/mp4" | "video/quicktime";
    /** Lowercase hex SHA-256 of `bytes`. */
    sha256: string;
  }>;
  /** The Project's Instagram account, for a creative from its media. */
  instagramUserId?: string;
  /**
   * The client for the Project Page check only, when the method declares
   * pageCheckCredential and the host allows it. Never used for other reads.
   */
  pageAccessClient?: MetaAdsClient;
  /** The Project's UTM source and medium for Meta links, when set. */
  linkTracking?: LinkTrackingDefaults;
  /**
   * Adds facts to the activity detail as soon as a read confirms them,
   * so a refused call still records what it had confirmed.
   */
  audit?: (facts: ReadAudit) => void;
}

// Only the returned closure can issue a mutation. The host saves an attempt
// between preparation (which may read) and invoking this closure.
export interface Method {
  description: string;
  inputSchema: z.ZodType;
  invalidInputMessage?: (error: z.ZodError) => string | undefined;
  rwClass: "read" | "write";
  /**
   * A read whose Project Page check (GET /me/accounts with the ADVERTISE
   * task) asks the credential the write will use: the host passes a
   * campaign-write client for that one check, in context.pageAccessClient,
   * when Code Mode writes are effective for the caller. Every other request
   * of the read uses report-read.
   */
  pageCheckCredential?: "campaign-write";
  /**
   * Refusals that need no Graph request, such as a post id naming another
   * Page or an image whose bytes changed. The host runs this before any
   * Graph request of the call, its own account and currency lookups
   * included; prepare repeats it for hosts that do not.
   */
  checkBeforeGraph?: (
    input: unknown,
    pageId: string | undefined,
    context: MethodContext | undefined
  ) => Promise<void>;
  /**
   * False when the method sends and reads no money, so the host need not
   * look up the account's currency before it runs.
   */
  usesCurrency?: false;
  prepare: (
    client: MetaAdsClient,
    input: unknown,
    accountId: string,
    pageId?: string,
    context?: MethodContext
  ) => Promise<
    | { activation: ActivationTree }
    | {
        parentId?: string;
        objectId?: string;
        relatedObjectId?: string;
        /** Before/after pairs for the fields this in-place edit changes. */
        history?: History;
        run: () => Promise<{
          /** What the activity detail records once the read returns. */
          audit?: ReadAudit;
          success: boolean;
          verification?: {
            objectId: string;
            field: string;
            unverifiedField: () => Promise<string | undefined>;
            /** The last unverified field's key and values, once known. */
            mismatch?: () => VerificationMismatch | undefined;
          };
          returnedObjectIds?: string[];
          /**
           * The object a create made, which replaces the prepared objectId
           * in the activity detail once the write succeeds.
           */
          createdObjectId?: string;
          providerRequestId?: string;
          value: unknown;
        }>;
      }
  >;
}
