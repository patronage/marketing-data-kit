/**
 * Golden outputs for the provider seam (#2506).
 *
 * The three live providers move onto Provider Manifests (ADR 0070). A run must
 * build the same source config afterwards, so every output a run depends on
 * was pinned here before anything moved: the tenant source template, the
 * windowed source config, and the custody plan with the configs it resolves.
 * The registry facts other packages read are pinned alongside them.
 *
 * Each output lands in its own file under `__snapshots__/provider-goldens/`.
 * A case's inputs may be restated when an API is renamed. Its snapshot file
 * must not change.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  historicalComparisonStabilityPolicies,
  historicalProviderApiReadSpecs,
} from "./comparison.js";
import {
  supportedImageVersions,
  supportedProviderDefinitions,
} from "./config.js";
import type { SyncConnectionDefinition } from "./core.js";
import {
  CLIENT_SCOPED_ROLES,
  credentialRoleScopes,
  dispatchPinnedRole,
  providerHandleSubject,
  sourceCredentialRole,
  TENANT_SOURCE_CREDENTIAL_ROLES,
  tenantCredentialCoordinates,
} from "./credentials.js";
import { exchangeAccessToken } from "./google-service-account.js";
import type { SourceIdentity } from "./provider-contract.js";
import {
  accessTokenSourceConfigForProvider,
  accessTokenSourceConfigProviders,
  accessTokenSourceConfigProvidersOf,
  configuredCatalogForProvider,
  manifestSourceAccountId,
  normalizeCampaignDailyRecord,
  providerDefinitions,
  providerManifest,
  providerManifests,
  providerModules,
  sourceConfigForReporting,
  supportedProviders,
  tenantSourceTemplateForProvider,
} from "./providers.js";
import type { CampaignDailyProvider } from "./providers.js";
import {
  planRuntimeTenantCustody,
  tenantDestinationTemplate,
} from "./run-custody-plan.js";
import {
  managedSecretNamesOf,
  tenantSecretsCustodyAdapter,
} from "./run-custody.js";
import type { BindingReceipt } from "./run-custody.js";
import { DEFAULT_FINAL_DATA_LAG_DAYS } from "./schedule-window.js";

const SNAPSHOTS = "./__snapshots__/provider-goldens";

const CLIENT_KEY = "tenant-alpha";
const STORE_ID = "00000000000000000000000000000000";
const WRITER_URL =
  "postgresql://pscale_writer:pa%25ss%40word@aws.example.invalid:5432/postgres?sslmode=verify-full&sslrootcert=system";
const RESOLVED_AT = new Date("2026-11-27T00:00:00.000Z");

/**
 * The providers these goldens pin: the three live sources, by explicit list,
 * so a source joining the package neither changes nor fails them (#2538).
 * Registry-wide facts are checked against the list-taking forms instead.
 */
const GOLDEN_PROVIDERS = [
  "google_ads",
  "google_search_console",
  "meta_ads",
] as const;
type GoldenProvider = (typeof GOLDEN_PROVIDERS)[number];
const GOLDEN_MANIFESTS = GOLDEN_PROVIDERS.map((id) => providerManifest(id));
const isGolden = (key: string) =>
  (GOLDEN_PROVIDERS as readonly string[]).includes(key);

/** One registry-keyed record, cut to the golden providers in its own order. */
const goldenEntries = <Value>(
  record: Readonly<Partial<Record<string, Value>>>,
  ...alsoKeep: readonly string[]
) =>
  Object.fromEntries(
    Object.entries(record).filter(
      ([key]) => isGolden(key) || alsoKeep.includes(key)
    )
  );

/** Synthetic account coordinates, one per provider (public release). */
const IDENTITIES = {
  google_ads: { customer_id: "1234567890", login_customer_id: "9876543210" },
  google_search_console: {
    site_urls: ["sc-domain:example.invalid", "https://www.example.invalid/"],
  },
  meta_ads: { account_ids: ["2345678901", "3456789012"] },
} as const satisfies Record<GoldenProvider, SourceIdentity>;

const PROPERTIES = {
  google_ads: "1234567890",
  google_search_console: "sc-domain:example.invalid",
  meta_ads: "2345678901",
} as const satisfies Record<GoldenProvider, string>;

