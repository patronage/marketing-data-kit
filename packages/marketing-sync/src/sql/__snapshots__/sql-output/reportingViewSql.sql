
CREATE OR REPLACE FUNCTION ads_sync_reporting.airbyte_action_sum(
  actions jsonb,
  action_types text[]
) RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(SUM((entry ->> 'value')::numeric), 0)
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(actions) = 'array' THEN actions
      ELSE '[]'::jsonb
    END
  ) AS entry
  WHERE entry ->> 'action_type' = ANY(action_types)
$$;

CREATE OR REPLACE FUNCTION ads_sync_reporting.airbyte_action_total(
  actions jsonb
) RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NULLIF(SUM((entry ->> 'value')::numeric), 0)
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(actions) = 'array' THEN actions
      ELSE '[]'::jsonb
    END
  ) AS entry
$$;

DROP VIEW IF EXISTS ads_sync_reporting.ads_ad_daily;
DROP VIEW IF EXISTS ads_sync_reporting.meta_ad_creative_context;
DROP VIEW IF EXISTS ads_sync_reporting.ads_group_daily;
DROP VIEW IF EXISTS ads_sync_reporting.ads_campaign_daily;
DROP VIEW IF EXISTS ads_sync_reporting.gsc_query_page_daily;
DROP VIEW IF EXISTS ads_sync_reporting.ads_ad_context;
DROP VIEW IF EXISTS ads_sync_reporting.google_ads_keyword_daily;
DROP VIEW IF EXISTS ads_sync_reporting.google_ads_search_term_daily;

DO $$
DECLARE
  google_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  meta_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.campaign_daily_performance') IS NOT NULL THEN
    google_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.campaign_daily_performance AS g';
  END IF;

  IF to_regclass('airbyte_meta_ads.customcampaign_daily_performance') IS NOT NULL THEN
    meta_rows_sql := 'SELECT to_jsonb(m) AS row FROM airbyte_meta_ads.customcampaign_daily_performance AS m';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.ads_campaign_daily AS
    WITH google_rows AS (
      %s
    ),
    google_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        row ->> 'campaign_status' AS campaign_status,
        NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code,
        'airbyte_google_ads.campaign_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_deduped AS (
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
          google_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, campaign_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_normalized
      ) AS ranked_google
      WHERE row_rank = 1
    ),
    meta_rows AS (
      %s
    ),
    meta_normalized AS (
      SELECT
        'meta_ads'::text AS platform,
        row ->> 'account_id' AS account_id,
        row ->> 'account_name' AS account_name,
        (row ->> 'date_start')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        row ->> 'campaign_status' AS campaign_status,
        NULLIF(row ->> 'impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'spend', '')::numeric AS spend,
        ads_sync_reporting.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ads_sync_reporting.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        row ->> 'account_currency' AS currency_code,
        'airbyte_meta_ads.customcampaign_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    meta_deduped AS (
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
          meta_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, campaign_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM meta_normalized
      ) AS ranked_meta
      WHERE row_rank = 1
    )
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
    FROM google_deduped
    UNION ALL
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
    FROM meta_deduped
  $view$, google_rows_sql, meta_rows_sql);
END $$;

