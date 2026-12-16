import { describe, expect, it } from "vitest";

import {
  GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS,
  GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
} from "./google-search-console.js";
import { catalogDriftIssues } from "./provider-contract.js";
import {
  campaignDailyProviders,
  manifestReportingStreamRequirements,
  manifestReportingViews,
  manifestSourceAccountId,
  normalizeCampaignDailyRecord,
  providerManifest,
  sourceConfigForReporting,
} from "./providers.js";
import type { CampaignDailyProvider } from "./providers.js";
import { reportingViewSql } from "./sql.js";

const manifest = providerManifest("google_search_console");
const requirements = manifestReportingStreamRequirements(manifest);

const exampleSourceConfig = {
  authorization: {
    auth_type: "Client",
    client_id: "example-client-id",
    client_secret: "example-client-secret",
    refresh_token: "example-refresh-token",
  },
  custom_reports_array: [
    {
      dimensions: [...GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS],
      name: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
    },
  ],
  data_state: "final",
  site_urls: ["https://example.org/"],
  start_date: "2026-01-01",
};

const exampleCatalog = {
  streams: [
    {
      stream: {
        json_schema: {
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
        },
        name: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
      },
    },
  ],
};

describe("google search console provider", () => {
  it("syncs the query+page custom report stream", () => {
    expect(manifest.streams.primaryStream).toBe("search_analytics_query_page");
    expect(GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS).toStrictEqual([
      "query",
      "page",
    ]);
    const requiredFields = requirements.flatMap((requirement) =>
      requirement.fields.map(({ field }) => field)
    );
    expect(requiredFields).toContain("query");
    expect(requiredFields).toContain("page");
    expect(requiredFields).toContain("search_type");
  });

  it("uses a daily schedule and monthly backfill windows", () => {
    expect(manifest.timing.scheduleEveryMinutes).toBe(24 * 60);
    expect(manifest.timing.backfill).toStrictEqual({
      maxWindowsPerRun: 4,
      windowStepDays: 30,
    });
  });

  it("derives identity and account id from site_urls without secrets", () => {
    expect(manifest.identity.project(exampleSourceConfig)).toStrictEqual({
      site_urls: ["https://example.org/"],
    });
    expect(manifestSourceAccountId(manifest, exampleSourceConfig)).toBe(
      "https://example.org/"
    );
    expect(manifest.identity.project(null)).toStrictEqual({});
    expect(manifestSourceAccountId(manifest, null)).toBeNull();
  });

  it("rewrites a multi-day reporting window without overlap", () => {
    const rewritten = sourceConfigForReporting(
      "google_search_console",
      exampleSourceConfig,
      exampleCatalog,
      { endDate: "2026-03-01", startDate: "2026-02-01" }
    );
    expect(rewritten).toMatchObject({
      end_date: "2026-02-28",
      start_date: "2026-02-01",
    });
  });

  it("keeps a one-day qualified window non-degenerate for the concurrent cursor", () => {
    const rewritten = sourceConfigForReporting(
      "google_search_console",
      exampleSourceConfig,
      exampleCatalog,
      {
        endDate: "2026-09-08T00:00:00.000Z",
        startDate: "2026-09-07T00:00:00.000Z",
      }
    );

    expect(rewritten).toMatchObject({
      end_date: "2026-09-07",
      start_date: "2026-09-06",
    });
  });

  it("keeps the source config when no window override is given", () => {
    const rewritten = sourceConfigForReporting(
      "google_search_console",
      exampleSourceConfig,
      exampleCatalog,
      {}
    );
    expect(rewritten).toMatchObject({ start_date: "2026-01-01" });
    expect(rewritten).not.toHaveProperty("end_date");
  });

  it("accepts the query+page catalog and flags drift", () => {
    expect(catalogDriftIssues(requirements, exampleCatalog)).toStrictEqual([]);
    expect(catalogDriftIssues(requirements, { streams: [] })).toHaveLength(1);
  });

  it("has no campaign record: it feeds no campaign_daily family", () => {
    // @ts-expect-error Search Console is not a campaign-daily provider.
    const typed: CampaignDailyProvider = "google_search_console";
    expect(campaignDailyProviders).not.toContain(typed);
    expect(
      manifest.capabilities.reports?.map(({ family }) => family)
    ).toStrictEqual(["search_query_page_daily"]);
    expect(() =>
      normalizeCampaignDailyRecord(
        "google_search_console" as CampaignDailyProvider,
        { site_url: "https://example.org/" }
      )
    ).toThrow(
      `google_search_console feeds no campaign_daily report; campaign-daily providers: ${campaignDailyProviders.join(", ")}`
    );
  });

  it("creates the query+page reporting view with an empty fallback", () => {
    expect(manifestReportingViews(manifest)).toStrictEqual([
      "ads_sync_reporting.gsc_query_page_daily",
    ]);
    expect(reportingViewSql).toContain(
      "ads_sync_reporting.gsc_query_page_daily"
    );
    expect(reportingViewSql).toContain(
      "airbyte_google_search_console.search_analytics_query_page"
    );
    expect(reportingViewSql).toContain(
      "DROP VIEW IF EXISTS ads_sync_reporting.gsc_query_page_daily;"
    );
  });
});
