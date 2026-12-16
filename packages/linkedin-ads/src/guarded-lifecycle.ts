import { LinkedInAdsApiError } from "./internal/linkedin-ads-api-error.js";
import {
  LINKEDIN_CAMPAIGN_GROUP_CREATE_STATUSES,
  LINKEDIN_CAMPAIGN_GROUP_UPDATE_STATUSES,
  LINKEDIN_CAMPAIGN_READ_STATUSES,
  LINKEDIN_CREATIVE_INTENDED_STATUSES,
} from "./internal/types.js";
import type {
  CreateLinkedInCampaignInput,
  CreateLinkedInCampaignGroupInput,
  CreateLinkedInCreativeInput,
  LinkedInCampaign,
  LinkedInCampaignGroup,
  LinkedInCreative,
  LinkedInCampaignStatus,
  LinkedInCreativeIntendedStatus,
  LinkedInMoney,
  LinkedInImageUploadInput,
  UpdateLinkedInCampaignInput,
  UpdateLinkedInCampaignGroupInput,
  UpdateLinkedInCreativeInput,
} from "./internal/types.js";

export type LinkedInLifecyclePlan =
  | {
      kind: "campaign-group";
      operation: "create";
      input: CreateLinkedInCampaignGroupInput;
    }
  | {
      kind: "campaign-group";
      operation: "update";
      resourceId: string;
      input: UpdateLinkedInCampaignGroupInput;
    }
  | {
      kind: "campaign-group";
      operation: "delete";
      resourceId: string;
    }
  | {
      kind: "campaign";
      operation: "create";
      input: CreateLinkedInCampaignInput;
    }
  | {
      kind: "campaign";
      operation: "update";
      resourceId: string;
      input: UpdateLinkedInCampaignInput;
    }
  | {
      kind: "campaign";
      operation: "status";
      resourceId: string;
      input: { status: LinkedInCampaignStatus };
    }
  | {
      kind: "campaign";
      operation: "delete";
      resourceId: string;
    }
  | {
      kind: "creative";
      operation: "create";
      input: CreateLinkedInCreativeInput;
    }
  | {
      kind: "creative";
      operation: "update";
      resourceId: string;
      input: UpdateLinkedInCreativeInput;
    }
  | {
      kind: "creative";
      operation: "status";
      resourceId: string;
      input: { intendedStatus: LinkedInCreativeIntendedStatus };
    }
  | {
      kind: "creative";
      operation: "delete";
      resourceId: string;
    }
  | {
      kind: "asset";
      operation: "upload";
      resourceId: string;
      input: LinkedInImageUploadInput;
    }
  | {
      kind: "asset";
      operation: "read";
      resourceId: string;
    };

export interface LinkedInAssetSnapshot {
  id: string;
  status?: string;
}

export interface LinkedInLifecycleSnapshot {
  asset?: LinkedInAssetSnapshot;
  campaign?: LinkedInCampaign;
  campaignGroup?: LinkedInCampaignGroup;
  creative?: LinkedInCreative;
}

export interface LinkedInAmbiguousWrite<
  TSnapshot extends LinkedInLifecycleSnapshot = LinkedInLifecycleSnapshot,
> {
  error: unknown;
  plan: LinkedInLifecyclePlan;
  reconciliationError?: unknown;
  snapshot?: TSnapshot;
  status: "ambiguous";
}

export function buildLinkedInLifecyclePlan(
  plan: LinkedInLifecyclePlan
): LinkedInLifecyclePlan {
  if (!plan.kind || !plan.operation) {
    throw new Error(
      "LinkedIn lifecycle plans require a resource kind and operation."
    );
  }
  if (
    ["update", "delete", "status", "read", "upload"].includes(plan.operation) &&
    (!("resourceId" in plan) || !plan.resourceId?.trim())
  ) {
    throw new Error(
      `LinkedIn ${plan.kind} ${plan.operation} requires a resource ID.`
    );
  }
  validateLifecycleInput(plan);
  return plan;
}

export async function executeLinkedInGuardedWrite<
  TSnapshot extends LinkedInLifecycleSnapshot,
