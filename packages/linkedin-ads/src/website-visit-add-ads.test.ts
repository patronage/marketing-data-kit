/* oxlint-disable vitest/require-mock-type-parameters -- structural provider clients keep fixtures focused on lifecycle behavior. */

import { describe, expect, it, vi } from "vitest";

import {
  addLinkedInWebsiteVisitAdsResumable,
  buildLinkedInWebsiteVisitAddAdsPlan,
} from "./deployment.js";
import type { LinkedInWebsiteVisitAddAdsSpec } from "./deployment.js";
import { LinkedInAdsApiError } from "./index.js";
import type {
  LinkedInAdsClient,
  LinkedInCampaign,
  LinkedInCreative,
  LinkedInWebsiteVisitAd,
} from "./index.js";

const ORGANIZATION = "urn:li:organization:1001";
const CAMPAIGN_ID = "2002";
const ACCOUNT = { adAccountId: "556" };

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

function addSpec(
  overrides: Partial<LinkedInWebsiteVisitAddAdsSpec> = {}
): LinkedInWebsiteVisitAddAdsSpec {
  return {
    ads: [ad("three"), ad("four")],
    campaignId: CAMPAIGN_ID,
    organizationUrn: ORGANIZATION,
    ...overrides,
  };
}

function existing(count: number): LinkedInCreative[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `urn:li:sponsoredCreative:${index + 100}`,
    intendedStatus: "DRAFT",
    name: `existing ${index}`,
  }));
}

/** A client whose campaign holds `creatives` and grows as creatives are made. */
function addClient(
  creatives: LinkedInCreative[] = existing(8),
  campaign: Partial<LinkedInCampaign> = {}
): LinkedInAdsClient {
  const held = [...creatives];
  let image = 0;
  return {
    createCampaign: vi.fn(),
    createCampaignGroup: vi.fn(),
    createInlineImageCreative: vi.fn(async (input: { name: string }) => {
      const created: LinkedInCreative = {
        id: `urn:li:sponsoredCreative:${held.length + 100}`,
        intendedStatus: "DRAFT",
        name: input.name,
      };
      held.push(created);
      return created;
    }),
    getCampaign: vi.fn().mockResolvedValue(liveCampaign(campaign)),
    getImage: vi.fn().mockResolvedValue({ status: "AVAILABLE" }),
    listCreatives: vi.fn(async () => ({
      creatives: [...held],
      total: held.length,
    })),
    setCreativeStatus: vi.fn(),
    updateCampaign: vi.fn(),
    updateCampaignGroup: vi.fn(),
    uploadImage: vi.fn(async () => {
      image += 1;
      return `urn:li:image:${image}`;
    }),
  } as unknown as LinkedInAdsClient;
}

function liveCampaign(
  overrides: Partial<LinkedInCampaign> = {}
): LinkedInCampaign {
  return {
    account: "urn:li:sponsoredAccount:556",
    costType: "CPC",
    id: CAMPAIGN_ID,
    name: "Campaign",
    objectiveType: "WEBSITE_VISIT",
    optimizationTargetType: "NONE",
    status: "DRAFT",
    type: "SPONSORED_UPDATES",
    ...overrides,
  };
}

async function resolveImage() {
  return { bytes: new Uint8Array([1]), contentType: "image/png" as const };
}

