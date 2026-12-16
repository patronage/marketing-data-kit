import { MetaAdsAmbiguousWriteError } from "./meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import type { MetaAdsClient } from "./meta-ads-client.js";
import type { MetaAdAccountStatus, MetaValidateCreateInput } from "./types.js";

/**
 * `unproven` means the check could not test the permission safely, so it
 * neither passes nor fails; a ready account has no unproven checks.
 */
export type MetaWriteReadinessStatus = "fail" | "pass" | "unproven";

export type MetaWriteReadinessCheckName =
  | "ad_account"
  | "campaign_validation"
  | "page_ad_account"
  | "page_task"
  | "token_permission";

export interface MetaWriteReadinessCheck {
  check: MetaWriteReadinessCheckName;
  /** What Meta showed. */
  detail: string;
  /** What to change, and where, when the check did not pass. */
  fix?: string;
  status: MetaWriteReadinessStatus;
}

export interface MetaWriteReadiness {
  checks: MetaWriteReadinessCheck[];
  /** True only when every check passed. */
  ready: boolean;
}

export type MetaWriteReadinessClient = Pick<
  MetaAdsClient,
  "getAdAccount" | "getPageAccess" | "listTokenPermissions" | "validateCreate"
>;

export interface CheckMetaWriteReadinessInput {
  client: MetaWriteReadinessClient;
  /** A landing page the probe creative links to; Meta checks it but stores nothing. */
  linkUrl: string;
  /** The Facebook Page the ads will run as. */
  pageId: string;
}

const PROBE_NAME = "Patronage write-readiness probe (validate only)";

const ACCOUNT_STATUS_NAMES: Record<MetaAdAccountStatus, string> = {
  1: "ACTIVE",
  2: "DISABLED",
  3: "UNSETTLED",
  7: "PENDING_RISK_REVIEW",
  8: "PENDING_SETTLEMENT",
  9: "IN_GRACE_PERIOD",
  100: "PENDING_CLOSURE",
  101: "CLOSED",
  201: "ANY_ACTIVE",
  202: "ANY_CLOSED",
};

const AD_ACCOUNT_TASK_FIX =
  "Give the token's user or System User the Manage campaigns task (or full control) on the ad account: Meta Business settings > Accounts > Ad accounts > the account > Assign people.";

/**
 * Proves, before any work starts, that this token may create ads in this
 * Meta ad account as this Page, and says what to fix when it may not.
 *
 * Every write it sends carries `execution_options=["validate_only"]`: Meta
 * runs the checks a real create would hit, including the token's tasks on
 * the ad account and the ad account's right to use the Page, and stores
 * nothing. A validate-only answer that carries an id fails the check and
 * names the object to look for.
 */
export async function checkMetaWriteReadiness(
  input: CheckMetaWriteReadinessInput
): Promise<MetaWriteReadiness> {
  const { client } = input;
  const account = await adAccountCheck(client);
  if (!account.readable) {
    return result([account.check]);
  }
  return result([
    await tokenPermissionCheck(client),
    account.check,
    await validationCheck(client, "campaign_validation", {
      input: {
        isAdSetBudgetSharingEnabled: false,
        name: PROBE_NAME,
        objective: "OUTCOME_TRAFFIC",
        status: "PAUSED",
      },
      kind: "campaign",
    }),
    await pageTaskCheck(client, input.pageId),
    await validationCheck(client, "page_ad_account", {
      input: {
        name: PROBE_NAME,
        objectStorySpec: {
          link_data: { link: input.linkUrl, message: PROBE_NAME },
          page_id: input.pageId,
        },
      },
      kind: "adCreative",
    }),
  ]);
}

function result(checks: MetaWriteReadinessCheck[]): MetaWriteReadiness {
  return {
    checks,
    ready: checks.every(({ status }) => status === "pass"),
  };
}

async function tokenPermissionCheck(
  client: MetaWriteReadinessClient
): Promise<MetaWriteReadinessCheck> {
  let permissions: Awaited<
    ReturnType<MetaWriteReadinessClient["listTokenPermissions"]>
  >;
  try {
    permissions = await client.listTokenPermissions();
  } catch (error) {
    if (error instanceof MetaAdsApiError) {
      return {
        check: "token_permission",
        detail: `Unproven: Meta refused to list the token's permissions (${describe(error)}).`,
        fix: "Use a user or System User token; an app or Page token cannot manage ads.",
        status: "unproven",
      };
    }
    throw error;
  }
  const granted = permissions.flatMap(({ permission, status }) =>
    status === "granted" ? [permission] : []
  );
  if (granted.includes("ads_management")) {
    return {
      check: "token_permission",
      detail: "The token holds ads_management.",
      status: "pass",
    };
  }
  return {
    check: "token_permission",
    detail: `The token lacks ads_management, so it can read ads but not manage them (granted: ${granted.join(", ") || "none"}).`,
    fix: "Generate a new token with ads_management: for a System User, Meta Business settings > Users > System users > Generate new token; for a user token, sign in to the app again and grant ads_management.",
    status: "fail",
  };
}

