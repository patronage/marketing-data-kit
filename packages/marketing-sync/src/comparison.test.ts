import { describe, expect, it } from "vitest";

import {
  buildHistoricalComparisonArtifact,
  GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT,
  historicalProviderApiReadSpecs,
  normalizeWarehouseCampaignDailyRow,
  normalizeWarehouseGscQueryPageDailyRow,
  reportingViewSql,
  runHistoricalComparisonGate,
  warehouseCampaignDailyComparisonQuery,
  warehouseGscQueryPageDailyComparisonQuery,
} from "./index.js";
import type {
  HistoricalComparisonCampaignRow,
  HistoricalComparisonQueryPageRow,
  HistoricalComparisonRow,
} from "./index.js";

const window = {
  endDate: "2026-04-08",
  stableAsOf: "2026-05-08",
  startDate: "2026-04-01",
};

const apiRows: HistoricalComparisonCampaignRow[] = [
  {
    campaignId: "campaign-1",
    campaignName: "Persuasion",
    date: "2026-04-01",
    metrics: {
      clicks: 10,
      conversions: 1,
      conversionsValue: 12.5,
      impressions: 1000,
      spend: 123.45,
    },
  },
  {
    campaignId: "campaign-2",
    campaignName: "Mobilization",
    date: "2026-04-01",
    metrics: {
      clicks: 5,
      conversions: 0,
      conversionsValue: 0,
      impressions: 500,
      spend: 50,
    },
  },
];

const queryPageScope = {
  property: "sc-domain:example.org",
  searchType: "web",
};

const queryPageApiRows: HistoricalComparisonQueryPageRow[] = [
  {
    date: "2026-04-01",
    metrics: { clicks: 4, ctr: 0.08, impressions: 50, position: 6.25 },
    page: "https://example.org/programs",
    property: queryPageScope.property,
    query: "example query",
    searchType: queryPageScope.searchType,
  },
  {
    date: "2026-04-01",
    metrics: { clicks: 1, ctr: 0.05, impressions: 20, position: 11.5 },
    page: "https://example.org/donate",
    property: queryPageScope.property,
    query: "example query",
    searchType: queryPageScope.searchType,
  },
];

const queryPageWarehouseRow = {
  clicks: "4",
  ctr: "0.08",
  date_day: "2026-04-01",
  impressions: "50",
  page: "https://example.org/programs",
  position: "6.25",
  property: queryPageScope.property,
  query: "example query",
  search_type: queryPageScope.searchType,
};

const queryPageInput = (
  overrides: Partial<Parameters<typeof buildHistoricalComparisonArtifact>[0]>
) =>
  buildHistoricalComparisonArtifact({
    apiRows: queryPageApiRows,
    provider: "google_search_console" as const,
    queryPageScope,
    warehouseRows: structuredClone(queryPageApiRows),
    window,
    ...overrides,
  });

