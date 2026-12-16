import { LinkedInAdsApiError } from "./linkedin-ads-api-error.js";
import type { LinkedInAdsClient } from "./linkedin-ads-client.js";
import type { LinkedInAdAccountRole, LinkedInCampaignGroup } from "./types.js";

/**
 * `unproven` means the check could not test the permission safely, so it
 * neither passes nor fails; a ready account has no unproven checks.
 */
export type LinkedInWriteReadinessStatus = "fail" | "pass" | "unproven";

export type LinkedInWriteReadinessCheckName =
  | "ad_account"
  | "app_account_list"
  | "member_role"
  | "organization_role";

export interface LinkedInWriteReadinessCheck {
  check: LinkedInWriteReadinessCheckName;
  /** What LinkedIn showed. */
  detail: string;
  /** What to change, and where, when the check did not pass. */
  fix?: string;
  status: LinkedInWriteReadinessStatus;
}

export interface LinkedInWriteReadiness {
  checks: LinkedInWriteReadinessCheck[];
  /** True only when every check passed. */
  ready: boolean;
}

export type LinkedInWriteReadinessClient = Pick<
  LinkedInAdsClient,
  | "getAdAccount"
  | "listAuthenticatedUserAdAccountAccess"
  | "listAuthenticatedUserOrganizationRoles"
  | "listCampaignGroups"
  | "updateCampaignGroup"
>;

export interface CheckLinkedInWriteReadinessInput {
  client: LinkedInWriteReadinessClient;
  /**
   * The Page the ads will run as, `urn:li:organization:<id>`. Defaults to
   * the organization the ad account references.
   */
  organizationUrn?: string;
}

const WRITE_ROLES: ReadonlySet<LinkedInAdAccountRole> = new Set([
  "ACCOUNT_BILLING_ADMIN",
  "ACCOUNT_MANAGER",
  "CAMPAIGN_MANAGER",
]);

/**
 * Page roles that may create Direct Sponsored Content.
 * @see https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
 */
const AD_AUTHOR_ROLES: ReadonlySet<string> = new Set([
  "ADMINISTRATOR",
  "DIRECT_SPONSORED_CONTENT_POSTER",
]);

/** Probe order: a group that cannot spend first. */
const PROBE_GROUP_STATUSES = ["DRAFT", "PAUSED", "ACTIVE"] as const;

const ORGANIZATION_URN_PREFIX = "urn:li:organization:";

const APP_LIST_FIX =
  "Add the ad account to the developer app's ad account list: LinkedIn Developer Portal > the app > Products > Advertising API > View Ad Accounts (Development tier allows five accounts; Standard tier has no list). If it is already listed, mint a new token with rw_ads (patronage linkedin ads token mint).";

/**
 * Proves, before any work starts, that this token may write to this
 * LinkedIn ad account, and says what to fix when it may not.
 *
 * LinkedIn has no validate-only write, and it checks a request's fields
 * before it checks the developer app's ad account list, so a malformed
 * create answers 422 even when every write would be refused. The account
 * list is therefore tested with a real, well-formed write that changes
 * nothing: an existing campaign group's name is rewritten with its current
 * value, preferring a draft, then a paused, group. Nothing is created. When
 * the account has no campaign group to rewrite, the check says the list is
 * unproven instead of guessing. A rename someone makes between the read and
 * the write would be reverted; the window is one request long.
 */
export async function checkLinkedInWriteReadiness(
  input: CheckLinkedInWriteReadinessInput
): Promise<LinkedInWriteReadiness> {
  const { client } = input;
  const account = await readAccount(client);
  if (!account.ok) {
    return result([account.check]);
  }
  const role = await memberRoleCheck(client, account.id);
  const checks = [
    account.check,
    role.check,
    role.canWrite
      ? await appAccountListCheck(client)
      : {
          check: "app_account_list" as const,
          detail:
            "Not probed: the member's role cannot write, so LinkedIn would refuse the probe for that reason alone.",
          fix: "Fix the member's role first, then run the check again.",
          status: "unproven" as const,
        },
    await organizationRoleCheck(
      client,
      input.organizationUrn ?? account.reference
    ),
  ];
  return result(checks);
}

function result(checks: LinkedInWriteReadinessCheck[]): LinkedInWriteReadiness {
  return {
    checks,
    ready: checks.every(({ status }) => status === "pass"),
  };
}

