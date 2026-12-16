/**
 * Package-owned provider contract for Ads Sync sources.
 *
 * Each source is described by one Provider Manifest (ADR 0070): a required
 * core plus the optional capabilities it opts into. A single-provider fact is
 * a capability, never a field forced onto every source.
 */
import { z } from "zod";

import type {
  HistoricalComparisonProviderReadSpec,
  HistoricalComparisonStabilityPolicy,
} from "./comparison-metrics.js";
import type { providerManifests } from "./providers/registry.generated.js";
import type {
  CampaignDailyBranch,
  ProviderReportingView,
  ReportingUnionBranch,
  SharedReportingBranchKey,
} from "./sql/reporting-provider.js";

/** A Supported Provider id: one per folder in the generated registry. */
export type AdsSyncProvider = (typeof providerManifests)[number]["id"];

export interface ProviderBackfillPolicy {
  maxWindowsPerRun: number;
  windowStepDays: number;
}

export interface ProviderRateLimitPolicy {
  cooldownSeconds?: number;
  stopOnCode?: number;
}

export interface ReportingFieldRequirement {
  allowedTypes: readonly string[];
  alternatives?: ReportingFieldRequirement[];
  field: string;
  topLevel?: boolean;
}

export interface ReportingStreamRequirement {
  fields: readonly ReportingFieldRequirement[];
  streamName: string;
}

export interface CatalogDriftIssue {
  field?: string;
  message: string;
  streamName: string;
  type: "missing_stream" | "missing_required_field" | "type_change";
}

export interface CampaignDailyRecord {
  account_id: string | null;
  account_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  campaign_status: string | null;
  clicks: number | null;
  conversions: number | null;
  conversions_value: number | null;
  currency_code: string | null;
  date_day: string | null;
  impressions: number | null;
  platform: string;
  raw_record_id: string | null;
  source_generation_id: string | null;
  source_table: string;
  spend: number | null;
}

export type SourceIdentity = Record<string, string | string[] | null>;

/** One configured stream in an Airbyte configured catalog. */
export interface ConfiguredCatalogStream {
  cursor_field: readonly string[];
  destination_sync_mode: "append" | "append_dedup" | "overwrite";
  generation_id?: number;
  minimum_generation_id?: number;
  primary_key: readonly (readonly string[])[];
  stream: {
    is_file_based?: boolean;
    is_resumable?: boolean;
    json_schema: Record<string, unknown>;
    name: string;
    supported_sync_modes: readonly ("full_refresh" | "incremental")[];
  };
  sync_id?: number;
  sync_mode: "full_refresh" | "incremental";
}

/** A fully configured Airbyte catalog for one Supported Provider. */
export interface ConfiguredCatalog {
  streams: readonly ConfiguredCatalogStream[];
}

/**
 * Input for the access-token-only source-config builder. `accountIds` is the
 * provider account identity: ad account ids for Meta Ads and site URLs for
 * Google Search Console. Dates are ISO `YYYY-MM-DD`; `endDate` is exclusive.
 */
/**
 * What a tenant source template is built from.
 *
 * The identity is the non-secret account coordinate the control row carries
 * (`sync_connections.source_identity`). The dates bound the read. Nothing
 * here is credential material: a template is the half of a source config that
 * custody does not resolve (ADR 0054 decision 2).
 */
export interface TenantSourceTemplateInput {
  endDate?: string;
  identity: SourceIdentity;
  startDate: string;
}

export interface AccessTokenSourceConfigInput {
  accessToken: string;
  accountIds: readonly string[];
  endDate?: string;
  startDate: string;
}

/**
 * One Ads Sync source, described by one Provider Manifest (ADR 0070).
 *
 * The core is required of every source and names nothing ad-specific. A
 * source opts into each capability it has. A field's value may name a
 * provider; a field's name never does. Every provider list in the package is
 * derived from the registry of these manifests.
 */

/** The provider id. The registry derives the `AdsSyncProvider` union from it. */
type ProviderId = string;

export interface ProviderManifest<Id extends ProviderId = ProviderId> {
  readonly capabilities: ProviderCapabilities;
  readonly credentials: ProviderCredentials;
  readonly displayName: string;
  readonly fixtures: ProviderFixtureLocations;
  readonly id: Id;
  readonly identity: ProviderIdentity;
  readonly runner: AirbyteContainerRunner;
  readonly secrets: ProviderSecretNames;
  readonly sourceConfig: ProviderSourceConfig;
  readonly streams: ProviderStreams;
  readonly timing: ProviderTiming;
}

