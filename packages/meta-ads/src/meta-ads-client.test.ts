/* oxlint-disable vitest/require-mock-type-parameters -- Legacy workflow mocks are inferred from their fetch fixtures. */

import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { classifyMetaCodeModeError } from "./code-mode.js";
import {
  buildMetaPostCampaignPlan,
  createMetaAdsClient,
  extractAdPreviewUrl,
  MetaAdsApiError,
} from "./index.js";
import type {
  MetaAdCreativeAssetFeedSpec,
  MetaAdsActionAttributionWindow,
} from "./index.js";

/** A one-post campaign plan with the given campaign and post fields. */
function postCampaign(fields: object = {}, post: object = {}) {
  return buildMetaPostCampaignPlan({
    endTime: "2026-12-02T23:59:00-08:00",
    lifetimeBudget: 50,
    name: "Spring",
    pageId: "page-1",
    posts: [{ postId: "page-1_post-1", ...post }],
    ...fields,
  });
}

describe(createMetaAdsClient, () => {
  // The v25.0 insights reference; the v26.0 and v27.0 changelogs, re-read
  // 2026-12-15 (#3159), change no attribution window.
  it("matches Meta's action attribution windows exactly (v25.0 reference, unchanged through v27.0)", () => {
    expectTypeOf<MetaAdsActionAttributionWindow>().toEqualTypeOf<
      | "1d_view"
      | "7d_view"
      | "28d_view"
      | "1d_click"
      | "7d_click"
      | "28d_click"
      | "1d_ev"
      | "dda"
      | "default"
      | "7d_view_first_conversion"
      | "28d_view_first_conversion"
      | "7d_view_all_conversions"
      | "28d_view_all_conversions"
      | "skan_view"
      | "skan_click"
      | "skan_click_second_postback"
      | "skan_view_second_postback"
      | "skan_click_third_postback"
      | "skan_view_third_postback"
    >();
  });

  it("fetches ad set insights with time range and campaign filters", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          id: "103",
          account_id: "123",
          status: "ACTIVE",
          effective_status: "ACTIVE",
        })
      )
      .mockResolvedValue(
        Response.json({
          data: [
            {
              adset_id: "adset-1",
              adset_name: "Boosted Posts",
              campaign_id: "103",
              impressions: "1000",
              spend: "42.00",
            },
          ],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    const result = await client.getInsights({
      campaignId: "103",
      level: "adset",
      since: "2026-03-31",
      until: "2026-04-01",
    });

    expect(result).toHaveLength(1);
    const requestUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/insights");
    expect(requestUrl.searchParams.get("access_token")).toBe("token");
    expect(requestUrl.searchParams.get("level")).toBe("adset");
    expect(requestUrl.searchParams.get("fields")).toContain(
      "video_thruplay_watched_actions"
    );
    expect(
      JSON.parse(requestUrl.searchParams.get("time_range") ?? "{}")
    ).toStrictEqual({
      since: "2026-03-31",
      until: "2026-04-01",
    });
    expect(requestUrl.searchParams.get("filtering")).toContain("103");
  });

  it.each([{ adId: "1/2" }, { adSetId: "0" }, { campaignId: "" }])(
    "rejects invalid insight filters %j before any lookup",
    async (invalid) => {
      const transport = vi.fn<typeof fetch>();
      const client = createMetaAdsClient({
        accessToken: "synthetic",
        adAccountId: "act_123",
        fetch: transport,
      });
      await expect(
        client.getInsights({
          ...invalid,
          level: "ad",
          since: "2026-12-08",
          until: "2026-12-09",
        })
      ).rejects.toThrow("Invalid insights filter id");
      expect(transport).not.toHaveBeenCalled();
    }
  );

  it.each([
    [5000, false, false],
    [5000, true, true],
    [5580, false, true],
  ] as const)(
    "reports the insights cap for %i rows and continuation=%s",
    async (size, next, truncated) => {
      const client = createMetaAdsClient({
        accessToken: "synthetic",
        adAccountId: "act_123",
        fetch: async () =>
          Response.json({
            data: Array.from({ length: size }, () => ({
              ad_id: "101",
              date_start: "2026-12-09",
              date_stop: "2026-12-09",
            })),
            ...(next
              ? {
                  paging: {
                    next: "https://graph.facebook.com/v27.0/act_123/insights?after=private",
                  },
                }
              : {}),
          }),
      });
      const request = {
        level: "ad",
        time_increment: 1,
        since: "2026-12-01",
        until: "2026-12-31",
      } as const;
      const page = await client.getInsights({
        ...request,
        includePagination: true,
      });
      expect(page).toMatchObject({ limit: 5000, rowCount: 5000, truncated });
      expect(page.rows).toHaveLength(5000);
      // A caller using the array API must never get a partial total.
      const legacy = await client
        .getInsights(request)
        .then((rows) => String(rows.length), String);
      expect(legacy).toMatch(truncated ? /exceeded 5000 rows/u : /^5000$/u);
    }
  );

  it("rejects a different ad on a default-field insights row in the same account", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          id: "101",
          account_id: "123",
          campaign_id: "103",
          adset_id: "111",
          status: "ACTIVE",
          effective_status: "ACTIVE",
          creative: { id: "112" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              account_id: "123",
              ad_id: "102",
              adset_id: "111",
              campaign_id: "103",
            },
          ],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "synthetic",
      adAccountId: "act_123",
      fetch: fetchMock,
    });
    await expect(
      client.getInsights({
        adId: "101",
        level: "ad",
        since: "2026-12-08",
        until: "2026-12-09",
      })
    ).rejects.toThrow("invalid response for insights");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects a daily default-field response from another account", async () => {
    const client = createMetaAdsClient({
      accessToken: "synthetic",
      adAccountId: "act_123",
      fetch: async () =>
        Response.json({
          data: [
            {
              account_id: "456",
              campaign_id: "100",
              date_start: "2026-12-09",
              date_stop: "2026-12-09",
            },
          ],
        }),
    });
    await expect(
      client.getInsights({
        level: "campaign",
        time_increment: 1,
        since: "2026-12-08",
        until: "2026-12-09",
      })
    ).rejects.toThrow("invalid response for insights");
  });

  it("fetches segmented insights with breakdown presets", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            ad_id: "ad-1",
            age: "25-34",
            gender: "female",
            impressions: "100",
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getInsights({
        breakdownPreset: "age-gender",
        level: "ad",
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).resolves.toStrictEqual([
      { ad_id: "ad-1", age: "25-34", gender: "female", impressions: "100" },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/insights");
    expect(requestUrl.searchParams.get("breakdowns")).toBe("age,gender");
    expect(requestUrl.searchParams.has("action_breakdowns")).toBeFalsy();
  });

  it("fetches action-segmented insights with action breakdown presets", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            actions: [{ action_type: "link_click", value: "10" }],
            ad_id: "ad-1",
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.getInsights({
      breakdownPreset: "action",
      level: "ad",
      since: "2026-03-31",
      until: "2026-04-01",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("action_breakdowns")).toBe(
      "action_type"
    );
    expect(requestUrl.searchParams.has("breakdowns")).toBeFalsy();
  });

  it("fetches device insights with action attribution windows", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            ad_id: "ad-1",
            device_platform: "mobile_app",
            impressions: "100",
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getInsights({
        actionAttributionWindows: ["1d_view", "7d_click"],
        breakdownPreset: "device",
        level: "ad",
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).resolves.toStrictEqual([
      {
        ad_id: "ad-1",
        device_platform: "mobile_app",
        impressions: "100",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("breakdowns")).toBe("device_platform");
    expect(
      JSON.parse(
        requestUrl.searchParams.get("action_attribution_windows") ?? "[]"
      )
    ).toStrictEqual(["1d_view", "7d_click"]);
  });

  it("applies breakdown presets to async insights jobs", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ report_run_id: "report-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createAsyncInsightsJob({
      breakdownPreset: "placement",
      level: "ad",
      since: "2026-03-31",
      until: "2026-04-01",
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("breakdowns")).toBe("publisher_platform,platform_position");
    expect(body.get("async")).toBe("true");
  });

  it("rejects mixing raw breakdowns with breakdown presets", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getInsights({
        breakdown: "publisher_platform",
        breakdownPreset: "platform",
        level: "ad",
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).rejects.toThrow(
      "Insights accepts breakdown or breakdownPreset, not both."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates async insights jobs with existing insight filters", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ report_run_id: "report-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createAsyncInsightsJob({
        breakdown: "publisher_platform",
        campaignId: "103",
        level: "ad",
        limit: 2500,
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).resolves.toStrictEqual({ report_run_id: "report-1" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/insights");
    expect(requestUrl.searchParams.get("access_token")).toBe("token");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("async")).toBe("true");
    expect(body.get("level")).toBe("ad");
    expect(body.get("limit")).toBe("2500");
    expect(body.get("fields")).toContain("quality_ranking");
    expect(body.get("breakdowns")).toBe("publisher_platform");
    expect(JSON.parse(body.get("time_range") ?? "{}")).toStrictEqual({
      since: "2026-03-31",
      until: "2026-04-01",
    });
    expect(body.get("filtering")).toContain("103");
  });

  it("polls async insights job status with per-request proof", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        async_percent_completion: 80,
        async_status: "Job Running",
        id: "report-1",
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getAsyncInsightsJob({
        accessToken: "job-token",
        appSecretProof: "job-proof",
        reportRunId: "report-1",
      })
    ).resolves.toStrictEqual({
      async_percent_completion: 80,
      async_status: "Job Running",
      id: "report-1",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/report-1");
    expect(requestUrl.searchParams.get("access_token")).toBe("job-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("job-proof");
    expect(requestUrl.searchParams.get("fields")).toContain("async_status");
    expect(requestUrl.searchParams.get("fields")).toContain("error_user_msg");
  });

  it("fetches async insights job results from the report insights edge", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              ad_id: "ad-1",
              impressions: "100",
              spend: "12.34",
            },
            {
              ad_id: "ad-2",
              impressions: "200",
              spend: "23.45",
            },
            {
              ad_id: "ad-3",
              impressions: "300",
              spend: "34.56",
            },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/report-1/insights?limit=3&after=abc",
          },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              ad_id: "ad-4",
              impressions: "400",
              spend: "45.67",
            },
          ],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getAsyncInsightsJobResults({
        accessToken: "job-token",
        appSecretProof: "job-proof",
        fields: "ad_id,impressions,spend",
        pageSize: 3,
        reportRunId: "report-1",
      })
    ).resolves.toStrictEqual([
      { ad_id: "ad-1", impressions: "100", spend: "12.34" },
      { ad_id: "ad-2", impressions: "200", spend: "23.45" },
      { ad_id: "ad-3", impressions: "300", spend: "34.56" },
      { ad_id: "ad-4", impressions: "400", spend: "45.67" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/report-1/insights");
    expect(requestUrl.searchParams.get("access_token")).toBe("job-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("job-proof");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "ad_id,impressions,spend"
    );
    expect(requestUrl.searchParams.get("limit")).toBe("3");
    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("after")).toBe("abc");
    expect(nextUrl.searchParams.get("access_token")).toBe("job-token");
    expect(nextUrl.searchParams.get("appsecret_proof")).toBe("job-proof");
  });

  it("calls fetch as a plain function, as Cloudflare Workers requires", async () => {
    // Workers' fetch throws "Illegal invocation" when its `this` is another
    // object, such as the client (#2468).
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.getInsights({
      level: "campaign",
      since: "2026-11-01",
      until: "2026-11-20",
    });

    expect(fetchMock.mock.contexts).toStrictEqual([undefined]);
  });

  it("reads validated ad account metadata with fixed fields", async () => {
    const account = {
      account_id: "123",
      account_status: 1,
      amount_spent: "12345",
      balance: "234",
      currency: "USD",
      funding_source: "payment-1",
      id: "act_123",
      name: "Patronage",
      spend_cap: "50000",
      timezone_id: 1,
      timezone_name: "America/Los_Angeles",
      timezone_offset_hours_utc: -7,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(account));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getAdAccount({
        accessToken: "account-token",
        appSecretProof: "account-proof",
      })
    ).resolves.toStrictEqual(account);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123");
    expect(requestUrl.searchParams.get("access_token")).toBe("account-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe(
      "account-proof"
    );
    expect(requestUrl.searchParams.get("fields")).toBe(
      "id,account_id,name,account_status,currency,timezone_id,timezone_name,timezone_offset_hours_utc,spend_cap,amount_spent,balance,funding_source"
    );
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  it("lists ad account activities with audit filters", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            actor_name: "Ops User",
            event_time: "2026-05-01T12:00:00+0000",
            event_type: "update_ad_run_status",
            object_id: "ad-1",
            object_type: "AD",
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listAdAccountActivities({
        accessToken: "audit-token",
        appSecretProof: "audit-proof",
        businessId: "business-1",
        category: "AD",
        fields: "event_time,event_type,object_id,actor_name",
        pageSize: 50,
        since: "2026-05-01",
        until: "2026-05-02",
      })
    ).resolves.toStrictEqual([
      {
        actor_name: "Ops User",
        event_time: "2026-05-01T12:00:00+0000",
        event_type: "update_ad_run_status",
        object_id: "ad-1",
        object_type: "AD",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/activities");
    expect(requestUrl.searchParams.get("access_token")).toBe("audit-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("audit-proof");
    expect(requestUrl.searchParams.get("business_id")).toBe("business-1");
    expect(requestUrl.searchParams.get("category")).toBe("AD");
    expect(requestUrl.searchParams.get("fields")).toBe(
      "event_time,event_type,object_id,actor_name"
    );
    expect(requestUrl.searchParams.get("limit")).toBe("50");
    expect(requestUrl.searchParams.get("since")).toBe("2026-05-01");
    expect(requestUrl.searchParams.get("until")).toBe("2026-05-02");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  it("follows paginated ad account activities while preserving proof", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { event_type: "create_campaign", object_id: "campaign-1" },
            { event_type: "update_ad_set_budget", object_id: "adset-1" },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/act_123/activities?limit=2&after=abc",
          },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ event_type: "update_ad_run_status", object_id: "ad-1" }],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      appSecretProof: "token-proof",
      fetch: fetchMock,
    });

    await expect(
      client.listAdAccountActivities({ pageSize: 2 })
    ).resolves.toStrictEqual([
      { event_type: "create_campaign", object_id: "campaign-1" },
      { event_type: "update_ad_set_budget", object_id: "adset-1" },
      { event_type: "update_ad_run_status", object_id: "ad-1" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(firstUrl.searchParams.get("limit")).toBe("2");
    expect(firstUrl.searchParams.get("fields")).toBe(
      [
        "actor_id",
        "actor_name",
        "application_id",
        "application_name",
        "date_time_in_timezone",
        "event_time",
        "event_type",
        "translated_event_type",
        "object_id",
        "object_name",
        "object_type",
        "extra_data",
      ].join(",")
    );
    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(nextUrl.searchParams.get("after")).toBe("abc");
    expect(nextUrl.searchParams.get("access_token")).toBe("token");
    expect(nextUrl.searchParams.get("appsecret_proof")).toBe("token-proof");
  });

  it("caps ad account activity results separately from page size", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { event_type: "create_campaign", object_id: "campaign-1" },
            { event_type: "update_ad_set_budget", object_id: "adset-1" },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/act_123/activities?limit=2&after=abc",
          },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ event_type: "update_ad_run_status", object_id: "ad-1" }],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listAdAccountActivities({ maxResults: 2, pageSize: 2 })
    ).resolves.toStrictEqual([
      { event_type: "create_campaign", object_id: "campaign-1" },
      { event_type: "update_ad_set_budget", object_id: "adset-1" },
    ]);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("creates automated rules with delivery rule specs", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "rule-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    const evaluationSpec = {
      evaluation_type: "SCHEDULE",
      filters: [
        {
          field: "spend",
          operator: "GREATER_THAN",
          value: 5000,
        },
      ],
    };
    const executionSpec = {
      execution_type: "PAUSE",
      execution_options: [{ field: "entity_status", value: "PAUSED" }],
    };
    const scheduleSpec = {
      schedule_type: "SEMI_HOURLY",
    };

    await expect(
      client.createAutomatedRule({
        accessToken: "rules-token",
        appSecretProof: "rules-proof",
        evaluationSpec,
        executionSpec,
        name: "Pause high spend ads",
        scheduleSpec,
        status: "ENABLED",
      })
    ).resolves.toStrictEqual({ id: "rule-1" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adrules_library");
    expect(requestUrl.searchParams.get("access_token")).toBe("rules-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("rules-proof");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("name")).toBe("Pause high spend ads");
    expect(JSON.parse(body.get("evaluation_spec") ?? "{}")).toStrictEqual(
      evaluationSpec
    );
    expect(JSON.parse(body.get("execution_spec") ?? "{}")).toStrictEqual(
      executionSpec
    );
    expect(JSON.parse(body.get("schedule_spec") ?? "{}")).toStrictEqual(
      scheduleSpec
    );
    expect(body.get("status")).toBe("ENABLED");
  });

  it("lists automated rules with exact default fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            disable_error_code: 1_870_034,
            id: "rule-1",
            name: "Pause high spend ads",
            status: "HAS_ISSUES",
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listAutomatedRules({ pageSize: 25 })
    ).resolves.toStrictEqual([
      {
        disable_error_code: 1_870_034,
        id: "rule-1",
        name: "Pause high spend ads",
        status: "HAS_ISSUES",
      },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adrules_library");
    expect(requestUrl.searchParams.get("fields")).toBe(
      [
        "id",
        "name",
        "account_id",
        "status",
        "disable_error_code",
        "created_by",
        "created_time",
        "updated_time",
        "evaluation_spec",
        "execution_spec",
        "schedule_spec",
      ].join(",")
    );
    expect(requestUrl.searchParams.get("limit")).toBe("25");
  });

  it("lists automated rules with custom fields and local result caps", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: "rule-1", name: "One" },
            { id: "rule-2", name: "Two" },
          ],
          paging: {
            next: "https://graph.facebook.com/v27.0/act_123/adrules_library?limit=2&after=abc",
          },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "rule-3", name: "Three" }],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      appSecretProof: "token-proof",
      fetch: fetchMock,
    });

    await expect(
      client.listAutomatedRules({
        fields: "id,name",
        maxResults: 2,
        pageSize: 2,
      })
    ).resolves.toStrictEqual([
      { id: "rule-1", name: "One" },
      { id: "rule-2", name: "Two" },
    ]);

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("fields")).toBe("id,name");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("token-proof");
  });

  it("updates automated rules with only changed fields", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateAutomatedRule({
        executionSpec: {
          execution_type: "NOTIFICATION",
        },
        ruleId: "rule-1",
        status: "DISABLED",
      })
    ).resolves.toStrictEqual({ success: true });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/rule-1");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...body.entries()]).toStrictEqual([
      ["execution_spec", JSON.stringify({ execution_type: "NOTIFICATION" })],
      ["status", "DISABLED"],
    ]);
  });

  it("rejects empty automated rule updates", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateAutomatedRule({ ruleId: "rule-1" })
    ).rejects.toThrow(
      "Automated rule update requires at least one field to update."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes automated rules by rule id", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.deleteAutomatedRule({
        accessToken: "rules-token",
        appSecretProof: "rules-proof",
        ruleId: "rule-1",
      })
    ).resolves.toStrictEqual({ success: true });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/rule-1");
    expect(requestUrl.searchParams.get("access_token")).toBe("rules-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("rules-proof");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("DELETE");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  it("creates ad labels on the configured ad account", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "label-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createAdLabel({
        accessToken: "label-token",
        appSecretProof: "label-proof",
        name: "taxonomy:issue:climate",
      })
    ).resolves.toStrictEqual({ id: "label-1", name: "taxonomy:issue:climate" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adlabels");
    expect(requestUrl.searchParams.get("access_token")).toBe("label-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("label-proof");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...body.entries()]).toStrictEqual([
      ["name", "taxonomy:issue:climate"],
    ]);
  });

  it("lists ad labels with exact default fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          { id: "label-1", name: "taxonomy:issue:climate" },
          { id: "label-2", name: "taxonomy:funnel:prospecting" },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.listAdLabels({ pageSize: 25 })).resolves.toStrictEqual([
      { id: "label-1", name: "taxonomy:issue:climate" },
      { id: "label-2", name: "taxonomy:funnel:prospecting" },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adlabels");
    expect(requestUrl.searchParams.get("fields")).toBe("id,name");
    expect(requestUrl.searchParams.get("limit")).toBe("25");
  });

  it("syncs ad labels by reusing existing labels and creating missing labels", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "label-1", name: "taxonomy:issue:climate" }],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "label-2",
          name: "taxonomy:funnel:prospecting",
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.syncAdLabels({
        accessToken: "label-token",
        appSecretProof: "label-proof",
        names: [
          "taxonomy:issue:climate",
          "taxonomy:funnel:prospecting",
          "taxonomy:issue:climate",
        ],
      })
    ).resolves.toStrictEqual({
      created: [{ id: "label-2", name: "taxonomy:funnel:prospecting" }],
      existing: [{ id: "label-1", name: "taxonomy:issue:climate" }],
      labels: [
        { id: "label-1", name: "taxonomy:issue:climate" },
        { id: "label-2", name: "taxonomy:funnel:prospecting" },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const listUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(listUrl.pathname).toBe("/v27.0/act_123/adlabels");
    expect(listUrl.searchParams.get("access_token")).toBe("label-token");
    expect(listUrl.searchParams.get("appsecret_proof")).toBe("label-proof");
    const createUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(createUrl.pathname).toBe("/v27.0/act_123/adlabels");
    const createBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(createBody.get("name")).toBe("taxonomy:funnel:prospecting");
  });

  it("forces name into ad label sync list fields for name matching", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [{ id: "label-1", name: "taxonomy:issue:climate" }],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.syncAdLabels({
        fields: "id",
        names: ["taxonomy:issue:climate"],
      })
    ).resolves.toStrictEqual({
      created: [],
      existing: [{ id: "label-1", name: "taxonomy:issue:climate" }],
      labels: [{ id: "label-1", name: "taxonomy:issue:climate" }],
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("fields")).toBe("id,name");
  });

  it("recovers ad label sync when create races an existing label", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(
        Response.json({
          error: {
            code: 100,
            message: "A label with the same name already exists.",
            type: "OAuthException",
          },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "label-1", name: "taxonomy:issue:climate" }],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.syncAdLabels({ names: ["taxonomy:issue:climate"] })
    ).resolves.toStrictEqual({
      created: [{ id: "label-1", name: "taxonomy:issue:climate" }],
      existing: [],
      labels: [{ id: "label-1", name: "taxonomy:issue:climate" }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const createUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(createUrl.pathname).toBe("/v27.0/act_123/adlabels");
    const recoveryUrl = new URL(String(fetchMock.mock.calls[2]?.[0]));
    expect(recoveryUrl.pathname).toBe("/v27.0/act_123/adlabels");
    expect(recoveryUrl.searchParams.get("fields")).toBe("id,name");
  });

  it("applies ad labels to campaign, ad set, and ad objects", async () => {
    // oxlint-disable-next-line vitest/prefer-mock-return-shorthand, vitest/prefer-mock-promise-shorthand -- each request needs a fresh Response body.
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.applyAdLabels({
        accessToken: "label-token",
        appSecretProof: "label-proof",
        labelIds: ["label-1", "label-2"],
        objectIds: ["campaign-1", "adset-1", "ad-1"],
      })
    ).resolves.toStrictEqual([
      { objectId: "campaign-1", success: true },
      { objectId: "adset-1", success: true },
      { objectId: "ad-1", success: true },
    ]);

    expect(
      fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname)
    ).toStrictEqual([
      "/v27.0/campaign-1/adlabels",
      "/v27.0/adset-1/adlabels",
      "/v27.0/ad-1/adlabels",
    ]);
    for (const call of fetchMock.mock.calls) {
      const requestUrl = new URL(String(call[0]));
      expect(requestUrl.searchParams.get("access_token")).toBe("label-token");
      expect(requestUrl.searchParams.get("appsecret_proof")).toBe(
        "label-proof"
      );
      const body = call[1]?.body as URLSearchParams;
      expect(JSON.parse(body.get("adlabels") ?? "[]")).toStrictEqual([
        { id: "label-1" },
        { id: "label-2" },
      ]);
    }
  });

  it("rejects invalid ad label mutations before requests", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.createAdLabel({ name: " " })).rejects.toThrow(
      "Ad label name is required."
    );
    await expect(client.syncAdLabels({ names: [] })).rejects.toThrow(
      "Ad label names must include at least one value."
    );
    await expect(
      client.applyAdLabels({ labelIds: ["label-1"], objectIds: [] })
    ).rejects.toThrow("Ad label objectIds must include at least one value.");
    await expect(
      client.applyAdLabels({ labelIds: [" "], objectIds: ["ad-1"] })
    ).rejects.toThrow("Ad label labelIds cannot include blank values.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("searches the Ad Library with public reporting fields", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [
          {
            ad_creation_time: "2026-03-31",
            ad_delivery_start_time: "2026-03-31",
            ad_snapshot_url: "https://www.facebook.com/ads/library/?id=ad-1",
            id: "ad-1",
            page_id: "page-1",
            page_name: "Example",
            publisher_platforms: ["facebook"],
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.searchAdLibrary({
        activeOnly: true,
        count: 3,
        pageId: "page-1",
        platform: "FACEBOOK",
        query: "climate",
      })
    ).resolves.toHaveLength(1);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/ads_archive");
    expect(requestUrl.searchParams.get("ad_active_status")).toBe("ACTIVE");
    expect(requestUrl.searchParams.get("publisher_platform")).toBe("FACEBOOK");
    expect(requestUrl.searchParams.get("search_page_ids")).toBe("page-1");
    expect(requestUrl.searchParams.get("fields")).toContain("ad_snapshot_url");
  });

  it("finds campaigns by name", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [{ id: "campaign-1", name: "Spring Boosting" }],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.findCampaignByName({ name: "Spring Boosting" })
    ).resolves.toStrictEqual({ id: "campaign-1", name: "Spring Boosting" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/campaigns");
    expect(requestUrl.searchParams.get("filtering")).toContain("Spring");
  });

  it("rejects duplicate exact reconciliation matches across pages", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "campaign-1", name: "Exact" }],
          paging: { next: "https://graph.facebook.com/v27.0/next-page" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "campaign-2", name: "Exact" }] })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.findCampaignByName({ name: "Exact" })).rejects.toThrow(
      "multiple resources"
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("finds named boost resources on their provider-owned edges", async () => {
    const responseBody = {
      data: [
        { id: "wrong", name: "Other" },
        { id: "found", name: "Expected" },
      ],
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(responseBody))
      .mockResolvedValueOnce(Response.json(responseBody))
      .mockResolvedValueOnce(Response.json(responseBody));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.findAdSetByName({ campaignId: "campaign-1", name: "Expected" })
    ).resolves.toMatchObject({ id: "found" });
    await expect(
      client.findAdCreativeByName({ name: "Expected" })
    ).resolves.toMatchObject({ id: "found" });
    await expect(
      client.findAdByName({ adSetId: "adset-1", name: "Expected" })
    ).resolves.toMatchObject({ id: "found" });

    expect(
      fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname)
    ).toStrictEqual([
      "/v27.0/campaign-1/adsets",
      "/v27.0/act_123/adcreatives",
      "/v27.0/adset-1/ads",
    ]);
  });

  it("declares empty special ad categories when creating campaigns", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCampaign({
      name: "Awareness",
      objective: "OUTCOME_AWARENESS",
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("special_ad_categories")).toBe("[]");
  });

  it("creates dynamic ad creatives from story and asset feed specs", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { id: "creative-1" },
          { headers: { "x-fb-trace-id": "creative-trace" } }
        )
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });
    const assetFeedSpec: MetaAdCreativeAssetFeedSpec = {
      ad_formats: ["SINGLE_IMAGE"],
      bodies: [{ text: "Begin your adventure" }],
      call_to_action_types: ["SHOP_NOW"],
      images: [{ hash: "image-hash" }],
      link_urls: [{ website_url: "https://example.com/" }],
      titles: [{ text: "Level up" }],
    };
    const objectStorySpec = { page_id: "page-1" };

    await expect(
      client.createAdCreative({
        assetFeedSpec,
        name: "Dynamic creative",
        objectStorySpec,
      })
    ).resolves.toStrictEqual({
      id: "creative-1",
      providerRequestId: "creative-trace",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adcreatives");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(JSON.parse(body.get("object_story_spec") ?? "{}")).toStrictEqual(
      objectStorySpec
    );
    expect(JSON.parse(body.get("asset_feed_spec") ?? "{}")).toStrictEqual(
      assetFeedSpec
    );
  });

  it("surfaces ambiguous dynamic creative writes without retrying", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("connection closed after send"));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createAdCreative({
        assetFeedSpec: {
          ad_formats: ["SINGLE_IMAGE"],
          bodies: [{ text: "Body" }],
          images: [{ hash: "image-hash" }],
          link_urls: [{ website_url: "https://example.com/" }],
          titles: [{ text: "Title" }],
        },
        name: "Ambiguous dynamic creative",
        objectStorySpec: { page_id: "page-1" },
      })
    ).rejects.toMatchObject({
      method: "POST",
      name: "MetaAdsAmbiguousWriteError",
      path: "/v27.0/act_123/adcreatives",
      provider: "meta",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("preserves provider request evidence on mutation results", async () => {
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            { id: "campaign-1" },
            { headers: { "x-fb-trace-id": "trace-success" } }
          )
        ),
    });

    await expect(
      client.createCampaign({
        name: "Evidence",
        objective: "OUTCOME_AWARENESS",
      })
    ).resolves.toStrictEqual({
      id: "campaign-1",
      providerRequestId: "trace-success",
    });
  });

  it("uses stop_time for campaign creation end schedules", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCampaign({
      endTime: "2026-06-30T00:00:00+0000",
      name: "Awareness",
      objective: "OUTCOME_AWARENESS",
      startTime: "2026-06-01T00:00:00+0000",
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("start_time")).toBe("2026-06-01T00:00:00+0000");
    expect(body.get("stop_time")).toBe("2026-06-30T00:00:00+0000");
    expect(body.has("end_time")).toBeFalsy();
  });

  it("does not reuse default appsecret proof for overridden tokens", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "user-token",
      adAccountId: "act_123",
      appSecretProof: "user-token-proof",
      fetch: fetchMock,
    });

    await client.getInsights({
      accessToken: "page-token",
      level: "campaign",
      since: "2026-03-31",
      until: "2026-04-01",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("access_token")).toBe("page-token");
    expect(requestUrl.searchParams.has("appsecret_proof")).toBeFalsy();
  });

  it("uses per-request appsecret proof for overridden tokens", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "user-token",
      adAccountId: "act_123",
      appSecretProof: "user-token-proof",
      fetch: fetchMock,
    });

    await client.getInsights({
      accessToken: "page-token",
      appSecretProof: "page-token-proof",
      level: "campaign",
      since: "2026-03-31",
      until: "2026-04-01",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("access_token")).toBe("page-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe(
      "page-token-proof"
    );
  });

  it("throws structured Graph API errors", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        error: {
          code: 190,
          error_subcode: 460,
          error_user_msg: "Token expired",
          error_user_title: "Sign in again",
          fbtrace_id: "trace-1",
          message: "Invalid OAuth 2.0 Access Token",
          type: "OAuthException",
        },
      })
    );
    const client = createMetaAdsClient({
      accessToken: "expired-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getInsights({
        level: "campaign",
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).rejects.toMatchObject({
      code: 190,
      errorSubcode: 460,
      fbtraceId: "trace-1",
      message: "Invalid OAuth 2.0 Access Token",
      name: "MetaAdsApiError",
      type: "OAuthException",
      userMessage: "Token expired",
      userTitle: "Sign in again",
    } satisfies Partial<MetaAdsApiError>);
  });

  it.each([
    [100, "MetaAdsApiError"],
    // A throttle's trace passes the same filter (#3182 r4).
    [4, "MetaAdsRateLimitError"],
  ])(
    "drops opaque credentials echoed in Graph error %i before exposing diagnostics",
    async (code, name) => {
      const accessToken = "opaque-fixture";
      const reported: (string | undefined)[] = [];
      const client = createMetaAdsClient({
        accessToken,
        adAccountId: "act_123",
        credentialTransport: "body",
        fetch: async () =>
          Response.json({
            error: {
              code,
              error_user_title: accessToken,
              error_user_msg: `Invalid value ${accessToken}`,
              message: accessToken,
              fbtrace_id: accessToken,
            },
          }),
        onProviderRequestId: (trace) => reported.push(trace),
        rateLimit: { maxAttempts: 1 },
      });
      const failure = await client
        .updateCampaign({ campaignId: "123", status: "PAUSED" })
        .then(
          () => {
            throw new Error("expected a refusal");
          },
          (error: unknown) => error
        );
      expect(failure).toMatchObject({
        code,
        name,
        userMessage: "",
        userTitle: "",
        message: "",
        // A dropped echo leaves no trace: an empty one never wins.
        fbtraceId: undefined,
      });
      // The error and every reported trace agree: no consumer hears the
      // echo the filter removed.
      expect(reported).toStrictEqual([]);
    }
  );

  it("retries retryable Graph API throttling responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: 4,
              message: "Rate limit",
              type: "OAuthException",
            },
          },
          { headers: { "retry-after": "0" }, status: 429 }
        )
      )
      .mockResolvedValueOnce(Response.json({ data: [] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getInsights({
        level: "campaign",
        since: "2026-03-31",
        until: "2026-04-01",
      })
    ).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([429, 503])(
    "surfaces HTTP %i writes as ambiguous without retrying",
    async (status) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          {
            error: {
              code: 4,
              fbtrace_id: "meta-trace-1",
              message: "Rate limit",
              type: "OAuthException",
            },
          },
          { status }
        )
      );
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      await expect(
        client.createCampaign({
          name: "Safety test",
          objective: "OUTCOME_TRAFFIC",
          specialAdCategories: [],
          status: "PAUSED",
        })
      ).rejects.toMatchObject({
        method: "POST",
        name: "MetaAdsAmbiguousWriteError",
        path: "/v27.0/act_123/campaigns",
        provider: "meta",
        providerRequestId: "meta-trace-1",
        status,
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );

  it("surfaces transport failures after a write as ambiguous", async () => {
    const transportError = new TypeError("connection closed after send");
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(transportError);
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createCampaign({
        name: "Safety test",
        objective: "OUTCOME_TRAFFIC",
        specialAdCategories: [],
        status: "PAUSED",
      })
    ).rejects.toMatchObject({
      cause: transportError,
      method: "POST",
      name: "MetaAdsAmbiguousWriteError",
      path: "/v27.0/act_123/campaigns",
      provider: "meta",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("builds a guarded post-based campaign plan with the budget on the campaign", () => {
    const plan = postCampaign({
      specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
    });

    expect(plan.campaign).toMatchObject({
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      lifetimeBudget: 50,
      name: "Spring",
      objective: "OUTCOME_ENGAGEMENT",
      specialAdCategoryCountry: ["US"],
      status: "PAUSED",
    });
    expect(plan.posts[0]?.adSet).toMatchObject({
      destinationType: "ON_POST",
      endTime: "2026-12-02T23:59:00-08:00",
      optimizationGoal: "POST_ENGAGEMENT",
      promotedObject: { page_id: "page-1" },
      targeting: {
        geo_locations: { countries: ["US"] },
        publisher_platforms: ["facebook"],
      },
    });
    expect(plan.posts[0]?.adSet.lifetimeBudget).toBeUndefined();
    expect(plan.posts[0]?.adCreative).toMatchObject({
      authorizationCategory: "POLITICAL",
      objectStoryId: "page-1_post-1",
    });
  });

  it("gives each post its own ad set on its own platform, button, goal, and end", () => {
    const plan = buildMetaPostCampaignPlan({
      dailyBudget: 20,
      instagramUserId: "ig-1",
      name: "Spring",
      objective: "OUTCOME_TRAFFIC",
      pageId: "page-1",
      posts: [
        {
          callToAction: { link: "https://zoom.us/fb", type: "SIGN_UP" },
          postId: "page-1_post-1",
        },
        {
          callToAction: { link: "https://zoom.us/ig", type: "LEARN_MORE" },
          endTime: "2026-12-01T00:00:00Z",
          instagramMediaId: "media-1",
          optimizationGoal: "LANDING_PAGE_VIEWS",
        },
      ],
    });

    expect(plan.campaign).toMatchObject({
      dailyBudget: 20,
      objective: "OUTCOME_TRAFFIC",
    });
    expect(plan.posts.map(({ adSet }) => adSet)).toMatchObject([
      {
        destinationType: "WEBSITE",
        name: "Spring - 1 Facebook - Ad Set",
        optimizationGoal: "LINK_CLICKS",
        targeting: { publisher_platforms: ["facebook"] },
      },
      {
        endTime: "2026-12-01T00:00:00Z",
        name: "Spring - 2 Instagram - Ad Set",
        optimizationGoal: "LANDING_PAGE_VIEWS",
        targeting: { publisher_platforms: ["instagram"] },
      },
    ]);
    expect(plan.posts.map(({ adCreative }) => adCreative)).toMatchObject([
      {
        callToAction: {
          type: "SIGN_UP",
          value: { link: "https://zoom.us/fb" },
        },
      },
      {
        callToAction: {
          type: "LEARN_MORE",
          value: { link: "https://zoom.us/ig" },
        },
        instagramUserId: "ig-1",
        objectId: "page-1",
        sourceInstagramMediaId: "media-1",
      },
    ]);
  });

  it.each([
    [{ objective: "OUTCOME_TRAFFIC" }, {}, /needs a button link/u],
    [
      {},
      { optimizationGoal: "LINK_CLICKS" },
      /does not support optimization goal/u,
    ],
    [{ objective: "OUTCOME_SALES" }, {}, /not one Loop supports/u],
    [
      {},
      { callToAction: { link: "http://zoom.us/x", type: "SIGN_UP" } },
      /absolute https URL/u,
    ],
    [
      {},
      { callToAction: { link: "https://zoom.us/x", type: "CALL_NOW" } },
      /is not allowed/u,
    ],
    [
      { specialAdCategoryCountry: ["US"] },
      {},
      /only with a special ad category/u,
    ],
    [
      {
        specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
        specialAdCategoryCountry: ["usa"],
      },
      {},
      /alpha-2/u,
    ],
    [{ dailyBudget: 10 }, {}, /one campaign budget/u],
    [{ lifetimeBudget: undefined }, {}, /one campaign budget/u],
    [{ endTime: undefined }, {}, /needs an end time on every ad set/u],
    [
      { startTime: "2026-12-04T00:00:00Z" },
      {},
      /must end after the campaign starts/u,
    ],
    [
      {},
      { instagramMediaId: "media-1" },
      /exactly one of postId or instagramMediaId/u,
    ],
    [
      {},
      {
        targeting: {
          geo_locations: { countries: ["US"] },
          publisher_platforms: ["instagram"],
        },
      },
      /may not set placements/u,
    ],
    [
      {},
      {
        targeting: {
          facebook_positions: ["feed"],
          geo_locations: { countries: ["US"] },
        },
      },
      /may not set placements/u,
    ],
    [{ posts: [] }, {}, /at least one post/u],
  ])("refuses an invalid post campaign choice %#", (fields, post, message) => {
    expect(() => postCampaign(fields, post)).toThrow(message);
  });

  it.each([
    [{ geo_locations: { regions: [{ key: "3847" }] } }, undefined, ["US"]],
    [{ geo_locations: { countries: ["CA"] } }, undefined, ["CA"]],
    [
      { geo_locations: { countries: ["US"], regions: [{ key: "3847" }] } },
      ["US"],
      ["US"],
    ],
  ])(
    "derives the political country from targeting %#",
    (targeting, explicit, expected) => {
      const plan = postCampaign(
        {
          specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
          specialAdCategoryCountry: explicit,
        },
        { targeting }
      );

      expect(plan.campaign.specialAdCategoryCountry).toStrictEqual(expected);
    }
  );

  it.each([
    [{ geo_locations: { regions: [{ key: "3847" }] } }, ["CA"]],
    [{ geo_locations: { countries: ["US", "MX"] } }, undefined],
    [{ geo_locations: { zips: [{ key: "US:94110" }] } }, undefined],
    [{ geo_locations: { countries: ["00"] } }, undefined],
    [{ geo_locations: { regions: [{ key: "hasOwnProperty" }] } }, undefined],
    [{ geo_locations: { countries: ["US"] } }, ["UK"]],
  ])(
    "refuses a political country Loop cannot match to targeting %#",
    (targeting, explicit) => {
      expect(() =>
        postCampaign(
          {
            specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
            specialAdCategoryCountry: explicit,
          },
          { targeting }
        )
      ).toThrow(
        /specialAdCategoryCountry must|one country Loop can establish/u
      );
    }
  );

  it("refuses political ad sets that target different countries", () => {
    expect(() =>
      buildMetaPostCampaignPlan({
        endTime: "2026-12-02T23:59:00-08:00",
        lifetimeBudget: 50,
        name: "Spring",
        pageId: "page-1",
        posts: [
          {
            postId: "page-1_post-1",
            targeting: { geo_locations: { countries: ["US"] } },
          },
          {
            postId: "page-1_post-2",
            targeting: { geo_locations: { countries: ["CA"] } },
          },
        ],
        specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
      })
    ).toThrow(/must target the same country/u);
  });

  it("sends a campaign-level lifetime budget with its bid strategy", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ id: "1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCampaign({
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      lifetimeBudget: 80,
      name: "Budgeted",
      objective: "OUTCOME_TRAFFIC",
    });
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;

    expect(body.get("lifetime_budget")).toBe("8000");
    expect(body.get("bid_strategy")).toBe("LOWEST_COST_WITHOUT_CAP");
    expect(body.has("daily_budget")).toBeFalsy();
  });

  it("sends the creative button and the special category country on the wire", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ id: "1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCampaign({
      name: "Political",
      objective: "OUTCOME_TRAFFIC",
      specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"],
      specialAdCategoryCountry: ["US"],
    });
    await client.createAdCreative({
      authorizationCategory: "POLITICAL",
      callToAction: {
        type: "APPLY_NOW",
        value: { link: "https://zoom.us/x" },
      },
      name: "Creative",
      objectStoryId: "1_2",
    });
    const campaign = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    const creative = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;

    expect(campaign.get("special_ad_category_country")).toBe('["US"]');
    expect(JSON.parse(creative.get("call_to_action") ?? "null")).toStrictEqual({
      type: "APPLY_NOW",
      value: { link: "https://zoom.us/x" },
    });
    await expect(
      client.createAdCreative({
        callToAction: { type: "SIGN_UP", value: { link: "http://zoom.us/x" } },
        name: "Creative",
        objectStoryId: "1_2",
      })
    ).rejects.toThrow(/absolute https URL/u);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends a creative's urlTags as Meta's url_tags", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ id: "1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createAdCreative({
      name: "Creative",
      objectStoryId: "1_2",
      urlTags: "utm_source=facebook&utm_medium=paid_social",
    });
    const creative = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;

    expect(creative.get("url_tags")).toBe(
      "utm_source=facebook&utm_medium=paid_social"
    );
  });

  it("updates campaign budget, schedule, and delivery status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateCampaign({
        campaignId: "campaign-1",
        dailyBudget: 25.5,
        endTime: "2026-06-30T00:00:00+0000",
        startTime: "2026-06-01T00:00:00+0000",
        status: "ACTIVE",
      })
    ).resolves.toStrictEqual({ success: true });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/campaign-1");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("daily_budget")).toBe("2550");
    expect(body.get("start_time")).toBe("2026-06-01T00:00:00+0000");
    expect(body.get("stop_time")).toBe("2026-06-30T00:00:00+0000");
    expect(body.has("end_time")).toBeFalsy();
    expect(body.get("status")).toBe("ACTIVE");
    expect(body.has("lifetime_budget")).toBeFalsy();
  });

  it("updates ad set lifetime budget and schedule", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.updateAdSet({
      adSetId: "adset-1",
      endTime: "2026-06-15T00:00:00+0000",
      lifetimeBudget: 100,
      startTime: "2026-06-01T00:00:00+0000",
      status: "PAUSED",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/adset-1");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("lifetime_budget")).toBe("10000");
    expect(body.get("start_time")).toBe("2026-06-01T00:00:00+0000");
    expect(body.get("end_time")).toBe("2026-06-15T00:00:00+0000");
    expect(body.get("status")).toBe("PAUSED");
    expect(body.has("daily_budget")).toBeFalsy();
  });

  it("returns the Meta request id that proves an update ran", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { success: true },
          { headers: { "x-fb-request-id": "update-request" } }
        )
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateAd({ adId: "ad-1", status: "PAUSED" })
    ).resolves.toStrictEqual({
      providerRequestId: "update-request",
      success: true,
    });
  });

  it("reads an update answer without a boolean success as an ambiguous write", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { success: "false" },
          { headers: { "x-fb-request-id": "update-request" } }
        )
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateCampaign({ campaignId: "44", status: "ACTIVE" })
    ).rejects.toMatchObject({
      name: "MetaAdsAmbiguousWriteError",
      providerRequestId: "update-request",
    });
  });

  it("reads a boost source's publisher, owner, and Page link with request evidence", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const headers = { "x-fb-trace-id": `trace${url.pathname}` };
      const bodies: Record<string, unknown> = {
        "/v27.0/333_555": { from: { id: "333" }, id: "333_555" },
        "/v27.0/333": {
          id: "333",
          instagram_business_account: { id: "444" },
        },
        "/v27.0/666": { id: "666", username: "someone" },
      };
      return Response.json(bodies[url.pathname], { headers });
    });
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getPagePost({ postId: "333_555" })
    ).resolves.toStrictEqual({
      from: { id: "333" },
      id: "333_555",
      providerRequestId: "trace/v27.0/333_555",
    });
    await expect(
      client.getPageInstagramAccount({ pageId: "333" })
    ).resolves.toStrictEqual({
      id: "333",
      instagram_business_account: { id: "444" },
      providerRequestId: "trace/v27.0/333",
    });
    // Meta omits owner when the requester does not own the media.
    await expect(
      client.getInstagramMedia({ mediaId: "666" })
    ).resolves.toStrictEqual({
      id: "666",
      providerRequestId: "trace/v27.0/666",
    });
    expect(
      fetchMock.mock.calls.map(([input]) =>
        new URL(String(input)).searchParams.get("fields")
      )
    ).toStrictEqual([
      "id,from{id},is_eligible_for_promotion,promotable_id",
      "id,instagram_business_account{id}",
      "id,owner{id}",
    ]);
  });

  it("lists the ad account's Instagram accounts with ads_read alone", async () => {
    // The page shape the 2026-11-24 live probe read back (dispatch
    // evidence-ig.json), with synthetic ids.
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      return url.searchParams.has("after")
        ? Response.json({ data: [{ id: "555" }] })
        : Response.json({
            data: [{ id: "444", username: "synthetic-account" }],
            paging: {
              cursors: { after: "c1", before: "c0" },
              next: "https://graph.facebook.com/v27.0/act_123/instagram_accounts?after=c1",
            },
          });
    });
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.listInstagramAccounts()).resolves.toStrictEqual([
      { id: "444", username: "synthetic-account" },
      { id: "555" },
    ]);
    const first = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(first.pathname).toBe("/v27.0/act_123/instagram_accounts");
    expect(first.searchParams.get("fields")).toBe("id,username");
  });

  it("reads one Page's tasks and Page token from me/accounts", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({
        data: [
          { access_token: "page-token", id: "333", tasks: ["ADVERTISE"] },
          { id: "334" },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "system-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getPageAccess({ pageId: "333" })
    ).resolves.toStrictEqual({
      accessToken: "page-token",
      id: "333",
      tasks: ["ADVERTISE"],
    });
    await expect(
      client.getPageAccess({ pageId: "334" })
    ).resolves.toStrictEqual({ id: "334", tasks: [] });
    await expect(
      client.getPageAccess({ pageId: "999" })
    ).resolves.toBeUndefined();
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v27.0/me/accounts");
    expect(url.searchParams.get("fields")).toBe("id,tasks,access_token");
    expect(url.searchParams.get("access_token")).toBe("system-token");
  });

  it("rejects a me/accounts entry with malformed tasks", async () => {
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: vi
        .fn()
        .mockResolvedValue(
          Response.json({ data: [{ id: "333", tasks: "ADVERTISE" }] })
        ),
    });

    await expect(client.getPageAccess({ pageId: "333" })).rejects.toMatchObject(
      { name: "MetaAdsContractDriftError" }
    );
  });

  it("rejects an Instagram account listing Meta returns without ids", async () => {
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: vi
        .fn()
        .mockResolvedValue(Response.json({ data: [{ username: "x" }] })),
    });

    await expect(client.listInstagramAccounts()).rejects.toMatchObject({
      name: "MetaAdsContractDriftError",
    });
  });

  it("reads whether Meta lets a Page post be promoted", async () => {
    const answers = [
      {
        from: { id: "333" },
        id: "333_555",
        is_eligible_for_promotion: false,
        promotable_id: "333_556",
      },
      { id: "333_555", is_eligible_for_promotion: "yes" },
      { id: "333_555", promotable_id: 333_556 },
    ];
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: vi.fn(async () => Response.json(answers.shift())),
    });

    await expect(
      client.getPagePost({ postId: "333_555" })
    ).resolves.toStrictEqual({
      from: { id: "333" },
      id: "333_555",
      is_eligible_for_promotion: false,
      promotable_id: "333_556",
    });
    await expect(
      client.getPagePost({ postId: "333_555" })
    ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
    await expect(
      client.getPagePost({ postId: "333_555" })
    ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
  });

  it("reads a lead form's owning Page with request evidence", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        { id: "777", page: { id: "333" } },
        { headers: { "x-fb-trace-id": "trace-form" } }
      )
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getLeadFormPage({ formId: "777" })
    ).resolves.toStrictEqual({
      id: "777",
      page: { id: "333" },
      providerRequestId: "trace-form",
    });
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v27.0/777");
    expect(url.searchParams.get("fields")).toBe("id,page");
  });

  it("rejects a lead form read for another form or without a Page", async () => {
    const drifted = [
      { id: "888", page: { id: "333" } },
      { id: "777" },
      { id: "777", page: { id: "" } },
      { id: "777", page: "333" },
    ].map((answer) =>
      expect(
        createMetaAdsClient({
          accessToken: "token",
          adAccountId: "act_123",
          fetch: vi.fn(async () => Response.json(answer)),
        }).getLeadFormPage({ formId: "777" })
      ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" })
    );
    await Promise.all(drifted);
    const fetchMock = vi.fn<typeof fetch>();
    await expect(
      createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      }).getLeadFormPage({ formId: "not-an-id" })
    ).rejects.toThrow("Lead form ID must contain only digits and underscores.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a boost source read for a different object", async () => {
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: vi.fn().mockResolvedValue(Response.json({ id: "other" })),
    });

    await expect(
      client.getPagePost({ postId: "333_555" })
    ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
  });

  it("updates ad delivery status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.updateAd({ adId: "ad-1", status: "ARCHIVED" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/ad-1");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...body.entries()]).toStrictEqual([["status", "ARCHIVED"]]);
  });

  it.each([
    {
      expected: [["creative", '{"creative_id":"120200000000000001"}']],
      input: { adId: "ad-1", creativeId: "120200000000000001" },
      label: "creative only",
    },
    {
      expected: [["name", "Spring boost (new post)"]],
      input: { adId: "ad-1", name: "Spring boost (new post)" },
      label: "name only",
    },
    {
      expected: [
        ["creative", '{"creative_id":"120200000000000001"}'],
        ["name", "Spring boost (new post)"],
        ["status", "PAUSED"],
      ],
      input: {
        adId: "ad-1",
        creativeId: "120200000000000001",
        name: "Spring boost (new post)",
        status: "PAUSED" as const,
      },
      label: "creative, name, and status",
    },
  ])("updates an ad with $label", async ({ expected, input }) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.updateAd(input)).resolves.toStrictEqual({
      success: true,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/ad-1");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect([...body.entries()]).toStrictEqual(expected);
  });

  it("refuses an ad update with no field to update", async () => {
    const fetchMock = vi.fn();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.updateAd({ adId: "ad-1" })).rejects.toThrow(
      "Ad update requires at least one field to update."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["act_123", "123_456", "abc", "", " 123", "12.5"])(
    "refuses an ad update with non-numeric creative id %j",
    async (creativeId) => {
      const fetchMock = vi.fn();
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      await expect(
        client.updateAd({ adId: "ad-1", creativeId, status: "PAUSED" })
      ).rejects.toThrow("Ad update creativeId must be a bare numeric ID.");
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each([
    { creativeId: 120_200_000_000_000, label: "number" },
    { creativeId: ["120200000000000001"], label: "array" },
    { creativeId: { toString: () => "120200000000000001" }, label: "object" },
  ])(
    "refuses an ad update with a non-string creative id ($label)",
    async ({ creativeId }) => {
      const fetchMock = vi.fn();
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      await expect(
        client.updateAd({ adId: "ad-1", creativeId: creativeId as never })
      ).rejects.toThrow("Ad update creativeId must be a bare numeric ID.");
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each([
    { label: "number", name: 42 },
    { label: "array", name: ["Spring boost"] },
  ])(
    "refuses an ad update with a non-string name ($label)",
    async ({ name }) => {
      const fetchMock = vi.fn();
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      await expect(
        client.updateAd({ adId: "ad-1", name: name as never })
      ).rejects.toThrow("Ad update name must be a string.");
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("refuses an ad update with a blank name", async () => {
    const fetchMock = vi.fn();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.updateAd({ adId: "ad-1", name: "  " })).rejects.toThrow(
      "Ad update name is required."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects campaign and ad set updates with both budget types", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateCampaign({
        campaignId: "campaign-1",
        dailyBudget: 25,
        lifetimeBudget: 100,
      })
    ).rejects.toThrow(
      "Campaign update accepts dailyBudget or lifetimeBudget, not both."
    );
    await expect(
      client.updateAdSet({
        adSetId: "adset-1",
        dailyBudget: 25,
        lifetimeBudget: 100,
      })
    ).rejects.toThrow(
      "Ad set update accepts dailyBudget or lifetimeBudget, not both."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects empty campaign, ad set, and ad updates", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.updateCampaign({ campaignId: "campaign-1" })
    ).rejects.toThrow("Campaign update requires at least one field to update.");
    await expect(client.updateAdSet({ adSetId: "adset-1" })).rejects.toThrow(
      "Ad set update requires at least one field to update."
    );
    await expect(
      client.updateAd({
        adId: "123_1",
        status: undefined as never,
      })
    ).rejects.toThrow("Ad update requires at least one field to update.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches ad preview bodies for existing ads", async () => {
    const previewBody =
      '<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=A&amp;t=B"></iframe>';
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [{ body: previewBody }],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getAdPreviews({
        adFormat: "DESKTOP_FEED_STANDARD",
        adId: "123_1",
        dynamicCreativeSpec: { page_id: "page-1" },
        height: 900,
        locale: "en_US",
        width: 600,
      })
    ).resolves.toStrictEqual([{ body: previewBody }]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/123_1/previews");
    expect(requestUrl.searchParams.get("ad_format")).toBe(
      "DESKTOP_FEED_STANDARD"
    );
    expect(requestUrl.searchParams.get("fields")).toBe("body");
    expect(requestUrl.searchParams.get("height")).toBe("900");
    expect(requestUrl.searchParams.get("locale")).toBe("en_US");
    expect(requestUrl.searchParams.get("width")).toBe("600");
    expect(
      JSON.parse(requestUrl.searchParams.get("dynamic_creative_spec") ?? "{}")
    ).toStrictEqual({ page_id: "page-1" });
    expect(extractAdPreviewUrl({ body: previewBody })).toBe(
      "https://www.facebook.com/ads/api/preview_iframe.php?d=A&t=B"
    );
  });

  it("generates creative preview bodies for QA before ad creation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          {
            body: '<iframe src="https://www.facebook.com/preview"></iframe>',
          },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.generateAdCreativePreviews({
        adFormat: "INSTAGRAM_STANDARD",
        creative: {
          object_story_spec: {
            page_id: "page-1",
          },
        },
        fields: "body",
      })
    ).resolves.toStrictEqual([
      { body: '<iframe src="https://www.facebook.com/preview"></iframe>' },
    ]);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/generatepreviews");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
    expect(requestUrl.searchParams.get("ad_format")).toBe("INSTAGRAM_STANDARD");
    expect(requestUrl.searchParams.get("fields")).toBe("body");
    expect(
      JSON.parse(requestUrl.searchParams.get("creative") ?? "{}")
    ).toStrictEqual({
      object_story_spec: {
        page_id: "page-1",
      },
    });
  });

  it("extracts preview URLs from quoted iframe bodies", () => {
    expect(
      extractAdPreviewUrl(
        "<iframe src='https://www.facebook.com/preview?x=1&amp;y=2'></iframe>"
      )
    ).toBe("https://www.facebook.com/preview?x=1&y=2");
    expect(extractAdPreviewUrl({})).toBeUndefined();
  });

  it("extracts only safe iframe preview URLs", () => {
    expect(
      extractAdPreviewUrl(
        '<img src="https://www.facebook.com/image.jpg"><iframe src="https://www.facebook.com/preview"></iframe>'
      )
    ).toBe("https://www.facebook.com/preview");
    expect(
      extractAdPreviewUrl('<iframe src="javascript:alert(1)"></iframe>')
    ).toBeUndefined();
    expect(
      extractAdPreviewUrl('<iframe src="data:text/html;base64,PHNj"></iframe>')
    ).toBeUndefined();
    expect(
      extractAdPreviewUrl('<img src="https://www.facebook.com/image.jpg">')
    ).toBeUndefined();
  });

  it("uploads ad images from remote URLs", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        images: {
          "hero.jpg": {
            hash: "image-hash",
            url: "https://example.com/hero-cdn.jpg",
          },
        },
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.uploadAdImage({
        accessToken: "asset-token",
        appSecretProof: "asset-proof",
        filename: "hero.jpg",
        sourceUrl: "https://example.com/hero.jpg",
      })
    ).resolves.toStrictEqual({
      images: {
        "hero.jpg": {
          hash: "image-hash",
          url: "https://example.com/hero-cdn.jpg",
        },
      },
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adimages");
    expect(requestUrl.searchParams.get("access_token")).toBe("asset-token");
    expect(requestUrl.searchParams.get("appsecret_proof")).toBe("asset-proof");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("filename")).toBe("hero.jpg");
    expect(body.get("url")).toBe("https://example.com/hero.jpg");
  });

  it("uploads ad images from ArrayBuffer bytes as base64 form data", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        images: { "hero.jpg": { hash: "image-hash" } },
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.uploadAdImage({
      bytes: new TextEncoder().encode("image-bytes").buffer,
      filename: "hero.jpg",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/adimages");
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.headers).toStrictEqual({
      "content-type": "application/x-www-form-urlencoded",
    });
    const body = init?.body as URLSearchParams;
    expect(body.get("filename")).toBe("hero.jpg");
    expect(body.get("bytes")).toBe("aW1hZ2UtYnl0ZXM=");
  });

  it("throws structured Graph API errors for media uploads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        error: {
          code: 100,
          error_user_msg: "Invalid image URL",
          fbtrace_id: "trace-1",
          message: "Unsupported image URL",
          type: "GraphMethodException",
        },
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.uploadAdImage({ sourceUrl: "https://example.com/not-image" })
    ).rejects.toMatchObject({
      code: 100,
      fbtraceId: "trace-1",
      message: "Unsupported image URL",
      name: "MetaAdsApiError",
      type: "GraphMethodException",
      userMessage: "Invalid image URL",
    } satisfies Partial<MetaAdsApiError>);
  });

  it("uploads ad videos from remote file URLs", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "video-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.uploadAdVideo({
        description: "Launch cut",
        fileUrl: "https://example.com/launch.mp4",
        title: "Launch Video",
      })
    ).resolves.toStrictEqual({ id: "video-1" });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/advideos");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("file_url")).toBe("https://example.com/launch.mp4");
    expect(body.get("title")).toBe("Launch Video");
    expect(body.get("description")).toBe("Launch cut");
  });

  it("uploads ad videos from bytes with title metadata", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "video-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.uploadAdVideo({
      bytes: new Blob(["video-bytes"], { type: "video/mp4" }),
      filename: "launch.mp4",
      title: "Launch Video",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/advideos");
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    const upload = body.get("source") as Blob & { name?: string };
    expect(upload).toBeInstanceOf(Blob);
    expect(upload.name).toBe("launch.mp4");
    await expect(upload.text()).resolves.toBe("video-bytes");
    expect(body.get("title")).toBe("Launch Video");
    expect(body.has("description")).toBeFalsy();
  });

  it("rejects media uploads without exactly one source", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "video-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(client.uploadAdImage({})).rejects.toThrow(
      "Ad image upload requires sourceUrl or bytes."
    );
    await expect(
      client.uploadAdImage({
        bytes: new ArrayBuffer(1),
        sourceUrl: "https://example.com/hero.jpg",
      })
    ).rejects.toThrow("Ad image upload accepts sourceUrl or bytes, not both.");
    await expect(client.uploadAdVideo({})).rejects.toThrow(
      "Ad video upload requires fileUrl or bytes."
    );
    await expect(
      client.uploadAdVideo({
        bytes: new ArrayBuffer(1),
        fileUrl: "https://example.com/launch.mp4",
      })
    ).rejects.toThrow("Ad video upload accepts fileUrl or bytes, not both.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects direct video byte uploads over the small-upload cap", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "video-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.uploadAdVideo({
        bytes: new ArrayBuffer(8 * 1024 * 1024 + 1),
        filename: "large-video.mp4",
      })
    ).rejects.toThrow(
      "Ad video upload bytes must be 8388608 bytes or smaller; use fileUrl or a resumable upload workflow for larger videos."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates custom audiences with generated website rules", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "aud-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCustomAudience({
      name: "Website Visitors",
      pixelId: "pixel-1",
      retentionDays: 30,
      subtype: "WEBSITE",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/act_123/customaudiences");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("subtype")).toBe("WEBSITE");
    expect(body.get("rule")).toContain("pixel-1");
  });

  it("creates customer-file and lookalike audiences with v27 payloads", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: "aud-1" }))
      .mockResolvedValueOnce(Response.json({ id: "lookalike-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createCustomAudience({
      customerFileSource: "USER_PROVIDED_ONLY",
      name: "Customer List",
      subtype: "CUSTOM",
    });
    await client.createLookalikeAudience({
      name: "Customer List Lookalike",
      originAudienceId: "aud-1",
      ratio: 0.01,
    });

    const customerFileBody = fetchMock.mock.calls[0]?.[1]
      ?.body as URLSearchParams;
    expect(customerFileBody.get("customer_file_source")).toBe(
      "USER_PROVIDED_ONLY"
    );
    const lookalikeBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(lookalikeBody.get("origin_audience_id")).toBe("aud-1");
    const lookalikeSpec = JSON.parse(
      lookalikeBody.get("lookalike_spec") ?? "{}"
    );
    expect(lookalikeSpec).toStrictEqual({
      ratio: 0.01,
    });
    expect(lookalikeSpec).not.toHaveProperty("type");
    expect(lookalikeSpec).not.toHaveProperty("origin");
    expect(lookalikeSpec).not.toHaveProperty("origin_audience_id");
  });

  it.each([
    ["country", { country: "US" }],
    ["country", { country: undefined }],
    [
      "location_spec",
      { location_spec: { geo_locations: { countries: ["US"] } } },
    ],
    ["locationSpec", { locationSpec: { countries: ["US"] } }],
    ["location_spec", { location_spec: undefined, type: "similarity" }],
  ])(
    "refuses a lookalike %s before any request, never sending a ratio-only spec (Graph API v27.0)",
    async (key, location) => {
      const fetchMock = vi.fn<typeof fetch>();
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });
      const input = {
        name: "Located Lookalike",
        originAudienceId: "aud-1",
        ...("type" in location ? {} : { ratio: 0.01 }),
        ...location,
      } as unknown as Parameters<typeof client.createLookalikeAudience>[0];

      await expect(client.createLookalikeAudience(input)).rejects.toThrow(
        `takes no ${key}`
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("serializes a type-mode lookalike without a ratio", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "lookalike-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createLookalikeAudience({
      name: "Similarity Lookalike",
      originAudienceId: "aud-1",
      type: "similarity",
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(JSON.parse(body.get("lookalike_spec") ?? "{}")).toStrictEqual({
      type: "similarity",
    });
  });

  it("treats an explicit undefined lookalike type as ratio mode", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ id: "lookalike-1" }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.createLookalikeAudience({
      name: "Ratio Lookalike",
      originAudienceId: "aud-1",
      ratio: 0.05,
      type: undefined,
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(JSON.parse(body.get("lookalike_spec") ?? "{}")).toStrictEqual({
      ratio: 0.05,
    });
  });

  it("applies the lookalike ratio range guard only in ratio mode", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createLookalikeAudience({
        name: "Invalid Ratio Lookalike",
        originAudienceId: "aud-1",
        ratio: 0.21,
      })
    ).rejects.toThrow("Lookalike ratio must be between 0.01 and 0.20.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates an explicit undefined lookalike type as ratio mode", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.createLookalikeAudience({
        name: "Invalid Ratio Lookalike",
        originAudienceId: "aud-1",
        ratio: 0.21,
        type: undefined,
      })
    ).rejects.toThrow("Lookalike ratio must be between 0.01 and 0.20.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists, shares, and unshares custom-audience ad accounts", async () => {
    const sharingResult = {
      sharing_data: [
        {
          ad_acct_id: "456",
          audience_share_status: "SHARED",
          business_id: "789",
          errors: [],
        },
      ],
      success: true,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: "456" }] }))
      .mockResolvedValueOnce(Response.json(sharingResult))
      .mockResolvedValueOnce(Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listCustomAudienceAdAccounts({
        audienceId: "123_1",
        permissions: "targeting",
      })
    ).resolves.toStrictEqual([{ id: "456" }]);
    await expect(
      client.shareCustomAudience({
        adAccountIds: ["456"],
        audienceId: "123_1",
        permissions: "targeting_and_insights",
        relationshipType: ["AGENCY"],
        replace: true,
      })
    ).resolves.toStrictEqual(sharingResult);
    await expect(
      client.unshareCustomAudience({
        adAccountIds: ["456"],
        audienceId: "123_1",
      })
    ).resolves.toStrictEqual({ success: true });

    const readUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(readUrl.pathname).toBe("/v27.0/123_1/adaccounts");
    expect(readUrl.searchParams.get("permissions")).toBe("targeting");
    const shareBody = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(JSON.parse(shareBody.get("adaccounts") ?? "[]")).toStrictEqual([
      "456",
    ]);
    expect(shareBody.get("permissions")).toBe("targeting_and_insights");
    expect(
      JSON.parse(shareBody.get("relationship_type") ?? "[]")
    ).toStrictEqual(["AGENCY"]);
    expect(shareBody.get("replace")).toBe("true");
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).pathname).toBe(
      "/v27.0/123_1/ad_accounts"
    );
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("DELETE");
    expect(new URL(String(fetchMock.mock.calls[2]?.[0])).pathname).toBe(
      "/v27.0/123_1/ad_accounts"
    );
  });

  it("rejects act-prefixed audience-sharing account IDs", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.shareCustomAudience({
        adAccountIds: ["act_456"],
        audienceId: "123_1",
      })
    ).rejects.toThrow("Ad account IDs must contain bare numeric IDs");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["share", "unshare"] as const)(
    "surfaces ambiguous custom-audience %s writes",
    async (operation) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new TypeError("connection closed after send"));
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      const result =
        operation === "share"
          ? client.shareCustomAudience({
              adAccountIds: ["456"],
              audienceId: "123_1",
            })
          : client.unshareCustomAudience({
              adAccountIds: ["456"],
              audienceId: "123_1",
            });
      await expect(result).rejects.toMatchObject({
        method: operation === "share" ? "POST" : "DELETE",
        name: "MetaAdsAmbiguousWriteError",
        path: "/v27.0/123_1/ad_accounts",
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );

  it("adds and removes hashed audience users with batch sessions", async () => {
    const response = {
      audience_id: "aud-1",
      num_invalid_entries: 0,
      num_received: 1,
      session_id: "session-1",
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json(response));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });
    const input = {
      data: [["a".repeat(64)]],
      dataSource: {
        sub_type: "HASHES",
        type: "FILE_IMPORTED" as const,
      },
      schema: ["EMAIL"] as ["EMAIL"],
      session: {
        batch_seq: 1,
        estimated_num_total: 1,
        last_batch_flag: true,
        session_id: "session-1",
      },
    };

    await client.syncAudienceUsers("123_1", input);
    await client.removeAudienceUsers("123_1", input);

    for (const call of fetchMock.mock.calls) {
      const requestUrl = new URL(String(call[0]));
      expect(requestUrl.pathname).toBe("/v27.0/123_1/users");
      const body = call[1]?.body as URLSearchParams;
      expect(JSON.parse(body.get("payload") ?? "{}")).toMatchObject({
        data: input.data,
        data_source: input.dataSource,
        schema: ["EMAIL"],
      });
      expect(JSON.parse(body.get("session") ?? "{}")).toStrictEqual(
        input.session
      );
    }
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("DELETE");
  });

  it("rejects unhashed PII before uploading audience users", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.syncAudienceUsers("123_1", {
        data: [["person@example.com"]],
        schema: ["EMAIL"],
      })
    ).rejects.toThrow("field EMAIL at row 1 must be a lowercase SHA-256");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["../../me/feed", "", " ", "act_123"])(
    "rejects hostile audience IDs before requesting Meta: %j",
    async (audienceId) => {
      const fetchMock = vi.fn<typeof fetch>();
      const client = createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      });

      await expect(
        client.syncAudienceUsers(audienceId, {
          data: [["a".repeat(64)]],
          schema: ["EMAIL"],
        })
      ).rejects.toThrow(
        "Custom audience ID must contain only digits and underscores."
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("reads an ad's targeting sentence lines from Meta's single object", async () => {
    // Meta's documented answer: one object, no data array and no params.
    const lines = [
      {
        children: ["Japan", "United States"],
        content: "Location - Living In:",
      },
      { children: ["20 - 24"], content: "Age:" },
    ];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { id: "123_1/targetingsentencelines", targetingsentencelines: lines },
          { headers: { "x-fb-trace-id": "trace-lines" } }
        )
      );
    const client = createMetaAdsClient({
      accessToken: "client-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });
    const traces: (string | undefined)[] = [];

    await expect(
      client.listAdTargetingSentenceLines({
        accessToken: "ad-token",
        adId: "123_1",
        onRequestId: (trace) => traces.push(trace),
      })
    ).resolves.toStrictEqual(lines);

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/123_1/targetingsentencelines");
    expect(requestUrl.searchParams.get("access_token")).toBe("ad-token");
    expect(requestUrl.searchParams.has("limit")).toBeFalsy();
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(traces).toStrictEqual(["trace-lines"]);
  });

  it("bounds the targeting sentence lines it returns", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        targetingsentencelines: [
          { children: ["United States"], content: "Location:" },
          { children: ["18 - 65+"], content: "Age:" },
        ],
      })
    );
    const client = createMetaAdsClient({
      accessToken: "client-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });
    const onTruncated = vi.fn<() => void>();

    await expect(
      client.listAdTargetingSentenceLines({
        adId: "123_1",
        maxResults: 1,
        onTruncated,
      })
    ).resolves.toStrictEqual([
      { children: ["United States"], content: "Location:" },
    ]);
    expect(onTruncated).toHaveBeenCalledOnce();
  });

  // Lead fields from the v25.0 reference; v27.0 adds only optional phone
  // OTP options to lead forms (changelogs re-read 2026-12-15, #3159).
  it("lists lead forms and retrieves form leads with v25.0 fields, unchanged through v27.0", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "form-1", name: "Newsletter" }] })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              ad_id: "ad-1",
              created_time: "2026-07-31T19:00:00+0000",
              field_data: [{ name: "email", values: ["person@example.com"] }],
              form_id: "form-1",
              id: "lead-1",
            },
          ],
        })
      );
    const client = createMetaAdsClient({
      accessToken: "client-token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listLeadForms({ accessToken: "page-token", pageId: "123_1" })
    ).resolves.toStrictEqual([{ id: "form-1", name: "Newsletter" }]);
    await expect(
      client.getLeads({
        accessToken: "lead-token",
        createdAfterUnix: 1_769_870_743,
        formId: "123_2",
      })
    ).resolves.toHaveLength(1);

    const formsUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(formsUrl.pathname).toBe("/v27.0/123_1/leadgen_forms");
    expect(formsUrl.searchParams.get("access_token")).toBe("page-token");
    expect(formsUrl.searchParams.get("fields")).toBe("id,name");

    const leadsUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(leadsUrl.pathname).toBe("/v27.0/123_2/leads");
    expect(leadsUrl.searchParams.get("access_token")).toBe("lead-token");
    expect(leadsUrl.searchParams.get("fields")).toBe(
      "id,created_time,ad_id,form_id,field_data"
    );
    expect(
      JSON.parse(leadsUrl.searchParams.get("filtering") ?? "[]")
    ).toStrictEqual([
      {
        field: "time_created",
        operator: "GREATER_THAN",
        value: 1_769_870_743,
      },
    ]);
  });

  it("rejects invalid lead timestamps before fetching", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.getLeads({ createdAfterUnix: 1.5, formId: "123_2" })
    ).rejects.toThrow("createdAfterUnix must be a non-negative Unix timestamp");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends conversion events to the configured pixel", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        events_received: 1,
        fbtrace_id: "trace-1",
      })
    );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.sendConversionEvents({
      events: {
        events: [
          {
            action_source: "website",
            event_name: "Lead",
            event_source_url: "https://example.com/thanks",
            event_time: 1_779_553_200,
            user_data: {
              client_user_agent: "Mozilla/5.0",
              em: "a".repeat(64),
            },
          },
        ],
        testEventCode: "TEST123",
      },
      pixelId: "123_1",
    });

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.pathname).toBe("/v27.0/123_1/events");
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("test_event_code")).toBe("TEST123");
    expect(body.get("data")).toContain("Lead");
  });

  it("rejects unhashed conversion identifiers before sending events", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "pixel-token",
      adAccountId: "act_unused",
      fetch: fetchMock,
    });

    await expect(
      client.sendConversionEvents({
        events: {
          events: [
            {
              action_source: "email",
              event_name: "Lead",
              event_time: 1_779_553_200,
              user_data: { em: "person@example.com" },
            },
          ],
        },
        pixelId: "123_1",
      })
    ).rejects.toThrow("user_data.em on event 1 must contain lowercase SHA-256");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects conversion events without user matching data", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createMetaAdsClient({
      accessToken: "pixel-token",
      adAccountId: "act_unused",
      fetch: fetchMock,
    });

    await expect(
      client.sendConversionEvents({
        events: {
          events: [
            {
              action_source: "system_generated",
              event_name: "Lead",
              event_time: 1_779_553_200,
              user_data: {},
            },
          ],
        },
        pixelId: "123_1",
      })
    ).rejects.toThrow("requires at least one non-empty user_data value");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exchanges and inspects user tokens without ad account paths", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "long-token" }))
      .mockResolvedValueOnce(
        Response.json({ data: { is_valid: true, type: "USER" } })
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.exchangeLongLivedUserToken({
        appId: "app",
        appSecret: "secret",
        shortLivedToken: "short-token",
      })
    ).resolves.toStrictEqual({ access_token: "long-token" });
    await expect(
      client.inspectToken({
        appId: "app",
        appSecret: "secret",
        token: "long-token",
      })
    ).resolves.toStrictEqual({ data: { is_valid: true, type: "USER" } });

    const exchangeUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(exchangeUrl.pathname).toBe("/v27.0/oauth/access_token");
    expect(exchangeUrl.searchParams.get("fb_exchange_token")).toBe(
      "short-token"
    );
    const inspectUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(inspectUrl.pathname).toBe("/v27.0/debug_token");
    expect(inspectUrl.searchParams.get("access_token")).toBe("app|secret");
  });
});