DO $$
DECLARE
  google_group_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  meta_group_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.ad_group_daily_performance') IS NOT NULL THEN
    google_group_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.ad_group_daily_performance AS g';
  END IF;

  IF to_regclass('airbyte_meta_ads.customadset_daily_performance') IS NOT NULL THEN
    meta_group_rows_sql := 'SELECT to_jsonb(m) AS row FROM airbyte_meta_ads.customadset_daily_performance AS m';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.ads_group_daily AS
    WITH google_group_rows AS (
      %s
    ),
    google_group_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        'airbyte_google_ads.ad_group_daily_performance'::text AS source_table,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_status' AS group_status,
        NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_group_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_group_deduped AS (
      SELECT *
      FROM (
        SELECT
          google_group_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, group_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_group_normalized
      ) AS ranked_google_group
      WHERE row_rank = 1
    ),
    meta_group_rows AS (
      %s
    ),
    meta_group_normalized AS (
      SELECT
        'meta_ads'::text AS platform,
        row ->> 'account_id' AS account_id,
        row ->> 'account_name' AS account_name,
        (row ->> 'date_start')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        row ->> 'adset_id' AS group_id,
        row ->> 'adset_name' AS group_name,
        NULL::text AS group_status,
        row ->> 'optimization_goal' AS optimization_goal,
        NULLIF(row ->> 'impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'reach', '')::numeric AS reach,
        NULLIF(row ->> 'frequency', '')::numeric AS frequency,
        NULLIF(row ->> 'clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'ctr', '')::numeric AS ctr,
        NULLIF(row ->> 'cpc', '')::numeric AS cpc,
        NULLIF(row ->> 'cpm', '')::numeric AS cpm,
        NULLIF(row ->> 'spend', '')::numeric AS spend,
        NULLIF(row ->> 'unique_clicks', '')::numeric AS unique_clicks,
        NULLIF(row ->> 'unique_ctr', '')::numeric AS unique_ctr,
        NULLIF(row ->> 'inline_link_clicks', '')::numeric AS inline_link_clicks,
        NULLIF(row ->> 'inline_link_click_ctr', '')::numeric AS inline_link_click_ctr,
        NULLIF(row ->> 'cost_per_inline_link_click', '')::numeric AS cost_per_inline_link_click,
        row -> 'actions' AS actions,
        row -> 'action_values' AS action_values,
        row -> 'cost_per_action_type' AS cost_per_action_type,
        row -> 'unique_actions' AS unique_actions,
        row -> 'cost_per_unique_action_type' AS cost_per_unique_action_type,
        row -> 'outbound_clicks' AS outbound_clicks,
        row -> 'outbound_clicks_ctr' AS outbound_clicks_ctr,
        row -> 'cost_per_outbound_click' AS cost_per_outbound_click,
        row -> 'website_purchase_roas' AS website_purchase_roas,
        ads_sync_reporting.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ads_sync_reporting.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        ads_sync_reporting.airbyte_action_total(row -> 'video_continuous_2_sec_watched_actions') AS video_2_sec_views,
        ads_sync_reporting.airbyte_action_total(row -> 'video_thruplay_watched_actions') AS thruplays,
        ads_sync_reporting.airbyte_action_total(row -> 'video_play_actions') AS video_plays,
        ads_sync_reporting.airbyte_action_total(row -> 'video_avg_time_watched_actions') AS video_avg_time_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p25_watched_actions') AS video_p25_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p50_watched_actions') AS video_p50_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p75_watched_actions') AS video_p75_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p95_watched_actions') AS video_p95_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p100_watched_actions') AS video_p100_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'cost_per_thruplay') AS cost_per_thruplay,
        NULLIF(row ->> 'inline_post_engagement', '')::numeric AS inline_post_engagement,
        row ->> 'account_currency' AS currency_code,
        'airbyte_meta_ads.customadset_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_group_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    meta_group_deduped AS (
      SELECT
        ranked_meta_group.*,
        CASE
          WHEN impressions > 0 THEN video_2_sec_views / impressions
          ELSE NULL
        END AS hook_rate
      FROM (
        SELECT
          meta_group_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, group_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM meta_group_normalized
      ) AS ranked_meta_group
      WHERE row_rank = 1
    )
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      group_status,
      NULL::text AS optimization_goal,
      impressions,
      NULL::numeric AS reach,
      NULL::numeric AS frequency,
      clicks,
      NULL::numeric AS ctr,
      NULL::numeric AS cpc,
      NULL::numeric AS cpm,
      spend,
      NULL::numeric AS unique_clicks,
      NULL::numeric AS unique_ctr,
      NULL::numeric AS inline_link_clicks,
      NULL::numeric AS inline_link_click_ctr,
      NULL::numeric AS cost_per_inline_link_click,
      NULL::jsonb AS actions,
      NULL::jsonb AS action_values,
      NULL::jsonb AS cost_per_action_type,
      NULL::jsonb AS unique_actions,
      NULL::jsonb AS cost_per_unique_action_type,
      NULL::jsonb AS outbound_clicks,
      NULL::jsonb AS outbound_clicks_ctr,
      NULL::jsonb AS cost_per_outbound_click,
      NULL::jsonb AS website_purchase_roas,
      conversions,
      conversions_value,
      NULL::numeric AS video_2_sec_views,
      NULL::numeric AS hook_rate,
      NULL::numeric AS thruplays,
      NULL::numeric AS video_plays,
      NULL::numeric AS video_avg_time_watched,
      NULL::numeric AS video_p25_watched,
      NULL::numeric AS video_p50_watched,
      NULL::numeric AS video_p75_watched,
      NULL::numeric AS video_p95_watched,
      NULL::numeric AS video_p100_watched,
      NULL::numeric AS cost_per_thruplay,
      NULL::numeric AS inline_post_engagement,
      currency_code,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM google_group_deduped
    UNION ALL
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      group_status,
      optimization_goal,
      impressions,
      reach,
      frequency,
      clicks,
      ctr,
      cpc,
      cpm,
      spend,
      unique_clicks,
      unique_ctr,
      inline_link_clicks,
      inline_link_click_ctr,
      cost_per_inline_link_click,
      actions,
      action_values,
      cost_per_action_type,
      unique_actions,
      cost_per_unique_action_type,
      outbound_clicks,
      outbound_clicks_ctr,
      cost_per_outbound_click,
      website_purchase_roas,
      conversions,
      conversions_value,
      video_2_sec_views,
      hook_rate,
      thruplays,
      video_plays,
      video_avg_time_watched,
      video_p25_watched,
      video_p50_watched,
      video_p75_watched,
      video_p95_watched,
      video_p100_watched,
      cost_per_thruplay,
      inline_post_engagement,
      currency_code,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM meta_group_deduped
  $view$, google_group_rows_sql, meta_group_rows_sql);
END $$;

