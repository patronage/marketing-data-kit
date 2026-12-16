import {
  assertGoogleAdsMutationPlanFingerprint,
  createGoogleAdsMutationPlan,
  googleAdsMutationPlanEffectKey,
  googleAdsMutationEffectKey,
  googleAdsMutationPlanSchema,
  googleAdsMutationOperationSchema,
} from "@patronage/google-ads";
import type { GoogleAdsMutationOperationKind } from "@patronage/google-ads";
import { buildSearchOptimizationMutationOperations } from "@patronage/google-ads/workflows/validate-search-optimization";
import type { SearchOptimizationMutationPlan } from "@patronage/google-ads/workflows/validate-search-optimization";
import * as v from "valibot";
import { describe, expect, it } from "vitest";

const source = {
  evidenceSnapshotFingerprint:
    "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  reviewedProposalFingerprint:
    "sha256:2222222222222222222222222222222222222222222222222222222222222222",
};

async function planFixture() {
  return createGoogleAdsMutationPlan({
    operations: [
      {
        kind: "add-negative-keyword",
        request: {
          method: "googleAds:mutate",
          operations: [
            {
              campaignCriterionOperation: {
                create: {
                  campaign: "customers/1234567890/campaigns/1",
                  keyword: { matchType: "EXACT", text: "synthetic" },
                  negative: true,
                },
              },
            },
          ],
          partialFailure: false,
        },
      },
    ],
    schemaVersion: "google-ads-mutation-plan.v1",
    source,
    targetAccount: { customerId: "1234567890" },
  });
}

function firstFixtureItem<T>(items: T[]): T {
  const [item] = items;
  if (item === undefined) {
    throw new Error("Expected non-empty synthetic fixture");
  }
  return item;
}