function wireClient(response?: unknown) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json(response ?? { success: true })
    );
  const client = createMetaAdsClient({
    accessToken: "token",
    adAccountId: "act_123",
    fetch: fetchMock,
  });
  return { client, fetchMock };
}

describe("Meta write validation and cleanup on the wire", () => {
  it("sends an ad set create as validate_only with its bid cap in minor units", async () => {
    const { client, fetchMock } = wireClient();

    const result = await client.validateCreate({
      input: {
        bidAmount: 4,
        bidStrategy: "LOWEST_COST_WITH_BID_CAP",
        billingEvent: "IMPRESSIONS",
        campaignId: "111",
        dailyBudget: 25,
        name: "Capped",
        optimizationGoal: "LINK_CLICKS",
        targeting: { geo_locations: { countries: ["US"] } },
      },
      kind: "adSet",
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const body = init?.body as URLSearchParams;

    expect(result.success).toBeTruthy();
    expect(String(url)).toContain("/act_123/adsets");
    expect(body.get("execution_options")).toBe('["validate_only"]');
    expect(body.get("bid_strategy")).toBe("LOWEST_COST_WITH_BID_CAP");
    expect(body.get("bid_amount")).toBe("400");
    expect(body.get("daily_budget")).toBe("2500");
  });

  it("sends the budget-sharing choice of a campaign with no budget", async () => {
    const { client, fetchMock } = wireClient({ id: "1" });

    await client.createCampaign({
      isAdSetBudgetSharingEnabled: false,
      name: "No campaign budget",
      objective: "OUTCOME_TRAFFIC",
    });
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;

    expect(body.get("is_adset_budget_sharing_enabled")).toBe("false");
    expect(body.has("execution_options")).toBeFalsy();
  });

  it("refuses a capped bid strategy without a bid amount before sending", async () => {
    const { client, fetchMock } = wireClient({ id: "1" });

    await expect(
      client.createAdSet({
        bidStrategy: "COST_CAP",
        billingEvent: "IMPRESSIONS",
        campaignId: "111",
        name: "Uncapped",
        optimizationGoal: "LINK_CLICKS",
        targeting: { geo_locations: { countries: ["US"] } },
      })
    ).rejects.toThrow(/positive bidAmount/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes an object and reads an image by hash", async () => {
    const { client, fetchMock } = wireClient();

    await client.deleteObject({ id: "222" });
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ data: [{ hash: "abc", width: 1080 }] })
    );
    const image = await client.findAdImageByHash({ hash: "abc" });

    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("DELETE");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/222");
    expect(image).toStrictEqual({ hash: "abc", width: 1080 });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      `hashes=${encodeURIComponent('["abc"]')}`
    );
  });
});

