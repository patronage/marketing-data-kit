/* oxlint-disable eslint/complexity -- #2252 closed conversion-tracking kinds keep their precheck, guardrail and readback semantics visible side by side. */
import type { ConversionActionManualSetup } from "../conversion-tracking-plan-operations.js";
import type { GoogleAdsRow } from "../core/index.js";
import type { GoogleAdsMutationPlan } from "../mutation-plan.js";
import type { GoogleAdsClient, MutateResult } from "../rest/index.js";
import {
  conversionTagFromSnippets,
  createdConversionActionFollowUps,
} from "./conversion-follow-ups.js";
import type {
  ConversionTagReference,
  ManualFollowUp,
} from "./conversion-follow-ups.js";
import {
  buildCreateCustomConversionGoalOperations,
  buildCreateWebpageConversionActionOperations,
  buildRemoveConversionActionOperations,
  buildUpdateConversionActionOperations,
  buildUpdateConversionGoalCampaignConfigOperations,
  buildUpdateConversionGoalOperations,
  buildUpdateCustomConversionGoalOperations,
  normalizeConversionActionRow,
  normalizeConversionGoalCampaignConfigRow,
  normalizeConversionTrackingSettingRow,
  normalizeCustomConversionGoalRow,
} from "./conversion-goals.js";
import type {
  ConversionActionUpdate,
  ConversionGoalBiddableUpdate,
  ConversionGoalCampaignConfigUpdate,
  CustomConversionGoalCreate,
  CustomConversionGoalUpdate,
  WebpageConversionActionCreate,
} from "./conversion-goals.js";
import { buildUpdateCampaignBiddingOperations } from "./update-campaign-bidding.js";

/** One conversion action as the publisher expects to find it (#2252). */
export interface ConversionActionState {
  alwaysUseDefaultValue: boolean;
  attributionModel: string | null;
  category: string;
  clickThroughLookbackWindowDays: number | null;
  countingType: string | null;
  defaultCurrencyCode: string | null;
  defaultValue: number | null;
  id: string;
  /** `YYYY-MM-DD`; `null` when the action never recorded a conversion. */
  lastConversionDate: string | null;
  name: string;
  origin: string;
  primaryForGoal: boolean;
  status: string;
  type: string;
  viewThroughLookbackWindowDays: number | null;
}

/**
 * The conversion-goal state a conversion-tracking change is checked against:
 * captured as authenticated evidence before review, and re-read live before
 * validation and again before execution.
 */
export interface ConversionTrackingSnapshot {
  campaignBidding: {
    biddingStrategyType: string;
    campaignId: string;
    targetCpaMicros: number | null;
  }[];
  campaignConfigs: {
    campaignId: string;
    customConversionGoalId: string | null;
    goalConfigLevel: string;
  }[];
  campaignGoals: {
    biddable: boolean;
    campaignId: string;
    category: string;
    origin: string;
  }[];
  conversionActions: ConversionActionState[];
  customConversionGoals: {
    conversionActionIds: string[];
    id: string;
    name: string;
    status: string;
  }[];
  customerGoals: { biddable: boolean; category: string; origin: string }[];
}

interface ConversionTrackingPlanBase {
  /** Ad Grants guardrails apply to `grant`. */
  accountType: "grant" | "standard";
  candidateId: string;
  customerId: string;
}

/**
 * #2259: a WEBPAGE conversion action create. Its expected state is "no
 * non-removed action has this name"; an action already present with the
 * approved configuration is the applied state.
 */
interface ConversionActionCreatePlan extends ConversionTrackingPlanBase {
  create: WebpageConversionActionCreate;
  kind: "conversion-action-create";
}

interface ConversionActionUpdatePlan extends ConversionTrackingPlanBase {
  expected: ConversionActionState;
  kind: "conversion-action-update";
  update: ConversionActionUpdate;
}

interface ConversionActionRemovePlan extends ConversionTrackingPlanBase {
  expected: ConversionActionState;
  kind: "conversion-action-remove";
}

interface ConversionGoalBiddablePlan extends ConversionTrackingPlanBase {
  expectedBiddable: boolean;
  goal: ConversionGoalBiddableUpdate;
  kind: "conversion-goal-biddable-update";
}

interface ConversionGoalCampaignConfigPlan extends ConversionTrackingPlanBase {
  expected: { customConversionGoalId: string | null; goalConfigLevel: string };
  kind: "conversion-goal-campaign-config-update";
  update: ConversionGoalCampaignConfigUpdate;
}

interface CustomConversionGoalCreatePlan extends ConversionTrackingPlanBase {
  create: CustomConversionGoalCreate;
  kind: "custom-conversion-goal-create";
}

interface CustomConversionGoalUpdatePlan extends ConversionTrackingPlanBase {
  expected: { conversionActionIds: string[]; name: string; status: string };
  kind: "custom-conversion-goal-update";
  update: CustomConversionGoalUpdate;
}

interface CampaignMaximizeConversionsPlan extends ConversionTrackingPlanBase {
  campaignId: string;
  expected: { biddingStrategyType: string; targetCpaMicros: number | null };
  kind: "campaign-maximize-conversions-switch";
  /** Optional target CPA; absent switches with no target. */
  targetCpaMicros?: number;
}

/** Authenticated expected state for one conversion-tracking plan kind. */
export type ConversionTrackingMutationPlan =
  | CampaignMaximizeConversionsPlan
  | ConversionActionCreatePlan
  | ConversionActionRemovePlan
  | ConversionActionUpdatePlan
  | ConversionGoalBiddablePlan
  | ConversionGoalCampaignConfigPlan
  | CustomConversionGoalCreatePlan
  | CustomConversionGoalUpdatePlan;