const CONNECTION_IDS = {
  google_ads: "google_ads_default",
  google_search_console: "google_search_console_default",
  meta_ads: "meta_ads_performance",
} as const satisfies Record<GoldenProvider, string>;

/** Functions are part of a plan's shape; their identity is not an output. */
const serialize = (value: unknown) =>
  `${JSON.stringify(
    value,
    (_key, entry: unknown) =>
      typeof entry === "function" ? "[function]" : entry,
    2
  )}\n`;

const golden = (file: string) => `${SNAPSHOTS}/${file}.txt`;

const TEMPLATE_INPUTS = [
  { endDate: undefined, startDate: "2026-11-01" },
  { endDate: "2026-11-08", startDate: "2026-11-01" },
  {
    endDate: "2026-11-02T00:00:00.000Z",
    startDate: "2026-11-01T00:00:00.000Z",
  },
] as const;

describe("tenant source templates", () => {
  it.each(GOLDEN_PROVIDERS)("%s builds the same template", async (provider) => {
    const outputs = TEMPLATE_INPUTS.map((input) => ({
      input,
      output: tenantSourceTemplateForProvider(provider, {
        ...input,
        identity: IDENTITIES[provider],
      }),
    }));
    await expect(serialize(outputs)).toMatchFileSnapshot(
      golden(`${provider}.template.json`)
    );
  });
});

/** One run window applied to a template-built and a hand-written config. */
const WINDOW_CASES = [
  { name: "no window", window: {} },
  { name: "start only", window: { startDate: "2026-10-01" } },
  {
    name: "seven days",
    window: { endDate: "2026-10-08", startDate: "2026-10-01" },
  },
  {
    name: "one day",
    window: { endDate: "2026-10-02", startDate: "2026-10-01" },
  },
  {
    name: "timestamps",
    window: {
      endDate: "2026-10-08T00:00:00.000Z",
      startDate: "2026-10-01T00:00:00.000Z",
    },
  },
  {
    name: "meta override",
    window: {
      endDate: "2026-10-08",
      overrides: {
        meta_ads: {
          endDate: "2026-10-05T12:00:00.000Z",
          startDate: "2026-09-28T00:00:00.000Z",
        },
      },
      startDate: "2026-10-01",
    },
  },
] as const;

/** Configs a run may carry that no template built. */
const HAND_WRITTEN_CONFIGS = {
  google_ads: {
    custom_queries_array: [
      {
        query:
          "SELECT segments.date, campaign.id FROM campaign WHERE segments.date BETWEEN '2026-01-01' AND '2026-01-31'",
        table_name: "campaign_daily_performance",
      },
      { query: "SELECT customer.id FROM customer", table_name: "customers" },
      "not a query",
    ],
    customer_id: "1234567890",
    end_date: "2026-02-01",
    start_date: "2026-01-01",
  },
  google_search_console: {
    end_date: "2026-02-01",
    site_urls: ["sc-domain:example.invalid"],
    start_date: "2026-01-01",
  },
  meta_ads: {
    account_ids: ["2345678901"],
    custom_insights: [
      { level: "campaign", name: "campaign_daily_performance", fields: ["x"] },
      { level: "adset", name: "legacy_adset", end_date: " " },
      { level: "account", name: "unrelated_account_insight" },
      "not an insight",
    ],
    start_date: "2026-01-01T00:00:00Z",
  },
} as const satisfies Record<GoldenProvider, Record<string, unknown>>;

describe("windowed source configs", () => {
  it.each(GOLDEN_PROVIDERS)(
    "%s applies every run window the same way",
    async (provider) => {
      const catalog = configuredCatalogForProvider(provider);
      const templated = tenantSourceTemplateForProvider(provider, {
        endDate: "2026-11-08",
        identity: IDENTITIES[provider],
        startDate: "2026-11-01",
      });
      const outputs = WINDOW_CASES.flatMap(({ name, window }) => [
        {
          config: "template",
          name,
          output: sourceConfigForReporting(
            provider,
            templated,
            catalog,
            window
          ),
        },
        {
          config: "hand-written",
          name,
          output: sourceConfigForReporting(
            provider,
            HAND_WRITTEN_CONFIGS[provider],
            catalog,
            window
          ),
        },
        {
          config: "empty catalog",
          name,
          output: sourceConfigForReporting(
            provider,
            HAND_WRITTEN_CONFIGS[provider],
            { streams: [] },
            window
          ),
        },
      ]);
      await expect(serialize(outputs)).toMatchFileSnapshot(
        golden(`${provider}.window.json`)
      );
    }
  );

  it.each(GOLDEN_PROVIDERS)(
    "%s leaves a config that is not an object alone",
    (provider) => {
      expect(sourceConfigForReporting(provider, "raw", undefined, {})).toBe(
        "raw"
      );
    }
  );
});

