/* oxlint-disable eslint/complexity -- #2252 the closed conversion-tracking write shapes stay visible at the approval boundary. */
import * as v from "valibot";

/**
 * Google Ads API v24 `ConversionActionCategoryEnum`, without UNKNOWN and
 * UNSPECIFIED. The goals guides also name CONSIDERATION and MESSAGE_LEAD, but
 * the enum reference does not, so they are left out.
 * https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionActionCategoryEnum.ConversionActionCategory
 */
export const CONVERSION_ACTION_CATEGORIES = [
  "ADD_TO_CART",
  "BEGIN_CHECKOUT",
  "BOOK_APPOINTMENT",
  "CONTACT",
  "CONVERTED_LEAD",
  "DEFAULT",
  "DOWNLOAD",
  "ENGAGEMENT",
  "GET_DIRECTIONS",
  "IMPORTED_LEAD",
  "OUTBOUND_CLICK",
  "PAGE_VIEW",
  "PHONE_CALL_LEAD",
  "PURCHASE",
  "QUALIFIED_LEAD",
  "REQUEST_QUOTE",
  "SIGNUP",
  "STORE_SALE",
  "STORE_VISIT",
  "SUBMIT_LEAD_FORM",
  "SUBSCRIBE_PAID",
  "YOUTUBE_FOLLOW_ON_VIEWS",
] as const;

/**
 * Conversion-tracking kinds the publisher may apply after approval (#2252),
 * plus the WEBPAGE conversion action create (#2259).
 */
export const GOOGLE_ADS_CONVERSION_TRACKING_OPERATION_KINDS = [
  "create-conversion-action",
  "update-conversion-action",
  "remove-conversion-action",
  "update-conversion-goal",
  "update-conversion-goal-campaign-config",
  "create-custom-conversion-goal",
  "update-custom-conversion-goal",
  "switch-campaign-to-maximize-conversions",
] as const;

const GOAL_DIMENSION = "[A-Z][A-Z0-9_]*";
const conversionActionResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/conversionActions\/\d+$/u)
);
const customConversionGoalResourceNameSchema = v.pipe(
  v.string(),
  v.regex(/^customers\/\d+\/customConversionGoals\/\d+$/u)
);
const nonEmptyTextSchema = v.pipe(v.string(), v.trim(), v.minLength(1));
const conversionActionListSchema = v.pipe(
  v.array(conversionActionResourceNameSchema),
  v.minLength(1),
  v.check(
    (names) => new Set(names).size === names.length,
    "Conversion actions must be unique."
  )
);

/**
 * The mask must list exactly the updated fields, in the builders' canonical
 * order, so one approved change has one fingerprint.
 */
function maskMatches(mask: string, paths: string[]): boolean {
  return mask === paths.join(",");
}

/** Canonical path order, matching `buildUpdateConversionActionOperations`. */
function conversionActionUpdatePaths(update: Record<string, unknown>) {
  const value = update.valueSettings as Record<string, unknown> | undefined;
  const fields: [unknown, string][] = [
    [update.name, "name"],
    [update.status, "status"],
    [update.category, "category"],
    [update.primaryForGoal, "primary_for_goal"],
    [update.countingType, "counting_type"],
    [value?.defaultValue, "value_settings.default_value"],
    [value?.defaultCurrencyCode, "value_settings.default_currency_code"],
    [value?.alwaysUseDefaultValue, "value_settings.always_use_default_value"],
    [
      update.clickThroughLookbackWindowDays,
      "click_through_lookback_window_days",
    ],
    [update.viewThroughLookbackWindowDays, "view_through_lookback_window_days"],
    [
      update.attributionModelSettings,
      "attribution_model_settings.attribution_model",
    ],
  ];
  return fields.flatMap(([field, path]) => (field === undefined ? [] : [path]));
}

const lookbackDaysSchema = (max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max));

