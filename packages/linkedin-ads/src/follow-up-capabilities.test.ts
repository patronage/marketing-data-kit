import { describe, expect, it } from "vitest";

import {
  backfillLinkedInLeads,
  buildLinkedInLifecyclePlan,
  executeLinkedInGuardedWrite,
  isLinkedInLifecycleSnapshotMatching,
} from "./index.js";

describe("LinkedIn follow-up capability floor", () => {
  it("reconciles an ambiguous campaign budget write against provider state", async () => {
    const plan = buildLinkedInLifecyclePlan({
      input: { dailyBudget: { amount: "25", currencyCode: "USD" } },
      kind: "campaign",
      operation: "update",
      resourceId: "123",
    });
    const result = await executeLinkedInGuardedWrite({
      execute: async () => {
        throw new Error("network timeout after provider acceptance");
      },
      plan,
      reconcile: async () => ({
        campaign: {
          dailyBudget: { amount: "25", currencyCode: "USD" },
          id: "123",
          name: "Campaign",
        },
      }),
    });
    expect(result.status).toBe("ambiguous");
    expect(
      "snapshot" in result &&
        isLinkedInLifecycleSnapshotMatching(plan, result.snapshot)
    ).toBeTruthy();
  });

  it("rejects unsafe campaign budgets before any provider call", () => {
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: { dailyBudget: { amount: "-1", currencyCode: "USD" } },
        kind: "campaign",
        operation: "update",
        resourceId: "123",
      })
    ).toThrow(/non-negative/iu);
  });

  it("backfills bounded pages through the webhook dedupe path", async () => {
    const seen = new Map<string, "complete" | "in-progress">();
    const accepted: string[] = [];
    let calls = 0;
    const result = await backfillLinkedInLeads({
      client: {
        getLeadFormResponses: async (input) => {
          calls += 1;
          expect(input).toMatchObject({
            leadType: "SPONSORED",
            owner: { sponsoredAccount: "urn:li:sponsoredAccount:123" },
          });
          return calls === 1
            ? {
                leads: [
                  { id: "lead-1", submittedAt: 100 },
                  { id: "lead-2", submittedAt: 200 },
                ],
                total: 3,
              }
            : {
                leads: [
                  { id: "lead-2", submittedAt: 200 },
                  { id: "lead-3", submittedAt: 300 },
                ],
                total: 3,
              };
        },
      },
      leadType: "SPONSORED",
      limit: 4,
      onAccepted: async (notification) => {
        accepted.push(notification.leadGenFormResponse ?? "");
      },
      owner: { sponsoredAccount: "urn:li:sponsoredAccount:123" },
      store: {
        claim: async (key) => {
          const state = seen.get(key);
          if (state) {
            return state;
          }
          seen.set(key, "in-progress");
          return "claimed" as const;
        },
        complete: async (key) => void seen.set(key, "complete"),
        release: async (key) => void seen.delete(key),
      },
    });
    expect(result).toStrictEqual({
      accepted: 3,
      duplicates: 1,
      exhausted: true,
      fetched: 4,
    });
    expect(accepted).toStrictEqual(["lead-1", "lead-2", "lead-3"]);
  });
});
