/**
 * The LinkedIn Ads configured catalog and the streams its report reads.
 *
 * The pinned source is Airbyte's declarative `source-linkedin-ads` image. Its
 * campaign analytics stream is keyed by the campaign id alone: it carries no
 * account id, account currency, campaign name or campaign status. Those come
 * from the `campaigns` and `accounts` metadata streams this catalog also
 * syncs, and the report SQL joins them.
 */
import {
  fieldRequirement,
  topLevelFieldRequirement,
} from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** The daily campaign analytics stream LinkedIn Ads syncs as its own. */
export const LINKEDIN_ADS_PRIMARY_STREAM = "ad_campaign_analytics";

/** The daily creative analytics stream `ads_ad_daily` reads. */
export const LINKEDIN_ADS_CREATIVE_ANALYTICS_STREAM = "ad_creative_analytics";

/**
 * Metrics requested from `adAnalytics`. The declarative source selects query
 * fields from this catalog's JSON schema (`JsonSchemaPropertySelector`), so
 * every metric listed here is a requested field and every one left out is
 * never fetched. The source chunks fields 18 at a time, so this list costs
 * two requests per campaign group and window rather than six.
 */
const analyticsMetricProperties = [
  "clicks",
  "comments",
  "conversionValueInLocalCurrency",
  "costInLocalCurrency",
  "costInUsd",
  "externalWebsiteConversions",
  "externalWebsitePostClickConversions",
  "externalWebsitePostViewConversions",
  "follows",
  "impressions",
  "landingPageClicks",
  "likes",
  "oneClickLeadFormOpens",
  "oneClickLeads",
  "shares",
  "totalEngagements",
  "videoCompletions",
  "videoViews",
] as const;

/**
 * The LinkedIn metrics Ads Sync counts as conversions: website conversions
 * (Insight Tag and Conversions API) plus Lead Gen Form submissions.
 */
export const linkedinAdsConversionMetrics = [
  "externalWebsiteConversions",
  "oneClickLeads",
] as const;

const nullableNumber = { type: ["null", "number"] } as const;
const nullableString = { type: ["null", "string"] } as const;
const nullableInteger = { type: ["null", "integer"] } as const;
const nullableBoolean = { type: ["null", "boolean"] } as const;
const nullableObject = { type: ["null", "object"] } as const;
const nullableArray = { type: ["null", "array"] } as const;

/** The analytics properties both pivots share: metrics, dates and pivot. */
const sharedAnalyticsProperties = {
  ...Object.fromEntries(
    analyticsMetricProperties.map((name) => [name, nullableNumber])
  ),
  end_date: nullableString,
  pivot: nullableString,
  pivotValues: nullableArray,
  start_date: nullableString,
  string_of_pivot_values: nullableString,
};

const analyticsProperties = {
  ...sharedAnalyticsProperties,
  sponsoredCampaign: nullableString,
} as Readonly<Record<string, { readonly type: readonly string[] }>>;

/**
 * The creative pivot requests the same metrics, so it costs the same two
 * requests per batch of 50 creatives and window.
 */
const creativeAnalyticsProperties = {
  ...sharedAnalyticsProperties,
  sponsoredCreative: nullableString,
} as Readonly<Record<string, { readonly type: readonly string[] }>>;

/**
 * Daily campaign and creative analytics, incremental on `end_date`, plus the
 * campaign, account and creative metadata the report SQL joins. No stream
 * reads an image or video file.
 *
 * The campaign and account streams are full refreshes appended into the
 * destination, so their Direct Load tables hold one copy of each list per
 * sync run. Readers use the reporting views, which keep the newest committed
 * row per id: `ads_campaign_daily` and `ads_ad_daily` join it, and
 * `linkedin_campaigns` and `linkedin_accounts` publish it. Creatives are
 * incremental on `lastModifiedAt` and deduplicated on `id`, so the table
 * holds one row per creative.
 *
 * The campaign and account streams stay `append` rather than `overwrite` on
 * purpose. An overwrite swaps the table when the stream finishes, before Ads
 * Sync commits the run, so a run that then fails would leave only
 * uncommitted rows and every reporting view would lose its campaign names and
 * currencies until the next good run.
 */
