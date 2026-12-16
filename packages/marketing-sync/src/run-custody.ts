/**
 * Custody adapter boundary for Qualified Runs (ADR 0047).
 *
 * The run seam never reads deployment secrets itself. A caller-supplied
 * custody adapter resolves secret material for exactly one Sync Connection.
 * The seam accepts the resolved material and nothing else: no routing, no
 * secret names, no environment object.
 *
 * This module ships both custody modes behind that one interface:
 *
 * - the single-tenant adapter (Worker secrets, or the local Wrangler dev vars
 *   file) and the managed-secret contract that fences it;
 * - the multi-tenant adapter, which resolves version-pinned store entries for
 *   exactly one tenant connection and emits one non-secret Binding Receipt per
 *   Qualified Run (ADR 0054 decisions 1, 2, and 7).
 */
import type { SyncConnectionDefinition } from "./core.js";
import {
  OPTIONAL_TENANT_DESTINATION_CREDENTIAL_ROLES,
  TENANT_DESTINATION_CREDENTIAL_ROLES,
  TENANT_SOURCE_CREDENTIAL_ROLES,
  tenantCredentialHandleKey,
  WORKER_SECRET_CUSTODY_ROLE,
} from "./credentials.js";
import type { AdsSyncProvider, ProviderManifest } from "./provider-contract.js";
import { providerManifests } from "./providers.js";

export const ADS_SYNC_RUNNER_TOKEN_SECRET_NAME = "ADS_SYNC_RUNNER_TOKEN";
export const POSTGRES_DESTINATION_CONFIG_SECRET_NAME =
  "POSTGRES_DESTINATION_CONFIG_JSON";

/**
 * Every deployment secret name the single-tenant custody mode manages.
 *
 * The set is derived from the Provider Manifests, so a provider that
 * joins the package joins the fence at the same time. Bootstrap and
 * lifecycle tooling use this set to detect undeclared or stale managed
 * secrets.
 */
export const managedSecretNamesOf = (
  manifests: readonly ProviderManifest[]
): ReadonlySet<string> =>
  new Set([
    ADS_SYNC_RUNNER_TOKEN_SECRET_NAME,
    POSTGRES_DESTINATION_CONFIG_SECRET_NAME,
    ...manifests.flatMap(({ secrets }) => [
      secrets.sourceConfig,
      secrets.state,
    ]),
  ]);

export const ADS_SYNC_MANAGED_SECRET_NAMES: ReadonlySet<string> =
  managedSecretNamesOf(providerManifests);

/**
 * Resolves secret material for one Sync Connection.
 *
 * Implementations own where secrets live. The seam only receives the parsed
 * JSON values. Every method receives the connection so an adapter can bind
 * material to the exact connection version it serves.
 */
export interface QualifiedRunCustodyAdapter {
  /** Destination connector config JSON for this connection's write. */
  destinationConfig: (connection: SyncConnectionDefinition) => Promise<unknown>;
  /**
   * Seed state used when the control store has no committed state for the
   * connection. Return `undefined` when no seed exists.
   */
  seedState: (connection: SyncConnectionDefinition) => Promise<unknown>;
  /** Source connector config JSON, including provider OAuth material. */
  sourceConfig: (connection: SyncConnectionDefinition) => Promise<unknown>;
}

export class CustodyFenceError extends Error {
  override name = "CustodyFenceError";
}

/**
 * Single-tenant custody: secrets are string fields on the deployment
 * environment (Cloudflare Worker secrets, or the local Wrangler dev vars file).
 *
 * The adapter reads only names inside `ADS_SYNC_MANAGED_SECRET_NAMES`, and
 * only the names the connection itself references. Any other name fails
 * closed with `CustodyFenceError`, so a connection row cannot route the seam
 * to an arbitrary environment field.
 */
export function workerSecretsCustodyAdapter(
  secrets: Readonly<Record<string, string | undefined>>
): QualifiedRunCustodyAdapter {
  // A fence violation rejects instead of throwing synchronously, so callers
  // see one failure shape.
  return {
    destinationConfig: () =>
      settle(() =>
        requireManagedJsonSecret(
          secrets,
          POSTGRES_DESTINATION_CONFIG_SECRET_NAME
        )
      ),
    seedState: (connection) =>
      settle(() =>
        optionalManagedJsonSecret(secrets, connection.stateConfigRef)
      ),
    sourceConfig: (connection) =>
      settle(() =>
        requireManagedJsonSecret(secrets, connection.sourceConfigRef)
      ),
  };
}

