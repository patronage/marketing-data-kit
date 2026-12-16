/**
 * A synthetic Provider Manifest for tests (ADR 0070 decision 6, rule 1). It
 * sits in no provider folder and is in no registry, so a test that hands it to
 * a derivation proves the derivation reads the list it is given.
 */
import { z } from "zod";

import type { ProviderManifest, SourceIdentity } from "../provider-contract.js";
import type {
  CampaignDailyBranch,
  ProviderReportingView,
} from "../sql/reporting-provider.js";

function syntheticIdentity(sourceConfig: unknown): SourceIdentity {
  if (typeof sourceConfig !== "object" || sourceConfig === null) {
    return {};
  }
  const { account } = sourceConfig as Record<string, unknown>;
  return { account: typeof account === "string" ? account : null };
}

const syntheticRequirements = [
  {
    fields: [{ allowedTypes: ["string"], field: "account" }],
    streamName: "daily",
  },
] as const;

export const syntheticManifest = {
  capabilities: {
    privateViews: [
      {
        fieldRequirements: syntheticRequirements,
        profile: "default",
        sql: {} as ProviderReportingView,
        streams: { optional: [], required: ["daily"] },
        view: "synthetic_daily",
      },
    ],
    reports: [
      {
        family: "campaign_daily",
        fieldRequirements: [],
        normalize: (record) => ({
          account_id: String(record.account ?? ""),
          account_name: null,
          campaign_id: String(record.campaign ?? ""),
          campaign_name: null,
          campaign_status: null,
          clicks: 0,
          conversions: null,
          conversions_value: null,
          currency_code: null,
          date_day: null,
          impressions: 0,
          platform: "synthetic_source",
          raw_record_id: null,
          source_generation_id: null,
          source_table: "airbyte_synthetic_source.daily",
          spend: 0,
        }),
        profile: "default",
        sql: {} as CampaignDailyBranch,
        streams: { optional: [], required: ["daily"] },
      },
    ],
  },
  credentials: {
    roles: [{ placement: ["token"], role: "access_token", scope: "client" }],
  },
  displayName: "Synthetic Source",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "synthetic_source",
  identity: {
    accountField: "account",
    accountSchema: z.string().min(1),
    project: syntheticIdentity,
  },
  runner: {
    dockerfile: "Dockerfile.synthetic",
    kind: "airbyte-container",
    sourceImage: `example/source-synthetic:0.0.1@sha256:${"0".repeat(64)}`,
  },
  secrets: {
    sourceConfig: "SYNTHETIC_SOURCE_CONFIG_JSON",
    state: "SYNTHETIC_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: (sourceConfig, _catalog, window) => ({
      ...sourceConfig,
      ...(window.startDate ? { start_date: window.startDate } : {}),
    }),
    template: (input) => ({
      account: input.identity.account,
      start_date: input.startDate,
    }),
  },
  streams: {
    configuredCatalog: {
      streams: [
        {
          cursor_field: [],
          destination_sync_mode: "append",
          primary_key: [],
          stream: {
            json_schema: { properties: { account: { type: ["string"] } } },
            name: "daily",
            supported_sync_modes: ["full_refresh"],
          },
          sync_mode: "full_refresh",
        },
      ],
    },
    primaryStream: "daily",
    profiles: [{ name: "default", streams: ["daily"] }],
  },
  timing: {
    backfill: { maxWindowsPerRun: 2, windowStepDays: 1 },
    finalDataLagDays: 1,
    scheduleEveryMinutes: 60,
  },
} as const satisfies ProviderManifest;
