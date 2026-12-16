import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createMetaAdsClient,
  isMetaRateLimitCode,
  MetaAdsApiError,
  MetaAdsDeadlineError,
  MetaAdsRateLimitError,
} from "./index.js";
import type { CreateCampaignInput, MetaRateLimitPolicy } from "./index.js";

const INSIGHTS = {
  level: "campaign",
  since: "2026-03-31",
  until: "2026-04-01",
} as const;

/** A fixed clock for deadline tests: 2026-12-03T00:00:00Z. */
const NOW = Date.UTC(2026, 11, 3);

const CAMPAIGN: CreateCampaignInput = {
  name: "Rate limit test",
  objective: "OUTCOME_TRAFFIC",
  specialAdCategories: [],
  status: "PAUSED",
};

function throttled(
  code: number,
  headers: Record<string, string> = {},
  status = 400
): Response {
  return Response.json(
    {
      error: {
        code,
        error_subcode: code === 17 ? 2_446_079 : undefined,
        fbtrace_id: `trace-${code}`,
        message: "User request limit reached",
        type: "OAuthException",
      },
    },
    { headers, status }
  );
}

function clientOver(fetchMock: typeof fetch, rateLimit?: MetaRateLimitPolicy) {
  return createMetaAdsClient({
    accessToken: "token",
    adAccountId: "act_123",
    fetch: fetchMock,
    ...(rateLimit ? { rateLimit } : {}),
  });
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

function batchItem(
  body: unknown,
  code: number,
  headers: Record<string, string>
): Response {
  return Response.json([{ body: JSON.stringify(body), code, headers: [] }], {
    headers,
  });
}

function transient(status: number, retryAfter: string): Response {
  return Response.json(
    { error: { code: 2, message: "Service temporarily unavailable" } },
    { headers: { "retry-after": retryAfter }, status }
  );
}

describe(isMetaRateLimitCode, () => {
  it.each([
    [4, true],
    [17, true],
    [32, true],
    [613, true],
    [80_000, true],
    [80_004, true],
    [80_014, true],
    [79_999, false],
    [80_015, false],
    [1, false],
    [100, false],
    [190, false],
    [undefined, false],
  ])("code %s is a rate limit: %s", (code, expected) => {
    expect(isMetaRateLimitCode(code)).toBe(expected);
  });
});

describe("Meta rate limits", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([4, 17, 32, 613, 80_004])(
    "retries a read Meta throttled with code %i",
    async (code) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(throttled(code, { "retry-after": "0" }))
        .mockResolvedValueOnce(Response.json({ data: [] }));

      await expect(
        clientOver(fetchMock).getInsights(INSIGHTS)
      ).resolves.toStrictEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  );

  it("retries a write Meta refused as throttled, because nothing was applied", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(throttled(80_004, { "retry-after": "0" }))
      .mockResolvedValueOnce(Response.json({ id: "120000000000000001" }));

    await expect(
      clientOver(fetchMock).createCampaign(CAMPAIGN)
    ).resolves.toMatchObject({ id: "120000000000000001" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.method).toBe("POST");
    }
  });

  it("throws MetaAdsRateLimitError, a MetaAdsApiError, once the attempts run out", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => throttled(17, { "retry-after": "0" }));

    const failure = await failureOf(
      clientOver(fetchMock, { maxAttempts: 3 }).createCampaign(CAMPAIGN)
    );

    expect(failure).toBeInstanceOf(MetaAdsRateLimitError);
    expect(failure).toBeInstanceOf(MetaAdsApiError);
    expect(failure).toMatchObject({
      attempts: 3,
      code: 17,
      errorSubcode: 2_446_079,
      fbtraceId: "trace-17",
      name: "MetaAdsRateLimitError",
      retryAfterMs: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not wait when Meta asks for longer than the budget has left", async () => {
    const usage = JSON.stringify({
      "123": [
        {
          call_count: 100,
          estimated_time_to_regain_access: 5,
          type: "ads_management",
        },
        { estimated_time_to_regain_access: 2, type: "ads_insights" },
      ],
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        throttled(80_004, { "x-business-use-case-usage": usage })
      );

    await expect(
      clientOver(fetchMock).getInsights(INSIGHTS)
    ).rejects.toMatchObject({
      attempts: 1,
      name: "MetaAdsRateLimitError",
      retryAfterMs: 300_000,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("reads the wait from the ad account usage header", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      throttled(17, {
        "x-ad-account-usage": JSON.stringify({
          acc_id_util_pct: 100,
          reset_time_duration: 120,
        }),
      })
    );

    await expect(
      clientOver(fetchMock, { maxWaitMs: 60_000 }).getInsights(INSIGHTS)
    ).rejects.toMatchObject({ attempts: 1, retryAfterMs: 120_000 });
  });

  it("backs off 2 s, then 4 s, when Meta names no wait", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(throttled(4))
      .mockResolvedValueOnce(throttled(4))
      .mockResolvedValueOnce(Response.json({ data: [] }));

    const read = clientOver(fetchMock).getInsights(INSIGHTS);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    await expect(read).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops before the backoff would pass the waiting budget", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => throttled(613));

    const read = failureOf(
      clientOver(fetchMock, { maxWaitMs: 5000 }).getInsights(INSIGHTS)
    );
    await vi.advanceTimersByTimeAsync(2000);

    // 2 s fits the 5 s budget; the next 4 s does not.
    await expect(read).resolves.toMatchObject({
      attempts: 2,
      code: 613,
      retryAfterMs: undefined,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a Graph error that is not a rate limit", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          error: {
            code: 100,
            message: "Invalid parameter",
            type: "OAuthException",
          },
        },
        { headers: { "retry-after": "0" }, status: 400 }
      )
    );

    const failure = await failureOf(
      clientOver(fetchMock).createCampaign(CAMPAIGN)
    );

    expect(failure).toBeInstanceOf(MetaAdsApiError);
    expect(failure).not.toBeInstanceOf(MetaAdsRateLimitError);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps an HTTP 429 write ambiguous, without retrying", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(throttled(4, { "retry-after": "0" }, 429));

    await expect(
      clientOver(fetchMock).createCampaign(CAMPAIGN)
    ).rejects.toMatchObject({
      name: "MetaAdsAmbiguousWriteError",
      status: 429,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("takes the wait from the batch response when the batched item has none", async () => {
    // Only the outer batch response names the wait; without copying it to
    // the item, the client would back off and resend instead.
    const usage = JSON.stringify({
      "123": [{ estimated_time_to_regain_access: 5, type: "ads_management" }],
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        batchItem(
          { error: { code: 17, message: "User request limit reached" } },
          400,
          { "x-business-use-case-usage": usage }
        )
      );
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      appSecret: "secret",
      credentialTransport: "body",
      fetch: fetchMock,
    });

    await expect(client.getInsights(INSIGHTS)).rejects.toMatchObject({
      attempts: 1,
      name: "MetaAdsRateLimitError",
      retryAfterMs: 300_000,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("resends a throttled batched read", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        batchItem(
          { error: { code: 17, message: "User request limit reached" } },
          400,
          { "retry-after": "0" }
        )
      )
      .mockResolvedValueOnce(batchItem({ data: [] }, 200, {}));
    const client = createMetaAdsClient({
      accessToken: "token",
      adAccountId: "act_123",
      appSecret: "secret",
      credentialTransport: "body",
      fetch: fetchMock,
    });

    await expect(client.getInsights(INSIGHTS)).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends a throttled call 4 times by default", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => throttled(17, { "retry-after": "0" }));

    await expect(
      clientOver(fetchMock).getInsights(INSIGHTS)
    ).rejects.toMatchObject({ attempts: 4, name: "MetaAdsRateLimitError" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("gives each call its own attempts", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(throttled(17, { "retry-after": "0" }))
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(throttled(17, { "retry-after": "0" }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    const client = clientOver(fetchMock, { maxAttempts: 2 });

    // With one budget for the client, the second call's throttle would be
    // its third attempt and throw.
    await expect(client.getInsights(INSIGHTS)).resolves.toStrictEqual([]);
    await expect(client.getInsights(INSIGHTS)).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("sends nothing once the clock reaches the deadline", async () => {
    vi.useFakeTimers({ now: NOW });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ data: [] }));

    await expect(
      clientOver(fetchMock, { deadlineAt: NOW + 1 }).getInsights(INSIGHTS)
    ).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();

    const refused = await failureOf(
      clientOver(fetchMock, { deadlineAt: NOW }).getInsights(INSIGHTS)
    );
    expect(refused).toBeInstanceOf(MetaAdsDeadlineError);
    expect(refused).toMatchObject({ attempts: 0, deadlineAt: NOW });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("refuses a write at the deadline without sending it", async () => {
    vi.useFakeTimers({ now: NOW });
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      clientOver(fetchMock, { deadlineAt: NOW }).createCampaign(CAMPAIGN)
    ).rejects.toMatchObject({ method: "POST", name: "MetaAdsDeadlineError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("holds the deadline across the client's calls", async () => {
    vi.useFakeTimers({ now: NOW });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ data: [] }));
    const client = clientOver(fetchMock, { deadlineAt: NOW + 1000 });

    await expect(client.getInsights(INSIGHTS)).resolves.toStrictEqual([]);
    vi.setSystemTime(NOW + 999);
    await expect(client.getInsights(INSIGHTS)).resolves.toStrictEqual([]);
    vi.setSystemTime(NOW + 1000);
    await expect(client.getInsights(INSIGHTS)).rejects.toBeInstanceOf(
      MetaAdsDeadlineError
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits only when the resend would start before the deadline", async () => {
    vi.useFakeTimers({ now: NOW });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => throttled(17, { "retry-after": "1" }));

    // The 1 s wait would end exactly at the deadline: nothing to resend.
    await expect(
      clientOver(fetchMock, { deadlineAt: NOW + 1000 }).getInsights(INSIGHTS)
    ).rejects.toMatchObject({
      attempts: 1,
      name: "MetaAdsRateLimitError",
      retryAfterMs: 1000,
    });
    expect(fetchMock).toHaveBeenCalledOnce();

    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(throttled(17, { "retry-after": "1" }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    const read = clientOver(fetchMock, {
      deadlineAt: NOW + 1001,
    }).getInsights(INSIGHTS);
    await vi.advanceTimersByTimeAsync(1000);

    await expect(read).resolves.toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps a transient read's Retry-After by the call's waiting budget", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(transient(503, "3600"))
      .mockResolvedValueOnce(Response.json({ data: [] }));

    await expect(
      clientOver(fetchMock).getInsights(INSIGHTS)
    ).rejects.toMatchObject({ code: 2, name: "MetaAdsApiError" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not resend a transient read past the client's deadline", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(transient(429, "2"))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    vi.useFakeTimers({ now: NOW });
    const client = clientOver(fetchMock, { deadlineAt: NOW + 2000 });

    // The 2 s Retry-After would end exactly at the deadline.
    await expect(client.getInsights(INSIGHTS)).rejects.toMatchObject({
      code: 2,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    [613, 1_487_632],
    [613, 1_487_225],
    [17, 1_885_172],
  ])(
    "fails fast on a spent quota (code %i, subcode %i)",
    async (code, subcode) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          {
            error: {
              code,
              error_subcode: subcode,
              message: "Calls to this api have exceeded the rate limit.",
            },
          },
          { headers: { "retry-after": "0" }, status: 400 }
        )
      );

      await expect(
        clientOver(fetchMock).getInsights(INSIGHTS)
      ).rejects.toMatchObject({
        attempts: 1,
        errorSubcode: subcode,
        name: "MetaAdsRateLimitError",
        quotaExhausted: true,
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );

  it("marks an ordinary throttle as not a spent quota", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(throttled(17, { "retry-after": "0" }));

    await expect(
      clientOver(fetchMock, { maxAttempts: 1 }).getInsights(INSIGHTS)
    ).rejects.toMatchObject({ quotaExhausted: false });
  });

  it.each([
    [{ maxAttempts: Number.NaN }],
    [{ maxAttempts: Number.POSITIVE_INFINITY }],
    [{ maxAttempts: 0 }],
    [{ maxAttempts: 1.5 }],
    [{ maxWaitMs: Number.NaN }],
    [{ maxWaitMs: Number.POSITIVE_INFINITY }],
    [{ maxWaitMs: -1 }],
    [{ deadlineAt: Number.NaN }],
    [{ deadlineAt: Number.POSITIVE_INFINITY }],
    [{ deadlineAt: 0 }],
    [{ deadlineAt: -1 }],
    [{ deadlineAt: NOW + 0.5 }],
    // Epoch seconds, not milliseconds.
    [{ deadlineAt: Math.floor(NOW / 1000) }],
  ])("refuses a policy that removes a bound: %o", (rateLimit) => {
    expect(() => clientOver(vi.fn<typeof fetch>(), rateLimit)).toThrow(
      RangeError
    );
  });
});
