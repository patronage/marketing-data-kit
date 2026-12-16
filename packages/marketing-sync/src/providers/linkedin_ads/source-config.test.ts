import { describe, expect, it } from "vitest";

import {
  accessTokenSourceConfigForProvider,
  providerManifest,
  tenantSourceTemplateForProvider,
} from "../../providers.js";
import { linkedinAccountId } from "./source-config.js";

const project = (sourceConfig: unknown) =>
  providerManifest("linkedin_ads").identity.project(sourceConfig);

describe(linkedinAccountId, () => {
  it("accepts a bare id or a sponsoredAccount URN", () => {
    expect(linkedinAccountId("9000000001")).toBe("9000000001");
    expect(linkedinAccountId("urn:li:sponsoredAccount:9000000001")).toBe(
      "9000000001"
    );
  });

  it("refuses an id the pinned image would reject", () => {
    expect(() => linkedinAccountId("act_9000000001")).toThrow(
      /numeric or a urn:li:sponsoredAccount: URN/u
    );
  });
});

describe("the LinkedIn Ads tenant source template", () => {
  it("states the OAuth auth method and no credential leaf", () => {
    const template = tenantSourceTemplateForProvider("linkedin_ads", {
      endDate: "2026-02-01",
      identity: { account_ids: ["urn:li:sponsoredAccount:9000000001"] },
      startDate: "2026-01-01",
    });
    expect(template).toStrictEqual({
      account_ids: [9_000_000_001],
      ad_analytics_reports: [],
      credentials: { auth_method: "oAuth2.0" },
      lookback_window: 30,
      start_date: "2026-01-01",
    });
    // The image has no end-date setting; writing one would look honored.
    expect(template).not.toHaveProperty("end_date");
  });

  it("refuses a control row with no account id", () => {
    expect(() =>
      tenantSourceTemplateForProvider("linkedin_ads", {
        identity: { account_ids: [] },
        startDate: "2026-01-01",
      })
    ).toThrow(/at least one account id/u);
  });

  it("refuses a date that is not ISO", () => {
    expect(() =>
      tenantSourceTemplateForProvider("linkedin_ads", {
        endDate: "next week",
        identity: { account_ids: ["9000000001"] },
        startDate: "2026-01-01",
      })
    ).toThrow(/endDate must be an ISO date/u);
  });

  it("round-trips the identity it was built from", () => {
    const template = tenantSourceTemplateForProvider("linkedin_ads", {
      identity: { account_ids: ["9000000001"] },
      startDate: "2026-01-01",
    });
    expect(project(template)).toStrictEqual({ account_ids: ["9000000001"] });
  });
});

describe("the LinkedIn Ads access-token source config", () => {
  it("is the template with an access-token credential", () => {
    expect(
      accessTokenSourceConfigForProvider("linkedin_ads", {
        accessToken: "<synthetic-token>",
        accountIds: ["9000000001"],
        startDate: "2026-01-01",
      })
    ).toStrictEqual({
      account_ids: [9_000_000_001],
      ad_analytics_reports: [],
      credentials: {
        access_token: "<synthetic-token>",
        auth_method: "access_token",
      },
      lookback_window: 30,
      start_date: "2026-01-01",
    });
  });
});
