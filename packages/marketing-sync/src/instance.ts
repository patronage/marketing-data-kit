import { z } from "zod";

import type { AdsSyncProvider, ProviderManifest } from "./provider-contract.js";
import { providerCloudflareNames } from "./provider-names.js";
import { providerManifests, recordByProvider } from "./providers.js";
import type { ManifestOf } from "./providers.js";

/** One provider's source binding name, by the naming rule. */
type SourceBindingName<Provider extends string> =
  `AIRBYTE_${Uppercase<Provider>}_SOURCE`;

type RequiresNamespaceId<Provider extends AdsSyncProvider> =
  ManifestOf<Provider>["runner"] extends { readonly requiresNamespaceId: true }
    ? Provider
    : never;

/** The namespace ids a descriptor states, with each one's optionality. */
export type AdsSyncContainerNamespaceIds = {
  readonly [
    Provider in AdsSyncProvider as SourceBindingName<
      RequiresNamespaceId<Provider>
    >
  ]: string;
} & {
  readonly [
    Provider in AdsSyncProvider as SourceBindingName<
      Exclude<Provider, RequiresNamespaceId<Provider>>
    >
  ]?: string;
} & { readonly AIRBYTE_POSTGRES_DESTINATION: string };

type RequiresAccounts<Provider extends AdsSyncProvider> =
  ManifestOf<Provider>["identity"] extends { readonly requiresAccounts: true }
    ? Provider
    : never;

/**
 * The frozen account snapshot, keyed by provider id. A provider's entry is
 * optional unless its manifest declares `identity.requiresAccounts`.
 */
export type AdsSyncAccounts = {
  [Provider in AdsSyncProvider as RequiresAccounts<Provider>]: string[];
} & {
  [
    Provider in AdsSyncProvider as Exclude<Provider, RequiresAccounts<Provider>>
  ]?: string[];
};

/** A connection profile key: `<id>_<name>` for each manifest profile. */
export type AdsSyncConnectionProfile = {
  [
    Provider in AdsSyncProvider
  ]: `${Provider}_${ManifestOf<Provider>["streams"]["profiles"][number]["name"]}`;
}[AdsSyncProvider];

const slugSchema = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
const postgresIdentifierSchema = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z_][a-z0-9_]*$/u);
const planetScaleBranchIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+$/u);
const cloudflareNamespaceIdSchema = z.string().regex(/^[a-f0-9]{32}$/u);
/** The destination container every one-off deployment runs. */
const DESTINATION_BINDING = "AIRBYTE_POSTGRES_DESTINATION";

/**
 * One namespace id per source binding, named by the naming rule, then the
 * destination's. A source's id is optional unless its manifest declares it
 * required (`runner.requiresNamespaceId`), so a source no deployment runs yet
 * never becomes a required key in an existing descriptor (ADR 0070, amended).
 */
const containerNamespaceIdsShape = (
  manifests: readonly ProviderManifest[]
) => ({
  ...Object.fromEntries(
    manifests.map((manifest) => [
      providerCloudflareNames(manifest.id).bindingName,
      manifest.runner.requiresNamespaceId
        ? cloudflareNamespaceIdSchema
        : cloudflareNamespaceIdSchema.optional(),
    ])
  ),
  [DESTINATION_BINDING]: cloudflareNamespaceIdSchema,
});

const adsSyncContainerNamespaceIdsSchema = z.strictObject(
  containerNamespaceIdsShape(providerManifests)
) as unknown as z.ZodType<
  AdsSyncContainerNamespaceIds,
  AdsSyncContainerNamespaceIds
>;
const postgresHostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/u);

const PLACEHOLDER_IDENTITY_VALUES = new Set([
  "client-key",
  "database",
  "host",
  "instance-key",
  "organization",
  "placeholder",
  "role",
  "your-client",
]);
const PLACEHOLDER_HOST_VALUES = new Set(["your-host.pg.psdb.cloud"]);

const isPlaceholderIdentity = (value: string, field: string) => {
  const normalized = value.trim().toLowerCase();
  return (
    PLACEHOLDER_IDENTITY_VALUES.has(normalized) ||
    (field === "host" && PLACEHOLDER_HOST_VALUES.has(normalized))
  );
};

export const adsSyncInstanceModeSchema = z.enum([
  "provisioning",
  "disabled",
  "canary",
  "backfill",
  "scheduled",
]);

/** Each connection profile key, `<id>_<name>`, and the provider it syncs. */
export const connectionProfileProvidersOf = <Id extends string>(
  manifests: readonly ProviderManifest<Id>[]
): Readonly<Record<string, Id>> =>
  Object.fromEntries(
    manifests.flatMap((manifest) =>
      manifest.streams.profiles.map(({ name }) => [
        `${manifest.id}_${name}`,
        manifest.id,
      ])
    )
  );

