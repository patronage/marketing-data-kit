/**
 * The synthetic source's share of the Reporting Contract: one connection
 * profile and a branch of `ads_campaign_daily`.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type { ReportingSqlProvider } from "../../sql/reporting-provider.js";

export const syntheticAdsReportingSql = {
  campaignDaily: {
    dedupedCte: "synthetic_deduped",
    profile: "synthetic_ads_default",
    renderCtes: ({ controlSchema, schema }) => `synthetic_rows AS (
      %s
    ),
    synthetic_normalized AS (
      SELECT
        'synthetic_ads'::text AS platform,
        row ->> 'account_id' AS account_id,
        NULL::text AS account_name,
        (row ->> 'date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        NULL::text AS campaign_status,
        NULLIF(row ->> 'impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'spend', '')::numeric AS spend,
        NULL::numeric AS conversions,
        NULL::numeric AS conversions_value,
        NULL::text AS currency_code,
        '${schema}.campaign_stats'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM synthetic_rows
      WHERE ${committedGenerationPredicate(controlSchema, "synthetic_ads", schema)}
    ),
    synthetic_deduped AS (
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
          synthetic_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, campaign_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM synthetic_normalized
      ) AS ranked_synthetic
      WHERE row_rank = 1
    )`,
    renderGuard: (
      schema
    ) => `  IF to_regclass('${schema}.campaign_stats') IS NOT NULL THEN
    synthetic_rows_sql := 'SELECT to_jsonb(s) AS row FROM ${schema}.campaign_stats AS s';
  END IF;`,
    rowsVariable: "synthetic_rows_sql",
    sources: { optional: [], required: ["campaign_stats"] },
  },
  connectionProfiles: {
    synthetic_ads_default: {
      schemaToken: "synthetic_ads",
      singleDeploymentSchema: "airbyte_synthetic_ads",
    },
  },
  provider: "synthetic_ads",
  views: [],
} as const satisfies ReportingSqlProvider;
