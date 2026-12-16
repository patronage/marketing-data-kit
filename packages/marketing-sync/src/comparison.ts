/**
 * Historical Comparison Gate.
 *
 * The gate compares one provider's bounded API evidence with the Ads Sync
 * Reporting Contract over the same bounded window. Two entity grains exist and
 * neither is aggregated into the other:
 *
 * - `campaign`: paid rows keyed by account, campaign, and day.
 * - `query_page`: organic Search Console rows keyed by property, search type,
 *   Pacific reporting date, query, and page.
 *
 * Every comparison happens at the exact identity grain. Derived metrics (CTR
 * and average position) are never recomputed across a coarser grain, and a row
 * whose own CTR does not equal its own clicks divided by its own impressions is
 * rejected as averaged evidence rather than compared.
 */
import { historicalComparisonEntityMetrics } from "./comparison-metrics.js";
import type {
  HistoricalComparisonEntity,
  HistoricalComparisonMetric,
  HistoricalComparisonProviderReadSpec,
  HistoricalComparisonStabilityPolicy,
} from "./comparison-metrics.js";
import type { AdsSyncProvider, ProviderManifest } from "./provider-contract.js";
import { providerManifests } from "./providers.js";

export { historicalComparisonEntityMetrics } from "./comparison-metrics.js";
export type {
  HistoricalComparisonEntity,
  HistoricalComparisonMetric,
  HistoricalComparisonProviderReadSpec,
  HistoricalComparisonStabilityPolicy,
} from "./comparison-metrics.js";

export type HistoricalComparisonMetrics = Partial<
  Record<HistoricalComparisonMetric, null | number>
>;

export interface HistoricalComparisonWindow {
  endDate: string;
  stableAsOf?: string;
  startDate: string;
}

/**
 * The exact property and search type one `query_page` comparison covers. The
 * Search Analytics API answers one property and one search type per request, so
 * the warehouse read is bounded the same way or the two sides are not equivalent.
 */
export interface HistoricalComparisonQueryPageScope {
  property: string;
  searchType: string;
}

export interface HistoricalComparisonCampaignIdentity {
  accountId: null | string;
  campaignId: string;
  entity: "campaign";
}

export interface HistoricalComparisonQueryPageIdentity {
  entity: "query_page";
  page: string;
  property: string;
  query: string;
  searchType: string;
}

export type HistoricalComparisonIdentity =
  | HistoricalComparisonCampaignIdentity
  | HistoricalComparisonQueryPageIdentity;

export interface HistoricalComparisonCampaignRow {
  accountId?: null | string;
  campaignId: string;
  campaignName?: null | string;
  date: string;
  metrics: HistoricalComparisonMetrics;
}

export interface HistoricalComparisonQueryPageRow {
  /** The Pacific reporting date Google assigned the row, never converted. */
  date: string;
  metrics: HistoricalComparisonMetrics;
  page: string;
  property: string;
  query: string;
  searchType: string;
}

export type HistoricalComparisonRow =
  | HistoricalComparisonCampaignRow
  | HistoricalComparisonQueryPageRow;

export interface HistoricalComparisonTolerance {
  absolute: number;
  relative: number;
}

export type HistoricalComparisonTolerances = Record<
  HistoricalComparisonMetric,
  HistoricalComparisonTolerance
>;

export interface HistoricalComparisonKnownDelta {
  identity: HistoricalComparisonIdentity;
  metric: HistoricalComparisonMetric;
  reason: string;
  windowDate: string;
}

/**
 * A declared reason one side's evidence is not the complete bounded result: a
 * paginated response that reached its row limit, anonymized queries the
 * provider withheld, or an interval the source covers only in part. Any
 * declared limitation disqualifies the comparison.
 */
export interface HistoricalComparisonSourceLimitation {
  message: string;
  source: "api" | "warehouse";
}

export interface HistoricalComparisonInput {
  apiRows: readonly HistoricalComparisonRow[];
  generatedAt?: string;
  knownDeltas?: readonly HistoricalComparisonKnownDelta[];
  provider: AdsSyncProvider;
  queryPageScope?: HistoricalComparisonQueryPageScope;
  sourceLimitations?: readonly HistoricalComparisonSourceLimitation[];
  tolerances?: Partial<HistoricalComparisonTolerances>;
  warehouseRows: readonly HistoricalComparisonRow[];
  window: HistoricalComparisonWindow;
}

