/* oxlint-disable eslint/complexity, eslint/no-nested-ternary, unicorn/no-nested-ternary -- #2040 explicit closed provider union shares preflight and independent readback semantics. */
import * as lifecycle from "@patronage/connector-lifecycle";
import { assertVerifiedMutationReceipt } from "@patronage/connector-lifecycle";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";

import { GOOGLE_ADS_CONVERSION_TRACKING_OPERATION_KINDS } from "../conversion-tracking-plan-operations.js";
import type { GoogleAdsRow } from "../core/index.js";
import { assertGoogleAdsMutationPlanFingerprint } from "../mutation-plan.js";
import type {
  GoogleAdsMutationPlan,
  GoogleAdsMutationOperation,
} from "../mutation-plan.js";
import { negativeKeywordMatchesSearchTerm } from "../optimization/negative-keywords.js";
import { GoogleAdsRequestError } from "../rest/index.js";
import type { GoogleAdsClient, MutateResult } from "../rest/index.js";
import { buildAddKeywordsOperations } from "./add-keywords.js";
import type {
  ConversionTagReference,
  ManualFollowUp,
} from "./conversion-follow-ups.js";
import {
  CONVERSION_TRACKING_PLAN_KINDS,
  buildConversionTrackingMutationOperations,
  conversionTrackingTargetStatus,
  createdConversionActionOutcome,
  isConversionTrackingMutationPlan,
  readAppliedConversionTrackingResources,
  readConversionTrackingSnapshot,
  readCreatedConversionAction,
  validateConversionTrackingPlan,
} from "./conversion-tracking-mutations.js";
import type {
  ConversionTrackingMutationPlan,
  ConversionTrackingRead,
  CreatedConversionActionRead,
} from "./conversion-tracking-mutations.js";
import { buildCampaignNegativeKeywordOperations } from "./negative-keywords.js";
import { buildRemoveKeywordsOperations } from "./remove-keywords.js";
import type {
  ResponsiveSearchAdCopyUpdate,
  ResponsiveSearchAdTextAsset,
} from "./update-responsive-search-ads.js";
import { buildUpdateResponsiveSearchAdOperations } from "./update-responsive-search-ads.js";

export type SearchOptimizationKeywordMatchType = "BROAD" | "EXACT" | "PHRASE";

export interface SearchOptimizationEvidenceWindow {
  since: string;
  until: string;
}

interface SearchOptimizationPlanBase {
  candidateId: string;
  customerId: string;
}

interface SearchOptimizationKeywordTarget {
  adGroupId: string;
  campaignId: string;
  criterionId: string;
  expectedConversions: number;
  expectedMatchType: SearchOptimizationKeywordMatchType;
  expectedStatus: "ENABLED" | "PAUSED";
  expectedText: string;
  window: SearchOptimizationEvidenceWindow;
}

export interface ValidateResponsiveSearchAdPlan extends SearchOptimizationPlanBase {
  adGroupId: string;
  campaignId: string;
  expected: {
    descriptions: ResponsiveSearchAdTextAsset[];
    headlines: ResponsiveSearchAdTextAsset[];
    path1: string | null;
    path2: string | null;
    status: "ENABLED" | "PAUSED";
  };
  ensureEnabled?: boolean;
  kind: "responsive-search-ad-update";
  update: ResponsiveSearchAdCopyUpdate;
}

export interface ValidatePositiveKeywordRemovePlan
  extends SearchOptimizationPlanBase, SearchOptimizationKeywordTarget {
  kind: "positive-keyword-remove";
}

export interface ValidatePositiveKeywordPausePlan
  extends SearchOptimizationPlanBase, SearchOptimizationKeywordTarget {
  kind: "positive-keyword-pause";
}

export interface ValidatePositiveKeywordReplacePlan
  extends SearchOptimizationPlanBase, SearchOptimizationKeywordTarget {
  kind: "positive-keyword-replace";
  replacement: {
    matchType: SearchOptimizationKeywordMatchType;
    text: string;
  };
}

export interface ValidateSearchTermPromotionPlan extends SearchOptimizationPlanBase {
  adGroupId: string;
  campaignId: string;
  expectedConversions: number;
  kind: "search-term-promotion";
  keyword: {
    matchType: SearchOptimizationKeywordMatchType;
    text: string;
  };
  searchTerm: string;
  window: SearchOptimizationEvidenceWindow;
}

export interface ValidateCampaignNegativeKeywordPlan extends SearchOptimizationPlanBase {
  campaignId: string;
  expectedConversions: 0;
  kind: "campaign-negative-keyword-add";
  keyword: {
    matchType: "EXACT" | "PHRASE";
    text: string;
  };
  searchTerm: string;
  window: SearchOptimizationEvidenceWindow;
}

export interface ValidateAdGroupNegativeKeywordPlan extends SearchOptimizationPlanBase {
  adGroupId: string;
  campaignId: string;
  expectedConversions: 0;
  kind: "ad-group-negative-keyword-add";
  keyword: {
    matchType: "EXACT" | "PHRASE";
    text: string;
  };
  searchTerm: string;
  window: SearchOptimizationEvidenceWindow;
}

export type SearchOptimizationMutationPlan =
  | ValidateAdGroupNegativeKeywordPlan
  | ValidateCampaignNegativeKeywordPlan
  | ValidatePositiveKeywordPausePlan
  | ValidatePositiveKeywordRemovePlan
  | ValidatePositiveKeywordReplacePlan
  | ValidateResponsiveSearchAdPlan
  | ValidateSearchTermPromotionPlan;

export {
  assertConversionTrackingGuardrails,
  buildConversionTrackingMutationOperations,
  sameNameActions,
} from "./conversion-tracking-mutations.js";
export {
  createdConversionActionFollowUps,
  verifyManualFollowUp,
} from "./conversion-follow-ups.js";
export type {
  ConversionTagReference,
  ManualFollowUp,
  ManualFollowUpCheck,
  ManualFollowUpCode,
  ManualFollowUpVerification,
} from "./conversion-follow-ups.js";
export type {
  ConversionActionState,
  ConversionTrackingMutationPlan,
  ConversionTrackingSnapshot,
} from "./conversion-tracking-mutations.js";

/**
 * Authenticated expected state the publisher hands the executor: an optimizer
 * search change or a conversion-tracking change (#2252).
 */
export type GoogleAdsPublisherExpectedState =
  | ConversionTrackingMutationPlan
  | SearchOptimizationMutationPlan;

/**
 * The receipt the publisher records (#2259): the connector-lifecycle receipt
 * plus, for a conversion action create, the machine-readable tag reference,
 * the deterministic manual follow-ups and, after an uncertain execute, the
 * by-name read that decides whether the create happened.
 */
export type GoogleAdsPublisherReceipt = ConnectorMutationReceipt & {
  conversionTag?: ConversionTagReference | null;
  /** Request ids of the live reads the follow-ups were built from. */
  followUpReadRequestIds?: string[];
  manualFollowUps?: ManualFollowUp[];
  nameReadback?: {
    matches: { id: string; name: string; status: string }[];
    requestId: string;
    status: "found-approved" | "found-other" | "not-found" | "read-failed";
  };
};

export interface SearchOptimizationValidationResult {
  candidateId: string;
  kind: SearchOptimizationMutationPlan["kind"];
  mutateResult: MutateResult;
  validateOnly: true;
}

/**
 * Materializes one optimizer plan into its exact Google Ads batch-mutate
 * operations. Callers still need provider readback before execution; this
 * builder is the shared payload seam for that readback path and hosted plans.
 */
