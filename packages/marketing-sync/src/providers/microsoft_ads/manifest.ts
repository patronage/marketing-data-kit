/**
 * The Microsoft Ads Provider Manifest (ADR 0070 decision 4, from #2491).
 *
 * It lands on static admission. Nothing here has run against Microsoft
 * Advertising: the sandbox account and the live run are #2499, and the
 * hosted Loop stack does not run this source. Until that run, the report
 * column spelling the destination keeps, the metrics that count as
 * conversions, and the timing values below are the spike's assumptions.
 *
 * Known gap: Microsoft issues a new refresh token on every use, and nothing
 * here saves it. Custody places the stored `refresh_token` unchanged on each
 * run (#2611). Microsoft does not revoke the old token on use, so runs keep
 * working, but the stored token is never replaced: treat it as lasting 90 days
 * from when it was minted, and replace it before then. ADR 0047's 2026-11-28
 * amendment owns how a rotating token is saved. The operator steps are in the
 * admit-a-provider how-to in the Ads Sync docs.
 */
import { historicalComparisonEntityMetrics } from "../../comparison-metrics.js";
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  MICROSOFT_ADS_PRIMARY_STREAM,
  microsoftAdsCampaignDailyFieldRequirements,
  microsoftAdsConfiguredCatalog,
} from "./catalog.js";
import { normalizeMicrosoftAdsCampaignDailyRecord } from "./normalizers.js";
import { microsoftAdsReportingSql } from "./report-sql.js";
import {
  microsoftAdsAccountNameSchema,
  microsoftAdsApplyWindow,
  microsoftAdsSourceIdentityProjection,
  microsoftAdsTenantSourceTemplate,
} from "./source-config.js";

const campaignReadSpec = {
  entity: "campaign",
  metrics: historicalComparisonEntityMetrics.campaign,
  notes:
    "Read the CampaignPerformanceReportRequest at Daily aggregation with campaign attribute columns only, matching ads_sync_reporting.ads_campaign_daily. The pinned source requests ReportTimeZone GreenwichMeanTimeDublinEdinburghLisbonLondon, so compare on London dates, not the account time zone the Microsoft Advertising UI shows. Conversions is Conversions and conversion value is Revenue.",
  reportingTimeZone: "Europe/London",
  rowLimit: null,
  stableWindowGuidance:
    "Choose windows old enough for Microsoft conversion restatement to settle; document any accepted conversion deltas.",
} as const satisfies HistoricalComparisonProviderReadSpec;

export const microsoftAdsManifest = {
  capabilities: {
    // No rate-limit stop: the source retries CallRateExceeded (117) itself.
    reports: [
      {
        comparison: {
          read: campaignReadSpec,
          stability: {
            minStableDays: 30,
            name: "microsoft_ads_conversion_restatement",
          },
        },
        family: "campaign_daily",
        fieldRequirements: microsoftAdsCampaignDailyFieldRequirements,
        normalize: normalizeMicrosoftAdsCampaignDailyRecord,
        profile: "default",
        sql: microsoftAdsReportingSql.campaignDaily,
        streams: microsoftAdsReportingSql.campaignDaily.sources,
      },
    ],
  },
  credentials: {
    // Top-level paths: this source reads its OAuth roles beside its other
    // settings, where Google Ads nests the same role names under
    // `credentials`.
    roles: [
      {
        placement: ["developer_token"],
        role: "developer_token",
        scope: "global",
      },
      {
        placement: ["client_id"],
        role: "oauth_client_id",
        scope: "global",
      },
      {
        placement: ["client_secret"],
        role: "oauth_client_secret",
        scope: "global",
      },
      {
        placement: ["refresh_token"],
        role: "refresh_token",
        scope: "client",
      },
    ],
  },
  displayName: "Microsoft Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "microsoft_ads",
  identity: {
    accountField: "account_names",
    accountSchema: microsoftAdsAccountNameSchema,
    project: microsoftAdsSourceIdentityProjection,
  },
  runner: {
    dockerfile: "Dockerfile.microsoft-ads",
    kind: "airbyte-container",
    sourceImage:
      "airbyte/source-bing-ads:3.0.26@sha256:4da3bb08a90fe9ce0b5630e3b120e26e75c51c1c0a45a3139800df3c0bb90031",
  },
  secrets: {
    sourceConfig: "MICROSOFT_ADS_SOURCE_CONFIG_JSON",
    state: "MICROSOFT_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: microsoftAdsApplyWindow,
    template: microsoftAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: microsoftAdsConfiguredCatalog,
    primaryStream: MICROSOFT_ADS_PRIMARY_STREAM,
    profiles: [{ name: "default", streams: [MICROSOFT_ADS_PRIMARY_STREAM] }],
  },
  timing: {
    backfill: { maxWindowsPerRun: 8, windowStepDays: 7 },
    finalDataLagDays: 3,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