/** The approved plan kind each expected-state kind must be bound to. */
export const CONVERSION_TRACKING_PLAN_KINDS = {
  "campaign-maximize-conversions-switch":
    "switch-campaign-to-maximize-conversions",
  "conversion-action-create": "create-conversion-action",
  "conversion-action-remove": "remove-conversion-action",
  "conversion-action-update": "update-conversion-action",
  "conversion-goal-biddable-update": "update-conversion-goal",
  "conversion-goal-campaign-config-update":
    "update-conversion-goal-campaign-config",
  "custom-conversion-goal-create": "create-custom-conversion-goal",
  "custom-conversion-goal-update": "update-custom-conversion-goal",
} as const satisfies Record<ConversionTrackingMutationPlan["kind"], string>;

export function isConversionTrackingMutationPlan(plan: {
  kind: string;
}): plan is ConversionTrackingMutationPlan {
  return Object.hasOwn(CONVERSION_TRACKING_PLAN_KINDS, plan.kind);
}

/** The exact provider operations; the approved plan must reproduce these. */
export function buildConversionTrackingMutationOperations(
  plan: ConversionTrackingMutationPlan
): unknown[] {
  const { customerId } = plan;
  switch (plan.kind) {
    case "conversion-action-create": {
      return buildCreateWebpageConversionActionOperations({
        conversionActions: [plan.create],
      });
    }
    case "conversion-action-update": {
      return buildUpdateConversionActionOperations({
        conversionActions: [plan.update],
        customerId,
      });
    }
    case "conversion-action-remove": {
      return buildRemoveConversionActionOperations({
        conversionActionIds: [plan.expected.id],
        customerId,
      });
    }
    case "conversion-goal-biddable-update": {
      return buildUpdateConversionGoalOperations({
        conversionGoals: [plan.goal],
        customerId,
      });
    }
    case "conversion-goal-campaign-config-update": {
      return buildUpdateConversionGoalCampaignConfigOperations({
        campaignConfigs: [plan.update],
        customerId,
      });
    }
    case "custom-conversion-goal-create": {
      return buildCreateCustomConversionGoalOperations({
        customConversionGoals: [plan.create],
        customerId,
      });
    }
    case "custom-conversion-goal-update": {
      return buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [plan.update],
        customerId,
      });
    }
    case "campaign-maximize-conversions-switch": {
      return buildUpdateCampaignBiddingOperations({
        campaignBidding: [
          plan.targetCpaMicros === undefined
            ? {
                campaignId: plan.campaignId,
                strategyType: "MAXIMIZE_CONVERSIONS",
              }
            : {
                campaignId: plan.campaignId,
                strategyType: "MAXIMIZE_CONVERSIONS",
                targetCpaMicros: plan.targetCpaMicros,
              },
        ],
        customerId,
      });
    }
    default: {
      throw new Error("Unsupported conversion tracking mutation plan.");
    }
  }
}

const GRANT_SECONDARY_CATEGORIES = new Set(["DEFAULT", "ENGAGEMENT"]);
/** Matches the #2250 compliance check: a primary action converted in 30 days. */
const RECENT_CONVERSION_DAYS = 30;
const DAY_MS = 86_400_000;

function enabledPrimary(action: ConversionActionState): boolean {
  return action.status === "ENABLED" && action.primaryForGoal;
}

function grantRestricted(action: ConversionActionState): boolean {
  return (
    enabledPrimary(action) && GRANT_SECONDARY_CATEGORIES.has(action.category)
  );
}

function updatedAction(
  action: ConversionActionState,
  update: ConversionActionUpdate
): ConversionActionState {
  return {
    ...action,
    ...(update.name === undefined ? {} : { name: update.name.trim() }),
    ...(update.status === undefined ? {} : { status: update.status }),
    ...(update.category === undefined ? {} : { category: update.category }),
    ...(update.primaryForGoal === undefined
      ? {}
      : { primaryForGoal: update.primaryForGoal }),
    ...(update.countingType === undefined
      ? {}
      : { countingType: update.countingType }),
    ...(update.defaultValue === undefined
      ? {}
      : { defaultValue: update.defaultValue }),
    ...(update.defaultCurrencyCode === undefined
      ? {}
      : { defaultCurrencyCode: update.defaultCurrencyCode }),
    ...(update.alwaysUseDefaultValue === undefined
      ? {}
      : { alwaysUseDefaultValue: update.alwaysUseDefaultValue }),
    ...(update.clickThroughLookbackWindowDays === undefined
      ? {}
      : {
          clickThroughLookbackWindowDays: update.clickThroughLookbackWindowDays,
        }),
    ...(update.viewThroughLookbackWindowDays === undefined
      ? {}
      : {
          viewThroughLookbackWindowDays: update.viewThroughLookbackWindowDays,
        }),
    ...(update.attributionModel === undefined
      ? {}
      : { attributionModel: update.attributionModel }),
  };
}

function actionById(
  snapshot: ConversionTrackingSnapshot,
  id: string
): ConversionActionState | undefined {
  return snapshot.conversionActions.find((action) => action.id === id);
}

function goalKey(value: { category: string; origin: string }): string {
  return `${value.category}~${value.origin}`;
}

function refuse(code: string, detail: string): never {
  throw new Error(`conversion-guardrail-${code}: ${detail}`);
}

/**
 * Deterministic account-policy guardrails (#2252), checked against authenticated
 * evidence before any provider call and against the live snapshot before
 * validation and execution. The Ad Grants rules follow
 * https://support.google.com/grants/answer/117827: low-value engagement
 * conversions stay out of "Conversions", conversion-based bidding needs
 * conversions, and an account keeps at least one primary action.
 */