const profileProvider = connectionProfileProvidersOf(
  providerManifests
) as Readonly<Record<AdsSyncConnectionProfile, AdsSyncProvider>>;

/** The connection profiles, sorted by profile key (ADR 0070 decision 6). */
export const adsSyncConnectionProfileSchema = z.enum(
  Object.keys(profileProvider).toSorted() as [
    AdsSyncConnectionProfile,
    ...AdsSyncConnectionProfile[],
  ]
);

/**
 * The frozen account snapshot for a manifest list, keyed by provider id. Each
 * account coordinate is validated by its manifest's `identity.accountSchema`.
 * A provider's entry is optional unless its manifest declares
 * `identity.requiresAccounts`, so a source joining the package never makes an
 * existing descriptor stop parsing (ADR 0070, amended).
 */
export const adsSyncAccountsSchemaOf = (
  manifests: readonly ProviderManifest[]
) =>
  z.strictObject(
    Object.fromEntries(
      manifests.map(({ id, identity }) => {
        const accounts = z.array(identity.accountSchema);
        return [id, identity.requiresAccounts ? accounts : accounts.optional()];
      })
    )
  );

/** The account snapshot for the package's providers. */
export const adsSyncAccountsSchema = adsSyncAccountsSchemaOf(
  providerManifests
) as unknown as z.ZodType<AdsSyncAccounts, AdsSyncAccounts>;

const adsSyncPlacementSchema = z.union([
  z.strictObject({
    region: z.literal("aws:us-west-2"),
  }),
  z.strictObject({
    mode: z.literal("default"),
  }),
]);

const adsSyncInstanceIdentityShape = {
  clientKey: slugSchema,
  connections: z.array(adsSyncConnectionProfileSchema).min(1),
  containerNamespaceIds: adsSyncContainerNamespaceIdsSchema,
  containerNameSuffix: slugSchema.optional(),
  hyperdriveId: z.string().regex(/^[a-f0-9]{32}$/u),
  instanceKey: slugSchema,
  placement: adsSyncPlacementSchema,
  postgres: z.strictObject({
    airbyteRole: postgresIdentifierSchema,
    branch: slugSchema,
    branchId: planetScaleBranchIdSchema,
    database: slugSchema,
    host: postgresHostSchema,
    migrationRole: postgresIdentifierSchema,
    organization: slugSchema,
    port: z.number().int().positive().max(65_535).default(5432),
    postgresDatabase: postgresIdentifierSchema.default("postgres"),
    runtimeRole: postgresIdentifierSchema,
  }),
  resourcePrefix: slugSchema,
} as const;

/**
 * One one-off Ads Sync deployment descriptor.
 *
 * `schemaVersion` 4 is the only shape this contract accepts. It is still
 * declared because the reader routes on it: a descriptor that declares
 * version 3 is a shared-runtime tenant and belongs to a different loader.
 *
 * The Tenant Provider Account row in Loop D1 is authoritative for provider
 * identity; the `accounts` block is a frozen snapshot for this stack's deploy
 * lane and is not reconciled.
 */
export const adsSyncInstanceSpecSchema = z
  .strictObject({
    ...adsSyncInstanceIdentityShape,
    accounts: adsSyncAccountsSchema,
    schemaVersion: z.literal(4),
  })
  .superRefine((spec, context) => {
    if (!spec.resourcePrefix.includes(spec.clientKey)) {
      context.addIssue({
        code: "custom",
        message: "resourcePrefix must contain clientKey.",
        path: ["resourcePrefix"],
      });
    }
    if (!spec.resourcePrefix.includes("ads-sync")) {
      context.addIssue({
        code: "custom",
        message: 'resourcePrefix must contain the "ads-sync" namespace.',
        path: ["resourcePrefix"],
      });
    }

    const identityFields = [
      ["clientKey", spec.clientKey],
      ["instanceKey", spec.instanceKey],
      ["resourcePrefix", spec.resourcePrefix],
      ["postgres", "organization", spec.postgres.organization],
      ["postgres", "database", spec.postgres.database],
      ["postgres", "branch", spec.postgres.branch],
      ["postgres", "host", spec.postgres.host],
      ["postgres", "migrationRole", spec.postgres.migrationRole],
      ["postgres", "runtimeRole", spec.postgres.runtimeRole],
      ["postgres", "airbyteRole", spec.postgres.airbyteRole],
    ] as const;
    for (const field of identityFields) {
      const value = field.at(-1);
      if (
        typeof value === "string" &&
        isPlaceholderIdentity(value, field.at(-2) ?? field[0])
      ) {
        context.addIssue({
          code: "custom",
          message: `Placeholder identity is not allowed for ${field
            .slice(0, -1)
            .join(".")}.`,
          path: field.slice(0, -1),
        });
      }
    }
  });