/** The only runner kind (epic decision 3). A second kind is a union member. */
interface AirbyteContainerRunner {
  /** A file name in `src/packages/marketing-sync/deploy/images/`. */
  readonly dockerfile: string;
  /** Variant name to Dockerfile, in the same build context. */
  readonly imageVariants?: Readonly<Record<string, string>>;
  readonly kind: "airbyte-container";
  /**
   * An instance descriptor must state this source's container namespace id.
   * Absent, the id is optional, so a source no deployment runs yet never
   * becomes a required key in every existing descriptor.
   */
  readonly requiresNamespaceId?: true;
  /** `name:tag@sha256:<digest>`. A tag without a digest is refused. */
  readonly sourceImage: string;
}

interface ProviderStreams {
  readonly configuredCatalog: ConfiguredCatalog;
  /** The stream admission and the local runner treat as the source's own. */
  readonly primaryStream: string;
  /** At least one. Each profile becomes one Sync Connection kind. */
  readonly profiles: readonly [ConnectionProfile, ...ConnectionProfile[]];
}

/**
 * A profile key is `<id>_<name>`. Its Direct Load schema token is the key
 * with a trailing `_default` dropped, as `CONNECTION_SCHEMA_TOKENS` does.
 */
interface ConnectionProfile {
  readonly name: string;
  /** Stream names from `configuredCatalog`. */
  readonly streams: readonly string[];
}

interface ProviderCredentials {
  /** In order. A plan states every role or it is not a plan (ADR 0054). */
  readonly roles: readonly [
    CredentialRoleDeclaration,
    ...CredentialRoleDeclaration[],
  ];
}

export interface CredentialRoleDeclaration {
  /** Custody exchanges the material and places the result instead. */
  readonly exchange?: AccessTokenExchange;
  /** Where the value lands in the source config. */
  readonly placement: readonly [string, ...string[]];
  readonly role: string;
  /** One role name has one scope in every manifest (derivation test). */
  readonly scope: "client" | "global";
}

export interface AccessTokenExchange {
  readonly kind: "google-service-account";
  readonly oauthScope: string;
}

interface ProviderIdentity {
  /** The identity key whose value, or first value, is the account id. */
  readonly accountField: string;
  /** Validates one account coordinate an operator supplies. */
  readonly accountSchema: z.ZodType<string>;
  /** Projects a source config onto the non-secret control-row identity. */
  readonly project: (sourceConfig: unknown) => SourceIdentity;
  /**
   * A one-off instance descriptor must state this source's `accounts` entry.
   * Absent, the entry is optional, so a source no deployment runs yet never
   * becomes a required key in an existing descriptor (ADR 0070, amended).
   */
  readonly requiresAccounts?: true;
}

interface ProviderSourceConfig {
  /** Applies one run window. Receives a clone and never reads a secret. */
  readonly applyWindow: (
    sourceConfig: Record<string, unknown>,
    catalog: unknown,
    window: SourceWindow
  ) => Record<string, unknown>;
  /** The non-secret half of a tenant's source config; the inverse of `project`. */
  readonly template: (
    input: TenantSourceTemplateInput
  ) => Record<string, unknown>;
}

export interface SourceWindow {
  /** Exclusive. */
  readonly endDate?: string;
  /** Read only by a manifest that declares `windowOverride`, at its own id. */
  readonly overrides?: Readonly<
    Record<
      ProviderId,
      { readonly endDate?: string; readonly startDate?: string }
    >
  >;
  readonly startDate?: string;
}

interface ProviderTiming {
  readonly backfill: ProviderBackfillPolicy;
  /** Days between now and the most recent final day (Final-Data Horizon). */
  readonly finalDataLagDays: number;
  readonly scheduleEveryMinutes: number;
}

interface ProviderSecretNames {
  readonly sourceConfig: string;
  readonly state: string;
}

/** Relative to the provider folder. */
interface ProviderFixtureLocations {
  /** `catalog.json` and `source-config.json` (format unchanged, #2503). */
  readonly admission: string;
  /** The capture kit's `directory` (#2503): files land in `<replay>/<id>/`. Ships in `files`. */
  readonly replay: string;
}

interface ProviderCapabilities {
  readonly accessTokenSourceConfig?: (
    input: AccessTokenSourceConfigInput
  ) => Record<string, unknown>;
  readonly privateViews?: readonly PrivateViewContribution[];
  readonly rateLimit?: ProviderRateLimitPolicy;
  readonly reports?: readonly ReportContribution[];
  readonly windowOverride?: true;
}

export type ReportFamily =
  | "campaign_daily"
  | "ad_group_daily"
  | "ad_daily"
  | "ad_context"
  | "search_query_page_daily";

/**
 * The Reporting Contract view each Report Family feeds. The core owns this
 * closed list; a new family needs a new view, so it is a core change.
 */