describe("access-token source configs", () => {
  it.each(accessTokenSourceConfigProviders.filter(isGolden))(
    "%s builds the same access-token config",
    async (provider) => {
      const accountIds =
        provider === "meta_ads"
          ? IDENTITIES.meta_ads.account_ids
          : IDENTITIES.google_search_console.site_urls;
      const outputs = TEMPLATE_INPUTS.map((input) => ({
        input,
        output: accessTokenSourceConfigForProvider(provider, {
          ...input,
          accessToken: "synthetic-access-token",
          accountIds,
        }),
      }));
      await expect(serialize(outputs)).toMatchFileSnapshot(
        golden(`${provider}.access-token.json`)
      );
    }
  );
});

const entryName = (handle: string, property: string, version: number) =>
  `${handle.replaceAll(/[^a-zA-Z0-9]/gu, "_").toLowerCase()}__${property}__v${version}`;

describe("custody plans", () => {
  it.each(GOLDEN_PROVIDERS)(
    "%s plans and resolves the same custody",
    async (provider) => {
      const sourceTemplate = tenantSourceTemplateForProvider(provider, {
        endDate: "2026-11-08",
        identity: IDENTITIES[provider],
        startDate: "2026-11-01",
      });
      const pinnedRole = dispatchPinnedRole(provider);
      const pinned = tenantCredentialCoordinates(CLIENT_KEY, provider).find(
        ({ role }) => role === pinnedRole
      );
      if (!pinned) {
        throw new Error(`${provider} pins no role`);
      }
      const exchanged: string[] = [];
      const result = await planRuntimeTenantCustody({
        clientKey: CLIENT_KEY,
        connectionId: CONNECTION_IDS[provider],
        connectionVersion: 3,
        credentialRef: {
          name: entryName(pinned.handle, pinned.property, 1),
          version: "1",
        },
        dependencies: {
          exchangeAccessToken: (_exchange, key) => {
            exchanged.push(key);
            return Promise.resolve(`minted-from(${key})`);
          },
        },
        destinationTemplate: tenantDestinationTemplate({
          rawDataSchema: `t_tenant_alpha__airbyte_raw_${provider}`,
        }),
        property: PROPERTIES[provider],
        provider,
        refs: {
          resolve: ({ handle, property }) =>
            Promise.resolve({
              secretName: entryName(handle, property, 1),
              secretVersion: 1,
              storeId: STORE_ID,
            }),
        },
        sourceTemplate,
      });
      if (result.outcome !== "planned") {
        throw new Error(`${provider} refused: ${result.detail}`);
      }
      const receipts: BindingReceipt[] = [];
      const adapter = tenantSecretsCustodyAdapter(
        result.plan,
        {
          read: ({ secretName }) =>
            Promise.resolve(
              secretName.includes("planetscale_writer_url")
                ? WRITER_URL
                : `stored(${secretName})`
            ),
        },
        {
          emitReceipt: (receipt) => {
            receipts.push(receipt);
          },
          now: () => RESOLVED_AT,
        }
      );
      const connection = {
        connectionId: CONNECTION_IDS[provider],
        provider,
      } as SyncConnectionDefinition;
      await expect(
        serialize({
          destinationConfig: await adapter.destinationConfig(connection),
          exchanged,
          plan: result.plan,
          receipts,
          sourceConfig: await adapter.sourceConfig(connection),
        })
      ).toMatchFileSnapshot(golden(`${provider}.custody.json`));
    }
  );
});

/** A throwaway RSA key, generated for this test and used nowhere else. */
const serviceAccountKeyJson = async () => {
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
  const der = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", privateKey)
  );
  let binary = "";
  for (const byte of der) {
    binary += String.fromCodePoint(byte);
  }
  return JSON.stringify({
    client_email: "automation@example.iam.gserviceaccount.invalid",
    private_key: `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----\n`,
  });
};

