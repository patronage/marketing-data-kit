/* oxlint-disable vitest/require-mock-type-parameters, unicorn/no-useless-undefined -- Structural provider fixtures and explicit typed not-found results are narrowed at the executor boundary. */

import { describe, expect, it, vi } from "vitest";

import {
  deployMetaPostCampaignPlan,
  MetaPostCampaignPreparationError,
  prepareMetaPostCampaignDeployment,
} from "./deployment.js";
import type { PreparedMetaPostCampaignDeployment } from "./deployment.js";
import {
  buildMetaPostCampaignPlan,
  createMetaAdsClient,
  MetaAdsAmbiguousWriteError,
  MetaAdsApiError,
} from "./index.js";
import type { MetaAdsClient } from "./index.js";

const END_TIME = "2026-12-02T23:59:00-08:00";
const plan = buildMetaPostCampaignPlan({
  endTime: END_TIME,
  lifetimeBudget: 25,
  name: "Spring",
  pageId: "page-1",
  posts: [{ postId: "page-1_post-1" }],
});

describe(deployMetaPostCampaignPlan, () => {
  it("records all resources and does not recreate them on resume", async () => {
    const client = createClient();
    const completed = await deployMetaPostCampaignPlan(client, plan, {
      operationId: "boost-1",
    });
    const callsAfterCompletion = totalCreateCalls(client);

    const resumed = await deployMetaPostCampaignPlan(client, plan, {
      operationId: "boost-1",
      resumeReceipt: completed.receipt,
    });

    expect(completed.receipt).toMatchObject({
      operationId: "boost-1",
      operationKind: "post-campaign.deploy",
      provider: "meta",
      status: "succeeded",
      steps: [
        {
          key: "campaign",
          providerResourceId: "campaign-1",
          status: "succeeded",
        },
        { key: "ad-set:1", providerResourceId: "adset-1", status: "succeeded" },
        {
          key: "ad-creative:1",
          providerResourceId: "creative-1",
          status: "succeeded",
        },
        { key: "ad:1", providerResourceId: "ad-1", status: "succeeded" },
      ],
    });
    expect(resumed.result).toMatchObject({ campaignId: "campaign-1" });
    // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- caller persistence uses JSON receipts.
    expect(JSON.parse(JSON.stringify(completed.receipt))).toStrictEqual(
      completed.receipt
    );
    expect(totalCreateCalls(client)).toBe(callsAfterCompletion);
  });

  it.each([
    ["campaign", "createCampaign"],
    ["ad-set:1", "createAdSet"],
    ["ad-creative:1", "createAdCreative"],
    ["ad:1", "createAd"],
  ] as const)(
    "returns the correct partial receipt when %s fails",
    async (stepKey, method) => {
      const client = createClient();
      vi.mocked(client[method]).mockRejectedValueOnce(new Error("injected"));

      const result = await deployMetaPostCampaignPlan(client, plan, {
        operationId: `failure-${stepKey}`,
      });
      const failedIndex = result.receipt.steps.findIndex(
        ({ key }) => key === stepKey
      );

      expect(result.receipt.status).toBe("failed");
      expect(result.receipt.steps[failedIndex]).toMatchObject({
        attempted: true,
        status: "failed",
      });
      expect(
        result.receipt.steps
          .slice(0, failedIndex)
          .every(({ status }) => status === "succeeded")
      ).toBeTruthy();
      expect(
        result.receipt.steps
          .slice(failedIndex + 1)
          .every(({ attempted, status }) => !attempted && status === "pending")
      ).toBeTruthy();
    }
  );

  it("retries a failed step after verifying succeeded predecessors", async () => {
    const firstClient = createClient();
    vi.mocked(firstClient.createAdSet).mockRejectedValueOnce(
      new Error("injected")
    );
    const failed = await deployMetaPostCampaignPlan(firstClient, plan, {
      operationId: "retry-adset",
    });
    const [campaignStep] = failed.receipt.steps;
    if (!campaignStep) {
      throw new Error("Expected campaign receipt step.");
    }
    const resumeClient = createClient();
    vi.mocked(resumeClient.findCampaignByName).mockResolvedValue({
      id: "campaign-1",
      name: campaignStep.stableIdentity,
    });

    const resumed = await deployMetaPostCampaignPlan(resumeClient, plan, {
      operationId: "retry-adset",
      resumeReceipt: failed.receipt,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumeClient.createCampaign).not.toHaveBeenCalled();
    expect(resumeClient.createAdSet).toHaveBeenCalledOnce();
  });

  it("preserves provider request evidence on a definitive failure", async () => {
    const client = createClient();
    vi.mocked(client.createCampaign).mockRejectedValueOnce(
      new MetaAdsApiError({
        code: 400,
        fbtrace_id: "trace-failed",
        message: "rejected",
        type: "OAuthException",
      })
    );

    const failed = await deployMetaPostCampaignPlan(client, plan, {
      operationId: "failed-evidence",
    });

    expect(failed.receipt.steps[0]).toMatchObject({
      providerRequestId: "trace-failed",
      status: "failed",
    });
  });

  it("blocks writes when a stored predecessor ID cannot be verified", async () => {
    const firstClient = createClient();
    vi.mocked(firstClient.createAdSet).mockRejectedValueOnce(
      new Error("injected")
    );
    const failed = await deployMetaPostCampaignPlan(firstClient, plan, {
      operationId: "tampered-id",
    });
    const tampered = structuredClone(failed.receipt);
    const [campaignStep] = tampered.steps;
    if (!campaignStep) {
      throw new Error("Expected campaign receipt step.");
    }
    tampered.steps[0] = {
      ...campaignStep,
      providerResourceId: "unrelated-campaign",
    };
    const resumeClient = createClient();
    vi.mocked(resumeClient.findCampaignByName).mockResolvedValue({
      id: "campaign-1",
      name: tampered.steps[0]?.stableIdentity,
    });

    const resumed = await deployMetaPostCampaignPlan(resumeClient, plan, {
      operationId: "tampered-id",
      resumeReceipt: tampered,
    });

    expect(resumed.receipt.status).toBe("manual-review");
    expect(totalCreateCalls(resumeClient)).toBe(0);
  });

  it("stops on ambiguity and resumes after Meta reconciliation finds the resource", async () => {
    const firstClient = createClient();
    vi.spyOn(firstClient, "createCampaign").mockRejectedValue(
      new MetaAdsAmbiguousWriteError({
        method: "POST",
        path: "/v27.0/act_123/campaigns",
        providerRequestId: "trace-1",
        status: 503,
      })
    );
    const ambiguous = await deployMetaPostCampaignPlan(firstClient, plan, {
      operationId: "boost-ambiguous",
    });

    expect(ambiguous.receipt).toMatchObject({
      status: "ambiguous",
      steps: [
        {
          key: "campaign",
          providerRequestId: "trace-1",
          status: "ambiguous",
        },
        { attempted: false, key: "ad-set:1", status: "pending" },
        { attempted: false, key: "ad-creative:1", status: "pending" },
        { attempted: false, key: "ad:1", status: "pending" },
      ],
    });

    const resumeClient = createClient();
    vi.spyOn(resumeClient, "findCampaignByName").mockResolvedValue({
      id: "campaign-reconciled",
      name: plan.campaign.name,
    });
    const resumed = await deployMetaPostCampaignPlan(resumeClient, plan, {
      operationId: "boost-ambiguous",
      resumeReceipt: ambiguous.receipt,
    });

    expect(resumed.receipt.status).toBe("succeeded");
    expect(resumed.result?.campaignId).toBe("campaign-reconciled");
    expect(resumeClient.createCampaign).not.toHaveBeenCalled();
    expect(resumeClient.findCampaignByName).toHaveBeenCalledOnce();
  });

  describe("an Instagram post with a button", () => {
    const buttonPlan = buildMetaPostCampaignPlan({
      endTime: END_TIME,
      instagramUserId: "ig-1",
      lifetimeBudget: 25,
      name: "Spring",
      objective: "OUTCOME_TRAFFIC",
      pageId: "page-1",
      posts: [
        {
          callToAction: { link: "https://zoom.us/x", type: "SIGN_UP" },
          instagramMediaId: "media-1",
        },
      ],
    });
    // The live readback shape (dispatch evidence-effective.json): the
    // approved source, account, Page, and button, with Meta's own effective
    // media for the ad.
    const honored = {
      account_id: "123",
      call_to_action: { type: "SIGN_UP", value: { link: "https://zoom.us/x" } },
      call_to_action_type: "SIGN_UP",
      effective_instagram_media_id: "media-effective",
      id: "creative-1",
      instagram_user_id: "ig-1",
      object_id: "page-1",
      source_instagram_media_id: "media-1",
    };

    it("creates the ad and records Meta's effective media", async () => {
      const client = createClient();
      vi.mocked(client.getAdCreative).mockResolvedValue(honored);

      const result = await deployMetaPostCampaignPlan(client, buttonPlan, {
        operationId: "effective-1",
      });

      expect(result.receipt.status).toBe("succeeded");
      expect(result.receipt.steps[2]).toMatchObject({
        effectiveInstagramMediaId: "media-effective",
        key: "ad-creative:1",
      });
      expect(result.result?.posts[0]?.effectiveInstagramMediaId).toBe(
        "media-effective"
      );
      expect(client.createAd).toHaveBeenCalledOnce();
    });

    it("stops before the ad when the creative reports the approved button and NO_BUTTON", async () => {
      const client = createClient();
      vi.mocked(client.getAdCreative).mockResolvedValue({
        ...honored,
        call_to_action_type: "NO_BUTTON",
      });

      const result = await deployMetaPostCampaignPlan(client, buttonPlan, {
        operationId: "conflict-1",
      });

      expect(result.receipt.status).toBe("manual-review");
      expect(result.receipt.steps[2]).toMatchObject({
        detail:
          "The ad creative Meta returned does not carry the approved SIGN_UP button and link, so Loop did not create the ad.",
        key: "ad-creative:1",
        status: "manual-review",
      });
      expect(client.createAd).not.toHaveBeenCalled();
    });
  });

  it("requires manual review when reconciliation does not find the resource", async () => {
    const firstClient = createClient();
    vi.spyOn(firstClient, "createCampaign").mockRejectedValue(
      new MetaAdsAmbiguousWriteError({
        method: "POST",
        path: "/campaigns",
      })
    );
    const ambiguous = await deployMetaPostCampaignPlan(firstClient, plan, {
      operationId: "boost-not-found",
    });
    const resumeClient = createClient();
    vi.spyOn(resumeClient, "findCampaignByName").mockResolvedValue(undefined);

    const resumed = await deployMetaPostCampaignPlan(resumeClient, plan, {
      operationId: "boost-not-found",
      resumeReceipt: ambiguous.receipt,
    });

    expect(resumed.receipt).toMatchObject({
      status: "manual-review",
      steps: expect.arrayContaining([
        expect.objectContaining({ key: "campaign", status: "manual-review" }),
      ]),
    });
    expect(totalCreateCalls(resumeClient)).toBe(0);
  });
});

const PAGE_ID = "111111111";
const FACEBOOK_POST = `${PAGE_ID}_222222222`;
const INSTAGRAM_MEDIA = "333333333";
const INSTAGRAM_USER = "444444444";
const FACEBOOK_LINK = "https://zoom.example/register/facebook";
const INSTAGRAM_LINK = "https://zoom.example/register/instagram";
const CALIFORNIA = { geo_locations: { regions: [{ key: "3847" }] } };

/** The reference build's shape: one Facebook and one Instagram post, each with its own link. */
function referencePlan(specialAdCategories?: string[]) {
  return buildMetaPostCampaignPlan({
    endTime: END_TIME,
    instagramUserId: INSTAGRAM_USER,
    lifetimeBudget: 80,
    name: "Summit | Traffic | CA",
    objective: "OUTCOME_TRAFFIC",
    pageId: PAGE_ID,
    posts: [
      {
        callToAction: { link: FACEBOOK_LINK, type: "SIGN_UP" },
        postId: FACEBOOK_POST,
        targeting: CALIFORNIA,
      },
      {
        callToAction: { link: INSTAGRAM_LINK, type: "SIGN_UP" },
        instagramMediaId: INSTAGRAM_MEDIA,
        targeting: CALIFORNIA,
      },
    ],
    specialAdCategories,
    status: "ACTIVE",
  });
}

type Readback = (posted: URLSearchParams) => Record<string, unknown>;

/** What Meta reads back for a creative that honored the post (evidence-effective.json). */
const honored: Readback = (posted) => {
  const authorization = posted.get("authorization_category");
  return {
    account_id: "123",
    ...(posted.get("call_to_action")
      ? { call_to_action: JSON.parse(posted.get("call_to_action") ?? "") }
      : {}),
    ...(authorization
      ? {
          authorization_category: authorization,
          effective_authorization_category: authorization,
        }
      : {}),
    ...(posted.get("object_story_id")
      ? {
          effective_object_story_id: posted.get("object_story_id"),
          object_story_id: posted.get("object_story_id"),
        }
      : {
          effective_instagram_media_id: "999999998",
          instagram_user_id: posted.get("instagram_user_id"),
          object_id: posted.get("object_id"),
          source_instagram_media_id: posted.get("source_instagram_media_id"),
        }),
  };
};

/** Deploys through the real client against a fake Graph that records each write. */
async function deployOnFakeGraph(
  deployPlan: ReturnType<typeof referencePlan>,
  readback: Readback = honored
) {
  const writes: { body: URLSearchParams; edge: string; id: string }[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const edge = url.pathname.split("/").pop() ?? "";
    if ((init?.method ?? "GET") === "GET") {
      const posted = writes.find(({ id }) => id === edge);
      const fields = new Set((url.searchParams.get("fields") ?? "").split(","));
      return Response.json(
        Object.fromEntries(
          Object.entries({
            id: edge,
            ...readback(posted?.body ?? new URLSearchParams()),
          }).filter(([field]) => fields.has(field))
        )
      );
    }
    const id = `90000000${writes.length + 1}`;
    writes.push({ body: new URLSearchParams(String(init?.body)), edge, id });
    return Response.json({ id });
  });
  const client = createMetaAdsClient({
    accessToken: "synthetic-token",
    adAccountId: "act_123",
    fetch: fetchMock,
  });
  const result = await deployMetaPostCampaignPlan(client, deployPlan, {
    operationId: "reference-1",
  });
  return { result, writes };
}

