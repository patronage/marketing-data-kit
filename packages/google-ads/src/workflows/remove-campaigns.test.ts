import {
  createPlannedMutationReceipt,
  recordMutationExecution,
  recordProviderValidation,
} from "@patronage/connector-lifecycle";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";
import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  buildRemoveDeployedCampaignOperations,
  deployedCampaignFromReceipt,
  removeDeployedCampaign,
} from "./remove-campaigns.js";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function deployReceipt(
  providerResourceIds = [
    "customers/1234567890/campaigns/555",
    "customers/1234567890/campaignBudgets/777",
  ],
  overrides: { operationKind?: string; provider?: string } = {}
): ConnectorMutationReceipt {
  const planned = createPlannedMutationReceipt({
    evidenceRequirements: { executionResourceIds: true },
    operationId: "op-1",
    operationKind: overrides.operationKind ?? "campaign.deploy",
    planFingerprint: FINGERPRINT,
    provider: overrides.provider ?? "google-ads",
  });
  return recordMutationExecution(
    recordProviderValidation(planned, { providerRequestId: "validate-1" }),
    { providerRequestId: "execute-1", providerResourceIds }
  );
}

type SearchResult = Awaited<ReturnType<GoogleAdsClient["search"]>>;

/** Serves the campaign read and a paged ad group read. */
function clientWith(
  campaign: Record<string, unknown> | undefined,
  adGroupPages: string[][] = [["11", "12"]]
) {
  const mutate = vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
    mutateOperationResponses: [],
    requestId: "request-2",
  });
  const search = vi
    .fn<GoogleAdsClient["search"]>()
    .mockImplementation(async ({ pageToken, query }) => {
      if (!query.includes("FROM ad_group")) {
        return {
          requestId: "search-1",
          rows: campaign ? [{ campaign }] : [],
        } as SearchResult;
      }
      const page = pageToken === undefined ? 0 : Number(pageToken);
      const next =
        page + 1 < adGroupPages.length ? String(page + 1) : undefined;
      return {
        requestId: "search-2",
        rows: (adGroupPages[page] ?? []).map((id) => ({ adGroup: { id } })),
        ...(next === undefined ? {} : { nextPageToken: next }),
      } as SearchResult;
    });
  return {
    client: { mutate, search } as unknown as GoogleAdsClient,
    mutate,
    search,
  };
}

const PAUSED_CAMPAIGN = {
  id: "555",
  name: "Synthetic campaign",
  status: "PAUSED",
};

function removeInput(overrides: Record<string, unknown> = {}) {
  return {
    customerId: "1234567890",
    deployedAdGroupIds: ["11", "12"],
    expectedCampaignName: "Synthetic campaign",
    receipt: deployReceipt(),
    ...overrides,
  };
}

describe("remove deployed campaign workflow", () => {
  it("removes only the campaign the deployment receipt recorded", () => {
    expect(buildRemoveDeployedCampaignOperations(removeInput())).toStrictEqual([
      { campaignOperation: { remove: "customers/1234567890/campaigns/555" } },
    ]);
  });

  it("refuses receipts that do not prove this deployment created the campaign", () => {
    expect(() => deployedCampaignFromReceipt(null)).toThrow(
      "not a valid connector receipt"
    );
    expect(() =>
      deployedCampaignFromReceipt({ ...deployReceipt(), planFingerprint: "x" })
    ).toThrow("not a valid connector receipt");
    expect(() =>
      deployedCampaignFromReceipt(
        deployReceipt(undefined, { provider: "meta-ads" })
      )
    ).toThrow("campaign.deploy receipt");
    expect(() =>
      deployedCampaignFromReceipt(
        deployReceipt(undefined, {
          operationKind: "google_ads.pause_ad_groups",
        })
      )
    ).toThrow("campaign.deploy receipt");
    const validatedOnly = recordProviderValidation(
      createPlannedMutationReceipt({
        operationId: "op-2",
        operationKind: "campaign.deploy",
        planFingerprint: FINGERPRINT,
        provider: "google-ads",
      }),
      { providerRequestId: "validate-2" }
    );
    expect(() => deployedCampaignFromReceipt(validatedOnly)).toThrow(
      "succeeded execution"
    );
    expect(() =>
      deployedCampaignFromReceipt(
        deployReceipt([
          "customers/1234567890/campaigns/555",
          "customers/1234567890/campaigns/556",
        ])
      )
    ).toThrow("records 2");
    expect(() =>
      deployedCampaignFromReceipt(deployReceipt(), "9999999999")
    ).toThrow("belongs to customer 1234567890");
  });

  it("validates only unless execute mode is explicit, and executes when asked", async () => {
    const { client, mutate } = clientWith(PAUSED_CAMPAIGN);

    await removeDeployedCampaign(client, removeInput());
    await removeDeployedCampaign(client, removeInput({ mode: "execute" }));

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(mutate).toHaveBeenLastCalledWith({
      customerId: "1234567890",
      operations: [
        { campaignOperation: { remove: "customers/1234567890/campaigns/555" } },
      ],
      validateOnly: false,
    });
  });

  it.each([
    ["missing", undefined, "not found"],
    ["removed", { ...PAUSED_CAMPAIGN, status: "REMOVED" }, "only a PAUSED"],
    ["enabled", { ...PAUSED_CAMPAIGN, status: "ENABLED" }, "only a PAUSED"],
    [
      "of no status",
      { id: "555", name: "Synthetic campaign" },
      "only a PAUSED",
    ],
    [
      "of an unknown status",
      { ...PAUSED_CAMPAIGN, status: "UNKNOWN" },
      "only a PAUSED",
    ],
    ["renamed", { ...PAUSED_CAMPAIGN, name: "Someone else's" }, "is named"],
  ] as const)(
    "refuses a campaign that is %s",
    async (_case, campaign, message) => {
      const { client, mutate } = clientWith(campaign);
      await expect(
        removeDeployedCampaign(client, removeInput({ mode: "execute" }))
      ).rejects.toThrow(message);
      expect(mutate).not.toHaveBeenCalled();
    }
  );

  it("refuses a campaign with an ad group the deployment did not create, on any page", async () => {
    const { client, mutate } = clientWith(PAUSED_CAMPAIGN, [
      ["11"],
      ["12", "99"],
    ]);

    await expect(
      removeDeployedCampaign(client, removeInput({ mode: "execute" }))
    ).rejects.toThrow("did not create (99)");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("refuses without the deployment's ad group ids", async () => {
    const { client, mutate } = clientWith(PAUSED_CAMPAIGN);

    await expect(
      removeDeployedCampaign(client, removeInput({ deployedAdGroupIds: [] }))
    ).rejects.toThrow("ad group ids are required");
    expect(mutate).not.toHaveBeenCalled();
  });
});