describe("Meta money in the account currency's minor units", () => {
  it("writes a whole-unit currency's bid and budget as given", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ success: true }));
    const client = createMetaAdsClient({
      accessToken: "token",
      accountCurrency: "JPY",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await client.validateCreate({
      input: {
        bidAmount: 500,
        bidStrategy: "LOWEST_COST_WITH_BID_CAP",
        billingEvent: "IMPRESSIONS",
        campaignId: "111",
        dailyBudget: 3000,
        name: "Yen",
        optimizationGoal: "LINK_CLICKS",
        targeting: { geo_locations: { countries: ["JP"] } },
      },
      kind: "adSet",
    });
    const body = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;

    expect(body.get("bid_amount")).toBe("500");
    expect(body.get("daily_budget")).toBe("3000");
    expect(client.getMoneyOffset?.()).toBe(1);
  });

  it("refuses a bid that rounds to zero minor units", async () => {
    const { client, fetchMock } = wireClient({ id: "1" });

    await expect(
      client.createAdSet({
        bidAmount: 0.004,
        bidStrategy: "LOWEST_COST_WITH_BID_CAP",
        billingEvent: "IMPRESSIONS",
        campaignId: "111",
        name: "Sub-cent",
        optimizationGoal: "LINK_CLICKS",
        targeting: { geo_locations: { countries: ["US"] } },
      })
    ).rejects.toThrow(/rounds to zero/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists a parent's undeleted children across pages", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "1" }],
          paging: { next: "https://graph.facebook.com/v27.0/next" },
        })
      )
      .mockResolvedValueOnce(Response.json({ data: [{ id: "2" }] }));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      fetch: fetchMock,
    });

    await expect(
      client.listChildIds({ edge: "ads", parentId: "10" })
    ).resolves.toStrictEqual(["1", "2"]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("ARCHIVED");
  });
});

