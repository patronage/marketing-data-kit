/**
 * The Microsoft Ads configured catalog and the custom report it syncs.
 *
 * The pinned source is Airbyte's declarative `source-bing-ads` image. Its
 * built-in `campaign_performance_report_daily` stream is segmented by eleven
 * attribute columns (device, network, language and more), so one campaign day
 * arrives as many rows. This provider owns a custom report instead, with
 * campaign attribute columns only, so one row is one campaign day.
 */
import { fieldRequirement } from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** The custom report stream this provider owns end to end. */
export const MICROSOFT_ADS_PRIMARY_STREAM = "campaign_daily_performance";

/**
 * Campaign attribute and metric columns only. Adding a segment column such as
 * `DeviceType` or `Network` would split one campaign day into several rows.
 * The report SQL documents how each column maps onto `ads_campaign_daily`.
 */
const microsoftAdsCampaignDailyReportColumns = [
  "AccountId",
  "AccountName",
  "CampaignId",
  "CampaignName",
  "CampaignStatus",
  "TimePeriod",
  "CurrencyCode",
  "Impressions",
  "Clicks",
  "Spend",
  "Conversions",
  "Revenue",
] as const;

/**
 * The `custom_reports` entry the source turns into the stream above. Without
 * `disable_custom_report_names_camel_to_snake_conversion` the source would
 * rename the stream; the name is already snake_case, and the flag keeps it
 * exact.
 */
export const microsoftAdsCampaignDailyCustomReport = {
  disable_custom_report_names_camel_to_snake_conversion: true,
  name: MICROSOFT_ADS_PRIMARY_STREAM,
  report_aggregation: "Daily",
  report_columns: [...microsoftAdsCampaignDailyReportColumns],
  reporting_object: "CampaignPerformanceReportRequest",
} as const;

/**
 * The upstream `CustomReportSchemaLoader` types every custom column as a
 * nullable string, and custom reports declare no primary key. The stream
 * therefore appends, and the report SQL keeps the newest committed row per
 * account, day and campaign. The cursor is `TimePeriod`, which the source
 * writes as `%Y-%m-%d` at Daily aggregation.
 */
export const microsoftAdsConfiguredCatalog = {
  streams: [
    {
      cursor_field: ["TimePeriod"],
      destination_sync_mode: "append",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [],
      stream: {
        json_schema: {
          additionalProperties: true,
          properties: Object.fromEntries(
            microsoftAdsCampaignDailyReportColumns.map((column) => [
              column,
              { type: ["null", "string"] },
            ])
          ),
          type: ["null", "object"],
        },
        name: MICROSOFT_ADS_PRIMARY_STREAM,
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "incremental",
    },
  ],
} as const satisfies ConfiguredCatalog;

/** Report columns that carry a number, sent as text in the report CSV. */
const NUMERIC_COLUMNS = new Set<string>([
  "AccountId",
  "CampaignId",
  "Impressions",
  "Clicks",
  "Spend",
  "Conversions",
  "Revenue",
]);

/** The fields `ads_campaign_daily` reads: every report column. */
export const microsoftAdsCampaignDailyFieldRequirements = [
  {
    fields: microsoftAdsCampaignDailyReportColumns.map((column) =>
      fieldRequirement(
        column,
        NUMERIC_COLUMNS.has(column) ? ["string", "number"] : ["string"]
      )
    ),
    streamName: MICROSOFT_ADS_PRIMARY_STREAM,
  },
] as const satisfies readonly ReportingStreamRequirement[];
