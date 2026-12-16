/**
 * Tenant reporting access: what it resolves, what it refuses, and what it
 * records.
 *
 * The doubles record every read and every connection, so a test can state
 * which connection carried which statement instead of trusting the code to
 * have used the right one.
 */
import { describe, expect, it, vi } from "vitest";

import type { SecretRef } from "./run-custody.js";
import {
  SECRETS_STORE_VALUE_MAX_BYTES,
  secretsStoreValueByteLength,
  TENANT_REPORTING_READER_ROLE,
  TenantReportingCustodyError,
  tenantReportingEntryName,
  tenantGscQueryPageDailyIdentityQuery,
  tenantGscQueryPageDailyQuery,
  tenantReportingHandle,
  withTenantReportingConnection,
} from "./run-reporting.js";
import type {
  TenantReportingAccessOptions,
  TenantReportingReceipt,
} from "./run-reporting.js";

const CLIENT_KEY = "example-client";
const STORE_ID = "00000000000000000000000000000000";
const HANDLE = `client:${CLIENT_KEY}:planetscale:report-read`;
const ENTRY_NAME = `client_${CLIENT_KEY.replaceAll("-", "_")}_planetscale_report_read__planetscale_reader_url__v1`;

/**
 * A synthetic PlanetScale Postgres reader URL of realistic shape: a
 * `<role>.<branchId>` username, a password of the length PlanetScale issues,
 * the regional host, and exactly the two required TLS parameters.
 */
const READER_URL = `postgresql://t_example_client_reporting_reader.abcdefghij12:pscale_pw_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v".slice(0, 43)}@aws-us-west-2.a1b2c3d4e5f6.psdb.cloud:5432/postgres?sslmode=verify-full&sslrootcert=system`;

const REF: SecretRef = {
  secretName: ENTRY_NAME,
  secretVersion: 1,
  storeId: STORE_ID,
};

const CONTEXT = {
  clientKey: CLIENT_KEY,
  connectionId: "connection-1",
  runId: "run-1",
};

interface RecordedConnection {
  closed: boolean;
  statements: string[];
  url: string;
}

const recordingAccess = (
  overrides: Partial<
    TenantReportingAccessOptions<{ query: (text: string) => void }>
  > = {}
) => {
  const connections: RecordedConnection[] = [];
  const receipts: TenantReportingReceipt[] = [];
  const options: TenantReportingAccessOptions<{
    query: (text: string) => void;
  }> = {
    connect: (url) => {
      const recorded: RecordedConnection = {
        closed: false,
        statements: [],
        url,
      };
      connections.push(recorded);
      return {
        end: () => {
          recorded.closed = true;
          return Promise.resolve();
        },
        sql: { query: (text: string) => recorded.statements.push(text) },
      };
    },
    context: CONTEXT,
    emitReceipt: (receipt) => {
      receipts.push(receipt);
    },
    now: () => new Date("2026-08-25T00:00:00.000Z"),
    source: { resolve: () => Promise.resolve(REF) },
    store: { read: () => Promise.resolve(READER_URL) },
    ...overrides,
  };
  return { connections, options, receipts };
};

/** The refusal one access attempt produced. A resolution here is a failure. */
const refusalOf = async (
  options: TenantReportingAccessOptions<{ query: (text: string) => void }>
): Promise<TenantReportingCustodyError> => {
  try {
    await withTenantReportingConnection(options, () => Promise.resolve("read"));
  } catch (error) {
    return error as TenantReportingCustodyError;
  }
  throw new Error("tenant reporting access resolved where it should refuse");
};

describe("tenant reporting handles", () => {
  it("derives one tenant's handle and pinned entry name", () => {
    expect(tenantReportingHandle(CLIENT_KEY)).toBe(HANDLE);
    expect(tenantReportingEntryName(CLIENT_KEY, 1)).toBe(ENTRY_NAME);
  });

  it("refuses a Client Key that is not a Client Key", () => {
    expect(() => tenantReportingHandle("Example Client")).toThrow(
      TenantReportingCustodyError
    );
  });
});

