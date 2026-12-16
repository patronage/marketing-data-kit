/**
 * The runtime custody planner.
 *
 * The planner is the whole answer to "which exact material does this run
 * use". It reads no store entry, so every rule here is checkable without a
 * deployment: which handle a role derives, which pin the request may state,
 * and where a resolved value lands.
 */
import { describe, expect, it, vi } from "vitest";

import type { SyncConnectionDefinition } from "./core.js";
import {
  sourceCredentialRole,
  tenantCredentialCoordinates,
  WORKER_SECRET_CUSTODY_ROLE,
} from "./credentials.js";
import { GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE } from "./google-service-account.js";
import type { AccessTokenExchange } from "./provider-contract.js";
import {
  planetScalePostgresJsConnection,
  planRuntimeTenantCustody,
  PLANETSCALE_POSTGRES_PORT,
  tenantDestinationTemplate,
} from "./run-custody-plan.js";
import type { TenantCustodyRefSource } from "./run-custody-plan.js";
import {
  CustodyFenceError,
  tenantSecretsCustodyAdapter,
} from "./run-custody.js";
import type { BindingReceipt, SecretRef } from "./run-custody.js";

// The shipped manifests all declare their key exchange, so a manifest that
// does not can only be stood in for. Every other test reads the real one.
vi.mock(import("./credentials.js"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sourceCredentialRole: vi.fn<typeof actual.sourceCredentialRole>(
      actual.sourceCredentialRole
    ),
  };
});

const STORE_ID = "00000000000000000000000000000000";
const CLIENT_KEY = "tenant-alpha";
const CONNECTION_ID = "google_ads_default";

const WRITER_URL =
  "postgresql://pscale_writer:pa%25ss%40word@aws.example.invalid:5432/postgres?sslmode=verify-full&sslrootcert=system";

const REFRESH_TOKEN_ENTRY =
  "client_tenant_alpha_google_ads_report_read__refresh_token__v1";

describe("the PlanetScale postgres.js boundary", () => {
  it("keeps the normalized URL inseparable from verify-full options", () => {
    const connection = planetScalePostgresJsConnection(WRITER_URL);
    const driverUrl = new URL(connection.connectionString);

    expect(driverUrl.search).toBe("");
    expect(driverUrl.hostname).toBe("aws.example.invalid");
    expect(driverUrl.username).toBe("pscale_writer");
    expect(connection.options).toStrictEqual({
      prepare: false,
      ssl: "verify-full",
    });
  });

  it.each([
    WRITER_URL.replace("sslmode=verify-full", "sslmode=require"),
    WRITER_URL.replace("sslrootcert=system", "sslrootcert=disable"),
    WRITER_URL.replace("&sslrootcert=system", ""),
    `${WRITER_URL}&application_name=unsafe`,
  ])("refuses an unreviewed TLS policy", (unsafeUrl) => {
    expect(() => planetScalePostgresJsConnection(unsafeUrl)).toThrow(
      /sslmode=verify-full and sslrootcert=system/iu
    );
  });
});

/** Every role bound at v1, which is what an enrolled tenant looks like. */
const refSourceFor = (
  overrides: Readonly<Record<string, number | null>> = {}
): TenantCustodyRefSource => ({
  resolve: ({ handle, property, role }) => {
    const version = Object.hasOwn(overrides, role) ? overrides[role] : 1;
    const ref: SecretRef | undefined =
      version === null || version === undefined
        ? undefined
        : {
            secretName: entryName(handle, property, version),
            secretVersion: version,
            storeId: STORE_ID,
          };
    return Promise.resolve(ref);
  },
});

const entryName = (handle: string, property: string, version: number) =>
  `${handle.replaceAll(/[^a-zA-Z0-9]/gu, "_").toLowerCase()}__${property}__v${version}`;

const sourceTemplate = () => ({ customer_id: "1234567890" });