>(input: {
  execute: () => Promise<unknown>;
  isAmbiguousError?: (error: unknown) => boolean;
  plan: LinkedInLifecyclePlan;
  reconcile: () => Promise<TSnapshot | undefined>;
}): Promise<
  { result: unknown; status: "succeeded" } | LinkedInAmbiguousWrite<TSnapshot>
> {
  buildLinkedInLifecyclePlan(input.plan);
  try {
    return { result: await input.execute(), status: "succeeded" };
  } catch (error) {
    if (!(input.isAmbiguousError ?? isAmbiguousLinkedInWriteError)(error)) {
      throw error;
    }
    // A timeout may occur after LinkedIn accepted the write. Read-after-write
    // reconciliation is caller-owned because only the provider client knows
    // the correct resource finder and desired-state comparison.
    try {
      return {
        error,
        plan: input.plan,
        snapshot: await input.reconcile(),
        status: "ambiguous",
      };
    } catch (reconciliationError) {
      return {
        error,
        plan: input.plan,
        reconciliationError,
        status: "ambiguous",
      };
    }
  }
}

export function isAmbiguousLinkedInWriteError(error: unknown): boolean {
  if (error instanceof LinkedInAdsApiError) {
    return false;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    /connection|fetch failed|network|socket|timed? ?out/iu.test(error.message)
  );
}

export function isLinkedInLifecycleSnapshotMatching(
  plan: LinkedInLifecyclePlan,
  snapshot: LinkedInLifecycleSnapshot | undefined
): boolean {
  if (!snapshot) {
    return false;
  }
  if (plan.kind === "campaign" && snapshot.campaign) {
    return matchesDesiredInput(
      "input" in plan ? plan.input : undefined,
      snapshot.campaign
    );
  }
  if (plan.kind === "campaign-group" && snapshot.campaignGroup) {
    return matchesDesiredInput(
      "input" in plan ? plan.input : undefined,
      snapshot.campaignGroup
    );
  }
  if (plan.kind === "creative" && snapshot.creative) {
    return matchesDesiredInput(
      "input" in plan ? plan.input : undefined,
      snapshot.creative
    );
  }
  if (plan.kind === "asset" && snapshot.asset) {
    return plan.operation === "upload"
      ? snapshot.asset.id === plan.resourceId &&
          new Set(["AVAILABLE", "PROCESSING"]).has(snapshot.asset.status ?? "")
      : snapshot.asset.id === plan.resourceId;
  }
  return (
    plan.operation === "delete" &&
    snapshotForKind(plan.kind, snapshot) === undefined
  );
}

function validateLifecycleInput(plan: LinkedInLifecyclePlan): void {
  if (plan.operation === "delete" || plan.operation === "read") {
    return;
  }
  requireNonEmptyObject(plan.input, `${plan.kind} ${plan.operation}`);
  if (plan.kind === "campaign") {
    validateCampaignInput(plan);
    return;
  }
  if (plan.kind === "campaign-group") {
    validateCampaignGroupInput(plan);
    return;
  }
  if (plan.kind === "creative") {
    validateCreativeInput(plan);
    return;
  }
  if (plan.input.bytes.byteLength < 1) {
    throw new Error("LinkedIn asset upload bytes must not be empty.");
  }
  if (
    !new Set(["image/gif", "image/jpeg", "image/png"]).has(
      plan.input.contentType
    )
  ) {
    throw new Error("LinkedIn asset upload content type is invalid.");
  }
}

function validateCampaignInput(
  plan: Extract<
    LinkedInLifecyclePlan,
    { kind: "campaign"; operation: "create" | "status" | "update" }
  >
): void {
  if (plan.operation === "create") {
    requireNonEmptyString(plan.input.name, "campaign create name");
    requireNonEmptyString(
      plan.input.campaignGroup,
      "campaign create campaignGroup"
    );
  }
  if ("name" in plan.input) {
    validateOptionalName(plan.input);
  }
  if (
    "status" in plan.input &&
    plan.input.status !== undefined &&
    !new Set<string>(LINKEDIN_CAMPAIGN_READ_STATUSES).has(plan.input.status)
  ) {
    throw new Error("LinkedIn campaign status is invalid.");
  }
  if (plan.operation !== "status") {
    validateCampaignBudgetAndBid(plan.input);
  }
}