describe("recommendation effect memory identity", () => {
  it("uses the same known-effect identity before review without fabricated sources", async () => {
    const plan = await planFixture();
    await expect(
      googleAdsMutationEffectKey({
        targetAccount: plan.targetAccount,
        operations: plan.operations,
      })
    ).resolves.toBe(await googleAdsMutationPlanEffectKey(plan));
    expect(() =>
      googleAdsMutationEffectKey({
        targetAccount: { customerId: "9876543210" },
        operations: plan.operations,
      })
    ).toThrow(/accounts/u);
    expect(() =>
      googleAdsMutationEffectKey({
        targetAccount: plan.targetAccount,
        operations: [],
      })
    ).toThrow(/Invalid|fingerprint|Fingerprint/u);
  });

  it("normalizes set-like update masks while preserving asset and operation order", async () => {
    const original = await planFixture();
    const rsa = {
      kind: "rsa-bundle" as const,
      request: {
        method: "googleAds:mutate" as const,
        partialFailure: false as const,
        operations: [
          {
            adOperation: {
              update: {
                resourceName: "customers/1234567890/ads/2",
                responsiveSearchAd: {
                  headlines: [
                    { text: "Synthetic First" },
                    { text: "Synthetic Second" },
                  ],
                  descriptions: [{ text: "Synthetic description" }],
                },
              },
              updateMask:
                "responsive_search_ad.headlines,responsive_search_ad.descriptions",
            },
          },
        ],
      },
    };
    const body = {
      schemaVersion: original.schemaVersion,
      targetAccount: original.targetAccount,
      source: original.source,
      operations: [firstFixtureItem(original.operations), rsa],
    };
    const plan = await createGoogleAdsMutationPlan(body);
    const maskBody = structuredClone(body);
    maskBody.operations = [
      firstFixtureItem(original.operations),
      {
        ...rsa,
        request: {
          ...rsa.request,
          operations: [
            {
              adOperation: {
                ...firstFixtureItem(rsa.request.operations).adOperation,
                updateMask:
                  "responsive_search_ad.descriptions,responsive_search_ad.headlines,responsive_search_ad.headlines",
              },
            },
          ],
        },
      },
    ];
    const reorderedMask = await createGoogleAdsMutationPlan(maskBody);
    expect(reorderedMask.fingerprint).not.toBe(plan.fingerprint);
    await expect(googleAdsMutationPlanEffectKey(reorderedMask)).resolves.toBe(
      await googleAdsMutationPlanEffectKey(plan)
    );
    const reversedOperations = await createGoogleAdsMutationPlan({
      ...body,
      operations: body.operations.toReversed(),
    });
    await expect(
      googleAdsMutationPlanEffectKey(reversedOperations)
    ).resolves.not.toBe(await googleAdsMutationPlanEffectKey(plan));
    const reversedAssets = structuredClone(rsa);
    firstFixtureItem(
      reversedAssets.request.operations
    ).adOperation.update.responsiveSearchAd.headlines.reverse();
    const changedAssets = await createGoogleAdsMutationPlan({
      ...body,
      operations: [firstFixtureItem(original.operations), reversedAssets],
    });
    await expect(
      googleAdsMutationPlanEffectKey(changedAssets)
    ).resolves.not.toBe(await googleAdsMutationPlanEffectKey(plan));
  });

  it("keeps the effect stable when evidence changes while approval identity changes", async () => {
    const original = await planFixture();
    const { fingerprint: _originalFingerprint, ...body } = original;
    const refreshed = await createGoogleAdsMutationPlan({
      ...body,
      source: {
        ...original.source,
        evidenceSnapshotFingerprint: `sha256:${"a".repeat(64)}`,
      },
    });
    expect(refreshed.fingerprint).not.toBe(original.fingerprint);
    await expect(googleAdsMutationPlanEffectKey(refreshed)).resolves.toBe(
      await googleAdsMutationPlanEffectKey(original)
    );
  });

  it("changes identity for executable copy and account scope", async () => {
    const original = await planFixture();
    const { fingerprint: _originalFingerprint, ...body } = original;
    const changed = structuredClone(body);
    const changedAction = firstFixtureItem(changed.operations);
    if (changedAction.kind !== "add-negative-keyword") {
      throw new Error("Expected synthetic negative action");
    }
    const operation = firstFixtureItem(changedAction.request.operations);
    if (!("campaignCriterionOperation" in operation)) {
      throw new Error("Expected synthetic campaign negative fixture");
    }
    operation.campaignCriterionOperation.create.keyword.text = "different copy";
    const changedPlan = await createGoogleAdsMutationPlan(changed);
    await expect(googleAdsMutationPlanEffectKey(changedPlan)).resolves.not.toBe(
      await googleAdsMutationPlanEffectKey(original)
    );
    const otherAccount = structuredClone(changed);
    otherAccount.targetAccount.customerId = "9876543210";
    const otherAction = firstFixtureItem(otherAccount.operations);
    if (otherAction.kind !== "add-negative-keyword") {
      throw new Error("Expected synthetic negative action");
    }
    const otherOperation = firstFixtureItem(otherAction.request.operations);
    if (!("campaignCriterionOperation" in otherOperation)) {
      throw new Error("Expected synthetic campaign negative fixture");
    }
    otherOperation.campaignCriterionOperation.create.campaign =
      "customers/9876543210/campaigns/1";
    await expect(
      googleAdsMutationPlanEffectKey(
        await createGoogleAdsMutationPlan(otherAccount)
      )
    ).resolves.not.toBe(await googleAdsMutationPlanEffectKey(changedPlan));
  });

  it("refuses a forged approval fingerprint before computing memory identity", async () => {
    const original = await planFixture();
    await expect(
      googleAdsMutationPlanEffectKey({
        ...original,
        fingerprint: `sha256:${"f".repeat(64)}`,
      })
    ).rejects.toThrow(/Invalid|fingerprint|Fingerprint/u);
  });
});

