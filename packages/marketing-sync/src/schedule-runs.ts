/**
 * Run-row statements every Ads Sync scheduler shares.
 *
 * Liveness, the orphan sweep, and the stale-window finish read and write the
 * package control tables (`sync_runs`, `sync_stream_runs`,
 * `sync_stream_leases`), so the Reference Deployment and the hosted runtime
 * run the same SQL. Where a store keeps committed progress is its own
 * concern.
 */
import { releaseRunLeases } from "./run-control.js";
import type { ControlSql } from "./run-control.js";

const ORPHANED_RUN_MESSAGE =
  "Run lost its executor before it finalized; failed closed by the next tick";
const STALE_WINDOW_MESSAGE =
  "Committed watermark moved after the run was planned; the plan-time window is stale";

/**
 * Fails closed the runs of a connection that are still `queued` or `running`,
 * started before `startedBefore`, and hold no unexpired stream lease. Then it
 * releases the (expired) leases of each orphan through the seam so the next
 * tick can acquire the lease at once.
 *
 * Liveness comes from the lease, not from age: a run whose lease is still
 * valid is a live run and is never swept, whatever its age. Age only bounds
 * runs that hold no lease at all (`queued` runs whose executor never started
 * them).
 */
export async function failOrphanedRuns(
  sql: ControlSql,
  input: { connectionId: string; runId?: string; startedBefore: Date }
): Promise<{ runIds: string[] }> {
  // Scalar parameters only: the Worker client runs with `fetch_types: false`,
  // so postgres.js cannot serialize array parameters.
  const runId = input.runId ?? null;
  const rows = await sql<{ id: string }[]>`
    UPDATE ads_sync.sync_runs AS r
    SET
      status = 'failed',
      finished_at = now(),
      error_type = 'orphaned',
      error_message = ${ORPHANED_RUN_MESSAGE}
    WHERE r.connection_id = ${input.connectionId}
      AND r.status IN ('queued', 'running')
      AND r.started_at < ${input.startedBefore}
      AND (${runId}::text IS NULL OR r.id = ${runId}::text)
      AND NOT EXISTS (
        SELECT 1
        FROM ads_sync.sync_stream_leases AS lease
        WHERE lease.run_id = r.id
          AND lease.expires_at > now()
      )
    RETURNING r.id
  `;
  const runIds = rows.map((row) => row.id);
  // oxlint-disable no-await-in-loop, react-doctor/async-await-in-loop -- releases are ordered per run on one client
  for (const id of runIds) {
    await releaseRunLeases(sql, id);
  }
  // oxlint-enable no-await-in-loop, react-doctor/async-await-in-loop
  return { runIds };
}

/** What `failInterruptedRun` did to one run and its stream leases. */
export interface InterruptedRunOutcome {
  failed: boolean;
  /** Unexpired leases left in place for a write that may still be running. */
  heldLeases: { expiresAt: Date; leaseKey: string }[];
  releasedLeases: string[];
}

const INTERRUPTED_RUN_MESSAGE =
  "Run executor was interrupted before it finalized; failed closed by the dispatcher retry";

/**
 * Fails closed one run whose executor is known to be gone. The dispatcher
 * calls this on an alarm retry: the platform never runs two alarms of one
 * Durable Object at once, so the earlier attempt's JavaScript is dead.
 *
 * The connector Containers that attempt started are not proven dead: the
 * wrapper runs the connector as a subprocess that finishes on its own, so a
 * destination write may still be committing rows. An unexpired lease is
 * therefore left in place; only an expired lease is released. The lease TTL
 * (two hours) outlives the wrapper's write budget, which the wrapper caps at
 * one hour, so the next tick acquires the key only after the orphaned write
 * has ended one way or the other.
 *
 * Until then every run of the connection fails on the held lease.
 * `heldLeases` names each kept lease and its expiry so the caller can say so.
 */
export async function failInterruptedRun(
  sql: ControlSql,
  input: { connectionId: string; runId: string }
): Promise<InterruptedRunOutcome> {
  // oxlint-disable-next-line react-doctor/async-parallel -- the run is terminal first, then its stream rows, then the expired lease
  const rows = await sql<{ id: string }[]>`
    UPDATE ads_sync.sync_runs
    SET
      status = 'failed',
      finished_at = now(),
      error_type = 'orphaned',
      error_message = ${INTERRUPTED_RUN_MESSAGE}
    WHERE connection_id = ${input.connectionId}
      AND id = ${input.runId}
      AND status IN ('queued', 'running')
    RETURNING id
  `;
  // oxlint-disable-next-line react-doctor/server-sequential-independent-await -- ordered after the run row
  await sql`
    UPDATE ads_sync.sync_stream_runs
    SET
      status = 'failed',
      finished_at = COALESCE(finished_at, now()),
      error_type = COALESCE(error_type, 'orphaned'),
      error_message = COALESCE(error_message, ${INTERRUPTED_RUN_MESSAGE})
    WHERE run_id = ${input.runId}
      AND status = 'running'
  `;
  const released = await sql<{ lease_key: string }[]>`
    DELETE FROM ads_sync.sync_stream_leases
    WHERE run_id = ${input.runId}
      AND expires_at <= now()
    RETURNING lease_key
  `;
  // The Worker client may hand back a timestamp as text.
  // oxlint-disable-next-line react-doctor/server-sequential-independent-await -- read after the expired leases are gone
  const held = await sql<{ expires_at: Date | string; lease_key: string }[]>`
    SELECT lease_key, expires_at
    FROM ads_sync.sync_stream_leases
    WHERE run_id = ${input.runId}
      AND expires_at > now()
  `;
  return {
    failed: rows.length > 0,
    heldLeases: held.map((row) => ({
      expiresAt: new Date(row.expires_at),
      leaseKey: row.lease_key,
    })),
    releasedLeases: released.map((row) => row.lease_key),
  };
}

/** The `queued` or `running` run of a connection, if one exists. */
export async function findActiveRun(
  sql: ControlSql,
  connectionId: string
): Promise<{ runId: string; status: "queued" | "running" } | null> {
  const rows = await sql<{ id: string; status: "queued" | "running" }[]>`
    SELECT id, status
    FROM ads_sync.sync_runs
    WHERE connection_id = ${connectionId}
      AND status IN ('queued', 'running')
    ORDER BY started_at DESC
    LIMIT 1
  `;
  const [row] = rows;
  return row ? { runId: row.id, status: row.status } : null;
}

/**
 * Finishes a still-`queued` run whose plan-time window went stale before it
 * executed. The run ends as `no_new_final_data`, the same first-class result
 * a tick records when the horizon has not moved.
 */
export async function markRunStale(sql: ControlSql, runId: string) {
  await sql`
    UPDATE ads_sync.sync_runs
    SET
      status = 'no_new_final_data',
      finished_at = now(),
      error_type = 'stale_window',
      error_message = ${STALE_WINDOW_MESSAGE}
    WHERE id = ${runId}
      AND status = 'queued'
  `;
}
