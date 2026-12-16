/**
 * Google Ads' share of the Reporting Contract: its one connection profile,
 * its branches of `ads_campaign_daily`, `ads_group_daily`, `ads_ad_daily` and
 * `ads_ad_context`, and the keyword and search-term views it owns.
 *
 * Every stream is a full-refresh custom query appended into the destination,
 * so a re-read window lands as extra rows. Each branch and view reads only
 * committed generations and keeps the newest row per key.
 *
 * Like every report SQL module, this one imports only the provider contract,
 * so it states its stream names itself.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type {
  ProviderReportingView,
  ReportingRenderTarget,
  ReportingSqlProvider,
  ReportingUnionBranch,
} from "../../sql/reporting-provider.js";

const PROVIDER = "google_ads";
const PROFILE = "google_ads_default";

/** The account, date and campaign columns every daily stream carries. */
const dailyIdentity = (
  stream: string,
  schema: string
) => `'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'customer_descriptive_name' AS account_name,
        (row ->> 'segments_date')::date AS date_day,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'campaign_name' AS campaign_name,
        '${schema}.${stream}'::text AS source_table`;

/** The metrics every daily stream carries, in reporting units. */
const dailyMetrics = `NULLIF(row ->> 'metrics_impressions', '')::numeric AS impressions,
        NULLIF(row ->> 'metrics_clicks', '')::numeric AS clicks,
        NULLIF(row ->> 'metrics_cost_micros', '')::numeric / 1000000.0 AS spend,
        NULLIF(row ->> 'metrics_conversions', '')::numeric AS conversions,
        NULLIF(row ->> 'metrics_conversions_value', '')::numeric AS conversions_value,
        row ->> 'customer_currency_code' AS currency_code`;

/** The Airbyte lineage of one raw row. */
const lineage = `row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id`;

/**
 * A raw-rows, normalized and deduplicated CTE chain over one stream.
 *
 * `columns` are the normalized select list after the platform's identity;
 * the chain keeps the newest committed row per `partition`.
 */
const dedupedChain = ({
  columns,
  partition,
  prefix,
  target: { controlSchema, schema },
}: {
  columns: string;
  partition: string;
  prefix: string;
  target: ReportingRenderTarget;
}) => `${prefix}_rows AS (
      %s
    ),
    ${prefix}_normalized AS (
      SELECT
        ${columns},
        ${lineage}
      FROM ${prefix}_rows
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema)}
    ),
    ${prefix}_deduped AS (
      SELECT *
      FROM (
        SELECT
          ${prefix}_normalized.*,
          row_number() OVER (
            PARTITION BY ${partition}
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM ${prefix}_normalized
      ) AS ranked_${prefix}
      WHERE row_rank = 1
    )`;

/** Points a branch's row source at its Direct Load table once it exists. */
const streamGuard =
  (stream: string, rowsVariable: string) => (schema: string) =>
    `  IF to_regclass('${schema}.${stream}') IS NOT NULL THEN
    ${rowsVariable} := 'SELECT to_jsonb(g) AS row FROM ${schema}.${stream} AS g';
  END IF;`;

/**
 * The `text` of each entry of one repeated ad text asset field, as a jsonb
 * array, or null when the ad has none. The pinned source serializes each
 * asset message as JSON text; an entry that is already an object is read
 * as one.
 */
const assetTexts = (column: string) => `(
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
                WHEN jsonb_typeof(row -> '${column}') = 'array' THEN row -> '${column}'
                ELSE '[]'::jsonb
              END
            ) AS entry
          ) AS assets
          WHERE asset_text IS NOT NULL
        )`;

/** Every delivery metric Google Ads has no field for, left null in the views. */
const metaOnlyMetrics = [
  "reach",
  "frequency",
  "ctr",
  "cpc",
  "cpm",
  "unique_clicks",
  "unique_ctr",
  "inline_link_clicks",
  "inline_link_click_ctr",
  "cost_per_inline_link_click",
  "actions",
  "action_values",
  "cost_per_action_type",
  "unique_actions",
  "cost_per_unique_action_type",
  "outbound_clicks",
  "outbound_clicks_ctr",
  "cost_per_outbound_click",
  "website_purchase_roas",
  "video_2_sec_views",
  "hook_rate",
  "thruplays",
  "video_plays",
  "video_avg_time_watched",
  "video_p25_watched",
  "video_p50_watched",
  "video_p75_watched",
  "video_p95_watched",
  "video_p100_watched",
  "cost_per_thruplay",
  "inline_post_engagement",
] as const;

const AD_GROUP_STREAM = "ad_group_daily_performance";

