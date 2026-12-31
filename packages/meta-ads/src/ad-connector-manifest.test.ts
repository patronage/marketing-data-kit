import { readFileSync } from "node:fs";
import path from "node:path";

import type {
  AdActionReceipt,
  AddAdsInput,
  Budget,
} from "@patronage/ad-connector-contract";
import {
  assertAdConnectorConformance,
  exampleSpec,
} from "@patronage/ad-connector-contract/conformance";
import type { DraftInspection } from "@patronage/ad-connector-contract/conformance";
import { moneyFromMajor } from "@patronage/ad-connector-contract/money";
import { describe, expect, it, vi } from "vitest";

import {
  createMetaAdsClient,
  MetaAdsAmbiguousWriteError,
  MetaAdsApiError,
  MetaAdsRateLimitError,
} from "./index.js";
import type { MetaAdsClient } from "./index.js";
import { metaAdsManifest } from "./manifest.js";
import type { MetaAdConnectorClient } from "./manifest.js";

interface Fixture {
  account: { currency: string };
  campaigns: Record<
    string,
    {
      adSets: {
        ads: { id: string; status: string }[];
        id: string;
        name: string;
        status: string;
      }[];
      campaign: { id: string; name: string; status: string };
    }
  >;
}

const fixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "fixtures/ad-connector/account.json"),
    "utf-8"
  )
) as Fixture;

function fakeClient(
  writes: string[] = [],
  readAsset?: MetaAdConnectorClient["readAsset"]
): MetaAdConnectorClient {
  const state = structuredClone(fixture);
  const findAdSet = (id: string) => {
    for (const [campaignId, entry] of Object.entries(state.campaigns)) {
      const adSet = entry.adSets.find((candidate) => candidate.id === id);
      if (adSet) {
        return { adSet, campaignId };
      }
    }
    throw new MetaAdsApiError({ code: 100, message: `Unknown ad set ${id}` });
  };
  const findAd = (id: string) => {
    for (const [campaignId, entry] of Object.entries(state.campaigns)) {
      for (const adSet of entry.adSets) {
        const ad = adSet.ads.find((candidate) => candidate.id === id);
        if (ad) {
          return { ad, adSetId: adSet.id, campaignId };
        }
      }
    }
    throw new MetaAdsApiError({ code: 100, message: `Unknown ad ${id}` });
  };
  const api = {
    createAd: async ({ name }: { name: string }) => {
      writes.push(`createAd:${name}`);
      return { id: "4000000099" };
    },
    createAdCreative: async ({ name }: { name: string }) => {
      writes.push(`createAdCreative:${name}`);
      return { id: "5000000099" };
    },
    getAd: async ({ adId }: { adId: string }) => {
      const found = findAd(adId);
      return {
        adset_id: found.adSetId,
        campaign_id: found.campaignId,
        id: adId,
        name: `Ad ${adId}`,
        status: found.ad.status,
      };
    },
    getAdAccount: async () => state.account,
    getAdSet: async ({ adSetId }: { adSetId: string }) => {
      const found = findAdSet(adSetId);
      return {
        campaign_id: found.campaignId,
        id: adSetId,
        name: found.adSet.name,
        status: found.adSet.status,
      };
    },
    getCampaign: async ({ campaignId }: { campaignId: string }) => {
      const entry = state.campaigns[campaignId];
      if (!entry) {
        throw new MetaAdsApiError({
          code: 100,
          message: `Unknown campaign ${campaignId}`,
        });
      }
      return { account_id: "1000000001", ...entry.campaign };
    },
    getCampaignBudgetState: async ({ campaignId }: { campaignId: string }) =>
      structuredClone(state.campaigns[campaignId]),
    updateAd: async ({ adId, status }: { adId: string; status?: string }) => {
      writes.push(`ad:${adId}:${status}`);
      if (status) {
        findAd(adId).ad.status = status;
      }
      return { success: true };
    },
    updateAdSet: async ({
      adSetId,
      status,
    }: {
      adSetId: string;
      status?: string;
    }) => {
      writes.push(`adSet:${adSetId}:${status}`);
      if (status) {
        findAdSet(adSetId).adSet.status = status;
      }
      return { success: true };
    },
    updateCampaign: async ({
      campaignId,
      status,
    }: {
      campaignId: string;
      status?: string;
    }) => {
      writes.push(`campaign:${campaignId}:${status}`);
      const entry = state.campaigns[campaignId];
      if (entry && status) {
        entry.campaign.status = status;
      }
      return { success: true };
    },
  };
  const withUpload = {
    ...api,
    uploadAdImage: async ({ filename }: { filename?: string }) => {
      writes.push(`uploadAdImage:${filename}`);
      return { images: { [filename ?? "image"]: { hash: "abc123" } } };
    },
  };
  return {
    api: withUpload as unknown as MetaAdsClient,
    ...(readAsset ? { readAsset } : {}),
  };
}

