import { createLinkedInAdsClient } from "./internal/linkedin-ads-client.js";
import type {
  CreateLinkedInAdsClientOptions,
  LinkedInAdsClient,
} from "./internal/linkedin-ads-client.js";

export type {
  GetAnalyticsInput,
  GetAnalyticsStatisticsInput,
  LinkedInAnalyticsPage,
} from "./internal/linkedin-ads-client.js";

export {
  LINKEDIN_ANALYTICS_PIVOTS,
  LINKEDIN_ANALYTICS_STATISTICS_PIVOTS,
  LINKEDIN_TIME_GRANULARITIES,
} from "./internal/types.js";
export type {
  LinkedInAnalyticsElement,
  LinkedInAnalyticsPivot,
  LinkedInAnalyticsStatisticsPivot,
  LinkedInTimeGranularity,
} from "./internal/types.js";
export type LinkedInReportingClient = Pick<
  LinkedInAdsClient,
  "getAnalytics" | "getAnalyticsStatistics"
>;

/**
 * Creates a read-only reporting client for LinkedIn's versioned adAnalytics finders.
 * @see https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-06
 */
export function createLinkedInReportingClient(
  options: CreateLinkedInAdsClientOptions
): LinkedInReportingClient {
  return createLinkedInAdsClient(options);
}

const TRUNCATED_WARNING =
  "LinkedIn did not return every row for this report. Narrow the date range or filters and run it again.";

/**
 * LinkedIn returns only the top 100 values per creative per day for a
 * professional demographic (MEMBER_*) pivot, drops values with too few
 * members or events, and approximates the rest.
 */
const DEMOGRAPHIC_WARNING =
  "LinkedIn returns only the top 100 professional demographic values for each creative for each day, and withholds values with too few members or events for privacy, so this report is not complete and its metrics are approximate. See https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-08#restrictions";

/**
 * LinkedIn returns an empty adAnalytics response both when there is no
 * activity and when the token lacks read access to the requested data, and
 * Loop has no positive evidence of that access, so an empty response is
 * inconclusive rather than a confirmed zero.
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-08#restrictions
 */
const EMPTY_ANALYTICS_WARNING =
  "LinkedIn returned no rows. LinkedIn returns an empty analytics response both when there was no activity and when the connection lacks read access to the requested campaigns, campaign groups, or creatives, so this is not confirmation of zero activity. Check the IDs and dates, and confirm the connected member can see these campaigns in Campaign Manager. See https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-08#restrictions";

/** The most elements LinkedIn returns from one adAnalytics request. */
const ANALYTICS_ELEMENT_CAP = 15_000;

/**
 * Why an analytics response is not every row LinkedIn holds. A next offset or
 * link, or a response at LinkedIn's element cap, means LinkedIn did not return
 * every row. A professional demographic (MEMBER_*) pivot is never complete:
 * LinkedIn keeps only its top values and withholds small ones. An empty
 * response is never complete either: it cannot tell no activity from no
 * read access.
 */
export function linkedInAnalyticsCoverage(
  page: { paging: { links?: unknown[]; nextStart?: number }; rows: unknown[] },
  pivot?: string
): { complete: boolean; truncated: boolean; warnings: string[] } {
  const truncated =
    page.paging.nextStart !== undefined ||
    (page.paging.links ?? []).some(
      (link) =>
        Boolean(link) &&
        typeof link === "object" &&
        (link as { rel?: unknown }).rel === "next"
    ) ||
    page.rows.length >= ANALYTICS_ELEMENT_CAP;
  const warnings = [
    ...(page.rows.length === 0 ? [EMPTY_ANALYTICS_WARNING] : []),
    ...(truncated ? [TRUNCATED_WARNING] : []),
    ...(pivot?.startsWith("MEMBER_") ? [DEMOGRAPHIC_WARNING] : []),
  ];
  return { complete: warnings.length === 0, truncated, warnings };
}