export interface HistoricalComparisonMetricResult {
  apiValue: number | null;
  delta: number | null;
  identity: HistoricalComparisonIdentity;
  metric: HistoricalComparisonMetric;
  passed: boolean;
  reason?: string;
  relativeDelta: number | null;
  warehouseValue: number | null;
  windowDate: string;
}

export interface HistoricalComparisonMissingRow {
  identity: HistoricalComparisonIdentity;
  source: "api" | "warehouse";
  windowDate: string;
}

export interface HistoricalComparisonDuplicateRow {
  identity: HistoricalComparisonIdentity;
  source: "api" | "warehouse";
  windowDate: string;
}

export interface HistoricalComparisonWindowIssue {
  message: string;
  policy: string;
}

export interface HistoricalComparisonDataIssue {
  message: string;
  source: "api" | "warehouse";
}

export interface SourceComparisonArtifact {
  criteria: {
    entity: HistoricalComparisonEntity;
    metrics: HistoricalComparisonMetric[];
    missingRowsFail: boolean;
    queryPageScope: HistoricalComparisonQueryPageScope | null;
    tolerances: HistoricalComparisonTolerances;
    windowStability: HistoricalComparisonStabilityPolicy;
  };
  dataIssues: HistoricalComparisonDataIssue[];
  duplicateRows: HistoricalComparisonDuplicateRow[];
  generatedAt: string;
  kind: "ads_sync.source_comparison";
  knownDeltas: HistoricalComparisonKnownDelta[];
  metricResults: HistoricalComparisonMetricResult[];
  missingRows: HistoricalComparisonMissingRow[];
  provider: AdsSyncProvider;
  readinessRecommendation: "ready" | "review";
  summary: {
    apiRows: number;
    dataIssues: number;
    duplicateRows: number;
    failedMetrics: number;
    knownDeltaMetrics: number;
    missingRows: number;
    passed: boolean;
    warehouseRows: number;
    windowIssues: number;
  };
  window: HistoricalComparisonWindow;
  windowIssues: HistoricalComparisonWindowIssue[];
}

export const defaultHistoricalComparisonTolerances: HistoricalComparisonTolerances =
  {
    clicks: { absolute: 0, relative: 0 },
    conversions: { absolute: 0.01, relative: 0.001 },
    conversionsValue: { absolute: 0.01, relative: 0.001 },
    ctr: { absolute: 0.00001, relative: 0.001 },
    impressions: { absolute: 0, relative: 0 },
    position: { absolute: 0.01, relative: 0.001 },
    spend: { absolute: 0.01, relative: 0.001 },
  };

/**
 * The Historical Comparison tables of a manifest list: each provider that
 * states a contribution on a report entry, with its stability policy and read
 * spec. A manifest may state none (`comparison` is optional), so it is absent
 * from both tables and the gate refuses it.
 */
export const historicalComparisonTablesOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
): {
  readSpecs: Readonly<
    Partial<Record<Id, HistoricalComparisonProviderReadSpec>>
  >;
  stabilityPolicies: Readonly<
    Partial<Record<Id, HistoricalComparisonStabilityPolicy>>
  >;
} => {
  const contributions = manifests.flatMap((manifest) => {
    const contribution = manifest.capabilities.reports?.find(
      (entry) => entry.comparison !== undefined
    )?.comparison;
    return contribution ? [[manifest.id, contribution] as const] : [];
  });
  return {
    readSpecs: Object.fromEntries(
      contributions.map(([id, { read }]) => [id, read])
    ) as Partial<Record<Id, HistoricalComparisonProviderReadSpec>>,
    stabilityPolicies: Object.fromEntries(
      contributions.map(([id, { stability }]) => [id, stability])
    ) as Partial<Record<Id, HistoricalComparisonStabilityPolicy>>,
  };
};

const registryComparisonTables = historicalComparisonTablesOf(
  providerManifests as readonly ProviderManifest<AdsSyncProvider>[]
);

/** Minimum stable days per provider that states a comparison. */
export const historicalComparisonStabilityPolicies =
  registryComparisonTables.stabilityPolicies;

