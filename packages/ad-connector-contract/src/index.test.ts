import { describe, expect, it } from "vitest";

import { canadaLeadSpec, exampleSpec } from "./conformance.js";
import {
  campaignSpecProblems,
  computedSpendEffect,
  createAdActionPlan,
  inertSpendEffect,
  prepareSpecFor,
  reconcileAdActionSteps,
  resolveSchedule,
  runAdActionSteps,
  spendEffectsEqual,
} from "./index.js";
import type {
  AdActionPlan,
  AdConnectorManifest,
  CampaignSpec,
  ClassifiedFailure,
} from "./index.js";
import {
  moneyFromMicros,
  moneyFromMinorUnits,
  moneyToMajor,
  moneyToMicros,
  moneyToMinorUnits,
  moneyToNative,
} from "./money.js";

const classifyFailure = (error: unknown): ClassifiedFailure => ({
  detail: String(error),
  kind: "provider",
  outcome: String(error).includes("timeout") ? "ambiguous" : "failed",
});

const daily20 = {
  amount: { amount: "20.00", currency: "USD" },
  period: "daily",
} as const;

describe("money", () => {
  it("converts exactly between core money and native units", () => {
    expect(moneyToMicros({ amount: "20.00", currency: "USD" })).toBe(
      20_000_000
    );
    expect(moneyFromMicros(4_000_000, "USD")).toStrictEqual({
      amount: "4.00",
      currency: "USD",
    });
    expect(moneyToMinorUnits({ amount: "1999", currency: "JPY" })).toBe(1999);
    expect(moneyFromMinorUnits(12_345, "KWD")).toStrictEqual({
      amount: "12.345",
      currency: "KWD",
    });
    expect(moneyToMajor({ amount: "20.00", currency: "USD" })).toBe(20);
    expect(
      moneyToNative({ amount: "20.00", currency: "USD" }, "decimal_string")
    ).toBe("20.00");
  });

  it("refuses precision a currency does not have", () => {
    expect(() => moneyToMinorUnits({ amount: "1.5", currency: "JPY" })).toThrow(
      "JPY has no minor unit"
    );
    expect(() => moneyFromMicros(1, "USD")).toThrow("USD");
  });
});

describe("the daily-or-total rule", () => {
  it("accepts both shared fixtures", () => {
    expect(campaignSpecProblems(exampleSpec)).toStrictEqual([]);
    expect(campaignSpecProblems(canadaLeadSpec)).toStrictEqual([]);
  });

  it("refuses a total budget with no end", () => {
    const spec = {
      ...exampleSpec,
      budget: {
        amount: { amount: "600.00", currency: "USD" },
        period: "total",
      },
      schedule: { start: "on_turn_on" },
    };
    expect(campaignSpecProblems(spec)).toContainEqual({
      message: "A total budget needs an end date.",
      path: ["schedule", "end"],
    });
  });

  it("refuses a budget on the campaign and a group", () => {
    const [group] = exampleSpec.groups;
    const spec = { ...exampleSpec, groups: [{ ...group, budget: daily20 }] };
    expect(campaignSpecProblems(spec).map(({ path }) => path)).toContainEqual([
      "budget",
    ]);
  });

  it("refuses a bare budget number", () => {
    const spec = { ...exampleSpec, budget: 20 };
    expect(campaignSpecProblems(spec).length).toBeGreaterThan(0);
  });
});

function groupOnlyManifest(): AdConnectorManifest<"group_only", unknown> {
  return {
    audience: { geo: ["country"], languages: true },
    bids: { automatic: [], capped: ["click"], manual: ["click"] },
    budgets: { daily: ["group"], total: ["campaign"] },
    capabilities: {},
    creatives: {
      kinds: ["image"],
      text: {
        bodies: { max: 1, maxLength: 600, min: 1 },
        headlines: { max: 1, maxLength: 200, min: 1 },
      },
    },
    displayName: "Group Only",
    id: "group_only",
    levels: { ad: "Creative", campaign: "Campaign group", group: "Campaign" },
    money: { currencies: ["USD"], units: {} },
    objectives: {
      awareness: "A",
      conversions: "C",
      engagement: "E",
      leads: "L",
      traffic: "T",
    },
  } as unknown as AdConnectorManifest<"group_only", unknown>;
}

describe(prepareSpecFor, () => {
  it("moves a campaign's daily budget onto its one group, keeping the period", () => {
    const prepared = prepareSpecFor(groupOnlyManifest(), exampleSpec);
    expect(prepared).toMatchObject({ budgetLevel: "group" });
    expect("omittedText" in prepared && prepared.omittedText).toStrictEqual([
      {
        ad: "faster-pages-1",
        field: "headlines",
        text: "Faster pages, less upkeep",
      },
      {
        ad: "faster-pages-1",
        field: "headlines",
        text: "Plan your site migration",
      },
      {
        ad: "faster-pages-1",
        field: "bodies",
        text: "Get a migration plan for your site in a week.",
      },
    ]);
  });

  it("refuses a campaign daily budget across two groups by naming the native level", () => {
    const [group] = exampleSpec.groups;
    if (!group) {
      throw new Error("fixture changed");
    }
    const spec: CampaignSpec = {
      ...exampleSpec,
      groups: [
        group,
        {
          ...group,
          ads: group.ads.map((ad) => ({ ...ad, id: `${ad.id}-b` })),
          id: "second",
        },
      ],
    };
    expect(prepareSpecFor(groupOnlyManifest(), spec)).toStrictEqual({
      problems: [
        {
          message: "Group Only holds a daily budget only on its Campaign.",
          path: ["budget"],
        },
      ],
    });
  });

  it("refuses a currency the platform does not take", () => {
    const prepared = prepareSpecFor(groupOnlyManifest(), canadaLeadSpec);
    expect(
      "problems" in prepared &&
        prepared.problems.map(({ path }) => path.join("."))
    ).toContain("currency");
  });
});

