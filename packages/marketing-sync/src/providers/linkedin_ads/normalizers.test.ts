import { describe, expect, it } from "vitest";

import { normalizeCampaignDailyRecord } from "../../providers.js";

const normalize = (record: Record<string, unknown>) =>
  normalizeCampaignDailyRecord("linkedin_ads", record);

describe("the LinkedIn Ads campaign-daily normalizer", () => {
  it("normalizes an enriched analytics row", () => {
    expect(
      normalize({
        _airbyte_generation_id: "1",
        _airbyte_raw_id: "raw-1",
        account_id: "9000000001",
        account_name: "Demo Nonprofit (synthetic)",
        campaign_name: "Demo campaign (synthetic)",
        campaign_status: "ACTIVE",
        clicks: 21,
        conversionValueInLocalCurrency: 130,
        costInLocalCurrency: 56.5,
        currency_code: "USD",
        end_date: "2026-11-01",
        externalWebsiteConversions: 2,
        impressions: 1100,
        oneClickLeads: 4,
        sponsoredCampaign: "9000000101",
        start_date: "2026-11-01",
      })
    ).toStrictEqual({
      account_id: "9000000001",
      account_name: "Demo Nonprofit (synthetic)",
      campaign_id: "9000000101",
      campaign_name: "Demo campaign (synthetic)",
      campaign_status: "ACTIVE",
      clicks: 21,
      conversions: 6,
      conversions_value: 130,
      currency_code: "USD",
      date_day: "2026-11-01",
      impressions: 1100,
      platform: "linkedin_ads",
      raw_record_id: "raw-1",
      source_generation_id: "1",
      source_table: "airbyte_linkedin_ads.ad_campaign_analytics",
      spend: 56.5,
    });
  });

  it.each([
    [
      "lower-cased",
      "sponsoredcampaign",
      "costinlocalcurrency",
      "oneclickleads",
    ],
    [
      "snake_case",
      "sponsored_campaign",
      "cost_in_local_currency",
      "one_click_leads",
    ],
  ])(
    "reads a %s column spelling",
    (_, campaignColumn, spendColumn, leadsColumn) => {
      const record = normalize({
        [campaignColumn]: "9000000101",
        [leadsColumn]: 3,
        [spendColumn]: 12.5,
        start_date: "2026-11-01",
      });
      expect(record).toMatchObject({
        campaign_id: "9000000101",
        conversions: 3,
        spend: 12.5,
      });
    }
  );

  it("leaves conversions null when LinkedIn reported neither metric", () => {
    const record = normalize({
      sponsoredCampaign: "9000000101",
      start_date: "2026-11-01",
    });
    expect(record.conversions).toBeNull();
    expect(record.account_id).toBeNull();
  });
});
