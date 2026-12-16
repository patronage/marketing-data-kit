import { describe, expect, it } from "vitest";

import {
  assertAdConnectorConformance,
  exampleSpec,
  verifyAdConnectorConformance,
} from "./conformance.js";
import type {
  AdConnectorConformanceHarness,
  DraftInspection,
} from "./conformance.js";
import {
  computedSpendEffect,
  createAdActionPlan,
  governingFromSpec,
  inertSpendEffect,
  prepareSpecFor,
  reconcileAdActionSteps,
  refuse,
  runAdActionSteps,
} from "./index.js";
import type {
  AdAction,
  AdConnectorManifest,
  AdObjectRef,
  Budget,
  CampaignSpec,
  ClassifiedFailure,
  GoverningSpend,
  TargetInput,
} from "./index.js";
import { moneyFromMinorUnits, moneyToMinorUnits } from "./money.js";
import { trackAdLink } from "./tracking.js";

/** A synthetic platform that keeps its whole account in memory. */
interface FakeObject {
  budgetMinor?: number;
  budgetPeriod?: Budget["period"];
  currency: string;
  level: AdObjectRef["level"];
  name: string;
  parent?: string;
  status: "ACTIVE" | "ARCHIVED" | "DRAFT" | "PAUSED";
}

interface FakeClient {
  objects: Map<string, FakeObject>;
  writes: string[];
}

interface DraftNative {
  objects: {
    key: string;
    level: AdObjectRef["level"];
    link?: string;
    name: string;
    parent?: string;
    status: "PAUSED";
    budget?: { currency: string; minor: number; period: Budget["period"] };
  }[];
}

const CONNECTOR = "example_ads";
const mechanism = {
  defaults: { medium: "paid_social", source: "example" },
  mechanism: "append",
} as const;

function classifyFailure(error: unknown): ClassifiedFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("timeout")) {
    return { detail: message, kind: "provider", outcome: "ambiguous" };
  }
  return {
    detail: message,
    kind: message.includes("token") ? "authentication" : "validation",
    outcome: "failed",
  };
}

function spendOf(
  client: FakeClient,
  id: string,
  assumeOn = false
): GoverningSpend {
  const object = client.objects.get(id);
  if (
    !object ||
    object.budgetMinor === undefined ||
    object.budgetPeriod === undefined
  ) {
    return { bid: { kind: "none" }, budget: null };
  }
  const on = assumeOn || object.status === "ACTIVE";
  if (!on) {
    return { bid: { kind: "none" }, budget: null };
  }
  const amount = moneyFromMinorUnits(object.budgetMinor, object.currency);
  return {
    bid: { kind: "automatic" },
    budget:
      object.budgetPeriod === "daily"
        ? { daily: amount, uncappedTotal: true }
        : { total: amount },
  };
}

function tree(client: FakeClient, id: string): string[] {
  const children = [...client.objects.entries()]
    .filter(([, object]) => object.parent === id)
    .map(([child]) => child);
  return [id, ...children.flatMap((child) => tree(client, child))];
}

function statusAction(
  status: FakeObject["status"],
  action: "pause" | "remove"
): AdAction<FakeClient, TargetInput> {
  return {
    execute: (plan, input) =>
      runAdActionSteps({
        classifyFailure,
        execute: input,
        plan,
        steps: [
          {
            key: `${plan.target?.level}:${plan.target?.id}`,
            run: async (client) => {
              const object = client.objects.get(plan.target?.id ?? "");
              if (!object) {
                throw new Error("not found");
              }
              object.status = status;
              client.writes.push(`${action}:${plan.target?.id}`);
              return {
                providerRequestId: "req-1",
                providerResourceId: plan.target?.id ?? "",
              };
            },
          },
        ],
      }),
    plan: async ({ target }, context) => {
      const before = spendOf(context.client, target.id);
      return createAdActionPlan({
        account: context.account,
        action,
        authorization: "connection",
        connector: CONNECTOR,
        effect: inertSpendEffect(before, {
          bid: { kind: "none" },
          budget: null,
        }),
        native: { id: target.id, status },
        review: {
          links: [],
          notes: [],
          objects: [
            {
              id: target.id,
              level: target.level,
              name: target.id,
              state: action === "pause" ? "paused" : "removed",
            },
          ],
          omittedText: [],
          summary: `${action} ${target.id}`,
        },
        target,
      });
    },
    validate: async (plan, client) => ({
      providerRequestId: "validate-1",
      status: client.objects.has(plan.target?.id ?? "") ? "valid" : "invalid",
    }),
  };
}

