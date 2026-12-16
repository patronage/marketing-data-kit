import { describe, expect, it, vi } from "vitest";

import { checkMetaWriteReadiness, createMetaAdsClient } from "./index.js";

const PAGE_ID = "777";
const LINK_URL = "https://example.org/landing";

interface MetaFake {
  accountStatus?: number;
  /** A Graph error Meta answers the validate-only campaign create with. */
  campaignError?: Record<string, unknown>;
  /** A Graph error Meta answers the validate-only creative create with. */
  creativeError?: Record<string, unknown>;
  pages?: Record<string, unknown>[];
  permissions?: Record<string, unknown>[];
}

const PERMISSION_ERROR = {
  code: 200,
  message: "(#200) Requires ads_management permission to manage the object",
  type: "OAuthException",
};

function graphError(error: Record<string, unknown>): Response {
  return Response.json({ error }, { status: 400 });
}

function metaFetch(fake: MetaFake = {}) {
  return vi.fn<typeof fetch>((input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v[\d.]+/u, "");
    if (method === "GET" && path === "/me/permissions") {
      return Promise.resolve(
        Response.json({
          data: fake.permissions ?? [
            { permission: "ads_read", status: "granted" },
            { permission: "ads_management", status: "granted" },
          ],
        })
      );
    }
    if (method === "GET" && path === "/act_123") {
      return Promise.resolve(
        Response.json({
          account_id: "123",
          account_status: fake.accountStatus ?? 1,
          currency: "USD",
          id: "act_123",
          name: "Synthetic Account",
          timezone_id: 1,
          timezone_name: "America/Los_Angeles",
          timezone_offset_hours_utc: -8,
        })
      );
    }
    if (method === "GET" && path === "/me/accounts") {
      return Promise.resolve(
        Response.json({
          data: fake.pages ?? [
            {
              access_token: "page-token",
              id: PAGE_ID,
              tasks: ["ADVERTISE", "ANALYZE"],
            },
          ],
        })
      );
    }
    if (method === "POST" && path === "/act_123/campaigns") {
      return Promise.resolve(
        fake.campaignError
          ? graphError(fake.campaignError)
          : Response.json({ success: true })
      );
    }
    if (method === "POST" && path === "/act_123/adcreatives") {
      return Promise.resolve(
        fake.creativeError
          ? graphError(fake.creativeError)
          : Response.json({ success: true })
      );
    }
    return Promise.reject(new Error(`Unexpected ${method} ${path}`));
  });
}

function run(fake: MetaFake = {}) {
  const fetchMock = metaFetch(fake);
  const client = createMetaAdsClient({
    accessToken: "token",
    adAccountId: "act_123",
    fetch: fetchMock,
  });
  return {
    fetchMock,
    readiness: checkMetaWriteReadiness({
      client,
      linkUrl: LINK_URL,
      pageId: PAGE_ID,
    }),
  };
}

function statusOf(
  readiness: Awaited<ReturnType<typeof checkMetaWriteReadiness>>,
  name: string
) {
  return readiness.checks.find(({ check }) => check === name)?.status;
}

