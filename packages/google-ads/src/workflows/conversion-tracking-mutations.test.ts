import {
  assertGoogleAdsMutationPlanFingerprint,
  createGoogleAdsMutationPlan,
  googleAdsMutationOperationSchema,
} from "@patronage/google-ads";
import type {
  GoogleAdsMutationOperationKind,
  GoogleAdsMutationPlan,
} from "@patronage/google-ads";
import type {
  GoogleAdsClient,
  MutateInput,
  MutateResult,
} from "@patronage/google-ads/rest";
import {
  buildUpdateConversionGoalCampaignConfigOperations,
  removeConversionActions,
  updateConversionGoalCampaignConfigs,
} from "@patronage/google-ads/workflows/conversion-goals";
import {
  assertConversionTrackingGuardrails,
  buildConversionTrackingMutationOperations,
  executeSearchOptimizationMutationPlan,
} from "@patronage/google-ads/workflows/validate-search-optimization";
import type {
  ConversionActionState,
  ConversionTrackingMutationPlan,
  ConversionTrackingSnapshot,
} from "@patronage/google-ads/workflows/validate-search-optimization";
import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";

const CUSTOMER_ID = "1234567890";
const OTHER_CUSTOMER_ID = "1234567899";
const CAMPAIGN_ID = "101";
const source = {
  evidenceSnapshotFingerprint: `sha256:${"1".repeat(64)}`,
  reviewedProposalFingerprint: `sha256:${"2".repeat(64)}`,
};
/** Fixed evaluation date for guardrails; 30 days earlier is 2026-08-28. */
const AS_OF = new Date("2026-09-27T15:00:00Z");
const TABLE_PATTERN = /\bFROM (?<table>\w+)/u;
const RESOURCE_FILTER_PATTERN = /resource_name = '(?<resource>[^']+)'/u;

type PlanOf<TKind extends ConversionTrackingMutationPlan["kind"]> = Extract<
  ConversionTrackingMutationPlan,
  { kind: TKind }
>;

/** Mirrors the executor's binding of expected kinds to approved plan kinds. */
const APPROVED_KIND = {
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
} as const satisfies Record<
  ConversionTrackingMutationPlan["kind"],
  GoogleAdsMutationOperationKind
>;

