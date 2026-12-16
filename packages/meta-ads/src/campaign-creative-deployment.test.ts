/* oxlint-disable vitest/require-mock-type-parameters -- structural provider fixtures focus on deployment behavior. */

import { describe, expect, it, vi } from "vitest";

import {
  deployMetaCampaignPlan,
  MetaCampaignDeploymentRefusalError,
  previewMetaCampaignPlan,
  removeMetaCampaignDeployment,
  tagMetaCampaignPlan,
} from "./deployment.js";
import type {
  MetaCampaignDeploymentPlan,
  MetaCampaignPlanCreativeAd,
} from "./deployment.js";
import { MetaAdsAmbiguousWriteError, MetaAdsApiError } from "./index.js";
import type { MetaAdsClient } from "./index.js";

const squareBytes = new TextEncoder().encode("square-image").buffer;
const landscapeBytes = new TextEncoder().encode("landscape-image").buffer;

const creativeAd: MetaCampaignPlanCreativeAd = {
  adsetId: "$adSetId",
  creative: {
    callToActionType: "LEARN_MORE",
    description: "Synthetic description",
    headline: "Synthetic headline",
    images: [
      {
        bytes: squareBytes,
        filename: "synthetic-1080x1080.png",
        label: "square",
        placements: {
          instagramPositions: ["stream", "explore_home"],
          publisherPlatforms: ["instagram"],
        },
      },
      {
        bytes: landscapeBytes,
        filename: "synthetic-1200x628.png",
        label: "landscape",
        placements: {
          facebookPositions: ["feed", "marketplace"],
          publisherPlatforms: ["facebook"],
        },
      },
    ],
    linkUrl: "https://example.com/landing?v=one",
    pageId: "100000000000001",
    primaryText: "Synthetic primary text",
  },
  name: "Synthetic Ad",
};

const firstAdSet = {
  bidAmount: 4,
  bidStrategy: "LOWEST_COST_WITH_BID_CAP",
  billingEvent: "IMPRESSIONS",
  campaignId: "$campaignId",
  dailyBudget: 25,
  name: "Synthetic Ad Set",
  optimizationGoal: "LINK_CLICKS",
  targeting: { geo_locations: { countries: ["US"] } },
} as const satisfies NonNullable<MetaCampaignDeploymentPlan["adSets"]>[number];

const plan: MetaCampaignDeploymentPlan = {
  ads: [creativeAd],
  adSets: [
    {
      bidAmount: 4,
      bidStrategy: "LOWEST_COST_WITH_BID_CAP",
      billingEvent: "IMPRESSIONS",
      campaignId: "$campaignId",
      dailyBudget: 25,
      name: "Synthetic Ad Set",
      optimizationGoal: "LINK_CLICKS",
      targeting: { geo_locations: { countries: ["US"] } },
    },
  ],
  campaign: {
    isAdSetBudgetSharingEnabled: false,
    name: "Synthetic Campaign",
    objective: "OUTCOME_TRAFFIC",
  },
};

