import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import { runComplianceChecks } from "./index.js";

function clientWith(rows: Record<string, unknown>[]): GoogleAdsClient {
  return {
    search: vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValue({ requestId: "req", rows }),
  } as unknown as GoogleAdsClient;
}

function captureClient(rows: Record<string, unknown>[]): {
  client: GoogleAdsClient;
  queries: () => string[];
} {
  const search = vi
    .fn<GoogleAdsClient["search"]>()
    .mockResolvedValue({ requestId: "req", rows });
  return {
    client: { search } as unknown as GoogleAdsClient,
    queries: () => search.mock.calls.map(([request]) => request.query),
  };
}

const primaryCountedAction = {
  category: "SIGNUP",
  includeInConversionsMetric: true,
  name: "Signup",
  primaryForGoal: true,
  status: "ENABLED",
  type: "WEBPAGE",
};

describe("Ad Grant compliance", () => {
  it("fails CPC when an enabled keyword exceeds $2", async () => {
    const [check] = await runComplianceChecks(
      clientWith([
        {
          campaign: { name: "Grant" },
          adGroupCriterion: {
            effectiveCpcBidMicros: "2500000",
            keyword: { text: "tax help" },
          },
        },
      ]),
      { checks: ["cpc"], customerId: "123" }
    );
    expect(check).toMatchObject({ passed: false, severity: "error" });
    expect(check?.details[0]).toContain("$2.50");
  });

  it("allows named and negative single-word exceptions while flagging targeted generic words", async () => {
    const rows = [
      {
        campaign: { name: "Grant" },
        adGroupCriterion: { keyword: { text: "eitc" } },
      },
      {
        campaign: { name: "Grant" },
        adGroupCriterion: { keyword: { text: "login" }, negative: true },
      },
      {
        campaign: { name: "Grant" },
        adGroupCriterion: { keyword: { text: "tax" } },
      },
    ];
    const { client, queries } = captureClient(rows);
    const [check] = await runComplianceChecks(client, {
      checks: ["single-word"],
      customerId: "123",
    });
    expect(check?.details).toHaveLength(1);
    expect(check?.details[0]).toContain("tax");
    expect(check?.details).not.toContainEqual(expect.stringContaining("login"));
    expect(queries()[0]).toContain("ad_group_criterion.negative = FALSE");
  });

  it("excludes removed campaigns and ad groups from keyword checks", async () => {
    // Removed campaigns are not serving, so their keywords are not live
    // violations. Paused ones stay in scope: pausing is one click from serving,
    // and silently dropping them would recreate the masking this check exists
    // to prevent.
    const checks = ["single-word", "cpc", "quality"] as const;
    const captured = checks.map((check) => {
      const { client, queries } = captureClient([]);
      return { check, client, queries };
    });

    await Promise.all(
      captured.map(({ check, client }) =>
        runComplianceChecks(client, { checks: [check], customerId: "123" })
      )
    );

    for (const { check, queries } of captured) {
      expect(
        queries()[0],
        `${check} query must exclude removed campaigns`
      ).toContain("campaign.status != 'REMOVED'");
      expect(
        queries()[0],
        `${check} query must exclude removed ad groups`
      ).toContain("ad_group.status != 'REMOVED'");
    }
  });

  it("excludes negative keywords from bid and quality checks", async () => {
    // keyword_view returns positive and negative criteria together; negatives
    // carry no bid or quality score, so including them is always wrong.
    const checks = ["cpc", "quality"] as const;
    const captured = checks.map((check) => {
      const { client, queries } = captureClient([]);
      return { check, client, queries };
    });

    await Promise.all(
      captured.map(({ check, client }) =>
        runComplianceChecks(client, { checks: [check], customerId: "123" })
      )
    );

    for (const { check, queries } of captured) {
      expect(queries()[0], `${check} query must exclude negatives`).toContain(
        "ad_group_criterion.negative = FALSE"
      );
    }
  });

  it.each([
    {
      actions: [primaryCountedAction],
      conversions: 0,
      message: "Fewer than 1 conversion in the last 30 days",
      name: "enabled primary actions but 0 conversions in 30 days",
      passed: false,
    },
    {
      actions: [{ ...primaryCountedAction, includeInConversionsMetric: false }],
      conversions: 4,
      message: "No enabled primary conversion action counts",
      name: "conversions without a counted primary action",
      passed: false,
    },
    {
      actions: [{ ...primaryCountedAction, primaryForGoal: false }],
      conversions: 4,
      message: "No enabled primary conversion action counts",
      name: "a secondary enabled action",
      passed: false,
    },
    {
      actions: [],
      conversions: 0,
      message: "No enabled conversion tracking detected",
      name: "no enabled actions",
      passed: false,
    },
    {
      actions: [primaryCountedAction],
      conversions: 1,
      message: "1 enabled primary conversion action(s) and 1 conversion(s)",
      name: "a counted primary action with a recent conversion",
      passed: true,
    },
  ])(
    "conversion check: $name",
    async ({ actions, conversions, message, passed }) => {
      const search = vi.fn<GoogleAdsClient["search"]>(async ({ query }) => ({
        requestId: "req",
        rows: query.includes("FROM conversion_action")
          ? actions.map((conversionAction) => ({ conversionAction }))
          : [{ customer: { id: "123" }, metrics: { conversions } }],
      }));
      const [check] = await runComplianceChecks(
        { search } as unknown as GoogleAdsClient,
        { checks: ["conversion"], customerId: "123" }
      );

      expect(check?.passed).toBe(passed);
      expect(check?.severity).toBe(passed ? "info" : "error");
      expect(check?.message).toContain(message);
      // The former pass condition (enabled actions exist) stays as a detail.
      expect(check?.details[0]).toBe(
        `${actions.length} enabled conversion action(s)`
      );
      const queries = search.mock.calls.map(([request]) => request.query);
      expect(queries).toContainEqual(
        expect.stringContaining("WHERE conversion_action.status = 'ENABLED'")
      );
      expect(queries).toContainEqual(
        expect.stringContaining("segments.date DURING LAST_30_DAYS")
      );
    }
  );

  it.each(["ad-groups", "sitelinks"] as const)(
    "requires two %s per active campaign",
    async (name) => {
      const [check] = await runComplianceChecks(
        clientWith([
          { campaign: { id: "1", name: "Grant" }, adGroup: { id: "1" } },
        ]),
        { checks: [name], customerId: "123" }
      );
      expect(check?.passed).toBeFalsy();
    }
  );

  it("computes CTR and quality offenders", async () => {
    const [ctr] = await runComplianceChecks(
      clientWith([{ metrics: { clicks: 4, impressions: 100 } }]),
      { checks: ["ctr"], customerId: "123" }
    );
    expect(ctr?.passed).toBeFalsy();
    const [quality] = await runComplianceChecks(
      clientWith([
        {
          campaign: { name: "Grant" },
          adGroupCriterion: {
            keyword: { text: "tax help" },
            qualityInfo: { qualityScore: 2 },
          },
        },
      ]),
      { checks: ["quality"], customerId: "123" }
    );
    expect(quality?.passed).toBeFalsy();
  });
});
