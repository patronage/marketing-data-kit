import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  classifyLinkedInCodeModeError,
  linkedInCodeModeInventory,
} from "./code-mode.js";
import { createLinkedInAdsClient } from "./index.js";

const adAccountId = "80001";
const account = `urn:li:sponsoredAccount:${adAccountId}`;
const campaign = { account, id: 401, name: "hidden", status: "ACTIVE" };
const group = { ...campaign, id: 501 };
const creative = {
  account,
  id: "urn:li:sponsoredCreative:601",
  campaign: "urn:li:sponsoredCampaign:401",
  intendedStatus: "PAUSED",
  content: { reference: "hidden" },
};
const creativeRead = { campaignId: "401", id: "601", status: "PAUSED" };
const summary = { currency: "USD", status: "ACTIVE" };
const details = {
  ...summary,
  id: Number(adAccountId),
  name: "hidden",
  reference: "hidden",
};
const range = { since: "2026-12-08", until: "2026-12-09" };

function fixture() {
  const transport = vi.fn<typeof fetch>();
  const client = createLinkedInAdsClient({
    accessToken: "synthetic-access",
    adAccountId,
    fetch: transport,
  });
  return { client, transport };
}

function read(name: keyof typeof linkedInCodeModeInventory) {
  const method = linkedInCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "read") {
    throw new TypeError("Expected a read");
  }
  return method;
}