/** Google's branch of `ads_group_daily`: one row per ad group and day. */
const adGroupDaily = {
  absentColumns: ["optimization_goal", ...metaOnlyMetrics],
  dedupedCte: "google_group_deduped",
  profile: PROFILE,
  renderCtes: (target) =>
    dedupedChain({
      columns: `${dailyIdentity(AD_GROUP_STREAM, target.schema)},
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_status' AS group_status,
        ${dailyMetrics}`,
      partition: "account_id, date_day, group_id",
      prefix: "google_group",
      target,
    }),
  renderGuard: streamGuard(AD_GROUP_STREAM, "google_group_rows_sql"),
  rowsVariable: "google_group_rows_sql",
  sources: { optional: [], required: [AD_GROUP_STREAM] },
} as const satisfies ReportingUnionBranch;

const AD_STREAM = "ad_daily_performance";

/**
 * Google's branch of `ads_ad_daily`: one row per ad, ad group and day. An ad
 * is keyed within its ad group, as Google keys an `ad_group_ad`.
 */
const adDaily = {
  absentColumns: [
    ...metaOnlyMetrics,
    "quality_ranking",
    "engagement_rate_ranking",
    "conversion_rate_ranking",
  ],
  dedupedCte: "google_ad_deduped",
  profile: PROFILE,
  renderCtes: (target) =>
    dedupedChain({
      columns: `${dailyIdentity(AD_STREAM, target.schema)},
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_ad_ad_id' AS ad_id,
        NULLIF(row ->> 'ad_group_ad_ad_name', '') AS ad_name,
        row ->> 'ad_group_ad_status' AS ad_status,
        ${dailyMetrics}`,
      partition: "account_id, date_day, group_id, ad_id",
      prefix: "google_ad",
      target,
    }),
  renderGuard: streamGuard(AD_STREAM, "google_ad_rows_sql"),
  rowsVariable: "google_ad_rows_sql",
  sources: { optional: [], required: [AD_STREAM] },
} as const satisfies ReportingUnionBranch;

const ADS_STREAM = "ads";

/**
 * Google's branch of `ads_ad_context`: each ad's light record from its newest
 * committed `ads` row. Responsive ads carry several headlines and
 * descriptions; `headline` and `body` are the first of each, and the arrays
 * carry them all. Only image ads carry an image link.
 */
const adContext = {
  dedupedCte: "google_context_deduped",
  profile: PROFILE,
  renderCtes: (target) => {
    const ranked = dedupedChain({
      columns: `'google_ads'::text AS platform,
        row ->> 'customer_id' AS account_id,
        row ->> 'campaign_id' AS campaign_id,
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_ad_ad_id' AS ad_id,
        NULLIF(row ->> 'ad_group_ad_ad_name', '') AS ad_name,
        row ->> 'ad_group_ad_status' AS ad_status,
        row ->> 'ad_group_ad_ad_type' AS ad_type,
        COALESCE(
          ${assetTexts("ad_group_ad_ad_responsive_search_ad_headlines")},
          ${assetTexts("ad_group_ad_ad_responsive_display_ad_headlines")}
        ) AS headlines,
        COALESCE(
          ${assetTexts("ad_group_ad_ad_responsive_search_ad_descriptions")},
          ${assetTexts("ad_group_ad_ad_responsive_display_ad_descriptions")}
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
        '${target.schema}.${ADS_STREAM}'::text AS source_table`,
      partition: "account_id, group_id, ad_id",
      prefix: "google_context_ranked",
      target,
    });
    // The union reads `headline` and `body`, chosen from the asset fields.
    return `${ranked},
    google_context_deduped AS (
      SELECT
        google_context_ranked_deduped.*,
        COALESCE(headlines ->> 0, long_headline, expanded_headline) AS headline,
        COALESCE(descriptions ->> 0, expanded_description) AS body
      FROM google_context_ranked_deduped
    )`;
  },
  renderGuard: streamGuard(ADS_STREAM, "google_context_ranked_rows_sql"),
  rowsVariable: "google_context_ranked_rows_sql",
  sources: { optional: [], required: [ADS_STREAM] },
} as const satisfies ReportingUnionBranch;

/**
 * A view Google Ads owns outright, over one stream: the typed empty source
 * until the stream's table exists, then the stream's newest committed rows.
 */
const ownedDailyView = <
  const Name extends string,
  const Stream extends string,
>({
  columns,
  dropPosition,
  key,
  name,
  prefix,
  projection,
  stream,
}: {
  columns: (schema: string) => string;
  dropPosition: number;
  /** The view's grain: the chain keeps the newest committed row per key. */
  key: readonly [string, ...string[]];
  name: Name;
  prefix: string;
  projection: readonly string[];
  stream: Stream;
}) =>
  ({
    dropPosition,
    key,
    name,
    profile: PROFILE,
    render: (target) => `DO $$
DECLARE
  ${prefix}_rows_sql text := 'SELECT NULL::jsonb AS row WHERE false';
BEGIN
${streamGuard(stream, `${prefix}_rows_sql`)(target.schema)}

  EXECUTE format($view$
    CREATE OR REPLACE VIEW ${target.reportingSchema}.${name} AS
    WITH ${dedupedChain({
      columns: columns(target.schema),
      partition: key.join(", "),
      prefix,
      target,
    })}
    SELECT
${projection.map((column) => `      ${column}`).join(",\n")}
    FROM ${prefix}_deduped
  $view$, ${prefix}_rows_sql);
END $$;`,
    sources: { optional: [], required: [stream] },
    usesActionHelpers: false,
  }) as const satisfies ProviderReportingView;

