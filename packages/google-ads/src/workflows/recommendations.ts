import { microsToCurrency } from "../core/index.js";
import type { GoogleAdsRow } from "../core/index.js";
import type {
  GoogleAdsClient,
  GoogleAdsRecommendationClient,
} from "../rest/index.js";
import {
  assertCustomerResourceMatches,
  assertNonEmptyArray,
  assertNonEmptyString,
  assertNumericId,
  assertResourceName,
  normalizeAndAssertCustomerId,
} from "./shared.js";

const SEARCH_RECOMMENDATION_MESSAGE_FIELDS = [
  ["callAssetRecommendation", "call_asset_recommendation"],
  ["calloutAssetRecommendation", "callout_asset_recommendation"],
  ["campaignBudgetRecommendation", "campaign_budget_recommendation"],
  [
    "displayExpansionOptInRecommendation",
    "display_expansion_opt_in_recommendation",
  ],
  [
    "dynamicImageExtensionOptInRecommendation",
    "dynamic_image_extension_opt_in_recommendation",
  ],
  ["enhancedCpcOptInRecommendation", "enhanced_cpc_opt_in_recommendation"],
  [
    "forecastingCampaignBudgetRecommendation",
    "forecasting_campaign_budget_recommendation",
  ],
  [
    "forecastingSetTargetCpaRecommendation",
    "forecasting_set_target_cpa_recommendation",
  ],
  [
    "forecastingSetTargetRoasRecommendation",
    "forecasting_set_target_roas_recommendation",
  ],
  ["keywordMatchTypeRecommendation", "keyword_match_type_recommendation"],
  ["keywordRecommendation", "keyword_recommendation"],
  ["leadFormAssetRecommendation", "lead_form_asset_recommendation"],
  ["lowerTargetRoasRecommendation", "lower_target_roas_recommendation"],
  [
    "marginalRoiCampaignBudgetRecommendation",
    "marginal_roi_campaign_budget_recommendation",
  ],
  [
    "maximizeClicksOptInRecommendation",
    "maximize_clicks_opt_in_recommendation",
  ],
  [
    "maximizeConversionValueOptInRecommendation",
    "maximize_conversion_value_opt_in_recommendation",
  ],
  [
    "maximizeConversionsOptInRecommendation",
    "maximize_conversions_opt_in_recommendation",
  ],
  ["moveUnusedBudgetRecommendation", "move_unused_budget_recommendation"],
  ["optimizeAdRotationRecommendation", "optimize_ad_rotation_recommendation"],
  ["raiseTargetCpaRecommendation", "raise_target_cpa_recommendation"],
  [
    "raiseTargetCpaBidTooLowRecommendation",
    "raise_target_cpa_bid_too_low_recommendation",
  ],
  [
    "responsiveSearchAdAssetRecommendation",
    "responsive_search_ad_asset_recommendation",
  ],
  [
    "responsiveSearchAdImproveAdStrengthRecommendation",
    "responsive_search_ad_improve_ad_strength_recommendation",
  ],
  ["responsiveSearchAdRecommendation", "responsive_search_ad_recommendation"],
  [
    "searchPartnersOptInRecommendation",
    "search_partners_opt_in_recommendation",
  ],
  ["setTargetCpaRecommendation", "set_target_cpa_recommendation"],
  ["setTargetRoasRecommendation", "set_target_roas_recommendation"],
  ["sitelinkAssetRecommendation", "sitelink_asset_recommendation"],
  ["targetCpaOptInRecommendation", "target_cpa_opt_in_recommendation"],
  ["targetRoasOptInRecommendation", "target_roas_opt_in_recommendation"],
  [
    "useBroadMatchKeywordRecommendation",
    "use_broad_match_keyword_recommendation",
  ],
] as const;

export type RecommendationActionMode = "execute" | "preview" | "validate";

export interface RecommendationSummary {
  baseMetrics: RecommendationImpactMetrics;
  campaignId: string | null;
  campaignResourceName: string | null;
  dismissed: boolean | null;
  potentialMetrics: RecommendationImpactMetrics;
  resourceName: string;
  typeSpecificPayload: RecommendationTypeSpecificPayload | null;
  type: string;
}