const planInput = (
  overrides: Partial<Parameters<typeof planRuntimeTenantCustody>[0]> = {}
) => ({
  clientKey: CLIENT_KEY,
  connectionId: CONNECTION_ID,
  connectionVersion: 3,
  credentialRef: { name: REFRESH_TOKEN_ENTRY, version: "1" },
  destinationTemplate: tenantDestinationTemplate({
    rawDataSchema: "t_tenant_alpha__airbyte_raw_google_ads",
  }),
  property: "1234567890",
  provider: "google_ads" as const,
  refs: refSourceFor(),
  sourceTemplate: sourceTemplate(),
  ...overrides,
});

const planned = async (
  overrides: Partial<Parameters<typeof planRuntimeTenantCustody>[0]> = {}
) => {
  const result = await planRuntimeTenantCustody(planInput(overrides));
  if (result.outcome === "refused") {
    throw new Error(`expected a plan, got ${result.reason}: ${result.detail}`);
  }
  return result.plan;
};

const refused = async (
  overrides: Partial<Parameters<typeof planRuntimeTenantCustody>[0]> = {}
) => {
  const result = await planRuntimeTenantCustody(planInput(overrides));
  if (result.outcome !== "refused") {
    throw new Error("expected a refusal, got a plan");
  }
  return result;
};

