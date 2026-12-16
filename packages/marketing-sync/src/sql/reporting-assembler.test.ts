/**
 * Proofs for the provider seam of the Reporting Contract.
 *
 * The byte snapshots in `sql-output.test.ts` show this package's provider set
 * renders what it always did. These tests show the parts a later provider set
 * relies on: the assembler renders the list it is handed, refuses a list that
 * would collide, and no provider module reaches into another.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { providerReportingSql } from "../providers/registry.generated.js";
import { assembleReportingContract } from "./reporting-assembler.js";

const PROVIDERS_DIRECTORY = new URL("../providers/", import.meta.url);
/** `from "x"`, a bare `import "x"`, and a dynamic `import("x")`. */
const IMPORT_SPECIFIER =
  /\b(?:from|import)\s*\(?\s*["'](?<specifier>[^"']+)["']/gu;
const CAMPAIGN_BRANCH = /FROM (?<branch>google|meta)_deduped/gu;

/** One provider's SQL module, through the registry that alone imports it. */
const reportingSqlOf = <const Provider extends string>(provider: Provider) => {
  const found = providerReportingSql.find(
    (
      module
    ): module is Extract<
      (typeof providerReportingSql)[number],
      { provider: Provider }
    > => module.provider === provider
  );
  if (!found) {
    throw new Error(`${provider} has no report SQL module`);
  }
  return found;
};

const googleAdsReportingSql = reportingSqlOf("google_ads");
const googleSearchConsoleReportingSql = reportingSqlOf("google_search_console");
const metaAdsReportingSql = reportingSqlOf("meta_ads");

const TARGET = {
  controlSchema: "ads_sync",
  reportingSchema: "ads_sync_reporting",
} as const;

/** The campaign branches a rendering unions, in union order. */
const unionOrder = (rendered: string) =>
  [...rendered.matchAll(CAMPAIGN_BRANCH)].map((match) => match.groups?.branch);

describe("provider SQL modules", () => {
  const modules = readdirSync(PROVIDERS_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => `${name}/report-sql.ts`)
    .filter((file) => existsSync(new URL(file, PROVIDERS_DIRECTORY)));

  it("finds every provider module", () => {
    // The scan reaches the three live sources' modules...
    expect(modules).toStrictEqual(
      expect.arrayContaining([
        "google_ads/report-sql.ts",
        "google_search_console/report-sql.ts",
        "meta_ads/report-sql.ts",
      ])
    );
    // ...and exactly the modules the registry lists, so none goes unchecked.
    expect(modules.toSorted()).toStrictEqual(
      providerReportingSql.map(({ provider }) => `${provider}/report-sql.ts`)
    );
  });

  it.each(modules)("%s imports only the provider contract", (file) => {
    const source = readFileSync(new URL(file, PROVIDERS_DIRECTORY), "utf-8");
    const specifiers = [...source.matchAll(IMPORT_SPECIFIER)].map(
      (match) => match.groups?.specifier
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(new Set(specifiers)).toStrictEqual(
      new Set(["../../sql/reporting-provider.js"])
    );
  });
});

describe(assembleReportingContract, () => {
  it("states only the profiles and views of the providers it is handed", () => {
    const contract = assembleReportingContract([
      googleSearchConsoleReportingSql,
    ]);
    expect(contract.connectionSchemaTokens).toStrictEqual({
      google_search_console_default: "google_search_console",
    });
    expect(Object.keys(contract.views)).toStrictEqual(["gsc_query_page_daily"]);
    const rendered = contract.render({
      ...TARGET,
      connectionSchemas: {
        google_search_console_default: "airbyte_google_search_console",
      },
    });
    expect(rendered).toContain("ads_sync_reporting.gsc_query_page_daily");
    expect(rendered).not.toContain("ads_campaign_daily");
  });

  it("unions campaign branches in the order the list names them", () => {
    const connectionSchemas = {
      google_ads_default: "airbyte_google_ads",
      meta_ads_performance: "airbyte_meta_ads",
    };
    const metaFirst = assembleReportingContract([
      metaAdsReportingSql,
      googleAdsReportingSql,
    ]).render({ ...TARGET, connectionSchemas });
    const googleFirst = assembleReportingContract([
      googleAdsReportingSql,
      metaAdsReportingSql,
    ]).render({ ...TARGET, connectionSchemas });
    expect(unionOrder(metaFirst)).toStrictEqual(["meta", "google"]);
    expect(unionOrder(googleFirst)).toStrictEqual(["google", "meta"]);
  });

  it("refuses two providers that declare one connection profile", () => {
    expect(() =>
      assembleReportingContract([googleAdsReportingSql, googleAdsReportingSql])
    ).toThrow(
      "Reporting Contract providers declare a connection profile twice: google_ads_default"
    );
  });

  it("refuses two providers that own one view", () => {
    const rival = {
      connectionProfiles: {
        rival_default: {
          schemaToken: "rival",
          singleDeploymentSchema: "airbyte_rival",
        },
      },
      provider: "rival",
      views: [
        {
          ...googleSearchConsoleReportingSql.views[0],
          dropPosition: 9,
          profile: "rival_default",
        },
      ],
    } as const;
    expect(() =>
      assembleReportingContract([googleSearchConsoleReportingSql, rival])
    ).toThrow(
      "Reporting Contract providers declare a contract view twice: gsc_query_page_daily"
    );
  });

  it("refuses two views that share a drop position", () => {
    const rival = {
      connectionProfiles: {
        rival_default: {
          schemaToken: "rival",
          singleDeploymentSchema: "airbyte_rival",
        },
      },
      provider: "rival",
      views: [
        {
          ...googleSearchConsoleReportingSql.views[0],
          name: "rival_daily",
          profile: "rival_default",
        },
      ],
    } as const;
    expect(() =>
      assembleReportingContract([googleSearchConsoleReportingSql, rival])
    ).toThrow(
      "Reporting Contract providers declare a view drop position twice: 4"
    );
  });
});