describe("Google Ads Mutation Plan", () => {
  it("rejects a provider resource from another target account", async () => {
    const plan = await planFixture();
    const { fingerprint: _fingerprint, ...input } = plan;

    await expect(
      createGoogleAdsMutationPlan({
        ...input,
        operations: [
          {
            kind: "add-negative-keyword",
            request: {
              method: "googleAds:mutate",
              operations: [
                {
                  campaignCriterionOperation: {
                    create: {
                      campaign: "customers/9999999999/campaigns/1",
                      keyword: { matchType: "EXACT", text: "synthetic" },
                      negative: true,
                    },
                  },
                },
              ],
              partialFailure: false,
            },
          },
        ],
      })
    ).rejects.toThrow("Provider resource accounts must match");
  });

  it("creates an executable, provider-shaped plan without a validate-only flag", async () => {
    const plan = await planFixture();

    expect(plan).toMatchObject({
      operations: [
        {
          kind: "add-negative-keyword",
          request: { method: "googleAds:mutate", partialFailure: false },
        },
      ],
      targetAccount: { customerId: "1234567890" },
    });
    expect(plan).not.toHaveProperty("validateOnly");
    await expect(
      assertGoogleAdsMutationPlanFingerprint(plan)
    ).resolves.toBeUndefined();
  });

  it("rejects validation-only and campaign-create fields at the strict public schema", async () => {
    const plan = await planFixture();

    expect(
      v.safeParse(googleAdsMutationPlanSchema, { ...plan, validateOnly: true })
        .success
    ).toBeFalsy();
    expect(
      v.safeParse(googleAdsMutationPlanSchema, {
        ...plan,
        operations: [
          {
            kind: "campaign-create",
            request: {
              method: "googleAds:mutate",
              operations: [],
              partialFailure: false,
            },
          },
        ],
      }).success
    ).toBeFalsy();
  });

  it.each([
    ["target account", { targetAccount: { customerId: "9999999999" } }],
    [
      "evidence source",
      {
        source: {
          ...source,
          evidenceSnapshotFingerprint:
            "sha256:3333333333333333333333333333333333333333333333333333333333333333",
        },
      },
    ],
    [
      "provider operation",
      {
        operations: [
          {
            kind: "pause-positive-keyword",
            request: {
              method: "googleAds:mutate",
              operations: [
                {
                  adGroupCriterionOperation: {
                    update: {
                      resourceName: "customers/1234567890/adGroupCriteria/1~2",
                      status: "PAUSED",
                    },
                    updateMask: "status",
                  },
                },
              ],
              partialFailure: false,
            },
          },
        ],
      },
    ],
  ])(
    "rejects a changed %s under the existing approval fingerprint",
    async (_label, changed) => {
      const plan = await planFixture();

      await expect(
        assertGoogleAdsMutationPlanFingerprint({
          ...plan,
          ...changed,
        } as typeof plan)
      ).rejects.toThrow(
        /Mutation receipt does not match the current plan fingerprint|Provider resource accounts must match/u
      );
    }
  );

  it("accepts RSA updates but rejects an operation family that does not match its optimizer kind", async () => {
    const plan = await planFixture();

    expect(
      v.safeParse(googleAdsMutationPlanSchema, {
        ...plan,
        operations: [
          {
            kind: "rsa-bundle",
            request: {
              method: "googleAds:mutate",
              operations: [
                {
                  adOperation: {
                    update: {
                      resourceName: "customers/1234567890/ads/1",
                      responsiveSearchAd: {
                        headlines: [{ text: "Synthetic" }],
                      },
                    },
                    updateMask: "responsive_search_ad.headlines",
                  },
                },
              ],
              partialFailure: false,
            },
          },
        ],
      }).success
    ).toBeTruthy();
    expect(
      v.safeParse(googleAdsMutationPlanSchema, {
        ...plan,
        operations: [
          {
            kind: "rsa-bundle",
            request: {
              method: "googleAds:mutate",
              operations: [
                {
                  campaignCriterionOperation: {
                    create: {
                      campaign: "customers/1234567890/campaigns/1",
                      keyword: { matchType: "EXACT", text: "synthetic" },
                      negative: true,
                    },
                  },
                },
              ],
              partialFailure: false,
            },
          },
        ],
      }).success
    ).toBeFalsy();
  });
});

