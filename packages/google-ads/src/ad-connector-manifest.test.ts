import { readFileSync } from "node:fs";
import path from "node:path";

import type { AdActionReceipt } from "@patronage/ad-connector-contract";
import {
  assertAdConnectorConformance,
  exampleSpec,
} from "@patronage/ad-connector-contract/conformance";
import type { DraftInspection } from "@patronage/ad-connector-contract/conformance";
import { moneyFromMicros } from "@patronage/ad-connector-contract/money";
import { appendQueryString } from "@patronage/connector-lifecycle";
import { describe, expect, it } from "vitest";

import { googleAdsManifest } from "./manifest.js";
import type { GoogleAdConnectorClient } from "./manifest.js";
import { GoogleAdsRequestError } from "./rest/index.js";
import type { GoogleAdsClient } from "./rest/index.js";

interface FixtureGroup {
  ads: { id: string; status: string }[];
  cpcBidMicros?: string;
  id: string;
  name: string;
  status: string;
}

interface Fixture {
  campaigns: Record<
    string,
    {
      adGroups: FixtureGroup[];
      campaign: Record<string, unknown> & { name: string; status: string };
      campaignBudget: Record<string, unknown>;
    }
  >;
  currencyCode: string;
}

const fixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "fixtures/ad-connector/account.json"),
    "utf-8"
  )
) as Fixture;

const CAMPAIGN_ID = /campaign\.id = (?<id>\d+)/u;
const AD_GROUP_ID = /ad_group\.id = (?<id>\d+)/u;

const searchResult = (rows: unknown[]) => ({
  requestId: "req-search",
  rows: rows as never[],
});

function fakeClient(mutations: unknown[][] = []): GoogleAdConnectorClient {
  const state = structuredClone(fixture);
  const api: GoogleAdsClient = {
    mutate: async ({ operations, validateOnly }) => {
      if (validateOnly) {
        return { mutateOperationResponses: [], requestId: "req-validate" };
      }
      mutations.push(operations);
      return {
        mutateOperationResponses: (operations as Operation[]).map(
          (operation, index) => {
            const [key = "operation"] = Object.keys(operation);
            return {
              [key.replace(/Operation$/u, "Result")]: {
                resourceName: `customers/1234567890/${key.replace(/Operation$/u, "")}s/${index + 1}`,
              },
            };
          }
        ),
        requestId: "req-mutate",
      };
    },
    search: async ({ query }) => {
      if (query.includes("FROM customer")) {
        return searchResult([
          { customer: { currencyCode: state.currencyCode } },
        ]);
      }
      const groupId = AD_GROUP_ID.exec(query)?.groups?.id;
      if (groupId && query.includes("FROM ad_group ")) {
        const entry = Object.values(state.campaigns).find((candidate) =>
          candidate.adGroups.some((group) => group.id === groupId)
        );
        const group = entry?.adGroups.find(
          (candidate) => candidate.id === groupId
        );
        return searchResult(
          entry && group
            ? [
                {
                  adGroup: { name: group.name },
                  campaign: {
                    id: entry.campaign.id,
                    name: entry.campaign.name,
                  },
                },
              ]
            : []
        );
      }
      const entry = state.campaigns[CAMPAIGN_ID.exec(query)?.groups?.id ?? ""];
      if (!entry) {
        return searchResult([]);
      }
      if (query.includes("FROM campaign ")) {
        return searchResult([
          { campaign: entry.campaign, campaignBudget: entry.campaignBudget },
        ]);
      }
      if (query.includes("FROM ad_group_ad")) {
        return searchResult(
          entry.adGroups.flatMap((group) =>
            group.ads.map((ad) => ({
              adGroup: { id: group.id },
              adGroupAd: { ad: { id: ad.id }, status: ad.status },
            }))
          )
        );
      }
      return searchResult(
        entry.adGroups.map(({ ads: _ads, ...group }) => ({ adGroup: group }))
      );
    },
    searchStream: async () => ({ requestId: null, rows: [] }),
  };
  return { api };
}

type Operation = Record<string, { create?: Record<string, unknown> }>;