function action(
  overrides: Partial<ConversionActionState> = {}
): ConversionActionState {
  return {
    alwaysUseDefaultValue: false,
    attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
    category: "SUBMIT_LEAD_FORM",
    clickThroughLookbackWindowDays: 30,
    countingType: "ONE_PER_CLICK",
    defaultCurrencyCode: "USD",
    defaultValue: 1,
    id: "11",
    lastConversionDate: "2026-09-20",
    name: "Lead form",
    origin: "WEBSITE",
    primaryForGoal: true,
    status: "ENABLED",
    type: "WEBPAGE",
    viewThroughLookbackWindowDays: 1,
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<ConversionTrackingSnapshot> = {}
): ConversionTrackingSnapshot {
  return {
    campaignBidding: [],
    campaignConfigs: [],
    campaignGoals: [],
    conversionActions: [],
    customConversionGoals: [],
    customerGoals: [],
    ...overrides,
  };
}

const base = {
  accountType: "standard",
  candidateId: "candidate-1",
  customerId: CUSTOMER_ID,
} as const;

function actionUpdatePlan(
  overrides: Partial<PlanOf<"conversion-action-update">> = {}
): PlanOf<"conversion-action-update"> {
  return {
    ...base,
    expected: action(),
    kind: "conversion-action-update",
    update: {
      clickThroughLookbackWindowDays: 60,
      conversionActionId: "11",
      name: "Lead form v2",
    },
    ...overrides,
  };
}

function actionRemovePlan(
  overrides: Partial<PlanOf<"conversion-action-remove">> = {}
): PlanOf<"conversion-action-remove"> {
  return {
    ...base,
    expected: action(),
    kind: "conversion-action-remove",
    ...overrides,
  };
}

function customerGoalPlan(
  overrides: Partial<PlanOf<"conversion-goal-biddable-update">> = {}
): PlanOf<"conversion-goal-biddable-update"> {
  return {
    ...base,
    expectedBiddable: false,
    goal: {
      biddable: true,
      category: "PAGE_VIEW",
      origin: "WEBSITE",
      scope: "customer",
    },
    kind: "conversion-goal-biddable-update",
    ...overrides,
  };
}

function campaignGoalPlan(
  overrides: Partial<PlanOf<"conversion-goal-biddable-update">> = {}
): PlanOf<"conversion-goal-biddable-update"> {
  return {
    ...base,
    expectedBiddable: true,
    goal: {
      biddable: false,
      campaignId: CAMPAIGN_ID,
      category: "SUBMIT_LEAD_FORM",
      origin: "WEBSITE",
      scope: "campaign",
    },
    kind: "conversion-goal-biddable-update",
    ...overrides,
  };
}

function configPlan(
  overrides: Partial<PlanOf<"conversion-goal-campaign-config-update">> = {}
): PlanOf<"conversion-goal-campaign-config-update"> {
  return {
    ...base,
    expected: { customConversionGoalId: null, goalConfigLevel: "CUSTOMER" },
    kind: "conversion-goal-campaign-config-update",
    update: {
      campaignId: CAMPAIGN_ID,
      customConversionGoalId: "31",
      goalConfigLevel: "CAMPAIGN",
    },
    ...overrides,
  };
}

function customGoalCreatePlan(
  overrides: Partial<PlanOf<"custom-conversion-goal-create">> = {}
): PlanOf<"custom-conversion-goal-create"> {
  return {
    ...base,
    create: { conversionActionIds: ["11", "13"], name: "Leads only" },
    kind: "custom-conversion-goal-create",
    ...overrides,
  };
}

function customGoalUpdatePlan(
  overrides: Partial<PlanOf<"custom-conversion-goal-update">> = {}
): PlanOf<"custom-conversion-goal-update"> {
  return {
    ...base,
    expected: {
      conversionActionIds: ["11"],
      name: "Leads only",
      status: "ENABLED",
    },
    kind: "custom-conversion-goal-update",
    update: { customConversionGoalId: "31", status: "REMOVED" },
    ...overrides,
  };
}

function maximizePlan(
  overrides: Partial<PlanOf<"campaign-maximize-conversions-switch">> = {}
): PlanOf<"campaign-maximize-conversions-switch"> {
  return {
    ...base,
    campaignId: CAMPAIGN_ID,
    expected: { biddingStrategyType: "MANUAL_CPC", targetCpaMicros: null },
    kind: "campaign-maximize-conversions-switch",
    ...overrides,
  };
}

function operationFor(
  kind: GoogleAdsMutationOperationKind,
  operations: unknown[]
) {
  return {
    kind,
    request: {
      method: "googleAds:mutate" as const,
      operations: operations as never,
      partialFailure: false as const,
    },
  };
}

function planFor(
  expected: ConversionTrackingMutationPlan,
  customerId = CUSTOMER_ID
): Promise<GoogleAdsMutationPlan> {
  return createGoogleAdsMutationPlan({
    operations: [
      operationFor(
        APPROVED_KIND[expected.kind],
        buildConversionTrackingMutationOperations(expected)
      ),
    ],
    schemaVersion: "google-ads-mutation-plan.v1",
    source,
    targetAccount: { customerId },
  });
}

function operationParses(
  kind: GoogleAdsMutationOperationKind,
  mutation: unknown
): boolean {
  return v.safeParse(
    googleAdsMutationOperationSchema,
    operationFor(kind, [mutation])
  ).success;
}

const actionResource = (id: string) =>
  `customers/${CUSTOMER_ID}/conversionActions/${id}`;
const customGoalResource = (id: string) =>
  `customers/${CUSTOMER_ID}/customConversionGoals/${id}`;

const actionUpdate = (update: Record<string, unknown>, updateMask: string) => ({
  conversionActionOperation: {
    update: { resourceName: actionResource("11"), ...update },
    updateMask,
  },
});
const configUpdate = (update: Record<string, unknown>, updateMask: string) => ({
  conversionGoalCampaignConfigOperation: {
    update: {
      resourceName: `customers/${CUSTOMER_ID}/conversionGoalCampaignConfigs/${CAMPAIGN_ID}`,
      ...update,
    },
    updateMask,
  },
});
const maximizeUpdate = (updateMask: string) => ({
  campaignOperation: {
    update: {
      maximizeConversions: {},
      resourceName: `customers/${CUSTOMER_ID}/campaigns/${CAMPAIGN_ID}`,
    },
    updateMask,
  },
});
const customGoalUpdate = (updateMask: string) => ({
  customConversionGoalOperation: {
    update: {
      name: "Leads only",
      resourceName: customGoalResource("31"),
      status: "ENABLED",
    },
    updateMask,
  },
});
const customGoalCreate = (conversionActions: string[]) => ({
  customConversionGoalOperation: {
    create: { conversionActions, name: "Leads only" },
  },
});

describe("conversion-tracking plan contract", () => {
  it.each([
    ["update-conversion-action", actionUpdatePlan()],
    ["remove-conversion-action", actionRemovePlan()],
    ["update-conversion-goal (customer)", customerGoalPlan()],
    ["update-conversion-goal (campaign)", campaignGoalPlan()],
    ["update-conversion-goal-campaign-config", configPlan()],
    ["create-custom-conversion-goal", customGoalCreatePlan()],
    ["update-custom-conversion-goal", customGoalUpdatePlan()],
    ["switch-campaign-to-maximize-conversions", maximizePlan()],
    [
      "switch-campaign-to-maximize-conversions with target CPA",
      maximizePlan({ targetCpaMicros: 5_000_000 }),
    ],
  ])(
    "fingerprints a %s plan built from its expected state",
    async (_, expected) => {
      const plan = await planFor(expected);

      expect(plan.operations[0]?.kind).toBe(APPROVED_KIND[expected.kind]);
      expect(plan.operations[0]?.request.operations).toStrictEqual(
        buildConversionTrackingMutationOperations(expected)
      );
      expect(plan.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
      await expect(
        assertGoogleAdsMutationPlanFingerprint(plan)
      ).resolves.toBeUndefined();
    }
  );

  it("detects a tampered conversion-tracking operation after fingerprinting", async () => {
    const plan = await planFor(actionUpdatePlan());
    const tampered = structuredClone(plan);
    const mutation = tampered.operations[0]?.request.operations[0] as
      | { conversionActionOperation: { update: { name: string } } }
      | undefined;
    if (!mutation) {
      throw new Error("Expected one mutation.");
    }
    mutation.conversionActionOperation.update.name = "Swapped after approval";

    await expect(
      assertGoogleAdsMutationPlanFingerprint(tampered)
    ).rejects.toThrow(
      "Mutation receipt does not match the current plan fingerprint."
    );
  });

  it.each([
    [
      "a conversion action",
      actionUpdatePlan({
        customerId: OTHER_CUSTOMER_ID,
        expected: action(),
      }),
    ],
    [
      "a custom goal's conversion action",
      customGoalCreatePlan({ customerId: OTHER_CUSTOMER_ID }),
    ],
    [
      "a maximize-conversions campaign",
      maximizePlan({ customerId: OTHER_CUSTOMER_ID }),
    ],
  ])(
    "rejects %s in another customer than the target account",
    async (_, expected) => {
      await expect(planFor(expected, OTHER_CUSTOMER_ID)).resolves.toBeDefined();
      await expect(planFor(expected, CUSTOMER_ID)).rejects.toThrow(
        "Provider resource accounts must match targetAccount.customerId."
      );
    }
  );

  it("rejects a campaign config whose custom goal lives in another customer", async () => {
    const mutation = (customConversionGoal: string) => ({
      conversionGoalCampaignConfigOperation: {
        update: {
          customConversionGoal,
          goalConfigLevel: "CAMPAIGN",
          resourceName: `customers/${CUSTOMER_ID}/conversionGoalCampaignConfigs/${CAMPAIGN_ID}`,
        },
        updateMask: "goal_config_level,custom_conversion_goal",
      },
    });
    const planWith = (customConversionGoal: string) =>
      createGoogleAdsMutationPlan({
        operations: [
          operationFor("update-conversion-goal-campaign-config", [
            mutation(customConversionGoal),
          ]),
        ],
        schemaVersion: "google-ads-mutation-plan.v1",
        source,
        targetAccount: { customerId: CUSTOMER_ID },
      });

    await expect(planWith(customGoalResource("31"))).resolves.toBeDefined();
    await expect(
      planWith(`customers/${OTHER_CUSTOMER_ID}/customConversionGoals/31`)
    ).rejects.toThrow("Provider resource accounts must match");
  });

  it.each<[string, GoogleAdsMutationOperationKind, unknown, unknown]>([
    [
      "an extra conversion action field",
      "update-conversion-action",
      actionUpdate({ primaryForGoal: false }, "primary_for_goal"),
      actionUpdate(
        { includeInConversionsMetric: false, primaryForGoal: false },
        "primary_for_goal"
      ),
    ],
    [
      "an updateMask naming a field that is not updated",
      "update-conversion-action",
      actionUpdate({ primaryForGoal: false }, "primary_for_goal"),
      actionUpdate({ primaryForGoal: false }, "primary_for_goal,name"),
    ],
    [
      "an updateMask missing an updated field",
      "update-conversion-action",
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "category,primary_for_goal"
      ),
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "primary_for_goal"
      ),
    ],
    [
      "a conversion action updateMask out of canonical order",
      "update-conversion-action",
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "category,primary_for_goal"
      ),
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "primary_for_goal,category"
      ),
    ],
    [
      "a custom goal updateMask out of canonical order",
      "update-custom-conversion-goal",
      customGoalUpdate("name,status"),
      customGoalUpdate("status,name"),
    ],
    [
      "an updateMask repeating a path",
      "update-conversion-action",
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "category,primary_for_goal"
      ),
      actionUpdate(
        { category: "SIGNUP", primaryForGoal: false },
        "category,category"
      ),
    ],
    [
      "status HIDDEN on update",
      "update-conversion-action",
      actionUpdate({ status: "ENABLED" }, "status"),
      actionUpdate({ status: "HIDDEN" }, "status"),
    ],
    [
      "status REMOVED on update",
      "update-conversion-action",
      actionUpdate({ status: "ENABLED" }, "status"),
      actionUpdate({ status: "REMOVED" }, "status"),
    ],
    [
      "a rule-based attribution model",
      "update-conversion-action",
      actionUpdate(
        {
          attributionModelSettings: {
            attributionModel: "GOOGLE_ADS_LAST_CLICK",
          },
        },
        "attribution_model_settings.attribution_model"
      ),
      actionUpdate(
        {
          attributionModelSettings: {
            attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_LINEAR",
          },
        },
        "attribution_model_settings.attribution_model"
      ),
    ],
    [
      "a custom goal on goal_config_level CUSTOMER",
      "update-conversion-goal-campaign-config",
      configUpdate(
        {
          customConversionGoal: customGoalResource("31"),
          goalConfigLevel: "CAMPAIGN",
        },
        "goal_config_level,custom_conversion_goal"
      ),
      configUpdate(
        {
          customConversionGoal: customGoalResource("31"),
          goalConfigLevel: "CUSTOMER",
        },
        "goal_config_level,custom_conversion_goal"
      ),
    ],
    [
      "a custom goal without its mask path",
      "update-conversion-goal-campaign-config",
      configUpdate({ goalConfigLevel: "CAMPAIGN" }, "goal_config_level"),
      configUpdate(
        {
          customConversionGoal: customGoalResource("31"),
          goalConfigLevel: "CAMPAIGN",
        },
        "goal_config_level"
      ),
    ],
    [
      "the top-level maximize_conversions mask",
      "switch-campaign-to-maximize-conversions",
      maximizeUpdate("maximize_conversions.target_cpa_micros"),
      maximizeUpdate("maximize_conversions"),
    ],
    [
      "duplicate conversion actions in a custom goal",
      "create-custom-conversion-goal",
      customGoalCreate([actionResource("11"), actionResource("13")]),
      customGoalCreate([actionResource("11"), actionResource("11")]),
    ],
    [
      "a conversion mutation under another conversion kind",
      "remove-conversion-action",
      { conversionActionOperation: { remove: actionResource("11") } },
      actionUpdate({ primaryForGoal: false }, "primary_for_goal"),
    ],
  ])("rejects %s", (_, kind, accepted, rejected) => {
    expect(operationParses(kind, accepted)).toBeTruthy();
    expect(operationParses(kind, rejected)).toBeFalsy();
  });

  it("rejects two operations in one conversion-tracking kind", () => {
    const first = actionUpdate({ primaryForGoal: false }, "primary_for_goal");
    const second = {
      conversionActionOperation: {
        update: { primaryForGoal: false, resourceName: actionResource("13") },
        updateMask: "primary_for_goal",
      },
    };

    expect(
      v.safeParse(
        googleAdsMutationOperationSchema,
        operationFor("update-conversion-action", [first])
      ).success
    ).toBeTruthy();
    expect(
      v.safeParse(
        googleAdsMutationOperationSchema,
        operationFor("update-conversion-action", [first, second])
      ).success
    ).toBeFalsy();
  });
});