const KEYWORD_STREAM = "keyword_daily_performance";
const SEARCH_TERM_STREAM = "search_term_daily_performance";

/** The metric and lineage columns closing each owned view's projection. */
const dailyMetricProjection = [
  "impressions",
  "clicks",
  "spend",
  "conversions",
  "conversions_value",
  "currency_code",
  "source_table",
  "source_generation_id",
  "extracted_at",
  "raw_record_id",
] as const;

/**
 * `google_ads_keyword_daily`: one row per keyword, ad group and day, with the
 * keyword's status, policy approval and serving status as of the read.
 */
const keywordDailyView = ownedDailyView({
  columns: (schema) => `${dailyIdentity(KEYWORD_STREAM, schema)},
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'ad_group_criterion_criterion_id' AS keyword_id,
        row ->> 'ad_group_criterion_keyword_text' AS keyword_text,
        row ->> 'ad_group_criterion_keyword_match_type' AS match_type,
        row ->> 'ad_group_criterion_status' AS keyword_status,
        row ->> 'ad_group_criterion_approval_status' AS approval_status,
        row ->> 'ad_group_criterion_system_serving_status' AS system_serving_status,
        ${dailyMetrics}`,
  dropPosition: 8,
  key: ["account_id", "date_day", "group_id", "keyword_id"],
  name: "google_ads_keyword_daily",
  prefix: "google_keyword",
  projection: [
    "platform",
    "account_id",
    "account_name",
    "date_day",
    "campaign_id",
    "campaign_name",
    "group_id",
    "group_name",
    "keyword_id",
    "keyword_text",
    "match_type",
    "keyword_status",
    "approval_status",
    "system_serving_status",
    ...dailyMetricProjection,
  ],
  stream: KEYWORD_STREAM,
});

/**
 * `google_ads_search_term_daily`: one row per search term, the keyword that
 * matched it, ad group and day.
 */
const searchTermDailyView = ownedDailyView({
  columns: (schema) => `${dailyIdentity(SEARCH_TERM_STREAM, schema)},
        row ->> 'ad_group_id' AS group_id,
        row ->> 'ad_group_name' AS group_name,
        row ->> 'search_term_view_search_term' AS search_term,
        row ->> 'search_term_view_status' AS search_term_status,
        row ->> 'segments_keyword_info_text' AS keyword_text,
        row ->> 'segments_keyword_info_match_type' AS keyword_match_type,
        ${dailyMetrics}`,
  dropPosition: 9,
  key: [
    "account_id",
    "date_day",
    "group_id",
    "search_term",
    "keyword_text",
    "keyword_match_type",
  ],
  name: "google_ads_search_term_daily",
  prefix: "google_search_term",
  projection: [
    "platform",
    "account_id",
    "account_name",
    "date_day",
    "campaign_id",
    "campaign_name",
    "group_id",
    "group_name",
    "search_term",
    "search_term_status",
    "keyword_text",
    "keyword_match_type",
    ...dailyMetricProjection,
  ],
  stream: SEARCH_TERM_STREAM,
});

export const googleAdsReportingSql = {
  adContext,
  adDaily,
  adGroupDaily,
  campaignDaily: {
    dedupedCte: "google_deduped",
    profile: PROFILE,
    renderCtes: ({
      controlSchema,
      schema: googleAdsSchema,
    }) => `google_rows AS (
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
        '${googleAdsSchema}.campaign_daily_performance'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM google_rows
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, googleAdsSchema)}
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
    )`,
    renderGuard: (
      googleAdsSchema
    ) => `  IF to_regclass('${googleAdsSchema}.campaign_daily_performance') IS NOT NULL THEN
    google_rows_sql := 'SELECT to_jsonb(g) AS row FROM ${googleAdsSchema}.campaign_daily_performance AS g';
  END IF;`,
    rowsVariable: "google_rows_sql",
    sources: { required: ["campaign_daily_performance"], optional: [] },
  },
  connectionProfiles: {
    google_ads_default: {
      schemaToken: "google_ads",
      singleDeploymentSchema: "airbyte_google_ads",
    },
  },
  provider: PROVIDER,
  views: [keywordDailyView, searchTermDailyView],
} as const satisfies ReportingSqlProvider;