/** An ad set with no budget of its own, an end, and only its post's platform. */
function expectPlacementScopedAdSet(
  body: URLSearchParams | undefined,
  platform: "facebook" | "instagram"
): void {
  expect(body?.get("campaign_id")).toBe("900000001");
  expect(body?.has("lifetime_budget")).toBeFalsy();
  expect(body?.has("daily_budget")).toBeFalsy();
  expect(body?.get("end_time")).toBe(END_TIME);
  expect(body?.get("optimization_goal")).toBe("LINK_CLICKS");
  expect(JSON.parse(body?.get("targeting") ?? "null")).toStrictEqual({
    ...CALIFORNIA,
    publisher_platforms: [platform],
  });
}

describe("a post-based campaign on the wire", () => {
  it("reproduces the reference build: a campaign budget, two placement-scoped ad sets, and two ads with their own buttons", async () => {
    const { result, writes } = await deployOnFakeGraph(referencePlan());

    expect(result.receipt.status).toBe("succeeded");
    expect(writes.map(({ edge }) => edge)).toStrictEqual([
      "campaigns",
      "adsets",
      "adcreatives",
      "ads",
      "adsets",
      "adcreatives",
      "ads",
    ]);
    const [campaign, facebookAdSet, facebookCreative, facebookAd] = writes;
    const [instagramAdSet, instagramCreative, instagramAd] = writes.slice(4);
    expect(campaign?.body.get("lifetime_budget")).toBe("8000");
    expect(campaign?.body.get("bid_strategy")).toBe("LOWEST_COST_WITHOUT_CAP");
    expect(campaign?.body.get("objective")).toBe("OUTCOME_TRAFFIC");
    expect(campaign?.body.has("daily_budget")).toBeFalsy();
    expect(campaign?.body.has("stop_time")).toBeFalsy();
    expectPlacementScopedAdSet(facebookAdSet?.body, "facebook");
    expectPlacementScopedAdSet(instagramAdSet?.body, "instagram");
    expect(facebookCreative?.body.get("object_story_id")).toBe(FACEBOOK_POST);
    expect(instagramCreative?.body.get("source_instagram_media_id")).toBe(
      INSTAGRAM_MEDIA
    );
    expect(
      [facebookCreative, instagramCreative].map((creative) =>
        JSON.parse(creative?.body.get("call_to_action") ?? "null")
      )
    ).toStrictEqual([
      { type: "SIGN_UP", value: { link: FACEBOOK_LINK } },
      { type: "SIGN_UP", value: { link: INSTAGRAM_LINK } },
    ]);
    expect(facebookAd?.body.get("adset_id")).toBe(facebookAdSet?.id);
    expect(instagramAd?.body.get("adset_id")).toBe(instagramAdSet?.id);
    expect(instagramAd?.body.get("creative")).toBe(
      JSON.stringify({ creative_id: instagramCreative?.id })
    );
    expect(result.result?.posts).toStrictEqual([
      { adId: "900000004", adSetId: "900000002", creativeId: "900000003" },
      {
        adId: "900000007",
        adSetId: "900000005",
        creativeId: "900000006",
        effectiveInstagramMediaId: "999999998",
      },
    ]);
  });

  it.each([
    ["code 1", { code: 1 }],
    ["code 2", { code: 2 }],
    ["is_transient", { code: 100, is_transient: true }],
  ])(
    "keeps a political campaign create Meta answers with %s a failed step with its trace (#2831: the political path is unchanged)",
    async (_label, transient) => {
      const posts: string[] = [];
      const client = createMetaAdsClient({
        accessToken: "synthetic-token",
        adAccountId: "act_123",
        fetch: async (input, init) => {
          posts.push(new URL(String(input)).pathname);
          expect(init?.method).toBe("POST");
          return Response.json(
            { error: { message: "An unknown error occurred", ...transient } },
            { headers: { "x-fb-trace-id": "trace-transient" }, status: 400 }
          );
        },
      });
      const result = await deployMetaPostCampaignPlan(
        client,
        referencePlan(["ISSUES_ELECTIONS_POLITICS"]),
        { operationId: "political-transient" }
      );

      // Code Mode reports this answer as provider_ambiguous. The deployment
      // connector serves the political path, which this change leaves as it
      // was: the step fails with Meta's trace.
      expect(result.receipt).toMatchObject({
        status: "failed",
        steps: [
          {
            key: "campaign",
            providerRequestId: "trace-transient",
            status: "failed",
          },
          ...Array.from({ length: 6 }, () => ({
            attempted: false,
            status: "pending",
          })),
        ],
      });
      // One send, never retried.
      expect(posts).toStrictEqual(["/v27.0/act_123/campaigns"]);
    }
  );

  it("sends a political campaign's category, country, and POLITICAL creatives", async () => {
    const { result, writes } = await deployOnFakeGraph(
      referencePlan(["ISSUES_ELECTIONS_POLITICS"])
    );

    expect(result.receipt.status).toBe("succeeded");
    expect(writes[0]?.body.get("special_ad_category_country")).toBe('["US"]');
    expect(
      writes
        .filter(({ edge }) => edge === "adcreatives")
        .map(({ body }) => body.get("authorization_category"))
    ).toStrictEqual(["POLITICAL", "POLITICAL"]);
  });

  it("stops before a political ad whose creative Meta does not classify POLITICAL", async () => {
    const { result, writes } = await deployOnFakeGraph(
      referencePlan(["ISSUES_ELECTIONS_POLITICS"]),
      (posted) => {
        const { effective_authorization_category: _omitted, ...creative } =
          honored(posted);
        return creative;
      }
    );

    expect(writes.map(({ edge }) => edge)).toStrictEqual([
      "campaigns",
      "adsets",
      "adcreatives",
    ]);
    expect(result.receipt).toMatchObject({
      status: "manual-review",
      steps: [
        {},
        {},
        {
          detail:
            "Meta did not confirm the ad creative it returned is classified POLITICAL, so Loop did not create the ad.",
          key: "ad-creative:1",
          status: "manual-review",
        },
        { status: "pending" },
        { status: "pending" },
        { status: "pending" },
        { status: "pending" },
      ],
    });
  });
});