describe("conversion-tracking guardrails", () => {
  const engagement = action({
    category: "ENGAGEMENT",
    id: "12",
    name: "Scroll depth",
    primaryForGoal: false,
  });
  const accountActions = [action(), engagement];
  const leadsOnlyGoal = {
    conversionActionIds: ["11"],
    id: "31",
    name: "Leads only",
    status: "ENABLED",
  };
  const leadCampaignGoal = {
    biddable: true,
    campaignId: CAMPAIGN_ID,
    category: "SUBMIT_LEAD_FORM",
    origin: "WEBSITE",
  };
  /** The campaign bids on the lead-form goal only. */
  const leadCampaignGoals = [leadCampaignGoal];

  it.each(["ENGAGEMENT", "DEFAULT"])(
    "refuses making a %s action primary on an Ad Grants account",
    (category) => {
      const secondary = action({
        category,
        id: "12",
        name: "Secondary",
        primaryForGoal: false,
      });
      const plan = actionUpdatePlan({
        accountType: "grant",
        expected: secondary,
        update: { conversionActionId: "12", primaryForGoal: true },
      });
      const state = snapshot({ conversionActions: [action(), secondary] });

      expect(() =>
        assertConversionTrackingGuardrails(state, plan, AS_OF)
      ).toThrow("conversion-guardrail-grant-engagement-primary");
      expect(() =>
        assertConversionTrackingGuardrails(
          state,
          { ...plan, accountType: "standard" },
          AS_OF
        )
      ).not.toThrow();
    }
  );

  it("refuses recategorizing a primary action as ENGAGEMENT on an Ad Grants account", () => {
    const plan = actionUpdatePlan({
      accountType: "grant",
      update: { category: "ENGAGEMENT", conversionActionId: "11" },
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: accountActions }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-grant-engagement-primary");
  });

  it("allows an unrelated update of an already-primary ENGAGEMENT action on an Ad Grants account", () => {
    const primaryEngagement = { ...engagement, primaryForGoal: true };
    const plan = actionUpdatePlan({
      accountType: "grant",
      expected: primaryEngagement,
      update: { conversionActionId: "12", name: "Scroll depth 75%" },
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: [action(), primaryEngagement] }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses an Ad Grants custom goal that includes an ENGAGEMENT action, even a secondary one", () => {
    const plan = customGoalCreatePlan({
      accountType: "grant",
      create: { conversionActionIds: ["11", "12"], name: "Leads and scrolls" },
    });
    const state = snapshot({ conversionActions: accountActions });

    expect(() =>
      assertConversionTrackingGuardrails(state, plan, AS_OF)
    ).toThrow("conversion-guardrail-grant-engagement-primary");
    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        { ...plan, accountType: "standard" },
        AS_OF
      )
    ).not.toThrow();
    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        customGoalCreatePlan({
          accountType: "grant",
          create: { conversionActionIds: ["11"], name: "Leads only" },
        }),
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses an Ad Grants custom goal update that adds an ENGAGEMENT action", () => {
    const plan = customGoalUpdatePlan({
      accountType: "grant",
      update: {
        conversionActionIds: ["11", "12"],
        customConversionGoalId: "31",
      },
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: accountActions,
          customConversionGoals: [leadsOnlyGoal],
        }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-grant-engagement-primary");
  });

  it("refuses an Ad Grants re-enable of a custom goal that already holds an ENGAGEMENT action", () => {
    const plan = customGoalUpdatePlan({
      accountType: "grant",
      expected: {
        conversionActionIds: ["11", "12"],
        name: "Leads only",
        status: "REMOVED",
      },
      update: { customConversionGoalId: "31", status: "ENABLED" },
    });
    const state = (conversionActionIds: string[]) =>
      snapshot({
        conversionActions: accountActions,
        customConversionGoals: [
          { ...leadsOnlyGoal, conversionActionIds, status: "REMOVED" },
        ],
      });

    expect(() =>
      assertConversionTrackingGuardrails(state(["11", "12"]), plan, AS_OF)
    ).toThrow("conversion-guardrail-grant-engagement-primary");
    expect(() =>
      assertConversionTrackingGuardrails(state(["11"]), plan, AS_OF)
    ).not.toThrow();
  });

  it("refuses a custom goal update when the goal is missing from the live snapshot", () => {
    const plan = customGoalUpdatePlan({
      update: { customConversionGoalId: "31", name: "Leads renamed" },
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: [action()] }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-custom-goal-unavailable");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [action()],
          customConversionGoals: [leadsOnlyGoal],
        }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses an Ad Grants campaign config that points at a custom goal holding an ENGAGEMENT action", () => {
    const state = snapshot({
      conversionActions: accountActions,
      customConversionGoals: [
        { ...leadsOnlyGoal, conversionActionIds: ["11", "12"] },
      ],
    });
    const plan = configPlan({ accountType: "grant" });

    expect(() =>
      assertConversionTrackingGuardrails(state, plan, AS_OF)
    ).toThrow("conversion-guardrail-grant-engagement-primary");
    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        { ...plan, accountType: "standard" },
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses making an ENGAGEMENT goal biddable on an Ad Grants account", () => {
    const plan = customerGoalPlan({
      accountType: "grant",
      goal: {
        biddable: true,
        category: "ENGAGEMENT",
        origin: "WEBSITE",
        scope: "customer",
      },
    });
    const state = snapshot({ conversionActions: accountActions });

    expect(() =>
      assertConversionTrackingGuardrails(state, plan, AS_OF)
    ).toThrow("conversion-guardrail-grant-engagement-primary");
    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        { ...plan, accountType: "standard" },
        AS_OF
      )
    ).not.toThrow();
    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        customerGoalPlan({ accountType: "grant" }),
        AS_OF
      )
    ).not.toThrow();
  });

  it.each([
    [
      "demoted",
      actionUpdatePlan({
        update: { conversionActionId: "11", primaryForGoal: false },
      }),
    ],
    ["removed", actionRemovePlan()],
  ])("refuses the last enabled primary action being %s", (_, plan) => {
    const hiddenPrimary = action({
      id: "13",
      name: "Old lead",
      status: "HIDDEN",
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: [action(), engagement, hiddenPrimary] }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-last-primary-action");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [
            action(),
            action({ id: "13", name: "Phone call" }),
          ],
        }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it.each([
    ["countingType", { countingType: "MANY_PER_CLICK" as const }],
    [
      "attributionModel",
      { attributionModel: "GOOGLE_ADS_LAST_CLICK" as const },
    ],
  ])("refuses changing %s on a GA4-imported action", (_, change) => {
    const ga4 = action({ type: "GOOGLE_ANALYTICS_4_CUSTOM" });
    const state = snapshot({ conversionActions: [ga4] });
    const plan = actionUpdatePlan({
      expected: ga4,
      update: { conversionActionId: "11", ...change },
    });

    expect(() =>
      assertConversionTrackingGuardrails(state, plan, AS_OF)
    ).toThrow("conversion-guardrail-ga4-immutable-field");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: [action()] }),
        { ...plan, expected: action() },
        AS_OF
      )
    ).not.toThrow();
  });

  it("allows primaryForGoal and category changes on a GA4-imported action", () => {
    const ga4 = action({ type: "GOOGLE_ANALYTICS_4_CUSTOM" });

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [ga4, action({ id: "13", name: "Calls" })],
        }),
        actionUpdatePlan({
          expected: ga4,
          update: {
            category: "SIGNUP",
            conversionActionId: "11",
            primaryForGoal: false,
          },
        }),
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses making the last biddable customer goal with a primary action non-biddable", () => {
    const plan = customerGoalPlan({
      expectedBiddable: true,
      goal: {
        biddable: false,
        category: "SUBMIT_LEAD_FORM",
        origin: "WEBSITE",
        scope: "customer",
      },
    });
    const customerGoals = [
      { biddable: true, category: "SUBMIT_LEAD_FORM", origin: "WEBSITE" },
      { biddable: true, category: "PAGE_VIEW", origin: "WEBSITE" },
    ];

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ conversionActions: [action()], customerGoals }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-last-biddable-goal");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [
            action(),
            action({ category: "PAGE_VIEW", id: "13", name: "Thank-you page" }),
          ],
          customerGoals,
        }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses making a campaign's last biddable goal with a primary action non-biddable", () => {
    const plan = campaignGoalPlan();
    const otherCampaignGoal = {
      biddable: true,
      campaignId: "102",
      category: "PHONE_CALL_LEAD",
      origin: "CALL_FROM_ADS",
    };
    const phoneAction = action({
      category: "PHONE_CALL_LEAD",
      id: "13",
      name: "Calls",
      origin: "CALL_FROM_ADS",
    });
    const campaignGoals = [
      {
        biddable: true,
        campaignId: CAMPAIGN_ID,
        category: "SUBMIT_LEAD_FORM",
        origin: "WEBSITE",
      },
      otherCampaignGoal,
    ];

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ campaignGoals, conversionActions: [action(), phoneAction] }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-last-biddable-goal");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          campaignGoals: [
            ...campaignGoals,
            { ...otherCampaignGoal, campaignId: CAMPAIGN_ID },
          ],
          conversionActions: [action(), phoneAction],
        }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses removing a custom goal that a campaign config still uses", () => {
    const plan = customGoalUpdatePlan();
    const customConversionGoals = [
      {
        conversionActionIds: ["11"],
        id: "31",
        name: "Leads only",
        status: "ENABLED",
      },
    ];

    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          campaignConfigs: [
            {
              campaignId: CAMPAIGN_ID,
              customConversionGoalId: "31",
              goalConfigLevel: "CAMPAIGN",
            },
          ],
          conversionActions: [action()],
          customConversionGoals,
        }),
        plan,
        AS_OF
      )
    ).toThrow("conversion-guardrail-custom-goal-in-use");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          campaignConfigs: [
            {
              campaignId: CAMPAIGN_ID,
              customConversionGoalId: null,
              goalConfigLevel: "CUSTOMER",
            },
          ],
          conversionActions: [action()],
          customConversionGoals,
        }),
        plan,
        AS_OF
      )
    ).not.toThrow();
  });

  it.each([
    ["missing", []],
    [
      "removed",
      [
        {
          conversionActionIds: ["11"],
          id: "31",
          name: "Leads only",
          status: "REMOVED",
        },
      ],
    ],
  ])("refuses a campaign config pointing at a %s custom goal", (_, goals) => {
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [action()],
          customConversionGoals: goals,
        }),
        configPlan(),
        AS_OF
      )
    ).toThrow("conversion-guardrail-custom-goal-unavailable");
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          conversionActions: [action()],
          customConversionGoals: [
            {
              conversionActionIds: ["11"],
              id: "31",
              name: "Leads only",
              status: "ENABLED",
            },
          ],
        }),
        configPlan(),
        AS_OF
      )
    ).not.toThrow();
  });

  it("allows Maximize Conversions when a primary action converted exactly 30 days before asOf", () => {
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({
          campaignGoals: leadCampaignGoals,
          conversionActions: [action({ lastConversionDate: "2026-08-28" })],
        }),
        maximizePlan(),
        AS_OF
      )
    ).not.toThrow();
  });

  it("refuses Maximize Conversions on Ad Grants when only an ENGAGEMENT primary action converted", () => {
    const state = snapshot({
      campaignGoals: [
        leadCampaignGoal,
        { ...leadCampaignGoal, category: "ENGAGEMENT" },
      ],
      conversionActions: [
        action({ lastConversionDate: "2026-08-01" }),
        {
          ...engagement,
          lastConversionDate: "2026-09-26",
          primaryForGoal: true,
        },
      ],
    });

    expect(() =>
      assertConversionTrackingGuardrails(
        state,
        maximizePlan({ accountType: "grant" }),
        AS_OF
      )
    ).toThrow("conversion-guardrail-no-recent-primary-conversion");
    expect(() =>
      assertConversionTrackingGuardrails(state, maximizePlan(), AS_OF)
    ).not.toThrow();
  });

  it.each([
    [
      "its goal is not biddable for the campaign",
      [{ ...leadCampaignGoal, biddable: false }],
    ],
    [
      "only another campaign bids on its goal",
      [{ ...leadCampaignGoal, campaignId: "102" }],
    ],
    ["the campaign has no goal rows", []],
  ])(
    "refuses Maximize Conversions when the converting action is not bid on because %s",
    (_, campaignGoals) => {
      expect(() =>
        assertConversionTrackingGuardrails(
          snapshot({ campaignGoals, conversionActions: [action()] }),
          maximizePlan(),
          AS_OF
        )
      ).toThrow("conversion-guardrail-no-recent-primary-conversion");
    }
  );

  it("requires the converting action to be in a custom-goal campaign's custom goal", () => {
    const state = (conversionActionIds: string[]) =>
      snapshot({
        campaignConfigs: [
          {
            campaignId: CAMPAIGN_ID,
            customConversionGoalId: "31",
            goalConfigLevel: "CAMPAIGN",
          },
        ],
        campaignGoals: leadCampaignGoals,
        conversionActions: [
          action({ lastConversionDate: "2026-08-01" }),
          action({ id: "13", name: "Calls" }),
        ],
        customConversionGoals: [{ ...leadsOnlyGoal, conversionActionIds }],
      });

    expect(() =>
      assertConversionTrackingGuardrails(state(["11"]), maximizePlan(), AS_OF)
    ).toThrow("conversion-guardrail-no-recent-primary-conversion");
    expect(() =>
      assertConversionTrackingGuardrails(state(["13"]), maximizePlan(), AS_OF)
    ).not.toThrow();
  });

  it.each([
    [
      "the last primary conversion is 31 days old",
      [action({ lastConversionDate: "2026-08-27" })],
    ],
    [
      "no primary action ever converted",
      [action({ lastConversionDate: null })],
    ],
    [
      "only a secondary action converted recently",
      [
        action({ lastConversionDate: "2026-08-01" }),
        action({
          id: "13",
          lastConversionDate: "2026-09-26",
          primaryForGoal: false,
        }),
      ],
    ],
    [
      "only a hidden primary action converted recently",
      [action({ lastConversionDate: "2026-09-26", status: "HIDDEN" })],
    ],
  ])("refuses Maximize Conversions when %s", (_, conversionActions) => {
    expect(() =>
      assertConversionTrackingGuardrails(
        snapshot({ campaignGoals: leadCampaignGoals, conversionActions }),
        maximizePlan(),
        AS_OF
      )
    ).toThrow("conversion-guardrail-no-recent-primary-conversion");
  });
});

