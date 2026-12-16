import { CONVERSION_ACTION_CATEGORIES } from "../conversion-tracking-plan-operations.js";
import type { GoogleAdsRow } from "../core/index.js";
import { getConversionsByAction } from "../reports/index.js";
import type {
  ConversionActionMetrics,
  ReportDateRangeInput,
} from "../reports/index.js";
import type { GoogleAdsClient, MutateResult } from "../rest/index.js";
import {
  assertNonEmptyArray,
  assertNumericId,
  customerResourceName,
  normalizeAndAssertCustomerId,
  updateMask,
} from "./shared.js";
import type { WorkflowMode } from "./shared.js";

// Google Ads API v24 lists ENABLED, HIDDEN, REMOVED, and UNKNOWN; PAUSED is
// not a conversion-action status.
// https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionActionStatusEnum.ConversionActionStatus
export type ConversionActionStatus = "ENABLED" | "HIDDEN" | "REMOVED";
export type ConversionActionCountingType = "MANY_PER_CLICK" | "ONE_PER_CLICK";

export interface ConversionActionGoogleAnalytics4Settings {
  eventName: string | null;
  propertyId: string | null;
  propertyName: string | null;
}

export interface ConversionActionSummary {
  /** `value_settings.always_use_default_value`; omitted proto3 booleans are `false`. */
  alwaysUseDefaultValue: boolean;
  attributionModel: string | null;
  category: string;
  clickThroughLookbackWindowDays: number | null;
  countingType: string | null;
  dataDrivenModelStatus: string | null;
  defaultCurrencyCode: string | null;
  defaultValue: number | null;
  /** Present only on GA4-imported actions. */
  googleAnalytics4Settings: ConversionActionGoogleAnalytics4Settings | null;
  id: string;
  /** Output only; omitted proto3 booleans are `false`. */
  includeInConversionsMetric: boolean;
  /** `metrics.conversion_last_conversion_date`; `null` when the action never recorded a conversion. */
  lastConversionDate: string | null;
  /**
   * `metrics.conversion_last_received_request_date_time`; `null` when no tag
   * request was ever seen (the API returns the Unix epoch in account time).
   */
  lastReceivedRequestDateTime: string | null;
  name: string;
  origin: string;
  ownerCustomer: string | null;
  primaryForGoal: boolean | null;
  resourceName: string;
  status: string;
  /** Present only when `includeTagSnippets` is requested; contains site tag code. */
  tagSnippets?: unknown[];
  type: string;
  viewThroughLookbackWindowDays: number | null;
}

export interface ConversionGoalCampaignConfigSummary {
  campaignId: string;
  campaignName: string | null;
  campaignStatus: string;
  /** Custom conversion goal resource name when the campaign uses one. */
  customConversionGoal: string | null;
  goalConfigLevel: string;
  resourceName: string;
}

export interface CustomConversionGoalSummary {
  conversionActions: string[];
  id: string;
  name: string;
  resourceName: string;
  status: string;
}

export interface ConversionTrackingSettingSummary {
  acceptedCustomerDataTerms: boolean;
  autoTaggingEnabled: boolean;
  conversionTrackingId: string | null;
  conversionTrackingStatus: string;
  crossAccountConversionTrackingId: string | null;
  /** `customer.currency_code`, the account currency (#2259). */
  currencyCode: string | null;
  customerId: string;
  enhancedConversionsForLeadsEnabled: boolean;
  googleAdsConversionCustomer: string | null;
}

export interface ProductLinkSummary {
  productLinkId: string;
  resourceName: string;
  /**
   * v24 `LinkedProductType` has no Google Analytics value; GA4 links read as
   * `UNKNOWN`. Use `summarizeGa4Properties` for the GA4 linkage signal.
   */
  type: string;
}

export interface Ga4PropertySummary {
  conversionActionCount: number;
  enabledConversionActionCount: number;
  propertyId: string;
  propertyName: string | null;
}

export interface ConversionGoalSummary {
  biddable: boolean;
  campaignId: string | null;
  campaignName: string | null;
  category: string;
  origin: string;
  resourceName: string;
  scope: "campaign" | "customer";
}

export interface GetConversionActionsInput {
  customerId: string;
  /** Also return REMOVED actions when no `status` filter is set. */
  includeRemoved?: boolean;
  /** Select `conversion_action.tag_snippets` (large; contains site tag code). */
  includeTagSnippets?: boolean;
  /** Ask Google for at most this many actions, in name order. */
  rowLimit?: number;
  signal?: AbortSignal;
  status?: ConversionActionStatus;
}

export interface GetCustomerScopedReadInput {
  customerId: string;
  signal?: AbortSignal;
}

export interface GetConversionGoalsInput {
  campaignId?: string;
  customerId: string;
  signal?: AbortSignal;
}

export type ConversionTrackingAuditFlagCode =
  | "biddable_goal_without_enabled_primary_action"
  | "inactive_action_still_primary"
  | "month_below_minimum_conversions"
  | "non_conversion_bidding"
  | "primary_action_never_converted"
  | "secondary_category_counts_in_conversions";

export interface ConversionTrackingAuditFlag {
  code: ConversionTrackingAuditFlagCode;
  message: string;
  severity: "error" | "info" | "warning";
  /** Names or resource names the flag applies to. */
  subjects: string[];
}

export interface MonthlyConversions {
  conversions: number;
  /** First day of the calendar month, `YYYY-MM-01`. */
  month: string;
}

export interface CampaignBiddingSummary {
  biddingStrategyType: string;
  campaignId: string;
  campaignName: string;
}

export interface ConversionTrackingAudit {
  campaignBidding: CampaignBiddingSummary[];
  campaignConfigs: ConversionGoalCampaignConfigSummary[];
  campaignGoals: ConversionGoalSummary[];
  conversionActions: ConversionActionSummary[];
  conversionsByAction: ConversionActionMetrics[];
  customConversionGoals: CustomConversionGoalSummary[];
  customerGoals: ConversionGoalSummary[];
  customerId: string;
  dateRange: ReportDateRangeInput;
  flags: ConversionTrackingAuditFlag[];
  ga4Properties: Ga4PropertySummary[];
  monthlyConversions: MonthlyConversions[];
  productLinks: ProductLinkSummary[];
  trackingSetting: ConversionTrackingSettingSummary;
}

export interface GetConversionTrackingAuditInput {
  /**
   * Treat the account as a Google Ad Grants account: flags non-conversion
   * bidding and makes missing monthly conversions an error. Ad Grants
   * account management policy: https://support.google.com/grants/answer/117827
   */
  adGrants?: boolean;
  customerId: string;
  dateRange: ReportDateRangeInput;
  /** Completed calendar months to check for at least one conversion (default 3). */
  months?: number;
  /**
   * As-of date (`YYYY-MM-DD`) for the monthly window. Defaults to yesterday in
   * UTC so a month still accruing in the account's time zone (which can lag
   * UTC) is never treated as completed.
   */
  referenceDate?: string;
  signal?: AbortSignal;
}

export type ConversionActionCategory =
  (typeof CONVERSION_ACTION_CATEGORIES)[number];

/**
 * The only attribution models v24 accepts on write; the other enum values fail
 * with CANNOT_SET_RULE_BASED_ATTRIBUTION_MODELS.
 * https://developers.google.com/google-ads/api/docs/conversions/create-conversion-actions
 */
export type ConversionActionAttributionModel =
  | "GOOGLE_ADS_LAST_CLICK"
  | "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN";

