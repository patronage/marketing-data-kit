/* oxlint-disable vitest/require-mock-type-parameters -- structural provider clients keep fixtures focused on lifecycle behavior. */

import { describe, expect, it, vi } from "vitest";

import { deployLinkedInWebsiteVisitResumable } from "./deployment.js";
import {
  activateLinkedInCampaign,
  linkedInActivationSchedule,
  buildLinkedInWebsiteVisitPlan,
  createLinkedInAdsClient,
  escapeLinkedInLittleText,
  LinkedInAdsApiError,
} from "./index.js";
import type {
  LinkedInAdsClient,
  LinkedInWebsiteVisitAd,
  LinkedInWebsiteVisitCampaignSpec,
} from "./index.js";

const ORGANIZATION = "urn:li:organization:1001";
/** A fixed clock for activation start dates. */
const NOW = 1_800_000_000_000;
const US = "urn:li:geo:103644278";
const CANADA = "urn:li:geo:101174742";

/**
 * The second use case: a Canadian nonprofit's French-language engagement
 * campaign, billed in CAD per 1,000 impressions. Nothing about it is
 * Patronage's own Move off WordPress campaign.
 */
function canadianNonprofitSpec(
  overrides: Partial<LinkedInWebsiteVisitCampaignSpec> = {}
): LinkedInWebsiteVisitCampaignSpec {
  return {
    ...spec(),
    campaignGroupName: "Banque alimentaire | Automne",
    campaignName: "Banque alimentaire | Bénévoles | Image",
    currencyCode: "CAD",
    dailyBudget: 40,
    locale: { country: "CA", language: "fr" },
    maxCpc: undefined,
    maxCpm: 18.5,
    objectiveType: "ENGAGEMENT",
    targetingCriteria: {
      include: {
        and: [{ or: { "urn:li:adTargetingFacet:locations": [CANADA] } }],
      },
    },
    ...overrides,
  };
}

function ad(id: string): LinkedInWebsiteVisitAd {
  return {
    callToAction: "LEARN_MORE",
    headline: `Headline ${id}`,
    id,
    image: `${id}.png`,
    introText: `Intro text for ${id}.`,
    landingPageUrl: `https://example.com/landing?v=${id}`,
  };
}

function spec(
  overrides: Partial<LinkedInWebsiteVisitCampaignSpec> = {}
): LinkedInWebsiteVisitCampaignSpec {
  return {
    ads: [ad("one"), ad("two")],
    campaignGroupName: "Example group",
    campaignName: "Example | Image | Connector",
    dailyBudget: 25,
    maxCpc: 8,
    organizationUrn: ORGANIZATION,
    politicalIntent: "NOT_POLITICAL",
    targetingCriteria: {
      include: { and: [{ or: { "urn:li:adTargetingFacet:locations": [US] } }] },
    },
    ...overrides,
  };
}

