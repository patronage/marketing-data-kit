/**
 * Meta Ads' share of the Reporting Contract: its performance and metadata
 * profiles, the creative view it owns, and its branches of
 * `ads_campaign_daily`, `ads_group_daily`, `ads_ad_daily` and
 * `ads_ad_context`.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type {
  ReportingSqlProvider,
  ReportingUnionBranch,
} from "../../sql/reporting-provider.js";

/**
 * Meta's branch of `ads_group_daily`: one row per ad set and day, the newest
 * committed extract of each.
 */
const adGroupDaily = {
  dedupedCte: "meta_group_deduped",
  profile: "meta_ads_performance",
  renderCtes: ({
    controlSchema,
    reportingSchema,
    schema,
  }) => `meta_group_rows AS (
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
        ${reportingSchema}.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ${reportingSchema}.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        ${reportingSchema}.airbyte_action_total(row -> 'video_continuous_2_sec_watched_actions') AS video_2_sec_views,
        ${reportingSchema}.airbyte_action_total(row -> 'video_thruplay_watched_actions') AS thruplays,
        ${reportingSchema}.airbyte_action_total(row -> 'video_play_actions') AS video_plays,
        ${reportingSchema}.airbyte_action_total(row -> 'video_avg_time_watched_actions') AS video_avg_time_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p25_watched_actions') AS video_p25_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p50_watched_actions') AS video_p50_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p75_watched_actions') AS video_p75_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p95_watched_actions') AS video_p95_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p100_watched_actions') AS video_p100_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'cost_per_thruplay') AS cost_per_thruplay,
        NULLIF(row ->> 'inline_post_engagement', '')::numeric AS inline_post_engagement,
        row ->> 'account_currency' AS currency_code,
        '${schema}.customadset_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_group_rows
      WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", schema)}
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
    )`,
  renderGuard: (
    schema
  ) => `  IF to_regclass('${schema}.customadset_daily_performance') IS NOT NULL THEN
    meta_group_rows_sql := 'SELECT to_jsonb(m) AS row FROM ${schema}.customadset_daily_performance AS m';
  END IF;`,
  rowsVariable: "meta_group_rows_sql",
  sources: { optional: [], required: ["customadset_daily_performance"] },
} as const satisfies ReportingUnionBranch;

/**
 * Meta's branch of `ads_ad_daily`: one row per ad and day, the newest
 * committed extract of each.
 */
const adDaily = {
  dedupedCte: "meta_ad_deduped",
  profile: "meta_ads_performance",
  renderCtes: ({ controlSchema, reportingSchema, schema }) => `meta_ad_rows AS (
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
        ${reportingSchema}.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ${reportingSchema}.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        ${reportingSchema}.airbyte_action_total(row -> 'video_continuous_2_sec_watched_actions') AS video_2_sec_views,
        ${reportingSchema}.airbyte_action_total(row -> 'video_thruplay_watched_actions') AS thruplays,
        ${reportingSchema}.airbyte_action_total(row -> 'video_play_actions') AS video_plays,
        ${reportingSchema}.airbyte_action_total(row -> 'video_avg_time_watched_actions') AS video_avg_time_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p25_watched_actions') AS video_p25_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p50_watched_actions') AS video_p50_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p75_watched_actions') AS video_p75_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p95_watched_actions') AS video_p95_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'video_p100_watched_actions') AS video_p100_watched,
        ${reportingSchema}.airbyte_action_total(row -> 'cost_per_thruplay') AS cost_per_thruplay,
        NULLIF(row ->> 'inline_post_engagement', '')::numeric AS inline_post_engagement,
        row ->> 'quality_ranking' AS quality_ranking,
        row ->> 'engagement_rate_ranking' AS engagement_rate_ranking,
        row ->> 'conversion_rate_ranking' AS conversion_rate_ranking,
        row ->> 'account_currency' AS currency_code,
        '${schema}.customad_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_ad_rows
      WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", schema)}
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
    )`,
  renderGuard: (
    schema
  ) => `  IF to_regclass('${schema}.customad_daily_performance') IS NOT NULL THEN
    meta_ad_rows_sql := 'SELECT to_jsonb(m) AS row FROM ${schema}.customad_daily_performance AS m';
  END IF;`,
  rowsVariable: "meta_ad_rows_sql",
  sources: { optional: [], required: ["customad_daily_performance"] },
} as const satisfies ReportingUnionBranch;

/** A tagged row source select for one metadata relation, quoted for PL/pgSQL. */
const taggedContextRows = (schema: string, relation: string, alias: string) =>
  `SELECT jsonb_build_object(''relation'', ''${relation}'', ''record'', to_jsonb(${alias})) AS row FROM ${schema}.${relation} AS ${alias}`;

/** The records of one metadata relation, as `record`. */
const contextRecords = (relation: string) =>
  `SELECT row -> 'record' AS record
          FROM meta_context_rows
          WHERE row ->> 'relation' = '${relation}'`;

/** The `text` of each entry of one `asset_feed_spec` array, or null. */
const assetTexts = (path: string) => `(
          SELECT jsonb_agg(asset ->> 'text')
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(record #> '{asset_feed_spec,${path}}') = 'array'
                THEN record #> '{asset_feed_spec,${path}}'
              ELSE '[]'::jsonb
            END
          ) AS asset
          WHERE asset ->> 'text' IS NOT NULL
        )`;

/**
 * Meta's branch of `ads_ad_context`: the light record of each ad, its newest
 * committed `ads` row joined to its creative's newest committed row. It reads
 * the text and links Meta returns and never an image or video file.
 */
