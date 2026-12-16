/**
 * The Meta Ads source config: the identity projection, the tenant template,
 * the access-token config, and the run window.
 */
import {
  catalogTopLevelFieldNames,
  findConfiguredCatalogStream,
  isRecord,
  stringValue,
} from "../../provider-contract.js";
import type {
  AccessTokenSourceConfigInput,
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";
import {
  metaAdsConfiguredCatalog,
  metaAdsReportingInsightStreams,
} from "./catalog.js";

/** The provider id whose entry of `SourceWindow.overrides` Meta Ads reads. */
const WINDOW_OVERRIDE_KEY = "meta_ads";

export interface MetaAdsSourceIdentityInput {
  accountIds: readonly string[];
}

/** Build the non-secret identity persisted for one Meta Ads source. */
export function metaAdsSourceIdentity({
  accountIds,
}: MetaAdsSourceIdentityInput): SourceIdentity {
  return { account_ids: [...accountIds] };
}

const DEFAULT_INSIGHTS_LOOKBACK_WINDOW_DAYS = 28;
const DEFAULT_PAGE_SIZE = 100;
const ALL_ENTITY_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED"];

/**
 * Builds the access-token-only source configuration. The Meta Marketing API
 * source authenticates with one long-lived access token, so the pinned image
 * needs no patch. Custom insights derive from the configured catalog.
 */
export function metaAdsAccessTokenSourceConfig(
  input: AccessTokenSourceConfigInput
): Record<string, unknown> {
  // One shape, two callers. The template is the whole config minus the token,
  // so an access-token config and a custody-resolved config can never drift.
  return {
    ...metaAdsTenantSourceTemplate({
      endDate: input.endDate,
      identity: { account_ids: [...input.accountIds] },
      startDate: input.startDate,
    }),
    access_token: input.accessToken,
  };
}

/**
 * The non-secret Meta Ads source config for one tenant.
 *
 * The single Credential Role lands at `access_token`, so the template states
 * that key not at all.
 */
export function metaAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const accountIds = input.identity.account_ids;
  if (!Array.isArray(accountIds) || accountIds.length === 0) {
    throw new Error(
      "A Meta Ads source template states at least one account_id; the control row carries none"
    );
  }
  const startDate = isoSeconds(input.startDate);
  if (!startDate) {
    throw new Error(
      `startDate must be an ISO date, received ${input.startDate}`
    );
  }
  if (input.endDate !== undefined && !isoSeconds(input.endDate)) {
    throw new Error(`endDate must be an ISO date, received ${input.endDate}`);
  }
  const baseConfig: Record<string, unknown> = {
    account_ids: accountIds.map(String),
    action_breakdowns: [],
    ad_statuses: [...ALL_ENTITY_STATUSES],
    adset_statuses: [...ALL_ENTITY_STATUSES],
    campaign_statuses: [...ALL_ENTITY_STATUSES],
    fetch_thumbnail_images: false,
    include_deleted: true,
    insights_lookback_window: DEFAULT_INSIGHTS_LOOKBACK_WINDOW_DAYS,
    page_size: DEFAULT_PAGE_SIZE,
    start_date: startDate,
  };
  return metaAdsApplyWindow(baseConfig, metaAdsConfiguredCatalog, {
    endDate: input.endDate,
    startDate: input.startDate,
  });
}

/**
 * Applies one run window to a Meta Ads source config. Meta declares the
 * window-override capability, so its own entry of `window.overrides` bounds
 * the insights before the shared start and end do.
 */
export function metaAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const override = window.overrides?.[WINDOW_OVERRIDE_KEY];
  const startDate =
    isoSeconds(override?.startDate) ??
    isoSeconds(window.startDate) ??
    isoSeconds(stringValue(sourceConfig.start_date)) ??
    undefined;
  const endDate =
    isoSeconds(override?.endDate) ?? inclusiveEndDateTime(window.endDate);
  const existingInsights = Array.isArray(sourceConfig.custom_insights)
    ? sourceConfig.custom_insights.filter(isRecord)
    : [];
  const reportingInsightKeys = new Set<string>(
    metaAdsReportingInsightStreams.map(({ name }) => name)
  );
  const reportingInsights = metaAdsReportingInsightStreams.flatMap(
    (insight) => {
      const existing =
        existingInsights.find((candidate) => candidate.name === insight.name) ??
        existingInsights.find(
          (candidate) => candidate.level === insight.level
        ) ??
        {};
      const stream = findConfiguredCatalogStream(catalog, insight.streamName);
      if (!stream) {
        return [];
      }
      const fields = catalogTopLevelFieldNames(stream);

      const derivedInsight: Record<string, unknown> = {
        ...existing,
        action_breakdowns: [],
        action_report_time: "mixed",
        breakdowns: [],
        fields,
        level: insight.level,
        name: insight.name,
        time_increment: 1,
        ...(endDate ? { end_date: endDate } : {}),
        ...(startDate ? { start_date: startDate } : {}),
      };
      if (
        typeof derivedInsight.end_date === "string" &&
        derivedInsight.end_date.trim() === ""
      ) {
        delete derivedInsight.end_date;
      }
      return [derivedInsight];
    }
  );
  const unrelatedInsights = existingInsights.filter(
    (insight) =>
      typeof insight.name !== "string" ||
      !reportingInsightKeys.has(insight.name)
  );

  return {
    ...sourceConfig,
    ...(startDate ? { start_date: startDate } : {}),
    custom_insights: [...unrelatedInsights, ...reportingInsights],
  };
}

/** Projects a Meta Ads source config onto its control-row identity. */
export function metaAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig)) {
    return {};
  }

  return metaAdsSourceIdentity({
    accountIds: Array.isArray(sourceConfig.account_ids)
      ? sourceConfig.account_ids.map(String)
      : [],
  });
}

function isoSeconds(value: null | string | undefined) {
  if (!value) {
    return;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return;
  }
  return `${date.toISOString().slice(0, 19)}Z`;
}

function inclusiveEndDateTime(exclusiveEndDate: string | undefined) {
  if (!exclusiveEndDate) {
    return;
  }
  const date = new Date(exclusiveEndDate);
  if (Number.isNaN(date.getTime())) {
    return;
  }
  date.setUTCDate(date.getUTCDate() - 1);
  return `${date.toISOString().slice(0, 19)}Z`;
}
