/**
 * The providers this package renders the Reporting Contract for, and the
 * profile and view facts the `./sql` entry point states from them.
 *
 * The list comes from the generated registry, which is sorted by provider id.
 * The render order is a rule, not a list (ADR 0070, amended): providers that
 * feed `ads_campaign_daily` render first, so the campaign union reads them in
 * id order, and every other provider follows in id order.
 */
import type { AdsSyncProvider } from "../provider-contract.js";
import {
  providerManifests,
  providerReportingSql,
} from "../providers/registry.generated.js";
import { assembleReportingContract } from "./reporting-assembler.js";
import type { ReportingSqlProvider } from "./reporting-provider.js";

/** Campaign feeders first, then the rest; each group keeps the list order. */
export const reportingRenderOrder = <
  const Provider extends ReportingSqlProvider,
>(
  providers: readonly Provider[]
): readonly Provider[] => [
  ...providers.filter(({ campaignDaily }) => campaignDaily !== undefined),
  ...providers.filter(({ campaignDaily }) => campaignDaily === undefined),
];

export const reportingContract = assembleReportingContract(
  reportingRenderOrder(providerReportingSql)
);

/**
 * The Reporting Contract for the providers one deployment runs.
 *
 * A deployment's SQL reads only the sources it runs, so it does not change
 * when the package gains a source the deployment does not add. The caller's
 * order does not matter: the registry's SQL modules are kept in registry order
 * and rendered by `reportingRenderOrder`, so listing every registry provider
 * gives exactly `reportingContract`. A provider with no report SQL
 * contributes nothing. An id outside the registry, or one listed twice, is
 * refused.
 */
export const reportingContractFor = (providers: readonly AdsSyncProvider[]) => {
  const known = new Set<string>(providerManifests.map(({ id }) => id));
  const seen = new Set<string>();
  for (const provider of providers) {
    if (!known.has(provider)) {
      throw new Error(
        `The Reporting Contract has no provider ${String(provider)}.`
      );
    }
    if (seen.has(provider)) {
      throw new Error(
        `The Reporting Contract lists provider ${provider} twice.`
      );
    }
    seen.add(provider);
  }
  return assembleReportingContract(
    reportingRenderOrder(
      providerReportingSql.filter(({ provider }) => seen.has(provider))
    )
  );
};

/**
 * The Airbyte Direct Load schema token for each connection profile. The token
 * drops the redundant `_default` suffix so a derived schema name stays inside
 * the Postgres identifier limit.
 */
export const CONNECTION_SCHEMA_TOKENS =
  reportingContract.connectionSchemaTokens;

export type AdsSyncConnectionProfileKey = keyof typeof CONNECTION_SCHEMA_TOKENS;

export const ADS_SYNC_CONNECTION_PROFILE_KEYS = Object.keys(
  CONNECTION_SCHEMA_TOKENS
) as [AdsSyncConnectionProfileKey, ...AdsSyncConnectionProfileKey[]];

/**
 * The Supported Provider each connection profile syncs.
 *
 * A profile is one provider's one stream group, so the provider is a property
 * of the profile and never a second field a descriptor could disagree with.
 */
export const CONNECTION_PROFILE_PROVIDERS =
  reportingContract.connectionProfileProviders;

export const adsSyncConnectionProfileProvider = (
  profile: AdsSyncConnectionProfileKey
): (typeof CONNECTION_PROFILE_PROVIDERS)[AdsSyncConnectionProfileKey] =>
  CONNECTION_PROFILE_PROVIDERS[profile];

/** Reads a connection id back as a profile key, or `undefined`. */
export const adsSyncConnectionProfileKey = (
  value: string
): AdsSyncConnectionProfileKey | undefined =>
  Object.hasOwn(CONNECTION_SCHEMA_TOKENS, value)
    ? (value as AdsSyncConnectionProfileKey)
    : undefined;

/**
 * The Reporting Contract views, and the connection profiles each one reads.
 *
 * A view is materialized when the deployment or tenant syncs at least one of
 * its profiles. This is the whole of "profile-appropriate": a tenant that
 * syncs only Search Console gets `gsc_query_page_daily` and nothing that
 * would advertise an ad platform it does not sync.
 *
 * `ads_campaign_daily` reads two profiles because it is one grain served by
 * two platforms. The other four each belong to one.
 *
 * Each profile names the Direct Load relations that profile's branch of the
 * view reads. The rendered SQL probes exactly these with `to_regclass` before
 * it binds the branch, so a caller can decide from the catalog alone which
 * sources a correctly refreshed view would be reading right now. That is what
 * lets the migration lane tell a view that is merely unfilled from one whose
 * deployed definition has fallen behind the tenant's connections. Required
 * relations gate the branch; optional relations enrich it when present. A
 * missing optional relation never blocks the branch, but its later arrival
 * requires a refresh so its columns become available.
 */
export const REPORTING_CONTRACT_VIEWS = reportingContract.views;

export type ReportingContractViewName = keyof typeof REPORTING_CONTRACT_VIEWS;

/**
 * Each Reporting Contract view's grain: the columns that name one row. A view
 * returns at most one row per key however many committed generations hold
 * that row, which is what keeps a full refresh appended once per sync run
 * from multiplying anything a reader sums.
 */
export const REPORTING_CONTRACT_VIEW_KEYS: Readonly<
  Record<ReportingContractViewName, readonly string[]>
> = reportingContract.viewKeys;

/** The connection profiles one view can read. */
export const reportingViewProfiles = (
  view: ReportingContractViewName
): readonly AdsSyncConnectionProfileKey[] =>
  Object.keys(REPORTING_CONTRACT_VIEWS[view]) as AdsSyncConnectionProfileKey[];

export const REPORTING_CONTRACT_VIEW_NAMES = Object.keys(
  REPORTING_CONTRACT_VIEWS
) as [ReportingContractViewName, ...ReportingContractViewName[]];

/**
 * The views a set of enrolled connection profiles materializes.
 *
 * The migration lane's readback and the runtime's observation both ask this
 * question, so neither can demand a view the renderer would not create.
 */
export const reportingContractViewsForProfiles = (
  profiles: readonly AdsSyncConnectionProfileKey[]
): readonly ReportingContractViewName[] =>
  reportingContract.viewsForProfiles(profiles);