function createClient(): MetaAdsClient {
  return {
    createAd: vi.fn().mockResolvedValue({ id: "ad-1" }),
    createAdCreative: vi.fn().mockResolvedValue({ id: "creative-1" }),
    createAdSet: vi.fn().mockResolvedValue({ id: "adset-1" }),
    createCampaign: vi.fn().mockResolvedValue({ id: "campaign-1" }),
    findAdByName: vi.fn().mockResolvedValue(undefined),
    findAdCreativeByName: vi.fn().mockResolvedValue(undefined),
    findAdSetByName: vi.fn().mockResolvedValue(undefined),
    findCampaignByName: vi.fn().mockResolvedValue(undefined),
    getAdCreative: vi.fn().mockResolvedValue({
      account_id: "123",
      id: "creative-1",
      object_story_id: "page-1_post-1",
    }),
  } as unknown as MetaAdsClient;
}

function totalCreateCalls(client: MetaAdsClient): number {
  const methods = [
    client.createCampaign,
    client.createAdSet,
    client.createAdCreative,
    client.createAd,
  ];
  return methods.reduce(
    (total, method) => total + vi.mocked(method).mock.calls.length,
    0
  );
}

describe(prepareMetaPostCampaignDeployment, () => {
  it("deploys exactly as an unprepared deployment does", async () => {
    const prepared = await prepareMetaPostCampaignDeployment(plan, "boost-1");
    const deployed = await deployMetaPostCampaignPlan(createClient(), plan, {
      operationId: "boost-1",
    });
    const preparedRun = await deployMetaPostCampaignPlan(createClient(), plan, {
      operationId: "boost-1",
      prepared,
    });

    expect(Object.isFrozen(prepared)).toBeTruthy();
    expect(deployed.receipt.planFingerprint).toBe(prepared.planFingerprint);
    expect(preparedRun.receipt).toStrictEqual(deployed.receipt);
  });

  it("refuses a stale preparation for a rebuilt plan with a different budget and the same names", async () => {
    const client = createClient();
    const completed = await deployMetaPostCampaignPlan(client, plan, {
      operationId: "boost-1",
    });
    const stale = await prepareMetaPostCampaignDeployment(plan, "boost-1");
    const rebuilt = buildMetaPostCampaignPlan({
      endTime: END_TIME,
      lifetimeBudget: 999,
      name: "Spring",
      pageId: "page-1",
      posts: [{ postId: "page-1_post-1" }],
    });
    const callsBefore = totalCreateCalls(client);

    await expect(
      deployMetaPostCampaignPlan(client, rebuilt, {
        operationId: "boost-1",
        prepared: stale,
        resumeReceipt: completed.receipt,
      })
    ).rejects.toBeInstanceOf(MetaPostCampaignPreparationError);
    expect(totalCreateCalls(client)).toBe(callsBefore);
  });

  it.each([
    ["another operation", "boost-2"],
    ["a look-alike object", "boost-1"],
    ["a bare fingerprint string", "boost-1"],
  ])("refuses a preparation from %s", async (label, operationId) => {
    const prepared = await prepareMetaPostCampaignDeployment(plan, "boost-1");
    let offered: unknown = prepared;
    if (label === "a look-alike object") {
      offered = { ...prepared };
    } else if (label === "a bare fingerprint string") {
      offered = prepared.planFingerprint;
    }
    const client = createClient();

    await expect(
      deployMetaPostCampaignPlan(client, plan, {
        operationId,
        prepared: offered as PreparedMetaPostCampaignDeployment,
      })
    ).rejects.toBeInstanceOf(MetaPostCampaignPreparationError);
    expect(totalCreateCalls(client)).toBe(0);
  });
});