/** The comparison read spec per provider that states a comparison. */
export const historicalProviderApiReadSpecs =
  registryComparisonTables.readSpecs;

const comparisonFor = (provider: AdsSyncProvider) => {
  const read = historicalProviderApiReadSpecs[provider];
  const stability = historicalComparisonStabilityPolicies[provider];
  if (!(read && stability)) {
    throw new Error(`${provider} states no Historical Comparison policy`);
  }
  return { read, stability };
};

export interface HistoricalComparisonProviderReadRequest {
  entity: HistoricalComparisonEntity;
  provider: AdsSyncProvider;
  queryPageScope: HistoricalComparisonQueryPageScope | null;
  spec: HistoricalComparisonProviderReadSpec;
  window: HistoricalComparisonWindow;
}

export interface HistoricalComparisonWarehouseReadRequest {
  entity: HistoricalComparisonEntity;
  parameters: unknown[];
  provider: AdsSyncProvider;
  queryPageScope: HistoricalComparisonQueryPageScope | null;
  sql: string;
  window: HistoricalComparisonWindow;
}

export interface HistoricalComparisonProviderEvidence {
  limitations?: readonly string[];
  rows: readonly HistoricalComparisonRow[];
}

export interface HistoricalComparisonWarehouseEvidence {
  limitations?: readonly string[];
  rows: readonly Record<string, unknown>[];
}

export interface HistoricalComparisonRunInput extends Omit<
  HistoricalComparisonInput,
  "apiRows" | "sourceLimitations" | "warehouseRows"
> {
  readProviderRows: (
    request: HistoricalComparisonProviderReadRequest
  ) => Promise<HistoricalComparisonProviderEvidence>;
  readWarehouseRows: (
    request: HistoricalComparisonWarehouseReadRequest
  ) => Promise<HistoricalComparisonWarehouseEvidence>;
}

export function warehouseCampaignDailyComparisonQuery(input: {
  provider: AdsSyncProvider;
  window: HistoricalComparisonWindow;
}) {
  return {
    parameters: [input.provider, input.window.startDate, input.window.endDate],
    sql: `
SELECT
  account_id,
  campaign_id,
  campaign_name,
  date_day,
  impressions,
  clicks,
  spend,
  conversions,
  conversions_value
FROM ads_sync_reporting.ads_campaign_daily
WHERE platform = $1
  AND date_day >= $2::date
  AND date_day < $3::date
ORDER BY date_day, account_id, campaign_id
`.trim(),
  };
}

/**
 * The warehouse half of one `query_page` comparison. The property and search
 * type bound the read exactly the way the Search Analytics request is bounded,
 * so the two sides describe the same rows or the gate reports the difference.
 */
export function warehouseGscQueryPageDailyComparisonQuery(input: {
  queryPageScope: HistoricalComparisonQueryPageScope;
  window: HistoricalComparisonWindow;
}) {
  return {
    parameters: [
      input.queryPageScope.property,
      input.queryPageScope.searchType,
      input.window.startDate,
      input.window.endDate,
    ],
    sql: `
SELECT
  property,
  search_type,
  date_day,
  query,
  page,
  impressions,
  clicks,
  ctr,
  position
FROM ads_sync_reporting.gsc_query_page_daily
WHERE property = $1
  AND search_type = $2
  AND date_day >= $3::date
  AND date_day < $4::date
ORDER BY date_day, query, page
`.trim(),
  };
}

export async function runHistoricalComparisonGate(
  input: HistoricalComparisonRunInput
) {
  const spec = comparisonFor(input.provider).read;
  const queryPageScope = input.queryPageScope ?? null;
  const warehouseQuery = warehouseComparisonQuery({
    entity: spec.entity,
    provider: input.provider,
    queryPageScope,
    window: input.window,
  });
  const [apiEvidence, warehouseEvidence] = await Promise.all([
    input.readProviderRows({
      entity: spec.entity,
      provider: input.provider,
      queryPageScope,
      spec,
      window: input.window,
    }),
    input.readWarehouseRows({
      ...warehouseQuery,
      entity: spec.entity,
      provider: input.provider,
      queryPageScope,
      window: input.window,
    }),
  ]);
  return buildHistoricalComparisonArtifact({
    ...input,
    apiRows: apiEvidence.rows,
    sourceLimitations: [
      ...declaredLimitations(apiEvidence.limitations, "api"),
      ...declaredLimitations(warehouseEvidence.limitations, "warehouse"),
    ],
    warehouseRows: warehouseEvidence.rows.map((row) =>
      normalizeWarehouseEvidenceRow(row, spec.entity)
    ),
  });
}

