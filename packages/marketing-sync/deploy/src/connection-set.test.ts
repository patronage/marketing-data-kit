import { describe, expect, it, vi } from "vitest";

import { adsSyncConfig } from "../ads-sync.config.js";
import { providerSet } from "../provider-set.js";
import {
  assertConnectionsInProviderSet,
  connectionSetProblems,
} from "./connection-set.js";

const searchConsole = {
  connectionId: "google_search_console_default",
  provider: "google_search_console",
  sourceConfigSecret: "GOOGLE_SEARCH_CONSOLE_SOURCE_CONFIG_JSON",
  stateSecret: "GOOGLE_SEARCH_CONSOLE_SOURCE_STATE_JSON",
};

describe("connections and the Provider Set", () => {
  it("accept today's Search Console connection", () => {
    expect(
      connectionSetProblems(adsSyncConfig.connections, providerSet)
    ).toStrictEqual([]);
  });

  it("refuse a connection to a provider outside the set", () => {
    expect(
      connectionSetProblems([searchConsole], ["google_ads", "meta_ads"])
    ).toStrictEqual([
      "connection google_search_console_default names google_search_console, which is not in this deployment's Provider Set (google_ads, meta_ads)",
    ]);
  });

  it("accept a provider the set names by an image variant", () => {
    expect(
      connectionSetProblems(
        [searchConsole],
        [{ imageVariant: "access-token", provider: "google_search_console" }]
      )
    ).toStrictEqual([]);
  });

  it("refuse secret names that are not the provider's own", () => {
    expect(
      connectionSetProblems(
        [
          {
            ...searchConsole,
            sourceConfigSecret: "META_ADS_SOURCE_CONFIG_JSON",
            stateSecret: "ADS_SYNC_RUNNER_TOKEN",
          },
        ],
        providerSet
      )
    ).toStrictEqual([
      "connection google_search_console_default names source-config secret META_ADS_SOURCE_CONFIG_JSON, but google_search_console's is GOOGLE_SEARCH_CONSOLE_SOURCE_CONFIG_JSON",
      "connection google_search_console_default names state secret ADS_SYNC_RUNNER_TOKEN, but google_search_console's is GOOGLE_SEARCH_CONSOLE_SOURCE_STATE_JSON",
    ]);
    expect(() =>
      assertConnectionsInProviderSet(
        [{ ...searchConsole, sourceConfigSecret: "OTHER" }],
        providerSet
      )
    ).toThrow(/ads-sync.config.ts does not match provider-set.ts/u);
  });

  it("stop the Worker from loading a connection outside the set", async () => {
    vi.resetModules();
    vi.doMock(import("@cloudflare/containers"), () => ({
      Container: Object as never,
      getContainer: vi.fn<() => never>(),
    }));
    vi.doMock(import("../provider-set.js"), async (importOriginal) => ({
      ...(await importOriginal()),
      // A set without Search Console, the one connection's provider.
      providerSet: ["google_ads", "meta_ads"] as never,
    }));

    await expect(import("./run-context.js")).rejects.toThrow(
      /google_search_console, which is not in this deployment's Provider Set/u
    );
    vi.doUnmock(import("../provider-set.js"));
  });
});
