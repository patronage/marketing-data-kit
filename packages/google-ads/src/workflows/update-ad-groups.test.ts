import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  buildUpdateAdGroupOperations,
  readAdGroupUpdateStates,
  updateAdGroups,
} from "./update-ad-groups.js";

interface LiveAdGroup {
  biddingStrategyType?: string;
  campaignStatus?: string;
  cpcBidMicros?: string;
  id: string;
  name?: string;
  status?: string;
}

function liveClient(groups: LiveAdGroup[]) {
  const mutate = vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
    mutateOperationResponses: [],
    requestId: "mutate-1",
  });
  const search = vi.fn<GoogleAdsClient["search"]>().mockResolvedValue({
    requestId: "search-1",
    rows: groups.map((group) => ({
      adGroup: {
        cpcBidMicros: group.cpcBidMicros ?? "4000000",
        id: group.id,
        name: group.name ?? `Group ${group.id}`,
        status: group.status ?? "PAUSED",
      },
      campaign: {
        biddingStrategyType: group.biddingStrategyType ?? "MANUAL_CPC",
        id: "555",
        status: group.campaignStatus ?? "PAUSED",
      },
    })),
  } as Awaited<ReturnType<GoogleAdsClient["search"]>>);
  return {
    client: {
      mutate,
      search,
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    } as unknown as GoogleAdsClient,
    mutate,
    search,
  };
}

describe("update ad groups workflow", () => {
  it("builds status and bid updates with masks naming only the changed fields", () => {
    expect(
      buildUpdateAdGroupOperations({
        customerId: "123-456-7890",
        updates: [
          { adGroupId: "1", cpcBid: 2, status: "ENABLED" },
          { adGroupId: "2", status: "PAUSED" },
          { adGroupId: "3", cpcBid: 5.25 },
        ],
      })
    ).toStrictEqual([
      {
        adGroupOperation: {
          update: {
            cpcBidMicros: 2_000_000,
            resourceName: "customers/1234567890/adGroups/1",
            status: "ENABLED",
          },
          updateMask: "cpc_bid_micros,status",
        },
      },
      {
        adGroupOperation: {
          update: {
            resourceName: "customers/1234567890/adGroups/2",
            status: "PAUSED",
          },
          updateMask: "status",
        },
      },
      {
        adGroupOperation: {
          update: {
            cpcBidMicros: 5_250_000,
            resourceName: "customers/1234567890/adGroups/3",
          },
          updateMask: "cpc_bid_micros",
        },
      },
    ]);
  });

  it.each([
    [{ updates: [] }, "At least one ad group update"],
    [
      { updates: [{ adGroupId: "abc", status: "PAUSED" as const }] },
      "adGroupId",
    ],
    [
      {
        updates: [
          { adGroupId: "1", status: "PAUSED" as const },
          { adGroupId: "1", status: "ENABLED" as const },
        ],
      },
      "duplicate ad group id",
    ],
    [{ updates: [{ adGroupId: "1" }] }, "needs a status, a cpcBid, or both"],
    [
      { updates: [{ adGroupId: "1", status: "REMOVED" as "PAUSED" }] },
      "status must be ENABLED or PAUSED",
    ],
    [{ updates: [{ adGroupId: "1", cpcBid: 2.005 }] }, "whole number of cents"],
    [{ updates: [{ adGroupId: "1", cpcBid: 0 }] }, "positive"],
    [
      { maxBid: 6, updates: [{ adGroupId: "1", cpcBid: 6.01 }] },
      "above the ceiling of 6.00",
    ],
  ])("refuses locally: %o", (input, message) => {
    expect(() =>
      buildUpdateAdGroupOperations({ customerId: "1234567890", ...input })
    ).toThrow(message);
  });

  it("accepts a bid exactly at the ceiling", () => {
    expect(
      buildUpdateAdGroupOperations({
        customerId: "1234567890",
        maxBid: 6,
        updates: [{ adGroupId: "1", cpcBid: 6 }],
      })
    ).toHaveLength(1);
  });

  it("reads each ad group's live state beside the requested change", async () => {
    const { client } = liveClient([
      { cpcBidMicros: "4000000", id: "1", name: "Payload", status: "ENABLED" },
    ]);

    await expect(
      readAdGroupUpdateStates(client, {
        customerId: "1234567890",
        updates: [{ adGroupId: "1", cpcBid: 2, status: "PAUSED" }],
      })
    ).resolves.toStrictEqual([
      {
        adGroupId: "1",
        biddingStrategyType: "MANUAL_CPC",
        campaignId: "555",
        campaignStatus: "PAUSED",
        currentCpcBid: 4,
        currentStatus: "ENABLED",
        name: "Payload",
        proposedCpcBid: 2,
        proposedStatus: "PAUSED",
      },
    ]);
  });

  it("validates only unless execute mode is explicit", async () => {
    const { client, mutate } = liveClient([{ id: "1" }]);
    const input = {
      customerId: "1234567890",
      updates: [{ adGroupId: "1", cpcBid: 2, status: "ENABLED" as const }],
    };

    await updateAdGroups(client, input);
    await updateAdGroups(client, { ...input, mode: "execute" });

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
  });

  it.each([
    [
      "a missing ad group",
      [],
      { adGroupId: "1", status: "PAUSED" as const },
      "not found or is removed",
    ],
    [
      "a removed ad group",
      [{ id: "1", status: "REMOVED" }],
      { adGroupId: "1", status: "PAUSED" as const },
      "not found or is removed",
    ],
    [
      "a bid outside manual CPC",
      [{ biddingStrategyType: "TARGET_SPEND", id: "1" }],
      { adGroupId: "1", cpcBid: 2 },
      "applies only under manual CPC",
    ],
    [
      "an ad group in an ENABLED campaign",
      [{ campaignStatus: "ENABLED", id: "1" }],
      { adGroupId: "1", status: "PAUSED" as const },
      "--allow-live",
    ],
    [
      "an ad group in a campaign of unknown status",
      [{ campaignStatus: "UNKNOWN", id: "1" }],
      { adGroupId: "1", status: "PAUSED" as const },
      "--allow-live",
    ],
  ] as const)(
    "refuses %s after the live read, before any mutate",
    async (_case, groups, update, message) => {
      const { client, mutate } = liveClient([...groups]);
      await expect(
        updateAdGroups(client, {
          customerId: "1234567890",
          mode: "execute",
          updates: [update],
        })
      ).rejects.toThrow(message);
      expect(mutate).not.toHaveBeenCalled();
    }
  );

  it("changes an ad group in an ENABLED campaign only when allowed", async () => {
    const { client, mutate } = liveClient([
      { campaignStatus: "ENABLED", id: "1" },
    ]);

    await updateAdGroups(client, {
      allowLiveCampaigns: true,
      customerId: "1234567890",
      updates: [{ adGroupId: "1", status: "PAUSED" }],
    });

    expect(mutate).toHaveBeenCalledOnce();
  });

  it("allows a status-only change in a non-manual campaign", async () => {
    const { client, mutate } = liveClient([
      { biddingStrategyType: "TARGET_SPEND", id: "1" },
    ]);

    await updateAdGroups(client, {
      customerId: "1234567890",
      updates: [{ adGroupId: "1", status: "PAUSED" }],
    });

    expect(mutate).toHaveBeenCalledOnce();
  });
});
