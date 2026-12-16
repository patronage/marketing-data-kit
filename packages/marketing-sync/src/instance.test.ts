import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  adsSyncAccountsSchemaOf,
  adsSyncConnectionProfileSchema,
  connectionProfileProvidersOf,
  defineAdsSyncInstance,
  planAdsSyncModeTransition,
  resolveAdsSyncInstanceDeployment,
} from "./instance.js";
import { providerManifest, providerManifests } from "./providers.js";

const containerNamespaceIds = {
  AIRBYTE_GOOGLE_ADS_SOURCE: "b".repeat(32),
  AIRBYTE_META_ADS_SOURCE: "c".repeat(32),
  AIRBYTE_POSTGRES_DESTINATION: "d".repeat(32),
};

/** The only descriptor shape the one-off contract accepts. */
const instance = {
  accounts: {
    google_ads: ["1234567890"],
    google_search_console: [],
    meta_ads: ["2345678901"],
  },
  clientKey: "example",
  connections: ["google_ads_default"] as "google_ads_default"[],
  containerNamespaceIds,
  hyperdriveId: "a".repeat(32),
  instanceKey: "example",
  placement: { region: "aws:us-west-2" as const },
  postgres: {
    airbyteRole: "example_airbyte",
    branch: "main",
    branchId: "branchid",
    database: "example-ads-sync",
    host: "example.pg.psdb.cloud",
    migrationRole: "example_migration",
    organization: "example-org",
    runtimeRole: "example_runtime",
  },
  resourcePrefix: "paitronage-ads-sync-example",
  schemaVersion: 4 as const,
};

