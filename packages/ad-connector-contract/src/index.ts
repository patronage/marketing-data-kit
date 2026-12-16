export type * from "./internal/types.js";
export {
  adSpecProblems,
  audienceProblems,
  bidProblems,
  budgetProblems,
  campaignSpecProblems,
  CORE_OBJECTIVES,
  editPatchProblems,
  isSpecRefusal,
  prepareAdsFor,
  prepareSpecFor,
  RELATIVE_STARTS,
  scheduleProblems,
  trackingProblems,
} from "./internal/spec.js";
export type { OmittedText, PreparedSpec } from "./internal/spec.js";
export {
  bidEffect,
  combineBudgets,
  combineSpend,
  computedSpendEffect,
  governingFromSpec,
  highestBid,
  inertSpendEffect,
  NOTHING_DELIVERS,
  sameGoverningSpend,
  spendEffectsEqual,
  unprovable,
} from "./internal/spend.js";
export {
  assertResumableReceipt,
  createAdActionPlan,
  reconcileAdActionSteps,
  refuse,
  runAdActionSteps,
  startAdActionReceipt,
} from "./internal/runner.js";
export type {
  AdActionStepDefinition,
  RunAdActionStepsInput,
} from "./internal/runner.js";
export { resolveSchedule } from "./internal/schedule.js";
export type { ResolvedSchedule } from "./internal/schedule.js";