function bufferOf(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

async function hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function addAdsInput(): Promise<AddAdsInput> {
  const [ad] = exampleSpec.groups[0]?.ads ?? [];
  if (ad?.creative.kind !== "image") {
    throw new Error("The shared example has no image ad.");
  }
  return {
    ads: [
      {
        ...ad,
        creative: {
          kind: "image",
          ref: ad.creative.ref,
          sha256: await hex(bufferOf("approved image bytes")),
        },
        extensions: {
          meta_ads: { pageId: "1000000000000001" },
        },
      },
    ],
    campaignName: "Spring site migration",
    group: { id: "3000000001", level: "group" },
  };
}

interface DraftNative {
  currency: string;
  deployment: {
    adSets: { dailyBudget?: number; lifetimeBudget?: number; status: string }[];
    ads: { creative: { linkUrl: string; urlTags?: string }; status: string }[];
    campaign: { dailyBudget?: number; lifetimeBudget?: number; status: string };
  };
}

function inspectDraft(native: unknown): DraftInspection {
  const { currency, deployment } = native as DraftNative;
  const budgets: Budget[] = [deployment.campaign, ...deployment.adSets].flatMap(
    (entry) => [
      ...(entry.dailyBudget === undefined
        ? []
        : [
            {
              amount: moneyFromMajor(entry.dailyBudget, currency),
              period: "daily" as const,
            },
          ]),
      ...(entry.lifetimeBudget === undefined
        ? []
        : [
            {
              amount: moneyFromMajor(entry.lifetimeBudget, currency),
              period: "total" as const,
            },
          ]),
    ]
  );
  return {
    budgets,
    links: deployment.ads.map(({ creative }) =>
      creative.urlTags
        ? `${creative.linkUrl}${creative.linkUrl.includes("?") ? "&" : "?"}${creative.urlTags}`
        : creative.linkUrl
    ),
    states: [
      deployment.campaign.status,
      ...deployment.adSets.map(({ status }) => status),
      ...deployment.ads.map(({ status }) => status),
    ],
  };
}

const ambiguousReceipt: AdActionReceipt = {
  operationId: "op-ambiguous",
  operationKind: "pause",
  planFingerprint: "sha256:0",
  provider: "meta_ads",
  status: "ambiguous",
  steps: [
    { attempted: true, key: "update:campaign:2000000001", status: "ambiguous" },
  ],
};

describe("Meta update result", () => {
  const account = "act_1000000001";
  const { actions } = metaAdsManifest;

  describe.each([
    {
      action: "pause",
      method: "updateAdSet",
      target: { id: "3000000001", level: "group" },
    },
    {
      action: "remove",
      method: "updateCampaign",
      target: { id: "2000000001", level: "campaign" },
    },
    {
      action: "edit",
      method: "updateAd",
      target: { id: "4000000001", level: "ad" },
    },
  ] as const)("$action via $method", ({ action, method, target }) => {
    it.each([false, true])("records success=%s", async (success) => {
      const client = fakeClient();
      const context = { account, client };
      const plan =
        action === "edit"
          ? await actions.edit.plan(
              { patch: { name: "New ad" }, target },
              context
            )
          : await actions[action].plan({ target }, context);
      if (!("effect" in plan)) {
        throw new Error("refused");
      }
      const update = vi.fn(async () => ({
        providerRequestId: "trace",
        success,
      }));
      client.api[method] = update;
      const receipt = await actions[action].execute(plan, {
        client,
        operationId: "op-update",
      });
      const status = success ? "succeeded" : "failed";
      expect(update).toHaveBeenCalledOnce();
      expect(receipt).toMatchObject({
        status,
        steps: [{ attempted: true, providerRequestId: "trace", status }],
      });
      if (success) {
        expect(receipt.steps[0]?.providerResourceId).toBe(target.id);
      } else {
        expect(receipt.steps[0]?.providerResourceId).toBeUndefined();
        expect(receipt.steps[0]?.failureDetail).toBe(
          "Meta update did not report success."
        );
      }
    });
  });

  it("stops a tree at a rejected ad set and resumes from that update", async () => {
    const writes: string[] = [];
    const client = fakeClient(writes);
    const plan = await actions.turnOn.plan(
      { scope: "tree", target: { id: "2000000002", level: "campaign" } },
      { account, client }
    );
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    vi.spyOn(client.api, "updateAdSet").mockImplementationOnce(
      async ({ adSetId, status }) => {
        writes.push(`adSet:${adSetId}:${status}`);
        return { success: false };
      }
    );
    const input = { client, operationId: "op-turn-on" };
    const first = await actions.turnOn.execute(plan, input);
    expect(first).toMatchObject({
      status: "failed",
      steps: [
        { providerResourceId: "2000000002", status: "succeeded" },
        { attempted: true, status: "failed" },
        { attempted: false, status: "pending" },
      ],
    });
    expect(writes).toStrictEqual([
      "campaign:2000000002:ACTIVE",
      "adSet:3000000002:ACTIVE",
    ]);

    const second = await actions.turnOn.execute(plan, {
      ...input,
      resumeReceipt: first,
    });
    expect(second.status).toBe("succeeded");
    expect(second.steps[0]).toStrictEqual(first.steps[0]);
    expect(writes).toStrictEqual([
      "campaign:2000000002:ACTIVE",
      "adSet:3000000002:ACTIVE",
      "adSet:3000000002:ACTIVE",
      "ad:4000000002:ACTIVE",
    ]);
  });

  const group = { id: "3000000001", level: "group" } as const;

  it.each([
    { body: { success: false }, status: "failed" },
    { body: {}, status: "ambiguous" },
  ])("records HTTP 200 with $body as $status", async ({ body, status }) => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json(body, { headers: { "x-fb-trace-id": "http-trace" } })
    );
    const api = createMetaAdsClient({
      accessToken: "token",
      adAccountId: account,
      fetch: fetchMock,
    });
    const client = fakeClient();
    client.api.updateAdSet = api.updateAdSet.bind(api);
    const plan = await actions.pause.plan({ target: group }, { account, client });
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    const input = { client, operationId: "op-http" };
    const receipt = await actions.pause.execute(plan, input);
    expect(receipt).toMatchObject({
      status,
      steps: [{ attempted: true, status }],
    });
    if (status === "ambiguous") {
      const resumed = await actions.pause.execute(plan, {
        ...input,
        resumeReceipt: receipt,
      });
      expect(resumed).toStrictEqual(receipt);
    } else {
      expect(receipt.steps[0]?.providerRequestId).toBe("http-trace");
    }
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("treats a malformed result from an injected client as ambiguous", async () => {
    const client = fakeClient();
    // @ts-expect-error Simulate an untyped client returning a nonboolean.
    client.api.updateAdSet = async () => ({ success: "false" });
    const plan = await actions.pause.plan({ target: group }, { account, client });
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    const receipt = await actions.pause.execute(plan, {
      client,
      operationId: "op-malformed",
    });
    expect(receipt.status).toBe("ambiguous");
    expect(receipt.steps[0]?.providerResourceId).toBeUndefined();
  });
});

describe("Meta Ads ad connector manifest", () => {
  it("passes the ad connector conformance suite", async () => {
    await expect(
      assertAdConnectorConformance({
        account: "act_1000000001",
        ambiguous: { client: () => fakeClient(), receipt: ambiguousReceipt },
        client: () => fakeClient(),
        currency: "USD",
        errors: [
          new MetaAdsApiError({
            code: 190,
            message: "Invalid OAuth access token.",
            type: "OAuthException",
          }),
          new MetaAdsApiError({ code: 100, message: "Invalid parameter" }),
          new MetaAdsRateLimitError(
            { code: 17, message: "User request limit reached" },
            { attempts: 3, retryAfterMs: undefined }
          ),
          new MetaAdsAmbiguousWriteError({
            method: "POST",
            path: "/act_1000000001/campaigns",
          }),
        ],
        inspectDraft,
        manifest: metaAdsManifest,
        moneyEdit: {
          patch: {
            budget: {
              amount: { amount: "30.00", currency: "USD" },
              period: "daily",
            },
          },
          target: { id: "3000000001", level: "group" },
        },
        pauseTarget: { id: "2000000001", level: "campaign" },
        turnOn: {
          target: { id: "2000000002", level: "campaign" },
          turnsOn: [
            { id: "2000000002", level: "campaign" },
            { id: "3000000002", level: "group" },
            { id: "4000000002", level: "ad" },
          ],
        },
      })
    ).resolves.toBeUndefined();
  });

  it("drafts the shared example with the budget on its one ad set and a bid cap", async () => {
    const plan = await metaAdsManifest.actions.draft.plan(exampleSpec, {
      account: "act_1000000001",
      client: fakeClient(),
    });
    expect(plan).toMatchObject({
      authorization: "connection",
      native: {
        deployment: {
          adSets: [
            {
              bidAmount: 4,
              bidStrategy: "LOWEST_COST_WITH_BID_CAP",
              dailyBudget: 20,
              status: "PAUSED",
            },
          ],
          campaign: { objective: "OUTCOME_TRAFFIC", status: "PAUSED" },
        },
      },
      review: {
        links: [
          {
            ad: "faster-pages-1",
            url: "https://example.org/migrate?v=faster&utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring%20site%20migration&utm_content=Faster%20pages%201",
          },
        ],
      },
    });
  });

  it("turns on a paused campaign tree and states the spend it starts", async () => {
    const writes: string[] = [];
    const client = fakeClient(writes);
    const plan = await metaAdsManifest.actions.turnOn.plan(
      { scope: "tree", target: { id: "2000000002", level: "campaign" } },
      { account: "act_1000000001", client }
    );
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    expect(plan.effect).toMatchObject({
      after: {
        bid: { kind: "automatic" },
        budget: {
          daily: { amount: "50.00", currency: "USD" },
          uncappedTotal: true,
        },
      },
      before: { bid: { kind: "none" }, budget: null },
      status: "computed",
    });
    const receipt = await metaAdsManifest.actions.turnOn.execute(plan, {
      client,
      operationId: "op-turn-on",
    });
    expect(receipt.status).toBe("succeeded");
    expect(writes).toStrictEqual([
      "campaign:2000000002:ACTIVE",
      "adSet:3000000002:ACTIVE",
      "ad:4000000002:ACTIVE",
    ]);
  });

  it("writes nothing when the tree changed after the turn-on plan", async () => {
    const writes: string[] = [];
    const planned = await metaAdsManifest.actions.turnOn.plan(
      { scope: "tree", target: { id: "2000000002", level: "campaign" } },
      { account: "act_1000000001", client: fakeClient() }
    );
    if (!("effect" in planned)) {
      throw new Error("refused");
    }
    const moved = fakeClient(writes);
    await moved.api.updateAd({ adId: "4000000002", status: "ACTIVE" });
    writes.length = 0;
    const receipt = await metaAdsManifest.actions.turnOn.execute(planned, {
      client: moved,
      operationId: "op-stale",
    });
    expect(receipt.status).toBe("failed");
    expect(writes).toStrictEqual([]);
  });

  it("refuses to add ads without a reader for the pinned image bytes", async () => {
    const plan = await metaAdsManifest.actions.addAds.plan(
      await addAdsInput(),
      { account: "act_1000000001", client: fakeClient() }
    );
    expect(plan).toMatchObject({ connector: "meta_ads" });
    expect("problems" in plan).toBeTruthy();
  });

  it("uploads only image bytes that match the approved sha256", async () => {
    const input = await addAdsInput();
    const planned = await metaAdsManifest.actions.addAds.plan(input, {
      account: "act_1000000001",
      client: fakeClient([], () =>
        Promise.resolve(bufferOf("approved image bytes"))
      ),
    });
    if (!("effect" in planned)) {
      throw new Error("refused");
    }
    const swapped: string[] = [];
    const refused = await metaAdsManifest.actions.addAds.execute(planned, {
      client: fakeClient(swapped, () =>
        Promise.resolve(bufferOf("other bytes"))
      ),
      operationId: "op-add-swapped",
    });
    expect(refused.status).toBe("failed");
    expect(swapped).toStrictEqual([]);

    const writes: string[] = [];
    const receipt = await metaAdsManifest.actions.addAds.execute(planned, {
      client: fakeClient(writes, () =>
        Promise.resolve(bufferOf("approved image bytes"))
      ),
      operationId: "op-add",
    });
    expect(receipt.status).toBe("succeeded");
    expect(writes).toHaveLength(3);
  });

  it("sends an ambiguous ad create to a person instead of retrying it", async () => {
    const settled = await metaAdsManifest.reconcile(fakeClient(), {
      operationId: "op-add-ambiguous",
      operationKind: "addAds",
      planFingerprint: "sha256:0",
      provider: "meta_ads",
      status: "ambiguous",
      steps: [
        { attempted: true, key: "image:1", status: "succeeded" },
        { attempted: true, key: "creative:1", status: "ambiguous" },
      ],
    });
    expect(settled.status).toBe("manual-review");
  });

  it("retries an ambiguous image upload, which Meta stores by content hash", async () => {
    const settled = await metaAdsManifest.reconcile(fakeClient(), {
      operationId: "op-add-image-ambiguous",
      operationKind: "addAds",
      planFingerprint: "sha256:0",
      provider: "meta_ads",
      status: "ambiguous",
      steps: [{ attempted: true, key: "image:1", status: "ambiguous" }],
    });
    expect(settled.status).toBe("pending");
    expect(settled.steps).toStrictEqual([
      expect.objectContaining({ key: "image:1", status: "pending" }),
    ]);
  });
});
