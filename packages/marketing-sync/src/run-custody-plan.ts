import {
  dispatchPinnedRole,
  sourceCredentialRole,
  tenantCredentialCoordinates,
  WORKER_SECRET_CUSTODY_ROLE,
} from "./credentials.js";
import type { TenantCredentialCoordinates } from "./credentials.js";
import type {
  AccessTokenExchange,
  AdsSyncProvider,
} from "./provider-contract.js";
/**
 * The Qualified Run custody planner (ADR 0047 Loop mode, ADR 0054).
 *
 * The runtime that executes a Qualified Run resolves that run's credentials
 * itself. It does not receive a custody declaration: a dispatch request
 * carries coordinates only, and this module turns those coordinates into the
 * plan the run seam accepts.
 *
 * Everything a plan needs is derived, never typed:
 *
 * - the Logical Secret Handle of each Credential Role comes from the role's
 *   scope and the provider's subject, so a tenant-scoped role can only ever
 *   name that tenant's handle;
 * - the store entry name comes from the handle, the property, and the version
 *   (ADR 0054 decision 1);
 * - the version comes from what the deployment binds, so the binding set is
 *   the pin and no field states a version twice.
 *
 * The request's own credential ref is held against the derived tenant ref. A
 * request that pins something this deployment did not derive resolves nothing.
 *
 * This module never writes a store entry, never accepts a secret name from a
 * client, and never puts a value in a log.
 */
import {
  CustodyFenceError,
  tenantSecretsCustodyAdapter,
} from "./run-custody.js";
import type {
  CredentialPlacement,
  SecretRef,
  TenantCredentialBinding,
  TenantCustodyPlan,
  TenantSecretStore,
} from "./run-custody.js";

/** The TLS parameters a PlanetScale connection string carries, exactly. */
const REQUIRED_TLS_PARAMETERS: Readonly<Record<string, string>> = {
  sslmode: "verify-full",
  sslrootcert: "system",
};

/**
 * The one TLS policy used when Airbyte opens a PlanetScale connection.
 *
 * Airbyte destination-postgres 3.0.13 applies `jdbc_url_params` before its
 * `ssl_mode` object, so an `ssl_mode` of `require` would overwrite
 * `verify-full`. Leaving that object absent lets pgJDBC enforce `verify-full`,
 * while `DefaultJavaSSLFactory` reads the system trust store pinned by the
 * destination image.
 */
const PLANETSCALE_POSTGRES_DESTINATION_TLS = {
  jdbc_url_params:
    "sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory",
  ssl: true,
} as const;

const CUSTODY_REFUSAL_REASONS = [
  "credential_ref_mismatch",
  "credential_unbound",
  "credential_ambiguous",
  "unknown_credential_role",
  "unplaceable_credential_role",
  "invalid_plan",
] as const;

export type RuntimeCustodyRefusalReason =
  (typeof CUSTODY_REFUSAL_REASONS)[number];

export interface RuntimeCustodyRefusal {
  clientKey: string;
  connectionId: string;
  detail: string;
  outcome: "refused";
  reason: RuntimeCustodyRefusalReason;
}

export type RuntimeCustodyPlanResult =
  | { outcome: "planned"; plan: TenantCustodyPlan }
  | RuntimeCustodyRefusal;

/**
 * What this deployment holds for one role.
 *
 * The resolver answers with the exact pin it binds, or nothing. It never
 * chooses between two pins: an unfinished rotation is the caller's to refuse.
 */
export interface TenantCustodyRefSource {
  resolve: (
    coordinates: TenantCredentialCoordinates
  ) => Promise<SecretRef | undefined>;
}

export interface RuntimeTenantCustodyDependencies {
  /**
   * Exchanges stored material for a bounded access token, by the exchange a
   * role's manifest declares (ADR 0070, amended). The material never reaches
   * a container; the token does, and it is minted per run because its
   * lifetime is shorter than a dispatch window.
   */
  exchangeAccessToken?: (
    exchange: AccessTokenExchange,
    material: string
  ) => Promise<string>;
}

export interface RuntimeTenantCustodyInput {
  /** The tenant's Client Key. Client-scoped handles derive from it. */
  clientKey: string;
  connectionId: string;
  connectionVersion: number;
  /** The version-pinned ref the dispatch request states. */
  credentialRef: { name: string; version: string };
  dependencies?: RuntimeTenantCustodyDependencies;
  /** Non-secret destination connector config. */
  destinationTemplate: Record<string, unknown>;
  /** The destination property the request qualified. */
  property: string;
  provider: AdsSyncProvider;
  refs: TenantCustodyRefSource;
  /** Non-secret source connector config. */
  sourceTemplate: Record<string, unknown>;
}