export type SearchRecommendationMessageField =
  (typeof SEARCH_RECOMMENDATION_MESSAGE_FIELDS)[number][0];

export interface RecommendationTypeSpecificPayload {
  field: SearchRecommendationMessageField;
  message: Record<string, unknown>;
}

export interface RecommendationImpactMetrics {
  clicks: number;
  conversions: number;
  cost: number;
  impressions: number;
}

export interface GetRecommendationsInput {
  campaignId?: string;
  customerId: string;
  /** Ask Google for at most this many recommendations, in type order. */
  rowLimit?: number;
  signal?: AbortSignal;
  types?: string[];
}

export interface RecommendationApproval {
  approvedBy: string;
  reason: string;
  recommendationResourceNames: string[];
}

export interface ApplyRecommendationInput {
  applyParameters?: Record<string, unknown>;
  resourceName: string;
}

export interface ApplyRecommendationsInput {
  approval?: RecommendationApproval;
  customerId: string;
  mode?: RecommendationActionMode;
  operations: ApplyRecommendationInput[];
  partialFailure?: boolean;
}

export interface DismissRecommendationsInput {
  approval?: RecommendationApproval;
  customerId: string;
  mode?: RecommendationActionMode;
  partialFailure?: boolean;
  resourceNames: string[];
}

export interface RecommendationActionPreviewResult {
  customerId: string;
  mode: Exclude<RecommendationActionMode, "execute">;
  operations: unknown[];
  partialFailure?: boolean;
  providerRequestSent: false;
  requestId: null;
  results: [];
  validateOnly: true;
}

export async function getRecommendations(
  client: GoogleAdsClient,
  input: GetRecommendationsInput
): Promise<RecommendationSummary[]> {
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: recommendationsQuery(input),
    rowLimit: input.rowLimit,
    signal: input.signal,
  });

  return rows.map((row) => normalizeRecommendationRow(row));
}

export function buildApplyRecommendationOperations(
  input: Pick<ApplyRecommendationsInput, "customerId" | "operations">
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);

  assertNonEmptyArray(
    input.operations,
    "At least one recommendation apply operation is required."
  );

  const seen = new Set<string>();

  return input.operations.map((operation) => {
    assertRecommendationResourceName(
      operation.resourceName,
      customerId,
      "resourceName"
    );

    if (seen.has(operation.resourceName)) {
      throw new Error(`duplicate recommendation: ${operation.resourceName}`);
    }
    seen.add(operation.resourceName);

    return {
      ...operation.applyParameters,
      resourceName: operation.resourceName,
    };
  });
}

export function buildDismissRecommendationOperations(
  input: Pick<DismissRecommendationsInput, "customerId" | "resourceNames">
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);

  assertNonEmptyArray(
    input.resourceNames,
    "At least one recommendation dismiss operation is required."
  );

  const seen = new Set<string>();

  return input.resourceNames.map((resourceName) => {
    assertRecommendationResourceName(resourceName, customerId, "resourceName");

    if (seen.has(resourceName)) {
      throw new Error(`duplicate recommendation: ${resourceName}`);
    }
    seen.add(resourceName);

    return { resourceName };
  });
}

export async function applyRecommendations(
  client: GoogleAdsRecommendationClient,
  input: ApplyRecommendationsInput
) {
  const operations = buildApplyRecommendationOperations(input);
  const customerId = normalizeAndAssertCustomerId(input.customerId);

  if (input.mode !== "execute") {
    return recommendationActionPreview({
      customerId,
      mode: input.mode,
      operations,
      partialFailure: input.partialFailure,
    });
  }

  assertRecommendationActionGuard({
    approval: input.approval,
    operationResourceNames: operations.map((operation) =>
      resourceNameFromOperation(operation)
    ),
    operationName: "applyRecommendations",
  });

  return client.applyRecommendations({
    customerId,
    operations,
    partialFailure: input.partialFailure,
  });
}