DO $$
DECLARE
  google_ad_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  meta_ad_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.ad_daily_performance') IS NOT NULL THEN
    google_ad_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.ad_daily_performance AS g';
  END IF;

  IF to_regclass('airbyte_meta_ads.customad_daily_performance') IS NOT NULL THEN
    meta_ad_rows_sql := 'SELECT to_jsonb(m) AS row FROM airbyte_meta_ads.customad_daily_performance AS m';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.ads_ad_daily AS
    WITH google_ad_rows AS (
      %s
    ),
    google_ad_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        'airbyte_google_ads.ad_daily_performance'::text AS source_table,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_ad_ad_id' AS ad_id,
        NULLIF(row ->> 'ad_group_ad_ad_name', '') AS ad_name,
        row ->> 'ad_group_ad_status' AS ad_status,
        NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_ad_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_ad_deduped AS (
      SELECT *
      FROM (
        SELECT
          google_ad_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, group_id, ad_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_ad_normalized
      ) AS ranked_google_ad
      WHERE row_rank = 1
    ),
    meta_ad_rows AS (
      %s
    ),
    meta_ad_normalized AS (
      SELECT
        'meta_ads'::text AS platform,
        row ->> 'account_id' AS account_id,
        row ->> 'account_name' AS account_name,
        (row ->> 'date_start')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        row ->> 'adset_id' AS group_id,
        row ->> 'adset_name' AS group_name,
        row ->> 'ad_id' AS ad_id,
        row ->> 'ad_name' AS ad_name,
        NULL::text AS ad_status,
        NULLIF(row ->> 'impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'reach', '')::numeric AS reach,
        NULLIF(row ->> 'frequency', '')::numeric AS frequency,
        NULLIF(row ->> 'clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'ctr', '')::numeric AS ctr,
        NULLIF(row ->> 'cpc', '')::numeric AS cpc,
        NULLIF(row ->> 'cpm', '')::numeric AS cpm,
        NULLIF(row ->> 'spend', '')::numeric AS spend,
        NULLIF(row ->> 'unique_clicks', '')::numeric AS unique_clicks,
        NULLIF(row ->> 'unique_ctr', '')::numeric AS unique_ctr,
        NULLIF(row ->> 'inline_link_clicks', '')::numeric AS inline_link_clicks,
        NULLIF(row ->> 'inline_link_click_ctr', '')::numeric AS inline_link_click_ctr,
        NULLIF(row ->> 'cost_per_inline_link_click', '')::numeric AS cost_per_inline_link_click,
        row -> 'actions' AS actions,
        row -> 'action_values' AS action_values,
        row -> 'cost_per_action_type' AS cost_per_action_type,
        row -> 'unique_actions' AS unique_actions,
        row -> 'cost_per_unique_action_type' AS cost_per_unique_action_type,
        row -> 'outbound_clicks' AS outbound_clicks,
        row -> 'outbound_clicks_ctr' AS outbound_clicks_ctr,
        row -> 'cost_per_outbound_click' AS cost_per_outbound_click,
        row -> 'website_purchase_roas' AS website_purchase_roas,
        ads_sync_reporting.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ads_sync_reporting.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        ads_sync_reporting.airbyte_action_total(row -> 'video_continuous_2_sec_watched_actions') AS video_2_sec_views,
        ads_sync_reporting.airbyte_action_total(row -> 'video_thruplay_watched_actions') AS thruplays,
        ads_sync_reporting.airbyte_action_total(row -> 'video_play_actions') AS video_plays,
        ads_sync_reporting.airbyte_action_total(row -> 'video_avg_time_watched_actions') AS video_avg_time_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p25_watched_actions') AS video_p25_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p50_watched_actions') AS video_p50_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p75_watched_actions') AS video_p75_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p95_watched_actions') AS video_p95_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'video_p100_watched_actions') AS video_p100_watched,
        ads_sync_reporting.airbyte_action_total(row -> 'cost_per_thruplay') AS cost_per_thruplay,
        NULLIF(row ->> 'inline_post_engagement', '')::numeric AS inline_post_engagement,
        row ->> 'quality_ranking' AS quality_ranking,
        row ->> 'engagement_rate_ranking' AS engagement_rate_ranking,
        row ->> 'conversion_rate_ranking' AS conversion_rate_ranking,
        row ->> 'account_currency' AS currency_code,
        'airbyte_meta_ads.customad_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_ad_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    meta_ad_deduped AS (
      SELECT
        ranked_meta_ad.*,
        CASE
          WHEN impressions > 0 THEN video_2_sec_views / impressions
          ELSE NULL
        END AS hook_rate
      FROM (
        SELECT
          meta_ad_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, ad_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM meta_ad_normalized
      ) AS ranked_meta_ad
      WHERE row_rank = 1
    )
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      ad_id,
      ad_name,
      ad_status,
      impressions,
      NULL::numeric AS reach,
      NULL::numeric AS frequency,
      clicks,
      NULL::numeric AS ctr,
      NULL::numeric AS cpc,
      NULL::numeric AS cpm,
      spend,
      NULL::numeric AS unique_clicks,
      NULL::numeric AS unique_ctr,
      NULL::numeric AS inline_link_clicks,
      NULL::numeric AS inline_link_click_ctr,
      NULL::numeric AS cost_per_inline_link_click,
      NULL::jsonb AS actions,
      NULL::jsonb AS action_values,
      NULL::jsonb AS cost_per_action_type,
      NULL::jsonb AS unique_actions,
      NULL::jsonb AS cost_per_unique_action_type,
      NULL::jsonb AS outbound_clicks,
      NULL::jsonb AS outbound_clicks_ctr,
      NULL::jsonb AS cost_per_outbound_click,
      NULL::jsonb AS website_purchase_roas,
      conversions,
      conversions_value,
      NULL::numeric AS video_2_sec_views,
      NULL::numeric AS hook_rate,
      NULL::numeric AS thruplays,
      NULL::numeric AS video_plays,
      NULL::numeric AS video_avg_time_watched,
      NULL::numeric AS video_p25_watched,
      NULL::numeric AS video_p50_watched,
      NULL::numeric AS video_p75_watched,
      NULL::numeric AS video_p95_watched,
      NULL::numeric AS video_p100_watched,
      NULL::numeric AS cost_per_thruplay,
      NULL::numeric AS inline_post_engagement,
      NULL::text AS quality_ranking,
      NULL::text AS engagement_rate_ranking,
      NULL::text AS conversion_rate_ranking,
      currency_code,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM google_ad_deduped
    UNION ALL
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      ad_id,
      ad_name,
      ad_status,
      impressions,
      reach,
      frequency,
      clicks,
      ctr,
      cpc,
      cpm,
      spend,
      unique_clicks,
      unique_ctr,
      inline_link_clicks,
      inline_link_click_ctr,
      cost_per_inline_link_click,
      actions,
      action_values,
      cost_per_action_type,
      unique_actions,
      cost_per_unique_action_type,
      outbound_clicks,
      outbound_clicks_ctr,
      cost_per_outbound_click,
      website_purchase_roas,
      conversions,
      conversions_value,
      video_2_sec_views,
      hook_rate,
      thruplays,
      video_plays,
      video_avg_time_watched,
      video_p25_watched,
      video_p50_watched,
      video_p75_watched,
      video_p95_watched,
      video_p100_watched,
      cost_per_thruplay,
      inline_post_engagement,
      quality_ranking,
      engagement_rate_ranking,
      conversion_rate_ranking,
      currency_code,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM meta_ad_deduped
  $view$, google_ad_rows_sql, meta_ad_rows_sql);
