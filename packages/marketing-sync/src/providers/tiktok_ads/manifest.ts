/**
 * The TikTok Ads Provider Manifest (ADR 0070 decision 5's paper port, built).
 *
 * It lands on static admission. Nothing here has run against the TikTok
 * Business API: no credentials are held yet, and the hosted Loop stack does
 * not run this source. Until a live run, the destination's column shapes and
 * the timing values below are the paper port's assumptions.
 *
 * Known gaps, recorded and not fixed here:
 * - The `access_token` role is new. A hosted deployment needs `tiktok-ads` in
 *   `SECRET_HANDLE_SUBJECTS` before it can carry it; the reference deployment
 *   reads its source config secret and needs nothing more.
 * - TikTok reports days in each advertiser's own time zone, so the comparison
 *   read spec declares no single reporting time zone, as Meta's does.
 * - TikTok has no single conversion value across event types, so
 *   `conversions_value` is null.
 * - Advertiser ids run to 19 digits, past a safe JavaScript integer, and the
 *   image types them as integers. The warehouse keeps them exact (Postgres
 *   `bigint`, read back as text by the report SQL), but any path that parses
 *   a record in JavaScript, such as the replay fixtures, rounds them. The
 *   replay fixtures therefore use ids under 2^53.
 */
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  TIKTOK_ADS_PRIMARY_STREAM,
  tiktokAdsCampaignDailyFieldRequirements,
  tiktokAdsConfiguredCatalog,
} from "./catalog.js";
import { normalizeTiktokAdsCampaignDailyRecord } from "./normalizers.js";
import { tiktokAdsReportingSql } from "./report-sql.js";
import {
  tiktokAdsApplyWindow,
  tiktokAdsSourceIdentityProjection,
  tiktokAdsTenantSourceTemplate,
  tiktokAdvertiserIdSchema,
} from "./source-config.js";

const campaignReadSpec = {
  entity: "campaign",
  // No conversion value: the branch reports none.
  metrics: ["impressions", "clicks", "spend", "conversions"],
  notes:
    "Read /report/integrated/get/ with report_type BASIC, data_level AUCTION_CAMPAIGN, dimensions campaign_id and stat_time_day, over stable historical windows matching ads_sync_reporting.ads_campaign_daily. Spend is spend in the advertiser currency; conversions is conversion, the optimization event count. Days are in the advertiser time zone.",
  reportingTimeZone: null,
  rowLimit: null,
  stableWindowGuidance:
    "Choose windows older than the 7-day attribution window the source re-reads, so restated conversions have settled; document any accepted deltas.",
} as const satisfies HistoricalComparisonProviderReadSpec;

export const tiktokAdsManifest = {
  capabilities: {
    // No rate-limit stop: the source backs off on TikTok's rate-limit codes
    // (40016, 40100, 40133) and halves its window on a too-large report.
    reports: [
      {
        comparison: {
          read: campaignReadSpec,
          stability: {
            minStableDays: 7,
            name: "tiktok_ads_conversion_attribution",
          },
        },
        family: "campaign_daily",
        fieldRequirements: tiktokAdsCampaignDailyFieldRequirements,
        normalize: normalizeTiktokAdsCampaignDailyRecord,
        profile: "default",
        sql: tiktokAdsReportingSql.campaignDaily,
        streams: tiktokAdsReportingSql.campaignDaily.sources,
      },
    ],
  },
  credentials: {
    roles: [
      {
        placement: ["credentials", "app_id"],
        role: "oauth_client_id",
        scope: "global",
      },
      {
        placement: ["credentials", "secret"],
        role: "oauth_client_secret",
        scope: "global",
      },
      {
        placement: ["credentials", "access_token"],
        role: "access_token",
        scope: "client",
      },
    ],
  },
  displayName: "TikTok Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "tiktok_ads",
  identity: {
    accountField: "advertiser_id",
    accountSchema: tiktokAdvertiserIdSchema,
    project: tiktokAdsSourceIdentityProjection,
  },
  runner: {
    dockerfile: "Dockerfile.tiktok-ads",
    kind: "airbyte-container",
    sourceImage:
      "airbyte/source-tiktok-marketing:5.4.1@sha256:b62e44b712e54da14b3451c142605f8494046add49cd5e908c35deec01d4d23b",
  },
  secrets: {
    sourceConfig: "TIKTOK_ADS_SOURCE_CONFIG_JSON",
    state: "TIKTOK_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: tiktokAdsApplyWindow,
    template: tiktokAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: tiktokAdsConfiguredCatalog,
    primaryStream: TIKTOK_ADS_PRIMARY_STREAM,
    profiles: [
      {
        name: "default",
        streams: [TIKTOK_ADS_PRIMARY_STREAM, "campaigns", "advertisers"],
      },
    ],
  },
  timing: {
    backfill: { maxWindowsPerRun: 4, windowStepDays: 30 },
    // About 11 hours of reporting latency plus the 3-day minimum attribution
    // window TikTok recommends (ADR 0070 decision 5).
    finalDataLagDays: 3,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