describe("Meta child listing and validate-only answers", () => {
  it("omits only terminal ads for Code Mode and keeps every other effective status", async () => {
    const { client, fetchMock } = wireClient({
      data: [
        { id: "1", status: "ARCHIVED" },
        { id: "2", status: "DELETED" },
        { id: "3", status: "PAUSED" },
        { id: "4" },
      ],
    });
    const input = { edge: "ads", parentId: "10" } as const;
    await expect(client.listChildIds(input)).resolves.toStrictEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    await expect(
      client.listChildIds({ ...input, excludeArchivedAds: true })
    ).resolves.toStrictEqual(["3", "4"]);
    const [all, live] = fetchMock.mock.calls.map(
      ([url]) => new URL(String(url)).searchParams
    );
    expect(live?.get("fields")).toBe("id,status");
    const statuses: string[] = JSON.parse(all?.get("effective_status") ?? "[]");
    expect(JSON.parse(live?.get("effective_status") ?? "[]")).toStrictEqual(
      statuses.filter((status) => status !== "ARCHIVED" && status !== "DELETED")
    );
  });

  it("asks each edge only for the effective statuses it accepts", async () => {
    const { client, fetchMock } = wireClient({ data: [] });

    await client.listChildIds({ edge: "adsets", parentId: "10" });
    await client.listChildIds({ edge: "ads", parentId: "11" });
    const statuses = fetchMock.mock.calls.map(
      ([url]) => new URL(String(url)).searchParams.get("effective_status") ?? ""
    );

    expect(statuses[0]).not.toContain("ADSET_PAUSED");
    expect(statuses[0]).toContain("ARCHIVED");
    expect(statuses[1]).toContain("ADSET_PAUSED");
  });

  it("treats a validate-only answer with an id as an ambiguous write", async () => {
    const { client } = wireClient({ id: "999" });

    await expect(
      client.validateCreate({
        input: { name: "Campaign", objective: "OUTCOME_TRAFFIC" },
        kind: "campaign",
      })
    ).rejects.toMatchObject({ name: "MetaAdsAmbiguousWriteError" });
  });
});

