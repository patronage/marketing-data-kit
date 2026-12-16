import {
  assertResumePlanFingerprint,
  fingerprintMutationPlan,
} from "@patronage/connector-lifecycle";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";
import * as v from "valibot";

import {
  GOOGLE_ADS_CONVERSION_TRACKING_OPERATION_KINDS,
  campaignMaximizeConversionsOperationSchema,
  conversionActionCreateOperationSchema,
  conversionActionManualSetupSchema,
  conversionActionRemoveOperationSchema,
  conversionActionUpdateOperationSchema,
  conversionGoalCampaignConfigUpdateOperationSchema,
  conversionGoalUpdateOperationSchema,
  conversionTrackingMutationResourceNames,
  customConversionGoalCreateOperationSchema,
  customConversionGoalUpdateOperationSchema,
} from "./conversion-tracking-plan-operations.js";

const fingerprintSchema = v.pipe(v.string(), v.regex(/^sha256:[a-f0-9]{64}$/u));
const customerIdSchema = v.pipe(
  v.string(),
  v.regex(/^\d+$/u, "customerId must contain only digits.")
);

/**
 * The mutations authorized for hosted publisher plans: the optimizer's search
 * kinds and the conversion-tracking kinds (#2252).
 */
export const googleAdsMutationOperationKindSchema = v.picklist([
  "add-negative-keyword",
  "pause-positive-keyword",
  "remove-positive-keyword",
  "replace-positive-keyword",
  "rsa-bundle",
  "promote-search-term",
  ...GOOGLE_ADS_CONVERSION_TRACKING_OPERATION_KINDS,
]);
export type GoogleAdsMutationOperationKind = v.InferOutput<
  typeof googleAdsMutationOperationKindSchema
>;

const nonEmptyTextSchema = v.pipe(v.string(), v.trim(), v.minLength(1));
const adGroupResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/adGroups\/\d+$/u)
);
const campaignResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/campaigns\/\d+$/u)
);
const adResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/ads\/\d+$/u)
);
const adGroupCriterionResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/adGroupCriteria\/\d+~\d+$/u)
);
const keywordSchema = v.strictObject({
  matchType: v.picklist(["BROAD", "EXACT", "PHRASE"]),
  text: nonEmptyTextSchema,
});
const positiveCriterionCreateSchema = v.strictObject({
  create: v.strictObject({
    adGroup: adGroupResourceNameSchema,
    keyword: keywordSchema,
    status: v.literal("ENABLED"),
  }),
});
const negativeAdGroupCriterionCreateSchema = v.strictObject({
  create: v.strictObject({
    adGroup: adGroupResourceNameSchema,
    keyword: v.strictObject({
      matchType: v.picklist(["EXACT", "PHRASE"]),
      text: nonEmptyTextSchema,
    }),
    negative: v.literal(true),
  }),
});
const negativeCampaignCriterionCreateSchema = v.strictObject({
  create: v.strictObject({
    campaign: campaignResourceNameSchema,
    keyword: v.strictObject({
      matchType: v.picklist(["EXACT", "PHRASE"]),
      text: nonEmptyTextSchema,
    }),
    negative: v.literal(true),
  }),
});
const criterionRemoveSchema = v.strictObject({
  remove: adGroupCriterionResourceNameSchema,
});
const adGroupCriterionCreateOperationSchema = v.strictObject({
  adGroupCriterionOperation: positiveCriterionCreateSchema,
});
const negativeAdGroupCriterionCreateOperationSchema = v.strictObject({
  adGroupCriterionOperation: negativeAdGroupCriterionCreateSchema,
});
const negativeCampaignCriterionCreateOperationSchema = v.strictObject({
  campaignCriterionOperation: negativeCampaignCriterionCreateSchema,
});
const adGroupCriterionRemoveOperationSchema = v.strictObject({
  adGroupCriterionOperation: criterionRemoveSchema,
});
const adGroupCriterionPauseOperationSchema = v.strictObject({
  adGroupCriterionOperation: v.strictObject({
    update: v.strictObject({
      resourceName: adGroupCriterionResourceNameSchema,
      status: v.literal("PAUSED"),
    }),
    updateMask: v.literal("status"),
  }),
});
const responsiveSearchAdUpdateOperationSchema = v.strictObject({
  adOperation: v.strictObject({
    update: v.strictObject({
      resourceName: adResourceNameSchema,
      responsiveSearchAd: v.pipe(
        v.strictObject({
          descriptions: v.optional(
            v.array(
              v.strictObject({
                text: nonEmptyTextSchema,
                pinnedField: v.optional(
                  v.picklist(["DESCRIPTION_1", "DESCRIPTION_2"])
                ),
              })
            )
          ),
          headlines: v.optional(
            v.array(
              v.strictObject({
                text: nonEmptyTextSchema,
                pinnedField: v.optional(
                  v.picklist(["HEADLINE_1", "HEADLINE_2", "HEADLINE_3"])
                ),
              })
            )
          ),
          path1: v.optional(nonEmptyTextSchema),
          path2: v.optional(nonEmptyTextSchema),
        }),
        v.minEntries(1)
      ),
    }),
    updateMask: v.pipe(
      v.string(),
      v.regex(
        /^responsive_search_ad\.(?:descriptions|headlines|path1|path2)(?:,responsive_search_ad\.(?:descriptions|headlines|path1|path2))*$/u
      )
    ),
  }),
});

