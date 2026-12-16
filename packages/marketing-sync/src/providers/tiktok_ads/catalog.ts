/**
 * The TikTok Ads configured catalog and the streams its report reads.
 *
 * The pinned source is Airbyte's declarative `source-tiktok-marketing` image.
 * Its `campaigns_reports_daily` stream requests the integrated report at
 * `AUCTION_CAMPAIGN` level with the dimensions `campaign_id` and
 * `stat_time_day`. A row carries those two keys at the top level and every
 * metric as text under `metrics`, including `campaign_name`. It carries no
 * advertiser id, currency or campaign status: those come from the
 * `campaigns` and `advertisers` streams this catalog also syncs, and the
 * report SQL joins them.
 *
 * The image chooses the requested metrics from the stream's own parameters,
 * not from this catalog, so the schema below states the fields the report
 * reads and leaves the rest to `additionalProperties`.
 */
import {
  fieldRequirement,
  topLevelFieldRequirement,
} from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** The daily campaign report stream TikTok Ads syncs as its own. */
export const TIKTOK_ADS_PRIMARY_STREAM = "campaigns_reports_daily";

/**
 * The report metric Ads Sync counts as conversions: TikTok's `conversion`,
 * the count of the campaign's optimization event. TikTok reports no single
 * conversion value across event types, so `conversions_value` stays null.
 */
export const TIKTOK_ADS_CONVERSION_METRIC = "conversion";

const nullableNumber = { type: ["null", "number"] } as const;
const nullableString = { type: ["null", "string"] } as const;
const nullableInteger = { type: ["null", "integer"] } as const;
const nullableObject = { type: ["null", "object"] } as const;

/** Report metrics, all sent as text; TikTok writes `-` for none. */
const reportMetricProperties = {
  campaign_name: nullableString,
  clicks: nullableString,
  conversion: nullableString,
  impressions: nullableString,
  spend: nullableString,
} as const;

/**
 * Daily campaign report rows, incremental on `stat_time_day`, plus the
 * campaign and advertiser metadata the report SQL joins. The metadata
 * streams are full refreshes appended into the destination; the report reads
 * the newest committed row per id.
 */
export const tiktokAdsConfiguredCatalog = {
  streams: [
    {
      cursor_field: ["stat_time_day"],
      destination_sync_mode: "append_dedup",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [["campaign_id"], ["stat_time_day"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            campaign_id: nullableInteger,
            dimensions: nullableObject,
            metrics: {
              additionalProperties: true,
              properties: reportMetricProperties,
              type: ["null", "object"],
            },
            stat_time_day: nullableString,
          },
          type: "object",
        },
        name: TIKTOK_ADS_PRIMARY_STREAM,
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "incremental",
    },
    {
      cursor_field: [],
      destination_sync_mode: "append",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [["campaign_id"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            advertiser_id: nullableInteger,
            budget: nullableNumber,
            budget_mode: nullableString,
            campaign_id: nullableInteger,
            campaign_name: nullableString,
            campaign_type: nullableString,
            create_time: nullableString,
            modify_time: nullableString,
            objective_type: nullableString,
            operation_status: nullableString,
            secondary_status: nullableString,
          },
          type: "object",
        },
        name: "campaigns",
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "full_refresh",
    },
    {
      cursor_field: [],
      destination_sync_mode: "append",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [["advertiser_id"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            advertiser_id: nullableInteger,
            currency: nullableString,
            name: nullableString,
            status: nullableString,
            timezone: nullableString,
          },
          type: "object",
        },
        name: "advertisers",
        supported_sync_modes: ["full_refresh"],
      },
      sync_id: 0,
      sync_mode: "full_refresh",
    },
  ],
} as const satisfies ConfiguredCatalog;

/** The report fields `ads_campaign_daily` reads. */
const reportFields = {
  fields: [
    topLevelFieldRequirement("campaign_id", ["integer", "string"]),
    topLevelFieldRequirement("stat_time_day", ["string"]),
    fieldRequirement("metrics_campaign_name", ["string"]),
    fieldRequirement("metrics_impressions", ["string", "number"]),
    fieldRequirement("metrics_clicks", ["string", "number"]),
    fieldRequirement("metrics_spend", ["string", "number"]),
    fieldRequirement(`metrics_${TIKTOK_ADS_CONVERSION_METRIC}`, [
      "string",
      "number",
    ]),
  ],
  streamName: TIKTOK_ADS_PRIMARY_STREAM,
} as const satisfies ReportingStreamRequirement;

/** The campaign fields the report joins for advertiser and status. */
const campaignFields = {
  fields: [
    topLevelFieldRequirement("campaign_id", ["integer", "string"]),
    topLevelFieldRequirement("advertiser_id", ["integer", "string"]),
    topLevelFieldRequirement("campaign_name", ["string"]),
    topLevelFieldRequirement("operation_status", ["string"]),
  ],
  streamName: "campaigns",
} as const satisfies ReportingStreamRequirement;

/** The advertiser fields the report joins for name and currency. */
const advertiserFields = {
  fields: [
    topLevelFieldRequirement("advertiser_id", ["integer", "string"]),
    topLevelFieldRequirement("name", ["string"]),
    topLevelFieldRequirement("currency", ["string"]),
  ],
  streamName: "advertisers",
} as const satisfies ReportingStreamRequirement;

/** The fields `ads_campaign_daily` reads from each of the three streams. */
export const tiktokAdsCampaignDailyFieldRequirements = [
  reportFields,
  campaignFields,
  advertiserFields,
] as const satisfies readonly ReportingStreamRequirement[];