describe("deployMetaCampaignPlan with image creatives", () => {
  it("plans image uploads and the creative before each ad", async () => {
    const preview = await previewMetaCampaignPlan(plan, {
      operationId: "creative-preview",
    });

    expect(preview.receipt.steps.map((step) => step.key)).toStrictEqual([
      "image:1",
      "image:2",
      "campaign",
      "ad-set:1",
      "creative:1",
      "ad:1",
    ]);
    expect(preview.receipt.steps[4]?.stableIdentity).toBe(
      "Synthetic Ad [patronage:creative-preview:creative:1]"
    );
  });

  it("fingerprints image content, not only file names", async () => {
    const changed: MetaCampaignDeploymentPlan = {
      ...plan,
      ads: [
        {
          ...creativeAd,
          creative: {
            ...creativeAd.creative,
            images: creativeAd.creative.images.map((image) =>
              image.label === "square"
                ? { ...image, bytes: new TextEncoder().encode("other").buffer }
                : image
            ),
          },
        },
      ],
    };
    const [left, right] = await Promise.all([
      previewMetaCampaignPlan(plan, { operationId: "same" }),
      previewMetaCampaignPlan(changed, { operationId: "same" }),
    ]);

    expect(left.receipt.planFingerprint).not.toBe(
      right.receipt.planFingerprint
    );
  });

  it("uploads, creates a placement-customized creative, then the ad", async () => {
    const client = createClient();

    const result = await deployMetaCampaignPlan(client, plan, {
      operationId: "creative-1",
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(result.result).toMatchObject({
      adIds: ["ad-1"],
      creativeIds: ["creative-1"],
      imageHashes: [{ landscape: "hash-landscape", square: "hash-square" }],
    });
    const creative = vi.mocked(client.createAdCreative).mock.calls[0]?.[0];
    expect(creative?.objectStorySpec).toStrictEqual({
      page_id: "100000000000001",
    });
    expect(creative?.assetFeedSpec).toMatchObject({
      ad_formats: ["SINGLE_IMAGE"],
      asset_customization_rules: [
        {
          customization_spec: {
            instagram_positions: ["stream", "explore_home"],
            publisher_platforms: ["instagram"],
          },
          image_label: { name: "square" },
          priority: 1,
        },
        {
          customization_spec: {
            facebook_positions: ["feed", "marketplace"],
            publisher_platforms: ["facebook"],
          },
          image_label: { name: "landscape" },
          priority: 2,
        },
      ],
      bodies: [{ text: "Synthetic primary text" }],
      call_to_action_types: ["LEARN_MORE"],
      images: [
        { adlabels: [{ name: "square" }], hash: "hash-square" },
        { adlabels: [{ name: "landscape" }], hash: "hash-landscape" },
      ],
      link_urls: [{ website_url: "https://example.com/landing?v=one" }],
      optimization_type: "PLACEMENT",
      titles: [{ text: "Synthetic headline" }],
    });
    expect(client.createAd).toHaveBeenCalledWith(
      expect.objectContaining({ adsetId: "adset-1", creativeId: "creative-1" })
    );
  });

  it("builds a link ad when the creative has one image", async () => {
    const client = createClient();
    const [square] = creativeAd.creative.images;
    if (!square) {
      throw new Error("Expected an image fixture.");
    }
    const single: MetaCampaignDeploymentPlan = {
      ...plan,
      ads: [
        {
          ...creativeAd,
          creative: {
            ...creativeAd.creative,
            images: [{ ...square, placements: undefined }],
          },
        },
      ],
    };

    await deployMetaCampaignPlan(client, single, { operationId: "single" });

    const creative = vi.mocked(client.createAdCreative).mock.calls[0]?.[0];
    expect(creative?.assetFeedSpec).toBeUndefined();
    expect(creative?.objectStorySpec?.link_data).toStrictEqual({
      call_to_action: {
        type: "LEARN_MORE",
        value: { link: "https://example.com/landing?v=one" },
      },
      description: "Synthetic description",
      image_hash: "hash-square",
      link: "https://example.com/landing?v=one",
      message: "Synthetic primary text",
      name: "Synthetic headline",
    });
  });

  it("tags each new creative's links with url_tags by default", async () => {
    const client = createClient();
    const [square] = creativeAd.creative.images;
    if (!square) {
      throw new Error("Expected an image fixture.");
    }
    const single: MetaCampaignDeploymentPlan = {
      ...plan,
      ads: [
        {
          ...creativeAd,
          creative: {
            ...creativeAd.creative,
            images: [{ ...square, placements: undefined }],
          },
        },
      ],
    };

    await deployMetaCampaignPlan(client, single, { operationId: "tagged" });
    await deployMetaCampaignPlan(client, plan, { operationId: "tagged-feed" });

    const [linkAd, feedAd] = vi
      .mocked(client.createAdCreative)
      .mock.calls.map(([input]) => input);
    // Names come from the plan as people wrote them, not the bound names.
    const tags =
      "utm_source=facebook&utm_medium=paid_social&utm_campaign=Synthetic%20Campaign&utm_content=Synthetic%20Ad";
    expect(linkAd?.urlTags).toBe(tags);
    // The link itself is unchanged: Meta appends url_tags when it serves.
    expect(linkAd?.objectStorySpec?.link_data).toMatchObject({
      link: "https://example.com/landing?v=one",
    });
    expect(feedAd?.urlTags).toBeUndefined();
    expect(feedAd?.assetFeedSpec?.link_urls).toStrictEqual([
      { url_tags: tags, website_url: "https://example.com/landing?v=one" },
    ]);
  });

  it("keeps a creative's own urlTags, applies an override, and opts out", () => {
    const withTags = (
      tracking: MetaCampaignDeploymentPlan["tracking"],
      urlTags?: string
    ) => {
      const tagged = tagMetaCampaignPlan({
        ...plan,
        ads: [
          {
            ...creativeAd,
            creative: {
              ...creativeAd.creative,
              linkUrl: "https://example.com/landing?v=one&utm_medium=social",
              ...(urlTags === undefined ? {} : { urlTags }),
            },
          },
        ],
        tracking,
      }).ads?.[0];
      return tagged && "creative" in tagged
        ? tagged.creative.urlTags
        : undefined;
    };

    expect(withTags({ campaign: "spring", source: "meta" })).toBe(
      "utm_source=meta&utm_campaign=spring&utm_content=Synthetic%20Ad"
    );
    expect(withTags(undefined, "ref=partner")).toBe("ref=partner");
    expect(withTags(false)).toBeUndefined();
  });

  it("refuses a malformed tracking instruction before any write", async () => {
    await expect(
      previewMetaCampaignPlan(
        { ...plan, tracking: true as unknown as false },
        { operationId: "bad-tracking" }
      )
    ).rejects.toThrow("tracking must be false (no tracking) or an object");
  });

  it("resumes after a failed creative without repeating uploads or parents", async () => {
    const client = createClient();
    vi.mocked(client.createAdCreative)
      .mockReset()
      .mockRejectedValueOnce(
        new MetaAdsApiError({ code: 100, message: "Invalid parameter" })
      )
      .mockResolvedValueOnce({ id: "creative-1" });

    const failed = await deployMetaCampaignPlan(client, plan, {
      operationId: "resume-1",
    });

    expect(failed.receipt.status).toBe("failed");
    expect(failed.receipt.steps[4]).toMatchObject({
      failureDetail: "Invalid parameter",
      key: "creative:1",
      status: "failed",
    });
    reconcileFrom(client, failed.receipt);

    const resumed = await deployMetaCampaignPlan(client, plan, {
      operationId: "resume-1",
      resumeReceipt: failed.receipt,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(client.createCampaign).toHaveBeenCalledOnce();
    expect(client.createAdSet).toHaveBeenCalledOnce();
    expect(client.uploadAdImage).toHaveBeenCalledTimes(2);
    expect(client.findAdImageByHash).toHaveBeenCalledWith({
      hash: "hash-square",
    });
    expect(client.createAdCreative).toHaveBeenCalledTimes(2);
    expect(client.createAd).toHaveBeenCalledOnce();
  });

  it("validates each create first and stops before writing what Meta refuses", async () => {
    const client = createClient();
    vi.mocked(client.validateCreate).mockImplementation(async ({ kind }) => {
      if (kind === "adSet") {
        throw new MetaAdsApiError({ code: 100, message: "Bid too low" });
      }
      return { success: true };
    });

    const result = await deployMetaCampaignPlan(client, plan, {
      operationId: "validate-1",
      validateBeforeCreate: true,
    });

    expect(result.receipt.status).toBe("failed");
    expect(result.receipt.steps[3]).toMatchObject({
      failureDetail: "Bid too low",
      key: "ad-set:1",
      status: "failed",
    });
    expect(client.createCampaign).toHaveBeenCalledOnce();
    expect(client.createAdSet).not.toHaveBeenCalled();
  });

  it("validates every create before it when all pass", async () => {
    const client = createClient();

    await deployMetaCampaignPlan(client, plan, {
      operationId: "validate-2",
      validateBeforeCreate: true,
    });

    expect(
      vi.mocked(client.validateCreate).mock.calls.map(([call]) => call.kind)
    ).toStrictEqual(["campaign", "adSet", "adCreative", "ad"]);
  });

  it.each([
    [
      "a capped bid with no amount",
      { ...plan, adSets: [{ ...firstAdSet, bidAmount: undefined }] },
      /without a positive bidAmount/u,
    ],
    [
      "budgets at two levels",
      { ...plan, campaign: { ...plan.campaign, dailyBudget: 25 } },
      /use one level/u,
    ],
    [
      "several images with no placements",
      {
        ...plan,
        ads: [
          {
            ...creativeAd,
            creative: {
              ...creativeAd.creative,
              images: creativeAd.creative.images.map((image) => ({
                ...image,
                placements: undefined,
              })),
            },
          },
        ],
      },
      /needs placements/u,
    ],
    [
      "an http landing page",
      {
        ...plan,
        ads: [
          {
            ...creativeAd,
            creative: { ...creativeAd.creative, linkUrl: "http://example.com" },
          },
        ],
      },
      /https URL/u,
    ],
  ] as [string, MetaCampaignDeploymentPlan, RegExp][])(
    "refuses %s before any provider call",
    async (_name, invalid, message) => {
      const client = createClient();

      await expect(
        deployMetaCampaignPlan(client, invalid, { operationId: "invalid" })
      ).rejects.toThrow(message);
      expect(client.createCampaign).not.toHaveBeenCalled();
    }
  );
});

describe(removeMetaCampaignDeployment, () => {
  it("deletes created objects children first and keeps images", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "remove-1",
    });
    namesFrom(client, receipt);

    const removed = await removeMetaCampaignDeployment(client, receipt, {
      mode: "delete",
    });

    expect(removed.map(({ action, key }) => `${key}=${action}`)).toStrictEqual([
      "ad:1=deleted",
      "creative:1=deleted",
      "ad-set:1=deleted",
      "campaign=deleted",
      "image:2=kept",
      "image:1=kept",
    ]);
    expect(
      vi.mocked(client.deleteObject).mock.calls.map(([call]) => call.id)
    ).toStrictEqual(["ad-1", "creative-1", "adset-1", "campaign-1"]);
  });

  it("archives spend objects and leaves creatives", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "remove-2",
    });
    namesFrom(client, receipt);

    await removeMetaCampaignDeployment(client, receipt, { mode: "archive" });

    expect(client.updateAd).toHaveBeenCalledWith({
      adId: "ad-1",
      status: "ARCHIVED",
    });
    expect(client.updateAdSet).toHaveBeenCalledWith({
      adSetId: "adset-1",
      status: "ARCHIVED",
    });
    expect(client.updateCampaign).toHaveBeenCalledWith({
      campaignId: "campaign-1",
      status: "ARCHIVED",
    });
    expect(client.deleteObject).not.toHaveBeenCalled();
  });

  it("skips an object whose name does not carry the deployment tag", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "remove-3",
    });
    namesFrom(client, receipt);
    vi.mocked(client.getCampaign).mockResolvedValue({
      account_id: "123",
      effective_status: "PAUSED",
      id: "campaign-1",
      name: "Someone else's campaign",
      status: "PAUSED",
    });

    const removed = await removeMetaCampaignDeployment(client, receipt, {
      mode: "delete",
    });

    expect(removed.find(({ key }) => key === "campaign")).toMatchObject({
      action: "skipped",
      key: "campaign",
    });
    expect(client.deleteObject).not.toHaveBeenCalledWith({ id: "campaign-1" });
  });
});

