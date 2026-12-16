import { describe, expect, it, vi } from "vitest";

import type { RunDispatcher } from "./run-dispatcher.js";
import worker from "./worker.js";

// The generated Container classes extend `@cloudflare/containers`, which
// only loads in the Workers runtime. Standing in for the base class keeps the
// test independent of how many classes the Provider Set generates.
vi.mock(import("@cloudflare/containers"), () => ({
  Container: Object as never,
  getContainer: vi.fn<() => never>(),
}));
vi.mock(import("./run-dispatcher.js"), () => ({
  RunDispatcher: vi.fn<() => void>() as unknown as typeof RunDispatcher,
}));

describe("reference deployment public HTTP surface", () => {
  it("keeps root discovery useful without disclosing the configured connection", async () => {
    const response = await worker.fetch(
      new Request("https://ads-sync.example.invalid/"),
      {} as never
    );
    const body = await response.json<Record<string, unknown>>();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      providers: expect.any(Array),
      routes: expect.arrayContaining(["GET /health", "GET /runs"]),
      service: "ads-sync-reference-deployment",
    });
    expect(body).not.toHaveProperty("connection");
    expect(JSON.stringify(body)).not.toContain("google_search_console_default");
  });

  it("keeps the unauthenticated health response connection-neutral", async () => {
    const response = await worker.fetch(
      new Request("https://ads-sync.example.invalid/health"),
      {} as never
    );

    await expect(response.json()).resolves.toStrictEqual({
      ok: true,
      service: "ads-sync-reference-deployment",
    });
  });
});

const BASE = "https://ads-sync.example.invalid";

/**
 * The Worker loaded against a set without Meta Ads, which the package still
 * registers. Search Console stays, because the deployment's one connection
 * names it.
 */
const narrowedWorker = async () => {
  vi.resetModules();
  vi.doMock(import("../provider-set.js"), async (importOriginal) => ({
    ...(await importOriginal()),
    providerSet: ["google_ads", "google_search_console"] as never,
  }));
  const { default: narrowed } = await import("./worker.js");
  vi.doUnmock(import("../provider-set.js"));
  return narrowed;
};

describe("with a Provider Set narrower than the package registry", () => {
  it("lists only the set's providers at the root", async () => {
    const narrowed = await narrowedWorker();
    const response = await narrowed.fetch(
      new Request(`${BASE}/`) as Parameters<typeof worker.fetch>[0],
      {} as never
    );

    await expect(response.json()).resolves.toMatchObject({
      providers: [
        { displayName: "Google Ads", provider: "google_ads" },
        {
          displayName: "Google Search Console",
          provider: "google_search_console",
        },
      ],
    });
  });
});