export function assertConversionTrackingGuardrails(
  snapshot: ConversionTrackingSnapshot,
  plan: ConversionTrackingMutationPlan,
  asOf: Date = new Date()
): void {
  const grant = plan.accountType === "grant";
  const primaryActions = snapshot.conversionActions.filter(enabledPrimary);
  switch (plan.kind) {
    case "conversion-action-create": {
      // #2259: a created action obeys the same Ad Grants rule as an update.
      // Double counting against another primary action of the same goal is a
      // follow-up warning, not a refusal: the new action may replace an import.
      // A category whose goal is not biddable is not refused either: the
      // action still counts in Conversions, and goal biddability is its own
      // approved update-conversion-goal change.
      if (
        grant &&
        plan.create.primaryForGoal &&
        GRANT_SECONDARY_CATEGORIES.has(plan.create.category)
      ) {
        refuse(
          "grant-engagement-primary",
          `an Ad Grants account keeps ${plan.create.category} actions secondary`
        );
      }
      return;
    }
    case "conversion-action-update":
    case "conversion-action-remove": {
      const before = actionById(snapshot, plan.expected.id);
      if (!before) {
        refuse("unknown-conversion-action", plan.expected.id);
      }
      if (
        plan.kind === "conversion-action-update" &&
        before.type.startsWith("GOOGLE_ANALYTICS_4") &&
        (plan.update.countingType !== undefined ||
          plan.update.attributionModel !== undefined)
      ) {
        // validateOnly on a GA4-imported action returns IMMUTABLE_FIELD for both.
        refuse(
          "ga4-immutable-field",
          `${before.name} is imported from Google Analytics 4; change its counting and attribution there`
        );
      }
      const after =
        plan.kind === "conversion-action-remove"
          ? { ...before, status: "REMOVED" }
          : updatedAction(before, plan.update);
      if (grant && grantRestricted(after) && !grantRestricted(before)) {
        refuse(
          "grant-engagement-primary",
          `an Ad Grants account keeps ${after.category} actions secondary`
        );
      }
      if (
        enabledPrimary(before) &&
        !enabledPrimary(after) &&
        !primaryActions.some((action) => action.id !== before.id)
      ) {
        refuse(
          "last-primary-action",
          `${before.name} is the account's only enabled primary action`
        );
      }
      return;
    }
    case "conversion-goal-biddable-update": {
      const { goal } = plan;
      if (
        grant &&
        goal.biddable &&
        GRANT_SECONDARY_CATEGORIES.has(goal.category)
      ) {
        refuse(
          "grant-engagement-primary",
          `an Ad Grants account keeps ${goal.category} goals out of bidding`
        );
      }
      if (goal.biddable) {
        return;
      }
      const goals =
        goal.scope === "customer"
          ? snapshot.customerGoals
          : snapshot.campaignGoals.filter(
              (value) => value.campaignId === goal.campaignId
            );
      const primaryGoalKeys = new Set(primaryActions.map(goalKey));
      const biddablePrimary = (value: { category: string; origin: string }) =>
        primaryGoalKeys.has(goalKey(value));
      const before = goals.filter(
        (value) => value.biddable && biddablePrimary(value)
      );
      const after = before.filter((value) => goalKey(value) !== goalKey(goal));
      if (before.length > 0 && after.length === 0) {
        refuse(
          "last-biddable-goal",
          `${goalKey(goal)} is the last biddable goal with an enabled primary action`
        );
      }
      return;
    }
    case "conversion-goal-campaign-config-update": {
      const { customConversionGoalId } = plan.update;
      if (customConversionGoalId === undefined) {
        return;
      }
      const goal = snapshot.customConversionGoals.find(
        (value) => value.id === customConversionGoalId
      );
      if (!goal || goal.status !== "ENABLED") {
        refuse("custom-goal-unavailable", customConversionGoalId);
      }
      // A campaign bidding on a custom goal bids on every action in it.
      assertCustomGoalActions(snapshot, goal.conversionActionIds, grant);
      return;
    }
    case "custom-conversion-goal-create": {
      assertCustomGoalActions(snapshot, plan.create.conversionActionIds, grant);
      return;
    }
    case "custom-conversion-goal-update": {
      const { update } = plan;
      const live = snapshot.customConversionGoals.find(
        (value) => value.id === update.customConversionGoalId
      );
      if (!live) {
        refuse("custom-goal-unavailable", update.customConversionGoalId);
      }
      const status = update.status ?? live.status;
      if (status !== "REMOVED") {
        // The goal's resulting actions, including ones it already holds when
        // an update re-enables or renames it without restating them.
        assertCustomGoalActions(
          snapshot,
          update.conversionActionIds ?? live.conversionActionIds,
          grant
        );
      }
      if (
        update.status === "REMOVED" &&
        snapshot.campaignConfigs.some(
          (config) =>
            config.customConversionGoalId === update.customConversionGoalId
        )
      ) {
        refuse("custom-goal-in-use", update.customConversionGoalId);
      }
      return;
    }
    case "campaign-maximize-conversions-switch": {
      // Account time zones can lag UTC, so the window is 30 whole UTC days
      // before asOf's UTC date, compared with the `YYYY-MM-DD` last conversion.
      const cutoff = new Date(
        Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()) -
          RECENT_CONVERSION_DAYS * DAY_MS
      )
        .toISOString()
        .slice(0, 10);
      const biddable = campaignBiddableAction(snapshot, plan.campaignId);
      const converted = primaryActions.some(
        (action) =>
          action.lastConversionDate !== null &&
          action.lastConversionDate >= cutoff &&
          !(grant && GRANT_SECONDARY_CATEGORIES.has(action.category)) &&
          biddable(action)
      );
      if (!converted) {
        refuse(
          "no-recent-primary-conversion",
          `no enabled primary action this campaign bids on recorded a conversion since ${cutoff}`
        );
      }
      return;
    }
    default: {
      throw new Error("Unsupported conversion tracking mutation plan.");
    }
  }
}

