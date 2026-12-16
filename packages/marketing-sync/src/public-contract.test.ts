/**
 * Contract tests for the documented public API. Each test name states the
 * invariant that `apps/ads-sync-docs/docs/reference/public-contract.mdx`
 * and the package README document.
 */
import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";

import { supportedImageVersions } from "./config.js";
import {
  committedStateAfterSuccessfulDestinationWrite,
  compileDestinationInput,
  destinationConfigForProvider,
  enforceTextArtifactLimits,
} from "./core.js";
import { adsSyncAccountsSchema, adsSyncAccountsSchemaOf } from "./instance.js";
import type { AdsSyncProvider } from "./provider-contract.js";
import {
  accessTokenSourceConfigForProvider,
  accessTokenSourceConfigProviders,
  campaignDailyProviders,
  campaignDailyProvidersOf,
  configuredCatalogForProvider,
  manifestSourceAccountId,
  normalizeCampaignDailyRecord,
  providerCloudflareNames,
  providerManifests,
  sourceConfigForReporting,
  providerManifest,
  providerModules,
  resolveProviderSet,
  resolveProviderSetOf,
  supportedProviders,
  validateCatalogForReporting,
} from "./providers.js";
import type {
  CampaignDailyProvider,
  ProviderSet,
  ProviderSetEntry,
} from "./providers.js";
import { createQualifiedRunAdapter, DEFAULT_ARTIFACT_LIMITS } from "./run.js";
import {
  reportingViewSql,
  reportingViewSqlFor,
  tenantConnectionFinalSchema,
  tenantConnectionRawSchema,
  tenantControlSchema,
  tenantProvisioningLockKey,
  tenantReportingSchema,
  tenantReportingViewsSql,
  tenantReportingViewsSqlFor,
} from "./sql.js";
import type { AdsSyncConnectionProfileKey } from "./sql.js";

const providerCases = supportedProviders.map(
  (provider) => [provider] as [AdsSyncProvider]
);

const stateMessage = (date: string) =>
  JSON.stringify({
    state: {
      stream: {
        stream_descriptor: { name: "daily" },
        stream_state: { date },
      },
      type: "STREAM",
    },
    type: "STATE",
  });

const recordMessage = JSON.stringify({
  record: { data: { clicks: 1 }, emitted_at: 1, stream: "daily" },
  type: "RECORD",
});

describe(configuredCatalogForProvider, () => {
  it.each(providerCases)(
    "%s ships a configured catalog that passes its own reporting requirements",
    (provider) => {
      const catalog = configuredCatalogForProvider(provider);
      expect(validateCatalogForReporting(provider, catalog)).toStrictEqual([]);
    }
  );

  it.each(providerCases)(
    "%s configured catalog names the provider default stream first",
    (provider) => {
      const catalog = configuredCatalogForProvider(provider);
      expect(catalog.streams[0]?.stream.name).toBe(
        providerModules[provider].streamName
      );
      expect(catalog).toBe(
        providerManifest(provider).streams.configuredCatalog
      );
    }
  );

  it("does not tie the catalog to a run generation", () => {
    for (const provider of supportedProviders) {
      for (const stream of configuredCatalogForProvider(provider).streams) {
        expect(stream.generation_id).toBe(0);
        expect(stream.minimum_generation_id).toBe(0);
        expect(stream.sync_id).toBe(0);
      }
    }
  });
});

/**
 * One account coordinate in the provider's own format: the first account
 * its admission fixture's source config projects to.
 */
const sampleAccountId = async (provider: AdsSyncProvider) => {
  const manifest = providerManifest(provider);
  const fixture: unknown = JSON.parse(
    await readFile(
      new URL(
        `providers/${provider}/${manifest.fixtures.admission}/source-config.json`,
        import.meta.url
      ),
      "utf-8"
    )
  );
  const accountId = manifestSourceAccountId(manifest, fixture);
  if (accountId === null) {
    throw new Error(`${provider}'s admission fixture names no account`);
  }
  return accountId;
};