describe("LinkedIn Ads Code Mode reporting", () => {
  it.each([
    ["getAdAccount", {}, details, summary],
    [
      "getCampaign",
      { campaignId: "401" },
      campaign,
      { id: "401", status: "ACTIVE" },
    ],
    [
      "getCampaignGroup",
      { campaignGroupId: "501" },
      group,
      { id: "501", status: "ACTIVE" },
    ],
    ["getCreative", { creativeId: "601" }, creative, creativeRead],
  ] as const)(
    "returns only the safe %s summary",
    async (name, input, reply, value) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(Response.json(reply));
      const result = await read(name)
        .prepare(input)
        .run(client, adAccountId, new AbortController().signal);
      expect(result.value).toStrictEqual(value);
    }
  );

  it.each([
    ["listCampaigns", {}, details, campaign, { id: "401", status: "ACTIVE" }],
    ["listCampaignGroups", {}, details, group, { id: "501", status: "ACTIVE" }],
    ["listCreatives", { campaignId: "401" }, campaign, creative, creativeRead],
  ] as const)(
    "scopes %s to the account and refuses a mixed-owner page",
    async (name, input, owner, entity, expected) => {
      const { client, transport } = fixture();
      const { run } = read(name).prepare(input);
      const { signal } = new AbortController();
      transport
        .mockResolvedValueOnce(Response.json(owner))
        .mockResolvedValueOnce(
          Response.json({
            elements: [entity],
            metadata: { nextPageToken: "private-cursor" },
          })
        )
        .mockResolvedValueOnce(Response.json(owner))
        .mockResolvedValueOnce(
          Response.json({
            elements: [
              entity,
              { ...entity, account: "urn:li:sponsoredAccount:80002" },
            ],
          })
        );
      const { value } = await run(client, adAccountId, signal);
      expect(value).toStrictEqual({
        rows: [expected],
        rowCount: 1,
        truncated: true,
      });
      expect(read(name).description.includes("ACTIVE, DRAFT and PAUSED")).toBe(
        name !== "listCreatives"
      );
      await expect(
        run(client, adAccountId, signal).catch(classifyLinkedInCodeModeError)
      ).resolves.toStrictEqual({ code: "target_unverified" });
    }
  );

  const organizationUrn = "urn:li:organization:90001";
  const fullCampaign = {
    ...campaign,
    associatedEntity: organizationUrn,
    campaignGroup: "urn:li:sponsoredCampaignGroup:501",
    costType: "CPC",
    dailyBudget: { amount: "7", currencyCode: "USD" },
    locale: { country: "US", language: "en" },
    objectiveType: "ENGAGEMENT",
    optimizationTargetType: "NONE",
    runSchedule: { end: 1_798_761_600_000, start: 1_797_206_400_000 },
    status: "DRAFT",
    targetingCriteria: {
      exclude: {
        or: { "urn:li:adTargetingFacet:employers": [organizationUrn] },
      },
      include: {
        and: [
          {
            or: {
              "urn:li:adTargetingFacet:locations": ["urn:li:geo:102095887"],
            },
          },
          {
            or: {
              "urn:li:adTargetingFacet:interfaceLocales": [
                "urn:li:locale:en_US",
              ],
            },
          },
        ],
      },
    },
    totalBudget: { amount: "100.50", currencyCode: "USD" },
    unitCost: { amount: "2", currencyCode: "USD" },
  };

  it("returns the campaign fields an operator needs to verify a write (#3149)", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json(fullCampaign));
    const result = await read("getCampaign")
      .prepare({ campaignId: "401" })
      .run(client, adAccountId, new AbortController().signal, {
        organizationUrn,
      });
    expect(result.value).toStrictEqual({
      campaignGroupId: "501",
      costType: "CPC",
      dailyBudget: { amount: "7", currencyCode: "USD" },
      endTime: "2027-01-01T00:00:00.000Z",
      id: "401",
      locale: { country: "US", language: "en" },
      objectiveType: "ENGAGEMENT",
      optimizationTargetType: "NONE",
      startTime: "2026-12-14T00:00:00.000Z",
      status: "DRAFT",
      targetingCriteria: {
        exclude: {
          or: {
            "urn:li:adTargetingFacet:employers": [
              "[redacted-linkedin-identifier]",
            ],
          },
        },
        include: fullCampaign.targetingCriteria.include,
      },
      totalBudget: { amount: "100.50", currencyCode: "USD" },
      unitCost: { amount: "2", currencyCode: "USD" },
    });
    expect(JSON.stringify(result.value)).not.toContain("hidden");
    expect(JSON.stringify(result.value)).not.toContain(account);
  });

  it("leaves out a field it cannot read safely and names it, keeping the rest (#3149)", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({
        ...fullCampaign,
        objectiveType: "website visit",
        targetingCriteria: { include: { and: [] }, unknownRule: true },
      })
    );
    const result = await read("getCampaign")
      .prepare({ campaignId: "401" })
      .run(client, adAccountId, new AbortController().signal);
    expect(result.value).toMatchObject({
      dailyBudget: { amount: "7", currencyCode: "USD" },
      id: "401",
      status: "DRAFT",
      unreadableFields: ["objectiveType", "targetingCriteria"],
    });
    expect(result.value).not.toHaveProperty("targetingCriteria");
    expect(result.value).not.toHaveProperty("objectiveType");
  });

  // Each response reaches the real client through the transport: a field
  // the client's strict parser rejects must not discard the whole read.
  it.each([
    [
      "a budget without its currency",
      { dailyBudget: { amount: "7" } },
      "dailyBudget",
    ],
    ["a locale without its country", { locale: { language: "en" } }, "locale"],
    [
      "a schedule start that is not a time",
      { runSchedule: { start: "soon" } },
      "startTime",
    ],
    [
      "free text in a targeting value",
      {
        targetingCriteria: {
          include: {
            and: [
              {
                or: {
                  "urn:li:adTargetingFacet:employers": [
                    "urn:li:organization:90002",
                    "call 555 0100 for the list",
                  ],
                },
              },
            ],
          },
        },
      },
      "targetingCriteria",
    ],
    [
      "a targeting facet that is not a URN",
      {
        targetingCriteria: {
          include: { and: [{ or: { locations: ["urn:li:geo:102095887"] } }] },
        },
      },
      "targetingCriteria",
    ],
  ] as const)(
    "keeps the id, status and every valid field around %s (#3149)",
    async (_label, change, field) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(
        Response.json({ ...fullCampaign, ...change })
      );
      const result = await read("getCampaign")
        .prepare({ campaignId: "401" })
        .run(client, adAccountId, new AbortController().signal, {
          organizationUrn,
        });
      expect(result.value).toMatchObject({
        campaignGroupId: "501",
        id: "401",
        objectiveType: "ENGAGEMENT",
        status: "DRAFT",
        totalBudget: { amount: "100.50", currencyCode: "USD" },
        unreadableFields: [field],
      });
      expect(result.value).not.toHaveProperty(field);
      expect(JSON.stringify(result.value)).not.toContain("555 0100");
      const url = transport.mock.calls[0]?.[0];
      expect(String(url)).toContain(
        `/rest/adAccounts/${adAccountId}/adCampaigns/401`
      );
    }
  );

  /** getCampaign through the real client, with one targeting. */
  async function readTargeting(targetingCriteria: unknown) {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({ ...fullCampaign, targetingCriteria })
    );
    const result = await read("getCampaign")
      .prepare({ campaignId: "401" })
      .run(client, adAccountId, new AbortController().signal, {
        organizationUrn,
      });
    return result.value as Record<string, unknown>;
  }
  const locations = "urn:li:adTargetingFacet:locations";
  const only = (facets: Record<string, string[]>) => ({
    include: { and: [{ or: facets }] },
  });

  it.each([
    [
      "a location that is not a numeric geo",
      only({ [locations]: ["urn:li:geo:call_me_for_the_list"] }),
    ],
    [
      "another entity under locations",
      only({ [locations]: ["urn:li:madeup:free-text"] }),
    ],
    [
      "the Company Page as a facet key",
      only({ [organizationUrn]: ["urn:li:geo:102095887"] }),
    ],
    [
      "a facet LinkedIn does not document",
      only({ "urn:li:adTargetingFacet:madeUp": ["urn:li:geo:102095887"] }),
    ],
    ["a bare facet key", only({ locations: ["urn:li:geo:102095887"] })],
    // LinkedIn documents only audienceMatchingSegments and dynamicSegments.
    [
      "the undocumented segments facet",
      only({ "urn:li:adTargetingFacet:segments": ["urn:li:adSegment:101"] }),
    ],
    [
      "an open-ended age range",
      only({ "urn:li:adTargetingFacet:ageRanges": ["urn:li:ageRange:(25,)"] }),
    ],
    [
      "an inverted staff count range",
      only({
        "urn:li:adTargetingFacet:staffCountRanges": [
          "urn:li:staffCountRange:(99,1)",
        ],
      }),
    ],
    [
      "an age range that is not a LinkedIn bucket",
      only({
        "urn:li:adTargetingFacet:ageRanges": ["urn:li:ageRange:(20,30)"],
      }),
    ],
    [
      "one bad clause beside a valid one",
      {
        include: {
          and: [
            { or: { [locations]: ["urn:li:geo:102095887"] } },
            {
              or: {
                "urn:li:adTargetingFacet:staffCountRanges": [
                  "urn:li:staffCountRange:(99,1)",
                ],
              },
            },
          ],
        },
      },
    ],
    [
      "an unknown targeting key",
      { ...only({ [locations]: ["urn:li:geo:102095887"] }), note: "call me" },
    ],
  ])(
    "leaves out the whole targeting for %s (#3149)",
    async (_label, targeting) => {
      const value = await readTargeting(targeting);
      expect(value).not.toHaveProperty("targetingCriteria");
      expect(value.unreadableFields).toStrictEqual(["targetingCriteria"]);
      expect(value.id).toBe("401");
      const text = JSON.stringify(value);
      for (const leak of [
        "call_me",
        "free-text",
        "90001",
        "madeUp",
        "call me",
      ]) {
        expect(text).not.toContain(leak);
      }
    }
  );

  it("reads documented segment facets and LinkedIn's range buckets (#3149)", async () => {
    const targeting = {
      exclude: {
        or: {
          "urn:li:adTargetingFacet:dynamicSegments": ["urn:li:adSegment:202"],
        },
      },
      include: {
        and: [
          {
            or: {
              "urn:li:adTargetingFacet:audienceMatchingSegments": [
                "urn:li:adSegment:101",
              ],
            },
          },
          {
            or: {
              "urn:li:adTargetingFacet:ageRanges": [
                "urn:li:ageRange:(18,24)",
                "urn:li:ageRange:(55,2147483647)",
              ],
            },
          },
          {
            or: {
              "urn:li:adTargetingFacet:staffCountRanges": [
                "urn:li:staffCountRange:(1,1)",
                "urn:li:staffCountRange:(10001,2147483647)",
              ],
            },
          },
          {
            or: {
              "urn:li:adTargetingFacet:growthRate": [
                "urn:li:growthRate:(-2147483647,0)",
              ],
            },
          },
        ],
      },
    };
    const value = await readTargeting(targeting);
    expect(value.targetingCriteria).toStrictEqual(targeting);
    expect(value).not.toHaveProperty("unreadableFields");
  });

  it("decodes an encoded facet and value once, then redacts the Page (#3149)", async () => {
    const value = await readTargeting({
      exclude: {
        or: {
          "urn%3Ali%3AadTargetingFacet%3Aemployers": [
            "urn%3Ali%3Aorganization%3A90001",
          ],
        },
      },
      include: {
        and: [{ or: { [locations]: ["urn%3Ali%3Ageo%3A102095887"] } }],
      },
    });
    expect(value.targetingCriteria).toStrictEqual({
      exclude: {
        or: {
          "urn:li:adTargetingFacet:employers": [
            "[redacted-linkedin-identifier]",
          ],
        },
      },
      include: { and: [{ or: { [locations]: ["urn:li:geo:102095887"] } }] },
    });
    expect(value).not.toHaveProperty("unreadableFields");
  });

  it.each([
    ["a number", 40, { amount: "40" }],
    ["a decimal string", "40.5", { amount: "40.5" }],
    ["an amount without currency", { amount: "40" }, { amount: "40" }],
    [
      "a money object",
      { amount: "40", currencyCode: "USD" },
      { amount: "40", currencyCode: "USD" },
    ],
  ] as const)(
    "reads a group's shared daily budget sent as %s, never inferring a currency (#3149)",
    async (_label, dailyBudget, expected) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(
        Response.json({ ...group, dailyBudget, status: "DRAFT" })
      );
      const result = await read("getCampaignGroup")
        .prepare({ campaignGroupId: "501" })
        .run(client, adAccountId, new AbortController().signal);
      expect(result.value).toStrictEqual({
        dailyBudget: expected,
        id: "501",
        status: "DRAFT",
      });
    }
  );

  // The client's decoder accepts these; the read holds its output to the
  // bounded amount and optional three-letter currency before echoing it.
  const malformedGroupBudgets = [
    ["a non-numeric amount", { amount: "forty" }],
    ["a negative amount", { amount: "-5", currencyCode: "USD" }],
    ["a free-text currency", { amount: "40", currencyCode: "call me" }],
    ["a URN as the amount", { amount: "urn:li:geo:102095887" }],
    ["a 129-digit scalar", "9".repeat(129)],
  ] as const;
  const budgetLeaks = ["forty", "-5", "call me", "urn:li:geo", "9".repeat(21)];

  it.each(malformedGroupBudgets)(
    "getCampaignGroup names a group daily budget with %s and keeps the rest (#3149)",
    async (_label, dailyBudget) => {
      const { client, transport } = fixture();
      transport.mockResolvedValueOnce(
        Response.json({ ...group, dailyBudget, status: "DRAFT" })
      );
      const result = await read("getCampaignGroup")
        .prepare({ campaignGroupId: "501" })
        .run(client, adAccountId, new AbortController().signal);
      expect(result.value).toStrictEqual({
        id: "501",
        status: "DRAFT",
        unreadableFields: ["dailyBudget"],
      });
      const text = JSON.stringify(result.value);
      for (const leak of budgetLeaks) {
        expect(text).not.toContain(leak);
      }
    }
  );

  it.each(malformedGroupBudgets)(
    "listCampaignGroups names a group daily budget with %s and keeps the row (#3149)",
    async (_label, dailyBudget) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(
          Response.json({
            elements: [{ ...group, dailyBudget, status: "DRAFT" }],
          })
        );
      const result = await read("listCampaignGroups")
        .prepare({})
        .run(client, adAccountId, new AbortController().signal);
      expect(result.value).toStrictEqual({
        rowCount: 1,
        rows: [
          { id: "501", status: "DRAFT", unreadableFields: ["dailyBudget"] },
        ],
        truncated: false,
      });
      const text = JSON.stringify(result.value);
      for (const leak of budgetLeaks) {
        expect(text).not.toContain(leak);
      }
    }
  );

  it("names a group daily budget it cannot read (#3149)", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({ ...group, dailyBudget: "forty", status: "DRAFT" })
    );
    const result = await read("getCampaignGroup")
      .prepare({ campaignGroupId: "501" })
      .run(client, adAccountId, new AbortController().signal);
    expect(result.value).toStrictEqual({
      id: "501",
      status: "DRAFT",
      unreadableFields: ["dailyBudget"],
    });
  });

  it("keeps campaign budgets strict: an amount without currency is unreadable (#3149)", async () => {
    const value = await readTargeting(fullCampaign.targetingCriteria);
    expect(value.dailyBudget).toStrictEqual({
      amount: "7",
      currencyCode: "USD",
    });
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({ ...fullCampaign, dailyBudget: 7 })
    );
    const result = await read("getCampaign")
      .prepare({ campaignId: "401" })
      .run(client, adAccountId, new AbortController().signal);
    expect(result.value).toMatchObject({ unreadableFields: ["dailyBudget"] });
  });

  it("reads a campaign group's shared daily budget (#3149)", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({
        ...group,
        budgetOptimization: { budgetOptimizationStrategy: "DYNAMIC" },
        dailyBudget: { amount: "40", currencyCode: "USD" },
        runSchedule: { start: 1_797_206_400_000 },
        status: "DRAFT",
        totalBudget: { amount: "500", currencyCode: "USD" },
      })
    );
    const result = await read("getCampaignGroup")
      .prepare({ campaignGroupId: "501" })
      .run(client, adAccountId, new AbortController().signal);
    expect(result.value).toStrictEqual({
      budgetOptimizationStrategy: "DYNAMIC",
      dailyBudget: { amount: "40", currencyCode: "USD" },
      id: "501",
      startTime: "2026-12-14T00:00:00.000Z",
      status: "DRAFT",
      totalBudget: { amount: "500", currencyCode: "USD" },
    });
  });

  it("lists campaigns with the same fields except targeting (#3149)", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(Response.json({ elements: [fullCampaign] }));
    const { value } = await read("listCampaigns")
      .prepare({})
      .run(client, adAccountId, new AbortController().signal);
    const [row] = (value as { rows: Record<string, unknown>[] }).rows;
    expect(row).toMatchObject({
      campaignGroupId: "501",
      dailyBudget: { amount: "7", currencyCode: "USD" },
      status: "DRAFT",
    });
    expect(row).not.toHaveProperty("targetingCriteria");
  });

  it("returns a creative's campaign and sponsored post (#3149)", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      Response.json({
        ...creative,
        content: { reference: "urn:li:share:7001" },
        isServing: false,
        name: "hidden",
        review: { status: "PENDING" },
      })
    );
    const result = await read("getCreative")
      .prepare({ creativeId: "601" })
      .run(client, adAccountId, new AbortController().signal);
    expect(result.value).toStrictEqual({
      campaignId: "401",
      id: "601",
      isServing: false,
      postUrn: "urn:li:share:7001",
      reviewStatus: "PENDING",
      status: "PAUSED",
    });
  });

  it.each([
    [2, true],
    [1, false],
  ] as const)(
    "reports truncation from a total of %i without a next page token",
    async (total, truncated) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(
          Response.json({ elements: [campaign], paging: { total } })
        );
      const { value } = await read("listCampaigns")
        .prepare({})
        .run(client, adAccountId, new AbortController().signal);
      expect(value).toMatchObject({ rowCount: 1, truncated });
    }
  );

  it("rejects a different connected account id", async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json({ ...details, id: 80_002 }));
    const { run } = read("getAdAccount").prepare({});
    await expect(
      run(client, adAccountId, new AbortController().signal).catch(
        classifyLinkedInCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("rejects a creative with a different parent campaign in the same account", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(campaign))
      .mockResolvedValueOnce(
        Response.json({
          elements: [{ ...creative, campaign: "urn:li:sponsoredCampaign:402" }],
        })
      );
    const { run } = read("listCreatives").prepare({ campaignId: "401" });
    await expect(
      run(client, adAccountId, new AbortController().signal).catch(
        classifyLinkedInCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  const analyticsInput = { ...range, pivot: "CAMPAIGN", fields: ["follows"] };
  const analyticsRow = { pivotValues: [creative.campaign], follows: 2 };

  it.each([
    ["getAnalytics", { pivot: "CAMPAIGN" }],
    ["getAnalyticsStatistics", { pivots: ["CAMPAIGN"] }],
  ] as const)(
    "preserves default %s spend as decimal strings",
    async (name, input) => {
      const { client, transport } = fixture();
      // LinkedIn's reporting examples, whole units and a high-precision total.
      const rows = ["0.0", "19.91833", "20", "80.000000000000000001"].map(
        (costInLocalCurrency) => ({
          pivotValues: [creative.campaign],
          costInLocalCurrency,
        })
      );
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(
          Response.json({
            elements: rows.map((row) => ({ ...row, costInUsd: "244.85000" })),
          })
        );
      const { value } = await read(name)
        .prepare({ ...range, ...input })
        .run(client, adAccountId, new AbortController().signal);
      expect(value).toHaveProperty("rows", rows);
      const url = new URL(String(transport.mock.calls[1]?.[0]));
      expect(url.searchParams.get("fields")?.split(",")).toContain(
        "costInLocalCurrency"
      );
    }
  );

  it("preserves requested monetary metrics and strips unrequested fields", async () => {
    const { client, transport } = fixture();
    const money = {
      costInLocalCurrency: "80.000000000000000001",
      costInUsd: "79.999999999999999999",
      conversionValueInLocalCurrency: "12.123456789012345678",
      costPerQualifiedLead: "8.0000000000000000001",
    };
    transport
      .mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(
        Response.json({ elements: [{ ...analyticsRow, ...money }] })
      );
    const { value } = await read("getAnalyticsStatistics")
      .prepare({ ...range, pivots: ["CAMPAIGN"], fields: Object.keys(money) })
      .run(client, adAccountId, new AbortController().signal);
    expect(value).toHaveProperty("rows", [
      { pivotValues: [creative.campaign], ...money },
    ]);
  });

  it.each([
    ["costInLocalCurrency", "80.000000000000000001 private-value"],
    ["costInLocalCurrency", 80],
    ["costInLocalCurrency", "-80"],
    ["costInLocalCurrency", `0.${"1".repeat(127)}`],
    ["costInLocalCurrency", "1".repeat(21)],
    ["costInUsd", "1e10"],
    ["conversionValueInLocalCurrency", "1.2.3"],
    ["costPerQualifiedLead", "1."],
    ["impressions", "private-value"],
    ["pivotValues", [401]],
  ] as const)(
    "rejects invalid %s without echoing %j",
    async (field, invalid) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(
          Response.json({
            elements: [{ ...analyticsRow, [field]: invalid }],
          })
        );
      const { run } = read("getAnalytics").prepare({
        ...analyticsInput,
        fields: [field],
      });
      await expect(
        run(client, adAccountId, new AbortController().signal).catch(
          classifyLinkedInCodeModeError
        )
      ).resolves.toStrictEqual({ code: "invalid_output", field });
    }
  );

  it("omits validation paths outside the reporting schema", () => {
    const result = z.object({ privateField: z.string() }).safeParse({});
    expect(classifyLinkedInCodeModeError(result.error)).toStrictEqual({
      code: "invalid_output",
    });
  });

  it("rejects an analytics row for a different account despite the matching pivot", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(
        Response.json({
          elements: [
            { ...analyticsRow, account: "urn:li:sponsoredAccount:80002" },
          ],
        })
      );
    const { run } = read("getAnalytics").prepare(analyticsInput);
    await expect(
      run(client, adAccountId, new AbortController().signal).catch(
        classifyLinkedInCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it.each(["getAnalytics", "getAnalyticsStatistics"] as const)(
    "warns about inconclusive empty %s results",
    async (name) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(Response.json({ elements: [] }));
      const { run } = read(name).prepare(
        name === "getAnalytics"
          ? analyticsInput
          : { ...range, pivots: ["CAMPAIGN"] }
      );
      const { value } = await run(
        client,
        adAccountId,
        new AbortController().signal
      );
      expect(value).toMatchObject({
        rows: [],
        complete: false,
        truncated: false,
        warnings: [expect.stringContaining("read access")],
      });
    }
  );

  it.each([
    [
      { start: 0, count: 1, total: 2 },
      { start: 0, count: 1, total: 2, nextStart: 1 },
    ],
    [
      { links: [{ rel: "next", href: "private-url" }] },
      { start: 0, count: 1, total: 1 },
    ],
  ])(
    "reports incomplete analytics without returning provider links %j",
    async (paging, expected) => {
      const { client, transport } = fixture();
      transport
        .mockResolvedValueOnce(Response.json(details))
        .mockResolvedValueOnce(
          Response.json({ elements: [analyticsRow], paging })
        );
      const { run } = read("getAnalytics").prepare(analyticsInput);
      const { value } = await run(
        client,
        adAccountId,
        new AbortController().signal
      );
      expect(value).toStrictEqual({
        rows: [analyticsRow],
        rowCount: 1,
        paging: expected,
        complete: false,
        truncated: true,
        warnings: [expect.stringContaining("Narrow")],
      });
    }
  );

  it("refuses arbitrary text in analytics paging offsets", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(
        Response.json({
          elements: [analyticsRow],
          paging: { nextStart: "private-url" },
        })
      );
    const { run } = read("getAnalytics").prepare(analyticsInput);
    await expect(
      run(client, adAccountId, new AbortController().signal).catch(
        classifyLinkedInCodeModeError
      )
    ).resolves.toStrictEqual({ code: "invalid_output", field: "nextStart" });
  });

  it("marks the LinkedIn element cap incomplete without a next link", async () => {
    const { client, transport } = fixture();
    transport
      .mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(
        Response.json({
          elements: Array.from({ length: 15_000 }, () => analyticsRow),
        })
      );
    const { run } = read("getAnalytics").prepare(analyticsInput);
    const { value } = await run(
      client,
      adAccountId,
      new AbortController().signal
    );
    expect(value).toMatchObject({
      rowCount: 15_000,
      complete: false,
      truncated: true,
    });
  });

  it("checks each statistics pivot and rejects a mismatched creative", async () => {
    const { client, transport } = fixture();
    const { run } = read("getAnalyticsStatistics").prepare({
      ...range,
      campaigns: ["401"],
      creatives: ["601"],
      pivots: ["CAMPAIGN", "CREATIVE"],
      fields: ["follows"],
    });
    transport
      .mockResolvedValueOnce(Response.json(campaign))
      .mockResolvedValueOnce(Response.json(creative))
      .mockResolvedValueOnce(
        Response.json({
          elements: [
            {
              pivotValues: [creative.campaign, "urn:li:sponsoredCreative:602"],
              follows: 3,
            },
          ],
        })
      );
    await expect(
      run(client, adAccountId, new AbortController().signal).catch(
        classifyLinkedInCodeModeError
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it.each([
    { campaigns: [] },
    { creatives: ["401,402"] },
    { fields: ["reference"] },
    { until: "2026-11-01" },
  ])("rejects malformed analytics inputs %j", (invalid) => {
    expect(
      read("getAnalytics").inputSchema.safeParse({
        ...range,
        pivot: "CAMPAIGN",
        ...invalid,
      }).success
    ).toBeFalsy();
  });
});
