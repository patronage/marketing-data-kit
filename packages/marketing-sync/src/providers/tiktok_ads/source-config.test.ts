import { describe, expect, it } from "vitest";

import {
  providerManifest,
  tenantSourceTemplateForProvider,
} from "../../providers.js";

const ADVERTISER_ID = "7000000000000000001";

const project = (sourceConfig: unknown) =>
  providerManifest("tiktok_ads").identity.project(sourceConfig);

describe("the TikTok Ads tenant source template", () => {
  it("states the auth type and advertiser, and no credential leaf", () => {
    const template = tenantSourceTemplateForProvider("tiktok_ads", {
      endDate: "2026-02-01",
      identity: { advertiser_id: ADVERTISER_ID },
      startDate: "2026-01-01",
    });
    expect(template).toStrictEqual({
      attribution_window: 7,
      credentials: { advertiser_id: ADVERTISER_ID, auth_type: "oauth2.0" },
      end_date: "2026-01-31",
      include_deleted: true,
      start_date: "2026-01-01",
    });
  });

  it("leaves the end open when the control row states none", () => {
    expect(
      tenantSourceTemplateForProvider("tiktok_ads", {
        identity: { advertiser_id: ADVERTISER_ID },
        startDate: "2026-01-01",
      })
    ).not.toHaveProperty("end_date");
  });

  it("refuses a control row with no advertiser id", () => {
    expect(() =>
      tenantSourceTemplateForProvider("tiktok_ads", {
        identity: {},
        startDate: "2026-01-01",
      })
    ).toThrow(/states an advertiser_id/u);
  });

  it("refuses an advertiser id that is not numeric", () => {
    expect(() =>
      tenantSourceTemplateForProvider("tiktok_ads", {
        identity: { advertiser_id: "act_123" },
        startDate: "2026-01-01",
      })
    ).toThrow(/states an advertiser_id/u);
  });

  it("refuses a date that is not ISO", () => {
    expect(() =>
      tenantSourceTemplateForProvider("tiktok_ads", {
        endDate: "next week",
        identity: { advertiser_id: ADVERTISER_ID },
        startDate: "2026-01-01",
      })
    ).toThrow(/endDate must be an ISO date/u);
  });

  it("round-trips the identity it was built from", () => {
    const template = tenantSourceTemplateForProvider("tiktok_ads", {
      identity: { advertiser_id: ADVERTISER_ID },
      startDate: "2026-01-01",
    });
    expect(project(template)).toStrictEqual({ advertiser_id: ADVERTISER_ID });
  });

  it("projects nothing from a config with no credentials object", () => {
    expect(project({ advertiser_id: ADVERTISER_ID })).toStrictEqual({});
  });
});
