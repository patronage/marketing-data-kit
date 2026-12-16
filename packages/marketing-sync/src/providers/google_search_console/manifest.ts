/** The Google Search Console Provider Manifest (ADR 0070 decision 4). */
import { historicalComparisonEntityMetrics } from "../../comparison-metrics.js";
import type { HistoricalComparisonProviderReadSpec } from "../../comparison-metrics.js";
import type { ProviderManifest } from "../../provider-contract.js";
import {
  GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
  googleSearchConsoleConfiguredCatalog,
  googleSearchConsoleQueryPageFieldRequirements,
} from "./catalog.js";
import { googleSearchConsoleReportingSql } from "./report-sql.js";
import {
  GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT,
  googleSearchConsoleAccessTokenSourceConfig,
  googleSearchConsoleApplyWindow,
  googleSearchConsoleSourceIdentityProjection,
  googleSearchConsoleTenantSourceTemplate,
  searchConsolePropertySchema,
} from "./source-config.js";

const [queryPageView] = googleSearchConsoleReportingSql.views;

const queryPageReadSpec = {
  entity: "query_page",
  metrics: historicalComparisonEntityMetrics.query_page,
  notes:
    "Read one bounded Search Analytics request per property and search type with the date, query, and page dimensions, matching ads_sync_reporting.gsc_query_page_daily. Dates are Pacific reporting dates and are never converted. Organic rows have no spend or conversion metrics. Declare a source limitation whenever a paginated response reaches rowLimit, the provider withholds anonymized queries, or the interval is only partly covered.",
  reportingTimeZone: "America/Los_Angeles",
  rowLimit: GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT,
  stableWindowGuidance:
    "Choose windows at least 7 days old so Google's 2-3 day Search Analytics finalization lag has settled.",
} as const satisfies HistoricalComparisonProviderReadSpec;

/**
 * Search Console has no campaigns, so it has no `campaign_daily` entry and no
 * normalizer. Its one report feeds `search_query_page_daily`. The service
 * account is shared by design (ADR 0054 decision 3), so its one role is
 * global, and custody exchanges the key for a bounded token: the key never
 * reaches a container.
 */
export const googleSearchConsoleManifest = {
  capabilities: {
    accessTokenSourceConfig: googleSearchConsoleAccessTokenSourceConfig,
    reports: [
      {
        comparison: {
          read: queryPageReadSpec,
          stability: {
            minStableDays: 7,
            name: "google_search_console_data_finalization",
          },
        },
        family: "search_query_page_daily",
        fieldRequirements: googleSearchConsoleQueryPageFieldRequirements,
        profile: "default",
        sql: queryPageView,
        streams: {
          optional: [],
          required: [GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM],
        },
      },
    ],
  },
  credentials: {
    roles: [
      {
        exchange: {
          kind: "google-service-account",
          oauthScope: "https://www.googleapis.com/auth/webmasters.readonly",
        },
        placement: ["authorization", "access_token"],
        role: "service_account_key_json",
        scope: "global",
      },
    ],
  },
  displayName: "Google Search Console",
  fixtures: { admission: "fixtures/admission", replay: "fixtures/replay" },
  id: "google_search_console",
  identity: {
    accountField: "site_urls",
    accountSchema: searchConsolePropertySchema,
    project: googleSearchConsoleSourceIdentityProjection,
    requiresAccounts: true,
  },
  runner: {
    dockerfile: "Dockerfile.gsc",
    imageVariants: { "access-token": "Dockerfile.gsc.access-token" },
    kind: "airbyte-container",
    sourceImage:
      "airbyte/source-google-search-console:2.1.9@sha256:3ee78d227a25ec01a31b9f131b1b8d80afd6e3aaf0c0c2f1b09c7973190465b3",
  },
  secrets: {
    sourceConfig: "GOOGLE_SEARCH_CONSOLE_SOURCE_CONFIG_JSON",
    state: "GOOGLE_SEARCH_CONSOLE_SOURCE_STATE_JSON",
  },
  sourceConfig: {
    applyWindow: googleSearchConsoleApplyWindow,
    template: googleSearchConsoleTenantSourceTemplate,
  },
  streams: {
    configuredCatalog: googleSearchConsoleConfiguredCatalog,
    primaryStream: GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
    profiles: [
      { name: "default", streams: [GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM] },
    ],
  },
  timing: {
    backfill: { maxWindowsPerRun: 4, windowStepDays: 30 },
    finalDataLagDays: 3,
    scheduleEveryMinutes: 1440,
  },
} as const satisfies ProviderManifest;
