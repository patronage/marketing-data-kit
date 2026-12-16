/**
 * The Microsoft Ads campaign-daily normalizer. It maps the report columns the
 * same way the report SQL does; `report-sql.ts` documents each mapping.
 */
import { stringValue } from "../../provider-contract.js";
import type { CampaignDailyRecord } from "../../provider-contract.js";
import { MICROSOFT_ADS_PRIMARY_STREAM } from "./catalog.js";

const LOWER_THEN_UPPER = /(?<lower>[a-z0-9])(?<upper>[A-Z])/gu;

/**
 * A PascalCase report column read under each spelling a destination may
 * write: as sent, lower-cased, and snake_case (`AccountId`, `accountid`,
 * `account_id`). The first credentialed sync (#2499) settles which one
 * destination-postgres keeps, so the normalizer reads all three until then,
 * as the report SQL does.
 */
const column = (record: Record<string, unknown>, name: string): unknown =>
  [
    name,
    name.toLowerCase(),
    name.replaceAll(LOWER_THEN_UPPER, "$<lower>_$<upper>").toLowerCase(),
  ]
    .map((spelling) => record[spelling])
    .find((value) => value !== null && value !== undefined && value !== "");

/**
 * A report number. The report CSV sends text that may carry thousands
 * separators (the upstream built-in streams strip `,` before casting; custom
 * reports do not), and `--` for a value Microsoft does not report.
 */
export function microsoftAdsReportNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).replaceAll(",", "").trim();
  if (text === "" || text === "--") {
    return null;
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Normalizes one `campaign_daily_performance` row. */
export function normalizeMicrosoftAdsCampaignDailyRecord(
  record: Record<string, unknown>
): CampaignDailyRecord {
  const text = (name: string) => stringValue(column(record, name));
  const number = (name: string) =>
    microsoftAdsReportNumber(column(record, name));
  return {
    account_id: text("AccountId"),
    account_name: text("AccountName"),
    campaign_id: text("CampaignId"),
    campaign_name: text("CampaignName"),
    campaign_status: text("CampaignStatus"),
    clicks: number("Clicks"),
    conversions: number("Conversions"),
    conversions_value: number("Revenue"),
    currency_code: text("CurrencyCode"),
    date_day: text("TimePeriod"),
    impressions: number("Impressions"),
    platform: "microsoft_ads",
    raw_record_id: stringValue(record._airbyte_raw_id),
    source_generation_id: stringValue(record._airbyte_generation_id),
    source_table: `airbyte_microsoft_ads.${MICROSOFT_ADS_PRIMARY_STREAM}`,
    spend: number("Spend"),
  };
}
