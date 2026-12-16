import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  buildSetCampaignStatusOperations,
  setCampaignStatus,
} from "./set-campaign-status.js";

describe("set campaign status workflow", () => {
  it("builds status-only campaign updates for enable and pause", () => {
    for (const status of ["ENABLED", "PAUSED"] as const) {
      expect(
        buildSetCampaignStatusOperations({
          campaignIds: ["111"],
          customerId: "123-456-7890",
          status,
        })
      ).toStrictEqual([
        {
          campaignOperation: {
            update: {
              resourceName: "customers/1234567890/campaigns/111",
              status,
            },
            updateMask: "status",
          },
        },
      ]);
    }
  });

  it("fails locally for unsafe or ambiguous inputs", () => {
    const base = { customerId: "1234567890", status: "PAUSED" as const };
    expect(() =>
      buildSetCampaignStatusOperations({ ...base, campaignIds: [] })
    ).toThrow("campaign id");
    expect(() =>
      buildSetCampaignStatusOperations({ ...base, campaignIds: ["abc"] })
    ).toThrow("campaignId");
    expect(() =>
      buildSetCampaignStatusOperations({ ...base, campaignIds: ["1", "1"] })
    ).toThrow("duplicate");
    expect(() =>
      buildSetCampaignStatusOperations({
        ...base,
        campaignIds: ["1"],
        status: "REMOVED" as "PAUSED",
      })
    ).toThrow("ENABLED or PAUSED");
  });

  it("validates only unless execute mode is explicit", async () => {
    const mutate = vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
      mutateOperationResponses: [],
      requestId: "request-1",
    });
    const client = { mutate } as unknown as GoogleAdsClient;
    const input = {
      campaignIds: ["111"],
      customerId: "1234567890",
      status: "ENABLED" as const,
    };

    await setCampaignStatus(client, input);
    await setCampaignStatus(client, { ...input, mode: "execute" });

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
  });
});
