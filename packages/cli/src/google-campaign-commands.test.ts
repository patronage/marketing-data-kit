import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { GoogleAdsServiceClient } from "@patronage/google-ads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGoogleCommand } from "./google.js";

const mutate = vi.fn<GoogleAdsServiceClient["mutate"]>();
const search = vi.fn<GoogleAdsServiceClient["search"]>();

vi.mock(import("./google-client.js"), () => ({
  createLocalGoogleAdsClient: () =>
    ({ mutate, search }) as unknown as GoogleAdsServiceClient,
}));

function ignoreOutput(): void {
  // The commands print their JSON result; the assertions read the mocks.
}

/** A succeeded campaign.deploy receipt, as the deploy run log stores it. */
const DEPLOY_RECEIPT = {
  evidenceRequirements: { executionResourceIds: true },
  operationId: "op-1",
  operationKind: "campaign.deploy",
  planFingerprint: `sha256:${"a".repeat(64)}`,
  provider: "google-ads",
  stage: "executed",
  status: "succeeded",
  steps: [
    { attempted: true, key: "local-plan", status: "succeeded" },
    {
      attempted: true,
      key: "provider-validation",
      providerRequestId: "validate-1",
      status: "succeeded",
    },
    {
      attempted: true,
      key: "execution",
      providerRequestId: "execute-1",
      providerResourceIds: ["customers/1234567890/campaigns/555"],
      status: "succeeded",
    },
  ],
};

async function tempFile(name: string, value: unknown): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "google-campaigns-"));
  const filePath = path.join(directory, name);
  await writeFile(filePath, JSON.stringify(value));
  return filePath;
}

async function runGoogle(args: string[]): Promise<void> {
  const runLogDir = await mkdtemp(path.join(os.tmpdir(), "google-run-logs-"));
  await createGoogleCommand().parseAsync(
    [...args, "--json", "--run-log-dir", runLogDir],
    { from: "user" }
  );
}

