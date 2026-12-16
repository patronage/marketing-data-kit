import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  classifyGoogleCodeModeError,
  googleCodeModeInventory,
} from "./code-mode.js";
import { createGoogleAdsClient } from "./index.js";

const CUSTOMER_ID = "7000000001";
const FOREIGN_ID = "7000000002";
const RANGE = { since: "2026-12-01", until: "2026-12-09" };

function read(name: keyof typeof googleCodeModeInventory) {
  const method = googleCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return method;
}

/** Answers each request in turn; records every GAQL query and service body. */
function google(...replies: Response[]) {
  const queries: string[] = [];
  const bodies: unknown[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body)) as { query?: string };
    if (String(url).includes(":generateAdGroupThemes")) {
      bodies.push(body);
    } else if (body.query) {
      queries.push(body.query);
    }
    const reply = replies.shift();
    if (!reply) {
      throw new Error(`Unexpected request to ${String(url)}`);
    }
    return reply;
  });
  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "synthetic-access" },
    fetch: transport,
  });
  return { bodies, client, queries, transport };
}

const customerLookup = () =>
  Response.json({ results: [{ customer: { id: CUSTOMER_ID } }] });
const adGroup = (adGroupId: string, customer = CUSTOMER_ID) => ({
  adGroup: {
    id: adGroupId,
    resourceName: `customers/${customer}/adGroups/${adGroupId}`,
  },
});
const traced = (results: unknown[], requestId: string) =>
  Response.json({ results }, { headers: { "request-id": requestId } });

const run = (
  name: keyof typeof googleCodeModeInventory,
  input: unknown,
  client: ReturnType<typeof google>["client"]
) =>
  read(name)
    .prepare(input)
    .run(client, CUSTOMER_ID, new AbortController().signal);

describe("getAdGroupThemes over several ad groups", () => {
  const ids = ["501", "502", "503"];

  it("checks every ad group in one lookup and sends exactly those resources", async () => {
    const { bodies, client, queries } = google(
      customerLookup(),
      traced(
        ids.map((adGroupId) => adGroup(adGroupId)),
        "trace-lookup"
      ),
      Response.json(
        {
          adGroupKeywordSuggestions: [
            {
              keywordText: "synthetic seed",
              suggestedAdGroup: `customers/${CUSTOMER_ID}/adGroups/503`,
              suggestedCampaign: `customers/${CUSTOMER_ID}/campaigns/401`,
              suggestedMatchType: "PHRASE",
            },
          ],
          unusableAdGroups: [
            {
              adGroup: `customers/${CUSTOMER_ID}/adGroups/502`,
              campaign: `customers/${CUSTOMER_ID}/campaigns/401`,
            },
          ],
        },
        { headers: { "request-id": "trace-themes" } }
      )
    );
    const method = read("getAdGroupThemes");
    const prepared = method.prepare({
      adGroupIds: ids,
      keywords: ["synthetic seed"],
    });
    // Several ad groups have no single audited target.
    expect(prepared.objectId).toBeUndefined();
    const result = await prepared.run(
      client,
      CUSTOMER_ID,
      new AbortController().signal
    );
    expect(queries[1]).toBe(
      "SELECT ad_group.id, ad_group.resource_name FROM ad_group WHERE ad_group.id IN (501, 502, 503) LIMIT 4"
    );
    expect(bodies).toStrictEqual([
      {
        adGroups: ids.map(
          (adGroupId) => `customers/${CUSTOMER_ID}/adGroups/${adGroupId}`
        ),
        customerId: CUSTOMER_ID,
        keywords: ["synthetic seed"],
      },
    ]);
    expect(result.providerRequestId).toBe("trace-themes");
    expect(result.returnedObjectIds).toStrictEqual(["503", "502"]);
  });

  it("keeps the single ad group as the audited target", () => {
    expect(
      read("getAdGroupThemes").prepare({
        adGroupIds: ["501"],
        keywords: ["synthetic seed"],
      }).objectId
    ).toBe("501");
  });

  it.each([
    [
      "another customer's",
      [adGroup("501"), adGroup("502", FOREIGN_ID)],
      // The audit names the requested id the foreign row answered for.
      "502",
    ],
    ["a missing", [adGroup("501"), adGroup("503")], "502"],
    ["a repeated", [adGroup("501"), adGroup("501"), adGroup("503")], undefined],
    [
      "an unrequested",
      [adGroup("501"), adGroup("502"), adGroup("503"), adGroup("504")],
      undefined,
    ],
  ] as const)(
    "refuses %s ad group with the lookup's trace before the themes request",
    async (_label, rows, refusedObjectId) => {
      const { bodies, client } = google(
        customerLookup(),
        traced([...rows], "trace-lookup")
      );
      await expect(
        run(
          "getAdGroupThemes",
          { adGroupIds: ids, keywords: ["synthetic seed"] },
          client
        ).catch(classifyGoogleCodeModeError)
      ).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: "trace-lookup",
        ...(refusedObjectId ? { refusedObjectId } : {}),
      });
      expect(bodies).toHaveLength(0);
    }
  );

  it("refuses suggestions that name an unrequested ad group, with the service's trace", async () => {
    const { client } = google(
      customerLookup(),
      traced([adGroup("501"), adGroup("502")], "trace-lookup"),
      Response.json(
        {
          adGroupKeywordSuggestions: [
            {
              suggestedAdGroup: `customers/${CUSTOMER_ID}/adGroups/509`,
              suggestedCampaign: `customers/${CUSTOMER_ID}/campaigns/401`,
            },
          ],
        },
        { headers: { "request-id": "trace-themes" } }
      )
    );
    await expect(
      run(
        "getAdGroupThemes",
        { adGroupIds: ["501", "502"], keywords: ["synthetic seed"] },
        client
      ).catch(classifyGoogleCodeModeError)
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-themes",
    });
  });

  it.each([
    { adGroupIds: [] },
    { adGroupIds: Array.from({ length: 101 }, (_, i) => String(i + 1)) },
    { adGroupIds: ["501", "501"] },
    { adGroupIds: ["0"] },
    { adGroupId: "501" },
  ])("refuses %j as invalid input", (input) => {
    expect(
      read("getAdGroupThemes").inputSchema.safeParse({
        keywords: ["synthetic seed"],
        ...input,
      }).success
    ).toBeFalsy();
  });

  it("accepts 100 ad groups", () => {
    expect(
      read("getAdGroupThemes").inputSchema.safeParse({
        adGroupIds: Array.from({ length: 100 }, (_, i) => String(i + 1)),
        keywords: ["synthetic seed"],
      }).success
    ).toBeTruthy();
  });
});

