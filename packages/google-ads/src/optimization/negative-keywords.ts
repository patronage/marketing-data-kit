import { fingerprintMutationPlan } from "@patronage/connector-lifecycle";

export type NegativeKeywordMatchType = "BROAD" | "EXACT" | "PHRASE";

export interface NegativeKeywordEvidenceWindow {
  endDate: string;
  startDate: string;
}

export interface NegativeKeywordMetrics {
  clicks: number | null;
  conversions: number | null;
  cost: number | null;
  impressions: number | null;
}

export interface NegativeKeywordIntentSignal {
  classification: "irrelevant" | "relevant" | "unknown";
  rationale: string;
  source: string;
}

export interface NegativeKeywordSearchTermObservation {
  adGroupId: string;
  adGroupName: string;
  campaignId: string;
  campaignName: string;
  destinationUrls: string[];
  evidenceId: string;
  intentSignals: NegativeKeywordIntentSignal[];
  metrics: NegativeKeywordMetrics;
  term: string;
}

export interface ExistingPositiveKeyword {
  adGroupId: string;
  campaignId: string;
  matchType: NegativeKeywordMatchType;
  status?: string;
  text: string;
}

export interface ExistingNegativeKeyword {
  adGroupId?: string | null;
  campaignId?: string | null;
  matchType: NegativeKeywordMatchType;
  /** The level the negative actually applies at (#1818). */
  scope: "account" | "ad-group" | "campaign" | "shared-set";
  status?: string;
  text: string;
}

export interface NegativeKeywordEvidenceCompleteness {
  intent: boolean;
  metrics: boolean;
  negativeCoverage: boolean;
  positiveCoverage: boolean;
  protectedTerms: boolean;
}

export interface NegativeKeywordAnalysisInput {
  completeness: NegativeKeywordEvidenceCompleteness;
  existingNegatives: ExistingNegativeKeyword[];
  existingPositives: ExistingPositiveKeyword[];
  /** The capability keys behind a false `completeness.negativeCoverage`, in the caller's own vocabulary (for example `campaign-negatives`, `shared-set-negatives`) (#1818). */
  missingNegativeCoverageScopes?: readonly string[];
  missionRelevantTerms: string[];
  observations: NegativeKeywordSearchTermObservation[];
  protectedTerms: string[];
  thresholds?: Partial<NegativeKeywordThresholds>;
  window: NegativeKeywordEvidenceWindow;
}

export interface NegativeKeywordThresholds {
  minClicks: number;
  minCost: number;
  minImpressions: number;
}

export type NegativeKeywordAnalysisCategory =
  | "abstention"
  | "eligible"
  | "kept"
  | "monitoring"
  | "protected";

export type NegativeKeywordSafetyCheckName =
  | "complete-evidence"
  | "consistent-intent"
  | "existing-negative-coverage"
  | "mission-relevance"
  | "no-conversions"
  | "positive-keyword-coverage"
  | "protected-term-coverage"
  | "sufficient-exposure";

export interface NegativeKeywordSafetyCheck {
  detail: string;
  name: NegativeKeywordSafetyCheckName;
  passed: boolean;
}

export interface NegativeKeywordAnalysisRecord {
  category: NegativeKeywordAnalysisCategory;
  confidence: "high" | "low" | "medium";
  destinationUrls: string[];
  evidenceIds: string[];
  evidenceWindow: NegativeKeywordEvidenceWindow;
  expectedEffect: string | null;
  fingerprint: string;
  intentSignals: NegativeKeywordIntentSignal[];
  matchType: "EXACT";
  metrics: NegativeKeywordMetrics;
  rationale: string;
  reasonCode:
    | "ALREADY_EXCLUDED"
    | "CONTRADICTORY_INTENT"
    | "HAS_CONVERSIONS"
    | "INCOMPLETE_EVIDENCE"
    | "IRRELEVANT_INTENT_WITH_EXPOSURE"
    | "MISSION_RELEVANT"
    | "POSITIVE_KEYWORD_COVERAGE"
    | "PROTECTED_TERM"
    | "RELEVANT_INTENT"
    | "SPARSE_EVIDENCE"
    | "UNKNOWN_INTENT";
  safetyChecks: NegativeKeywordSafetyCheck[];
  target: {
    adGroupId: string;
    adGroupName: string;
    campaignId: string;
    campaignName: string;
    scope: "ad-group";
  };
  term: string;
}

