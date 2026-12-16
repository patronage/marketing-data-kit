import { describe, expect, it, vi } from "vitest";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  buildCreateCustomConversionGoalOperations,
  buildCreateUploadClickConversionActionOperations,
  buildUpdateCustomConversionGoalOperations,
  buildUpdateConversionActionOperations,
  buildUpdateConversionGoalOperations,
  createCustomConversionGoals,
  createUploadClickConversionActions,
  getCampaignConversionGoals,
  getConversionActions,
  getConversionGoalCampaignConfigs,
  getConversionTrackingAudit,
  getConversionTrackingSetting,
  getCustomConversionGoals,
  getCustomerConversionGoals,
  getProductLinks,
  normalizeCampaignConversionGoalRow,
  normalizeConversionActionRow,
  normalizeConversionTrackingSettingRow,
  normalizeCustomerConversionGoalRow,
  summarizeGa4Properties,
  updateConversionActions,
  updateConversionGoals,
  updateCustomConversionGoals,
} from "./conversion-goals.js";

describe("conversion action and goal workflow", () => {
  it("builds customer-scoped custom conversion goal creates", () => {
    expect(
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [
          {
            conversionActionIds: ["111", "222"],
            name: "  Qualified leads  ",
          },
        ],
        customerId: "123-456-7890",
      })
    ).toStrictEqual([
      {
        customConversionGoalOperation: {
          create: {
            conversionActions: [
              "customers/1234567890/conversionActions/111",
              "customers/1234567890/conversionActions/222",
            ],
            name: "Qualified leads",
          },
        },
      },
    ]);
  });

  it("rejects invalid custom conversion goal creates locally", () => {
    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [],
        customerId: "bad",
      })
    ).toThrow("customerId");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [],
        customerId: "1234567890",
      })
    ).toThrow("At least one custom conversion goal");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [{ conversionActionIds: ["111"], name: " " }],
        customerId: "1234567890",
      })
    ).toThrow("name must not be empty");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [
          { conversionActionIds: ["111"], name: "Qualified leads" },
          { conversionActionIds: ["222"], name: " Qualified leads " },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate custom conversion goal name");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [
          { conversionActionIds: [], name: "Qualified leads" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("conversionActionIds must not be empty");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [
          { conversionActionIds: ["bad"], name: "Qualified leads" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("conversionActionIds[0]");

    expect(() =>
      buildCreateCustomConversionGoalOperations({
        customConversionGoals: [
          {
            conversionActionIds: ["111", "111"],
            name: "Qualified leads",
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate conversionActionId");
  });

  it("validates custom conversion goal creates through mutate", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
        mutateOperationResponses: [],
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsClient["search"]>(),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };
    const input = {
      customConversionGoals: [
        { conversionActionIds: ["111"], name: "Qualified leads" },
      ],
      customerId: "123-456-7890",
      partialFailure: true,
    };

    await expect(
      createCustomConversionGoals(client, input)
    ).resolves.toStrictEqual({
      mutateOperationResponses: [],
      requestId: "req",
    });
    expect(client.mutate).toHaveBeenCalledExactlyOnceWith({
      customerId: "1234567890",
      operations: [
        {
          customConversionGoalOperation: {
            create: {
              conversionActions: ["customers/1234567890/conversionActions/111"],
              name: "Qualified leads",
            },
          },
        },
      ],
      partialFailure: true,
      validateOnly: true,
    });

    await expect(
      createCustomConversionGoals(client, { ...input, mode: "execute" })
    ).rejects.toThrow("conversion-goal baseline checks");
    expect(client.mutate).toHaveBeenCalledOnce();
  });

  it("builds custom conversion goal updates with exact masks", () => {
    expect(
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          {
            conversionActionIds: ["111", "222"],
            customConversionGoalId: "333",
            name: "  Qualified donors  ",
            status: "ENABLED",
          },
        ],
        customerId: "123-456-7890",
      })
    ).toStrictEqual([
      {
        customConversionGoalOperation: {
          update: {
            conversionActions: [
              "customers/1234567890/conversionActions/111",
              "customers/1234567890/conversionActions/222",
            ],
            name: "Qualified donors",
            resourceName: "customers/1234567890/customConversionGoals/333",
            status: "ENABLED",
          },
          updateMask: "name,conversion_actions,status",
        },
      },
    ]);
  });

  it("rejects invalid custom conversion goal updates locally", () => {
    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [],
        customerId: "bad",
      })
    ).toThrow("customerId");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [],
        customerId: "1234567890",
      })
    ).toThrow("At least one custom conversion goal update");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [{ customConversionGoalId: "bad", name: "A" }],
        customerId: "1234567890",
      })
    ).toThrow("customConversionGoalId");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          { customConversionGoalId: "333", name: "A" },
          { customConversionGoalId: "333", name: "B" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate customConversionGoalId");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [{ customConversionGoalId: "333", name: " " }],
        customerId: "1234567890",
      })
    ).toThrow("name must not be empty");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          { customConversionGoalId: "333", name: "Qualified donors" },
          { customConversionGoalId: "444", name: " Qualified donors " },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate custom conversion goal name");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          { conversionActionIds: [], customConversionGoalId: "333" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("conversionActionIds must not be empty");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          { conversionActionIds: ["bad"], customConversionGoalId: "333" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("conversionActionIds[0]");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          {
            conversionActionIds: ["111", "111"],
            customConversionGoalId: "333",
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate conversionActionId");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [
          { customConversionGoalId: "333", status: "UNKNOWN" as "ENABLED" },
        ],
        customerId: "1234567890",
      })
    ).toThrow("Unsupported custom conversion goal status");

    expect(() =>
      buildUpdateCustomConversionGoalOperations({
        customConversionGoals: [{ customConversionGoalId: "333" }],
        customerId: "1234567890",
      })
    ).toThrow("At least one update field");
  });

  it("validates custom conversion goal updates through mutate", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
        mutateOperationResponses: [],
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsClient["search"]>(),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };
    const input = {
      customConversionGoals: [
        { customConversionGoalId: "333", status: "REMOVED" as const },
      ],
      customerId: "123-456-7890",
      partialFailure: true,
    };

    await updateCustomConversionGoals(client, input);
    expect(client.mutate).toHaveBeenCalledExactlyOnceWith({
      customerId: "1234567890",
      operations: [
        {
          customConversionGoalOperation: {
            update: {
              resourceName: "customers/1234567890/customConversionGoals/333",
              status: "REMOVED",
            },
            updateMask: "status",
          },
        },
      ],
      partialFailure: true,
      validateOnly: true,
    });

    await expect(
      updateCustomConversionGoals(client, { ...input, mode: "execute" })
    ).rejects.toThrow("conversion-goal baseline checks");
    expect(client.mutate).toHaveBeenCalledOnce();
  });

  it("builds upload-click conversion action creates", () => {
    expect(
      buildCreateUploadClickConversionActionOperations({
        conversionActions: [
          {
            name: "  Imported donations  ",
            valueSettings: {
              alwaysUseDefaultValue: true,
              defaultValue: 15,
            },
            viewThroughLookbackWindowDays: 15,
          },
        ],
        customerId: "123-456-7890",
      })
    ).toStrictEqual([
      {
        conversionActionOperation: {
          create: {
            category: "DEFAULT",
            name: "Imported donations",
            status: "ENABLED",
            type: "UPLOAD_CLICKS",
            valueSettings: {
              alwaysUseDefaultValue: true,
              defaultValue: 15,
            },
            viewThroughLookbackWindowDays: "15",
          },
        },
      },
    ]);
  });

  it("rejects invalid upload-click conversion action creates locally", () => {
    expect(() =>
      buildCreateUploadClickConversionActionOperations({
        conversionActions: [],
        customerId: "1234567890",
      })
    ).toThrow("At least one upload-click conversion action");

    expect(() =>
      buildCreateUploadClickConversionActionOperations({
        conversionActions: [{ name: " " }],
        customerId: "1234567890",
      })
    ).toThrow("name must not be empty");

    expect(() =>
      buildCreateUploadClickConversionActionOperations({
        conversionActions: [{ name: "Import" }, { name: " Import " }],
        customerId: "1234567890",
      })
    ).toThrow("duplicate conversion action name");

    for (const viewThroughLookbackWindowDays of [0, 1.5, 31]) {
      expect(() =>
        buildCreateUploadClickConversionActionOperations({
          conversionActions: [
            { name: "Import", viewThroughLookbackWindowDays },
          ],
          customerId: "1234567890",
        })
      ).toThrow("integer between 1 and 30");
    }

    expect(() =>
      buildCreateUploadClickConversionActionOperations({
        conversionActions: [
          {
            name: "Import",
            valueSettings: {
              alwaysUseDefaultValue: true,
              defaultValue: Number.POSITIVE_INFINITY,
            },
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("defaultValue must be finite");
  });

  it("validates upload-click conversion action creates through mutate", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
        mutateOperationResponses: [],
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsClient["search"]>(),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };
    const input = {
      conversionActions: [{ name: "Imported donations" }],
      customerId: "123-456-7890",
      partialFailure: true,
    };

    await expect(
      createUploadClickConversionActions(client, input)
    ).resolves.toStrictEqual({
      mutateOperationResponses: [],
      requestId: "req",
    });
    expect(client.mutate).toHaveBeenCalledExactlyOnceWith({
      customerId: "1234567890",
      operations: [
        {
          conversionActionOperation: {
            create: {
              category: "DEFAULT",
              name: "Imported donations",
              status: "ENABLED",
              type: "UPLOAD_CLICKS",
            },
          },
        },
      ],
      partialFailure: true,
      validateOnly: true,
    });

    await expect(
      createUploadClickConversionActions(client, {
        ...input,
        mode: "execute",
      })
    ).rejects.toThrow("conversion-goal baseline checks");
    expect(client.mutate).toHaveBeenCalledOnce();
  });

  it("queries and normalizes conversion actions", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>(),
      search: vi.fn<GoogleAdsClient["search"]>().mockResolvedValue({
        requestId: "req",
        rows: GOLDEN_CONVERSION_ACTION_ROWS,
      }),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };

    await expect(
      getConversionActions(client, {
        customerId: "1234567890",
        status: "ENABLED",
      })
    ).resolves.toStrictEqual([
      {
        alwaysUseDefaultValue: false,
        attributionModel: "UNKNOWN",
        category: "PURCHASE",
        clickThroughLookbackWindowDays: 90,
        countingType: "MANY_PER_CLICK",
        dataDrivenModelStatus: "AVAILABLE",
        defaultCurrencyCode: "USD",
        defaultValue: 25.5,
        googleAnalytics4Settings: {
          eventName: "donation_completed",
          propertyId: "123456789",
          propertyName: "Example GA4",
        },
        id: "111",
        includeInConversionsMetric: true,
        lastConversionDate: null,
        lastReceivedRequestDateTime: null,
        name: "Example - GA4 donation_completed",
        origin: "WEBSITE",
        ownerCustomer: "customers/1234567890",
        primaryForGoal: true,
        resourceName: "customers/1234567890/conversionActions/111",
        status: "ENABLED",
        type: "GOOGLE_ANALYTICS_4_CUSTOM",
        viewThroughLookbackWindowDays: 1,
      },
      {
        alwaysUseDefaultValue: false,
        attributionModel: "UNKNOWN",
        category: "DEFAULT",
        clickThroughLookbackWindowDays: 90,
        countingType: "MANY_PER_CLICK",
        dataDrivenModelStatus: "AVAILABLE",
        defaultCurrencyCode: "USD",
        defaultValue: 1,
        googleAnalytics4Settings: {
          eventName: "join_group",
          propertyId: "123456789",
          propertyName: "Example GA4",
        },
        id: "222",
        includeInConversionsMetric: false,
        lastConversionDate: null,
        lastReceivedRequestDateTime: null,
        name: "Example - GA4 join_group",
        origin: "WEBSITE",
        ownerCustomer: "customers/1234567890",
        primaryForGoal: true,
        resourceName: "customers/1234567890/conversionActions/222",
        status: "HIDDEN",
        type: "GOOGLE_ANALYTICS_4_CUSTOM",
        viewThroughLookbackWindowDays: 1,
      },
      {
        alwaysUseDefaultValue: true,
        attributionModel: "GOOGLE_ADS_LAST_CLICK",
        category: "SIGNUP",
        clickThroughLookbackWindowDays: 30,
        countingType: "ONE_PER_CLICK",
        dataDrivenModelStatus: "AVAILABLE",
        defaultCurrencyCode: "USD",
        defaultValue: 1,
        googleAnalytics4Settings: null,
        id: "333",
        includeInConversionsMetric: true,
        lastConversionDate: "2026-09-24",
        lastReceivedRequestDateTime: "2026-09-25 08:15:00",
        name: "Example - Sign-up",
        origin: "WEBSITE",
        ownerCustomer: "customers/1234567890",
        primaryForGoal: true,
        resourceName: "customers/1234567890/conversionActions/333",
        status: "REMOVED",
        type: "WEBPAGE",
        viewThroughLookbackWindowDays: 1,
      },
    ]);

    const query = client.search.mock.calls[0]?.[0].query ?? "";
    expect(query).toContain("WHERE conversion_action.status = 'ENABLED'");
    for (const field of [
      "conversion_action.origin",
      "conversion_action.include_in_conversions_metric",
      "conversion_action.attribution_model_settings.attribution_model",
      "conversion_action.attribution_model_settings.data_driven_model_status",
      "conversion_action.value_settings.default_value",
      "conversion_action.value_settings.always_use_default_value",
      "conversion_action.value_settings.default_currency_code",
      "conversion_action.click_through_lookback_window_days",
      "conversion_action.view_through_lookback_window_days",
      "conversion_action.owner_customer",
      "conversion_action.google_analytics_4_settings.property_id",
      "conversion_action.google_analytics_4_settings.property_name",
      "conversion_action.google_analytics_4_settings.event_name",
      "metrics.conversion_last_conversion_date",
      "metrics.conversion_last_received_request_date_time",
    ]) {
      expect(query).toContain(field);
    }
    expect(query).not.toContain("tag_snippets");
  });

  it("selects tag snippets and removed actions only on request", async () => {
    const search = vi.fn<GoogleAdsClient["search"]>().mockResolvedValue({
      requestId: "req",
      rows: [
        {
          conversionAction: {
            id: "444",
            name: "Tagged",
            tagSnippets: [{ type: "WEBPAGE", pageFormat: "HTML" }],
          },
        },
      ],
    });
    const client = { search } as unknown as GoogleAdsClient;

    const [action] = await getConversionActions(client, {
      customerId: "1234567890",
      includeRemoved: true,
      includeTagSnippets: true,
    });
    expect(action?.tagSnippets).toStrictEqual([
      { pageFormat: "HTML", type: "WEBPAGE" },
    ]);
    const query = search.mock.calls[0]?.[0].query ?? "";
    expect(query).toContain("conversion_action.tag_snippets");
    expect(query).not.toContain("WHERE");

    await getConversionActions(client, { customerId: "1234567890" });
    const defaultQuery = search.mock.calls[1]?.[0].query ?? "";
    expect(defaultQuery).toContain("conversion_action.status != 'REMOVED'");
    expect(defaultQuery).not.toContain("tag_snippets");
  });

  it("reads goal campaign configs, custom goals, tracking setting, and product links", async () => {
    const search = vi
      .fn<GoogleAdsClient["search"]>()
      .mockResolvedValueOnce({
        requestId: "req-1",
        rows: [
          {
            campaign: { id: "333", name: "Search", status: "ENABLED" },
            conversionGoalCampaignConfig: {
              customConversionGoal:
                "customers/1234567890/customConversionGoals/55",
              goalConfigLevel: "CAMPAIGN",
              resourceName:
                "customers/1234567890/conversionGoalCampaignConfigs/333",
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "req-2",
        rows: [
          {
            customConversionGoal: {
              conversionActions: ["customers/1234567890/conversionActions/111"],
              id: "55",
              name: "Qualified leads",
              resourceName: "customers/1234567890/customConversionGoals/55",
              status: "ENABLED",
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "req-3",
        rows: [
          {
            customer: {
              conversionTrackingSetting: {
                conversionTrackingId: "987654321",
                conversionTrackingStatus: "CONVERSION_TRACKING_MANAGED_BY_SELF",
                googleAdsConversionCustomer: "customers/1234567890",
              },
              currencyCode: "USD",
              id: "1234567890",
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "req-4",
        rows: [
          {
            productLink: {
              productLinkId: "777",
              resourceName: "customers/1234567890/productLinks/777",
              type: "UNKNOWN",
            },
          },
        ],
      });
    const client = { search } as unknown as GoogleAdsClient;

    await expect(
      getConversionGoalCampaignConfigs(client, {
        campaignId: "333",
        customerId: "1234567890",
      })
    ).resolves.toStrictEqual([
      {
        campaignId: "333",
        campaignName: "Search",
        campaignStatus: "ENABLED",
        customConversionGoal: "customers/1234567890/customConversionGoals/55",
        goalConfigLevel: "CAMPAIGN",
        resourceName: "customers/1234567890/conversionGoalCampaignConfigs/333",
      },
    ]);
    await expect(
      getCustomConversionGoals(client, { customerId: "1234567890" })
    ).resolves.toStrictEqual([
      {
        conversionActions: ["customers/1234567890/conversionActions/111"],
        id: "55",
        name: "Qualified leads",
        resourceName: "customers/1234567890/customConversionGoals/55",
        status: "ENABLED",
      },
    ]);
    // Omitted proto3 booleans (auto tagging, customer data terms, enhanced
    // conversions for leads) must read as false, never unknown.
    await expect(
      getConversionTrackingSetting(client, { customerId: "1234567890" })
    ).resolves.toStrictEqual({
      acceptedCustomerDataTerms: false,
      autoTaggingEnabled: false,
      conversionTrackingId: "987654321",
      conversionTrackingStatus: "CONVERSION_TRACKING_MANAGED_BY_SELF",
      crossAccountConversionTrackingId: null,
      currencyCode: "USD",
      customerId: "1234567890",
      enhancedConversionsForLeadsEnabled: false,
      googleAdsConversionCustomer: "customers/1234567890",
    });
    await expect(
      getProductLinks(client, { customerId: "1234567890" })
    ).resolves.toStrictEqual([
      {
        productLinkId: "777",
        resourceName: "customers/1234567890/productLinks/777",
        type: "UNKNOWN",
      },
    ]);

    const queries = search.mock.calls.map(([request]) => request.query);
    expect(queries[0]).toContain("FROM conversion_goal_campaign_config");
    expect(queries[0]).toContain("AND campaign.id = 333");
    expect(queries[1]).toContain("custom_conversion_goal.conversion_actions");
    expect(queries[2]).toContain(
      "customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled"
    );
    expect(queries[2]).toContain("customer.currency_code");
    expect(queries[3]).toContain("FROM product_link");
  });

  it("normalizes omitted custom-goal actions and snake-case tracking booleans", () => {
    expect(
      normalizeConversionTrackingSettingRow({
        customer: {
          auto_tagging_enabled: true,
          conversion_tracking_setting: {
            accepted_customer_data_terms: "true",
            enhanced_conversions_for_leads_enabled: true,
          },
          id: 1_234_567_890,
        },
      })
    ).toMatchObject({
      acceptedCustomerDataTerms: true,
      autoTaggingEnabled: true,
      conversionTrackingStatus: "UNKNOWN",
      customerId: "1234567890",
      enhancedConversionsForLeadsEnabled: true,
    });
  });

  it("rejects a tracking-setting read that returns no customer row", async () => {
    const client = {
      search: vi
        .fn<GoogleAdsClient["search"]>()
        .mockResolvedValue({ requestId: "req", rows: [] }),
    } as unknown as GoogleAdsClient;

    await expect(
      getConversionTrackingSetting(client, { customerId: "1234567890" })
    ).rejects.toThrow("no customer row");
  });

  it("derives GA4 linkage from GA4-imported conversion actions", () => {
    const actions = GOLDEN_CONVERSION_ACTION_ROWS.map((row) =>
      normalizeConversionActionRow(row)
    );
    expect(summarizeGa4Properties(actions)).toStrictEqual([
      {
        conversionActionCount: 2,
        enabledConversionActionCount: 1,
        propertyId: "123456789",
        propertyName: "Example GA4",
      },
    ]);
  });

  it("audits conversion tracking read-only and derives every flag", async () => {
    const search = vi.fn<GoogleAdsClient["search"]>(async ({ query }) => {
      const rows = AUDIT_ROWS.find(([marker]) => query.includes(marker))?.[1];
      if (!rows) {
        throw new Error(`Unexpected query: ${query}`);
      }
      return { requestId: "req", rows };
    });
    const mutate = vi.fn<GoogleAdsClient["mutate"]>();
    const client = { mutate, search } as unknown as GoogleAdsClient;

    const audit = await getConversionTrackingAudit(client, {
      adGrants: true,
      customerId: "1234567890",
      dateRange: { days: 30 },
      referenceDate: "2026-09-27",
    });

    expect(mutate).not.toHaveBeenCalled();
    expect(audit.monthlyConversions).toStrictEqual([
      { conversions: 0, month: "2026-06-01" },
      { conversions: 0.5, month: "2026-07-01" },
      { conversions: 3, month: "2026-08-01" },
    ]);
    expect(audit.ga4Properties).toHaveLength(1);
    expect(audit.conversionsByAction).toStrictEqual([
      {
        allConversions: 18.5,
        category: "DEFAULT",
        conversionActionName: "Example - GA4 engaged_content",
        conversionActionResourceName:
          "customers/1234567890/conversionActions/555",
        conversions: 0,
        conversionsValue: 0,
      },
    ]);
    expect(
      Object.fromEntries(
        audit.flags.map(({ code, severity, subjects }) => [
          code,
          { severity, subjects },
        ])
      )
    ).toStrictEqual({
      biddable_goal_without_enabled_primary_action: {
        severity: "warning",
        subjects: ["SIGNUP~WEBSITE"],
      },
      inactive_action_still_primary: {
        severity: "warning",
        subjects: [
          "Example - GA4 join_group (HIDDEN)",
          "Example - Sign-up (REMOVED)",
        ],
      },
      month_below_minimum_conversions: {
        severity: "error",
        subjects: ["2026-06", "2026-07"],
      },
      non_conversion_bidding: {
        severity: "warning",
        subjects: ["Brand (TARGET_SPEND)"],
      },
      primary_action_never_converted: {
        severity: "warning",
        subjects: ["Example - GA4 donation_completed"],
      },
      secondary_category_counts_in_conversions: {
        severity: "warning",
        subjects: ["Example - GA4 benefits_tool (ENGAGEMENT)"],
      },
    });

    const queries = search.mock.calls.map(([request]) => request.query);
    expect(
      queries.some(
        (query) =>
          query.includes("FROM conversion_action") && !query.includes("WHERE")
      )
    ).toBeTruthy();
    expect(queries).toContainEqual(
      expect.stringContaining(
        "segments.date BETWEEN '2026-06-01' AND '2026-08-31'"
      )
    );
  });

  it("skips Ad Grants bidding flags for standard accounts", async () => {
    const search = vi.fn<GoogleAdsClient["search"]>(async ({ query }) => ({
      requestId: "req",
      rows: AUDIT_ROWS.find(([marker]) => query.includes(marker))?.[1] ?? [],
    }));
    const audit = await getConversionTrackingAudit(
      { search } as unknown as GoogleAdsClient,
      {
        customerId: "1234567890",
        dateRange: { since: "2026-09-01", until: "2026-09-26" },
        months: 1,
        referenceDate: "2026-09-27",
      }
    );

    expect(audit.flags.map(({ code }) => code)).not.toContain(
      "non_conversion_bidding"
    );
    expect(audit.monthlyConversions).toStrictEqual([
      { conversions: 3, month: "2026-08-01" },
    ]);
    await expect(
      getConversionTrackingAudit({ search } as unknown as GoogleAdsClient, {
        customerId: "1234567890",
        dateRange: { days: 30 },
        months: 0,
      })
    ).rejects.toThrow("months must be an integer");
    await expect(
      getConversionTrackingAudit({ search } as unknown as GoogleAdsClient, {
        customerId: "1234567890",
        dateRange: { days: 30 },
        referenceDate: "2026-13-45",
      })
    ).rejects.toThrow("referenceDate must be a valid YYYY-MM-DD date");
  });

  it("paginates conversion action reads", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>(),
      search: vi
        .fn<GoogleAdsClient["search"]>()
        .mockResolvedValueOnce({
          nextPageToken: "page-2",
          requestId: "req-1",
          rows: [
            {
              conversionAction: {
                id: "111",
                name: "First",
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          requestId: "req-2",
          rows: [
            {
              conversionAction: {
                id: "222",
                name: "Second",
              },
            },
          ],
        }),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };

    await expect(
      getConversionActions(client, { customerId: "1234567890" })
    ).resolves.toStrictEqual([
      expect.objectContaining({ id: "111", name: "First" }),
      expect.objectContaining({ id: "222", name: "Second" }),
    ]);

    expect(client.search).toHaveBeenNthCalledWith(2, {
      customerId: "1234567890",
      pageToken: "page-2",
      query: expect.stringContaining("conversion_action.status != 'REMOVED'"),
    });
  });

  it("queries customer and campaign conversion goals", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>(),
      search: vi
        .fn<GoogleAdsClient["search"]>()
        .mockResolvedValueOnce({
          requestId: "req-1",
          rows: [
            {
              customerConversionGoal: {
                biddable: true,
                category: "PURCHASE",
                origin: "WEBSITE",
                resourceName:
                  "customers/1234567890/customerConversionGoals/PURCHASE~WEBSITE",
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          requestId: "req-2",
          rows: [
            {
              campaign: { id: "333", name: "Search" },
              campaignConversionGoal: {
                biddable: false,
                category: "LEAD",
                origin: "WEBSITE",
                resourceName:
                  "customers/1234567890/campaignConversionGoals/333~LEAD~WEBSITE",
              },
            },
          ],
        }),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };

    await expect(
      getCustomerConversionGoals(client, { customerId: "1234567890" })
    ).resolves.toStrictEqual([
      {
        biddable: true,
        campaignId: null,
        campaignName: null,
        category: "PURCHASE",
        origin: "WEBSITE",
        resourceName:
          "customers/1234567890/customerConversionGoals/PURCHASE~WEBSITE",
        scope: "customer",
      },
    ]);

    await expect(
      getCampaignConversionGoals(client, {
        campaignId: "333",
        customerId: "1234567890",
      })
    ).resolves.toStrictEqual([
      {
        biddable: false,
        campaignId: "333",
        campaignName: "Search",
        category: "LEAD",
        origin: "WEBSITE",
        resourceName:
          "customers/1234567890/campaignConversionGoals/333~LEAD~WEBSITE",
        scope: "campaign",
      },
    ]);

    expect(client.search).toHaveBeenNthCalledWith(1, {
      customerId: "1234567890",
      query: expect.stringContaining("FROM customer_conversion_goal"),
    });
    expect(client.search).toHaveBeenNthCalledWith(2, {
      customerId: "1234567890",
      query: expect.stringContaining("WHERE campaign.id = 333"),
    });
  });

  it("builds conversion action update operations with exact masks", () => {
    expect(
      buildUpdateConversionActionOperations({
        conversionActions: [
          {
            alwaysUseDefaultValue: true,
            attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
            category: "SIGNUP",
            clickThroughLookbackWindowDays: 60,
            conversionActionId: "111",
            countingType: "ONE_PER_CLICK",
            defaultCurrencyCode: "USD",
            defaultValue: 12.5,
            name: "Lead",
            primaryForGoal: true,
            status: "ENABLED",
            viewThroughLookbackWindowDays: 7,
          },
        ],
        customerId: "123-456-7890",
      })
    ).toStrictEqual([
      {
        conversionActionOperation: {
          update: {
            attributionModelSettings: {
              attributionModel: "GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN",
            },
            category: "SIGNUP",
            clickThroughLookbackWindowDays: 60,
            countingType: "ONE_PER_CLICK",
            name: "Lead",
            primaryForGoal: true,
            resourceName: "customers/1234567890/conversionActions/111",
            status: "ENABLED",
            valueSettings: {
              alwaysUseDefaultValue: true,
              defaultCurrencyCode: "USD",
              defaultValue: 12.5,
            },
            viewThroughLookbackWindowDays: 7,
          },
          updateMask:
            "name,status,category,primary_for_goal,counting_type,value_settings.default_value,value_settings.default_currency_code,value_settings.always_use_default_value,click_through_lookback_window_days,view_through_lookback_window_days,attribution_model_settings.attribution_model",
        },
      },
    ]);
  });

  it("builds customer and campaign conversion goal biddable updates", () => {
    expect(
      buildUpdateConversionGoalOperations({
        conversionGoals: [
          {
            biddable: false,
            category: "PURCHASE",
            origin: "WEBSITE",
            scope: "customer",
          },
          {
            biddable: true,
            campaignId: "333",
            category: "LEAD",
            origin: "WEBSITE",
            scope: "campaign",
          },
        ],
        customerId: "1234567890",
      })
    ).toStrictEqual([
      {
        customerConversionGoalOperation: {
          update: {
            biddable: false,
            resourceName:
              "customers/1234567890/customerConversionGoals/PURCHASE~WEBSITE",
          },
          updateMask: "biddable",
        },
      },
      {
        campaignConversionGoalOperation: {
          update: {
            biddable: true,
            resourceName:
              "customers/1234567890/campaignConversionGoals/333~LEAD~WEBSITE",
          },
          updateMask: "biddable",
        },
      },
    ]);
  });

  it("rejects unsafe or ambiguous conversion action updates locally", () => {
    expect(() =>
      buildUpdateConversionActionOperations({
        conversionActions: [],
        customerId: "1234567890",
      })
    ).toThrow("At least one conversion action update");

    expect(() =>
      buildUpdateConversionActionOperations({
        conversionActions: [
          { conversionActionId: "111", status: "ENABLED" },
          { conversionActionId: "111", primaryForGoal: false },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate conversionActionId");

    expect(() =>
      buildUpdateConversionActionOperations({
        conversionActions: [{ conversionActionId: "bad", status: "ENABLED" }],
        customerId: "1234567890",
      })
    ).toThrow("conversionActionId");

    expect(() =>
      buildUpdateConversionActionOperations({
        conversionActions: [{ conversionActionId: "111" }],
        customerId: "1234567890",
      })
    ).toThrow("At least one update field");

    expect(() =>
      buildUpdateConversionActionOperations({
        conversionActions: [
          {
            conversionActionId: "111",
            defaultValue: -1,
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("defaultValue");
  });

  it("rejects invalid conversion goal dimensions and duplicates", () => {
    expect(() =>
      buildUpdateConversionGoalOperations({
        conversionGoals: [],
        customerId: "1234567890",
      })
    ).toThrow("At least one conversion goal update");

    expect(() =>
      buildUpdateConversionGoalOperations({
        conversionGoals: [
          {
            biddable: true,
            category: "purchase",
            origin: "WEBSITE",
            scope: "customer",
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("category");

    expect(() =>
      buildUpdateConversionGoalOperations({
        conversionGoals: [
          {
            biddable: true,
            campaignId: "bad",
            category: "PURCHASE",
            origin: "WEBSITE",
            scope: "campaign",
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("campaignId");

    expect(() =>
      buildUpdateConversionGoalOperations({
        conversionGoals: [
          {
            biddable: true,
            category: "PURCHASE",
            origin: "WEBSITE",
            scope: "customer",
          },
          {
            biddable: false,
            category: "PURCHASE",
            origin: "WEBSITE",
            scope: "customer",
          },
        ],
        customerId: "1234567890",
      })
    ).toThrow("duplicate conversion goal");
  });

  it("only allows validate-only conversion mutations until apply guardrails are implemented", async () => {
    const client = {
      mutate: vi.fn<GoogleAdsClient["mutate"]>().mockResolvedValue({
        mutateOperationResponses: [],
        requestId: "req",
      }),
      search: vi.fn<GoogleAdsClient["search"]>(),
      searchStream: vi.fn<GoogleAdsClient["searchStream"]>(),
    };

    await updateConversionActions(client, {
      conversionActions: [{ conversionActionId: "111", primaryForGoal: false }],
      customerId: "1234567890",
      partialFailure: true,
    });

    expect(client.mutate).toHaveBeenLastCalledWith({
      customerId: "1234567890",
      operations: [
        {
          conversionActionOperation: {
            update: {
              primaryForGoal: false,
              resourceName: "customers/1234567890/conversionActions/111",
            },
            updateMask: "primary_for_goal",
          },
        },
      ],
      partialFailure: true,
      validateOnly: true,
    });

    await expect(
      updateConversionGoals(client, {
        conversionGoals: [
          {
            biddable: false,
            category: "PURCHASE",
            origin: "WEBSITE",
            scope: "customer",
          },
        ],
        customerId: "1234567890",
        mode: "execute",
      })
    ).rejects.toThrow("conversion-goal baseline");

    expect(client.mutate).toHaveBeenCalledOnce();
  });

  it("normalizes snake-case rows", () => {
    expect(
      normalizeConversionActionRow({
        conversion_action: {
          counting_type: "ONE_PER_CLICK",
          id: 111,
          primary_for_goal: "false",
          resource_name: "customers/1234567890/conversionActions/111",
          value_settings: { default_value: 0 },
        },
      })
    ).toMatchObject({
      countingType: "ONE_PER_CLICK",
      defaultValue: 0,
      id: "111",
      primaryForGoal: false,
      resourceName: "customers/1234567890/conversionActions/111",
    });

    expect(
      normalizeCustomerConversionGoalRow({
        customer_conversion_goal: {
          biddable: "true",
          category: "PURCHASE",
          origin: "WEBSITE",
          resource_name:
            "customers/1234567890/customerConversionGoals/PURCHASE~WEBSITE",
        },
      })
    ).toMatchObject({
      biddable: true,
      scope: "customer",
    });

    expect(
      normalizeCampaignConversionGoalRow({
        campaign: { id: 333 },
        campaign_conversion_goal: {
          category: "LEAD",
          origin: "WEBSITE",
        },
      })
    ).toMatchObject({
      campaignId: "333",
      campaignName: null,
      scope: "campaign",
    });
  });
});

const GOLDEN_CONVERSION_ACTION_ROWS = [
  {
    conversionAction: {
      attributionModelSettings: {
        attributionModel: "UNKNOWN",
        dataDrivenModelStatus: "AVAILABLE",
      },
      category: "PURCHASE",
      clickThroughLookbackWindowDays: "90",
      countingType: "MANY_PER_CLICK",
      googleAnalytics4Settings: {
        eventName: "donation_completed",
        propertyId: "123456789",
        propertyName: "Example GA4",
      },
      id: "111",
      includeInConversionsMetric: true,
      name: "Example - GA4 donation_completed",
      origin: "WEBSITE",
      ownerCustomer: "customers/1234567890",
      primaryForGoal: true,
      resourceName: "customers/1234567890/conversionActions/111",
      status: "ENABLED",
      type: "GOOGLE_ANALYTICS_4_CUSTOM",
      valueSettings: { defaultCurrencyCode: "USD", defaultValue: "25.5" },
      viewThroughLookbackWindowDays: "1",
    },
    // Google Ads returns the Unix epoch in account time for "never received".
    metrics: { conversionLastReceivedRequestDateTime: "1969-12-31 16:00:00" },
  },
  {
    conversionAction: {
      attributionModelSettings: {
        attributionModel: "UNKNOWN",
        dataDrivenModelStatus: "AVAILABLE",
      },
      category: "DEFAULT",
      clickThroughLookbackWindowDays: "90",
      countingType: "MANY_PER_CLICK",
      googleAnalytics4Settings: {
        eventName: "join_group",
        propertyId: "123456789",
        propertyName: "Example GA4",
      },
      id: "222",
      name: "Example - GA4 join_group",
      origin: "WEBSITE",
      ownerCustomer: "customers/1234567890",
      primaryForGoal: true,
      resourceName: "customers/1234567890/conversionActions/222",
      status: "HIDDEN",
      type: "GOOGLE_ANALYTICS_4_CUSTOM",
      valueSettings: {
        alwaysUseDefaultValue: false,
        defaultCurrencyCode: "USD",
        defaultValue: 1,
      },
      viewThroughLookbackWindowDays: "1",
    },
    metrics: { conversionLastReceivedRequestDateTime: "1969-12-31 16:00:00" },
  },
  {
    conversionAction: {
      attributionModelSettings: {
        attributionModel: "GOOGLE_ADS_LAST_CLICK",
        dataDrivenModelStatus: "AVAILABLE",
      },
      category: "SIGNUP",
      clickThroughLookbackWindowDays: "30",
      countingType: "ONE_PER_CLICK",
      id: "333",
      includeInConversionsMetric: true,
      name: "Example - Sign-up",
      origin: "WEBSITE",
      ownerCustomer: "customers/1234567890",
      primaryForGoal: true,
      resourceName: "customers/1234567890/conversionActions/333",
      status: "REMOVED",
      type: "WEBPAGE",
      valueSettings: {
        alwaysUseDefaultValue: true,
        defaultCurrencyCode: "USD",
        defaultValue: 1,
      },
      viewThroughLookbackWindowDays: "1",
    },
    metrics: {
      conversionLastConversionDate: "2026-09-24",
      conversionLastReceivedRequestDateTime: "2026-09-25 08:15:00",
    },
  },
];

const AUDIT_ROWS: [string, Record<string, unknown>[]][] = [
  [
    "FROM conversion_action",
    [
      ...GOLDEN_CONVERSION_ACTION_ROWS,
      {
        conversionAction: {
          category: "ENGAGEMENT",
          googleAnalytics4Settings: { propertyId: "123456789" },
          id: "444",
          includeInConversionsMetric: true,
          name: "Example - GA4 benefits_tool",
          origin: "WEBSITE",
          primaryForGoal: true,
          status: "ENABLED",
        },
        metrics: { conversionLastConversionDate: "2026-09-20" },
      },
      {
        conversionAction: {
          category: "DEFAULT",
          id: "555",
          name: "Example - GA4 engaged_content",
          origin: "WEBSITE",
          primaryForGoal: false,
          status: "ENABLED",
        },
      },
    ],
  ],
  [
    "FROM customer_conversion_goal",
    [
      {
        customerConversionGoal: {
          biddable: true,
          category: "PURCHASE",
          origin: "WEBSITE",
        },
      },
      {
        customerConversionGoal: {
          biddable: true,
          category: "SIGNUP",
          origin: "WEBSITE",
        },
      },
      {
        customerConversionGoal: { category: "DEFAULT", origin: "WEBSITE" },
      },
    ],
  ],
  ["FROM campaign_conversion_goal", []],
  [
    "FROM conversion_goal_campaign_config",
    [
      {
        campaign: { id: "333", name: "Brand", status: "ENABLED" },
        conversionGoalCampaignConfig: { goalConfigLevel: "CUSTOMER" },
      },
    ],
  ],
  ["FROM custom_conversion_goal", []],
  [
    "customer.conversion_tracking_setting",
    [
      {
        customer: {
          autoTaggingEnabled: true,
          conversionTrackingSetting: {
            conversionTrackingStatus: "CONVERSION_TRACKING_MANAGED_BY_SELF",
          },
          id: "1234567890",
        },
      },
    ],
  ],
  [
    "FROM product_link",
    [{ productLink: { productLinkId: "777", type: "UNKNOWN" } }],
  ],
  [
    "segments.conversion_action_name",
    [
      {
        metrics: { allConversions: 18.5, conversions: 0 },
        segments: {
          conversionAction: "customers/1234567890/conversionActions/555",
          conversionActionCategory: "DEFAULT",
          conversionActionName: "Example - GA4 engaged_content",
        },
      },
    ],
  ],
  [
    "segments.month",
    [
      { metrics: { conversions: 0.5 }, segments: { month: "2026-07-01" } },
      { metrics: { conversions: 3 }, segments: { month: "2026-08-01" } },
    ],
  ],
  [
    "campaign.bidding_strategy_type",
    [
      {
        campaign: {
          biddingStrategyType: "TARGET_SPEND",
          id: "333",
          name: "Brand",
        },
      },
      {
        campaign: {
          biddingStrategyType: "MAXIMIZE_CONVERSIONS",
          id: "444",
          name: "Programs",
        },
      },
    ],
  ],
];
