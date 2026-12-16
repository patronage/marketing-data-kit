/**
 * The Google Ads configured catalog, the custom queries that fill it, and the
 * streams its reports read.
 *
 * Every Google Ads stream is a package-owned custom query. One table below
 * states each query's resource and its selected fields with their catalog
 * types, so the GAQL a source runs and the catalog its destination creates
 * columns from cannot disagree.
 */
import { fieldRequirement } from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ConfiguredCatalogStream,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** The custom-query stream Google Ads syncs and admission treats as its own. */
export const GOOGLE_ADS_PRIMARY_STREAM = "campaign_daily_performance";

type CatalogProperty = Readonly<Record<string, unknown>>;

const nullableInteger = { type: ["integer", "null"] } as const;
const nullableNumber = { type: ["number", "null"] } as const;
const nullableString = { type: ["string", "null"] } as const;
/** A repeated GAQL field; a repeated message arrives as JSON text per entry. */
const nullableStringArray = {
  items: nullableString,
  type: ["null", "array"],
} as const;
const segmentDate = { format: "date", type: ["string", "null"] } as const;

/** The account each row belongs to. */
const customerFields = [
  ["customer.id", nullableInteger],
  ["customer.descriptive_name", nullableString],
  ["customer.currency_code", nullableString],
] as const;

/** The metrics every performance query reads, in the campaign query's order. */
const metricFields = [
  ["metrics.impressions", nullableInteger],
  ["metrics.clicks", nullableInteger],
  ["metrics.cost_micros", nullableInteger],
  ["metrics.conversions", nullableNumber],
  ["metrics.conversions_value", nullableNumber],
] as const;

/** One package-owned custom query: its resource and its selected fields. */
interface GoogleAdsCustomQuery {
  /** Whether the query reads a date range, which the run window rewrites. */
  readonly dated: boolean;
  /** Selected fields in SELECT order, each with its catalog property. */
  readonly fields: readonly (readonly [string, CatalogProperty])[];
  readonly resource: string;
}

/**
 * The custom queries Google Ads syncs, keyed by destination table.
 *
 * A dated query carries `segments.date` in its WHERE clause, so the pinned
 * source runs it as a full refresh with no primary key and
 * `googleAdsApplyWindow` rewrites the range for each run window. The `ads`
 * query is undated: each run reads every ad's current light record.
 */
