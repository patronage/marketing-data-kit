/**
 * The Provider Manifest type (ADR 0070 decision 2).
 *
 * Nothing ad-specific is required: a source with no campaigns fills in the
 * core and opts into no capability. These are type-level tests; the
 * `@ts-expect-error` lines fail typecheck if the contract stops refusing.
 */
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

import type {
  CampaignDailyContribution,
  ProviderManifest,
  ReportContribution,
} from "./provider-contract.js";
import type {
  CampaignDailyBranch,
  ProviderReportingView,
} from "./sql/reporting-provider.js";

const core = {
  credentials: {
    roles: [
      {
        placement: ["credentials", "access_token"],
        role: "access_token",
        scope: "client",
      },
    ],
  },
  displayName: "Synthetic Email",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "synthetic_email",
  identity: {
    accountField: "data_center",
    accountSchema: z.string().min(1),
    project: () => ({ data_center: "us1" }),
  },
  runner: {
    dockerfile: "Dockerfile.synthetic-email",
    kind: "airbyte-container",
    sourceImage: `airbyte/source-synthetic:1.0.0@sha256:${"0".repeat(64)}`,
  },
  secrets: {
    sourceConfig: "SYNTHETIC_EMAIL_SOURCE_CONFIG_JSON",
    state: "SYNTHETIC_EMAIL_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: (sourceConfig: Record<string, unknown>) => sourceConfig,
    template: () => ({}),
  },
  streams: {
    configuredCatalog: { streams: [] },
    primaryStream: "lists",
    profiles: [{ name: "default", streams: ["lists"] }],
  },
  timing: {
    backfill: { maxWindowsPerRun: 1, windowStepDays: 3650 },
    finalDataLagDays: 0,
    scheduleEveryMinutes: 1440,
  },
} as const;

const view = {} as ProviderReportingView;
const branch = {} as CampaignDailyBranch;

describe("the Provider Manifest type", () => {
  it("accepts a source with no campaign capability", () => {
    const manifest = {
      ...core,
      capabilities: {},
    } as const satisfies ProviderManifest;
    expectTypeOf(manifest).toExtend<ProviderManifest<"synthetic_email">>();
    expectTypeOf(manifest.id).toEqualTypeOf<"synthetic_email">();
  });

  it("accepts a source whose only report is not campaign-daily", () => {
    const manifest = {
      ...core,
      capabilities: {
        reports: [
          {
            family: "search_query_page_daily",
            fieldRequirements: [],
            profile: "default",
            sql: view,
            streams: { optional: [], required: ["lists"] },
          },
        ],
      },
    } as const satisfies ProviderManifest;
    expectTypeOf(manifest).toExtend<ProviderManifest>();
  });

  it("requires a normalizer only on a campaign-daily entry", () => {
    expectTypeOf<CampaignDailyContribution>().toHaveProperty("normalize");
    const withoutNormalizer = {
      family: "campaign_daily",
      fieldRequirements: [],
      profile: "default",
      sql: branch,
      streams: { optional: [], required: ["lists"] },
    } as const;
    // @ts-expect-error A campaign-daily entry carries its normalizer.
    const refused: ReportContribution = withoutNormalizer;
    expectTypeOf(refused).toExtend<ReportContribution>();
  });
});
