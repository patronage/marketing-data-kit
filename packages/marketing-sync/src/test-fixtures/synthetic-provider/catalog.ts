/** The synthetic source's configured catalog and the fields its report reads. */
import { fieldRequirement } from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** The one stream the synthetic source syncs. */
export const SYNTHETIC_ADS_PRIMARY_STREAM = "campaign_stats";

export const syntheticAdsConfiguredCatalog = {
  streams: [
    {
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
          properties: {
            account_id: { type: ["string", "null"] },
            campaign_id: { type: ["string", "null"] },
            campaign_name: { type: ["string", "null"] },
            clicks: { type: ["integer", "null"] },
            date: { format: "date", type: ["string", "null"] },
            impressions: { type: ["integer", "null"] },
            spend: { type: ["number", "null"] },
          },
          type: "object",
        },
        name: SYNTHETIC_ADS_PRIMARY_STREAM,
        supported_sync_modes: ["full_refresh"],
      },
      sync_id: 0,
      sync_mode: "full_refresh",
    },
  ],
} as const satisfies ConfiguredCatalog;

/** The fields `ads_campaign_daily` reads from the stream. */
export const syntheticAdsCampaignDailyFieldRequirements = [
  {
    fields: [
      fieldRequirement("account_id", ["string"]),
      fieldRequirement("date", ["string"]),
      fieldRequirement("campaign_id", ["string"]),
      fieldRequirement("impressions", ["string", "number"]),
      fieldRequirement("clicks", ["string", "number"]),
      fieldRequirement("spend", ["string", "number"]),
    ],
    streamName: SYNTHETIC_ADS_PRIMARY_STREAM,
  },
] as const satisfies readonly ReportingStreamRequirement[];