export interface ConversionActionUpdate {
  alwaysUseDefaultValue?: boolean;
  /** Immutable on GA4-imported actions (validateOnly returns IMMUTABLE_FIELD). */
  attributionModel?: ConversionActionAttributionModel;
  category?: ConversionActionCategory;
  /** 1–90 days. */
  clickThroughLookbackWindowDays?: number;
  conversionActionId: string;
  /** Immutable on GA4-imported actions (validateOnly returns IMMUTABLE_FIELD). */
  countingType?: ConversionActionCountingType;
  /** ISO 4217 code. */
  defaultCurrencyCode?: string;
  defaultValue?: number;
  name?: string;
  /** Also decides `include_in_conversions_metric`, which is immutable on write. */
  primaryForGoal?: boolean;
  /**
   * `ENABLED` only. v24 rejects `HIDDEN` on update with BLOCKED_VALUE and
   * `REMOVED` with INVALID_ENUM_VALUE; removal is its own remove operation.
   */
  status?: "ENABLED";
  /** 1–30 days. */
  viewThroughLookbackWindowDays?: number;
}

export interface UpdateConversionActionsInput {
  conversionActions: ConversionActionUpdate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export interface RemoveConversionActionsInput {
  conversionActionIds: string[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export type ConversionGoalConfigLevel = "CAMPAIGN" | "CUSTOMER";

export interface ConversionGoalCampaignConfigUpdate {
  campaignId: string;
  /** Only with `goalConfigLevel: "CAMPAIGN"`; `CUSTOMER` drops any custom goal. */
  customConversionGoalId?: string;
  goalConfigLevel: ConversionGoalConfigLevel;
}

export interface UpdateConversionGoalCampaignConfigsInput {
  campaignConfigs: ConversionGoalCampaignConfigUpdate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export interface UploadClickConversionActionCreate {
  name: string;
  valueSettings?: {
    alwaysUseDefaultValue: boolean;
    defaultValue: number;
  };
  viewThroughLookbackWindowDays?: number;
}

export interface CreateUploadClickConversionActionsInput {
  conversionActions: UploadClickConversionActionCreate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

/**
 * A website-tag conversion action create (#2259). Every field is explicit so
 * an approved create names its whole configuration: the publisher's precheck
 * and read-back compare all of it. Only `WEBPAGE` is created here; GA4,
 * Firebase and third-party app actions are enabled, not created
 * (`CREATION_NOT_SUPPORTED`), and store-sales and read-only types cannot be
 * created at all.
 * https://developers.google.com/google-ads/api/docs/conversions/categories
 */
export interface WebpageConversionActionCreate {
  alwaysUseDefaultValue: boolean;
  attributionModel: ConversionActionAttributionModel;
  category: ConversionActionCategory;
  /** 1–90 days. */
  clickThroughLookbackWindowDays: number;
  countingType: ConversionActionCountingType;
  /** ISO 4217 code. */
  defaultCurrencyCode: string;
  defaultValue: number;
  name: string;
  primaryForGoal: boolean;
  /** 1–30 days. */
  viewThroughLookbackWindowDays: number;
}

export interface CreateWebpageConversionActionsInput {
  conversionActions: WebpageConversionActionCreate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export interface CustomConversionGoalCreate {
  conversionActionIds: string[];
  name: string;
}

export interface CreateCustomConversionGoalsInput {
  customConversionGoals: CustomConversionGoalCreate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export type CustomConversionGoalStatus = "ENABLED" | "REMOVED";

export interface CustomConversionGoalUpdate {
  conversionActionIds?: string[];
  customConversionGoalId: string;
  name?: string;
  status?: CustomConversionGoalStatus;
}

export interface UpdateCustomConversionGoalsInput {
  customConversionGoals: CustomConversionGoalUpdate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export type ConversionGoalBiddableUpdate =
  | {
      biddable: boolean;
      category: string;
      origin: string;
      scope: "customer";
    }
  | {
      biddable: boolean;
      campaignId: string;
      category: string;
      origin: string;
      scope: "campaign";
    };

export interface UpdateConversionGoalsInput {
  conversionGoals: ConversionGoalBiddableUpdate[];
  customerId: string;
  mode?: WorkflowMode;
  partialFailure?: boolean;
}

export async function getConversionActions(
  client: GoogleAdsClient,
  input: GetConversionActionsInput
): Promise<ConversionActionSummary[]> {
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: conversionActionsQuery(input),
    rowLimit: input.rowLimit,
    signal: input.signal,
  });

  return rows.map((row) => normalizeConversionActionRow(row));
}

export async function getCustomerConversionGoals(
  client: GoogleAdsClient,
  input: GetConversionGoalsInput
): Promise<ConversionGoalSummary[]> {
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: customerConversionGoalsQuery(),
    signal: input.signal,
  });

  return rows.map((row) => normalizeCustomerConversionGoalRow(row));
}

export async function getCampaignConversionGoals(
  client: GoogleAdsClient,
  input: GetConversionGoalsInput
): Promise<ConversionGoalSummary[]> {
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: campaignConversionGoalsQuery(input.campaignId),
    signal: input.signal,
  });

  return rows.map((row) => normalizeCampaignConversionGoalRow(row));
}

export async function getConversionGoalCampaignConfigs(
  client: GoogleAdsClient,
  input: GetConversionGoalsInput
): Promise<ConversionGoalCampaignConfigSummary[]> {
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: conversionGoalCampaignConfigsQuery(input.campaignId),
    signal: input.signal,
  });

  return rows.map((row) => normalizeConversionGoalCampaignConfigRow(row));
}

export async function getCustomConversionGoals(
  client: GoogleAdsClient,
  input: GetCustomerScopedReadInput
): Promise<CustomConversionGoalSummary[]> {
  // https://developers.google.com/google-ads/api/fields/v24/custom_conversion_goal
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: `
    SELECT
      custom_conversion_goal.resource_name,
      custom_conversion_goal.id,
      custom_conversion_goal.name,
      custom_conversion_goal.status,
      custom_conversion_goal.conversion_actions
    FROM custom_conversion_goal
    ORDER BY custom_conversion_goal.name
  `,
    signal: input.signal,
  });

  return rows.map((row) => normalizeCustomConversionGoalRow(row));
}

export async function getConversionTrackingSetting(
  client: GoogleAdsClient,
  input: GetCustomerScopedReadInput
): Promise<ConversionTrackingSettingSummary> {
  // Every conversion_tracking_setting field is output only in v24:
  // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionTrackingSetting
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: `
    SELECT
      customer.id,
      customer.auto_tagging_enabled,
      customer.currency_code,
      customer.conversion_tracking_setting.conversion_tracking_id,
      customer.conversion_tracking_setting.cross_account_conversion_tracking_id,
      customer.conversion_tracking_setting.accepted_customer_data_terms,
      customer.conversion_tracking_setting.conversion_tracking_status,
      customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled,
      customer.conversion_tracking_setting.google_ads_conversion_customer
    FROM customer
  `,
    signal: input.signal,
  });
  const [row] = rows;
  if (!row) {
    throw new Error(
      `Google Ads returned no customer row for ${input.customerId}.`
    );
  }

  return normalizeConversionTrackingSettingRow(row);
}

export async function getProductLinks(
  client: GoogleAdsClient,
  input: GetCustomerScopedReadInput
): Promise<ProductLinkSummary[]> {
  // Selecting several linked_product oneof members together fails with
  // PROHIBITED_FIELD_COMBINATION_IN_SELECT_CLAUSE, so this reads only the
  // link identity and type:
  // https://developers.google.com/google-ads/api/fields/v24/product_link
  const rows = await searchAllRows(client, {
    customerId: input.customerId,
    query: `
    SELECT
      product_link.resource_name,
      product_link.product_link_id,
      product_link.type
    FROM product_link
  `,
    signal: input.signal,
  });

  return rows.map((row) => normalizeProductLinkRow(row));
}

