/** The Meta Ads Provider Manifest (ADR 0070 decision 4). */
import { historicalComparisonEntityMetrics } from "../../comparison-metrics.js";
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import { numericAccountIdSchema } from "../../provider-contract.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  META_ADS_PRIMARY_STREAM,
  metaAdsAdContextFieldRequirements,
  metaAdsAdFieldRequirements,
  metaAdsAdSetFieldRequirements,
  metaAdsCampaignFieldRequirements,
  metaAdsConfiguredCatalog,
  metaAdsCreativeFieldRequirements,
} from "./catalog.js";
import { normalizeMetaAdsCampaignDailyRecord } from "./normalizers.js";
import { metaAdsReportingSql } from "./report-sql.js";
import {
  metaAdsAccessTokenSourceConfig,
  metaAdsApplyWindow,
  metaAdsSourceIdentityProjection,
  metaAdsTenantSourceTemplate,
} from "./source-config.js";

const [creativeView] = metaAdsReportingSql.views;

const campaignReadSpec = {
  entity: "campaign",
  metrics: historicalComparisonEntityMetrics.campaign,
  notes:
    "Read campaign-level Insights by date_start over stable historical windows matching ads_sync_reporting.ads_campaign_daily.",
  reportingTimeZone: null,
  rowLimit: null,
  stableWindowGuidance:
    "Choose windows outside Meta attribution restatement periods; document any accepted attribution-window deltas.",
} as const satisfies HistoricalComparisonProviderReadSpec;

/** Meta's rate-limit error code; a run that sees it stops and cools down. */
const META_RATE_LIMIT_ERROR_CODE = 17;
const RATE_LIMIT_COOLDOWN_SECONDS = 60 * 60;

export const metaAdsManifest = {
  capabilities: {
    accessTokenSourceConfig: metaAdsAccessTokenSourceConfig,
    privateViews: [
      {
        fieldRequirements: metaAdsCreativeFieldRequirements,
        profile: "metadata",
        sql: creativeView,
        streams: {
          optional: ["images", "videos"],
          required: ["ads", "ad_creatives"],
        },
        view: "meta_ad_creative_context",
      },
    ],
    rateLimit: {
      cooldownSeconds: RATE_LIMIT_COOLDOWN_SECONDS,
      stopOnCode: META_RATE_LIMIT_ERROR_CODE,
    },
    reports: [
      {
        comparison: {
          read: campaignReadSpec,
          stability: {
            minStableDays: 28,
            name: "meta_ads_attribution_restatement",
          },
        },
        family: "campaign_daily",
        fieldRequirements: metaAdsCampaignFieldRequirements,
        normalize: normalizeMetaAdsCampaignDailyRecord,
        profile: "performance",
        sql: metaAdsReportingSql.campaignDaily,
        streams: { optional: [], required: [META_ADS_PRIMARY_STREAM] },
      },
      {
        family: "ad_group_daily",
        fieldRequirements: metaAdsAdSetFieldRequirements,
        profile: "performance",
        sql: metaAdsReportingSql.adGroupDaily,
        streams: { optional: [], required: ["customadset_daily_performance"] },
      },
      {
        family: "ad_daily",
        fieldRequirements: metaAdsAdFieldRequirements,
        profile: "performance",
        sql: metaAdsReportingSql.adDaily,
        streams: { optional: [], required: ["customad_daily_performance"] },
      },
      {
        family: "ad_context",
        fieldRequirements: metaAdsAdContextFieldRequirements,
        profile: "metadata",
        sql: metaAdsReportingSql.adContext,
        streams: metaAdsReportingSql.adContext.sources,
      },
    ],
    windowOverride: true,
  },
  credentials: {
    roles: [
      {
        placement: ["access_token"],
        role: "system_user_token",
        scope: "client",
      },
    ],
  },
  displayName: "Meta Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "meta_ads",
  identity: {
    accountField: "account_ids",
    accountSchema: numericAccountIdSchema,
    project: metaAdsSourceIdentityProjection,
    requiresAccounts: true,
  },
  runner: {
    dockerfile: "Dockerfile.meta",
    kind: "airbyte-container",
    requiresNamespaceId: true,
    sourceImage:
      "airbyte/source-facebook-marketing:5.2.11@sha256:4d6c916b29862ded4b5b94feea0b8ef75899f34c364e4884312e50414b6d447c",
  },
  secrets: {
    sourceConfig: "META_ADS_SOURCE_CONFIG_JSON",
    state: "META_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: metaAdsApplyWindow,
    template: metaAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: metaAdsConfiguredCatalog,
    primaryStream: META_ADS_PRIMARY_STREAM,
    profiles: [
      {
        name: "performance",
        streams: [
          META_ADS_PRIMARY_STREAM,
          "customadset_daily_performance",
          "customad_daily_performance",
        ],
      },
      {
        name: "metadata",
        streams: ["ads", "ad_creatives", "images", "videos"],
      },
    ],
  },
  timing: {
    backfill: { maxWindowsPerRun: 4, windowStepDays: 3 },
    finalDataLagDays: 3,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