export function buildSearchOptimizationMutationOperations(
  plan: SearchOptimizationMutationPlan
): unknown[] {
  switch (plan.kind) {
    case "responsive-search-ad-update": {
      return [
        ...buildUpdateResponsiveSearchAdOperations({
          ads: [plan.update],
          customerId: plan.customerId,
        }),
        ...(plan.ensureEnabled
          ? [
              {
                adGroupAdOperation: {
                  update: {
                    resourceName: `customers/${plan.customerId}/adGroupAds/${plan.adGroupId}~${plan.update.adId}`,
                    status: "ENABLED",
                  },
                  updateMask: "status",
                },
              },
            ]
          : []),
      ];
    }
    case "positive-keyword-pause": {
      return [
        {
          adGroupCriterionOperation: {
            update: {
              resourceName: criterionResourceName(plan),
              status: "PAUSED",
            },
            updateMask: "status",
          },
        },
      ];
    }
    case "positive-keyword-remove": {
      return positiveKeywordRemoveOperations(plan);
    }
    case "positive-keyword-replace": {
      return [
        ...positiveKeywordRemoveOperations(plan),
        ...buildAddKeywordsOperations({
          adGroupId: plan.adGroupId,
          customerId: plan.customerId,
          keywords: [plan.replacement],
        }),
      ];
    }
    case "search-term-promotion": {
      return buildAddKeywordsOperations({
        adGroupId: plan.adGroupId,
        customerId: plan.customerId,
        keywords: [plan.keyword],
      });
    }
    case "campaign-negative-keyword-add": {
      return buildCampaignNegativeKeywordOperations({
        campaignId: plan.campaignId,
        customerId: plan.customerId,
        keywords: [plan.keyword],
      });
    }
    case "ad-group-negative-keyword-add": {
      return [
        {
          adGroupCriterionOperation: {
            create: {
              adGroup: `customers/${plan.customerId}/adGroups/${plan.adGroupId}`,
              keyword: plan.keyword,
              negative: true,
            },
          },
        },
      ];
    }
    default: {
      throw new Error("Unsupported search optimization mutation plan.");
    }
  }
}

interface KeywordState {
  adGroupId: string;
  adGroupStatus: string;
  campaignId: string;
  campaignChannelType: string;
  campaignStatus: string;
  conversions: number;
  criterionId: string;
  matchType: string;
  negative: boolean;
  status: string;
  text: string;
}

interface SearchTermState {
  adGroupId: string;
  adGroupStatus: string;
  campaignId: string;
  campaignChannelType: string;
  campaignStatus: string;
  conversions: number;
  searchTerm: string;
}

/**
 * Re-read one selected candidate's provider state and validate its exact write
 * shape. This interface deliberately has no execute mode: a successful result
 * is evidence that Google accepted `validateOnly`, never authorization or an
 * account change.
 */
export async function validateSearchOptimizationPlan(
  client: GoogleAdsClient,
  plan: SearchOptimizationMutationPlan
): Promise<SearchOptimizationValidationResult> {
  if ("mode" in plan) {
    throw new Error("Search optimization validation does not accept a mode.");
  }
  assertNonEmpty(plan.candidateId, "candidateId");
  assertNumericId(plan.customerId, "customerId");

  let operations: unknown[];

  switch (plan.kind) {
    case "responsive-search-ad-update": {
      operations = await validateResponsiveSearchAd(client, plan);
      break;
    }
    case "positive-keyword-remove": {
      operations = await validatePositiveKeywordMutation(
        client,
        plan,
        "remove"
      );
      break;
    }
    case "positive-keyword-pause": {
      operations = await validatePositiveKeywordMutation(client, plan, "pause");
      break;
    }
    case "positive-keyword-replace": {
      operations = await validatePositiveKeywordMutation(
        client,
        plan,
        "replace"
      );
      break;
    }
    case "search-term-promotion": {
      operations = await validateSearchTermPromotion(client, plan);
      break;
    }
    case "campaign-negative-keyword-add": {
      operations = await validateCampaignNegativeKeyword(client, plan);
      break;
    }
    case "ad-group-negative-keyword-add": {
      operations = await validateAdGroupNegativeKeyword(client, plan);
      break;
    }
    default: {
      throw new Error("Unsupported search optimization mutation plan.");
    }
  }

  operations = buildSearchOptimizationMutationOperations(plan);

  const mutateResult = await client.mutate({
    customerId: plan.customerId,
    operations,
    partialFailure: false,
    validateOnly: true,
  });

  return {
    candidateId: plan.candidateId,
    kind: plan.kind,
    mutateResult,
    validateOnly: true,
  };
}

function positiveKeywordRemoveOperations(
  plan: ValidatePositiveKeywordRemovePlan | ValidatePositiveKeywordReplacePlan
): unknown[] {
  return buildRemoveKeywordsOperations({
    criteria: [
      {
        adGroupId: plan.adGroupId,
        criterionId: plan.criterionId,
        matchType: plan.expectedMatchType,
        negative: false,
        text: plan.expectedText,
      },
    ],
    customerId: plan.customerId,
    expect: "positive",
  });
}

async function validateResponsiveSearchAd(
  client: GoogleAdsClient,
  plan: ValidateResponsiveSearchAdPlan
): Promise<unknown[]> {
  assertNumericId(plan.campaignId, "campaignId");
  assertNumericId(plan.adGroupId, "adGroupId");
  assertNumericId(plan.update.adId, "adId");

  const rows = await searchAllRows(
    client,
    plan.customerId,
    `SELECT campaign.id, campaign.status, campaign.advertising_channel_type, ad_group.id, ad_group.status, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad WHERE campaign.id = ${plan.campaignId} AND ad_group.id = ${plan.adGroupId} AND ad_group_ad.ad.id = ${plan.update.adId}`
  );
  const row = exactlyOne(rows, "responsive search ad");
  const campaign = record(row.campaign);
  const adGroup = record(read(row, "adGroup", "ad_group"));
  const adGroupAd = record(read(row, "adGroupAd", "ad_group_ad"));
  const ad = record(adGroupAd.ad);
  const rsa = record(read(ad, "responsiveSearchAd", "responsive_search_ad"));

  if (
    stringValue(campaign.id) !== plan.campaignId ||
    stringValue(adGroup.id) !== plan.adGroupId ||
    stringValue(ad.id) !== plan.update.adId
  ) {
    throw new Error("Responsive search ad readback returned the wrong target.");
  }
  assertSearchEntity(campaign, adGroup, adGroupAd);
  if (stringValue(ad.type) !== "RESPONSIVE_SEARCH_AD") {
    throw new Error("Target ad is not a responsive search ad.");
  }
  if (stringValue(adGroupAd.status) !== plan.expected.status) {
    throw new Error(
      "Responsive search ad status changed since proposal review."
    );
  }
  if (
    !textAssetsEqual(rsa.headlines, plan.expected.headlines) ||
    !textAssetsEqual(rsa.descriptions, plan.expected.descriptions) ||
    nullableString(rsa.path1) !== plan.expected.path1 ||
    nullableString(rsa.path2) !== plan.expected.path2
  ) {
    throw new Error("Responsive search ad copy changed since proposal review.");
  }

  return buildUpdateResponsiveSearchAdOperations({
    ads: [plan.update],
    customerId: plan.customerId,
  });
}

async function validatePositiveKeywordMutation(
  client: GoogleAdsClient,
  plan:
    | ValidatePositiveKeywordPausePlan
    | ValidatePositiveKeywordRemovePlan
    | ValidatePositiveKeywordReplacePlan,
  operation: "pause" | "remove" | "replace"
): Promise<unknown[]> {
  const state = await readExactPositiveKeyword(client, plan);
  if (state.conversions !== plan.expectedConversions) {
    throw new Error(
      "Positive keyword conversion evidence changed since proposal review."
    );
  }
  if (state.conversions > 0) {
    throw new Error(
      "Refusing a destructive change to a converted positive keyword."
    );
  }
  if (operation === "pause") {
    if (state.status !== "ENABLED") {
      throw new Error("Only an enabled positive keyword can be paused.");
    }
    return [
      {
        adGroupCriterionOperation: {
          update: {
            resourceName: criterionResourceName(plan),
            status: "PAUSED",
          },
          updateMask: "status",
        },
      },
    ];
  }

  const removeOperations = buildRemoveKeywordsOperations({
    criteria: [
      {
        adGroupId: plan.adGroupId,
        criterionId: plan.criterionId,
        matchType: plan.expectedMatchType,
        negative: false,
        text: plan.expectedText,
      },
    ],
    customerId: plan.customerId,
    expect: "positive",
  });
  if (operation === "remove") {
    return removeOperations;
  }
  if (plan.kind !== "positive-keyword-replace") {
    throw new Error("Positive keyword replacement plan is required.");
  }

  await assertNoKeywordConflict(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    plan.replacement.text,
    plan.replacement.matchType,
    plan.criterionId
  );
  return [
    ...removeOperations,
    ...buildAddKeywordsOperations({
      adGroupId: plan.adGroupId,
      customerId: plan.customerId,
      keywords: [plan.replacement],
    }),
  ];
}