function createClient(): MetaAdsClient {
  return {
    createAd: vi.fn().mockResolvedValue({ id: "ad-1" }),
    createAdCreative: vi.fn().mockResolvedValue({ id: "creative-1" }),
    createAdSet: vi.fn().mockResolvedValue({ id: "adset-1" }),
    createCampaign: vi.fn().mockResolvedValue({ id: "campaign-1" }),
    deleteObject: vi.fn().mockResolvedValue({ success: true }),
    findAdByName: vi.fn().mockImplementation(async () => {}),
    findAdCreativeByName: vi.fn().mockImplementation(async () => {}),
    findAdImageByHash: vi
      .fn()
      .mockImplementation(async ({ hash }: { hash: string }) => ({ hash })),
    findAdSetByName: vi.fn().mockImplementation(async () => {}),
    findCampaignByName: vi.fn().mockImplementation(async () => {}),
    getAd: vi.fn(),
    getAdAccount: vi.fn().mockResolvedValue({ currency: "USD" }),
    // Meta reports the shop opt-out the deployment sent (#3159).
    getAdCreative: vi.fn().mockResolvedValue({
      destination_spec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" },
      id: "creative-1",
    }),
    getAdSet: vi.fn(),
    getCampaign: vi.fn(),
    getMoneyOffset: () => 100,
    listChildIds: vi.fn().mockResolvedValue([]),
    updateAd: vi.fn().mockResolvedValue({ success: true }),
    updateAdSet: vi.fn().mockResolvedValue({ success: true }),
    updateCampaign: vi.fn().mockResolvedValue({ success: true }),
    uploadAdImage: vi
      .fn()
      .mockImplementation(async ({ filename }: { filename: string }) => {
        const label = filename.includes("1080x1080") ? "square" : "landscape";
        return { images: { [filename]: { hash: `hash-${label}` } } };
      }),
    validateCreate: vi.fn().mockResolvedValue({ success: true }),
  } as unknown as MetaAdsClient;
}

