/**
 * The TikTok Ads source config: the advertiser id, the identity projection,
 * the tenant template and the run window.
 *
 * The pinned source reads one advertiser from `credentials.advertiser_id`
 * beside its OAuth leaves. Stating it there also stops the image from listing
 * every advertiser the token can reach, which would need the app secret on a
 * second endpoint.
 */
import { z } from "zod";

import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * TikTok's default attribution is a 7-day click window, so each run re-reads
 * that far back to pick up restated conversions.
 */
const DEFAULT_ATTRIBUTION_WINDOW_DAYS = 7;

/**
 * One TikTok advertiser id, as an operator writes it. Ids run to 19 digits,
 * past a safe JavaScript integer, so they stay strings end to end; the image
 * reads them as strings too.
 */
export const tiktokAdvertiserIdSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]*$/u);

/** Projects a TikTok Ads source config onto its control-row identity. */
export function tiktokAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig) || !isRecord(sourceConfig.credentials)) {
    return {};
  }
  const advertiserId = stringValue(sourceConfig.credentials.advertiser_id);
  return advertiserId ? { advertiser_id: advertiserId } : {};
}

/**
 * The non-secret TikTok Ads source config for one tenant.
 *
 * Custody places three Credential Roles under `credentials`: the
 * Patronage-owned app's `oauth_client_id` (`app_id`) and
 * `oauth_client_secret` (`secret`), and the tenant's long-term
 * `access_token`. The image picks its auth mode from
 * `credentials.auth_type`, which is not secret, so the template states that
 * key and the advertiser id, and no credential leaf.
 *
 * `include_deleted` keeps the spend of campaigns deleted since they ran: the
 * report drops them otherwise.
 */
export function tiktokAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const advertiserId = identityAdvertiserId(input.identity);
  if (!advertiserId) {
    throw new Error(
      "A TikTok Ads source template states an advertiser_id; the control row carries none"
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
  const endDate = inclusiveEndDate(input.endDate);
  return {
    attribution_window: DEFAULT_ATTRIBUTION_WINDOW_DAYS,
    credentials: { advertiser_id: advertiserId, auth_type: "oauth2.0" },
    include_deleted: true,
    start_date: startDate,
    ...(endDate ? { end_date: endDate } : {}),
  };
}

/**
 * Applies one run window to a TikTok Ads source config. The image reads
 * `start_date` through `end_date` inclusive, and the window's end is
 * exclusive, so the end moves back one day.
 */
export function tiktokAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const startDate =
    isoDate(window.startDate) ?? isoDate(stringValue(sourceConfig.start_date));
  const endDate =
    inclusiveEndDate(window.endDate) ??
    isoDate(stringValue(sourceConfig.end_date));
  return {
    ...sourceConfig,
    ...(startDate ? { start_date: startDate } : {}),
    ...(endDate ? { end_date: endDate } : {}),
  };
}

function identityAdvertiserId(identity: SourceIdentity) {
  const value = identity.advertiser_id;
  const parsed = tiktokAdvertiserIdSchema.safeParse(
    Array.isArray(value) ? value[0] : value
  );
  return parsed.success ? parsed.data : null;
}

function inclusiveEndDate(exclusiveEndDate: string | undefined) {
  const end = isoDate(exclusiveEndDate);
  if (!end) {
    return;
  }
  const date = new Date(`${end}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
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