async function readExactPositiveKeyword(
  client: GoogleAdsClient,
  plan:
    | ValidatePositiveKeywordPausePlan
    | ValidatePositiveKeywordRemovePlan
    | ValidatePositiveKeywordReplacePlan
): Promise<KeywordState> {
  assertKeywordTarget(plan);
  // Identity must not depend on a metrics row existing in the selected window:
  // a serving keyword with zero impressions still needs to be expressible.
  const identityRows = await readKeywordRows(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    undefined,
    plan.criterionId
  );
  const state = normalizeKeywordState(
    exactlyOne(identityRows, "positive keyword")
  );
  if (
    state.campaignId !== plan.campaignId ||
    state.adGroupId !== plan.adGroupId ||
    state.criterionId !== plan.criterionId
  ) {
    throw new Error("Positive keyword readback returned the wrong target.");
  }
  assertSearchKeywordState(state);
  if (
    state.text !== plan.expectedText.trim() ||
    state.matchType !== plan.expectedMatchType ||
    state.status !== plan.expectedStatus
  ) {
    throw new Error("Positive keyword identity changed since proposal review.");
  }
  const metricRows = await readKeywordRows(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    plan.window,
    plan.criterionId
  );
  if (metricRows.length > 1) {
    throw new Error(
      `Expected at most one positive keyword metrics row, received ${metricRows.length}.`
    );
  }
  const metrics = metricRows[0]
    ? normalizeKeywordState(metricRows[0])
    : undefined;
  if (
    metrics &&
    (metrics.campaignId !== state.campaignId ||
      metrics.adGroupId !== state.adGroupId ||
      metrics.criterionId !== state.criterionId)
  ) {
    throw new Error("Positive keyword metrics returned the wrong target.");
  }
  return { ...state, conversions: metrics?.conversions ?? 0 };
}

async function validateSearchTermPromotion(
  client: GoogleAdsClient,
  plan: ValidateSearchTermPromotionPlan
): Promise<unknown[]> {
  assertCampaignAndAdGroup(plan);
  assertWindow(plan.window);
  assertNonEmpty(plan.searchTerm, "searchTerm");
  assertNonEmpty(plan.keyword.text, "keyword.text");
  assertFiniteNonNegative(plan.expectedConversions, "expectedConversions");

  const rows = await readSearchTermRows(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    plan.window
  );
  const matches: SearchTermState[] = [];
  for (const row of rows) {
    const state = normalizeSearchTermState(row);
    if (normalizedText(state.searchTerm) === normalizedText(plan.searchTerm)) {
      matches.push(state);
    }
  }
  const state = exactlyOne(matches, "search term");
  if (
    state.campaignId !== plan.campaignId ||
    state.adGroupId !== plan.adGroupId
  ) {
    throw new Error("Search-term readback returned the wrong target.");
  }
  assertSearchCampaign(state.campaignChannelType, state.campaignStatus);
  if (state.conversions !== plan.expectedConversions) {
    throw new Error(
      "Search-term conversion evidence changed since proposal review."
    );
  }

  await assertNoKeywordConflict(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    plan.keyword.text,
    plan.keyword.matchType
  );
  return buildAddKeywordsOperations({
    adGroupId: plan.adGroupId,
    customerId: plan.customerId,
    keywords: [plan.keyword],
  });
}

async function validateCampaignNegativeKeyword(
  client: GoogleAdsClient,
  plan: ValidateCampaignNegativeKeywordPlan
): Promise<unknown[]> {
  assertNumericId(plan.campaignId, "campaignId");
  assertWindow(plan.window);
  assertNonEmpty(plan.searchTerm, "searchTerm");
  assertNonEmpty(plan.keyword.text, "keyword.text");

  const searchTermRows = await readSearchTermRows(
    client,
    plan.customerId,
    plan.campaignId,
    undefined,
    plan.window
  );
  const matchingTerms: SearchTermState[] = [];
  for (const row of searchTermRows) {
    const state = normalizeSearchTermState(row);
    if (normalizedText(state.searchTerm) === normalizedText(plan.searchTerm)) {
      matchingTerms.push(state);
    }
  }
  if (matchingTerms.length === 0) {
    throw new Error(
      "Campaign negative source search term is no longer present."
    );
  }
  for (const term of matchingTerms) {
    if (term.campaignId !== plan.campaignId) {
      throw new Error("Campaign negative readback returned the wrong target.");
    }
    assertSearchCampaign(term.campaignChannelType, term.campaignStatus);
  }
  const conversions = matchingTerms.reduce(
    (sum, row) => sum + row.conversions,
    0
  );
  if (conversions !== plan.expectedConversions || conversions > 0) {
    throw new Error("Refusing to negate a converted search term.");
  }

  const positiveRows = await readKeywordRows(
    client,
    plan.customerId,
    plan.campaignId
  );
  const positiveConflict = positiveRows
    .map(normalizeKeywordState)
    .some(
      (row) =>
        !row.negative &&
        row.status !== "REMOVED" &&
        normalizedText(row.text) === normalizedText(plan.keyword.text)
    );
  if (positiveConflict) {
    throw new Error(
      "Campaign negative conflicts with an existing positive keyword."
    );
  }

  const campaignCriteria = await searchAllRows(
    client,
    plan.customerId,
    `SELECT campaign.id, campaign.status, campaign.advertising_channel_type, campaign_criterion.criterion_id, campaign_criterion.type, campaign_criterion.status, campaign_criterion.negative, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${plan.campaignId} AND campaign_criterion.type = 'KEYWORD' AND campaign_criterion.status != 'REMOVED'`
  );
  let duplicate = false;
  const sameScopeCoverage: NegativeKeywordCoverage[] = [];
  for (const row of campaignCriteria) {
    const campaign = record(row.campaign);
    const criterion = record(
      read(row, "campaignCriterion", "campaign_criterion")
    );
    const keyword = record(criterion.keyword);
    if (stringValue(campaign.id) !== plan.campaignId) {
      throw new Error(
        "Campaign negative coverage readback returned the wrong target."
      );
    }
    const { negative } = criterion;
    if (negative !== undefined && negative !== false && negative !== true) {
      throw new Error(
        "Campaign negative coverage returned an invalid negative value."
      );
    }
    if (negative !== true) {
      continue;
    }
    const matchType = stringValue(read(keyword, "matchType", "match_type"));
    duplicate ||=
      normalizedText(stringValue(keyword.text)) ===
        normalizedText(plan.keyword.text) &&
      matchType === plan.keyword.matchType;
    sameScopeCoverage.push({ matchType, text: stringValue(keyword.text) });
  }
  if (duplicate) {
    throw new Error("Campaign negative keyword already exists.");
  }
  // #1818: the same-scope check must be no weaker than the wider-scope ones.
  if (coversNegativeKeyword(sameScopeCoverage, plan.searchTerm)) {
    throw new Error("Negative keyword is already excluded at campaign scope.");
  }

  // #1818: a campaign-scope add is redundant when an account-wide negative or an attached negative-keyword shared set already excludes the search term.
  await assertAccountNegativeKeywordNotCovered(
    client,
    plan.customerId,
    plan.searchTerm
  );
  await assertSharedSetNegativeKeywordNotCovered(
    client,
    plan.customerId,
    plan.campaignId,
    plan.searchTerm
  );

  return buildCampaignNegativeKeywordOperations({
    campaignId: plan.campaignId,
    customerId: plan.customerId,
    keywords: [plan.keyword],
  });
}