const customerId = "1234567890";
const adGroup = `customers/${customerId}/adGroups/1`;
const campaign = `customers/${customerId}/campaigns/1`;
const ad = `customers/${customerId}/ads/1`;
const criterion = `customers/${customerId}/adGroupCriteria/1~2`;
async function publicPlan(
  kind: GoogleAdsMutationOperationKind,
  operations: unknown[]
) {
  return createGoogleAdsMutationPlan({
    schemaVersion: "google-ads-mutation-plan.v1",
    source,
    targetAccount: { customerId },
    operations: [
      v.parse(googleAdsMutationOperationSchema, {
        kind,
        request: {
          method: "googleAds:mutate",
          partialFailure: false,
          operations,
        },
      }),
    ],
  });
}
function rsaOperation(body: unknown, resourceName = ad) {
  return {
    adOperation: {
      update: { resourceName, responsiveSearchAd: body },
      updateMask: "responsive_search_ad.headlines",
    },
  };
}
const negativeCreate = {
  adGroupCriterionOperation: {
    create: {
      adGroup,
      keyword: { text: "synthetic", matchType: "EXACT" },
      negative: true,
    },
  },
};

const providerBase = {
  candidateId: "candidate-1",
  customerId,
  adGroupId: "1",
  campaignId: "1",
  criterionId: "2",
  expectedConversions: 0,
  expectedMatchType: "EXACT" as const,
  expectedStatus: "ENABLED" as const,
  expectedText: "synthetic",
  window: { since: "2026-09-01", until: "2026-09-17" },
  keyword: { text: "synthetic", matchType: "EXACT" as const },
  searchTerm: "synthetic",
};
const producerCases: [
  GoogleAdsMutationOperationKind,
  SearchOptimizationMutationPlan,
][] = [
  [
    "add-negative-keyword",
    {
      ...providerBase,
      expectedConversions: 0,
      kind: "ad-group-negative-keyword-add",
    },
  ],
  [
    "add-negative-keyword",
    {
      ...providerBase,
      expectedConversions: 0,
      kind: "campaign-negative-keyword-add",
    },
  ],
  [
    "pause-positive-keyword",
    { ...providerBase, kind: "positive-keyword-pause" },
  ],
  [
    "remove-positive-keyword",
    { ...providerBase, kind: "positive-keyword-remove" },
  ],
  [
    "replace-positive-keyword",
    {
      ...providerBase,
      kind: "positive-keyword-replace",
      replacement: { text: "replacement", matchType: "PHRASE" },
    },
  ],
  ["promote-search-term", { ...providerBase, kind: "search-term-promotion" }],
  [
    "rsa-bundle",
    {
      ...providerBase,
      kind: "responsive-search-ad-update",
      expected: {
        headlines: [],
        descriptions: [],
        path1: null,
        path2: null,
        status: "ENABLED",
      },
      update: {
        adId: "1",
        headlines: [
          { text: "Synthetic One", pinnedField: "HEADLINE_1" },
          { text: "Synthetic Two" },
          { text: "Synthetic Three" },
        ],
        descriptions: [
          { text: "Synthetic description one" },
          { text: "Synthetic description two", pinnedField: "DESCRIPTION_2" },
        ],
        path1: "resources",
        path2: "help",
      },
    },
  ],
];