describe("Historical Comparison Gate", () => {
  it("builds a ready Source Comparison Artifact when rows and metrics match", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      generatedAt: "2026-05-09T00:00:00.000Z",
      provider: "google_ads",
      warehouseRows: structuredClone(apiRows),
      window,
    });

    expect(artifact).toMatchObject({
      generatedAt: "2026-05-09T00:00:00.000Z",
      kind: "ads_sync.source_comparison",
      provider: "google_ads",
      readinessRecommendation: "ready",
      summary: {
        apiRows: 2,
        duplicateRows: 0,
        failedMetrics: 0,
        missingRows: 0,
        passed: true,
        warehouseRows: 2,
        windowIssues: 0,
      },
    });
    expect(artifact.metricResults).toHaveLength(10);
    expect(artifact.criteria).toMatchObject({
      entity: "campaign",
      metrics: [
        "impressions",
        "clicks",
        "spend",
        "conversions",
        "conversionsValue",
      ],
      missingRowsFail: true,
      queryPageScope: null,
    });
  });

  it("recommends review when warehouse rows are missing", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "meta_ads",
      warehouseRows: [apiRows[0] as HistoricalComparisonCampaignRow],
      window,
    });

    expect(artifact.readinessRecommendation).toBe("review");
    expect(artifact.summary).toMatchObject({
      missingRows: 1,
      passed: false,
    });
    expect(artifact.missingRows).toStrictEqual([
      {
        identity: {
          accountId: null,
          campaignId: "campaign-2",
          entity: "campaign",
        },
        source: "warehouse",
        windowDate: "2026-04-01",
      },
    ]);
  });

  it("rejects an empty provider and warehouse comparison", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: [],
      provider: "google_ads",
      warehouseRows: [],
      window,
    });

    expect(artifact.summary).toMatchObject({
      apiRows: 0,
      dataIssues: 2,
      passed: false,
      warehouseRows: 0,
    });
    expect(artifact.dataIssues).toStrictEqual([
      {
        message: "Provider comparison rows are empty.",
        source: "api",
      },
      {
        message: "Warehouse comparison rows are empty.",
        source: "warehouse",
      },
    ]);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("flags metric deltas outside tolerance unless documented", () => {
    const warehouseRows = structuredClone(apiRows);
    const [firstWarehouseRow] = warehouseRows;
    if (!firstWarehouseRow) {
      throw new Error("Expected first warehouse row");
    }
    warehouseRows[0] = {
      ...firstWarehouseRow,
      metrics: { ...firstWarehouseRow.metrics, spend: 130 },
    };
    const campaignOneIdentity = {
      accountId: null,
      campaignId: "campaign-1",
      entity: "campaign" as const,
    };

    const failed = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "google_ads",
      warehouseRows,
      window,
    });
    expect(failed.summary.failedMetrics).toBe(1);
    expect(failed.readinessRecommendation).toBe("review");

    const documented = buildHistoricalComparisonArtifact({
      apiRows,
      knownDeltas: [
        {
          identity: campaignOneIdentity,
          metric: "spend",
          reason: "Provider-side billing adjustment accepted for launch gate.",
          windowDate: "2026-04-01",
        },
      ],
      provider: "google_ads",
      warehouseRows,
      window,
    });
    expect(documented.summary).toMatchObject({
      failedMetrics: 0,
      knownDeltaMetrics: 1,
      passed: true,
    });
    expect(documented.readinessRecommendation).toBe("ready");

    const wrongMetric = buildHistoricalComparisonArtifact({
      apiRows,
      knownDeltas: [
        {
          identity: campaignOneIdentity,
          metric: "clicks",
          reason: "This should not waive spend.",
          windowDate: "2026-04-01",
        },
      ],
      provider: "google_ads",
      warehouseRows,
      window,
    });
    expect(wrongMetric.summary.failedMetrics).toBe(1);
    expect(wrongMetric.readinessRecommendation).toBe("review");

    const wrongCampaign = buildHistoricalComparisonArtifact({
      apiRows,
      knownDeltas: [
        {
          identity: { ...campaignOneIdentity, campaignId: "campaign-2" },
          metric: "spend",
          reason: "This should not waive another campaign.",
          windowDate: "2026-04-01",
        },
      ],
      provider: "google_ads",
      warehouseRows,
      window,
    });
    expect(wrongCampaign.summary.failedMetrics).toBe(1);
    expect(wrongCampaign.readinessRecommendation).toBe("review");
  });

  it("does not let known deltas waive missing metric values", () => {
    const warehouseRows = structuredClone(apiRows);
    const [firstWarehouseRow] = warehouseRows;
    if (!firstWarehouseRow) {
      throw new Error("Expected first warehouse row");
    }
    warehouseRows[0] = {
      ...firstWarehouseRow,
      metrics: { ...firstWarehouseRow.metrics, spend: null },
    };

    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      knownDeltas: [
        {
          identity: {
            accountId: null,
            campaignId: "campaign-1",
            entity: "campaign",
          },
          metric: "spend",
          reason: "Provider-side billing adjustment accepted for launch gate.",
          windowDate: "2026-04-01",
        },
      ],
      provider: "google_ads",
      warehouseRows,
      window,
    });

    expect(artifact.summary).toMatchObject({
      failedMetrics: 1,
      knownDeltaMetrics: 0,
      passed: false,
    });
    expect(artifact.readinessRecommendation).toBe("review");
    expect(
      artifact.metricResults.find(
        (result) =>
          result.identity.entity === "campaign" &&
          result.identity.campaignId === "campaign-1" &&
          result.metric === "spend"
      )
    ).toMatchObject({
      passed: false,
      reason: "Missing metric value cannot be waived by a known delta.",
      warehouseValue: null,
    });
  });

  it("treats endDate as exclusive when validating stable comparison windows", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "google_ads",
      warehouseRows: structuredClone(apiRows),
      window: {
        endDate: "2026-04-09",
        stableAsOf: "2026-05-08",
        startDate: "2026-04-01",
      },
    });

    expect(artifact.summary).toMatchObject({
      passed: true,
      windowIssues: 0,
    });
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("recommends review when the comparison window is not provider-stable", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "google_ads",
      warehouseRows: structuredClone(apiRows),
      window: {
        endDate: "2026-04-08",
        stableAsOf: "2026-04-20",
        startDate: "2026-04-01",
      },
    });

    expect(artifact.summary).toMatchObject({
      passed: false,
      windowIssues: 1,
    });
    expect(artifact.readinessRecommendation).toBe("review");
    expect(artifact.windowIssues[0]?.policy).toBe("google_ads_conversion_lag");
  });

  it("rejects an empty half-open comparison window", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "google_ads",
      warehouseRows: structuredClone(apiRows),
      window: {
        endDate: "2026-04-01",
        stableAsOf: "2026-05-08",
        startDate: "2026-04-01",
      },
    });

    expect(artifact.windowIssues).toContainEqual({
      message: "Comparison window requires startDate before endDate.",
      policy: "google_ads_conversion_lag",
    });
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("uses account identity and reports duplicate source rows", () => {
    const sameCampaignAcrossAccounts: HistoricalComparisonCampaignRow[] = [
      {
        accountId: "account-1",
        campaignId: "campaign-1",
        date: "2026-04-01",
        metrics: { clicks: 1 },
      },
      {
        accountId: "account-2",
        campaignId: "campaign-1",
        date: "2026-04-01",
        metrics: { clicks: 2 },
      },
    ];

    const artifact = buildHistoricalComparisonArtifact({
      apiRows: [
        ...sameCampaignAcrossAccounts,
        sameCampaignAcrossAccounts[0] as HistoricalComparisonCampaignRow,
      ],
      provider: "meta_ads",
      warehouseRows: sameCampaignAcrossAccounts,
      window,
    });

    expect(artifact.metricResults).toHaveLength(10);
    expect(artifact.summary).toMatchObject({
      duplicateRows: 1,
      passed: false,
    });
    expect(artifact.duplicateRows).toStrictEqual([
      {
        identity: {
          accountId: "account-1",
          campaignId: "campaign-1",
          entity: "campaign",
        },
        source: "api",
        windowDate: "2026-04-01",
      },
    ]);
  });

  it("runs provider and warehouse adapters into a Source Comparison Artifact", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "google_ads",
      readProviderRows: (request) => {
        expect(request.entity).toBe("campaign");
        expect(request.spec.entity).toBe("campaign");
        expect(request.queryPageScope).toBeNull();
        return Promise.resolve({ rows: apiRows });
      },
      readWarehouseRows: (request) => {
        expect(request.entity).toBe("campaign");
        expect(request.sql).toContain("ads_sync_reporting.ads_campaign_daily");
        expect(request.parameters).toStrictEqual([
          "google_ads",
          "2026-04-01",
          "2026-04-08",
        ]);
        return Promise.resolve({
          rows: apiRows.map((row) => ({
            account_id: row.accountId,
            campaign_id: row.campaignId,
            campaign_name: row.campaignName,
            clicks: row.metrics.clicks,
            conversions: row.metrics.conversions,
            conversions_value: row.metrics.conversionsValue,
            date_day: row.date,
            impressions: row.metrics.impressions,
            spend: row.metrics.spend,
          })),
        });
      },
      window,
    });

    expect(artifact.summary.passed).toBeTruthy();
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("reports a campaign warehouse row that lost a dimension and still compares the rest", async () => {
    const compared = apiRows[0] as HistoricalComparisonCampaignRow;
    const artifact = await runHistoricalComparisonGate({
      provider: "google_ads",
      readProviderRows: () => Promise.resolve({ rows: [compared] }),
      readWarehouseRows: () =>
        Promise.resolve({
          rows: [
            { campaign_id: null, date_day: "2026-04-01", impressions: "5" },
            {
              campaign_id: compared.campaignId,
              campaign_name: compared.campaignName,
              clicks: compared.metrics.clicks,
              conversions: compared.metrics.conversions,
              conversions_value: compared.metrics.conversionsValue,
              date_day: compared.date,
              impressions: compared.metrics.impressions,
              spend: compared.metrics.spend,
            },
          ],
        }),
      window,
    });

    expect(artifact.dataIssues).toStrictEqual([
      {
        message:
          "Warehouse comparison row 0 is missing required campaign dimensions.",
        source: "warehouse",
      },
    ]);
    // The well-formed row in the same read is still compared.
    expect(artifact.summary).toMatchObject({
      failedMetrics: 0,
      missingRows: 0,
      passed: false,
    });
    expect(artifact.metricResults).toHaveLength(5);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("defines the warehouse query over the reporting contract view", () => {
    const query = warehouseCampaignDailyComparisonQuery({
      provider: "meta_ads",
      window,
    });

    expect(query.sql).toContain("ads_sync_reporting.ads_campaign_daily");
    expect(query.sql).toContain("platform = $1");
    expect(query.sql).toContain("date_day >= $2::date");
    expect(query.sql).toContain("date_day < $3::date");
    expect(query.sql).toContain("ORDER BY date_day, account_id, campaign_id");
    expect(query.parameters).toStrictEqual([
      "meta_ads",
      "2026-04-01",
      "2026-04-08",
    ]);
  });

  it("defines Meta action sums as zero when no matching conversion actions exist", () => {
    expect(reportingViewSql).toContain(
      "SELECT COALESCE(SUM((entry ->> 'value')::numeric), 0)"
    );
  });

  it("treats Meta zero conversion rows as matching the comparison gate", () => {
    const zeroConversionApiRows = [
      apiRows[1] as HistoricalComparisonCampaignRow,
    ];
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: zeroConversionApiRows,
      provider: "meta_ads",
      warehouseRows: [
        normalizeWarehouseCampaignDailyRow({
          campaign_id: "campaign-2",
          campaign_name: "Mobilization",
          clicks: "5",
          conversions: "0",
          conversions_value: "0",
          date_day: "2026-04-01",
          impressions: "500",
          spend: "50",
        }),
      ],
      window,
    });

    expect(artifact.summary).toMatchObject({
      failedMetrics: 0,
      passed: true,
    });
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("normalizes warehouse campaign daily rows into comparison rows", () => {
    expect(
      normalizeWarehouseCampaignDailyRow({
        campaign_id: "campaign-1",
        campaign_name: "Persuasion",
        clicks: "10",
        conversions: "1",
        conversions_value: "12.50",
        date_day: "2026-04-01",
        impressions: "1000",
        spend: "123.45",
      })
    ).toStrictEqual({
      accountId: null,
      campaignId: "campaign-1",
      campaignName: "Persuasion",
      date: "2026-04-01",
      metrics: {
        clicks: 10,
        conversions: 1,
        conversionsValue: 12.5,
        impressions: 1000,
        spend: 123.45,
      },
    });
  });

  it("normalizes database Date values without local timezone drift", () => {
    expect(
      normalizeWarehouseCampaignDailyRow({
        campaign_id: "campaign-1",
        date_day: new Date("2026-06-22T00:00:00.000Z"),
      }).date
    ).toBe("2026-06-22");
  });

  it("rejects invalid warehouse date values", () => {
    expect(() =>
      normalizeWarehouseCampaignDailyRow({
        campaign_id: "campaign-1",
        date_day: "2026-02-30",
      })
    ).toThrow(/exact date_day/u);
  });

  it("rejects database Date values outside four-digit years", () => {
    const date = new Date("2026-01-01T00:00:00.000Z");
    date.setUTCFullYear(10_000);

    expect(() =>
      normalizeWarehouseCampaignDailyRow({
        campaign_id: "campaign-1",
        date_day: date,
      })
    ).toThrow(/exact date_day/u);
  });

  it("rejects a warehouse date carrying a wall-clock offset", () => {
    expect(() =>
      normalizeWarehouseCampaignDailyRow({
        campaign_id: "campaign-1",
        date_day: new Date("2026-06-22T07:00:00.000Z"),
      })
    ).toThrow(/exact date_day/u);
  });
});