async function validateAdGroupNegativeKeyword(
  client: GoogleAdsClient,
  plan: ValidateAdGroupNegativeKeywordPlan
): Promise<unknown[]> {
  assertCampaignAndAdGroup(plan);
  assertWindow(plan.window);
  assertNonEmpty(plan.searchTerm, "searchTerm");
  assertNonEmpty(plan.keyword.text, "keyword.text");

  const searchTermRows = await readSearchTermRows(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId,
    plan.window
  );
  const matchingTerms: SearchTermState[] = [];
  for (const row of searchTermRows) {
    const state = normalizeSearchTermState(row);
    if (normalizedText(state.searchTerm) === normalizedText(plan.searchTerm)) {
      matchingTerms.push(state);
    }
  }
  const term = exactlyOne(
    matchingTerms,
    "ad-group negative source search term"
  );
  if (
    term.campaignId !== plan.campaignId ||
    term.adGroupId !== plan.adGroupId
  ) {
    throw new Error("Ad-group negative readback returned the wrong target.");
  }
  assertSearchCampaign(term.campaignChannelType, term.campaignStatus);
  if (term.adGroupStatus === "REMOVED") {
    throw new Error("Target ad group is removed.");
  }
  if (term.conversions !== plan.expectedConversions || term.conversions > 0) {
    throw new Error("Refusing to negate a converted ad-group search term.");
  }

  const keywordRows = await readKeywordRows(
    client,
    plan.customerId,
    plan.campaignId,
    plan.adGroupId
  );
  const { adGroupCoverage, duplicate } = adGroupNegativeKeywordState(
    keywordRows,
    plan
  );
  if (duplicate) {
    throw new Error("Ad-group negative keyword already exists.");
  }
  // #1818: the same-scope check must be no weaker than the wider-scope ones.
  if (coversNegativeKeyword(adGroupCoverage, plan.searchTerm)) {
    throw new Error("Negative keyword is already excluded at ad-group scope.");
  }

  // #1818: an ad-group add is redundant when a wider scope already excludes the term.
  const campaignCoverage = await readCampaignNegativeKeywordCoverage(
    client,
    plan.customerId,
    plan.campaignId
  );
  if (coversNegativeKeyword(campaignCoverage, plan.searchTerm)) {
    throw new Error("Negative keyword is already excluded at campaign scope.");
  }
  await assertAccountNegativeKeywordNotCovered(
    client,
    plan.customerId,
    plan.searchTerm
  );
  await assertSharedSetNegativeKeywordNotCovered(
    client,
    plan.customerId,
    plan.campaignId,
    plan.searchTerm
  );

  return [
    {
      adGroupCriterionOperation: {
        create: {
          adGroup: `customers/${plan.customerId}/adGroups/${plan.adGroupId}`,
          keyword: plan.keyword,
          negative: true,
        },
      },
    },
  ];
}

interface NegativeKeywordCoverage {
  matchType: string;
  text: string;
}

/** The ad group's own keyword rows, read once for three separate refusals: a positive keyword conflicting with the exclusion, an identical negative that already… (#1818). */
function adGroupNegativeKeywordState(
  keywordRows: GoogleAdsRow[],
  plan: ValidateAdGroupNegativeKeywordPlan
): { adGroupCoverage: NegativeKeywordCoverage[]; duplicate: boolean } {
  const adGroupCoverage: NegativeKeywordCoverage[] = [];
  let duplicate = false;
  for (const row of keywordRows) {
    const state = normalizeKeywordState(row);
    if (
      state.campaignId !== plan.campaignId ||
      state.adGroupId !== plan.adGroupId
    ) {
      throw new Error(
        "Ad-group negative coverage readback returned the wrong target."
      );
    }
    assertSearchCampaign(state.campaignChannelType, state.campaignStatus);
    if (state.adGroupStatus === "REMOVED") {
      throw new Error("Target ad group is removed.");
    }
    if (
      normalizedText(state.text) === normalizedText(plan.keyword.text) &&
      !state.negative
    ) {
      throw new Error(
        "Ad-group negative conflicts with an existing positive keyword."
      );
    }
    if (!state.negative) {
      continue;
    }
    duplicate ||=
      normalizedText(state.text) === normalizedText(plan.keyword.text) &&
      state.matchType === plan.keyword.matchType;
    if (state.status !== "REMOVED") {
      adGroupCoverage.push({ matchType: state.matchType, text: state.text });
    }
  }
  return { adGroupCoverage, duplicate };
}

/** A negative keyword that already applies at a wider scope makes the proposed add redundant (#1818). */
function coversNegativeKeyword(
  coverage: readonly NegativeKeywordCoverage[],
  searchTerm: string
): boolean {
  return coverage.some((entry) =>
    negativeKeywordMatchesSearchTerm(
      { matchType: coverageMatchType(entry.matchType), text: entry.text },
      searchTerm
    )
  );
}

/** The provider enum includes UNKNOWN and UNSPECIFIED, and an absent field reads as the empty string (#1818). */
function coverageMatchType(
  matchType: string
): SearchOptimizationKeywordMatchType {
  if (matchType === "EXACT") {
    return "EXACT";
  }
  if (matchType === "PHRASE") {
    return "PHRASE";
  }
  return "BROAD";
}

/*
 * `campaign_criterion.status != 'REMOVED'` admits PAUSED, matching the reader
 * and the analyzer's own `active()` rule so coverage means the same thing at
 * every scope. A paused negative therefore refuses an add an operator could
 * legitimately make; that is a no-mutation outcome, and the alternative
 * direction would let a live exclusion be added twice.
 */
async function readCampaignNegativeKeywordCoverage(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string
): Promise<NegativeKeywordCoverage[]> {
  const rows = await searchAllRows(
    client,
    customerId,
    `SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.type, campaign_criterion.status, campaign_criterion.negative, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD' AND campaign_criterion.status != 'REMOVED'`
  );
  return rows.map((row) => {
    const campaign = record(row.campaign);
    if (stringValue(campaign.id) !== campaignId) {
      throw new Error(
        "Campaign negative coverage readback returned the wrong target."
      );
    }
    const criterion = record(
      read(row, "campaignCriterion", "campaign_criterion")
    );
    const keyword = record(criterion.keyword);
    return {
      matchType: stringValue(read(keyword, "matchType", "match_type")),
      text: stringValue(keyword.text),
    };
  });
}

/** Google Ads has no keyword field on `customer_negative_criterion`; an account-level negative keyword lives in an ACCOUNT_LEVEL_NEGATIVE_KEYWORDS shared set th… (#1818). */
/*
 * Coverage is re-read per plan and never cached across plans. A cache scoped to
 * one validation batch would not reintroduce Evidence Snapshot staleness — the
 * batch runs in seconds — so this is a simplicity choice, not a correctness
 * one: each plan reads its own coverage, and a batch of N negatives issues N
 * times the reads. Cache it if a batch ever grows large enough to matter.
 */
async function readAccountNegativeKeywordCoverage(
  client: GoogleAdsClient,
  customerId: string
): Promise<NegativeKeywordCoverage[]> {
  const linkRows = await searchAllRows(
    client,
    customerId,
    "SELECT customer_negative_criterion.id, customer_negative_criterion.type, customer_negative_criterion.negative_keyword_list.shared_set FROM customer_negative_criterion WHERE customer_negative_criterion.type = 'NEGATIVE_KEYWORD_LIST'"
  );
  const linkedSharedSets = new Set(
    linkRows.map((row) => {
      const criterion = record(
        read(row, "customerNegativeCriterion", "customer_negative_criterion")
      );
      const list = record(
        read(criterion, "negativeKeywordList", "negative_keyword_list")
      );
      return stringValue(read(list, "sharedSet", "shared_set"));
    })
  );
  if (linkedSharedSets.size === 0) {
    return [];
  }
  const memberRows = await readSharedSetNegativeKeywordMembers(
    client,
    customerId,
    "ACCOUNT_LEVEL_NEGATIVE_KEYWORDS"
  );
  return memberRows.flatMap(({ matchType, sharedSetResourceName, text }) =>
    linkedSharedSets.has(sharedSetResourceName) ? [{ matchType, text }] : []
  );
}

async function readSharedSetNegativeKeywordCoverage(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string
): Promise<NegativeKeywordCoverage[]> {
  const attachmentRows = await searchAllRows(
    client,
    customerId,
    `SELECT campaign.id, campaign_shared_set.shared_set, campaign_shared_set.status, shared_set.id, shared_set.type, shared_set.status FROM campaign_shared_set WHERE campaign.id = ${campaignId} AND campaign_shared_set.status != 'REMOVED' AND shared_set.type = 'NEGATIVE_KEYWORDS' AND shared_set.status != 'REMOVED'`
  );
  const attachedSharedSets = new Set(
    attachmentRows.map((row) => {
      const campaign = record(row.campaign);
      if (stringValue(campaign.id) !== campaignId) {
        throw new Error(
          "Shared-set negative coverage readback returned the wrong target."
        );
      }
      const attachment = record(
        read(row, "campaignSharedSet", "campaign_shared_set")
      );
      return stringValue(read(attachment, "sharedSet", "shared_set"));
    })
  );
  if (attachedSharedSets.size === 0) {
    return [];
  }
  const memberRows = await readSharedSetNegativeKeywordMembers(
    client,
    customerId,
    "NEGATIVE_KEYWORDS"
  );
  const resolvedSharedSets = new Set(
    memberRows.map(({ sharedSetResourceName }) => sharedSetResourceName)
  );
  // #1818: `campaign_shared_set.shared_set` may name a set owned by a manager customer (live v25 reference), and the member query runs against this customer only…
  const unresolved = [...attachedSharedSets].filter(
    (sharedSet) => !resolvedSharedSets.has(sharedSet)
  );
  if (unresolved.length > 0) {
    throw new Error(
      `Refusing the negative keyword: attached negative-keyword shared set members could not be read (${unresolved.join(", ")}).`
    );
  }
  return memberRows.flatMap(({ matchType, sharedSetResourceName, text }) =>
    attachedSharedSets.has(sharedSetResourceName) ? [{ matchType, text }] : []
  );
}