describe(buildLinkedInWebsiteVisitPlan, () => {
  it("builds a DRAFT manual-CPC website-visit campaign with an explicit bid", () => {
    const plan = buildLinkedInWebsiteVisitPlan(spec());

    expect(plan.campaignGroup).toStrictEqual({
      name: "Example group",
      status: "DRAFT",
    });
    expect(plan.campaign).toMatchObject({
      costType: "CPC",
      dailyBudget: { amount: "25", currencyCode: "USD" },
      objectiveType: "WEBSITE_VISIT",
      optimizationTargetType: "NONE",
      politicalIntent: "NOT_POLITICAL",
      status: "DRAFT",
      type: "SPONSORED_UPDATES",
      unitCost: { amount: "8", currencyCode: "USD" },
    });
    expect(plan.ads.map(({ name }) => name)).toStrictEqual(["one", "two"]);
  });

  it("accepts a daily budget below the old 50 USD brief floor", () => {
    expect(
      buildLinkedInWebsiteVisitPlan(spec({ dailyBudget: 10, maxCpc: 2.5 }))
        .campaign.dailyBudget
    ).toStrictEqual({ amount: "10", currencyCode: "USD" });
  });

  it.each([
    [
      "more than 15 creatives",
      spec({ ads: Array.from({ length: 16 }, (_, i) => ad(`ad-${i}`)) }),
      /at most 15 creatives/u,
    ],
    ["no ads", spec({ ads: [] }), /at least one ad/u],
    [
      "ACTIVE status",
      spec({ status: "ACTIVE" as "DRAFT" }),
      /DRAFT or PAUSED/u,
    ],
    [
      "a budget under LinkedIn's minimum",
      spec({ dailyBudget: 9 }),
      /at least 10 USD/u,
    ],
    ["a zero bid", spec({ maxCpc: 0 }), /maxCpc/u],
    ["fractional cents", spec({ maxCpc: 1.234 }), /two decimals/u],
    [
      "no location",
      spec({ targetingCriteria: { include: { and: [] } } }),
      /location/u,
    ],
    ["duplicate ad IDs", spec({ ads: [ad("one"), ad("one")] }), /unique/u],
    [
      "an http landing page",
      spec({ ads: [{ ...ad("one"), landingPageUrl: "http://example.com" }] }),
      /https/u,
    ],
    [
      "a long headline",
      spec({ ads: [{ ...ad("one"), headline: "x".repeat(201) }] }),
      /headline/u,
    ],
    [
      "a long intro",
      spec({ ads: [{ ...ad("one"), introText: "x".repeat(601) }] }),
      /introText/u,
    ],
    [
      "an unknown call to action",
      spec({ ads: [{ ...ad("one"), callToAction: "BUY" as "LEARN_MORE" }] }),
      /callToAction/u,
    ],
    [
      "no political intent",
      spec({ politicalIntent: "" as "NOT_POLITICAL" }),
      /politicalIntent/u,
    ],
    [
      "a non-organization author",
      spec({ organizationUrn: "urn:li:company:1" }),
      /organizationUrn/u,
    ],
  ])("refuses %s", (_label, input, message) => {
    expect(() => buildLinkedInWebsiteVisitPlan(input)).toThrow(message);
  });

  it("drafts a non-US, non-USD campaign with another objective and a CPM bid", () => {
    const plan = buildLinkedInWebsiteVisitPlan(canadianNonprofitSpec(), {
      maxCpc: 20,
      maxDailyBudget: 50,
    });

    expect(plan.campaign).toMatchObject({
      costType: "CPM",
      dailyBudget: { amount: "40", currencyCode: "CAD" },
      locale: { country: "CA", language: "fr" },
      objectiveType: "ENGAGEMENT",
      optimizationTargetType: "NONE",
      status: "DRAFT",
      targetingCriteria: {
        include: {
          and: [{ or: { "urn:li:adTargetingFacet:locations": [CANADA] } }],
        },
      },
      unitCost: { amount: "18.5", currencyCode: "CAD" },
    });
  });

  it.each([
    ["BRAND_AWARENESS", { maxCpm: 12 }, "CPM"],
    ["ENGAGEMENT", { maxCpc: 4 }, "CPC"],
    ["WEBSITE_CONVERSION", { maxCpc: 4 }, "CPC"],
    ["WEBSITE_VISIT", { maxCpm: 12 }, "CPM"],
  ] as const)(
    "drafts a %s campaign with a manual %j bid",
    (objectiveType, bid, costType) => {
      const plan = buildLinkedInWebsiteVisitPlan(
        spec({ maxCpc: undefined, ...bid, objectiveType })
      );
      expect(plan.campaign).toMatchObject({
        costType,
        objectiveType,
        optimizationTargetType: "NONE",
      });
    }
  );

  it("leaves a non-USD budget's minimum to LinkedIn but keeps it above 0", () => {
    expect(
      buildLinkedInWebsiteVisitPlan(
        canadianNonprofitSpec({ dailyBudget: 5, maxCpm: 5 })
      ).campaign.dailyBudget
    ).toStrictEqual({ amount: "5", currencyCode: "CAD" });
    expect(() =>
      buildLinkedInWebsiteVisitPlan(canadianNonprofitSpec({ dailyBudget: 0 }))
    ).toThrow(/dailyBudget must be above 0/u);
  });

  it.each([
    [
      "a lead-generation objective, which needs a lead form",
      spec({ objectiveType: "LEAD_GENERATION" as "ENGAGEMENT" }),
      /objectiveType must be one of/u,
    ],
    [
      "a currency the connector does not write",
      spec({ currencyCode: "JPY" as "USD" }),
      /currencyCode must be one of/u,
    ],
    [
      "both a CPC and a CPM bid",
      spec({ maxCpm: 10 }),
      /exactly one manual bid/u,
    ],
    ["no bid", spec({ maxCpc: undefined }), /exactly one manual bid/u],
    [
      "a CPC bid on brand awareness",
      spec({ objectiveType: "BRAND_AWARENESS" }),
      /give maxCpm/u,
    ],
    [
      "a CPM bid above the daily budget",
      canadianNonprofitSpec({ maxCpm: 41 }),
      /maxCpm must be above 0 and at most the daily budget/u,
    ],
    [
      "a malformed locale",
      spec({ locale: { country: "Canada", language: "fr" } }),
      /two-letter country and language/u,
    ],
  ])("refuses %s", (_label, input, message) => {
    expect(() => buildLinkedInWebsiteVisitPlan(input)).toThrow(message);
  });

  it("states the caller's limits in the plan's currency", () => {
    expect(() =>
      buildLinkedInWebsiteVisitPlan(canadianNonprofitSpec(), {
        maxCpc: 10,
      })
    ).toThrow(/maxCpm 18.5 CAD exceeds the 10 CAD limit/u);
  });

  it("refuses a budget or bid above the caller's limits", () => {
    expect(() =>
      buildLinkedInWebsiteVisitPlan(spec({ dailyBudget: 30 }), {
        maxDailyBudget: 25,
      })
    ).toThrow(/exceeds the 25 USD limit/u);
    expect(() => buildLinkedInWebsiteVisitPlan(spec(), { maxCpc: 5 })).toThrow(
      /exceeds the 5 USD limit/u
    );
  });
});

describe("website-visit link tracking", () => {
  it("tags each landing page by default with the campaign and creative names", () => {
    const plan = buildLinkedInWebsiteVisitPlan(
      spec({ ads: [{ ...ad("one"), name: "Security square" }] })
    );

    expect(plan.ads[0]?.landingPageUrl).toBe(
      "https://example.com/landing?v=one&utm_source=linkedin&utm_medium=paid_social&utm_campaign=Example%20%7C%20Image%20%7C%20Connector&utm_content=Security%20square"
    );
  });

  it("keeps a landing page's own UTM value and applies an override", () => {
    const plan = buildLinkedInWebsiteVisitPlan(
      spec({
        ads: [
          {
            ...ad("one"),
            landingPageUrl: "https://example.com/?utm_source=partner#form",
          },
        ],
        tracking: { campaign: "spring", medium: "paidsocial" },
      })
    );

    expect(plan.ads[0]?.landingPageUrl).toBe(
      "https://example.com/?utm_source=partner&utm_medium=paidsocial&utm_campaign=spring&utm_content=one#form"
    );
  });

  it("refuses a malformed tracking instruction", () => {
    expect(() =>
      buildLinkedInWebsiteVisitPlan(
        spec({ tracking: { term: "x" } as unknown as false })
      )
    ).toThrow("tracking.term is not a tracking value");
  });

  it("leaves landing pages as written when the campaign opts out", () => {
    const plan = buildLinkedInWebsiteVisitPlan(spec({ tracking: false }));

    expect(plan.ads.map(({ landingPageUrl }) => landingPageUrl)).toStrictEqual([
      "https://example.com/landing?v=one",
      "https://example.com/landing?v=two",
    ]);
  });
});