describe(accessTokenSourceConfigForProvider, () => {
  const input = {
    accessToken: "example-access-token",
    accountIds: ["https://example.org/"],
    endDate: "2026-02-01",
    startDate: "2026-01-01",
  };

  it("lists exactly the providers whose pinned image reads a bearer token", () => {
    expect(accessTokenSourceConfigProviders).toStrictEqual(
      providerManifests
        .filter(({ capabilities }) => "accessTokenSourceConfig" in capabilities)
        .map(({ id }) => id)
    );
    expect(accessTokenSourceConfigProviders).toStrictEqual(
      expect.arrayContaining(["google_search_console", "meta_ads"])
    );
    expect(accessTokenSourceConfigProviders).not.toContain("google_ads");
    expect(providerManifest("google_ads").capabilities).not.toHaveProperty(
      "accessTokenSourceConfig"
    );
  });

  it("throws for a provider without an access-token-only builder", () => {
    expect(() =>
      accessTokenSourceConfigForProvider(
        "google_ads" as "google_search_console",
        input
      )
    ).toThrow(/google_ads has no access-token-only source config/u);
  });

  it("emits authorization.access_token and no refresh-token OAuth fields for Google Search Console", () => {
    const config = accessTokenSourceConfigForProvider(
      "google_search_console",
      input
    );
    expect(config).toStrictEqual({
      authorization: {
        access_token: "example-access-token",
        auth_type: "Client",
      },
      custom_reports_array: [
        { dimensions: ["query", "page"], name: "search_analytics_query_page" },
      ],
      data_state: "final",
      end_date: "2026-01-31",
      site_urls: ["https://example.org/"],
      start_date: "2026-01-01",
    });
    expect(JSON.stringify(config)).not.toMatch(
      /refresh_token|client_secret|client_id/u
    );
  });

  it("derives Meta custom insights from the configured catalog", () => {
    const config = accessTokenSourceConfigForProvider("meta_ads", {
      ...input,
      accountIds: ["act_0000000000"],
    });
    expect(config).toMatchObject({
      access_token: "example-access-token",
      account_ids: ["act_0000000000"],
      start_date: "2026-01-01T00:00:00Z",
    });
    const insights = config.custom_insights as { name: string }[];
    expect(insights.map(({ name }) => name)).toStrictEqual([
      "campaign_daily_performance",
      "adset_daily_performance",
      "ad_daily_performance",
    ]);
    expect(insights[0]).toMatchObject({
      end_date: "2026-01-31T00:00:00Z",
      level: "campaign",
      time_increment: 1,
    });
  });

  it.each(accessTokenSourceConfigProviders.map((provider) => [provider]))(
    "%s built config reports the first account id as its source account",
    async (provider) => {
      const accountId = await sampleAccountId(provider);
      const config = accessTokenSourceConfigForProvider(provider, {
        ...input,
        accountIds: [accountId],
      });
      expect(manifestSourceAccountId(providerManifest(provider), config)).toBe(
        accountId
      );
    }
  );

  it.each(accessTokenSourceConfigProviders.map((provider) => [provider]))(
    "%s rejects a startDate or endDate that is not an ISO date",
    async (provider) => {
      const accountIds = [await sampleAccountId(provider)];
      expect(() =>
        accessTokenSourceConfigForProvider(provider, {
          ...input,
          accountIds,
          startDate: "yesterday",
        })
      ).toThrow(/startDate must be an ISO date/u);
      expect(() =>
        accessTokenSourceConfigForProvider(provider, {
          ...input,
          accountIds,
          endDate: "tomorrow",
        })
      ).toThrow(/endDate must be an ISO date/u);
    }
  );

  it("never reads an environment or secret store", () => {
    const originalEnv = { ...process.env };
    process.env = {};
    try {
      expect(
        accessTokenSourceConfigForProvider("google_search_console", input)
      ).toMatchObject({ authorization: { access_token: input.accessToken } });
    } finally {
      process.env = originalEnv;
    }
  });
});

