/**
 * The `./providers` entry point: the Provider Manifest registry and the
 * provider-neutral dispatch helpers callers use with a provider id.
 *
 * Every provider list here is derived from `providerManifests`, the generated
 * registry of provider folders (ADR 0070 decision 6). No list names a provider.
 * Each derivation is a function of a manifest list, so a test can hand it a
 * list that holds a synthetic manifest.
 */
import { z } from "zod";

import {
  catalogDriftIssues,
  isRecord,
  REPORT_FAMILY_VIEWS,
} from "./provider-contract.js";
import type {
  AccessTokenSourceConfigInput,
  AdsSyncProvider,
  CampaignDailyRecord,
  CatalogDriftIssue,
  ConfiguredCatalog,
  ProviderBackfillPolicy,
  ProviderManifest,
  ReportingStreamRequirement,
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "./provider-contract.js";
import { providerManifests } from "./providers/registry.generated.js";

export type {
  AccessTokenSourceConfigInput,
  ConfiguredCatalog,
  ConfiguredCatalogStream,
  ProviderManifest,
  SourceWindow,
  TenantSourceTemplateInput,
} from "./provider-contract.js";
export { campaignDailyPerformanceGaql } from "./providers/google_ads/source-config.js";
export {
  providerCloudflareNames,
  type ProviderCloudflareNames,
} from "./provider-names.js";
export {
  type ProviderSet,
  type ProviderSetEntry,
  type ResolvedProviderSetEntry,
  resolveProviderSet,
  resolveProviderSetOf,
} from "./provider-set.js";
export { providerManifests } from "./providers/registry.generated.js";

type RegisteredManifest = (typeof providerManifests)[number];

/** The registry's manifest for one provider id, with its literal type. */
export type ManifestOf<Provider extends AdsSyncProvider> = Extract<
  RegisteredManifest,
  { readonly id: Provider }
>;

const manifestsById: ReadonlyMap<string, ProviderManifest> = new Map(
  providerManifests.map((manifest) => [manifest.id, manifest])
);

/** The manifest of one Supported Provider. */
export function providerManifest(provider: AdsSyncProvider): ProviderManifest {
  const manifest = manifestsById.get(provider);
  if (!manifest) {
    throw new Error(`${provider} has no Provider Manifest`);
  }
  return manifest;
}

/** The ids of a manifest list, in its order. */
export const providerIdsOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
): Id[] => manifests.map(({ id }) => id);

/** Every Supported Provider id, sorted, as the registry lists them. */
export const supportedProviders: AdsSyncProvider[] =
  providerIdsOf(providerManifests);

/** Whether a value is the id of one manifest in a list. */
export function isProviderOf<Id extends string>(
  manifests: readonly ProviderManifest<Id>[],
  value: unknown
): value is Id {
  return typeof value === "string" && manifests.some(({ id }) => id === value);
}

export function isAdsSyncProvider(value: unknown): value is AdsSyncProvider {
  return isProviderOf(providerManifests, value);
}

/**
 * Resolves `"all"`, one id, or an id array against a manifest list; throws
 * for anything else.
 */
export function requestedProvidersOf<Id extends string>(
  manifests: readonly ProviderManifest<Id>[],
  value?: unknown
): Id[] {
  const ids = providerIdsOf(manifests);
  if (value === undefined || value === null || value === "all") {
    return ids;
  }

  if (isProviderOf(manifests, value)) {
    return [value];
  }

  if (Array.isArray(value)) {
    const providers = value.filter((entry): entry is Id =>
      isProviderOf(manifests, entry)
    );
    if (providers.length === value.length && providers.length > 0) {
      return [...new Set(providers)];
    }
  }

  throw new Error(
    `providers must be "all", one supported provider, or a provider array: ${ids.join(", ")}`
  );
}

export function requestedProviders(value?: unknown): AdsSyncProvider[] {
  return requestedProvidersOf(providerManifests, value);
}

/** A zod enum of the ids of a manifest list. */
export const providerIdSchemaOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
) => z.enum(providerIdsOf(manifests) as [Id, ...Id[]]);

/** The Direct Load schema a provider's connections default to: `airbyte_<id>`. */
export const defaultAirbyteSchema = (provider: string) => `airbyte_${provider}`;

/**
 * The account a source config names: the value of the manifest's identity
 * field, or its first element.
 */
export function manifestSourceAccountId(
  manifest: ProviderManifest,
  sourceConfig: unknown
): string | null {
  const value =
    manifest.identity.project(sourceConfig)[manifest.identity.accountField];
  const account = Array.isArray(value) ? value[0] : value;
  return account === null || account === undefined || account === ""
    ? null
    : String(account);
}

