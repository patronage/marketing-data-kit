/**
 * The service-account access-token exchange.
 *
 * The exchange exists so a run gets less authority than the key: one bounded,
 * read-only token instead of a signer that works for every scope the account
 * holds. These tests pin that bound.
 */
import { describe, expect, it, vi } from "vitest";

import {
  GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE,
  mintGoogleServiceAccountAccessToken,
  parseGoogleServiceAccountKey,
} from "./google-service-account.js";

/** A throwaway RSA key, generated for this test and used nowhere else. */
const { privateKey } = await crypto.subtle.generateKey(
  {
    hash: "SHA-256",
    modulusLength: 2048,
    name: "RSASSA-PKCS1-v1_5",
    publicExponent: new Uint8Array([1, 0, 1]),
  },
  true,
  ["sign", "verify"]
);

const pem = async () => {
  const der = await crypto.subtle.exportKey("pkcs8", privateKey);
  const bytes = new Uint8Array(der);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----\n`;
};

/** Returns the Error a rejection carried, so a test can assert what it omits. */
const captureRejection = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
};

const SERVICE_ACCOUNT_EMAIL = "automation@example.iam.gserviceaccount.invalid";

const keyJson = async () =>
  JSON.stringify({
    client_email: SERVICE_ACCOUNT_EMAIL,
    private_key: await pem(),
  });

const decodeClaim = (assertion: string) =>
  JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(
        atob(
          (assertion.split(".")[1] ?? "")
            .replaceAll("-", "+")
            .replaceAll("_", "/")
        ),
        (character) => character.codePointAt(0) ?? 0
      )
    )
  ) as Record<string, unknown>;

describe(mintGoogleServiceAccountAccessToken, () => {
  it("asks only for read-only Search Console", async () => {
    // The scope is not a parameter. A caller that could widen it could mint a
    // token for everything the service account holds.
    const bodies: string[] = [];
    const fetcher = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response>
    >((_url, init) => {
      bodies.push(String(init?.body));
      return Promise.resolve(
        Response.json({ access_token: "bounded" }, { status: 200 })
      );
    });

    await expect(
      mintGoogleServiceAccountAccessToken(await keyJson(), {
        fetch: fetcher as unknown as typeof fetch,
        now: () => new Date("2026-08-30T00:00:00.000Z"),
      })
    ).resolves.toBe("bounded");

    const assertion = new URLSearchParams(bodies[0]).get("assertion") ?? "";
    expect(decodeClaim(assertion).scope).toBe(
      GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE
    );
    expect(GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE).toBe(
      "https://www.googleapis.com/auth/webmasters.readonly"
    );
  });

  it("fails without naming the document when the key is malformed", async () => {
    const document = '{"client_email":"a@b.invalid"}';
    const refusal = await captureRejection(
      mintGoogleServiceAccountAccessToken(document)
    );

    expect(refusal.message).toMatch(/states a private_key/u);
    // The point of this test is the absence: a refusal names what is missing
    // and never echoes the document or the identity it carries.
    expect(refusal.message).not.toContain(document);
    expect(refusal.message).not.toContain("client_email");
    expect(refusal.message).not.toContain("a@b.invalid");
  });

  it("reports the exchange failure without the assertion", async () => {
    const fetcher = vi.fn<() => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({ error_description: "invalid_grant" }, { status: 400 })
      )
    );

    const failure = await captureRejection(
      mintGoogleServiceAccountAccessToken(await keyJson(), {
        fetch: fetcher as unknown as typeof fetch,
      })
    );

    expect(failure.message).toMatch(
      /token exchange failed \(400\): invalid_grant/u
    );
    // The assertion is a bearer credential for the whole scope. A failed
    // exchange reports Google's answer and never the token it sent.
    const assertion = new URLSearchParams(
      String(
        (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body
      )
    ).get("assertion");
    expect(assertion).toBeTruthy();
    expect(failure.message).not.toContain(assertion);
    expect(failure.message).not.toContain(SERVICE_ACCOUNT_EMAIL);
  });
});

describe(parseGoogleServiceAccountKey, () => {
  it("refuses a document that is not JSON", () => {
    expect(() => parseGoogleServiceAccountKey("not json")).toThrow(
      /is a JSON document/u
    );
  });

  it("refuses a key with no client email", () => {
    expect(() => parseGoogleServiceAccountKey('{"private_key":"x"}')).toThrow(
      /states a client_email/u
    );
  });
});