export interface NegativeKeywordAnalysisResult {
  abstentions: NegativeKeywordAnalysisRecord[];
  eligible: NegativeKeywordAnalysisRecord[];
  kept: NegativeKeywordAnalysisRecord[];
  monitoring: NegativeKeywordAnalysisRecord[];
  protected: NegativeKeywordAnalysisRecord[];
  records: NegativeKeywordAnalysisRecord[];
  thresholds: NegativeKeywordThresholds;
  window: NegativeKeywordEvidenceWindow;
}

const DEFAULT_THRESHOLDS: NegativeKeywordThresholds = {
  minClicks: 5,
  minCost: 10,
  minImpressions: 25,
};

function normalizedTokens(value: string): string[] {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function normalizedText(value: string): string {
  return normalizedTokens(value).join(" ");
}

/**
 * Applies Google Ads' lexical negative-keyword semantics: broad requires all
 * words in any order, phrase requires the same contiguous order, and exact
 * requires the whole term in the same order. Close variants are deliberately
 * not inferred for negatives.
 */
export function negativeKeywordMatchesSearchTerm(
  keyword: { matchType: NegativeKeywordMatchType; text: string },
  searchTerm: string
): boolean {
  const keywordTokens = normalizedTokens(keyword.text);
  const termTokens = normalizedTokens(searchTerm);
  if (keywordTokens.length === 0 || termTokens.length === 0) {
    return false;
  }
  if (keyword.matchType === "EXACT") {
    return keywordTokens.join(" ") === termTokens.join(" ");
  }
  if (keyword.matchType === "BROAD") {
    const terms = new Set(termTokens);
    return keywordTokens.every((token) => terms.has(token));
  }
  return termTokens.some((_, index) =>
    keywordTokens.every(
      (keywordToken, offset) => termTokens[index + offset] === keywordToken
    )
  );
}

function active(status?: string): boolean {
  return status?.toUpperCase() !== "REMOVED";
}

function positiveKeywordCovers(
  keyword: ExistingPositiveKeyword,
  observation: NegativeKeywordSearchTermObservation
): boolean {
  return (
    active(keyword.status) &&
    keyword.campaignId === observation.campaignId &&
    keyword.adGroupId === observation.adGroupId &&
    negativeKeywordMatchesSearchTerm(keyword, observation.term)
  );
}

function negativeAppliesToObservation(
  keyword: ExistingNegativeKeyword,
  observation: NegativeKeywordSearchTermObservation
): boolean {
  if (!active(keyword.status)) {
    return false;
  }
  // A negative-keyword shared set applies to every ad group of each campaign it is attached to, so it matches on campaign id exactly like a campaign negative; on… (#1818).
  if (
    (keyword.scope === "campaign" || keyword.scope === "shared-set") &&
    keyword.campaignId !== observation.campaignId
  ) {
    return false;
  }
  if (
    keyword.scope === "ad-group" &&
    (keyword.campaignId !== observation.campaignId ||
      keyword.adGroupId !== observation.adGroupId)
  ) {
    return false;
  }
  return negativeKeywordMatchesSearchTerm(keyword, observation.term);
}

function assertNonNegativeFinite(value: number, field: string): void {
  if (!(Number.isFinite(value) && value >= 0)) {
    throw new TypeError(`${field} must be a non-negative finite number.`);
  }
}

function resolvedThresholds(
  input: Partial<NegativeKeywordThresholds> | undefined
): NegativeKeywordThresholds {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...input };
  assertNonNegativeFinite(thresholds.minClicks, "thresholds.minClicks");
  assertNonNegativeFinite(thresholds.minCost, "thresholds.minCost");
  assertNonNegativeFinite(
    thresholds.minImpressions,
    "thresholds.minImpressions"
  );
  return thresholds;
}

interface ObservationGroup {
  observations: NegativeKeywordSearchTermObservation[];
  representative: NegativeKeywordSearchTermObservation;
}