const decodeSegment = (segment: string) =>
  JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(
        atob(segment.replaceAll("-", "+").replaceAll("_", "/")),
        (character) => character.codePointAt(0) ?? 0
      )
    )
  ) as unknown;

describe("the Search Console token request", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the same request to Google's token endpoint", async () => {
    vi.useFakeTimers({ now: RESOLVED_AT, toFake: ["Date"] });
    const requests: { init: RequestInit | undefined; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      (url: string, init?: RequestInit): Promise<Response> => {
        requests.push({ init, url });
        return Promise.resolve(
          Response.json({ access_token: "synthetic-access-token" })
        );
      }
    );
    // The exchange custody runs for the role whose manifest declares it.
    const exchange = providerManifest(
      "google_search_console"
    ).credentials.roles.find((role) => role.exchange !== undefined)?.exchange;
    if (!exchange) {
      throw new Error("Search Console declares no token exchange");
    }
    const token = await exchangeAccessToken(
      exchange,
      await serviceAccountKeyJson()
    );
    const [request] = requests;
    const body = new URLSearchParams(String(request?.init?.body));
    const [header, claim, signature] = (body.get("assertion") ?? "").split(".");
    await expect(
      serialize({
        assertion: {
          claim: decodeSegment(claim ?? ""),
          header: decodeSegment(header ?? ""),
          signed: (signature ?? "").length > 0,
        },
        bodyKeys: [...body.keys()],
        grantType: body.get("grant_type"),
        headers: request?.init?.headers,
        method: request?.init?.method,
        requests: requests.length,
        token,
        url: request?.url,
      })
    ).toMatchFileSnapshot(golden("google_search_console.token-request.json"));
  });
});

/** Raw Direct Load rows, one per campaign-serving provider. */
const CAMPAIGN_RECORDS = {
  google_ads: {
    _airbyte_generation_id: 4,
    _airbyte_raw_id: "raw-google",
    campaign_id: 111,
    campaign_name: "Synthetic Search",
    campaign_status: "ENABLED",
    customer_currency_code: "USD",
    customer_descriptive_name: "Example Account",
    customer_id: 1_234_567_890,
    metrics_clicks: "12",
    metrics_conversions: 1.5,
    metrics_conversions_value: "30.25",
    metrics_cost_micros: 4_560_000,
    metrics_impressions: 345,
    segments_date: "2026-11-01",
  },
  meta_ads: {
    _airbyte_generation_id: "5",
    _airbyte_raw_id: "raw-meta",
    account_currency: "USD",
    account_id: "2345678901",
    account_name: "Example Page",
    action_values: [
      { action_type: "purchase", value: "40" },
      { action_type: "link_click", value: "99" },
    ],
    actions: [
      { action_type: "lead", value: "2" },
      { action_type: "offsite_conversion.fb_pixel_purchase", value: 1 },
      { action_type: "link_click", value: "7" },
    ],
    campaign_id: "222",
    campaign_name: "Synthetic Awareness",
    clicks: "8",
    date_start: "2026-11-01",
    impressions: "900",
    spend: "12.34",
  },
} as const;

describe("campaign-daily normalizers", () => {
  it("normalizes the same campaign rows", async () => {
    await expect(
      serialize(
        Object.fromEntries(
          Object.entries(CAMPAIGN_RECORDS).flatMap(([provider, record]) => [
            [
              provider,
              normalizeCampaignDailyRecord(
                provider as CampaignDailyProvider,
                record
              ),
            ],
            [
              `${provider} (empty row)`,
              normalizeCampaignDailyRecord(
                provider as CampaignDailyProvider,
                {}
              ),
            ],
          ])
        )
      )
    ).toMatchFileSnapshot(golden("campaign-daily.json"));
  });
});