/**
 * The reporting views do not filter out rows that lost an identity dimension,
 * so one null `query`, `page`, or `search_type` must not destroy the whole
 * comparison. The row is carried through unidentifiable, and the gate reports
 * it as a warehouse data issue alongside the evidence that did survive.
 */
function normalizeWarehouseEvidenceRow(
  row: Record<string, unknown>,
  entity: HistoricalComparisonEntity
): HistoricalComparisonRow {
  try {
    return entity === "query_page"
      ? normalizeWarehouseGscQueryPageDailyRow(row)
      : normalizeWarehouseCampaignDailyRow(row);
  } catch {
    return entity === "query_page"
      ? {
          date: "",
          metrics: {},
          page: "",
          property: "",
          query: "",
          searchType: "",
        }
      : { campaignId: "", date: "", metrics: {} };
  }
}

export function buildHistoricalComparisonArtifact(
  input: HistoricalComparisonInput
): SourceComparisonArtifact {
  const tolerances = {
    ...defaultHistoricalComparisonTolerances,
    ...input.tolerances,
  };
  const { entity } = comparisonFor(input.provider).read;
  const metrics = historicalComparisonEntityMetrics[entity];
  const knownDeltas = [...(input.knownDeltas ?? [])];
  const queryPageScope = input.queryPageScope ?? null;
  const indexOptions = {
    entity,
    queryPageScope,
    tolerances,
    window: input.window,
  };
  const apiRows = indexComparisonRows({
    ...indexOptions,
    rows: input.apiRows,
    source: "api",
  });
  const warehouseRows = indexComparisonRows({
    ...indexOptions,
    rows: input.warehouseRows,
    source: "warehouse",
  });
  const keys = new Set([...apiRows.rows.keys(), ...warehouseRows.rows.keys()]);
  const metricResults: HistoricalComparisonMetricResult[] = [];
  const missingRows: HistoricalComparisonMissingRow[] = [];
  const duplicateRows = [...apiRows.duplicates, ...warehouseRows.duplicates];
  const dataIssues: HistoricalComparisonDataIssue[] = [
    ...emptySourceIssues(input),
    ...apiRows.dataIssues,
    ...warehouseRows.dataIssues,
    ...(input.sourceLimitations ?? []).map((limitation) => ({
      message: `Declared source limitation: ${limitation.message}`,
      source: limitation.source,
    })),
  ];
  const windowIssues = validateHistoricalComparisonWindow({
    provider: input.provider,
    window: input.window,
  });

  for (const key of [...keys].toSorted()) {
    const apiRow = apiRows.rows.get(key);
    const warehouseRow = warehouseRows.rows.get(key);
    const matched = apiRow ?? warehouseRow;
    if (!matched) {
      continue;
    }

    if (!(apiRow && warehouseRow)) {
      missingRows.push({
        identity: matched.identity,
        source: apiRow ? "warehouse" : "api",
        windowDate: matched.windowDate,
      });
      continue;
    }

    for (const metric of metrics) {
      const knownDelta = knownDeltas.find(
        (delta) =>
          delta.metric === metric &&
          delta.windowDate === matched.windowDate &&
          identityKey(delta.identity) === identityKey(matched.identity)
      );
      const result = compareMetric({
        apiValue: apiRow.row.metrics[metric] ?? null,
        knownDeltaReason: knownDelta?.reason,
        tolerance: tolerances[metric],
        warehouseValue: warehouseRow.row.metrics[metric] ?? null,
      });
      metricResults.push({
        ...result,
        identity: matched.identity,
        metric,
        windowDate: matched.windowDate,
      });
    }
  }

  const failedMetrics = metricResults.filter((result) => !result.passed).length;
  const passed =
    dataIssues.length === 0 &&
    missingRows.length === 0 &&
    duplicateRows.length === 0 &&
    failedMetrics === 0 &&
    windowIssues.length === 0;

  return {
    criteria: {
      entity,
      metrics: [...metrics],
      missingRowsFail: true,
      queryPageScope,
      tolerances,
      windowStability: comparisonFor(input.provider).stability,
    },
    dataIssues,
    duplicateRows,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    kind: "ads_sync.source_comparison",
    knownDeltas,
    metricResults,
    missingRows,
    provider: input.provider,
    readinessRecommendation: passed ? "ready" : "review",
    summary: {
      apiRows: input.apiRows.length,
      dataIssues: dataIssues.length,
      duplicateRows: duplicateRows.length,
      failedMetrics,
      knownDeltaMetrics: metricResults.filter(
        (result) => result.passed && result.reason
      ).length,
      missingRows: missingRows.length,
      passed,
      warehouseRows: input.warehouseRows.length,
      windowIssues: windowIssues.length,
    },
    window: input.window,
    windowIssues,
  };
}