export const REPORT_FAMILY_VIEWS = {
  ad_context: "ads_ad_context",
  ad_daily: "ads_ad_daily",
  ad_group_daily: "ads_group_daily",
  campaign_daily: "ads_campaign_daily",
  search_query_page_daily: "gsc_query_page_daily",
} as const satisfies Record<ReportFamily, string>;

/**
 * The families several sources union into one shared view, and the
 * `ReportingSqlProvider` member that carries a source's branch of each.
 * Every other family's view belongs to the one source that feeds it.
 */
export const REPORT_FAMILY_BRANCHES = {
  ad_context: "adContext",
  ad_daily: "adDaily",
  ad_group_daily: "adGroupDaily",
  campaign_daily: "campaignDaily",
} as const satisfies Partial<Record<ReportFamily, SharedReportingBranchKey>>;

/** A family whose view several sources union into. */
type SharedReportFamily = keyof typeof REPORT_FAMILY_BRANCHES;

/**
 * A provider's report SQL contribution from its `report-sql.ts` (#2504 owns
 * the shape). A shared family's entry contributes its branch of that family's
 * union; every other entry and private view contributes the view it owns.
 */
type ReportSqlContribution = ReportingUnionBranch | ProviderReportingView;

interface ViewContributionBase {
  /** Catalog drift requirements for the streams this contribution reads. */
  readonly fieldRequirements: readonly ReportingStreamRequirement[];
  /** A profile `name` from `streams.profiles`. */
  readonly profile: string;
  /** The provider's report SQL contribution from `report-sql.ts`. */
  readonly sql: ReportSqlContribution;
  readonly streams: {
    readonly optional: readonly string[];
    readonly required: readonly string[];
  };
}

export interface CampaignDailyContribution extends ViewContributionBase {
  readonly comparison?: HistoricalComparisonContribution;
  readonly family: "campaign_daily";
  readonly normalize: (record: Record<string, unknown>) => CampaignDailyRecord;
  readonly sql: CampaignDailyBranch;
}

interface SharedFamilyContribution extends ViewContributionBase {
  readonly comparison?: HistoricalComparisonContribution;
  readonly family: Exclude<SharedReportFamily, "campaign_daily">;
  readonly sql: ReportingUnionBranch;
}

interface OwnedFamilyContribution extends ViewContributionBase {
  readonly comparison?: HistoricalComparisonContribution;
  readonly family: Exclude<ReportFamily, SharedReportFamily>;
  readonly sql: ProviderReportingView;
}

export type ReportContribution =
  | CampaignDailyContribution
  | SharedFamilyContribution
  | OwnedFamilyContribution;

interface PrivateViewContribution extends ViewContributionBase {
  readonly sql: ProviderReportingView;
  /** Unqualified view name under the reporting schema. Must not collide. */
  readonly view: string;
}

/** Today's `historicalComparisonStabilityPolicies` and read-spec entries. */
interface HistoricalComparisonContribution {
  readonly read: HistoricalComparisonProviderReadSpec;
  readonly stability: HistoricalComparisonStabilityPolicy;
}

/**
 * A numeric provider account id, as an operator writes it. Google Ads
 * customer ids and Meta ad account ids both take this shape.
 */
export const numericAccountIdSchema = z.string().regex(/^[1-9][0-9]+$/u);

export function fieldRequirement(
  field: string,
  allowedTypes: readonly string[],
  options: Pick<ReportingFieldRequirement, "alternatives"> = {}
): ReportingFieldRequirement {
  return { allowedTypes, field, ...options };
}

export function topLevelFieldRequirement(
  field: string,
  allowedTypes: readonly string[]
): ReportingFieldRequirement {
  return { ...fieldRequirement(field, allowedTypes), topLevel: true };
}

export function catalogDriftIssues(
  requirements: readonly ReportingStreamRequirement[],
  catalog: unknown,
  options: { selectedStreams?: readonly string[] } = {}
): CatalogDriftIssue[] {
  const selectedStreams = options.selectedStreams
    ? new Set(options.selectedStreams)
    : null;
  return requirements.flatMap<CatalogDriftIssue>((streamRequirement) => {
    if (selectedStreams && !selectedStreams.has(streamRequirement.streamName)) {
      return [];
    }
    const stream = findConfiguredCatalogStream(
      catalog,
      streamRequirement.streamName
    );
    if (!stream) {
      return [
        {
          message: `Configured catalog is missing stream ${streamRequirement.streamName}`,
          streamName: streamRequirement.streamName,
          type: "missing_stream" as const,
        },
      ];
    }

    const properties = catalogStreamProperties(stream);
    if (Object.keys(properties).length === 0) {
      return [];
    }
    const topLevelProperties = catalogTopLevelProperties(stream);

    return streamRequirement.fields.flatMap<CatalogDriftIssue>(
      (requirement) => {
        const issue = catalogFieldIssue(
          requirement,
          properties,
          topLevelProperties,
          streamRequirement.streamName
        );
        if (!issue) {
          return [];
        }

        if (
          requirement.alternatives?.some(
            (alternative) =>
              !catalogFieldIssue(
                alternative,
                properties,
                topLevelProperties,
                streamRequirement.streamName
              )
          )
        ) {
          return [];
        }

        return [issue];
      }
    );
  });
}