describe(compileDestinationInput, () => {
  it("keeps only RECORD, STATE, and STREAM_STATUS trace messages in source order", () => {
    const text = [
      JSON.stringify({ log: { message: "hi" }, type: "LOG" }),
      recordMessage,
      "not json",
      JSON.stringify({ trace: { type: "ERROR" }, type: "TRACE" }),
      JSON.stringify({ trace: { type: "STREAM_STATUS" }, type: "TRACE" }),
      stateMessage("2026-01-01"),
    ].join("\n");

    const compiled = compileDestinationInput(text);

    expect(compiled.droppedLines).toBe(3);
    expect(compiled.messages.split("\n").filter(Boolean)).toHaveLength(3);
    expect(compiled.messages.endsWith("\n")).toBeTruthy();
    expect(compiled.messages.indexOf('"RECORD"')).toBeLessThan(
      compiled.messages.indexOf('"STREAM_STATUS"')
    );
    expect(compiled.summary).toMatchObject({
      records: 1,
      states: 1,
      traces: 1,
    });
  });

  it("returns an empty destination input for empty source stdout", () => {
    expect(compileDestinationInput("")).toStrictEqual({
      droppedLines: 0,
      messages: "",
      summary: expect.objectContaining({ records: 0, states: 0, total: 0 }),
    });
  });

  it("throws instead of truncating when the compiled input exceeds a limit", () => {
    const text = `${recordMessage}\n${recordMessage}\n`;
    expect(() =>
      compileDestinationInput(text, {
        maxDestinationInputBytes: 1_000_000,
        maxLines: 1,
      })
    ).toThrow(/above limit 1$/u);
    expect(() =>
      compileDestinationInput(text, {
        maxDestinationInputBytes: 10,
        maxLines: 10,
      })
    ).toThrow(/bytes, above limit 10/u);
  });
});

describe(enforceTextArtifactLimits, () => {
  it("accepts text at the exact byte and line limits", () => {
    const text = "ab\ncd\n";
    expect(() =>
      enforceTextArtifactLimits("source stdout", text, {
        maxLines: 2,
        maxSourceStdoutBytes: 6,
      })
    ).not.toThrow();
  });

  it("throws with the label when one byte or one line exceeds the limit", () => {
    const text = "ab\ncd\n";
    expect(() =>
      enforceTextArtifactLimits("source stdout", text, {
        maxLines: 2,
        maxSourceStdoutBytes: 5,
      })
    ).toThrow(/^source stdout is 6 bytes, above limit 5$/u);
    expect(() =>
      enforceTextArtifactLimits("source stdout", text, {
        maxLines: 1,
        maxSourceStdoutBytes: 6,
      })
    ).toThrow(/^source stdout has 2 lines, above limit 1$/u);
  });

  it("counts UTF-8 bytes, not characters", () => {
    expect(() =>
      enforceTextArtifactLimits("label", "é", {
        maxLines: 1,
        maxSourceStdoutBytes: 1,
      })
    ).toThrow(/is 2 bytes/u);
  });
});

describe(committedStateAfterSuccessfulDestinationWrite, () => {
  it("returns the last destination STATE and ignores source stdout", () => {
    const destinationStdout = `${stateMessage("2026-01-01")}\n${stateMessage("2026-01-02")}\n`;
    const sourceStdout = stateMessage("2026-03-03");

    const state = committedStateAfterSuccessfulDestinationWrite(
      destinationStdout,
      sourceStdout
    );

    expect(state).toStrictEqual([
      {
        stream: {
          stream_descriptor: { name: "daily" },
          stream_state: { date: "2026-01-02" },
        },
        type: "STREAM",
      },
    ]);
  });

  it("returns null when the destination emitted no STATE, even if the source did", () => {
    expect(
      committedStateAfterSuccessfulDestinationWrite(
        `${recordMessage}\n`,
        stateMessage("2026-01-01")
      )
    ).toBeNull();
  });
});

describe(destinationConfigForProvider, () => {
  const config = { host: "db.example", schema: "public" };

  it("returns a copy with the provider default schema and leaves the input unchanged", () => {
    const result = destinationConfigForProvider(config, "meta_ads");
    expect(result).toStrictEqual({
      host: "db.example",
      schema: "airbyte_meta_ads",
    });
    expect(config.schema).toBe("public");
  });

  it("uses an explicit schema over the provider default", () => {
    expect(
      destinationConfigForProvider(config, "google_ads", "custom_schema")
    ).toMatchObject({ schema: "custom_schema" });
  });

  it("returns a non-object config unchanged", () => {
    expect(destinationConfigForProvider(null, "google_ads")).toBeNull();
    expect(destinationConfigForProvider("text", "google_ads")).toBe("text");
  });
});

