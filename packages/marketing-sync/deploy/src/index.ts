/**
 * Reference Deployment entry point for tests and tooling. The Worker itself
 * is `worker.ts`.
 */
import { providerDefinitions } from "@patronage/marketing-sync";
import { resolveProviderSet } from "@patronage/marketing-sync/providers";

import { providerSet } from "../provider-set.js";

export { supportedImageVersions as referenceDeploymentSupportedImageVersions } from "@patronage/marketing-sync";
export {
  CONTAINER_BINDINGS,
  containerImagePins,
  WRAPPER_VERSION,
} from "./container-pins.js";
export {
  advanceWatermark,
  DEFAULT_FINAL_DATA_LAG_DAYS,
  finalDataHorizon,
  planScheduledWindow,
  scheduleSettings,
  WatermarkRegressionError,
} from "@patronage/marketing-sync/schedule";
export { scheduleSchemaSql } from "./schedule-store.js";
export type {
  ScheduledWindowPlan,
  ScheduleReadMode,
  ScheduleSettings,
} from "@patronage/marketing-sync/schedule";
export {
  executeScheduledRun,
  ORPHANED_RUN_AFTER_MS,
  planScheduledTick,
} from "@patronage/marketing-sync/schedule";
export type {
  ScheduledRunOutcome,
  ScheduledRunRecord,
  ScheduledTickPlan,
  ScheduleStore,
  ScheduleTickRecord,
  ScheduleTrigger,
} from "@patronage/marketing-sync/schedule";

/**
 * The sources this deployment runs, in Provider Set order (ADR 0070
 * decision 7). A source the package registers but the set does not name is
 * not served here.
 */
export const referenceDeploymentProviders = resolveProviderSet(providerSet).map(
  ({ provider }) => ({
    displayName: providerDefinitions[provider].displayName,
    provider,
  })
);