function assertCustomGoalActions(
  snapshot: ConversionTrackingSnapshot,
  ids: string[],
  grant: boolean
): void {
  for (const id of ids) {
    const action = actionById(snapshot, id);
    if (!action || action.status === "REMOVED") {
      refuse("unknown-conversion-action", id);
    }
    if (grant && GRANT_SECONDARY_CATEGORIES.has(action.category)) {
      refuse(
        "grant-engagement-primary",
        `a custom goal bids on ${action.name} (${action.category}) regardless of primary status`
      );
    }
  }
}

/**
 * Whether the campaign's effective goals bid on an action: its custom goal's
 * actions when it has one, otherwise its biddable campaign goals. A campaign
 * with neither in the snapshot bids on nothing (fail closed).
 */
function campaignBiddableAction(
  snapshot: ConversionTrackingSnapshot,
  campaignId: string
): (action: ConversionActionState) => boolean {
  const config = snapshot.campaignConfigs.find(
    (value) => value.campaignId === campaignId
  );
  if (config?.goalConfigLevel === "CAMPAIGN" && config.customConversionGoalId) {
    const custom = snapshot.customConversionGoals.find(
      (value) =>
        value.id === config.customConversionGoalId && value.status === "ENABLED"
    );
    const ids = new Set(custom?.conversionActionIds);
    return (action) => ids.has(action.id);
  }
  const keys = new Set<string>();
  for (const goal of snapshot.campaignGoals) {
    if (goal.campaignId === campaignId && goal.biddable) {
      keys.add(goalKey(goal));
    }
  }
  return (action) => keys.has(goalKey(action));
}
type TargetStatus = "applied" | "expected" | "stale";

const ACTION_COMPARED_FIELDS = [
  "alwaysUseDefaultValue",
  "attributionModel",
  "category",
  "clickThroughLookbackWindowDays",
  "countingType",
  "defaultCurrencyCode",
  "defaultValue",
  "name",
  "primaryForGoal",
  "status",
  "type",
  "viewThroughLookbackWindowDays",
] as const satisfies (keyof ConversionActionState)[];

function sameAction(
  left: ConversionActionState,
  right: ConversionActionState
): boolean {
  return ACTION_COMPARED_FIELDS.every((field) => left[field] === right[field]);
}

/** Non-removed actions with this exact (trimmed) name. */
export function sameNameActions(
  snapshot: Pick<ConversionTrackingSnapshot, "conversionActions">,
  name: string
): ConversionActionState[] {
  const trimmed = name.trim();
  return snapshot.conversionActions.filter(
    (action) => action.name === trimmed && action.status !== "REMOVED"
  );
}

/** Whether a live action has exactly the approved create's configuration. */
function matchesCreate(
  action: ConversionActionState,
  create: WebpageConversionActionCreate
): boolean {
  return (
    action.type === "WEBPAGE" &&
    action.status === "ENABLED" &&
    action.category === create.category &&
    action.primaryForGoal === create.primaryForGoal &&
    action.countingType === create.countingType &&
    // The REST read can omit a zero value; a created 0 must still match.
    (action.defaultValue ?? 0) === create.defaultValue &&
    action.defaultCurrencyCode === create.defaultCurrencyCode &&
    action.alwaysUseDefaultValue === create.alwaysUseDefaultValue &&
    action.clickThroughLookbackWindowDays ===
      create.clickThroughLookbackWindowDays &&
    action.viewThroughLookbackWindowDays ===
      create.viewThroughLookbackWindowDays &&
    action.attributionModel === create.attributionModel
  );
}

function sameIds(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    [...left].toSorted().join(",") === [...right].toSorted().join(",")
  );
}

/**
 * Where the live target stands: already in the approved state (`applied`),
 * exactly as reviewed (`expected`), or changed since review (`stale`).
 */