const responsiveSearchAdEnableOperationSchema = v.strictObject({
  adGroupAdOperation: v.strictObject({
    update: v.strictObject({
      resourceName: v.pipe(
        v.string(),
        v.regex(/^customers\/\d+\/adGroupAds\/\d+~\d+$/u)
      ),
      status: v.literal("ENABLED"),
    }),
    updateMask: v.literal("status"),
  }),
});

function providerMutationRequestSchema<
  TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
>(operations: TSchema) {
  return v.strictObject({
    /** The Google Ads REST collection invoked by this operation. */
    method: v.literal("googleAds:mutate"),
    operations,
    partialFailure: v.literal(false),
  });
}

/**
 * An approved optimizer item expressed as the provider's batch-mutate body.
 * Campaign creation and all non-optimizer mutation shapes are intentionally
 * absent from this union.
 */
export const googleAdsMutationOperationSchema = v.variant("kind", [
  v.strictObject({
    kind: v.literal("add-negative-keyword"),
    request: providerMutationRequestSchema(
      v.pipe(
        v.array(
          v.union([
            negativeAdGroupCriterionCreateOperationSchema,
            negativeCampaignCriterionCreateOperationSchema,
          ])
        ),
        v.minLength(1)
      )
    ),
  }),
  v.strictObject({
    kind: v.literal("pause-positive-keyword"),
    request: providerMutationRequestSchema(
      v.pipe(v.array(adGroupCriterionPauseOperationSchema), v.minLength(1))
    ),
  }),
  v.strictObject({
    kind: v.literal("remove-positive-keyword"),
    request: providerMutationRequestSchema(
      v.pipe(v.array(adGroupCriterionRemoveOperationSchema), v.minLength(1))
    ),
  }),
  v.strictObject({
    kind: v.literal("replace-positive-keyword"),
    request: providerMutationRequestSchema(
      v.strictTuple([
        adGroupCriterionRemoveOperationSchema,
        adGroupCriterionCreateOperationSchema,
      ])
    ),
  }),
  v.strictObject({
    kind: v.literal("rsa-bundle"),
    request: providerMutationRequestSchema(
      v.pipe(
        v.array(
          v.union([
            responsiveSearchAdUpdateOperationSchema,
            responsiveSearchAdEnableOperationSchema,
          ])
        ),
        v.minLength(1)
      )
    ),
  }),
  v.strictObject({
    kind: v.literal("promote-search-term"),
    request: providerMutationRequestSchema(
      v.pipe(v.array(adGroupCriterionCreateOperationSchema), v.minLength(1))
    ),
  }),
  // #2252: each conversion-tracking kind changes exactly one resource.
  // #2259: a create carries its approved manual setup beside the provider
  // request, so the fingerprint covers the follow-ups the operator approved.
  v.strictObject({
    kind: v.literal("create-conversion-action"),
    manualSetup: v.optional(conversionActionManualSetupSchema),
    request: providerMutationRequestSchema(
      v.strictTuple([conversionActionCreateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("update-conversion-action"),
    request: providerMutationRequestSchema(
      v.strictTuple([conversionActionUpdateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("remove-conversion-action"),
    request: providerMutationRequestSchema(
      v.strictTuple([conversionActionRemoveOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("update-conversion-goal"),
    request: providerMutationRequestSchema(
      v.strictTuple([conversionGoalUpdateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("update-conversion-goal-campaign-config"),
    request: providerMutationRequestSchema(
      v.strictTuple([conversionGoalCampaignConfigUpdateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("create-custom-conversion-goal"),
    request: providerMutationRequestSchema(
      v.strictTuple([customConversionGoalCreateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("update-custom-conversion-goal"),
    request: providerMutationRequestSchema(
      v.strictTuple([customConversionGoalUpdateOperationSchema])
    ),
  }),
  v.strictObject({
    kind: v.literal("switch-campaign-to-maximize-conversions"),
    request: providerMutationRequestSchema(
      v.strictTuple([campaignMaximizeConversionsOperationSchema])
    ),
  }),
]);
export type GoogleAdsMutationOperation = v.InferOutput<
  typeof googleAdsMutationOperationSchema
>;

export const googleAdsMutationSourceSchema = v.strictObject({
  evidenceSnapshotFingerprint: fingerprintSchema,
  reviewedProposalFingerprint: fingerprintSchema,
});
export type GoogleAdsMutationSource = v.InferOutput<
  typeof googleAdsMutationSourceSchema
>;

export const googleAdsTargetAccountSchema = v.strictObject({
  customerId: customerIdSchema,
});
export type GoogleAdsTargetAccount = v.InferOutput<
  typeof googleAdsTargetAccountSchema
>;

const googleAdsMutationPlanBodyObjectSchema = v.strictObject({
  operations: v.pipe(v.array(googleAdsMutationOperationSchema), v.minLength(1)),
  schemaVersion: v.literal("google-ads-mutation-plan.v1"),
  source: googleAdsMutationSourceSchema,
  targetAccount: googleAdsTargetAccountSchema,
});
const googleAdsMutationPlanBodySchema = googleAdsMutationPlanBodyObjectSchema;

export type GoogleAdsMutationPlanInput = v.InferOutput<
  typeof googleAdsMutationPlanBodySchema
>;

/**
 * The portable, approval-bound Google Ads mutation plan. `fingerprint` is
 * calculated from every approval-relevant field, including its target.
 */
export const googleAdsMutationPlanSchema = v.strictObject({
  ...googleAdsMutationPlanBodyObjectSchema.entries,
  fingerprint: fingerprintSchema,
});
export type GoogleAdsMutationPlan = v.InferOutput<
  typeof googleAdsMutationPlanSchema
>;

/** Connector lifecycle owns the receipt model and its execution stages. */
export type GoogleAdsMutationReceipt = ConnectorMutationReceipt;

/** Produces the exact identity a reviewer approves before publisher execution. */
export async function createGoogleAdsMutationPlan(
  input: GoogleAdsMutationPlanInput
): Promise<GoogleAdsMutationPlan> {
  const plan = v.parse(googleAdsMutationPlanBodySchema, input);
  assertTargetAccountConsistency(plan);
  return {
    ...plan,
    fingerprint: await fingerprintGoogleAdsMutationPlan(plan),
  };
}

/** Recomputes and enforces the approval binding before a lifecycle advances. */
export async function assertGoogleAdsMutationPlanFingerprint(
  plan: GoogleAdsMutationPlan
): Promise<void> {
  const parsed = v.parse(googleAdsMutationPlanSchema, plan);
  assertTargetAccountConsistency(parsed);
  assertResumePlanFingerprint(
    { planFingerprint: parsed.fingerprint },
    await fingerprintGoogleAdsMutationPlan(parsed)
  );
}

function assertTargetAccountConsistency(
  plan: Pick<GoogleAdsMutationPlanInput, "targetAccount" | "operations">
): void {
  const resourceNames = plan.operations.flatMap(({ request }) =>
    request.operations.flatMap((operation): string[] => {
      const conversionTracking =
        conversionTrackingMutationResourceNames(operation);
      if (conversionTracking) {
        return conversionTracking;
      }
      if ("adGroupAdOperation" in operation) {
        return [operation.adGroupAdOperation.update.resourceName];
      }
      if ("adOperation" in operation) {
        return [operation.adOperation.update.resourceName];
      }
      if ("campaignCriterionOperation" in operation) {
        return [operation.campaignCriterionOperation.create.campaign];
      }
      if (!("adGroupCriterionOperation" in operation)) {
        throw new Error("Unsupported provider mutation shape.");
      }
      const criterion = operation.adGroupCriterionOperation;
      if ("create" in criterion) {
        return [criterion.create.adGroup];
      }
      if ("update" in criterion) {
        return [criterion.update.resourceName];
      }
      return [criterion.remove];
    })
  );
  const mismatch = resourceNames.some(
    (name) => name.split("/")[1] !== plan.targetAccount.customerId
  );
  if (mismatch) {
    throw new Error(
      "Provider resource accounts must match targetAccount.customerId."
    );
  }
}

function fingerprintGoogleAdsMutationPlan(
  plan: GoogleAdsMutationPlanInput
): Promise<string> {
  const { fingerprint: _fingerprint, ...body } = plan as GoogleAdsMutationPlan;
  return fingerprintMutationPlan(
    v.parse(googleAdsMutationPlanBodySchema, body)
  );
}

/** Recommendation memory identity only; never substitutes for plan approval. */
export async function googleAdsMutationPlanEffectKey(
  plan: GoogleAdsMutationPlan
): Promise<string> {
  await assertGoogleAdsMutationPlanFingerprint(plan);
  const parsed = v.parse(googleAdsMutationPlanSchema, plan);
  return googleAdsMutationEffectKey({
    targetAccount: parsed.targetAccount,
    operations: parsed.operations,
  });
}

/** Known recommendation effect before review; carries no approval authority. */
export function googleAdsMutationEffectKey(
  effect: Pick<GoogleAdsMutationPlanInput, "targetAccount" | "operations">
): Promise<string> {
  const parsed = v.parse(
    v.strictObject({
      targetAccount: googleAdsTargetAccountSchema,
      operations: v.pipe(
        v.array(googleAdsMutationOperationSchema),
        v.minLength(1)
      ),
    }),
    effect
  );
  assertTargetAccountConsistency(parsed);
  return fingerprintMutationPlan({
    version: 1,
    targetAccount: parsed.targetAccount,
    // #2259: the effect is the provider request; a create's manual setup is
    // approval-bound in the plan fingerprint but changes no provider effect.
    operations: parsed.operations.map((withSetup) => {
      const { manualSetup: _setup, ...operation } = {
        manualSetup: undefined,
        ...withSetup,
      };
      return {
        ...operation,
        request: {
          ...operation.request,
          operations: operation.request.operations.map((mutation) => {
            if (!("adOperation" in mutation)) {
              return mutation;
            }
            return {
              adOperation: {
                ...mutation.adOperation,
                updateMask: [
                  ...new Set(mutation.adOperation.updateMask.split(",")),
                ]
                  .toSorted()
                  .join(","),
              },
            };
          }),
        },
      };
    }),
  });
}