/**
 * The schema-qualified Reporting Contract views a manifest feeds, in
 * declaration order: report families, then private views.
 */
export const manifestReportingViews = (
  manifest: ProviderManifest
): readonly string[] => [
  ...(manifest.capabilities.reports ?? []).map(
    ({ family }) => `ads_sync_reporting.${REPORT_FAMILY_VIEWS[family]}`
  ),
  ...(manifest.capabilities.privateViews ?? []).map(
    ({ view }) => `ads_sync_reporting.${view}`
  ),
];

/**
 * The catalog drift requirements of every view a manifest feeds, in
 * declaration order: report families, then private views.
 */
export const manifestReportingStreamRequirements = (
  manifest: ProviderManifest
): readonly ReportingStreamRequirement[] => [
  ...(manifest.capabilities.reports ?? []).flatMap(
    ({ fieldRequirements }) => fieldRequirements
  ),
  ...(manifest.capabilities.privateViews ?? []).flatMap(
    ({ fieldRequirements }) => fieldRequirements
  ),
];

/**
 * The per-provider view callers outside the package read (ADR 0070 decision
 * 8). It carries only the fields a current caller reads, and each field leaves
 * when its last caller moves to the manifest.
 */
export interface ProviderModuleView {
  backfillPolicy: ProviderBackfillPolicy;
  defaultAirbyteSchema: string;
  displayName: string;
  id: string;
  reportingStreamRequirements: readonly ReportingStreamRequirement[];
  reportingViews: readonly string[];
  sourceConfigSecret: string;
  sourceIdentity: (sourceConfig: unknown) => SourceIdentity;
  sourceImage: string;
  stateSecret: string;
  streamName: string;
}

const providerModuleView = (
  manifest: ProviderManifest
): ProviderModuleView => ({
  backfillPolicy: manifest.timing.backfill,
  defaultAirbyteSchema: defaultAirbyteSchema(manifest.id),
  displayName: manifest.displayName,
  id: manifest.id,
  reportingStreamRequirements: manifestReportingStreamRequirements(manifest),
  reportingViews: manifestReportingViews(manifest),
  sourceConfigSecret: manifest.secrets.sourceConfig,
  sourceIdentity: manifest.identity.project,
  sourceImage: manifest.runner.sourceImage,
  stateSecret: manifest.secrets.state,
  streamName: manifest.streams.primaryStream,
});

/** Builds a record keyed by every id in a manifest list. */
export const recordByProvider = <Provider extends string, Value>(
  manifests: readonly ProviderManifest<Provider>[],
  value: (manifest: ProviderManifest<Provider>) => Value
): Record<Provider, Value> =>
  Object.fromEntries(
    manifests.map((manifest) => [manifest.id, value(manifest)])
  ) as Record<Provider, Value>;

export const providerModules: Readonly<
  Record<AdsSyncProvider, ProviderModuleView>
> = recordByProvider(providerManifests, providerModuleView);

export function providerModule(provider: AdsSyncProvider): ProviderModuleView {
  return providerModules[provider];
}

export interface ProviderDefinition {
  defaultAirbyteSchema: string;
  displayName: string;
  sourceConfigSecret: string;
  stateSecret: string;
  streamName: string;
}

export const providerDefinitions: Readonly<
  Record<AdsSyncProvider, ProviderDefinition>
> = recordByProvider(providerManifests, (manifest): ProviderDefinition => ({
  defaultAirbyteSchema: defaultAirbyteSchema(manifest.id),
  displayName: manifest.displayName,
  sourceConfigSecret: manifest.secrets.sourceConfig,
  stateSecret: manifest.secrets.state,
  streamName: manifest.streams.primaryStream,
}));

/**
 * The window one manifest reads. The shared start and end apply to every
 * source; only a manifest that declares `windowOverride` sees an override,
 * and only its own.
 */
const windowFor = (manifest: ProviderManifest, window: SourceWindow) => {
  const override = window.overrides?.[manifest.id];
  return {
    ...(window.endDate === undefined ? {} : { endDate: window.endDate }),
    ...(window.startDate === undefined ? {} : { startDate: window.startDate }),
    ...(manifest.capabilities.windowOverride && override
      ? { overrides: { [manifest.id]: override } }
      : {}),
  };
};