function groupObservations(
  observations: NegativeKeywordSearchTermObservation[]
): ObservationGroup[] {
  const groups = new Map<string, NegativeKeywordSearchTermObservation[]>();
  for (const observation of observations) {
    const term = normalizedText(observation.term);
    if (!term) {
      throw new TypeError("Search term text is required.");
    }
    if (!(observation.campaignId && observation.adGroupId)) {
      throw new TypeError(
        "Search terms require campaign and ad-group context."
      );
    }
    const key = `${observation.campaignId}\u0000${observation.adGroupId}\u0000${term}`;
    const values = groups.get(key) ?? [];
    values.push(observation);
    groups.set(key, values);
  }
  return [...groups.values()].map((values) => ({
    observations: values,
    representative: values[0] as NegativeKeywordSearchTermObservation,
  }));
}

function aggregateMetric(
  observations: NegativeKeywordSearchTermObservation[],
  field: keyof NegativeKeywordMetrics
): number | null {
  const values = observations.map((item) => item.metrics[field]);
  if (values.some((value) => value === null)) {
    return null;
  }
  for (const value of values) {
    assertNonNegativeFinite(value as number, `metrics.${field}`);
  }
  return values.reduce<number>((total, value) => total + (value as number), 0);
}

function aggregateMetrics(
  observations: NegativeKeywordSearchTermObservation[]
): NegativeKeywordMetrics {
  return {
    clicks: aggregateMetric(observations, "clicks"),
    conversions: aggregateMetric(observations, "conversions"),
    cost: aggregateMetric(observations, "cost"),
    impressions: aggregateMetric(observations, "impressions"),
  };
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].toSorted();
}

function hasSufficientExposure(
  metrics: NegativeKeywordMetrics,
  thresholds: NegativeKeywordThresholds
): boolean {
  return (
    (metrics.clicks ?? 0) >= thresholds.minClicks ||
    (metrics.cost ?? 0) >= thresholds.minCost ||
    (metrics.impressions ?? 0) >= thresholds.minImpressions
  );
}

function incompleteEvidence(
  completeness: NegativeKeywordEvidenceCompleteness,
  metrics: NegativeKeywordMetrics,
  missingNegativeCoverageScopes?: readonly string[]
): string[] {
  const missing: string[] = [];
  for (const [capability, complete] of Object.entries(completeness)) {
    if (complete) {
      continue;
    }
    // #1818 acceptance: a missing negative scope must name itself.
    if (
      capability === "negativeCoverage" &&
      missingNegativeCoverageScopes !== undefined &&
      missingNegativeCoverageScopes.length > 0
    ) {
      missing.push(
        ...missingNegativeCoverageScopes.map(
          (scope) => `negativeCoverage:${scope}`
        )
      );
      continue;
    }
    missing.push(capability);
  }
  if (Object.values(metrics).some((value) => value === null)) {
    missing.push("termMetrics");
  }
  return missing.toSorted();
}

function check(
  name: NegativeKeywordSafetyCheckName,
  passed: boolean,
  detail: string
): NegativeKeywordSafetyCheck {
  return { detail, name, passed };
}

type AnalysisDecision = Pick<
  NegativeKeywordAnalysisRecord,
  "category" | "confidence" | "expectedEffect" | "rationale" | "reasonCode"
>;

function protectionDecision(input: {
  existingNegative?: ExistingNegativeKeyword;
  hasConversions: boolean;
  missionTerm?: string;
  missing: string[];
  positive?: ExistingPositiveKeyword;
  protectedTerm?: string;
}): AnalysisDecision | undefined {
  if (input.missing.length > 0) {
    return {
      category: "abstention",
      confidence: "low",
      expectedEffect: null,
      rationale: `Required negative-keyword evidence is incomplete: ${input.missing.join(", ")}.`,
      reasonCode: "INCOMPLETE_EVIDENCE",
    };
  }
  if (input.hasConversions) {
    return {
      category: "protected",
      confidence: "high",
      expectedEffect: null,
      rationale: "The search term converted during the evidence window.",
      reasonCode: "HAS_CONVERSIONS",
    };
  }
  if (input.protectedTerm) {
    return {
      category: "protected",
      confidence: "high",
      expectedEffect: null,
      rationale: `The search term contains protected language: ${input.protectedTerm}.`,
      reasonCode: "PROTECTED_TERM",
    };
  }
  if (input.missionTerm) {
    return {
      category: "protected",
      confidence: "high",
      expectedEffect: null,
      rationale: `The search term contains mission-relevant language: ${input.missionTerm}.`,
      reasonCode: "MISSION_RELEVANT",
    };
  }
  if (input.positive) {
    return {
      category: "protected",
      confidence: "high",
      expectedEffect: null,
      rationale: `Non-removed positive keyword coverage conflicts with exclusion: ${input.positive.text}.`,
      reasonCode: "POSITIVE_KEYWORD_COVERAGE",
    };
  }
  if (input.existingNegative) {
    return {
      category: "kept",
      confidence: "high",
      expectedEffect: null,
      rationale: `Existing ${input.existingNegative.scope} negative coverage already excludes this term.`,
      reasonCode: "ALREADY_EXCLUDED",
    };
  }
  return undefined;
}

