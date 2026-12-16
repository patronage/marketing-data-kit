import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { adsSyncAccountsSchema } from "../../instance.js";
import {
  providerManifest,
  sourceConfigForReporting,
  validateCatalogForReporting,
} from "../../providers.js";

/** The image the provider compatibility reference describes. */
const IMAGE_PIN =
  "airbyte/source-tiktok-marketing:5.4.1@sha256:b62e44b712e54da14b3451c142605f8494046add49cd5e908c35deec01d4d23b";

const manifest = providerManifest("tiktok_ads");

const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), "utf-8"));

describe("the TikTok Ads manifest", () => {
  it("pins the image the compatibility entry describes", () => {
    expect(manifest.runner.sourceImage).toBe(IMAGE_PIN);
    expect(readJson("./compatibility.json")).toMatchObject({
      imagePin: IMAGE_PIN,
    });
  });

  it("ships a catalog with no reporting drift", () => {
    expect(
      validateCatalogForReporting(
        "tiktok_ads",
        manifest.streams.configuredCatalog
      )
    ).toStrictEqual([]);
  });

  it("is admitted with the catalog it syncs", () => {
    expect(readJson("./fixtures/admission/catalog.json")).toStrictEqual(
      structuredClone(manifest.streams.configuredCatalog)
    );
  });

  it("places every credential role under credentials", () => {
    expect(
      manifest.credentials.roles.map(({ placement, role, scope }) => [
        role,
        scope,
        placement.join("."),
      ])
    ).toStrictEqual([
      ["oauth_client_id", "global", "credentials.app_id"],
      ["oauth_client_secret", "global", "credentials.secret"],
      ["access_token", "client", "credentials.access_token"],
    ]);
  });

  it("moves both ends of a reporting window, with an inclusive end", () => {
    expect(
      sourceConfigForReporting(
        "tiktok_ads",
        {
          credentials: { advertiser_id: "7000000000000000001" },
          start_date: "2026-01-01",
        },
        manifest.streams.configuredCatalog,
        { endDate: "2026-03-01", startDate: "2026-02-01" }
      )
    ).toStrictEqual({
      credentials: { advertiser_id: "7000000000000000001" },
      end_date: "2026-02-28",
      start_date: "2026-02-01",
    });
  });
});

describe("a TikTok Ads account snapshot", () => {
  const existing = {
    google_ads: ["1234567890"],
    google_search_console: ["sc-domain:example.org"],
    meta_ads: ["1234567890"],
  };

  it("stays optional, so a descriptor written before TikTok still parses", () => {
    expect(adsSyncAccountsSchema.safeParse(existing).success).toBeTruthy();
  });

  it("accepts a numeric advertiser id longer than a safe integer", () => {
    expect(
      adsSyncAccountsSchema.safeParse({
        ...existing,
        tiktok_ads: ["7000000000000000001"],
      }).success
    ).toBeTruthy();
    expect(
      adsSyncAccountsSchema.safeParse({
        ...existing,
        tiktok_ads: ["act_7000000000000000001"],
      }).success
    ).toBeFalsy();
  });
});