function budgetStateRoutes(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    "/10": {
      account_id: "123",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      id: "10",
      is_adset_budget_sharing_enabled: false,
      status: "PAUSED",
      unrelated: "dropped",
    },
    "/10/adsets": {
      data: [
        {
          bid_amount: 400,
          bid_strategy: "LOWEST_COST_WITH_BID_CAP",
          daily_budget: "2500",
          id: "11",
          status: "PAUSED",
        },
      ],
    },
    "/10/budget_schedules": { data: [] },
    "/11/ads": { data: [{ id: "12", status: "PAUSED" }] },
    "/11/budget_schedules": { data: [] },
    ...overrides,
  };
}

describe("Meta campaign budget state", () => {
  const routedClient = (overrides: Record<string, unknown> = {}) => {
    const table = budgetStateRoutes(overrides);
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname.replace(/^\/v[\d.]+/u, "");
      return Response.json(table[path] ?? { error: { message: "no route" } });
    });
    return {
      client: createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      }),
      fetchMock,
    };
  };
  const paged = { paging: { next: "https://example.com/next" } };

  it("reads the campaign and each edge on its own, with every field the activation needs", async () => {
    const { client, fetchMock } = routedClient();

    await expect(
      client.getCampaignBudgetState({ campaignId: "10" })
    ).resolves.toStrictEqual({
      adSets: [
        {
          ads: [{ id: "12", status: "PAUSED" }],
          bid_amount: 400,
          bid_strategy: "LOWEST_COST_WITH_BID_CAP",
          budgetSchedules: [],
          daily_budget: "2500",
          id: "11",
          status: "PAUSED",
        },
      ],
      budgetSchedules: [],
      campaign: {
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        id: "10",
        is_adset_budget_sharing_enabled: false,
        status: "PAUSED",
      },
      complete: true,
    });
    const fields = Object.fromEntries(
      fetchMock.mock.calls.map(([url]) => {
        const parsed = new URL(String(url));
        return [
          parsed.pathname.replace(/^\/v[\d.]+/u, ""),
          parsed.searchParams.get("fields") ?? "",
        ];
      })
    );
    expect(fields["/10"]).toContain("is_adset_budget_sharing_enabled");
    expect(fields["/10"]).toContain("stop_time");
    expect(fields["/10/adsets"]).toContain("bid_adjustments");
    expect(fields["/10/adsets"]).toContain("end_time");
    expect(fields["/11/ads"]).toContain("bid_amount");
  });

  it.each([
    [
      "the campaign's schedules",
      "/10/budget_schedules",
      { data: [], ...paged },
    ],
    [
      "the ad sets",
      "/10/adsets",
      { ...(budgetStateRoutes()["/10/adsets"] as object), ...paged },
    ],
    ["an ad set's schedules", "/11/budget_schedules", { data: [], ...paged }],
    ["an ad set's ads", "/11/ads", { data: [], ...paged }],
    ["a malformed schedule row", "/10/budget_schedules", { data: ["row"] }],
    ["a malformed ad row", "/11/ads", { data: [7] }],
    ["an ad set with no id", "/10/adsets", { data: [{ daily_budget: "100" }] }],
  ])(
    "marks the read incomplete for paged or malformed %s",
    async (_name, path, body) => {
      const { client } = routedClient({ [path]: body });

      await expect(
        client.getCampaignBudgetState({ campaignId: "10" })
      ).resolves.toMatchObject({ complete: false });
    }
  );

  it.each([
    ["the campaign's schedules", "/10/budget_schedules"],
    ["the ad sets", "/10/adsets"],
    ["an ad set's schedules", "/11/budget_schedules"],
    ["an ad set's ads", "/11/ads"],
  ])(
    "refuses a response for %s with no data array as drift, never as empty",
    async (_name, path) => {
      const { client } = routedClient({ [path]: {} });

      await expect(
        client.getCampaignBudgetState({ campaignId: "10" })
      ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
    }
  );

  it("refuses a campaign read with no id", async () => {
    const { id: _id, ...campaign } = budgetStateRoutes()["/10"] as Record<
      string,
      unknown
    >;
    const { client } = routedClient({ "/10": campaign });

    await expect(
      client.getCampaignBudgetState({ campaignId: "10" })
    ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
  });

  it("refuses a campaign from another ad account", async () => {
    const { client } = routedClient({
      "/10": { ...(budgetStateRoutes()["/10"] as object), account_id: "999" },
    });

    await expect(
      client.getCampaignBudgetState({ campaignId: "10" })
    ).rejects.toMatchObject({ name: "MetaAdsContractDriftError" });
  });
});