export function validateHistoricalComparisonWindow(input: {
  provider: AdsSyncProvider;
  window: HistoricalComparisonWindow;
}): HistoricalComparisonWindowIssue[] {
  const policy = comparisonFor(input.provider).stability;
  const issues: HistoricalComparisonWindowIssue[] = [];
  const startDate = dateOnly(input.window.startDate);
  const endDate = dateOnly(input.window.endDate);
  const stableAsOf = input.window.stableAsOf
    ? dateOnly(input.window.stableAsOf)
    : null;

  if (!startDate || !endDate || startDate >= endDate) {
    issues.push({
      message: "Comparison window requires startDate before endDate.",
      policy: policy.name,
    });
  }

  if (!stableAsOf) {
    issues.push({
      message: "Comparison window requires stableAsOf.",
      policy: policy.name,
    });
    return issues;
  }

  const stableCutoff = new Date(stableAsOf);
  stableCutoff.setUTCDate(stableCutoff.getUTCDate() - policy.minStableDays);
  const latestIncludedDate = endDate ? new Date(endDate) : null;
  latestIncludedDate?.setUTCDate(latestIncludedDate.getUTCDate() - 1);
  if (latestIncludedDate && latestIncludedDate > stableCutoff) {
    issues.push({
      message: `Comparison window endDate must be at least ${policy.minStableDays} days before stableAsOf for ${input.provider}.`,
      policy: policy.name,
    });
  }

  return issues;
}

export function normalizeWarehouseCampaignDailyRow(
  row: Record<string, unknown>
): HistoricalComparisonCampaignRow {
  const campaignId = textValue(row.campaign_id);
  const date = warehouseDate(row.date_day);
  if (!(campaignId && date)) {
    throw new Error(
      "Warehouse comparison rows require campaign_id and an exact date_day"
    );
  }
  return {
    accountId: textValue(row.account_id),
    campaignId,
    campaignName: textValue(row.campaign_name),
    date,
    metrics: {
      clicks: numericMetric(row.clicks),
      conversions: numericMetric(row.conversions),
      conversionsValue: numericMetric(row.conversions_value),
      impressions: numericMetric(row.impressions),
      spend: numericMetric(row.spend),
    },
  };
}

/**
 * Normalizes one `ads_sync_reporting.gsc_query_page_daily` row. Every dimension
 * of the row's identity is required: a row that lost its property, search type,
 * Pacific reporting date, query, or page cannot be matched against a Search
 * Analytics row and is not partial evidence to be compared anyway.
 */
export function normalizeWarehouseGscQueryPageDailyRow(
  row: Record<string, unknown>
): HistoricalComparisonQueryPageRow {
  const property = textValue(row.property);
  const searchType = textValue(row.search_type);
  const query = textValue(row.query);
  const page = textValue(row.page);
  const date = warehouseDate(row.date_day);
  if (!(property && searchType && query && page && date)) {
    throw new Error(
      "Warehouse comparison rows require property, search_type, query, page, and an exact date_day"
    );
  }
  return {
    date,
    metrics: {
      clicks: numericMetric(row.clicks),
      ctr: numericMetric(row.ctr),
      impressions: numericMetric(row.impressions),
      position: numericMetric(row.position),
    },
    page,
    property,
    query,
    searchType,
  };
}