type Receipt = Awaited<ReturnType<typeof deployMetaCampaignPlan>>["receipt"];

function stepNamed(receipt: Receipt, prefix: string) {
  return receipt.steps.find((step) => step.key.startsWith(prefix));
}

/** Answers name lookups the way Meta would after the receipt's writes. */
function reconcileFrom(client: MetaAdsClient, receipt: Receipt): void {
  for (const [method, prefix] of [
    ["findCampaignByName", "campaign"],
    ["findAdSetByName", "ad-set:"],
    ["findAdCreativeByName", "creative:"],
    ["findAdByName", "ad:"],
  ] as const) {
    const step = stepNamed(receipt, prefix);
    vi.mocked(client[method]).mockImplementation(async () =>
      step?.providerResourceId
        ? { id: step.providerResourceId, name: step.stableIdentity }
        : undefined
    );
  }
}

/** Answers readbacks with the names the deployment bound. */
function namesFrom(client: MetaAdsClient, receipt: Receipt): void {
  const name = (prefix: string) => stepNamed(receipt, prefix)?.stableIdentity;
  vi.mocked(client.getCampaign).mockResolvedValue({
    account_id: "123",
    effective_status: "PAUSED",
    id: "campaign-1",
    name: name("campaign"),
    status: "PAUSED",
  });
  vi.mocked(client.getAdSet).mockResolvedValue({
    id: "adset-1",
    name: name("ad-set:"),
    status: "PAUSED",
  } as Awaited<ReturnType<MetaAdsClient["getAdSet"]>>);
  vi.mocked(client.getAdCreative).mockResolvedValue({
    account_id: "123",
    id: "creative-1",
    name: name("creative:"),
  });
  vi.mocked(client.getAd).mockResolvedValue({
    id: "ad-1",
    name: name("ad:"),
    status: "PAUSED",
  } as Awaited<ReturnType<MetaAdsClient["getAd"]>>);
}

