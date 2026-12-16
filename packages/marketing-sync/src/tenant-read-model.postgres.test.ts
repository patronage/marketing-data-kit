/**
 * A tenant's Reporting Contract is served from typed, indexed tables that a
 * run publishes after it commits, on a real Postgres.
 *
 * The contract views stay the one definition of every column. They compute
 * it from the whole Direct Load history, so they live in the owner's source
 * schema, and `publish_committed()` copies their rows into tables of the same
 * names in the reporting schema. These tests replay every shipped provider
 * fixture into one tenant and hold the tables to the views: the same rows and
 * the same column types, an idempotent publish that rewrites nothing
 * unchanged, a committed change that lands, an uncommitted one that does not,
 * and a key that leaves the contract leaving its table too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  discoverReplayFixtures,
  loadReplayFixtures,
  replayFixtureProfiles,
  shippedProvidersDirectory,
  tenantReplayTarget,
} from "./replay-fixtures/index.js";
import { tenantGscQueryPageDailyIdentityQuery } from "./run-reporting.js";
import {
  TENANT_CLIENT_KEY_SETTING,
  TENANT_REPORTING_PUBLISH_FUNCTION,
  tenantReportingSourceSchema,
} from "./sql.js";
import { REPORTING_CONTRACT_VIEW_KEYS } from "./sql/provider-set.js";
import { startReportingDatabase } from "./test-support/reporting-database.js";
import type { ReportingDatabase } from "./test-support/reporting-database.js";

const CLIENT_KEY = "tenant-alpha";
const READER = "tenant_alpha_reporting_reader";
const WRITER = "tenant_alpha_airbyte_writer";
const NOW = new Date("2026-11-08T12:00:00.000Z");
const CAMPAIGN_STREAM = "campaign_daily_performance";
const CHANGED_COST_MICROS = 987_654_321;

/** The day `offset` days from `from`, as `YYYY-MM-DD`. */
const day = (offset: number, from: string) => {
  const date = new Date(`${from}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

const sets = discoverReplayFixtures(shippedProvidersDirectory());
const profiles = replayFixtureProfiles(sets);

describe("a tenant's published Reporting Contract tables", () => {
  let database: ReportingDatabase;
  let reporting: string;
  let source: string;
  let tables: readonly string[];

  /** Each table's rows, as stable text, so two snapshots compare exactly. */
  const contents = async (table: string) => {
    const { rows } = await database.query(
      `SELECT to_jsonb(contract_row)::text AS value FROM ${reporting}.${table} AS contract_row ORDER BY 1`
    );
    return rows.map(({ value }) => String(value));
  };

  /** Each row's transaction id: a publish that rewrites a row changes it. */
  const writes = async (table: string) => {
    const { rows } = await database.query(
      `SELECT xmin::text AS written FROM ${reporting}.${table} ORDER BY ctid`
    );
    return rows.map(({ written }) => String(written));
  };

  const differences = async (table: string) => {
    const { rows } = await database.query(
      `SELECT
  (SELECT count(*) FROM (TABLE ${source}.${table} EXCEPT ALL TABLE ${reporting}.${table}) AS only_view)::int AS only_view,
  (SELECT count(*) FROM (TABLE ${reporting}.${table} EXCEPT ALL TABLE ${source}.${table}) AS only_table)::int AS only_table,
  (SELECT count(*) FROM ${reporting}.${table})::int AS published`
    );
    return rows[0];
  };

  const asRole = async <T>(role: string, read: () => Promise<T>) => {
    await database.query(`SET ROLE ${role}`);
    try {
      return await read();
    } finally {
      await database.query("RESET ROLE");
    }
  };

  const publish = async () =>
    await asRole(WRITER, () =>
      database.query(
        `SELECT ${reporting}.${TENANT_REPORTING_PUBLISH_FUNCTION}()`
      )
    );

  let finishedRuns = 0;
  /**
   * A run of one connection finishing now, as a run's success commit records
   * it: a publish rewrites the days its window covers, or every day when it
   * has none.
   */
  const finishRun = async (
    profile: string,
    window?: { readonly end: string; readonly start: string }
  ) => {
    finishedRuns += 1;
    await database.query(
      `INSERT INTO ads_sync.sync_runs
  (id, client_key, connection_id, trigger_type, requested_providers, status, finished_at, window_start, window_end)
VALUES ($1, $2, $3, 'scheduled', '[]'::jsonb, 'succeeded', clock_timestamp(), $4::timestamptz, $5::timestamptz)`,
      [
        `finished-run-${finishedRuns}`,
        CLIENT_KEY,
        `${CLIENT_KEY}/${profile}`,
        window?.start ?? null,
        window?.end ?? null,
      ]
    );
  };

  const googleCampaignTable = () =>
    `${database.destinationSchema("google_ads_default")}.${CAMPAIGN_STREAM}`;

  beforeAll(async () => {
    database = await startReportingDatabase({
      clientKey: CLIENT_KEY,
      kind: "tenant",
      profiles,
    });
    reporting = database.reportingSchema;
    source = tenantReportingSourceSchema(reporting);
    // The replayed control rows take their Client Key from the session, as
    // the demo seed's do.
    await database.query("SELECT set_config($1, $2, false)", [
      TENANT_CLIENT_KEY_SETTING,
      CLIENT_KEY,
    ]);
    await loadReplayFixtures(database, sets, {
      now: NOW,
      target: tenantReplayTarget(CLIENT_KEY),
    });
    const { rows } = await database.query(
      `SELECT relname FROM pg_class
WHERE relnamespace = $1::regnamespace AND relkind = 'r' AND relname <> 'publish_state'
ORDER BY relname`,
      [reporting]
    );
    tables = rows.map(({ relname }) => String(relname));
  });

  afterAll(async () => {
    await database.close();
  });

  it("serves every enrolled contract view as a table, and no view", async () => {
    const { rows } = await database.query(
      `SELECT relname FROM pg_class
WHERE relnamespace = $1::regnamespace AND relkind = 'v'
ORDER BY relname`,
      [source]
    );
    expect(tables).toStrictEqual(rows.map(({ relname }) => String(relname)));
    expect(tables.length).toBeGreaterThan(0);
    const { rows: readerViews } = await database.query(
      `SELECT count(*)::int AS views FROM pg_class
WHERE relnamespace = $1::regnamespace AND relkind = 'v'`,
      [reporting]
    );
    expect(readerViews).toStrictEqual([{ views: 0 }]);
  });

  it("holds exactly the rows each view computes", async () => {
    let published = 0;
    for (const table of tables) {
      // oxlint-disable-next-line no-await-in-loop -- one session reads in order.
      const difference = await differences(table);
      expect({ table, ...difference, published: undefined }).toStrictEqual({
        only_table: 0,
        only_view: 0,
        published: undefined,
        table,
      });
      published += Number(difference?.published ?? 0);
    }
    expect(published).toBeGreaterThan(0);
  });

  it("keeps each view's column names and types", async () => {
    const { rows } = await database.query(
      `SELECT relation.relname, attribute.attname, format_type(attribute.atttypid, attribute.atttypmod) AS type,
  namespace.nspname = $1 AS published
FROM pg_attribute AS attribute
JOIN pg_class AS relation ON relation.oid = attribute.attrelid
JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
WHERE namespace.nspname IN ($1, $2) AND attribute.attnum > 0 AND NOT attribute.attisdropped
  AND relation.relkind IN ('r', 'v') AND relation.relname NOT IN ('publish_state', 'rebuild_state')
ORDER BY relation.relname, attribute.attnum`,
      [reporting, source]
    );
    const shape = (published: boolean) =>
      rows
        .filter((row) => row.published === published)
        .map(({ attname, relname, type }) => `${relname}.${attname} ${type}`);
    expect(shape(true)).toStrictEqual(shape(false));
    expect(shape(true)).not.toContainEqual(expect.stringMatching(/ unknown$/u));
  });

  it("indexes each table uniquely on its view's declared grain", async () => {
    const { rows } = await database.query(
      `SELECT indexrelid::regclass::text AS index, pg_get_indexdef(indexrelid) AS definition
FROM pg_index
WHERE indrelid::regclass::text LIKE $1 || '.%' AND indisunique`,
      [reporting]
    );
    const definitions = new Map(
      rows.map(({ definition, index }) => [String(index), String(definition)])
    );
    // A text key column is indexed by its digest: a Search Console page URL
    // can outgrow a B-tree index row.
    const { rows: textColumns } = await database.query(
      `SELECT attrelid::regclass::text AS relation, attname AS name, atttypid::regtype::text AS type
FROM pg_attribute
WHERE attrelid::regclass::text LIKE $1 || '.%'
  AND atttypid IN ('text'::regtype, 'varchar'::regtype)`,
      [reporting]
    );
    const textType = new Map(
      textColumns.map(({ name, relation, type }) => [
        `${relation}.${name}`,
        String(type),
      ])
    );
    const term = (table: string, column: string) => {
      const type = textType.get(`${reporting}.${table}.${column}`);
      if (type === "text") {
        return `md5(${column})`;
      }
      return type ? `md5((${column})::text)` : column;
    };
    for (const table of tables) {
      const key = REPORTING_CONTRACT_VIEW_KEYS[
        table as keyof typeof REPORTING_CONTRACT_VIEW_KEYS
      ] as readonly string[];
      const terms = key.map((column) => term(table, column));
      expect(definitions.get(`${reporting}.${table}_key`)).toBe(
        `CREATE UNIQUE INDEX ${table}_key ON ${reporting}.${table} USING btree (${terms.join(", ")}) NULLS NOT DISTINCT`
      );
    }
  });

  it("rewrites nothing when a publish finds nothing new", async () => {
    const before = await Promise.all(tables.map(writes));
    await publish();
    await expect(Promise.all(tables.map(writes))).resolves.toStrictEqual(
      before
    );
  });

  it("publishes a committed change to one row and leaves the rest alone", async () => {
    const before = await contents("ads_campaign_daily");
    await database.query(
      `INSERT INTO ${googleCampaignTable()}
SELECT (jsonb_populate_record(
  NULL::${googleCampaignTable()},
  to_jsonb(earlier) || jsonb_build_object(
    '_airbyte_raw_id', 'raw-changed',
    '_airbyte_extracted_at', earlier._airbyte_extracted_at + interval '2 hours',
    '_airbyte_generation_id', 30,
    'metrics_cost_micros', ${CHANGED_COST_MICROS}
  )
)).*
FROM (
  SELECT * FROM ${googleCampaignTable()}
  ORDER BY _airbyte_extracted_at DESC, _airbyte_raw_id
  LIMIT 1
) AS earlier`
    );
    await database.recordGeneration({
      generationId: 30,
      profile: "google_ads_default",
      stream: CAMPAIGN_STREAM,
    });
    await publish();
    const after = await contents("ads_campaign_daily");
    const changed = after.filter((row) => !before.includes(row));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('"raw_record_id": "raw-changed"');
    expect(after).toHaveLength(before.length);
    await expect(differences("ads_campaign_daily")).resolves.toMatchObject({
      only_table: 0,
      only_view: 0,
    });
  });

  it("publishes nothing from a generation the ledger has not committed", async () => {
    const before = await contents("ads_campaign_daily");
    await database.query(
      `INSERT INTO ${googleCampaignTable()}
SELECT (jsonb_populate_record(
  NULL::${googleCampaignTable()},
  to_jsonb(earlier) || jsonb_build_object(
    '_airbyte_raw_id', 'raw-uncommitted',
    '_airbyte_extracted_at', earlier._airbyte_extracted_at + interval '3 hours',
    '_airbyte_generation_id', 31
  )
)).*
FROM (SELECT * FROM ${googleCampaignTable()} LIMIT 1) AS earlier`
    );
    await publish();
    await expect(contents("ads_campaign_daily")).resolves.toStrictEqual(before);
  });

  it("removes a row whose key leaves the contract", async () => {
    const { rows } = await database.query(
      `SELECT count(*)::int AS rows FROM ${reporting}.ads_campaign_daily`
    );
    await database.query(
      `DELETE FROM ${googleCampaignTable()}
WHERE (customer_id, campaign_id, segments_date) = (
  SELECT customer_id, campaign_id, segments_date FROM ${googleCampaignTable()}
  WHERE _airbyte_raw_id = 'raw-changed'
)`
    );
    // Rows leave only through a run; this one's window covers every day.
    await finishRun("google_ads_default");
    await publish();
    const { rows: after } = await database.query(
      `SELECT count(*)::int AS rows FROM ${reporting}.ads_campaign_daily`
    );
    expect(after).toStrictEqual([{ rows: Number(rows[0]?.rows) - 1 }]);
    await expect(differences("ads_campaign_daily")).resolves.toMatchObject({
      only_table: 0,
      only_view: 0,
    });
  });

  it("rewrites only the days a run's window covers", async () => {
    const { rows: bounds } = await database.query(
      `SELECT min(segments_date)::date::text AS first, max(segments_date)::date::text AS last
FROM ${googleCampaignTable()}`
    );
    const shifted = async (rawId: string, segmentsDate: string) =>
      await database.query(
        `INSERT INTO ${googleCampaignTable()}
SELECT (jsonb_populate_record(
  NULL::${googleCampaignTable()},
  to_jsonb(earlier) || jsonb_build_object(
    '_airbyte_raw_id', $1::text,
    '_airbyte_generation_id', 40,
    'segments_date', $2::text
  )
)).*
FROM (
  SELECT * FROM ${googleCampaignTable()}
  ORDER BY _airbyte_extracted_at DESC, _airbyte_raw_id
  LIMIT 1
) AS earlier`,
        [rawId, segmentsDate]
      );
    const inside = day(30, String(bounds[0]?.last));
    const outside = day(-30, String(bounds[0]?.first));
    await shifted("raw-inside-window", inside);
    await shifted("raw-outside-window", outside);
    await database.recordGeneration({
      generationId: 40,
      profile: "google_ads_default",
      stream: CAMPAIGN_STREAM,
      window: {
        end: `${day(1, inside)}T00:00:00Z`,
        start: `${inside}T00:00:00Z`,
      },
    });
    await publish();
    const published = async () => {
      const { rows } = await database.query(
        `SELECT date_day::text AS day FROM ${reporting}.ads_campaign_daily
WHERE date_day IN ($1::date, $2::date) ORDER BY 1`,
        [outside, inside]
      );
      return rows.map((row) => String(row.day));
    };
    await expect(published()).resolves.toStrictEqual([inside]);
    // A run with no window rewrites every day, so the table matches the view.
    await finishRun("google_ads_default");
    await publish();
    await expect(published()).resolves.toStrictEqual([outside, inside]);
    await expect(differences("ads_campaign_daily")).resolves.toMatchObject({
      only_table: 0,
      only_view: 0,
    });
  });

  it("publishes and rebuilds a Search Console page URL longer than an index row", async () => {
    const gscTable = `${database.destinationSchema("google_search_console_default")}.search_analytics_query_page`;
    // Digests barely compress, so this page stays far past the 2704-byte
    // B-tree row limit once stored.
    await database.query(
      `UPDATE ${gscTable}
SET page = 'https://example.test/' || (
  SELECT string_agg(md5(step::text), '') FROM generate_series(1, 200) AS step
)
WHERE ctid = (SELECT min(ctid) FROM ${gscTable})`
    );
    await publish();
    await database.refreshReportingViews();
    const { rows } = await database.query(
      `SELECT max(length(page))::int AS longest FROM ${reporting}.gsc_query_page_daily`
    );
    expect(Number(rows[0]?.longest)).toBeGreaterThan(6000);
    await expect(differences("gsc_query_page_daily")).resolves.toMatchObject({
      only_table: 0,
      only_view: 0,
    });
  });

  it("records each connection's latest run the publish saw finish", async () => {
    await publish();
    const { rows: expected } = await database.query(
      `SELECT jsonb_object_agg(connection_id, finished_at) AS runs
FROM (
  SELECT connection_id, max(finished_at) AS finished_at
  FROM ads_sync.sync_runs
  WHERE client_key = $1 AND finished_at IS NOT NULL
  GROUP BY connection_id
) AS latest`,
      [CLIENT_KEY]
    );
    const { rows } = await database.queryAsReportingReader(
      "SELECT finished_runs AS runs FROM publish_state"
    );
    expect(Object.keys(expected[0]?.runs ?? {}).length).toBeGreaterThan(0);
    expect(rows[0]?.runs).toStrictEqual(expected[0]?.runs);
  });

  it("leaves out a run that commits while a publish copies the tables", async () => {
    // Every statement of a publish reads a fresh snapshot, so a run can
    // commit between two of them. A trigger stands in for that run: while the
    // publish copies the Search Console table, the connection's next run
    // finishes. Its rows are not in the copy, so the marker must not name it.
    const { rows: connection } = await database.query(
      `SELECT run.connection_id AS id
FROM ads_sync.sync_runs AS run
JOIN ads_sync.sync_connections AS connection ON connection.id = run.connection_id
WHERE run.client_key = $1 AND connection.provider = 'google_search_console'
  AND run.finished_at IS NOT NULL
LIMIT 1`,
      [CLIENT_KEY]
    );
    const connectionId = String(connection[0]?.id);
    await database.query(`CREATE FUNCTION ${source}.finish_a_run_midway()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $finish$
BEGIN
  INSERT INTO ads_sync.sync_runs
  SELECT (jsonb_populate_record(
    NULL::ads_sync.sync_runs,
    to_jsonb(run) || jsonb_build_object(
      'id', run.id || '-midway',
      'finished_at', clock_timestamp() + interval '1 hour'
    )
  )).*
  FROM ads_sync.sync_runs AS run
  WHERE run.connection_id = '${connectionId}' AND run.finished_at IS NOT NULL
  ORDER BY run.finished_at DESC
  LIMIT 1
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END;
$finish$`);
    await database.query(`CREATE TRIGGER finish_a_run_midway
AFTER INSERT ON ${reporting}.gsc_query_page_daily
FOR EACH STATEMENT EXECUTE FUNCTION ${source}.finish_a_run_midway();`);
    // A run that finished before the publish began, so it copies the table.
    await finishRun("google_search_console_default");
    try {
      await publish();
    } finally {
      await database.query(
        `DROP TRIGGER finish_a_run_midway ON ${reporting}.gsc_query_page_daily`
      );
      await database.query(`DROP FUNCTION ${source}.finish_a_run_midway()`);
    }
    const { rows: midway } = await database.query(
      "SELECT finished_at FROM ads_sync.sync_runs WHERE id LIKE '%-midway'"
    );
    expect(midway).toHaveLength(1);
    const { rows } = await database.query(
      `SELECT finished_runs ->> $1 AS finished FROM ${reporting}.publish_state`,
      [connectionId]
    );
    const marked = new Date(String(rows[0]?.finished)).getTime();
    expect(marked).toBeLessThan(
      new Date(String(midway[0]?.finished_at)).getTime()
    );
    await database.query(
      "DELETE FROM ads_sync.sync_runs WHERE id LIKE '%-midway'"
    );
    await publish();
  });

  it("lets the reader read the tables and nothing that computes them", async () => {
    const { rows } = await database.queryAsReportingReader(
      "SELECT count(*)::int AS rows FROM ads_campaign_daily"
    );
    expect(Number(rows[0]?.rows)).toBeGreaterThan(0);
    await expect(
      database.queryAsReportingReader(
        `SELECT count(*) FROM ${source}.ads_campaign_daily`
      )
    ).rejects.toThrow(/permission denied for schema/u);
    await expect(
      asRole(READER, () =>
        database.query(
          `SELECT ${reporting}.${TENANT_REPORTING_PUBLISH_FUNCTION}()`
        )
      )
    ).rejects.toThrow(/permission denied for function/u);
  });

  it("identifies the computing view's definition to a reader who cannot reach it", async () => {
    const query = tenantGscQueryPageDailyIdentityQuery({
      clientKey: CLIENT_KEY,
      endDate: "2026-12-01",
      property: "sc-domain:example.test",
      searchType: "web",
      startDate: "2026-01-01",
    });
    const { rows } = await database.queryAsReportingReader(query.sql, [
      ...query.parameters,
    ]);
    // A definition prints relative to the search path, so the owner's read
    // takes the reader's.
    await database.query("SELECT set_config('search_path', $1, false)", [
      reporting,
    ]);
    const { rows: expected } = await database.query(
      `SELECT md5(pg_get_viewdef('${source}.gsc_query_page_daily'::regclass, true)) AS view_hash`
    );
    await database.query("RESET search_path");
    expect(rows[0]?.view_hash).toBe(expected[0]?.view_hash);
    // An empty definition hashes to this; the published table has none.
    expect(rows[0]?.view_hash).not.toBe("d41d8cd98f00b204e9800998ecf8427e");
  });

  it("lets the writer publish and read nothing it publishes", async () => {
    await expect(publish()).resolves.toBeDefined();
    await expect(
      asRole(WRITER, () =>
        database.query(`SELECT count(*) FROM ${reporting}.ads_campaign_daily`)
      )
    ).rejects.toThrow(/permission denied for table/u);
  });

  it("rebuilds in short pieces to the same rows a one-shot rebuild holds", async () => {
    const before = await Promise.all(tables.map(contents));
    const { rows } = await database.query(
      `SELECT min(date_day)::text AS first, max(date_day)::text AS last
FROM ${source}.ads_campaign_daily`
    );
    // Bounds inside the data, so every kind of piece holds rows: before the
    // first day, each short stretch, after the last day, and undated rows.
    const statements = await database.refreshReportingViewsInPieces({
      chunkDays: 2,
      days: {
        lowerBound: String(rows[0]?.first),
        upperBound: String(rows[0]?.last),
      },
    });
    expect(statements).toBeGreaterThan(tables.length);
    await expect(Promise.all(tables.map(contents))).resolves.toStrictEqual(
      before
    );
    for (const table of tables) {
      // oxlint-disable-next-line no-await-in-loop -- one session reads in order.
      await expect(differences(table)).resolves.toMatchObject({
        only_table: 0,
        only_view: 0,
      });
    }
    const { rows: indexes } = await database.query(
      `SELECT count(*)::int AS left_over FROM pg_class
WHERE relnamespace = $1::regnamespace AND relname LIKE '%__next%'`,
      [reporting]
    );
    expect(indexes).toStrictEqual([{ left_over: 0 }]);
  });

  it("replaces a legacy contract view with its table when a refresh converges the tenant", async () => {
    const before = await contents("ads_campaign_daily");
    await asRole("ads_sync_shared_migration_owner", async () => {
      await database.query(`DROP TABLE ${reporting}.ads_campaign_daily`);
      // A legacy contract view read raw rows itself; a frozen copy stands in
      // for them, so the view depends on nothing the refresh rebuilds.
      await database.query(
        `CREATE TABLE ${source}.legacy_campaign_rows AS SELECT * FROM ${source}.ads_campaign_daily`
      );
      await database.query(
        `CREATE VIEW ${reporting}.ads_campaign_daily AS SELECT * FROM ${source}.legacy_campaign_rows`
      );
    });
    await database.refreshReportingViews();
    const { rows } = await database.query(
      "SELECT relkind::text AS kind FROM pg_class WHERE oid = $1::regclass",
      [`${reporting}.ads_campaign_daily`]
    );
    expect(rows).toStrictEqual([{ kind: "r" }]);
    await expect(contents("ads_campaign_daily")).resolves.toStrictEqual(before);
    const { rows: readable } = await database.queryAsReportingReader(
      "SELECT count(*)::int AS rows FROM ads_campaign_daily"
    );
    expect(readable).toStrictEqual([{ rows: before.length }]);
  });

  it("identifies a tenant that has not converged by the view it still serves", async () => {
    const identity = tenantGscQueryPageDailyIdentityQuery({
      clientKey: CLIENT_KEY,
      endDate: "2026-12-01",
      property: "sc-domain:example.test",
      searchType: "web",
      startDate: "2026-01-01",
    });
    // Before converge the reporting schema serves the contract view itself
    // and the source schema holds no view of that name.
    await asRole("ads_sync_shared_migration_owner", async () => {
      await database.query(
        `CREATE TABLE ${source}.legacy_gsc_rows AS SELECT * FROM ${source}.gsc_query_page_daily`
      );
      await database.query(`DROP VIEW ${source}.gsc_query_page_daily`);
      await database.query(`DROP TABLE ${reporting}.gsc_query_page_daily`);
      await database.query(
        `CREATE VIEW ${reporting}.gsc_query_page_daily AS SELECT * FROM ${source}.legacy_gsc_rows`
      );
      await database.query(
        `GRANT SELECT ON ${reporting}.gsc_query_page_daily TO ${READER}`
      );
    });
    const { rows } = await database.queryAsReportingReader(identity.sql, [
      ...identity.parameters,
    ]);
    await database.query("SELECT set_config('search_path', $1, false)", [
      reporting,
    ]);
    const { rows: expected } = await database.query(
      `SELECT md5(pg_get_viewdef('${reporting}.gsc_query_page_daily'::regclass, true)) AS view_hash`
    );
    await database.query("RESET search_path");
    expect(rows[0]?.view_hash).toBe(expected[0]?.view_hash);
    expect(rows[0]?.view_hash).not.toBe("d41d8cd98f00b204e9800998ecf8427e");
  });
});
