import { normalizeCustomerId } from "./core/index.js";
import { GoogleAdsRequestError } from "./rest/index.js";
import type { GoogleAdsClient } from "./rest/index.js";

/**
 * `unproven` means the check could not test the permission safely, so it
 * neither passes nor fails; a ready account has no unproven checks.
 */
export type GoogleAdsWriteReadinessStatus = "fail" | "pass" | "unproven";

export type GoogleAdsWriteReadinessCheckName =
  | "account"
  | "customer_access"
  | "validate_only_mutate";

export interface GoogleAdsWriteReadinessCheck {
  check: GoogleAdsWriteReadinessCheckName;
  /** What Google Ads showed. */
  detail: string;
  /** What to change, and where, when the check did not pass. */
  fix?: string;
  status: GoogleAdsWriteReadinessStatus;
}

export interface GoogleAdsWriteReadiness {
  checks: GoogleAdsWriteReadinessCheck[];
  /** True only when every check passed. */
  ready: boolean;
}

export interface CheckGoogleAdsWriteReadinessInput {
  /** A client built with the manager's login customer ID, when one is used. */
  client: Pick<GoogleAdsClient, "mutate" | "search">;
  customerId: string;
  /** The manager the client signs in through, named in the findings. */
  loginCustomerId?: string;
}

const CUSTOMER_QUERY =
  "SELECT customer.id, customer.descriptive_name, customer.status, customer.manager, customer.test_account, customer.currency_code FROM customer LIMIT 1";

const PROBE_BUDGET_NAME = "Patronage write-readiness probe (validate only)";

const DETAIL_LIMIT = 400;

/**
 * Proves, before any work starts, that these credentials may change this
 * Google Ads account, and says what to fix when they may not.
 *
 * The account is read through the client's manager sign-in, then a campaign
 * budget create is sent with `validateOnly: true`: Google Ads runs the
 * authorization and validation a real create would hit and stores nothing.
 *
 * Google Ads exposes no Ad Grants flag through its API, so this check does
 * not tell an Ad Grants account from a paid one; the account finding says so.
 */
export async function checkGoogleAdsWriteReadiness(
  input: CheckGoogleAdsWriteReadinessInput
): Promise<GoogleAdsWriteReadiness> {
  const customerId = normalizeCustomerId(input.customerId);
  const via = input.loginCustomerId
    ? `through manager ${normalizeCustomerId(input.loginCustomerId)}`
    : "with no manager (login customer ID unset)";
  let customer: Record<string, unknown>;
  try {
    const { rows } = await input.client.search({
      customerId,
      query: CUSTOMER_QUERY,
    });
    customer = record(rows[0]?.customer);
  } catch (error) {
    if (error instanceof GoogleAdsRequestError && error.transient) {
      return result([unanswered("customer_access", error)]);
    }
    if (error instanceof GoogleAdsRequestError) {
      return result([
        {
          check: "customer_access",
          detail: `Google Ads refused to read account ${customerId} ${via} (${brief(error)}).`,
          fix: accessFix(error, via),
          status: "fail",
        },
      ]);
    }
    throw error;
  }
  const name = String(customer.descriptiveName ?? customerId);
  return result([
    {
      check: "customer_access",
      detail: `Read account ${name} (${customerId}) ${via}.`,
      status: "pass",
    },
    accountCheck(customer, name),
    await validateOnlyMutateCheck(input.client, customerId, via),
  ]);
}

function result(
  checks: GoogleAdsWriteReadinessCheck[]
): GoogleAdsWriteReadiness {
  return {
    checks,
    ready: checks.every(({ status }) => status === "pass"),
  };
}