async function adAccountCheck(
  client: MetaWriteReadinessClient
): Promise<{ check: MetaWriteReadinessCheck; readable: boolean }> {
  try {
    const account = await client.getAdAccount();
    const status =
      ACCOUNT_STATUS_NAMES[account.account_status] ??
      String(account.account_status);
    return {
      check:
        account.account_status === 1
          ? {
              check: "ad_account",
              detail: `Ad account ${account.name} (${account.id}) is ACTIVE.`,
              status: "pass",
            }
          : {
              check: "ad_account",
              detail: `Ad account ${account.name} (${account.id}) is ${status}, not ACTIVE.`,
              fix: "Resolve the account's status in Meta Ads Manager > Account overview, or Billing for an unpaid balance.",
              status: "fail",
            },
      readable: true,
    };
  } catch (error) {
    if (error instanceof MetaAdsApiError) {
      return {
        check: {
          check: "ad_account",
          detail: `Meta refused to read the ad account (${describe(error)}).`,
          fix: `Check the ad account ID. ${AD_ACCOUNT_TASK_FIX}`,
          status: "fail",
        },
        readable: false,
      };
    }
    throw error;
  }
}

async function pageTaskCheck(
  client: MetaWriteReadinessClient,
  pageId: string
): Promise<MetaWriteReadinessCheck> {
  let access: Awaited<ReturnType<MetaWriteReadinessClient["getPageAccess"]>>;
  try {
    access = await client.getPageAccess({ pageId });
  } catch (error) {
    if (error instanceof MetaAdsApiError) {
      return {
        check: "page_task",
        detail: `Unproven: Meta refused to list the Pages the token manages (${describe(error)}).`,
        fix: "Check the Page ID, and generate a token that includes pages_show_list.",
        status: "unproven",
      };
    }
    throw error;
  }
  if (!access) {
    return {
      check: "page_task",
      detail: `The token's user or System User does not manage Page ${pageId}.`,
      fix: "Assign the Page to the token's user or System User with the Advertise task: Meta Business settings > Accounts > Pages > the Page > Assign people. A Page in a business nobody here can approve needs a new Page in the business that owns the ad account.",
      status: "fail",
    };
  }
  if (!access.tasks.includes("ADVERTISE")) {
    return {
      check: "page_task",
      detail: `The token may act on Page ${pageId} (${access.tasks.join(", ") || "no tasks"}) but not advertise as it.`,
      fix: "Add the Advertise task for the Page: Meta Business settings > Accounts > Pages > the Page > Assign people.",
      status: "fail",
    };
  }
  return {
    check: "page_task",
    detail: `The token may advertise as Page ${pageId}.`,
    status: "pass",
  };
}

const VALIDATION_FIXES: Record<
  "campaign_validation" | "page_ad_account",
  string
> = {
  campaign_validation: AD_ACCOUNT_TASK_FIX,
  page_ad_account:
    "Connect the Page and the ad account: Meta Business settings > Accounts > Pages > the Page > Connected assets > Add assets > the ad account, with both owned by or shared with the same business.",
};

async function validationCheck(
  client: MetaWriteReadinessClient,
  check: "campaign_validation" | "page_ad_account",
  request: MetaValidateCreateInput
): Promise<MetaWriteReadinessCheck> {
  const what =
    check === "campaign_validation"
      ? "a paused campaign"
      : "an ad creative for the Page";
  try {
    const { success } = await client.validateCreate(request);
    return success
      ? {
          check,
          detail: `Meta's validate-only create accepted ${what}; nothing was stored.`,
          status: "pass",
        }
      : {
          check,
          detail: `Unproven: Meta's validate-only create of ${what} answered without success or an error.`,
          fix: "Run the check again; if it repeats, create the object in Ads Manager to see Meta's message.",
          status: "unproven",
        };
  } catch (error) {
    if (error instanceof MetaAdsAmbiguousWriteError) {
      return {
        check,
        detail: `Meta answered the validate-only create of ${what} with an id, so it may have stored it.`,
        fix: `Look in Ads Manager for an object named "${PROBE_NAME}" and delete it.`,
        status: "fail",
      };
    }
    if (error instanceof MetaAdsApiError) {
      return {
        check,
        detail: `Meta refused the validate-only create of ${what} (${describe(error)}).`,
        fix: VALIDATION_FIXES[check],
        status: "fail",
      };
    }
    throw error;
  }
}

function describe(error: MetaAdsApiError): string {
  const code =
    error.code === undefined
      ? ""
      : ` code ${error.code}${error.errorSubcode === undefined ? "" : `/${error.errorSubcode}`}`;
  return `${error.userMessage ?? error.message}${code}`;
}