function warehouseComparisonQuery(input: {
  entity: HistoricalComparisonEntity;
  provider: AdsSyncProvider;
  queryPageScope: HistoricalComparisonQueryPageScope | null;
  window: HistoricalComparisonWindow;
}) {
  if (input.entity === "campaign") {
    return warehouseCampaignDailyComparisonQuery({
      provider: input.provider,
      window: input.window,
    });
  }
  if (!input.queryPageScope) {
    throw new Error(
      `A ${input.provider} comparison requires an exact property and search type scope`
    );
  }
  return warehouseGscQueryPageDailyComparisonQuery({
    queryPageScope: input.queryPageScope,
    window: input.window,
  });
}

function declaredLimitations(
  limitations: readonly string[] | undefined,
  source: "api" | "warehouse"
): HistoricalComparisonSourceLimitation[] {
  return (limitations ?? []).map((message) => ({ message, source }));
}

function emptySourceIssues(
  input: HistoricalComparisonInput
): HistoricalComparisonDataIssue[] {
  return [
    ...(input.apiRows.length === 0
      ? [
          {
            message: "Provider comparison rows are empty.",
            source: "api" as const,
          },
        ]
      : []),
    ...(input.warehouseRows.length === 0
      ? [
          {
            message: "Warehouse comparison rows are empty.",
            source: "warehouse" as const,
          },
        ]
      : []),
  ];
}

interface IndexedComparisonRow {
  identity: HistoricalComparisonIdentity;
  row: HistoricalComparisonRow;
  windowDate: string;
}

function indexComparisonRows(input: {
  entity: HistoricalComparisonEntity;
  queryPageScope: HistoricalComparisonQueryPageScope | null;
  rows: readonly HistoricalComparisonRow[];
  source: "api" | "warehouse";
  tolerances: HistoricalComparisonTolerances;
  window: HistoricalComparisonWindow;
}) {
  const dataIssues: HistoricalComparisonDataIssue[] = [];
  const duplicates: HistoricalComparisonDuplicateRow[] = [];
  const rows = new Map<string, IndexedComparisonRow>();
  const label = input.source === "api" ? "Provider" : "Warehouse";

  for (const [index, row] of input.rows.entries()) {
    const identity = comparisonIdentity(row, input.entity);
    const windowDate = exactReportingDate(row.date);
    const issue = comparisonRowIssue({ ...input, identity, row, windowDate });
    if (issue) {
      dataIssues.push({
        message: `${label} comparison row ${index} ${issue}.`,
        source: input.source,
      });
      continue;
    }
    if (!(identity && windowDate)) {
      continue;
    }

    const key = comparisonKey(identity, windowDate);
    if (rows.has(key)) {
      duplicates.push({ identity, source: input.source, windowDate });
      continue;
    }
    rows.set(key, { identity, row, windowDate });
  }

  return { dataIssues, duplicates, rows };
}

function comparisonRowIssue(input: {
  entity: HistoricalComparisonEntity;
  identity: HistoricalComparisonIdentity | null;
  queryPageScope: HistoricalComparisonQueryPageScope | null;
  row: HistoricalComparisonRow;
  tolerances: HistoricalComparisonTolerances;
  window: HistoricalComparisonWindow;
  windowDate: null | string;
}): null | string {
  const { identity, windowDate } = input;
  if (!(identity && windowDate)) {
    return `is missing required ${input.entity} dimensions`;
  }
  if (
    windowDate < input.window.startDate ||
    windowDate >= input.window.endDate
  ) {
    return "reports a date outside the bounded comparison window";
  }
  if (identity.entity !== "query_page") {
    return null;
  }
  if (!input.queryPageScope) {
    return "cannot be compared because the comparison declares no property and search type";
  }
  if (
    identity.property !== input.queryPageScope.property ||
    identity.searchType !== input.queryPageScope.searchType
  ) {
    return "is outside the compared property and search type";
  }
  if (averagesCtrAcrossGrains(input.row.metrics, input.tolerances.ctr)) {
    return "reports a CTR that is not its own clicks divided by its own impressions, so it averages incompatible grains";
  }
  return null;
}