describe(resolveSchedule, () => {
  const now = new Date("2027-01-10T15:00:00Z");

  it("leaves an on_turn_on start to the platform", () => {
    expect(
      resolveSchedule({ end: "2027-03-31", start: "on_turn_on" }, now)
    ).toStrictEqual({ end: "2027-03-31" });
  });

  it("counts afterDays from an on_execute start", () => {
    expect(
      resolveSchedule({ end: { afterDays: 30 }, start: "on_execute" }, now)
    ).toStrictEqual({ end: "2027-02-09", start: "2027-01-10" });
  });
});

async function pausePlan(): Promise<AdActionPlan> {
  return createAdActionPlan({
    account: "act_1",
    action: "pause",
    authorization: "connection",
    connector: "example_ads",
    effect: inertSpendEffect(),
    native: { id: "c1" },
    review: {
      links: [],
      notes: [],
      objects: [],
      omittedText: [],
      summary: "pause",
    },
    target: { id: "c1", level: "campaign" },
  });
}

describe(runAdActionSteps, () => {
  it("fingerprints the plan and records each step", async () => {
    const plan = await pausePlan();
    expect(plan.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/u);
    const receipt = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1" },
      plan,
      steps: [
        {
          key: "campaign:c1",
          run: async () => ({
            providerRequestId: "r1",
            providerResourceId: "c1",
          }),
        },
      ],
    });
    expect(receipt).toMatchObject({
      operationKind: "pause",
      planFingerprint: plan.fingerprint,
      status: "succeeded",
    });
  });

  it("resumes after a failure without repeating a step that succeeded", async () => {
    const plan = await pausePlan();
    const calls: string[] = [];
    let fail = true;
    const steps = [
      {
        key: "one",
        run: async () => {
          calls.push("one");
          return { providerResourceId: "1" };
        },
      },
      {
        key: "two",
        run: async (_client: null, earlier: ReadonlyMap<string, string>) => {
          calls.push(`two:${earlier.get("one")}`);
          if (fail) {
            throw new Error("refused");
          }
          return {};
        },
      },
    ];
    const first = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1" },
      plan,
      steps,
    });
    expect(first.status).toBe("failed");
    fail = false;
    const second = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1", resumeReceipt: first },
      plan,
      steps,
    });
    expect(second.status).toBe("succeeded");
    expect(calls).toStrictEqual(["one", "two:1", "two:1"]);
  });

  it("refuses a resume receipt from another operation", async () => {
    const plan = await pausePlan();
    const steps = [{ key: "one", run: async () => ({}) }];
    const receipt = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1" },
      plan,
      steps,
    });
    await expect(
      runAdActionSteps({
        classifyFailure,
        execute: { client: null, operationId: "op-2", resumeReceipt: receipt },
        plan,
        steps,
      })
    ).rejects.toThrow("another operation");
  });

  it("writes nothing when the spend effect moved since the plan", async () => {
    const before = { bid: { kind: "none" }, budget: null } as const;
    const after = {
      bid: { kind: "automatic" },
      budget: { daily: { amount: "20.00", currency: "USD" } },
    } as const;
    const plan = await createAdActionPlan({
      ...(await pausePlan()),
      action: "turnOn",
      effect: computedSpendEffect(before, after, [
        { id: "c1", level: "campaign" },
      ]),
    });
    let wrote = false;
    const receipt = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1" },
      plan,
      recheck: async () =>
        computedSpendEffect(
          before,
          { ...after, budget: { daily: { amount: "50.00", currency: "USD" } } },
          [{ id: "c1", level: "campaign" }]
        ),
      steps: [
        {
          key: "one",
          run: async () => {
            wrote = true;
            return {};
          },
        },
      ],
    });
    expect(receipt.status).toBe("failed");
    expect(wrote).toBeFalsy();
  });

  it("stops at an ambiguous step until reconcile settles it", async () => {
    const plan = await pausePlan();
    const steps = [
      {
        key: "one",
        run: async () => {
          throw new Error("timeout");
        },
      },
    ];
    const receipt = await runAdActionSteps({
      classifyFailure,
      execute: { client: null, operationId: "op-1" },
      plan,
      steps,
    });
    expect(receipt.status).toBe("ambiguous");
    await expect(
      reconcileAdActionSteps(receipt, async () => "c1")
    ).resolves.toMatchObject({ status: "succeeded" });
    await expect(
      reconcileAdActionSteps(receipt, async () => {})
    ).resolves.toMatchObject({ status: "manual-review" });
  });
});

describe(spendEffectsEqual, () => {
  it("compares amounts, not how they are written", () => {
    const a = computedSpendEffect(
      { bid: { kind: "none" }, budget: null },
      {
        bid: { kind: "none" },
        budget: { daily: { amount: "20.00", currency: "USD" } },
      },
      []
    );
    const b = computedSpendEffect(
      { bid: { kind: "none" }, budget: null },
      {
        bid: { kind: "none" },
        budget: { daily: { amount: "20", currency: "USD" } },
      },
      []
    );
    expect(spendEffectsEqual(a, b)).toBeTruthy();
  });
});