const adContext = {
  dedupedCte: "meta_context_deduped",
  profile: "meta_ads_metadata",
  renderCtes: ({ controlSchema, schema }) => `meta_context_rows AS (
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
          ${contextRecords("ads")}
        ) AS ad_rows
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", schema, "record")}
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
          ${assetTexts("titles")} AS headlines,
          ${assetTexts("bodies")} AS descriptions,
          NULLIF(record ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          record ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${contextRecords("ad_creatives")}
        ) AS creative_rows
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", schema, "record")}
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
        '${schema}.ads'::text AS source_table,
        meta_context_ads.source_generation_id,
        meta_context_ads.extracted_at,
        meta_context_ads.raw_record_id
      FROM meta_context_ads
      LEFT JOIN meta_context_creatives
        ON meta_context_creatives.creative_id = meta_context_ads.creative_id
    )`,
  renderGuard: (schema) => `  IF to_regclass('${schema}.ads') IS NOT NULL
    AND to_regclass('${schema}.ad_creatives') IS NOT NULL THEN
    meta_context_rows_sql := '${taggedContextRows(schema, "ads", "a")} UNION ALL ${taggedContextRows(schema, "ad_creatives", "c")}';
  END IF;`,
  rowsVariable: "meta_context_rows_sql",
  sources: { optional: [], required: ["ads", "ad_creatives"] },
} as const satisfies ReportingUnionBranch;

const metaAdCreativeContextViewSql = ({
  controlSchema,
  metaAdsMetadataSchema,
  reportingSchema,
}: {
  controlSchema: string;
  metaAdsMetadataSchema: string;
  reportingSchema: string;
}) => `DO $$
DECLARE
  image_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
  video_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
  IF to_regclass('${metaAdsMetadataSchema}.images') IS NOT NULL THEN
    image_rows_sql := 'SELECT to_jsonb(i) AS row FROM ${metaAdsMetadataSchema}.images AS i';
  END IF;

  IF to_regclass('${metaAdsMetadataSchema}.videos') IS NOT NULL THEN
    video_rows_sql := 'SELECT to_jsonb(v) AS row FROM ${metaAdsMetadataSchema}.videos AS v';
  END IF;

  IF to_regclass('${metaAdsMetadataSchema}.ads') IS NOT NULL
    AND to_regclass('${metaAdsMetadataSchema}.ad_creatives') IS NOT NULL THEN
    EXECUTE format($view$
      CREATE OR REPLACE VIEW ${reportingSchema}.meta_ad_creative_context AS
      WITH ad_rows AS (
        SELECT to_jsonb(a) AS row
        FROM ${metaAdsMetadataSchema}.ads AS a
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
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", metaAdsMetadataSchema)}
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
        FROM ${metaAdsMetadataSchema}.ad_creatives AS c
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
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", metaAdsMetadataSchema)}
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
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", metaAdsMetadataSchema)}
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
        WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", metaAdsMetadataSchema)}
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
          '${metaAdsMetadataSchema}.ads',
          '${metaAdsMetadataSchema}.ad_creatives'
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
      CREATE OR REPLACE VIEW ${reportingSchema}.meta_ad_creative_context AS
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
END $$;`;

export const metaAdsReportingSql = {
  adContext,
  adDaily,
  adGroupDaily,
  campaignDaily: {
    dedupedCte: "meta_deduped",
    profile: "meta_ads_performance",
    renderCtes: ({
      controlSchema,
      reportingSchema,
      schema: metaAdsPerformanceSchema,
    }) => `meta_rows AS (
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
        ${reportingSchema}.airbyte_action_sum(row -> 'actions', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions,
        ${reportingSchema}.airbyte_action_sum(row -> 'action_values', ARRAY[
          'lead',
          'onsite_conversion.lead_grouped',
          'offsite_conversion.fb_pixel_lead',
          'purchase',
          'offsite_conversion.fb_pixel_purchase'
        ]) AS conversions_value,
        row ->> 'account_currency' AS currency_code,
        '${metaAdsPerformanceSchema}.customcampaign_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM meta_rows
      WHERE ${committedGenerationPredicate(controlSchema, "meta_ads", metaAdsPerformanceSchema)}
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
    )`,
    renderGuard: (
      metaAdsPerformanceSchema
    ) => `  IF to_regclass('${metaAdsPerformanceSchema}.customcampaign_daily_performance') IS NOT NULL THEN
    meta_rows_sql := 'SELECT to_jsonb(m) AS row FROM ${metaAdsPerformanceSchema}.customcampaign_daily_performance AS m';
  END IF;`,
    rowsVariable: "meta_rows_sql",
    sources: { required: ["customcampaign_daily_performance"], optional: [] },
  },
  connectionProfiles: {
    meta_ads_metadata: {
      schemaToken: "meta_ads_metadata",
      singleDeploymentSchema: "airbyte_meta_ads_metadata",
    },
    meta_ads_performance: {
      schemaToken: "meta_ads_performance",
      singleDeploymentSchema: "airbyte_meta_ads",
    },
  },
  provider: "meta_ads",
  views: [
    {
      dropPosition: 1,
      key: ["ad_id"],
      name: "meta_ad_creative_context",
      profile: "meta_ads_metadata",
      render: ({ controlSchema, reportingSchema, schema }) =>
        metaAdCreativeContextViewSql({
          controlSchema,
          metaAdsMetadataSchema: schema,
          reportingSchema,
        }),
      sources: {
        required: ["ads", "ad_creatives"],
        optional: ["images", "videos"],
      },
      usesActionHelpers: false,
    },
  ],
} as const satisfies ReportingSqlProvider;
