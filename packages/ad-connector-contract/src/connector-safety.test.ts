import { afterEach, describe, expect, it, vi } from "vitest";

describe("ad connector contract safety", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("loads every entry point without fetch access or runtime bootstrap", async () => {
    const fetchTrap = vi.fn<typeof fetch>(() => {
      throw new Error("an entry import must not touch fetch");
    });
    vi.stubGlobal("fetch", fetchTrap);

    const root = await import("./index.js");
    const money = await import("./money.js");
    const tracking = await import("./tracking.js");
    const conformance = await import("./conformance.js");

    expect(Object.keys(root).toSorted()).toStrictEqual([
      "CORE_OBJECTIVES",
      "NOTHING_DELIVERS",
      "RELATIVE_STARTS",
      "adSpecProblems",
      "assertResumableReceipt",
      "audienceProblems",
      "bidEffect",
      "bidProblems",
      "budgetProblems",
      "campaignSpecProblems",
      "combineBudgets",
      "combineSpend",
      "computedSpendEffect",
      "createAdActionPlan",
      "editPatchProblems",
      "governingFromSpec",
      "highestBid",
      "inertSpendEffect",
      "isSpecRefusal",
      "prepareAdsFor",
      "prepareSpecFor",
      "reconcileAdActionSteps",
      "refuse",
      "resolveSchedule",
      "runAdActionSteps",
      "sameGoverningSpend",
      "scheduleProblems",
      "spendEffectsEqual",
      "startAdActionReceipt",
      "trackingProblems",
      "unprovable",
    ]);
    expect(Object.keys(money).length).toBeGreaterThan(0);
    expect(Object.keys(tracking).toSorted()).toStrictEqual([
      "applyTracking",
      "effectiveInstruction",
      "resolveTracking",
      "trackAdLink",
    ]);
    expect(Object.keys(conformance).toSorted()).toStrictEqual([
      "AdConnectorConformanceError",
      "CONFORMANCE_SPECS",
      "assertAdConnectorConformance",
      "canadaLeadSpec",
      "exampleSpec",
      "verifyAdConnectorConformance",
    ]);
    expect(fetchTrap).not.toHaveBeenCalled();
  });
});