describe("provider comparison metrics", () => {
  const metrics = ["impressions", "clicks", "spend", "conversions"];
  const campaign = {
    accountId: "account-1",
    campaignId: "campaign-1",
    date: "2026-04-01",
    metrics: { clicks: 7, conversions: 2, impressions: 100, spend: 12.5 },
  };

  it("compares exactly the four metrics requested from TikTok", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "tiktok_ads",
      readProviderRows: ({ spec }) => {
        expect(spec.metrics).toStrictEqual(metrics);
        return Promise.resolve({ rows: [campaign] });
      },
      readWarehouseRows: () =>
        Promise.resolve({
          rows: [
            {
              account_id: campaign.accountId,
              campaign_id: campaign.campaignId,
              clicks: "7",
              conversions: "2",
              conversions_value: null,
              date_day: campaign.date,
              impressions: "100",
              spend: "12.5",
            },
          ],
        }),
      window,
    });

    expect(artifact.summary).toMatchObject({
      dataIssues: 0,
      failedMetrics: 0,
      missingRows: 0,
      passed: true,
      windowIssues: 0,
    });
    expect(artifact.metricResults.map((result) => result.metric)).toStrictEqual(
      metrics
    );
    expect(artifact.criteria.metrics).toStrictEqual(metrics);
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("ignores undeclared conversion values on every TikTok row", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows,
      provider: "tiktok_ads",
      warehouseRows: apiRows.map((row) => ({
        ...row,
        metrics: { ...row.metrics, conversionsValue: 99 },
      })),
      window,
    });

    expect(artifact.metricResults.map((result) => result.metric)).toStrictEqual(
      [...metrics, ...metrics]
    );
    expect(artifact.summary.passed).toBe(true);
  });

  it("refuses a waiver for a missing TikTok conversion count", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: [campaign],
      knownDeltas: [
        {
          identity: {
            accountId: campaign.accountId,
            campaignId: campaign.campaignId,
            entity: "campaign",
          },
          metric: "conversions",
          reason: "Documented attribution adjustment.",
          windowDate: campaign.date,
        },
      ],
      provider: "tiktok_ads",
      warehouseRows: [
        { ...campaign, metrics: { ...campaign.metrics, conversions: null } },
      ],
      window,
    });

    expect(artifact.summary).toMatchObject({
      failedMetrics: 1,
      knownDeltaMetrics: 0,
      passed: false,
    });
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("flags a changed TikTok click count", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: [campaign],
      provider: "tiktok_ads",
      warehouseRows: [
        { ...campaign, metrics: { ...campaign.metrics, clicks: 8 } },
      ],
      window,
    });

    expect(
      artifact.metricResults.filter((result) => !result.passed)
    ).toMatchObject([{ metric: "clicks" }]);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("still requires conversion value for Google Ads", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: [campaign],
      provider: "google_ads",
      warehouseRows: [campaign],
      window,
    });

    expect(artifact.metricResults).toHaveLength(5);
    expect(
      artifact.metricResults.filter((result) => !result.passed)
    ).toMatchObject([{ metric: "conversionsValue" }]);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("preserves Search Console metric order for each query and page", () => {
    const artifact = queryPageInput({});
    const queryMetrics = ["impressions", "clicks", "ctr", "position"];
    expect(artifact.metricResults.map((result) => result.metric)).toStrictEqual(
      [...queryMetrics, ...queryMetrics]
    );
  });
});