END $$;

DO $$
DECLARE
  google_context_ranked_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  meta_context_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.ads') IS NOT NULL THEN
    google_context_ranked_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.ads AS g';
  END IF;

  IF to_regclass('airbyte_meta_ads_metadata.ads') IS NOT NULL
    AND to_regclass('airbyte_meta_ads_metadata.ad_creatives') IS NOT NULL THEN
    meta_context_rows_sql := 'SELECT jsonb_build_object(''relation'', ''ads'', ''record'', to_jsonb(a)) AS row FROM airbyte_meta_ads_metadata.ads AS a UNION ALL SELECT jsonb_build_object(''relation'', ''ad_creatives'', ''record'', to_jsonb(c)) AS row FROM airbyte_meta_ads_metadata.ad_creatives AS c';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.ads_ad_context AS
    WITH google_context_ranked_rows AS (
      %s
    ),
    google_context_ranked_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_ad_ad_id' AS ad_id,
        NULLIF(row ->> 'ad_group_ad_ad_name', '') AS ad_name,
        row ->> 'ad_group_ad_status' AS ad_status,
        row ->> 'ad_group_ad_ad_type' AS ad_type,
        COALESCE(
          (
          SELECT jsonb_agg(asset_text)
          FROM (
            SELECT
              CASE
                WHEN jsonb_typeof(entry) = 'object' THEN entry ->> 'text'
                WHEN left(entry #>> '{}', 2) = '{"' THEN (entry #>> '{}')::jsonb ->> 'text'
                ELSE entry #>> '{}'
              END AS asset_text
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(row -> 'ad_group_ad_ad_responsive_search_ad_headlines') = 'array' THEN row -> 'ad_group_ad_ad_responsive_search_ad_headlines'
                ELSE '[]'::jsonb
              END
            ) AS entry
          ) AS assets
          WHERE asset_text IS NOT NULL
        ),
          (
          SELECT jsonb_agg(asset_text)
          FROM (
            SELECT
              CASE
                WHEN jsonb_typeof(entry) = 'object' THEN entry ->> 'text'
                WHEN left(entry #>> '{}', 2) = '{"' THEN (entry #>> '{}')::jsonb ->> 'text'
                ELSE entry #>> '{}'
              END AS asset_text
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(row -> 'ad_group_ad_ad_responsive_display_ad_headlines') = 'array' THEN row -> 'ad_group_ad_ad_responsive_display_ad_headlines'
                ELSE '[]'::jsonb
              END
            ) AS entry
          ) AS assets
          WHERE asset_text IS NOT NULL
        )
        ) AS headlines,
        COALESCE(
          (
          SELECT jsonb_agg(asset_text)
          FROM (
            SELECT
              CASE
                WHEN jsonb_typeof(entry) = 'object' THEN entry ->> 'text'
                WHEN left(entry #>> '{}', 2) = '{"' THEN (entry #>> '{}')::jsonb ->> 'text'
                ELSE entry #>> '{}'
              END AS asset_text
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(row -> 'ad_group_ad_ad_responsive_search_ad_descriptions') = 'array' THEN row -> 'ad_group_ad_ad_responsive_search_ad_descriptions'
                ELSE '[]'::jsonb
              END
            ) AS entry
          ) AS assets
          WHERE asset_text IS NOT NULL
        ),
          (
          SELECT jsonb_agg(asset_text)
          FROM (
            SELECT
              CASE
                WHEN jsonb_typeof(entry) = 'object' THEN entry ->> 'text'
                WHEN left(entry #>> '{}', 2) = '{"' THEN (entry #>> '{}')::jsonb ->> 'text'
                ELSE entry #>> '{}'
              END AS asset_text
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(row -> 'ad_group_ad_ad_responsive_display_ad_descriptions') = 'array' THEN row -> 'ad_group_ad_ad_responsive_display_ad_descriptions'
                ELSE '[]'::jsonb
              END
            ) AS entry
          ) AS assets
          WHERE asset_text IS NOT NULL
        )
        ) AS descriptions,
        NULLIF(concat_ws(
          ' | ',
          NULLIF(row ->> 'ad_group_ad_ad_expanded_text_ad_headline_part1', ''),
          NULLIF(row ->> 'ad_group_ad_ad_expanded_text_ad_headline_part2', '')
        ), '') AS expanded_headline,
        NULLIF(row ->> 'ad_group_ad_ad_responsive_display_ad_long_headline', '') AS long_headline,
        NULLIF(row ->> 'ad_group_ad_ad_expanded_text_ad_description', '') AS expanded_description,
        CASE
          WHEN jsonb_typeof(row -> 'ad_group_ad_ad_final_urls') = 'array'
            THEN row -> 'ad_group_ad_ad_final_urls' ->> 0
          ELSE NULL
        END AS destination_url,
        NULLIF(row ->> 'ad_group_ad_ad_image_ad_image_url', '') AS thumbnail_url,
        'airbyte_google_ads.ads'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_context_ranked_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_context_ranked_deduped AS (
      SELECT *
      FROM (
        SELECT
          google_context_ranked_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, group_id, ad_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_context_ranked_normalized
      ) AS ranked_google_context_ranked
      WHERE row_rank = 1
    ),
    google_context_deduped AS (
      SELECT
        google_context_ranked_deduped.*,
        COALESCE(headlines ->> 0, long_headline, expanded_headline) AS headline,
        COALESCE(descriptions ->> 0, expanded_description) AS body
      FROM google_context_ranked_deduped
    ),
    meta_context_rows AS (
      %s
    ),
    meta_context_ads AS (
      SELECT DISTINCT ON (ad_id) *
      FROM (
        SELECT
          record ->> 'account_id' AS account_id,
          record ->> 'campaign_id' AS campaign_id,
          record ->> 'adset_id' AS group_id,
          record ->> 'id' AS ad_id,
          record ->> 'name' AS ad_name,
          record ->> 'status' AS ad_status,
          COALESCE(
            record #>> '{creative,id}',
            record #>> '{creative,creative_id}',
            record ->> 'creative_id',
            record ->> 'ad_creative_id'
          ) AS creative_id,
          record ->> '_airbyte_generation_id' AS source_generation_id,
          NULLIF(record ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          record ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          SELECT row -> 'record' AS record
          FROM meta_context_rows
          WHERE row ->> 'relation' = 'ads'
        ) AS ad_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(record ->> '_airbyte_generation_id', '')::bigint
        )
      ) AS committed_ads
      ORDER BY ad_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    meta_context_creatives AS (
      SELECT DISTINCT ON (creative_id) *
      FROM (
        SELECT
          record ->> 'id' AS creative_id,
          record ->> 'object_type' AS ad_type,
          COALESCE(
            record ->> 'title',
            record #>> '{object_story_spec,link_data,name}',
            record #>> '{object_story_spec,video_data,title}',
            record #>> '{asset_feed_spec,titles,0,text}'
          ) AS headline,
          COALESCE(
            record ->> 'body',
            record #>> '{object_story_spec,link_data,message}',
            record #>> '{object_story_spec,video_data,message}',
            record #>> '{asset_feed_spec,bodies,0,text}'
          ) AS body,
          COALESCE(
            record ->> 'link_url',
            record #>> '{object_story_spec,link_data,link}',
            record #>> '{object_story_spec,video_data,call_to_action,value,link}',
            record #>> '{asset_feed_spec,link_urls,0,website_url}',
            record ->> 'object_url'
          ) AS destination_url,
          COALESCE(record ->> 'thumbnail_url', record ->> 'image_url') AS thumbnail_url,
          (
          SELECT jsonb_agg(asset ->> 'text')
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(record #> '{asset_feed_spec,titles}') = 'array'
                THEN record #> '{asset_feed_spec,titles}'
              ELSE '[]'::jsonb
            END
          ) AS asset
          WHERE asset ->> 'text' IS NOT NULL
        ) AS headlines,
          (
          SELECT jsonb_agg(asset ->> 'text')
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(record #> '{asset_feed_spec,bodies}') = 'array'
                THEN record #> '{asset_feed_spec,bodies}'
              ELSE '[]'::jsonb
            END
          ) AS asset
          WHERE asset ->> 'text' IS NOT NULL
        ) AS descriptions,
          NULLIF(record ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          record ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          SELECT row -> 'record' AS record
          FROM meta_context_rows
          WHERE row ->> 'relation' = 'ad_creatives'
        ) AS creative_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(record ->> '_airbyte_generation_id', '')::bigint
        )
      ) AS committed_creatives
      ORDER BY creative_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    meta_context_deduped AS (
      SELECT
        'meta_ads'::text AS platform,
        meta_context_ads.account_id,
        meta_context_ads.campaign_id,
        meta_context_ads.group_id,
        meta_context_ads.ad_id,
        meta_context_ads.ad_name,
        meta_context_ads.ad_status,
        meta_context_creatives.ad_type,
        meta_context_creatives.headline,
        meta_context_creatives.body,
        meta_context_creatives.destination_url,
        meta_context_creatives.thumbnail_url,
        meta_context_creatives.headlines,
        meta_context_creatives.descriptions,
        'airbyte_meta_ads_metadata.ads'::text AS source_table,
        meta_context_ads.source_generation_id,
        meta_context_ads.extracted_at,
        meta_context_ads.raw_record_id
      FROM meta_context_ads
      LEFT JOIN meta_context_creatives
        ON meta_context_creatives.creative_id = meta_context_ads.creative_id
    )
    SELECT
      platform,
      account_id,
      campaign_id,
      group_id,
      ad_id,
      ad_name,
      ad_status,
      ad_type,
      headline,
      body,
      destination_url,
      thumbnail_url,
      headlines,
      descriptions,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM google_context_deduped
    UNION ALL
    SELECT
      platform,
      account_id,
      campaign_id,
      group_id,
      ad_id,
      ad_name,
      ad_status,
      ad_type,
      headline,
      body,
      destination_url,
      thumbnail_url,
      headlines,
      descriptions,
      source_table,
      source_generation_id,
      extracted_at,
      raw_record_id
    FROM meta_context_deduped
  $view$, google_context_ranked_rows_sql, meta_context_rows_sql);