/**
 * Derive GA4 linkage from GA4-imported conversion actions. v24 product links
 * report GA4 as `UNKNOWN`, so the distinct GA4 property IDs on conversion
 * actions are the reliable signal.
 */
export function summarizeGa4Properties(
  conversionActions: readonly ConversionActionSummary[]
): Ga4PropertySummary[] {
  const properties = new Map<string, Ga4PropertySummary>();
  for (const action of conversionActions) {
    const settings = action.googleAnalytics4Settings;
    const propertyId = settings?.propertyId;
    if (!propertyId) {
      continue;
    }
    const current = properties.get(propertyId) ?? {
      conversionActionCount: 0,
      enabledConversionActionCount: 0,
      propertyId,
      propertyName: null,
    };
    current.conversionActionCount += 1;
    if (action.status === "ENABLED") {
      current.enabledConversionActionCount += 1;
    }
    current.propertyName ??= settings?.propertyName ?? null;
    properties.set(propertyId, current);
  }

  return [...properties.values()].toSorted((left, right) =>
    left.propertyId.localeCompare(right.propertyId)
  );
}

const DEFAULT_AUDIT_MONTHS = 3;
const MAX_AUDIT_MONTHS = 24;
const NON_CONVERSION_BIDDING_STRATEGIES = new Set([
  "MANUAL_CPC",
  "TARGET_SPEND",
]);
const SECONDARY_ACTION_CATEGORIES = new Set(["DEFAULT", "ENGAGEMENT"]);

/**
 * Read the account's conversion tracking state and derive audit flags. Every
 * call is a GAQL search; nothing here mutates the account.
 */
export async function getConversionTrackingAudit(
  client: GoogleAdsClient,
  input: GetConversionTrackingAuditInput
): Promise<ConversionTrackingAudit> {
  const months = auditMonths(input.months);
  const monthWindow = completedMonthWindow(
    input.referenceDate ?? defaultAuditReferenceDate(),
    months
  );
  const read = { customerId: input.customerId, signal: input.signal };
  const [
    conversionActions,
    customerGoals,
    campaignGoals,
    campaignConfigs,
    customConversionGoals,
    trackingSetting,
    productLinks,
    conversionsByAction,
    monthlyRows,
    campaignRows,
  ] = await Promise.all([
    getConversionActions(client, { ...read, includeRemoved: true }),
    getCustomerConversionGoals(client, read),
    getCampaignConversionGoals(client, read),
    getConversionGoalCampaignConfigs(client, read),
    getCustomConversionGoals(client, read),
    getConversionTrackingSetting(client, read),
    getProductLinks(client, read),
    getConversionsByAction(client, { ...read, ...input.dateRange }),
    searchAllRows(client, {
      ...read,
      query: `
    SELECT
      segments.month,
      metrics.conversions
    FROM customer
    WHERE segments.date BETWEEN '${monthWindow.since}' AND '${monthWindow.until}'
  `,
    }),
    searchAllRows(client, {
      ...read,
      query: `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.bidding_strategy_type
    FROM campaign
    WHERE campaign.status = 'ENABLED'
    ORDER BY campaign.id
  `,
    }),
  ]);

  const monthlyConversions = normalizeMonthlyConversions(
    monthlyRows,
    monthWindow.months
  );
  const campaignBidding = campaignRows.map((row) => {
    const campaign = asRecord(asRecord(row).campaign);
    return {
      biddingStrategyType: toStringValue(
        readFirst(campaign, ["biddingStrategyType", "bidding_strategy_type"]),
        "UNKNOWN"
      ),
      campaignId: toStringValue(readFirst(campaign, ["id"]), ""),
      campaignName: toStringValue(readFirst(campaign, ["name"]), "Unknown"),
    };
  });

  return {
    campaignBidding,
    campaignConfigs,
    campaignGoals,
    conversionActions,
    conversionsByAction,
    customConversionGoals,
    customerGoals,
    customerId: input.customerId,
    dateRange: input.dateRange,
    flags: conversionTrackingAuditFlags({
      adGrants: input.adGrants === true,
      campaignBidding,
      conversionActions,
      customerGoals,
      monthlyConversions,
    }),
    ga4Properties: summarizeGa4Properties(
      conversionActions.filter((action) => action.status !== "REMOVED")
    ),
    monthlyConversions,
    productLinks,
    trackingSetting,
  };
}

function conversionTrackingAuditFlags(input: {
  adGrants: boolean;
  campaignBidding: CampaignBiddingSummary[];
  conversionActions: ConversionActionSummary[];
  customerGoals: ConversionGoalSummary[];
  monthlyConversions: MonthlyConversions[];
}): ConversionTrackingAuditFlag[] {
  const flags: ConversionTrackingAuditFlag[] = [];
  const add = (
    code: ConversionTrackingAuditFlagCode,
    severity: ConversionTrackingAuditFlag["severity"],
    subjects: string[],
    message: string
  ) => {
    if (subjects.length > 0) {
      flags.push({ code, message, severity, subjects });
    }
  };
  const enabledPrimary = input.conversionActions.filter(
    (action) => action.status === "ENABLED" && action.primaryForGoal === true
  );

  add(
    "primary_action_never_converted",
    "warning",
    enabledPrimary.flatMap((action) =>
      action.lastConversionDate === null ? [action.name] : []
    ),
    "Enabled primary conversion actions have never recorded a conversion."
  );
  add(
    "inactive_action_still_primary",
    "warning",
    input.conversionActions.flatMap((action) => {
      const inactive =
        action.status === "HIDDEN" || action.status === "REMOVED";
      return inactive && action.primaryForGoal === true
        ? [`${action.name} (${action.status})`]
        : [];
    }),
    "Hidden or removed conversion actions are still marked primary for their goal."
  );
  add(
    "secondary_category_counts_in_conversions",
    "warning",
    input.conversionActions.flatMap((action) => {
      const countedSecondary =
        action.status !== "REMOVED" &&
        action.includeInConversionsMetric &&
        SECONDARY_ACTION_CATEGORIES.has(action.category);
      return countedSecondary ? [`${action.name} (${action.category})`] : [];
    }),
    "Engagement or default-category actions count in the conversions metric that bidding optimizes."
  );
  add(
    "biddable_goal_without_enabled_primary_action",
    "warning",
    input.customerGoals.flatMap((goal) => {
      const covered = enabledPrimary.some(
        (action) =>
          action.category === goal.category && action.origin === goal.origin
      );
      return goal.biddable && !covered
        ? [`${goal.category}~${goal.origin}`]
        : [];
    }),
    "Biddable account goals contain no enabled primary conversion action."
  );
  if (input.adGrants) {
    add(
      "non_conversion_bidding",
      "warning",
      input.campaignBidding.flatMap((campaign) =>
        NON_CONVERSION_BIDDING_STRATEGIES.has(campaign.biddingStrategyType)
          ? [`${campaign.campaignName} (${campaign.biddingStrategyType})`]
          : []
      ),
      "Enabled Ad Grants campaigns use non-conversion bidding (Maximize Clicks or manual CPC)."
    );
  }
  add(
    "month_below_minimum_conversions",
    input.adGrants ? "error" : "warning",
    input.monthlyConversions.flatMap((month) =>
      month.conversions < 1 ? [month.month.slice(0, 7)] : []
    ),
    "Completed calendar months recorded fewer than 1 conversion."
  );

  return flags;
}

