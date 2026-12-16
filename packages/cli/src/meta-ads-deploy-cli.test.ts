import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchPlanImage } from "./meta-ads.js";
import { createMetaCommand } from "./meta.js";

const account = {
  account_id: "123",
  account_status: 1,
  currency: "USD",
  id: "act_123",
  name: "Synthetic",
  timezone_id: 1,
  timezone_name: "America/Los_Angeles",
  timezone_offset_hours_utc: -8,
};

const plan = {
  ads: [{ adsetId: "$adSetId", creativeId: "777", name: "Ad" }],
  adSets: [
    {
      bidAmount: 4,
      bidStrategy: "LOWEST_COST_WITH_BID_CAP",
      billingEvent: "IMPRESSIONS",
      campaignId: "$campaignId",
      dailyBudget: 25,
      name: "Ad set",
      optimizationGoal: "LINK_CLICKS",
      targeting: { geo_locations: { countries: ["US"] } },
    },
  ],
  campaign: { name: "Campaign", objective: "OUTCOME_TRAFFIC" },
};

/** A Graph stub: account reads, creates, validations, reads, and deletes. */
function stubGraph(names: Record<string, string> = {}) {
  const ids: Record<string, string> = {
    ads: "300",
    adsets: "200",
    campaigns: "100",
  };
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const segment = url.pathname.split("/").at(-1) ?? "";
    const body = init?.body as URLSearchParams | undefined;
    if (init?.method === "DELETE") {
      return Response.json({ success: true });
    }
    if (body?.has("execution_options")) {
      return Response.json({ success: true });
    }
    if (body) {
      return Response.json({ id: ids[segment] });
    }
    if (segment === "act_123") {
      return Response.json(account);
    }
    if (segment === "ads" || segment === "adsets") {
      return Response.json({ data: [] });
    }
    return Response.json({
      account_id: "123",
      adset_id: "200",
      campaign_id: "100",
      creative: { id: "777" },
      effective_status: "PAUSED",
      id: segment,
      name: names[segment],
      status: "PAUSED",
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function run(args: string[]): Promise<string> {
  let stdout = "";
  const write = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
  try {
    await createMetaCommand().parseAsync(args, { from: "user" });
  } finally {
    write.mockRestore();
  }
  return stdout;
}

function writtenBodies(fetchMock: ReturnType<typeof stubGraph>) {
  return fetchMock.mock.calls.flatMap(([, init]) =>
    init?.body ? [init.body as URLSearchParams] : []
  );
}

const auth = ["--ad-account-id", "act_123", "--access-token", "token"];

describe("Meta ads campaigns deploy and remove CLI", () => {
  let directory = "";

  afterEach(() => {
    vi.unstubAllGlobals();
    if (directory) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  function planFile(): string {
    directory = mkdtempSync(path.join(tmpdir(), "meta-deploy-cli-"));
    const file = path.join(directory, "plan.json");
    writeFileSync(file, JSON.stringify(plan));
    return file;
  }

  it("skips validate_only with --no-validate", async () => {
    const input = planFile();
    const fetchMock = stubGraph();

    await run([
      "ads",
      "campaigns",
      "deploy",
      "--input",
      input,
      ...auth,
      "--execute",
      "--no-validate",
      "--format",
      "json",
      "--run-log-dir",
      directory,
    ]);

    const bodies = writtenBodies(fetchMock);
    expect(bodies).toHaveLength(3);
    expect(bodies.some((body) => body.has("execution_options"))).toBeFalsy();
    expect(bodies[1]?.get("bid_amount")).toBe("400");
  });

  it("asks Meta to validate only the campaign with --provider-validate, writing nothing", async () => {
    const input = planFile();
    const fetchMock = stubGraph();

    const output = await run([
      "ads",
      "campaigns",
      "deploy",
      "--input",
      input,
      ...auth,
      "--provider-validate",
      "--format",
      "json",
      "--run-log-dir",
      directory,
    ]);

    const bodies = writtenBodies(fetchMock);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.get("execution_options")).toBe('["validate_only"]');
    expect(JSON.parse(output)).toMatchObject({
      lifecycle: "provider-validated",
      result: { validation: { campaign: { success: true } } },
    });
  });

  it("removes a deployment from its run log, children first, after reading names back", async () => {
    const input = planFile();
    stubGraph();
    await run([
      "ads",
      "campaigns",
      "deploy",
      "--input",
      input,
      ...auth,
      "--execute",
      "--format",
      "json",
      "--run-log-dir",
      directory,
    ]);
    const runLog = readdirSync(directory).find((file) =>
      file.endsWith("-execute.json")
    );
    const logPath = path.join(directory, runLog ?? "");
    const {
      result: { receipt },
    } = JSON.parse(readFileSync(logPath, "utf-8")) as {
      result: {
        receipt: {
          steps: { providerResourceId: string; stableIdentity: string }[];
        };
      };
    };
    const names = Object.fromEntries(
      receipt.steps.map((step) => [
        step.providerResourceId,
        step.stableIdentity,
      ])
    );
    const fetchMock = stubGraph(names);

    const output = await run([
      "ads",
      "campaigns",
      "remove",
      "--receipt",
      logPath,
      "--mode",
      "delete",
      ...auth,
      "--execute",
      "--format",
      "json",
      "--run-log-dir",
      directory,
    ]);

    const deletes = fetchMock.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => new URL(String(url)).pathname.split("/").at(-1));
    expect(deletes).toStrictEqual(["300", "200", "100"]);
    expect(JSON.parse(output)).toMatchObject({ lifecycle: "executed" });
  });

  it("refuses an unknown removal mode and a file with no receipt", async () => {
    const input = planFile();

    await expect(
      run(["ads", "campaigns", "remove", "--receipt", input, "--mode", "purge"])
    ).rejects.toThrow(/archive or delete/u);
    await expect(
      run(["ads", "campaigns", "remove", "--receipt", input])
    ).rejects.toThrow(/no Meta campaign deployment receipt/u);
  });
});

describe("Meta ads campaigns deploy wiring", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches pinned URL images and writes money in the account currency's units", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "meta-deploy-wiring-"));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const sha256 = createHash("sha256").update(png).digest("hex");
    const input = path.join(directory, "plan.json");
    writeFileSync(
      input,
      JSON.stringify({
        ...plan,
        ads: [
          {
            adsetId: "$adSetId",
            creative: {
              callToActionType: "LEARN_MORE",
              headline: "Headline",
              images: [
                {
                  filename: "square.png",
                  label: "square",
                  sha256,
                  sourceUrl: "https://assets.example.com/square.png",
                },
              ],
              linkUrl: "https://example.com",
              pageId: "100000000000001",
              primaryText: "Text",
            },
            name: "Image ad",
          },
        ],
      })
    );
    const graph = stubGraph();
    const yen = { ...account, currency: "JPY" };
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("https://assets.example.com/")) {
        return new Response(png, { headers: { "content-type": "image/png" } });
      }
      if (
        String(url).endsWith("/adimages") ||
        String(url).includes("/adimages?")
      ) {
        return Response.json({ images: { "square.png": { hash: "hash-1" } } });
      }
      const segment = new URL(String(url)).pathname.split("/").at(-1);
      if (!init?.body && segment === "act_123") {
        return Response.json(yen);
      }
      return graph(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await run([
        "ads",
        "campaigns",
        "deploy",
        "--input",
        input,
        ...auth,
        "--execute",
        "--no-validate",
        "--format",
        "json",
        "--run-log-dir",
        directory,
      ]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(
      urls.filter((url) => url.startsWith("https://assets.example.com/"))
    ).toHaveLength(1);
    const adSetBody = fetchMock.mock.calls
      .map(([, init]) => init?.body)
      .find(
        (body) => body instanceof URLSearchParams && body.has("bid_amount")
      ) as URLSearchParams | undefined;
    expect(adSetBody?.get("bid_amount")).toBe("4");
    expect(adSetBody?.get("daily_budget")).toBe("25");
  });
});

describe("Meta ads campaigns deploy --allow-active", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses an ACTIVE plan file unless --allow-active is passed", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "meta-deploy-active-"));
    const input = path.join(directory, "plan.json");
    writeFileSync(
      input,
      JSON.stringify({
        ...plan,
        campaign: { ...plan.campaign, status: "ACTIVE" },
      })
    );
    const fetchMock = stubGraph();
    try {
      await expect(
        run([
          "ads",
          "campaigns",
          "deploy",
          "--input",
          input,
          ...auth,
          "--execute",
          "--no-validate",
          "--format",
          "json",
          "--run-log-dir",
          directory,
        ])
      ).rejects.toThrow(/unless allowActive is set/u);
      await run([
        "ads",
        "campaigns",
        "deploy",
        "--input",
        input,
        ...auth,
        "--execute",
        "--no-validate",
        "--allow-active",
        "--format",
        "json",
        "--run-log-dir",
        directory,
      ]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }

    const campaignBody = writtenBodies(fetchMock).find((body) =>
      body.has("objective")
    );
    expect(campaignBody?.get("status")).toBe("ACTIVE");
  });
});

describe(fetchPlanImage, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns an https image's bytes and refuses other content", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": "image/png" },
          })
        )
        .mockResolvedValueOnce(
          new Response("<html>", { headers: { "content-type": "text/html" } })
        )
    );

    await expect(
      fetchPlanImage("https://example.com/a.png")
    ).resolves.toHaveProperty("byteLength", 3);
    await expect(fetchPlanImage("https://example.com/b.png")).rejects.toThrow(
      /not a PNG, JPEG, or GIF/u
    );
    await expect(fetchPlanImage("http://example.com/c.png")).rejects.toThrow(
      /https/u
    );
  });
});
