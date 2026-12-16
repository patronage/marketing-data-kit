import {
  assertGoogleAdsMutationPlanFingerprint,
  createGoogleAdsMutationPlan,
  googleAdsMutationPlanEffectKey,
} from "@patronage/google-ads";
import type { GoogleAdsMutationPlanInput } from "@patronage/google-ads";
import type {
  GoogleAdsClient,
  MutateInput,
  MutateResult,
} from "@patronage/google-ads/rest";
import { createWebpageConversionActions } from "@patronage/google-ads/workflows/conversion-goals";
import type { WebpageConversionActionCreate } from "@patronage/google-ads/workflows/conversion-goals";
import {
  assertConversionTrackingGuardrails,
  buildConversionTrackingMutationOperations,
  executeSearchOptimizationMutationPlan,
  verifyManualFollowUp,
} from "@patronage/google-ads/workflows/validate-search-optimization";
import type {
  ConversionActionState,
  ConversionTrackingMutationPlan,
  ManualFollowUp,
} from "@patronage/google-ads/workflows/validate-search-optimization";
import { describe, expect, it, vi } from "vitest";

const CUSTOMER_ID = "1234567890";
const CONVERSION_ID = "987654321";
const CREATED_ID = "900";
const source = {
  evidenceSnapshotFingerprint: `sha256:${"1".repeat(64)}`,
  reviewedProposalFingerprint: `sha256:${"2".repeat(64)}`,
};
const TABLE_PATTERN = /\bFROM (?<table>\w+)/u;
const RESOURCE_FILTER_PATTERN = /resource_name = '(?<resource>[^']+)'/u;

type CreatePlan = Extract<
  ConversionTrackingMutationPlan,
  { kind: "conversion-action-create" }
>;
type ManualSetup = NonNullable<
  Extract<
    GoogleAdsMutationPlanInput["operations"][number],
    { kind: "create-conversion-action" }
  >["manualSetup"]
>;

const DONATION: WebpageConversionActionCreate = {
  alwaysUseDefaultValue: false,
  attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
  category: "PURCHASE",
  clickThroughLookbackWindowDays: 30,
  countingType: "MANY_PER_CLICK",
  defaultCurrencyCode: "USD",
  defaultValue: 1,
  name: "Donation (website tag)",
  primaryForGoal: true,
  viewThroughLookbackWindowDays: 1,
};

function createPlan(
  overrides: Partial<WebpageConversionActionCreate> = {},
  accountType: "grant" | "standard" = "grant"
): CreatePlan {
  return {
    accountType,
    candidateId: "candidate-create",
    create: { ...DONATION, ...overrides },
    customerId: CUSTOMER_ID,
    kind: "conversion-action-create",
  };
}

function planInput(
  expected: ConversionTrackingMutationPlan,
  manualSetup?: ManualSetup
): GoogleAdsMutationPlanInput {
  return {
    operations: [
      {
        kind: "create-conversion-action",
        ...(manualSetup ? { manualSetup } : {}),
        request: {
          method: "googleAds:mutate",
          operations: buildConversionTrackingMutationOperations(
            expected
          ) as never,
          partialFailure: false,
        },
      },
    ],
    schemaVersion: "google-ads-mutation-plan.v1",
    source,
    targetAccount: { customerId: CUSTOMER_ID },
  };
}

function liveAction(
  overrides: Partial<ConversionActionState> = {}
): ConversionActionState {
  return {
    alwaysUseDefaultValue: DONATION.alwaysUseDefaultValue,
    attributionModel: DONATION.attributionModel,
    category: DONATION.category,
    clickThroughLookbackWindowDays: DONATION.clickThroughLookbackWindowDays,
    countingType: DONATION.countingType,
    defaultCurrencyCode: DONATION.defaultCurrencyCode,
    defaultValue: DONATION.defaultValue,
    id: CREATED_ID,
    lastConversionDate: null,
    name: DONATION.name,
    origin: "WEBSITE",
    primaryForGoal: DONATION.primaryForGoal,
    status: "ENABLED",
    type: "WEBPAGE",
    viewThroughLookbackWindowDays: DONATION.viewThroughLookbackWindowDays,
    ...overrides,
  };
}

const actionResource = (id: string) =>
  `customers/${CUSTOMER_ID}/conversionActions/${id}`;

