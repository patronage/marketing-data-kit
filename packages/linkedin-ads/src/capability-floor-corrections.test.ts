import { describe, expect, it, vi } from "vitest";

import {
  backfillLinkedInLeads,
  buildLinkedInLeadChallengeResponse,
  buildLinkedInLifecyclePlan,
  createLinkedInAdsClient,
  executeLinkedInGuardedWrite,
  ingestLinkedInLeadNotification,
  isLinkedInLifecycleSnapshotMatching,
  LinkedInAdsApiError,
  normalizeLinkedInReport,
  refreshLinkedInToken,
  validateLinkedInConversionEvent,
  validateLinkedInConversionRule,
  verifyLinkedInLeadSignature,
} from "./index.js";
import type { LinkedInLeadSyncStore } from "./index.js";

const createStore = (): LinkedInLeadSyncStore => {
  const states = new Map<string, "complete" | "in-progress">();
  return {
    claim: async (key) => {
      const state = states.get(key);
      if (state) {
        return state;
      }
      states.set(key, "in-progress");
      return "claimed";
    },
    complete: async (key) => void states.set(key, "complete"),
    release: async (key) => void states.delete(key),
  };
};

const resolveSecret = (applicationId?: string) =>
  applicationId === "app-1" ? "secret" : undefined;