describe(deployLinkedInWebsiteVisitResumable, () => {
  it("creates the group, campaign, images and DRAFT creatives in order", async () => {
    const client = deployClient();
    const plan = buildLinkedInWebsiteVisitPlan(spec());

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-1" },
      plan,
      resolveImage,
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(result.receipt.steps.map(({ key }) => key)).toStrictEqual([
      "campaign-group",
      "campaign",
      "ad:one:image",
      "ad:one:creative",
      "ad:two:image",
      "ad:two:creative",
    ]);
    expect(client.createCampaignGroup).toHaveBeenCalledWith(plan.campaignGroup);
    expect(client.createCampaign).toHaveBeenCalledWith({
      ...plan.campaign,
      campaignGroup: "urn:li:sponsoredCampaignGroup:1",
    });
    expect(client.uploadImage).toHaveBeenCalledWith({
      bytes: new Uint8Array([1]),
      contentType: "image/png",
      owner: ORGANIZATION,
    });
    expect(client.createInlineImageCreative).toHaveBeenNthCalledWith(1, {
      callToAction: "LEARN_MORE",
      campaign: "urn:li:sponsoredCampaign:2",
      commentary: "Intro text for one.",
      headline: "Headline one",
      imageUrn: "urn:li:image:1",
      intendedStatus: "DRAFT",
      // The ad's own v=one is kept and the UTM parameters follow it.
      landingPageUrl:
        "https://example.com/landing?v=one&utm_source=linkedin&utm_medium=paid_social&utm_campaign=Example%20%7C%20Image%20%7C%20Connector&utm_content=one",
      name: "one",
      organizationUrn: ORGANIZATION,
    });
    expect(result.creatives).toStrictEqual([
      {
        adId: "one",
        id: "urn:li:sponsoredCreative:1",
        imageUrn: "urn:li:image:1",
        name: "one",
      },
      {
        adId: "two",
        id: "urn:li:sponsoredCreative:2",
        imageUrn: "urn:li:image:2",
        name: "two",
      },
    ]);
    expect(client.updateCampaign).not.toHaveBeenCalled();
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
  });

  it("drafts the Canadian nonprofit campaign through the same deploy", async () => {
    const client = deployClient();
    const plan = buildLinkedInWebsiteVisitPlan(canadianNonprofitSpec());

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "second-use-case-1" },
      plan,
      resolveImage,
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(client.createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        costType: "CPM",
        dailyBudget: { amount: "40", currencyCode: "CAD" },
        locale: { country: "CA", language: "fr" },
        objectiveType: "ENGAGEMENT",
        status: "DRAFT",
        unitCost: { amount: "18.5", currencyCode: "CAD" },
      })
    );
    expect(
      vi
        .mocked(client.createInlineImageCreative)
        .mock.calls.map(([input]) => input.intendedStatus)
    ).toStrictEqual(["DRAFT", "DRAFT"]);
    expect(client.updateCampaign).not.toHaveBeenCalled();
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
  });

  it("stops at a failed creative and resumes without repeating finished writes", async () => {
    const client = deployClient();
    vi.mocked(client.createInlineImageCreative).mockRejectedValueOnce(
      new LinkedInAdsApiError(422, { message: "invalid" })
    );
    const plan = buildLinkedInWebsiteVisitPlan(spec());

    const first = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-2" },
      plan,
      resolveImage,
    });
    expect(first.receipt.status).toBe("failed");
    expect(first.receipt.steps[3]).toMatchObject({
      failure: { message: "invalid", status: 422 },
      key: "ad:one:creative",
      status: "failed",
    });
    expect(client.uploadImage).toHaveBeenCalledOnce();

    vi.mocked(client.listCampaignGroups).mockResolvedValue({
      campaignGroups: [
        {
          id: "urn:li:sponsoredCampaignGroup:1",
          name: plan.campaignGroup.name,
        },
      ],
      total: 1,
    });
    vi.mocked(client.listCampaigns).mockResolvedValue({
      campaigns: [
        { id: "urn:li:sponsoredCampaign:2", name: plan.campaign.name },
      ],
      total: 1,
    });
    const resumed = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-2", resumeReceipt: first.receipt },
      plan,
      resolveImage,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumed.receipt.steps[3]).not.toHaveProperty("failure");
    expect(client.createCampaignGroup).toHaveBeenCalledOnce();
    expect(client.createCampaign).toHaveBeenCalledOnce();
    expect(client.uploadImage).toHaveBeenCalledTimes(2);
  });

  it("finds an ambiguous creative by its name instead of creating it twice", async () => {
    const client = deployClient();
    vi.mocked(client.createInlineImageCreative).mockRejectedValueOnce(
      new LinkedInAdsApiError(503, { message: "unavailable" })
    );
    const plan = buildLinkedInWebsiteVisitPlan(spec({ ads: [ad("one")] }));
    const first = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-3" },
      plan,
      resolveImage,
    });
    expect(first.receipt.status).toBe("ambiguous");

    vi.mocked(client.listCampaignGroups).mockResolvedValue({
      campaignGroups: [
        {
          id: "urn:li:sponsoredCampaignGroup:1",
          name: plan.campaignGroup.name,
        },
      ],
      total: 1,
    });
    vi.mocked(client.listCampaigns).mockResolvedValue({
      campaigns: [
        { id: "urn:li:sponsoredCampaign:2", name: plan.campaign.name },
      ],
      total: 1,
    });
    vi.mocked(client.listCreatives).mockResolvedValue({
      creatives: [{ id: "urn:li:sponsoredCreative:9", name: "one" }],
      total: 1,
    });
    const resumed = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-3", resumeReceipt: first.receipt },
      plan,
      resolveImage,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumed.creatives?.[0]?.id).toBe("urn:li:sponsoredCreative:9");
    expect(client.createInlineImageCreative).toHaveBeenCalledOnce();
  });
});

