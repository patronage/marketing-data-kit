/**
 * The tenant credential vocabulary (ADR 0054 decisions 1 and 4).
 *
 * This module states what a Credential Role is, which roles each provider's
 * credential set declares, which of them are the tenant's own material, and
 * what Logical Secret Handle each one derives. It resolves nothing and reads
 * nothing.
 *
 * It is separate from the resolution machinery on purpose. A deployment plan
 * needs the same derivation the run uses, so that the entry it binds and the
 * entry the run reads can never be two different names. A plan that had to
 * import the run seam to learn a name would be carrying a Postgres driver and
 * a container client into a deploy script to answer a question about strings.
 */
import type {
  AdsSyncProvider,
  CredentialRoleDeclaration,
  ProviderManifest,
} from "./provider-contract.js";
import {
  providerManifest,
  providerManifests,
  recordByProvider,
} from "./providers.js";

/**
 * The Credential Roles each provider's credential set declares, in its
 * manifest's order. A plan states every role of its provider or it is not a
 * plan.
 */
export const TENANT_SOURCE_CREDENTIAL_ROLES: Readonly<
  Record<AdsSyncProvider, readonly string[]>
> = recordByProvider(providerManifests, (manifest) =>
  manifest.credentials.roles.map(({ role }) => role)
);

/** The destination Credential Roles every plan states. */
export const TENANT_DESTINATION_CREDENTIAL_ROLES = [
  "planetscale_writer_url",
] as const;

/**
 * Destination roles a plan may state beyond the required ones.
 *
 * The reader belongs to the reporting lane, which resolves it on its own
 * coordinates. A dispatched run never binds it.
 */
export const OPTIONAL_TENANT_DESTINATION_CREDENTIAL_ROLES = [
  "planetscale_reader_url",
] as const;

/**
 * The one Credential Role whose material exceeds the Secrets Store entry cap.
 *
 * A Google service-account key is a JSON document with an embedded PEM. It is
 * over the 1,024-byte cap, so it is the only role allowed off the store.
 */
export const WORKER_SECRET_CUSTODY_ROLE = "service_account_key_json";

/**
 * The Logical Secret Handle subject a provider's credential set uses: its id
 * with `_` replaced by `-` (ADR 0070 decision 1). A hosted deployment can
 * carry the source only once the subject is a known handle subject.
 */
export const providerHandleSubject = (provider: string): string =>
  provider.replaceAll("_", "-");

/** The subject every warehouse credential uses. */
export const DESTINATION_HANDLE_SUBJECT = "planetscale";

/** The operation every Ads Sync credential set is read under. */
export const ADS_SYNC_HANDLE_OPERATION = "report-read";

/** The destination roles that are the tenant's own material. */
const CLIENT_SCOPED_DESTINATION_ROLES = [
  "planetscale_reader_url",
  "planetscale_writer_url",
] as const;

/**
 * The scope of every source role the manifests declare.
 *
 * Scope is a property of the role, not of the provider (ADR 0054): one role
 * name has one scope in every manifest, and a list that gives a role two
 * scopes is refused.
 */
export function credentialRoleScopes(
  manifests: readonly ProviderManifest[]
): ReadonlyMap<string, CredentialRoleDeclaration["scope"]> {
  const scopes = new Map<string, CredentialRoleDeclaration["scope"]>();
  for (const manifest of manifests) {
    for (const { role, scope } of manifest.credentials.roles) {
      const known = scopes.get(role);
      if (known !== undefined && known !== scope) {
        throw new Error(
          `Credential Role ${role} is ${known}-scoped in one manifest and ${scope}-scoped in ${manifest.id}; one role has one scope`
        );
      }
      scopes.set(role, scope);
    }
  }
  return scopes;
}

/**
 * Which roles are the tenant's own material and which are Patronage-owned and
 * shared. A tenant-scoped role derives a client handle; every other role
 * derives the global one.
 */
export const CLIENT_SCOPED_ROLES: ReadonlySet<string> = new Set(
  [
    ...CLIENT_SCOPED_DESTINATION_ROLES,
    ...[...credentialRoleScopes(providerManifests)].flatMap(([role, scope]) =>
      scope === "client" ? [role] : []
    ),
  ].toSorted()
);