function auditMonths(months: number | undefined): number {
  const value = months ?? DEFAULT_AUDIT_MONTHS;
  if (!(Number.isInteger(value) && value >= 1 && value <= MAX_AUDIT_MONTHS)) {
    throw new Error(
      `months must be an integer between 1 and ${MAX_AUDIT_MONTHS}.`
    );
  }

  return value;
}

const MILLISECONDS_PER_DAY = 86_400_000;

function defaultAuditReferenceDate(): string {
  return new Date(Date.now() - MILLISECONDS_PER_DAY).toISOString().slice(0, 10);
}

function completedMonthWindow(
  referenceDate: string,
  months: number
): { months: string[]; since: string; until: string } {
  const parsed = new Date(`${referenceDate}T00:00:00Z`);
  const isCalendarDate =
    /^\d{4}-\d{2}-\d{2}$/u.test(referenceDate) &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().startsWith(referenceDate);
  if (!isCalendarDate) {
    throw new Error("referenceDate must be a valid YYYY-MM-DD date.");
  }
  const year = Number(referenceDate.slice(0, 4));
  const monthIndex = Number(referenceDate.slice(5, 7)) - 1;
  const monthStarts = Array.from({ length: months }, (_, offset) =>
    new Date(Date.UTC(year, monthIndex - months + offset, 1))
      .toISOString()
      .slice(0, 10)
  );
  const until = new Date(Date.UTC(year, monthIndex, 0))
    .toISOString()
    .slice(0, 10);

  return { months: monthStarts, since: monthStarts[0] ?? until, until };
}

function normalizeMonthlyConversions(
  rows: GoogleAdsRow[],
  months: string[]
): MonthlyConversions[] {
  const totals = new Map(months.map((month) => [month, 0]));
  for (const row of rows) {
    const record = asRecord(row);
    const month = toNullableString(
      readFirst(asRecord(record.segments), ["month"])
    );
    if (month && totals.has(month)) {
      const conversions = toNullableNumber(
        readFirst(asRecord(record.metrics), ["conversions"])
      );
      totals.set(month, (totals.get(month) ?? 0) + (conversions ?? 0));
    }
  }

  return months.map((month) => ({
    conversions: totals.get(month) ?? 0,
    month,
  }));
}

export function buildCreateUploadClickConversionActionOperations(
  input: CreateUploadClickConversionActionsInput
): unknown[] {
  normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.conversionActions,
    "At least one upload-click conversion action is required."
  );

  const seenNames = new Set<string>();

  return input.conversionActions.map((conversionAction, index) => {
    const name = conversionAction.name.trim();
    if (name.length === 0) {
      throw new Error(`conversionActions[${index}].name must not be empty.`);
    }
    if (seenNames.has(name)) {
      throw new Error(`duplicate conversion action name: ${name}`);
    }
    seenNames.add(name);

    const create: Record<string, unknown> = {
      category: "DEFAULT",
      name,
      status: "ENABLED",
      type: "UPLOAD_CLICKS",
    };

    if (conversionAction.viewThroughLookbackWindowDays !== undefined) {
      const days = conversionAction.viewThroughLookbackWindowDays;
      if (!Number.isInteger(days) || days < 1 || days > 30) {
        throw new Error(
          `conversionActions[${index}].viewThroughLookbackWindowDays must be an integer between 1 and 30.`
        );
      }
      create.viewThroughLookbackWindowDays = String(days);
    }

    if (conversionAction.valueSettings !== undefined) {
      if (!Number.isFinite(conversionAction.valueSettings.defaultValue)) {
        throw new TypeError(
          `conversionActions[${index}].valueSettings.defaultValue must be finite.`
        );
      }
      create.valueSettings = {
        alwaysUseDefaultValue:
          conversionAction.valueSettings.alwaysUseDefaultValue,
        defaultValue: conversionAction.valueSettings.defaultValue,
      };
    }

    // Google Ads API v24 conversion action create contract and sample:
    // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionActionOperation
    // https://developers.google.com/google-ads/api/samples/add-conversion-action
    return { conversionActionOperation: { create } };
  });
}

/**
 * `ConversionActionOperation.create` for `WEBPAGE` actions (#2259), with every
 * field in one canonical order so one approved create has one fingerprint.
 * `include_in_conversions_metric` is left out: v24 rejects it on write
 * (IMMUTABLE_FIELD) and derives it from `primary_for_goal`.
 * https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionAction
 * https://developers.google.com/google-ads/api/docs/conversions/create-conversion-actions
 */
export function buildCreateWebpageConversionActionOperations(
  input: Pick<CreateWebpageConversionActionsInput, "conversionActions">
): unknown[] {
  assertNonEmptyArray(
    input.conversionActions,
    "At least one WEBPAGE conversion action is required."
  );
  const seenNames = new Set<string>();
  return input.conversionActions.map((conversionAction, index) => {
    const name = conversionAction.name.trim();
    if (name.length === 0) {
      throw new Error(`conversionActions[${index}].name must not be empty.`);
    }
    if (seenNames.has(name)) {
      throw new Error(`duplicate conversion action name: ${name}`);
    }
    seenNames.add(name);
    assertConversionActionCategory(conversionAction.category);
    assertCountingType(conversionAction.countingType);
    if (!/^[A-Z]{3}$/u.test(conversionAction.defaultCurrencyCode)) {
      throw new Error(
        `conversionActions[${index}].defaultCurrencyCode must be an ISO 4217 code.`
      );
    }
    if (
      conversionAction.attributionModel !== "GOOGLE_ADS_LAST_CLICK" &&
      conversionAction.attributionModel !==
        "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN"
    ) {
      throw new Error(
        `Unsupported conversion action attributionModel: ${String(conversionAction.attributionModel)}`
      );
    }
    return {
      conversionActionOperation: {
        create: {
          name,
          type: "WEBPAGE",
          category: conversionAction.category,
          status: "ENABLED",
          primaryForGoal: conversionAction.primaryForGoal,
          countingType: conversionAction.countingType,
          valueSettings: {
            defaultValue: nonNegativeNumber(
              conversionAction.defaultValue,
              `conversionActions[${index}].defaultValue`
            ),
            defaultCurrencyCode: conversionAction.defaultCurrencyCode,
            alwaysUseDefaultValue: conversionAction.alwaysUseDefaultValue,
          },
          clickThroughLookbackWindowDays: lookbackDays(
            conversionAction.clickThroughLookbackWindowDays,
            CLICK_THROUGH_LOOKBACK_MAX_DAYS,
            `conversionActions[${index}].clickThroughLookbackWindowDays`
          ),
          viewThroughLookbackWindowDays: lookbackDays(
            conversionAction.viewThroughLookbackWindowDays,
            VIEW_THROUGH_LOOKBACK_MAX_DAYS,
            `conversionActions[${index}].viewThroughLookbackWindowDays`
          ),
          attributionModelSettings: {
            attributionModel: conversionAction.attributionModel,
          },
        },
      },
    };
  });
}

