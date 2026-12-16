import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { adsSyncAccountsSchema } from "../../instance.js";
import {
  providerManifest,
  sourceConfigForReporting,
  validateCatalogForReporting,
} from "../../providers.js";

/** The image the provider compatibility reference describes (#2516). */
const IMAGE_PIN =
  "airbyte/source-bing-ads:3.0.26@sha256:4da3bb08a90fe9ce0b5630e3b120e26e75c51c1c0a45a3139800df3c0bb90031";

const manifest = providerManifest("microsoft_ads");

const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), "utf-8"));

describe("the Microsoft Ads manifest", () => {
  it("pins the image the compatibility entry describes", () => {
    expect(manifest.runner.sourceImage).toBe(IMAGE_PIN);
    expect(readJson("./compatibility.json")).toMatchObject({
      imagePin: IMAGE_PIN,
      status: {
        link: "https://github.com/patronage/paitronage/issues/2499",
        text: "static admission; live run pending. The refresh token rotates on use and Ads Sync does not save the new one",
      },
    });
  });

  it("ships a catalog with no reporting drift", () => {
    expect(
      validateCatalogForReporting(
        "microsoft_ads",
        manifest.streams.configuredCatalog
      )
    ).toStrictEqual([]);
  });

  it("is admitted with the catalog it syncs", () => {
    expect(readJson("./fixtures/admission/catalog.json")).toStrictEqual(
      structuredClone(manifest.streams.configuredCatalog)
    );
  });

  it("places all four credential roles at the top level of the source config", () => {
    expect(
      Object.fromEntries(
        manifest.credentials.roles.map(({ placement, role }) => [
          role,
          placement,
        ])
      )
    ).toStrictEqual({
      developer_token: ["developer_token"],
      oauth_client_id: ["client_id"],
      oauth_client_secret: ["client_secret"],
      refresh_token: ["refresh_token"],
    });
  });

  it("moves only the report start date for a reporting window", () => {
    expect(
      sourceConfigForReporting(
        "microsoft_ads",
        { num_workers: 1, reports_start_date: "2026-01-01" },
        manifest.streams.configuredCatalog,
        { endDate: "2026-03-01", startDate: "2026-02-01" }
      )
    ).toStrictEqual({ num_workers: 1, reports_start_date: "2026-02-01" });
  });
});

describe("a Microsoft Ads account snapshot", () => {
  const existing = {
    google_ads: ["1234567890"],
    google_search_console: ["sc-domain:example.org"],
    meta_ads: ["1234567890"],
  };

  it("stays optional, so a descriptor written before Microsoft still parses", () => {
    expect(adsSyncAccountsSchema.safeParse(existing).success).toBeTruthy();
  });

  it("names accounts, and refuses an empty name", () => {
    expect(
      adsSyncAccountsSchema.safeParse({
        ...existing,
        microsoft_ads: ["Demo Advertiser (synthetic)"],
      }).success
    ).toBeTruthy();
    expect(
      adsSyncAccountsSchema.safeParse({ ...existing, microsoft_ads: ["  "] })
        .success
    ).toBeFalsy();
  });
});
