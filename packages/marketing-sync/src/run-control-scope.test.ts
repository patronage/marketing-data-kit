/**
 * The scoped control client.
 *
 * `run-control-session.test.ts` proves the scope itself: what
 * `tenantSessionScope` resolves, what `applyTenantSessionScope` states, and
 * that `withTenantSession` states it first. This file proves the client built
 * on top of them, whose job is to leave no unscoped route to the database.
 *
 * A control step is not one transaction. A run acquires a lease, writes stream
 * rows, commits state, records artifacts, and finalizes, each on its own
 * client. `SET LOCAL` is transaction-local, so a scope applied once would not
 * reach any of that. The doubles here record where each statement ran, so a
 * statement that escaped a scoped transaction is visible rather than merely
 * missing.
 */
import { describe, expect, it } from "vitest";

import { tenantScopedSql } from "./run-control.js";

const CLIENT_KEY = "example-client";
const SCOPE = { clientKey: CLIENT_KEY, tenancy: "multi-tenant" } as const;

interface Recorded {
  text: string;
  values: unknown[];
}

const record = (into: Recorded[]) => {
  const query = (strings: TemplateStringsArray, ...values: unknown[]) => {
    // postgres.js overloads the client: only a tagged template is a query.
    // A bare call such as `sql(['a', 'b'])` builds a fragment.
    if (!Object.hasOwn(strings as object, "raw")) {
      return strings as unknown as Promise<unknown[]>;
    }
    into.push({ text: strings.join("?").trim(), values });
    return Promise.resolve([]);
  };
  return Object.assign(query, {
    unsafe: (text: string) => {
      into.push({ text: text.trim(), values: [] });
      return Promise.resolve([]);
    },
  });
};

/**
 * A postgres.js stand-in that records every statement and where it ran.
 *
 * `outside` collects statements issued on the client itself, so a query that
 * escaped a transaction is an observed fact.
 */
const recordingSql = () => {
  const inside: Recorded[] = [];
  const outside: Recorded[] = [];
  const transaction = record(inside);
  const client = Object.assign(record(outside), {
    begin: async (handler: (sql: typeof transaction) => Promise<unknown>) =>
      await handler(transaction),
    end: () => Promise.resolve(),
    json: (value: unknown) => value,
  });
  return { client, inside, outside };
};

const scopeStatement = {
  text: "SELECT set_config('ads_sync.client_key', ?, true)",
  values: [CLIENT_KEY],
};

describe(tenantScopedSql, () => {
  it("states the tenant before every statement, on every call", async () => {
    const { client, inside, outside } = recordingSql();
    const scoped = tenantScopedSql(client as never, SCOPE);

    await scoped`SELECT 1 FROM ads_sync.sync_runs`;
    await scoped`SELECT 2 FROM ads_sync.sync_artifacts`;

    // A run is many steps on many clients, so each statement carries its own
    // scope. Nothing reached the database outside a scoped transaction.
    expect(inside).toStrictEqual([
      scopeStatement,
      { text: "SELECT 1 FROM ads_sync.sync_runs", values: [] },
      scopeStatement,
      { text: "SELECT 2 FROM ads_sync.sync_artifacts", values: [] },
    ]);
    expect(outside).toStrictEqual([]);
  });

  it("states the tenant first inside a transaction the caller opens", async () => {
    const { client, inside, outside } = recordingSql();
    const scoped = tenantScopedSql(client as never, SCOPE);

    await scoped.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1)`;
      return null;
    });

    expect(inside).toStrictEqual([
      scopeStatement,
      { text: "SELECT pg_advisory_xact_lock(1)", values: [] },
    ]);
    expect(outside).toStrictEqual([]);
  });

  it("states the tenant before an unsafe statement", async () => {
    const { client, inside, outside } = recordingSql();
    const scoped = tenantScopedSql(client as never, SCOPE);

    await scoped.unsafe("SELECT version FROM ads_sync.schema_migrations");

    expect(inside).toStrictEqual([
      scopeStatement,
      { text: "SELECT version FROM ads_sync.schema_migrations", values: [] },
    ]);
    expect(outside).toStrictEqual([]);
  });

  it("passes fragment helpers and lifecycle straight through", async () => {
    const { client, inside } = recordingSql();
    const scoped = tenantScopedSql(client as never, SCOPE);

    // `sql(value)` builds a fragment; it runs no statement and needs no scope.
    expect(scoped(["queued", "running"] as never)).toStrictEqual([
      "queued",
      "running",
    ]);
    await expect(scoped.end()).resolves.toBeUndefined();
    expect(inside).toStrictEqual([]);
  });

  it("hands a one-off deployment its own client back", () => {
    const { client } = recordingSql();

    expect(
      tenantScopedSql(client as never, {
        clientKey: null,
        tenancy: "single-tenant",
      })
    ).toBe(client);
  });
});
