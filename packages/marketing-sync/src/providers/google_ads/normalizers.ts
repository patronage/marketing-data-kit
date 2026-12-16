/** The Google Ads campaign-daily normalizer. */
import {
  microsToUnits,
  numberValue,
  stringValue,
} from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";

/** Normalizes one raw `campaign_daily_performance` row. */
export function normalizeGoogleAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  return {
    account_id: stringValue(record.customer_id),
    account_name: stringValue(record.customer_descriptive_name),
    campaign_id: stringValue(record.campaign_id),
    campaign_name: stringValue(record.campaign_name),
    campaign_status: stringValue(record.campaign_status),
    clicks: numberValue(record.metrics_clicks),
    conversions: numberValue(record.metrics_conversions),
    conversions_value: numberValue(record.metrics_conversions_value),
    currency_code: stringValue(record.customer_currency_code),
    date_day: stringValue(record.segments_date),
    impressions: numberValue(record.metrics_impressions),
    platform: "google_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: "airbyte_google_ads.campaign_daily_performance",
    spend: microsToUnits(record.metrics_cost_micros),
  };
}