describe(buildLinkedInWebsiteVisitAddAdsPlan, () => {
  it("plans ads for a campaign by its ID alone, with no deploy receipt", () => {
    const plan = buildLinkedInWebsiteVisitAddAdsPlan(
      addSpec({ campaignId: `urn:li:sponsoredCampaign:${CAMPAIGN_ID}` }),
      { adAccountId: "urn:li:sponsoredAccount:556" }
    );

    expect(plan).toStrictEqual({
      adAccountId: "556",
      ads: expect.any(Array),
      campaignId: CAMPAIGN_ID,
      organizationUrn: ORGANIZATION,
    });
    expect(plan.ads.map(({ name }) => name)).toStrictEqual(["three", "four"]);
  });

  it("tags added ads' landing pages with the campaign name unless told not to", () => {
    const tagged = buildLinkedInWebsiteVisitAddAdsPlan(
      addSpec({ ads: [ad("three")], campaignName: "Campaign" }),
      ACCOUNT
    );
    const untagged = buildLinkedInWebsiteVisitAddAdsPlan(
      addSpec({
        ads: [ad("three")],
        campaignName: "Campaign",
        tracking: false,
      }),
      ACCOUNT
    );

    expect(tagged.ads[0]?.landingPageUrl).toBe(
      "https://example.com/landing?v=three&utm_source=linkedin&utm_medium=paid_social&utm_campaign=Campaign&utm_content=three"
    );
    expect(untagged.ads[0]?.landingPageUrl).toBe(
      "https://example.com/landing?v=three"
    );
  });

  it("tags with the campaign ID when the spec names no campaign", () => {
    const plan = buildLinkedInWebsiteVisitAddAdsPlan(
      addSpec({ ads: [ad("three")] }),
      ACCOUNT
    );

    expect(plan.ads[0]?.landingPageUrl).toBe(
      `https://example.com/landing?v=three&utm_source=linkedin&utm_medium=paid_social&utm_campaign=${CAMPAIGN_ID}&utm_content=three`
    );
  });

  it.each([
    ["a campaign ID that is not numeric", { campaignId: "abc" }],
    ["an organization that is not a Page URN", { organizationUrn: "acme" }],
  ])("refuses %s", (_label, overrides) => {
    expect(() =>
      buildLinkedInWebsiteVisitAddAdsPlan(addSpec(overrides), ACCOUNT)
    ).toThrow(/campaignId|organizationUrn/u);
  });
});