export async function dismissRecommendations(
  client: GoogleAdsRecommendationClient,
  input: DismissRecommendationsInput
) {
  const operations = buildDismissRecommendationOperations(input);
  const customerId = normalizeAndAssertCustomerId(input.customerId);

  if (input.mode !== "execute") {
    return recommendationActionPreview({
      customerId,
      mode: input.mode,
      operations,
      partialFailure: input.partialFailure,
    });
  }

  assertRecommendationActionGuard({
    approval: input.approval,
    operationResourceNames: operations.map((operation) =>
      resourceNameFromOperation(operation)
    ),
    operationName: "dismissRecommendations",
  });

  return client.dismissRecommendations({
    customerId,
    operations,
    partialFailure: input.partialFailure,
  });
}

export function normalizeRecommendationRow(
  row: unknown
): RecommendationSummary {
  const recommendation = asRecord(readFirst(asRecord(row), ["recommendation"]));
  const impact = asRecord(recommendation.impact);
  const campaignResourceName = toNullableString(
    readFirst(recommendation, ["campaign"])
  );

  return {
    baseMetrics: normalizeImpactMetrics(
      readFirst(impact, ["baseMetrics", "base_metrics"])
    ),
    campaignId: campaignResourceName?.split("/").at(-1) ?? null,
    campaignResourceName,
    dismissed: toNullableBoolean(readFirst(recommendation, ["dismissed"])),
    potentialMetrics: normalizeImpactMetrics(
      readFirst(impact, ["potentialMetrics", "potential_metrics"])
    ),
    resourceName: toStringValue(
      readFirst(recommendation, ["resourceName", "resource_name"]),
      ""
    ),
    typeSpecificPayload:
      normalizeRecommendationTypeSpecificPayload(recommendation),
    type: toStringValue(readFirst(recommendation, ["type"]), "UNKNOWN"),
  };
}

function recommendationsQuery(input: GetRecommendationsInput): string {
  const filters: string[] = [];
  const selectFields = [
    "recommendation.resource_name",
    "recommendation.type",
    "recommendation.campaign",
    "recommendation.dismissed",
    "recommendation.impact",
    ...SEARCH_RECOMMENDATION_MESSAGE_FIELDS.map(
      ([, snakeCase]) => `recommendation.${snakeCase}`
    ),
  ];

  if (input.campaignId) {
    assertNumericId(input.campaignId, "campaignId");
    // Google Ads API v24 requires WHERE-referenced fields in SELECT; campaign
    // is only attributed on campaign-scoped recommendations, so select it only
    // alongside the filter.
    selectFields.push("campaign.id");
    filters.push(`campaign.id = ${input.campaignId}`);
  }

  if (input.types && input.types.length > 0) {
    const types = input.types.map((type) => {
      assertRecommendationType(type);
      return `'${type}'`;
    });
    filters.push(`recommendation.type IN (${types.join(", ")})`);
  }

  return `
    SELECT
      ${selectFields.join(",\n      ")}
    FROM recommendation
    ${filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : ""}
    ORDER BY recommendation.type
  `;
}

function assertRecommendationActionGuard(input: {
  approval: RecommendationApproval | undefined;
  operationName: string;
  operationResourceNames: string[];
}): void {
  if (!input.approval) {
    throw new Error(`${input.operationName} requires an approval guard.`);
  }

  assertNonEmptyString(input.approval.approvedBy, "approvedBy");
  assertNonEmptyString(input.approval.reason, "reason");

  const approved = new Set(input.approval.recommendationResourceNames);
  const operationNames = new Set(input.operationResourceNames);

  if (approved.size !== input.approval.recommendationResourceNames.length) {
    throw new Error(
      "approval contains duplicate recommendation resource names."
    );
  }

  if (approved.size !== operationNames.size) {
    throw new Error(
      "approval recommendationResourceNames must exactly match the operations."
    );
  }

  for (const resourceName of operationNames) {
    if (!approved.has(resourceName)) {
      throw new Error(
        "approval recommendationResourceNames must exactly match the operations."
      );
    }
  }
}

