/**
 * The LinkedIn Ads source config: account ids, the identity projection, the
 * tenant template, the run window and the access-token builder.
 *
 * Known gap: the pinned source has no `end_date` setting, so every read runs
 * from `start_date` to the present. `linkedinAdsApplyWindow` bounds only the
 * start, and a bounded backfill needs a derived image (#2514).
 */
import { z } from "zod";

import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  AccessTokenSourceConfigInput,
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";

const SPONSORED_ACCOUNT_URN_PREFIX = "urn:li:sponsoredAccount:";
const NUMERIC_ID_PATTERN = /^[1-9][0-9]*$/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * LinkedIn restates conversions inside its default 30-day click attribution
 * window, so each run re-reads that far back.
 */
const DEFAULT_LOOKBACK_WINDOW_DAYS = 30;

/**
 * Accepts a bare numeric account id or a `urn:li:sponsoredAccount:` URN and
 * returns the bare id. The source image's `account_ids` items are integers,
 * so anything else is refused here rather than rejected by the image.
 */
export function linkedinAccountId(value: string): string {
  const trimmed = value.trim();
  const id = trimmed.startsWith(SPONSORED_ACCOUNT_URN_PREFIX)
    ? trimmed.slice(SPONSORED_ACCOUNT_URN_PREFIX.length)
    : trimmed;
  if (!NUMERIC_ID_PATTERN.test(id)) {
    throw new Error(
      `A LinkedIn ad account id is numeric or a ${SPONSORED_ACCOUNT_URN_PREFIX} URN, received ${value}`
    );
  }
  return id;
}

/** One LinkedIn ad account coordinate, as an operator writes it. */
export const linkedinAccountIdSchema = z
  .string()
  .regex(/^(?:urn:li:sponsoredAccount:)?[1-9][0-9]*$/u);

/** Build the non-secret identity persisted for one LinkedIn Ads source. */
function linkedinAdsSourceIdentity(
  accountIds: readonly string[]
): SourceIdentity {
  return { account_ids: accountIds.map(linkedinAccountId) };
}

/** Projects a LinkedIn Ads source config onto its control-row identity. */
export function linkedinAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig) || !Array.isArray(sourceConfig.account_ids)) {
    return {};
  }
  return linkedinAdsSourceIdentity(sourceConfig.account_ids.map(String));
}

/**
 * The non-secret LinkedIn Ads source config for one tenant.
 *
 * Custody places three Credential Roles under `credentials`: the
 * Patronage-owned app's `oauth_client_id` and `oauth_client_secret`, and the
 * tenant's own `refresh_token`. The image's `SelectiveAuthenticator` picks its
 * auth mode from `credentials.auth_method`, which is not secret, so the
 * template states that one key and no credential leaf. `endDate` is validated
 * but not written: the image has no end-date setting.
 */
export function linkedinAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const accountIds = input.identity.account_ids;
  if (!Array.isArray(accountIds) || accountIds.length === 0) {
    throw new Error(
      "A LinkedIn Ads source template states at least one account id; the control row carries none"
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
    account_ids: accountIds.map((id) => Number(linkedinAccountId(id))),
    ad_analytics_reports: [],
    credentials: { auth_method: "oAuth2.0" },
    lookback_window: DEFAULT_LOOKBACK_WINDOW_DAYS,
    start_date: startDate,
  };
}

/**
 * Builds the access-token-only source config. The pinned image takes
 * `credentials.auth_method: "access_token"` natively, so it needs no patch.
 * LinkedIn member tokens expire after 60 days; a long-lived connection uses
 * the refresh-token roles the template leaves to custody instead.
 */
export function linkedinAdsAccessTokenSourceConfig(
  input: AccessTokenSourceConfigInput
): Record<string, unknown> {
  return {
    ...linkedinAdsTenantSourceTemplate({
      endDate: input.endDate,
      identity: { account_ids: [...input.accountIds] },
      startDate: input.startDate,
    }),
    credentials: {
      access_token: input.accessToken,
      auth_method: "access_token",
    },
  };
}

/**
 * Applies one run window to a LinkedIn Ads source config. Only the start
 * moves: the image reads from `start_date` to the present.
 */
export function linkedinAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const startDate =
    isoDate(window.startDate) ?? isoDate(stringValue(sourceConfig.start_date));
  return {
    ...sourceConfig,
    ...(startDate ? { start_date: startDate } : {}),
  };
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
