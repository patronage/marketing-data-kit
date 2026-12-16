/**
 * TikTok Ads' share of the Reporting Contract: its one connection profile and
 * its branch of `ads_campaign_daily`.
 *
 * `campaigns_reports_daily` rows carry the campaign id, the day and a
 * `metrics` object whose values are text. Advertiser, status and currency
 * come from the latest committed `campaigns` and `advertisers` rows, joined
 * with left joins that enrich the branch and never gate it. The campaign name
 * comes from the report row, and from `campaigns` when the row has none.
 *
 * A branch has one row source. This one carries all three relations: each
 * row is `{ relation, record }`, and the guard adds an optional relation to
 * the source only once its Direct Load table exists. A deployment that has
 * synced the report but not yet the metadata streams still gets its rows,
 * with the joined columns null.
 *
 * TikTok assigns report days in the advertiser's time zone, so `date_day` is
 * the advertiser's day, as Google Ads' and Meta's are.
 *
 * Like every report SQL module, this one imports only the provider contract,
 * so it states its stream and metric names itself.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type { ReportingSqlProvider } from "../../sql/reporting-provider.js";

const PROVIDER = "tiktok_ads";
const REPORT = "campaigns_reports_daily";
const CAMPAIGNS = "campaigns";
const ADVERTISERS = "advertisers";

const sources = {
  optional: [CAMPAIGNS, ADVERTISERS],
  required: [REPORT],
} as const;

/**
 * One report metric as numeric. TikTok sends text, and `-` where it reports
 * nothing. Like the normalizer, the view reads any text that is not a number
 * as null, so one odd value cannot fail the whole campaign report.
 */
const metric = (name: string) =>
  `CASE WHEN row -> 'metrics' ->> '${name}' ~ '^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)$' THEN (row -> 'metrics' ->> '${name}')::numeric END`;

/** A row source select for one relation, quoted for a PL/pgSQL string. */
const taggedRows = (schema: string, relation: string, alias: string) =>
  `SELECT jsonb_build_object(''relation'', ''${relation}'', ''record'', to_jsonb(${alias})) AS row FROM ${schema}.${relation} AS ${alias}`;

/** The rows of one relation, as `<column>` holding the record. */
const relationRows = (relation: string, column: string) =>
  `SELECT row -> 'record' AS ${column}
          FROM tiktok_rows
          WHERE row ->> 'relation' = '${relation}'`;

export const tiktokAdsReportingSql = {
  campaignDaily: {
    dedupedCte: "tiktok_deduped",
    profile: "tiktok_ads_default",
    renderCtes: ({ controlSchema, schema }) => `tiktok_rows AS (
      %s
    ),
    tiktok_report AS (
      ${relationRows(REPORT, "row")}
    ),
    tiktok_campaigns AS (
      SELECT DISTINCT ON (campaign_id)
        campaign_id,
        advertiser_id,
        campaign_name,
        campaign_status
      FROM (
        SELECT
          campaign ->> 'campaign_id' AS campaign_id,
          campaign ->> 'advertiser_id' AS advertiser_id,
          campaign ->> 'campaign_name' AS campaign_name,
          campaign ->> 'operation_status' AS campaign_status,
          NULLIF(campaign ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          campaign ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(CAMPAIGNS, "campaign")}
        ) AS campaign_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "campaign")}
      ) AS committed_campaigns
      ORDER BY campaign_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    tiktok_advertisers AS (
      SELECT DISTINCT ON (advertiser_id)
        advertiser_id,
        advertiser_name,
        currency_code
      FROM (
        SELECT
          advertiser ->> 'advertiser_id' AS advertiser_id,
          advertiser ->> 'name' AS advertiser_name,
          advertiser ->> 'currency' AS currency_code,
          NULLIF(advertiser ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          advertiser ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(ADVERTISERS, "advertiser")}
        ) AS advertiser_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "advertiser")}
      ) AS committed_advertisers
      ORDER BY advertiser_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    tiktok_normalized AS (
      SELECT
        'tiktok_ads'::text AS platform,
        tiktok_campaigns.advertiser_id AS account_id,
        tiktok_advertisers.advertiser_name AS account_name,
        left(row ->> 'stat_time_day', 10)::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        COALESCE(
          NULLIF(row -> 'metrics' ->> 'campaign_name', ''),
          tiktok_campaigns.campaign_name
        ) AS campaign_name,
        tiktok_campaigns.campaign_status,
        ${metric("impressions")} AS impressions,
        ${metric("clicks")} AS clicks,
        ${metric("spend")} AS spend,
        ${metric("conversion")} AS conversions,
        NULL::numeric AS conversions_value,
        tiktok_advertisers.currency_code,
        '${schema}.${REPORT}'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM tiktok_report
      LEFT JOIN tiktok_campaigns
        ON tiktok_campaigns.campaign_id = row ->> 'campaign_id'
      LEFT JOIN tiktok_advertisers
        ON tiktok_advertisers.advertiser_id = tiktok_campaigns.advertiser_id
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema)}
    ),
    tiktok_deduped AS (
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
          tiktok_normalized.*,
          row_number() OVER (
            PARTITION BY campaign_id, date_day
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM tiktok_normalized
      ) AS ranked_tiktok
      WHERE row_rank = 1
    )`,
    renderGuard: (
      schema
    ) => `  IF to_regclass('${schema}.${REPORT}') IS NOT NULL THEN
    tiktok_rows_sql := '${taggedRows(schema, REPORT, "t")}';
${sources.optional
  .map(
    (relation) => `    IF to_regclass('${schema}.${relation}') IS NOT NULL THEN
      tiktok_rows_sql := tiktok_rows_sql || ' UNION ALL ${taggedRows(schema, relation, relation.charAt(0))}';
    END IF;`
  )
  .join("\n")}
  END IF;`,
    rowsVariable: "tiktok_rows_sql",
    sources,
  },
  connectionProfiles: {
    tiktok_ads_default: {
      schemaToken: "tiktok_ads",
      singleDeploymentSchema: "airbyte_tiktok_ads",
    },
  },
  provider: PROVIDER,
  views: [],
} as const satisfies ReportingSqlProvider;