function eventSnippet(label: string): string {
  return `<script>gtag('event', 'conversion', {'send_to': 'AW-${CONVERSION_ID}/${label}', 'value': 1.0, 'currency': 'USD'});</script>`;
}

interface LiveAccount {
  actions: ConversionActionState[];
  acceptedCustomerDataTerms: boolean;
  labels: Record<string, string>;
}

function row(state: ConversionActionState, labels: Record<string, string>) {
  const label = labels[state.id];
  return {
    conversionAction: {
      attributionModelSettings: { attributionModel: state.attributionModel },
      category: state.category,
      clickThroughLookbackWindowDays: String(
        state.clickThroughLookbackWindowDays
      ),
      countingType: state.countingType,
      id: state.id,
      name: state.name,
      origin: state.origin,
      primaryForGoal: state.primaryForGoal,
      resourceName: actionResource(state.id),
      status: state.status,
      ...(label
        ? {
            tagSnippets: [
              {
                eventSnippet: eventSnippet(label),
                globalSiteTag: `<script>gtag('config', 'AW-${CONVERSION_ID}');</script>`,
                pageFormat: "HTML",
                type: "WEBPAGE",
              },
            ],
          }
        : {}),
      type: state.type,
      // Like the REST read, a zero default value is omitted.
      valueSettings: {
        alwaysUseDefaultValue: state.alwaysUseDefaultValue,
        defaultCurrencyCode: state.defaultCurrencyCode,
        ...(state.defaultValue ? { defaultValue: state.defaultValue } : {}),
      },
      viewThroughLookbackWindowDays: String(
        state.viewThroughLookbackWindowDays
      ),
    },
    metrics: { conversionLastConversionDate: state.lastConversionDate },
  };
}

/**
 * A live account whose execute creates the action once. `afterCreate` can
 * throw to leave the outcome uncertain after the create really happened.
 */
function fakeAccount(
  live: LiveAccount,
  options: {
    afterCreate?: () => never;
    createdLabel?: string;
    /** The resource the execute response names; defaults to the created one. */
    resultId?: string;
    /** Overrides for the action the execute creates. */
    created?: Partial<ConversionActionState>;
    /** A validate-only failure the fake returns, e.g. DUPLICATE_NAME. */
    validationError?: Error;
  } = {}
) {
  const mutateCalls: MutateInput[] = [];
  const queries: string[] = [];
  const client: GoogleAdsClient = {
    mutate: vi.fn<GoogleAdsClient["mutate"]>(async (request) => {
      mutateCalls.push(structuredClone(request));
      if (request.validateOnly) {
        if (options.validationError) {
          throw options.validationError;
        }
        return { mutateOperationResponses: [], requestId: "validate-request" };
      }
      live.actions.push(liveAction(options.created));
      live.labels[CREATED_ID] = options.createdLabel ?? "AbC-dEf_123";
      options.afterCreate?.();
      return {
        mutateOperationResponses: [
          {
            conversionActionResult: {
              resourceName: actionResource(options.resultId ?? CREATED_ID),
            },
          },
        ],
        requestId: "execute-request",
      } satisfies MutateResult;
    }),
    search: vi.fn<GoogleAdsClient["search"]>(async ({ customerId, query }) => {
      if (customerId !== CUSTOMER_ID) {
        throw new Error(`Unexpected customer ${customerId}`);
      }
      queries.push(query);
      const table = TABLE_PATTERN.exec(query)?.groups?.table;
      const requestId = `read-${queries.length}`;
      if (table === "customer") {
        return {
          requestId,
          rows: [
            {
              customer: {
                conversionTrackingSetting: live.acceptedCustomerDataTerms
                  ? { acceptedCustomerDataTerms: true }
                  : {},
              },
            },
          ],
        };
      }
      if (table !== "conversion_action") {
        throw new Error(`Unexpected search: ${query}`);
      }
      const resource = RESOURCE_FILTER_PATTERN.exec(query)?.groups?.resource;
      const excludeRemoved = query.includes("status != 'REMOVED'");
      return {
        requestId,
        rows: live.actions
          .filter(
            (value) =>
              (resource === undefined ||
                actionResource(value.id) === resource) &&
              !(excludeRemoved && value.status === "REMOVED")
          )
          .map((value) => row(value, live.labels)),
      };
    }),
    searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
  };
  return { client, mutateCalls, queries };
}

