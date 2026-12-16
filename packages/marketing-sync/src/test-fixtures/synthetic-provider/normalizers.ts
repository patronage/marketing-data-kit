/** The synthetic campaign-daily normalizer. */
import { numberValue, stringValue } from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";

/** Normalizes one raw `campaign_stats` row. */
export function normalizeSyntheticAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  return {
    account_id: stringValue(record.account_id),
    account_name: null,
    campaign_id: stringValue(record.campaign_id),
    campaign_name: stringValue(record.campaign_name),
    campaign_status: null,
    clicks: numberValue(record.clicks),
    conversions: null,
    conversions_value: null,
    currency_code: null,
    date_day: stringValue(record.date),
    impressions: numberValue(record.impressions),
    platform: "synthetic_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: "airbyte_synthetic_ads.campaign_stats",
    spend: numberValue(record.spend),
  };
}