async function readSharedSetNegativeKeywordMembers(
  client: GoogleAdsClient,
  customerId: string,
  sharedSetType: "ACCOUNT_LEVEL_NEGATIVE_KEYWORDS" | "NEGATIVE_KEYWORDS"
): Promise<
  { matchType: string; sharedSetResourceName: string; text: string }[]
> {
  const rows = await searchAllRows(
    client,
    customerId,
    `SELECT shared_set.id, shared_set.type, shared_set.status, shared_set.resource_name, shared_criterion.criterion_id, shared_criterion.type, shared_criterion.keyword.text, shared_criterion.keyword.match_type FROM shared_criterion WHERE shared_criterion.type = 'KEYWORD' AND shared_set.type = '${sharedSetType}' AND shared_set.status != 'REMOVED'`
  );
  return rows.map((row) => {
    const sharedSet = record(read(row, "sharedSet", "shared_set"));
    const criterion = record(read(row, "sharedCriterion", "shared_criterion"));
    const keyword = record(criterion.keyword);
    return {
      matchType: stringValue(read(keyword, "matchType", "match_type")),
      sharedSetResourceName: stringValue(
        read(sharedSet, "resourceName", "resource_name")
      ),
      text: stringValue(keyword.text),
    };
  });
}

async function assertAccountNegativeKeywordNotCovered(
  client: GoogleAdsClient,
  customerId: string,
  searchTerm: string
): Promise<void> {
  const accountCoverage = await readAccountNegativeKeywordCoverage(
    client,
    customerId
  );
  if (coversNegativeKeyword(accountCoverage, searchTerm)) {
    throw new Error("Negative keyword is already excluded at account scope.");
  }
}

async function assertSharedSetNegativeKeywordNotCovered(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string,
  searchTerm: string
): Promise<void> {
  const sharedSetCoverage = await readSharedSetNegativeKeywordCoverage(
    client,
    customerId,
    campaignId
  );
  if (coversNegativeKeyword(sharedSetCoverage, searchTerm)) {
    throw new Error(
      "Negative keyword is already excluded at shared-set scope."
    );
  }
}

async function assertNoKeywordConflict(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string,
  adGroupId: string,
  text: string,
  matchType: SearchOptimizationKeywordMatchType,
  excludedCriterionId?: string
): Promise<void> {
  const rows = await readKeywordRows(client, customerId, campaignId, adGroupId);
  const conflict = rows
    .map(normalizeKeywordState)
    .find(
      (row) =>
        row.criterionId !== excludedCriterionId &&
        row.status !== "REMOVED" &&
        normalizedText(row.text) === normalizedText(text) &&
        (row.negative || row.matchType === matchType)
    );
  if (conflict) {
    throw new Error(
      conflict.negative
        ? "Proposed positive keyword conflicts with an existing negative keyword."
        : "Proposed positive keyword already exists."
    );
  }
}

function readKeywordRows(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string,
  adGroupId?: string,
  window?: SearchOptimizationEvidenceWindow,
  criterionId?: string
): Promise<GoogleAdsRow[]> {
  const filters = [
    `campaign.id = ${campaignId}`,
    "campaign.status != 'REMOVED'",
    "ad_group.status != 'REMOVED'",
    "ad_group_criterion.status != 'REMOVED'",
  ];
  if (adGroupId) {
    filters.push(`ad_group.id = ${adGroupId}`);
  }
  if (criterionId) {
    filters.push(`ad_group_criterion.criterion_id = ${criterionId}`);
  }
  if (!window) {
    filters.push("ad_group_criterion.type = 'KEYWORD'");
  }
  if (window) {
    assertWindow(window);
    filters.push(
      `segments.date BETWEEN '${window.since}' AND '${window.until}'`
    );
  }
  return searchAllRows(
    client,
    customerId,
    `SELECT campaign.id, campaign.status, campaign.advertising_channel_type, ad_group.id, ad_group.status, ad_group_criterion.criterion_id, ad_group_criterion.type, ad_group_criterion.status, ad_group_criterion.negative, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type${window ? ", metrics.conversions, metrics.impressions" : ""} FROM ${window ? "keyword_view" : "ad_group_criterion"} WHERE ${filters.join(" AND ")}`
  );
}

function readSearchTermRows(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string,
  adGroupId: string | undefined,
  window: SearchOptimizationEvidenceWindow
): Promise<GoogleAdsRow[]> {
  const adGroupFilter = adGroupId ? ` AND ad_group.id = ${adGroupId}` : "";
  return searchAllRows(
    client,
    customerId,
    `SELECT campaign.id, campaign.status, campaign.advertising_channel_type, ad_group.id, ad_group.status, search_term_view.search_term, metrics.conversions, metrics.impressions FROM search_term_view WHERE campaign.id = ${campaignId}${adGroupFilter} AND segments.date BETWEEN '${window.since}' AND '${window.until}'`
  );
}

async function searchAllRows(
  client: GoogleAdsClient,
  customerId: string,
  query: string
): Promise<GoogleAdsRow[]> {
  const rows: GoogleAdsRow[] = [];
  let pageToken: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- Provider pages are ordered by the preceding token and must be exhausted before mutation.
    const response = await client.search({
      customerId,
      ...(pageToken ? { pageToken } : {}),
      query,
    });
    rows.push(...response.rows);
    pageToken = response.nextPageToken;
  } while (pageToken);
  return rows;
}

function normalizeKeywordState(row: GoogleAdsRow): KeywordState {
  const campaign = record(row.campaign);
  const adGroup = record(read(row, "adGroup", "ad_group"));
  const criterion = record(read(row, "adGroupCriterion", "ad_group_criterion"));
  const keyword = record(criterion.keyword);
  const metrics = record(row.metrics);
  const { negative } = criterion;
  if (negative !== undefined && negative !== false && negative !== true) {
    throw new Error("Keyword readback returned an invalid negative value.");
  }
  return {
    adGroupId: stringValue(adGroup.id),
    adGroupStatus: stringValue(adGroup.status),
    campaignId: stringValue(campaign.id),
    campaignChannelType: stringValue(
      read(campaign, "advertisingChannelType", "advertising_channel_type")
    ),
    campaignStatus: stringValue(campaign.status),
    conversions: numberValue(metrics.conversions),
    criterionId: stringValue(read(criterion, "criterionId", "criterion_id")),
    matchType: stringValue(read(keyword, "matchType", "match_type")),
    negative: negative === true,
    status: stringValue(criterion.status),
    text: stringValue(keyword.text),
  };
}

function normalizeSearchTermState(row: GoogleAdsRow): SearchTermState {
  const campaign = record(row.campaign);
  const adGroup = record(read(row, "adGroup", "ad_group"));
  const searchTerm = record(read(row, "searchTermView", "search_term_view"));
  return {
    adGroupId: stringValue(adGroup.id),
    adGroupStatus: stringValue(adGroup.status),
    campaignId: stringValue(campaign.id),
    campaignChannelType: stringValue(
      read(campaign, "advertisingChannelType", "advertising_channel_type")
    ),
    campaignStatus: stringValue(campaign.status),
    conversions: numberValue(record(row.metrics).conversions),
    searchTerm: stringValue(read(searchTerm, "searchTerm", "search_term")),
  };
}

function assertKeywordTarget(plan: SearchOptimizationKeywordTarget): void {
  assertCampaignAndAdGroup(plan);
  assertNumericId(plan.criterionId, "criterionId");
  assertNonEmpty(plan.expectedText, "expectedText");
  assertFiniteNonNegative(plan.expectedConversions, "expectedConversions");
  assertWindow(plan.window);
}