type AccountRead =
  | {
      check: LinkedInWriteReadinessCheck;
      id: string;
      ok: true;
      reference?: string;
    }
  | { check: LinkedInWriteReadinessCheck; ok: false };

async function readAccount(
  client: LinkedInWriteReadinessClient
): Promise<AccountRead> {
  let account: Record<string, unknown>;
  try {
    account = await client.getAdAccount();
  } catch (error) {
    if (isRefusal(error)) {
      return {
        check: {
          check: "ad_account",
          detail: `LinkedIn refused to read the ad account (HTTP ${error.status}: ${error.message}).`,
          fix: "Check the ad account ID, and mint a token for a member who has a role on this account (patronage linkedin ads token mint).",
          status: "fail",
        },
        ok: false,
      };
    }
    throw error;
  }
  const id = String(account.id ?? "");
  const name = typeof account.name === "string" ? account.name : id;
  const status = typeof account.status === "string" ? account.status : "";
  const reference =
    typeof account.reference === "string" &&
    account.reference.startsWith(ORGANIZATION_URN_PREFIX)
      ? account.reference
      : undefined;
  const check: LinkedInWriteReadinessCheck =
    status === "ACTIVE"
      ? {
          check: "ad_account",
          detail: `Ad account ${name} (${id}) is ACTIVE.`,
          status: "pass",
        }
      : {
          check: "ad_account",
          detail: `Ad account ${name} (${id}) is ${status || "in an unknown status"}, not ACTIVE.`,
          fix:
            status === "DRAFT"
              ? "Add a payment method in Campaign Manager > the account > Billing center; LinkedIn activates the account once billing is set."
              : "Reactivate the ad account in Campaign Manager, or use an ACTIVE one.",
          status: "fail",
        };
  return { check, id, ok: true, ...(reference ? { reference } : {}) };
}

async function memberRoleCheck(
  client: LinkedInWriteReadinessClient,
  accountId: string
): Promise<{ canWrite: boolean; check: LinkedInWriteReadinessCheck }> {
  let access: Awaited<
    ReturnType<
      LinkedInWriteReadinessClient["listAuthenticatedUserAdAccountAccess"]
    >
  >;
  try {
    access = await client.listAuthenticatedUserAdAccountAccess();
  } catch (error) {
    if (error instanceof LinkedInAdsApiError) {
      return {
        canWrite: false,
        check: {
          check: "member_role",
          detail: `Unproven: LinkedIn refused to list the member's ad account roles (HTTP ${error.status}: ${error.message}).`,
          fix: "Mint a token that includes r_ads (patronage linkedin ads token mint), then run the check again.",
          status: "unproven",
        },
      };
    }
    throw error;
  }
  const entry = access.users.find(
    ({ account }) => numericSuffix(account) === numericSuffix(accountId)
  );
  if (!entry) {
    return {
      canWrite: false,
      check: {
        check: "member_role",
        detail: "The token's member has no role on this ad account.",
        fix: "An account manager adds the member as Campaign manager or higher: Campaign Manager > the account > Account settings > Manage access.",
        status: "fail",
      },
    };
  }
  if (WRITE_ROLES.has(entry.role)) {
    return {
      canWrite: true,
      check: {
        check: "member_role",
        detail: `The token's member is ${entry.role} on this ad account.`,
        status: "pass",
      },
    };
  }
  return {
    canWrite: false,
    check: {
      check: "member_role",
      detail: `The token's member is ${entry.role} on this ad account, which cannot create or edit campaigns.`,
      fix: "An account manager raises the member to Campaign manager or higher: Campaign Manager > the account > Account settings > Manage access.",
      status: "fail",
    },
  };
}