END $$;

DO $$
DECLARE
  google_keyword_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.keyword_daily_performance') IS NOT NULL THEN
    google_keyword_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.keyword_daily_performance AS g';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.google_ads_keyword_daily AS
    WITH google_keyword_rows AS (
      %s
    ),
    google_keyword_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        'airbyte_google_ads.keyword_daily_performance'::text AS source_table,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_criterion_criterion_id' AS keyword_id,
        row ->> 'ad_group_criterion_keyword_text' AS keyword_text,
        row ->> 'ad_group_criterion_keyword_match_type' AS match_type,
        row ->> 'ad_group_criterion_status' AS keyword_status,
        row ->> 'ad_group_criterion_approval_status' AS approval_status,
        row ->> 'ad_group_criterion_system_serving_status' AS system_serving_status,
        NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_keyword_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_keyword_deduped AS (
      SELECT *
      FROM (
        SELECT
          google_keyword_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, group_id, keyword_id
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_keyword_normalized
      ) AS ranked_google_keyword
      WHERE row_rank = 1
    )
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      keyword_id,
      keyword_text,
      match_type,
      keyword_status,
      approval_status,
      system_serving_status,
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
    FROM google_keyword_deduped
  $view$, google_keyword_rows_sql);
END $$;

DO $$
DECLARE
  google_search_term_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_google_ads.search_term_daily_performance') IS NOT NULL THEN
    google_search_term_rows_sql := 'SELECT to_jsonb(g) AS row FROM airbyte_google_ads.search_term_daily_performance AS g';
  END IF;

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ads_sync_reporting.google_ads_search_term_daily AS
    WITH google_search_term_rows AS (
      %s
    ),
    google_search_term_normalized AS (
      SELECT
        'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        'airbyte_google_ads.search_term_daily_performance'::text AS source_table,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'search_term_view_search_term' AS search_term,
        row ->> 'search_term_view_status' AS search_term_status,
        row ->> 'segments_keyword_info_text' AS keyword_text,
        row ->> 'segments_keyword_info_match_type' AS keyword_match_type,
        NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_search_term_rows
      WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_ads'
            AND committed_generation.destination_schema = 'airbyte_google_ads'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
    ),
    google_search_term_deduped AS (
      SELECT *
      FROM (
        SELECT
          google_search_term_normalized.*,
          row_number() OVER (
            PARTITION BY account_id, date_day, group_id, search_term, keyword_text, keyword_match_type
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM google_search_term_normalized
      ) AS ranked_google_search_term
      WHERE row_rank = 1
    )
    SELECT
      platform,
      account_id,
      account_name,
      date_day,
      campaign_id,
      campaign_name,
      group_id,
      group_name,
      search_term,
      search_term_status,
      keyword_text,
      keyword_match_type,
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
    FROM google_search_term_deduped
  $view$, google_search_term_rows_sql);