describe(addLinkedInWebsiteVisitAdsResumable, () => {
  it.each([
    [
      "a PAUSED CPM brand-awareness campaign",
      { costType: "CPM", objectiveType: "BRAND_AWARENESS", status: "PAUSED" },
    ],
    [
      "an automated-bid engagement campaign",
      { objectiveType: "ENGAGEMENT", optimizationTargetType: "MAX_CLICK" },
    ],
    [
      "a conversion campaign someone named in Campaign Manager",
      { name: "Built by hand", objectiveType: "WEBSITE_CONVERSION" },
    ],
    [
      "a single-image campaign whose format is set",
      { format: "STANDARD_UPDATE", objectiveType: "WEBSITE_VISIT" },
    ],
  ] as const)(
    "adds DRAFT creatives to %s that this package did not create",
    async (_label, campaign) => {
      const client = addClient(existing(2), campaign);

      const result = await addLinkedInWebsiteVisitAdsResumable({
        client,
        options: { operationId: "add-ads-foreign" },
        plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
        resolveImage,
      });

      expect(result.receipt.status).toBe("succeeded");
      expect(client.createInlineImageCreative).toHaveBeenCalledTimes(2);
      expect(
        vi
          .mocked(client.createInlineImageCreative)
          .mock.calls.map(([input]) => input.intendedStatus)
      ).toStrictEqual(["DRAFT", "DRAFT"]);
      expect(client.createCampaign).not.toHaveBeenCalled();
      expect(client.setCreativeStatus).not.toHaveBeenCalled();
      expect(client.updateCampaign).not.toHaveBeenCalled();
    }
  );

  it("adds DRAFT creatives to the campaign without creating a group or campaign", async () => {
    const client = addClient();
    const plan = buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT);

    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-1" },
      plan,
      resolveImage,
    });

    expect(result.receipt).toMatchObject({
      operationKind: "website-visit.add-ads",
      status: "succeeded",
    });
    expect(result.receipt.steps.map(({ key }) => key)).toStrictEqual([
      "campaign",
      "ad:three:image",
      "ad:three:creative",
      "ad:four:image",
      "ad:four:creative",
    ]);
    expect(client.createInlineImageCreative).toHaveBeenCalledTimes(2);
    expect(client.createInlineImageCreative).toHaveBeenCalledWith(
      expect.objectContaining({
        campaign: CAMPAIGN_ID,
        intendedStatus: "DRAFT",
        organizationUrn: ORGANIZATION,
      })
    );
    expect(client.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ owner: ORGANIZATION })
    );
    expect(client.createCampaign).not.toHaveBeenCalled();
    expect(client.createCampaignGroup).not.toHaveBeenCalled();
    expect(client.updateCampaign).not.toHaveBeenCalled();
    expect(client.updateCampaignGroup).not.toHaveBeenCalled();
    expect(client.setCreativeStatus).not.toHaveBeenCalled();
    expect(result.creatives?.map(({ adId }) => adId)).toStrictEqual([
      "three",
      "four",
    ]);
  });

  it.each([
    [
      "an ACTIVE campaign",
      addClient(existing(8), { status: "ACTIVE" }),
      /is ACTIVE; ads are added only to a DRAFT or PAUSED campaign/u,
    ],
    [
      "a campaign in another ad account",
      addClient(existing(8), { account: "urn:li:sponsoredAccount:999" }),
      /is not in ad account 556/u,
    ],
    [
      "a lead-generation campaign",
      addClient(existing(8), { objectiveType: "LEAD_GENERATION" }),
      /LEAD_GENERATION SPONSORED_UPDATES; single-image ads are added only/u,
    ],
    [
      "a video-view campaign",
      addClient(existing(8), { objectiveType: "VIDEO_VIEW" }),
      /single-image ads are added only/u,
    ],
    [
      "a text-ad campaign",
      addClient(existing(8), { type: "TEXT_AD" }),
      /single-image ads are added only/u,
    ],
    [
      "a video campaign",
      addClient(existing(8), { format: "SINGLE_VIDEO" }),
      /serves SINGLE_VIDEO ads; single-image ads are added only/u,
    ],
    [
      "a carousel campaign",
      addClient(existing(8), { format: "CAROUSEL" }),
      /serves CAROUSEL ads/u,
    ],
    [
      "a campaign that already has a creative with a planned name",
      addClient([
        ...existing(3),
        { id: "urn:li:sponsoredCreative:9", name: "four" },
      ]),
      /already has a creative named "four"/u,
    ],
    [
      "a campaign that would hold more than 15 creatives",
      addClient(existing(14)),
      /holds 14 creatives; adding 2 would pass LinkedIn's limit of 15/u,
    ],
  ])("refuses %s before any write", async (_label, client, message) => {
    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-2" },
      plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
      resolveImage,
    });

    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.steps[0]).toMatchObject({
      failure: { message: expect.stringMatching(message) },
      key: "campaign",
      status: "failed",
    });
    expect(client.uploadImage).not.toHaveBeenCalled();
    expect(client.createInlineImageCreative).not.toHaveBeenCalled();
  });

  it("checks the campaign again before each creative", async () => {
    const client = addClient();
    vi.mocked(client.getCampaign)
      .mockResolvedValueOnce(liveCampaign())
      .mockResolvedValue(liveCampaign({ status: "ACTIVE" }));

    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-3" },
      plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
      resolveImage,
    });

    expect(result.receipt.steps[2]).toMatchObject({
      failure: { message: expect.stringMatching(/is ACTIVE/u) },
      key: "ad:three:creative",
      status: "failed",
    });
    expect(client.createInlineImageCreative).not.toHaveBeenCalled();
  });

  it("resumes after a refused creative without repeating finished writes", async () => {
    const client = addClient();
    vi.mocked(client.createInlineImageCreative).mockRejectedValueOnce(
      new LinkedInAdsApiError(400, { message: "invalid" })
    );
    const plan = buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT);
    const first = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-4" },
      plan,
      resolveImage,
    });
    expect(first.receipt.steps[2]).toMatchObject({
      key: "ad:three:creative",
      status: "failed",
    });

    const resumed = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-4", resumeReceipt: first.receipt },
      plan,
      resolveImage,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(client.uploadImage).toHaveBeenCalledTimes(2);
    expect(client.createInlineImageCreative).toHaveBeenCalledTimes(3);
  });

  it("rechecks the name and count right before each creative", async () => {
    const client = addClient(existing(12));
    // A creative named "four" appears while "three" is being created.
    vi.mocked(client.listCreatives)
      .mockResolvedValueOnce({ creatives: existing(12), total: 12 })
      .mockResolvedValueOnce({ creatives: existing(12), total: 12 })
      .mockResolvedValue({
        creatives: [
          ...existing(13),
          { id: "urn:li:sponsoredCreative:900", name: "four" },
        ],
        total: 14,
      });

    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-5" },
      plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
      resolveImage,
    });

    expect(result.receipt.steps[4]).toMatchObject({
      failure: {
        message: expect.stringMatching(/already has a creative named "four"/u),
      },
      key: "ad:four:creative",
      status: "failed",
    });
    expect(client.createInlineImageCreative).toHaveBeenCalledOnce();
  });

  it("refuses a creative when the campaign filled up after planning", async () => {
    const client = addClient(existing(13));
    vi.mocked(client.listCreatives)
      .mockResolvedValueOnce({ creatives: existing(13), total: 13 })
      .mockResolvedValue({ creatives: existing(15), total: 15 });

    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-6" },
      plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
      resolveImage,
    });

    expect(result.receipt.steps[2]).toMatchObject({
      failure: {
        message: expect.stringMatching(/holds 15 creatives; adding 1/u),
      },
      key: "ad:three:creative",
      status: "failed",
    });
    expect(client.createInlineImageCreative).not.toHaveBeenCalled();
  });

  it("stops waiting for images once the deployment's wait budget is spent", async () => {
    const client = addClient();
    vi.mocked(client.getImage).mockResolvedValue({ status: "PROCESSING" });
    const sleep = vi.fn(async () => {});

    const result = await addLinkedInWebsiteVisitAdsResumable({
      client,
      imageWaitBudgetMs: 5000,
      options: { operationId: "add-ads-7" },
      plan: buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT),
      resolveImage,
      sleep,
    });

    expect(sleep).toHaveBeenCalledTimes(2);
    expect(result.receipt.steps[2]).toMatchObject({
      failure: { message: expect.stringMatching(/used its image wait/u) },
      key: "ad:three:creative",
      status: "failed",
    });
    expect(client.createInlineImageCreative).not.toHaveBeenCalled();
  });

  it("uploads an image again on resume when LinkedIn could not process it", async () => {
    const client = addClient();
    vi.mocked(client.getImage).mockResolvedValueOnce({
      status: "PROCESSING_FAILED",
    });
    const plan = buildLinkedInWebsiteVisitAddAdsPlan(addSpec(), ACCOUNT);
    const first = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-8" },
      plan,
      resolveImage,
    });
    expect(first.receipt.status).toBe("failed");
    expect(first.receipt.steps[1]).toMatchObject({
      failure: {
        message: expect.stringMatching(
          /urn:li:image:1; a resume uploads it again/u
        ),
      },
      key: "ad:three:image",
      status: "failed",
    });
    expect(first.receipt.steps[1]).not.toHaveProperty("providerResourceId");
    expect(first.receipt.steps[2]).toMatchObject({
      attempted: false,
      key: "ad:three:creative",
      status: "pending",
    });

    const resumed = await addLinkedInWebsiteVisitAdsResumable({
      client,
      options: { operationId: "add-ads-8", resumeReceipt: first.receipt },
      plan,
      resolveImage,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumed.creatives?.[0]?.imageUrn).toBe("urn:li:image:2");
    expect(client.uploadImage).toHaveBeenCalledTimes(3);
    expect(client.createInlineImageCreative).toHaveBeenCalledWith(
      expect.objectContaining({ imageUrn: "urn:li:image:2" })
    );
  });
});