function assertCampaignAndAdGroup(input: {
  adGroupId: string;
  campaignId: string;
}): void {
  assertNumericId(input.campaignId, "campaignId");
  assertNumericId(input.adGroupId, "adGroupId");
}

function assertSearchKeywordState(state: KeywordState): void {
  assertSearchCampaign(state.campaignChannelType, state.campaignStatus);
  if (state.negative) {
    throw new Error("Target criterion is a negative keyword.");
  }
}

function assertSearchCampaign(channelType: string, status: string): void {
  if (channelType !== "SEARCH") {
    throw new Error("Target campaign is not a Search campaign.");
  }
  if (status === "REMOVED") {
    throw new Error("Target campaign is removed.");
  }
}

function assertSearchEntity(
  campaign: Record<string, unknown>,
  adGroup: Record<string, unknown>,
  adGroupAd: Record<string, unknown>
): void {
  assertSearchCampaign(
    stringValue(
      read(campaign, "advertisingChannelType", "advertising_channel_type")
    ),
    stringValue(campaign.status)
  );
  if (
    stringValue(adGroup.status) === "REMOVED" ||
    stringValue(adGroupAd.status) === "REMOVED"
  ) {
    throw new Error("Target ad or ad group is removed.");
  }
}

function criterionResourceName(plan: {
  adGroupId: string;
  criterionId: string;
  customerId: string;
}): string {
  return `customers/${plan.customerId}/adGroupCriteria/${plan.adGroupId}~${plan.criterionId}`;
}

function textAssetsEqual(
  providerValue: unknown,
  expected: ResponsiveSearchAdTextAsset[]
): boolean {
  if (!Array.isArray(providerValue)) {
    return expected.length === 0;
  }
  const normalizedProvider = providerValue.map((value) => {
    const asset = record(value);
    return {
      pinnedField: nullableString(read(asset, "pinnedField", "pinned_field")),
      text: stringValue(asset.text),
    };
  });
  const normalizedExpected = expected.map((asset) => ({
    pinnedField: asset.pinnedField ?? null,
    text: asset.text,
  }));
  return (
    JSON.stringify(normalizedProvider) === JSON.stringify(normalizedExpected)
  );
}

/**
 * Live v24 AdTextAsset reads carry output-only fields (assetPerformanceLabel,
 * policySummaryInfo) that an update never sends, so applied copy is compared
 * by text and pinning.
 */
function appliedResponsiveSearchAdFieldMatches(
  key: string,
  applied: unknown,
  desired: unknown
): boolean {
  if (key === "headlines" || key === "descriptions") {
    return (
      Array.isArray(desired) &&
      textAssetsEqual(applied, desired as ResponsiveSearchAdTextAsset[])
    );
  }
  return JSON.stringify(applied) === JSON.stringify(desired);
}

function exactlyOne<T>(values: T[], label: string): T {
  if (values.length !== 1) {
    throw new Error(
      `Expected exactly one ${label}, received ${values.length}.`
    );
  }
  const [value] = values;
  if (value === undefined) {
    throw new Error(`Expected exactly one ${label}.`);
  }
  return value;
}

function assertNumericId(value: string, fieldName: string): void {
  if (!/^\d+$/u.test(value)) {
    throw new Error(`${fieldName} must contain only digits.`);
  }
}