async function appAccountListCheck(
  client: LinkedInWriteReadinessClient
): Promise<LinkedInWriteReadinessCheck> {
  let campaignGroups: LinkedInCampaignGroup[];
  try {
    ({ campaignGroups } = await client.listCampaignGroups({
      count: 100,
      statuses: [...PROBE_GROUP_STATUSES],
    }));
  } catch (error) {
    if (error instanceof LinkedInAdsApiError) {
      return {
        check: "app_account_list",
        detail: `Unproven: LinkedIn refused to list campaign groups to probe (HTTP ${error.status}: ${error.message}).`,
        fix: "Read LinkedIn's message above, fix it, then run the check again.",
        status: "unproven",
      };
    }
    throw error;
  }
  const group = probeGroup(campaignGroups);
  if (!group) {
    return {
      check: "app_account_list",
      detail:
        "Unproven: the account has no draft, paused, or active campaign group to probe, and LinkedIn offers no validate-only write.",
      fix: "Create a campaign group in Campaign Manager (it spends nothing on its own), then run the check again.",
      status: "unproven",
    };
  }
  try {
    await client.updateCampaignGroup(group.id, { name: group.name });
  } catch (error) {
    if (error instanceof LinkedInAdsApiError && error.status === 403) {
      return {
        check: "app_account_list",
        detail: `LinkedIn refused a well-formed write that changes nothing (campaign group ${group.id}, HTTP 403: ${error.message}). The developer app may not write to this account.`,
        fix: APP_LIST_FIX,
        status: "fail",
      };
    }
    if (error instanceof LinkedInAdsApiError) {
      return {
        check: "app_account_list",
        detail: `Unproven: LinkedIn refused the probe write for a reason other than permission (campaign group ${group.id}, HTTP ${error.status}: ${error.message}). That neither proves nor disproves write access.`,
        fix: "Read LinkedIn's message above; if it names the campaign group, archive or fix that group in Campaign Manager and run the check again.",
        status: "unproven",
      };
    }
    throw error;
  }
  return {
    check: "app_account_list",
    detail: `LinkedIn accepted a write to campaign group ${group.id} that rewrote its name unchanged, so this developer app may write to the account.`,
    status: "pass",
  };
}

function probeGroup(
  groups: LinkedInCampaignGroup[]
): LinkedInCampaignGroup | undefined {
  const byStatus = new Map<string, LinkedInCampaignGroup>();
  for (const group of groups) {
    if (group.status && !byStatus.has(group.status)) {
      byStatus.set(group.status, group);
    }
  }
  return PROBE_GROUP_STATUSES.map((status) => byStatus.get(status)).find(
    (group) => group !== undefined
  );
}

async function organizationRoleCheck(
  client: LinkedInWriteReadinessClient,
  organizationUrn: string | undefined
): Promise<LinkedInWriteReadinessCheck> {
  if (!organizationUrn?.startsWith(ORGANIZATION_URN_PREFIX)) {
    return {
      check: "organization_role",
      detail:
        "Unproven: no organization was given and the ad account does not reference one.",
      fix: "Name the LinkedIn Page the ads run as (--organization-urn urn:li:organization:<id>).",
      status: "unproven",
    };
  }
  let roles: Awaited<
    ReturnType<
      LinkedInWriteReadinessClient["listAuthenticatedUserOrganizationRoles"]
    >
  >;
  try {
    roles = await client.listAuthenticatedUserOrganizationRoles();
  } catch (error) {
    if (error instanceof LinkedInAdsApiError) {
      return {
        check: "organization_role",
        detail: `Unproven: LinkedIn refused to list the member's Page roles (HTTP ${error.status}: ${error.message}).`,
        fix: isRefusal(error)
          ? "Mint a token that includes rw_organization_admin (patronage linkedin ads token mint, advertising capability)."
          : "Read LinkedIn's message above, fix it, then run the check again.",
        status: "unproven",
      };
    }
    throw error;
  }
  const held = roles.flatMap(({ organization, role, state }) =>
    organization === organizationUrn && state === "APPROVED" ? [role] : []
  );
  if (held.some((role) => AD_AUTHOR_ROLES.has(role))) {
    return {
      check: "organization_role",
      detail: `The member may author ads for ${organizationUrn} (${held.join(", ")}).`,
      status: "pass",
    };
  }
  return {
    check: "organization_role",
    detail:
      held.length === 0
        ? `The member holds no approved role on ${organizationUrn}.`
        : `The member's roles on ${organizationUrn} (${held.join(", ")}) cannot author ads.`,
    fix: "A Page super admin makes the member a Super admin or Sponsored content poster: the LinkedIn Page > Admin tools > Manage admins > Paid media admins.",
    status: "fail",
  };
}

function isRefusal(error: unknown): error is LinkedInAdsApiError {
  return (
    error instanceof LinkedInAdsApiError &&
    (error.status === 401 || error.status === 403)
  );
}

function numericSuffix(value: string): string {
  return value.slice(value.lastIndexOf(":") + 1);
}