describe("LinkedIn capability-floor corrections", () => {
  it("authenticates challenge and raw webhook bodies with application secrets", async () => {
    await expect(
      buildLinkedInLeadChallengeResponse({
        applicationId: "app-1",
        challengeCode: "challenge",
        clientSecretForApplication: resolveSecret,
      })
    ).resolves.toStrictEqual({
      challengeCode: "challenge",
      challengeResponse:
        "a1e505e96c6aa1ece082bb9efb06c80f12913d217a7ac2b08b347630787d1da0",
    });

    const rawBody =
      '{"applicationId":"app-1","leadGenFormResponse":"urn:li:leadGenFormResponse:1"}';
    await expect(
      verifyLinkedInLeadSignature({
        applicationId: "app-1",
        clientSecretForApplication: resolveSecret,
        rawBody,
        signature:
          "536edd68970d158ce097bddb4367d9f5098029136a73ec64a714b0cc26b94e92",
      })
    ).resolves.toBeTruthy();
    await expect(
      buildLinkedInLeadChallengeResponse({
        challengeCode: "challenge",
        clientSecretForApplication: (applicationId) =>
          applicationId === undefined ? "secret" : undefined,
      })
    ).resolves.toMatchObject({
      challengeCode: "challenge",
      challengeResponse: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    await expect(
      verifyLinkedInLeadSignature({
        applicationId: "app-1",
        clientSecretForApplication: resolveSecret,
        rawBody: `${rawBody} `,
        signature:
          "536edd68970d158ce097bddb4367d9f5098029136a73ec64a714b0cc26b94e92",
      })
    ).resolves.toBeFalsy();

    await expect(
      verifyLinkedInLeadSignature({
        clientSecretForApplication: (applicationId) =>
          applicationId === undefined ? "secret" : undefined,
        rawBody,
        signature:
          "536edd68970d158ce097bddb4367d9f5098029136a73ec64a714b0cc26b94e92",
      })
    ).resolves.toBeTruthy();
  });

  it("releases failed lead claims and atomically suppresses concurrent delivery", async () => {
    const store = createStore();
    const notification = {
      leadAction: "CREATED",
      leadGenFormResponse: "lead-1",
      occurredAt: 100,
    };
    await expect(
      ingestLinkedInLeadNotification(notification, store, async () => {
        throw new Error("durable handler failed");
      })
    ).rejects.toThrow("durable handler failed");
    await expect(
      ingestLinkedInLeadNotification(notification, store, async () => {})
    ).resolves.toMatchObject({ accepted: true });

    // oxlint-disable-next-line unicorn/consistent-function-scoping -- the deferred callback is replaced by the promise executor below.
    let releaseFirst: () => void = () => {
      throw new Error("First handler was not started.");
    };
    // oxlint-disable-next-line promise/avoid-new -- the deferred keeps the first handler in progress while the concurrent claim is asserted.
    const firstHandler = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = ingestLinkedInLeadNotification(
      {
        leadAction: "CREATED",
        leadGenFormResponse: "lead-2",
        occurredAt: 200,
      },
      store,
      async () => void (await firstHandler)
    );
    await expect(
      ingestLinkedInLeadNotification(
        {
          leadAction: "CREATED",
          leadGenFormResponse: "lead-2",
          occurredAt: 200,
        },
        store,
        async () => {}
      )
    ).resolves.toMatchObject({ duplicate: true });
    releaseFirst();
    await expect(first).resolves.toMatchObject({ accepted: true });

    await expect(
      ingestLinkedInLeadNotification(
        {
          leadAction: "DELETED",
          leadGenFormResponse: "lead-2",
          occurredAt: 300,
        },
        store,
        async () => {}
      )
    ).resolves.toMatchObject({ accepted: true, duplicate: false });

    await expect(
      ingestLinkedInLeadNotification(
        {
          leadAction: "CREATED",
          leadGenFormResponse: "lead-2",
          occurredAt: 400,
        },
        store,
        async () => {}
      )
    ).resolves.toMatchObject({ accepted: true, duplicate: false });
  });

  it("sends documented conversion rule, association, and event shapes", async () => {
    const requests: { body?: string; method?: string; url: string }[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      requests.push({
        body: typeof init?.body === "string" ? init.body : undefined,
        method: init?.method,
        url: String(url),
      });
      return init?.method === "POST" && String(url).includes("/conversions")
        ? Response.json({ id: "1" })
        : new Response(null, { status: 204 });
    });
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "123",
      fetch: fetchMock,
      now: () => 1_800_000_000_000,
    });
    await client.createConversionRule({
      account: "urn:li:sponsoredAccount:123",
      attributionType: "LAST_TOUCH_BY_CAMPAIGN",
      name: "Donation",
      postClickAttributionWindowSize: 30,
      type: "DONATE",
      viewThroughAttributionWindowSize: 7,
    });
    await client.associateCampaignConversion({
      campaign: "urn:li:sponsoredCampaign:1",
      conversion: "urn:lla:llaPartnerConversion:2",
    });
    await client.sendConversionEvents([
      {
        conversion: "urn:lla:llaPartnerConversion:2",
        conversionHappenedAt: 1_799_000_000_000,
        eventId: "event-1",
        user: {
          userIds: [{ idType: "SHA256_EMAIL", idValue: "a".repeat(64) }],
        },
      },
    ]);

    expect(requests[0]?.url).not.toContain("autoAssociationType");
    expect(requests[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(requests[1]?.body ?? "null")).toStrictEqual({
      campaign: "urn:li:sponsoredCampaign:1",
      conversion: "urn:lla:llaPartnerConversion:2",
    });
    expect(requests[1]?.url).toContain(
      "/rest/campaignConversions/(campaign:urn%3Ali%3AsponsoredCampaign%3A1,conversion:urn%3Alla%3AllaPartnerConversion%3A2)"
    );
    expect(JSON.parse(requests[2]?.body ?? "null")).toStrictEqual({
      conversion: "urn:lla:llaPartnerConversion:2",
      conversionHappenedAt: 1_799_000_000_000,
      eventId: "event-1",
      user: {
        userIds: [{ idType: "SHA256_EMAIL", idValue: "a".repeat(64) }],
      },
    });
  });

  it("preserves creative URNs for update, status, and delete", async () => {
    const requests: { headers?: HeadersInit; method?: string; url: string }[] =
      [];
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "123",
      fetch: vi.fn<typeof fetch>(async (url, init) => {
        requests.push({
          headers: init?.headers,
          method: init?.method,
          url: String(url),
        });
        return new Response(null, { status: 204 });
      }),
    });
    const urn = "urn:li:sponsoredCreative:456";
    await client.updateCreative(urn, { name: "Updated" });
    await client.setCreativeStatus(urn, "PAUSED");
    await client.deleteCreative(urn);
    for (const request of requests) {
      expect(request.url).toContain(
        "/creatives/urn%3Ali%3AsponsoredCreative%3A456"
      );
    }
    expect(requests[2]).toMatchObject({ method: "DELETE" });
    expect(requests[2]?.headers).toMatchObject({ "X-RestLi-Method": "DELETE" });
  });

  it("deduplicates a bare backfill response after its webhook URN", async () => {
    const store = createStore();
    await ingestLinkedInLeadNotification(
      {
        leadAction: "CREATED",
        leadGenFormResponse: "urn:li:leadGenFormResponse:1",
        occurredAt: 500,
      },
      store,
      async () => {}
    );
    const result = await backfillLinkedInLeads({
      client: {
        getLeadFormResponses: async () => ({
          leads: [
            {
              id: "1",
              submittedAt: 500,
            },
          ],
          total: 1,
        }),
      },
      leadType: "SPONSORED",
      limit: 1,
      onAccepted: async () => {},
      owner: { sponsoredAccount: "urn:li:sponsoredAccount:123" },
      store,
    });
    expect(result).toStrictEqual({
      accepted: 0,
      duplicates: 1,
      exhausted: true,
      fetched: 1,
    });
  });

  it("deduplicates a webhook URN after its bare backfill response", async () => {
    const store = createStore();
    const result = await backfillLinkedInLeads({
      client: {
        getLeadFormResponses: async () => ({
          leads: [
            {
              id: "1",
              submittedAt: 500,
            },
          ],
          total: 1,
        }),
      },
      leadType: "SPONSORED",
      limit: 1,
      onAccepted: async () => {},
      owner: { sponsoredAccount: "urn:li:sponsoredAccount:123" },
      store,
    });
    expect(result).toStrictEqual({
      accepted: 1,
      duplicates: 0,
      exhausted: true,
      fetched: 1,
    });
    await expect(
      ingestLinkedInLeadNotification(
        {
          leadAction: "CREATED",
          leadGenFormResponse: "urn:li:leadGenFormResponse:1",
          occurredAt: 500,
        },
        store,
        async () => {}
      )
    ).resolves.toMatchObject({
      accepted: false,
      duplicate: true,
    });
  });

  it("retains validated pagination through raw and normalized reports", async () => {
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "123",
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          elements: [{ clicks: 1 }],
          paging: { count: 1, start: 5, total: 10 },
        })
      ),
    });
    const page = await client.getAnalytics({
      count: 1,
      pivot: "CAMPAIGN",
      since: { day: 1, month: 1, year: 2026 },
      start: 5,
      until: { day: 2, month: 1, year: 2026 },
    });
    expect(page.paging).toMatchObject({ nextStart: 6, start: 5, total: 10 });
    expect(
      normalizeLinkedInReport({
        currency: "USD",
        paging: page.paging,
        rows: page.rows,
      }).pagination
    ).toStrictEqual(page.paging);
  });

  it("rethrows deterministic writes and preserves reconciliation failures", async () => {
    const plan = buildLinkedInLifecyclePlan({
      input: { name: "Updated" },
      kind: "campaign",
      operation: "update",
      resourceId: "1",
    });
    await expect(
      executeLinkedInGuardedWrite({
        execute: async () => {
          throw new LinkedInAdsApiError(400, { message: "invalid" });
        },
        plan,
        reconcile: async () => {},
      })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      executeLinkedInGuardedWrite({
        execute: async () => {
          throw new TypeError("Cannot read properties of undefined");
        },
        plan,
        reconcile: async () => {},
      })
    ).rejects.toThrow("Cannot read properties of undefined");
    await expect(
      executeLinkedInGuardedWrite({
        execute: async () => {
          throw new TypeError("fetch failed");
        },
        plan,
        reconcile: async () => {
          throw new Error("reconcile failed");
        },
      })
    ).resolves.toMatchObject({
      error: expect.any(TypeError),
      reconciliationError: expect.any(Error),
      status: "ambiguous",
    });
  });

  it("returns current tokens until the refresh window", async () => {
    await expect(
      refreshLinkedInToken({
        clientId: "client",
        clientSecret: "secret",
        now: 1000,
        refreshSkewMs: 500,
        token: { accessToken: "token", expiresAt: 2000, scopes: ["r_ads"] },
      })
    ).resolves.toMatchObject({ status: "current" });
  });

  it("validates and reconciles asset plans against asset snapshots", () => {
    const plan = buildLinkedInLifecyclePlan({
      input: {
        bytes: new Uint8Array([1, 2, 3]),
        contentType: "image/png",
      },
      kind: "asset",
      operation: "upload",
      resourceId: "urn:li:image:expected",
    });
    expect(
      isLinkedInLifecycleSnapshotMatching(plan, {
        asset: {
          id: "urn:li:image:expected",
          status: "AVAILABLE",
        },
      })
    ).toBeTruthy();
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: {
          bytes: new Uint8Array(),
          contentType: "image/png",
        },
        kind: "asset",
        operation: "upload",
        resourceId: "urn:li:image:expected",
      })
    ).toThrow("bytes must not be empty");
    expect(
      isLinkedInLifecycleSnapshotMatching(plan, {
        asset: {
          id: "urn:li:image:stale",
          status: "AVAILABLE",
        },
      })
    ).toBeFalsy();
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: {
          bytes: new Uint8Array([1]),
          contentType: "image/png",
        },
        kind: "asset",
        operation: "upload",
        resourceId: "",
      })
    ).toThrow("resource ID");
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: { name: "" },
        kind: "campaign-group",
        operation: "create",
      })
    ).toThrow("name must not be empty");
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: {},
        kind: "creative",
        operation: "status",
        resourceId: "urn:li:sponsoredCreative:1",
      } as unknown as Parameters<typeof buildLinkedInLifecyclePlan>[0])
    ).toThrow("non-empty input payload");
    expect(() =>
      buildLinkedInLifecyclePlan({
        kind: "creative",
        operation: "delete",
      } as unknown as Parameters<typeof buildLinkedInLifecyclePlan>[0])
    ).toThrow("resource ID");
  });

  it("prepares an identified asset before the guarded upload write", async () => {
    const requests: { body?: BodyInit | null; method?: string; url: string }[] =
      [];
    const client = createLinkedInAdsClient({
      accessToken: "token",
      adAccountId: "123",
      fetch: vi.fn<typeof fetch>(async (url, init) => {
        requests.push({
          body: init?.body,
          method: init?.method,
          url: String(url),
        });
        return String(url).includes("initializeUpload")
          ? Response.json({
              value: {
                uploadInstructions: {
                  image: "urn:li:image:prepared",
                  uploadUrl: "https://upload.example.test/image",
                },
              },
            })
          : new Response(null, { status: 201 });
      }),
    });
    const input = {
      bytes: new Uint8Array([1, 2, 3]),
      contentType: "image/png" as const,
    };
    const receipt = await client.prepareImageUpload(input);
    expect(receipt).toMatchObject({
      contentLength: 3,
      contentSha256:
        "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
      imageUrn: "urn:li:image:prepared",
      owner: "urn:li:sponsoredAccount:123",
    });
    const plan = buildLinkedInLifecyclePlan({
      input,
      kind: "asset",
      operation: "upload",
      resourceId: receipt.imageUrn,
    });
    const upload = client.uploadPreparedImage(receipt, input);
    input.bytes[0] = 9;
    await expect(upload).resolves.toBe(receipt.imageUrn);
    expect(requests).toHaveLength(2);
    expect([...new Uint8Array(requests[1]?.body as ArrayBuffer)]).toStrictEqual(
      [1, 2, 3]
    );
    expect(
      isLinkedInLifecycleSnapshotMatching(plan, {
        asset: { id: receipt.imageUrn, status: "PROCESSING" },
      })
    ).toBeTruthy();
  });

  it("rejects unsupported conversion identifiers, stale events, and rule windows", () => {
    const now = 1_800_000_000_000;
    expect(() =>
      validateLinkedInConversionEvent(
        {
          conversion: "urn:lla:llaPartnerConversion:2",
          conversionHappenedAt: now - 91 * 24 * 60 * 60 * 1000,
          eventId: "stale-event",
          user: {
            userIds: [{ idType: "SHA256_EMAIL", idValue: "a".repeat(64) }],
          },
        },
        { now }
      )
    ).toThrow("timestamp");
    expect(() =>
      validateLinkedInConversionEvent(
        {
          conversion: "urn:lla:llaPartnerConversion:2",
          conversionHappenedAt: now,
          eventId: "unsupported-id",
          user: {
            userIds: [
              {
                idType: "SHA256_PHONE",
                idValue: "a".repeat(64),
              },
            ],
          },
        } as unknown as Parameters<typeof validateLinkedInConversionEvent>[0],
        { now }
      )
    ).toThrow("unsupported");
    expect(() =>
      validateLinkedInConversionRule({
        account: "urn:li:sponsoredAccount:123",
        attributionType: "LAST_TOUCH_BY_CAMPAIGN",
        name: "Donation",
        postClickAttributionWindowSize: 0,
        type: "DONATE",
        viewThroughAttributionWindowSize: 7,
      })
    ).toThrow("attribution window");
    expect(() =>
      validateLinkedInConversionRule({
        account: "urn:li:sponsoredAccount:123",
        attributionType: "LAST_TOUCH_BY_CAMPAIGN",
        name: "Donation",
        postClickAttributionWindowSize: 365,
        type: "DONATE",
        viewThroughAttributionWindowSize: 7,
      })
    ).toThrow("attribution window");
  });

  it("accepts current qualified-lead conversion types and rejects near misses", () => {
    for (const type of [
      "MARKETING_QUALIFIED_LEAD",
      "SALES_QUALIFIED_LEAD",
    ] as const) {
      expect(
        validateLinkedInConversionRule({
          account: "urn:li:sponsoredAccount:123",
          attributionType: "LAST_TOUCH_BY_CAMPAIGN",
          name: type,
          postClickAttributionWindowSize: 30,
          type,
          viewThroughAttributionWindowSize: 7,
        }).type
      ).toBe(type);
    }
    expect(() =>
      validateLinkedInConversionRule({
        account: "urn:li:sponsoredAccount:123",
        attributionType: "LAST_TOUCH_BY_CAMPAIGN",
        name: "Near miss",
        postClickAttributionWindowSize: 30,
        type: "MARKETING_QUALIFIED" as never,
        viewThroughAttributionWindowSize: 7,
      })
    ).toThrow("type is invalid");
  });

  it("enforces operation-specific campaign-group writable statuses", () => {
    expect(
      buildLinkedInLifecyclePlan({
        input: { name: "Draft", status: "DRAFT" },
        kind: "campaign-group",
        operation: "create",
      })
    ).toMatchObject({ input: { status: "DRAFT" } });
    expect(
      buildLinkedInLifecyclePlan({
        input: { status: "PENDING_DELETION" },
        kind: "campaign-group",
        operation: "update",
        resourceId: "123",
      })
    ).toMatchObject({ input: { status: "PENDING_DELETION" } });
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: { name: "Invalid", status: "COMPLETED" },
        kind: "campaign-group",
        operation: "create",
      } as unknown as Parameters<typeof buildLinkedInLifecyclePlan>[0])
    ).toThrow("campaign-group create status is invalid");
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: { name: "Invalid", status: "PENDING_DELETION" },
        kind: "campaign-group",
        operation: "create",
      } as unknown as Parameters<typeof buildLinkedInLifecyclePlan>[0])
    ).toThrow("campaign-group create status is invalid");
    expect(() =>
      buildLinkedInLifecyclePlan({
        input: { status: "COMPLETED" },
        kind: "campaign-group",
        operation: "update",
        resourceId: "123",
      } as unknown as Parameters<typeof buildLinkedInLifecyclePlan>[0])
    ).toThrow("campaign-group update status is invalid");
  });
});
