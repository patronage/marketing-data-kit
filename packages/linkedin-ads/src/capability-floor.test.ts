import { describe, expect, it } from "vitest";

import {
  boundLinkedInLeadBackfill,
  buildLinkedInLeadChallengeResponse,
  ingestLinkedInLeadNotification,
  normalizeLinkedInReport,
  LinkedInTokenRefreshError,
  refreshLinkedInToken,
  validateLinkedInConversionEvent,
  validateLinkedInLeadWebhookUrl,
} from "./index.js";

const refreshFetch = async () =>
  Response.json({
    access_token: "next",
    expires_in: 60,
    scope: "r_ads rw_conversions",
  });

describe("LinkedIn capability floor", () => {
  it("returns explicit reauthorization when refresh support is unavailable", async () => {
    await expect(
      refreshLinkedInToken({
        clientId: "client",
        clientSecret: "secret",
        token: { accessToken: "token", expiresAt: 0, scopes: ["r_ads"] },
      })
    ).resolves.toStrictEqual({
      status: "reauthorization-required",
      reason: "refresh-token-unavailable",
    });
  });

  it("refreshes with provider-issued refresh support", async () => {
    await expect(
      refreshLinkedInToken({
        clientId: "client",
        clientSecret: "secret",
        fetch: refreshFetch,
        now: 1000,
        token: {
          accessToken: "token",
          expiresAt: 0,
          refreshToken: "refresh",
          scopes: ["r_ads"],
        },
      })
    ).resolves.toMatchObject({
      status: "refreshed",
      tokens: {
        accessToken: "next",
        expiresAt: 61_000,
        scopes: ["r_ads", "rw_conversions"],
      },
    });
  });

  it.each([
    ["an array", ["refresh token is invalid, expired or revoked"]],
    ["an object", { toString: null }],
    ["a number", 400],
  ])(
    "treats a non-string error_description (%s) as absent, never as a rejected refresh token (#2470)",
    async (_label, description) => {
      const refusal = refreshLinkedInToken({
        clientId: "client",
        clientSecret: "secret",
        fetch: async () =>
          Response.json(
            { error: "invalid_request", error_description: description },
            { status: 400 }
          ),
        now: 1000,
        token: {
          accessToken: "token",
          expiresAt: 0,
          refreshToken: "refresh",
          scopes: ["r_ads"],
        },
      });
      await expect(refusal).rejects.toBeInstanceOf(LinkedInTokenRefreshError);
      await expect(refusal).rejects.toMatchObject({
        message: "LinkedIn token refresh failed: invalid_request",
        oauthError: "invalid_request",
        status: 400,
      });
    }
  );

  it("treats a non-string OAuth error as absent", async () => {
    await expect(
      refreshLinkedInToken({
        clientId: "client",
        clientSecret: "secret",
        fetch: async () =>
          Response.json({ error: ["invalid_grant"] }, { status: 400 }),
        now: 1000,
        token: {
          accessToken: "token",
          expiresAt: 0,
          refreshToken: "refresh",
          scopes: ["r_ads"],
        },
      })
    ).rejects.toMatchObject({
      message: "LinkedIn token refresh failed: HTTP 400",
      oauthError: undefined,
    });
  });

  it("normalizes stable reporting semantics while preserving raw evidence", () => {
    const report = normalizeLinkedInReport({
      currency: "USD",
      rows: [
        {
          clicks: 2,
          costInLocalCurrency: "4.50",
          dateRange: {
            start: { day: 1, month: 8, year: 2026 },
            end: { day: 1, month: 8, year: 2026 },
          },
          impressions: 10,
          oneClickLeads: 1,
          pivotValues: ["urn:li:sponsoredCampaign:1"],
        },
      ],
    });
    expect(report.totals).toStrictEqual({
      clicks: 2,
      impressions: 10,
      leads: 1,
      spend: 4.5,
    });
    expect(report.rows[0]?.raw.pivotValues).toStrictEqual([
      "urn:li:sponsoredCampaign:1",
    ]);
  });

  it("validates webhook, challenge, bounded backfill, and durable dedupe", async () => {
    expect(
      validateLinkedInLeadWebhookUrl("https://example.test/leads").protocol
    ).toBe("https:");
    await expect(
      buildLinkedInLeadChallengeResponse({
        applicationId: "app-1",
        challengeCode: "challenge",
        clientSecretForApplication: () => "secret",
      })
    ).resolves.toMatchObject({
      challengeCode: "challenge",
      challengeResponse: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(boundLinkedInLeadBackfill({ limit: 10 })).toStrictEqual({
      limit: 10,
    });
    const keys = new Map<string, "complete" | "in-progress">();
    let accepted = 0;
    const store = {
      claim: async (key: string) => {
        const state = keys.get(key);
        if (state) {
          return state;
        }
        keys.set(key, "in-progress");
        return "claimed" as const;
      },
      complete: async (key: string) => void keys.set(key, "complete"),
      release: async (key: string) => void keys.delete(key),
    };
    await expect(
      ingestLinkedInLeadNotification(
        { leadGenFormResponse: "lead-1", occurredAt: 100 },
        store,
        async () => {
          accepted += 1;
        }
      )
    ).resolves.toStrictEqual({
      accepted: true,
      duplicate: false,
      key: "linkedin:lead:urn:li:leadGenFormResponse:lead-1:100",
    });
    await expect(
      ingestLinkedInLeadNotification(
        { leadGenFormResponse: "lead-1", occurredAt: 100 },
        store,
        async () => {
          accepted += 1;
        }
      )
    ).resolves.toMatchObject({ duplicate: true });
    expect(accepted).toBe(1);
  });

  it("rejects raw or malformed conversion event identifiers", () => {
    expect(() =>
      validateLinkedInConversionEvent({
        conversion: "urn:lla:llaPartnerConversion:1",
        conversionHappenedAt: Date.now(),
        eventId: "event-1",
        user: {
          userIds: [{ idType: "SHA256_EMAIL", idValue: "raw@example.test" }],
        },
      })
    ).toThrow(/SHA-256/u);
  });
});
