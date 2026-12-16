/**
 * The Reporting Contract render order (ADR 0070, amended).
 *
 * The registry is sorted by provider id, and the render order is a rule over
 * it: campaign feeders first, then the rest, each in list order. The package's
 * own order falls out of the rule, so no list is kept by hand.
 */
import { describe, expect, it } from "vitest";

import { reportingRenderOrder } from "./provider-set.js";
import type {
  CampaignDailyBranch,
  ReportingSqlProvider,
} from "./reporting-provider.js";

const provider = (
  id: string,
  feedsCampaign: boolean
): ReportingSqlProvider => ({
  ...(feedsCampaign ? { campaignDaily: {} as CampaignDailyBranch } : {}),
  connectionProfiles: {},
  provider: id,
  views: [],
});

describe(reportingRenderOrder, () => {
  it("renders campaign feeders first, then the rest, each in list order", () => {
    const order = reportingRenderOrder([
      provider("alpha_search", false),
      provider("bravo_ads", true),
      provider("charlie_email", false),
      provider("delta_ads", true),
    ]).map(({ provider: id }) => id);
    expect(order).toStrictEqual([
      "bravo_ads",
      "delta_ads",
      "alpha_search",
      "charlie_email",
    ]);
  });
});