/** The manifest declaration of one provider's source role, if it has one. */
export function sourceCredentialRole(
  provider: AdsSyncProvider,
  role: string
): CredentialRoleDeclaration | undefined {
  return providerManifest(provider).credentials.roles.find(
    (declaration) => declaration.role === role
  );
}

/** One Credential Role, at the coordinates its store entry name derives from. */
export interface TenantCredentialCoordinates {
  handle: string;
  property: string;
  role: string;
  target: "destination" | "source";
}

/**
 * The lowercased environment key of a Logical Secret Handle.
 *
 * It is the first segment of every derived store entry name, so it is how a
 * name is read back to the handle it belongs to.
 */
export const tenantCredentialHandleKey = (handle: string): string =>
  handle.replaceAll(/[^a-zA-Z0-9]/gu, "_").toLowerCase();

/**
 * The one source Credential Role a dispatch request pins.
 *
 * A request states one ref, and this is the role it names. It is the tenant's
 * own source material where the provider has any: rotating that credential is
 * what a repointed connection means, so it is the pin worth checking.
 *
 * Google Search Console has none. Its service account is shared by design (ADR
 * 0054 decision 3), so its single source role is Patronage-owned and that is
 * what a GSC request pins. The tenant boundary does not rest on this pin
 * either way: the Client Key is bound against the control row before dispatch.
 */
export function dispatchPinnedRole(provider: AdsSyncProvider): string {
  const roles: readonly string[] = TENANT_SOURCE_CREDENTIAL_ROLES[provider];
  return roles.find((role) => CLIENT_SCOPED_ROLES.has(role)) ?? roles[0] ?? "";
}

/**
 * A Client Key is lowercase letters, digits, and hyphens (ADR 0001).
 *
 * The same grammar the dispatch contract states, restated here because this
 * module derives handles and must not trust that a caller already checked.
 */
export const CLIENT_KEY_PATTERN = /^[a-z0-9-]+$/u;

/**
 * Refuses a Client Key that is not canonical, before it reaches a handle.
 *
 * The environment-key transform that turns a handle into a store entry name
 * is not injective: it maps every non-alphanumeric character to `_` and
 * lowercases the rest, so `tenant-alpha`, `tenant_alpha`, and `TENANT-ALPHA`
 * would all derive `client_tenant_alpha_...`. A caller that could state a
 * non-canonical key could therefore reach a tenant it did not name. The
 * grammar admits exactly one spelling of each key, which closes that.
 */
export function assertClientKey(clientKey: string): string {
  if (!CLIENT_KEY_PATTERN.test(clientKey)) {
    throw new Error(
      `${clientKey} is not a Client Key; a Client Key is lowercase letters, digits, and hyphens`
    );
  }
  return clientKey;
}

/**
 * The Logical Secret Handle one role derives.
 *
 * Scope is a property of the role, not of the caller, so a caller cannot ask
 * for another tenant's material by naming a different handle.
 */
export function tenantCredentialHandle(
  clientKey: string,
  role: string,
  subject: string
): string {
  return CLIENT_SCOPED_ROLES.has(role)
    ? `client:${assertClientKey(clientKey)}:${subject}:${ADS_SYNC_HANDLE_OPERATION}`
    : `global:${subject}:${ADS_SYNC_HANDLE_OPERATION}`;
}

/**
 * Every Credential Role one connection binds, in the order a receipt lists
 * them. The property of a role is the role: one role fills one slot of one
 * credential set, and a second name for it would be a second thing to keep in
 * step.
 */
export function tenantCredentialCoordinates(
  clientKey: string,
  provider: AdsSyncProvider
): readonly TenantCredentialCoordinates[] {
  // Held once here as well as inside the handle derivation, so a provider
  // whose roles happen to be all global still refuses a bad key.
  assertClientKey(clientKey);
  const source = TENANT_SOURCE_CREDENTIAL_ROLES[provider].map(
    (role): TenantCredentialCoordinates => ({
      handle: tenantCredentialHandle(
        clientKey,
        role,
        providerHandleSubject(provider)
      ),
      property: role,
      role,
      target: "source",
    })
  );
  const destination = TENANT_DESTINATION_CREDENTIAL_ROLES.map(
    (role): TenantCredentialCoordinates => ({
      handle: tenantCredentialHandle(
        clientKey,
        role,
        DESTINATION_HANDLE_SUBJECT
      ),
      property: role,
      role,
      target: "destination",
    })
  );
  return [...source, ...destination];
}