describe(tenantGscQueryPageDailyQuery, () => {
  it("derives the tenant relation and parameterizes every caller value", () => {
    const property = "sc-domain:hostile.test' OR true --";
    const query = tenantGscQueryPageDailyQuery({
      clientKey: CLIENT_KEY,
      endDate: "2026-02-01",
      limit: 100,
      property,
      searchType: "web",
      startDate: "2026-01-01",
    });

    expect(query.sql).toContain(
      "FROM t_example_client__ads_sync_reporting.gsc_query_page_daily"
    );
    expect(query.sql).not.toContain(property);
    expect(query.parameters).toStrictEqual([
      property,
      "web",
      "2026-01-01",
      "2026-02-01",
      101,
      0,
    ]);
  });

  it("pages a stable tenant query without interpolating the offset", () => {
    const query = tenantGscQueryPageDailyQuery({
      clientKey: CLIENT_KEY,
      endDate: "2026-02-01",
      limit: 10_000,
      offset: 10_000,
      property: "sc-domain:example.test",
      searchType: "web",
      startDate: "2026-01-01",
    });

    expect(query.sql).toContain(
      "ORDER BY date_day ASC, query ASC, page ASC\nLIMIT $5 OFFSET $6"
    );
    expect(query.parameters.slice(-2)).toStrictEqual([10_001, 10_000]);
    expect(() =>
      tenantGscQueryPageDailyQuery({
        clientKey: CLIENT_KEY,
        endDate: "2026-02-01",
        limit: 10_000,
        offset: -1,
        property: "sc-domain:example.test",
        searchType: "web",
        startDate: "2026-01-01",
      })
    ).toThrow(TenantReportingCustodyError);
  });
});

describe(tenantGscQueryPageDailyIdentityQuery, () => {
  it("binds the property and window while identifying the visible generations and view", () => {
    const query = tenantGscQueryPageDailyIdentityQuery({
      clientKey: CLIENT_KEY,
      endDate: "2026-02-01",
      property: "sc-domain:example.test",
      searchType: "web",
      startDate: "2026-01-01",
    });
    expect(query.parameters).toStrictEqual([
      "sc-domain:example.test",
      "web",
      "2026-01-01",
      "2026-02-01",
    ]);
    expect(query.sql).toContain("DISTINCT source_generation_id");
    expect(query.sql).toContain("pg_get_viewdef");
    expect(query.sql).toContain("date_day < $4::date");
  });
});

describe("the secrets store value cap", () => {
  it("states the cap one Cloudflare Secrets Store entry holds", () => {
    expect(SECRETS_STORE_VALUE_MAX_BYTES).toBe(1024);
  });

  it("measures a realistic reader URL well inside the store limit", () => {
    const measured = secretsStoreValueByteLength(READER_URL);

    // The measurement never displays the value; it only holds it to the cap.
    expect(measured).toBeLessThan(SECRETS_STORE_VALUE_MAX_BYTES);
    expect(measured).toBeGreaterThan(0);
  });

  it("refuses a stored value larger than the cap without naming its length", async () => {
    const { options } = recordingAccess({
      store: {
        read: () =>
          Promise.resolve("x".repeat(SECRETS_STORE_VALUE_MAX_BYTES + 1)),
      },
    });

    const failure = await refusalOf(options);

    expect(failure).toBeInstanceOf(TenantReportingCustodyError);
    expect(failure.reason).toBe("reporting_credential_oversized");
    expect(failure.message).toContain(String(SECRETS_STORE_VALUE_MAX_BYTES));
  });
});

