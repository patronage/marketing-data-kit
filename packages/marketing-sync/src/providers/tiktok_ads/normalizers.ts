/**
 * The TikTok Ads campaign-daily normalizer.
 *
 * A report row carries the campaign id and day at the top level and its
 * metrics as text under `metrics`. The advertiser, status and currency arrive
 * under the joined column names the report SQL projects (`account_id`,
 * `campaign_status`, ...), and stay null on a bare report row.
 */
import { isRecord, stringValue } from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";
import {
  TIKTOK_ADS_CONVERSION_METRIC,
  TIKTOK_ADS_PRIMARY_STREAM,
} from "./catalog.js";

/**
 * A report metric. TikTok sends numbers as text, and the image turns its `-`
 * placeholder into null; both forms are read here.
 */
export function tiktokAdsReportNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  if (text === "" || text === "-") {
    return null;
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `stat_time_day` arrives as `YYYY-MM-DD 00:00:00` or an ISO timestamp. */
const dateDay = (value: unknown) => {
  const text = stringValue(value);
  return text ? text.slice(0, 10) : null;
};

/** Normalizes one `campaigns_reports_daily` row. */
export function normalizeTiktokAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  const metrics = isRecord(record.metrics) ? record.metrics : {};
  const metric = (name: string) => tiktokAdsReportNumber(metrics[name]);
  return {
    account_id: stringValue(record.account_id),
    account_name: stringValue(record.account_name),
    campaign_id: stringValue(record.campaign_id),
    campaign_name:
      stringValue(metrics.campaign_name) ?? stringValue(record.campaign_name),
    campaign_status: stringValue(record.campaign_status),
    clicks: metric("clicks"),
    conversions: metric(TIKTOK_ADS_CONVERSION_METRIC),
    conversions_value: null,
    currency_code: stringValue(record.currency_code),
    date_day: dateDay(record.stat_time_day),
    impressions: metric("impressions"),
    platform: "tiktok_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: `airbyte_tiktok_ads.${TIKTOK_ADS_PRIMARY_STREAM}`,
    spend: metric("spend"),
  };
}