describe("getSearchTerms", () => {
  const campaign = {
    id: "401",
    name: "Synthetic campaign",
    resourceName: `customers/${CUSTOMER_ID}/campaigns/401`,
  };
  // A Dynamic Search Ads term no keyword matched, and a keyword term.
  const TERMS = [
    {
      adGroup: { id: "501", name: "Synthetic DSA ad group" },
      campaign,
      metrics: { clicks: "5", costMicros: "8000000", impressions: "120" },
      searchTermView: { searchTerm: "synthetic dsa term", status: "NONE" },
    },
    {
      adGroup: { id: "502", name: "Synthetic ad group" },
      campaign,
      metrics: { clicks: "3", costMicros: "2000000", impressions: "90" },
      searchTermView: { searchTerm: "synthetic term", status: "NONE" },
      segments: {
        keyword: { info: { matchType: "PHRASE", text: "synthetic" } },
      },
    },
  ];

  /**
   * Answers like Google: selecting any segments.keyword field drops rows no
   * Search keyword matched, and an unsegmented query carries no segment.
   * https://developers.google.com/google-ads/api/docs/reporting/segmentation#implicit_filtering_by_segment_selection
   */
  function keywordAwareGoogle() {
    const queries: string[] = [];
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      queries.push(query);
      if (query.includes("FROM customer")) {
        return customerLookup();
      }
      const segmented = query.includes("segments.keyword.");
      return Response.json({
        results: segmented
          ? TERMS.filter((row) => row.segments)
          : TERMS.map(({ segments: _segments, ...row }) => row),
      });
    });
    const client = createGoogleAdsClient({
      auth: { getAccessToken: async () => "synthetic-access" },
      fetch: transport,
    });
    return { client, queries };
  }
  const totalCost = (value: unknown) =>
    (value as { rows: { cost: number }[] }).rows.reduce(
      (sum, row) => sum + row.cost,
      0
    );

  it("keeps every term by default, as the report did", async () => {
    const { client, queries } = keywordAwareGoogle();
    const result = await run("getSearchTerms", { days: 30 }, client);
    expect(queries[1]).not.toContain("segments.keyword");
    expect(result.value).toMatchObject({ rowCount: 2, truncated: false });
    expect(totalCost(result.value)).toBe(10);
    for (const row of (result.value as { rows: object[] }).rows) {
      expect(row).not.toHaveProperty("matchedKeyword");
      expect(row).not.toHaveProperty("matchedKeywordMatchType");
    }
  });

  it("adds the matched keyword on request, leaving out unmatched terms", async () => {
    const { client, queries } = keywordAwareGoogle();
    const result = await run(
      "getSearchTerms",
      { days: 30, includeMatchedKeyword: true },
      client
    );
    expect(queries[1]).toContain(
      "segments.keyword.info.text,\n      segments.keyword.info.match_type,"
    );
    expect(result.value).toMatchObject({
      rowCount: 1,
      rows: [
        {
          matchedKeyword: "synthetic",
          matchedKeywordMatchType: "PHRASE",
          searchTerm: "synthetic term",
        },
      ],
      truncated: false,
    });
    expect(totalCost(result.value)).toBe(2);
  });

  it("says that the matched keyword leaves out DSA and Shopping terms", () => {
    const method = read("getSearchTerms");
    expect(method.description).toContain("Dynamic Search Ads and Shopping");
    expect(z.toJSONSchema(method.inputSchema, { io: "input" })).toMatchObject({
      properties: {
        includeMatchedKeyword: {
          description: expect.stringContaining("Dynamic Search Ads, Shopping"),
          type: "boolean",
        },
      },
    });
  });
});

