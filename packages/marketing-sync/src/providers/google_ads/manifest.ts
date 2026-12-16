/** The Google Ads Provider Manifest (ADR 0070 decision 4). */
import { historicalComparisonEntityMetrics } from "../../comparison-metrics.js";
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import { numericAccountIdSchema } from "../../provider-contract.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  GOOGLE_ADS_PRIMARY_STREAM,
  GOOGLE_ADS_STREAMS,
  googleAdsAdContextFieldRequirements,
  googleAdsAdDailyFieldRequirements,
  googleAdsAdGroupDailyFieldRequirements,
  googleAdsCampaignDailyFieldRequirements,
  googleAdsConfiguredCatalog,
  googleAdsKeywordDailyFieldRequirements,
  googleAdsSearchTermDailyFieldRequirements,
} from "./catalog.js";
import { normalizeGoogleAdsCampaignDailyRecord } from "./normalizers.js";
import { googleAdsReportingSql } from "./report-sql.js";
import {
  googleAdsApplyWindow,
  googleAdsSourceIdentityProjection,
  googleAdsTenantSourceTemplate,
} from "./source-config.js";

const [keywordView, searchTermView] = googleAdsReportingSql.views;

const campaignReadSpec = {
  entity: "campaign",
  metrics: historicalComparisonEntityMetrics.campaign,
  notes:
    "Read campaign/day metrics from Google Ads over stable historical windows matching ads_sync_reporting.ads_campaign_daily.",
  reportingTimeZone: null,
  rowLimit: null,
  stableWindowGuidance:
    "Choose windows old enough for conversion lag to settle; document any accepted conversion restatement deltas.",
} as const satisfies HistoricalComparisonProviderReadSpec;

/**
 * Google Ads ignores developer tokens since their 2026-09-09 sunset, but the
 * pinned `airbyte/source-google-ads` image still lists
 * `credentials.developer_token` as required in its spec, so the role stays
 * until that connector drops it (#2192).
 */
export const googleAdsManifest = {
  capabilities: {
    privateViews: [
      {
        fieldRequirements: googleAdsKeywordDailyFieldRequirements,
        profile: "default",
        sql: keywordView,
        streams: keywordView.sources,
        view: "google_ads_keyword_daily",
      },
      {
        fieldRequirements: googleAdsSearchTermDailyFieldRequirements,
        profile: "default",
        sql: searchTermView,
        streams: searchTermView.sources,
        view: "google_ads_search_term_daily",
      },
    ],
    reports: [
      {
        comparison: {
          read: campaignReadSpec,
          stability: { minStableDays: 30, name: "google_ads_conversion_lag" },
        },
        family: "campaign_daily",
        fieldRequirements: googleAdsCampaignDailyFieldRequirements,
        normalize: normalizeGoogleAdsCampaignDailyRecord,
        profile: "default",
        sql: googleAdsReportingSql.campaignDaily,
        streams: { optional: [], required: [GOOGLE_ADS_PRIMARY_STREAM] },
      },
      {
        family: "ad_group_daily",
        fieldRequirements: googleAdsAdGroupDailyFieldRequirements,
        profile: "default",
        sql: googleAdsReportingSql.adGroupDaily,
        streams: googleAdsReportingSql.adGroupDaily.sources,
      },
      {
        family: "ad_daily",
        fieldRequirements: googleAdsAdDailyFieldRequirements,
        profile: "default",
        sql: googleAdsReportingSql.adDaily,
        streams: googleAdsReportingSql.adDaily.sources,
      },
      {
        family: "ad_context",
        fieldRequirements: googleAdsAdContextFieldRequirements,
        profile: "default",
        sql: googleAdsReportingSql.adContext,
        streams: googleAdsReportingSql.adContext.sources,
      },
    ],
  },
  credentials: {
    roles: [
      {
        placement: ["credentials", "developer_token"],
        role: "developer_token",
        scope: "global",
      },
      {
        placement: ["credentials", "client_id"],
        role: "oauth_client_id",
        scope: "global",
      },
      {
        placement: ["credentials", "client_secret"],
        role: "oauth_client_secret",
        scope: "global",
      },
      {
        placement: ["credentials", "refresh_token"],
        role: "refresh_token",
        scope: "client",
      },
    ],
  },
  displayName: "Google Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "google_ads",
  identity: {
    accountField: "customer_id",
    accountSchema: numericAccountIdSchema,
    project: googleAdsSourceIdentityProjection,
    requiresAccounts: true,
  },
  runner: {
    dockerfile: "Dockerfile",
    kind: "airbyte-container",
    requiresNamespaceId: true,
    sourceImage:
      "airbyte/source-google-ads:6.1.0@sha256:dea39deedba0a095f60159d808dfb47fa778e304846396d2ab2f04c951b480ed",
  },
  secrets: {
    sourceConfig: "GOOGLE_ADS_SOURCE_CONFIG_JSON",
    state: "GOOGLE_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: googleAdsApplyWindow,
    template: googleAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: googleAdsConfiguredCatalog,
    primaryStream: GOOGLE_ADS_PRIMARY_STREAM,
    profiles: [{ name: "default", streams: GOOGLE_ADS_STREAMS }],
  },
  timing: {
    backfill: { maxWindowsPerRun: 8, windowStepDays: 7 },
    finalDataLagDays: 2,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