function catalogFieldIssue(
  requirement: ReportingFieldRequirement,
  properties: Record<string, unknown>,
  topLevelProperties: Record<string, unknown>,
  streamName: string
): CatalogDriftIssue | null {
  const property = requirement.topLevel
    ? topLevelProperties[requirement.field]
    : properties[requirement.field];

  if (!isRecord(property)) {
    return {
      field: requirement.field,
      message: `Reporting field ${requirement.field} is missing from ${streamName}`,
      streamName,
      type: "missing_required_field",
    };
  }

  if (!catalogTypeAllows(property.type, requirement.allowedTypes)) {
    return {
      field: requirement.field,
      message: `Reporting field ${requirement.field} no longer allows ${requirement.allowedTypes.join(" or ")}`,
      streamName,
      type: "type_change",
    };
  }

  return null;
}

export function findConfiguredCatalogStream(
  catalog: unknown,
  streamName: string
) {
  if (!isRecord(catalog) || !Array.isArray(catalog.streams)) {
    return null;
  }

  for (const configuredStream of catalog.streams) {
    if (!isRecord(configuredStream)) {
      continue;
    }
    const { stream } = configuredStream;
    if (isRecord(stream) && stream.name === streamName) {
      return stream;
    }
  }

  return null;
}

function catalogStreamProperties(stream: Record<string, unknown>) {
  const properties = catalogTopLevelProperties(stream);
  if (Object.keys(properties).length === 0) {
    return {};
  }

  return flattenCatalogProperties(properties);
}

export function catalogTopLevelFieldNames(stream: Record<string, unknown>) {
  return Object.keys(catalogTopLevelProperties(stream)).filter(
    (field) => !field.startsWith("_airbyte")
  );
}

function catalogTopLevelProperties(stream: Record<string, unknown>) {
  const jsonSchema = stream.json_schema;
  if (!isRecord(jsonSchema) || !isRecord(jsonSchema.properties)) {
    return {};
  }

  return jsonSchema.properties;
}

function flattenCatalogProperties(
  properties: Record<string, unknown>,
  prefix = ""
) {
  const flattened: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(properties)) {
    if (!isRecord(property)) {
      continue;
    }

    const path = prefix ? `${prefix}_${name}` : name;
    if ("type" in property) {
      flattened[name] ??= property;
      flattened[path] ??= property;
      flattened[normalizeCatalogFieldName(path)] ??= property;
    }

    if (isRecord(property.properties)) {
      Object.assign(
        flattened,
        flattenCatalogProperties(property.properties, path)
      );
    }
  }

  return flattened;
}

function normalizeCatalogFieldName(field: string) {
  return field
    .replaceAll(
      /(?<lowercase>[a-z0-9])(?<uppercase>[A-Z])/gu,
      "$<lowercase>_$<uppercase>"
    )
    .replaceAll(/[^a-zA-Z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .toLowerCase();
}

function catalogTypeAllows(value: unknown, allowedTypes: readonly string[]) {
  const types = new Set(
    Array.isArray(value) ? value.map(String) : [String(value)]
  );
  return allowedTypes.some(
    (allowedType) =>
      types.has(allowedType) ||
      (allowedType === "number" && types.has("integer"))
  );
}

// Small value coercion helpers shared by core and provider modules.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function stringValue(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  return String(value);
}

export function numberValue(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function integerValue(value: unknown) {
  const parsed = numberValue(value);
  return parsed !== null && Number.isInteger(parsed) ? parsed : null;
}

const MICROS_PER_UNIT = 1_000_000;

export function microsToUnits(value: unknown) {
  const parsed = numberValue(value);
  return parsed === null ? null : parsed / MICROS_PER_UNIT;
}

export function actionSum(value: unknown, actionTypes: string[]) {
  if (!Array.isArray(value)) {
    return 0;
  }

  const actionTypeSet = new Set(actionTypes);
  let sum = 0;
  for (const action of value) {
    if (!isRecord(action)) {
      continue;
    }
    if (!actionTypeSet.has(String(action.action_type))) {
      continue;
    }
    const numeric = numberValue(action.value);
    if (numeric !== null) {
      sum += numeric;
    }
  }

  return sum;
}