const notUsed = async (): Promise<never> => {
  throw new Error("not used by this fake");
};

const manifest: AdConnectorManifest<typeof CONNECTOR, FakeClient> = {
  actions: {
    addAds: {
      execute: notUsed,
      plan: async () =>
        refuse(CONNECTOR, [{ message: "Not supported yet.", path: [] }]),
      validate: notUsed,
    },
    draft: {
      execute: notUsed,
      plan: async (spec, context) => {
        const prepared = prepareSpecFor(manifest, spec);
        if ("problems" in prepared) {
          return refuse(CONNECTOR, prepared.problems);
        }
        const links = spec.groups.flatMap((group) =>
          group.ads.map((ad) => ({
            ad: ad.id,
            url: trackAdLink({
              ad,
              campaign: spec,
              group,
              mechanism,
              ...(context.tracking ? { policy: context.tracking } : {}),
            }).finalUrl,
          }))
        );
        const { budget } = spec;
        const native: DraftNative = {
          objects: [
            {
              key: "campaign",
              level: "campaign",
              name: spec.name,
              status: "PAUSED",
              ...(budget
                ? {
                    budget: {
                      currency: budget.amount.currency,
                      minor: moneyToMinorUnits(budget.amount),
                      period: budget.period,
                    },
                  }
                : {}),
            },
            ...spec.groups.flatMap((group) => [
              {
                key: `group:${group.id}`,
                level: "group" as const,
                name: group.name,
                parent: "campaign",
                status: "PAUSED" as const,
              },
              ...group.ads.map((ad) => ({
                key: `ad:${ad.id}`,
                level: "ad" as const,
                link: links.find((link) => link.ad === ad.id)?.url ?? "",
                name: ad.name,
                parent: `group:${group.id}`,
                status: "PAUSED" as const,
              })),
            ]),
          ],
        };
        return createAdActionPlan({
          account: context.account,
          action: "draft",
          authorization: "connection",
          connector: CONNECTOR,
          effect: inertSpendEffect(),
          native,
          review: {
            links,
            notes: [],
            objects: native.objects.map(({ level, name }) => ({
              level,
              name,
              state: "paused",
            })),
            omittedText: prepared.omittedText,
            summary: `Draft ${spec.name}, paused.`,
          },
        });
      },
      validate: notUsed,
    },
    edit: {
      execute: notUsed,
      plan: async ({ patch, target }, context) => {
        const object = context.client.objects.get(target.id);
        if (!object) {
          return refuse(CONNECTOR, [
            { message: "No such object.", path: ["target"] },
          ]);
        }
        const before = spendOf(context.client, target.id);
        const after =
          patch.budget && object.status === "ACTIVE"
            ? {
                bid: before.bid,
                budget:
                  patch.budget.period === "daily"
                    ? {
                        daily: patch.budget.amount,
                        uncappedTotal: true as const,
                      }
                    : { total: patch.budget.amount },
              }
            : before;
        return createAdActionPlan({
          account: context.account,
          action: "edit",
          authorization: "connection",
          connector: CONNECTOR,
          effect: computedSpendEffect(before, after, []),
          native: { id: target.id, patch },
          review: {
            links: [],
            notes: [],
            objects: [],
            omittedText: [],
            summary: "edit",
          },
          target,
        });
      },
      validate: notUsed,
    },
    pause: statusAction("PAUSED", "pause"),
    remove: statusAction("ARCHIVED", "remove"),
    turnOn: {
      execute: notUsed,
      plan: async ({ scope, target }, context) => {
        const ids =
          scope === "tree" ? tree(context.client, target.id) : [target.id];
        const turnsOn = ids
          .filter((id) => context.client.objects.get(id)?.status !== "ACTIVE")
          .map((id) => ({
            id,
            level: context.client.objects.get(id)?.level ?? "ad",
          }));
        return createAdActionPlan({
          account: context.account,
          action: "turnOn",
          authorization: "connection",
          connector: CONNECTOR,
          effect: computedSpendEffect(
            spendOf(context.client, target.id),
            spendOf(context.client, target.id, true),
            turnsOn
          ),
          native: { ids },
          review: {
            links: [],
            notes: [],
            objects: [],
            omittedText: [],
            summary: "turn on",
          },
          target,
        });
      },
      validate: notUsed,
    },
  },
  audience: { geo: ["country"], languages: true },
  bids: {
    automatic: [],
    capped: ["click"],
    manual: { unsupported: "Example Ads bids automatically or with a cap." },
  },
  budgets: { daily: ["campaign"], total: ["campaign"] },
  capabilities: {},
  classifyFailure,
  creatives: {
    kinds: ["image"],
    text: {
      bodies: { max: 1, maxLength: 200, min: 1 },
      headlines: { max: 1, maxLength: 60, min: 1 },
    },
  },
  displayName: "Example Ads",
  editable: {
    ad: [{ effect: "review", field: "destination" }],
    campaign: [
      { effect: "money", field: "budget" },
      { effect: "none", field: "name" },
    ],
    group: [{ effect: "none", field: "name" }],
  },
  effects: {
    readAccount: async (client, account) => ({
      account,
      delivering: [...client.objects.entries()]
        .filter(([, object]) => object.status === "ACTIVE")
        .map(([id, object]) => ({
          object: { id, level: object.level },
          spend: spendOf(client, id),
        })),
    }),
    readTree: async (client, _account, target) => spendOf(client, target.id),
  },
  fixtures: { directory: "src/fixtures" },
  id: CONNECTOR,
  levels: { ad: "Ad", campaign: "Campaign", group: "Ad group" },
  linkTracking: mechanism,
  money: { currencies: "any", units: { "campaign.budget_minor": "minor" } },
  objectives: {
    awareness: "REACH",
    conversions: "SALES",
    engagement: { unsupported: "Not offered." },
    leads: "LEADS",
    traffic: "CLICKS",
  },
  reconcile: (client, receipt) =>
    reconcileAdActionSteps(receipt, async (step) => {
      const id = step.key.split(":")[1] ?? "";
      return client.objects.has(id) ? id : undefined;
    }),
  statuses: {
    draft: "DRAFT",
    on: "ACTIVE",
    paused: "PAUSED",
    removed: { mode: "archive", status: "ARCHIVED" },
  },
};

