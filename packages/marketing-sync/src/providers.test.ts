import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { googleAdsSourceIdentity } from "./google-ads.js";
import { googleSearchConsoleSourceIdentity } from "./google-search-console.js";
import {
  providerModule,
  providerModules,
  supportedProviders,
} from "./index.js";
import { metaAdsSourceIdentity } from "./meta-ads.js";
import { catalogDriftIssues } from "./provider-contract.js";
import type { ProviderManifest } from "./provider-contract.js";
import {
  defaultAirbyteSchema,
  manifestReportingStreamRequirements,
  manifestReportingViews,
  manifestSourceAccountId,
  providerManifests,
  recordByProvider,
} from "./providers.js";
import { syntheticManifest } from "./test-fixtures/synthetic-manifest.js";

const campaignNormalizer = (manifest: ProviderManifest) =>
  manifest.capabilities.reports?.find(
    (entry) => entry.family === "campaign_daily"
  );

describe("provider manifest conformance", () => {
  const manifestCases: [string, ProviderManifest][] = [
    ...providerManifests.map((manifest): [string, ProviderManifest] => [
      manifest.id,
      manifest,
    ]),
    ["synthetic_source", syntheticManifest],
  ];

  it.each(manifestCases)("%s fills in the manifest core", (id, manifest) => {
    expect(manifest.id).toBe(id);
    expect(manifest.displayName.length).toBeGreaterThan(0);
    expect(manifest.timing.scheduleEveryMinutes).toBeGreaterThan(0);
    expect(manifest.runner.sourceImage).toMatch(/@sha256:[a-f0-9]{64}$/u);
    expect(manifest.secrets.sourceConfig.length).toBeGreaterThan(0);
    expect(manifest.secrets.state.length).toBeGreaterThan(0);
    expect(
      manifest.streams.configuredCatalog.streams.map(
        ({ stream }) => stream.name
      )
    ).toContain(manifest.streams.primaryStream);
    expect(manifest.timing.backfill.maxWindowsPerRun).toBeGreaterThan(0);
    expect(manifest.timing.backfill.windowStepDays).toBeGreaterThan(0);
    expect(
      manifestReportingStreamRequirements(manifest).length
    ).toBeGreaterThan(0);
    expect(manifestReportingViews(manifest).length).toBeGreaterThan(0);
    expect(manifest.identity.project(null)).toStrictEqual({});
    expect(manifestSourceAccountId(manifest, null)).toBeNull();
  });

  it.each(manifestCases.filter(([, manifest]) => campaignNormalizer(manifest)))(
    "%s normalizes campaign rows as its own platform",
    (id, manifest) => {
      const entry = campaignNormalizer(manifest);
      const normalized =
        entry?.family === "campaign_daily" ? entry.normalize({}) : undefined;
      expect(normalized?.platform).toBe(id);
      expect(normalized?.source_table).toContain(defaultAirbyteSchema(id));
    }
  );

  it("derives every list from a manifest list it is handed", () => {
    expect(manifestReportingViews(syntheticManifest)).toStrictEqual([
      "ads_sync_reporting.ads_campaign_daily",
      "ads_sync_reporting.synthetic_daily",
    ]);
    expect(
      recordByProvider([syntheticManifest], (manifest) => manifest.secrets)
    ).toStrictEqual({
      synthetic_source: {
        sourceConfig: "SYNTHETIC_SOURCE_CONFIG_JSON",
        state: "SYNTHETIC_SOURCE_STATE_JSON",
      },
    });
  });

  it.each([
    {
      build: () =>
        googleAdsSourceIdentity({
          customerId: "1111111111",
          managerCustomerId: "9999999999",
        }),
      expected: {
        customer_id: "1111111111",
        login_customer_id: "9999999999",
      },
      provider: "google_ads",
    },
    {
      build: () =>
        googleSearchConsoleSourceIdentity({
          siteUrls: ["sc-domain:example.test"],
        }),
      expected: { site_urls: ["sc-domain:example.test"] },
      provider: "google_search_console",
    },
    {
      build: () => metaAdsSourceIdentity({ accountIds: ["2222222222"] }),
      expected: { account_ids: ["2222222222"] },
      provider: "meta_ads",
    },
  ])(
    "$provider owns its exact manifest-to-source-identity mapping",
    ({ build, expected }) => {
      expect(build()).toStrictEqual(expected);
    }
  );

  it("registers exactly the supported providers", () => {
    // Exactly the registry's manifests: the three live sources and any other.
    expect(Object.keys(providerModules).toSorted()).toStrictEqual(
      providerManifests.map(({ id }) => id).toSorted()
    );
    expect(supportedProviders).toStrictEqual(
      providerManifests.map(({ id }) => id)
    );
    for (const provider of [
      "google_ads",
      "google_search_console",
      "meta_ads",
    ] as const) {
      expect(providerModules[provider].id).toBe(provider);
    }
    for (const provider of supportedProviders) {
      expect(providerModule(provider)).toBe(providerModules[provider]);
      expect(providerModules[provider].id).toBe(provider);
    }
  });

  it("evaluates the synthetic manifest's reporting requirements", () => {
    const catalog = {
      streams: [
        {
          stream: {
            json_schema: {
              properties: { account: { type: ["string"] } },
            },
            name: "daily",
          },
        },
      ],
    };
    expect(
      catalogDriftIssues(
        manifestReportingStreamRequirements(syntheticManifest),
        catalog
      )
    ).toStrictEqual([]);
    expect(
      catalogDriftIssues(
        manifestReportingStreamRequirements(syntheticManifest),
        {
          streams: [],
        }
      )
    ).toHaveLength(1);
  });
});

describe("core.ts extraction", () => {
  const coreSource = readFileSync(new URL("core.ts", import.meta.url), "utf-8");

  it("contains no provider-specific identifiers or branches", () => {
    expect(coreSource).not.toMatch(/google/iu);
    expect(coreSource).not.toMatch(/\bmeta\b/iu);
    expect(coreSource).not.toMatch(/facebook/iu);
    expect(coreSource).not.toMatch(/provider ===/u);
    expect(coreSource).not.toMatch(/CREATE (?:TABLE|SCHEMA|OR REPLACE)/u);
  });

  it("keeps provider dispatch behind the registry modules", () => {
    expect(coreSource).toContain('from "./providers.js"');
    expect(coreSource).not.toContain("reportingStreamRequirements = {");
  });
});
