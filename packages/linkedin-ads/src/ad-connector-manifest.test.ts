import { readFileSync } from "node:fs";
import path from "node:path";

import type { AdActionReceipt } from "@patronage/ad-connector-contract";
import {
  assertAdConnectorConformance,
  exampleSpec,
} from "@patronage/ad-connector-contract/conformance";
import type { DraftInspection } from "@patronage/ad-connector-contract/conformance";
import { moneyFromNative } from "@patronage/ad-connector-contract/money";
import { describe, expect, it } from "vitest";

import { LinkedInAdsApiError } from "./index.js";
import type { LinkedInAdsClient } from "./index.js";
import { linkedInAdsManifest } from "./manifest.js";
import type { LinkedInAdConnectorClient } from "./manifest.js";

interface Fixture {
  campaignGroups: Record<string, { id: string; name: string; status: string }>;
  campaigns: Record<
    string,
    { campaignGroup: string; id: string; name: string; status: string }
  >;
  creatives: Record<
    string,
    { campaign: string; id: string; intendedStatus: string }[]
  >;
}

const fixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "fixtures/ad-connector/account.json"),
    "utf-8"
  )
) as Fixture;

const bare = (id: string): string => id.replace(/^urn:li:[A-Za-z]+:/u, "");

function fakeClient(writes: string[] = []): LinkedInAdConnectorClient {
  const state = structuredClone(fixture);
  const campaign = (id: string) => {
    const found = state.campaigns[bare(id)];
    if (!found) {
      throw new LinkedInAdsApiError(404, { message: `No campaign ${id}` });
    }
    return found;
  };
  const api = {
    getAdAccount: async () => ({ currency: "USD", id: 500_000_001 }),
    getCampaign: async (id: string) => structuredClone(campaign(id)),
    getCampaignGroup: async (id: string) => {
      const found =
        state.campaignGroups[id] ??
        state.campaignGroups[`urn:li:sponsoredCampaignGroup:${bare(id)}`];
      if (!found) {
        throw new LinkedInAdsApiError(404, { message: `No group ${id}` });
      }
      return structuredClone(found);
    },
    getCreative: async (id: string) => {
      const found = Object.values(state.creatives)
        .flat()
        .find((creative) => creative.id === id);
      if (!found) {
        throw new LinkedInAdsApiError(404, { message: `No creative ${id}` });
      }
      return structuredClone(found);
    },
    listCreatives: async ({ campaignId }: { campaignId: string }) => ({
      creatives: structuredClone(state.creatives[bare(campaignId)] ?? []),
      total: state.creatives[bare(campaignId)]?.length ?? 0,
    }),
    updateCampaign: async (id: string, set: { status?: string }) => {
      writes.push(`campaign:${id}:${JSON.stringify(set)}`);
      if (set.status) {
        campaign(id).status = set.status;
      }
    },
    updateCampaignGroup: async (id: string, set: { status?: string }) => {
      writes.push(`group:${id}:${JSON.stringify(set)}`);
      const group = state.campaignGroups[id];
      if (group && set.status) {
        group.status = set.status;
      }
    },
    updateCreative: async (id: string, set: unknown) => {
      writes.push(`creative:${id}:${JSON.stringify(set)}`);
    },
  };
  return {
    api: api as unknown as LinkedInAdsClient,
    resolveImage: async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: "image/png",
    }),
  };
}

interface DraftNative {
  plan: {
    ads: { landingPageUrl: string }[];
    campaign: {
      dailyBudget: { amount: string; currencyCode: string };
      status: string;
    };
    campaignGroup: { status: string };
  };
}

function inspectDraft(native: unknown): DraftInspection {
  const { plan } = native as DraftNative;
  return {
    budgets: [
      {
        amount: moneyFromNative(
          plan.campaign.dailyBudget.amount,
          "decimal_string",
          plan.campaign.dailyBudget.currencyCode
        ),
        period: "daily",
      },
    ],
    links: plan.ads.map(({ landingPageUrl }) => landingPageUrl),
    states: [plan.campaignGroup.status, plan.campaign.status],
  };
}

const ambiguousReceipt: AdActionReceipt = {
  operationId: "op-ambiguous",
  operationKind: "pause",
  planFingerprint: "sha256:0",
  provider: "linkedin_ads",
  status: "ambiguous",
  steps: [
    { attempted: true, key: "update:campaign:700000001", status: "ambiguous" },
  ],
};

