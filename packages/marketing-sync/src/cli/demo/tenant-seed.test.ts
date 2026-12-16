/**
 * `marketing-sync demo seed --tenant` on an in-process PGlite standing in for the
 * shared warehouse. The seed runs as a role that is not a superuser, so the
 * control schema's row-level security applies to it as it would on a hosted
 * database, and each tenant is read back the way Loop reads one: a read-only
 * transaction as the tenant's reporting reader, with the search path on the
 * tenant's reporting schema.
 */
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import { parseSyncProgressRow } from "../../connection-control.js";
import {
  CONNECTION_PROFILE_PROVIDERS,
  SINGLE_TENANT_POLICY_NAME,
  TENANT_SCOPED_CONTROL_TABLES,
  tenantReportingSchema,
} from "../../sql.js";
import { run } from "../cli.js";
import type { DemoDeps } from "./demo.js";
import type { HostedDatabase } from "./hosted.js";
import { demoSeed } from "./seed.js";
import { demoSeedTenant, TENANT_CONTROL_DELETE_ORDER } from "./tenant-seed.js";
import type { DemoSeedTenantOptions } from "./tenant-seed.js";

const URL_VALUE =
  "postgres://demo_seed_user:synthetic-seed-pass-7d2e@seed-db.example.invalid:6543/demo_seed";
const ENV = { ADS_SYNC_DEMO_DATABASE_URL: URL_VALUE };
const SEED_OWNER = "demo_seed_owner";
const PROGRESS_READER = "demo_progress_reader";

/** Two synthetic tenants; real ones come from Loop's demo scenario. */
const NORTH = {
  airbyteWriter: "north_writer",
  reportingReader: "north_reader",
  tenant: "demo-north",
} as const;
const SOUTH = {
  airbyteWriter: "south_writer",
  reportingReader: "south_reader",
  tenant: "demo-south",
} as const;

