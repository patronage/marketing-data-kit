import { describe, expect, it, vi } from "vitest";

import {
  checkLinkedInWriteReadiness,
  createLinkedInAdsClient,
} from "./index.js";

const ACCOUNT_URN = "urn:li:sponsoredAccount:12345";
const ORGANIZATION_URN = "urn:li:organization:777";

interface LinkedInFake {
  account?: Record<string, unknown>;
  groups?: Record<string, unknown>[];
  organizationRoles?: Record<string, unknown>[] | number;
  role?: string;
  /** HTTP status LinkedIn answers the campaign group update with. */
  updateStatus?: number;
}

function linkedInFetch(fake: LinkedInFake = {}) {
  return vi.fn<typeof fetch>((input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname === "/rest/adAccounts/12345") {
      return Promise.resolve(
        Response.json(
          fake.account ?? {
            id: 12_345,
            name: "Synthetic Account",
            reference: ORGANIZATION_URN,
            status: "ACTIVE",
          }
        )
      );
    }
    if (method === "GET" && url.pathname === "/rest/adAccountUsers") {
      return Promise.resolve(
        Response.json({
          elements: fake.role
            ? [
                {
                  account: ACCOUNT_URN,
                  role: fake.role,
                  user: "urn:li:person:a",
                },
              ]
            : [],
        })
      );
    }
    if (
      method === "GET" &&
      url.pathname === "/rest/adAccounts/12345/adCampaignGroups"
    ) {
      return Promise.resolve(
        Response.json({
          elements: fake.groups ?? [
            { id: 501, name: "Active group", status: "ACTIVE" },
            { id: 502, name: "Draft group", status: "DRAFT" },
          ],
        })
      );
    }
    if (
      method === "POST" &&
      url.pathname.startsWith("/rest/adAccounts/12345/adCampaignGroups/")
    ) {
      const status = fake.updateStatus ?? 204;
      return Promise.resolve(
        status === 204
          ? new Response(null, { status })
          : Response.json(
              { message: `Synthetic refusal ${status}`, status },
              { status }
            )
      );
    }
    if (method === "GET" && url.pathname === "/rest/organizationAcls") {
      const roles = fake.organizationRoles ?? [
        {
          organization: ORGANIZATION_URN,
          role: "DIRECT_SPONSORED_CONTENT_POSTER",
          roleAssignee: "urn:li:person:a",
          state: "APPROVED",
        },
      ];
      return Promise.resolve(
        typeof roles === "number"
          ? Response.json(
              { message: "Not enough permissions" },
              { status: roles }
            )
          : Response.json({ elements: roles })
      );
    }
    return Promise.reject(new Error(`Unexpected ${method} ${url.pathname}`));
  });
}

function check(fake: LinkedInFake, organizationUrn?: string) {
  const fetchMock = linkedInFetch(fake);
  const client = createLinkedInAdsClient({
    accessToken: "token",
    adAccountId: "12345",
    fetch: fetchMock,
  });
  return {
    fetchMock,
    run: () =>
      checkLinkedInWriteReadiness({
        client,
        ...(organizationUrn ? { organizationUrn } : {}),
      }),
  };
}

function writes(fetchMock: ReturnType<typeof linkedInFetch>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
}

