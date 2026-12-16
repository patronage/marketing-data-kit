/**
 * The Ads Sync scheduler: watermark discipline and the scheduled tick.
 *
 * The Reference Deployment and the hosted multi-tenant runtime both plan
 * through this entry, each with its own `ScheduleStore`. Planning is shared;
 * where committed progress lives is the store's concern.
 */
export {
  advanceWatermark,
  DEFAULT_FINAL_DATA_LAG_DAYS,
  finalDataHorizon,
  planScheduledWindow,
  scheduleSettings,
  WatermarkRegressionError,
} from "./schedule-window.js";
export type {
  FinalDataHorizonInput,
  ScheduledWindowInput,
  ScheduledWindowPlan,
  ScheduleReadMode,
  ScheduleSettings,
  ScheduleSettingsInput,
} from "./schedule-window.js";
export {
  failInterruptedRun,
  failOrphanedRuns,
  findActiveRun,
  markRunStale,
} from "./schedule-runs.js";
export type { InterruptedRunOutcome } from "./schedule-runs.js";
export {
  executeScheduledRun,
  ORPHANED_RUN_AFTER_MS,
  planScheduledTick,
} from "./scheduled-run.js";
export type {
  ScheduledRunExecutor,
  ScheduledRunHooks,
  ScheduledRunOutcome,
  ScheduledRunRecord,
  ScheduledRunRow,
  ScheduledTickDependencies,
  ScheduledTickPlan,
  ScheduleStore,
  ScheduleTickRecord,
  ScheduleTrigger,
} from "./scheduled-run.js";
