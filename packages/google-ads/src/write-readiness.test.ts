import { describe, expect, it, vi } from "vitest";

import {
  checkGoogleAdsWriteReadiness,
  createGoogleAdsClient,
} from "./index.js";

interface GoogleFake {
  customer?: Record<string, unknown>;
  mutate?: Response;
  search?: Response;
}

function googleError(status: number, errorCode: Record<string, string>) {
  return Response.json(
    {
      error: {
        code: status,
        details: [{ errors: [{ errorCode, message: "Synthetic refusal" }] }],
        message: "The caller does not have permission",
        status: "PERMISSION_DENIED",
      },
    },
    { status }
  );
}

function googleFetch(fake: GoogleFake = {}) {
  return vi.fn<typeof fetch>((input) => {
    const url = String(input);
    if (url.endsWith("/googleAds:search")) {
      return Promise.resolve(
        fake.search ??
          Response.json({
            results: [
              {
                customer: fake.customer ?? {
                  currencyCode: "USD",
                  descriptiveName: "Synthetic Account",
                  id: "1234567890",
                  manager: false,
                  status: "ENABLED",
                  testAccount: false,
                },
              },
            ],
          })
      );
    }
    if (url.endsWith("/googleAds:mutate")) {
      return Promise.resolve(fake.mutate ?? Response.json({}));
    }
    return Promise.reject(new Error(`Unexpected ${url}`));
  });
}

function run(fake: GoogleFake = {}) {
  const fetchMock = googleFetch(fake);
  const client = createGoogleAdsClient({
    auth: { getAccessToken: () => Promise.resolve("token") },
    fetch: fetchMock,
    loginCustomerId: "111-222-3333",
  });
  return {
    fetchMock,
    readiness: checkGoogleAdsWriteReadiness({
      client,
      customerId: "123-456-7890",
      loginCustomerId: "111-222-3333",
    }),
  };
}

function mutateCalls(fetchMock: ReturnType<typeof googleFetch>) {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/googleAds:mutate")
  );
}

describe(checkGoogleAdsWriteReadiness, () => {
  it("passes through the manager with a validate-only mutate that stores nothing", async () => {
    const { fetchMock, readiness } = run();

    const result = await readiness;

    expect(result.ready).toBeTruthy();
    expect(
      result.checks.map(({ check, status }) => [check, status])
    ).toStrictEqual([
      ["customer_access", "pass"],
      ["account", "pass"],
      ["validate_only_mutate", "pass"],
    ]);
    expect(result.checks[1]?.detail).toContain("no Ad Grants flag");
    const [[, init] = []] = mutateCalls(fetchMock);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      mutateOperations: [
        { campaignBudgetOperation: { create: expect.any(Object) } },
      ],
      validateOnly: true,
    });
    expect(init?.headers).toMatchObject({ "login-customer-id": "1112223333" });
  });

  it("fails a user who can read but not change the account", async () => {
    const { readiness } = run({
      mutate: googleError(403, { authorizationError: "ACTION_NOT_PERMITTED" }),
    });

    const result = await readiness;

    expect(result.ready).toBeFalsy();
    expect(
      result.checks.find(({ check }) => check === "validate_only_mutate")
    ).toMatchObject({
      fix: expect.stringContaining("Standard or Admin access"),
      status: "fail",
    });
  });

  it("fails an account the manager cannot reach, and sends no mutate", async () => {
    const { fetchMock, readiness } = run({
      search: googleError(403, {
        authorizationError: "USER_PERMISSION_DENIED",
      }),
    });

    const result = await readiness;

    expect(result).toMatchObject({
      checks: [
        {
          check: "customer_access",
          fix: expect.stringContaining("manager 1112223333"),
          status: "fail",
        },
      ],
      ready: false,
    });
    expect(mutateCalls(fetchMock)).toHaveLength(0);
  });

  it("fails a test account and a manager account", async () => {
    const test = await run({
      customer: { id: "1234567890", status: "ENABLED", testAccount: true },
    }).readiness;
    expect(test.checks.find(({ check }) => check === "account")).toMatchObject({
      detail: expect.stringContaining("test account"),
      status: "fail",
    });

    const manager = await run({
      customer: { id: "1234567890", manager: true, status: "ENABLED" },
    }).readiness;
    expect(
      manager.checks.find(({ check }) => check === "account")
    ).toMatchObject({
      detail: expect.stringContaining("manager account"),
      status: "fail",
    });
  });

  it("fails when a validate-only mutate answers with a resource name", async () => {
    const result = await run({
      mutate: Response.json({
        mutateOperationResponses: [
          {
            campaignBudgetResult: {
              resourceName: "customers/1234567890/campaignBudgets/1",
            },
          },
        ],
      }),
    }).readiness;

    expect(
      result.checks.find(({ check }) => check === "validate_only_mutate")
    ).toMatchObject({ status: "fail" });
    expect(result.ready).toBeFalsy();
  });

  it("reports a rate-limited mutate as unproven, not as a permission failure", async () => {
    const result = await run({
      mutate: Response.json(
        { error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
        { status: 429 }
      ),
    }).readiness;

    expect(
      result.checks.find(({ check }) => check === "validate_only_mutate")
    ).toMatchObject({ status: "unproven" });
    expect(result.ready).toBeFalsy();
  });

  it("names the developer-token and refresh-token fixes", async () => {
    const testToken = await run({
      search: googleError(403, {
        authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED",
      }),
    }).readiness;
    expect(testToken.checks[0]?.fix).toContain("Basic or Standard access");

    const expired = await run({
      search: Response.json(
        { error: { code: 401, status: "UNAUTHENTICATED" } },
        { status: 401 }
      ),
    }).readiness;
    expect(expired.checks[0]?.fix).toContain("patronage google auth");
  });
});
