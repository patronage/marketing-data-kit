/**
 * The Google Search Console source config: the identity projection, the
 * tenant template, the access-token config, and the run window.
 *
 * The source syncs one Airbyte custom report stream that joins query and page
 * dimensions. Google finalizes Search Analytics rows after 2-3 days, so the
 * template requests `data_state: "final"`.
 */
import { z } from "zod";

import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  AccessTokenSourceConfigInput,
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";
import { GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM } from "./catalog.js";

export interface GoogleSearchConsoleSourceIdentityInput {
  siteUrls: readonly string[];
}

/** Build the non-secret identity persisted for one Search Console source. */
export function googleSearchConsoleSourceIdentity({
  siteUrls,
}: GoogleSearchConsoleSourceIdentityInput): SourceIdentity {
  return { site_urls: [...siteUrls] };
}

/** Dimensions for the query+page custom report. The source adds `date`. */
export const GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS = [
  "query",
  "page",
] as const;

/** The maximum rows one Search Analytics request returns per page. */
export const GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT = 25_000;

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** One Search Console property: an `sc-domain:` value or an HTTPS URL. */
export const searchConsolePropertySchema = z
  .string()
  .refine(
    (value) => value.startsWith("sc-domain:") || isHttpsUrl(value),
    "Google Search Console properties must be sc-domain values or HTTPS URLs."
  );

/**
 * Builds the access-token-only source configuration. The pinned upstream
 * image reads refresh-token OAuth only; this configuration requires the
 * derived image built with `GSC_AUTH_MODE=access_token`.
 */
export function googleSearchConsoleAccessTokenSourceConfig(
  input: AccessTokenSourceConfigInput
): Record<string, unknown> {
  // One shape, two callers. The template is the whole config minus the token,
  // so an access-token config and a custody-resolved config can never drift.
  const template = googleSearchConsoleTenantSourceTemplate({
    endDate: input.endDate,
    identity: { site_urls: [...input.accountIds] },
    startDate: input.startDate,
  });
  return {
    ...template,
    authorization: {
      ...(template.authorization as Record<string, unknown>),
      access_token: input.accessToken,
    },
  };
}

/**
 * The non-secret Google Search Console source config for one tenant.
 *
 * `authorization` states its `auth_type` and no token. Custody places the
 * bounded access token it mints from the service-account key at
 * `authorization.access_token`; the key itself never reaches a container.
 */
export function googleSearchConsoleTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const siteUrls = input.identity.site_urls;
  if (!Array.isArray(siteUrls) || siteUrls.length === 0) {
    throw new Error(
      "A Google Search Console source template states at least one site_url; the control row carries none"
    );
  }
  const endDate = requireInclusiveEndDate(input.endDate);
  return {
    authorization: { auth_type: "Client" },
    custom_reports_array: [
      {
        dimensions: [...GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS],
        name: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
      },
    ],
    data_state: "final",
    ...(endDate ? { end_date: endDate } : {}),
    site_urls: siteUrls.map(String),
    start_date: requireDateOnly(input.startDate),
  };
}

/** Applies one run window to a Search Console source config. */
export function googleSearchConsoleApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  // Airbyte GSC 2.1.9 runs dynamic streams through the CDK 7.24 concurrent
  // cursor, which emits no slice when its lower and upper date are equal.
  // Our exclusive one-day window would otherwise become equal inclusive
  // dates and commit an empty state without calling GSC. Only that degenerate
  // case reads one prior day: append_dedup absorbs the overlap, while wider
  // windows keep their exact lower bound and no future day leaks in.
  const windowStartDate = dateOnly(window.startDate);
  const endDate =
    inclusiveEndDate(window.endDate) ??
    dateOnly(stringValue(sourceConfig.end_date)) ??
    undefined;
  const startDate =
    (windowStartDate === endDate
      ? previousDate(windowStartDate)
      : windowStartDate) ??
    dateOnly(stringValue(sourceConfig.start_date)) ??
    undefined;
  return {
    ...sourceConfig,
    ...(endDate ? { end_date: endDate } : {}),
    ...(startDate ? { start_date: startDate } : {}),
  };
}

/** Projects a Search Console source config onto its control-row identity. */
export function googleSearchConsoleSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig)) {
    return {};
  }

  return googleSearchConsoleSourceIdentity({
    siteUrls: Array.isArray(sourceConfig.site_urls)
      ? sourceConfig.site_urls.map(String)
      : [],
  });
}

function dateOnly(value: null | string | undefined) {
  if (!value) {
    return;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return;
  }
  return date.toISOString().slice(0, 10);
}

function requireInclusiveEndDate(value: string | undefined) {
  if (value === undefined) {
    return;
  }
  const endDate = inclusiveEndDate(value);
  if (!endDate) {
    throw new Error(`endDate must be an ISO date, received ${value}`);
  }
  return endDate;
}

function requireDateOnly(value: string) {
  const date = dateOnly(value);
  if (!date) {
    throw new Error(`startDate must be an ISO date, received ${value}`);
  }
  return date;
}

function inclusiveEndDate(exclusiveEndDate: string | undefined) {
  if (!exclusiveEndDate) {
    return;
  }
  const date = new Date(exclusiveEndDate);
  if (Number.isNaN(date.getTime())) {
    return;
  }
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function previousDate(value: string | undefined) {
  if (!value) {
    return;
  }
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