export function buildCreateCustomConversionGoalOperations(
  input: CreateCustomConversionGoalsInput
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.customConversionGoals,
    "At least one custom conversion goal is required."
  );

  const seenNames = new Set<string>();

  return input.customConversionGoals.map((goal, goalIndex) => {
    const name = goal.name.trim();
    if (name.length === 0) {
      throw new Error(
        `customConversionGoals[${goalIndex}].name must not be empty.`
      );
    }
    if (seenNames.has(name)) {
      throw new Error(`duplicate custom conversion goal name: ${name}`);
    }
    seenNames.add(name);

    assertNonEmptyArray(
      goal.conversionActionIds,
      `customConversionGoals[${goalIndex}].conversionActionIds must not be empty.`
    );

    const seenConversionActionIds = new Set<string>();
    const conversionActions = goal.conversionActionIds.map(
      (conversionActionId, conversionActionIndex) => {
        const fieldName =
          `customConversionGoals[${goalIndex}].conversionActionIds` +
          `[${conversionActionIndex}]`;
        assertNumericId(conversionActionId, fieldName);

        if (seenConversionActionIds.has(conversionActionId)) {
          throw new Error(
            `duplicate conversionActionId in custom conversion goal ${name}: ${conversionActionId}`
          );
        }
        seenConversionActionIds.add(conversionActionId);

        return customerResourceName(
          customerId,
          "conversionActions",
          conversionActionId,
          fieldName
        );
      }
    );

    // Google Ads API v24 custom conversion goal create contract and guidance:
    // https://developers.google.com/google-ads/api/reference/rpc/v24/CustomConversionGoalOperation
    // https://developers.google.com/google-ads/api/docs/conversions/goals/campaign-goals
    return {
      customConversionGoalOperation: {
        create: { conversionActions, name },
      },
    };
  });
}

export function buildUpdateCustomConversionGoalOperations(
  input: UpdateCustomConversionGoalsInput
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.customConversionGoals,
    "At least one custom conversion goal update is required."
  );

  const seenGoalIds = new Set<string>();
  const seenNames = new Set<string>();

  return input.customConversionGoals.map((goal, goalIndex) => {
    const goalIdField = `customConversionGoals[${goalIndex}].customConversionGoalId`;
    assertNumericId(goal.customConversionGoalId, goalIdField);
    if (seenGoalIds.has(goal.customConversionGoalId)) {
      throw new Error(
        `duplicate customConversionGoalId: ${goal.customConversionGoalId}`
      );
    }
    seenGoalIds.add(goal.customConversionGoalId);

    const update: Record<string, unknown> = {
      resourceName: customerResourceName(
        customerId,
        "customConversionGoals",
        goal.customConversionGoalId,
        goalIdField
      ),
    };
    const fields: string[] = [];

    if (goal.name !== undefined) {
      const name = goal.name.trim();
      if (name.length === 0) {
        throw new Error(
          `customConversionGoals[${goalIndex}].name must not be empty.`
        );
      }
      if (seenNames.has(name)) {
        throw new Error(`duplicate custom conversion goal name: ${name}`);
      }
      seenNames.add(name);
      update.name = name;
      fields.push("name");
    }

    if (goal.conversionActionIds !== undefined) {
      assertNonEmptyArray(
        goal.conversionActionIds,
        `customConversionGoals[${goalIndex}].conversionActionIds must not be empty.`
      );

      const seenConversionActionIds = new Set<string>();
      update.conversionActions = goal.conversionActionIds.map(
        (conversionActionId, conversionActionIndex) => {
          const fieldName =
            `customConversionGoals[${goalIndex}].conversionActionIds` +
            `[${conversionActionIndex}]`;
          assertNumericId(conversionActionId, fieldName);
          if (seenConversionActionIds.has(conversionActionId)) {
            throw new Error(
              `duplicate conversionActionId in custom conversion goal ${goal.customConversionGoalId}: ${conversionActionId}`
            );
          }
          seenConversionActionIds.add(conversionActionId);

          return customerResourceName(
            customerId,
            "conversionActions",
            conversionActionId,
            fieldName
          );
        }
      );
      fields.push("conversion_actions");
    }

    if (goal.status !== undefined) {
      assertCustomConversionGoalStatus(goal.status);
      update.status = goal.status;
      fields.push("status");
    }

    // Google Ads API v24 marks resource_name/id immutable and exposes
    // name, conversion_actions, and status for update through update_mask:
    // https://developers.google.com/google-ads/api/reference/rpc/v24/CustomConversionGoal
    // https://developers.google.com/google-ads/api/reference/rpc/v24/CustomConversionGoalOperation
    return {
      customConversionGoalOperation: {
        update,
        updateMask: updateMask(fields),
      },
    };
  });
}

export function buildUpdateConversionActionOperations(
  input: Pick<UpdateConversionActionsInput, "conversionActions" | "customerId">
): unknown[] {
  assertNonEmptyArray(
    input.conversionActions,
    "At least one conversion action update is required."
  );

  const seen = new Set<string>();

  return input.conversionActions.map((conversionAction) => {
    if (seen.has(conversionAction.conversionActionId)) {
      throw new Error(
        `duplicate conversionActionId: ${conversionAction.conversionActionId}`
      );
    }
    seen.add(conversionAction.conversionActionId);

    const update: Record<string, unknown> = {
      resourceName: customerResourceName(
        input.customerId,
        "conversionActions",
        conversionAction.conversionActionId,
        "conversionActionId"
      ),
    };
    const fields: string[] = [];

    if (conversionAction.name !== undefined) {
      const name = conversionAction.name.trim();
      if (name.length === 0) {
        throw new Error("name must not be empty.");
      }
      update.name = name;
      fields.push("name");
    }

    if (conversionAction.status !== undefined) {
      if (conversionAction.status !== "ENABLED") {
        throw new Error(
          "Conversion action status updates accept only ENABLED; remove an action with a remove operation."
        );
      }
      update.status = conversionAction.status;
      fields.push("status");
    }

    if (conversionAction.category !== undefined) {
      assertConversionActionCategory(conversionAction.category);
      update.category = conversionAction.category;
      fields.push("category");
    }

    if (conversionAction.primaryForGoal !== undefined) {
      update.primaryForGoal = conversionAction.primaryForGoal;
      fields.push("primary_for_goal");
    }

    if (conversionAction.countingType !== undefined) {
      assertCountingType(conversionAction.countingType);
      update.countingType = conversionAction.countingType;
      fields.push("counting_type");
    }

    const valueSettings: Record<string, unknown> = {};
    if (conversionAction.defaultValue !== undefined) {
      valueSettings.defaultValue = nonNegativeNumber(
        conversionAction.defaultValue,
        "defaultValue"
      );
      fields.push("value_settings.default_value");
    }
    if (conversionAction.defaultCurrencyCode !== undefined) {
      if (!/^[A-Z]{3}$/u.test(conversionAction.defaultCurrencyCode)) {
        throw new Error("defaultCurrencyCode must be an ISO 4217 code.");
      }
      valueSettings.defaultCurrencyCode = conversionAction.defaultCurrencyCode;
      fields.push("value_settings.default_currency_code");
    }
    if (conversionAction.alwaysUseDefaultValue !== undefined) {
      valueSettings.alwaysUseDefaultValue =
        conversionAction.alwaysUseDefaultValue;
      fields.push("value_settings.always_use_default_value");
    }
    if (Object.keys(valueSettings).length > 0) {
      update.valueSettings = valueSettings;
    }

    if (conversionAction.clickThroughLookbackWindowDays !== undefined) {
      update.clickThroughLookbackWindowDays = lookbackDays(
        conversionAction.clickThroughLookbackWindowDays,
        CLICK_THROUGH_LOOKBACK_MAX_DAYS,
        "clickThroughLookbackWindowDays"
      );
      fields.push("click_through_lookback_window_days");
    }

    if (conversionAction.viewThroughLookbackWindowDays !== undefined) {
      update.viewThroughLookbackWindowDays = lookbackDays(
        conversionAction.viewThroughLookbackWindowDays,
        VIEW_THROUGH_LOOKBACK_MAX_DAYS,
        "viewThroughLookbackWindowDays"
      );
      fields.push("view_through_lookback_window_days");
    }

    if (conversionAction.attributionModel !== undefined) {
      if (
        conversionAction.attributionModel !== "GOOGLE_ADS_LAST_CLICK" &&
        conversionAction.attributionModel !==
          "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN"
      ) {
        throw new Error(
          `Unsupported conversion action attributionModel: ${String(conversionAction.attributionModel)}`
        );
      }
      update.attributionModelSettings = {
        attributionModel: conversionAction.attributionModel,
      };
      fields.push("attribution_model_settings.attribution_model");
    }

    // Google Ads API v24 ConversionAction mutable fields; update_mask paths use
    // the proto names. include_in_conversions_metric is immutable on write.
    // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionAction
    return {
      conversionActionOperation: {
        update,
        updateMask: updateMask(fields),
      },
    };
  });
}