export function conversionTrackingTargetStatus(
  snapshot: ConversionTrackingSnapshot,
  plan: ConversionTrackingMutationPlan
): TargetStatus {
  switch (plan.kind) {
    case "conversion-action-create": {
      const matches = sameNameActions(snapshot, plan.create.name);
      if (matches.length === 0) {
        return "expected";
      }
      const [only] = matches;
      return matches.length === 1 && only && matchesCreate(only, plan.create)
        ? "applied"
        : "stale";
    }
    case "conversion-action-update": {
      const live = actionById(snapshot, plan.expected.id);
      if (!live) {
        return "stale";
      }
      if (sameAction(live, updatedAction(live, plan.update))) {
        return "applied";
      }
      return sameAction(live, plan.expected) ? "expected" : "stale";
    }
    case "conversion-action-remove": {
      const live = actionById(snapshot, plan.expected.id);
      if (!live || live.status === "REMOVED") {
        return "applied";
      }
      return sameAction(live, plan.expected) ? "expected" : "stale";
    }
    case "conversion-goal-biddable-update": {
      const { goal } = plan;
      const live =
        goal.scope === "customer"
          ? snapshot.customerGoals.find(
              (value) => goalKey(value) === goalKey(goal)
            )
          : snapshot.campaignGoals.find(
              (value) =>
                value.campaignId === goal.campaignId &&
                goalKey(value) === goalKey(goal)
            );
      if (!live) {
        return "stale";
      }
      if (live.biddable === goal.biddable) {
        return "applied";
      }
      return live.biddable === plan.expectedBiddable ? "expected" : "stale";
    }
    case "conversion-goal-campaign-config-update": {
      const live = snapshot.campaignConfigs.find(
        (value) => value.campaignId === plan.update.campaignId
      );
      if (!live) {
        return "stale";
      }
      const desiredGoal =
        plan.update.goalConfigLevel === "CUSTOMER"
          ? null
          : (plan.update.customConversionGoalId ??
            plan.expected.customConversionGoalId);
      if (
        live.goalConfigLevel === plan.update.goalConfigLevel &&
        live.customConversionGoalId === desiredGoal
      ) {
        return "applied";
      }
      return live.goalConfigLevel === plan.expected.goalConfigLevel &&
        live.customConversionGoalId === plan.expected.customConversionGoalId
        ? "expected"
        : "stale";
    }
    case "custom-conversion-goal-create": {
      const name = plan.create.name.trim();
      const live = snapshot.customConversionGoals.filter(
        (value) => value.name === name && value.status !== "REMOVED"
      );
      if (live.length === 0) {
        return "expected";
      }
      return live.length === 1 &&
        live[0]?.status === "ENABLED" &&
        sameIds(live[0].conversionActionIds, plan.create.conversionActionIds)
        ? "applied"
        : "stale";
    }
    case "custom-conversion-goal-update": {
      const live = snapshot.customConversionGoals.find(
        (value) => value.id === plan.update.customConversionGoalId
      );
      if (!live) {
        return "stale";
      }
      const { update } = plan;
      const applied =
        (update.name === undefined || live.name === update.name.trim()) &&
        (update.status === undefined || live.status === update.status) &&
        (update.conversionActionIds === undefined ||
          sameIds(live.conversionActionIds, update.conversionActionIds));
      if (applied) {
        return "applied";
      }
      return live.name === plan.expected.name &&
        live.status === plan.expected.status &&
        sameIds(live.conversionActionIds, plan.expected.conversionActionIds)
        ? "expected"
        : "stale";
    }
    case "campaign-maximize-conversions-switch": {
      const live = snapshot.campaignBidding.find(
        (value) => value.campaignId === plan.campaignId
      );
      if (!live) {
        return "stale";
      }
      if (
        live.biddingStrategyType === "MAXIMIZE_CONVERSIONS" &&
        (live.targetCpaMicros ?? 0) === (plan.targetCpaMicros ?? 0)
      ) {
        return "applied";
      }
      return live.biddingStrategyType === plan.expected.biddingStrategyType &&
        (live.targetCpaMicros ?? 0) === (plan.expected.targetCpaMicros ?? 0)
        ? "expected"
        : "stale";
    }
    default: {
      throw new Error("Unsupported conversion tracking mutation plan.");
    }
  }
}

/** Provider rows and request ids observed while reading a snapshot. */
export interface ConversionTrackingRead {
  query: string;
  requestId: string;
  rows: GoogleAdsRow[];
}

async function searchOnce(
  client: GoogleAdsClient,
  customerId: string,
  query: string,
  reads: ConversionTrackingRead[]
): Promise<GoogleAdsRow[]> {
  const response = await client.search({ customerId, query });
  if (!response.requestId?.trim() || response.nextPageToken) {
    throw new Error(
      "Conversion tracking read lacks complete request evidence."
    );
  }
  reads.push({ query, requestId: response.requestId, rows: response.rows });
  return response.rows;
}

const CONVERSION_ACTION_STATE_QUERY = `SELECT conversion_action.resource_name, conversion_action.id, conversion_action.name, conversion_action.status, conversion_action.type, conversion_action.category, conversion_action.origin, conversion_action.primary_for_goal, conversion_action.counting_type, conversion_action.attribution_model_settings.attribution_model, conversion_action.value_settings.default_value, conversion_action.value_settings.always_use_default_value, conversion_action.value_settings.default_currency_code, conversion_action.click_through_lookback_window_days, conversion_action.view_through_lookback_window_days, metrics.conversion_last_conversion_date FROM conversion_action`;