/** Applies one run window to a clone of a provider's source config. */
export function sourceConfigForReporting(
  provider: AdsSyncProvider,
  sourceConfig: unknown,
  catalog: unknown,
  window: SourceWindow = {}
) {
  if (!isRecord(sourceConfig)) {
    return sourceConfig;
  }

  const cloned = structuredClone(sourceConfig);
  if (!isRecord(cloned)) {
    return sourceConfig;
  }

  const manifest = providerManifest(provider);
  return manifest.sourceConfig.applyWindow(
    cloned,
    catalog,
    windowFor(manifest, window)
  );
}

/** Returns the fully configured catalog the provider ships. */
export function configuredCatalogForProvider(
  provider: AdsSyncProvider
): ConfiguredCatalog {
  return providerManifest(provider).streams.configuredCatalog;
}

/** Providers whose manifest declares the access-token source config. */
export type AccessTokenSourceConfigProvider = {
  [Provider in AdsSyncProvider]: ManifestOf<Provider>["capabilities"] extends {
    readonly accessTokenSourceConfig: (
      input: AccessTokenSourceConfigInput
    ) => Record<string, unknown>;
  }
    ? Provider
    : never;
}[AdsSyncProvider];

/** The ids of a manifest list that declare the access-token source config. */
export const accessTokenSourceConfigProvidersOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
): Id[] =>
  manifests.flatMap(({ capabilities, id }) =>
    typeof capabilities.accessTokenSourceConfig === "function" ? [id] : []
  );

const accessTokenProviderIds: ReadonlySet<string> = new Set(
  accessTokenSourceConfigProvidersOf(providerManifests)
);

export const accessTokenSourceConfigProviders = supportedProviders.filter(
  (provider): provider is AccessTokenSourceConfigProvider =>
    accessTokenProviderIds.has(provider)
);

/**
 * Builds the access-token-only source configuration for one provider.
 * Throws for a provider whose pinned source image requires OAuth refresh-token
 * credentials, so the caller never ships a config the image rejects.
 */
export function accessTokenSourceConfigForProvider(
  provider: AccessTokenSourceConfigProvider,
  input: AccessTokenSourceConfigInput
): Record<string, unknown> {
  const build = providerManifest(provider).capabilities.accessTokenSourceConfig;
  if (!build) {
    throw new Error(
      `${provider} has no access-token-only source config; supported providers: ${accessTokenSourceConfigProviders.join(", ")}`
    );
  }
  return build(input);
}

/**
 * Builds the non-secret source configuration for one tenant's connection.
 *
 * Every manifest states a template, so this needs no capability check.
 */
export function tenantSourceTemplateForProvider(
  provider: AdsSyncProvider,
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  return providerManifest(provider).sourceConfig.template(input);
}

/** Providers whose manifest feeds the `campaign_daily` Report Family. */
export type CampaignDailyProvider = {
  [Provider in AdsSyncProvider]: ManifestOf<Provider>["capabilities"] extends {
    readonly reports: readonly (infer Entry)[];
  }
    ? Extract<Entry, { readonly family: "campaign_daily" }> extends never
      ? never
      : Provider
    : never;
}[AdsSyncProvider];

const campaignDailyEntry = (manifest: ProviderManifest) =>
  manifest.capabilities.reports?.find(
    (entry) => entry.family === "campaign_daily"
  );

/** The ids of a manifest list that feed the `campaign_daily` family. */
export const campaignDailyProvidersOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
): Id[] =>
  manifests.flatMap((manifest) =>
    campaignDailyEntry(manifest) === undefined ? [] : [manifest.id]
  );

const campaignDailyProviderIds: ReadonlySet<string> = new Set(
  campaignDailyProvidersOf(providerManifests)
);

export const campaignDailyProviders = supportedProviders.filter(
  (provider): provider is CampaignDailyProvider =>
    campaignDailyProviderIds.has(provider)
);

/**
 * Normalizes one raw campaign-by-day row. Throws for a provider that feeds no
 * `campaign_daily` family: a source with no campaigns has no campaign record.
 */
export function normalizeCampaignDailyRecord(
  provider: CampaignDailyProvider,
  record: Record<string, unknown>
): CampaignDailyRecord {
  const entry = campaignDailyEntry(providerManifest(provider));
  if (entry?.family !== "campaign_daily") {
    throw new Error(
      `${provider} feeds no campaign_daily report; campaign-daily providers: ${campaignDailyProviders.join(", ")}`
    );
  }
  return entry.normalize(record);
}

export function validateCatalogForReporting(
  provider: AdsSyncProvider,
  catalog: unknown,
  options: { selectedStreams?: readonly string[] } = {}
): CatalogDriftIssue[] {
  return catalogDriftIssues(
    manifestReportingStreamRequirements(providerManifest(provider)),
    catalog,
    options
  );
}
