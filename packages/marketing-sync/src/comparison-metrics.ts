/**
 * The comparison vocabulary a Provider Manifest states (ADR 0070).
 *
 * A manifest names its Historical Comparison policy and read spec with these
 * types and values. They live apart from the comparison gate so that a
 * manifest can import them while the gate derives its tables from the
 * manifest registry.
 */
export type HistoricalComparisonMetric =
  | "clicks"
  | "conversions"
  | "conversionsValue"
  | "ctr"
  | "impressions"
  | "position"
  | "spend";

export type HistoricalComparisonEntity = "campaign" | "query_page";

export interface HistoricalComparisonStabilityPolicy {
  minStableDays: number;
  name: string;
}

/**
 * The metrics compared at each entity grain, in report order. Organic rows
 * carry no spend or conversion metrics; paid campaign rows carry no CTR or
 * average position, which only exist at the query and page grain.
 */
export const historicalComparisonEntityMetrics = {
  campaign: [
    "impressions",
    "clicks",
    "spend",
    "conversions",
    "conversionsValue",
  ],
  query_page: ["impressions", "clicks", "ctr", "position"],
} as const satisfies Record<
  HistoricalComparisonEntity,
  readonly HistoricalComparisonMetric[]
>;

export interface HistoricalComparisonProviderReadSpec {
  entity: HistoricalComparisonEntity;
  metrics: readonly HistoricalComparisonMetric[];
  notes: string;
  /** The time zone the provider assigns reporting dates in, when it declares one. */
  reportingTimeZone: null | string;
  /** The row limit one bounded request returns, when the provider declares one. */
  rowLimit: null | number;
  stableWindowGuidance: string;
}