function intentDecision(input: {
  contradictoryIntent: boolean;
  hasIrrelevantIntent: boolean;
  hasRelevantIntent: boolean;
  sufficientExposure: boolean;
}): AnalysisDecision {
  if (input.contradictoryIntent) {
    return {
      category: "monitoring",
      confidence: "low",
      expectedEffect: null,
      rationale:
        "Relevant and irrelevant intent evidence conflict; exclusion requires review.",
      reasonCode: "CONTRADICTORY_INTENT",
    };
  }
  if (input.hasRelevantIntent) {
    return {
      category: "kept",
      confidence: "high",
      expectedEffect: null,
      rationale: "Intent evidence identifies this term as relevant.",
      reasonCode: "RELEVANT_INTENT",
    };
  }
  if (!input.hasIrrelevantIntent) {
    return {
      category: "monitoring",
      confidence: "low",
      expectedEffect: null,
      rationale:
        "No reliable intent evidence supports a destructive exclusion.",
      reasonCode: "UNKNOWN_INTENT",
    };
  }
  if (input.sufficientExposure) {
    return {
      category: "eligible",
      confidence: "high",
      expectedEffect:
        "Prevent this exact query from serving in the target ad group while preserving broader query coverage.",
      rationale:
        "Consistent irrelevant intent has sufficient exposure, zero conversions, and no protection or existing coverage conflict.",
      reasonCode: "IRRELEVANT_INTENT_WITH_EXPOSURE",
    };
  }
  return {
    category: "monitoring",
    confidence: "medium",
    expectedEffect: null,
    rationale:
      "Irrelevant intent is present, but exposure is below the configured evidence thresholds.",
    reasonCode: "SPARSE_EVIDENCE",
  };
}

function intentCheckDetail(input: {
  contradictoryIntent: boolean;
  hasIrrelevantIntent: boolean;
}): string {
  if (input.contradictoryIntent) {
    return "Conflicting signals.";
  }
  return input.hasIrrelevantIntent
    ? "Consistently irrelevant."
    : "No irrelevant signal.";
}

