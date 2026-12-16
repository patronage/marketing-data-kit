/**
 * Every Reporting Contract view keeps its grain across sync runs (#2898).
 *
 * A full-refresh stream appended into Direct Load keeps one copy of its list
 * per sync run, and an incremental stream writes a lookback window again on
 * every run. Neither is a duplicate a reader may see: each view states its
 * grain as a key (`ProviderReportingView.key`) and keeps the latest committed
 * row per key.
 *
 * The test replays every provider's shipped fixtures as one committed run,
 * then writes every Direct Load row again as a second committed run extracted
 * an hour later, the way a scheduled re-sync of unchanged data lands. Each
 * view must then return no key twice, return only the second run's rows, and
 * still return rows for every provider that feeds it. A provider whose view
 * reads a Direct Load table without keeping the latest committed row per key
 * fails here, and so does a provider that feeds a view but ships no fixture
 * that exercises it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { profileRelations } from "./replay-fixtures/direct-load.js";
import {
  discoverReplayFixtures,
  loadReplayFixtures,
  replayFixtureProfiles,
  shippedProvidersDirectory,
} from "./replay-fixtures/index.js";
import { CONNECTION_PROFILE_PROVIDERS } from "./sql.js";
import type { AdsSyncConnectionProfileKey } from "./sql.js";
import {
  REPORTING_CONTRACT_VIEW_KEYS,
  REPORTING_CONTRACT_VIEW_NAMES,
  REPORTING_CONTRACT_VIEWS,
} from "./sql/provider-set.js";
import type { ReportingContractViewName } from "./sql/provider-set.js";
import { startReportingDatabase } from "./test-support/reporting-database.js";
import type { ReportingDatabase } from "./test-support/reporting-database.js";

const REPORTING_SCHEMA = "ads_sync_reporting";
/** The replay loader commits generation 1; the re-sync commits this one. */
const RESYNC_GENERATION_ID = 2;
const RESYNC_SUFFIX = "-resync";
const NOW = new Date("2026-11-08T12:00:00.000Z");

const sets = discoverReplayFixtures(shippedProvidersDirectory());
const loadedProfiles = replayFixtureProfiles(sets);

/**
 * Write every row of one profile's Direct Load tables again as a second
 * committed run of the same connection, an hour after the first.
 */
const resync = async (
  database: ReportingDatabase,
  profile: AdsSyncConnectionProfileKey
) => {
  const schema = database.destinationSchema(profile);
  const provider = CONNECTION_PROFILE_PROVIDERS[profile];
  const runId = `resync-run-${profile}`;
  await database.query(
    `INSERT INTO ads_sync.sync_runs
  (id, connection_id, trigger_type, requested_providers, status, started_at, finished_at)
VALUES ($1, $2, 'scheduled', $3, 'succeeded', $4, $4)`,
    [runId, profile, JSON.stringify([provider]), NOW.toISOString()]
  );
  for (const relation of profileRelations(profile)) {
    // oxlint-disable-next-line no-await-in-loop -- one session writes in order.
    await database.query(
      `INSERT INTO ${schema}.${relation}
SELECT (jsonb_populate_record(
  NULL::${schema}.${relation},
  to_jsonb(earlier) || jsonb_build_object(
    '_airbyte_raw_id', earlier._airbyte_raw_id || '${RESYNC_SUFFIX}',
    '_airbyte_extracted_at', earlier._airbyte_extracted_at + interval '1 hour',
    '_airbyte_generation_id', ${RESYNC_GENERATION_ID}
  )
)).*
FROM ${schema}.${relation} AS earlier`
    );
    const streamRunId = `resync-stream-run-${profile}-${relation}`;
    // oxlint-disable-next-line no-await-in-loop -- evidence lands in order.
    await database.query(
      `INSERT INTO ads_sync.sync_stream_runs
  (id, run_id, connection_id, provider, stream_name, status, generation_id)
VALUES ($1, $2, $3, $4, $5, 'succeeded', $6)`,
      [streamRunId, runId, profile, provider, relation, RESYNC_GENERATION_ID]
    );
    // oxlint-disable-next-line no-await-in-loop -- evidence lands in order.
    await database.query(
      `INSERT INTO ads_sync.sync_generation_ledger
  (id, run_id, stream_run_id, connection_id, destination_schema, provider, stream_name, generation_id, sync_id, minimum_generation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0)`,
      [
        `resync-generation-${profile}-${relation}`,
        runId,
        streamRunId,
        profile,
        schema,
        provider,
        relation,
        RESYNC_GENERATION_ID,
      ]
    );
  }
};

