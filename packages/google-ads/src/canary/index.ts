import { getKeywordForecastMetrics } from "../research/index.js";
import type { GoogleAdsClient, GoogleAdsServiceClient } from "../rest/index.js";

export interface GoogleAdsReadCanaryResult {
  operation: "campaigns" | "keyword-forecast" | "keywords" | "search-terms";
  rowCount?: number;
  status: "failed" | "passed";
  error?: { message: string; name: string };
}

const READ_QUERIES: readonly [
  Exclude<GoogleAdsReadCanaryResult["operation"], "keyword-forecast">,
  string,
][] = [
  [
    "campaigns",
    "SELECT campaign.id, campaign.name, campaign.status FROM campaign LIMIT 1",
  ],
  [
    "keywords",
    "SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text FROM keyword_view LIMIT 1",
  ],
  [
    "search-terms",
    "SELECT search_term_view.search_term FROM search_term_view LIMIT 1",
  ],
];

export async function runGoogleAdsReadCanary(
  client: GoogleAdsClient,
  input: { customerId: string }
): Promise<GoogleAdsReadCanaryResult[]> {
  const results: GoogleAdsReadCanaryResult[] = [];
  for (const [operation, query] of READ_QUERIES) {
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- canary reads are serialized to respect provider quotas and attribute failures.
      const response = await client.search({
        customerId: input.customerId,
        query,
      });
      results.push({
        operation,
        rowCount: response.rows.length,
        status: "passed",
      });
    } catch (error) {
      results.push({
        error: safeError(error),
        operation,
        status: "failed",
      });
    }
  }
  if (hasServiceRequest(client)) {
    results.push(await runForecastCanary(client, input.customerId));
  }
  return results;
}

/**
 * One planless keyword forecast (#3163): the mocked tests never see Google's
 * own answer to the request shape, so the live smoke sends one. The location
 * is a geo target constant id, so no lookup runs first. A forecast creates
 * nothing and spends nothing.
 */
async function runForecastCanary(
  client: GoogleAdsServiceClient,
  customerId: string
): Promise<GoogleAdsReadCanaryResult> {
  try {
    await getKeywordForecastMetrics(client, {
      adGroups: [{ keywords: [{ matchType: "PHRASE", text: "volunteer" }] }],
      customerId,
      language: "en",
      location: "2840",
    });
    return { operation: "keyword-forecast", status: "passed" };
  } catch (error) {
    return {
      error: safeError(error),
      operation: "keyword-forecast",
      status: "failed",
    };
  }
}

function hasServiceRequest(
  client: GoogleAdsClient
): client is GoogleAdsServiceClient {
  return (
    typeof (client as Partial<GoogleAdsServiceClient>).request === "function"
  );
}

function safeError(error: unknown): { message: string; name: string } {
  return error instanceof Error
    ? { message: error.message, name: error.name }
    : { message: "Unknown provider error", name: "Error" };
}
