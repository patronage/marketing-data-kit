import { runHistoricalComparisonGate } from "@patronage/marketing-sync";
import type { HistoricalComparisonRow } from "@patronage/marketing-sync";

const providerRows: HistoricalComparisonRow[] = [
  {
    accountId: "act_tutorial",
    campaignId: "campaign_tutorial",
    campaignName: "Tutorial campaign",
    date: "2026-04-01",
    metrics: {
      clicks: 12,
      conversions: 2,
      conversionsValue: 40,
      impressions: 1000,
      spend: 25.5,
    },
  },
];

const warehouseRows = [
  {
    account_id: "act_tutorial",
    campaign_id: "campaign_tutorial",
    campaign_name: "Tutorial campaign",
    clicks: 12,
    conversions: 2,
    conversions_value: 40,
    date_day: "2026-04-01",
    impressions: 1000,
    spend: 25.5,
  },
];

export function runTutorialHistoricalComparison() {
  return runHistoricalComparisonGate({
    generatedAt: "2026-07-25T00:00:00.000Z",
    provider: "meta_ads",
    readProviderRows: ({ spec }) => {
      if (spec.entity !== "campaign") {
        throw new Error("Tutorial expects the campaign comparison contract.");
      }
      return Promise.resolve({ rows: providerRows });
    },
    readWarehouseRows: ({ parameters, sql }) => {
      if (
        !sql.includes("ads_sync_reporting.ads_campaign_daily") ||
        parameters.length !== 3
      ) {
        throw new Error("Tutorial received an unexpected warehouse query.");
      }
      return Promise.resolve({ rows: warehouseRows });
    },
    // A half-open window: 2026-04-01 is compared and 2026-04-02 is excluded.
    window: {
      endDate: "2026-04-02",
      stableAsOf: "2026-07-25",
      startDate: "2026-04-01",
    },
  });
}

/**
 * The organic half of the same gate. One Search Console comparison covers one
 * property and one search type, and every row keeps its exact query and page
 * identity plus the Pacific reporting date Google assigned it.
 */
const queryPageScope = {
  property: "sc-domain:example.org",
  searchType: "web",
};

const queryPageProviderRows: HistoricalComparisonRow[] = [
  {
    date: "2026-04-01",
    metrics: { clicks: 4, ctr: 0.08, impressions: 50, position: 6.25 },
    page: "https://example.org/programs",
    property: queryPageScope.property,
    query: "tutorial program",
    searchType: queryPageScope.searchType,
  },
];

const queryPageWarehouseRows = [
  {
    clicks: "4",
    ctr: "0.08",
    date_day: "2026-04-01",
    impressions: "50",
    page: "https://example.org/programs",
    position: "6.25",
    property: queryPageScope.property,
    query: "tutorial program",
    search_type: queryPageScope.searchType,
  },
];

export function runTutorialGscHistoricalComparison() {
  return runHistoricalComparisonGate({
    generatedAt: "2026-07-25T00:00:00.000Z",
    provider: "google_search_console",
    queryPageScope,
    readProviderRows: ({ spec }) => {
      if (spec.entity !== "query_page") {
        throw new Error("Tutorial expects the query_page comparison contract.");
      }
      // A real acquirer declares a limitation here when a paginated response
      // reaches `spec.rowLimit`; complete evidence declares none.
      return Promise.resolve({ rows: queryPageProviderRows });
    },
    readWarehouseRows: ({ parameters, sql }) => {
      if (
        !sql.includes("ads_sync_reporting.gsc_query_page_daily") ||
        parameters.length !== 4
      ) {
        throw new Error("Tutorial received an unexpected warehouse query.");
      }
      return Promise.resolve({ rows: queryPageWarehouseRows });
    },
    window: {
      endDate: "2026-04-02",
      stableAsOf: "2026-07-25",
      startDate: "2026-04-01",
    },
  });
}

const artifacts = await Promise.all([
  runTutorialHistoricalComparison(),
  runTutorialGscHistoricalComparison(),
]);
console.log(
  JSON.stringify(
    artifacts.map((artifact) => ({
      entity: artifact.criteria.entity,
      kind: artifact.kind,
      readinessRecommendation: artifact.readinessRecommendation,
      summary: artifact.summary,
    })),
    null,
    2
  )
);