function validateCampaignGroupInput(
  plan: Extract<
    LinkedInLifecyclePlan,
    { kind: "campaign-group"; operation: "create" | "update" }
  >
): void {
  if (plan.operation === "create") {
    requireNonEmptyString(plan.input.name, "campaign-group create name");
  }
  validateOptionalName(plan.input);
  if (
    plan.input.status !== undefined &&
    !new Set<string>(
      plan.operation === "create"
        ? LINKEDIN_CAMPAIGN_GROUP_CREATE_STATUSES
        : LINKEDIN_CAMPAIGN_GROUP_UPDATE_STATUSES
    ).has(plan.input.status)
  ) {
    throw new Error(
      `LinkedIn campaign-group ${plan.operation} status is invalid.`
    );
  }
  validateCampaignBudgetAndBid(plan.input);
}

function validateCreativeInput(
  plan: Extract<
    LinkedInLifecyclePlan,
    { kind: "creative"; operation: "create" | "status" | "update" }
  >
): void {
  if (plan.operation === "create") {
    requireNonEmptyString(plan.input.campaign, "creative create campaign");
    if (!plan.input.reference?.trim() && !plan.input.content) {
      throw new Error(
        "LinkedIn creative create requires reference or content."
      );
    }
  }
  if ("name" in plan.input) {
    validateOptionalName(plan.input);
  }
  const intendedStatus =
    "intendedStatus" in plan.input ? plan.input.intendedStatus : undefined;
  if (
    intendedStatus !== undefined &&
    !new Set<string>(LINKEDIN_CREATIVE_INTENDED_STATUSES).has(intendedStatus)
  ) {
    throw new Error("LinkedIn creative intended status is invalid.");
  }
}

function validateOptionalName(input: { name?: string }): void {
  if (input.name !== undefined && !input.name.trim()) {
    throw new Error("LinkedIn lifecycle name must not be empty.");
  }
}

function requireNonEmptyObject(value: object, label: string): void {
  if (!value || typeof value !== "object" || Object.keys(value).length === 0) {
    throw new Error(`LinkedIn ${label} requires a non-empty input payload.`);
  }
}

function requireNonEmptyString(value: string, label: string): void {
  if (!value?.trim()) {
    throw new Error(`LinkedIn ${label} must not be empty.`);
  }
}

function snapshotForKind(
  kind: LinkedInLifecyclePlan["kind"],
  snapshot: LinkedInLifecycleSnapshot
): unknown {
  if (kind === "campaign") {
    return snapshot.campaign;
  }
  if (kind === "campaign-group") {
    return snapshot.campaignGroup;
  }
  if (kind === "creative") {
    return snapshot.creative;
  }
  return snapshot.asset;
}

function validateCampaignBudgetAndBid(
  input:
    | CreateLinkedInCampaignGroupInput
    | CreateLinkedInCampaignInput
    | UpdateLinkedInCampaignGroupInput
    | UpdateLinkedInCampaignInput
): void {
  for (const budget of [
    "dailyBudget" in input ? input.dailyBudget : undefined,
    "totalBudget" in input ? input.totalBudget : undefined,
    "unitCost" in input ? input.unitCost : undefined,
  ]) {
    if (
      budget &&
      (!Number.isFinite(Number(budget.amount)) ||
        Number(budget.amount) < 0 ||
        !budget.currencyCode.trim())
    ) {
      throw new Error(
        "LinkedIn campaign budgets and bids require non-negative numeric amounts and currency codes."
      );
    }
  }
  if (
    input.runSchedule &&
    input.runSchedule.end !== undefined &&
    input.runSchedule.end < (input.runSchedule.start ?? 0)
  ) {
    throw new Error("LinkedIn campaign run schedule must end after it starts.");
  }
}

function matchesDesiredInput(
  input: object | undefined,
  snapshot: object
): boolean {
  if (!input) {
    return false;
  }
  const snapshotRecord = snapshot as Record<string, unknown>;
  return Object.entries(input).every(
    ([key, value]) =>
      JSON.stringify(snapshotRecord[key]) === JSON.stringify(value)
  );
}

export type LinkedInLifecycleMoney = LinkedInMoney;