describe("target_unverified carries the refusing response's request id", () => {
  const foreignCampaign = {
    campaign: {
      id: "401",
      name: "Synthetic campaign",
      resourceName: `customers/${FOREIGN_ID}/campaigns/401`,
    },
  };

  it.each([
    "getSearchTerms",
    "getVideoPerformance",
    "getGeographicPerformance",
    "getAssetPerformance",
  ] as const)(
    "names the page that carried another customer's row in %s",
    async (name) => {
      const { client } = google(
        customerLookup(),
        traced([foreignCampaign], "trace-foreign-page")
      );
      await expect(
        run(name, RANGE, client).catch(classifyGoogleCodeModeError)
      ).resolves.toStrictEqual({
        code: "target_unverified",
        providerRequestId: "trace-foreign-page",
      });
    }
  );

  it("names the page whose row is another campaign of the customer", async () => {
    const { client } = google(
      Response.json({
        results: [
          {
            campaign: {
              id: "401",
              resourceName: `customers/${CUSTOMER_ID}/campaigns/401`,
            },
            customer: { id: CUSTOMER_ID },
          },
        ],
      }),
      traced(
        [
          {
            campaign: {
              id: "402",
              resourceName: `customers/${CUSTOMER_ID}/campaigns/402`,
            },
          },
        ],
        "trace-other-campaign"
      )
    );
    await expect(
      run("getSearchTerms", { ...RANGE, campaignId: "401" }, client).catch(
        classifyGoogleCodeModeError
      )
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-other-campaign",
    });
  });

  it("names the ownership lookup that could not confirm the campaign", async () => {
    const { client, queries } = google(traced([], "trace-target-lookup"));
    await expect(
      run(
        "getCampaignPerformance",
        { ...RANGE, campaignId: "402" },
        client
      ).catch(classifyGoogleCodeModeError)
    ).resolves.toStrictEqual({
      code: "target_unverified",
      providerRequestId: "trace-target-lookup",
    });
    expect(queries).toHaveLength(1);
  });
});

