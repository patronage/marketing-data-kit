import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { adsSyncAccountsSchema } from "../../instance.js";
import {
  providerManifest,
  sourceConfigForReporting,
  validateCatalogForReporting,
} from "../../providers.js";

/** The image the provider compatibility reference describes (#2514). */
const IMAGE_PIN =
  "airbyte/source-linkedin-ads:6.2.13@sha256:88ad3f97231f3e009e298f74e71e9ec913100a8b868f35a2e868ad431347564f";

const manifest = providerManifest("linkedin_ads");

const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), "utf-8"));

describe("the LinkedIn Ads manifest", () => {
  it("pins the image the compatibility entry describes", () => {
    expect(manifest.runner.sourceImage).toBe(IMAGE_PIN);
    expect(readJson("./compatibility.json")).toMatchObject({
      imagePin: IMAGE_PIN,
    });
  });

  it("ships a catalog with no reporting drift", () => {
    expect(
      validateCatalogForReporting(
        "linkedin_ads",
        manifest.streams.configuredCatalog
      )
    ).toStrictEqual([]);
  });

  it("is admitted with the catalog it syncs", () => {
    expect(readJson("./fixtures/admission/catalog.json")).toStrictEqual(
      structuredClone(manifest.streams.configuredCatalog)
    );
  });

  it("requests analytics metrics through the catalog schema alone", () => {
    const analytics = manifest.streams.configuredCatalog.streams.find(
      ({ stream }) => stream.name === "ad_campaign_analytics"
    );
    const properties = Object.keys(
      (analytics?.stream.json_schema.properties as object | undefined) ?? {}
    );
    expect(properties).toContain("costInLocalCurrency");
    // approximateMemberReach is not offered at DAILY granularity.
    expect(properties).not.toContain("approximateMemberReach");
  });

  it("moves only the start date for a reporting window", () => {
    expect(
      sourceConfigForReporting(
        "linkedin_ads",
        { account_ids: [9_000_000_001], start_date: "2026-01-01" },
        manifest.streams.configuredCatalog,
        { endDate: "2026-03-01", startDate: "2026-02-01" }
      )
    ).toStrictEqual({ account_ids: [9_000_000_001], start_date: "2026-02-01" });
  });
});

describe("a LinkedIn Ads account snapshot", () => {
  const existing = {
    google_ads: ["1234567890"],
    google_search_console: ["sc-domain:example.org"],
    meta_ads: ["1234567890"],
  };

  it("stays optional, so a descriptor written before LinkedIn still parses", () => {
    expect(adsSyncAccountsSchema.safeParse(existing).success).toBeTruthy();
  });

  it("accepts a bare account id or a sponsoredAccount URN", () => {
    expect(
      adsSyncAccountsSchema.safeParse({
        ...existing,
        linkedin_ads: ["9000000001", "urn:li:sponsoredAccount:9000000002"],
      }).success
    ).toBeTruthy();
    expect(
      adsSyncAccountsSchema.safeParse({
        ...existing,
        linkedin_ads: ["act_9000000001"],
      }).success
    ).toBeFalsy();
  });
});