export function buildRemoveConversionActionOperations(
  input: Pick<
    RemoveConversionActionsInput,
    "conversionActionIds" | "customerId"
  >
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.conversionActionIds,
    "At least one conversion action removal is required."
  );
  const seen = new Set<string>();

  return input.conversionActionIds.map((conversionActionId) => {
    if (seen.has(conversionActionId)) {
      throw new Error(`duplicate conversionActionId: ${conversionActionId}`);
    }
    seen.add(conversionActionId);

    // v24 removes a conversion action by resource name; an update to REMOVED
    // fails with INVALID_ENUM_VALUE.
    // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionActionOperation
    return {
      conversionActionOperation: {
        remove: customerResourceName(
          customerId,
          "conversionActions",
          conversionActionId,
          "conversionActionId"
        ),
      },
    };
  });
}

export function buildUpdateConversionGoalCampaignConfigOperations(
  input: Pick<
    UpdateConversionGoalCampaignConfigsInput,
    "campaignConfigs" | "customerId"
  >
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.campaignConfigs,
    "At least one conversion goal campaign config update is required."
  );
  const seen = new Set<string>();

  return input.campaignConfigs.map((config) => {
    if (seen.has(config.campaignId)) {
      throw new Error(`duplicate campaignId: ${config.campaignId}`);
    }
    seen.add(config.campaignId);
    if (
      config.goalConfigLevel !== "CAMPAIGN" &&
      config.goalConfigLevel !== "CUSTOMER"
    ) {
      throw new Error(
        `Unsupported goalConfigLevel: ${String(config.goalConfigLevel)}`
      );
    }

    const update: Record<string, unknown> = {
      goalConfigLevel: config.goalConfigLevel,
      resourceName: customerResourceName(
        customerId,
        "conversionGoalCampaignConfigs",
        config.campaignId,
        "campaignId"
      ),
    };
    const fields = ["goal_config_level"];
    if (config.customConversionGoalId !== undefined) {
      if (config.goalConfigLevel !== "CAMPAIGN") {
        throw new Error(
          "customConversionGoalId requires goalConfigLevel CAMPAIGN."
        );
      }
      update.customConversionGoal = customerResourceName(
        customerId,
        "customConversionGoals",
        config.customConversionGoalId,
        "customConversionGoalId"
      );
      fields.push("custom_conversion_goal");
    }

    // Google Ads API v24 ConversionGoalCampaignConfig is update-only; CUSTOMER
    // returns the campaign to account goals and drops a custom goal.
    // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionGoalCampaignConfig
    return {
      conversionGoalCampaignConfigOperation: {
        update,
        updateMask: updateMask(fields),
      },
    };
  });
}

export function buildUpdateConversionGoalOperations(
  input: Pick<UpdateConversionGoalsInput, "conversionGoals" | "customerId">
): unknown[] {
  assertNonEmptyArray(
    input.conversionGoals,
    "At least one conversion goal update is required."
  );

  const customerId = normalizeAndAssertCustomerId(input.customerId);
  const seen = new Set<string>();

  return input.conversionGoals.map((goal) => {
    assertGoalDimension(goal.category, "category");
    assertGoalDimension(goal.origin, "origin");

    const resourceName =
      goal.scope === "customer"
        ? `customers/${customerId}/customerConversionGoals/${goal.category}~${goal.origin}`
        : campaignConversionGoalResourceName(customerId, goal);

    if (seen.has(resourceName)) {
      throw new Error(`duplicate conversion goal: ${resourceName}`);
    }
    seen.add(resourceName);

    const operationName =
      goal.scope === "customer"
        ? "customerConversionGoalOperation"
        : "campaignConversionGoalOperation";

    return {
      [operationName]: {
        update: {
          biddable: goal.biddable,
          resourceName,
        },
        updateMask: "biddable",
      },
    };
  });
}

export async function updateConversionActions(
  client: GoogleAdsClient,
  input: UpdateConversionActionsInput
) {
  assertValidateOnlyMode(input.mode, "updateConversionActions");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildUpdateConversionActionOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function removeConversionActions(
  client: GoogleAdsClient,
  input: RemoveConversionActionsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "removeConversionActions");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildRemoveConversionActionOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function updateConversionGoalCampaignConfigs(
  client: GoogleAdsClient,
  input: UpdateConversionGoalCampaignConfigsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "updateConversionGoalCampaignConfigs");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildUpdateConversionGoalCampaignConfigOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function createUploadClickConversionActions(
  client: GoogleAdsClient,
  input: CreateUploadClickConversionActionsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "createUploadClickConversionActions");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildCreateUploadClickConversionActionOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

/**
 * Validate-only: an applied create goes only through the approved Google Ads
 * Publisher (#2259), which prechecks the name and reads the tag back.
 */
export async function createWebpageConversionActions(
  client: GoogleAdsClient,
  input: CreateWebpageConversionActionsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "createWebpageConversionActions");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildCreateWebpageConversionActionOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function createCustomConversionGoals(
  client: GoogleAdsClient,
  input: CreateCustomConversionGoalsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "createCustomConversionGoals");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildCreateCustomConversionGoalOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function updateCustomConversionGoals(
  client: GoogleAdsClient,
  input: UpdateCustomConversionGoalsInput
): Promise<MutateResult> {
  assertValidateOnlyMode(input.mode, "updateCustomConversionGoals");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildUpdateCustomConversionGoalOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export async function updateConversionGoals(
  client: GoogleAdsClient,
  input: UpdateConversionGoalsInput
) {
  assertValidateOnlyMode(input.mode, "updateConversionGoals");

  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildUpdateConversionGoalOperations(input),
    partialFailure: input.partialFailure,
    validateOnly: true,
  });
}