export const googleAdsCustomQueries = {
  ad_daily_performance: {
    dated: true,
    fields: [
      ["segments.date", segmentDate],
      ...customerFields,
      ["campaign.id", nullableInteger],
      ["campaign.name", nullableString],
      ["ad_group.id", nullableInteger],
      ["ad_group.name", nullableString],
      ["ad_group_ad.ad.id", nullableInteger],
      ["ad_group_ad.ad.name", nullableString],
      ["ad_group_ad.status", nullableString],
      ...metricFields,
    ],
    resource: "ad_group_ad",
  },
  ad_group_daily_performance: {
    dated: true,
    fields: [
      ["segments.date", segmentDate],
      ...customerFields,
      ["campaign.id", nullableInteger],
      ["campaign.name", nullableString],
      ["ad_group.id", nullableInteger],
      ["ad_group.name", nullableString],
      ["ad_group.status", nullableString],
      ["ad_group.type", nullableString],
      ...metricFields,
    ],
    resource: "ad_group",
  },
  ads: {
    dated: false,
    fields: [
      ["customer.id", nullableInteger],
      ["campaign.id", nullableInteger],
      ["ad_group.id", nullableInteger],
      ["ad_group_ad.ad.id", nullableInteger],
      ["ad_group_ad.ad.name", nullableString],
      ["ad_group_ad.ad.type", nullableString],
      ["ad_group_ad.status", nullableString],
      ["ad_group_ad.ad.final_urls", nullableStringArray],
      ["ad_group_ad.ad.responsive_search_ad.headlines", nullableStringArray],
      ["ad_group_ad.ad.responsive_search_ad.descriptions", nullableStringArray],
      ["ad_group_ad.ad.responsive_display_ad.headlines", nullableStringArray],
      ["ad_group_ad.ad.responsive_display_ad.long_headline", nullableString],
      [
        "ad_group_ad.ad.responsive_display_ad.descriptions",
        nullableStringArray,
      ],
      ["ad_group_ad.ad.expanded_text_ad.headline_part1", nullableString],
      ["ad_group_ad.ad.expanded_text_ad.headline_part2", nullableString],
      ["ad_group_ad.ad.expanded_text_ad.description", nullableString],
      ["ad_group_ad.ad.image_ad.image_url", nullableString],
    ],
    resource: "ad_group_ad",
  },
  campaign_daily_performance: {
    dated: true,
    fields: [
      ["segments.date", segmentDate],
      ...customerFields,
      ["campaign.id", nullableInteger],
      ["campaign.name", nullableString],
      [
        "campaign.status",
        {
          enum: ["ENABLED", "PAUSED", "REMOVED", "UNKNOWN", "UNSPECIFIED"],
          type: "string",
        },
      ],
      [
        "campaign.advertising_channel_type",
        {
          enum: [
            "DEMAND_GEN",
            "DISPLAY",
            "HOTEL",
            "LOCAL",
            "LOCAL_SERVICES",
            "MULTI_CHANNEL",
            "PERFORMANCE_MAX",
            "SEARCH",
            "SHOPPING",
            "SMART",
            "TRAVEL",
            "UNKNOWN",
            "UNSPECIFIED",
            "VIDEO",
          ],
          type: "string",
        },
      ],
      ...metricFields,
    ],
    resource: "campaign",
  },
  keyword_daily_performance: {
    dated: true,
    fields: [
      ["segments.date", segmentDate],
      ...customerFields,
      ["campaign.id", nullableInteger],
      ["campaign.name", nullableString],
      ["ad_group.id", nullableInteger],
      ["ad_group.name", nullableString],
      ["ad_group_criterion.criterion_id", nullableInteger],
      ["ad_group_criterion.keyword.text", nullableString],
      ["ad_group_criterion.keyword.match_type", nullableString],
      ["ad_group_criterion.status", nullableString],
      ["ad_group_criterion.approval_status", nullableString],
      ["ad_group_criterion.system_serving_status", nullableString],
      ...metricFields,
    ],
    resource: "keyword_view",
  },
  search_term_daily_performance: {
    dated: true,
    fields: [
      ["segments.date", segmentDate],
      ...customerFields,
      ["campaign.id", nullableInteger],
      ["campaign.name", nullableString],
      ["ad_group.id", nullableInteger],
      ["ad_group.name", nullableString],
      ["search_term_view.search_term", nullableString],
      ["search_term_view.status", nullableString],
      ["segments.keyword.info.text", nullableString],
      ["segments.keyword.info.match_type", nullableString],
      ...metricFields,
    ],
    resource: "search_term_view",
  },
} as const satisfies Readonly<Record<string, GoogleAdsCustomQuery>>;

export type GoogleAdsCustomQueryTable = keyof typeof googleAdsCustomQueries;

/** The unwindowed date range a dated query states; the run window replaces it. */
const DEFAULT_DATE_RANGE = "segments.date DURING LAST_7_DAYS";

/** The GAQL text of one package-owned custom query. */
export const googleAdsCustomQueryGaql = (
  table: GoogleAdsCustomQueryTable
): string => {
  const { dated, fields, resource } = googleAdsCustomQueries[table];
  return [
    "SELECT",
    fields
      .map(([field], index) =>
        index === fields.length - 1 ? `  ${field}` : `  ${field},`
      )
      .join("\n"),
    `FROM ${resource}`,
    ...(dated ? [`WHERE ${DEFAULT_DATE_RANGE}`] : []),
  ].join("\n");
};

/** Code-point order, the order a catalog states its properties in. */
const byKey = (
  [left]: readonly [string, unknown],
  [right]: readonly [string, unknown]
) => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};

/**
 * One custom query's configured stream. The source treats every query here as
 * full refresh with no primary key, so `append_dedup` has no source-backed
 * key. A re-read lands as extra rows; each view reads only committed
 * generations and keeps the newest row per key.
 */
const customQueryStream = (
  table: GoogleAdsCustomQueryTable
): ConfiguredCatalogStream => ({
  cursor_field: [],
  destination_sync_mode: "append",
  generation_id: 0,
  minimum_generation_id: 0,
  primary_key: [],
  stream: {
    is_file_based: false,
    is_resumable: false,
    json_schema: {
      $schema: "http://json-schema.org/draft-07/schema#",
      additionalProperties: true,
      properties: Object.fromEntries(
        googleAdsCustomQueries[table].fields.toSorted(byKey)
      ),
      type: "object",
    },
    name: table,
    supported_sync_modes: ["full_refresh"],
  },
  sync_id: 0,
  sync_mode: "full_refresh",
});