describe("website-visit creative preconditions", () => {
  it("records LinkedIn's error details when a creative is refused", async () => {
    const client = deployClient();
    vi.mocked(client.createInlineImageCreative).mockRejectedValueOnce(
      new LinkedInAdsApiError(400, {
        errorDetails: {
          inputErrors: [{ code: "FIELD_INVALID", input: { inputPath: "x" } }],
        },
        message: "Multiple errors occurred during the input validation.",
      })
    );

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-7" },
      plan: buildLinkedInWebsiteVisitPlan(spec({ ads: [ad("one")] })),
      resolveImage,
    });

    expect(result.receipt.steps[3]).toMatchObject({
      failure: {
        details: JSON.stringify({
          inputErrors: [{ code: "FIELD_INVALID", input: { inputPath: "x" } }],
        }),
        status: 400,
      },
      status: "failed",
    });
  });

  it("waits for a processing image before the creative names it", async () => {
    const client = deployClient();
    vi.mocked(client.getImage)
      .mockResolvedValueOnce({ status: "PROCESSING" })
      .mockResolvedValueOnce({ status: "AVAILABLE" });
    const sleep = vi.fn(async () => {});

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-8" },
      plan: buildLinkedInWebsiteVisitPlan(spec({ ads: [ad("one")] })),
      resolveImage,
      sleep,
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(sleep).toHaveBeenCalledExactlyOnceWith(2000);
    expect(client.getImage).toHaveBeenCalledWith("urn:li:image:1");
  });

  it.each([
    [{ status: "DELETED" }, /is DELETED/u],
    [{ status: "PROCESSING" }, /still processing/u],
  ])(
    "fails the creative step without a write when the image is %j",
    async (image, message) => {
      const client = deployClient();
      vi.mocked(client.getImage).mockResolvedValue(image);

      const result = await deployLinkedInWebsiteVisitResumable({
        client,
        options: { operationId: "website-visit-9" },
        plan: buildLinkedInWebsiteVisitPlan(spec({ ads: [ad("one")] })),
        resolveImage,
        sleep: async () => {},
      });

      expect(result.receipt.status).toBe("failed");
      expect(result.receipt.steps[3]).toMatchObject({
        failure: { message: expect.stringMatching(message) },
        key: "ad:one:creative",
        status: "failed",
      });
      expect(client.createInlineImageCreative).not.toHaveBeenCalled();
    }
  );

  it("fails the image step, not the creative, when LinkedIn could not process the image", async () => {
    const client = deployClient();
    vi.mocked(client.getImage).mockResolvedValue({
      status: "PROCESSING_FAILED",
    });

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-10" },
      plan: buildLinkedInWebsiteVisitPlan(spec({ ads: [ad("one")] })),
      resolveImage,
    });

    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.steps[2]).toMatchObject({
      failure: { message: expect.stringMatching(/a resume uploads it again/u) },
      key: "ad:one:image",
      status: "failed",
    });
    expect(result.receipt.steps[3]).toMatchObject({ status: "pending" });
    expect(client.createInlineImageCreative).not.toHaveBeenCalled();
  });
});

describe("website-visit duplicate guard", () => {
  it("refuses to create a campaign whose name already exists", async () => {
    const client = deployClient();
    const plan = buildLinkedInWebsiteVisitPlan(spec());
    vi.mocked(client.listCampaigns).mockResolvedValue({
      campaigns: [
        { id: "urn:li:sponsoredCampaign:7", name: plan.campaign.name },
      ],
      total: 1,
    });

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-4" },
      plan,
      resolveImage,
    });

    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.steps[1]).toMatchObject({
      key: "campaign",
      status: "failed",
    });
    expect(client.createCampaign).not.toHaveBeenCalled();
  });
});

describe("website-visit name search", () => {
  it("finds a same-named campaign on a later page by following nextPageToken", async () => {
    const client = deployClient();
    const plan = buildLinkedInWebsiteVisitPlan(spec());
    vi.mocked(client.listCampaigns)
      .mockResolvedValueOnce({
        campaigns: [{ id: "urn:li:sponsoredCampaign:1", name: "Other" }],
        nextPageToken: "page-2",
        total: 101,
      })
      .mockResolvedValueOnce({
        campaigns: [
          { id: "urn:li:sponsoredCampaign:7", name: plan.campaign.name },
        ],
        total: 101,
      });

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-5" },
      plan,
      resolveImage,
    });

    expect(result.receipt.steps[1]).toMatchObject({
      key: "campaign",
      status: "failed",
    });
    expect(vi.mocked(client.listCampaigns).mock.calls[1]?.[0]).toMatchObject({
      pageToken: "page-2",
    });
    expect(client.createCampaign).not.toHaveBeenCalled();
  });

  it("fails, not ambiguous, when the read before a create errors", async () => {
    const client = deployClient();
    vi.mocked(client.listCampaignGroups).mockRejectedValueOnce(
      new LinkedInAdsApiError(503, { message: "unavailable" })
    );

    const result = await deployLinkedInWebsiteVisitResumable({
      client,
      options: { operationId: "website-visit-6" },
      plan: buildLinkedInWebsiteVisitPlan(spec()),
      resolveImage,
    });

    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.steps[0]).toMatchObject({
      failure: { message: expect.stringMatching(/nothing was written/u) },
      key: "campaign-group",
      status: "failed",
    });
    expect(client.createCampaignGroup).not.toHaveBeenCalled();
  });
});

describe(activateLinkedInCampaign, () => {
  it("turns on the group, then the creatives, then the campaign", async () => {
    const client = activationClient({
      runSchedule: { start: NOW + 3_600_000 },
    });
    vi.mocked(client.getCampaignGroup).mockResolvedValue({
      id: "urn:li:sponsoredCampaignGroup:1",
      name: "Group",
      runSchedule: { start: NOW + 3_600_000 },
      status: "DRAFT",
    });

    await expect(
      activateLinkedInCampaign({
        campaignId: "urn:li:sponsoredCampaign:2",
        client,
        creativeIds: [
          "urn:li:sponsoredCreative:1",
          "urn:li:sponsoredCreative:2",
        ],
        limits: { maxCpc: 8, maxDailyBudget: 25 },
        now: () => NOW,
      })
    ).resolves.toStrictEqual({
      campaign: "urn:li:sponsoredCampaign:2",
      campaignGroup: "urn:li:sponsoredCampaignGroup:1",
      completedSteps: [
        "campaign-group",
        "creative:urn:li:sponsoredCreative:1",
        "creative:urn:li:sponsoredCreative:2",
        "campaign",
      ],
      creatives: ["urn:li:sponsoredCreative:1", "urn:li:sponsoredCreative:2"],
      startsMoved: {},
    });

    const order = [
      ...vi.mocked(client.updateCampaignGroup).mock.invocationCallOrder,
      ...vi.mocked(client.setCreativeStatus).mock.invocationCallOrder,
      ...vi.mocked(client.updateCampaign).mock.invocationCallOrder,
    ];
    expect(order).toStrictEqual(order.toSorted((a, b) => a - b));
    expect(client.updateCampaignGroup).toHaveBeenCalledWith(
      "urn:li:sponsoredCampaignGroup:1",
      { status: "ACTIVE" }
    );
    expect(client.updateCampaign).toHaveBeenCalledWith(
      "urn:li:sponsoredCampaign:2",
      { status: "ACTIVE" }
    );
  });

  it.each([
    [
      "a budget over the limit",
      { dailyBudget: { amount: "26", currencyCode: "USD" } },
      /exceeds the 25 USD limit/u,
    ],
    [
      "a bid over the limit",
      { unitCost: { amount: "9", currencyCode: "USD" } },
      /bid 9 USD exceeds/u,
    ],
    ["no explicit bid", { unitCost: undefined }, /no explicit bid/u],
    ["no daily budget", { dailyBudget: undefined }, /no daily budget/u],
    [
      "an archived campaign",
      { status: "ARCHIVED" as const },
      /only DRAFT or PAUSED/u,
    ],
  ])("refuses %s without writing", async (_label, campaign, message) => {
    const client = activationClient(campaign);

    await expect(
      activateLinkedInCampaign({
        campaignId: "urn:li:sponsoredCampaign:2",
        client,
        creativeIds: [
          "urn:li:sponsoredCreative:1",
          "urn:li:sponsoredCreative:2",
        ],
        limits: { maxCpc: 8, maxDailyBudget: 25 },
      })
    ).rejects.toThrow(message);
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
  });
});