export function normalizeConversionActionRow(
  row: unknown
): ConversionActionSummary {
  const conversionAction = asRecord(
    readFirst(asRecord(row), ["conversionAction", "conversion_action"])
  );
  const valueSettings = asRecord(
    readFirst(conversionAction, ["valueSettings", "value_settings"])
  );
  const attribution = asRecord(
    readFirst(conversionAction, [
      "attributionModelSettings",
      "attribution_model_settings",
    ])
  );
  const metrics = asRecord(asRecord(row).metrics);
  const tagSnippets = readFirst(conversionAction, [
    "tagSnippets",
    "tag_snippets",
  ]);

  return {
    alwaysUseDefaultValue: toBoolean(
      readFirst(valueSettings, [
        "alwaysUseDefaultValue",
        "always_use_default_value",
      ])
    ),
    attributionModel: toNullableString(
      readFirst(attribution, ["attributionModel", "attribution_model"])
    ),
    category: toStringValue(
      readFirst(conversionAction, ["category"]),
      "UNKNOWN"
    ),
    clickThroughLookbackWindowDays: toNullableNumber(
      readFirst(conversionAction, [
        "clickThroughLookbackWindowDays",
        "click_through_lookback_window_days",
      ])
    ),
    countingType: toNullableString(
      readFirst(conversionAction, ["countingType", "counting_type"])
    ),
    dataDrivenModelStatus: toNullableString(
      readFirst(attribution, [
        "dataDrivenModelStatus",
        "data_driven_model_status",
      ])
    ),
    defaultCurrencyCode: toNullableString(
      readFirst(valueSettings, ["defaultCurrencyCode", "default_currency_code"])
    ),
    defaultValue: toNullableNumber(
      readFirst(valueSettings, ["defaultValue", "default_value"])
    ),
    googleAnalytics4Settings: normalizeGa4Settings(
      readFirst(conversionAction, [
        "googleAnalytics4Settings",
        "google_analytics_4_settings",
      ])
    ),
    id: toStringValue(readFirst(conversionAction, ["id"]), ""),
    includeInConversionsMetric: toBoolean(
      readFirst(conversionAction, [
        "includeInConversionsMetric",
        "include_in_conversions_metric",
      ])
    ),
    lastConversionDate: toNullableString(
      readFirst(metrics, [
        "conversionLastConversionDate",
        "conversion_last_conversion_date",
      ])
    ),
    lastReceivedRequestDateTime: toNullableRequestDateTime(
      readFirst(metrics, [
        "conversionLastReceivedRequestDateTime",
        "conversion_last_received_request_date_time",
      ])
    ),
    name: toStringValue(readFirst(conversionAction, ["name"]), "Unknown"),
    origin: toStringValue(readFirst(conversionAction, ["origin"]), "UNKNOWN"),
    ownerCustomer: toNullableString(
      readFirst(conversionAction, ["ownerCustomer", "owner_customer"])
    ),
    primaryForGoal: toNullableBoolean(
      readFirst(conversionAction, ["primaryForGoal", "primary_for_goal"])
    ),
    resourceName: toStringValue(
      readFirst(conversionAction, ["resourceName", "resource_name"]),
      ""
    ),
    status: toStringValue(readFirst(conversionAction, ["status"]), "UNKNOWN"),
    ...(Array.isArray(tagSnippets) ? { tagSnippets } : {}),
    type: toStringValue(readFirst(conversionAction, ["type"]), "UNKNOWN"),
    viewThroughLookbackWindowDays: toNullableNumber(
      readFirst(conversionAction, [
        "viewThroughLookbackWindowDays",
        "view_through_lookback_window_days",
      ])
    ),
  };
}

export function normalizeConversionGoalCampaignConfigRow(
  row: unknown
): ConversionGoalCampaignConfigSummary {
  const record = asRecord(row);
  const campaign = asRecord(record.campaign);
  const config = asRecord(
    readFirst(record, [
      "conversionGoalCampaignConfig",
      "conversion_goal_campaign_config",
    ])
  );

  return {
    campaignId: toStringValue(readFirst(campaign, ["id"]), ""),
    campaignName: toNullableString(readFirst(campaign, ["name"])),
    campaignStatus: toStringValue(readFirst(campaign, ["status"]), "UNKNOWN"),
    customConversionGoal: toNullableString(
      readFirst(config, ["customConversionGoal", "custom_conversion_goal"])
    ),
    goalConfigLevel: toStringValue(
      readFirst(config, ["goalConfigLevel", "goal_config_level"]),
      "UNKNOWN"
    ),
    resourceName: toStringValue(
      readFirst(config, ["resourceName", "resource_name"]),
      ""
    ),
  };
}

export function normalizeCustomConversionGoalRow(
  row: unknown
): CustomConversionGoalSummary {
  const goal = asRecord(
    readFirst(asRecord(row), ["customConversionGoal", "custom_conversion_goal"])
  );
  const conversionActions = readFirst(goal, [
    "conversionActions",
    "conversion_actions",
  ]);

  return {
    conversionActions: Array.isArray(conversionActions)
      ? conversionActions.flatMap((value) => {
          const resourceName = toNullableString(value);
          return resourceName ? [resourceName] : [];
        })
      : [],
    id: toStringValue(readFirst(goal, ["id"]), ""),
    name: toStringValue(readFirst(goal, ["name"]), "Unknown"),
    resourceName: toStringValue(
      readFirst(goal, ["resourceName", "resource_name"]),
      ""
    ),
    status: toStringValue(readFirst(goal, ["status"]), "UNKNOWN"),
  };
}

export function normalizeConversionTrackingSettingRow(
  row: unknown
): ConversionTrackingSettingSummary {
  const customer = asRecord(asRecord(row).customer);
  const setting = asRecord(
    readFirst(customer, [
      "conversionTrackingSetting",
      "conversion_tracking_setting",
    ])
  );

  // The REST JSON mapping omits proto3 booleans that are false, so absent
  // booleans normalize to false rather than unknown.
  return {
    acceptedCustomerDataTerms: toBoolean(
      readFirst(setting, [
        "acceptedCustomerDataTerms",
        "accepted_customer_data_terms",
      ])
    ),
    autoTaggingEnabled: toBoolean(
      readFirst(customer, ["autoTaggingEnabled", "auto_tagging_enabled"])
    ),
    conversionTrackingId: toNullableString(
      readFirst(setting, ["conversionTrackingId", "conversion_tracking_id"])
    ),
    conversionTrackingStatus: toStringValue(
      readFirst(setting, [
        "conversionTrackingStatus",
        "conversion_tracking_status",
      ]),
      "UNKNOWN"
    ),
    crossAccountConversionTrackingId: toNullableString(
      readFirst(setting, [
        "crossAccountConversionTrackingId",
        "cross_account_conversion_tracking_id",
      ])
    ),
    currencyCode: toNullableString(
      readFirst(customer, ["currencyCode", "currency_code"])
    ),
    customerId: toStringValue(readFirst(customer, ["id"]), ""),
    enhancedConversionsForLeadsEnabled: toBoolean(
      readFirst(setting, [
        "enhancedConversionsForLeadsEnabled",
        "enhanced_conversions_for_leads_enabled",
      ])
    ),
    googleAdsConversionCustomer: toNullableString(
      readFirst(setting, [
        "googleAdsConversionCustomer",
        "google_ads_conversion_customer",
      ])
    ),
  };
}

export function normalizeProductLinkRow(row: unknown): ProductLinkSummary {
  const link = asRecord(
    readFirst(asRecord(row), ["productLink", "product_link"])
  );

  return {
    productLinkId: toStringValue(
      readFirst(link, ["productLinkId", "product_link_id"]),
      ""
    ),
    resourceName: toStringValue(
      readFirst(link, ["resourceName", "resource_name"]),
      ""
    ),
    type: toStringValue(readFirst(link, ["type"]), "UNKNOWN"),
  };
}

export function normalizeCustomerConversionGoalRow(
  row: unknown
): ConversionGoalSummary {
  const goal = asRecord(
    readFirst(asRecord(row), [
      "customerConversionGoal",
      "customer_conversion_goal",
    ])
  );

  return normalizeConversionGoal(goal, "customer", null, null);
}

export function normalizeCampaignConversionGoalRow(
  row: unknown
): ConversionGoalSummary {
  const record = asRecord(row);
  const campaign = asRecord(record.campaign);
  const goal = asRecord(
    readFirst(record, ["campaignConversionGoal", "campaign_conversion_goal"])
  );

  return normalizeConversionGoal(
    goal,
    "campaign",
    toNullableString(readFirst(campaign, ["id"])),
    toNullableString(readFirst(campaign, ["name"]))
  );
}

function campaignConversionGoalResourceName(
  customerId: string,
  goal: Extract<ConversionGoalBiddableUpdate, { scope: "campaign" }>
): string {
  assertNumericId(goal.campaignId, "campaignId");

  return `customers/${customerId}/campaignConversionGoals/${goal.campaignId}~${goal.category}~${goal.origin}`;
}

