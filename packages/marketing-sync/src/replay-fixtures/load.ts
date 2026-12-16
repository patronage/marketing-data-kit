/**
 * Loads replay fixtures into a database the way a Qualified Run would leave
 * it: Direct Load rows in each profile's schema, and committed-run evidence
 * in the control ledger, so the committed-generation views (ADR 0061) expose
 * them.
 *
 * Every fact comes from the package. A fixture stream lands in the profile of
 * its provider whose views read it. One Sync Connection per profile holds one
 * succeeded run whose window is the span of days the views then show.
 *
 * Where the rows land is the target's. A single deployment uses each
 * profile's fixed schema and names a connection by its profile key. A tenant
 * of the shared warehouse uses its own Direct Load schemas and reporting
 * schema, and its control rows carry the tenant in every id, because the
 * control schema is shared and its ids are keys across every tenant.
 */
import { providerManifest } from "../providers.js";
import {
  CONNECTION_PROFILE_PROVIDERS,
  controlSchemaSql,
  REPORTING_CONTRACT_VIEWS,
  reportingViewSql,
} from "../sql.js";
import type { AdsSyncConnectionProfileKey } from "../sql.js";
import { reportingContract } from "../sql/provider-set.js";
import {
  directLoadColumns,
  directLoadTableSql,
  profileRelations,
} from "./direct-load.js";
import type { DirectLoadColumn } from "./direct-load.js";
import type { ReplayFixtureSet } from "./fixtures.js";

