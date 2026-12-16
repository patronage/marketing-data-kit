/**
 * Google Search Console's share of the Reporting Contract: its one connection
 * profile and the query-page view it owns. It has no campaigns, so it
 * contributes no branch of `ads_campaign_daily`.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type { ReportingSqlProvider } from "../../sql/reporting-provider.js";

const gscQueryPageDailyViewSql = ({
  controlSchema,
  googleSearchConsoleSchema,
  reportingSchema,
}: {
  controlSchema: string;
  googleSearchConsoleSchema: string;
  reportingSchema: string;
}) => `DO $$
BEGIN
  IF to_regclass('${googleSearchConsoleSchema}.search_analytics_query_page') IS NOT NULL THEN
    EXECUTE $view$
      CREATE OR REPLACE VIEW ${reportingSchema}.gsc_query_page_daily AS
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
          '${googleSearchConsoleSchema}.search_analytics_query_page'::text AS source_table,
          g._airbyte_generation_id::text AS source_generation_id,
          g._airbyte_extracted_at::timestamptz AS extracted_at,
          g._airbyte_raw_id::text AS raw_record_id,
          row_number() OVER (
            PARTITION BY g.site_url, g.search_type, g.date, g.query, g.page
            ORDER BY
              g._airbyte_extracted_at DESC NULLS LAST,
              g._airbyte_raw_id DESC NULLS LAST
          ) AS row_rank
        FROM ${googleSearchConsoleSchema}.search_analytics_query_page AS g
        WHERE ${committedGenerationPredicate(
          controlSchema,
          "google_search_console",
          googleSearchConsoleSchema,
          "to_jsonb(g)"
        )}
      ) AS ranked
      WHERE row_rank = 1
    $view$;
  ELSE
    EXECUTE $view$
      CREATE OR REPLACE VIEW ${reportingSchema}.gsc_query_page_daily AS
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
END $$;`;

export const googleSearchConsoleReportingSql = {
  connectionProfiles: {
    google_search_console_default: {
      schemaToken: "google_search_console",
      singleDeploymentSchema: "airbyte_google_search_console",
    },
  },
  provider: "google_search_console",
  views: [
    {
      dropPosition: 4,
      key: ["property", "search_type", "query", "page", "date_day"],
      name: "gsc_query_page_daily",
      profile: "google_search_console_default",
      render: ({ controlSchema, reportingSchema, schema }) =>
        gscQueryPageDailyViewSql({
          controlSchema,
          googleSearchConsoleSchema: schema,
          reportingSchema,
        }),
      sources: { required: ["search_analytics_query_page"], optional: [] },
      usesActionHelpers: false,
    },
  ],
} as const satisfies ReportingSqlProvider;