function fakeClient(): FakeClient {
  return {
    objects: new Map<string, FakeObject>([
      [
        "c1",
        {
          budgetMinor: 2000,
          budgetPeriod: "daily",
          currency: "USD",
          level: "campaign",
          name: "Live",
          status: "ACTIVE",
        },
      ],
      [
        "c2",
        {
          budgetMinor: 5000,
          budgetPeriod: "daily",
          currency: "USD",
          level: "campaign",
          name: "Paused",
          status: "PAUSED",
        },
      ],
      [
        "g2",
        {
          currency: "USD",
          level: "group",
          name: "Paused group",
          parent: "c2",
          status: "PAUSED",
        },
      ],
      [
        "a2",
        {
          currency: "USD",
          level: "ad",
          name: "Paused ad",
          parent: "g2",
          status: "PAUSED",
        },
      ],
    ]),
    writes: [],
  };
}

function inspectDraft(native: unknown): DraftInspection {
  const draft = native as DraftNative;
  return {
    budgets: draft.objects
      .flatMap(({ budget }) =>
        budget
          ? [
              {
                amount: moneyFromMinorUnits(budget.minor, budget.currency),
                period: budget.period,
              },
            ]
          : []
      )
      .map((budget) => budget as Budget),
    links: draft.objects.flatMap(({ link }) => (link ? [link] : [])),
    states: draft.objects.map(({ status }) => status),
  };
}

function harness(
  overrides: Partial<AdConnectorConformanceHarness<FakeClient>> = {}
): AdConnectorConformanceHarness<FakeClient> {
  return {
    account: "act_1",
    ambiguous: {
      client: fakeClient,
      receipt: {
        operationId: "op-1",
        operationKind: "pause",
        planFingerprint: "fp",
        provider: CONNECTOR,
        status: "ambiguous",
        steps: [{ attempted: true, key: "campaign:c1", status: "ambiguous" }],
      },
    },
    client: fakeClient,
    currency: "USD",
    errors: [new Error("token expired"), new Error("timeout")],
    inspectDraft,
    manifest,
    moneyEdit: {
      patch: {
        budget: {
          amount: { amount: "30.00", currency: "USD" },
          period: "daily",
        },
      },
      target: { id: "c1", level: "campaign" },
    },
    pauseTarget: { id: "c1", level: "campaign" },
    turnOn: {
      target: { id: "c2", level: "campaign" },
      turnsOn: [
        { id: "c2", level: "campaign" },
        { id: "g2", level: "group" },
        { id: "a2", level: "ad" },
      ],
    },
    ...overrides,
  };
}

