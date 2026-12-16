/**
 * The Google Ads source config: the identity projection, the tenant template,
 * and the run window.
 */
import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";
import {
  GOOGLE_ADS_PRIMARY_STREAM,
  GOOGLE_ADS_STREAMS,
  googleAdsCustomQueryGaql,
} from "./catalog.js";

export interface GoogleAdsSourceIdentityInput {
  customerId: null | string | undefined;
  managerCustomerId: null | string | undefined;
}

/** Build the non-secret identity persisted for one Google Ads source. */
export function googleAdsSourceIdentity({
  customerId,
  managerCustomerId,
}: GoogleAdsSourceIdentityInput): SourceIdentity {
  return {
    customer_id: customerId ?? null,
    login_customer_id: managerCustomerId ?? null,
  };
}

/** Conversions keep landing for days after a click; the source re-reads them. */
const DEFAULT_CONVERSION_WINDOW_DAYS = 14;

/** Parallel report readers the source runs. One per stream is plenty here. */
const DEFAULT_NUM_WORKERS = 2;

/**
 * The custom query that produces the `campaign_daily_performance` stream.
 *
 * The stream, its catalog, and its reporting contract are all package-owned,
 * so the query that fills it is package-owned too. `googleAdsApplyWindow`
 * rewrites the date predicate for a run window; the literal here is the
 * unwindowed default.
 */
export const campaignDailyPerformanceGaql = googleAdsCustomQueryGaql(
  GOOGLE_ADS_PRIMARY_STREAM
);

/** Every package-owned custom query, in catalog order. */
const googleAdsPackageCustomQueries = GOOGLE_ADS_STREAMS.map((table) => ({
  query: googleAdsCustomQueryGaql(table),
  table_name: table,
}));

const PACKAGE_TABLES: ReadonlySet<string> = new Set(GOOGLE_ADS_STREAMS);

/**
 * The source config's custom queries with every package-owned one in place.
 *
 * A tenant's stored config holds the queries its template wrote when it was
 * onboarded. The package owns these streams and their catalog, so each run
 * states the package's current text for them, appended after any other query
 * the config carries. An existing tenant reads a stream the package adds on
 * its next run, with no change to its stored config.
 */
const withPackageCustomQueries = (customQueries: unknown) => {
  const others = (Array.isArray(customQueries) ? customQueries : []).filter(
    (customQuery) =>
      !(
        isRecord(customQuery) &&
        typeof customQuery.table_name === "string" &&
        PACKAGE_TABLES.has(customQuery.table_name)
      )
  );
  return [...googleAdsPackageCustomQueries, ...others];
};

/** Applies one run window to a Google Ads source config. */
export function googleAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const startDate =
    dateOnly(window.startDate) ??
    dateOnly(stringValue(sourceConfig.start_date)) ??
    undefined;
  const endDate =
    inclusiveEndDate(window.endDate) ??
    dateOnly(stringValue(sourceConfig.end_date)) ??
    undefined;
  const customQueries = withPackageCustomQueries(
    sourceConfig.custom_queries_array
  );
  return {
    ...sourceConfig,
    ...(endDate ? { end_date: endDate } : {}),
    ...(startDate ? { start_date: startDate } : {}),
    custom_queries_array:
      startDate && endDate
        ? rewriteCustomQueriesForWindow(customQueries, { endDate, startDate })
        : customQueries,
  };
}

/**
 * The non-secret Google Ads source config for one tenant.
 *
 * The four Google Ads Credential Roles land under `credentials`, so this
 * template states that key not at all: custody creates it when it places the
 * first role, and a template that already carried it would be refused.
 */
export function googleAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const customerId = stringValue(input.identity.customer_id);
  if (!customerId) {
    throw new Error(
      "A Google Ads source template states a customer_id; the control row carries none"
    );
  }
  const loginCustomerId = stringValue(input.identity.login_customer_id);
  const startDate = dateOnly(input.startDate);
  if (!startDate) {
    throw new Error(
      `A Google Ads source template states an ISO start date, received ${input.startDate}`
    );
  }
  const endDate = inclusiveEndDate(input.endDate);
  return {
    conversion_window_days: DEFAULT_CONVERSION_WINDOW_DAYS,
    custom_queries_array: googleAdsPackageCustomQueries,
    customer_id: customerId,
    customer_status_filter: ["ENABLED"],
    num_workers: DEFAULT_NUM_WORKERS,
    start_date: startDate,
    ...(loginCustomerId ? { login_customer_id: loginCustomerId } : {}),
    ...(endDate ? { end_date: endDate } : {}),
  };
}

/** Projects a Google Ads source config onto its control-row identity. */
export function googleAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig)) {
    return {};
  }

  return googleAdsSourceIdentity({
    customerId: stringValue(sourceConfig.customer_id),
    managerCustomerId: stringValue(sourceConfig.login_customer_id),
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

function rewriteCustomQueriesForWindow(
  customQueries: unknown[],
  window: { endDate: string; startDate: string }
) {
  return customQueries.map((customQuery) => {
    if (!isRecord(customQuery) || typeof customQuery.query !== "string") {
      return customQuery;
    }
    return {
      ...customQuery,
      query: rewriteDatePredicate(customQuery.query, window),
    };
  });
}

const BETWEEN_PATTERN =
  /segments\.date\s+BETWEEN\s+['"]?\d{4}-\d{2}-\d{2}['"]?\s+AND\s+['"]?\d{4}-\d{2}-\d{2}['"]?/iu;
const DURING_PATTERN = /segments\.date\s+DURING\s+[A-Z0-9_]+/iu;

function rewriteDatePredicate(
  query: string,
  window: { endDate: string; startDate: string }
) {
  const replacement = `segments.date BETWEEN '${window.startDate}' AND '${window.endDate}'`;
  if (BETWEEN_PATTERN.test(query)) {
    return query.replace(BETWEEN_PATTERN, replacement);
  }

  if (DURING_PATTERN.test(query)) {
    return query.replace(DURING_PATTERN, replacement);
  }

  return query;
}
