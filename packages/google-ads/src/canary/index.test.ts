import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient, GoogleAdsServiceClient } from "../index.js";
import { runGoogleAdsReadCanary } from "../index.js";

describe(runGoogleAdsReadCanary, () => {
  it("runs a bounded read-only matrix and records failures safely", async () => {
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValueOnce({ requestId: null, rows: [{}] })
      .mockResolvedValueOnce({ requestId: null, rows: [] })
      .mockRejectedValueOnce(new TypeError("provider drift"));

    await expect(
      runGoogleAdsReadCanary({ search } as never, { customerId: "123" })
    ).resolves.toStrictEqual([
      { operation: "campaigns", rowCount: 1, status: "passed" },
      { operation: "keywords", rowCount: 0, status: "passed" },
      {
        error: { message: "provider drift", name: "TypeError" },
        operation: "search-terms",
        status: "failed",
      },
    ]);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("sends one v24 keyword forecast when the client can call services (#3163)", async () => {
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValue({ requestId: null, rows: [] });
    const request = vi
      .fn<GoogleAdsServiceClient["request"]>()
      .mockResolvedValue({
        data: { campaignForecastMetrics: { clicks: 3 } },
        requestId: "req",
      });

    const results = await runGoogleAdsReadCanary({ request, search } as never, {
      customerId: "123",
    });

    expect(results.at(-1)).toStrictEqual({
      operation: "keyword-forecast",
      status: "passed",
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0]).toStrictEqual({
      body: {
        campaign: {
          adGroups: [
            { keywords: [{ matchType: "PHRASE", text: "volunteer" }] },
          ],
          biddingStrategy: {
            manualCpcBiddingStrategy: { maxCpcBidMicros: 1_000_000 },
          },
          geoTargetConstants: ["geoTargetConstants/2840"],
          languageConstants: ["languageConstants/1000"],
        },
        customerId: "123",
      },
      path: "customers/123:generateKeywordForecastMetrics",
    });
  });
});