function conversionActionsQuery(input: {
  includeRemoved?: boolean;
  includeTagSnippets?: boolean;
  status?: ConversionActionStatus;
}): string {
  const { status } = input;
  if (status !== undefined) {
    assertConversionActionStatus(status);
  }

  let statusFilter = "WHERE conversion_action.status != 'REMOVED'";
  if (status) {
    statusFilter = `WHERE conversion_action.status = '${status}'`;
  } else if (input.includeRemoved) {
    statusFilter = "";
  }
  const tagSnippets = input.includeTagSnippets
    ? ",\n      conversion_action.tag_snippets"
    : "";

  // Google Ads API v24 ConversionAction fields and conversion_action metrics:
  // https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionAction
  // https://developers.google.com/google-ads/api/fields/v24/conversion_action
  return `
    SELECT
      conversion_action.resource_name,
      conversion_action.id,
      conversion_action.name,
      conversion_action.status,
      conversion_action.type,
      conversion_action.category,
      conversion_action.origin,
      conversion_action.primary_for_goal,
      conversion_action.counting_type,
      conversion_action.include_in_conversions_metric,
      conversion_action.attribution_model_settings.attribution_model,
      conversion_action.attribution_model_settings.data_driven_model_status,
      conversion_action.value_settings.default_value,
      conversion_action.value_settings.always_use_default_value,
      conversion_action.value_settings.default_currency_code,
      conversion_action.click_through_lookback_window_days,
      conversion_action.view_through_lookback_window_days,
      conversion_action.owner_customer,
      conversion_action.google_analytics_4_settings.property_id,
      conversion_action.google_analytics_4_settings.property_name,
      conversion_action.google_analytics_4_settings.event_name,
      metrics.conversion_last_conversion_date,
      metrics.conversion_last_received_request_date_time${tagSnippets}
    FROM conversion_action
    ${statusFilter}
    ORDER BY conversion_action.name
  `;
}

function customerConversionGoalsQuery(): string {
  return `
    SELECT
      customer_conversion_goal.resource_name,
      customer_conversion_goal.category,
      customer_conversion_goal.origin,
      customer_conversion_goal.biddable
    FROM customer_conversion_goal
    ORDER BY customer_conversion_goal.category, customer_conversion_goal.origin
  `;
}

function campaignConversionGoalsQuery(campaignId?: string): string {
  const campaignFilter = campaignId
    ? `WHERE campaign.id = ${normalizeCampaignId(campaignId)}`
    : "";

  return `
    SELECT
      campaign.id,
      campaign.name,
      campaign_conversion_goal.resource_name,
      campaign_conversion_goal.category,
      campaign_conversion_goal.origin,
      campaign_conversion_goal.biddable
    FROM campaign_conversion_goal
    ${campaignFilter}
    ORDER BY campaign.id, campaign_conversion_goal.category, campaign_conversion_goal.origin
  `;
}

function conversionGoalCampaignConfigsQuery(campaignId?: string): string {
  const campaignFilter = campaignId
    ? `AND campaign.id = ${normalizeCampaignId(campaignId)}`
    : "";

  // https://developers.google.com/google-ads/api/fields/v24/conversion_goal_campaign_config
  return `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      conversion_goal_campaign_config.resource_name,
      conversion_goal_campaign_config.goal_config_level,
      conversion_goal_campaign_config.custom_conversion_goal
    FROM conversion_goal_campaign_config
    WHERE campaign.status != 'REMOVED'
    ${campaignFilter}
    ORDER BY campaign.id
  `;
}

function normalizeGa4Settings(
  value: unknown
): ConversionActionGoogleAnalytics4Settings | null {
  const settings = asRecord(value);
  const ga4Settings = {
    eventName: toNullableString(
      readFirst(settings, ["eventName", "event_name"])
    ),
    propertyId: toNullableString(
      readFirst(settings, ["propertyId", "property_id"])
    ),
    propertyName: toNullableString(
      readFirst(settings, ["propertyName", "property_name"])
    ),
  };
  const hasSettings =
    ga4Settings.eventName !== null ||
    ga4Settings.propertyId !== null ||
    ga4Settings.propertyName !== null;

  return hasSettings ? ga4Settings : null;
}

// The API reports "never received" as the Unix epoch rendered in the account
// time zone (for example "1969-12-31 16:00:00"), so any pre-1971 value is
// treated as unset.
const EARLIEST_REAL_REQUEST_YEAR = 1971;

function toNullableRequestDateTime(value: unknown): string | null {
  const dateTime = toNullableString(value);
  if (!dateTime) {
    return null;
  }
  const year = Number(dateTime.slice(0, 4));

  return Number.isFinite(year) && year >= EARLIEST_REAL_REQUEST_YEAR
    ? dateTime
    : null;
}

function normalizeConversionGoal(
  goal: Record<string, unknown>,
  scope: ConversionGoalSummary["scope"],
  campaignId: string | null,
  campaignName: string | null
): ConversionGoalSummary {
  return {
    biddable: toBoolean(readFirst(goal, ["biddable"])),
    campaignId,
    campaignName,
    category: toStringValue(readFirst(goal, ["category"]), "UNKNOWN"),
    origin: toStringValue(readFirst(goal, ["origin"]), "UNKNOWN"),
    resourceName: toStringValue(
      readFirst(goal, ["resourceName", "resource_name"]),
      ""
    ),
    scope,
  };
}

function assertValidateOnlyMode(
  mode: WorkflowMode | undefined,
  operationName: string
): void {
  if (mode === "execute") {
    throw new Error(
      `${operationName} execute mode requires approval, conversion-goal baseline checks, and account policy guardrails; use validate mode until apply-mode guards are implemented.`
    );
  }
}

function assertConversionActionStatus(value: ConversionActionStatus): void {
  if (!(value === "ENABLED" || value === "HIDDEN" || value === "REMOVED")) {
    throw new Error(`Unsupported conversion action status: ${value}`);
  }
}

const CLICK_THROUGH_LOOKBACK_MAX_DAYS = 90;
const VIEW_THROUGH_LOOKBACK_MAX_DAYS = 30;

function lookbackDays(value: number, max: number, fieldName: string): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${fieldName} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function assertConversionActionCategory(value: string): void {
  if (!(CONVERSION_ACTION_CATEGORIES as readonly string[]).includes(value)) {
    throw new Error(`Unsupported conversion action category: ${value}`);
  }
}

function assertCountingType(value: ConversionActionCountingType): void {
  if (!(value === "MANY_PER_CLICK" || value === "ONE_PER_CLICK")) {
    throw new Error(`Unsupported conversion action countingType: ${value}`);
  }
}

function assertCustomConversionGoalStatus(
  value: CustomConversionGoalStatus
): void {
  if (!(value === "ENABLED" || value === "REMOVED")) {
    throw new Error(`Unsupported custom conversion goal status: ${value}`);
  }
}

function assertGoalDimension(value: string, fieldName: string): void {
  if (!/^[A-Z][A-Z0-9_]*$/u.test(value)) {
    throw new Error(
      `${fieldName} must be an upper-case Google Ads enum value.`
    );
  }
}

function normalizeCampaignId(campaignId: string): string {
  assertNumericId(campaignId, "campaignId");
  return campaignId;
}

function nonNegativeNumber(value: number, fieldName: string): number {
  if (!(Number.isFinite(value) && value >= 0)) {
    throw new Error(`${fieldName} must be a non-negative number.`);
  }

  return value;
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

function toBoolean(value: unknown): boolean {
  return value === true || value === "true";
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

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const numericValue = Number(value);

  return Number.isFinite(numericValue) ? numericValue : null;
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