function inspectDraft(native: unknown): DraftInspection {
  const operations = (
    native as {
      input: {
        brief: unknown;
        customerId: string;
        status: string;
        adGroupStatus: string;
      };
    }
  ).input;
  // The plan holds the brief; the deploy builds its operations at execute time.
  const brief = operations.brief as {
    ad_groups: { ads: { final_url: string; final_url_suffix?: string }[] }[];
    frontmatter: { budget_daily: number };
  };
  return {
    budgets: [
      {
        amount: moneyFromMicros(
          Math.round(brief.frontmatter.budget_daily * 1_000_000),
          "USD"
        ),
        period: "daily",
      },
    ],
    links: brief.ad_groups.flatMap((group) =>
      group.ads.map((ad) =>
        appendQueryString(ad.final_url, ad.final_url_suffix ?? "")
      )
    ),
    states: [operations.status, operations.adGroupStatus],
  };
}

const ambiguousReceipt: AdActionReceipt = {
  operationId: "op-ambiguous",
  operationKind: "pause",
  planFingerprint: "sha256:0",
  provider: "google_ads",
  status: "ambiguous",
  steps: [{ attempted: true, key: "mutate:pause", status: "ambiguous" }],
};

describe("Google Ads ad connector manifest", () => {
  it("passes the ad connector conformance suite", async () => {
    await expect(
      assertAdConnectorConformance({
        account: "1234567890",
        ambiguous: { client: () => fakeClient(), receipt: ambiguousReceipt },
        client: () => fakeClient(),
        currency: "USD",
        errors: [
          new GoogleAdsRequestError({
            message: "Request had invalid authentication credentials.",
            requestId: "r1",
            status: 401,
          }),
          new GoogleAdsRequestError({
            message: "The caller does not have permission",
            requestId: "r2",
            status: 403,
          }),
          new GoogleAdsRequestError({
            message: "Resource has been exhausted",
            requestId: "r3",
            status: 429,
          }),
          new GoogleAdsRequestError({
            message: "Request contains an invalid argument.",
            requestId: "r4",
            status: 400,
          }),
        ],
        inspectDraft,
        manifest: googleAdsManifest,
        moneyEdit: {
          patch: {
            budget: {
              amount: { amount: "30.00", currency: "USD" },
              period: "daily",
            },
          },
          target: { id: "9000000001", level: "campaign" },
        },
        pauseTarget: { id: "9000000001", level: "campaign" },
        turnOn: {
          target: { id: "9000000002", level: "campaign" },
          turnsOn: [
            { id: "9000000002", level: "campaign" },
            { id: "9200000002", level: "group" },
            { id: "9200000002~9300000002", level: "ad" },
          ],
        },
      })
    ).resolves.toBeUndefined();
  });

  it("drafts the shared example as a paused Search campaign with Maximize Clicks under a 4.00 ceiling", async () => {
    const plan = await googleAdsManifest.actions.draft.plan(exampleSpec, {
      account: "1234567890",
      client: fakeClient(),
    });
    expect(plan).toMatchObject({
      native: {
        input: {
          adGroupStatus: "PAUSED",
          brief: {
            ad_groups: [
              {
                ads: [
                  {
                    final_url_suffix:
                      "utm_source=google&utm_medium=cpc&utm_campaign=Spring%20site%20migration&utm_content=Faster%20pages%201",
                  },
                ],
                keywords: [
                  { match_type: "PHRASE", text: "wordpress migration" },
                  { match_type: "EXACT", text: "move off wordpress" },
                ],
              },
            ],
            frontmatter: {
              bidding: "maximize-clicks",
              budget_daily: 20,
              geographic_targets: ["2840"],
              language: "en",
              max_cpc: 4,
            },
          },
          status: "PAUSED",
        },
      },
      review: {
        notes: [
          "Search ads are text only; Google does not use the images.",
          "Maximize Clicks with a 4 USD cost-per-click ceiling.",
        ],
      },
    });
  });

  it("validates and executes the example draft through the deploy lifecycle, paused", async () => {
    const mutations: unknown[][] = [];
    const client = fakeClient(mutations);
    const plan = await googleAdsManifest.actions.draft.plan(exampleSpec, {
      account: "1234567890",
      client,
    });
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    await expect(
      googleAdsManifest.actions.draft.validate(plan, client)
    ).resolves.toMatchObject({ status: "valid" });
    const receipt = await googleAdsManifest.actions.draft.execute(plan, {
      client,
      now: new Date("2027-01-10T12:00:00Z"),
      operationId: "op-draft",
    });
    expect(receipt).toMatchObject({
      resolvedSchedule: { end: "2027-03-31", start: "2027-01-10" },
      status: "succeeded",
    });
    const creates = (mutations[0] as Operation[]).flatMap((operation) =>
      Object.values(operation).flatMap((entry) =>
        entry.create ? [entry.create] : []
      )
    );
    const statuses = creates.flatMap((create) =>
      typeof create.status === "string" && "name" in create
        ? [create.status]
        : []
    );
    expect(statuses).toStrictEqual(["PAUSED", "PAUSED"]);
    expect(creates.find((create) => "ad" in create)).toMatchObject({
      status: "PAUSED",
    });
    expect(JSON.stringify(plan.native)).not.toContain("2027-01-10");
  });

  it("refuses a spec whose currency is not the account's before converting any amount", async () => {
    const spec = {
      ...exampleSpec,
      bid: { kind: "automatic" as const },
      budget: {
        amount: { amount: "5000", currency: "JPY" },
        period: "daily" as const,
      },
      currency: "JPY",
    };
    await expect(
      googleAdsManifest.actions.draft.plan(spec, {
        account: "1234567890",
        client: fakeClient(),
      })
    ).resolves.toMatchObject({
      problems: expect.arrayContaining([
        {
          message: "The ad account bills in USD, not JPY.",
          path: ["currency"],
        },
      ]),
      status: "refused",
    });
  });

  it("edits a campaign bid cap only on Maximize Clicks, and an ad group bid only on manual CPC", async () => {
    const context = { account: "1234567890", client: fakeClient() };
    const cap = {
      bid: {
        kind: "capped" as const,
        max: { amount: "5.00", currency: "USD" },
        per: "click" as const,
      },
    };
    await expect(
      googleAdsManifest.actions.edit.plan(
        { patch: cap, target: { id: "9000000001", level: "campaign" } },
        context
      )
    ).resolves.toMatchObject({ effect: { status: "computed" } });
    for (const target of [
      { id: "9000000002", level: "campaign" as const },
      { id: "9200000001", level: "group" as const },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked in turn.
      await expect(
        googleAdsManifest.actions.edit.plan({ patch: cap, target }, context)
      ).resolves.toMatchObject({
        problems: [{ path: ["patch", "bid"] }],
        status: "refused",
      });
    }
  });

  it("refuses a total budget by name", async () => {
    const spec = {
      ...exampleSpec,
      budget: {
        amount: { amount: "600.00", currency: "USD" },
        period: "total" as const,
      },
    };
    await expect(
      googleAdsManifest.actions.draft.plan(spec, {
        account: "1234567890",
        client: fakeClient(),
      })
    ).resolves.toMatchObject({
      problems: [
        {
          message: "Google Ads does not accept a total budget.",
          path: ["budget"],
        },
      ],
      status: "refused",
    });
  });

  it("turns on a paused campaign tree in one mutate and states the manual bid it starts with", async () => {
    const mutations: unknown[][] = [];
    const client = fakeClient(mutations);
    const plan = await googleAdsManifest.actions.turnOn.plan(
      { scope: "tree", target: { id: "9000000002", level: "campaign" } },
      { account: "1234567890", client }
    );
    if (!("effect" in plan)) {
      throw new Error("refused");
    }
    expect(plan.effect).toMatchObject({
      after: {
        bid: {
          kind: "capped",
          max: { amount: "2.50", currency: "USD" },
          per: "click",
        },
        budget: { daily: { amount: "35.00", currency: "USD" } },
      },
      before: { bid: { kind: "none" }, budget: null },
    });
    await expect(
      googleAdsManifest.actions.turnOn.execute(plan, {
        client,
        operationId: "op-turn-on",
      })
    ).resolves.toMatchObject({ status: "succeeded" });
    expect(mutations).toHaveLength(1);
    expect(
      (mutations[0] as Operation[]).map(
        (operation) => Object.keys(operation)[0]
      )
    ).toStrictEqual([
      "campaignOperation",
      "adGroupOperation",
      "adGroupAdOperation",
    ]);
  });

  it("refuses a draft when Google Ads returns no account currency", async () => {
    const client = fakeClient();
    const noCurrency: GoogleAdConnectorClient = {
      api: {
        ...client.api,
        search: (input) =>
          input.query.includes("FROM customer")
            ? Promise.resolve({ requestId: "req-search", rows: [] })
            : client.api.search(input),
      },
    };
    await expect(
      googleAdsManifest.actions.draft.plan(exampleSpec, {
        account: "1234567890",
        client: noCurrency,
      })
    ).resolves.toMatchObject({
      problems: [
        {
          message: "Google Ads did not return the account currency.",
          path: ["currency"],
        },
      ],
      status: "refused",
    });
  });
});