describe(checkLinkedInWriteReadiness, () => {
  it("passes when the member, the app, and the Page may all write", async () => {
    const { fetchMock, run } = check({ role: "CAMPAIGN_MANAGER" });

    const readiness = await run();

    expect(readiness.ready).toBeTruthy();
    expect(
      readiness.checks.map(({ check: name, status }) => [name, status])
    ).toStrictEqual([
      ["ad_account", "pass"],
      ["member_role", "pass"],
      ["app_account_list", "pass"],
      ["organization_role", "pass"],
    ]);
    // The only write rewrites the draft group's own name, and creates nothing.
    const [write] = writes(fetchMock);
    expect(writes(fetchMock)).toHaveLength(1);
    expect(new URL(String(write?.[0])).pathname).toBe(
      "/rest/adAccounts/12345/adCampaignGroups/502"
    );
    expect(write?.[1]?.headers).toMatchObject({
      "X-RestLi-Method": "PARTIAL_UPDATE",
    });
    expect(JSON.parse(String(write?.[1]?.body))).toStrictEqual({
      patch: { $set: { name: "Draft group" } },
    });
  });

  it("fails when the ad account is not on the developer app's account list (2026-12-01)", async () => {
    const { run } = check({ role: "ACCOUNT_BILLING_ADMIN", updateStatus: 403 });

    const readiness = await run();

    expect(readiness.ready).toBeFalsy();
    expect(
      readiness.checks.find(({ check: name }) => name === "app_account_list")
    ).toMatchObject({
      fix: expect.stringContaining("View Ad Accounts"),
      status: "fail",
    });
  });

  it("never reports write access from a probe LinkedIn rejected on its fields", async () => {
    const { run } = check({ role: "CAMPAIGN_MANAGER", updateStatus: 422 });

    const readiness = await run();

    expect(readiness.ready).toBeFalsy();
    expect(
      readiness.checks.find(({ check: name }) => name === "app_account_list")
    ).toMatchObject({ status: "unproven" });
  });

  it("says the account list is unproven when no campaign group can be probed", async () => {
    const { fetchMock, run } = check({ groups: [], role: "CAMPAIGN_MANAGER" });

    const readiness = await run();

    expect(readiness.ready).toBeFalsy();
    expect(
      readiness.checks.find(({ check: name }) => name === "app_account_list")
    ).toMatchObject({ status: "unproven" });
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it("fails a member who can only view, and sends no write", async () => {
    const { fetchMock, run } = check({ role: "VIEWER" });

    const readiness = await run();

    expect(
      readiness.checks.find(({ check: name }) => name === "member_role")
    ).toMatchObject({ status: "fail" });
    expect(
      readiness.checks.find(({ check: name }) => name === "app_account_list")
    ).toMatchObject({ status: "unproven" });
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it("fails when the member cannot author ads for the Page", async () => {
    const { run } = check({
      organizationRoles: [
        {
          organization: ORGANIZATION_URN,
          role: "ANALYST",
          state: "APPROVED",
        },
        {
          organization: "urn:li:organization:999",
          role: "ADMINISTRATOR",
          state: "APPROVED",
        },
      ],
      role: "CAMPAIGN_MANAGER",
    });

    const readiness = await run();

    expect(
      readiness.checks.find(({ check: name }) => name === "organization_role")
    ).toMatchObject({
      fix: expect.stringContaining("Manage admins"),
      status: "fail",
    });
    expect(readiness.ready).toBeFalsy();
  });

  it("checks the Page the caller names over the account's own reference", async () => {
    const { run } = check(
      { role: "CAMPAIGN_MANAGER" },
      "urn:li:organization:999"
    );

    const readiness = await run();

    expect(
      readiness.checks.find(({ check: name }) => name === "organization_role")
    ).toMatchObject({ status: "fail" });
  });

  it("fails a draft account and stops when the account cannot be read", async () => {
    const draft = await check({
      account: { id: 12_345, name: "Synthetic Account", status: "DRAFT" },
      role: "CAMPAIGN_MANAGER",
    }).run();
    expect(draft.checks[0]).toMatchObject({
      fix: expect.stringContaining("payment method"),
      status: "fail",
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ message: "Not enough permissions" }, { status: 403 })
      );
    const refused = await checkLinkedInWriteReadiness({
      client: createLinkedInAdsClient({
        accessToken: "token",
        adAccountId: "12345",
        fetch: fetchMock,
      }),
    });
    expect(refused).toMatchObject({
      checks: [{ check: "ad_account", status: "fail" }],
      ready: false,
    });
  });

  it("says the Page role is unproven when LinkedIn will not list it or no Page is known", async () => {
    const refused = await check({
      organizationRoles: 403,
      role: "CAMPAIGN_MANAGER",
    }).run();
    expect(
      refused.checks.find(({ check: name }) => name === "organization_role")
    ).toMatchObject({
      fix: expect.stringContaining("rw_organization_admin"),
      status: "unproven",
    });
    expect(refused.ready).toBeFalsy();

    const unnamed = await check({
      account: { id: 12_345, name: "Synthetic Account", status: "ACTIVE" },
      role: "CAMPAIGN_MANAGER",
    }).run();
    expect(
      unnamed.checks.find(({ check: name }) => name === "organization_role")
    ).toMatchObject({ status: "unproven" });
    expect(unnamed.ready).toBeFalsy();
  });

  it("reports a refused role listing as unproven instead of throwing, and sends no write", async () => {
    const base = linkedInFetch({ role: "CAMPAIGN_MANAGER" });
    const fetchMock = vi.fn<typeof fetch>((input, init) =>
      new URL(String(input)).pathname === "/rest/adAccountUsers"
        ? Promise.resolve(
            Response.json({ message: "Server error" }, { status: 500 })
          )
        : base(input, init)
    );

    const readiness = await checkLinkedInWriteReadiness({
      client: createLinkedInAdsClient({
        accessToken: "token",
        adAccountId: "12345",
        fetch: fetchMock,
      }),
    });

    expect(
      readiness.checks.find(({ check: name }) => name === "member_role")
    ).toMatchObject({ status: "unproven" });
    expect(readiness.ready).toBeFalsy();
    expect(writes(fetchMock)).toHaveLength(0);
  });
});