function recommendationActionPreview(input: {
  customerId: string;
  mode: RecommendationActionMode | undefined;
  operations: unknown[];
  partialFailure: boolean | undefined;
}): RecommendationActionPreviewResult {
  return {
    customerId: input.customerId,
    mode: input.mode === "preview" ? "preview" : "validate",
    operations: input.operations,
    ...(input.partialFailure === undefined
      ? {}
      : { partialFailure: input.partialFailure }),
    providerRequestSent: false,
    requestId: null,
    results: [],
    validateOnly: true,
  };
}

function resourceNameFromOperation(operation: unknown): string {
  const { resourceName } = asRecord(operation);

  if (typeof resourceName !== "string") {
    throw new TypeError("recommendation operation is missing resourceName.");
  }

  return resourceName;
}

function assertRecommendationResourceName(
  resourceName: string,
  customerId: string,
  fieldName: string
): void {
  assertResourceName(
    resourceName,
    /^customers\/\d+\/recommendations\/[^/]+$/u,
    fieldName
  );
  assertCustomerResourceMatches(resourceName, customerId, fieldName);
}

function assertRecommendationType(value: string): void {
  if (!/^[A-Z][A-Z0-9_]*$/u.test(value)) {
    throw new Error("recommendation type must be an upper-case enum value.");
  }
}

function normalizeImpactMetrics(value: unknown): RecommendationImpactMetrics {
  const metrics = asRecord(value);

  return {
    clicks: toNumber(readFirst(metrics, ["clicks"])),
    conversions: toNumber(readFirst(metrics, ["conversions"])),
    cost: microsToCurrency(readFirst(metrics, ["costMicros", "cost_micros"])),
    impressions: toNumber(readFirst(metrics, ["impressions"])),
  };
}

function normalizeRecommendationTypeSpecificPayload(
  recommendation: Record<string, unknown>
): RecommendationTypeSpecificPayload | null {
  for (const [field, snakeCase] of SEARCH_RECOMMENDATION_MESSAGE_FIELDS) {
    const value = readFirst(recommendation, [field, snakeCase]);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return {
        field,
        message: value as Record<string, unknown>,
      };
    }
  }

  return null;
}

/**
 * Reads every page, or with `rowLimit` asks Google for at most that many rows
 * and stops once it has them.
 */
async function searchAllRows(
  client: GoogleAdsClient,
  input: {
    customerId: string;
    query: string;
    rowLimit?: number;
    signal?: AbortSignal;
  }
) {
  const { rowLimit } = input;
  if (
    rowLimit !== undefined &&
    !(Number.isSafeInteger(rowLimit) && rowLimit > 0)
  ) {
    throw new Error("rowLimit must be a positive integer");
  }
  const query =
    rowLimit === undefined
      ? input.query
      : `${input.query.trimEnd()}\n    LIMIT ${rowLimit}`;
  const rows: GoogleAdsRow[] = [];
  let pageToken: string | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- Each request needs the preceding page token (#507).
    const response = await client.search({
      customerId: input.customerId,
      ...(pageToken ? { pageToken } : {}),
      query,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    rows.push(...response.rows);
    if (rowLimit !== undefined && rows.length >= rowLimit) {
      return rows.slice(0, rowLimit);
    }
    pageToken = response.nextPageToken;
  } while (pageToken);

  return rows;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!(value && typeof value === "object") || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function readFirst(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (key in record) {
      return record[key];
    }
  }

  return undefined;
}

function toNumber(value: unknown): number {
  const numericValue = Number(value ?? 0);

  return Number.isFinite(numericValue) ? numericValue : 0;
}

function toNullableBoolean(value: unknown): boolean | null {
  if (value === true || value === false) {
    return value;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return null;
}

function toNullableString(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  if (typeof value === "number") {
    return String(value);
  }

  return null;
}

function toStringValue(value: unknown, fallback: string): string {
  return toNullableString(value) ?? fallback;
}