/** The seed's transaction on PGlite, as the non-superuser seeding owner. */
const pgliteHosted = (database: PGlite): HostedDatabase => ({
  close: () => Promise.resolve(),
  transaction: (work) =>
    database.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${SEED_OWNER}`);
      return await work({
        exec: async (text) => {
          await tx.exec(text);
        },
        query: async (text, parameters = []) => {
          const { rows } = await tx.query<Record<string, unknown>>(text, [
            ...parameters,
          ]);
          return { rows };
        },
      });
    }),
});

/** A database with the seeding owner and both tenants' roles in it. */
async function warehouse() {
  const database = await createWarehouse();
  onTestFinished(() => database.close());
  return database;
}

async function createWarehouse() {
  const database = await PGlite.create();
  // CREATEROLE lets the seed create the progress view's no-login owner.
  await database.exec(`CREATE ROLE ${SEED_OWNER} CREATEROLE;
CREATE ROLE ${PROGRESS_READER};
DO $$ BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO ${SEED_OWNER}', current_database());
END $$;
CREATE ROLE ${NORTH.airbyteWriter};
CREATE ROLE ${NORTH.reportingReader};
CREATE ROLE ${SOUTH.airbyteWriter};
CREATE ROLE ${SOUTH.reportingReader};`);
  return database;
}

const deps = (database: PGlite, lines: string[] = []): DemoDeps => ({
  connectHosted: () => Promise.resolve(pgliteHosted(database)),
  env: ENV,
  log: (line) => lines.push(line),
  now: () => new Date("2026-12-01T15:30:00.000Z"),
});

async function seedTenant(
  database: PGlite,
  options: Partial<DemoSeedTenantOptions> & { tenant: string }
) {
  const lines: string[] = [];
  await demoSeedTenant(
    { ...NORTH, referenceDate: "2026-11-30", ...options },
    deps(database, lines)
  );
  return lines;
}

/** A read the way Loop's reporting reader makes one. */
async function readAs(
  database: PGlite,
  tenant: { readonly reportingReader: string; readonly tenant: string },
  sql: string
) {
  return await database.transaction(async (tx) => {
    await tx.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await tx.exec(`SET LOCAL ROLE ${tenant.reportingReader}`);
    await tx.query("SELECT set_config('search_path', $1, true)", [
      tenantReportingSchema(tenant.tenant),
    ]);
    const { rows } = await tx.query<Record<string, unknown>>(sql);
    return rows;
  });
}

/** The views campaign and search reports read. */
const DATED_VIEWS = ["ads_campaign_daily", "gsc_query_page_daily"] as const;

/** Every row of every dated view, as the tenant's reader sees it, in a fixed order. */
async function everyRow(
  database: PGlite,
  tenant: { readonly reportingReader: string; readonly tenant: string }
) {
  const views: Record<string, unknown> = {};
  for (const view of DATED_VIEWS) {
    // oxlint-disable-next-line no-await-in-loop -- one read per view.
    views[view] = await readAs(
      database,
      tenant,
      `SELECT to_jsonb(v)::text AS row FROM ${view} AS v ORDER BY 1`
    );
  }
  return views;
}

async function newestDay(
  database: PGlite,
  tenant: { readonly reportingReader: string; readonly tenant: string }
) {
  const rows = await readAs(
    database,
    tenant,
    `SELECT max(day)::text AS newest FROM (
  SELECT max(date_day) AS day FROM ads_campaign_daily
  UNION ALL SELECT max(date_day) FROM gsc_query_page_daily
) AS days`
  );
  return rows[0]?.newest;
}

async function schemas(database: PGlite) {
  const { rows } = await database.query<{ nspname: string }>(
    "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'ads_sync%' OR nspname LIKE 't\\_%' OR nspname LIKE 'airbyte\\_%' ORDER BY nspname"
  );
  return rows.map(({ nspname }) => nspname);
}

describe(demoSeedTenant, () => {
  it("seeds two tenants that each read only their own rows through Loop's read path", async () => {
    const database = await warehouse();

    const lines = await seedTenant(database, {
      ...NORTH,
      referenceDate: "2026-11-30",
    });
    await seedTenant(database, { ...SOUTH, referenceDate: "2026-10-15" });

    expect(lines.slice(1)).toStrictEqual([
      "Seeded tenant demo-north in the database in ADS_SYNC_DEMO_DATABASE_URL, with dates ending 2026-11-30.",
      "Its reporting reader north_reader reads t_demo_north__ads_sync_reporting, with campaign days from 2026-11-24 to 2026-11-30.",
    ]);
    expect(lines.join("\n")).not.toContain("synthetic-seed-pass");

    await expect(newestDay(database, NORTH)).resolves.toBe("2026-11-30");
    await expect(newestDay(database, SOUTH)).resolves.toBe("2026-10-15");
    const northRows = await readAs(
      database,
      NORTH,
      "SELECT DISTINCT platform, split_part(source_table, '.', 1) AS schema FROM ads_campaign_daily ORDER BY 1"
    );
    const providers = new Set(Object.values(CONNECTION_PROFILE_PROVIDERS));
    expect(northRows.length).toBeGreaterThan(1);
    for (const row of northRows) {
      expect(providers.has(row.platform as never)).toBeTruthy();
      expect(row.schema).toMatch(/^t_demo_north__airbyte_/u);
    }
    const southCount = await readAs(
      database,
      SOUTH,
      "SELECT count(*)::int AS rows FROM ads_campaign_daily WHERE source_table NOT LIKE 't\\_demo\\_south\\_\\_%'"
    );
    expect(southCount).toStrictEqual([{ rows: 0 }]);

    // One tenant's reader cannot reach the other's schemas at all.
    await expect(
      readAs(
        database,
        NORTH,
        "SELECT count(*) FROM t_demo_south__ads_sync_reporting.ads_campaign_daily"
      )
    ).rejects.toThrow(/permission denied/u);
  });

  it("lands the newest replayed date on today when no reference date is given", async () => {
    const database = await warehouse();

    await demoSeedTenant({ ...NORTH }, deps(database));

    await expect(newestDay(database, NORTH)).resolves.toBe("2026-12-01");
  });

  it("leaves the same rows when seeded twice with the same reference date, and leaves other tenants alone", async () => {
    const database = await warehouse();
    await seedTenant(database, NORTH);
    await seedTenant(database, SOUTH);
    const north = await everyRow(database, NORTH);
    const south = await everyRow(database, SOUTH);
    const control = async () => {
      const { rows } = await database.query(
        "SELECT to_jsonb(c)::text AS row FROM ads_sync.sync_connections AS c UNION ALL SELECT to_jsonb(r)::text FROM ads_sync.sync_runs AS r ORDER BY 1"
      );
      return rows;
    };
    const controlRows = await control();

    await seedTenant(database, NORTH);

    await expect(everyRow(database, NORTH)).resolves.toStrictEqual(north);
    await expect(everyRow(database, SOUTH)).resolves.toStrictEqual(south);
    await expect(control()).resolves.toStrictEqual(controlRows);
    expect((north.ads_campaign_daily as unknown[]).length).toBeGreaterThan(0);
  });

  it("grants a progress reader every tenant's sync status, and no control table", async () => {
    const database = await warehouse();
    const lines = await seedTenant(database, {
      ...NORTH,
      progressReader: PROGRESS_READER,
    });
    await seedTenant(database, { ...SOUTH, progressReader: PROGRESS_READER });
    // A reseed with the view in place re-applies it.
    await seedTenant(database, { ...NORTH, progressReader: PROGRESS_READER });

    expect(lines.at(-1)).toBe(
      "The progress reader demo_progress_reader reads every tenant's sync status from ads_sync.sync_progress."
    );
    const progress = await database.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${PROGRESS_READER}`);
      const { rows } = await tx.query<Record<string, unknown>>(
        "SELECT * FROM ads_sync.sync_progress ORDER BY client_key, connection_id"
      );
      return rows;
    });
    // Loop parses every row by the connection-control contract.
    const parsed = progress.map((row) => parseSyncProgressRow(row));
    expect(new Set(parsed.map(({ client_key }) => client_key))).toStrictEqual(
      new Set([NORTH.tenant, SOUTH.tenant])
    );
    for (const row of parsed) {
      expect(row.enabled).toBeTruthy();
      expect(row.latest_run_status).toBe("succeeded");
      expect(row.committed_through).not.toBeNull();
    }
    await expect(
      database.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${PROGRESS_READER}`);
        await tx.query("SELECT count(*) FROM ads_sync.sync_connections");
      })
    ).rejects.toThrow(/permission denied/u);
  });

  it("brings an older control schema up to date when it reseeds", async () => {
    const database = await warehouse();
    await seedTenant(database, NORTH);
    // An earlier package's control schema: a column added since is missing,
    // and the single-tenant policy is back on every control table.
    await database.exec(
      `ALTER TABLE ads_sync.sync_connections DROP COLUMN display_name;
${TENANT_SCOPED_CONTROL_TABLES.map(
  (table) =>
    `CREATE POLICY ${SINGLE_TENANT_POLICY_NAME} ON ads_sync.${table} USING (true);`
).join("\n")}`
    );

    await seedTenant(database, NORTH);

    await expect(newestDay(database, NORTH)).resolves.toBe("2026-11-30");
    const { rows: columns } = await database.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'ads_sync' AND table_name = 'sync_connections' AND column_name = 'display_name'"
    );
    expect(columns).toHaveLength(1);
    const { rows: policies } = await database.query(
      "SELECT tablename FROM pg_policies WHERE schemaname = 'ads_sync' AND policyname = $1",
      [SINGLE_TENANT_POLICY_NAME]
    );
    expect(policies).toStrictEqual([]);
  });

  it("replaces a single-deployment demo seed with the shared layout", async () => {
    const database = await warehouse();
    await demoSeed(
      {},
      {
        ...deps(database),
        connectHosted: () => Promise.resolve(pgliteHosted(database)),
      }
    );

    await seedTenant(database, NORTH);

    await expect(schemas(database)).resolves.not.toContain(
      "airbyte_google_ads"
    );
    await expect(newestDay(database, NORTH)).resolves.toBe("2026-11-30");
    await expect(demoSeed({}, deps(database))).rejects.toThrow(
      "holds demo tenants that marketing-sync demo seed --tenant wrote"
    );
  });

  it("refuses a database whose control schema it did not create, and leaves it as it was", async () => {
    const database = await warehouse();
    await database.exec(
      `CREATE SCHEMA ads_sync AUTHORIZATION ${SEED_OWNER}; CREATE TABLE ads_sync.keep (id int);`
    );

    await expect(seedTenant(database, NORTH)).rejects.toThrow(
      "already holds Ads Sync schemas that marketing-sync demo seed did not create"
    );
    await expect(schemas(database)).resolves.toStrictEqual(["ads_sync"]);
  });

  it("refuses tenant schemas it did not create", async () => {
    const database = await warehouse();
    await database.exec(
      `CREATE SCHEMA t_demo_north__ads_sync_reporting AUTHORIZATION ${SEED_OWNER};`
    );

    await expect(seedTenant(database, NORTH)).rejects.toThrow(
      "already holds schemas for tenant demo-north that marketing-sync demo seed did not create"
    );
    await expect(schemas(database)).resolves.toStrictEqual([
      "t_demo_north__ads_sync_reporting",
    ]);
  });

  describe("refusals", () => {
    let refusalWarehouse: Promise<PGlite>;

    beforeAll(() => {
      refusalWarehouse = createWarehouse();
    });

    afterAll(async () => {
      const database = await refusalWarehouse;
      await database.close();
    });

    it.each([
      [
        "a role that does not exist",
        { reportingReader: "absent_reader" },
        "No role named absent_reader exists",
      ],
      [
        "a missing reader",
        { reportingReader: undefined },
        "--tenant needs --reporting-reader",
      ],
      [
        "the progress reader as a tenant role",
        { progressReader: "north_reader" },
        "must name different roles",
      ],
      [
        "one role for both principals",
        { airbyteWriter: "north_reader" },
        "must name different roles",
      ],
      [
        "a key that is not a Client Key",
        { tenant: "Demo_North" },
        "--tenant takes a Loop Client Key",
      ],
      [
        "a reference date that is not a day",
        { referenceDate: "2026-02-30" },
        "The reference date must be a YYYY-MM-DD day, not 2026-02-30",
      ],
    ])("refuses %s and writes nothing", async (_label, options, message) => {
      // Each case writes nothing, so they share one database; a case that did
      // write would also fail the next case's empty-schema check.
      const database = await refusalWarehouse;

      await expect(
        seedTenant(database, { ...NORTH, ...options })
      ).rejects.toThrow(message);
      await expect(schemas(database)).resolves.toStrictEqual([]);
    });
  });

  it("deletes every tenant-scoped control table, children first", () => {
    expect(TENANT_CONTROL_DELETE_ORDER.toSorted()).toStrictEqual(
      [...TENANT_SCOPED_CONTROL_TABLES].toSorted()
    );
  });
});

describe("marketing-sync demo seed --tenant", () => {
  it("refuses a tenant flag without --tenant, before connecting", async () => {
    await expect(
      run(["demo", "seed", "--reference-date", "2026-11-30"], {
        env: ENV,
        log: () => {},
      })
    ).rejects.toThrow(
      "--airbyte-writer, --progress-reader, --reference-date and --reporting-reader apply only with --tenant"
    );
  });
});
