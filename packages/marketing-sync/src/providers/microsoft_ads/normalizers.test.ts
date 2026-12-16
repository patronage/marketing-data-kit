import { describe, expect, it } from "vitest";

import { providerManifest } from "../../providers.js";
import {
  microsoftAdsReportNumber,
  normalizeMicrosoftAdsCampaignDailyRecord,
} from "./normalizers.js";

const row = {
  AccountId: "9000000001",
  AccountName: "Demo Advertiser (synthetic)",
  CampaignId: "9000000201",
  CampaignName: "Demo Search campaign (synthetic)",
  CampaignStatus: "Active",
  Clicks: "21",
  Conversions: "3",
  CurrencyCode: "USD",
  Impressions: "1,025",
  Revenue: "42.50",
  Spend: "31.25",
  TimePeriod: "2026-11-01",
  _airbyte_generation_id: 7,
  _airbyte_raw_id: "raw-1",
};

const expected = {
  account_id: "9000000001",
  account_name: "Demo Advertiser (synthetic)",
  campaign_id: "9000000201",
  campaign_name: "Demo Search campaign (synthetic)",
  campaign_status: "Active",
  clicks: 21,
  conversions: 3,
  conversions_value: 42.5,
  currency_code: "USD",
  date_day: "2026-11-01",
  impressions: 1025,
  platform: "microsoft_ads",
  raw_record_id: "raw-1",
  source_generation_id: "7",
  source_table: "airbyte_microsoft_ads.campaign_daily_performance",
  spend: 31.25,
};

const respelled = (spell: (column: string) => string) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.startsWith("_") ? key : spell(key),
      value,
    ])
  );

describe(normalizeMicrosoftAdsCampaignDailyRecord, () => {
  it("is the manifest's campaign-daily normalizer", () => {
    const [report] =
      providerManifest("microsoft_ads").capabilities.reports ?? [];
    expect(report?.family === "campaign_daily" && report.normalize).toBe(
      normalizeMicrosoftAdsCampaignDailyRecord
    );
  });

  it("maps every report column onto the campaign-daily record", () => {
    expect(normalizeMicrosoftAdsCampaignDailyRecord(row)).toStrictEqual(
      expected
    );
  });

  it.each([
    ["lower-cased", (column: string) => column.toLowerCase()],
    [
      "snake_case",
      (column: string) =>
        column
          .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower>_$<upper>")
          .toLowerCase(),
    ],
  ])("reads %s column names the same way", (_, spell) => {
    expect(
      normalizeMicrosoftAdsCampaignDailyRecord(respelled(spell))
    ).toStrictEqual(expected);
  });
});

describe(microsoftAdsReportNumber, () => {
  it("strips thousands separators", () => {
    expect(microsoftAdsReportNumber("1,234,567.50")).toBe(1_234_567.5);
  });

  it("reads -- and empty text as no value", () => {
    expect(microsoftAdsReportNumber("--")).toBeNull();
    expect(microsoftAdsReportNumber(" ")).toBeNull();
    expect(microsoftAdsReportNumber(null)).toBeNull();
  });

  it("refuses text that is not a number", () => {
    expect(microsoftAdsReportNumber("n/a")).toBeNull();
  });
});
