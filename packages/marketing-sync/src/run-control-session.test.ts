import type postgres from "postgres";
/**
 * Proofs for the tenant session scope.
 *
 * The shared control schema is behind row-level security keyed on the Client
 * Key, so a control transaction reaches a row only when it states the tenant
 * it acts for. These tests pin that the scope is stated first, that it is
 * transaction-local, and that a multi-tenant caller without a key issues no
 * query at all.
 */
import { describe, expect, it } from "vitest";

import {
  applyTenantSessionScope,
  tenantSessionScope,
  withTenantSession,
} from "./run-control.js";

const CLIENT_KEY = "tenant-alpha";

function recordingSql() {
  const statements: string[] = [];
  const values: unknown[][] = [];
  const sql = ((
    strings: TemplateStringsArray | unknown[],
    ...interpolated: unknown[]
  ) => {
    if (!("raw" in strings)) {
      return strings;
    }
    statements.push(strings.join("?"));
    values.push(interpolated);
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  Object.assign(sql, {
    begin: (handler: (transaction: unknown) => Promise<unknown>) =>
      handler(sql),
  });
  return { sql, statements, values };
}

describe(tenantSessionScope, () => {
  it("names the tenant a multi-tenant deployment acts for", () => {
    expect(tenantSessionScope("multi-tenant", CLIENT_KEY)).toStrictEqual({
      clientKey: CLIENT_KEY,
      tenancy: "multi-tenant",
    });
  });

  it("refuses a multi-tenant deployment with no bound Client Key", () => {
    expect(() => tenantSessionScope("multi-tenant", null)).toThrow(
      /requires a bound Client Key/u
    );
    expect(() => tenantSessionScope("multi-tenant", "   ")).toThrow(
      /requires a bound Client Key/u
    );
  });

  it("keeps a single-tenant deployment unscoped", () => {
    expect(tenantSessionScope(undefined, null)).toStrictEqual({
      clientKey: null,
      tenancy: "single-tenant",
    });
  });

  it("ignores an inbound Client Key on a single-tenant deployment", () => {
    // A one-off deployment serves one tenant out of its own Worker secrets.
    // An inbound key there is not a scope; it is a claim it must not honour.
    expect(tenantSessionScope("single-tenant", CLIENT_KEY)).toStrictEqual({
      clientKey: null,
      tenancy: "single-tenant",
    });
  });
});

describe(applyTenantSessionScope, () => {
  it("states the Client Key, transaction-locally", async () => {
    const { sql, statements, values } = recordingSql();

    await applyTenantSessionScope(sql, {
      clientKey: CLIENT_KEY,
      tenancy: "multi-tenant",
    });

    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain("set_config('ads_sync.client_key'");
    expect(statements[0]).toContain(", true)");
    expect(values[0]?.[0]).toBe(CLIENT_KEY);
  });

  it("states no tenancy at all", async () => {
    const { sql, statements } = recordingSql();

    await applyTenantSessionScope(sql, {
      clientKey: CLIENT_KEY,
      tenancy: "multi-tenant",
    });

    // The tenancy is a property of the warehouse, not of a request. A shared
    // warehouse carries no single-tenant policy, so an application that set
    // the tenancy could only weaken the boundary, never strengthen it.
    for (const statement of statements) {
      expect(statement).not.toContain("ads_sync.tenancy");
    }
  });

  it("states an empty Client Key for a single-tenant scope", async () => {
    const { sql, values } = recordingSql();

    await applyTenantSessionScope(sql, {
      clientKey: null,
      tenancy: "single-tenant",
    });

    expect(values[0]?.[0]).toBe("");
  });

  it("never puts a tenant key in statement text", async () => {
    const { sql, statements } = recordingSql();

    await applyTenantSessionScope(sql, {
      clientKey: CLIENT_KEY,
      tenancy: "multi-tenant",
    });

    for (const statement of statements) {
      expect(statement).not.toContain(CLIENT_KEY);
    }
  });
});

describe(withTenantSession, () => {
  it("states the scope before the handler's first statement", async () => {
    const { sql, statements } = recordingSql();

    await withTenantSession(
      sql,
      { clientKey: CLIENT_KEY, tenancy: "multi-tenant" },
      async (transaction) => {
        await transaction`SELECT 1 FROM ads_sync.sync_runs`;
      }
    );

    expect(statements[0]).toContain("set_config('ads_sync.client_key'");
    expect(statements[1]).toContain("ads_sync.sync_runs");
  });

  it("answers with the handler's result", async () => {
    const { sql } = recordingSql();

    await expect(
      withTenantSession(
        sql,
        { clientKey: CLIENT_KEY, tenancy: "multi-tenant" },
        () => Promise.resolve({ runId: "run-1" })
      )
    ).resolves.toStrictEqual({ runId: "run-1" });
  });
});