describe("activation creative cap", () => {
  it("counts creatives that are already active", async () => {
    const client = activationClient();
    vi.mocked(client.listCreatives).mockResolvedValue({
      creatives: [
        ...Array.from({ length: 14 }, (_, index) => ({
          id: `urn:li:sponsoredCreative:${index + 10}`,
          intendedStatus: "ACTIVE" as const,
        })),
        { id: "urn:li:sponsoredCreative:1", intendedStatus: "DRAFT" as const },
        { id: "urn:li:sponsoredCreative:2", intendedStatus: "DRAFT" as const },
      ],
      total: 16,
    });

    await expect(
      activateLinkedInCampaign({
        campaignId: "urn:li:sponsoredCampaign:2",
        client,
        creativeIds: [
          "urn:li:sponsoredCreative:1",
          "urn:li:sponsoredCreative:2",
        ],
        limits: { maxDailyBudget: 25 },
      })
    ).rejects.toThrow(/would have 16 active creatives/u);
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
  });
});

function activate(
  client: LinkedInAdsClient,
  creativeIds = ["urn:li:sponsoredCreative:1"]
) {
  return activateLinkedInCampaign({
    campaignId: "urn:li:sponsoredCampaign:2",
    client,
    creativeIds,
    limits: { maxCpc: 8, maxDailyBudget: 25 },
  });
}

describe("activation safety (review cycle 1)", () => {
  it("refuses to turn on a paused group that holds another campaign, before any write", async () => {
    const client = activationClient();
    vi.mocked(client.getCampaignGroup).mockResolvedValue({
      id: "urn:li:sponsoredCampaignGroup:1",
      name: "Group",
      status: "PAUSED",
    });
    vi.mocked(client.listCampaigns).mockResolvedValue({
      campaigns: [
        { id: "urn:li:sponsoredCampaign:2", name: "Campaign" },
        { id: "urn:li:sponsoredCampaign:9", name: "Sibling", status: "ACTIVE" },
      ],
      total: 2,
    });

    await expect(activate(client)).rejects.toThrow(/holds other campaigns/u);
    expect(vi.mocked(client.listCampaigns).mock.calls[0]?.[0]).toMatchObject({
      campaignGroups: ["urn:li:sponsoredCampaignGroup:1"],
    });
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
  });

  it("finds a sibling campaign on a later page", async () => {
    const client = activationClient();
    vi.mocked(client.listCampaigns)
      .mockResolvedValueOnce({
        campaigns: [{ id: "urn:li:sponsoredCampaign:2", name: "Campaign" }],
        nextPageToken: "p2",
        total: 2,
      })
      .mockResolvedValueOnce({
        campaigns: [{ id: "urn:li:sponsoredCampaign:9", name: "Sibling" }],
        total: 2,
      });

    await expect(activate(client)).rejects.toThrow(/holds other campaigns/u);
  });

  it("leaves an already active group alone even with siblings", async () => {
    const client = activationClient();
    vi.mocked(client.getCampaignGroup).mockResolvedValue({
      id: "urn:li:sponsoredCampaignGroup:1",
      name: "Group",
      status: "ACTIVE",
    });

    await activate(client);

    expect(client.listCampaigns).not.toHaveBeenCalled();
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.updateCampaign).toHaveBeenCalledOnce();
  });

  it("turns on only the creatives it names", async () => {
    const client = activationClient();

    await expect(activate(client)).resolves.toMatchObject({
      creatives: ["urn:li:sponsoredCreative:1"],
    });
    expect(client.setCreativeStatus).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCreative:1",
      "ACTIVE"
    );
  });

  it("finds a named creative on a later page and refuses one not in the campaign", async () => {
    const client = activationClient();
    vi.mocked(client.listCreatives)
      .mockResolvedValueOnce({
        creatives: [
          { id: "urn:li:sponsoredCreative:1", intendedStatus: "DRAFT" },
        ],
        nextPageToken: "p2",
        total: 101,
      })
      .mockResolvedValueOnce({
        creatives: [
          { id: "urn:li:sponsoredCreative:7", intendedStatus: "DRAFT" },
        ],
        total: 101,
      });

    await expect(
      activate(client, ["urn:li:sponsoredCreative:7"])
    ).resolves.toMatchObject({ creatives: ["urn:li:sponsoredCreative:7"] });
    expect(vi.mocked(client.listCreatives).mock.calls[1]?.[0]).toMatchObject({
      pageToken: "p2",
    });

    const other = activationClient();
    await expect(
      activate(other, ["urn:li:sponsoredCreative:99"])
    ).rejects.toThrow(/not in campaign/u);
    expect(other.setCreativeStatus).not.toHaveBeenCalled();
  });

  it("refuses a bid that is not in USD", async () => {
    await expect(
      activate(
        activationClient({ unitCost: { amount: "8", currencyCode: "EUR" } })
      )
    ).rejects.toThrow(/bid is not in USD/u);
  });

  it("turns on a CAD campaign only against limits stated in CAD", async () => {
    const cad = {
      dailyBudget: { amount: "25", currencyCode: "CAD" },
      unitCost: { amount: "8", currencyCode: "CAD" },
    };
    await expect(activate(activationClient(cad))).rejects.toThrow(
      /budget is not in USD/u
    );

    const client = activationClient(cad);
    await expect(
      activateLinkedInCampaign({
        campaignId: "urn:li:sponsoredCampaign:2",
        client,
        creativeIds: ["urn:li:sponsoredCreative:1"],
        limits: { currencyCode: "CAD", maxCpc: 8, maxDailyBudget: 25 },
      })
    ).resolves.toMatchObject({
      completedSteps: expect.arrayContaining(["campaign"]),
    });
    await expect(
      activateLinkedInCampaign({
        campaignId: "urn:li:sponsoredCampaign:2",
        client: activationClient(cad),
        creativeIds: ["urn:li:sponsoredCreative:1"],
        limits: { currencyCode: "CAD", maxDailyBudget: 20 },
      })
    ).rejects.toThrow(/daily budget 25 CAD exceeds the 20 CAD limit/u);
  });
});