function conversionActionState(row: unknown): ConversionActionState {
  const summary = normalizeConversionActionRow(row);
  return {
    alwaysUseDefaultValue: summary.alwaysUseDefaultValue,
    attributionModel: summary.attributionModel,
    category: summary.category,
    clickThroughLookbackWindowDays: summary.clickThroughLookbackWindowDays,
    countingType: summary.countingType,
    defaultCurrencyCode: summary.defaultCurrencyCode,
    defaultValue: summary.defaultValue,
    id: summary.id,
    lastConversionDate: summary.lastConversionDate,
    name: summary.name,
    origin: summary.origin,
    primaryForGoal: summary.primaryForGoal === true,
    status: summary.status,
    type: summary.type,
    viewThroughLookbackWindowDays: summary.viewThroughLookbackWindowDays,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readField(
  value: Record<string, unknown>,
  camel: string,
  snake: string
) {
  return camel in value ? value[camel] : value[snake];
}

function lastSegment(resourceName: unknown): string {
  return typeof resourceName === "string"
    ? (resourceName.split("/").at(-1) ?? "")
    : "";
}

function goalState(row: GoogleAdsRow, camel: string, snake: string) {
  const goal = record(readField(record(row), camel, snake));
  const [first, ...rest] = lastSegment(
    readField(goal, "resourceName", "resource_name")
  ).split("~");
  return {
    biddable: goal.biddable === true || goal.biddable === "true",
    campaignId: rest.length === 2 ? (first ?? "") : "",
    category: String(goal.category ?? ""),
    origin: String(goal.origin ?? ""),
  };
}

function configState(row: GoogleAdsRow) {
  const config = normalizeConversionGoalCampaignConfigRow(row);
  return {
    campaignId: lastSegment(config.resourceName),
    customConversionGoalId: config.customConversionGoal
      ? lastSegment(config.customConversionGoal)
      : null,
    goalConfigLevel: config.goalConfigLevel,
  };
}

function customGoalState(row: GoogleAdsRow) {
  const goal = normalizeCustomConversionGoalRow(row);
  return {
    conversionActionIds: goal.conversionActions.map(lastSegment),
    id: goal.id || lastSegment(goal.resourceName),
    name: goal.name,
    status: goal.status,
  };
}

function biddingState(row: GoogleAdsRow) {
  const campaign = record(record(row).campaign);
  const maximize = record(
    readField(campaign, "maximizeConversions", "maximize_conversions")
  );
  const target = Number(
    readField(maximize, "targetCpaMicros", "target_cpa_micros")
  );
  return {
    biddingStrategyType: String(
      readField(campaign, "biddingStrategyType", "bidding_strategy_type") ?? ""
    ),
    campaignId: String(campaign.id ?? lastSegment(campaign.resourceName)),
    targetCpaMicros: Number.isFinite(target) && target > 0 ? target : null,
  };
}

/**
 * Re-read only the conversion-goal state this plan kind and its guardrails
 * depend on. Every read carries a request id and fits one page.
 */
export async function readConversionTrackingSnapshot(
  client: GoogleAdsClient,
  plan: ConversionTrackingMutationPlan,
  reads: ConversionTrackingRead[] = []
): Promise<ConversionTrackingSnapshot> {
  const rowsFor = (query: string) =>
    searchOnce(client, plan.customerId, query, reads);
  const actionRows = await rowsFor(
    `${CONVERSION_ACTION_STATE_QUERY} WHERE conversion_action.status != 'REMOVED'`
  );
  const snapshot: ConversionTrackingSnapshot = {
    ...emptySnapshot(),
    conversionActions: actionRows.map(conversionActionState),
  };
  if (
    plan.kind === "conversion-goal-biddable-update" &&
    plan.goal.scope === "customer"
  ) {
    const goalRows = await rowsFor(
      "SELECT customer_conversion_goal.resource_name, customer_conversion_goal.category, customer_conversion_goal.origin, customer_conversion_goal.biddable FROM customer_conversion_goal"
    );
    snapshot.customerGoals = goalRows.map((row) => {
      const { biddable, category, origin } = goalState(
        row,
        "customerConversionGoal",
        "customer_conversion_goal"
      );
      return { biddable, category, origin };
    });
  }
  const goalCampaignId = campaignGoalScope(plan);
  if (goalCampaignId !== undefined) {
    assertDigits(goalCampaignId);
    const goalRows = await rowsFor(
      `SELECT campaign_conversion_goal.resource_name, campaign_conversion_goal.category, campaign_conversion_goal.origin, campaign_conversion_goal.biddable FROM campaign_conversion_goal WHERE campaign.id = ${goalCampaignId}`
    );
    snapshot.campaignGoals = goalRows.map((row) =>
      goalState(row, "campaignConversionGoal", "campaign_conversion_goal")
    );
  }
  if (
    plan.kind === "conversion-goal-campaign-config-update" ||
    plan.kind === "custom-conversion-goal-update" ||
    plan.kind === "campaign-maximize-conversions-switch"
  ) {
    const configRows = await rowsFor(
      "SELECT conversion_goal_campaign_config.resource_name, conversion_goal_campaign_config.goal_config_level, conversion_goal_campaign_config.custom_conversion_goal FROM conversion_goal_campaign_config"
    );
    snapshot.campaignConfigs = configRows.map(configState);
  }
  if (
    plan.kind === "conversion-goal-campaign-config-update" ||
    plan.kind === "custom-conversion-goal-create" ||
    plan.kind === "custom-conversion-goal-update" ||
    plan.kind === "campaign-maximize-conversions-switch"
  ) {
    const customGoalRows = await rowsFor(
      "SELECT custom_conversion_goal.resource_name, custom_conversion_goal.id, custom_conversion_goal.name, custom_conversion_goal.status, custom_conversion_goal.conversion_actions FROM custom_conversion_goal"
    );
    snapshot.customConversionGoals = customGoalRows.map(customGoalState);
  }
  if (plan.kind === "campaign-maximize-conversions-switch") {
    assertDigits(plan.campaignId);
    const campaignRows = await rowsFor(
      `SELECT campaign.resource_name, campaign.id, campaign.bidding_strategy_type, campaign.maximize_conversions.target_cpa_micros FROM campaign WHERE campaign.id = ${plan.campaignId}`
    );
    snapshot.campaignBidding = campaignRows.map(biddingState);
  }
  return snapshot;
}

/** The campaign whose goals this plan kind reads, if any. */
function campaignGoalScope(
  plan: ConversionTrackingMutationPlan
): string | undefined {
  if (plan.kind === "campaign-maximize-conversions-switch") {
    return plan.campaignId;
  }
  if (
    plan.kind === "conversion-goal-biddable-update" &&
    plan.goal.scope === "campaign"
  ) {
    return plan.goal.campaignId;
  }
  return undefined;
}

function assertDigits(value: string): void {
  if (!/^\d+$/u.test(value)) {
    throw new Error("Resource id must contain only digits.");
  }
}

/**
 * Precheck plus `validateOnly`: the live target must still be exactly as
 * reviewed and the live snapshot must pass every guardrail. There is no
 * execute mode; a success is evidence Google accepted the exact operations.
 */
export async function validateConversionTrackingPlan(
  client: GoogleAdsClient,
  plan: ConversionTrackingMutationPlan,
  asOf: Date = new Date()
): Promise<{ mutateResult: MutateResult }> {
  if ("mode" in plan) {
    throw new Error("Conversion tracking validation does not accept a mode.");
  }
  const snapshot = await readConversionTrackingSnapshot(client, plan);
  const status = conversionTrackingTargetStatus(snapshot, plan);
  if (status !== "expected") {
    throw new Error(
      status === "applied"
        ? "Conversion tracking target no longer matches review: already in the approved state."
        : "Conversion tracking target changed since review."
    );
  }
  assertConversionTrackingGuardrails(snapshot, plan, asOf);
  const mutateResult = await client.mutate({
    customerId: plan.customerId,
    operations: buildConversionTrackingMutationOperations(plan),
    partialFailure: false,
    validateOnly: true,
  });
  return { mutateResult };
}

/** Resource readback entry recorded on the receipt. */
export interface ConversionTrackingReadback {
  requestId: string;
  resourceName: string;
  result: unknown;
}

/**
 * Independent readback of the one resource the approved plan touched. It
 * re-reads the post-write snapshot and requires the target to be `applied`;
 * anything else throws, so the receipt stays unverified.
 */
export async function readAppliedConversionTrackingResources(
  client: GoogleAdsClient,
  approved: GoogleAdsMutationPlan,
  plan: ConversionTrackingMutationPlan,
  executed: MutateResult,
  resources: ConversionTrackingReadback[]
): Promise<CreatedConversionActionRead | undefined> {
  const [response] = executed.mutateOperationResponses;
  const result = Object.values(record(response))
    .map(record)
    .find((value) => typeof value.resourceName === "string");
  const resourceName = String(result?.resourceName ?? "");
  const { customerId } = approved.targetAccount;
  const expectedResource = expectedResourceName(plan);
  if (
    resourceName.split("/")[1] !== customerId ||
    (expectedResource instanceof RegExp
      ? !expectedResource.test(resourceName)
      : resourceName !== expectedResource)
  ) {
    throw new Error(
      "Mutation result resource does not match the approved operation."
    );
  }
  const reads: ConversionTrackingRead[] = [];
  let snapshot: ConversionTrackingSnapshot;
  if (plan.kind === "conversion-action-create") {
    // #2259: the created action must be the only non-removed action with the
    // approved name and configuration, and it must be the resource the
    // mutate returned. Its tag snippets are read by that resource name.
    const created = await readCreatedConversionAction(client, plan, reads);
    resources.push({
      requestId: reads.map((value) => value.requestId).join(","),
      resourceName,
      result: reads.flatMap((value) => value.rows),
    });
    if (created.resourceName !== resourceName) {
      throw new Error(
        "Created conversion action did not read back once with the approved configuration."
      );
    }
    return created;
  }
  if (plan.kind === "custom-conversion-goal-create") {
    const rows = await searchOnce(
      client,
      customerId,
      `SELECT custom_conversion_goal.resource_name, custom_conversion_goal.id, custom_conversion_goal.name, custom_conversion_goal.status, custom_conversion_goal.conversion_actions FROM custom_conversion_goal WHERE custom_conversion_goal.resource_name = '${resourceName}'`,
      reads
    );
    snapshot = {
      ...emptySnapshot(),
      customConversionGoals: rows.map(customGoalState),
    };
  } else if (plan.kind === "conversion-action-remove") {
    const rows = await searchOnce(
      client,
      customerId,
      `${CONVERSION_ACTION_STATE_QUERY} WHERE conversion_action.resource_name = '${resourceName}'`,
      reads
    );
    const removed = rows.map(conversionActionState);
    // A removed action still reads back by resource name; a missing row is
    // not proof of removal.
    if (removed.length !== 1 || removed[0]?.status !== "REMOVED") {
      resources.push({
        requestId: reads.map((value) => value.requestId).join(","),
        resourceName,
        result: rows,
      });
      throw new Error(
        "Removed conversion action did not read back as REMOVED."
      );
    }
    snapshot = { ...emptySnapshot(), conversionActions: removed };
  } else {
    snapshot = await readConversionTrackingSnapshot(client, plan, reads);
  }
  resources.push({
    requestId: reads.map((value) => value.requestId).join(","),
    resourceName,
    result: reads.flatMap((value) => value.rows),
  });
  if (conversionTrackingTargetStatus(snapshot, plan) !== "applied") {
    throw new Error("Applied conversion tracking state differs.");
  }
  return undefined;
}

type ConversionActionCreatePlanState = Extract<
  ConversionTrackingMutationPlan,
  { kind: "conversion-action-create" }
>;

const CONVERSION_ACTION_TAG_QUERY =
  "SELECT conversion_action.resource_name, conversion_action.id, conversion_action.tag_snippets FROM conversion_action";

/** #2259: where a create stands by name, with the matched action's tag. */
export interface CreatedConversionActionRead {
  /** The one non-removed action with the approved name and configuration. */
  action: ConversionActionState | null;
  /** Every non-removed action with the approved name. */
  matches: ConversionActionState[];
  resourceName: string | null;
  snapshot: ConversionTrackingSnapshot;
  tagSnippets: unknown[];
}

/**
 * Reads a create's target by name: the precheck, the read-back and the
 * reconciliation after an uncertain execute all use it, so a create is never
 * retried without first looking for the action it may already have made.
 */
export async function readCreatedConversionAction(
  client: GoogleAdsClient,
  plan: ConversionActionCreatePlanState,
  reads: ConversionTrackingRead[]
): Promise<CreatedConversionActionRead> {
  const snapshot = await readConversionTrackingSnapshot(client, plan, reads);
  const matches = sameNameActions(snapshot, plan.create.name);
  const [only] = matches;
  if (conversionTrackingTargetStatus(snapshot, plan) !== "applied" || !only) {
    return {
      action: null,
      matches,
      resourceName: null,
      snapshot,
      tagSnippets: [],
    };
  }
  assertDigits(only.id);
  const resourceName = `customers/${plan.customerId}/conversionActions/${only.id}`;
  const rows = await searchOnce(
    client,
    plan.customerId,
    `${CONVERSION_ACTION_TAG_QUERY} WHERE conversion_action.resource_name = '${resourceName}'`,
    reads
  );
  return {
    action: only,
    matches,
    resourceName,
    snapshot,
    tagSnippets: rows.flatMap(
      (row) => normalizeConversionActionRow(row).tagSnippets ?? []
    ),
  };
}

const TRACKING_SETTING_QUERY =
  "SELECT customer.conversion_tracking_setting.accepted_customer_data_terms, customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled FROM customer";

/**
 * #2259: the machine-readable tag reference and the deterministic manual
 * follow-ups for a created (or already-present) action, from the approved
 * manual setup and live reads. A failed setting read keeps its follow-ups
 * open rather than guessing they are done.
 */
export async function createdConversionActionOutcome(input: {
  client: GoogleAdsClient;
  created: CreatedConversionActionRead;
  manualSetup: ConversionActionManualSetup | undefined;
  plan: ConversionActionCreatePlanState;
  reads: ConversionTrackingRead[];
}): Promise<{
  conversionTag: ConversionTagReference | null;
  followUpReadRequestIds: string[];
  manualFollowUps: ManualFollowUp[];
}> {
  const { action, resourceName, snapshot } = input.created;
  if (!action || !resourceName) {
    throw new Error("A created conversion action outcome needs its action.");
  }
  const conversionTag = conversionTagFromSnippets({
    gtmEventName: input.manualSetup?.gtmEventName ?? null,
    resourceName,
    tagSnippets: input.created.tagSnippets,
  });
  let trackingSetting: {
    acceptedCustomerDataTerms: boolean;
    enhancedConversionsForLeadsEnabled: boolean;
  } | null = null;
  const followUpReadRequestIds: string[] = [];
  if ((input.manualSetup?.settings ?? []).length > 0) {
    try {
      const settingReads: ConversionTrackingRead[] = [];
      const [row] = await searchOnce(
        input.client,
        input.plan.customerId,
        TRACKING_SETTING_QUERY,
        settingReads
      );
      input.reads.push(...settingReads);
      followUpReadRequestIds.push(
        ...settingReads.map(({ requestId }) => requestId)
      );
      const setting = normalizeConversionTrackingSettingRow(row);
      trackingSetting = {
        acceptedCustomerDataTerms: setting.acceptedCustomerDataTerms,
        enhancedConversionsForLeadsEnabled:
          setting.enhancedConversionsForLeadsEnabled,
      };
    } catch {
      trackingSetting = null;
    }
  }
  return {
    conversionTag,
    followUpReadRequestIds,
    manualFollowUps: createdConversionActionFollowUps({
      manualSetup: input.manualSetup,
      state: {
        action: {
          category: action.category,
          id: action.id,
          name: action.name,
          origin: action.origin,
          primaryForGoal: action.primaryForGoal,
        },
        customerId: input.plan.customerId,
        // The state query has no ORDER BY; sort so the follow-up wording is
        // the same on every run.
        otherPrimaryActions: snapshot.conversionActions
          .flatMap((other) =>
            other.id !== action.id &&
            enabledPrimary(other) &&
            other.category === action.category &&
            other.origin === action.origin
              ? [{ id: other.id, name: other.name }]
              : []
          )
          .toSorted((left, right) =>
            left.id.localeCompare(right.id, "en", { numeric: true })
          ),
        tag: conversionTag,
        trackingSetting,
      },
    }),
  };
}

function emptySnapshot(): ConversionTrackingSnapshot {
  return {
    campaignBidding: [],
    campaignConfigs: [],
    campaignGoals: [],
    conversionActions: [],
    customConversionGoals: [],
    customerGoals: [],
  };
}

function expectedResourceName(
  plan: ConversionTrackingMutationPlan
): RegExp | string {
  const prefix = `customers/${plan.customerId}`;
  switch (plan.kind) {
    case "conversion-action-create": {
      return new RegExp(`^${prefix}/conversionActions/\\d+$`, "u");
    }
    case "conversion-action-update":
    case "conversion-action-remove": {
      return `${prefix}/conversionActions/${plan.expected.id}`;
    }
    case "conversion-goal-biddable-update": {
      return plan.goal.scope === "customer"
        ? `${prefix}/customerConversionGoals/${goalKey(plan.goal)}`
        : `${prefix}/campaignConversionGoals/${plan.goal.campaignId}~${goalKey(plan.goal)}`;
    }
    case "conversion-goal-campaign-config-update": {
      return `${prefix}/conversionGoalCampaignConfigs/${plan.update.campaignId}`;
    }
    case "custom-conversion-goal-create": {
      return new RegExp(`^${prefix}/customConversionGoals/\\d+$`, "u");
    }
    case "custom-conversion-goal-update": {
      return `${prefix}/customConversionGoals/${plan.update.customConversionGoalId}`;
    }
    case "campaign-maximize-conversions-switch": {
      return `${prefix}/campaigns/${plan.campaignId}`;
    }
    default: {
      throw new Error("Unsupported conversion tracking mutation plan.");
    }
  }
}
