/**
 * The LinkedIn Ads Provider Manifest (ADR 0070 decision 4, from #2494).
 *
 * It lands on static admission. The live run is #2498. The hosted Loop stack
 * runs this source for the house tenant. Two known gaps stay open: the
 * pinned image sends `LinkedIn-Version: 202601`, and it has no `end_date`, so
 * a bounded backfill needs a derived image.
 */
import { historicalComparisonEntityMetrics } from "../../comparison-metrics.js";
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  LINKEDIN_ADS_CREATIVE_ANALYTICS_STREAM,
  LINKEDIN_ADS_PRIMARY_STREAM,
  linkedinAdsAccountFieldRequirements,
  linkedinAdsAdContextFieldRequirements,
  linkedinAdsAdDailyFieldRequirements,
  linkedinAdsCampaignDailyFieldRequirements,
  linkedinAdsCampaignFieldRequirements,
  linkedinAdsConfiguredCatalog,
} from "./catalog.js";
import { normalizeLinkedinAdsCampaignDailyRecord } from "./normalizers.js";
import {
  linkedinAccountsView,
  linkedinAdsReportingSql,
  linkedinCampaignsView,
} from "./report-sql.js";
import {
  linkedinAccountIdSchema,
  linkedinAdsAccessTokenSourceConfig,
  linkedinAdsApplyWindow,
  linkedinAdsSourceIdentityProjection,
  linkedinAdsTenantSourceTemplate,
} from "./source-config.js";

const campaignReadSpec = {
  entity: "campaign",
  metrics: historicalComparisonEntityMetrics.campaign,
  notes:
    "Read adAnalytics with pivot CAMPAIGN and DAILY granularity over stable historical windows matching ads_sync_reporting.ads_campaign_daily. Spend is costInLocalCurrency; conversions are externalWebsiteConversions plus oneClickLeads.",
  reportingTimeZone: "UTC",
  rowLimit: null,
  stableWindowGuidance:
    "Choose windows at least 30 days old so LinkedIn's default 30-day click attribution window has closed; document any accepted conversion restatement deltas.",
} as const satisfies HistoricalComparisonProviderReadSpec;

/** LinkedIn's throttling status; a run that sees it stops and cools down. */
const LINKEDIN_RATE_LIMIT_STATUS = 429;
const RATE_LIMIT_COOLDOWN_SECONDS = 60 * 60;

export const linkedinAdsManifest = {
  capabilities: {
    accessTokenSourceConfig: linkedinAdsAccessTokenSourceConfig,
    // The campaign and account lists, one row per id. Their Direct Load
    // tables hold one copy per sync run (#2898), so readers use these.
    privateViews: [
      {
        fieldRequirements: [linkedinAdsCampaignFieldRequirements],
        profile: "default",
        sql: linkedinCampaignsView,
        streams: linkedinCampaignsView.sources,
        view: linkedinCampaignsView.name,
      },
      {
        fieldRequirements: [linkedinAdsAccountFieldRequirements],
        profile: "default",
        sql: linkedinAccountsView,
        streams: linkedinAccountsView.sources,
        view: linkedinAccountsView.name,
      },
    ],
    rateLimit: {
      cooldownSeconds: RATE_LIMIT_COOLDOWN_SECONDS,
      stopOnCode: LINKEDIN_RATE_LIMIT_STATUS,
    },
    reports: [
      {
        comparison: {
          read: campaignReadSpec,
          stability: {
            minStableDays: 30,
            name: "linkedin_ads_conversion_attribution",
          },
        },
        family: "campaign_daily",
        fieldRequirements: linkedinAdsCampaignDailyFieldRequirements,
        normalize: normalizeLinkedinAdsCampaignDailyRecord,
        profile: "default",
        sql: linkedinAdsReportingSql.campaignDaily,
        streams: linkedinAdsReportingSql.campaignDaily.sources,
      },
      {
        family: "ad_daily",
        fieldRequirements: linkedinAdsAdDailyFieldRequirements,
        profile: "default",
        sql: linkedinAdsReportingSql.adDaily,
        streams: linkedinAdsReportingSql.adDaily.sources,
      },
      {
        family: "ad_context",
        fieldRequirements: linkedinAdsAdContextFieldRequirements,
        profile: "default",
        sql: linkedinAdsReportingSql.adContext,
        streams: linkedinAdsReportingSql.adContext.sources,
      },
    ],
  },
  credentials: {
    roles: [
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
  displayName: "LinkedIn Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "linkedin_ads",
  identity: {
    accountField: "account_ids",
    accountSchema: linkedinAccountIdSchema,
    project: linkedinAdsSourceIdentityProjection,
  },
  runner: {
    dockerfile: "Dockerfile.linkedin",
    kind: "airbyte-container",
    sourceImage:
      "airbyte/source-linkedin-ads:6.2.13@sha256:88ad3f97231f3e009e298f74e71e9ec913100a8b868f35a2e868ad431347564f",
  },
  secrets: {
    sourceConfig: "LINKEDIN_ADS_SOURCE_CONFIG_JSON",
    state: "LINKEDIN_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: linkedinAdsApplyWindow,
    template: linkedinAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: linkedinAdsConfiguredCatalog,
    primaryStream: LINKEDIN_ADS_PRIMARY_STREAM,
    profiles: [
      {
        name: "default",
        streams: [
          LINKEDIN_ADS_PRIMARY_STREAM,
          "campaigns",
          "accounts",
          LINKEDIN_ADS_CREATIVE_ANALYTICS_STREAM,
          "creatives",
        ],
      },
    ],
  },
  timing: {
    backfill: { maxWindowsPerRun: 4, windowStepDays: 30 },
    finalDataLagDays: 2,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