describe("ad connector conformance", () => {
  it("passes a connector that keeps the contract", async () => {
    await expect(
      verifyAdConnectorConformance(harness())
    ).resolves.toStrictEqual([]);
    await expect(
      assertAdConnectorConformance(harness())
    ).resolves.toBeUndefined();
  });

  it("refuses a draft that creates a delivering object", async () => {
    const failures = await verifyAdConnectorConformance(
      harness({
        inspectDraft: (native) => ({
          ...inspectDraft(native),
          states: ["ACTIVE"],
        }),
      })
    );
    expect(failures).toContainEqual(expect.stringMatching(/^3: /u));
  });

  it("refuses a daily budget that comes back as a total", async () => {
    const failures = await verifyAdConnectorConformance(
      harness({
        inspectDraft: (native) => ({
          ...inspectDraft(native),
          budgets: [
            { amount: { amount: "20.00", currency: "USD" }, period: "total" },
          ],
        }),
      })
    );
    expect(failures).toContainEqual(
      expect.stringMatching(/^4: a daily budget came back as total/u)
    );
  });

  it("refuses a turnOn plan that omits an object it turns on", async () => {
    const failures = await verifyAdConnectorConformance(
      harness({
        turnOn: {
          target: { id: "c2", level: "campaign" },
          turnsOn: [{ id: "x9", level: "ad" }],
        },
      })
    );
    expect(failures).toContainEqual("5: turnOn omits the ad x9 it turns on.");
  });

  it("refuses untagged links", async () => {
    const failures = await verifyAdConnectorConformance(
      harness({
        inspectDraft: (native) => ({
          ...inspectDraft(native),
          links: ["https://example.org/migrate?v=faster"],
        }),
      })
    );
    expect(failures).toContainEqual(
      expect.stringMatching(/^6: .* is untagged/u)
    );
  });

  it("refuses a reconcile that leaves an outcome ambiguous", async () => {
    const failures = await verifyAdConnectorConformance(
      harness({
        manifest: {
          ...manifest,
          reconcile: async (_client, receipt) => receipt,
        },
      })
    );
    expect(failures).toContainEqual(expect.stringMatching(/^7: reconcile/u));
  });

  it("refuses a manifest missing a core member", async () => {
    const { linkTracking: _dropped, ...rest } = manifest;
    const failures = await verifyAdConnectorConformance(
      harness({ manifest: rest as unknown as typeof manifest })
    );
    expect(failures).toStrictEqual([
      "1: the manifest is missing linkTracking.",
    ]);
  });

  it("tags the example link and preserves its existing query", () => {
    const [group] = exampleSpec.groups;
    const ad = group?.ads[0];
    if (!(group && ad)) {
      throw new Error("fixture changed");
    }
    const link = trackAdLink({
      ad,
      campaign: exampleSpec,
      group,
      mechanism: {
        defaults: { medium: "paid_social", source: "facebook" },
        field: "url_tags",
        mechanism: "native",
      },
    });
    expect(link.finalUrl).toBe(
      "https://example.org/migrate?v=faster&utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring%20site%20migration&utm_content=Faster%20pages%201"
    );
    expect(link.nativeQuery).toBe(
      "utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring%20site%20migration&utm_content=Faster%20pages%201"
    );
    expect(link.url).toBe("https://example.org/migrate?v=faster");
  });

  it("states the spend the example campaign governs once on", () => {
    const spec: CampaignSpec = exampleSpec;
    expect(governingFromSpec(spec)).toStrictEqual({
      bid: {
        kind: "capped",
        max: { amount: "4.00", currency: "USD" },
        per: "click",
      },
      budget: { daily: { amount: "20.00", currency: "USD" } },
    });
  });
});
