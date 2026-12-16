/**
 * The LinkedIn Ads campaign-daily normalizer.
 *
 * An analytics row carries only the campaign id and metrics. The account,
 * campaign name, status and currency arrive under the joined column names the
 * report SQL projects (`account_id`, `campaign_name`, ...), and stay null on a
 * bare analytics row.
 */
import { numberValue, stringValue } from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";
import { linkedinAdsConversionMetrics } from "./catalog.js";

const UPPER_CASE_LETTER = /(?<upper>[A-Z])/gu;

/**
 * A camelCase field read under each column spelling a destination may write:
 * as sent, lower-cased, and snake_case. Which one destination-postgres keeps
 * is settled by the first credentialed sync (#2498), so the normalizer reads
 * all three until then, as the report SQL does.
 */
const field = (record: Record<string, unknown>, name: string): unknown =>
  [
    name,
    name.toLowerCase(),
    name.replaceAll(UPPER_CASE_LETTER, "_$<upper>").toLowerCase(),
  ]
    .map((spelling) => record[spelling])
    .find((value) => value !== null && value !== undefined && value !== "");

/** The sum of the metrics LinkedIn reported, or null when it reported none. */
const metricSum = (
  record: Record<string, unknown>,
  metrics: readonly string[]
): number | null => {
  let sum: number | null = null;
  for (const metric of metrics) {
    const value = numberValue(field(record, metric));
    if (value !== null) {
      sum = (sum ?? 0) + value;
    }
  }
  return sum;
};

/** Normalizes one `ad_campaign_analytics` row. */
export function normalizeLinkedinAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  return {
    account_id: stringValue(record.account_id),
    account_name: stringValue(record.account_name),
    campaign_id: stringValue(field(record, "sponsoredCampaign")),
    campaign_name: stringValue(record.campaign_name),
    campaign_status: stringValue(record.campaign_status),
    clicks: numberValue(field(record, "clicks")),
    conversions: metricSum(record, linkedinAdsConversionMetrics),
    conversions_value: numberValue(
      field(record, "conversionValueInLocalCurrency")
    ),
    currency_code: stringValue(record.currency_code),
    date_day: stringValue(field(record, "start_date")),
    impressions: numberValue(field(record, "impressions")),
    platform: "linkedin_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: "airbyte_linkedin_ads.ad_campaign_analytics",
    spend: numberValue(field(record, "costInLocalCurrency")),
  };
}