describe("Meta Graph refusals keep the response's trace", () => {
  const refusing = (
    body: unknown,
    headers: Record<string, string>,
    status = 400
  ) =>
    createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      fetch: async () => Response.json(body, { headers, status }),
      rateLimit: { maxAttempts: 1 },
    });
  const refusal = { error: { code: 100, message: "Invalid parameter" } };
  const calls = [
    [
      "a resource read",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.getCampaign({ campaignId: "103" }),
    ],
    [
      "a paginated read",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.getAdPreviews({
          adFormat: "DESKTOP_FEED_STANDARD",
          adId: "101",
        }),
    ],
    [
      "a form upload",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.uploadAdVideo({ bytes: new Uint8Array([1, 2, 3]).buffer }),
    ],
    [
      "a create",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.createCampaign({
          name: "Winter",
          objective: "OUTCOME_TRAFFIC",
          specialAdCategories: [],
          status: "PAUSED",
        }),
    ],
  ] as const;

  it.each(
    calls.flatMap(([label, call]) =>
      ["x-fb-trace-id", "x-fb-request-id"].map(
        (header) => [label, header, call] as const
      )
    )
  )(
    "%s keeps %s when the error body has no fbtrace_id",
    async (_label, header, call) => {
      await expect(
        call(refusing(refusal, { [header]: "trace-header" }))
      ).rejects.toMatchObject({
        fbtraceId: "trace-header",
        name: "MetaAdsApiError",
      });
    }
  );

  it.each(calls)(
    "%s keeps the body's fbtrace_id over the header",
    async (_label, call) => {
      await expect(
        call(
          refusing(
            { error: { ...refusal.error, fbtrace_id: "trace-body" } },
            { "x-fb-trace-id": "trace-header" }
          )
        )
      ).rejects.toMatchObject({ fbtraceId: "trace-body" });
    }
  );

  it.each(calls)(
    "%s skips an empty body trace and an empty trace header",
    async (_label, call) => {
      await expect(
        call(
          refusing(
            { error: { ...refusal.error, fbtrace_id: "" } },
            { "x-fb-request-id": "trace-request", "x-fb-trace-id": "" }
          )
        )
      ).rejects.toMatchObject({ fbtraceId: "trace-request" });
    }
  );

  it.each(calls)(
    "%s skips an empty trace header on an HTTP error without a Graph body",
    async (_label, call) => {
      await expect(
        call(
          refusing(
            {},
            { "x-fb-request-id": "trace-request", "x-fb-trace-id": "" },
            403
          )
        )
      ).rejects.toMatchObject({
        fbtraceId: "trace-request",
        type: "HTTPError",
      });
    }
  );

  it.each(calls)(
    "%s keeps refusing a bare-string Graph error as before",
    async (_label, call) => {
      await expect(
        call(
          refusing(
            { error: "Invalid parameter" },
            { "x-fb-trace-id": "trace-header" },
            403
          )
        )
      ).rejects.toMatchObject({ code: undefined, name: "MetaAdsApiError" });
    }
  );

  it("retries a 503 with a bare-string error and recovers after three sends", async () => {
    const answers = [
      () =>
        Response.json({
          data: [],
          paging: {
            next: "https://graph.facebook.com/v27.0/act_70001/instagram_accounts?after=2",
          },
        }),
      () =>
        Response.json(
          { error: "Invalid parameter" },
          {
            headers: { "retry-after": "0", "x-fb-trace-id": "trace-retry" },
            status: 503,
          }
        ),
      () => Response.json({ data: [] }),
    ];
    let sends = 0;
    const client = createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      fetch: async () => {
        const answer = answers[sends];
        sends += 1;
        if (!answer) {
          throw new Error("Meta was called more than three times");
        }
        return answer();
      },
      rateLimit: { maxAttempts: 2, maxWaitMs: 100 },
    });
    await expect(client.listInstagramAccounts()).resolves.toStrictEqual([]);
    expect(sends).toBe(3);
  });

  // A batched page read whose second send is a 503 item with an empty
  // Retry-After: the item's own (empty) value decides the retry, never the
  // batch's, so the default backoff applies.
  const batchedRetry = (
    outerRetryAfter: string,
    rateLimit?: { maxAttempts: number; maxWaitMs: number }
  ) => {
    let sends = 0;
    const client = createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      credentialTransport: "body",
      fetch: async () => {
        sends += 1;
        if (sends === 2) {
          return Response.json(
            [
              {
                body: JSON.stringify({ error: { code: 100, message: "Busy" } }),
                code: 503,
                headers: [{ name: "Retry-After", value: "" }],
              },
            ],
            { headers: { "retry-after": outerRetryAfter } }
          );
        }
        const page =
          sends === 1
            ? {
                data: [],
                paging: {
                  next: "https://graph.facebook.com/v27.0/act_70001/instagram_accounts?after=2",
                },
              }
            : { data: [] };
        return Response.json([{ body: JSON.stringify(page), code: 200 }]);
      },
      ...(rateLimit ? { rateLimit } : {}),
    });
    return { client, sends: () => sends };
  };

  it("keeps an empty batched Retry-After over the batch's 60 s and recovers in three sends", async () => {
    const { client, sends } = batchedRetry("60");
    await expect(client.listInstagramAccounts()).resolves.toStrictEqual([]);
    expect(sends()).toBe(3);
  });

  it("keeps an empty batched Retry-After over the batch's 0 s and stops at two sends within 100 ms", async () => {
    const { client, sends } = batchedRetry("0", {
      maxAttempts: 2,
      maxWaitMs: 100,
    });
    await expect(client.listInstagramAccounts()).rejects.toBeDefined();
    expect(sends()).toBe(2);
  });

  it("takes the batch's trace when the batched item's own trace header is empty", async () => {
    const client = createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      credentialTransport: "body",
      fetch: async () =>
        Response.json(
          [
            {
              body: JSON.stringify(refusal),
              code: 400,
              headers: [{ name: "x-fb-trace-id", value: "" }],
            },
          ],
          { headers: { "x-fb-trace-id": "trace-batch" } }
        ),
      rateLimit: { maxAttempts: 1 },
    });
    await expect(
      client.getCampaign({ campaignId: "103" })
    ).rejects.toMatchObject({ fbtraceId: "trace-batch" });
  });

  it.each(calls)(
    "%s keeps the header trace on an HTTP error without a Graph body",
    async (_label, call) => {
      await expect(
        call(refusing({}, { "x-fb-request-id": "trace-header" }, 403))
      ).rejects.toMatchObject({ fbtraceId: "trace-header", type: "HTTPError" });
    }
  );
});