describe("activation follow-ups (review cycle 2)", () => {
  it("refuses a campaign without manual bidding before any write", async () => {
    const client = activationClient({ optimizationTargetType: "MAX_CLICK" });

    await expect(activate(client)).rejects.toThrow(/manual bidding/u);
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
  });

  it("repeats the sibling check right before turning the group on", async () => {
    const client = activationClient();
    vi.mocked(client.listCampaigns)
      .mockResolvedValueOnce({
        campaigns: [{ id: "urn:li:sponsoredCampaign:2", name: "Campaign" }],
        total: 1,
      })
      .mockResolvedValueOnce({
        campaigns: [
          { id: "urn:li:sponsoredCampaign:2", name: "Campaign" },
          { id: "urn:li:sponsoredCampaign:9", name: "Arrived meanwhile" },
        ],
        total: 2,
      });

    await expect(activate(client)).rejects.toThrow(/holds other campaigns/u);
    // The group is the first write, so nothing was turned on.
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
  });
});

describe("LinkedIn website-visit client requests", () => {
  it("searches campaigns by campaign group and status, and pages creatives by cursor", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ elements: [] }))
      .mockResolvedValueOnce(
        Response.json({ elements: [], metadata: { nextPageToken: "next" } })
      );
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "12345",
      fetch: fetchMock,
    });

    await client.listCampaigns({
      campaignGroups: ["5"],
      statuses: ["ACTIVE", "PAUSED"],
    });
    await expect(
      client.listCreatives({ campaignId: "9", pageToken: "abc" })
    ).resolves.toMatchObject({ nextPageToken: "next" });

    const campaignsUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(campaignsUrl.searchParams.get("search")).toBe(
      "(campaignGroup:(values:List(urn:li:sponsoredCampaignGroup:5)),status:(values:List(ACTIVE,PAUSED)))"
    );
    const creativesUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(creativesUrl.searchParams.get("pageToken")).toBe("abc");
  });

  it("sends politicalIntent when the campaign declares one", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { headers: { "x-restli-id": "77" }, status: 201 })
      );
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "12345",
      fetch: fetchMock,
    });
    const plan = buildLinkedInWebsiteVisitPlan(
      spec({ runSchedule: { start: 1 } })
    );

    await client.createCampaign({ ...plan.campaign, campaignGroup: "5" });

    const body = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body)
    ) as Record<string, unknown>;
    expect(body).toMatchObject({
      campaignGroup: "urn:li:sponsoredCampaignGroup:5",
      costType: "CPC",
      objectiveType: "WEBSITE_VISIT",
      optimizationTargetType: "NONE",
      politicalIntent: "NOT_POLITICAL",
      status: "DRAFT",
      unitCost: { amount: "8", currencyCode: "USD" },
    });
  });

  it("creates an inline single-image creative and reads its ID from x-restli-id", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        { creative: {} },
        {
          headers: { "x-restli-id": "urn:li:sponsoredCreative:42" },
          status: 201,
        }
      )
    );
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "12345",
      fetch: fetchMock,
    });

    await expect(
      client.createInlineImageCreative({
        callToAction: "LEARN_MORE",
        campaign: "9",
        commentary: "Move (fast) #now",
        headline: "Headline",
        imageUrn: "urn:li:image:abc",
        intendedStatus: "DRAFT",
        landingPageUrl: "https://example.com/x",
        name: "one",
        organizationUrn: ORGANIZATION,
      })
    ).resolves.toMatchObject({
      id: "urn:li:sponsoredCreative:42",
      intendedStatus: "DRAFT",
    });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/rest/adAccounts/12345/creatives");
    expect(url.searchParams.get("action")).toBe("createInline");
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    ).toStrictEqual({
      creative: {
        campaign: "urn:li:sponsoredCampaign:9",
        inlineContent: {
          post: {
            adContext: {
              dscAdAccount: "urn:li:sponsoredAccount:12345",
              dscStatus: "ACTIVE",
            },
            author: ORGANIZATION,
            commentary: String.raw`Move \(fast\) \#now`,
            content: { media: { id: "urn:li:image:abc", title: "Headline" } },
            contentCallToActionLabel: "LEARN_MORE",
            contentLandingPage: "https://example.com/x",
            isReshareDisabledByAuthor: false,
            lifecycleState: "PUBLISHED",
            visibility: "PUBLIC",
          },
        },
        intendedStatus: "DRAFT",
        name: "one",
      },
    });
  });

  it("uploads an image owned by the organization when asked", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          value: {
            image: "urn:li:image:abc",
            uploadUrl: "https://upload.example/x",
          },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "12345",
      fetch: fetchMock,
    });

    await expect(
      client.uploadImage({
        bytes: new Uint8Array([1, 2]),
        contentType: "image/png",
        owner: ORGANIZATION,
      })
    ).resolves.toBe("urn:li:image:abc");
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    ).toStrictEqual({
      initializeUploadRequest: { owner: ORGANIZATION },
    });
    await expect(
      client.uploadImage({
        bytes: new Uint8Array([1]),
        contentType: "image/png",
        owner: "urn:li:person:1",
      })
    ).rejects.toThrow(/organization URN/u);
  });

  it("escapes every little-text reserved character", () => {
    expect(
      escapeLinkedInLittleText(String.raw`a|b{c}d@e[f]g(h)i<j>k#l\m*n_o~p`)
    ).toBe(String.raw`a\|b\{c\}d\@e\[f\]g\(h\)i\<j\>k\#l\\m\*n\_o\~p`);
  });
});

