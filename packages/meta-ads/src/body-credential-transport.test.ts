import { describe, expect, it, vi } from "vitest";

import { createMetaAdsClient } from "./index.js";

const ACCOUNT_ID = "act_123456789";
const USER_TOKEN = "marker-user-token-4c1d";
const PAGE_TOKEN = "marker-page-token-9a2e";
const APP_SECRET = "marker-app-secret-77b0";

interface SentRequest {
  body: FormData | URLSearchParams | null;
  method: string;
  url: string;
}

async function hmacHex(token: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(APP_SECRET),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(token)
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** A Graph endpoint that answers batches and form POSTs. */
function fakeGraph() {
  const sent: SentRequest[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const body =
      init?.body instanceof URLSearchParams || init?.body instanceof FormData
        ? init.body
        : null;
    sent.push({ body, method: init?.method ?? "GET", url: String(input) });
    const batch = body?.get("batch");
    if (typeof batch === "string") {
      const [operation] = JSON.parse(batch) as { relative_url: string }[];
      const relativeUrl = operation?.relative_url ?? "";
      if (relativeUrl.startsWith("me/accounts")) {
        return Response.json([
          {
            body: JSON.stringify({
              data: [
                { access_token: PAGE_TOKEN, id: "333", tasks: ["ADVERTISE"] },
              ],
            }),
            code: 200,
            headers: [{ name: "x-fb-trace-id", value: "trace-accounts" }],
          },
        ]);
      }
      if (relativeUrl.startsWith("333_555")) {
        return Response.json([
          {
            body: JSON.stringify({
              from: { id: "333" },
              id: "333_555",
              is_eligible_for_promotion: true,
              promotable_id: "333_555",
            }),
            code: 200,
            headers: [{ name: "x-fb-trace-id", value: "trace-post" }],
          },
        ]);
      }
      return Response.json([
        {
          body: JSON.stringify({ error: { code: 100, message: "nope" } }),
          code: 400,
          headers: [],
        },
      ]);
    }
    return Response.json(
      { id: "900000001" },
      { headers: { "x-fb-trace-id": "trace-write" } }
    );
  });
  return { fetchImpl, sent };
}

function client(fetchImpl: typeof fetch) {
  return createMetaAdsClient({
    accessToken: USER_TOKEN,
    adAccountId: ACCOUNT_ID,
    appSecret: APP_SECRET,
    credentialTransport: "body",
    fetch: fetchImpl,
  });
}

describe("Meta body credential transport", () => {
  it("sends reads as one-request batches with each token's own proof, and no credential in any URL", async () => {
    const { fetchImpl, sent } = fakeGraph();
    const meta = client(fetchImpl);

    const access = await meta.getPageAccess({ pageId: "333" });
    expect(access).toMatchObject({ accessToken: PAGE_TOKEN, id: "333" });
    const post = await meta.getPagePost({
      accessToken: PAGE_TOKEN,
      postId: "333_555",
    });
    expect(post).toMatchObject({ promotable_id: "333_555" });

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toStrictEqual([
      "POST https://graph.facebook.com/v27.0",
      "POST https://graph.facebook.com/v27.0",
    ]);
    const [accounts, postRead] = sent;
    expect(accounts?.body?.get("access_token")).toBe(USER_TOKEN);
    expect(accounts?.body?.get("appsecret_proof")).toBe(
      await hmacHex(USER_TOKEN)
    );
    expect(JSON.parse(String(accounts?.body?.get("batch")))).toStrictEqual([
      {
        method: "GET",
        relative_url: "me/accounts?fields=id%2Ctasks%2Caccess_token&limit=100",
      },
    ]);
    // The derived Page token carries a proof computed for itself.
    expect(postRead?.body?.get("access_token")).toBe(PAGE_TOKEN);
    expect(postRead?.body?.get("appsecret_proof")).toBe(
      await hmacHex(PAGE_TOKEN)
    );
    for (const request of sent) {
      for (const marker of [USER_TOKEN, PAGE_TOKEN, APP_SECRET]) {
        expect(request.url).not.toContain(marker);
      }
      expect(request.url).not.toContain("appsecret_proof");
    }
  });

  it("puts a write's token and proof in its form body, not its URL", async () => {
    const { fetchImpl, sent } = fakeGraph();
    const result = await client(fetchImpl).createCampaign({
      lifetimeBudget: 50,
      name: "Synthetic",
      objective: "OUTCOME_ENGAGEMENT",
    });

    expect(result).toMatchObject({
      id: "900000001",
      providerRequestId: "trace-write",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(
      `https://graph.facebook.com/v27.0/${ACCOUNT_ID}/campaigns`
    );
    expect(sent[0]?.body?.get("access_token")).toBe(USER_TOKEN);
    expect(sent[0]?.body?.get("appsecret_proof")).toBe(
      await hmacHex(USER_TOKEN)
    );
    expect(sent[0]?.body?.get("name")).toBe("Synthetic");
  });

  it("follows paging.next as batches with no credential in any URL", async () => {
    const pages = [
      {
        data: [{ campaign_id: "1" }],
        paging: {
          next: `https://graph.facebook.com/v27.0/${ACCOUNT_ID}/insights?access_token=${USER_TOKEN}&after=cursor-2`,
        },
      },
      {
        data: [{ campaign_id: "2" }],
        paging: {
          next: `https://graph.facebook.com/v27.0/${ACCOUNT_ID}/insights?after=cursor-3`,
        },
      },
      { data: [{ campaign_id: "3" }] },
    ];
    const sent: SentRequest[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      sent.push({
        body: init?.body as URLSearchParams,
        method: init?.method ?? "GET",
        url: String(input),
      });
      return Response.json([
        { body: JSON.stringify(pages.shift()), code: 200, headers: [] },
      ]);
    });

    const rows = await client(fetchImpl).getInsights({
      level: "campaign",
      since: "2026-08-01",
      until: "2026-08-02",
    });

    expect(rows.map((row) => row.campaign_id)).toStrictEqual(["1", "2", "3"]);
    expect(sent).toHaveLength(3);
    const relativeUrls = sent.map(
      ({ body }) =>
        (
          JSON.parse(String(body?.get("batch"))) as { relative_url: string }[]
        )[0]?.relative_url
    );
    expect(relativeUrls.slice(1)).toStrictEqual([
      `${ACCOUNT_ID}/insights?after=cursor-2`,
      `${ACCOUNT_ID}/insights?after=cursor-3`,
    ]);
    for (const [index, request] of sent.entries()) {
      expect(`${request.method} ${request.url}`).toBe(
        "POST https://graph.facebook.com/v27.0"
      );
      expect(request.body?.get("access_token")).toBe(USER_TOKEN);
      expect(relativeUrls[index]).not.toContain("access_token");
      expect(relativeUrls[index]).not.toContain("appsecret_proof");
    }
  });

  it("unwraps a batch item's Graph error into the connector's error", async () => {
    const { fetchImpl } = fakeGraph();
    await expect(
      client(fetchImpl).getCampaign({ campaignId: "777" })
    ).rejects.toMatchObject({ code: 100 });
  });

  it("keeps the default query transport unchanged", async () => {
    const { fetchImpl, sent } = fakeGraph();
    const meta = createMetaAdsClient({
      accessToken: USER_TOKEN,
      adAccountId: ACCOUNT_ID,
      fetch: fetchImpl,
    });
    await meta
      .createCampaign({
        lifetimeBudget: 50,
        name: "Synthetic",
        objective: "OUTCOME_ENGAGEMENT",
      })
      .catch(() => null);
    expect(sent[0]?.url).toContain(`access_token=${USER_TOKEN}`);
  });
});