/**
 * `ConversionAction` update. Status is `ENABLED` only: v24 rejects `HIDDEN`
 * (BLOCKED_VALUE) and `REMOVED` (INVALID_ENUM_VALUE) on update, and
 * `include_in_conversions_metric` is immutable, so it is not a field here.
 */
export const conversionActionUpdateOperationSchema = v.pipe(
  v.strictObject({
    conversionActionOperation: v.strictObject({
      update: v.strictObject({
        resourceName: conversionActionResourceNameSchema,
        name: v.optional(nonEmptyTextSchema),
        status: v.optional(v.literal("ENABLED")),
        category: v.optional(v.picklist(CONVERSION_ACTION_CATEGORIES)),
        primaryForGoal: v.optional(v.boolean()),
        countingType: v.optional(
          v.picklist(["MANY_PER_CLICK", "ONE_PER_CLICK"])
        ),
        valueSettings: v.optional(
          v.pipe(
            v.strictObject({
              defaultValue: v.optional(
                v.pipe(v.number(), v.finite(), v.minValue(0))
              ),
              defaultCurrencyCode: v.optional(
                v.pipe(v.string(), v.regex(/^[A-Z]{3}$/u))
              ),
              alwaysUseDefaultValue: v.optional(v.boolean()),
            }),
            v.minEntries(1)
          )
        ),
        clickThroughLookbackWindowDays: v.optional(lookbackDaysSchema(90)),
        viewThroughLookbackWindowDays: v.optional(lookbackDaysSchema(30)),
        attributionModelSettings: v.optional(
          v.strictObject({
            attributionModel: v.picklist([
              "GOOGLE_ADS_LAST_CLICK",
              "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
            ]),
          })
        ),
      }),
      updateMask: v.string(),
    }),
  }),
  v.check(
    ({ conversionActionOperation: { update, updateMask } }) =>
      maskMatches(updateMask, conversionActionUpdatePaths(update)),
    "Conversion action updateMask must name exactly the updated fields."
  )
);

/**
 * `ConversionAction` create (#2259): `WEBPAGE` only, `ENABLED`, and every
 * setting explicit so the approval names the whole configuration. Write-time
 * attribution accepts only last click and data-driven
 * (CANNOT_SET_RULE_BASED_ATTRIBUTION_MODELS otherwise).
 * https://developers.google.com/google-ads/api/docs/conversions/create-conversion-actions
 */
export const conversionActionCreateOperationSchema = v.strictObject({
  conversionActionOperation: v.strictObject({
    create: v.strictObject({
      name: nonEmptyTextSchema,
      type: v.literal("WEBPAGE"),
      category: v.picklist(CONVERSION_ACTION_CATEGORIES),
      status: v.literal("ENABLED"),
      primaryForGoal: v.boolean(),
      countingType: v.picklist(["MANY_PER_CLICK", "ONE_PER_CLICK"]),
      valueSettings: v.strictObject({
        defaultValue: v.pipe(v.number(), v.finite(), v.minValue(0)),
        defaultCurrencyCode: v.pipe(v.string(), v.regex(/^[A-Z]{3}$/u)),
        alwaysUseDefaultValue: v.boolean(),
      }),
      clickThroughLookbackWindowDays: lookbackDaysSchema(90),
      viewThroughLookbackWindowDays: lookbackDaysSchema(30),
      attributionModelSettings: v.strictObject({
        attributionModel: v.picklist([
          "GOOGLE_ADS_LAST_CLICK",
          "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
        ]),
      }),
    }),
  }),
});

/**
 * Settings a created conversion action needs that v24 cannot write (#2259).
 * `ConversionTrackingSetting.accepted_customer_data_terms` and
 * `enhanced_conversions_for_leads_enabled` are output only, and
 * `ConversionAction` has no enhanced-conversions field, so each becomes a
 * deterministic manual follow-up on the publisher receipt.
 * https://developers.google.com/google-ads/api/reference/rpc/v24/ConversionTrackingSetting
 */