describe("google campaigns enable, pause and remove", () => {
  beforeEach(() => {
    mutate.mockReset().mockResolvedValue({
      mutateOperationResponses: [],
      requestId: "request-1",
    });
    search.mockReset();
    vi.spyOn(console, "log").mockImplementation(ignoreOutput);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["enable", "ENABLED"],
    ["pause", "PAUSED"],
  ] as const)(
    "%s sets campaign status %s, validating unless --execute",
    async (command, status) => {
      const input = await tempFile("input.json", {
        campaigns: [{ id: "555" }],
        customerId: "1234567890",
      });

      await runGoogle(["campaigns", command, "--input", input]);
      await runGoogle(["campaigns", command, "--input", input, "--execute"]);

      expect(
        mutate.mock.calls.map(([call]) => call.validateOnly)
      ).toStrictEqual([true, false]);
      expect(mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          operations: [
            {
              campaignOperation: {
                update: {
                  resourceName: "customers/1234567890/campaigns/555",
                  status,
                },
                updateMask: "status",
              },
            },
          ],
        })
      );
    }
  );

  function deployRunLog(overrides: Record<string, unknown> = {}) {
    return {
      command: "google campaigns deploy",
      context: {},
      input: { frontmatter: { campaign_name: "Synthetic campaign" } },
      mode: "execute",
      result: {
        deploymentKey: "key",
        providerResult: {
          mutateOperationResponses: [
            {
              campaignResult: {
                resourceName: "customers/1234567890/campaigns/555",
              },
            },
            {
              adGroupResult: {
                resourceName: "customers/1234567890/adGroups/11",
              },
            },
            {
              adGroupResult: {
                resourceName: "customers/1234567890/adGroups/12",
              },
            },
          ],
          requestId: "execute-1",
        },
        receipt: DEPLOY_RECEIPT,
      },
      ...overrides,
    };
  }

  function liveCampaign(name: string, adGroupIds = ["11", "12"]) {
    search.mockImplementation(
      async ({ query }) =>
        ({
          requestId: "search-1",
          rows: query.includes("FROM ad_group")
            ? adGroupIds.map((id) => ({ adGroup: { id } }))
            : [{ campaign: { id: "555", name, status: "PAUSED" } }],
        }) as Awaited<ReturnType<GoogleAdsServiceClient["search"]>>
    );
  }

  it("remove reads the customer, campaign name and created ad groups from a deploy run log", async () => {
    liveCampaign("Synthetic campaign");
    const runLog = await tempFile("deploy-run-log.json", deployRunLog());

    await runGoogle(["campaigns", "remove", "--input", runLog]);

    expect(mutate).toHaveBeenCalledExactlyOnceWith({
      customerId: "1234567890",
      operations: [
        { campaignOperation: { remove: "customers/1234567890/campaigns/555" } },
      ],
      validateOnly: true,
    });
  });

  it("remove carries the run log's campaign name to the live check", async () => {
    liveCampaign("Someone else's campaign");
    const runLog = await tempFile("deploy-run-log.json", deployRunLog());

    await expect(
      runGoogle(["campaigns", "remove", "--input", runLog])
    ).rejects.toThrow('not "Synthetic campaign"');
    expect(mutate).not.toHaveBeenCalled();
  });

  it("remove carries the run log's created ad groups to the live check", async () => {
    liveCampaign("Synthetic campaign", ["11", "12", "99"]);
    const runLog = await tempFile("deploy-run-log.json", deployRunLog());

    await expect(
      runGoogle(["campaigns", "remove", "--input", runLog])
    ).rejects.toThrow("did not create (99)");
    expect(mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["another command's run log", { command: "google campaigns set-max-cpc" }],
    [
      "a run log that names no created ad groups",
      { result: { providerResult: {}, receipt: DEPLOY_RECEIPT } },
    ],
    ["a receipt with no campaign name", null],
  ] as const)("remove refuses %s", async (_case, overrides) => {
    const input = await tempFile(
      "input.json",
      overrides === null
        ? {
            customerId: "1234567890",
            deployedAdGroupIds: ["11"],
            receipt: DEPLOY_RECEIPT,
          }
        : deployRunLog(overrides)
    );

    await expect(
      runGoogle(["campaigns", "remove", "--input", input])
    ).rejects.toThrow("Invalid input file");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("remove previews the customer and campaign id before acting", async () => {
    liveCampaign("Synthetic campaign");
    const runLog = await tempFile("deploy-run-log.json", deployRunLog());
    const runLogDir = await mkdtemp(path.join(os.tmpdir(), "google-run-logs-"));
    const log = vi.mocked(console.log);

    await createGoogleCommand().parseAsync(
      ["campaigns", "remove", "--input", runLog, "--run-log-dir", runLogDir],
      { from: "user" }
    );

    const printed = log.mock.calls.flat().map(String).join("\n");
    expect(printed).toContain("Customer: 1234567890");
    expect(printed).toContain("Campaign: 555 (Synthetic campaign)");
  });

  function liveAdGroup(name: string, keywords: string[]) {
    search.mockImplementation(
      async ({ query }) =>
        ({
          requestId: "search-1",
          rows: query.includes("FROM ad_group ")
            ? [{ adGroup: { name, status: "PAUSED" } }]
            : keywords.map((text) => ({
                adGroupCriterion: { keyword: { text } },
              })),
        }) as Awaited<ReturnType<GoogleAdsServiceClient["search"]>>
    );
  }

  it("negatives add-ad-group adds negatives to one ad group, validating unless --execute", async () => {
    liveAdGroup("Migration", ["wordpress migration service"]);
    const input = await tempFile("input.json", {
      adGroupId: "201276980614",
      adGroupLabel: "Migration",
      adGroupName: "Migration",
      customerId: "1234567890",
      keywords: [
        { matchType: "PHRASE", text: "hosting" },
        { matchType: "PHRASE", text: "email" },
      ],
    });

    await runGoogle(["negatives", "add-ad-group", "--input", input]);
    await runGoogle([
      "negatives",
      "add-ad-group",
      "--input",
      input,
      "--execute",
    ]);

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operations: [
          {
            adGroupCriterionOperation: {
              create: {
                adGroup: "customers/1234567890/adGroups/201276980614",
                keyword: { matchType: "PHRASE", text: "hosting" },
                negative: true,
              },
            },
          },
          {
            adGroupCriterionOperation: {
              create: {
                adGroup: "customers/1234567890/adGroups/201276980614",
                keyword: { matchType: "PHRASE", text: "email" },
                negative: true,
              },
            },
          },
        ],
      })
    );
  });

  it("ad-groups-add creates each ad group's negatives in the same mutate", async () => {
    const input = await tempFile("input.json", {
      adGroups: [
        {
          ads: [
            {
              descriptions: ["Description one", "Description two"],
              finalUrl: "https://example.com/",
              headlines: ["One", "Two", "Three"],
            },
          ],
          keywords: [{ matchType: "PHRASE", text: "synthetic keyword" }],
          name: "Synthetic",
          negativeKeywords: [{ matchType: "PHRASE", text: "free" }],
        },
      ],
      customerId: "1234567890",
      parentCampaignResourceName: "customers/1234567890/campaigns/555",
      status: "PAUSED",
    });

    await runGoogle(["ad-groups-add", "--input", input]);

    expect(mutate).toHaveBeenCalledOnce();
    const [call] = mutate.mock.calls[0] ?? [];
    expect(call?.validateOnly).toBeTruthy();
    expect(call?.operations).toContainEqual({
      adGroupCriterionOperation: {
        create: {
          adGroup: "customers/1234567890/adGroups/-10",
          keyword: { matchType: "PHRASE", text: "free" },
          negative: true,
        },
      },
    });
  });

  it("negatives add-ad-group refuses an ad group whose live name differs", async () => {
    liveAdGroup("Payload", ["payload cms"]);
    const input = await tempFile("input.json", {
      adGroupId: "201276980614",
      adGroupName: "Migration",
      customerId: "1234567890",
      keywords: [{ matchType: "PHRASE", text: "hosting" }],
    });

    await expect(
      runGoogle(["negatives", "add-ad-group", "--input", input])
    ).rejects.toThrow('not "Migration"');
    expect(mutate).not.toHaveBeenCalled();
  });

  it("ad-groups-add refuses a misspelled key instead of dropping it", async () => {
    const input = await tempFile("input.json", {
      adGroups: [
        {
          ads: [
            {
              descriptions: ["Description one", "Description two"],
              finalUrl: "https://example.com/",
              headlines: ["One", "Two", "Three"],
            },
          ],
          keywords: [{ matchType: "PHRASE", text: "synthetic keyword" }],
          name: "Synthetic",
          negativeKeyword: [{ matchType: "PHRASE", text: "free" }],
        },
      ],
      customerId: "1234567890",
      parentCampaignResourceName: "customers/1234567890/campaigns/555",
    });

    await expect(
      runGoogle(["ad-groups-add", "--input", input])
    ).rejects.toThrow("negativeKeyword");
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe("google ad-groups update", () => {
  beforeEach(() => {
    mutate.mockReset().mockResolvedValue({
      mutateOperationResponses: [],
      requestId: "request-1",
    });
    search.mockReset();
    vi.spyOn(console, "log").mockImplementation(ignoreOutput);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function liveAdGroups(campaignStatus: string, biddingStrategyType: string) {
    search.mockResolvedValue({
      requestId: "search-1",
      rows: ["11", "12"].map((id) => ({
        adGroup: {
          cpcBidMicros: "4000000",
          id,
          name: `Group ${id}`,
          status: "PAUSED",
        },
        campaign: { biddingStrategyType, id: "555", status: campaignStatus },
      })),
    } as Awaited<ReturnType<GoogleAdsServiceClient["search"]>>);
  }

  const updates = {
    adGroups: [
      { cpcBid: 2, id: "11", label: "Payload", status: "ENABLED" },
      { id: "12", label: "Cloudflare", status: "PAUSED" },
    ],
    customerId: "1234567890",
  };

  it("sets status and default max CPC, validating unless --execute", async () => {
    liveAdGroups("PAUSED", "MANUAL_CPC");
    const input = await tempFile("input.json", updates);

    await runGoogle([
      "ad-groups",
      "update",
      "--input",
      input,
      "--max-bid",
      "6",
    ]);
    await runGoogle([
      "ad-groups",
      "update",
      "--input",
      input,
      "--max-bid",
      "6",
      "--execute",
    ]);

    expect(mutate.mock.calls.map(([call]) => call.validateOnly)).toStrictEqual([
      true,
      false,
    ]);
    expect(mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operations: [
          {
            adGroupOperation: {
              update: {
                cpcBidMicros: 2_000_000,
                resourceName: "customers/1234567890/adGroups/11",
                status: "ENABLED",
              },
              updateMask: "cpc_bid_micros,status",
            },
          },
          {
            adGroupOperation: {
              update: {
                resourceName: "customers/1234567890/adGroups/12",
                status: "PAUSED",
              },
              updateMask: "status",
            },
          },
        ],
      })
    );
  });

  it("refuses a bid above --max-bid before any provider call", async () => {
    liveAdGroups("PAUSED", "MANUAL_CPC");
    const input = await tempFile("input.json", {
      adGroups: [{ cpcBid: 6.01, id: "11" }],
      customerId: "1234567890",
    });

    await expect(
      runGoogle(["ad-groups", "update", "--input", input, "--max-bid", "6"])
    ).rejects.toThrow("above the ceiling of 6.00");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("refuses ad groups in a campaign that is not PAUSED unless --allow-live", async () => {
    liveAdGroups("ENABLED", "MANUAL_CPC");
    const input = await tempFile("input.json", updates);

    await expect(
      runGoogle(["ad-groups", "update", "--input", input])
    ).rejects.toThrow("--allow-live");
    expect(mutate).not.toHaveBeenCalled();

    await runGoogle(["ad-groups", "update", "--input", input, "--allow-live"]);
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("refuses a bid in a campaign that is not manual CPC", async () => {
    liveAdGroups("PAUSED", "TARGET_SPEND");
    const input = await tempFile("input.json", updates);

    await expect(
      runGoogle(["ad-groups", "update", "--input", input])
    ).rejects.toThrow("applies only under manual CPC");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("refuses a misspelled key and an invalid --max-bid", async () => {
    const misspelled = await tempFile("input.json", {
      adGroups: [{ cpcbid: 2, id: "11" }],
      customerId: "1234567890",
    });
    await expect(
      runGoogle(["ad-groups", "update", "--input", misspelled])
    ).rejects.toThrow("cpcbid");

    const input = await tempFile("input.json", updates);
    await expect(
      runGoogle(["ad-groups", "update", "--input", input, "--max-bid", "abc"])
    ).rejects.toThrow("--max-bid must be a positive number");
    expect(mutate).not.toHaveBeenCalled();
  });
});