describe("deployMetaCampaignPlan with image URLs", () => {
  const byUrl = (sha256?: string): MetaCampaignDeploymentPlan => ({
    ...plan,
    ads: [
      {
        ...creativeAd,
        creative: {
          ...creativeAd.creative,
          images: creativeAd.creative.images.map(
            ({ bytes: _bytes, ...image }) => ({
              ...image,
              ...(sha256 && image.label === "square" ? { sha256 } : {}),
              sourceUrl: `https://assets.example.com/${image.filename}`,
            })
          ),
        },
      },
    ],
  });

  it("uploads fetched bytes and keeps the URL in the plan", async () => {
    const client = createClient();
    const fetchImage = vi.fn(async (url: string) =>
      url.includes("1080x1080") ? squareBytes : landscapeBytes
    );

    const result = await deployMetaCampaignPlan(client, byUrl(), {
      fetchImage,
      operationId: "url-1",
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(client.uploadAdImage).toHaveBeenCalledWith({
      bytes: squareBytes,
      filename: "synthetic-1080x1080.png",
    });
  });

  it("refuses fetched bytes that do not match the pinned sha256", async () => {
    const client = createClient();

    const result = await deployMetaCampaignPlan(client, byUrl("0".repeat(64)), {
      fetchImage: async () => squareBytes,
      operationId: "url-2",
    });

    expect(result.receipt.steps[0]).toMatchObject({
      failureDetail: expect.stringContaining("sha256 pin"),
      key: "image:1",
      status: "failed",
    });
    expect(client.createCampaign).not.toHaveBeenCalled();
    expect(client.uploadAdImage).not.toHaveBeenCalled();
  });

  it("refuses a sha256-pinned URL image with no fetcher before any write", async () => {
    const client = createClient();
    await expect(
      deployMetaCampaignPlan(client, byUrl("a".repeat(64)), {
        operationId: "url-3",
      })
    ).rejects.toThrow(/no fetchImage/u);
    expect(client.createCampaign).not.toHaveBeenCalled();
  });
});

describe("review fixes for creative deployment and removal", () => {
  it.each([
    ["both creative and creativeId", { ...creativeAd, creativeId: "1" }],
    [
      "neither creative nor creativeId",
      { adsetId: "$adSetId", name: "No creative" },
    ],
  ])("refuses an ad with %s before any provider call", async (_name, ad) => {
    const client = createClient();

    await expect(
      deployMetaCampaignPlan(
        client,
        { ...plan, ads: [ad] } as unknown as MetaCampaignDeploymentPlan,
        { operationId: "one-source" }
      )
    ).rejects.toThrow(/exactly one of creative or creativeId/u);
    expect(client.createCampaign).not.toHaveBeenCalled();
  });

  it("refuses money in an account whose currency uses another minor-unit scale", async () => {
    const client = createClient();
    vi.mocked(client.getAdAccount).mockResolvedValue({
      currency: "JPY",
    } as Awaited<ReturnType<MetaAdsClient["getAdAccount"]>>);

    await expect(
      deployMetaCampaignPlan(client, plan, { operationId: "jpy-1" })
    ).rejects.toThrow(/accountCurrency "JPY"/u);
    expect(client.createCampaign).not.toHaveBeenCalled();
  });

  it("sends the display URL as the caption of a one-image link ad", async () => {
    const client = createClient();
    const [square] = creativeAd.creative.images;
    if (!square) {
      throw new Error("Expected an image fixture.");
    }

    await deployMetaCampaignPlan(
      client,
      {
        ...plan,
        ads: [
          {
            ...creativeAd,
            creative: {
              ...creativeAd.creative,
              displayUrl: "example.com/landing",
              images: [{ ...square, placements: undefined }],
            },
          },
        ],
      },
      { operationId: "caption-1" }
    );

    expect(
      vi.mocked(client.createAdCreative).mock.calls[0]?.[0].objectStorySpec
        ?.link_data
    ).toMatchObject({ caption: "example.com/landing" });
  });

  it("reconciles an ambiguous creative by its bound name instead of creating another", async () => {
    const client = createClient();
    vi.mocked(client.createAdCreative)
      .mockReset()
      .mockRejectedValueOnce(
        new MetaAdsAmbiguousWriteError({ method: "POST", path: "adcreatives" })
      );
    const first = await deployMetaCampaignPlan(client, plan, {
      operationId: "ambiguous-creative",
    });
    expect(first.receipt.steps[4]).toMatchObject({
      key: "creative:1",
      status: "ambiguous",
    });
    reconcileFrom(client, first.receipt);
    vi.mocked(client.findAdCreativeByName).mockResolvedValue({
      id: "creative-found",
      name: first.receipt.steps[4]?.stableIdentity,
    });

    const resumed = await deployMetaCampaignPlan(client, plan, {
      operationId: "ambiguous-creative",
      resumeReceipt: first.receipt,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(client.createAdCreative).toHaveBeenCalledOnce();
    expect(client.createAd).toHaveBeenCalledWith(
      expect.objectContaining({ creativeId: "creative-found" })
    );
  });

  it("re-uploads an ambiguous image, and leaves it retryable when that fails", async () => {
    const client = createClient();
    const upload = vi.mocked(client.uploadAdImage);
    const original = upload.getMockImplementation();
    upload.mockImplementationOnce(async () => ({ images: {} }));
    const first = await deployMetaCampaignPlan(client, plan, {
      operationId: "ambiguous-image",
    });
    expect(first.receipt.steps[0]).toMatchObject({
      key: "image:1",
      status: "ambiguous",
    });
    reconcileFrom(client, first.receipt);

    upload.mockRejectedValueOnce(new TypeError("network down"));
    const retry = await deployMetaCampaignPlan(client, plan, {
      operationId: "ambiguous-image",
      resumeReceipt: first.receipt,
    });
    expect(retry.receipt.status).toBe("failed");
    expect(retry.receipt.steps[0]).toMatchObject({
      failureDetail: "network down",
      status: "failed",
    });

    upload.mockImplementation(original ?? (async () => ({ images: {} })));
    const resumed = await deployMetaCampaignPlan(client, plan, {
      operationId: "ambiguous-image",
      resumeReceipt: retry.receipt,
    });
    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumed.result?.imageHashes[0]).toMatchObject({
      square: "hash-square",
    });
  });

  it("refuses to delete a parent that still has children Meta would delete with it", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "cascade-1",
    });
    namesFrom(client, receipt);
    vi.mocked(client.listChildIds).mockImplementation(
      async ({ edge, parentId }) =>
        parentId === "adset-1" && edge === "ads" ? ["operator-added-ad"] : []
    );

    const removed = await removeMetaCampaignDeployment(client, receipt, {
      mode: "delete",
    });

    expect(removed.find(({ key }) => key === "ad-set:1")).toMatchObject({
      action: "skipped",
      error: expect.stringContaining("operator-added-ad"),
    });
    expect(client.deleteObject).not.toHaveBeenCalledWith({ id: "adset-1" });
  });

  it("matches the deployment tag exactly, reports ambiguous steps, and refuses a malformed receipt", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "op-1",
    });
    const longer = {
      ...receipt,
      steps: receipt.steps.map((step) => ({
        ...step,
        stableIdentity: step.stableIdentity.replace("op-1", "op-10"),
      })),
    };
    namesFrom(client, longer);
    // Names and the receipt agree; only the tag's terminator tells op-1
    // from op-10.
    const withAmbiguous = {
      ...longer,
      steps: longer.steps.map((step) =>
        step.key === "ad:1"
          ? {
              ...step,
              providerResourceId: undefined,
              status: "ambiguous" as const,
            }
          : step
      ),
    };

    const removed = await removeMetaCampaignDeployment(client, withAmbiguous, {
      mode: "archive",
    });

    expect(removed[0]).toMatchObject({ action: "unresolved", key: "ad:1" });
    expect(removed.find(({ key }) => key === "campaign")).toMatchObject({
      action: "skipped",
    });
    await expect(
      removeMetaCampaignDeployment(
        client,
        { ...receipt, operationId: "" },
        { mode: "delete" }
      )
    ).rejects.toThrow(/operation ID is invalid/u);
  });
});