function account(overrides: Partial<LiveAccount> = {}): LiveAccount {
  return {
    acceptedCustomerDataTerms: false,
    actions: [
      liveAction({
        category: "SIGNUP",
        id: "11",
        lastConversionDate: "2026-09-20",
        name: "Newsletter signup",
      }),
    ],
    labels: {},
    ...overrides,
  };
}

async function execute(
  client: GoogleAdsClient,
  expected: CreatePlan = createPlan(),
  manualSetup?: ManualSetup,
  approvalReference = "approval-create-1"
) {
  const approved = await createGoogleAdsMutationPlan(
    planInput(expected, manualSetup)
  );
  return executeSearchOptimizationMutationPlan({
    approvalReference,
    approvedFingerprint: approved.fingerprint,
    beforeExecute: async () => {},
    client,
    expected,
    plan: approved,
  });
}

/** Valibot rejects the plan at its variant, so the message is generic. */
const INVALID_PLAN = /Invalid|Manual settings/u;

function createBody(
  input: GoogleAdsMutationPlanInput
): Record<string, unknown> {
  const [operation] = input.operations;
  const [mutation] = (operation?.request.operations ?? []) as {
    conversionActionOperation: { create: Record<string, unknown> };
  }[];
  if (!mutation) {
    throw new Error("Expected a create operation.");
  }
  return mutation.conversionActionOperation.create;
}

const executes = (calls: MutateInput[]) =>
  calls.filter((call) => !call.validateOnly);
const codes = (followUps: ManualFollowUp[] | undefined) =>
  (followUps ?? []).map(({ code }) => code);

describe("create-conversion-action plan contract (#2259)", () => {
  it("fingerprints a WEBPAGE create and binds its manual setup", async () => {
    const plain = await createGoogleAdsMutationPlan(planInput(createPlan()));
    const withSetup = await createGoogleAdsMutationPlan(
      planInput(createPlan(), {
        gtmEventName: "donation_completed",
        settings: ["ENHANCED_CONVERSIONS"],
      })
    );

    await expect(
      assertGoogleAdsMutationPlanFingerprint(withSetup)
    ).resolves.toBeUndefined();
    expect(withSetup.fingerprint).not.toBe(plain.fingerprint);
    expect(plain.operations[0]?.request.operations).toStrictEqual([
      {
        conversionActionOperation: {
          create: {
            attributionModelSettings: {
              attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
            },
            category: "PURCHASE",
            clickThroughLookbackWindowDays: 30,
            countingType: "MANY_PER_CLICK",
            name: "Donation (website tag)",
            primaryForGoal: true,
            status: "ENABLED",
            type: "WEBPAGE",
            valueSettings: {
              alwaysUseDefaultValue: false,
              defaultCurrencyCode: "USD",
              defaultValue: 1,
            },
            viewThroughLookbackWindowDays: 1,
          },
        },
      },
    ]);
  });

  it.each([
    ["a non-WEBPAGE type", { type: "GOOGLE_ANALYTICS_4_CUSTOM" }],
    ["a status other than ENABLED", { status: "HIDDEN" }],
    [
      "a rule-based attribution model",
      {
        attributionModelSettings: { attributionModel: "GOOGLE_ADS_LINEAR" },
      },
    ],
    ["an output-only field", { includeInConversionsMetric: true }],
  ])("rejects a create with %s", async (_, override) => {
    const input = planInput(createPlan());
    Object.assign(createBody(input), override);

    await expect(createGoogleAdsMutationPlan(input)).rejects.toThrow(
      INVALID_PLAN
    );
  });

  it("rejects a create that omits a configuration field", async () => {
    const input = planInput(createPlan());
    delete createBody(input).viewThroughLookbackWindowDays;

    await expect(createGoogleAdsMutationPlan(input)).rejects.toThrow(
      INVALID_PLAN
    );
  });

  it("rejects unsorted or repeated manual settings", async () => {
    await expect(
      createGoogleAdsMutationPlan(
        planInput(createPlan(), {
          settings: ["ENHANCED_CONVERSIONS", "ENHANCED_CONVERSIONS"],
        })
      )
    ).rejects.toThrow(INVALID_PLAN);
    await expect(
      createGoogleAdsMutationPlan(
        planInput(createPlan(), {
          settings: ["ENHANCED_CONVERSIONS_FOR_LEADS", "ENHANCED_CONVERSIONS"],
        })
      )
    ).rejects.toThrow(INVALID_PLAN);
  });

  it("createWebpageConversionActions validates only and refuses execute mode", async () => {
    const mutate = vi.fn<GoogleAdsClient["mutate"]>(async () => ({
      mutateOperationResponses: [],
      requestId: "validate-request",
    }));
    const client = { mutate } as unknown as GoogleAdsClient;

    await expect(
      createWebpageConversionActions(client, {
        conversionActions: [DONATION],
        customerId: CUSTOMER_ID,
        mode: "execute",
      })
    ).rejects.toThrow("execute mode requires approval");
    expect(mutate).not.toHaveBeenCalled();

    await createWebpageConversionActions(client, {
      conversionActions: [DONATION],
      customerId: CUSTOMER_ID,
    });
    expect(mutate.mock.calls[0]?.[0].validateOnly).toBeTruthy();
  });
});