describe("LinkedIn Ads ad connector manifest", () => {
  it("passes the ad connector conformance suite", async () => {
    await expect(
      assertAdConnectorConformance({
        account: "500000001",
        ambiguous: { client: () => fakeClient(), receipt: ambiguousReceipt },
        client: () => fakeClient(),
        currency: "USD",
        errors: [
          new LinkedInAdsApiError(401, { message: "Invalid access token" }),
          new LinkedInAdsApiError(422, { message: "Field value is invalid" }),
          new LinkedInAdsApiError(429, { message: "Too many requests" }),
          new Error("fetch failed: socket hang up"),
        ],
        inspectDraft,
        manifest: linkedInAdsManifest,
        moneyEdit: {
          patch: {
            budget: {
              amount: { amount: "25.00", currency: "USD" },
              period: "daily",
            },
          },
          target: { id: "700000001", level: "group" },
        },
        pauseTarget: { id: "700000001", level: "group" },
        turnOn: {
          target: { id: "700000002", level: "group" },
          turnsOn: [
            {
              id: "urn:li:sponsoredCampaignGroup:600000002",
              level: "campaign",
            },
            { id: "700000002", level: "group" },
            { id: "urn:li:sponsoredCreative:800000002", level: "ad" },
          ],
        },
      })
    ).resolves.toBeUndefined();
  });

  it("drafts the shared example with its daily budget on the one campaign and the cap as the bid", async () => {
    const plan = await linkedInAdsManifest.actions.draft.plan(exampleSpec, {
      account: "500000001",
      client: fakeClient(),
    });
    expect(plan).toMatchObject({
      native: {
        plan: {
          ads: [
            {
              headline: "Move off WordPress",
              introText: "Keep your content and drop the plugin updates.",
            },
          ],
          campaign: {
            costType: "CPC",
            dailyBudget: { amount: "20", currencyCode: "USD" },
            objectiveType: "WEBSITE_VISIT",
            status: "DRAFT",
            unitCost: { amount: "4", currencyCode: "USD" },
          },
          campaignGroup: { name: "Spring site migration", status: "DRAFT" },
        },
      },
      review: {
        links: [
          {
            ad: "faster-pages-1",
            url: "https://example.org/migrate?v=faster&utm_source=linkedin&utm_medium=paid_social&utm_campaign=Spring%20site%20migration&utm_content=Faster%20pages%201",
          },
        ],
        omittedText: [
          {
            ad: "faster-pages-1",
            field: "headlines",
            text: "Faster pages, less upkeep",
          },
          {
            ad: "faster-pages-1",
            field: "headlines",
            text: "Plan your site migration",
          },
          {
            ad: "faster-pages-1",
            field: "bodies",
            text: "Get a migration plan for your site in a week.",
          },
        ],
      },
    });
  });

  it("refuses a spec whose currency is not the account's", async () => {
    const spec = {
      ...exampleSpec,
      bid: {
        kind: "capped" as const,
        max: { amount: "5.00", currency: "CAD" },
        per: "click" as const,
      },
      budget: {
        amount: { amount: "30.00", currency: "CAD" },
        period: "daily" as const,
      },
      currency: "CAD",
    };
    await expect(
      linkedInAdsManifest.actions.draft.plan(spec, {
        account: "500000001",
        client: fakeClient(),
      })
    ).resolves.toMatchObject({
      problems: expect.arrayContaining([
        {
          message: "The ad account bills in USD, not CAD.",
          path: ["currency"],
        },
      ]),
      status: "refused",
    });
  });

  it("refuses the example with two groups and a campaign budget, naming LinkedIn's campaign", async () => {
    const [group] = exampleSpec.groups;
    if (!group) {
      throw new Error("fixture changed");
    }
    const spec = {
      ...exampleSpec,
      groups: [
        group,
        {
          ...group,
          ads: group.ads.map((ad) => ({ ...ad, id: `${ad.id}-b` })),
          id: "second",
        },
      ],
    };
    await expect(
      linkedInAdsManifest.actions.draft.plan(spec, {
        account: "500000001",
        client: fakeClient(),
      })
    ).resolves.toMatchObject({
      problems: [
        {
          message: "LinkedIn Ads holds a daily budget only on its campaign.",
          path: ["budget"],
        },
      ],
      status: "refused",
    });
  });

  it("pauses a live campaign with one write and states that it stops spending", async () => {
    const writes: string[] = [];
    const client = fakeClient(writes);
    const plan = await linkedInAdsManifest.actions.pause.plan(
      { target: { id: "700000001", level: "group" } },
      { account: "500000001", client }
    );
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    expect(plan.effect).toMatchObject({
      after: { budget: null },
      before: { budget: { daily: { amount: "20.00", currency: "USD" } } },
    });
    await expect(
      linkedInAdsManifest.actions.pause.execute(plan, {
        client,
        operationId: "op-pause",
      })
    ).resolves.toMatchObject({ status: "succeeded" });
    expect(writes).toStrictEqual(['campaign:700000001:{"status":"PAUSED"}']);
  });

  it("refuses a draft when LinkedIn returns no account currency", async () => {
    const client = fakeClient();
    const noCurrency: LinkedInAdConnectorClient = {
      ...client,
      api: {
        ...client.api,
        getAdAccount: () => Promise.resolve({ id: 500_000_001 }),
      },
    };
    await expect(
      linkedInAdsManifest.actions.draft.plan(exampleSpec, {
        account: "500000001",
        client: noCurrency,
      })
    ).resolves.toMatchObject({
      problems: [
        {
          message: "LinkedIn did not return the account currency.",
          path: ["currency"],
        },
      ],
      status: "refused",
    });
  });
});
