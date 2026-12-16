import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  createGoogleServiceAccountAuthAdapter,
  GoogleServiceAccountAuthError,
} from "./oauth.js";
import type { GoogleAdsServiceAccountScope } from "./oauth.js";

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const ADWORDS_SCOPE = "https://www.googleapis.com/auth/adwords";
const CLIENT_EMAIL = "optimizer@synthetic-project.iam.gserviceaccount.com";

let keyJson: string;
let privateKeyPem: string;
let publicKey: CryptoKey;

const pemFromDer = (der: ArrayBuffer): string => {
  const base64 = btoa(String.fromCodePoint(...new Uint8Array(der)));
  const lines = base64.match(/.{1,64}/gu) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
};

const base64UrlDecode = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
};

const decodeSegment = (value: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64UrlDecode(value))) as Record<
    string,
    unknown
  >;

const tokenResponse = (token: string, expiresIn = 3600) =>
  Response.json({ access_token: token, expires_in: expiresIn });

const requestBody = (init: RequestInit | undefined) =>
  new URLSearchParams(String(init?.body));

describe(createGoogleServiceAccountAuthAdapter, () => {
  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      {
        hash: "SHA-256",
        modulusLength: 2048,
        name: "RSASSA-PKCS1-v1_5",
        publicExponent: new Uint8Array([1, 0, 1]),
      },
      true,
      ["sign", "verify"]
    );
    ({ publicKey } = pair);
    privateKeyPem = pemFromDer(
      await crypto.subtle.exportKey("pkcs8", pair.privateKey)
    );
    keyJson = JSON.stringify({
      client_email: CLIENT_EMAIL,
      private_key: privateKeyPem,
      private_key_id: "synthetic-key-id",
      type: "service_account",
    });
  });

  it("signs an RS256 JWT-bearer assertion scoped to Google Ads only", async () => {
    const nowMs = 1_750_000_000_123;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(tokenResponse("minted-token"));
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: fetchMock,
      keyJson,
      now: () => nowMs,
    });

    await expect(adapter.getAccessToken()).resolves.toBe("minted-token");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(TOKEN_ENDPOINT);
    expect(init?.method).toBe("POST");
    const body = requestBody(init);
    expect(body.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer"
    );
    const [header = "", claims = "", signature = ""] = (
      body.get("assertion") ?? ""
    ).split(".");
    expect(decodeSegment(header)).toStrictEqual({ alg: "RS256", typ: "JWT" });
    const issuedAt = Math.floor(nowMs / 1000);
    expect(decodeSegment(claims)).toStrictEqual({
      aud: TOKEN_ENDPOINT,
      exp: issuedAt + 3600,
      iat: issuedAt,
      iss: CLIENT_EMAIL,
      scope: ADWORDS_SCOPE,
    });
    await expect(
      crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        base64UrlDecode(signature),
        new TextEncoder().encode(`${header}.${claims}`)
      )
    ).resolves.toBeTruthy();
  });

  it("refuses any scope other than the Google Ads API", () => {
    expect(() =>
      createGoogleServiceAccountAuthAdapter({
        fetch: vi.fn<typeof fetch>(),
        keyJson,
        scope:
          "https://www.googleapis.com/auth/cloud-platform" as GoogleAdsServiceAccountScope,
      })
    ).toThrow("scoped to the Google Ads API only");
  });

  it("caches the token and refreshes it shortly before expiry", async () => {
    let now = 1_000_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse("first", 120))
      .mockResolvedValueOnce(tokenResponse("second", 120));
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: fetchMock,
      keyJson,
      now: () => now,
    });

    await expect(adapter.getAccessToken()).resolves.toBe("first");
    now += 59_000;
    await expect(adapter.getAccessToken()).resolves.toBe("first");
    expect(fetchMock).toHaveBeenCalledOnce();
    now += 1000;
    await expect(adapter.getAccessToken()).resolves.toBe("second");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one exchange among concurrent callers", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(tokenResponse("shared-token"));
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: fetchMock,
      keyJson,
    });

    await expect(
      Promise.all([
        adapter.getAccessToken(),
        adapter.getAccessToken(),
        adapter.getAccessToken(),
      ])
    ).resolves.toStrictEqual(["shared-token", "shared-token", "shared-token"]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["not JSON", "{not json"],
    ["an array", "[]"],
    ["missing client_email", JSON.stringify({ private_key: "x" })],
    [
      "missing private_key",
      JSON.stringify({ client_email: CLIENT_EMAIL, type: "service_account" }),
    ],
    [
      "a non-PEM private_key",
      JSON.stringify({
        client_email: CLIENT_EMAIL,
        private_key: "super-secret-not-a-pem",
      }),
    ],
  ])("refuses a malformed key (%s) before any request", (_label, value) => {
    const fetchMock = vi.fn<typeof fetch>();
    let captured: unknown;
    try {
      createGoogleServiceAccountAuthAdapter({
        fetch: fetchMock,
        keyJson: value,
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(GoogleServiceAccountAuthError);
    expect(captured).toMatchObject({ kind: "invalid-key" });
    expect(String((captured as Error).message)).not.toContain(
      "super-secret-not-a-pem"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses PEM framing around bytes that are not an RSA key without echoing them", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: fetchMock,
      keyJson: JSON.stringify({
        client_email: CLIENT_EMAIL,
        private_key:
          "-----BEGIN PRIVATE KEY-----\nc3ludGhldGljLW5vdC1hLWtleQ==\n-----END PRIVATE KEY-----",
      }),
    });

    const failure = adapter.getAccessToken();
    await expect(failure).rejects.toBeInstanceOf(GoogleServiceAccountAuthError);
    await expect(failure).rejects.toMatchObject({ kind: "invalid-key" });
    await expect(failure).rejects.not.toThrow("c3ludGhldGljLW5vdC1hLWtleQ");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never echoes the key, the assertion, or the token body in errors", async () => {
    let assertion = "";
    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      assertion = requestBody(init).get("assertion") ?? "";
      return Promise.resolve(
        Response.json(
          {
            error: "invalid_grant",
            error_description: `${assertion} ${privateKeyPem} ${CLIENT_EMAIL}`,
          },
          { headers: { "x-request-id": "request-1" }, status: 400 }
        )
      );
    });
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: fetchMock,
      keyJson,
    });

    let captured: unknown;
    try {
      await adapter.getAccessToken();
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(GoogleServiceAccountAuthError);
    expect(captured).toMatchObject({
      code: "invalid_grant",
      kind: "provider",
      providerRequestId: "request-1",
      status: 400,
    });
    const serialized = `${String(captured)} ${JSON.stringify(captured)} ${
      (captured as Error).stack ?? ""
    }`;
    expect(assertion.length).toBeGreaterThan(0);
    for (const secret of [
      assertion,
      assertion.split(".")[2] ?? "",
      privateKeyPem,
      privateKeyPem.split("\n")[1] ?? "",
      CLIENT_EMAIL,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("drops a provider error code that echoes a fragment of the key", async () => {
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ error: CLIENT_EMAIL.split("@")[0] }, { status: 400 })
        ),
      keyJson,
    });

    const failure = adapter.getAccessToken();
    await expect(failure).rejects.toMatchObject({
      code: undefined,
      kind: "provider",
      status: 400,
    });
  });

  it("does not surface a token-endpoint body that lacks a usable token", async () => {
    const adapter = createGoogleServiceAccountAuthAdapter({
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ access_token: "leaky-token" })),
      keyJson,
    });

    const failure = adapter.getAccessToken();
    await expect(failure).rejects.toMatchObject({ kind: "invalid-response" });
    await expect(failure).rejects.not.toThrow("leaky-token");
  });
});