/** The one statement-at-a-time query surface the loader needs. */
export interface ReplayDatabase {
  query: (
    text: string,
    parameters?: readonly unknown[]
  ) => Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/** Where replayed rows and their evidence land. */
export interface ReplayTarget {
  /** The Direct Load schema one profile's rows land in. */
  readonly destinationSchema: (profile: AdsSyncConnectionProfileKey) => string;
  /** Put in front of every control-row id, so two targets never share a key. */
  readonly idPrefix: string;
  /**
   * The statement that publishes committed rows into the contract tables,
   * where the target has them. A tenant's run publishes after it commits; a
   * single deployment reads its views directly.
   */
  readonly publishSql?: string;
  /** The schema the Reporting Contract views are read from. */
  readonly reportingSchema: string;
}

const PROFILES = Object.keys(
  reportingContract.singleDeploymentSchemas
) as AdsSyncConnectionProfileKey[];

const singleDeploymentSchema = (profile: AdsSyncConnectionProfileKey) =>
  reportingContract.singleDeploymentSchemas[profile];

/** A one-off deployment: fixed schemas, ids as they always were. */
const singleDeploymentReplayTarget: ReplayTarget = {
  destinationSchema: singleDeploymentSchema,
  idPrefix: "",
  reportingSchema: "ads_sync_reporting",
};

/** The generation every replayed row and its ledger entry share. */
const REPLAY_GENERATION_ID = 1;

/**
 * The DDL a fresh single-deployment database needs, in a deployment's order:
 * control schema, destination schemas, the tables Direct Load creates, then
 * the views, which bind to the tables that exist when they are created.
 */
export function replayDatabaseSchemaSql(): readonly string[] {
  return [
    controlSchemaSql,
    ...PROFILES.map(
      (profile) =>
        `CREATE SCHEMA IF NOT EXISTS ${singleDeploymentSchema(profile)};`
    ),
    ...PROFILES.flatMap((profile) =>
      profileRelations(profile).map((relation) =>
        directLoadTableSql(singleDeploymentSchema(profile), profile, relation)
      )
    ),
    reportingViewSql,
  ];
}

/** The profile of `provider` whose views read `stream`. */
function profileOf(provider: string, stream: string) {
  const profile = PROFILES.find(
    (candidate) =>
      CONNECTION_PROFILE_PROVIDERS[candidate] === provider &&
      profileRelations(candidate).includes(stream)
  );
  if (profile === undefined) {
    throw new Error(
      `No Reporting Contract view reads the ${provider} stream ${stream}, so the demo has nowhere to load it`
    );
  }
  return profile;
}

/**
 * A field's parameter. A `jsonb` column takes every value as JSON text, as
 * Direct Load stores it, so a string stays a JSON string; other columns take
 * the value as it is.
 */
const parameterValue = (value: unknown, column: DirectLoadColumn) =>
  column.type === "jsonb" && value !== null ? JSON.stringify(value) : value;

async function insertRecords(
  database: ReplayDatabase,
  target: ReplayTarget,
  profile: AdsSyncConnectionProfileKey,
  { records, stream }: ReplayFixtureSet["streams"][number]
) {
  const schema = target.destinationSchema(profile);
  const columns = directLoadColumns(profile, stream);
  for (const [index, { data, emittedAt }] of records.entries()) {
    // The reader has checked that every field is a catalog property.
    const fields = Object.keys(data).flatMap((field) => {
      const column = columns.get(field);
      return column === undefined ? [] : [{ column, field }];
    });
    const names = [
      "_airbyte_raw_id",
      "_airbyte_extracted_at",
      "_airbyte_meta",
      "_airbyte_generation_id",
      ...fields.map(({ column }) => `"${column.name}"`),
    ];
    const values = [
      `replay-${schema}-${stream}-${index + 1}`,
      new Date(emittedAt).toISOString(),
      "{}",
      REPLAY_GENERATION_ID,
      ...fields.map(({ column, field }) => parameterValue(data[field], column)),
    ];
    // oxlint-disable-next-line no-await-in-loop -- rows land in file order.
    await database.query(
      `INSERT INTO ${schema}.${stream} (${names.join(", ")})
VALUES (${values.map((_, position) => `$${position + 1}`).join(", ")})`,
      values
    );
  }
}

/** The connection, its one succeeded run, and the run's window placeholder. */
async function recordConnection(
  database: ReplayDatabase,
  target: ReplayTarget,
  profile: AdsSyncConnectionProfileKey,
  streams: readonly string[],
  finishedAt: Date
) {
  const provider = CONNECTION_PROFILE_PROVIDERS[profile];
  const manifest = providerManifest(provider);
  const [primaryStream = ""] = streams;
  const connectionId = `${target.idPrefix}${profile}`;
  // The timestamps are stated, not left to `now()`, so two loads with the
  // same inputs leave the same rows.
  await database.query(
    `INSERT INTO ads_sync.sync_connections
  (id, provider, display_name, stream_name, selected_streams, airbyte_schema, status, reporting_enabled, created_at, updated_at)
VALUES ($1, $2, $3, $4, $5, $6, 'enabled', $7, $8, $8)`,
    [
      connectionId,
      provider,
      manifest.displayName,
      primaryStream,
      JSON.stringify(streams),
      target.destinationSchema(profile),
      // A deployment has one reporting connection per provider: the one
      // that syncs the manifest's primary stream.
      streams.includes(manifest.streams.primaryStream),
      finishedAt.toISOString(),
    ]
  );
  await database.query(
    `INSERT INTO ads_sync.sync_runs
  (id, connection_id, trigger_type, requested_providers, status, started_at, finished_at)
VALUES ($1, $2, 'scheduled', $3, 'succeeded', $4, $4)`,
    [
      `${target.idPrefix}replay-run-${profile}`,
      connectionId,
      JSON.stringify([provider]),
      finishedAt.toISOString(),
    ]
  );
}

/** A succeeded stream run, its generation, and its state commit. */
async function recordStream(
  database: ReplayDatabase,
  target: ReplayTarget,
  profile: AdsSyncConnectionProfileKey,
  stream: string,
  records: number
) {
  const provider = CONNECTION_PROFILE_PROVIDERS[profile];
  const { idPrefix } = target;
  const connectionId = `${idPrefix}${profile}`;
  const runId = `${idPrefix}replay-run-${profile}`;
  const streamRunId = `${idPrefix}replay-stream-run-${profile}-${stream}`;
  await database.query(
    `INSERT INTO ads_sync.sync_stream_runs
  (id, run_id, connection_id, provider, stream_name, status, source_record_count, generation_id)
VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7)`,
    [
      streamRunId,
      runId,
      connectionId,
      provider,
      stream,
      records,
      REPLAY_GENERATION_ID,
    ]
  );
  await database.query(
    `INSERT INTO ads_sync.sync_generation_ledger
  (id, run_id, stream_run_id, connection_id, destination_schema, provider, stream_name, generation_id, sync_id, minimum_generation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0)`,
    [
      `${idPrefix}replay-generation-${profile}-${stream}`,
      runId,
      streamRunId,
      connectionId,
      target.destinationSchema(profile),
      provider,
      stream,
      REPLAY_GENERATION_ID,
    ]
  );
  await database.query(
    `INSERT INTO ads_sync.sync_state_commits
  (id, run_id, stream_run_id, connection_id, provider, stream_name, state_json)
VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [
      `${idPrefix}replay-state-${profile}-${stream}`,
      runId,
      streamRunId,
      connectionId,
      provider,
      stream,
    ]
  );
}

/** Views that carry a day and name the Direct Load relation of each row. */
async function datedViews(database: ReplayDatabase, target: ReplayTarget) {
  const { rows } = await database.query(
    `SELECT table_name
FROM information_schema.columns
WHERE table_schema = $1
  AND column_name IN ('date_day', 'source_table')
GROUP BY table_name
HAVING count(*) = 2`,
    [target.reportingSchema]
  );
  return new Set(rows.map((row) => String(row.table_name)));
}

/**
 * The first and last day the views show for these profiles, read back
 * through the views, so the run window covers exactly what reporting serves.
 */
async function shownDays(
  database: ReplayDatabase,
  target: ReplayTarget,
  profiles: readonly AdsSyncConnectionProfileKey[],
  dated: ReadonlySet<string>
) {
  let first: string | undefined;
  let last: string | undefined;
  for (const profile of profiles) {
    for (const [view, sources] of Object.entries(REPORTING_CONTRACT_VIEWS)) {
      if (!dated.has(view) || !Object.hasOwn(sources, profile)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one small read per view.
      const { rows } = await database.query(
        `SELECT min(date_day)::text AS first_day, max(date_day)::text AS last_day
FROM ${target.reportingSchema}.${view}
WHERE split_part(source_table, '.', 1) = $1`,
        [target.destinationSchema(profile)]
      );
      const [row] = rows;
      const firstDay = row?.first_day;
      const lastDay = row?.last_day;
      if (
        typeof firstDay === "string" &&
        (first === undefined || firstDay < first)
      ) {
        first = firstDay;
      }
      if (
        typeof lastDay === "string" &&
        (last === undefined || lastDay > last)
      ) {
        last = lastDay;
      }
    }
  }
  return first === undefined || last === undefined
    ? undefined
    : { first, last };
}

/** The profiles the sets fill, in the order they load. */
export function replayFixtureProfiles(sets: readonly ReplayFixtureSet[]) {
  const profiles = new Set<AdsSyncConnectionProfileKey>();
  for (const { provider, streams } of sets) {
    for (const { stream } of streams) {
      profiles.add(profileOf(provider, stream));
    }
  }
  return [...profiles];
}

/**
 * Loads every set and records its evidence. A provider's runs share one
 * window: the days its views show, so a profile that feeds no dated view,
 * such as an ad-metadata profile, is committed through the same day as the
 * performance data beside it. The target is a single deployment unless one
 * is given.
 */
export async function loadReplayFixtures(
  database: ReplayDatabase,
  sets: readonly ReplayFixtureSet[],
  options: { readonly now: Date; readonly target?: ReplayTarget }
): Promise<void> {
  const target = options.target ?? singleDeploymentReplayTarget;
  const loaded = new Map<string, AdsSyncConnectionProfileKey[]>();
  for (const { provider, streams } of sets) {
    const byProfile = new Map<
      AdsSyncConnectionProfileKey,
      ReplayFixtureSet["streams"][number][]
    >();
    for (const stream of streams) {
      const profile = profileOf(provider, stream.stream);
      byProfile.set(profile, [...(byProfile.get(profile) ?? []), stream]);
    }
    for (const [profile, profileStreams] of byProfile) {
      // oxlint-disable-next-line no-await-in-loop -- evidence lands in order.
      await recordConnection(
        database,
        target,
        profile,
        profileStreams.map(({ stream }) => stream),
        options.now
      );
      for (const stream of profileStreams) {
        // oxlint-disable-next-line no-await-in-loop -- rows land in order.
        await insertRecords(database, target, profile, stream);
        // oxlint-disable-next-line no-await-in-loop -- evidence lands in order.
        await recordStream(
          database,
          target,
          profile,
          stream.stream,
          stream.records.length
        );
      }
    }
    loaded.set(provider, [...byProfile.keys()]);
  }

  if (target.publishSql !== undefined) {
    await database.query(target.publishSql);
  }
  const dated = await datedViews(database, target);
  for (const [provider, profiles] of loaded) {
    // oxlint-disable-next-line no-await-in-loop -- one window per provider.
    const days = await shownDays(database, target, profiles, dated);
    if (days === undefined) {
      throw new Error(
        `The ${provider} replay fixtures show no dated rows in any Reporting Contract view`
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- one update per provider.
    await database.query(
      `UPDATE ads_sync.sync_runs
SET window_start = $1::date::timestamp AT TIME ZONE 'UTC',
  window_end = ($2::date + 1)::timestamp AT TIME ZONE 'UTC'
WHERE connection_id IN (SELECT jsonb_array_elements_text($3::jsonb))`,
      [
        days.first,
        days.last,
        JSON.stringify(
          profiles.map((profile) => `${target.idPrefix}${profile}`)
        ),
      ]
    );
  }
}