describe("supported image versions", () => {
  it("pins every image by digest", () => {
    for (const image of Object.values(supportedImageVersions)) {
      expect(image).toMatch(/^[a-z0-9./-]+:[^@]+@sha256:[a-f0-9]{64}$/u);
    }
  });

  it("lists one destination plus the source image of every Supported Provider", () => {
    expect(Object.keys(supportedImageVersions).toSorted()).toStrictEqual(
      ["destination", ...supportedProviders].toSorted()
    );
    for (const provider of supportedProviders) {
      expect(supportedImageVersions[provider]).toBe(
        providerManifest(provider).runner.sourceImage
      );
    }
  });
});

describe(createQualifiedRunAdapter, () => {
  it("exposes the run entry point and every documented phase", () => {
    const adapter = createQualifiedRunAdapter({
      artifacts: {} as never,
      connections: {} as never,
      containers: {} as never,
      custody: {} as never,
      sql: () => {
        throw new Error("not under test");
      },
    });
    expect(Object.keys(adapter).toSorted()).toStrictEqual([
      "acquireLease",
      "commitState",
      "compileDestinationInput",
      "finalizeFailed",
      "finalizeSucceeded",
      "prepare",
      "publishReporting",
      "readSource",
      "recordGeneration",
      "releaseLease",
      "run",
      "writeDestination",
    ]);
  });

  it("defaults artifact limits to the documented bounds", () => {
    expect(DEFAULT_ARTIFACT_LIMITS).toStrictEqual({
      maxDestinationInputBytes: 2 * 1024 * 1024 * 1024,
      maxLines: 10_000_000,
      maxSourceStdoutBytes: 2 * 1024 * 1024 * 1024,
    });
  });
});

describe("package entry points", () => {
  interface Manifest {
    bin: Record<string, string>;
    exports: Record<string, { default: string; types: string }>;
    publishConfig: {
      exports: Record<string, { default: string; types: string }>;
    };
  }
  const manifest = async () =>
    JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf-8")
    ) as Manifest;

  it("builds every exported source entry and the bin, and publishes each at the built path", async () => {
    const { bin, exports, publishConfig } = await manifest();
    const tsdownConfig = await readFile(
      new URL("../tsdown.config.ts", import.meta.url),
      "utf-8"
    );
    const entries = [
      ...(
        /entry:\s*\[(?<list>[^\]]*)\]/u.exec(tsdownConfig)?.groups?.list ?? ""
      ).matchAll(/"(?<entry>[^"]+)"/gu),
    ]
      .map((match) => match.groups?.entry ?? "")
      .toSorted();

    // The bin is built but not exported: no entry point reaches the CLI.
    const binSources = Object.values(bin).map((target) =>
      target.replace(/^\.\/dist\//u, "src/").replace(/\.mjs$/u, ".ts")
    );
    expect(
      [
        ...Object.values(exports).map(({ types }) =>
          types.replace(/^\.\//u, "")
        ),
        ...binSources,
      ].toSorted()
    ).toStrictEqual(entries);
    expect(Object.keys(publishConfig.exports).toSorted()).toStrictEqual(
      Object.keys(exports).toSorted()
    );
    for (const [subpath, target] of Object.entries(exports)) {
      const built = target.types
        .replace(/^\.\/src\//u, "./dist/")
        .replace(/\.ts$/u, ".mjs");
      expect(target.default).toBe(built);
      expect(publishConfig.exports[subpath]).toStrictEqual({
        default: built,
        types: built.replace(/\.mjs$/u, ".d.mts"),
      });
    }
  });
});