function accountCheck(
  customer: Record<string, unknown>,
  name: string
): GoogleAdsWriteReadinessCheck {
  if (customer.manager === true) {
    return {
      check: "account",
      detail: `${name} is a manager account, which holds no campaigns.`,
      fix: "Use the ID of the client account the ads run in, not the manager's.",
      status: "fail",
    };
  }
  if (customer.testAccount === true) {
    return {
      check: "account",
      detail: `${name} is a test account; its ads never serve.`,
      fix: "Use the production account's ID. A test account is only for API development.",
      status: "fail",
    };
  }
  if (customer.status !== "ENABLED") {
    return {
      check: "account",
      detail: `${name} is ${String(customer.status ?? "in an unknown status")}, not ENABLED.`,
      fix: "Reactivate the account in Google Ads > Admin > Account settings, or use an enabled one.",
      status: "fail",
    };
  }
  return {
    check: "account",
    detail: `${name} is an enabled, production client account (${String(customer.currencyCode ?? "unknown currency")}). Google Ads exposes no Ad Grants flag through its API, so this does not say whether it is an Ad Grants or a paid account.`,
    status: "pass",
  };
}

async function validateOnlyMutateCheck(
  client: Pick<GoogleAdsClient, "mutate">,
  customerId: string,
  via: string
): Promise<GoogleAdsWriteReadinessCheck> {
  try {
    const { mutateOperationResponses } = await client.mutate({
      customerId,
      operations: [
        {
          campaignBudgetOperation: {
            create: {
              amountMicros: "1000000",
              deliveryMethod: "STANDARD",
              explicitlyShared: false,
              name: PROBE_BUDGET_NAME,
            },
          },
        },
      ],
      validateOnly: true,
    });
    if (JSON.stringify(mutateOperationResponses).includes("resourceName")) {
      return {
        check: "validate_only_mutate",
        detail:
          "Google Ads answered the validate-only budget create with a resource name, so it may have stored it.",
        fix: `Look in Google Ads > Tools > Shared library > Budgets for "${PROBE_BUDGET_NAME}" and remove it.`,
        status: "fail",
      };
    }
  } catch (error) {
    if (error instanceof GoogleAdsRequestError && error.transient) {
      return unanswered("validate_only_mutate", error);
    }
    if (error instanceof GoogleAdsRequestError) {
      return {
        check: "validate_only_mutate",
        detail: `Google Ads refused a validate-only campaign budget create (${brief(error)}).`,
        fix: accessFix(error, via),
        status: "fail",
      };
    }
    throw error;
  }
  return {
    check: "validate_only_mutate",
    detail:
      "Google Ads accepted a validate-only campaign budget create; nothing was stored.",
    status: "pass",
  };
}

/** A rate limit or brief outage proves nothing either way. */
function unanswered(
  check: GoogleAdsWriteReadinessCheckName,
  error: GoogleAdsRequestError
): GoogleAdsWriteReadinessCheck {
  return {
    check,
    detail: `Unproven: Google Ads was rate-limited or briefly unavailable (${brief(error)}).`,
    fix: "Run the check again in a few minutes.",
    status: "unproven",
  };
}

/** What to fix for the Google Ads error codes access problems answer with. */
function accessFix(error: GoogleAdsRequestError, via: string): string {
  const { message } = error;
  if (message.includes("DEVELOPER_TOKEN_NOT_APPROVED")) {
    return "The developer token has Test access and reaches only test accounts. Apply for Basic or Standard access: the manager's Google Ads > Admin > API Center.";
  }
  if (message.includes("CUSTOMER_NOT_ENABLED")) {
    return "The account is not enabled (cancelled, or its setup was never finished). Finish setup or reactivate it in Google Ads.";
  }
  if (
    message.includes("ACTION_NOT_PERMITTED") ||
    message.includes("ACCESS_DENIED")
  ) {
    return "The signed-in Google user can read but not change this account. Give it Standard or Admin access: Google Ads > Admin > Access and security.";
  }
  if (message.includes("USER_PERMISSION_DENIED")) {
    return `The signed-in Google user cannot reach this account ${via}. Link the account under that manager (manager's Google Ads > Accounts > Sub-account settings), or set GOOGLE_ADS_LOGIN_CUSTOMER_ID to a manager above it.`;
  }
  if (error.status === 401) {
    return "The OAuth refresh token is invalid or expired. Mint a new one (patronage google auth).";
  }
  return "Fix what Google Ads names above, then run the check again.";
}

function brief(error: GoogleAdsRequestError): string {
  return error.message.length > DETAIL_LIMIT
    ? `${error.message.slice(0, DETAIL_LIMIT)}…`
    : error.message;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}
