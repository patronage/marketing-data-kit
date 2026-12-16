import { describe, expect, it } from "vitest";

import { normalizeCampaignDailyRecord } from "../../providers.js";
import { tiktokAdsReportNumber } from "./normalizers.js";

const normalize = (record: Record<string, unknown>) =>
  normalizeCampaignDailyRecord("tiktok_ads", record);

describe("the TikTok Ads campaign-daily normalizer", () => {
  it("normalizes an enriched report row", () => {
    expect(
      normalize({
        _airbyte_generation_id: "1",
        _airbyte_raw_id: "raw-1",
        account_id: "7000000000000000001",
        account_name: "Demo Nonprofit (synthetic)",
        campaign_id: "7000000000000000101",
        campaign_status: "ENABLE",
        currency_code: "USD",
        metrics: {
          campaign_name: "Demo campaign (synthetic)",
          clicks: "21",
          conversion: "3",
          impressions: "1100",
          spend: "56.50",
        },
        stat_time_day: "2026-11-01 00:00:00",
      })
    ).toStrictEqual({
      account_id: "7000000000000000001",
      account_name: "Demo Nonprofit (synthetic)",
      campaign_id: "7000000000000000101",
      campaign_name: "Demo campaign (synthetic)",
      campaign_status: "ENABLE",
      clicks: 21,
      conversions: 3,
      conversions_value: null,
      currency_code: "USD",
      date_day: "2026-11-01",
      impressions: 1100,
      platform: "tiktok_ads",
      raw_record_id: "raw-1",
      source_generation_id: "1",
      source_table: "airbyte_tiktok_ads.campaigns_reports_daily",
      spend: 56.5,
    });
  });

  it("reads an ISO timestamp day and falls back to the joined campaign name", () => {
    expect(
      normalize({
        campaign_id: "7000000000000000101",
        campaign_name: "Joined name (synthetic)",
        metrics: { spend: "1" },
        stat_time_day: "2026-11-02T00:00:00",
      })
    ).toMatchObject({
      campaign_name: "Joined name (synthetic)",
      date_day: "2026-11-02",
    });
  });

  it("leaves metrics and joined columns null on a bare row", () => {
    const record = normalize({
      campaign_id: "7000000000000000101",
      stat_time_day: "2026-11-01 00:00:00",
    });
    expect(record).toMatchObject({
      account_id: null,
      conversions: null,
      currency_code: null,
      spend: null,
    });
  });
});

describe(tiktokAdsReportNumber, () => {
  it("reads TikTok's text numbers and its no-data placeholder", () => {
    expect(tiktokAdsReportNumber("12.30")).toBe(12.3);
    expect(tiktokAdsReportNumber(4)).toBe(4);
    expect(tiktokAdsReportNumber("-")).toBeNull();
    expect(tiktokAdsReportNumber("")).toBeNull();
    expect(tiktokAdsReportNumber(null)).toBeNull();
    expect(tiktokAdsReportNumber("n/a")).toBeNull();
  });
});