describe("the Provider Manifest contract (ADR 0070)", () => {
  it("refuses an unknown provider when the destination schema is defaulted", () => {
    expect(() =>
      destinationConfigForProvider({}, "unknown_source" as AdsSyncProvider)
    ).toThrow("unknown_source has no Provider Manifest");
    expect(
      destinationConfigForProvider(
        {},
        "unknown_source" as AdsSyncProvider,
        "airbyte_explicit"
      )
    ).toStrictEqual({ schema: "airbyte_explicit" });
  });

  it("lists every Supported Provider once, sorted by id, from the generated registry", () => {
    const ids = providerManifests.map(({ id }) => id);
    expect(ids).toStrictEqual(supportedProviders);
    expect(ids).toStrictEqual(ids.toSorted());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("applies a window override only to the manifest that declares one", () => {
    const window = {
      endDate: "2026-02-01",
      overrides: {
        google_ads: { startDate: "2025-12-01" },
        meta_ads: { startDate: "2026-01-10" },
      },
      startDate: "2026-01-01",
    };
    const meta = sourceConfigForReporting(
      "meta_ads",
      { account_ids: ["2345678901"] },
      configuredCatalogForProvider("meta_ads"),
      window
    ) as { start_date: string };
    const google = sourceConfigForReporting(
      "google_ads",
      { customer_id: "1234567890" },
      configuredCatalogForProvider("google_ads"),
      window
    ) as { start_date: string };
    expect(meta.start_date).toBe("2026-01-10T00:00:00Z");
    expect(google.start_date).toBe("2026-01-01");
  });

  it("hands each source only its own override, and only when it declares one", () => {
    const received = new Map<string, unknown>();
    const spies = (["google_ads", "meta_ads"] as const).map((provider) =>
      vi
        .spyOn(providerManifest(provider).sourceConfig, "applyWindow")
        .mockImplementation((sourceConfig, _catalog, window) => {
          received.set(provider, window);
          return sourceConfig;
        })
    );
    const overrides = {
      google_ads: { startDate: "2025-12-01" },
      meta_ads: { startDate: "2026-01-10" },
    };
    try {
      for (const provider of ["google_ads", "meta_ads"] as const) {
        sourceConfigForReporting(provider, {}, undefined, {
          overrides,
          startDate: "2026-01-01",
        });
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
    expect(received.get("google_ads")).toStrictEqual({
      startDate: "2026-01-01",
    });
    expect(received.get("meta_ads")).toStrictEqual({
      overrides: { meta_ads: overrides.meta_ads },
      startDate: "2026-01-01",
    });
  });

  it("normalizes campaign rows only for a provider that feeds campaign_daily", () => {
    const live = (
      ["google_ads", "google_search_console", "meta_ads"] as const
    ).map((id) => providerManifest(id));
    expect(campaignDailyProvidersOf(live)).toStrictEqual([
      "google_ads",
      "meta_ads",
    ]);
    expect(campaignDailyProviders).toStrictEqual(
      campaignDailyProvidersOf(providerManifests)
    );
    expect(() =>
      normalizeCampaignDailyRecord(
        "google_search_console" as CampaignDailyProvider,
        {}
      )
    ).toThrow(/feeds no campaign_daily report/u);
  });

  it("retires the module contract from every entry point", async () => {
    const retired = [
      "AdsSyncProviderModule",
      "SourceReportingWindow",
      "googleAdsProvider",
      "googleSearchConsoleProvider",
      "metaAdsProvider",
      "PROVIDER_HANDLE_SUBJECTS",
      "SOURCE_PLACEMENT_PATHS",
    ];
    const entries = await Promise.all(
      [
        "./index.js",
        "./providers.js",
        "./google-ads.js",
        "./google-search-console.js",
        "./meta-ads.js",
        "./credentials.js",
      ].map(async (entry) => Object.keys(await import(entry)))
    );
    for (const names of entries) {
      for (const name of retired) {
        expect(names).not.toContain(name);
      }
    }
  });

  it("names a source's Cloudflare resources by the one rule", () => {
    expect(providerCloudflareNames("google_search_console")).toStrictEqual({
      bindingName: "AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE",
      containerClassFile: "airbyte-google-search-console-source-container.ts",
      containerClassName: "AirbyteGoogleSearchConsoleSourceContainer",
    });
  });

  it("resolves a Provider Set to each entry's Dockerfile, in set order", () => {
    const hosted = [
      "google_ads",
      { imageVariant: "access-token", provider: "google_search_console" },
      "meta_ads",
    ] as const satisfies ProviderSet;
    expect(resolveProviderSet(hosted)).toStrictEqual([
      { dockerfile: "Dockerfile", provider: "google_ads" },
      {
        dockerfile: "Dockerfile.gsc.access-token",
        imageVariant: "access-token",
        provider: "google_search_console",
      },
      { dockerfile: "Dockerfile.meta", provider: "meta_ads" },
    ]);
    expect(
      resolveProviderSet(["meta_ads", "google_ads"]).map(
        ({ provider }) => provider
      )
    ).toStrictEqual(["meta_ads", "google_ads"]);
  });

  it("refuses a Provider Set entry listed twice or naming an undeclared variant", () => {
    expect(() =>
      resolveProviderSet([
        "google_ads",
        { imageVariant: "access-token", provider: "google_search_console" },
        "google_ads",
      ])
    ).toThrow(/lists google_ads more than once/u);
    expect(() =>
      resolveProviderSet([
        { imageVariant: "access-token", provider: "meta_ads" },
      ])
    ).toThrow(
      /meta_ads names image variant "access-token", which its manifest does not declare \(declared: none\)/u
    );
    expect(() =>
      resolveProviderSet(["unknown_source" as ProviderSetEntry])
    ).toThrow(/unknown_source has no Provider Manifest/u);
    expect(() => resolveProviderSetOf(providerManifests, [])).toThrow(
      /at least one provider/u
    );
  });
});

/** A tenant plan enrolling the named profiles. */
const tenantPlan = (profiles: readonly AdsSyncConnectionProfileKey[]) => ({
  airbyteWriter: "tenant_alpha_airbyte_writer",
  connectionSchemas: profiles.map((profile) => ({
    finalSchema: tenantConnectionFinalSchema("tenant-alpha", profile),
    profile,
    rawSchema: tenantConnectionRawSchema("tenant-alpha", profile),
  })),
  controlSchema: tenantControlSchema("tenant-alpha"),
  lockKey: tenantProvisioningLockKey("tenant-alpha"),
  owner: "ads_sync_shared_migration_owner",
  reportingReader: "tenant_alpha_reporting_reader",
  reportingSchema: tenantReportingSchema("tenant-alpha"),
  tenantKey: "tenant-alpha",
});

describe("the list-taking forms (ADR 0070, 2026-11-28 amendment)", () => {
  it("render only the providers a deployment runs, and equal the defaults over every package provider", () => {
    expect(reportingViewSqlFor(supportedProviders)).toBe(reportingViewSql);
    const googleOnly = tenantPlan(["google_ads_default"]);
    expect(tenantReportingViewsSqlFor(supportedProviders, googleOnly)).toBe(
      tenantReportingViewsSql(googleOnly)
    );
    expect(reportingViewSqlFor(["google_ads"])).not.toContain("meta_rows_sql");
    expect(
      tenantReportingViewsSqlFor(["google_ads"], googleOnly)
    ).not.toContain("meta_rows_sql");
  });

  it("refuse an unknown or repeated provider, and a profile of a provider not run", () => {
    expect(() => reportingViewSqlFor(["google_ads", "google_ads"])).toThrow(
      /lists provider google_ads twice/u
    );
    expect(() =>
      tenantReportingViewsSqlFor(
        ["google_ads"],
        tenantPlan(["meta_ads_performance"])
      )
    ).toThrow(/enrolls meta_ads_performance/u);
  });

  it("build the account snapshot schema the registry uses", () => {
    const accounts = {
      google_ads: ["1234567890"],
      google_search_console: ["sc-domain:example.invalid"],
      meta_ads: ["2345678901"],
    };
    expect(
      adsSyncAccountsSchemaOf(providerManifests).parse(accounts)
    ).toStrictEqual(adsSyncAccountsSchema.parse(accounts));
  });
});