export type AdsSyncInstanceMode = z.infer<typeof adsSyncInstanceModeSchema>;
export type AdsSyncInstanceSpec = z.infer<typeof adsSyncInstanceSpecSchema>;
export type AdsSyncInstanceSpecInput = z.input<
  typeof adsSyncInstanceSpecSchema
>;

const providerSecrets = recordByProvider(providerManifests, ({ secrets }) => ({
  optional: [secrets.state],
  required: [secrets.sourceConfig],
}));

export const defineAdsSyncInstance = (input: unknown): AdsSyncInstanceSpec => {
  const spec = adsSyncInstanceSpecSchema.parse(input);
  if (new Set(spec.connections).size !== spec.connections.length) {
    throw new Error("Ads Sync instance connection profiles must be unique.");
  }
  for (const connection of spec.connections) {
    const provider = profileProvider[connection];
    const accounts: readonly string[] | undefined = provider
      ? spec.accounts[provider]
      : undefined;
    if (!accounts || accounts.length === 0) {
      throw new Error(
        `Ads Sync connection ${connection} requires a matching descriptor account.`
      );
    }
  }
  for (const [provider, accountIds = []] of Object.entries<
    readonly string[] | undefined
  >(spec.accounts)) {
    if (new Set(accountIds).size !== accountIds.length) {
      throw new Error(
        `Ads Sync descriptor accounts.${provider} must be unique.`
      );
    }
  }
  return spec;
};

export const resolveAdsSyncInstanceDeployment = (
  input: AdsSyncInstanceSpecInput
) => {
  const spec = defineAdsSyncInstance(input);
  const providers = [
    ...new Set(
      spec.connections.flatMap((profile) => profileProvider[profile] ?? [])
    ),
  ].toSorted();
  const common = {
    clientKey: spec.clientKey,
    connectionProfiles: spec.connections,
    containerNamespaceIds: spec.containerNamespaceIds,
    ...(spec.containerNameSuffix
      ? { containerNameSuffix: spec.containerNameSuffix }
      : {}),
    hyperdriveId: spec.hyperdriveId,
    instanceKey: spec.instanceKey,
    optionalSecretNames: providers.flatMap(
      (provider) => providerSecrets[provider].optional
    ),
    placement: spec.placement,
    postgres: spec.postgres,
    providers,
    r2Name: `${spec.resourcePrefix}-raw`,
    requiredSecretNames: [
      "ADS_SYNC_RUNNER_TOKEN",
      "POSTGRES_DESTINATION_CONFIG_JSON",
      ...providers.flatMap((provider) => providerSecrets[provider].required),
    ],
    workerName: `${spec.resourcePrefix}-container-runner`,
    workflowName: `${spec.resourcePrefix}-workflow`,
  } as const;
  return {
    ...common,
    crons: ["*/15 * * * *"],
    disabled: false,
    schemaVersion: spec.schemaVersion,
  } as const;
};

export interface AdsSyncModeTransitionEvidence {
  backfillComplete?: boolean;
  canaryPassed?: boolean;
  comparisonPassed?: boolean;
}

export const planAdsSyncModeTransition = ({
  evidence = {},
  from,
  to,
}: {
  evidence?: AdsSyncModeTransitionEvidence;
  from: AdsSyncInstanceMode;
  to: AdsSyncInstanceMode;
}) => {
  if (from === to) {
    return { changed: false, from, requiredEvidence: [], to } as const;
  }
  if (to === "disabled") {
    return { changed: true, from, requiredEvidence: [], to } as const;
  }
  const allowed =
    (from === "disabled" && to === "canary") ||
    (from === "canary" && to === "backfill") ||
    (from === "canary" && to === "scheduled") ||
    (from === "backfill" && to === "scheduled");
  if (!allowed) {
    throw new Error(`Unsupported Ads Sync mode transition: ${from} -> ${to}`);
  }
  let requiredEvidence: (keyof AdsSyncModeTransitionEvidence)[] = [];
  if (to === "backfill") {
    requiredEvidence = ["canaryPassed"];
  } else if (to === "scheduled") {
    requiredEvidence = ["canaryPassed", "backfillComplete", "comparisonPassed"];
  }
  const missing = requiredEvidence.filter((key) => evidence[key] !== true);
  if (missing.length > 0) {
    throw new Error(
      `Ads Sync transition ${from} -> ${to} is missing evidence: ${missing.join(", ")}`
    );
  }
  return { changed: true, from, requiredEvidence, to } as const;
};