describe("Search Console query and page comparison", () => {
  it("declares the query_page grain, its metrics, and its bounded request", () => {
    expect(historicalProviderApiReadSpecs.google_search_console).toMatchObject({
      entity: "query_page",
      metrics: ["impressions", "clicks", "ctr", "position"],
      reportingTimeZone: "America/Los_Angeles",
      rowLimit: GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT,
    });
  });

  it("compares exact property, search type, date, query, and page identity", () => {
    const artifact = queryPageInput({});

    expect(artifact.criteria).toMatchObject({
      entity: "query_page",
      metrics: ["impressions", "clicks", "ctr", "position"],
      queryPageScope,
    });
    expect(artifact.metricResults).toHaveLength(8);
    expect(artifact.metricResults[0]?.identity).toStrictEqual({
      entity: "query_page",
      page: "https://example.org/donate",
      property: queryPageScope.property,
      query: "example query",
      searchType: queryPageScope.searchType,
    });
    expect(artifact.summary.passed).toBeTruthy();
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("bounds the warehouse read to the same property, search type, and half-open window", () => {
    const query = warehouseGscQueryPageDailyComparisonQuery({
      queryPageScope,
      window,
    });

    expect(query.sql).toContain("ads_sync_reporting.gsc_query_page_daily");
    expect(query.sql).toContain("property = $1");
    expect(query.sql).toContain("search_type = $2");
    expect(query.sql).toContain("date_day >= $3::date");
    expect(query.sql).toContain("date_day < $4::date");
    expect(query.sql).toContain("ORDER BY date_day, query, page");
    expect(query.parameters).toStrictEqual([
      queryPageScope.property,
      queryPageScope.searchType,
      "2026-04-01",
      "2026-04-08",
    ]);
  });

  it("runs the query_page adapters into a Source Comparison Artifact", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "google_search_console",
      queryPageScope,
      readProviderRows: (request) => {
        expect(request.entity).toBe("query_page");
        expect(request.queryPageScope).toStrictEqual(queryPageScope);
        expect(request.spec.rowLimit).toBe(
          GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT
        );
        return Promise.resolve({
          rows: [queryPageApiRows[0] as HistoricalComparisonRow],
        });
      },
      readWarehouseRows: (request) => {
        expect(request.entity).toBe("query_page");
        expect(request.sql).toContain(
          "ads_sync_reporting.gsc_query_page_daily"
        );
        return Promise.resolve({ rows: [queryPageWarehouseRow] });
      },
      window,
    });

    expect(artifact.summary).toMatchObject({ failedMetrics: 0, passed: true });
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("refuses to run without an exact property and search type scope", async () => {
    await expect(
      runHistoricalComparisonGate({
        provider: "google_search_console",
        readProviderRows: () => Promise.resolve({ rows: [] }),
        readWarehouseRows: () => Promise.resolve({ rows: [] }),
        window,
      })
    ).rejects.toThrow(/property and search type scope/u);
  });

  it("rejects a row that lost a required dimension", () => {
    for (const missing of ["page", "query", "searchType"] as const) {
      const artifact = queryPageInput({
        apiRows: [
          { ...(queryPageApiRows[0] as HistoricalComparisonQueryPageRow) },
          {
            ...(queryPageApiRows[1] as HistoricalComparisonQueryPageRow),
            [missing]: "",
          },
        ],
      });

      expect(artifact.dataIssues).toContainEqual({
        message:
          "Provider comparison row 1 is missing required query_page dimensions.",
        source: "api",
      });
      expect(artifact.readinessRecommendation).toBe("review");
    }
  });

  it("rejects a row from a different search type", () => {
    const artifact = queryPageInput({
      apiRows: [
        {
          ...(queryPageApiRows[0] as HistoricalComparisonQueryPageRow),
          searchType: "discover",
        },
        queryPageApiRows[1] as HistoricalComparisonQueryPageRow,
      ],
    });

    expect(artifact.dataIssues).toContainEqual({
      message:
        "Provider comparison row 0 is outside the compared property and search type.",
      source: "api",
    });
    expect(artifact.summary.passed).toBeFalsy();
  });

  it("excludes a day before the inclusive startDate from the half-open window", () => {
    const artifact = queryPageInput({
      apiRows: [
        {
          ...(queryPageApiRows[0] as HistoricalComparisonQueryPageRow),
          date: "2026-03-31",
        },
        queryPageApiRows[1] as HistoricalComparisonQueryPageRow,
      ],
    });

    expect(artifact.dataIssues).toContainEqual({
      message:
        "Provider comparison row 0 reports a date outside the bounded comparison window.",
      source: "api",
    });
    expect(artifact.summary.passed).toBeFalsy();
  });

  it("includes the inclusive startDate day in the half-open window", () => {
    const artifact = queryPageInput({});

    expect(artifact.dataIssues).toStrictEqual([]);
    expect(artifact.summary.passed).toBeTruthy();
  });

  it("rejects a query and page row when the comparison declares no scope", () => {
    const artifact = buildHistoricalComparisonArtifact({
      apiRows: queryPageApiRows,
      provider: "google_search_console",
      warehouseRows: structuredClone(queryPageApiRows),
      window,
    });

    expect(artifact.dataIssues).toContainEqual({
      message:
        "Provider comparison row 0 cannot be compared because the comparison declares no property and search type.",
      source: "api",
    });
    expect(artifact.criteria.queryPageScope).toBeNull();
    expect(artifact.summary.passed).toBeFalsy();
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("excludes the exclusive endDate day from the half-open window", () => {
    const artifact = queryPageInput({
      apiRows: [
        {
          ...(queryPageApiRows[0] as HistoricalComparisonQueryPageRow),
          date: "2026-04-08",
        },
        queryPageApiRows[1] as HistoricalComparisonQueryPageRow,
      ],
    });

    expect(artifact.dataIssues).toContainEqual({
      message:
        "Provider comparison row 0 reports a date outside the bounded comparison window.",
      source: "api",
    });
    expect(artifact.summary.passed).toBeFalsy();
  });

  it("reports a duplicated query and page row", () => {
    const artifact = queryPageInput({
      apiRows: [
        ...queryPageApiRows,
        queryPageApiRows[0] as HistoricalComparisonQueryPageRow,
      ],
    });

    expect(artifact.duplicateRows).toStrictEqual([
      {
        identity: {
          entity: "query_page",
          page: "https://example.org/programs",
          property: queryPageScope.property,
          query: "example query",
          searchType: queryPageScope.searchType,
        },
        source: "api",
        windowDate: "2026-04-01",
      },
    ]);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("reports a query and page row the warehouse never stored", () => {
    const artifact = queryPageInput({
      warehouseRows: [queryPageApiRows[0] as HistoricalComparisonQueryPageRow],
    });

    expect(artifact.missingRows).toStrictEqual([
      {
        identity: {
          entity: "query_page",
          page: "https://example.org/donate",
          property: queryPageScope.property,
          query: "example query",
          searchType: queryPageScope.searchType,
        },
        source: "warehouse",
        windowDate: "2026-04-01",
      },
    ]);
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("fails a material clicks or average position difference", () => {
    const [first, second] = structuredClone(queryPageApiRows);
    if (!(first && second)) {
      throw new Error("Expected two query_page rows");
    }

    const clicksDelta = queryPageInput({
      warehouseRows: [
        { ...first, metrics: { ...first.metrics, clicks: 5, ctr: 0.1 } },
        second,
      ],
    });
    expect(clicksDelta.summary.failedMetrics).toBeGreaterThan(0);
    expect(clicksDelta.readinessRecommendation).toBe("review");

    const positionDelta = queryPageInput({
      warehouseRows: [
        { ...first, metrics: { ...first.metrics, position: 9.5 } },
        second,
      ],
    });
    expect(
      positionDelta.metricResults.find(
        (result) =>
          result.metric === "position" &&
          result.identity.entity === "query_page" &&
          result.identity.page === "https://example.org/programs"
      )
    ).toMatchObject({ apiValue: 6.25, passed: false, warehouseValue: 9.5 });
    expect(positionDelta.readinessRecommendation).toBe("review");
  });

  it("rejects evidence whose CTR averages incompatible grains", () => {
    const [first, second] = structuredClone(queryPageApiRows);
    if (!(first && second)) {
      throw new Error("Expected two query_page rows");
    }

    const artifact = queryPageInput({
      warehouseRows: [
        // Clicks and impressions summed across two pages while CTR was averaged.
        { ...first, metrics: { ...first.metrics, ctr: 0.065 } },
        second,
      ],
    });

    expect(artifact.dataIssues).toContainEqual({
      message:
        "Warehouse comparison row 0 reports a CTR that is not its own clicks divided by its own impressions, so it averages incompatible grains.",
      source: "warehouse",
    });
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("does not qualify partial or paginated source evidence", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "google_search_console",
      queryPageScope,
      readProviderRows: () =>
        Promise.resolve({
          limitations: [
            `the response reached the ${GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT} row limit and more pages remain`,
          ],
          rows: [queryPageApiRows[0] as HistoricalComparisonRow],
        }),
      readWarehouseRows: () =>
        Promise.resolve({ rows: [queryPageWarehouseRow] }),
      window,
    });

    expect(artifact.dataIssues).toStrictEqual([
      {
        message: `Declared source limitation: the response reached the ${GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT} row limit and more pages remain`,
        source: "api",
      },
    ]);
    expect(artifact.summary).toMatchObject({
      failedMetrics: 0,
      missingRows: 0,
      passed: false,
    });
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("accepts a rounded CTR that is inside the relative tolerance", () => {
    // 7/8 is 0.875; an upstream source rounded to four decimal places reports
    // 0.8749. That is outside the absolute tolerance and far inside the
    // relative one, so it is real evidence, not averaged evidence.
    const rounded: HistoricalComparisonQueryPageRow = {
      date: "2026-04-01",
      metrics: { clicks: 7, ctr: 0.8749, impressions: 8, position: 1.5 },
      page: "https://example.org/rounded",
      property: queryPageScope.property,
      query: "rounded query",
      searchType: queryPageScope.searchType,
    };

    const artifact = queryPageInput({
      apiRows: [rounded],
      warehouseRows: [rounded],
    });

    expect(artifact.dataIssues).toStrictEqual([]);
    expect(artifact.summary.passed).toBeTruthy();
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("accepts a low CTR whose difference is inside the absolute tolerance", () => {
    // 1/1000 is 0.001; a row reporting 0.001009 is 9e-6 out, inside the
    // absolute tolerance but 0.9% out relatively. The absolute leg is what
    // keeps a genuinely tiny difference from being called averaged evidence.
    const lowCtr: HistoricalComparisonQueryPageRow = {
      date: "2026-04-01",
      metrics: { clicks: 1, ctr: 0.001009, impressions: 1000, position: 42.5 },
      page: "https://example.org/long-tail",
      property: queryPageScope.property,
      query: "long tail query",
      searchType: queryPageScope.searchType,
    };

    const artifact = queryPageInput({
      apiRows: [lowCtr],
      warehouseRows: [lowCtr],
    });

    expect(artifact.dataIssues).toStrictEqual([]);
    expect(artifact.summary.passed).toBeTruthy();
    expect(artifact.readinessRecommendation).toBe("ready");
  });

  it("reports a warehouse row that lost a dimension without losing the artifact", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "google_search_console",
      queryPageScope,
      readProviderRows: () =>
        Promise.resolve({
          rows: [queryPageApiRows[0] as HistoricalComparisonRow],
        }),
      readWarehouseRows: () =>
        Promise.resolve({
          rows: [{ ...queryPageWarehouseRow, query: null }],
        }),
      window,
    });

    expect(artifact.dataIssues).toStrictEqual([
      {
        message:
          "Warehouse comparison row 0 is missing required query_page dimensions.",
        source: "warehouse",
      },
    ]);
    expect(artifact.summary.passed).toBeFalsy();
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("does not qualify a warehouse read that declares it was truncated", async () => {
    const artifact = await runHistoricalComparisonGate({
      provider: "google_search_console",
      queryPageScope,
      readProviderRows: () =>
        Promise.resolve({
          rows: [queryPageApiRows[0] as HistoricalComparisonRow],
        }),
      readWarehouseRows: () =>
        Promise.resolve({
          limitations: ["the reporting view returned a truncated result set"],
          rows: [queryPageWarehouseRow],
        }),
      window,
    });

    expect(artifact.dataIssues).toStrictEqual([
      {
        message:
          "Declared source limitation: the reporting view returned a truncated result set",
        source: "warehouse",
      },
    ]);
    expect(artifact.summary).toMatchObject({
      failedMetrics: 0,
      missingRows: 0,
      passed: false,
    });
    expect(artifact.readinessRecommendation).toBe("review");
  });

  it("waives only the documented query and page delta", () => {
    const [first, second] = structuredClone(queryPageApiRows);
    if (!(first && second)) {
      throw new Error("Expected two query_page rows");
    }
    const warehouseRows = [
      { ...first, metrics: { ...first.metrics, position: 9.5 } },
      second,
    ];
    const identity = {
      entity: "query_page" as const,
      page: "https://example.org/programs",
      property: queryPageScope.property,
      query: "example query",
      searchType: queryPageScope.searchType,
    };

    const documented = queryPageInput({
      knownDeltas: [
        {
          identity,
          metric: "position",
          reason: "Accepted average-position restatement for the launch gate.",
          windowDate: "2026-04-01",
        },
      ],
      warehouseRows,
    });
    expect(documented.summary).toMatchObject({
      failedMetrics: 0,
      knownDeltaMetrics: 1,
      passed: true,
    });

    const otherPage = queryPageInput({
      knownDeltas: [
        {
          identity: { ...identity, page: "https://example.org/donate" },
          metric: "position",
          reason: "This should not waive another page.",
          windowDate: "2026-04-01",
        },
      ],
      warehouseRows,
    });
    expect(otherPage.summary.failedMetrics).toBe(1);
    expect(otherPage.readinessRecommendation).toBe("review");
  });

  it("normalizes warehouse query and page rows into comparison rows", () => {
    expect(
      normalizeWarehouseGscQueryPageDailyRow(queryPageWarehouseRow)
    ).toStrictEqual({
      date: "2026-04-01",
      metrics: { clicks: 4, ctr: 0.08, impressions: 50, position: 6.25 },
      page: "https://example.org/programs",
      property: queryPageScope.property,
      query: "example query",
      searchType: queryPageScope.searchType,
    });
  });

  it("refuses a warehouse row missing any identity dimension", () => {
    for (const missing of [
      "date_day",
      "page",
      "property",
      "query",
      "search_type",
    ]) {
      expect(() =>
        normalizeWarehouseGscQueryPageDailyRow({
          ...queryPageWarehouseRow,
          [missing]: null,
        })
      ).toThrow(/property, search_type, query, page, and an exact date_day/u);
    }
  });

  it("normalizes an unusable metric value to null rather than a number", () => {
    expect(
      normalizeWarehouseGscQueryPageDailyRow({
        ...queryPageWarehouseRow,
        clicks: "not-a-number",
        impressions: Number.POSITIVE_INFINITY,
        position: { unexpected: true },
      }).metrics
    ).toStrictEqual({
      clicks: null,
      ctr: 0.08,
      impressions: null,
      position: null,
    });
  });

  it("keeps the Pacific reporting date Google assigned", () => {
    expect(
      normalizeWarehouseGscQueryPageDailyRow({
        ...queryPageWarehouseRow,
        date_day: new Date("2026-04-01T00:00:00.000Z"),
      }).date
    ).toBe("2026-04-01");
    expect(() =>
      normalizeWarehouseGscQueryPageDailyRow({
        ...queryPageWarehouseRow,
        date_day: new Date("2026-04-01T07:00:00.000Z"),
      })
    ).toThrow(/exact date_day/u);
  });
});