const CONVERSION_ACTION_MANUAL_SETTINGS = [
  "ENHANCED_CONVERSIONS",
  "ENHANCED_CONVERSIONS_FOR_LEADS",
] as const;
export type ConversionActionManualSetting =
  (typeof CONVERSION_ACTION_MANUAL_SETTINGS)[number];

/**
 * The approved, non-provider setup a created action needs: the Google Tag
 * Manager event that fires on the conversion and the UI-only settings. It is
 * part of the plan fingerprint but never part of the provider request.
 */
export const conversionActionManualSetupSchema = v.pipe(
  v.strictObject({
    gtmEventName: v.optional(
      v.pipe(v.string(), v.regex(/^[A-Za-z0-9_.:-]{1,100}$/u))
    ),
    settings: v.optional(
      v.pipe(
        v.array(v.picklist(CONVERSION_ACTION_MANUAL_SETTINGS)),
        v.minLength(1),
        v.check(
          (settings) =>
            settings.join(",") === [...new Set(settings)].toSorted().join(","),
          "Manual settings must be unique and sorted."
        )
      )
    ),
  }),
  v.minEntries(1)
);
export type ConversionActionManualSetup = v.InferOutput<
  typeof conversionActionManualSetupSchema
>;

export const conversionActionRemoveOperationSchema = v.strictObject({
  conversionActionOperation: v.strictObject({
    remove: conversionActionResourceNameSchema,
  }),
});

const customerConversionGoalUpdateOperationSchema = v.strictObject({
  customerConversionGoalOperation: v.strictObject({
    update: v.strictObject({
      resourceName: v.pipe(
        v.string(),
        v.regex(
          new RegExp(
            `^customers/\\d+/customerConversionGoals/${GOAL_DIMENSION}~${GOAL_DIMENSION}$`,
            "u"
          )
        )
      ),
      biddable: v.boolean(),
    }),
    updateMask: v.literal("biddable"),
  }),
});
const campaignConversionGoalUpdateOperationSchema = v.strictObject({
  campaignConversionGoalOperation: v.strictObject({
    update: v.strictObject({
      resourceName: v.pipe(
        v.string(),
        v.regex(
          new RegExp(
            `^customers/\\d+/campaignConversionGoals/\\d+~${GOAL_DIMENSION}~${GOAL_DIMENSION}$`,
            "u"
          )
        )
      ),
      biddable: v.boolean(),
    }),
    updateMask: v.literal("biddable"),
  }),
});
export const conversionGoalUpdateOperationSchema = v.union([
  customerConversionGoalUpdateOperationSchema,
  campaignConversionGoalUpdateOperationSchema,
]);

export const conversionGoalCampaignConfigUpdateOperationSchema = v.pipe(
  v.strictObject({
    conversionGoalCampaignConfigOperation: v.strictObject({
      update: v.strictObject({
        resourceName: v.pipe(
          v.string(),
          v.regex(/^customers\/\d+\/conversionGoalCampaignConfigs\/\d+$/u)
        ),
        goalConfigLevel: v.picklist(["CAMPAIGN", "CUSTOMER"]),
        customConversionGoal: v.optional(
          customConversionGoalResourceNameSchema
        ),
      }),
      updateMask: v.picklist([
        "goal_config_level",
        "goal_config_level,custom_conversion_goal",
      ]),
    }),
  }),
  v.check(
    ({ conversionGoalCampaignConfigOperation: { update, updateMask } }) =>
      (update.customConversionGoal === undefined) ===
        (updateMask === "goal_config_level") &&
      (update.customConversionGoal === undefined ||
        update.goalConfigLevel === "CAMPAIGN"),
    "A custom conversion goal needs goalConfigLevel CAMPAIGN and its mask path."
  )
);

export const customConversionGoalCreateOperationSchema = v.strictObject({
  customConversionGoalOperation: v.strictObject({
    create: v.strictObject({
      conversionActions: conversionActionListSchema,
      name: nonEmptyTextSchema,
    }),
  }),
});