describe("public executable plan review regressions", () => {
  it.each(producerCases)(
    "roundtrips the current public %s producer",
    async (kind, providerPlan) => {
      const operations =
        buildSearchOptimizationMutationOperations(providerPlan);
      const plan = await publicPlan(kind, operations);
      expect(plan.operations[0]?.request.operations).toStrictEqual(operations);
      await expect(
        assertGoogleAdsMutationPlanFingerprint(plan)
      ).resolves.toBeUndefined();
    }
  );

  it("roundtrips the public positive promotion producer and rejects negative promotion", async () => {
    const operations = buildSearchOptimizationMutationOperations({
      kind: "search-term-promotion",
      customerId,
      candidateId: "candidate-1",
      adGroupId: "1",
      campaignId: "1",
      expectedConversions: 1,
      keyword: { text: "synthetic", matchType: "EXACT" },
      searchTerm: "synthetic",
      window: { since: "2026-09-01", until: "2026-09-17" },
    });
    const plan = await publicPlan("promote-search-term", operations);
    expect(plan.operations[0]?.request.operations).toStrictEqual(operations);
    await expect(
      assertGoogleAdsMutationPlanFingerprint(plan)
    ).resolves.toBeUndefined();
    await expect(
      publicPlan("promote-search-term", [negativeCreate])
    ).rejects.toThrow(/.+/u);
  });

  it("preserves supported position pins and literal resource-looking text without treating copy as account scope", async () => {
    const literal = "customers/999/adGroups/456";
    const negative = structuredClone(negativeCreate);
    negative.adGroupCriterionOperation.create.keyword.text = literal;
    const keywordPlan = await publicPlan("add-negative-keyword", [negative]);
    await expect(
      assertGoogleAdsMutationPlanFingerprint(keywordPlan)
    ).resolves.toBeUndefined();
    const plan = await publicPlan("rsa-bundle", [
      rsaOperation({
        headlines: [{ text: literal, pinnedField: "HEADLINE_3" }],
        descriptions: [{ text: literal, pinnedField: "DESCRIPTION_2" }],
        path1: literal,
        path2: literal,
      }),
    ]);
    await expect(
      assertGoogleAdsMutationPlanFingerprint(plan)
    ).resolves.toBeUndefined();
    expect(plan.operations[0]?.request.operations).toStrictEqual([
      rsaOperation({
        headlines: [{ text: literal, pinnedField: "HEADLINE_3" }],
        descriptions: [{ text: literal, pinnedField: "DESCRIPTION_2" }],
        path1: literal,
        path2: literal,
      }),
    ]);
  });

  it.each([
    ["body", { headlines: [{ text: "Synthetic" }], unexpected: true }],
    [
      "headline asset",
      { headlines: [{ text: "Synthetic", unexpected: true }] },
    ],
    [
      "description asset",
      { descriptions: [{ text: "Synthetic", unexpected: true }] },
    ],
    [
      "invalid headline pin",
      { headlines: [{ text: "Synthetic", pinnedField: "INVALID" }] },
    ],
    [
      "invalid description pin",
      { descriptions: [{ text: "Synthetic", pinnedField: "INVALID" }] },
    ],
    [
      "headline pin family",
      { headlines: [{ text: "Synthetic", pinnedField: "DESCRIPTION_1" }] },
    ],
    [
      "description pin family",
      { descriptions: [{ text: "Synthetic", pinnedField: "HEADLINE_1" }] },
    ],
  ])("rejects unsupported RSA %s", async (_name, body) => {
    await expect(
      publicPlan("rsa-bundle", [rsaOperation(body)])
    ).rejects.toThrow(/.+/u);
  });

  it.each([
    [
      "RSA ad",
      "rsa-bundle",
      [rsaOperation({ headlines: [{ text: "Synthetic" }] }, campaign)],
    ],
    [
      "campaign negative",
      "add-negative-keyword",
      [
        {
          campaignCriterionOperation: {
            create: {
              campaign: ad,
              keyword: { text: "synthetic", matchType: "EXACT" },
              negative: true,
            },
          },
        },
      ],
    ],
    [
      "ad-group negative",
      "add-negative-keyword",
      [
        {
          adGroupCriterionOperation: {
            create: {
              ...negativeCreate.adGroupCriterionOperation.create,
              adGroup: campaign,
            },
          },
        },
      ],
    ],
    [
      "promotion ad-group",
      "promote-search-term",
      [
        {
          adGroupCriterionOperation: {
            create: {
              adGroup: campaign,
              keyword: { text: "synthetic", matchType: "EXACT" },
              status: "ENABLED",
            },
          },
        },
      ],
    ],
    [
      "pause arbitrary",
      "pause-positive-keyword",
      [
        {
          adGroupCriterionOperation: {
            update: { resourceName: "arbitrary", status: "PAUSED" },
            updateMask: "status",
          },
        },
      ],
    ],
    [
      "pause family",
      "pause-positive-keyword",
      [
        {
          adGroupCriterionOperation: {
            update: { resourceName: campaign, status: "PAUSED" },
            updateMask: "status",
          },
        },
      ],
    ],
    [
      "pause compound",
      "pause-positive-keyword",
      [
        {
          adGroupCriterionOperation: {
            update: {
              resourceName: `customers/${customerId}/adGroupCriteria/2`,
              status: "PAUSED",
            },
            updateMask: "status",
          },
        },
      ],
    ],
    [
      "remove arbitrary",
      "remove-positive-keyword",
      [{ adGroupCriterionOperation: { remove: "arbitrary" } }],
    ],
    [
      "remove family",
      "remove-positive-keyword",
      [{ adGroupCriterionOperation: { remove: ad } }],
    ],
    [
      "replacement removal",
      "replace-positive-keyword",
      [
        { adGroupCriterionOperation: { remove: campaign } },
        {
          adGroupCriterionOperation: {
            create: {
              adGroup,
              keyword: { text: "synthetic", matchType: "EXACT" },
              status: "ENABLED",
            },
          },
        },
      ],
    ],
    [
      "replacement creation",
      "replace-positive-keyword",
      [
        { adGroupCriterionOperation: { remove: criterion } },
        {
          adGroupCriterionOperation: {
            create: {
              adGroup: ad,
              keyword: { text: "synthetic", matchType: "EXACT" },
              status: "ENABLED",
            },
          },
        },
      ],
    ],
  ] as const)(
    "rejects the wrong %s resource",
    async (_name, kind, operations) => {
      await expect(publicPlan(kind, [...operations])).rejects.toThrow(/.+/u);
    }
  );
});