describe("Meta pagination with a null JSON body (#3190)", () => {
  const answering = (status: number) =>
    createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      fetch: async () =>
        Response.json(null, {
          headers: { "x-fb-trace-id": "trace-null" },
          status,
        }),
      rateLimit: { maxAttempts: 1 },
    });
  const reads = [
    [
      "getInsights",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.getInsights({
          level: "campaign",
          since: "2026-12-01",
          until: "2026-12-02",
        }),
    ],
    [
      "getPageAccess",
      (client: ReturnType<typeof createMetaAdsClient>) =>
        client.getPageAccess({ pageId: "501" }),
    ],
  ] as const;

  it.each(reads)(
    "%s reports contract drift with the trace at HTTP 200",
    async (_name, read) => {
      await expect(read(answering(200))).rejects.toMatchObject({
        name: "MetaAdsContractDriftError",
        providerRequestId: "trace-null",
      });
    }
  );

  it.each(reads)(
    "%s reports Meta's HTTP refusal with the trace at HTTP 400",
    async (_name, read) => {
      await expect(read(answering(400))).rejects.toMatchObject({
        code: 400,
        fbtraceId: "trace-null",
        name: "MetaAdsApiError",
        type: "HTTPError",
      });
    }
  );
});

describe("Meta transient Graph errors on a write (#2831)", () => {
  const answering = (error: Record<string, unknown>, status = 400) => {
    const sent: string[] = [];
    const client = createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      fetch: async (input, init) => {
        sent.push(
          `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`
        );
        return Response.json(
          { error: { message: "An unknown error occurred", ...error } },
          { headers: { "x-fb-trace-id": "trace-transient" }, status }
        );
      },
      rateLimit: { maxAttempts: 3, maxWaitMs: 0 },
    });
    return { client, sent };
  };
  type Client = ReturnType<typeof createMetaAdsClient>;
  const writes = [
    [
      "createCampaign",
      (client: Client) =>
        client.createCampaign({
          name: "Winter",
          objective: "OUTCOME_TRAFFIC",
          specialAdCategories: [],
          status: "PAUSED",
        }),
    ],
    [
      "createAdSet",
      (client: Client) =>
        client.createAdSet({
          billingEvent: "IMPRESSIONS",
          campaignId: "111",
          dailyBudget: 25,
          name: "Winter ad set",
          optimizationGoal: "LINK_CLICKS",
          targeting: { geo_locations: { countries: ["US"] } },
        }),
    ],
    [
      "createAdCreative",
      (client: Client) =>
        client.createAdCreative({ name: "Boost", objectStoryId: "501_7001" }),
    ],
    [
      "createAd",
      (client: Client) =>
        client.createAd({ adsetId: "111", creativeId: "112", name: "Ad" }),
    ],
    [
      "updateCampaign",
      (client: Client) =>
        client.updateCampaign({ campaignId: "103", status: "PAUSED" }),
    ],
    [
      "updateAdSet",
      (client: Client) =>
        client.updateAdSet({ adSetId: "111", status: "PAUSED" }),
    ],
    [
      "updateAd",
      (client: Client) => client.updateAd({ adId: "101", status: "PAUSED" }),
    ],
    ["deleteObject", (client: Client) => client.deleteObject({ id: "101" })],
    [
      "uploadAdImage",
      (client: Client) =>
        client.uploadAdImage({
          bytes: new TextEncoder().encode("image-bytes").buffer,
          filename: "square.png",
        }),
    ],
    [
      "uploadAdVideo",
      (client: Client) =>
        client.uploadAdVideo({ bytes: new Uint8Array([1, 2, 3]).buffer }),
    ],
  ] as const;
  const transient = [
    ["code 1", { code: 1 }],
    ["code 2", { code: 2 }],
    ["is_transient", { code: 100, is_transient: true }],
  ] as const;

  it.each(
    writes.flatMap(([name, write]) =>
      transient.map(([label, error]) => [name, label, write, error] as const)
    )
  )(
    "%s answered with %s is a transient write error, keeps the trace and is sent once",
    async (_name, _label, write, error) => {
      const { client, sent } = answering(error);
      await expect(write(client)).rejects.toMatchObject({
        fbtraceId: "trace-transient",
        name: "MetaAdsTransientWriteError",
        status: 400,
      });
      expect(sent).toHaveLength(1);
    }
  );

  it.each(writes)(
    "%s answered with any other Graph error stays a refusal",
    async (_name, write) => {
      const { client } = answering({ code: 100, is_transient: false });
      const failure = await write(client).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        code: 100,
        fbtraceId: "trace-transient",
        name: "MetaAdsApiError",
      });
      expect(classifyMetaCodeModeError(failure).code).toBe("provider_refused");
    }
  );

  it.each(transient)(
    "a validate-only dry run answered with %s stays a refusal: it writes nothing",
    async (_label, error) => {
      const { client } = answering(error);
      await expect(
        client.validateCreate({
          input: { adsetId: "111", creativeId: "112", name: "Ad" },
          kind: "ad",
        })
      ).rejects.toMatchObject({
        fbtraceId: "trace-transient",
        name: "MetaAdsApiError",
      });
    }
  );

  it.each(transient)(
    "a read answered with %s stays a refusal",
    async (_label, error) => {
      const { client } = answering(error);
      await expect(
        client.getCampaign({ campaignId: "103" })
      ).rejects.toMatchObject({
        fbtraceId: "trace-transient",
        name: "MetaAdsApiError",
      });
    }
  );

  it("reaches Code Mode as provider_ambiguous with Meta's trace", async () => {
    const { client } = answering({ code: 2 });
    const failure = await client
      .createCampaign({
        name: "Winter",
        objective: "OUTCOME_TRAFFIC",
        specialAdCategories: [],
        status: "PAUSED",
      })
      .catch((error: unknown) => error);
    expect(classifyMetaCodeModeError(failure)).toStrictEqual({
      code: "provider_ambiguous",
      providerRequestId: "trace-transient",
    });
  });

  it("stays a MetaAdsApiError with Meta's own code for other callers", async () => {
    const { client } = answering({ code: 2 });
    const failure = await client
      .createAd({ adsetId: "111", creativeId: "112", name: "Ad" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MetaAdsApiError);
    expect(failure).toMatchObject({
      code: 2,
      method: "POST",
      name: "MetaAdsTransientWriteError",
      path: "/v27.0/act_70001/ads",
    });
  });

  it("still waits out a throttle marked transient rather than calling it ambiguous", async () => {
    let sends = 0;
    const client = createMetaAdsClient({
      accessToken: "synthetic-meta-token",
      adAccountId: "act_70001",
      fetch: async () => {
        sends += 1;
        return sends === 1
          ? Response.json(
              {
                error: {
                  code: 17,
                  is_transient: true,
                  message: "User request limit reached",
                },
              },
              { headers: { "retry-after": "0" }, status: 400 }
            )
          : Response.json({ id: "101" });
      },
      rateLimit: { maxAttempts: 2, maxWaitMs: 100 },
    });
    await expect(
      client.createAd({ adsetId: "111", creativeId: "112", name: "Ad" })
    ).resolves.toMatchObject({ id: "101" });
    expect(sends).toBe(2);
  });
});