/** The providers whose loaded fixtures feed a view. */
const feedingProviders = (view: ReportingContractViewName) => {
  const profiles = Object.keys(
    REPORTING_CONTRACT_VIEWS[view]
  ) as AdsSyncConnectionProfileKey[];
  return [
    ...new Set(
      profiles
        .filter((profile) => loadedProfiles.includes(profile))
        .map((profile) => CONNECTION_PROFILE_PROVIDERS[profile])
    ),
  ].toSorted();
};

describe("every Reporting Contract view after a second committed sync run", () => {
  let database: ReportingDatabase;
  let columnsOf: ReadonlyMap<string, ReadonlySet<string>>;

  beforeAll(async () => {
    database = await startReportingDatabase({ kind: "single-deployment" });
    await loadReplayFixtures(database, sets, { now: NOW });
    for (const profile of loadedProfiles) {
      // oxlint-disable-next-line no-await-in-loop -- one session writes in order.
      await resync(database, profile);
    }
    const { rows } = await database.query(
      `SELECT table_name, column_name
FROM information_schema.columns
WHERE table_schema = $1`,
      [REPORTING_SCHEMA]
    );
    const columns = new Map<string, Set<string>>();
    for (const row of rows) {
      const table = String(row.table_name);
      columns.set(
        table,
        (columns.get(table) ?? new Set()).add(String(row.column_name))
      );
    }
    columnsOf = columns;
  });

  afterAll(async () => {
    await database.close();
  });

  it("covers every view the contract declares", () => {
    expect(Object.keys(REPORTING_CONTRACT_VIEW_KEYS).toSorted()).toStrictEqual(
      [...REPORTING_CONTRACT_VIEW_NAMES].toSorted()
    );
  });

  it.each(REPORTING_CONTRACT_VIEW_NAMES)(
    "%s returns no key twice",
    async (view) => {
      const key = REPORTING_CONTRACT_VIEW_KEYS[view];
      expect(key.length).toBeGreaterThan(0);
      for (const column of key) {
        expect(columnsOf.get(view)).toContain(column);
      }
      const { rows } = await database.query(
        `SELECT ${key.join(", ")}, count(*)::int AS copies
FROM ${REPORTING_SCHEMA}.${view}
GROUP BY ${key.join(", ")}
HAVING count(*) > 1`
      );
      expect(rows).toStrictEqual([]);
    }
  );

  it.each(REPORTING_CONTRACT_VIEW_NAMES)(
    "%s still returns rows for every provider that feeds it",
    async (view) => {
      const providers = feedingProviders(view);
      expect(providers.length).toBeGreaterThan(0);
      // A view with no platform column is fed by one provider, named here.
      const hasPlatform = columnsOf.get(view)?.has("platform") === true;
      const platform = hasPlatform
        ? "platform"
        : `'${providers.join(", ")}'::text`;
      const { rows } = await database.query(
        `SELECT DISTINCT ${platform} AS platform FROM ${REPORTING_SCHEMA}.${view} ORDER BY 1`
      );
      expect(rows.map((row) => row.platform)).toStrictEqual(
        hasPlatform ? providers : [providers.join(", ")]
      );
    }
  );

  it.each(REPORTING_CONTRACT_VIEW_NAMES)(
    "%s keeps the later run's row for each key",
    async (view) => {
      const lineage = [...(columnsOf.get(view) ?? [])].filter((column) =>
        column.endsWith("raw_record_id")
      );
      expect(lineage.length).toBeGreaterThan(0);
      for (const column of lineage) {
        // oxlint-disable-next-line no-await-in-loop -- one small read per column.
        const { rows } = await database.query(
          `SELECT ${column} AS raw_record_id
FROM ${REPORTING_SCHEMA}.${view}
WHERE ${column} IS NOT NULL AND ${column} NOT LIKE $1`,
          [`%${RESYNC_SUFFIX}`]
        );
        expect(rows).toStrictEqual([]);
      }
    }
  );

  it("leaves the LinkedIn list tables holding one copy per run, which is why readers use the views", async () => {
    const schema = database.destinationSchema("linkedin_ads_default");
    for (const [relation, view] of [
      ["campaigns", "linkedin_campaigns"],
      ["accounts", "linkedin_accounts"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one small read per pair.
      const { rows } = await database.query(
        `SELECT
  (SELECT count(*)::int FROM ${schema}.${relation}) AS table_rows,
  (SELECT count(DISTINCT id)::int FROM ${schema}.${relation}) AS ids,
  (SELECT count(*)::int FROM ${REPORTING_SCHEMA}.${view}) AS view_rows`
      );
      const [counts] = rows;
      expect(counts?.table_rows).toBe(Number(counts?.ids) * 2);
      expect(counts?.view_rows).toBe(counts?.ids);
    }
  });
});