export const customConversionGoalUpdateOperationSchema = v.pipe(
  v.strictObject({
    customConversionGoalOperation: v.strictObject({
      update: v.strictObject({
        resourceName: customConversionGoalResourceNameSchema,
        name: v.optional(nonEmptyTextSchema),
        conversionActions: v.optional(conversionActionListSchema),
        status: v.optional(v.picklist(["ENABLED", "REMOVED"])),
      }),
      updateMask: v.string(),
    }),
  }),
  v.check(({ customConversionGoalOperation: { update, updateMask } }) => {
    const paths: string[] = [];
    if (update.name !== undefined) {
      paths.push("name");
    }
    if (update.conversionActions !== undefined) {
      paths.push("conversion_actions");
    }
    if (update.status !== undefined) {
      paths.push("status");
    }
    return paths.length > 0 && maskMatches(updateMask, paths);
  }, "Custom conversion goal updateMask must name exactly the updated fields.")
);

/**
 * Switch a campaign to Maximize Conversions, optionally with a target CPA.
 * v24 rejects the top-level `maximize_conversions` mask (FIELD_HAS_SUBFIELDS);
 * standard `target_cpa` is portfolio-only on Search.
 */
export const campaignMaximizeConversionsOperationSchema = v.strictObject({
  campaignOperation: v.strictObject({
    update: v.strictObject({
      resourceName: v.pipe(
        v.string(),
        v.regex(/^customers\/\d+\/campaigns\/\d+$/u)
      ),
      maximizeConversions: v.strictObject({
        targetCpaMicros: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(1))
        ),
      }),
    }),
    updateMask: v.literal("maximize_conversions.target_cpa_micros"),
  }),
});

type Operation<TSchema extends v.GenericSchema> = v.InferOutput<TSchema>;

/**
 * Every provider resource a conversion-tracking mutation names, for the plan's
 * target-account check. `undefined` means the mutation is not in this family.
 */
export function conversionTrackingMutationResourceNames(
  mutation: object
): string[] | undefined {
  if ("conversionActionOperation" in mutation) {
    const operation = (
      mutation as
        | Operation<typeof conversionActionCreateOperationSchema>
        | Operation<typeof conversionActionUpdateOperationSchema>
        | Operation<typeof conversionActionRemoveOperationSchema>
    ).conversionActionOperation;
    if ("create" in operation) {
      // A create names no existing resource; the mutate targets the plan's customer.
      return [];
    }
    return [
      "remove" in operation ? operation.remove : operation.update.resourceName,
    ];
  }
  if ("customerConversionGoalOperation" in mutation) {
    return [
      (
        mutation as Operation<
          typeof customerConversionGoalUpdateOperationSchema
        >
      ).customerConversionGoalOperation.update.resourceName,
    ];
  }
  if ("campaignConversionGoalOperation" in mutation) {
    return [
      (
        mutation as Operation<
          typeof campaignConversionGoalUpdateOperationSchema
        >
      ).campaignConversionGoalOperation.update.resourceName,
    ];
  }
  if ("conversionGoalCampaignConfigOperation" in mutation) {
    const { update } = (
      mutation as Operation<
        typeof conversionGoalCampaignConfigUpdateOperationSchema
      >
    ).conversionGoalCampaignConfigOperation;
    return [
      update.resourceName,
      ...(update.customConversionGoal ? [update.customConversionGoal] : []),
    ];
  }
  if ("customConversionGoalOperation" in mutation) {
    const operation = (
      mutation as
        | Operation<typeof customConversionGoalCreateOperationSchema>
        | Operation<typeof customConversionGoalUpdateOperationSchema>
    ).customConversionGoalOperation;
    if ("create" in operation) {
      return operation.create.conversionActions;
    }
    return [
      operation.update.resourceName,
      ...(operation.update.conversionActions ?? []),
    ];
  }
  if ("campaignOperation" in mutation) {
    return [
      (mutation as Operation<typeof campaignMaximizeConversionsOperationSchema>)
        .campaignOperation.update.resourceName,
    ];
  }
  return undefined;
}
