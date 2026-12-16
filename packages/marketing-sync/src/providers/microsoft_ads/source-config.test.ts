import { describe, expect, it } from "vitest";

import {
  providerManifest,
  tenantSourceTemplateForProvider,
} from "../../providers.js";

const project = (sourceConfig: unknown) =>
  providerManifest("microsoft_ads").identity.project(sourceConfig);

const REPORT_COLUMNS = [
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
];

describe("the Microsoft Ads tenant source template", () => {
  it("states the package-owned campaign report and no credential leaf", () => {
    const template = tenantSourceTemplateForProvider("microsoft_ads", {
      endDate: "2026-02-01",
      identity: { account_names: ["Demo Advertiser (synthetic)"] },
      startDate: "2026-01-01",
    });
    expect(template).toStrictEqual({
      account_names: [
        { name: "Demo Advertiser (synthetic)", operator: "Equals" },
      ],
      auth_method: "oauth2.0",
      custom_reports: [
        {
          disable_custom_report_names_camel_to_snake_conversion: true,
          name: "campaign_daily_performance",
          report_aggregation: "Daily",
          report_columns: REPORT_COLUMNS,
          reporting_object: "CampaignPerformanceReportRequest",
        },
      ],
      lookback_window: 7,
      num_workers: 1,
      reports_start_date: "2026-01-01",
      tenant_id: "common",
    });
    // The image has no report end date; writing one would look honored.
    expect(template).not.toHaveProperty("reports_end_date");
  });

  it("requests no segment column, so one row is one campaign day", () => {
    const template = tenantSourceTemplateForProvider("microsoft_ads", {
      identity: { account_names: ["Demo Advertiser (synthetic)"] },
      startDate: "2026-01-01",
    });
    const [report] = template.custom_reports as {
      report_columns: string[];
    }[];
    for (const segment of ["DeviceType", "Network", "AdGroupId", "Language"]) {
      expect(report?.report_columns).not.toContain(segment);
    }
  });

  it("refuses a control row with no account name", () => {
    expect(() =>
      tenantSourceTemplateForProvider("microsoft_ads", {
        identity: { account_names: [] },
        startDate: "2026-01-01",
      })
    ).toThrow(/at least one account name/u);
  });

  it("refuses a date that is not ISO", () => {
    expect(() =>
      tenantSourceTemplateForProvider("microsoft_ads", {
        endDate: "next week",
        identity: { account_names: ["Demo Advertiser (synthetic)"] },
        startDate: "2026-01-01",
      })
    ).toThrow(/endDate must be an ISO date/u);
    expect(() =>
      tenantSourceTemplateForProvider("microsoft_ads", {
        identity: { account_names: ["Demo Advertiser (synthetic)"] },
        startDate: "soon",
      })
    ).toThrow(/startDate must be an ISO date/u);
  });
});

describe("the Microsoft Ads identity projection", () => {
  it("reads the account name predicates back out of a source config", () => {
    expect(
      project({
        account_names: [
          { name: "Demo Advertiser (synthetic)", operator: "Equals" },
          { operator: "Equals" },
        ],
      })
    ).toStrictEqual({ account_names: ["Demo Advertiser (synthetic)"] });
  });

  it("is the inverse of the template", () => {
    const identity = { account_names: ["Demo Advertiser (synthetic)"] };
    expect(
      project(
        tenantSourceTemplateForProvider("microsoft_ads", {
          identity,
          startDate: "2026-01-01",
        })
      )
    ).toStrictEqual(identity);
  });

  it("projects a config without account names onto an empty identity", () => {
    expect(project({ tenant_id: "common" })).toStrictEqual({});
  });
});