describe(checkMetaWriteReadiness, () => {
  it("passes, and every write it sends is validate-only", async () => {
    const { fetchMock, readiness } = run();

    const result = await readiness;

    expect(result.ready).toBeTruthy();
    expect(
      result.checks.map(({ check, status }) => [check, status])
    ).toStrictEqual([
      ["token_permission", "pass"],
      ["ad_account", "pass"],
      ["campaign_validation", "pass"],
      ["page_task", "pass"],
      ["page_ad_account", "pass"],
    ]);
    const writes = fetchMock.mock.calls.filter(
      ([, init]) => init?.method === "POST"
    );
    expect(writes).toHaveLength(2);
    for (const [, init] of writes) {
      const body = init?.body as URLSearchParams;
      expect(body.get("execution_options")).toBe('["validate_only"]');
    }
    const creative = writes[1]?.[1]?.body as URLSearchParams;
    expect(JSON.parse(creative.get("object_story_spec") ?? "{}")).toMatchObject(
      {
        link_data: { link: LINK_URL },
        page_id: PAGE_ID,
      }
    );
  });

  it("fails a token that can read ads but not manage them (2026-12-01)", async () => {
    const { readiness } = run({
      campaignError: PERMISSION_ERROR,
      permissions: [
        { permission: "ads_read", status: "granted" },
        { permission: "ads_management", status: "declined" },
      ],
    });

    const result = await readiness;

    expect(result.ready).toBeFalsy();
    expect(
      result.checks.find(({ check }) => check === "token_permission")
    ).toMatchObject({
      detail: expect.stringContaining("lacks ads_management"),
      status: "fail",
    });
    expect(
      result.checks.find(({ check }) => check === "campaign_validation")
    ).toMatchObject({
      detail: expect.stringContaining("Requires ads_management"),
      fix: expect.stringContaining("Manage campaigns"),
      status: "fail",
    });
  });

  it("fails when the Page is not attached to the ad account (2026-12-01)", async () => {
    const { readiness } = run({
      creativeError: {
        code: 100,
        error_subcode: 1_487_390,
        error_user_msg: "The Page can't be used by this ad account.",
        message: "Invalid parameter",
        type: "OAuthException",
      },
    });

    const result = await readiness;

    expect(result.ready).toBeFalsy();
    expect(
      result.checks.find(({ check }) => check === "page_ad_account")
    ).toMatchObject({
      detail: expect.stringContaining("The Page can't be used"),
      fix: expect.stringContaining("Connected assets"),
      status: "fail",
    });
  });

  it("fails when the token does not manage the Page or cannot advertise as it", async () => {
    const missing = await run({ pages: [] }).readiness;
    expect(statusOf(missing, "page_task")).toBe("fail");
    expect(missing.ready).toBeFalsy();

    const analyst = await run({
      pages: [{ id: PAGE_ID, tasks: ["ANALYZE"] }],
    }).readiness;
    expect(
      analyst.checks.find(({ check }) => check === "page_task")
    ).toMatchObject({
      fix: expect.stringContaining("Advertise task"),
      status: "fail",
    });
  });

  it("fails an ad account that is not active", async () => {
    const result = await run({ accountStatus: 3 }).readiness;

    expect(
      result.checks.find(({ check }) => check === "ad_account")
    ).toMatchObject({
      detail: expect.stringContaining("UNSETTLED"),
      status: "fail",
    });
    expect(result.ready).toBeFalsy();
  });

  it("fails and names the probe when a validate-only create answers with an id", async () => {
    const fetchMock = metaFetch();
    fetchMock.mockImplementation((input, init) => {
      if (init?.method === "POST") {
        return Promise.resolve(Response.json({ id: "999" }));
      }
      return metaFetch()(input, init);
    });
    const result = await checkMetaWriteReadiness({
      client: createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      }),
      linkUrl: LINK_URL,
      pageId: PAGE_ID,
    });

    expect(
      result.checks.find(({ check }) => check === "campaign_validation")
    ).toMatchObject({
      fix: expect.stringContaining("write-readiness probe"),
      status: "fail",
    });
  });

  it("never passes a validate-only create Meta answered without success", async () => {
    const fetchMock = metaFetch();
    fetchMock.mockImplementation((input, init) =>
      init?.method === "POST"
        ? Promise.resolve(Response.json({ success: false }))
        : metaFetch()(input, init)
    );
    const result = await checkMetaWriteReadiness({
      client: createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      }),
      linkUrl: LINK_URL,
      pageId: PAGE_ID,
    });

    expect(statusOf(result, "campaign_validation")).toBe("unproven");
    expect(statusOf(result, "page_ad_account")).toBe("unproven");
    expect(result.ready).toBeFalsy();
  });

  it("reports refused permission and Page listings as unproven instead of throwing", async () => {
    const fetchMock = metaFetch();
    fetchMock.mockImplementation((input, init) => {
      const path = new URL(String(input)).pathname;
      return path.endsWith("/me/permissions") || path.endsWith("/me/accounts")
        ? Promise.resolve(
            graphError({ code: 100, message: "Unsupported get request" })
          )
        : metaFetch()(input, init);
    });
    const result = await checkMetaWriteReadiness({
      client: createMetaAdsClient({
        accessToken: "token",
        adAccountId: "act_123",
        fetch: fetchMock,
      }),
      linkUrl: LINK_URL,
      pageId: PAGE_ID,
    });

    expect(statusOf(result, "token_permission")).toBe("unproven");
    expect(statusOf(result, "page_task")).toBe("unproven");
    expect(result.ready).toBeFalsy();
  });
});