describe("create-conversion-action guardrails (#2259)", () => {
  const empty = {
    campaignBidding: [],
    campaignConfigs: [],
    campaignGoals: [],
    conversionActions: [],
    customConversionGoals: [],
    customerGoals: [],
  };

  it.each(["ENGAGEMENT", "DEFAULT"] as const)(
    "refuses a primary %s create on an Ad Grants account",
    (category) => {
      expect(() =>
        assertConversionTrackingGuardrails(empty, createPlan({ category }))
      ).toThrow("conversion-guardrail-grant-engagement-primary");
    }
  );

  it("allows a secondary ENGAGEMENT create on Ad Grants and a primary one on a standard account", () => {
    expect(() =>
      assertConversionTrackingGuardrails(
        empty,
        createPlan({ category: "ENGAGEMENT", primaryForGoal: false })
      )
    ).not.toThrow();
    expect(() =>
      assertConversionTrackingGuardrails(
        empty,
        createPlan({ category: "ENGAGEMENT" }, "standard")
      )
    ).not.toThrow();
  });

  it("does not refuse a primary create when another primary action counts the same goal", () => {
    expect(() =>
      assertConversionTrackingGuardrails(
        {
          ...empty,
          conversionActions: [liveAction({ id: "12", name: "GA4 donation" })],
        },
        createPlan()
      )
    ).not.toThrow();
  });
});