END $$;

DO $$
DECLARE
  image_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  video_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('airbyte_meta_ads_metadata.images') IS NOT NULL THEN
    image_rows_sql := 'SELECT to_jsonb(i) AS row FROM airbyte_meta_ads_metadata.images AS i';
  END IF;

  IF to_regclass('airbyte_meta_ads_metadata.videos') IS NOT NULL THEN
    video_rows_sql := 'SELECT to_jsonb(v) AS row FROM airbyte_meta_ads_metadata.videos AS v';
  END IF;

  IF to_regclass('airbyte_meta_ads_metadata.ads') IS NOT NULL
    AND to_regclass('airbyte_meta_ads_metadata.ad_creatives') IS NOT NULL THEN
    EXECUTE format($view$
      CREATE OR REPLACE VIEW ads_sync_reporting.meta_ad_creative_context AS
      WITH ad_rows AS (
        SELECT to_jsonb(a) AS row
        FROM airbyte_meta_ads_metadata.ads AS a
      ),
      ad_normalized AS (
        SELECT
          row ->> 'account_id' AS account_id,
          row ->> 'campaign_id' AS campaign_id,
          row ->> 'adset_id' AS group_id,
          row ->> 'id' AS ad_id,
          row ->> 'name' AS ad_name,
          row ->> 'status' AS ad_status,
          row ->> 'effective_status' AS effective_ad_status,
          row ->> 'configured_status' AS configured_ad_status,
          COALESCE(
            row #>> '{creative,id}',
            row #>> '{creative,creative_id}',
            row ->> 'creative_id',
            row ->> 'ad_creative_id'
          ) AS creative_id,
          row ->> 'preview_shareable_link' AS ad_preview_url,
          row ->> '_airbyte_generation_id' AS ad_source_generation_id,
          NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS ad_extracted_at,
          row ->> '_airbyte_raw_id' AS ad_raw_record_id
        FROM ad_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
      ),
      latest_ads AS (
        SELECT *
        FROM (
          SELECT
            ad_normalized.*,
            row_number() OVER (
              PARTITION BY ad_id
              ORDER BY ad_extracted_at DESC NULLS LAST, ad_raw_record_id DESC NULLS LAST
            ) AS row_rank
          FROM ad_normalized
        ) AS ranked_ads
        WHERE row_rank = 1
      ),
      creative_rows AS (
        SELECT to_jsonb(c) AS row
        FROM airbyte_meta_ads_metadata.ad_creatives AS c
      ),
      creative_normalized AS (
        SELECT
          row ->> 'account_id' AS account_id,
          row ->> 'id' AS creative_id,
          row ->> 'name' AS creative_name,
          row ->> 'status' AS creative_status,
          row ->> 'actor_id' AS actor_id,
          row ->> 'object_story_id' AS object_story_id,
          row ->> 'effective_object_story_id' AS effective_object_story_id,
          row ->> 'object_url' AS object_url,
          row ->> 'instagram_permalink_url' AS instagram_permalink_url,
          row ->> 'body' AS creative_body,
          row ->> 'title' AS creative_title,
          row ->> 'link_url' AS creative_link_url,
          row ->> 'thumbnail_url' AS thumbnail_url,
          row ->> 'image_url' AS image_url,
          COALESCE(
            row ->> 'image_hash',
            row #>> '{object_story_spec,link_data,image_hash}',
            row #>> '{asset_feed_spec,images,0,hash}'
          ) AS image_hash,
          COALESCE(
            row ->> 'video_id',
            row #>> '{object_story_spec,video_data,video_id}',
            row #>> '{asset_feed_spec,videos,0,video_id}'
          ) AS creative_video_id,
          row ->> 'call_to_action_type' AS creative_call_to_action_type,
          row -> 'object_story_spec' AS object_story_spec,
          row -> 'asset_feed_spec' AS asset_feed_spec,
          row ->> '_airbyte_generation_id' AS creative_source_generation_id,
          NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS creative_extracted_at,
          row ->> '_airbyte_raw_id' AS creative_raw_record_id
        FROM creative_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
      ),
      latest_creatives AS (
        SELECT *
        FROM (
          SELECT
            creative_normalized.*,
            row_number() OVER (
              PARTITION BY creative_id
              ORDER BY creative_extracted_at DESC NULLS LAST, creative_raw_record_id DESC NULLS LAST
            ) AS row_rank
          FROM creative_normalized
        ) AS ranked_creatives
        WHERE row_rank = 1
      ),
      image_rows AS (
        %s
      ),
      image_normalized AS (
        SELECT
          row ->> 'hash' AS image_hash,
          COALESCE(row ->> 'url', row ->> 'url_128', row ->> 'permalink_url') AS image_url,
          NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS image_extracted_at,
          row ->> '_airbyte_raw_id' AS image_raw_record_id
        FROM image_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
      ),
      latest_images AS (
        SELECT *
        FROM (
          SELECT
            image_normalized.*,
            row_number() OVER (
              PARTITION BY image_hash
              ORDER BY image_extracted_at DESC NULLS LAST, image_raw_record_id DESC NULLS LAST
            ) AS row_rank
          FROM image_normalized
        ) AS ranked_images
        WHERE row_rank = 1
      ),
      video_rows AS (
        %s
      ),
      video_normalized AS (
        SELECT
          row ->> 'id' AS video_id,
          row ->> 'permalink_url' AS video_permalink_url,
          COALESCE(
            row ->> 'picture',
            row #>> '{thumbnails,0,uri}',
            row #>> '{format,0,picture}'
          ) AS video_thumbnail_url,
          NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS video_extracted_at,
          row ->> '_airbyte_raw_id' AS video_raw_record_id
        FROM video_rows
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'meta_ads'
            AND committed_generation.destination_schema = 'airbyte_meta_ads_metadata'
            AND committed_generation.generation_id =
              NULLIF(row ->> '_airbyte_generation_id', '')::bigint
        )
      ),
      latest_videos AS (
        SELECT *
        FROM (
          SELECT
            video_normalized.*,
            row_number() OVER (
              PARTITION BY video_id
              ORDER BY video_extracted_at DESC NULLS LAST, video_raw_record_id DESC NULLS LAST
            ) AS row_rank
          FROM video_normalized
        ) AS ranked_videos
        WHERE row_rank = 1
      )
      SELECT
        'meta_ads'::text AS platform,
        latest_ads.account_id,
        latest_ads.campaign_id,
        latest_ads.group_id,
        latest_ads.ad_id,
        latest_ads.ad_name,
        latest_ads.ad_status,
        latest_ads.effective_ad_status,
        latest_ads.configured_ad_status,
        latest_ads.creative_id,
        latest_creatives.creative_name,
        latest_creatives.creative_status,
        COALESCE(
          latest_creatives.actor_id,
          NULLIF(
            split_part(
              COALESCE(
                latest_creatives.effective_object_story_id,
                latest_creatives.object_story_id
              ),
              '_',
              1
            ),
            ''
          )
        ) AS page_id,
        latest_creatives.object_story_id,
        latest_creatives.effective_object_story_id,
        COALESCE(
          latest_creatives.effective_object_story_id,
          latest_creatives.object_story_id
        ) AS post_id,
        COALESCE(
          latest_creatives.instagram_permalink_url,
          latest_creatives.object_url
        ) AS post_permalink_url,
        latest_ads.ad_preview_url,
        latest_creatives.creative_body,
        latest_creatives.creative_title,
        latest_creatives.creative_link_url,
        COALESCE(
          latest_creatives.thumbnail_url,
          latest_creatives.image_url,
          latest_images.image_url,
          latest_videos.video_thumbnail_url
        ) AS creative_thumbnail_url,
        latest_creatives.creative_call_to_action_type,
        latest_creatives.creative_video_id,
        latest_creatives.image_hash,
        COALESCE(latest_creatives.image_url, latest_images.image_url) AS image_url,
        latest_videos.video_id,
        latest_videos.video_permalink_url,
        latest_videos.video_thumbnail_url,
        latest_creatives.object_story_spec,
        latest_creatives.asset_feed_spec,
        latest_ads.ad_source_generation_id,
        latest_creatives.creative_source_generation_id,
        latest_ads.ad_extracted_at,
        latest_creatives.creative_extracted_at,
        GREATEST(
          latest_ads.ad_extracted_at,
          latest_creatives.creative_extracted_at
        ) AS extracted_at,
        latest_ads.ad_raw_record_id,
        latest_creatives.creative_raw_record_id,
        ARRAY[
          'airbyte_meta_ads_metadata.ads',
          'airbyte_meta_ads_metadata.ad_creatives'
        ]::text[] AS source_tables
      FROM latest_ads
      LEFT JOIN latest_creatives
        ON latest_creatives.creative_id = latest_ads.creative_id
        AND (
          latest_creatives.account_id = latest_ads.account_id
          OR latest_creatives.account_id IS NULL
          OR latest_ads.account_id IS NULL
        )
      LEFT JOIN latest_images
        ON latest_images.image_hash = latest_creatives.image_hash
      LEFT JOIN latest_videos
        ON latest_videos.video_id = latest_creatives.creative_video_id
    $view$, image_rows_sql, video_rows_sql);
  ELSE
    EXECUTE $view$
      CREATE OR REPLACE VIEW ads_sync_reporting.meta_ad_creative_context AS
      SELECT
        NULL::text AS platform,
        NULL::text AS account_id,
        NULL::text AS campaign_id,
        NULL::text AS group_id,
        NULL::text AS ad_id,
        NULL::text AS ad_name,
        NULL::text AS ad_status,
        NULL::text AS effective_ad_status,
        NULL::text AS configured_ad_status,
        NULL::text AS creative_id,
        NULL::text AS creative_name,
        NULL::text AS creative_status,
        NULL::text AS page_id,
        NULL::text AS object_story_id,
        NULL::text AS effective_object_story_id,
        NULL::text AS post_id,
        NULL::text AS post_permalink_url,
        NULL::text AS ad_preview_url,
        NULL::text AS creative_body,
        NULL::text AS creative_title,
        NULL::text AS creative_link_url,
        NULL::text AS creative_thumbnail_url,
        NULL::text AS creative_call_to_action_type,
        NULL::text AS creative_video_id,
        NULL::text AS image_hash,
        NULL::text AS image_url,
        NULL::text AS video_id,
        NULL::text AS video_permalink_url,
        NULL::text AS video_thumbnail_url,
        NULL::jsonb AS object_story_spec,
        NULL::jsonb AS asset_feed_spec,
        NULL::text AS ad_source_generation_id,
        NULL::text AS creative_source_generation_id,
        NULL::timestamptz AS ad_extracted_at,
        NULL::timestamptz AS creative_extracted_at,
        NULL::timestamptz AS extracted_at,
        NULL::text AS ad_raw_record_id,
        NULL::text AS creative_raw_record_id,
        NULL::text[] AS source_tables
      WHERE false
    $view$;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('airbyte_google_search_console.search_analytics_query_page') IS NOT NULL THEN
    EXECUTE $view$
      CREATE OR REPLACE VIEW ads_sync_reporting.gsc_query_page_daily AS
      SELECT
        property,
        search_type,
        date_day,
        query,
        page,
        impressions,
        clicks,
        ctr,
        position,
        source_table,
        source_generation_id,
        extracted_at,
        raw_record_id
      FROM (
        SELECT
          g.site_url AS property,
          g.search_type,
          g.date::date AS date_day,
          g.query,
          g.page,
          NULLIF(g.impressions::text, '')::numeric AS impressions,
          NULLIF(g.clicks::text, '')::numeric AS clicks,
          NULLIF(g.ctr::text, '')::numeric AS ctr,
          NULLIF(g.position::text, '')::numeric AS position,
          'airbyte_google_search_console.search_analytics_query_page'::text AS source_table,
          g._airbyte_generation_id::text AS source_generation_id,
          g._airbyte_extracted_at::timestamptz AS extracted_at,
          g._airbyte_raw_id::text AS raw_record_id,
          row_number() OVER (
            PARTITION BY g.site_url, g.search_type, g.date, g.query, g.page
            ORDER BY
              g._airbyte_extracted_at DESC NULLS LAST,
              g._airbyte_raw_id DESC NULLS LAST
          ) AS row_rank
        FROM airbyte_google_search_console.search_analytics_query_page AS g
        WHERE EXISTS (
          SELECT 1
          FROM ads_sync.sync_generation_ledger AS committed_generation
          JOIN ads_sync.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ads_sync.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = 'google_search_console'
            AND committed_generation.destination_schema = 'airbyte_google_search_console'
            AND committed_generation.generation_id =
              NULLIF(to_jsonb(g) ->> '_airbyte_generation_id', '')::bigint
        )
      ) AS ranked
      WHERE row_rank = 1
    $view$;
  ELSE
    EXECUTE $view$
      CREATE OR REPLACE VIEW ads_sync_reporting.gsc_query_page_daily AS
      SELECT
        NULL::text AS property,
        NULL::text AS search_type,
        NULL::date AS date_day,
        NULL::text AS query,
        NULL::text AS page,
        NULL::numeric AS impressions,
        NULL::numeric AS clicks,
        NULL::numeric AS ctr,
        NULL::numeric AS position,
        NULL::text AS source_table,
        NULL::text AS source_generation_id,
        NULL::timestamptz AS extracted_at,
        NULL::text AS raw_record_id
      WHERE false
    $view$;
  END IF;
END $$;