async function resolveImage() {
  return { bytes: new Uint8Array([1]), contentType: "image/png" as const };
}

function deployClient(): LinkedInAdsClient {
  let creative = 0;
  let image = 0;
  return {
    createCampaign: vi
      .fn()
      .mockResolvedValue({ id: "urn:li:sponsoredCampaign:2", name: "c" }),
    createCampaignGroup: vi
      .fn()
      .mockResolvedValue({ id: "urn:li:sponsoredCampaignGroup:1", name: "g" }),
    createInlineImageCreative: vi.fn(async () => {
      creative += 1;
      return { id: `urn:li:sponsoredCreative:${creative}` };
    }),
    getImage: vi.fn().mockResolvedValue({ status: "AVAILABLE" }),
    listCampaignGroups: vi
      .fn()
      .mockResolvedValue({ campaignGroups: [], total: 0 }),
    listCampaigns: vi.fn().mockResolvedValue({ campaigns: [], total: 0 }),
    listCreatives: vi.fn().mockResolvedValue({ creatives: [], total: 0 }),
    setCreativeStatus: vi.fn(),
    updateCampaign: vi.fn(),
    uploadImage: vi.fn(async () => {
      image += 1;
      return `urn:li:image:${image}`;
    }),
  } as unknown as LinkedInAdsClient;
}

function activationClient(
  campaign: Record<string, unknown> = {}
): LinkedInAdsClient {
  return {
    getCampaign: vi.fn().mockResolvedValue({
      campaignGroup: "urn:li:sponsoredCampaignGroup:1",
      dailyBudget: { amount: "25", currencyCode: "USD" },
      id: "urn:li:sponsoredCampaign:2",
      name: "Campaign",
      optimizationTargetType: "NONE",
      status: "DRAFT",
      unitCost: { amount: "8", currencyCode: "USD" },
      ...campaign,
    }),
    getCampaignGroup: vi.fn().mockResolvedValue({
      id: "urn:li:sponsoredCampaignGroup:1",
      name: "Group",
      status: "DRAFT",
    }),
    listCreatives: vi.fn().mockResolvedValue({
      creatives: [
        { id: "urn:li:sponsoredCreative:1", intendedStatus: "DRAFT" },
        { id: "urn:li:sponsoredCreative:2", intendedStatus: "PAUSED" },
        { id: "urn:li:sponsoredCreative:3", intendedStatus: "ARCHIVED" },
      ],
      total: 3,
    }),
    listCampaigns: vi.fn().mockResolvedValue({
      campaigns: [{ id: "urn:li:sponsoredCampaign:2", name: "Campaign" }],
      total: 1,
    }),
    setCreativeStatus: vi.fn(),
    updateCampaign: vi.fn(),
    updateCampaignGroup: vi.fn(),
  } as unknown as LinkedInAdsClient;
}

/** LinkedIn's answer to activating a group whose start has passed. */
function dateTooEarly(start: number, minValue: number) {
  return new LinkedInAdsApiError(400, {
    code: "DATE_TOO_EARLY",
    errorDetails: {
      inputErrors: [
        {
          code: "DATE_TOO_EARLY",
          description: `/CampaignGroup/runSchedule/start value ${start} must be no earlier than ${minValue}`,
          input: {
            inputPath: { fieldPath: "/CampaignGroup/runSchedule/start" },
            value: { decimalValue: String(start) },
          },
          minValue: String(minValue),
        },
      ],
    },
    message: `/CampaignGroup/runSchedule/start value ${start} must be no earlier than ${minValue}.`,
    status: 400,
  });
}

function scheduledClient(input: {
  campaignSchedule?: { end?: number; start: number };
  campaignStatus?: string;
  creativeStatus?: string;
  groupSchedule?: { end?: number; start: number };
  groupStatus?: string;
}): LinkedInAdsClient {
  const client = activationClient({
    runSchedule: input.campaignSchedule ?? { start: NOW + 3_600_000 },
    status: input.campaignStatus ?? "DRAFT",
  });
  vi.mocked(client.getCampaignGroup).mockResolvedValue({
    id: "urn:li:sponsoredCampaignGroup:1",
    name: "Group",
    runSchedule: input.groupSchedule ?? { start: NOW + 3_600_000 },
    status: input.groupStatus ?? "DRAFT",
  } as Awaited<ReturnType<LinkedInAdsClient["getCampaignGroup"]>>);
  if (input.creativeStatus) {
    vi.mocked(client.listCreatives).mockResolvedValue({
      creatives: [
        {
          id: "urn:li:sponsoredCreative:1",
          intendedStatus: input.creativeStatus,
        },
        {
          id: "urn:li:sponsoredCreative:2",
          intendedStatus: input.creativeStatus,
        },
      ],
      total: 2,
    } as Awaited<ReturnType<LinkedInAdsClient["listCreatives"]>>);
  }
  return client;
}

function activateAt(client: LinkedInAdsClient) {
  return activateLinkedInCampaign({
    campaignId: "urn:li:sponsoredCampaign:2",
    client,
    creativeIds: ["urn:li:sponsoredCreative:1", "urn:li:sponsoredCreative:2"],
    limits: { maxCpc: 8, maxDailyBudget: 25 },
    now: () => NOW,
  });
}

