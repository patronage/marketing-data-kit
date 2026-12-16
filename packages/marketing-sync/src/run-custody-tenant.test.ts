/**
 * Multi-tenant custody contract tests.
 *
 * Every value here is synthetic. The fixtures never carry a real client,
 * account, or organization identifier, and no test writes to a live store.
 */
import { describe, expect, it } from "vitest";

import type {
  BindingReceipt,
  TenantCredentialBinding,
  TenantCustodyPlan,
  TenantSecretStore,
} from "./run-custody.js";
import {
  BINDING_RECEIPT_SCHEMA_VERSION,
  CustodyFenceError,
  tenantSecretsCustodyAdapter,
} from "./run-custody.js";
import { syncConnectionFixture } from "./test-fixtures/qualified-run-doubles.js";

const TENANT_KEY = "tenant-alpha";
const CONNECTION_ID = "example_meta_connection";
const STORE_ID = "00000000000000000000000000000000";

const SYSTEM_USER_TOKEN = "synthetic-system-user-token-v2";
const WRITER_URL =
  "postgresql://tenant_alpha_airbyte.br0000:synthetic-writer-password@db.example.invalid:5432/example?sslmode=verify-full&sslrootcert=system";

const connection = syncConnectionFixture({ connectionId: CONNECTION_ID });

const systemUserTokenBinding = (version = 2): TenantCredentialBinding => ({
  handle: `client:${TENANT_KEY}:meta-ads:report-read`,
  placements: [{ path: ["access_token"] }],
  property: "system_user_token",
  ref: {
    secretName: `client_${TENANT_KEY.replaceAll("-", "_")}_meta_ads_report_read__system_user_token__v${version}`,
    secretVersion: version,
    storeId: STORE_ID,
  },
  role: "system_user_token",
  target: "source",
});

const writerBinding = (version = 1): TenantCredentialBinding => ({
  handle: `client:${TENANT_KEY}:planetscale:report-read`,
  placements: [
    { path: ["username"], select: (value) => new URL(value).username },
    { path: ["password"], select: (value) => new URL(value).password },
  ],
  property: "planetscale_writer_url",
  ref: {
    secretName: `client_${TENANT_KEY.replaceAll("-", "_")}_planetscale_report_read__planetscale_writer_url__v${version}`,
    secretVersion: version,
    storeId: STORE_ID,
  },
  role: "planetscale_writer_url",
  target: "destination",
});

function planFixture(
  overrides: Partial<TenantCustodyPlan> = {}
): TenantCustodyPlan {
  return {
    context: {
      connectionId: CONNECTION_ID,
      connectionVersion: 7,
      property: "act_0000000000",
      provider: "meta_ads",
      tenantKey: TENANT_KEY,
    },
    credentials: [systemUserTokenBinding(), writerBinding()],
    destinationTemplate: { database: "example", host: "db.example.invalid" },
    sourceTemplate: { account_ids: ["act_0000000000"] },
    ...overrides,
  };
}

/** A store holding exactly the entries a version states. */
function storeFixture(entries: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    store: {
      read: (ref: { secretName: string }) => {
        reads.push(ref.secretName);
        return Promise.resolve(entries[ref.secretName]);
      },
    },
  };
}

const liveEntries = {
  [systemUserTokenBinding().ref.secretName]: SYSTEM_USER_TOKEN,
  [writerBinding().ref.secretName]: WRITER_URL,
};

function custodyFixture(
  plan: TenantCustodyPlan = planFixture(),
  entries: Record<string, string> = liveEntries
) {
  const receipts: BindingReceipt[] = [];
  const { store, reads } = storeFixture(entries);
  const adapter = tenantSecretsCustodyAdapter(plan, store, {
    emitReceipt: (receipt) => {
      receipts.push(receipt);
    },
    now: () => new Date("2026-08-20T00:00:00.000Z"),
  });
  return { adapter, reads, receipts };
}

