/** The Search Console configured catalog and the stream its report reads. */
import { fieldRequirement } from "../../provider-contract.js";
import type {
  ConfiguredCatalog,
  ReportingStreamRequirement,
} from "../../provider-contract.js";

/** Custom report stream name; the report joins query and page dimensions. */
export const GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM =
  "search_analytics_query_page";

/**
 * Fully configured catalog for the query+page custom report. Incremental
 * sync on `date`, deduplicated on site, search type, date, query, and page.
 */
export const googleSearchConsoleConfiguredCatalog = {
  streams: [
    {
      cursor_field: ["date"],
      destination_sync_mode: "append_dedup",
      generation_id: 0,
      minimum_generation_id: 0,
      primary_key: [
        ["site_url"],
        ["search_type"],
        ["date"],
        ["query"],
        ["page"],
      ],
      stream: {
        json_schema: {
          $schema: "http://json-schema.org/draft-07/schema#",
          additionalProperties: true,
          properties: {
            clicks: { type: ["null", "integer"] },
            ctr: { type: ["null", "number"] },
            date: { format: "date", type: ["null", "string"] },
            impressions: { type: ["null", "integer"] },
            page: { type: ["null", "string"] },
            position: { type: ["null", "number"] },
            query: { type: ["null", "string"] },
            search_type: { type: ["null", "string"] },
            site_url: { type: ["null", "string"] },
          },
          type: "object",
        },
        name: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
        supported_sync_modes: ["full_refresh", "incremental"],
      },
      sync_id: 0,
      sync_mode: "incremental",
    },
  ],
} as const satisfies ConfiguredCatalog;

/** The fields `gsc_query_page_daily` reads from the stream. */
export const googleSearchConsoleQueryPageFieldRequirements = [
  {
    fields: [
      fieldRequirement("site_url", ["string"]),
      fieldRequirement("search_type", ["string"]),
      fieldRequirement("date", ["string"]),
      fieldRequirement("query", ["string"]),
      fieldRequirement("page", ["string"]),
      fieldRequirement("clicks", ["string", "number"]),
      fieldRequirement("impressions", ["string", "number"]),
      fieldRequirement("ctr", ["string", "number"]),
      fieldRequirement("position", ["string", "number"]),
    ],
    streamName: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
  },
] as const satisfies readonly ReportingStreamRequirement[];