describe("approved RSA enable operation remains a closed optimizer shape", () => {
  const enable = {
    kind: "rsa-bundle",
    request: {
      method: "googleAds:mutate",
      partialFailure: false,
      operations: [
        {
          adGroupAdOperation: {
            update: {
              resourceName: "customers/1234567890/adGroupAds/2001~3001",
              status: "ENABLED",
            },
            updateMask: "status",
          },
        },
      ],
    },
  };

  it("accepts the exact ENABLED association but refuses generic provider mutation fields", () => {
    expect(
      v.safeParse(googleAdsMutationOperationSchema, enable).success
    ).toBeTruthy();
    const unsupported = structuredClone(enable);
    Object.assign(
      unsupported.request.operations[0]?.adGroupAdOperation.update ?? {},
      { campaignBudget: "customers/1234567890/campaignBudgets/1" }
    );
    expect(
      v.safeParse(googleAdsMutationOperationSchema, unsupported).success
    ).toBeFalsy();
  });

  it("never approves a PAUSED positive creation under the retained public contract", () => {
    const positive = {
      kind: "promote-search-term",
      request: {
        method: "googleAds:mutate",
        partialFailure: false,
        operations: [
          {
            adGroupCriterionOperation: {
              create: {
                adGroup: "customers/1234567890/adGroups/2001",
                keyword: { text: "family help", matchType: "EXACT" },
                status: "PAUSED",
              },
            },
          },
        ],
      },
    };
    expect(
      v.safeParse(googleAdsMutationOperationSchema, positive).success
    ).toBeFalsy();
  });
});

function replaceOperation(operations: unknown[]) {
  return {
    kind: "replace-positive-keyword",
    request: {
      method: "googleAds:mutate",
      operations,
      partialFailure: false,
    },
  };
}

describe("fixed-length plan kinds refuse extra operations", () => {
  const replacement = [
    { adGroupCriterionOperation: { remove: criterion } },
    {
      adGroupCriterionOperation: {
        create: {
          adGroup,
          keyword: { text: "synthetic replacement", matchType: "EXACT" },
          status: "ENABLED",
        },
      },
    },
  ];

  it("refuses a third operation on replace-positive-keyword", () => {
    expect(
      v.safeParse(
        googleAdsMutationOperationSchema,
        replaceOperation(replacement)
      ).success
    ).toBeTruthy();
    expect(
      v.safeParse(
        googleAdsMutationOperationSchema,
        replaceOperation([...replacement, replacement[1]])
      ).success
    ).toBeFalsy();
  });

  it("refuses an operation appended after fingerprinting", async () => {
    const plan = await publicPlan("replace-positive-keyword", replacement);
    const tampered = structuredClone(plan);
    const [operation] = tampered.operations;
    if (!operation) {
      throw new Error("Expected one synthetic operation.");
    }
    (operation.request.operations as unknown[]).push(replacement[1]);
    await expect(
      assertGoogleAdsMutationPlanFingerprint(tampered)
    ).rejects.toThrow(/.+/u);
  });
});