/** The streams in catalog order: the campaign stream first, as it always was. */
export const GOOGLE_ADS_STREAMS = [
  GOOGLE_ADS_PRIMARY_STREAM,
  "ad_group_daily_performance",
  "ad_daily_performance",
  "keyword_daily_performance",
  "search_term_daily_performance",
  "ads",
] as const satisfies readonly GoogleAdsCustomQueryTable[];

/** Fully configured catalog for every Google Ads custom query. */
export const googleAdsConfiguredCatalog = {
  streams: GOOGLE_ADS_STREAMS.map(customQueryStream),
} satisfies ConfiguredCatalog;

/** The account, date and metric fields every performance view reads. */
const performanceFields = [
  fieldRequirement("customer_id", ["string", "number"]),
  fieldRequirement("segments_date", ["string"]),
  fieldRequirement("campaign_id", ["string", "number"]),
  fieldRequirement("campaign_name", ["string"]),
  fieldRequirement("metrics_impressions", ["string", "number"]),
  fieldRequirement("metrics_clicks", ["string", "number"]),
  fieldRequirement("metrics_cost_micros", ["string", "number"]),
  fieldRequirement("metrics_conversions", ["string", "number"]),
  fieldRequirement("metrics_conversions_value", ["string", "number"]),
] as const;

/** The fields `ads_campaign_daily` reads from the stream. */
export const googleAdsCampaignDailyFieldRequirements = [
  {
    fields: [
      fieldRequirement("customer_id", ["string", "number"]),
      fieldRequirement("segments_date", ["string"]),
      fieldRequirement("campaign_id", ["string", "number"]),
      fieldRequirement("campaign_name", ["string"]),
      fieldRequirement("campaign_status", ["string"]),
      fieldRequirement("metrics_impressions", ["string", "number"]),
      fieldRequirement("metrics_clicks", ["string", "number"]),
      fieldRequirement("metrics_cost_micros", ["string", "number"]),
      fieldRequirement("metrics_conversions", ["string", "number"]),
      fieldRequirement("metrics_conversions_value", ["string", "number"]),
    ],
    streamName: GOOGLE_ADS_PRIMARY_STREAM,
  },
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `ads_group_daily` reads. */
export const googleAdsAdGroupDailyFieldRequirements = [
  {
    fields: [
      ...performanceFields,
      fieldRequirement("ad_group_id", ["string", "number"]),
      fieldRequirement("ad_group_name", ["string"]),
      fieldRequirement("ad_group_status", ["string"]),
    ],
    streamName: "ad_group_daily_performance",
  },
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `ads_ad_daily` reads. */
export const googleAdsAdDailyFieldRequirements = [
  {
    fields: [
      ...performanceFields,
      fieldRequirement("ad_group_id", ["string", "number"]),
      fieldRequirement("ad_group_name", ["string"]),
      fieldRequirement("ad_group_ad_ad_id", ["string", "number"]),
      fieldRequirement("ad_group_ad_status", ["string"]),
    ],
    streamName: "ad_daily_performance",
  },
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `ads_ad_context` reads. */
export const googleAdsAdContextFieldRequirements = [
  {
    fields: [
      fieldRequirement("customer_id", ["string", "number"]),
      fieldRequirement("ad_group_id", ["string", "number"]),
      fieldRequirement("ad_group_ad_ad_id", ["string", "number"]),
      fieldRequirement("ad_group_ad_ad_final_urls", ["array"]),
      fieldRequirement("ad_group_ad_ad_responsive_search_ad_headlines", [
        "array",
      ]),
      fieldRequirement("ad_group_ad_ad_responsive_search_ad_descriptions", [
        "array",
      ]),
    ],
    streamName: "ads",
  },
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `google_ads_keyword_daily` reads. */
export const googleAdsKeywordDailyFieldRequirements = [
  {
    fields: [
      ...performanceFields,
      fieldRequirement("ad_group_id", ["string", "number"]),
      fieldRequirement("ad_group_criterion_criterion_id", ["string", "number"]),
      fieldRequirement("ad_group_criterion_keyword_text", ["string"]),
      fieldRequirement("ad_group_criterion_keyword_match_type", ["string"]),
    ],
    streamName: "keyword_daily_performance",
  },
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `google_ads_search_term_daily` reads. */
export const googleAdsSearchTermDailyFieldRequirements = [
  {
    fields: [
      ...performanceFields,
      fieldRequirement("ad_group_id", ["string", "number"]),
      fieldRequirement("search_term_view_search_term", ["string"]),
    ],
    streamName: "search_term_daily_performance",
  },
] as const satisfies readonly ReportingStreamRequirement[];