describe(tenantSecretsCustodyAdapter, () => {
  it("resolves version-pinned entries into the source and destination configs", async () => {
    const { adapter } = custodyFixture();

    await expect(adapter.sourceConfig(connection)).resolves.toStrictEqual({
      access_token: SYSTEM_USER_TOKEN,
      account_ids: ["act_0000000000"],
    });
    await expect(adapter.destinationConfig(connection)).resolves.toStrictEqual({
      database: "example",
      host: "db.example.invalid",
      password: "synthetic-writer-password",
      username: "tenant_alpha_airbyte.br0000",
    });
  });

  it("reads only the exact names the plan pins", async () => {
    const { adapter, reads } = custodyFixture();

    await adapter.sourceConfig(connection);

    expect(reads.toSorted()).toStrictEqual(
      [
        systemUserTokenBinding().ref.secretName,
        writerBinding().ref.secretName,
      ].toSorted()
    );
  });

  it("leaves the plan's templates unchanged", async () => {
    const plan = planFixture();
    const { adapter } = custodyFixture(plan);

    await adapter.sourceConfig(connection);

    expect(plan.sourceTemplate).toStrictEqual({
      account_ids: ["act_0000000000"],
    });
    expect(plan.destinationTemplate).toStrictEqual({
      database: "example",
      host: "db.example.invalid",
    });
  });

  it("emits one receipt per Qualified Run with the complete Secret Ref of every role", async () => {
    const { adapter, receipts } = custodyFixture();

    await adapter.sourceConfig(connection);
    await adapter.destinationConfig(connection);
    await adapter.seedState(connection);

    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toStrictEqual({
      bindings: [
        {
          custody: "secrets-store",
          role: "system_user_token",
          secretName: systemUserTokenBinding().ref.secretName,
          secretVersion: 2,
          storeId: STORE_ID,
        },
        {
          custody: "secrets-store",
          role: "planetscale_writer_url",
          secretName: writerBinding().ref.secretName,
          secretVersion: 1,
          storeId: STORE_ID,
        },
      ],
      connectionId: CONNECTION_ID,
      connectionVersion: 7,
      handles: [
        `client:${TENANT_KEY}:meta-ads:report-read`,
        `client:${TENANT_KEY}:planetscale:report-read`,
      ],
      property: "act_0000000000",
      provider: "meta_ads",
      resolvedAt: "2026-08-20T00:00:00.000Z",
      schemaVersion: BINDING_RECEIPT_SCHEMA_VERSION,
      tenantKey: TENANT_KEY,
    });
  });

  it("emits a receipt that carries no resolved value", async () => {
    const { adapter, receipts } = custodyFixture();

    await adapter.sourceConfig(connection);

    const serialized = JSON.stringify(receipts[0]);
    expect(serialized).not.toContain(SYSTEM_USER_TOKEN);
    expect(serialized).not.toContain("synthetic-writer-password");
    expect(serialized).not.toContain(WRITER_URL);
  });

  it("emits the receipt before it hands over material", async () => {
    const order: string[] = [];
    const plan = planFixture();
    const { store } = storeFixture(liveEntries);
    const adapter = tenantSecretsCustodyAdapter(plan, store, {
      emitReceipt: () => {
        order.push("receipt");
      },
    });

    await adapter.sourceConfig(connection);
    order.push("material");

    expect(order).toStrictEqual(["receipt", "material"]);
  });

  it("resolves the new name after a rotation repoints the connection", async () => {
    const rotated = planFixture({
      context: { ...planFixture().context, connectionVersion: 8 },
      credentials: [systemUserTokenBinding(3), writerBinding()],
    });
    const { adapter, receipts } = custodyFixture(rotated, {
      ...liveEntries,
      [systemUserTokenBinding(3).ref.secretName]: "synthetic-rotated-token",
    });

    await expect(adapter.sourceConfig(connection)).resolves.toMatchObject({
      access_token: "synthetic-rotated-token",
    });
    expect(receipts[0]?.bindings[0]?.secretVersion).toBe(3);
    expect(receipts[0]?.connectionVersion).toBe(8);
  });

  it("fails closed and emits no receipt when a pinned version is gone", async () => {
    const stale = planFixture({
      credentials: [systemUserTokenBinding(1), writerBinding()],
    });
    const { adapter, receipts } = custodyFixture(stale);

    await expect(adapter.sourceConfig(connection)).rejects.toBeInstanceOf(
      CustodyFenceError
    );
    await expect(adapter.destinationConfig(connection)).rejects.toThrow(
      /is absent from secrets-store custody/u
    );
    expect(receipts).toHaveLength(0);
  });

  it("refuses a connection the plan is not bound to", async () => {
    const { adapter, receipts } = custodyFixture();

    await expect(
      adapter.sourceConfig(syncConnectionFixture({ connectionId: "other" }))
    ).rejects.toThrow(/custody is bound to connection/u);
    expect(receipts).toHaveLength(0);
  });

  it("reads every entry once even when all three methods are called", async () => {
    const { adapter, reads } = custodyFixture();

    await adapter.sourceConfig(connection);
    await adapter.destinationConfig(connection);
    await adapter.seedState(connection);

    expect(reads).toHaveLength(2);
  });

  it("places an exchanged value and still names the stored ref", async () => {
    const exchanged = planFixture({
      context: {
        ...planFixture().context,
        provider: "google_search_console",
        property: "sc-domain:example.invalid",
      },
      credentials: [
        {
          handle: "global:google-search-console:report-read",
          placements: [
            {
              path: ["authorization", "access_token"],
              select: () => Promise.resolve("synthetic-bounded-access-token"),
            },
          ],
          property: "service_account_key_json",
          ref: {
            secretName:
              "global_google_search_console_report_read__service_account_key_json__v4",
            secretVersion: 4,
            storeId: STORE_ID,
          },
          role: "service_account_key_json",
          target: "source",
        },
        writerBinding(),
      ],
      sourceTemplate: { site_urls: ["sc-domain:example.invalid"] },
    });
    const { adapter, receipts } = custodyFixture(exchanged, {
      ...liveEntries,
      global_google_search_console_report_read__service_account_key_json__v4:
        '{"client_email":"synthetic@example.invalid"}',
    });

    await expect(adapter.sourceConfig(connection)).resolves.toStrictEqual({
      authorization: { access_token: "synthetic-bounded-access-token" },
      site_urls: ["sc-domain:example.invalid"],
    });
    expect(receipts[0]?.bindings[0]).toStrictEqual({
      custody: "secrets-store",
      role: "service_account_key_json",
      secretName:
        "global_google_search_console_report_read__service_account_key_json__v4",
      secretVersion: 4,
      storeId: STORE_ID,
    });
  });
});

