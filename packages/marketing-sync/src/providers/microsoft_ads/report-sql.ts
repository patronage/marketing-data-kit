/**
 * Microsoft Ads' share of the Reporting Contract: its one connection profile
 * and its branch of `ads_campaign_daily`.
 *
 * The branch reads the package-owned `campaign_daily_performance` custom
 * report (CampaignPerformanceReportRequest, Daily aggregation, campaign
 * attribute columns only). Each report column maps onto the contract as
 * follows; the normalizer maps them the same way.
 *
 * | `ads_campaign_daily` | report column    | note                                      |
 * | -------------------- | ---------------- | ----------------------------------------- |
 * | `account_id`         | `AccountId`      | the numeric account id, as text           |
 * | `account_name`       | `AccountName`    |                                           |
 * | `date_day`           | `TimePeriod`     | `%Y-%m-%d`, a London date (see below)     |
 * | `campaign_id`        | `CampaignId`     |                                           |
 * | `campaign_name`      | `CampaignName`   |                                           |
 * | `campaign_status`    | `CampaignStatus` | the status when the report ran            |
 * | `impressions`        | `Impressions`    |                                           |
 * | `clicks`             | `Clicks`         |                                           |
 * | `spend`              | `Spend`          | account currency                          |
 * | `conversions`        | `Conversions`    | not `AllConversions` (open question)      |
 * | `conversions_value`  | `Revenue`        | not `AllRevenue` (open question)          |
 * | `currency_code`      | `CurrencyCode`   |                                           |
 *
 * The pinned source requests `ReportTimeZone`
 * `GreenwichMeanTimeDublinEdinburghLisbonLondon`, so a day is a London day,
 * not the account time zone the Microsoft Advertising UI shows.
 *
 * Report values arrive as text. A number may carry thousands separators and
 * Microsoft writes `--` for a value it does not report, so both are cleaned
 * before the cast: one bad cast would fail the whole union view.
 *
 * Custom reports declare no primary key, so the stream appends and this
 * branch keeps the newest committed extract per account, day and campaign.
 *
 * Like every report SQL module, this one imports only the provider contract,
 * so it states its stream and column names itself.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type { ReportingSqlProvider } from "../../sql/reporting-provider.js";

const PROVIDER = "microsoft_ads";
const STREAM = "campaign_daily_performance";

const LOWER_THEN_UPPER = /(?<lower>[a-z0-9])(?<upper>[A-Z])/gu;

/**
 * One report column, read under each spelling a destination may write for a
 * PascalCase source column: as sent, lower-cased, and snake_case. The first
 * credentialed sync (#2499) settles which one destination-postgres keeps, so
 * the view reads all three until then.
 */
const text = (column: string) => {
  const spellings = new Set([
    column,
    column.toLowerCase(),
    column.replaceAll(LOWER_THEN_UPPER, "$<lower>_$<upper>").toLowerCase(),
  ]);
  return `COALESCE(${[...spellings]
    .map((spelling) => `NULLIF(row ->> '${spelling}', '')`)
    .join(", ")})`;
};

/** A report number with its thousands separators and `--` removed. */
const numeric = (column: string) =>
  `NULLIF(NULLIF(btrim(replace(${text(column)}, ',', '')), ''), '--')::numeric`;

export const microsoftAdsReportingSql = {
  campaignDaily: {
    dedupedCte: "microsoft_deduped",
    profile: "microsoft_ads_default",
    renderCtes: ({ controlSchema, schema }) => `microsoft_rows AS (
      %s
    ),
    microsoft_normalized AS (
      SELECT
        'microsoft_ads'::text AS platform,
        ${text("AccountId")} AS account_id,
        ${text("AccountName")} AS account_name,
        (${text("TimePeriod")})::date AS date_day,
        ${text("CampaignId")} AS campaign_id,
        ${text("CampaignName")} AS campaign_name,
        ${text("CampaignStatus")} AS campaign_status,
        ${numeric("Impressions")} AS impressions,
        ${numeric("Clicks")} AS clicks,
        ${numeric("Spend")} AS spend,
        ${numeric("Conversions")} AS conversions,
        ${numeric("Revenue")} AS conversions_value,
        ${text("CurrencyCode")} AS currency_code,
        '${schema}.${STREAM}'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM microsoft_rows
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema)}
    ),
    microsoft_deduped AS (
      SELECT
        platform,
        account_id,
        account_name,
        date_day,
        campaign_id,
        campaign_name,
        campaign_status,
        impressions,
        clicks,
        spend,
        conversions,
        conversions_value,
        currency_code,
        source_table,
        source_generation_id,
        extracted_at,
        raw_record_id
      FROM (
        SELECT
          microsoft_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, campaign_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM microsoft_normalized
      ) AS ranked_microsoft
      WHERE row_rank = 1
    )`,
    renderGuard: (
      schema
    ) => `  IF to_regclass('${schema}.${STREAM}') IS NOT NULL THEN
    microsoft_rows_sql := 'SELECT to_jsonb(m) AS row FROM ${schema}.${STREAM} AS m';
  END IF;`,
    rowsVariable: "microsoft_rows_sql",
    sources: { optional: [], required: [STREAM] },
  },
  connectionProfiles: {
    microsoft_ads_default: {
      schemaToken: "microsoft_ads",
      singleDeploymentSchema: "airbyte_microsoft_ads",
    },
  },
  provider: PROVIDER,
  views: [],
} as const satisfies ReportingSqlProvider;
