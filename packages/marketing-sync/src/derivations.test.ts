/**
 * Every package registry is a function of a manifest list (ADR 0070 decision
 * 6, rule 1). Each derivation here takes the list as an argument, and the
 * registry-bound exports are its defaults over the generated registry. A
 * synthetic manifest that is in no provider folder flows through each one.
 */
import { describe, expect, it } from "vitest";

import {
  historicalComparisonStabilityPolicies,
  historicalComparisonTablesOf,
  historicalProviderApiReadSpecs,
  validateHistoricalComparisonWindow,
} from "./comparison.js";
import { credentialRoleScopes } from "./credentials.js";
import { connectionProfileProvidersOf } from "./instance.js";
import type { AdsSyncProvider, ProviderManifest } from "./provider-contract.js";
import {
  accessTokenSourceConfigProviders,
  accessTokenSourceConfigProvidersOf,
  campaignDailyProviders,
  campaignDailyProvidersOf,
  isAdsSyncProvider,
  isProviderOf,
  providerIdSchemaOf,
  providerIdsOf,
  providerManifests,
  recordByProvider,
  requestedProviders,
  requestedProvidersOf,
  supportedProviders,
} from "./providers.js";
import {
  ADS_SYNC_MANAGED_SECRET_NAMES,
  managedSecretNamesOf,
} from "./run-custody.js";
import { syntheticManifest } from "./test-fixtures/synthetic-manifest.js";

/** A second synthetic source: no campaigns, an access-token builder. */
const syntheticTokenManifest = {
  ...syntheticManifest,
  capabilities: { accessTokenSourceConfig: () => ({ token: true }) },
  id: "synthetic_token",
  secrets: {
    sourceConfig: "SYNTHETIC_TOKEN_SOURCE_CONFIG_JSON",
    state: "SYNTHETIC_TOKEN_SOURCE_STATE_JSON",
  },
  streams: {
    ...syntheticManifest.streams,
    profiles: [
      { name: "performance", streams: ["daily"] },
      { name: "metadata", streams: ["daily"] },
    ],
  },
} as const satisfies ProviderManifest;

const synthetic: readonly ProviderManifest<
  "synthetic_source" | "synthetic_token"
>[] = [syntheticManifest, syntheticTokenManifest];
const withRegistry: readonly ProviderManifest[] = [
  ...providerManifests,
  ...synthetic,
];

describe("derivations over a manifest list", () => {
  it("lists ids and guards membership", () => {
    expect(providerIdsOf(synthetic)).toStrictEqual([
      "synthetic_source",
      "synthetic_token",
    ]);
    expect(isProviderOf(synthetic, "synthetic_token")).toBeTruthy();
    expect(isProviderOf(synthetic, "google_ads")).toBeFalsy();
    expect(isProviderOf(withRegistry, "google_ads")).toBeTruthy();
  });

  it("resolves a provider request against the list", () => {
    expect(requestedProvidersOf(synthetic, "all")).toStrictEqual([
      "synthetic_source",
      "synthetic_token",
    ]);
    expect(
      requestedProvidersOf(synthetic, ["synthetic_token", "synthetic_token"])
    ).toStrictEqual(["synthetic_token"]);
    expect(() => requestedProvidersOf(synthetic, "google_ads")).toThrow(
      'providers must be "all", one supported provider, or a provider array: synthetic_source, synthetic_token'
    );
  });

  it("builds a provider id enum for the list", () => {
    const schema = providerIdSchemaOf(synthetic);
    expect(schema.options).toStrictEqual([
      "synthetic_source",
      "synthetic_token",
    ]);
    expect(schema.safeParse("google_ads").success).toBeFalsy();
  });

  it("filters the list by capability", () => {
    expect(accessTokenSourceConfigProvidersOf(synthetic)).toStrictEqual([
      "synthetic_token",
    ]);
    expect(campaignDailyProvidersOf(synthetic)).toStrictEqual([
      "synthetic_source",
    ]);
  });

  it("names the managed secrets of the list", () => {
    expect([...managedSecretNamesOf(synthetic)]).toStrictEqual([
      "ADS_SYNC_RUNNER_TOKEN",
      "POSTGRES_DESTINATION_CONFIG_JSON",
      "SYNTHETIC_SOURCE_CONFIG_JSON",
      "SYNTHETIC_SOURCE_STATE_JSON",
      "SYNTHETIC_TOKEN_SOURCE_CONFIG_JSON",
      "SYNTHETIC_TOKEN_SOURCE_STATE_JSON",
    ]);
  });

  it("maps each profile of the list to its provider", () => {
    expect(connectionProfileProvidersOf(synthetic)).toStrictEqual({
      synthetic_source_default: "synthetic_source",
      synthetic_token_metadata: "synthetic_token",
      synthetic_token_performance: "synthetic_token",
    });
  });

  it("keeps comparison tables for the manifests that state one", () => {
    const comparison = {
      read: {
        entity: "campaign",
        metrics: ["clicks"],
        notes: "synthetic",
        reportingTimeZone: null,
        rowLimit: null,
        stableWindowGuidance: "synthetic",
      },
      stability: { minStableDays: 5, name: "synthetic_settle" },
    } as const;
    const [campaign] = syntheticManifest.capabilities.reports;
    const compared = {
      ...syntheticManifest,
      capabilities: { reports: [{ ...campaign, comparison }] },
    } as const satisfies ProviderManifest;
    const tables = historicalComparisonTablesOf([
      compared,
      syntheticTokenManifest,
    ]);
    expect(tables.stabilityPolicies).toStrictEqual({
      synthetic_source: comparison.stability,
    });
    expect(tables.readSpecs).toStrictEqual({
      synthetic_source: comparison.read,
    });
  });

  it("refuses a comparison for a provider whose manifest states none", () => {
    expect(() =>
      validateHistoricalComparisonWindow({
        provider: "synthetic_token" as AdsSyncProvider,
        window: { endDate: "2026-01-02", startDate: "2026-01-01" },
      })
    ).toThrow("synthetic_token states no Historical Comparison policy");
  });

  it("keys a record and scopes roles by the list", () => {
    expect(
      Object.keys(recordByProvider(synthetic, ({ displayName }) => displayName))
    ).toStrictEqual(["synthetic_source", "synthetic_token"]);
    expect(credentialRoleScopes(synthetic).get("access_token")).toBe("client");
  });
});

describe("the registry-bound defaults", () => {
  it("are each derivation applied to the generated registry", () => {
    expect(supportedProviders).toStrictEqual(providerIdsOf(providerManifests));
    expect(requestedProviders()).toStrictEqual(
      requestedProvidersOf(providerManifests)
    );
    expect(isAdsSyncProvider("synthetic_source")).toBeFalsy();
    expect(accessTokenSourceConfigProviders).toStrictEqual(
      accessTokenSourceConfigProvidersOf(providerManifests)
    );
    expect(campaignDailyProviders).toStrictEqual(
      campaignDailyProvidersOf(providerManifests)
    );
    const tables = historicalComparisonTablesOf(providerManifests);
    expect(historicalComparisonStabilityPolicies).toStrictEqual(
      tables.stabilityPolicies
    );
    expect(historicalProviderApiReadSpecs).toStrictEqual(tables.readSpecs);
    expect(ADS_SYNC_MANAGED_SECRET_NAMES).toStrictEqual(
      managedSecretNamesOf(providerManifests)
    );
  });
});
