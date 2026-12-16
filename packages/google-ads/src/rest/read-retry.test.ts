import { describe, expect, it, vi } from "vitest";

import { createGoogleAdsClient, GoogleAdsRequestError } from "./index.js";

/** A live-shaped Keyword Planner 429 body (synthetic request id). */
function quotaError(retryDelay = "4s") {
  return Response.json(
    {
      error: {
        code: 429,
        details: [
          {
            "@type":
              "type.googleapis.com/google.ads.googleads.v24.errors.GoogleAdsFailure",
            errors: [
              {
                details: {
                  quotaErrorDetails: {
                    rateName: "Requests per service per method",
                    rateScope: "ACCOUNT",
                    retryDelay,
                  },
                },
                errorCode: { quotaError: "RESOURCE_EXHAUSTED" },
                message: "Too many requests. Retry in 4 seconds.",
              },
            ],
            requestId: "synthetic-request",
          },
        ],
        message: "Resource has been exhausted (e.g. check quota).",
        status: "RESOURCE_EXHAUSTED",
      },
    },
    { headers: { "request-id": "synthetic-request" }, status: 429 }
  );
}

function ok(body: unknown) {
  return Response.json(body, { headers: { "request-id": "ok" } });
}

function clientWith(responses: (() => Response)[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    fetchMock.mockImplementationOnce(async () => response());
  }
  const sleep = vi.fn<(milliseconds: number) => Promise<void>>(async () => {});
  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "token" },
    fetch: fetchMock,
    readRetry: { random: () => 0, sleep },
  });
  return { client, fetchMock, sleep };
}

describe("#2233 round 10b Google Ads read retries", () => {
  it("retries a rate-limited search after the error's retryDelay", async () => {
    const { client, fetchMock, sleep } = clientWith([
      () => quotaError("4s"),
      () => ok({ results: [] }),
    ]);
    await expect(
      client.search({ customerId: "1234567890", query: "SELECT x" })
    ).resolves.toMatchObject({ rows: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(4000);
  });

  it("retries Keyword Planner reads at most three times, then throws a transient error", async () => {
    const { client, fetchMock, sleep } = clientWith([
      () => quotaError("1s"),
      () => quotaError("1s"),
      () => quotaError("1s"),
      () => ok({}),
    ]);
    const failure = await client
      .request({
        body: {},
        path: "customers/1234567890:generateKeywordIdeas",
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GoogleAdsRequestError);
    expect(failure).toMatchObject({
      attempts: 3,
      status: 429,
      transient: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toStrictEqual([[1000], [1000]]);
  });

  it("backs off exponentially on a transient server error without a retryDelay", async () => {
    const { client, sleep } = clientWith([
      () => new Response("unavailable", { status: 503 }),
      () => new Response("unavailable", { status: 503 }),
      () => ok({ results: [] }),
    ]);
    await client.request({
      body: { keywords: ["x"] },
      path: "customers/1234567890:generateKeywordHistoricalMetrics",
    });
    expect(sleep.mock.calls).toStrictEqual([[1000], [2000]]);
  });

  it("never retries a mutation or a request Google Ads rejected", async () => {
    const mutate = clientWith([() => quotaError(), () => ok({})]);
    await expect(
      mutate.client.mutate({
        customerId: "1234567890",
        operations: [],
        validateOnly: true,
      })
    ).rejects.toMatchObject({ attempts: 1, status: 429 });
    expect(mutate.fetchMock).toHaveBeenCalledOnce();
    expect(mutate.sleep).not.toHaveBeenCalled();

    const mutatePath = clientWith([() => quotaError(), () => ok({})]);
    await expect(
      mutatePath.client.request({
        body: {},
        path: "customers/1234567890/campaignBudgets:mutate",
      })
    ).rejects.toMatchObject({ attempts: 1 });
    expect(mutatePath.fetchMock).toHaveBeenCalledOnce();

    const rejected = clientWith([
      () => new Response("bad query", { status: 400 }),
      () => ok({ results: [] }),
    ]);
    await expect(
      rejected.client.search({ customerId: "1234567890", query: "SELECT x" })
    ).rejects.toMatchObject({ attempts: 1, status: 400, transient: false });
    expect(rejected.fetchMock).toHaveBeenCalledOnce();
  });

  it("gives up instead of waiting past the bound the server asks for", async () => {
    const { client, fetchMock, sleep } = clientWith([
      () => quotaError("60s"),
      () => ok({ results: [] }),
    ]);
    await expect(
      client.search({ customerId: "1234567890", query: "SELECT x" })
    ).rejects.toMatchObject({ attempts: 1, status: 429 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("reads a google.rpc.RetryInfo delay", async () => {
    const { client, sleep } = clientWith([
      () =>
        Response.json(
          {
            error: {
              code: 429,
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.RetryInfo",
                  retryDelay: "2.5s",
                },
              ],
              status: "RESOURCE_EXHAUSTED",
            },
          },
          { status: 429 }
        ),
      () => ok({ results: [] }),
    ]);
    await client.search({ customerId: "1234567890", query: "SELECT x" });
    expect(sleep).toHaveBeenCalledWith(2500);
  });

  it("stops retrying once the caller aborts", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementationOnce(async () => quotaError("1s"));
    fetchMock.mockImplementationOnce(async () => ok({ results: [] }));
    const sleep = vi.fn<
      (milliseconds: number, signal?: AbortSignal) => Promise<void>
    >(async () => {
      controller.abort(new Error("caller cancelled"));
    });
    const client = createGoogleAdsClient({
      auth: { getAccessToken: async () => "token" },
      fetch: fetchMock,
      readRetry: { random: () => 0, sleep },
    });
    await expect(
      client.search({
        customerId: "1234567890",
        query: "SELECT x",
        signal: controller.signal,
      })
    ).rejects.toThrow("caller cancelled");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(1000, controller.signal);
  });

  it("rejects the default backoff wait as soon as the signal aborts", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async () => quotaError("10s"));
    const client = createGoogleAdsClient({
      auth: { getAccessToken: async () => "token" },
      fetch: fetchMock,
      readRetry: { random: () => 0 },
    });
    const pending = client.search({
      customerId: "1234567890",
      query: "SELECT x",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error("stop now")), 10);
    const started = Date.now();
    await expect(pending).rejects.toThrow("stop now");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