// --- Executor ------------------------------------------------------------

interface CampaignState {
  biddingStrategyType: string;
  id: string;
  targetCpaMicros: number | null;
}

interface GoalState {
  biddable: boolean;
  campaignId?: string;
  category: string;
  origin: string;
}

interface LiveAccount {
  actions: ConversionActionState[];
  campaignGoals: GoalState[];
  campaigns: CampaignState[];
  configs: ConversionTrackingSnapshot["campaignConfigs"];
  customGoals: ConversionTrackingSnapshot["customConversionGoals"];
  customerGoals: GoalState[];
}

function actionRow(state: ConversionActionState) {
  return {
    conversionAction: {
      attributionModelSettings: { attributionModel: state.attributionModel },
      category: state.category,
      clickThroughLookbackWindowDays: state.clickThroughLookbackWindowDays,
      countingType: state.countingType,
      id: state.id,
      name: state.name,
      origin: state.origin,
      primaryForGoal: state.primaryForGoal,
      resourceName: actionResource(state.id),
      status: state.status,
      type: state.type,
      valueSettings: {
        alwaysUseDefaultValue: state.alwaysUseDefaultValue,
        defaultCurrencyCode: state.defaultCurrencyCode,
        defaultValue: state.defaultValue,
      },
      viewThroughLookbackWindowDays: state.viewThroughLookbackWindowDays,
    },
    metrics: { conversionLastConversionDate: state.lastConversionDate },
  };
}