describe("activation start dates", () => {
  it("moves a past group start to just after the write, in the same request", async () => {
    const client = scheduledClient({
      groupSchedule: { start: NOW - 9_000_000 },
    });

    const result = await activateAt(client);

    expect(client.updateCampaignGroup).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaignGroup:1",
      { runSchedule: { start: NOW + 120_000 }, status: "ACTIVE" }
    );
    expect(client.updateCampaign).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaign:2",
      { status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({ campaignGroup: NOW + 120_000 });
  });

  it("moves a past campaign start and keeps its end date", async () => {
    const end = NOW + 86_400_000;
    const client = scheduledClient({
      campaignSchedule: { end, start: NOW - 9_000_000 },
    });

    const result = await activateAt(client);

    expect(client.updateCampaign).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaign:2",
      { runSchedule: { end, start: NOW + 120_000 }, status: "ACTIVE" }
    );
    expect(client.updateCampaignGroup).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaignGroup:1",
      { status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({ campaign: NOW + 120_000 });
  });

  it("moves both starts when both have passed", async () => {
    const client = scheduledClient({
      campaignSchedule: { start: NOW - 1 },
      groupSchedule: { start: NOW - 1 },
    });

    const result = await activateAt(client);

    expect(result.startsMoved).toStrictEqual({
      campaign: NOW + 120_000,
      campaignGroup: NOW + 120_000,
    });
  });

  it("leaves a start that is still ahead unchanged", async () => {
    const client = scheduledClient({});

    const result = await activateAt(client);

    expect(client.updateCampaignGroup).toHaveBeenCalledWith(
      "urn:li:sponsoredCampaignGroup:1",
      { status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({});
  });

  it("refuses before any write when an end date leaves no room for the new start", async () => {
    const client = scheduledClient({
      campaignSchedule: { end: NOW + 60_000, start: NOW - 9_000_000 },
    });

    await expect(activateAt(client)).rejects.toThrow(
      /ends before it could start/u
    );
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
  });
});

describe("activation start dates: review follow-ups", () => {
  it("moves a start that passes while earlier writes run", async () => {
    // The campaign start is ahead at the checks, and has passed by its write.
    const client = scheduledClient({
      campaignSchedule: { start: NOW + 60_000 },
    });
    let clock = NOW;
    vi.mocked(client.setCreativeStatus).mockImplementation(async () => {
      clock += 300_000;
    });

    const result = await activateLinkedInCampaign({
      campaignId: "urn:li:sponsoredCampaign:2",
      client,
      creativeIds: ["urn:li:sponsoredCreative:1", "urn:li:sponsoredCreative:2"],
      limits: { maxCpc: 8, maxDailyBudget: 25 },
      now: () => clock,
    });

    expect(client.updateCampaign).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaign:2",
      { runSchedule: { start: NOW + 600_000 + 120_000 }, status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({
      campaign: NOW + 600_000 + 120_000,
    });
  });

  it("leaves a PAUSED campaign's past start alone", async () => {
    const client = scheduledClient({
      campaignSchedule: { start: NOW - 9_000_000 },
      campaignStatus: "PAUSED",
    });

    const result = await activateAt(client);

    expect(client.updateCampaign).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaign:2",
      { status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({});
  });

  it("leaves a PAUSED group's past start alone", async () => {
    const client = scheduledClient({
      groupSchedule: { start: NOW - 9_000_000 },
      groupStatus: "PAUSED",
    });

    const result = await activateAt(client);

    expect(client.updateCampaignGroup).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaignGroup:1",
      { status: "ACTIVE" }
    );
    expect(result.startsMoved).toStrictEqual({});
  });

  it("does not check the schedule of a group that is already ACTIVE", async () => {
    // A past start with an end that leaves no room would refuse a DRAFT group.
    const client = scheduledClient({
      groupSchedule: { end: NOW + 60_000, start: NOW - 9_000_000 },
      groupStatus: "ACTIVE",
    });

    await expect(activateAt(client)).resolves.toMatchObject({
      completedSteps: [
        "creative:urn:li:sponsoredCreative:1",
        "creative:urn:li:sponsoredCreative:2",
        "campaign",
      ],
    });
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
  });

  it.each([
    [NOW + 29_999, { start: NOW + 120_000 }],
    [NOW + 30_000, null],
  ])(
    "treats a start at %d as passed only within 30 seconds of now",
    (start, expected) => {
      expect(linkedInActivationSchedule({ start }, NOW)).toStrictEqual(
        expected
      );
    }
  );
});

describe("activation failures and a second run", () => {
  it("keeps LinkedIn's refusal and names the failed step when the group is refused", async () => {
    const client = scheduledClient({});
    vi.mocked(client.updateCampaignGroup).mockRejectedValueOnce(
      dateTooEarly(NOW - 9_000_000, NOW)
    );

    await expect(activateAt(client)).rejects.toMatchObject({
      name: "LinkedInActivationError",
      completedSteps: [],
      failedStep: "campaign-group",
      providerError: {
        code: "DATE_TOO_EARLY",
        errorDetails: expect.stringContaining(
          "/CampaignGroup/runSchedule/start"
        ),
        message: expect.stringContaining("must be no earlier than"),
        status: 400,
      },
      refused: true,
    });
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
  });

  it("lists the completed writes when the campaign write fails last", async () => {
    const client = scheduledClient({});
    vi.mocked(client.updateCampaign).mockRejectedValueOnce(
      new LinkedInAdsApiError(503, { message: "Service unavailable" })
    );

    await expect(activateAt(client)).rejects.toMatchObject({
      completedSteps: [
        "campaign-group",
        "creative:urn:li:sponsoredCreative:1",
        "creative:urn:li:sponsoredCreative:2",
      ],
      failedStep: "campaign",
      providerError: { message: "Service unavailable", status: 503 },
      refused: false,
    });
  });

  it("finishes a partial activation on a second run without repeating a write", async () => {
    // What the first live attempt left: creatives on, the group on, the
    // campaign still DRAFT with a start that has passed.
    const client = scheduledClient({
      campaignSchedule: { start: NOW - 9_000_000 },
      creativeStatus: "ACTIVE",
      groupStatus: "ACTIVE",
    });

    const result = await activateAt(client);

    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(client.updateCampaign).toHaveBeenCalledExactlyOnceWith(
      "urn:li:sponsoredCampaign:2",
      { runSchedule: { start: NOW + 120_000 }, status: "ACTIVE" }
    );
    expect(result.completedSteps).toStrictEqual(["campaign"]);
  });
});