function settle<T>(read: () => T): Promise<T> {
  try {
    return Promise.resolve(read());
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

export function assertManagedSecretName(name: string) {
  if (!ADS_SYNC_MANAGED_SECRET_NAMES.has(name)) {
    throw new CustodyFenceError(
      `${name} is not an Ads Sync managed secret name; the run seam refuses to resolve it`
    );
  }
}

export function requireManagedJsonSecret(
  secrets: Readonly<Record<string, string | undefined>>,
  name: string
) {
  assertManagedSecretName(name);
  const value = secrets[name]?.trim();
  if (!value) {
    throw new Error(`${name} secret is not configured`);
  }
  return parseJsonSecret(name, value);
}

export function optionalManagedJsonSecret(
  secrets: Readonly<Record<string, string | undefined>>,
  name: string
) {
  assertManagedSecretName(name);
  const value = secrets[name]?.trim();
  if (!value) {
    return;
  }
  return parseJsonSecret(name, value);
}

function parseJsonSecret(name: string, value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
}

/**
 * Multi-tenant custody (ADR 0047 Loop mode, mechanics in ADR 0054).
 *
 * Every tenant-scoped credential is an immutable, version-pinned entry in the
 * Cloudflare secrets store. A connection references entries by name and
 * version; the server resolves them at dispatch. A client or a browser never
 * names a secret and never supplies a value.
 */

/** The Binding Receipt shape this package emits. */
export const BINDING_RECEIPT_SCHEMA_VERSION = 1;

/** The store entry name shape ADR 0054 decision 1 derives. */
export const SECRET_REF_NAME_PATTERN =
  /^(?<handleKey>[a-z0-9_]+)__(?<property>[a-z0-9_]+)__v(?<version>[1-9][0-9]*)$/u;

/**
 * Where one credential's material physically lives in a deployment.
 *
 * `secrets-store` is the rule. `worker-secret` is the hybrid-custody
 * exception (ADR 0054 amendment): a value larger than the Secrets Store entry
 * cap rides as a classic Worker secret instead. The exception changes the read
 * path and nothing else. The entry is still named by derivation, still pinned
 * by version, and still named in the receipt, so the surface is a deployment
 * fact and never a weaker custody rule.
 */
export const TENANT_SECRET_CUSTODY_SURFACES = [
  "secrets-store",
  "worker-secret",
] as const;

export type TenantSecretCustodySurface =
  (typeof TENANT_SECRET_CUSTODY_SURFACES)[number];

/**
 * A Secret Ref is the complete triple store id, secret name, secret version. A
 * ref that names only part of the triple is not a ref.
 *
 * `custody` states the read path. It defaults to the store, so a ref that says
 * nothing is a store ref.
 */
export interface SecretRef {
  custody?: TenantSecretCustodySurface;
  secretName: string;
  secretVersion: number;
  storeId: string;
}

/** The read path a ref names, with the default applied. */
export const secretRefCustody = (ref: SecretRef): TenantSecretCustodySurface =>
  ref.custody ?? "secrets-store";

/**
 * Where one resolved value lands inside an assembled connector config.
 *
 * `select` derives the placed value from the stored value. It is how a stored
 * connection string yields a username and a password, and how a stored
 * service-account key is exchanged for a bounded access token before it
 * reaches a container. The default places the stored value unchanged.
 */
export interface CredentialPlacement {
  path: readonly string[];
  /**
   * Whether the placed value is secret material. It defaults to `true`.
   *
   * A stored connection string carries a password and a hostname in one
   * entry. The password is material; the hostname is a coordinate the receipt
   * may legitimately resemble. Only material is held against the receipt, so
   * a tenant whose database is named after one of its own handles does not
   * fail every run on a substring collision.
   *
   * Set this to `false` only for a value that is safe in a log. Getting it
   * wrong puts material past the leak check, so the default is the safe one.
   */
  secret?: boolean;
  select?: (value: string) => Promise<string> | string;
}

/** One Credential Role of one credential set, pinned at one version. */
export interface TenantCredentialBinding {
  handle: string;
  placements: readonly CredentialPlacement[];
  property: string;
  ref: SecretRef;
  role: string;
  target: "destination" | "source";
}

/** The qualification coordinates a receipt echoes back. */
export interface TenantCustodyContext {
  connectionId: string;
  connectionVersion: number;
  property: string;
  provider: AdsSyncProvider;
  tenantKey: string;
}

/**
 * Everything one Qualified Run binds: the qualification coordinates, the
 * version-pinned credentials, and the non-secret connector config each
 * credential lands in.
 */
export interface TenantCustodyPlan {
  context: TenantCustodyContext;
  credentials: readonly TenantCredentialBinding[];
  destinationTemplate: Record<string, unknown>;
  seedState?: unknown;
  sourceTemplate: Record<string, unknown>;
}

export interface BindingReceiptEntry {
  custody: TenantSecretCustodySurface;
  role: string;
  secretName: string;
  secretVersion: number;
  storeId: string;
}

/**
 * The non-secret custody record of one Qualified Run. It carries handles,
 * store ids, names, versions, and provider-scoped identifiers. It never
 * carries a value, a fragment of a value, a length, or a hash of a value.
 */
export interface BindingReceipt {
  bindings: readonly BindingReceiptEntry[];
  connectionId: string;
  connectionVersion: number;
  handles: readonly string[];
  property: string;
  provider: AdsSyncProvider;
  resolvedAt: string;
  schemaVersion: typeof BINDING_RECEIPT_SCHEMA_VERSION;
  tenantKey: string;
}

/** Reads one immutable, version-pinned store entry. */
export interface TenantSecretStore {
  read: (ref: SecretRef) => Promise<string | undefined>;
}

export interface TenantCustodyOptions {
  /** Receives the run's one receipt before any material reaches a caller. */
  emitReceipt: (receipt: BindingReceipt) => Promise<void> | void;
  now?: () => Date;
}

/**
 * Multi-tenant custody for exactly one Sync Connection.
 *
 * The adapter resolves every ref once, assembles the source and destination
 * configs, and emits one Binding Receipt. A run with no receipt is not a
 * Qualified Run, so a fence violation, an absent entry, or a failed exchange
 * fails the run closed and emits nothing.
 *
 * Version pinning is the whole staleness story: entries are immutable and the
 * version rides in the name, so a repointed connection resolves a different
 * name and a destroyed old version resolves to nothing.
 */
export function tenantSecretsCustodyAdapter(
  plan: TenantCustodyPlan,
  store: TenantSecretStore,
  options: TenantCustodyOptions
): QualifiedRunCustodyAdapter {
  assertTenantCustodyPlan(plan);
  let resolution: Promise<ResolvedTenantCustody> | undefined;

  const resolveOnce = (connection: SyncConnectionDefinition) => {
    if (connection.connectionId !== plan.context.connectionId) {
      return Promise.reject(
        new CustodyFenceError(
          `custody is bound to connection ${plan.context.connectionId}; it refuses to resolve ${connection.connectionId}`
        )
      );
    }
    resolution ??= resolveTenantCustody(plan, store, options);
    return resolution;
  };

  return {
    destinationConfig: async (connection) => {
      const resolved = await resolveOnce(connection);
      return resolved.destinationConfig;
    },
    seedState: async (connection) => {
      await resolveOnce(connection);
      return plan.seedState;
    },
    sourceConfig: async (connection) => {
      const resolved = await resolveOnce(connection);
      return resolved.sourceConfig;
    },
  };
}

interface ResolvedTenantCustody {
  destinationConfig: Record<string, unknown>;
  receipt: BindingReceipt;
  sourceConfig: Record<string, unknown>;
}

async function resolveTenantCustody(
  plan: TenantCustodyPlan,
  store: TenantSecretStore,
  options: TenantCustodyOptions
): Promise<ResolvedTenantCustody> {
  const resolved = await Promise.all(
    plan.credentials.map(async (credential) => {
      const stored = await readPinnedEntry(store, credential);
      return { credential, placed: await placedValues(credential, stored) };
    })
  );

  const sourceConfig = structuredClone(plan.sourceTemplate);
  const destinationConfig = structuredClone(plan.destinationTemplate);
  const values: string[] = [];

  for (const { credential, placed } of resolved) {
    const target =
      credential.target === "source" ? sourceConfig : destinationConfig;
    for (const [index, value] of placed.entries()) {
      const placement = credential.placements[index];
      if (placement?.secret !== false) {
        values.push(value);
      }
      placeValue(target, placement?.path ?? [], value);
    }
  }

  const receipt: BindingReceipt = {
    bindings: resolved.map(({ credential }) => ({
      custody: secretRefCustody(credential.ref),
      role: credential.role,
      secretName: credential.ref.secretName,
      secretVersion: credential.ref.secretVersion,
      storeId: credential.ref.storeId,
    })),
    connectionId: plan.context.connectionId,
    connectionVersion: plan.context.connectionVersion,
    handles: [
      ...new Set(plan.credentials.map((credential) => credential.handle)),
    ],
    property: plan.context.property,
    provider: plan.context.provider,
    resolvedAt: (options.now?.() ?? new Date()).toISOString(),
    schemaVersion: BINDING_RECEIPT_SCHEMA_VERSION,
    tenantKey: plan.context.tenantKey,
  };

  assertReceiptCarriesNoValue(receipt, values);
  await options.emitReceipt(receipt);

  return { destinationConfig, receipt, sourceConfig };
}

async function readPinnedEntry(
  store: TenantSecretStore,
  credential: TenantCredentialBinding
): Promise<string> {
  const value = await store.read(credential.ref);
  if (!value?.trim()) {
    throw new CustodyFenceError(
      `${credential.ref.secretName} is absent from ${secretRefCustody(credential.ref)} custody on store ${credential.ref.storeId}; the ${credential.role} binding fails closed`
    );
  }
  return value;
}

function placedValues(
  credential: TenantCredentialBinding,
  stored: string
): Promise<string[]> {
  return Promise.all(
    credential.placements.map(async (placement) => {
      const value = await (placement.select?.(stored) ?? stored);
      if (typeof value !== "string" || value.length === 0) {
        throw new CustodyFenceError(
          `${credential.role} placement at ${placement.path.join(".")} produced no value`
        );
      }
      return value;
    })
  );
}

/**
 * The receipt is the record a run artifact, a log, and the admin surface all
 * read, so a value that reached the receipt would leak everywhere at once.
 */
export function assertReceiptCarriesNoValue(
  receipt: object,
  values: readonly string[]
) {
  const serialized = JSON.stringify(receipt);
  const leaked = values.some((value) => {
    const encoded = JSON.stringify(value).slice(1, -1);
    // oxlint-disable-next-line react-doctor/js-set-map-lookups -- These are substring checks against one serialized receipt, not array membership lookups.
    return serialized.includes(value) || serialized.includes(encoded);
  });
  if (leaked) {
    throw new CustodyFenceError(
      "a binding receipt carried resolved secret material and was not emitted"
    );
  }
}

function placeValue(
  target: Record<string, unknown>,
  path: readonly string[],
  value: string
) {
  let cursor = target;
  for (const key of path.slice(0, -1)) {
    const next = cursor[key];
    if (next === undefined) {
      const created: Record<string, unknown> = {};
      cursor[key] = created;
      cursor = created;
      continue;
    }
    if (!isPlainRecord(next)) {
      throw new CustodyFenceError(
        `custody refuses to place a credential under the non-object config path ${path.join(".")}`
      );
    }
    cursor = next;
  }
  cursor[path.at(-1) ?? ""] = value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPath(
  target: Record<string, unknown>,
  path: readonly string[]
): unknown {
  let cursor: unknown = target;
  for (const key of path) {
    if (!isPlainRecord(cursor)) {
      return;
    }
    cursor = cursor[key];
  }
  return cursor;
}

/**
 * Fails a plan closed before any store read. Every rule here is a custody
 * rule: a pin that is not exact, a role the provider does not declare, or a
 * config template that already carries material at a credential path.
 */
export function assertTenantCustodyPlan(plan: TenantCustodyPlan) {
  assertTenantCustodyContext(plan.context);

  if (plan.credentials.length === 0) {
    throw new CustodyFenceError(
      "a Qualified Run binds at least one credential; an empty plan resolves nothing"
    );
  }

  const bound = new Set<string>();
  for (const credential of plan.credentials) {
    assertCredentialBinding(credential);
    const key = `${credential.target}:${credential.role}`;
    if (bound.has(key)) {
      throw new CustodyFenceError(
        `${credential.role} is bound twice for the ${credential.target}; one role names one ref`
      );
    }
    bound.add(key);
    const template =
      credential.target === "source"
        ? plan.sourceTemplate
        : plan.destinationTemplate;
    for (const placement of credential.placements) {
      if (readPath(template, placement.path) !== undefined) {
        throw new CustodyFenceError(
          `the ${credential.target} template already carries a value at ${placement.path.join(".")}; a template is non-secret config only`
        );
      }
    }
  }

  assertDeclaredRoles(plan, bound);
}

function assertTenantCustodyContext(context: TenantCustodyContext) {
  for (const [field, value] of [
    ["tenantKey", context.tenantKey],
    ["connectionId", context.connectionId],
    ["property", context.property],
  ] as const) {
    if (!value.trim()) {
      throw new CustodyFenceError(`a custody context states a ${field}`);
    }
  }
  if (
    !Number.isInteger(context.connectionVersion) ||
    context.connectionVersion < 1
  ) {
    throw new CustodyFenceError(
      `${context.connectionVersion} is not a connection version; versions are integers starting at 1`
    );
  }
  if (!Object.hasOwn(TENANT_SOURCE_CREDENTIAL_ROLES, context.provider)) {
    throw new CustodyFenceError(
      `${context.provider} is not a Supported Provider; custody refuses to resolve it`
    );
  }
}

function assertCredentialBinding(credential: TenantCredentialBinding) {
  if (!credential.handle.trim()) {
    throw new CustodyFenceError(
      `${credential.role} states no logical secret handle`
    );
  }
  if (credential.placements.length === 0) {
    throw new CustodyFenceError(
      `${credential.role} resolves a value with nowhere to place it`
    );
  }
  for (const placement of credential.placements) {
    if (
      placement.path.length === 0 ||
      placement.path.some((key) => !key.trim())
    ) {
      throw new CustodyFenceError(
        `${credential.role} states an empty config path`
      );
    }
  }
  assertVersionPinnedRef(credential);
}

/**
 * A ref is exact or it is refused. The version rides in the name, so a name
 * whose suffix disagrees with the stated version is two different pins.
 */
export function assertVersionPinnedRef(credential: TenantCredentialBinding) {
  const { property, ref, role } = credential;
  if (!ref.storeId.trim()) {
    throw new CustodyFenceError(`${role} names no secrets store`);
  }
  // The hybrid-custody exception is one role wide. Any other role that claimed
  // it would be moving material off the store for a reason that is not size.
  if (
    secretRefCustody(ref) === "worker-secret" &&
    role !== WORKER_SECRET_CUSTODY_ROLE
  ) {
    throw new CustodyFenceError(
      `${role} resolves from the secrets store; only ${WORKER_SECRET_CUSTODY_ROLE} exceeds the entry cap`
    );
  }
  const groups = SECRET_REF_NAME_PATTERN.exec(ref.secretName)?.groups;
  if (!groups) {
    throw new CustodyFenceError(
      `${ref.secretName} is not a version-pinned store entry name; custody refuses an unpinned ref for ${role}`
    );
  }
  // The name has to belong to the handle the credential declares. A ref source
  // that answered one tenant's role with another tenant's entry would
  // otherwise pass every other check: same property, same version, different
  // tenant. The seam holds this itself so a miswired source cannot cross the
  // boundary the handle draws.
  if (groups.handleKey !== tenantCredentialHandleKey(credential.handle)) {
    throw new CustodyFenceError(
      `${ref.secretName} does not name ${credential.handle}; one handle's credential never resolves for another`
    );
  }
  if (groups.property !== property) {
    throw new CustodyFenceError(
      `${ref.secretName} names property ${groups.property}, but ${role} declares ${property}`
    );
  }
  if (Number(groups.version) !== ref.secretVersion) {
    throw new CustodyFenceError(
      `${ref.secretName} names version ${groups.version}, but ${role} pins version ${ref.secretVersion}`
    );
  }
}

function assertDeclaredRoles(
  plan: TenantCustodyPlan,
  bound: ReadonlySet<string>
) {
  const declaredSource: readonly string[] =
    TENANT_SOURCE_CREDENTIAL_ROLES[plan.context.provider];
  const allowedDestination = new Set<string>([
    ...TENANT_DESTINATION_CREDENTIAL_ROLES,
    ...OPTIONAL_TENANT_DESTINATION_CREDENTIAL_ROLES,
  ]);

  for (const credential of plan.credentials) {
    const declared =
      credential.target === "source"
        ? declaredSource.includes(credential.role)
        : allowedDestination.has(credential.role);
    if (!declared) {
      throw new CustodyFenceError(
        `${credential.role} is not a ${credential.target} Credential Role for ${plan.context.provider}`
      );
    }
  }

  const missing = [
    ...declaredSource.map((role) => `source:${role}`),
    ...TENANT_DESTINATION_CREDENTIAL_ROLES.map((role) => `destination:${role}`),
  ].filter((key) => !bound.has(key));

  if (missing.length > 0) {
    throw new CustodyFenceError(
      `the plan binds no ref for ${missing.join(", ")}; custody resolves every declared role or none`
    );
  }
}