function rowsFor(live: LiveAccount, query: string): Record<string, unknown>[] {
  const table = TABLE_PATTERN.exec(query)?.groups?.table;
  const resourceFilter = RESOURCE_FILTER_PATTERN.exec(query)?.groups?.resource;
  switch (table) {
    case "conversion_action": {
      const excludeRemoved = query.includes("status != 'REMOVED'");
      return live.actions
        .filter(
          (value) =>
            (resourceFilter === undefined ||
              actionResource(value.id) === resourceFilter) &&
            !(excludeRemoved && value.status === "REMOVED")
        )
        .map(actionRow);
    }
    case "conversion_goal_campaign_config": {
      return live.configs.map((config) => ({
        conversionGoalCampaignConfig: {
          goalConfigLevel: config.goalConfigLevel,
          resourceName: `customers/${CUSTOMER_ID}/conversionGoalCampaignConfigs/${config.campaignId}`,
          ...(config.customConversionGoalId === null
            ? {}
            : {
                customConversionGoal: customGoalResource(
                  config.customConversionGoalId
                ),
              }),
        },
      }));
    }
    case "custom_conversion_goal": {
      return live.customGoals.map((goal) => ({
        customConversionGoal: {
          conversionActions: goal.conversionActionIds.map(actionResource),
          id: goal.id,
          name: goal.name,
          resourceName: customGoalResource(goal.id),
          status: goal.status,
        },
      }));
    }
    case "customer_conversion_goal": {
      return live.customerGoals.map((goal) => ({
        customerConversionGoal: {
          biddable: goal.biddable,
          category: goal.category,
          origin: goal.origin,
          resourceName: `customers/${CUSTOMER_ID}/customerConversionGoals/${goal.category}~${goal.origin}`,
        },
      }));
    }
    case "campaign_conversion_goal": {
      return live.campaignGoals.map((goal) => ({
        campaignConversionGoal: {
          biddable: goal.biddable,
          category: goal.category,
          origin: goal.origin,
          resourceName: `customers/${CUSTOMER_ID}/campaignConversionGoals/${goal.campaignId}~${goal.category}~${goal.origin}`,
        },
      }));
    }
    case "campaign": {
      return live.campaigns.map((campaign) => ({
        campaign: {
          biddingStrategyType: campaign.biddingStrategyType,
          id: campaign.id,
          ...(campaign.targetCpaMicros === null
            ? {}
            : {
                maximizeConversions: {
                  targetCpaMicros: String(campaign.targetCpaMicros),
                },
              }),
          resourceName: `customers/${CUSTOMER_ID}/campaigns/${campaign.id}`,
        },
      }));
    }
    default: {
      throw new Error(`Unexpected search: ${query}`);
    }
  }
}