describe("create-conversion-action execution through the approved plan (#2259)", () => {
  it("validates, creates once, verifies by name and surfaces the conversion ID and label", async () => {
    const live = account();
    const fake = fakeAccount(live);

    const receipt = await execute(fake.client, createPlan(), {
      gtmEventName: "donation_completed",
    });

    expect(fake.mutateCalls.map((call) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(receipt.verification?.status).toBe("succeeded");
    expect(receipt.verification?.resources[0]?.resourceName).toBe(
      actionResource(CREATED_ID)
    );
    expect(receipt.conversionTag).toStrictEqual({
      conversionActionId: CREATED_ID,
      conversionActionResourceName: actionResource(CREATED_ID),
      conversionId: CONVERSION_ID,
      conversionLabel: "AbC-dEf_123",
      gtmEventName: "donation_completed",
      sendTo: `AW-${CONVERSION_ID}/AbC-dEf_123`,
    });
    const install = receipt.manualFollowUps?.find(
      ({ code }) => code === "install-conversion-tag"
    );
    expect(install?.blocking).toBeTruthy();
    expect(install?.client).toBeNull();
    expect(install?.steps.join(" ")).toContain(
      `Conversion ID ${CONVERSION_ID} and Conversion label AbC-dEf_123`
    );
    expect(install?.steps.join(" ")).toContain("“donation_completed”");
  });

  it("treats an action already present by name with the approved configuration as satisfied and never writes", async () => {
    const live = account({
      actions: [liveAction()],
      labels: { [CREATED_ID]: "Existing-Label" },
    });
    const fake = fakeAccount(live);

    const receipt = await execute(fake.client);

    expect(receipt.precheck?.status).toBe("satisfied");
    expect(fake.mutateCalls).toStrictEqual([]);
    expect(receipt.conversionTag?.sendTo).toBe(
      `AW-${CONVERSION_ID}/Existing-Label`
    );
  });

  it("keeps the follow-up setting read out of a satisfied precheck's recorded reads", async () => {
    const fake = fakeAccount(account({ actions: [liveAction()] }));

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS"],
    });

    expect(receipt.precheck?.status).toBe("satisfied");
    const precheckReads = receipt.precheck?.result as { requestId: string }[];
    expect(precheckReads.map(({ requestId }) => requestId).join(",")).toBe(
      receipt.precheck?.requestId
    );
    expect(receipt.followUpReadRequestIds).toHaveLength(1);
    expect(
      precheckReads.some(({ requestId }) =>
        receipt.followUpReadRequestIds?.includes(requestId)
      )
    ).toBeFalsy();
  });

  it("refuses as stale when a same-name action has another configuration", async () => {
    const fake = fakeAccount(
      account({ actions: [liveAction({ countingType: "ONE_PER_CLICK" })] })
    );

    const receipt = await execute(fake.client);

    expect(receipt.precheck).toBeUndefined();
    expect(receipt.preflight?.status).toBe("stale");
    expect(fake.mutateCalls).toStrictEqual([]);
  });

  it("reads back by name after an uncertain execute, and the next attempt never creates a duplicate", async () => {
    const live = account();
    const first = fakeAccount(live, {
      afterCreate: () => {
        throw new Error("socket hang up");
      },
    });

    const uncertain = await execute(first.client);

    expect(uncertain.status).toBe("ambiguous");
    expect(executes(first.mutateCalls)).toHaveLength(1);
    expect(uncertain.nameReadback?.status).toBe("found-approved");
    expect(uncertain.conversionTag?.conversionLabel).toBe("AbC-dEf_123");

    const second = fakeAccount(live);
    const replay = await execute(second.client);

    expect(replay.precheck?.status).toBe("satisfied");
    expect(second.mutateCalls).toStrictEqual([]);
    expect(
      live.actions.filter(({ name }) => name === DONATION.name)
    ).toHaveLength(1);
  });

  it("records not-found after an uncertain execute that created nothing", async () => {
    const live = account();
    const fake = fakeAccount(live);
    vi.spyOn(fake.client, "mutate").mockImplementation(async (request) => {
      if (request.validateOnly) {
        return { mutateOperationResponses: [], requestId: "validate-request" };
      }
      throw new Error("timeout");
    });

    const receipt = await execute(fake.client);

    expect(receipt.status).toBe("ambiguous");
    expect(receipt.nameReadback?.status).toBe("not-found");
    expect(receipt.manualFollowUps).toBeUndefined();
  });

  it("leaves verification ambiguous when the created resource is not the one the name read finds", async () => {
    const live = account();
    const fake = fakeAccount(live, { resultId: "901" });

    const receipt = await execute(fake.client);

    expect(receipt.verification?.status).toBe("ambiguous");
    expect(receipt.conversionTag).toBeUndefined();
  });
});