describe("Ads Sync instance contract", () => {
  it("derives isolated resource identities and the thin scheduler", () => {
    expect(resolveAdsSyncInstanceDeployment(instance)).toMatchObject({
      connectionProfiles: ["google_ads_default"],
      crons: ["*/15 * * * *"],
      disabled: false,
      providers: ["google_ads"],
      r2Name: "paitronage-ads-sync-example-raw",
      requiredSecretNames: [
        "ADS_SYNC_RUNNER_TOKEN",
        "POSTGRES_DESTINATION_CONFIG_JSON",
        "GOOGLE_ADS_SOURCE_CONFIG_JSON",
      ],
      schemaVersion: 4,
      workerName: "paitronage-ads-sync-example-container-runner",
      workflowName: "paitronage-ads-sync-example-workflow",
    });
  });

  it("makes a deployment lifecycle-invariant and account-free", () => {
    const deployment = resolveAdsSyncInstanceDeployment(instance);

    // A descriptor states identity, not lifecycle: the deployment carries no
    // mode, and the account snapshot never reaches deployment identity.
    expect(deployment).not.toHaveProperty("mode");
    expect(deployment).not.toHaveProperty("accounts");
  });

  it("rejects the retired lifecycle and version fields", () => {
    // Versions 1 and 2 are gone, so their fields are unrecognized keys and a
    // descriptor that still declares one of those versions does not parse.
    expect(() =>
      defineAdsSyncInstance({ ...instance, mode: "disabled" })
    ).toThrow(/Unrecognized key/u);
    expect(() =>
      defineAdsSyncInstance({ ...instance, qualification: {} })
    ).toThrow(/Unrecognized key/u);
    for (const schemaVersion of [1, 2]) {
      expect(() =>
        defineAdsSyncInstance({ ...instance, schemaVersion })
      ).toThrow(/schemaVersion/u);
    }
  });

  it("requires an account snapshot for every enabled provider", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        connections: ["google_search_console_default"],
      })
    ).toThrow(/requires a matching descriptor account/u);
  });

  it("rejects duplicate account ids within one provider list", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        accounts: {
          ...instance.accounts,
          google_ads: ["1234567890", "1234567890"],
        },
      })
    ).toThrow(/accounts\.google_ads must be unique/u);
  });

  it("keys the account snapshot by provider id", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        accounts: { googleAds: ["1234567890"], ...instance.accounts },
      })
    ).toThrow(/Unrecognized key/u);
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        accounts: {
          ...instance.accounts,
          google_search_console: ["not-a-property"],
        },
      })
    ).toThrow(/sc-domain values or HTTPS URLs/u);
  });

  it("requires a namespace id only where the manifest declares it", () => {
    const { AIRBYTE_META_ADS_SOURCE: _meta, ...withoutMeta } =
      containerNamespaceIds;
    expect(() =>
      defineAdsSyncInstance({ ...instance, containerNamespaceIds: withoutMeta })
    ).toThrow(/AIRBYTE_META_ADS_SOURCE/u);
    expect(
      defineAdsSyncInstance({
        ...instance,
        containerNamespaceIds: {
          ...containerNamespaceIds,
          AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE: "e".repeat(32),
        },
      }).containerNamespaceIds
    ).toHaveProperty("AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE");
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        containerNamespaceIds: {
          ...containerNamespaceIds,
          AIRBYTE_UNKNOWN_SOURCE: "e".repeat(32),
        },
      })
    ).toThrow(/Unrecognized key/u);
  });

  it("lists the connection profiles sorted by profile key", () => {
    const { options } = adsSyncConnectionProfileSchema;
    // The three live sources' profiles, in the enum's own order.
    const live = new Set<string>([
      "google_ads_default",
      "google_search_console_default",
      "meta_ads_metadata",
      "meta_ads_performance",
    ]);
    expect(options.filter((profile) => live.has(profile))).toStrictEqual([
      "google_ads_default",
      "google_search_console_default",
      "meta_ads_metadata",
      "meta_ads_performance",
    ]);
    // Every profile the registry's manifests declare, and nothing else.
    expect(options.toSorted()).toStrictEqual(
      Object.keys(connectionProfileProvidersOf(providerManifests)).toSorted()
    );
    expect(options).toStrictEqual(
      options.toSorted((left, right) => (left < right ? -1 : 1))
    );
  });

  it("requires an account entry only where the manifest declares it", () => {
    const declared = providerManifest("google_ads");
    const { requiresAccounts: _required, ...identity } = declared.identity;
    const schema = adsSyncAccountsSchemaOf([
      declared,
      { ...declared, id: "example_ads", identity },
    ]);
    expect(schema.parse({ google_ads: ["1234567890"] })).toStrictEqual({
      google_ads: ["1234567890"],
    });
    expect(
      schema.parse({ example_ads: ["2345678901"], google_ads: [] })
    ).toStrictEqual({ example_ads: ["2345678901"], google_ads: [] });
    expect(() => schema.parse({ example_ads: ["2345678901"] })).toThrow(
      /google_ads/u
    );
    expect(() =>
      schema.parse({ example_ads: ["not-numeric"], google_ads: [] })
    ).toThrow(/example_ads/u);
    for (const provider of [
      "google_ads",
      "google_search_console",
      "meta_ads",
    ] as const) {
      expect(providerManifest(provider).identity.requiresAccounts).toBeTruthy();
    }
  });

  it.each([
    ["sample-one", "paitronage-ads-sync-sample-one"],
    ["sample-two", "paitronage-ads-sync-sample-two"],
    ["patronage", "patronage-ads-sync"],
  ])("accepts the %s resource namespace", (clientKey, resourcePrefix) => {
    expect(
      defineAdsSyncInstance({
        ...instance,
        clientKey,
        instanceKey: clientKey,
        resourcePrefix,
      })
    ).toMatchObject({ clientKey, resourcePrefix, schemaVersion: 4 });
  });

  it("rejects a resource namespace for a different client", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        clientKey: "sample-two",
        instanceKey: "sample-two",
        resourcePrefix: "patronage-ads-sync",
      })
    ).toThrow(/resourcePrefix must contain clientKey/u);
  });

  it("rejects exact placeholder identities without matching host substrings", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        clientKey: "placeholder",
        instanceKey: "placeholder",
        resourcePrefix: "placeholder-ads-sync",
      })
    ).toThrow(/Placeholder identity/u);
    expect(
      defineAdsSyncInstance({
        ...instance,
        postgres: { ...instance.postgres, host: "example.pg.psdb.cloud" },
      })
    ).toMatchObject({ schemaVersion: 4 });
  });

  it("derives both providers without duplicating shared secrets", () => {
    const deployment = resolveAdsSyncInstanceDeployment({
      ...instance,
      connections: [
        "google_ads_default",
        "meta_ads_performance",
        "meta_ads_metadata",
      ],
    });
    expect(deployment.providers).toStrictEqual(["google_ads", "meta_ads"]);
    expect(new Set(deployment.requiredSecretNames).size).toBe(
      deployment.requiredSecretNames.length
    );
  });

  it.each(["patronage", "sample-one", "sample-two", "fictional"])(
    "resolves the %s shape through the same public planner",
    (clientKey) => {
      const deployment = resolveAdsSyncInstanceDeployment({
        ...instance,
        clientKey,
        instanceKey: clientKey,
        resourcePrefix: `paitronage-ads-sync-${clientKey}`,
      });

      expect(deployment).toMatchObject({
        clientKey,
        instanceKey: clientKey,
        workerName: `paitronage-ads-sync-${clientKey}-container-runner`,
      });
    }
  );

  it("rejects duplicate profiles and unsafe resource identifiers", () => {
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        connections: ["google_ads_default", "google_ads_default"],
      })
    ).toThrow(/must be unique/u);
    expect(() =>
      defineAdsSyncInstance({ ...instance, resourcePrefix: "Unsafe_Name" })
    ).toThrow(/Invalid string/u);
    expect(() =>
      defineAdsSyncInstance({ ...instance, secret: "must-not-be-accepted" })
    ).toThrow(/Unrecognized key/u);
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        containerNamespaceIds: {
          ...instance.containerNamespaceIds,
          AIRBYTE_GOOGLE_ADS_SOURCE: "not-a-namespace-id",
        },
      })
    ).toThrow(/Invalid string/u);
    expect(() =>
      defineAdsSyncInstance({
        ...instance,
        postgres: { ...instance.postgres, runtimeRole: 'unsafe"role' },
      })
    ).toThrow(/Invalid string/u);
  });
});