function fakeAccount(input: {
  live: LiveAccount;
  /** Applies the approved change to the live account on execute. */
  apply: (live: LiveAccount) => void;
  executedResource: Record<string, { resourceName: string }>;
  /** Runs after the validateOnly call, before the repeated reads. */
  afterValidate?: (live: LiveAccount) => void;
}) {
  const events: string[] = [];
  const mutateCalls: MutateInput[] = [];
  let reads = 0;
  const client: GoogleAdsClient = {
    mutate: vi.fn<GoogleAdsClient["mutate"]>(async (request) => {
      mutateCalls.push(structuredClone(request));
      if (request.validateOnly) {
        events.push("validate");
        input.afterValidate?.(input.live);
        return { mutateOperationResponses: [], requestId: "validate-request" };
      }
      events.push("execute");
      input.apply(input.live);
      return {
        mutateOperationResponses: [input.executedResource],
        requestId: "execute-request",
      } satisfies MutateResult;
    }),
    search: vi.fn<GoogleAdsClient["search"]>(async ({ customerId, query }) => {
      if (customerId !== CUSTOMER_ID) {
        throw new Error(`Unexpected customer ${customerId}`);
      }
      reads += 1;
      events.push(`read:${TABLE_PATTERN.exec(query)?.groups?.table ?? "?"}`);
      return { requestId: `read-${reads}`, rows: rowsFor(input.live, query) };
    }),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  };
  return { client, events, mutateCalls };
}

function liveAccount(overrides: Partial<LiveAccount> = {}): LiveAccount {
  return {
    actions: [
      action(),
      action({ category: "PHONE_CALL_LEAD", id: "13", name: "Calls" }),
    ],
    campaignGoals: [],
    campaigns: [],
    configs: [],
    customGoals: [],
    customerGoals: [],
    ...overrides,
  };
}

const LIVE_LEAD_CAMPAIGN_GOALS: GoalState[] = [
  {
    biddable: true,
    campaignId: CAMPAIGN_ID,
    category: "SUBMIT_LEAD_FORM",
    origin: "WEBSITE",
  },
];

function todayIso(): string {
  return AS_OF.toISOString().slice(0, 10);
}

async function execute(
  expected: ConversionTrackingMutationPlan,
  client: GoogleAdsClient,
  plan?: GoogleAdsMutationPlan
) {
  const approved = plan ?? (await planFor(expected));
  const beforeExecute = vi.fn<() => Promise<void>>(async () => {});
  const receipt = await executeSearchOptimizationMutationPlan({
    approvalReference: "approval-conversion-1",
    approvedFingerprint: approved.fingerprint,
    asOf: AS_OF,
    beforeExecute,
    client,
    expected,
    plan: approved,
  });
  return { approved, beforeExecute, receipt };
}

function applyActionUpdate(live: LiveAccount): void {
  live.actions = live.actions.map((value) =>
    value.id === "11"
      ? { ...value, clickThroughLookbackWindowDays: 60, name: "Lead form v2" }
      : value
  );
}

const actionUpdateResponse = {
  conversionActionResult: { resourceName: actionResource("11") },
};
const campaignResponse = {
  campaignResult: {
    resourceName: `customers/${CUSTOMER_ID}/campaigns/${CAMPAIGN_ID}`,
  },
};

function expectValidatedThenExecuted(
  mutateCalls: MutateInput[],
  approved: GoogleAdsMutationPlan
): void {
  const approvedOperations = approved.operations[0]?.request.operations;
  expect(mutateCalls).toStrictEqual([
    {
      customerId: CUSTOMER_ID,
      operations: approvedOperations,
      partialFailure: false,
      validateOnly: true,
    },
    {
      customerId: CUSTOMER_ID,
      operations: approvedOperations,
      partialFailure: false,
      validateOnly: false,
    },
  ]);
}

