/**
 * The credential vocabulary derives from the manifests (ADR 0070 decision 1).
 *
 * Scope is a property of the role (ADR 0054): a manifest list that gives one
 * role name two scopes is refused. The token exchange a manifest declares is
 * declarative, and the mint's fixed scope is what a run gets.
 */
import { describe, expect, it } from "vitest";

import {
  CLIENT_SCOPED_ROLES,
  credentialRoleScopes,
  dispatchPinnedRole,
  WORKER_SECRET_CUSTODY_ROLE,
} from "./credentials.js";
import { GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE } from "./google-service-account.js";
import type {
  CredentialRoleDeclaration,
  ProviderManifest,
} from "./provider-contract.js";
import { providerManifests, supportedProviders } from "./providers.js";

const withRoles = (
  id: string,
  roles: ProviderManifest["credentials"]["roles"]
) =>
  ({
    ...providerManifests[0],
    credentials: { roles },
    id,
  }) as ProviderManifest;

describe(credentialRoleScopes, () => {
  it("states one scope per role name across the registry", () => {
    const scopes = credentialRoleScopes(providerManifests);
    for (const role of CLIENT_SCOPED_ROLES) {
      expect(["client", undefined]).toContain(scopes.get(role));
    }
    expect(scopes.get("refresh_token")).toBe("client");
  });

  it("refuses a role that two manifests scope differently", () => {
    expect(() =>
      credentialRoleScopes([
        withRoles("alpha_ads", [
          { placement: ["token"], role: "shared_token", scope: "client" },
        ]),
        withRoles("bravo_ads", [
          { placement: ["token"], role: "shared_token", scope: "global" },
        ]),
      ])
    ).toThrow(
      "Credential Role shared_token is client-scoped in one manifest and global-scoped in bravo_ads; one role has one scope"
    );
  });

  it("pins the first client-scoped role, or the first role", () => {
    for (const provider of supportedProviders) {
      const roles = providerManifests.find(({ id }) => id === provider)
        ?.credentials.roles;
      const expected =
        roles?.find(({ scope }) => scope === "client") ?? roles?.[0];
      expect(dispatchPinnedRole(provider)).toBe(expected?.role);
    }
  });
});

describe("declared token exchanges", () => {
  const roles = (providerManifests as readonly ProviderManifest[]).flatMap(
    ({ credentials }): readonly CredentialRoleDeclaration[] => credentials.roles
  );
  const exchanges = roles.filter((role) => role.exchange !== undefined);

  it("are declared by at least one manifest", () => {
    expect(exchanges.length).toBeGreaterThan(0);
  });

  it("state the scope the Google service-account mint is fixed to", () => {
    for (const { exchange } of exchanges) {
      expect(exchange).toStrictEqual({
        kind: "google-service-account",
        oauthScope: GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE,
      });
    }
  });
});

/** Each manifest that declares the service-account key role with no exchange. */
const keyRolesWithoutExchange = (manifests: readonly ProviderManifest[]) =>
  manifests.flatMap(({ credentials, id }) =>
    credentials.roles.some(
      ({ exchange, role }) =>
        role === WORKER_SECRET_CUSTODY_ROLE && exchange === undefined
    )
      ? [id]
      : []
  );

describe("the service-account key role", () => {
  it("declares its token exchange in every shipped manifest", () => {
    expect(keyRolesWithoutExchange(providerManifests)).toStrictEqual([]);
  });

  it("is caught in a manifest that declares no exchange", () => {
    expect(
      keyRolesWithoutExchange([
        withRoles("alpha_ads", [
          {
            placement: ["credentials", "service_account_info"],
            role: WORKER_SECRET_CUSTODY_ROLE,
            scope: "global",
          },
        ]),
      ])
    ).toStrictEqual(["alpha_ads"]);
  });
});