/**
 * Search Console reports CTR per row as that row's clicks over that row's
 * impressions. Evidence that summed clicks and impressions while averaging CTR
 * across a coarser grain breaks that identity, so it is rejected rather than
 * compared against an exact query and page row.
 *
 * The same absolute-or-relative tolerance the metric comparison uses applies
 * here. A rounded CTR is not averaged evidence: a row reporting `0.8749` for
 * 7 clicks over 8 impressions is outside the absolute tolerance but well
 * inside the relative one, and accusing it of averaging would drop it from the
 * comparison and hide whether its clicks and impressions actually agree.
 */
function averagesCtrAcrossGrains(
  metrics: HistoricalComparisonMetrics,
  tolerance: HistoricalComparisonTolerance
) {
  const { clicks, ctr, impressions } = metrics;
  if (
    typeof clicks !== "number" ||
    typeof ctr !== "number" ||
    typeof impressions !== "number" ||
    impressions <= 0
  ) {
    return false;
  }
  const expected = clicks / impressions;
  const difference = Math.abs(ctr - expected);
  return (
    difference > tolerance.absolute &&
    difference / expected > tolerance.relative
  );
}

function comparisonIdentity(
  row: HistoricalComparisonRow,
  entity: HistoricalComparisonEntity
): HistoricalComparisonIdentity | null {
  if (entity === "campaign") {
    return "campaignId" in row && row.campaignId
      ? {
          accountId: row.accountId ?? null,
          campaignId: row.campaignId,
          entity: "campaign",
        }
      : null;
  }
  if (!("property" in row)) {
    return null;
  }
  const { page, property, query, searchType } = row;
  return property && searchType && query && page
    ? { entity: "query_page", page, property, query, searchType }
    : null;
}

function comparisonKey(
  identity: HistoricalComparisonIdentity,
  windowDate: string
) {
  return identity.entity === "campaign"
    ? JSON.stringify([
        windowDate,
        "campaign",
        identity.accountId ?? "",
        identity.campaignId,
      ])
    : JSON.stringify([
        windowDate,
        "query_page",
        identity.property,
        identity.searchType,
        identity.query,
        identity.page,
      ]);
}

function identityKey(identity: HistoricalComparisonIdentity) {
  return comparisonKey(identity, "");
}

function compareMetric(input: {
  apiValue: number | null;
  knownDeltaReason?: string;
  tolerance: HistoricalComparisonTolerance;
  warehouseValue: number | null;
}) {
  if (input.apiValue === null || input.warehouseValue === null) {
    return {
      apiValue: input.apiValue,
      delta: null,
      passed: false,
      reason: "Missing metric value cannot be waived by a known delta.",
      relativeDelta: null,
      warehouseValue: input.warehouseValue,
    };
  }

  const delta = input.warehouseValue - input.apiValue;
  const relativeDelta =
    input.apiValue === 0 ? Math.abs(delta) : Math.abs(delta / input.apiValue);
  const passedByTolerance =
    Math.abs(delta) <= input.tolerance.absolute ||
    relativeDelta <= input.tolerance.relative;

  return {
    apiValue: input.apiValue,
    delta,
    passed: passedByTolerance || Boolean(input.knownDeltaReason),
    reason: passedByTolerance ? undefined : input.knownDeltaReason,
    relativeDelta,
    warehouseValue: input.warehouseValue,
  };
}

function textValue(value: unknown) {
  return typeof value === "string" && value !== "" ? value : null;
}

function numericMetric(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Accepts only an exact reporting day. A `Date` must land on UTC midnight: a
 * value carrying a wall-clock offset would shift a Pacific Search Console
 * reporting date onto the neighbouring day.
 */
function warehouseDate(value: unknown) {
  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isNaN(time) || time % MILLISECONDS_PER_DAY !== 0) {
      return null;
    }
    const isoDate = value.toISOString();
    return /^\d{4}-\d{2}-\d{2}T/u.test(isoDate) ? isoDate.slice(0, 10) : null;
  }
  return typeof value === "string" ? exactReportingDate(value) : null;
}

function exactReportingDate(value: null | string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
    ? null
    : value;
}

function dateOnly(value: string) {
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}