describe("date ranges", () => {
  // The cap is new with the four rebuilt reads (#3123).
  it.each([
    "getCampaignPerformance",
    "getAdGroupPerformance",
    "getDevicePerformance",
    "getKeywordPerformance",
  ] as const)("%s bounds a since/until span to 1096 days", (name) => {
    const { inputSchema } = read(name);
    expect(
      inputSchema.safeParse({ since: "2023-12-14", until: "2026-12-13" })
        .success
    ).toBeTruthy();
    expect(
      inputSchema.safeParse({ since: "2023-12-13", until: "2026-12-13" })
        .success
    ).toBeFalsy();
  });

  // The existing reads keep the report's unbounded span.
  it.each([
    "getSearchTerms",
    "getVideoPerformance",
    "getGeographicPerformance",
    "getAssetPerformance",
  ] as const)("%s still accepts a span over 1096 days", (name) => {
    const { inputSchema } = read(name);
    expect(
      inputSchema.safeParse({ since: "2023-12-13", until: "2026-12-13" })
        .success
    ).toBeTruthy();
    expect(
      inputSchema.safeParse({ since: "2016-01-01", until: "2026-12-13" })
        .success
    ).toBeTruthy();
  });
});

// #3163: a refused read returns Google's code, field path and request id.
describe("getKeywordForecastMetrics refusals", () => {
  const forecast = {
    adGroups: [{ keywords: [{ matchType: "PHRASE", text: "synthetic seed" }] }],
    location: "2840",
  };
  const refused = (body: unknown, headers: Record<string, string> = {}) =>
    Response.json(body, { headers, status: 400 });

  it("sends only v24 fields and refuses the v23-only inputs by schema", async () => {
    const { client, transport } = google();
    transport.mockImplementationOnce(async () => customerLookup());
    transport.mockImplementationOnce(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(Object.keys(body).toSorted()).toStrictEqual([
        "campaign",
        "customerId",
      ]);
      expect(Object.keys(body.campaign as object).toSorted()).toStrictEqual([
        "adGroups",
        "biddingStrategy",
        "geoTargetConstants",
        "languageConstants",
      ]);
      return Response.json(
        { campaignForecastMetrics: { clicks: 4, costMicros: "5000000" } },
        { headers: { "request-id": "trace-forecast" } }
      );
    });
    await expect(
      run("getKeywordForecastMetrics", forecast, client)
    ).resolves.toMatchObject({
      providerRequestId: "trace-forecast",
      value: {
        averageCpaCents: null,
        averageCpcCents: null,
        clicks: 4,
        conversions: null,
        costCents: 500,
      },
    });
    // A spend that rounds to zero micros is refused by schema (#3208 r1).
    expect(
      read("getKeywordForecastMetrics").inputSchema.safeParse({
        ...forecast,
        biddingStrategy: {
          dailyTargetSpendDollars: 0.0000001,
          type: "MAXIMIZE_CONVERSIONS",
        },
      }).success
    ).toBeFalsy();
    // A forecast keyword keeps Google's 10-word limit, as the writes do.
    for (const [words, accepted] of [
      ["one two three four five six seven eight nine ten", true],
      ["one two three four five six seven eight nine ten eleven", false],
    ] as const) {
      expect(
        read("getKeywordForecastMetrics").inputSchema.safeParse({
          ...forecast,
          adGroups: [{ keywords: [{ text: words }] }],
        }).success
      ).toBe(accepted);
    }
    for (const retired of [
      { conversionRate: 0.1 },
      { negativeKeywords: [{ text: "jobs" }] },
      {
        adGroups: [
          { keywords: [{ maxCpcDollars: 1, text: "synthetic seed" }] },
        ],
      },
      {
        adGroups: [
          { keywords: [{ text: "synthetic seed" }], maxCpcDollars: 1 },
        ],
      },
    ]) {
      expect(() =>
        read("getKeywordForecastMetrics").prepare({ ...forecast, ...retired })
      ).toThrow(z.ZodError);
    }
  });

  it("returns a GoogleAdsFailure's code, field path and request id", async () => {
    const { client } = google(
      customerLookup(),
      refused({
        error: {
          code: 400,
          details: [
            {
              "@type":
                "type.googleapis.com/google.ads.googleads.v24.errors.GoogleAdsFailure",
              errors: [
                {
                  errorCode: { fieldError: "REQUIRED" },
                  location: {
                    fieldPathElements: [
                      { fieldName: "campaign" },
                      { fieldName: "ad_groups", index: 0 },
                      { fieldName: "keywords" },
                    ],
                  },
                  message: "The required field was not present.",
                },
              ],
              requestId: "gads-req-1",
            },
          ],
          message: "Request contains an invalid argument.",
          status: "INVALID_ARGUMENT",
        },
      })
    );
    const error = await run("getKeywordForecastMetrics", forecast, client).then(
      () => {},
      (error_: unknown) => error_
    );
    expect(classifyGoogleCodeModeError(error)).toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "REQUIRED",
        fieldPath: "campaign.ad_groups[0].keywords",
        message: "The required field was not present.",
        requestId: "gads-req-1",
        status: 400,
        title: "fieldError",
      },
      providerRequestId: "gads-req-1",
    });
  });

  it("explains a body Google could not parse, which carries no GoogleAdsFailure", async () => {
    const { client } = google(
      customerLookup(),
      refused({
        error: {
          code: 400,
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.BadRequest",
              fieldViolations: [
                {
                  description:
                    "Invalid JSON payload received. Unknown name \"geoModifiers\" at 'campaign': Cannot find field.",
                  field: "campaign",
                },
              ],
            },
          ],
          message:
            "Invalid JSON payload received. Unknown name \"geoModifiers\" at 'campaign': Cannot find field.",
          status: "INVALID_ARGUMENT",
        },
      })
    );
    const error = await run("getKeywordForecastMetrics", forecast, client).then(
      () => {},
      (error_: unknown) => error_
    );
    expect(classifyGoogleCodeModeError(error)).toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "INVALID_ARGUMENT",
        fieldPath: "campaign",
        message:
          "Invalid JSON payload received. Unknown name \"geoModifiers\" at 'campaign': Cannot find field.",
        status: 400,
      },
    });
  });

  it.each([
    ["a credential-named field", [{ fieldName: "access_token" }]],
    ["a session-named field", [{ fieldName: "userSessionHint" }]],
    ["a signature-named field", [{ fieldName: "customSignatureValue" }]],
    [
      "a credential-named field deeper in",
      [{ fieldName: "campaign" }, { fieldName: "client_secret" }],
    ],
    ["a field name with markup", [{ fieldName: "campaign<script>" }]],
    ["a negative index", [{ fieldName: "operations", index: -1 }]],
  ])("drops a field path with %s", async (_label, fieldPathElements) => {
    const { client } = google(
      customerLookup(),
      refused(
        {
          error: {
            details: [
              {
                errors: [
                  {
                    errorCode: { fieldError: "INVALID_VALUE" },
                    location: { fieldPathElements },
                  },
                ],
                requestId: "not a safe id!",
              },
            ],
          },
        },
        { "request-id": "trace-header" }
      )
    );
    const error = await run("getKeywordForecastMetrics", forecast, client).then(
      () => {},
      (error_: unknown) => error_
    );
    expect(classifyGoogleCodeModeError(error)).toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "INVALID_VALUE",
        requestId: "trace-header",
        status: 400,
        title: "fieldError",
      },
      providerRequestId: "trace-header",
    });
  });

  // One trace per response, header first, after the ledger's safe-trace
  // rule; providerError and the activity name the same one (#3208 r1).
  it.each([
    [
      "the header over a different body id",
      "trace-header",
      "trace-body",
      "trace-header",
    ],
    ["the body id when no header came", undefined, "trace-body", "trace-body"],
    [
      "the header when the body id reads like a credential",
      "trace-header",
      "synthetic-token",
      "trace-header",
    ],
    [
      "the body id when the header reads like a credential",
      "bearer-abc",
      "trace-body",
      "trace-body",
    ],
    [
      "nothing when neither id is safe",
      undefined,
      "synthetic-token",
      undefined,
    ],
  ])("names %s", async (_label, header, body, trace) => {
    const { client } = google(
      customerLookup(),
      refused(
        {
          error: {
            details: [
              {
                errors: [{ errorCode: { fieldError: "REQUIRED" } }],
                requestId: body,
              },
            ],
          },
        },
        header ? { "request-id": header } : {}
      )
    );
    const error = await run("getKeywordForecastMetrics", forecast, client).then(
      () => {},
      (error_: unknown) => error_
    );
    expect(classifyGoogleCodeModeError(error)).toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "REQUIRED",
        ...(trace ? { requestId: trace } : {}),
        status: 400,
        title: "fieldError",
      },
      ...(trace ? { providerRequestId: trace } : {}),
    });
  });
});
