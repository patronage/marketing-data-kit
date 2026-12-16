/**
 * The synthetic Provider Manifest (#2512): a made-up source laid out exactly
 * as a port lays out `src/providers/<id>/` (ADR 0070 decision 8). The seam
 * exit proof copies this folder into a provider folder and holds every
 * derived list to it. It ships in no registry.
 */
import { numericAccountIdSchema } from "../../provider-contract.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  SYNTHETIC_ADS_PRIMARY_STREAM,
  syntheticAdsCampaignDailyFieldRequirements,
  syntheticAdsConfiguredCatalog,
} from "./catalog.js";
import { normalizeSyntheticAdsCampaignDailyRecord } from "./normalizers.js";
import { syntheticAdsReportingSql } from "./report-sql.js";
import {
  syntheticAdsApplyWindow,
  syntheticAdsSourceIdentityProjection,
  syntheticAdsTenantSourceTemplate,
} from "./source-config.js";

export const syntheticAdsManifest = {
  capabilities: {
    reports: [
      {
        family: "campaign_daily",
        fieldRequirements: syntheticAdsCampaignDailyFieldRequirements,
        normalize: normalizeSyntheticAdsCampaignDailyRecord,
        profile: "default",
        sql: syntheticAdsReportingSql.campaignDaily,
        streams: { optional: [], required: [SYNTHETIC_ADS_PRIMARY_STREAM] },
      },
    ],
  },
  credentials: {
    roles: [
      {
        placement: ["credentials", "api_token"],
        role: "api_token",
        scope: "client",
      },
    ],
  },
  displayName: "Synthetic Ads",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "synthetic_ads",
  identity: {
    accountField: "account_id",
    accountSchema: numericAccountIdSchema,
    project: syntheticAdsSourceIdentityProjection,
  },
  runner: {
    dockerfile: "Dockerfile.synthetic",
    kind: "airbyte-container",
    sourceImage: `example/source-synthetic-ads:0.0.1@sha256:${"0".repeat(64)}`,
  },
  secrets: {
    sourceConfig: "SYNTHETIC_ADS_SOURCE_CONFIG_JSON",
    state: "SYNTHETIC_ADS_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: syntheticAdsApplyWindow,
    template: syntheticAdsTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: syntheticAdsConfiguredCatalog,
    primaryStream: SYNTHETIC_ADS_PRIMARY_STREAM,
    profiles: [{ name: "default", streams: [SYNTHETIC_ADS_PRIMARY_STREAM] }],
  },
  timing: {
    backfill: { maxWindowsPerRun: 4, windowStepDays: 7 },
    finalDataLagDays: 1,
    scheduleEveryMinutes: 360,
  },
} as const satisfies ProviderManifest;