describe(withTenantReportingConnection, () => {
  it("opens the tenant connection for one run and closes it", async () => {
    const { connections, options, receipts } = recordingAccess();

    const answer = await withTenantReportingConnection(options, (sql) => {
      sql.query("SELECT to_regclass('airbyte_google_ads.campaign')");
      return Promise.resolve("observed");
    });

    expect(answer).toBe("observed");
    expect(connections).toHaveLength(1);
    expect(connections[0]?.url).toBe(READER_URL);
    expect(connections[0]?.statements).toStrictEqual([
      "SELECT to_regclass('airbyte_google_ads.campaign')",
    ]);
    expect(connections[0]?.closed).toBeTruthy();
    expect(receipts).toHaveLength(1);
  });

  it("closes the tenant connection when the read throws", async () => {
    const { connections, options } = recordingAccess();

    await expect(
      withTenantReportingConnection(options, () =>
        Promise.reject(new Error("the tenant read failed"))
      )
    ).rejects.toThrow(TenantReportingCustodyError);

    expect(connections[0]?.closed).toBeTruthy();
  });

  it("emits one receipt of names and versions before it connects", async () => {
    const order: string[] = [];
    const { options, receipts } = recordingAccess({
      connect: () => {
        order.push("connect");
        return {
          end: () => Promise.resolve(),
          sql: { query: () => {} },
        };
      },
      emitReceipt: (receipt) => {
        order.push("receipt");
        receipts.push(receipt);
      },
    });
    await withTenantReportingConnection(options, () => Promise.resolve("read"));

    expect(order).toStrictEqual(["receipt", "connect"]);
    expect(receipts[0]).toStrictEqual({
      clientKey: CLIENT_KEY,
      connectionId: "connection-1",
      handle: HANDLE,
      resolvedAt: "2026-08-25T00:00:00.000Z",
      role: TENANT_REPORTING_READER_ROLE,
      runId: "run-1",
      schemaVersion: 1,
      secretName: ENTRY_NAME,
      secretVersion: 1,
      storeId: STORE_ID,
    });
    expect(JSON.stringify(receipts[0])).not.toContain("pscale_pw_");
  });

  it("never lets a driver failure carry the reader URL out of this module", async () => {
    // A driver reports the connection string back in its own message, so the
    // sentinel stands for the URL a real driver would echo.
    const sentinel = "pscale_pw_sentinel_never_leaves";
    const logged: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation((...entry: unknown[]) => logged.push(entry));
    const { options } = recordingAccess({
      connect: () => {
        throw new Error(`could not parse ${sentinel}`);
      },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_connect_failed");
    expect(failure.message).not.toContain(sentinel);
    expect(failure.message).toContain(ENTRY_NAME);
    expect(JSON.stringify(logged)).not.toContain(sentinel);
    consoleError.mockRestore();
  });

  it("names a failed read without repeating what the driver said", async () => {
    const sentinel = "pscale_pw_sentinel_never_leaves";
    const { connections, options } = recordingAccess();

    const failure = await withTenantReportingConnection(options, () => {
      throw new Error(`relation missing at ${sentinel}`);
    }).then(
      () => {
        throw new Error("the tenant read resolved where it should refuse");
      },
      (error: unknown) => error as TenantReportingCustodyError
    );

    expect(failure).toBeInstanceOf(TenantReportingCustodyError);
    expect(failure.reason).toBe("reporting_read_failed");
    expect(failure.message).not.toContain(sentinel);
    // The connection still closed, and the run still failed.
    expect(connections[0]?.closed).toBeTruthy();
  });

  it("keeps a refusal this module already named", async () => {
    const { options } = recordingAccess();

    const failure = await withTenantReportingConnection(options, () => {
      throw new TenantReportingCustodyError(
        "reporting_scope_mismatch",
        "a named refusal carries no value"
      );
    }).then(
      () => {
        throw new Error("the tenant read resolved where it should refuse");
      },
      (error: unknown) => error as TenantReportingCustodyError
    );

    expect(failure.reason).toBe("reporting_scope_mismatch");
  });

  it("names the entry when the close fails, and nothing else", async () => {
    const sentinel = "pscale_pw_sentinel_never_leaves";
    const logged: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation((...entry: unknown[]) => logged.push(entry));
    const { options } = recordingAccess({
      connect: () => ({
        end: () => Promise.reject(new Error(`socket ${sentinel}`)),
        sql: { query: () => {} },
      }),
    });

    await expect(
      withTenantReportingConnection(options, () => Promise.resolve("read"))
    ).resolves.toBe("read");

    expect(JSON.stringify(logged)).toContain(ENTRY_NAME);
    expect(JSON.stringify(logged)).not.toContain(sentinel);
    consoleError.mockRestore();
  });

  it("fails the run closed when the deployment holds no tenant credential", async () => {
    const connect = vi.fn<() => never>();
    const { options } = recordingAccess({
      connect: connect as never,
      source: {
        resolve: () => Promise.resolve(undefined as SecretRef | undefined),
      },
    });

    const failure = await refusalOf(options);

    expect(failure).toBeInstanceOf(TenantReportingCustodyError);
    expect(failure.reason).toBe("reporting_credential_absent");
    // No connection was opened, so no tenant data was read anywhere.
    expect(connect).not.toHaveBeenCalled();
  });

  it("fails the run closed when the store holds no value for the pinned entry", async () => {
    const { connections, options } = recordingAccess({
      store: { read: () => Promise.resolve("   ") },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_credential_absent");
    expect(connections).toHaveLength(0);
  });

  it("refuses a ref that is not a derived, version-pinned name", async () => {
    const { options } = recordingAccess({
      source: {
        resolve: () =>
          Promise.resolve({
            secretName: "planetscale_reader_url",
            secretVersion: 1,
            storeId: STORE_ID,
          }),
      },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_credential_unpinned");
  });

  it("refuses a ref whose stated version disagrees with its name", async () => {
    const { options } = recordingAccess({
      source: {
        resolve: () => Promise.resolve({ ...REF, secretVersion: 2 }),
      },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_credential_unpinned");
  });

  it("refuses another tenant's reader entry", async () => {
    const { options } = recordingAccess({
      source: {
        resolve: () =>
          Promise.resolve({
            secretName: tenantReportingEntryName("other-client", 1),
            secretVersion: 1,
            storeId: STORE_ID,
          }),
      },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_scope_mismatch");
  });

  it("refuses a ref that names no secrets store", async () => {
    const { options } = recordingAccess({
      source: { resolve: () => Promise.resolve({ ...REF, storeId: "" }) },
    });

    const failure = await refusalOf(options);

    expect(failure.reason).toBe("reporting_store_unbound");
  });
});