describe("registry facts other packages read", () => {
  it("pins the provider list, definitions, images and policies", async () => {
    await expect(
      serialize({
        accessTokenSourceConfigProviders:
          accessTokenSourceConfigProvidersOf(GOLDEN_MANIFESTS),
        defaultFinalDataLagDays: goldenEntries(DEFAULT_FINAL_DATA_LAG_DAYS),
        historicalComparisonStabilityPolicies: goldenEntries(
          historicalComparisonStabilityPolicies
        ),
        historicalProviderApiReadSpecs: goldenEntries(
          historicalProviderApiReadSpecs
        ),
        managedSecretNames: [...managedSecretNamesOf(GOLDEN_MANIFESTS)],
        providerDefinitions: goldenEntries(providerDefinitions),
        supportedImageVersions: goldenEntries(
          supportedImageVersions,
          "destination"
        ),
        supportedProviderDefinitions: goldenEntries(
          supportedProviderDefinitions
        ),
        supportedProviders: supportedProviders.filter(isGolden),
      })
    ).toMatchFileSnapshot(golden("registry.json"));
  });

  it("derives the registry-wide lists through the list-taking forms", () => {
    expect(accessTokenSourceConfigProviders).toStrictEqual(
      accessTokenSourceConfigProvidersOf(providerManifests)
    );
    expect(supportedProviders).toStrictEqual(
      providerManifests.map(({ id }) => id)
    );
    for (const record of [
      DEFAULT_FINAL_DATA_LAG_DAYS,
      providerDefinitions,
      supportedProviderDefinitions,
    ]) {
      expect(Object.keys(record)).toStrictEqual(supportedProviders);
    }
  });

  it("pins each provider's module view", async () => {
    await expect(
      serialize(
        Object.fromEntries(
          GOLDEN_PROVIDERS.map((provider) => {
            const module = providerModules[provider];
            const manifest = providerManifest(provider);
            return [
              provider,
              {
                backfillPolicy: module.backfillPolicy,
                configuredCatalog: manifest.streams.configuredCatalog,
                defaultAirbyteSchema: module.defaultAirbyteSchema,
                defaultScheduleEveryMinutes:
                  manifest.timing.scheduleEveryMinutes,
                displayName: module.displayName,
                id: module.id,
                rateLimitPolicy: manifest.capabilities.rateLimit ?? {},
                reportingStreamRequirements: module.reportingStreamRequirements,
                reportingViews: module.reportingViews,
                sourceAccountId: manifestSourceAccountId(
                  manifest,
                  tenantSourceTemplateForProvider(provider, {
                    identity: IDENTITIES[provider],
                    startDate: "2026-11-01",
                  })
                ),
                sourceConfigSecret: module.sourceConfigSecret,
                sourceIdentity: module.sourceIdentity(
                  tenantSourceTemplateForProvider(provider, {
                    identity: IDENTITIES[provider],
                    startDate: "2026-11-01",
                  })
                ),
                sourceImage: module.sourceImage,
                stateSecret: module.stateSecret,
                streamName: module.streamName,
              },
            ];
          })
        )
      )
    ).toMatchFileSnapshot(golden("provider-modules.json"));
  });

  it("pins the credential vocabulary", async () => {
    await expect(
      serialize({
        clientScopedRoles: [...CLIENT_SCOPED_ROLES].filter((role) => {
          // Destination roles, and the roles the golden manifests scope.
          const scope = credentialRoleScopes(providerManifests).get(role);
          return (
            scope === undefined ||
            credentialRoleScopes(GOLDEN_MANIFESTS).get(role) === "client"
          );
        }),
        coordinates: Object.fromEntries(
          GOLDEN_PROVIDERS.map((provider) => [
            provider,
            tenantCredentialCoordinates(CLIENT_KEY, provider),
          ])
        ),
        dispatchPinnedRoles: Object.fromEntries(
          GOLDEN_PROVIDERS.map((provider) => [
            provider,
            dispatchPinnedRole(provider),
          ])
        ),
        providerHandleSubjects: Object.fromEntries(
          GOLDEN_PROVIDERS.map((provider) => [
            provider,
            providerHandleSubject(provider),
          ])
        ),
        sourcePlacementPaths: Object.fromEntries(
          GOLDEN_PROVIDERS.flatMap((provider) =>
            TENANT_SOURCE_CREDENTIAL_ROLES[provider].map(
              (role) =>
                [role, sourceCredentialRole(provider, role)?.placement] as const
            )
          ).toSorted(([left], [right]) => (left < right ? -1 : 1))
        ),
        tenantSourceCredentialRoles: goldenEntries(
          TENANT_SOURCE_CREDENTIAL_ROLES
        ),
      })
    ).toMatchFileSnapshot(golden("credentials.json"));
  });
});