describe(planRuntimeTenantCustody, () => {
  it("derives every declared role, scoping the tenant's own material to the tenant", async () => {
    const plan = await planned();

    // The four Google Ads source roles plus the destination writer. The three
    // Patronage-owned roles derive the global handle; the tenant's refresh
    // token and its warehouse writer derive the tenant's own.
    expect(
      plan.credentials.map(({ handle, role, target }) => ({
        handle,
        role,
        target,
      }))
    ).toStrictEqual([
      {
        handle: "global:google-ads:report-read",
        role: "developer_token",
        target: "source",
      },
      {
        handle: "global:google-ads:report-read",
        role: "oauth_client_id",
        target: "source",
      },
      {
        handle: "global:google-ads:report-read",
        role: "oauth_client_secret",
        target: "source",
      },
      {
        handle: "client:tenant-alpha:google-ads:report-read",
        role: "refresh_token",
        target: "source",
      },
      {
        handle: "client:tenant-alpha:planetscale:report-read",
        role: "planetscale_writer_url",
        target: "destination",
      },
    ]);
  });

  it("names one tenant's handle and never another's", async () => {
    const plan = await planned({
      clientKey: "tenant-bravo",
      credentialRef: {
        name: "client_tenant_bravo_google_ads_report_read__refresh_token__v1",
        version: "1",
      },
      refs: refSourceFor(),
    });

    const tenantHandles = plan.credentials
      .filter(({ handle }) => handle.startsWith("client:"))
      .map(({ handle }) => handle);
    expect(tenantHandles).toStrictEqual([
      "client:tenant-bravo:google-ads:report-read",
      "client:tenant-bravo:planetscale:report-read",
    ]);
    expect(JSON.stringify(plan)).not.toContain("tenant-alpha");
  });

  it("fails closed when a declared role has no binding", async () => {
    const result = await refused({
      refs: refSourceFor({ oauth_client_id: null }),
    });

    expect(result.reason).toBe("credential_unbound");
    expect(result.detail).toContain("oauth_client_id");
    expect(result.detail).toContain("global:google-ads:report-read");
  });

  it("refuses a request that pins a ref this run derives for no role", async () => {
    const result = await refused({
      credentialRef: {
        name: "client_tenant_bravo_google_ads_report_read__refresh_token__v1",
        version: "1",
      },
    });

    expect(result.reason).toBe("credential_ref_mismatch");
    expect(result.detail).toContain("tenant_bravo");
  });

  it("refuses a request that pins a role other than the provider's dispatch role", async () => {
    // A Google Ads run pins its refresh token. Pinning the shared developer
    // token instead would be the orchestrator and the runtime disagreeing
    // about which credential a repoint repoints.
    const result = await refused({
      credentialRef: {
        name: "global_google_ads_report_read__developer_token__v1",
        version: "1",
      },
    });

    expect(result.reason).toBe("credential_ref_mismatch");
    expect(result.detail).toContain("its refresh_token");
  });

  it("pins the shared service account for Google Search Console", async () => {
    // GSC has no tenant-scoped source role: the service account is shared by
    // design. Its request pins the Patronage-owned entry, and the tenant
    // boundary rests on the Client Key, which is bound before dispatch.
    const plan = await planned({
      connectionId: "google_search_console_default",
      credentialRef: {
        name: "global_google_search_console_report_read__service_account_key_json__v1",
        version: "1",
      },
      dependencies: {
        exchangeAccessToken: () => Promise.resolve("token"),
      },
      provider: "google_search_console",
      sourceTemplate: { site_urls: ["sc-domain:example.invalid"] },
    });

    expect(plan.credentials.map(({ role }) => role)).toStrictEqual([
      "service_account_key_json",
      "planetscale_writer_url",
    ]);
  });

  it("refuses a request whose pinned version is not the bound version", async () => {
    const result = await refused({
      credentialRef: { name: REFRESH_TOKEN_ENTRY, version: "2" },
    });

    expect(result.reason).toBe("credential_ref_mismatch");
    expect(result.detail).toContain("version 2");
    expect(result.detail).toContain("version 1");
  });

  it("refuses a ref whose name belongs to another tenant's handle", async () => {
    // The runtime's own scanner keys on the handle, so this cannot arise
    // there. The seam holds it anyway: a ref source that answered one
    // tenant's role with another tenant's entry would otherwise pass every
    // other check — same property, same version, different tenant.
    const result = await refused({
      credentialRef: {
        name: "client_tenant_bravo_google_ads_report_read__refresh_token__v1",
        version: "1",
      },
      refs: {
        resolve: ({ handle, property, role }) =>
          Promise.resolve({
            secretName:
              role === "refresh_token"
                ? "client_tenant_bravo_google_ads_report_read__refresh_token__v1"
                : entryName(handle, property, 1),
            secretVersion: 1,
            storeId: STORE_ID,
          }),
      },
    });

    expect(result.reason).toBe("invalid_plan");
    expect(result.detail).toContain(
      "does not name client:tenant-alpha:google-ads:report-read"
    );
  });

  it("refuses a Client Key that is not canonical", async () => {
    // The handle-to-entry-name transform is not injective: it lowercases and
    // maps every non-alphanumeric character to `_`. So `tenant_alpha` would
    // derive `client_tenant_alpha_...` and reach `tenant-alpha`'s entries.
    const result = await refused({ clientKey: "tenant_alpha" });

    expect(result.reason).toBe("invalid_plan");
    expect(result.detail).toContain("is not a Client Key");
  });

  it.each(["TENANT-ALPHA", "tenant_alpha", "tenant alpha", "tenant.alpha"])(
    "refuses the non-canonical Client Key %s",
    async (clientKey) => {
      const result = await planRuntimeTenantCustody(planInput({ clientKey }));
      expect(result.outcome).toBe("refused");
    }
  );

  it("refuses a plan whose source template already carries credential material", async () => {
    const result = await refused({
      sourceTemplate: {
        credentials: { refresh_token: "already-here" },
        customer_id: "1234567890",
      },
    });

    expect(result.reason).toBe("invalid_plan");
    expect(result.detail).toContain("credentials.refresh_token");
  });

  it("needs the access-token exchange before it will plan Google Search Console", async () => {
    // The service-account key never reaches a container, so a plan with no way
    // to exchange it is a plan with nowhere to put the credential.
    const result = await refused({
      connectionId: "google_search_console_default",
      credentialRef: {
        name: "global_google_search_console_report_read__service_account_key_json__v1",
        version: "1",
      },
      provider: "google_search_console",
      sourceTemplate: { site_urls: ["sc-domain:example.invalid"] },
    });

    expect(result.reason).toBe("unplaceable_credential_role");
    expect(result.detail).toContain("access-token exchange");
  });

  it("refuses a service-account key role whose manifest declares no exchange", async () => {
    // A deployment's own manifest never runs these tests, so the plan holds
    // the rule itself: without an exchange the whole stored key would land in
    // the source container's config.
    const declared = sourceCredentialRole(
      "google_search_console",
      WORKER_SECRET_CUSTODY_ROLE
    );
    if (!declared) {
      throw new Error("Google Search Console declares no key role");
    }
    const { exchange: _exchange, ...unexchanged } = declared;
    vi.mocked(sourceCredentialRole).mockReturnValueOnce(unexchanged);
    const mint = vi.fn<
      (exchange: AccessTokenExchange, key: string) => Promise<string>
    >(() => Promise.resolve("bounded-access-token"));
    const resolve = vi.fn<TenantCustodyRefSource["resolve"]>(
      refSourceFor().resolve
    );

    const result = await refused({
      connectionId: "google_search_console_default",
      credentialRef: {
        name: "global_google_search_console_report_read__service_account_key_json__v1",
        version: "1",
      },
      dependencies: { exchangeAccessToken: mint },
      provider: "google_search_console",
      refs: { resolve },
      sourceTemplate: { site_urls: ["sc-domain:example.invalid"] },
    });

    expect(result.reason).toBe("unplaceable_credential_role");
    expect(result.detail).toBe(
      "the google_search_console manifest declares service_account_key_json with no token exchange; a stored key never reaches a container"
    );
    expect(mint).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("resolved custody", () => {
  const receipts: BindingReceipt[] = [];

  const connection = {
    connectionId: CONNECTION_ID,
    provider: "google_ads",
  } as SyncConnectionDefinition;

  const adapterFor = async (
    values: Readonly<Record<string, string>>,
    overrides: Partial<Parameters<typeof planRuntimeTenantCustody>[0]> = {}
  ) => {
    receipts.length = 0;
    const plan = await planned(overrides);
    return tenantSecretsCustodyAdapter(
      plan,
      { read: (ref) => Promise.resolve(values[ref.secretName]) },
      {
        emitReceipt: (receipt) => {
          receipts.push(receipt);
        },
      }
    );
  };

  const boundValues = {
    client_tenant_alpha_google_ads_report_read__refresh_token__v1:
      "tok-refresh-value",
    client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1:
      WRITER_URL,
    global_google_ads_report_read__developer_token__v1: "tok-developer-value",
    global_google_ads_report_read__oauth_client_id__v1: "tok-client-id-value",
    global_google_ads_report_read__oauth_client_secret__v1:
      "tok-client-secret-value",
  };

  it("places the four Google Ads roles under the source credentials", async () => {
    const adapter = await adapterFor(boundValues);

    await expect(adapter.sourceConfig(connection)).resolves.toStrictEqual({
      credentials: {
        client_id: "tok-client-id-value",
        client_secret: "tok-client-secret-value",
        developer_token: "tok-developer-value",
        refresh_token: "tok-refresh-value",
      },
      customer_id: "1234567890",
    });
  });

  it("reads the tenant's warehouse coordinate out of the writer entry", async () => {
    const adapter = await adapterFor(boundValues);

    // Host, database, username, and password all come from the one entry, so a
    // tenant's coordinate has one authority. The password is decoded exactly
    // once: a second decode would corrupt a literal percent sign.
    await expect(adapter.destinationConfig(connection)).resolves.toStrictEqual({
      database: "postgres",
      drop_cascade: false,
      host: "aws.example.invalid",
      jdbc_url_params:
        "sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory",
      password: "pa%ss@word",
      port: PLANETSCALE_POSTGRES_PORT,
      raw_data_schema: "t_tenant_alpha__airbyte_raw_google_ads",
      ssl: true,
      tunnel_method: { tunnel_method: "NO_TUNNEL" },
      unconstrained_number: true,
      username: "pscale_writer",
    });
  });

  it("emits one receipt naming every entry and its exact version", async () => {
    const adapter = await adapterFor(boundValues);
    await adapter.sourceConfig(connection);
    await adapter.destinationConfig(connection);

    expect(receipts).toHaveLength(1);
    expect(
      receipts[0]?.bindings.map(
        ({ custody, role, secretName, secretVersion }) =>
          `${role}=${secretName}@${secretVersion}:${custody}`
      )
    ).toStrictEqual([
      "developer_token=global_google_ads_report_read__developer_token__v1@1:secrets-store",
      "oauth_client_id=global_google_ads_report_read__oauth_client_id__v1@1:secrets-store",
      "oauth_client_secret=global_google_ads_report_read__oauth_client_secret__v1@1:secrets-store",
      `refresh_token=${REFRESH_TOKEN_ENTRY}@1:secrets-store`,
      "planetscale_writer_url=client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1@1:secrets-store",
    ]);
    expect(receipts[0]?.connectionVersion).toBe(3);
    expect(JSON.stringify(receipts[0])).not.toContain("tok-refresh-value");
  });

  it("refuses to emit a receipt that would carry the writer's password", async () => {
    // The password is material, so it is held against the receipt. The host
    // and the database are not: they are coordinates, and a tenant whose
    // warehouse resembles one of its own handles must still run.
    const adapter = await adapterFor({
      ...boundValues,
      client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1: `postgresql://pscale_writer:${CONNECTION_ID}@aws.example.invalid:5432/postgres?sslmode=verify-full&sslrootcert=system`,
    });

    await expect(adapter.destinationConfig(connection)).rejects.toThrow(
      /carried resolved secret material/u
    );
    expect(receipts).toHaveLength(0);
  });

  it("emits a receipt when only the non-secret coordinates resemble it", async () => {
    const adapter = await adapterFor({
      ...boundValues,
      client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1:
        "postgresql://pscale_writer:secret-word@planetscale.invalid:5432/report_read?sslmode=verify-full&sslrootcert=system",
    });

    await expect(adapter.destinationConfig(connection)).resolves.toMatchObject({
      database: "report_read",
      host: "planetscale.invalid",
    });
    expect(receipts).toHaveLength(1);
  });

  it("refuses a writer entry on a scheme that is not Postgres", async () => {
    // An `https://` entry parses, yields a username and a password, and would
    // produce a destination config that looks complete.
    const adapter = await adapterFor({
      ...boundValues,
      client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1:
        "https://pscale_writer:secret-word@aws.example.invalid:5432/postgres?sslmode=verify-full&sslrootcert=system",
    });

    await expect(adapter.destinationConfig(connection)).rejects.toThrow(
      /opens with postgres/u
    );
    expect(receipts).toHaveLength(0);
  });

  it("refuses a writer entry on a port the destination config does not state", async () => {
    // The template states the port, so an entry on another port would be
    // accepted and then connected to on 5432 — a silent mismatch.
    const adapter = await adapterFor({
      ...boundValues,
      client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1:
        "postgresql://pscale_writer:secret-word@aws.example.invalid:6543/postgres?sslmode=verify-full&sslrootcert=system",
    });

    await expect(adapter.destinationConfig(connection)).rejects.toThrow(
      /states port 6543/u
    );
    expect(receipts).toHaveLength(0);
  });

  it("refuses a writer entry that does not hold the exact TLS parameters", async () => {
    const adapter = await adapterFor({
      ...boundValues,
      client_tenant_alpha_planetscale_report_read__planetscale_writer_url__v1:
        "postgresql://user:pass@aws.example.invalid:5432/postgres?sslmode=require",
    });

    await expect(adapter.destinationConfig(connection)).rejects.toThrow(
      CustodyFenceError
    );
    expect(receipts).toHaveLength(0);
  });

  it("emits no receipt when one bound entry is gone", async () => {
    const {
      global_google_ads_report_read__developer_token__v1: _gone,
      ...rest
    } = boundValues;
    const adapter = await adapterFor(rest);

    await expect(adapter.sourceConfig(connection)).rejects.toThrow(
      /developer_token binding fails closed/u
    );
    expect(receipts).toHaveLength(0);
  });
});

describe(tenantDestinationTemplate, () => {
  it("states the port and leaves every credential path empty", () => {
    const template = tenantDestinationTemplate({ rawDataSchema: "t_x__raw" });

    expect(template.port).toBe(PLANETSCALE_POSTGRES_PORT);
    expect(template.raw_data_schema).toBe("t_x__raw");
    // Custody places all four, and the seam refuses a template that already
    // carries material at a credential path.
    for (const field of ["database", "host", "password", "username"]) {
      expect(template).not.toHaveProperty(field);
    }
    // The final schema is the run seam's to stamp from the connection row.
    expect(template).not.toHaveProperty("schema");
  });

  it("refuses a template with no raw data schema", () => {
    expect(() => tenantDestinationTemplate({ rawDataSchema: "  " })).toThrow(
      CustodyFenceError
    );
  });
});

describe(tenantCredentialCoordinates, () => {
  it("states the exact role, property, and handle of each provider", () => {
    // The property of a role is the role. A second name for it would be a
    // second thing to keep in step with the store.
    expect(tenantCredentialCoordinates(CLIENT_KEY, "meta_ads")).toStrictEqual([
      {
        handle: "client:tenant-alpha:meta-ads:report-read",
        property: "system_user_token",
        role: "system_user_token",
        target: "source",
      },
      {
        handle: "client:tenant-alpha:planetscale:report-read",
        property: "planetscale_writer_url",
        role: "planetscale_writer_url",
        target: "destination",
      },
    ]);
    expect(
      tenantCredentialCoordinates(CLIENT_KEY, "google_search_console")
    ).toStrictEqual([
      {
        handle: "global:google-search-console:report-read",
        property: "service_account_key_json",
        role: "service_account_key_json",
        target: "source",
      },
      {
        handle: "client:tenant-alpha:planetscale:report-read",
        property: "planetscale_writer_url",
        role: "planetscale_writer_url",
        target: "destination",
      },
    ]);
  });
});

describe("the exchanged Google Search Console role", () => {
  it("places the minted token and still names the stored key", async () => {
    const mint = vi.fn<
      (exchange: AccessTokenExchange, key: string) => Promise<string>
    >(() => Promise.resolve("bounded-access-token"));
    const keyEntry =
      "global_google_search_console_report_read__service_account_key_json__v1";
    const receipts: BindingReceipt[] = [];
    const plan = await planned({
      connectionId: "google_search_console_default",
      credentialRef: { name: keyEntry, version: "1" },
      dependencies: { exchangeAccessToken: mint },
      provider: "google_search_console",
      sourceTemplate: {
        authorization: { auth_type: "Client" },
        site_urls: ["sc-domain:example.invalid"],
      },
    });
    const adapter = tenantSecretsCustodyAdapter(
      plan,
      {
        read: (ref) =>
          Promise.resolve(
            ref.secretName === keyEntry ? "{service-account-key}" : WRITER_URL
          ),
      },
      {
        emitReceipt: (receipt) => {
          receipts.push(receipt);
        },
      }
    );

    const config = (await adapter.sourceConfig({
      connectionId: "google_search_console_default",
      provider: "google_search_console",
    } as SyncConnectionDefinition)) as {
      authorization: Record<string, unknown>;
    };

    // The container gets a bounded token. The receipt names the key that
    // minted it, because that is the material the run actually used.
    // Custody runs the exchange the role's manifest declares.
    expect(mint).toHaveBeenCalledExactlyOnceWith(
      {
        kind: "google-service-account",
        oauthScope: GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE,
      },
      "{service-account-key}"
    );
    expect(config.authorization).toStrictEqual({
      access_token: "bounded-access-token",
      auth_type: "Client",
    });
    expect(receipts[0]?.bindings.map(({ secretName }) => secretName)).toContain(
      keyEntry
    );
    expect(JSON.stringify(receipts[0])).not.toContain("service-account-key");
  });
});