describe("manual follow-ups for a created conversion action (#2259)", () => {
  it("asks the client to accept the customer data terms when enhanced conversions are requested and the terms are not accepted", async () => {
    const fake = fakeAccount(account({ acceptedCustomerDataTerms: false }));

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS"],
    });

    expect(codes(receipt.manualFollowUps)).toStrictEqual([
      "install-conversion-tag",
      "accept-customer-data-terms",
      "turn-on-enhanced-conversions",
    ]);
    const terms = receipt.manualFollowUps?.find(
      ({ code }) => code === "accept-customer-data-terms"
    );
    expect(terms?.client?.summary).toContain("customer data terms");
    expect(terms?.where).toBe(
      "Google Ads › Goals › Settings › Customer data use"
    );
    expect(terms?.verify.check).toStrictEqual({
      customerId: CUSTOMER_ID,
      kind: "customer-data-terms-accepted",
    });
  });

  it("omits the customer data terms follow-up once the terms are accepted", async () => {
    const fake = fakeAccount(account({ acceptedCustomerDataTerms: true }));

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS"],
    });

    expect(codes(receipt.manualFollowUps)).toStrictEqual([
      "install-conversion-tag",
      "turn-on-enhanced-conversions",
    ]);
  });

  it("falls back to a generic follow-up for a read-only setting with no dedicated steps", async () => {
    const fake = fakeAccount(account({ acceptedCustomerDataTerms: true }));

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS_FOR_LEADS"],
    });

    const generic = receipt.manualFollowUps?.find(
      ({ code }) => code === "api-read-only-setting"
    );
    expect(generic?.why).toContain(
      "customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled is read-only"
    );
    expect(generic?.verify.check).toStrictEqual({
      customerId: CUSTOMER_ID,
      kind: "enhanced-conversions-for-leads-enabled",
    });
  });

  it("warns about double counting without refusing when another primary action counts the same goal", async () => {
    const fake = fakeAccount(
      account({
        actions: [
          liveAction({
            id: "12",
            name: "GA4 donation_completed",
            type: "GOOGLE_ANALYTICS_4_CUSTOM",
          }),
        ],
      })
    );

    const receipt = await execute(fake.client);

    expect(receipt.verification?.status).toBe("succeeded");
    const warning = receipt.manualFollowUps?.find(
      ({ code }) => code === "review-double-counting"
    );
    expect(warning?.blocking).toBeFalsy();
    expect(warning?.why).toContain("“GA4 donation_completed”");
  });

  it("verifies the customer data terms follow-up with a read-only check", async () => {
    const live = account({ acceptedCustomerDataTerms: false });
    const fake = fakeAccount(live);
    const followUp = {
      id: "accept-customer-data-terms:customers/1234567890",
      verify: {
        check: {
          customerId: CUSTOMER_ID,
          kind: "customer-data-terms-accepted" as const,
        },
        description: "",
      },
    };

    const before = await verifyManualFollowUp(fake.client, followUp);
    live.acceptedCustomerDataTerms = true;
    const after = await verifyManualFollowUp(fake.client, followUp);

    expect(before.status).toBe("pending");
    expect(after.status).toBe("done");
    expect(fake.mutateCalls).toStrictEqual([]);
  });
});

describe("create-conversion-action review fixes (#2259)", () => {
  it("verifies a zero default value that the read-back omits", async () => {
    const fake = fakeAccount(account(), { created: { defaultValue: 0 } });

    const receipt = await execute(fake.client, createPlan({ defaultValue: 0 }));

    expect(receipt.verification?.status).toBe("succeeded");
    expect(receipt.conversionTag?.conversionActionId).toBe(CREATED_ID);
  });

  it("records a failed validation and never executes when Google reports DUPLICATE_NAME for a name a removed action reserves", async () => {
    const fake = fakeAccount(
      account({
        actions: [
          liveAction({ id: "5", name: DONATION.name, status: "REMOVED" }),
        ],
      }),
      {
        validationError: new Error(
          "DUPLICATE_NAME: The specified conversion action name already exists."
        ),
      }
    );

    const receipt = await execute(fake.client);

    expect(receipt.precheck).toBeUndefined();
    expect(
      receipt.steps.find(({ key }) => key === "provider-validation")?.status
    ).toBe("failed");
    expect(executes(fake.mutateCalls)).toStrictEqual([]);
  });

  it("keeps manual setup in the plan fingerprint but out of the provider effect key", async () => {
    const plain = await createGoogleAdsMutationPlan(planInput(createPlan()));
    const withSetup = await createGoogleAdsMutationPlan(
      planInput(createPlan(), { gtmEventName: "donation_completed" })
    );

    expect(withSetup.fingerprint).not.toBe(plain.fingerprint);
    await expect(googleAdsMutationPlanEffectKey(withSetup)).resolves.toBe(
      await googleAdsMutationPlanEffectKey(plain)
    );
  });

  it("records the request id of the tracking-setting read the follow-ups came from", async () => {
    const fake = fakeAccount(account());

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS"],
    });

    const settingRead = fake.queries.findIndex((query) =>
      query.includes("accepted_customer_data_terms")
    );
    expect(receipt.followUpReadRequestIds).toStrictEqual([
      `read-${settingRead + 1}`,
    ]);
  });

  it("tells the client their account admin accepts the terms, never that Patronage accepts them", async () => {
    const fake = fakeAccount(account({ acceptedCustomerDataTerms: false }));

    const receipt = await execute(fake.client, createPlan(), {
      settings: ["ENHANCED_CONVERSIONS"],
    });

    const terms = receipt.manualFollowUps?.find(
      ({ code }) => code === "accept-customer-data-terms"
    );
    expect(terms?.client?.summary).toContain("account admin");
    expect(terms?.client?.summary).not.toMatch(/accept them for you/u);
    expect(terms?.steps[0]).toContain(
      "Do not accept them on the client's behalf"
    );
  });
});
