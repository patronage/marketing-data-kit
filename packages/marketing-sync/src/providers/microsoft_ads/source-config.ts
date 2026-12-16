/**
 * The Microsoft Ads source config: account names, the identity projection,
 * the tenant template and the run window.
 *
 * The pinned source filters accounts by a name predicate only and has no
 * account id filter, so the identity carries account names. The report rows
 * carry the numeric `AccountId`, which the report SQL keys on.
 *
 * Known gap: the pinned source has no report end date, so every read runs
 * from `reports_start_date` to now. `microsoftAdsApplyWindow` bounds only the
 * start, as LinkedIn's does.
 */
import { z } from "zod";

import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";
import { microsoftAdsCampaignDailyCustomReport } from "./catalog.js";

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/** Microsoft restates conversions for days after a click. */
const DEFAULT_LOOKBACK_WINDOW_DAYS = 7;

/**
 * Microsoft asks sandbox callers for one thread, and campaign-day reads are
 * small, so one worker serves production too.
 */
const DEFAULT_NUM_WORKERS = 1;

/** One Microsoft Ads account name, as an operator writes it. */
export const microsoftAdsAccountNameSchema = z.string().trim().min(1);

/** Projects a Microsoft Ads source config onto its control-row identity. */
export function microsoftAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig) || !Array.isArray(sourceConfig.account_names)) {
    return {};
  }
  return {
    account_names: sourceConfig.account_names.flatMap((predicate) => {
      const name = isRecord(predicate) ? stringValue(predicate.name) : null;
      return name ? [name] : [];
    }),
  };
}

/**
 * The non-secret Microsoft Ads source config for one tenant.
 *
 * The four Credential Roles (`developer_token`, `oauth_client_id`,
 * `oauth_client_secret`, `refresh_token`) sit at the top level of this
 * source's config, unlike Google Ads, where they nest under `credentials`.
 * Custody places them; this template states none. `endDate` is validated
 * but not written: the image has no end-date setting.
 */
export function microsoftAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const names = identityAccountNames(input.identity);
  if (names.length === 0) {
    throw new Error(
      "A Microsoft Ads source template states at least one account name; the control row carries none"
    );
  }
  const startDate = isoDate(input.startDate);
  if (!startDate) {
    throw new Error(
      `startDate must be an ISO date, received ${input.startDate}`
    );
  }
  if (input.endDate !== undefined && !isoDate(input.endDate)) {
    throw new Error(`endDate must be an ISO date, received ${input.endDate}`);
  }
  return {
    account_names: names.map((name) => ({ name, operator: "Equals" })),
    auth_method: "oauth2.0",
    custom_reports: [
      {
        ...microsoftAdsCampaignDailyCustomReport,
        report_columns: [
          ...microsoftAdsCampaignDailyCustomReport.report_columns,
        ],
      },
    ],
    lookback_window: DEFAULT_LOOKBACK_WINDOW_DAYS,
    num_workers: DEFAULT_NUM_WORKERS,
    reports_start_date: startDate,
    tenant_id: "common",
  };
}

/**
 * Applies one run window to a Microsoft Ads source config. Only the start
 * moves: the image reads from `reports_start_date` to now.
 */
export function microsoftAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const startDate =
    isoDate(window.startDate) ??
    isoDate(stringValue(sourceConfig.reports_start_date));
  return {
    ...sourceConfig,
    ...(startDate ? { reports_start_date: startDate } : {}),
  };
}

function identityAccountNames(identity: SourceIdentity): string[] {
  const value = identity.account_names;
  const names = Array.isArray(value) ? value : [value];
  return names.flatMap((name) => {
    const parsed = microsoftAdsAccountNameSchema.safeParse(name);
    return parsed.success ? [parsed.data] : [];
  });
}

function isoDate(value: null | string | undefined) {
  if (!value) {
    return;
  }
  if (ISO_DATE_PATTERN.test(value)) {
    return value;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return;
  }
  return date.toISOString().slice(0, 10);
}