describe("tenant custody plan fences", () => {
  // A plan is asserted before any read, so the fences need no store entries.
  const emptyStore: TenantSecretStore = {
    read: () => Promise.resolve(""),
  };
  const buildPlan = (plan: TenantCustodyPlan) =>
    tenantSecretsCustodyAdapter(plan, emptyStore, {
      emitReceipt: () => {
        // A fenced plan never reaches receipt emission.
      },
    });

  it("refuses a ref whose name carries no version", () => {
    const unpinned = planFixture({
      credentials: [
        {
          ...systemUserTokenBinding(),
          ref: {
            secretName: "client_tenant_alpha_meta_ads_report_read",
            secretVersion: 2,
            storeId: STORE_ID,
          },
        },
        writerBinding(),
      ],
    });

    expect(() => buildPlan(unpinned)).toThrow(
      /is not a version-pinned store entry name/u
    );
  });

  it("refuses a ref whose name and stated version disagree", () => {
    const mismatched = planFixture({
      credentials: [
        {
          ...systemUserTokenBinding(),
          ref: { ...systemUserTokenBinding().ref, secretVersion: 5 },
        },
        writerBinding(),
      ],
    });

    expect(() => buildPlan(mismatched)).toThrow(/names version 2, but/u);
  });

  it("refuses a ref whose name states another property", () => {
    const wrongProperty = planFixture({
      credentials: [
        { ...systemUserTokenBinding(), property: "refresh_token" },
        writerBinding(),
      ],
    });

    expect(() => buildPlan(wrongProperty)).toThrow(/names property/u);
  });

  it("refuses a plan that binds no destination writer", () => {
    expect(() =>
      buildPlan(planFixture({ credentials: [systemUserTokenBinding()] }))
    ).toThrow(/destination:planetscale_writer_url/u);
  });

  it("refuses a plan that misses a declared source role", () => {
    const googleAds = planFixture({
      context: { ...planFixture().context, provider: "google_ads" },
      credentials: [writerBinding()],
    });

    expect(() => buildPlan(googleAds)).toThrow(/source:refresh_token/u);
  });

  it("refuses a role the provider does not declare", () => {
    const foreign = planFixture({
      credentials: [
        { ...systemUserTokenBinding(), role: "refresh_token" },
        writerBinding(),
      ],
    });

    expect(() => buildPlan(foreign)).toThrow(
      /is not a source Credential Role for meta_ads/u
    );
  });

  it("refuses one role bound twice", () => {
    const twice = planFixture({
      credentials: [
        systemUserTokenBinding(),
        systemUserTokenBinding(3),
        writerBinding(),
      ],
    });

    expect(() => buildPlan(twice)).toThrow(/is bound twice/u);
  });

  it("refuses a template that already carries material at a credential path", () => {
    const smuggled = planFixture({
      sourceTemplate: { access_token: "smuggled" },
    });

    expect(() => buildPlan(smuggled)).toThrow(
      /template already carries a value/u
    );
  });

  it("refuses a plan with no store id", () => {
    const storeless = planFixture({
      credentials: [
        {
          ...systemUserTokenBinding(),
          ref: { ...systemUserTokenBinding().ref, storeId: "  " },
        },
        writerBinding(),
      ],
    });

    expect(() => buildPlan(storeless)).toThrow(/names no secrets store/u);
  });

  it("refuses a context with no connection version", () => {
    expect(() =>
      buildPlan(
        planFixture({
          context: { ...planFixture().context, connectionVersion: 0 },
        })
      )
    ).toThrow(/is not a connection version/u);
  });
});