function assertNonEmpty(value: string, fieldName: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${fieldName} must not be empty.`);
  }
}

function assertFiniteNonNegative(value: number, fieldName: string): void {
  if (!(Number.isFinite(value) && value >= 0)) {
    throw new Error(`${fieldName} must be a finite non-negative number.`);
  }
}

function assertWindow(window: SearchOptimizationEvidenceWindow): void {
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(window.since) ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(window.until)
  ) {
    throw new Error("Evidence window dates must use YYYY-MM-DD.");
  }
  if (window.since > window.until) {
    throw new Error("Evidence window since must not be after until.");
  }
  if (!(isCalendarDate(window.since) && isCalendarDate(window.until))) {
    throw new Error("Evidence window dates must be valid calendar dates.");
  }
}

function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year as number, (month as number) - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month as number) - 1 &&
    date.getUTCDate() === day
  );
}

function normalizedText(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function read(
  value: Record<string, unknown>,
  camelCase: string,
  snakeCase: string
): unknown {
  return value[camelCase] ?? value[snakeCase];
}

function stringValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

function nullableString(value: unknown): string | null {
  const normalized = stringValue(value);
  return normalized.length > 0 ? normalized : null;
}

function numberValue(value: unknown): number {
  if (value === undefined || value === null) {
    return 0;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new TypeError("Provider returned a non-numeric metric value.");
  }
  return number;
}

class ProviderInteractionError extends Error {
  override readonly name = "ProviderInteractionError";
  readonly interaction: "read" | "validation";
  readonly requestId?: string;

  constructor(interaction: "read" | "validation", error: unknown) {
    super(
      error instanceof Error ? error.message : `Provider ${interaction} failed.`
    );
    this.interaction = interaction;
    if (error instanceof GoogleAdsRequestError && error.requestId) {
      this.requestId = error.requestId;
    }
  }
}

function escapedRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** #2040: approved execution uses the stored provider array for both calls. */
export async function executeSearchOptimizationMutationPlan(input: {
  client: GoogleAdsClient;
  plan: GoogleAdsMutationPlan;
  expected: GoogleAdsPublisherExpectedState;
  approvalReference: string;
  approvedFingerprint: string;
  beforeExecute: () => Promise<void>;
  /** Guardrail clock for the 30-day conversion window; defaults to now. */
  asOf?: Date;
}): Promise<GoogleAdsPublisherReceipt> {
  await assertGoogleAdsMutationPlanFingerprint(input.plan);
  if (
    !input.approvalReference.trim() ||
    input.approvedFingerprint !== input.plan.fingerprint ||
    input.expected.customerId !== input.plan.targetAccount.customerId ||
    input.plan.operations.length !== 1
  ) {
    throw new Error(
      "Exact approved candidate and authenticated expected state required."
    );
  }
  const [operation] = input.plan.operations;
  if (!operation) {
    throw new Error("Missing operation.");
  }
  const { operations } = operation.request;
  const conversionTracking = isConversionTrackingMutationPlan(input.expected)
    ? input.expected
    : undefined;
  // #2252: the conversion-tracking family binds each expected kind to exactly
  // one approved plan kind; the search family keeps its own validator.
  if (
    (conversionTracking
      ? CONVERSION_TRACKING_PLAN_KINDS[conversionTracking.kind]
      : undefined) !==
    (GOOGLE_ADS_CONVERSION_TRACKING_OPERATION_KINDS as readonly string[]).find(
      (kind) => kind === operation.kind
    )
  ) {
    throw new Error("Expected state does not match the approved plan kind.");
  }
  if (conversionTracking) {
    // Bind every target id before any read: the expected state must rebuild
    // exactly the approved operations, and an update names its own target.
    const targetMismatch =
      conversionTracking.kind === "conversion-action-update" &&
      conversionTracking.update.conversionActionId !==
        conversionTracking.expected.id;
    if (
      targetMismatch ||
      (await lifecycle.fingerprintMutationPlan(
        buildConversionTrackingMutationOperations(conversionTracking)
      )) !== (await lifecycle.fingerprintMutationPlan(operations))
    ) {
      throw new Error(
        "Expected state does not reproduce the approved operations."
      );
    }
  }
  const validatePlan = (client: GoogleAdsClient) =>
    conversionTracking
      ? validateConversionTrackingPlan(client, conversionTracking, input.asOf)
      : validateSearchOptimizationPlan(
          client,
          input.expected as SearchOptimizationMutationPlan
        );
  let receipt: GoogleAdsPublisherReceipt =
    lifecycle.createPlannedMutationReceipt({
      operationId: input.plan.fingerprint,
      operationKind: operation.kind,
      planFingerprint: input.plan.fingerprint,
      provider: "google-ads",
    });
  const conversionCreate =
    conversionTracking?.kind === "conversion-action-create"
      ? conversionTracking
      : undefined;
  const manualSetup =
    operation.kind === "create-conversion-action"
      ? operation.manualSetup
      : undefined;
  /** #2259: the tag reference and follow-ups for the action a create resolved to. */
  const withCreatedOutcome = async (
    target: GoogleAdsPublisherReceipt,
    created: CreatedConversionActionRead,
    reads: ConversionTrackingRead[]
  ): Promise<GoogleAdsPublisherReceipt> => {
    if (!(conversionCreate && created.action)) {
      return target;
    }
    const outcome = await createdConversionActionOutcome({
      client: input.client,
      created,
      manualSetup,
      plan: conversionCreate,
      reads,
    });
    return { ...target, ...outcome };
  };
  /**
   * #2259: an uncertain create is read back by name before anything else, so
   * the operator sees whether it happened and the next run's precheck finds
   * it. The receipt stays ambiguous either way: nothing here retries.
   */
  const reconcileUncertainCreate = async (
    target: GoogleAdsPublisherReceipt
  ): Promise<GoogleAdsPublisherReceipt> => {
    if (!conversionCreate) {
      return target;
    }
    const reads: ConversionTrackingRead[] = [];
    try {
      const created = await readCreatedConversionAction(
        input.client,
        conversionCreate,
        reads
      );
      let status: "found-approved" | "found-other" | "not-found" = "not-found";
      if (created.action) {
        status = "found-approved";
      } else if (created.matches.length > 0) {
        status = "found-other";
      }
      const readback = {
        ...target,
        nameReadback: {
          matches: created.matches.map(({ id, name, status: state }) => ({
            id,
            name,
            status: state,
          })),
          requestId: reads.map((value) => value.requestId).join(","),
          status,
        },
      };
      return await withCreatedOutcome(readback, created, reads);
    } catch {
      return {
        ...target,
        nameReadback: {
          matches: [],
          requestId: reads.map((value) => value.requestId).join(","),
          status: "read-failed",
        },
      };
    }
  };
  if (
    input.expected.kind === "campaign-negative-keyword-add" ||
    input.expected.kind === "ad-group-negative-keyword-add"
  ) {
    const scoped = input.expected;
    const campaign = scoped.kind === "campaign-negative-keyword-add";
    const prefix = campaign ? "campaign_criterion" : "ad_group_criterion";
    const scope = campaign
      ? `campaign.id = ${scoped.campaignId}`
      : `ad_group.id = ${scoped.adGroupId}`;
    const expectedResource = campaign
      ? `customers/${scoped.customerId}/campaignCriteria/${scoped.campaignId}~`
      : `customers/${scoped.customerId}/adGroupCriteria/${scoped.adGroupId}~`;
    const expectedResourcePattern = new RegExp(
      `^${escapedRegExp(expectedResource)}[^/]+$`,
      "u"
    );
    const found = await input.client.search({
      customerId: scoped.customerId,
      query: `SELECT ${prefix}.resource_name, ${prefix}.negative, ${prefix}.keyword.text, ${prefix}.keyword.match_type FROM ${prefix} WHERE ${scope} AND ${prefix}.negative = TRUE AND ${prefix}.status != 'REMOVED'`,
    });
    if (!found.requestId?.trim() || found.nextPageToken) {
      throw new Error("Negative precheck lacks request evidence.");
    }
    const matches = found.rows.filter((row) => {
      const criterion = record(
        read(row, campaign ? "campaignCriterion" : "adGroupCriterion", prefix)
      );
      const keyword = record(criterion.keyword);
      return (
        expectedResourcePattern.test(
          stringValue(read(criterion, "resourceName", "resource_name"))
        ) &&
        criterion.negative === true &&
        keyword.text === scoped.keyword.text &&
        read(keyword, "matchType", "match_type") === scoped.keyword.matchType
      );
    });
    if (matches.length) {
      receipt.precheck = {
        status: "satisfied",
        approvalReference: input.approvalReference,
        requestId: found.requestId,
        result: matches,
      };
      return receipt;
    }
  }
  if (conversionCreate) {
    // #2259: an action already present by name with the approved
    // configuration is a satisfied precheck: no validation, no execution.
    // Its tag is still read, so a replay surfaces the same label.
    const reads: ConversionTrackingRead[] = [];
    const created = await readCreatedConversionAction(
      input.client,
      conversionCreate,
      reads
    );
    if (created.action) {
      receipt.precheck = {
        status: "satisfied",
        approvalReference: input.approvalReference,
        requestId: reads.map((value) => value.requestId).join(","),
        result: reads,
      };
      return withCreatedOutcome(receipt, created, [...reads]);
    }
  } else if (conversionTracking) {
    // A target already in the approved state is a satisfied independent
    // precheck: no validation, no execution, so a replay never writes twice.
    const reads: ConversionTrackingRead[] = [];
    const current = await readConversionTrackingSnapshot(
      input.client,
      conversionTracking,
      reads
    );
    if (
      conversionTrackingTargetStatus(current, conversionTracking) === "applied"
    ) {
      receipt.precheck = {
        status: "satisfied",
        approvalReference: input.approvalReference,
        requestId: reads.map((value) => value.requestId).join(","),
        result: reads,
      };
      return receipt;
    }
  }
  const observed: unknown[] = [];
  const validatingClient: GoogleAdsClient = {
    ...input.client,
    search: async (request) => {
      let response;
      try {
        response = await input.client.search(request);
      } catch (error) {
        throw new ProviderInteractionError("read", error);
      }
      observed.push({
        query: request.query,
        rows: response.rows,
        requestId: response.requestId,
      });
      return response;
    },
    mutate: async (request) => {
      if (
        (await lifecycle.fingerprintMutationPlan(request.operations)) !==
        (await lifecycle.fingerprintMutationPlan(operations))
      ) {
        throw new Error(
          "Authenticated expected state does not reproduce approved operations."
        );
      }
      try {
        return await input.client.mutate({
          ...request,
          operations,
          partialFailure: false,
          validateOnly: true,
        });
      } catch (error) {
        throw new ProviderInteractionError("validation", error);
      }
    },
  };
  let validated: { mutateResult: MutateResult };
  try {
    validated = await validatePlan(validatingClient);
  } catch (error) {
    if (
      error instanceof ProviderInteractionError &&
      error.interaction === "validation"
    ) {
      return lifecycle.recordProviderValidationOutcome(receipt, {
        status: "failed",
        failureDetail: error.message,
        ...(error.requestId ? { providerRequestId: error.requestId } : {}),
      });
    }
    if (
      error instanceof ProviderInteractionError &&
      error.interaction === "read"
    ) {
      return receipt;
    }
    receipt.preflight = {
      status: "stale",
      message:
        error instanceof Error ? error.message : "Provider preflight failed.",
      expected: input.expected,
      actual: observed,
    };
    return receipt;
  }
  const validation = validated.mutateResult;
  if (
    validation.partialFailureError !== undefined ||
    !validation.requestId?.trim()
  ) {
    return lifecycle.recordProviderValidationOutcome(receipt, {
      status:
        validation.partialFailureError === undefined ? "ambiguous" : "failed",
      failureDetail: "Provider validation did not establish success.",
      ...(validation.requestId
        ? { providerRequestId: validation.requestId }
        : {}),
    });
  }
  receipt = lifecycle.recordProviderValidation(receipt, {
    providerRequestId: validation.requestId,
  });
  // Repeat independent current-state reads immediately before execute; suppress
  // the second validateOnly call while preserving the validator's full guards.
  try {
    await validatePlan({
      ...validatingClient,
      mutate: async (request) => {
        if (
          (await lifecycle.fingerprintMutationPlan(request.operations)) !==
          (await lifecycle.fingerprintMutationPlan(operations))
        ) {
          throw new Error("Approved operations changed.");
        }
        return validation;
      },
    });
  } catch (error) {
    if (
      error instanceof ProviderInteractionError &&
      error.interaction === "read"
    ) {
      return receipt;
    }
    receipt.preflight = {
      status: "stale",
      message:
        error instanceof Error ? error.message : "Provider state changed.",
      expected: input.expected,
      actual: observed,
    };
    return receipt;
  }
  await input.beforeExecute();
  let executed: MutateResult;
  try {
    executed = await input.client.mutate({
      customerId: input.plan.targetAccount.customerId,
      operations,
      partialFailure: false,
      validateOnly: false,
    });
  } catch {
    return reconcileUncertainCreate(
      lifecycle.recordMutationExecutionOutcome(receipt, {
        status: "ambiguous",
        failureDetail:
          "Provider execution outcome unknown; manual review required, no retry.",
      })
    );
  }
  if (
    executed.partialFailureError !== undefined ||
    executed.mutateOperationResponses.length !== operations.length ||
    !executed.requestId?.trim()
  ) {
    const outcome = lifecycle.recordMutationExecutionOutcome(receipt, {
      status:
        executed.partialFailureError === undefined ? "ambiguous" : "failed",
      failureDetail: "Provider execution did not establish success.",
      ...(executed.requestId ? { providerRequestId: executed.requestId } : {}),
    });
    return executed.partialFailureError === undefined
      ? reconcileUncertainCreate(outcome)
      : outcome;
  }
  receipt = lifecycle.recordMutationExecution(receipt, {
    providerRequestId: executed.requestId,
  });
  receipt.verification = {
    approvalReference: input.approvalReference,
    priorState: input.expected,
    expectedResourceCount: operations.length,
    resources: [],
    status: "ambiguous",
  };
  // Every independent read is kept, so an ambiguous verification still shows
  // the provider rows (and request ids) that failed or preceded the mismatch.
  const readResources: VerificationResource[] = [];
  let created: CreatedConversionActionRead | undefined;
  try {
    if (conversionTracking) {
      created = await readAppliedConversionTrackingResources(
        input.client,
        input.plan,
        conversionTracking,
        executed,
        readResources
      );
    } else {
      await readAppliedOptimizationResources(
        input.client,
        input.plan,
        executed,
        readResources
      );
    }
    receipt.verification = {
      ...receipt.verification,
      resources: readResources,
      status: "succeeded",
    };
    assertVerifiedMutationReceipt(receipt);
  } catch (error) {
    receipt.verification.resources = readResources;
    receipt.verification.status = "ambiguous";
    const executionStep = receipt.steps.find(
      (value) => value.key === "execution"
    );
    if (executionStep) {
      executionStep.failureDetail =
        error instanceof Error ? error.message : "Independent readback failed.";
    }
    return receipt;
  }
  // The action is verified; the tag reference and follow-ups derive from the
  // read-back, and a failed setting read only keeps its follow-ups open.
  return created ? withCreatedOutcome(receipt, created, []) : receipt;
}

type VerificationResource = NonNullable<
  ConnectorMutationReceipt["verification"]
>["resources"][number];

/** Reads each touched resource into `resources` before judging it. */
async function readAppliedOptimizationResources(
  client: GoogleAdsClient,
  plan: GoogleAdsMutationPlan,
  executed: MutateResult,
  resources: VerificationResource[]
): Promise<void> {
  const mutations = plan.operations.flatMap<
    GoogleAdsMutationOperation["request"]["operations"][number]
  >((operation) => operation.request.operations);
  const { customerId } = plan.targetAccount;
  for (const [index, mutation] of mutations.entries()) {
    if (
      !(
        "adGroupAdOperation" in mutation ||
        "adOperation" in mutation ||
        "campaignCriterionOperation" in mutation ||
        "adGroupCriterionOperation" in mutation
      )
    ) {
      throw new Error("Search optimization readback got a foreign operation.");
    }
    const association = "adGroupAdOperation" in mutation;
    const body = association
      ? mutation.adGroupAdOperation
      : "adOperation" in mutation
        ? mutation.adOperation
        : "campaignCriterionOperation" in mutation
          ? mutation.campaignCriterionOperation
          : mutation.adGroupCriterionOperation;
    const remove = "remove" in body;
    const creation = "create" in body;
    const ad = "adOperation" in mutation || association;
    const campaign = "campaignCriterionOperation" in mutation;
    const response = record(executed.mutateOperationResponses[index]);
    const result = Object.values(response)
      .map(record)
      .find(
        (value) =>
          typeof read(value, "resourceName", "resource_name") === "string"
      );
    const resourceName = remove
      ? body.remove
      : creation
        ? stringValue(
            result ? read(result, "resourceName", "resource_name") : undefined
          )
        : body.update.resourceName;
    if (
      !/^customers\/\d+\/(?:ads\/\d+|(?:adGroupAds|adGroupCriteria|campaignCriteria)\/\d+~\d+)$/u.test(
        resourceName
      ) ||
      resourceName.split("/")[1] !== customerId
    ) {
      throw new Error("Unreadable touched resource identity.");
    }
    const expectedResource = creation
      ? association
        ? new RegExp(
            `^customers/${customerId}/adGroupAds/${stringValue(record(body.create).adGroup).split("/").at(-1)}~\\d+$`,
            "u"
          )
        : campaign
          ? new RegExp(
              `^customers/${customerId}/campaignCriteria/${stringValue(record(body.create).campaign).split("/").at(-1)}~\\d+$`,
              "u"
            )
          : "adGroupCriterionOperation" in mutation
            ? new RegExp(
                `^customers/${customerId}/adGroupCriteria/${stringValue(record(body.create).adGroup).split("/").at(-1)}~\\d+$`,
                "u"
              )
            : /^customers\/\d+\/ads\/\d+$/u
      : remove
        ? body.remove
        : body.update.resourceName;
    if (
      expectedResource instanceof RegExp
        ? !expectedResource.test(resourceName)
        : resourceName !== expectedResource
    ) {
      throw new Error(
        "Mutation result resource does not match the approved operation."
      );
    }
    const prefix = ad
      ? "ad_group_ad"
      : campaign
        ? "campaign_criterion"
        : "ad_group_criterion";
    const field = association
      ? "ad_group_ad.resource_name"
      : ad
        ? "ad_group_ad.ad.resource_name"
        : `${prefix}.resource_name`;
    const query = ad
      ? `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.resource_name, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad WHERE ${field} = '${resourceName}'`
      : `SELECT ${prefix}.resource_name, ${prefix}.status, ${prefix}.negative, ${prefix}.keyword.text, ${prefix}.keyword.match_type FROM ${prefix} WHERE ${field} = '${resourceName}'`;
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- Each touched resource requires independent request evidence.
    const readback = await client.search({
      customerId,
      query,
    });
    if (!readback.requestId?.trim() || readback.nextPageToken) {
      throw new Error("Unreadable independent readback.");
    }
    resources.push({
      resourceName,
      requestId: readback.requestId,
      result: readback.rows,
    });
    if (remove) {
      if (
        readback.rows.length !== 0 &&
        !(
          readback.rows.length === 1 &&
          (() => {
            const removed = record(
              read(
                readback.rows[0] as Record<string, unknown>,
                "adGroupCriterion",
                "ad_group_criterion"
              )
            );
            return (
              read(removed, "resourceName", "resource_name") === resourceName &&
              removed.status === "REMOVED"
            );
          })()
        )
      ) {
        throw new Error("Removed resource remains present.");
      }
    } else {
      const row = exactlyOne(readback.rows, "applied resource");
      const current = record(
        read(
          row,
          ad
            ? "adGroupAd"
            : campaign
              ? "campaignCriterion"
              : "adGroupCriterion",
          prefix
        )
      );
      const actualResource =
        ad && !association
          ? record(current.ad).resourceName
          : read(current, "resourceName", "resource_name");
      if (actualResource !== resourceName) {
        throw new Error("Independent readback returned the wrong resource.");
      }
      if (!ad && !campaign && !creation && current.negative === true) {
        throw new Error("Independent readback changed positive scope.");
      }
      if (ad && !association && "update" in body) {
        const rsa = record(
          read(record(current.ad), "responsiveSearchAd", "responsive_search_ad")
        );
        const desired = record(record(body.update).responsiveSearchAd);
        for (const [key, value] of Object.entries(desired)) {
          if (!appliedResponsiveSearchAdFieldMatches(key, rsa[key], value)) {
            throw new Error("Applied RSA state differs.");
          }
        }
      } else {
        const desired = record(
          creation ? body.create : "update" in body ? body.update : {}
        );
        if (desired.status !== undefined && current.status !== desired.status) {
          throw new Error("Applied status differs.");
        }
        if (
          creation &&
          (current.negative === true) !== (desired.negative === true)
        ) {
          throw new Error("Applied positive/negative scope differs.");
        }
        if (
          desired.keyword &&
          (record(current.keyword).text !== record(desired.keyword).text ||
            read(record(current.keyword), "matchType", "match_type") !==
              record(desired.keyword).matchType)
        ) {
          throw new Error("Applied keyword differs.");
        }
      }
    }
  }
}