describe("review round 2 fixes for creative deployment and removal", () => {
  it("uploads each distinct image once, before the campaign, however many ads use it", async () => {
    const client = createClient();
    const shared: MetaCampaignDeploymentPlan = {
      ...plan,
      ads: [creativeAd, { ...creativeAd, name: "Second ad" }],
    };

    const result = await deployMetaCampaignPlan(client, shared, {
      operationId: "shared-images",
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(client.uploadAdImage).toHaveBeenCalledTimes(2);
    expect(
      result.receipt.steps.map(({ key }) => key).slice(0, 3)
    ).toStrictEqual(["image:1", "image:2", "campaign"]);
    expect(result.result?.imageHashes).toStrictEqual([
      { landscape: "hash-landscape", square: "hash-square" },
      { landscape: "hash-landscape", square: "hash-square" },
    ]);
  });

  it("treats a validate-only answer that carries an id as a possible real create", async () => {
    const client = createClient();
    vi.mocked(client.validateCreate).mockImplementation(async ({ kind }) => {
      if (kind === "campaign") {
        throw new MetaAdsAmbiguousWriteError({
          method: "POST",
          path: "campaigns",
        });
      }
      return { success: true };
    });

    const result = await deployMetaCampaignPlan(client, plan, {
      operationId: "validate-id",
      validateBeforeCreate: true,
    });

    expect(result.receipt.steps[2]).toMatchObject({
      key: "campaign",
      status: "ambiguous",
    });
    expect(client.createCampaign).not.toHaveBeenCalled();
  });

  it("refuses an amount that rounds to zero minor units before any write", async () => {
    const client = createClient();

    await expect(
      deployMetaCampaignPlan(
        client,
        {
          ...plan,
          adSets: plan.adSets?.map((adSet) => ({ ...adSet, bidAmount: 0.004 })),
        },
        { operationId: "sub-cent" }
      )
    ).rejects.toBeInstanceOf(MetaCampaignDeploymentRefusalError);
    expect(client.uploadAdImage).not.toHaveBeenCalled();
    expect(client.createCampaign).not.toHaveBeenCalled();
  });

  it("creates PAUSED objects unless the caller opts in to ACTIVE", async () => {
    const active: MetaCampaignDeploymentPlan = {
      ...plan,
      campaign: { ...plan.campaign, status: "ACTIVE" },
    };

    await expect(
      previewMetaCampaignPlan(active, { operationId: "active-1" })
    ).rejects.toThrow(/unless allowActive is set/u);
    await expect(
      previewMetaCampaignPlan(active, {
        allowActive: true,
        operationId: "active-1",
      })
    ).resolves.toHaveProperty("receipt.status", "pending");
  });

  it("refuses a plan with more than 50 distinct images", async () => {
    const many: MetaCampaignDeploymentPlan = {
      ...plan,
      ads: Array.from({ length: 51 }, (_, index) => ({
        ...creativeAd,
        creative: {
          ...creativeAd.creative,
          images: creativeAd.creative.images.slice(0, 1).map((image) => ({
            ...image,
            filename: `image-${index}.png`,
            placements: undefined,
          })),
        },
        name: `Ad ${index}`,
      })),
    };

    await expect(
      previewMetaCampaignPlan(many, { operationId: "many-images" })
    ).rejects.toThrow(/more than 50 distinct images/u);
  });

  it("will not archive a parent with children the deployment did not create", async () => {
    const client = createClient();
    const { receipt } = await deployMetaCampaignPlan(client, plan, {
      operationId: "archive-guard",
    });
    namesFrom(client, receipt);
    vi.mocked(client.listChildIds).mockImplementation(async ({ parentId }) =>
      parentId === "adset-1" ? ["ad-1", "operator-ad"] : ["adset-1", "ad-1"]
    );

    const removed = await removeMetaCampaignDeployment(client, receipt, {
      mode: "archive",
    });

    expect(removed.find(({ key }) => key === "ad-set:1")).toMatchObject({
      action: "skipped",
      error: expect.stringContaining("operator-ad"),
    });
    expect(removed.find(({ key }) => key === "campaign")).toMatchObject({
      action: "archived",
    });
    expect(client.updateAdSet).not.toHaveBeenCalled();
  });
});

describe("drafting review fixes", () => {
  it("refuses an ACTIVE plan without allowActive as a typed refusal before any write", async () => {
    const client = createClient();

    await expect(
      deployMetaCampaignPlan(
        client,
        { ...plan, campaign: { ...plan.campaign, status: "ACTIVE" } },
        { operationId: "active-deploy" }
      )
    ).rejects.toBeInstanceOf(MetaCampaignDeploymentRefusalError);
    expect(client.uploadAdImage).not.toHaveBeenCalled();
  });

  it("refuses an ad set bid strategy under a campaign budget", async () => {
    await expect(
      previewMetaCampaignPlan(
        {
          ...plan,
          adSets: plan.adSets?.map((adSet) => ({
            ...adSet,
            dailyBudget: undefined,
          })),
          campaign: { ...plan.campaign, dailyBudget: 25 },
        },
        { operationId: "cbo-bid" }
      )
    ).rejects.toThrow(/bid strategy under a campaign budget/u);
  });
});

/** Every provider method of the fake client that was called. */
function calledMethods(client: MetaAdsClient): string[] {
  return Object.entries(client)
    .filter(
      ([, value]) => vi.isMockFunction(value) && value.mock.calls.length > 0
    )
    .map(([name]) => name);
}

describe("Graph API v26.0 placements and destinations (#3159)", () => {
  const withImagePlacements = (
    placements: MetaCampaignPlanCreativeAd["creative"]["images"][number]["placements"]
  ): MetaCampaignDeploymentPlan => ({
    ...plan,
    ads: [
      {
        ...creativeAd,
        creative: {
          ...creativeAd.creative,
          images: creativeAd.creative.images.map((image, index) =>
            index === 0 ? { ...image, placements } : image
          ),
        },
      },
    ],
  });
  const withTargeting = (
    targeting: Record<string, unknown>
  ): MetaCampaignDeploymentPlan => ({
    ...plan,
    adSets: [
      {
        ...firstAdSet,
        targeting: {
          ...firstAdSet.targeting,
          ...targeting,
        } as typeof firstAdSet.targeting,
      },
    ],
  });

  it.each([
    [
      "an ad set targeting Instagram Explore",
      withTargeting({
        instagram_positions: ["stream", "explore"],
        publisher_platforms: ["instagram"],
      }),
      /instagram_positions "explore".*v26\.0 removed/u,
    ],
    [
      "an ad set targeting Messenger Stories",
      withTargeting({
        messenger_positions: ["story"],
        publisher_platforms: ["messenger"],
      }),
      /messenger_positions "story".*v26\.0 removed/u,
    ],
    [
      "an image placed in Instagram Explore",
      withImagePlacements({
        instagramPositions: ["explore"],
        publisherPlatforms: ["instagram"],
      }),
      /instagramPositions "explore".*v26\.0 removed/u,
    ],
    [
      "an image placed in Messenger Stories",
      withImagePlacements({
        messengerPositions: ["story"],
        publisherPlatforms: ["messenger"],
      }),
      /messengerPositions "story".*v26\.0 removed/u,
    ],
  ] as [string, MetaCampaignDeploymentPlan, RegExp][])(
    "refuses %s with no provider call, never stripping it",
    async (_name, invalid, message) => {
      const client = createClient();

      await expect(
        previewMetaCampaignPlan(invalid, { operationId: "removed" })
      ).rejects.toThrow(message);
      await expect(
        deployMetaCampaignPlan(client, invalid, {
          fetchImage: vi.fn(),
          operationId: "removed",
          validateBeforeCreate: true,
        })
      ).rejects.toThrow(message);
      expect(calledMethods(client)).toStrictEqual([]);
    }
  );

  it("keeps Instagram Explore home, a placement v26.0 kept", async () => {
    const client = createClient();
    const result = await deployMetaCampaignPlan(
      client,
      withTargeting({
        instagram_positions: ["explore_home"],
        publisher_platforms: ["instagram"],
      }),
      { operationId: "explore-home" }
    );

    expect(result.receipt.status).toBe("succeeded");
  });

  it("sends the shop opt-out on a website creative and reads it back before the ad", async () => {
    const client = createClient();

    const result = await deployMetaCampaignPlan(client, plan, {
      operationId: "opt-out",
    });

    expect(result.receipt.status).toBe("succeeded");
    expect(vi.mocked(client.createAdCreative).mock.calls[0]?.[0]).toMatchObject(
      { destinationSpec: { destination_type: "WEBSITE_AND_SHOP_OPT_OUT" } }
    );
    expect(client.getAdCreative).toHaveBeenCalledWith({
      creativeId: "creative-1",
    });
    expect(
      vi.mocked(client.getAdCreative).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(client.createAd).mock.invocationCallOrder[0] ?? 0);
  });

  it.each([
    ["the shop default", { destination_type: "WEBSITE_AND_SHOP" }],
    ["an unreadable destination", "WEBSITE"],
  ])(
    "leaves the creative ambiguous, with no ad, when Meta reports %s",
    async (_name, destination) => {
      const client = createClient();
      vi.mocked(client.getAdCreative).mockResolvedValue({
        account_id: "123",
        destination_spec: destination,
        id: "creative-1",
      } as Awaited<ReturnType<MetaAdsClient["getAdCreative"]>>);

      const result = await deployMetaCampaignPlan(client, plan, {
        operationId: "shop-default",
      });

      expect(result.receipt.status).toBe("ambiguous");
      expect(stepNamed(result.receipt, "creative:")?.status).toBe("ambiguous");
      expect(client.createAd).not.toHaveBeenCalled();
    }
  );

  it("sends a resumed shop-default creative to manual review, never to an ad", async () => {
    const client = createClient();
    vi.mocked(client.getAdCreative).mockResolvedValue({
      account_id: "123",
      destination_spec: { destination_type: "WEBSITE_AND_SHOP" },
      id: "creative-1",
    } as Awaited<ReturnType<MetaAdsClient["getAdCreative"]>>);
    const first = await deployMetaCampaignPlan(client, plan, {
      operationId: "shop-resume",
    });
    reconcileFrom(client, first.receipt);
    vi.mocked(client.findAdCreativeByName).mockResolvedValue({
      id: "creative-1",
      name: stepNamed(first.receipt, "creative:")?.stableIdentity ?? "",
    } as Awaited<ReturnType<MetaAdsClient["findAdCreativeByName"]>>);
    namesFrom(client, first.receipt);
    vi.mocked(client.getAdCreative).mockResolvedValue({
      account_id: "123",
      destination_spec: { destination_type: "WEBSITE_AND_SHOP" },
      id: "creative-1",
      name: stepNamed(first.receipt, "creative:")?.stableIdentity,
    } as Awaited<ReturnType<MetaAdsClient["getAdCreative"]>>);

    const resumed = await deployMetaCampaignPlan(client, plan, {
      operationId: "shop-resume",
      resumeReceipt: first.receipt,
    });

    expect(stepNamed(resumed.receipt, "creative:")?.status).toBe(
      "manual-review"
    );
    expect(client.createAd).not.toHaveBeenCalled();
    expect(client.createAdCreative).toHaveBeenCalledOnce();
  });

  it("leaves the creative ambiguous when its readback fails", async () => {
    const client = createClient();
    vi.mocked(client.getAdCreative).mockRejectedValue(
      new MetaAdsApiError({
        code: 2,
        message: "Service temporarily unavailable",
      })
    );

    const result = await deployMetaCampaignPlan(client, plan, {
      operationId: "readback-down",
    });

    expect(stepNamed(result.receipt, "creative:")?.status).toBe("ambiguous");
    expect(client.createAd).not.toHaveBeenCalled();
  });
});