describe("conversion-tracking execution through the approved plan", () => {
  it("validates, re-reads, executes and verifies a conversion action update", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });

    const { approved, beforeExecute, receipt } = await execute(
      actionUpdatePlan(),
      fake.client
    );

    expectValidatedThenExecuted(fake.mutateCalls, approved);
    expect(fake.events).toStrictEqual([
      "read:conversion_action",
      "read:conversion_action",
      "validate",
      "read:conversion_action",
      "execute",
      "read:conversion_action",
    ]);
    expect(beforeExecute).toHaveBeenCalledOnce();
    expect(receipt.precheck).toBeUndefined();
    expect(receipt.preflight).toBeUndefined();
    expect(receipt.verification?.status).toBe("succeeded");
    expect(receipt.verification?.resources).toHaveLength(1);
    expect(receipt.verification?.resources[0]?.resourceName).toBe(
      actionResource("11")
    );
  });

  it("marks a changed live conversion action stale and never executes", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount({
        actions: [action({ name: "Renamed by someone else" })],
      }),
    });

    const { receipt } = await execute(actionUpdatePlan(), fake.client);

    expect(receipt.preflight?.status).toBe("stale");
    expect(receipt.preflight?.message).toBe(
      "Conversion tracking target changed since review."
    );
    expect(fake.mutateCalls.some((call) => !call.validateOnly)).toBeFalsy();
    expect(receipt.verification).toBeUndefined();
  });

  it("marks the plan stale when the target drifts between validation and execute", async () => {
    const fake = fakeAccount({
      afterValidate: (live) => {
        live.actions = live.actions.map((value) =>
          value.id === "11"
            ? { ...value, countingType: "MANY_PER_CLICK" }
            : value
        );
      },
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });

    const { beforeExecute, receipt } = await execute(
      actionUpdatePlan(),
      fake.client
    );

    expect(fake.mutateCalls.map((call) => call.validateOnly)).toStrictEqual([
      true,
    ]);
    expect(receipt.preflight?.status).toBe("stale");
    expect(beforeExecute).not.toHaveBeenCalled();
  });

  it("records a satisfied precheck and makes no provider write when the action is already updated", async () => {
    const live = liveAccount();
    applyActionUpdate(live);
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live,
    });

    const { receipt } = await execute(actionUpdatePlan(), fake.client);

    expect(receipt.precheck?.status).toBe("satisfied");
    expect(receipt.precheck?.approvalReference).toBe("approval-conversion-1");
    expect(receipt.precheck?.requestId).toBe("read-1");
    expect(fake.mutateCalls).toStrictEqual([]);
  });

  it("refuses execution when the live snapshot fails a guardrail the evidence passed", async () => {
    const expected = actionUpdatePlan({
      update: { conversionActionId: "11", primaryForGoal: false },
    });
    const fake = fakeAccount({
      apply: () => {},
      executedResource: actionUpdateResponse,
      live: liveAccount({
        actions: [
          action(),
          action({ id: "13", name: "Calls", primaryForGoal: false }),
        ],
      }),
    });

    const { receipt } = await execute(expected, fake.client);

    expect(receipt.preflight?.status).toBe("stale");
    expect(receipt.preflight?.message).toContain(
      "conversion-guardrail-last-primary-action"
    );
    expect(fake.mutateCalls.some((call) => !call.validateOnly)).toBeFalsy();
  });

  it("leaves verification ambiguous when readback does not show the approved state", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.actions = live.actions.map((value) =>
          value.id === "11" ? { ...value, name: "Lead form v2" } : value
        );
      },
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });

    const { receipt } = await execute(actionUpdatePlan(), fake.client);

    expect(fake.mutateCalls.map((call) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(receipt.verification?.status).toBe("ambiguous");
    expect(
      receipt.steps.find((step) => step.key === "execution")?.failureDetail
    ).toBe("Applied conversion tracking state differs.");
    expect(receipt.verification?.resources[0]?.resourceName).toBe(
      actionResource("11")
    );
  });

  it("leaves verification ambiguous when the execute result names another resource", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: {
        conversionActionResult: { resourceName: actionResource("13") },
      },
      live: liveAccount(),
    });

    const { receipt } = await execute(actionUpdatePlan(), fake.client);

    expect(receipt.verification?.status).toBe("ambiguous");
    expect(
      receipt.steps.find((step) => step.key === "execution")?.failureDetail
    ).toBe("Mutation result resource does not match the approved operation.");
  });

  it("throws before any provider call when the expected kind does not match the approved plan kind", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });
    const approved = await planFor(actionUpdatePlan());

    await expect(
      execute(maximizePlan(), fake.client, approved)
    ).rejects.toThrow("Expected state does not match the approved plan kind.");
    expect(fake.client.search).not.toHaveBeenCalled();
    expect(fake.client.mutate).not.toHaveBeenCalled();
  });

  it("throws before any provider call when a conversion expected state targets a search-optimizer plan", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });
    const approved = await createGoogleAdsMutationPlan({
      operations: [
        operationFor("add-negative-keyword", [
          {
            campaignCriterionOperation: {
              create: {
                campaign: `customers/${CUSTOMER_ID}/campaigns/${CAMPAIGN_ID}`,
                keyword: { matchType: "EXACT", text: "synthetic" },
                negative: true,
              },
            },
          },
        ]),
      ],
      schemaVersion: "google-ads-mutation-plan.v1",
      source,
      targetAccount: { customerId: CUSTOMER_ID },
    });

    await expect(
      execute(actionUpdatePlan(), fake.client, approved)
    ).rejects.toThrow("Expected state does not match the approved plan kind.");
    expect(fake.client.search).not.toHaveBeenCalled();
    expect(fake.client.mutate).not.toHaveBeenCalled();
  });

  it("throws before any provider call when an update names another action than its expected state", async () => {
    const fake = fakeAccount({
      apply: applyActionUpdate,
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });
    const expected = actionUpdatePlan({
      update: { conversionActionId: "13", name: "Lead form v2" },
    });

    await expect(execute(expected, fake.client)).rejects.toThrow(
      "Expected state does not reproduce the approved operations."
    );
    expect(fake.client.search).not.toHaveBeenCalled();
    expect(fake.client.mutate).not.toHaveBeenCalled();
  });

  it.each([
    [
      "conversion action",
      actionUpdatePlan(),
      actionUpdatePlan({
        expected: action({ id: "13", name: "Calls" }),
        update: {
          clickThroughLookbackWindowDays: 60,
          conversionActionId: "13",
          name: "Lead form v2",
        },
      }),
    ],
    ["campaign", maximizePlan(), maximizePlan({ campaignId: "102" })],
  ])(
    "throws before any provider call when the expected state rebuilds operations for another %s",
    async (_, approvedExpected, expected) => {
      const fake = fakeAccount({
        apply: applyActionUpdate,
        executedResource: actionUpdateResponse,
        live: liveAccount(),
      });
      const approved = await planFor(approvedExpected);

      await expect(execute(expected, fake.client, approved)).rejects.toThrow(
        "Expected state does not reproduce the approved operations."
      );
      expect(fake.client.search).not.toHaveBeenCalled();
      expect(fake.client.mutate).not.toHaveBeenCalled();
    }
  );

  it("verifies a removal only when the action reads back REMOVED by resource name", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.actions = live.actions.map((value) =>
          value.id === "11" ? { ...value, status: "REMOVED" } : value
        );
      },
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });

    const { approved, receipt } = await execute(
      actionRemovePlan(),
      fake.client
    );

    expectValidatedThenExecuted(fake.mutateCalls, approved);
    expect(fake.events.at(-1)).toBe("read:conversion_action");
    expect(receipt.verification?.status).toBe("succeeded");
  });

  it("leaves a removal ambiguous when the resource-name readback returns no row", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.actions = live.actions.filter((value) => value.id !== "11");
      },
      executedResource: actionUpdateResponse,
      live: liveAccount(),
    });

    const { receipt } = await execute(actionRemovePlan(), fake.client);

    expect(fake.mutateCalls.map((call) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(receipt.verification?.status).toBe("ambiguous");
    expect(
      receipt.steps.find((step) => step.key === "execution")?.failureDetail
    ).toBe("Removed conversion action did not read back as REMOVED.");
    expect(receipt.verification?.resources[0]?.resourceName).toBe(
      actionResource("11")
    );
  });

  it("refuses the Maximize Conversions switch when the live custom goal excludes the converting action", async () => {
    const fake = fakeAccount({
      apply: () => {},
      executedResource: campaignResponse,
      live: liveAccount({
        actions: [
          action({ lastConversionDate: todayIso() }),
          action({ id: "13", lastConversionDate: null, name: "Calls" }),
        ],
        campaignGoals: LIVE_LEAD_CAMPAIGN_GOALS,
        campaigns: [
          {
            biddingStrategyType: "MANUAL_CPC",
            id: CAMPAIGN_ID,
            targetCpaMicros: null,
          },
        ],
        configs: [
          {
            campaignId: CAMPAIGN_ID,
            customConversionGoalId: "31",
            goalConfigLevel: "CAMPAIGN",
          },
        ],
        customGoals: [
          {
            conversionActionIds: ["13"],
            id: "31",
            name: "Calls only",
            status: "ENABLED",
          },
        ],
      }),
    });

    const { receipt } = await execute(maximizePlan(), fake.client);

    expect(receipt.preflight?.status).toBe("stale");
    expect(receipt.preflight?.message).toContain(
      "conversion-guardrail-no-recent-primary-conversion"
    );
    expect(fake.mutateCalls).toStrictEqual([]);
  });

  it("switches a campaign to Maximize Conversions and verifies the bidding readback", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.campaigns = [
          {
            biddingStrategyType: "MAXIMIZE_CONVERSIONS",
            id: CAMPAIGN_ID,
            targetCpaMicros: 5_000_000,
          },
        ];
      },
      executedResource: campaignResponse,
      live: liveAccount({
        actions: [action({ lastConversionDate: todayIso() })],
        campaignGoals: LIVE_LEAD_CAMPAIGN_GOALS,
        campaigns: [
          {
            biddingStrategyType: "MANUAL_CPC",
            id: CAMPAIGN_ID,
            targetCpaMicros: null,
          },
        ],
      }),
    });

    const { approved, receipt } = await execute(
      maximizePlan({ targetCpaMicros: 5_000_000 }),
      fake.client
    );

    expectValidatedThenExecuted(fake.mutateCalls, approved);
    expect(fake.events).toStrictEqual([
      "read:conversion_action",
      "read:campaign_conversion_goal",
      "read:conversion_goal_campaign_config",
      "read:custom_conversion_goal",
      "read:campaign",
      "read:conversion_action",
      "read:campaign_conversion_goal",
      "read:conversion_goal_campaign_config",
      "read:custom_conversion_goal",
      "read:campaign",
      "validate",
      "read:conversion_action",
      "read:campaign_conversion_goal",
      "read:conversion_goal_campaign_config",
      "read:custom_conversion_goal",
      "read:campaign",
      "execute",
      "read:conversion_action",
      "read:campaign_conversion_goal",
      "read:conversion_goal_campaign_config",
      "read:custom_conversion_goal",
      "read:campaign",
    ]);
    expect(receipt.verification?.status).toBe("succeeded");
  });

  it("records a satisfied precheck when the campaign already uses Maximize Conversions", async () => {
    const fake = fakeAccount({
      apply: () => {},
      executedResource: campaignResponse,
      live: liveAccount({
        actions: [action({ lastConversionDate: todayIso() })],
        campaignGoals: LIVE_LEAD_CAMPAIGN_GOALS,
        campaigns: [
          {
            biddingStrategyType: "MAXIMIZE_CONVERSIONS",
            id: CAMPAIGN_ID,
            targetCpaMicros: null,
          },
        ],
      }),
    });

    const { receipt } = await execute(maximizePlan(), fake.client);

    expect(receipt.precheck?.status).toBe("satisfied");
    expect(fake.mutateCalls).toStrictEqual([]);
  });

  it("refuses the Maximize Conversions switch when live primary actions stopped converting", async () => {
    const fake = fakeAccount({
      apply: () => {},
      executedResource: campaignResponse,
      live: liveAccount({
        actions: [action({ lastConversionDate: "2020-01-01" })],
        campaignGoals: LIVE_LEAD_CAMPAIGN_GOALS,
        campaigns: [
          {
            biddingStrategyType: "MANUAL_CPC",
            id: CAMPAIGN_ID,
            targetCpaMicros: null,
          },
        ],
      }),
    });

    const { receipt } = await execute(maximizePlan(), fake.client);

    expect(receipt.preflight?.status).toBe("stale");
    expect(receipt.preflight?.message).toContain(
      "conversion-guardrail-no-recent-primary-conversion"
    );
    expect(fake.mutateCalls).toStrictEqual([]);
  });

  it("leaves a Maximize Conversions switch ambiguous when readback shows a different target CPA", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.campaigns = [
          {
            biddingStrategyType: "MAXIMIZE_CONVERSIONS",
            id: CAMPAIGN_ID,
            targetCpaMicros: 7_000_000,
          },
        ];
      },
      executedResource: campaignResponse,
      live: liveAccount({
        actions: [action({ lastConversionDate: todayIso() })],
        campaignGoals: LIVE_LEAD_CAMPAIGN_GOALS,
        campaigns: [
          {
            biddingStrategyType: "MANUAL_CPC",
            id: CAMPAIGN_ID,
            targetCpaMicros: null,
          },
        ],
      }),
    });

    const { receipt } = await execute(
      maximizePlan({ targetCpaMicros: 5_000_000 }),
      fake.client
    );

    expect(receipt.verification?.status).toBe("ambiguous");
  });

  it("makes a customer conversion goal biddable and verifies the goal readback", async () => {
    const fake = fakeAccount({
      apply: (live) => {
        live.customerGoals = live.customerGoals.map((goal) =>
          goal.category === "PAGE_VIEW" ? { ...goal, biddable: true } : goal
        );
      },
      executedResource: {
        customerConversionGoalResult: {
          resourceName: `customers/${CUSTOMER_ID}/customerConversionGoals/PAGE_VIEW~WEBSITE`,
        },
      },
      live: liveAccount({
        customerGoals: [
          { biddable: true, category: "SUBMIT_LEAD_FORM", origin: "WEBSITE" },
          { biddable: false, category: "PAGE_VIEW", origin: "WEBSITE" },
        ],
      }),
    });

    const { approved, receipt } = await execute(
      customerGoalPlan(),
      fake.client
    );

    expectValidatedThenExecuted(fake.mutateCalls, approved);
    expect(fake.events).toStrictEqual([
      "read:conversion_action",
      "read:customer_conversion_goal",
      "read:conversion_action",
      "read:customer_conversion_goal",
      "validate",
      "read:conversion_action",
      "read:customer_conversion_goal",
      "execute",
      "read:conversion_action",
      "read:customer_conversion_goal",
    ]);
    expect(receipt.verification?.status).toBe("succeeded");
  });

  it("refuses making a campaign's last biddable goal non-biddable against the live campaign goals", async () => {
    const fake = fakeAccount({
      apply: () => {},
      executedResource: {},
      live: liveAccount({
        campaignGoals: [
          {
            biddable: true,
            campaignId: CAMPAIGN_ID,
            category: "SUBMIT_LEAD_FORM",
            origin: "WEBSITE",
          },
        ],
      }),
    });

    const { receipt } = await execute(campaignGoalPlan(), fake.client);

    expect(fake.events).toContain("read:campaign_conversion_goal");
    expect(receipt.preflight?.message).toContain(
      "conversion-guardrail-last-biddable-goal"
    );
    expect(fake.mutateCalls).toStrictEqual([]);
  });
});

