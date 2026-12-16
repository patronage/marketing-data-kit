/** The Meta Ads campaign-daily normalizer. */
import {
  actionSum,
  numberValue,
  stringValue,
} from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";

const conversionActionTypes = [
  "lead",
  "onsite_conversion.lead_grouped",
  "offsite_conversion.fb_pixel_lead",
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
];

/** Normalizes one raw `customcampaign_daily_performance` row. */
export function normalizeMetaAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  return {
    account_id: stringValue(record.account_id),
    account_name: stringValue(record.account_name),
    campaign_id: stringValue(record.campaign_id),
    campaign_name: stringValue(record.campaign_name),
    campaign_status: stringValue(record.campaign_status),
    clicks: numberValue(record.clicks),
    conversions: actionSum(record.actions, conversionActionTypes),
    conversions_value: actionSum(record.action_values, conversionActionTypes),
    currency_code: stringValue(record.account_currency),
    date_day: stringValue(record.date_start),
    impressions: numberValue(record.impressions),
    platform: "meta_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: "airbyte_meta_ads.customcampaign_daily_performance",
    spend: numberValue(record.spend),
  };
}