async function analyzeGroup(input: {
  completeness: NegativeKeywordEvidenceCompleteness;
  existingNegatives: ExistingNegativeKeyword[];
  existingPositives: ExistingPositiveKeyword[];
  group: ObservationGroup;
  missingNegativeCoverageScopes?: readonly string[];
  missionRelevantTerms: string[];
  protectedTerms: string[];
  thresholds: NegativeKeywordThresholds;
  window: NegativeKeywordEvidenceWindow;
}): Promise<NegativeKeywordAnalysisRecord> {
  const { observations, representative } = input.group;
  const metrics = aggregateMetrics(observations);
  const intentSignals = observations.flatMap((item) => item.intentSignals);
  const hasRelevantIntent = intentSignals.some(
    (signal) => signal.classification === "relevant"
  );
  const hasIrrelevantIntent = intentSignals.some(
    (signal) => signal.classification === "irrelevant"
  );
  const contradictoryIntent = hasRelevantIntent && hasIrrelevantIntent;
  const missing = incompleteEvidence(
    input.completeness,
    metrics,
    input.missingNegativeCoverageScopes
  );
  const hasConversions = (metrics.conversions ?? 0) > 0;
  const protectedTerm = input.protectedTerms.find((term) =>
    negativeKeywordMatchesSearchTerm(
      { matchType: "PHRASE", text: term },
      representative.term
    )
  );
  const missionTerm = input.missionRelevantTerms.find((term) =>
    negativeKeywordMatchesSearchTerm(
      { matchType: "PHRASE", text: term },
      representative.term
    )
  );
  const positive = input.existingPositives.find((keyword) =>
    positiveKeywordCovers(keyword, representative)
  );
  const existingNegative = input.existingNegatives.find((keyword) =>
    negativeAppliesToObservation(keyword, representative)
  );
  const sufficientExposure = hasSufficientExposure(metrics, input.thresholds);

  const decision =
    protectionDecision({
      existingNegative,
      hasConversions,
      missionTerm,
      missing,
      positive,
      protectedTerm,
    }) ??
    intentDecision({
      contradictoryIntent,
      hasIrrelevantIntent,
      hasRelevantIntent,
      sufficientExposure,
    });

  const evidenceIds = uniqueSorted(observations.map((item) => item.evidenceId));
  const destinationUrls = uniqueSorted(
    observations.flatMap((item) => item.destinationUrls)
  );
  const safetyChecks = [
    check(
      "complete-evidence",
      missing.length === 0,
      missing.join(", ") || "Complete."
    ),
    check(
      "no-conversions",
      !hasConversions,
      `${metrics.conversions ?? "unknown"} conversions.`
    ),
    check(
      "protected-term-coverage",
      !protectedTerm,
      protectedTerm ?? "No conflict."
    ),
    check("mission-relevance", !missionTerm, missionTerm ?? "No conflict."),
    check(
      "positive-keyword-coverage",
      !positive,
      positive?.text ?? "No conflict."
    ),
    check(
      "existing-negative-coverage",
      !existingNegative,
      existingNegative
        ? `${existingNegative.scope}:${existingNegative.text}`
        : "Not covered."
    ),
    check(
      "consistent-intent",
      hasIrrelevantIntent && !contradictoryIntent,
      intentCheckDetail({ contradictoryIntent, hasIrrelevantIntent })
    ),
    check(
      "sufficient-exposure",
      sufficientExposure,
      sufficientExposure ? "Threshold met." : "Below thresholds."
    ),
  ];
  const fingerprint = await fingerprintMutationPlan({
    classificationInputs: {
      completeness: input.completeness,
      existingNegative: existingNegative
        ? {
            matchType: existingNegative.matchType,
            scope: existingNegative.scope,
            text: normalizedText(existingNegative.text),
          }
        : null,
      intentClassifications: intentSignals
        .map(({ classification }) => classification)
        .toSorted(),
      missionTerm: missionTerm ? normalizedText(missionTerm) : null,
      positive: positive
        ? {
            matchType: positive.matchType,
            text: normalizedText(positive.text),
          }
        : null,
      protectedTerm: protectedTerm ? normalizedText(protectedTerm) : null,
      thresholds: input.thresholds,
    },
    evidenceIds,
    matchType: "EXACT",
    metrics,
    operation: "add-negative-keyword",
    target: {
      adGroupId: representative.adGroupId,
      campaignId: representative.campaignId,
      scope: "ad-group",
    },
    term: normalizedText(representative.term),
    window: input.window,
  });
  return {
    ...decision,
    destinationUrls,
    evidenceIds,
    evidenceWindow: { ...input.window },
    fingerprint,
    intentSignals,
    matchType: "EXACT",
    metrics,
    safetyChecks,
    target: {
      adGroupId: representative.adGroupId,
      adGroupName: representative.adGroupName,
      campaignId: representative.campaignId,
      campaignName: representative.campaignName,
      scope: "ad-group",
    },
    term: normalizedText(representative.term),
  };
}

export async function analyzeNegativeKeywords(
  input: NegativeKeywordAnalysisInput
): Promise<NegativeKeywordAnalysisResult> {
  const thresholds = resolvedThresholds(input.thresholds);
  const records = await Promise.all(
    groupObservations(input.observations).map((group) =>
      analyzeGroup({
        completeness: input.completeness,
        existingNegatives: input.existingNegatives,
        existingPositives: input.existingPositives,
        group,
        missingNegativeCoverageScopes: input.missingNegativeCoverageScopes,
        missionRelevantTerms: input.missionRelevantTerms,
        protectedTerms: input.protectedTerms,
        thresholds,
        window: input.window,
      })
    )
  );
  records.sort((left, right) =>
    left.fingerprint.localeCompare(right.fingerprint)
  );
  const inCategory = (category: NegativeKeywordAnalysisCategory) =>
    records.filter((record) => record.category === category);
  return {
    abstentions: inCategory("abstention"),
    eligible: inCategory("eligible"),
    kept: inCategory("kept"),
    monitoring: inCategory("monitoring"),
    protected: inCategory("protected"),
    records,
    thresholds,
    window: { ...input.window },
  };
}