function recordingClient() {
  return {
    mutate: vi.fn<GoogleAdsClient["mutate"]>(async () => ({
      mutateOperationResponses: [],
      requestId: "validate-request",
    })),
    search: vi.fn<GoogleAdsClient["search"]>(),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  } satisfies GoogleAdsClient;
}

describe("conversion-goal validate-only builders", () => {
  it("removeConversionActions refuses execute mode without calling mutate", async () => {
    const client = recordingClient();

    await expect(
      removeConversionActions(client, {
        conversionActionIds: ["11"],
        customerId: CUSTOMER_ID,
        mode: "execute",
      })
    ).rejects.toThrow("removeConversionActions execute mode requires approval");
    expect(client.mutate).not.toHaveBeenCalled();

    await removeConversionActions(client, {
      conversionActionIds: ["11"],
      customerId: CUSTOMER_ID,
    });
    expect(client.mutate).toHaveBeenCalledWith({
      customerId: CUSTOMER_ID,
      operations: [
        { conversionActionOperation: { remove: actionResource("11") } },
      ],
      partialFailure: undefined,
      validateOnly: true,
    });
  });

  it("updateConversionGoalCampaignConfigs refuses execute mode without calling mutate", async () => {
    const client = recordingClient();
    const campaignConfigs = [
      {
        campaignId: CAMPAIGN_ID,
        customConversionGoalId: "31",
        goalConfigLevel: "CAMPAIGN" as const,
      },
    ];

    await expect(
      updateConversionGoalCampaignConfigs(client, {
        campaignConfigs,
        customerId: CUSTOMER_ID,
        mode: "execute",
      })
    ).rejects.toThrow(
      "updateConversionGoalCampaignConfigs execute mode requires approval"
    );
    expect(client.mutate).not.toHaveBeenCalled();

    await updateConversionGoalCampaignConfigs(client, {
      campaignConfigs,
      customerId: CUSTOMER_ID,
      mode: "validate",
    });
    expect(client.mutate).toHaveBeenCalledOnce();
    expect(client.mutate.mock.calls[0]?.[0].validateOnly).toBeTruthy();
  });

  it("refuses a custom goal on a CUSTOMER-level campaign config", () => {
    expect(() =>
      buildUpdateConversionGoalCampaignConfigOperations({
        campaignConfigs: [
          {
            campaignId: CAMPAIGN_ID,
            customConversionGoalId: "31",
            goalConfigLevel: "CUSTOMER",
          },
        ],
        customerId: CUSTOMER_ID,
      })
    ).toThrow("customConversionGoalId requires goalConfigLevel CAMPAIGN.");
    expect(
      buildUpdateConversionGoalCampaignConfigOperations({
        campaignConfigs: [
          { campaignId: CAMPAIGN_ID, goalConfigLevel: "CUSTOMER" },
        ],
        customerId: CUSTOMER_ID,
      })
    ).toStrictEqual([
      {
        conversionGoalCampaignConfigOperation: {
          update: {
            goalConfigLevel: "CUSTOMER",
            resourceName: `customers/${CUSTOMER_ID}/conversionGoalCampaignConfigs/${CAMPAIGN_ID}`,
          },
          updateMask: "goal_config_level",
        },
      },
    ]);
  });
});