/**
 * Every descriptor shape this file states, by name. Their parsed specs, their
 * deployments and the refusals below were pinned before account keys became
 * optional (#2538), so a source joining the package cannot change them.
 */
const DESCRIPTORS = {
  example: instance,
  fictional: {
    ...instance,
    clientKey: "fictional",
    instanceKey: "fictional",
    resourcePrefix: "paitronage-ads-sync-fictional",
  },
  patronage: {
    ...instance,
    clientKey: "patronage",
    instanceKey: "patronage",
    resourcePrefix: "patronage-ads-sync",
  },
  "sample-one": {
    ...instance,
    clientKey: "sample-one",
    instanceKey: "sample-one",
    resourcePrefix: "paitronage-ads-sync-sample-one",
  },
  "sample-two": {
    ...instance,
    clientKey: "sample-two",
    instanceKey: "sample-two",
    resourcePrefix: "paitronage-ads-sync-sample-two",
  },
  "every-profile": {
    ...instance,
    accounts: {
      google_ads: ["1234567890"],
      google_search_console: ["sc-domain:example.invalid"],
      meta_ads: ["2345678901"],
    },
    connections: [
      "google_ads_default",
      "google_search_console_default",
      "meta_ads_metadata",
      "meta_ads_performance",
    ] as (
      | "google_ads_default"
      | "google_search_console_default"
      | "meta_ads_metadata"
      | "meta_ads_performance"
    )[],
    containerNamespaceIds: {
      ...containerNamespaceIds,
      AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE: "e".repeat(32),
    },
  },
};

const DESCRIPTOR_GOLDENS = "./__snapshots__/instance-goldens";

const refusal = (input: unknown) => {
  try {
    defineAdsSyncInstance(input);
  } catch (error) {
    if (error instanceof ZodError) {
      return error.issues;
    }
    return error instanceof Error ? error.message : String(error);
  }
  return "accepted";
};

const golden = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("existing descriptors (golden)", () => {
  it.each(Object.entries(DESCRIPTORS))(
    "parses and resolves the %s descriptor as before",
    async (name, descriptor) => {
      await expect(
        golden({
          deployment: resolveAdsSyncInstanceDeployment(descriptor),
          spec: defineAdsSyncInstance(descriptor),
        })
      ).toMatchFileSnapshot(`${DESCRIPTOR_GOLDENS}/${name}.json.txt`);
    }
  );

  it("refuses a missing account key for each live source as before", async () => {
    const withoutAccount = (provider: keyof typeof instance.accounts) => {
      const accounts = Object.fromEntries(
        Object.entries(instance.accounts).filter(([key]) => key !== provider)
      );
      return refusal({ ...instance, accounts });
    };
    await expect(
      golden({
        google_ads: withoutAccount("google_ads"),
        google_search_console: withoutAccount("google_search_console"),
        meta_ads: withoutAccount("meta_ads"),
        noAccounts: refusal({ ...instance, accounts: undefined }),
      })
    ).toMatchFileSnapshot(
      `${DESCRIPTOR_GOLDENS}/missing-account-refusals.json.txt`
    );
  });
});

describe("Ads Sync mode transitions", () => {
  it("requires canary, backfill, and comparison evidence for scheduling", () => {
    expect(() =>
      planAdsSyncModeTransition({
        evidence: { canaryPassed: true, comparisonPassed: true },
        from: "canary",
        to: "scheduled",
      })
    ).toThrow(/backfillComplete/u);
    expect(() =>
      planAdsSyncModeTransition({
        evidence: { canaryPassed: true },
        from: "backfill",
        to: "scheduled",
      })
    ).toThrow(/backfillComplete, comparisonPassed/u);
    expect(
      planAdsSyncModeTransition({
        evidence: {
          backfillComplete: true,
          canaryPassed: true,
          comparisonPassed: true,
        },
        from: "backfill",
        to: "scheduled",
      })
    ).toMatchObject({ changed: true, to: "scheduled" });
  });

  it("always permits returning an instance to disabled", () => {
    expect(
      planAdsSyncModeTransition({ from: "scheduled", to: "disabled" })
    ).toMatchObject({ changed: true, to: "disabled" });
  });
});