/**
 * Plans custody for one dispatched Qualified Run, or states why it refuses.
 *
 * Every refusal names its subject and its reason and produces no receipt: a
 * run with no receipt is not a Qualified Run.
 */
export async function planRuntimeTenantCustody(
  input: RuntimeTenantCustodyInput
): Promise<RuntimeCustodyPlanResult> {
  const refuse = (
    reason: RuntimeCustodyRefusalReason,
    detail: string
  ): RuntimeCustodyRefusal => ({
    clientKey: input.clientKey,
    connectionId: input.connectionId,
    detail,
    outcome: "refused",
    reason,
  });

  try {
    return await plannedCustody(input, refuse);
  } catch (error) {
    // A bad Client Key, a bad handle, or a plan the seam rejects is a refusal
    // with a reason, not a thrown error at dispatch time.
    return refuse(
      "invalid_plan",
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function plannedCustody(
  input: RuntimeTenantCustodyInput,
  refuse: (
    reason: RuntimeCustodyRefusalReason,
    detail: string
  ) => RuntimeCustodyRefusal
): Promise<RuntimeCustodyPlanResult> {
  const credentials: TenantCredentialBinding[] = [];
  for (const coordinates of tenantCredentialCoordinates(
    input.clientKey,
    input.provider
  )) {
    const placements = placementsFor(
      input.provider,
      coordinates,
      input.dependencies
    );
    if ("reason" in placements) {
      return refuse(placements.reason, placements.detail);
    }
    // Sequential on purpose: a refusal stops the walk, so a deployment that
    // binds nothing reads one binding set and not every role's worth.
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- a refusal stops the walk
    const ref = await input.refs.resolve(coordinates);
    if (!ref) {
      return refuse(
        "credential_unbound",
        `this deployment binds no ${coordinates.role} entry for ${coordinates.handle}; the run fails closed`
      );
    }
    credentials.push({
      handle: coordinates.handle,
      placements: placements.placements,
      property: coordinates.property,
      ref,
      role: coordinates.role,
      target: coordinates.target,
    });
  }

  const pinned = assertRequestPin(input, credentials);
  if (pinned) {
    return refuse(pinned.reason, pinned.detail);
  }

  const plan: TenantCustodyPlan = {
    context: {
      connectionId: input.connectionId,
      connectionVersion: input.connectionVersion,
      property: input.property,
      provider: input.provider,
      tenantKey: input.clientKey,
    },
    credentials,
    destinationTemplate: input.destinationTemplate,
    sourceTemplate: input.sourceTemplate,
  };

  return { outcome: "planned", plan: plannedOrThrow(plan) };
}

type PlacementOutcome =
  | { placements: readonly CredentialPlacement[] }
  | { detail: string; reason: RuntimeCustodyRefusalReason };

function placementsFor(
  provider: AdsSyncProvider,
  coordinates: TenantCredentialCoordinates,
  dependencies: RuntimeTenantCustodyDependencies | undefined
): PlacementOutcome {
  if (coordinates.target === "destination") {
    return { placements: destinationPlacements() };
  }

  const declaration = sourceCredentialRole(provider, coordinates.role);
  if (!declaration) {
    return {
      detail: `${coordinates.role} has no source config placement`,
      reason: "unplaceable_credential_role",
    };
  }

  const path = declaration.placement;
  const { exchange } = declaration;
  if (!exchange) {
    // A stored service-account key is never placed as-is (ADR 0054). A
    // deployment's own manifest never runs this package's tests, so the plan
    // refuses a key role that declares no exchange rather than trusting it.
    if (coordinates.role === WORKER_SECRET_CUSTODY_ROLE) {
      return {
        detail: `the ${provider} manifest declares ${coordinates.role} with no token exchange; a stored key never reaches a container`,
        reason: "unplaceable_credential_role",
      };
    }
    return { placements: [{ path }] };
  }

  const exchangeAccessToken = dependencies?.exchangeAccessToken;
  if (!exchangeAccessToken) {
    return {
      detail: `${provider} custody needs a ${exchange.kind} access-token exchange; the ${coordinates.role} material never reaches a container`,
      reason: "unplaceable_credential_role",
    };
  }
  return {
    placements: [
      { path, select: (material) => exchangeAccessToken(exchange, material) },
    ],
  };
}

/**
 * The destination is one stored connection string placed as four fields.
 *
 * The host and the database come from the same entry as the username and the
 * password, so a tenant's warehouse coordinate has one authority. A second
 * copy in a descriptor could disagree with the credential that has to reach
 * it.
 *
 * The port is not here. A placement produces a string, the destination
 * connector reads a number, and the port is not credential material anyway.
 * The non-secret template states it.
 */
function destinationPlacements(): readonly CredentialPlacement[] {
  return [
    // The host and the database name the warehouse; they are not material and
    // they are already in every receipt-adjacent log line.
    {
      path: ["database"],
      secret: false,
      select: connectionStringField("database"),
    },
    { path: ["host"], secret: false, select: connectionStringField("host") },
    { path: ["password"], select: connectionStringField("password") },
    { path: ["username"], select: connectionStringField("username") },
  ];
}

/**
 * Holds the request's stated pin against what this deployment derived.
 *
 * The request pins exactly one role: the provider's own dispatch role. A
 * request that names any other entry is stating a pin the orchestrator and the
 * runtime do not agree on, and it resolves nothing.
 */
function assertRequestPin(
  input: RuntimeTenantCustodyInput,
  credentials: readonly TenantCredentialBinding[]
): { detail: string; reason: RuntimeCustodyRefusalReason } | undefined {
  const role = dispatchPinnedRole(input.provider);
  const pinned = credentials.find(
    (credential) => credential.role === role && credential.target === "source"
  );
  if (!pinned) {
    return {
      detail: `this run derives no ${role} credential for ${input.provider}`,
      reason: "credential_ref_mismatch",
    };
  }
  if (pinned.ref.secretName !== input.credentialRef.name) {
    return {
      detail: `the request pins ${input.credentialRef.name}; a ${input.provider} run pins its ${role}, which this deployment derives as ${pinned.ref.secretName}`,
      reason: "credential_ref_mismatch",
    };
  }
  if (String(pinned.ref.secretVersion) !== input.credentialRef.version) {
    return {
      detail: `the request pins ${input.credentialRef.name} at version ${input.credentialRef.version}; this deployment binds version ${pinned.ref.secretVersion}`,
      reason: "credential_ref_mismatch",
    };
  }
}

/**
 * The scheme a PlanetScale connection string opens with.
 *
 * It is not any scheme. A stored `https://` entry would parse, yield a
 * username and a password, and produce a destination config that looks
 * complete, so the scheme is checked rather than merely skipped over.
 */
const CONNECTION_SCHEME_PATTERN = /^postgres(?:ql)?:\/\//u;

/** Ends the authority of a connection string. */
const AUTHORITY_TERMINATORS = ["/", "?", "#"];

/**
 * Reads one field of a PlanetScale connection string.
 *
 * The TLS parameters are checked on every read, so a tenant's writer entry
 * that drops `sslmode=verify-full` fails before any query runs.
 *
 * The user information is read from the stored text and decoded exactly once.
 * The `URL` username and password getters percent-decode on some runtimes and
 * not on others, and a second decode would corrupt a password that contains a
 * literal percent sign.
 */
export function connectionStringField(
  field: "database" | "host" | "password" | "username"
) {
  return (value: string): string => {
    const url = parseConnectionString(value);
    assertConnectionScheme(value);
    assertExpectedPort(url);
    assertExactTlsParameters(url);
    if (field === "host") {
      return required(url.hostname, "host");
    }
    if (field === "database") {
      return required(url.pathname.replace(/^\//u, ""), "database");
    }
    return required(connectionUserInfo(value)[field], field);
  };
}

/**
 * Converts the reviewed PlanetScale libpq URL into the form postgres.js
 * accepts. The driver receives the same verify-full policy as an option;
 * libpq-only query parameters never reach its startup packet.
 */
export function planetScalePostgresJsConnection(value: string) {
  const url = parseConnectionString(value);
  assertConnectionScheme(value);
  assertExpectedPort(url);
  assertExactTlsParameters(url);
  url.searchParams.delete("sslmode");
  url.searchParams.delete("sslrootcert");
  return {
    connectionString: url.toString(),
    options: {
      prepare: false,
      ssl: "verify-full" as const,
    },
  };
}

function required(value: string, field: string): string {
  if (!value) {
    throw new CustodyFenceError(
      `a PlanetScale connection string states a ${field}`
    );
  }
  return value;
}

function connectionUserInfo(value: string): {
  password: string;
  username: string;
} {
  const userInfo = connectionUserInfoText(value);
  // The authority ends the user information at its last `@`, so a password may
  // carry a literal `@`. The username may not carry a literal `:`.
  const separator = userInfo.indexOf(":");
  if (separator === -1) {
    throw new CustodyFenceError(
      "a PlanetScale connection string states a username and a password"
    );
  }
  return {
    password: decodeOnce(userInfo.slice(separator + 1)),
    username: decodeOnce(userInfo.slice(0, separator)),
  };
}

function assertConnectionScheme(value: string) {
  if (!CONNECTION_SCHEME_PATTERN.test(value)) {
    throw new CustodyFenceError(
      "a PlanetScale connection string opens with postgres:// or postgresql://; custody refuses this entry"
    );
  }
}

/**
 * The stored port must be the one the template states.
 *
 * The template states the port because a placement produces a string and the
 * connector reads a number. So an entry on another port would be accepted and
 * then connected to on 5432 — a silent mismatch, which is the one outcome
 * worse than a refusal.
 */
function assertExpectedPort(url: URL) {
  if (url.port && Number(url.port) !== PLANETSCALE_POSTGRES_PORT) {
    throw new CustodyFenceError(
      `a PlanetScale connection string states port ${url.port}, but the destination config states ${PLANETSCALE_POSTGRES_PORT}; custody refuses this entry`
    );
  }
}

function connectionUserInfoText(value: string): string {
  const scheme = CONNECTION_SCHEME_PATTERN.exec(value)?.[0];
  if (!scheme) {
    throw new CustodyFenceError(
      "a PlanetScale connection string states a scheme; custody refuses this entry"
    );
  }
  const rest = value.slice(scheme.length);
  let end = rest.length;
  for (const terminator of AUTHORITY_TERMINATORS) {
    const index = rest.indexOf(terminator);
    if (index !== -1 && index < end) {
      end = index;
    }
  }
  const authority = rest.slice(0, end);
  const lastAt = authority.lastIndexOf("@");
  if (lastAt === -1) {
    throw new CustodyFenceError(
      "a PlanetScale connection string states a username and a password"
    );
  }
  return authority.slice(0, lastAt);
}

function decodeOnce(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new CustodyFenceError(
      "a PlanetScale connection string is percent encoded; custody refuses this entry"
    );
  }
}

function parseConnectionString(value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new CustodyFenceError(
      "a PlanetScale connection string is a URL; custody refuses to parse this entry"
    );
  }
}

/**
 * Holds the stored writer entry to exactly the two TLS parameters ADR 0054
 * states. A repeated parameter is two answers to one question, so it fails
 * closed too.
 *
 * The destination template applies the same `verify-full` policy through
 * pgJDBC. The URL fence therefore cannot claim one TLS posture while the
 * connector silently opens another.
 */
function assertExactTlsParameters(url: URL) {
  const names = [...url.searchParams.keys()];
  const exact =
    names.length === Object.keys(REQUIRED_TLS_PARAMETERS).length &&
    Object.entries(REQUIRED_TLS_PARAMETERS).every(([name, expected]) => {
      const values = url.searchParams.getAll(name);
      return values.length === 1 && values[0] === expected;
    });
  if (!exact) {
    throw new CustodyFenceError(
      "a PlanetScale connection string carries only sslmode=verify-full and sslrootcert=system; custody refuses this entry"
    );
  }
}

/** Asserting a plan resolves nothing, so it reads nothing and emits nothing. */
const UNREAD_STORE: TenantSecretStore = {
  read: () => {
    throw new CustodyFenceError("plan assertion never reads a store entry");
  },
};

function refuseReceipt(): never {
  throw new CustodyFenceError(
    "plan assertion resolves no material and emits no receipt"
  );
}

function plannedOrThrow(plan: TenantCustodyPlan): TenantCustodyPlan {
  // `tenantSecretsCustodyAdapter` asserts the plan on construction, so
  // building it here surfaces a bad plan as a refusal.
  tenantSecretsCustodyAdapter(plan, UNREAD_STORE, {
    emitReceipt: refuseReceipt,
  });
  return plan;
}

/**
 * PlanetScale Postgres speaks on one port.
 *
 * It is stated rather than derived because the destination connector reads a
 * number and a credential placement produces a string. A tenant that ever
 * needs another port earns a descriptor field then, not a guess now.
 */
export const PLANETSCALE_POSTGRES_PORT = 5432;

/**
 * The non-secret destination connector config for one tenant connection.
 *
 * The host, the database, the username, and the password are absent: custody
 * places all four from the tenant's writer entry. The final `schema` is
 * absent too; the run seam stamps it from the connection's own row.
 *
 * `raw_data_schema` is the tenant's raw schema. It is the tenant boundary on
 * the write side: the tenant's Airbyte writer holds `USAGE, CREATE` there and
 * nowhere else, so a run that named the shared `airbyte_internal` schema
 * would be refused by the warehouse rather than crossing into another tenant.
 */
export function tenantDestinationTemplate(options: {
  rawDataSchema: string;
}): Record<string, unknown> {
  if (!options.rawDataSchema.trim()) {
    throw new CustodyFenceError(
      "a tenant destination template states a raw data schema"
    );
  }
  return {
    drop_cascade: false,
    ...PLANETSCALE_POSTGRES_DESTINATION_TLS,
    port: PLANETSCALE_POSTGRES_PORT,
    raw_data_schema: options.rawDataSchema,
    tunnel_method: { tunnel_method: "NO_TUNNEL" },
    unconstrained_number: true,
  };
}
