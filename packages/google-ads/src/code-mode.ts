import { googleCodeModeReads } from "./code-mode-reads.js";
import type { GoogleReadMethod } from "./code-mode-reads.js";
import { googleCodeModeWrites } from "./code-mode-writes.js";
import type { GoogleWriteMethod } from "./code-mode-writes.js";
import {
  GoogleWriteError,
  REFUSAL_REASONS,
  googleProviderError,
  safeTrace,
  wasThrownBeforeSend,
} from "./internal/code-mode-errors.js";
import type { RefusalReason } from "./internal/code-mode-errors.js";
import { GoogleAdsRequestError } from "./rest/index.js";
import type { createGoogleAdsClient } from "./rest/index.js";

export type { GoogleCodeModeWriteContext } from "./code-mode-writes.js";

type ProviderError = ReturnType<typeof googleProviderError>;

interface GoogleFailureClass {
  code: string;
  inputMessage?: string;
  providerError?: ProviderError;
  providerRequestId?: string;
  /** The trace stays in the activity log only, never in a script result. */
  hideProviderRequestId?: true;
  refusal?: { reason: RefusalReason; message: string };
}

export function classifyGoogleCodeModeError(
  error: unknown
): GoogleFailureClass & { refusedObjectId?: string } {
  const refusedObjectId =
    error instanceof Error ? Reflect.get(error, "refusedObjectId") : undefined;
  const failure = withheldBeforeSend(classifyFailure(error), error);
  return typeof refusedObjectId === "string"
    ? { ...failure, refusedObjectId }
    : failure;
}

/**
 * A write's lookups run before it sends anything. Their traces are about
 * reads the caller never asked for, so they stay in the activity log only:
 * no step, providerError or catchable error names them (#3182).
 */
function withheldBeforeSend(
  failure: GoogleFailureClass,
  error: unknown
): GoogleFailureClass {
  if (!wasThrownBeforeSend(error)) {
    return failure;
  }
  // Only fixed diagnostics stay visible: Google's free text can repeat the
  // lookup's request id, in the header or the body (#3208).
  const { providerError, ...rest } = failure;
  const visible: ProviderError = { ...providerError };
  delete visible.requestId;
  delete visible.message;
  return {
    ...rest,
    ...(Object.keys(visible).length > 0 ? { providerError: visible } : {}),
    ...(failure.providerRequestId
      ? { hideProviderRequestId: true as const }
      : {}),
  };
}

function classifyFailure(error: unknown): GoogleFailureClass {
  if (error instanceof GoogleWriteError) {
    if (error.code === "invalid_input") {
      return { code: error.code, inputMessage: error.message };
    }
    const providerRequestId = safeTrace(error.providerRequestId);
    return {
      code: error.code,
      ...(providerRequestId ? { providerRequestId } : {}),
      ...(error.reason
        ? {
            refusal: {
              reason: error.reason,
              message: REFUSAL_REASONS[error.reason],
            },
          }
        : {}),
    };
  }
  if (!(error instanceof GoogleAdsRequestError)) {
    return { code: "connector_failed" };
  }
  // Google's own code, its kind, field path and request id, the HTTP status
  // and a bounded message (#3163). One trace per response: the header's
  // request id, else the GoogleAdsFailure's, after the ledger's safe-trace
  // rule; the step, providerError and activity all name the same one.
  const providerError = googleProviderError(error);
  const providerRequestId = providerError.requestId;
  const trace = providerRequestId ? { providerRequestId } : {};
  if (error.status === 401 || error.status === 403) {
    return { code: "provider_permission_denied", ...trace };
  }
  if (error.transient) {
    return { code: "provider_transient", ...trace };
  }
  return {
    code: "provider_refused",
    ...trace,
    ...(Object.keys(providerError).length > 0 ? { providerError } : {}),
  };
}

// The REST client has only raw transports and mutations. Expose typed report
// functions instead. A new client operation or report requires a decision.
type MethodName =
  | keyof ReturnType<typeof createGoogleAdsClient>
  | Extract<
      | keyof typeof import("./reports/index.js")
      | keyof typeof import("./research/index.js"),
      `get${string}`
    >;

type WriteName = keyof typeof googleCodeModeWrites;
type ReadName = keyof typeof googleCodeModeReads;

// Client and report methods each carry a decision; the Code Mode writes are
// Loop's own methods over `mutate`, which stays excluded as a raw transport.
// The typed reads replaced google_ads_report_run and google_ads_research_run
// (#3118, #3123).
export const googleCodeModeInventory: Readonly<
  Record<Exclude<MethodName, ReadName>, "excluded" | "write"> &
    Record<ReadName, GoogleReadMethod> &
    Record<WriteName, GoogleWriteMethod>
> = {
  ...googleCodeModeReads,
  ...googleCodeModeWrites,
  applyRecommendations: "write",
  dismissRecommendations: "write",
  endExperiment: "write",
  getAgeRangePerformance: "excluded",
  getAssetGroupProductGroupPerformance: "excluded",
  getAssetTopCombinations: "excluded",
  getCampaignLocationCriteria: "excluded",
  getCampaignNegativeKeywords: "excluded",
  getCampaignOptimizationScores: "excluded",
  getCampaignSearchTerms: "excluded",
  getChangeStatusChanges: "excluded",
  getClickDetails: "excluded",
  getConversionsByAction: "excluded",
  getCustomerNegativeKeywordCoverage: "excluded",
  getCustomerNegativeKeywords: "excluded",
  getCustomerOptimizationScore: "excluded",
  getDetailedSharedSetNegativeKeywords: "excluded",
  getGenderPerformance: "excluded",
  getIncomeRangePerformance: "excluded",
  getLocationCriterionPerformance: "excluded",
  getReachFrequencyPerformance: "excluded",
  getResponsiveSearchAdAssetPerformance: "excluded",
  getResponsiveSearchAdDiagnostics: "excluded",
  getSearchAdGroupInventory: "excluded",
  getSearchAdInventory: "excluded",
  getSearchCampaignLanguageCriteria: "excluded",
  getSearchCampaignLocationCriteria: "excluded",
  getSearchCampaignPerformance: "excluded",
  getSearchCampaignSettings: "excluded",
  getSearchKeywordInventory: "excluded",
  getSharedSetNegativeKeywords: "excluded",
  getTargetSpendBiddingStrategies: "excluded",
  graduateExperiment: "write",
  mutate: "excluded",
  mutateExperimentArms: "write",
  mutateExperiments: "write",
  promoteExperiment: "write",
  request: "excluded",
  scheduleExperiment: "write",
  search: "excluded",
  searchStream: "excluded",
};