export const linkedinAdsConfiguredCatalog = {
  streams: [
    {
      cursor_field: ["end_date"],
      destination_sync_mode: "append_dedup",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [
        ["string_of_pivot_values"],
        ["end_date"],
        ["sponsoredCampaign"],
      ],
      stream: {
        json_schema: {
          properties: analyticsProperties,
          type: "object",
        },
        name: LINKEDIN_ADS_PRIMARY_STREAM,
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
      primary_key: [["id"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            account: nullableString,
            campaignGroup: nullableString,
            costType: nullableString,
            created: nullableString,
            dailyBudget: nullableObject,
            format: nullableString,
            id: nullableInteger,
            lastModified: nullableString,
            name: nullableString,
            objectiveType: nullableString,
            runSchedule: nullableObject,
            servingStatuses: nullableArray,
            status: nullableString,
            test: nullableBoolean,
            totalBudget: nullableObject,
            type: nullableString,
            unitCost: nullableObject,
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
      primary_key: [["id"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            created: nullableString,
            currency: nullableString,
            id: nullableInteger,
            lastModified: nullableString,
            name: nullableString,
            reference: nullableString,
            servingStatuses: nullableArray,
            status: nullableString,
            test: nullableBoolean,
            type: nullableString,
          },
          type: "object",
        },
        name: "accounts",
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "full_refresh",
    },
    {
      cursor_field: ["end_date"],
      destination_sync_mode: "append_dedup",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [["string_of_pivot_values"], ["end_date"]],
      stream: {
        json_schema: {
          properties: creativeAnalyticsProperties,
          type: "object",
        },
        name: LINKEDIN_ADS_CREATIVE_ANALYTICS_STREAM,
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "incremental",
    },
    {
      cursor_field: ["lastModifiedAt"],
      destination_sync_mode: "append_dedup",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [["id"]],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: {
            account: nullableString,
            campaign: nullableString,
            content: nullableObject,
            createdAt: nullableInteger,
            id: nullableString,
            intendedStatus: nullableString,
            isServing: nullableBoolean,
            isTest: nullableBoolean,
            lastModifiedAt: nullableInteger,
            leadgenCallToAction: nullableObject,
            name: nullableString,
            review: nullableObject,
            servingHoldReasons: nullableArray,
          },
          type: "object",
        },
        name: "creatives",
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "incremental",
    },
  ],
} as const satisfies ConfiguredCatalog;

/** The analytics fields `ads_campaign_daily` reads. */
const analyticsFields = {
  fields: [
    fieldRequirement("start_date", ["string"]),
    fieldRequirement("end_date", ["string"]),
    fieldRequirement("sponsoredCampaign", ["string"]),
    fieldRequirement("impressions", ["number"]),
    fieldRequirement("clicks", ["number"]),
    fieldRequirement("costInLocalCurrency", ["number"]),
    ...linkedinAdsConversionMetrics.map((metric) =>
      fieldRequirement(metric, ["number"])
    ),
    fieldRequirement("conversionValueInLocalCurrency", ["number"]),
  ],
  streamName: LINKEDIN_ADS_PRIMARY_STREAM,
} as const satisfies ReportingStreamRequirement;

/**
 * The campaign fields the report joins for account, name and status, and
 * the fields `linkedin_campaigns` cannot do without.
 */
export const linkedinAdsCampaignFieldRequirements = {
  fields: [
    topLevelFieldRequirement("id", ["integer", "string"]),
    fieldRequirement("account", ["string"]),
    fieldRequirement("name", ["string"]),
    fieldRequirement("status", ["string"]),
  ],
  streamName: "campaigns",
} as const satisfies ReportingStreamRequirement;

/**
 * The account fields the report joins for name and currency, and the fields
 * `linkedin_accounts` cannot do without.
 */
export const linkedinAdsAccountFieldRequirements = {
  fields: [
    topLevelFieldRequirement("id", ["integer", "string"]),
    fieldRequirement("name", ["string"]),
    fieldRequirement("currency", ["string"]),
  ],
  streamName: "accounts",
} as const satisfies ReportingStreamRequirement;

/** The fields `ads_campaign_daily` reads from each of the three streams. */
export const linkedinAdsCampaignDailyFieldRequirements = [
  analyticsFields,
  linkedinAdsCampaignFieldRequirements,
  linkedinAdsAccountFieldRequirements,
] as const satisfies readonly ReportingStreamRequirement[];

/** The creative analytics fields `ads_ad_daily` reads. */
const creativeAnalyticsFields = {
  fields: [
    fieldRequirement("start_date", ["string"]),
    fieldRequirement("end_date", ["string"]),
    fieldRequirement("sponsoredCreative", ["string"]),
    fieldRequirement("impressions", ["number"]),
    fieldRequirement("clicks", ["number"]),
    fieldRequirement("costInLocalCurrency", ["number"]),
    ...linkedinAdsConversionMetrics.map((metric) =>
      fieldRequirement(metric, ["number"])
    ),
    fieldRequirement("conversionValueInLocalCurrency", ["number"]),
  ],
  streamName: LINKEDIN_ADS_CREATIVE_ANALYTICS_STREAM,
} as const satisfies ReportingStreamRequirement;

/** The creative fields `ads_ad_daily` and `ads_ad_context` read. */
const creativeFields = {
  fields: [
    topLevelFieldRequirement("id", ["string"]),
    fieldRequirement("account", ["string"]),
    fieldRequirement("campaign", ["string"]),
    fieldRequirement("name", ["string"]),
    fieldRequirement("intendedStatus", ["string"]),
    fieldRequirement("content", ["object"]),
  ],
  streamName: "creatives",
} as const satisfies ReportingStreamRequirement;

/** The fields `ads_ad_daily` reads from each of its four streams. */
export const linkedinAdsAdDailyFieldRequirements = [
  creativeAnalyticsFields,
  creativeFields,
  linkedinAdsCampaignFieldRequirements,
  linkedinAdsAccountFieldRequirements,
] as const satisfies readonly ReportingStreamRequirement[];

/** The fields `ads_ad_context` reads. */
export const linkedinAdsAdContextFieldRequirements = [
  creativeFields,
] as const satisfies readonly ReportingStreamRequirement[];
