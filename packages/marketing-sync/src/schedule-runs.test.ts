import { describe, expect, it } from "vitest";

import type { ControlSql } from "./run-control.js";
import { failInterruptedRun, failOrphanedRuns } from "./schedule-runs.js";

interface CapturedQuery {
  params: unknown[];
  text: string;
}

/**
 * A tagged-template double that records each query's text and parameters.
 * The Worker client runs with `fetch_types: false`, so every parameter must
 * be a scalar postgres.js can bind without a type map.
 */
function capturingSql(rowsFor: (text: string) => unknown[]) {
  const queries: CapturedQuery[] = [];
  const sql = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = strings.join("$");
    queries.push({ params, text });
    return Promise.resolve(rowsFor(text));
  };
  return { queries, sql: sql as unknown as ControlSql };
}

const startedBefore = new Date("2026-08-18T05:40:00.000Z");

describe(failOrphanedRuns, () => {
  it("binds only scalar parameters and releases the leases of each orphan", async () => {
    const { queries, sql } = capturingSql((text) =>
      text.includes("error_type = 'orphaned'")
        ? [{ id: "stuck-run" }]
        : [{ id: "stuck-run", lease_key: "lease" }]
    );

    const result = await failOrphanedRuns(sql, {
      connectionId: "example_connection",
      runId: "stuck-run",
      startedBefore,
    });

    expect(result).toStrictEqual({ runIds: ["stuck-run"] });
    const [sweep, ...releases] = queries;
    expect(sweep?.text).toContain("status IN ('queued', 'running')");
    // Liveness comes from the lease: a run with an unexpired lease is never
    // swept, whatever its age.
    expect(sweep?.text).toMatch(
      /NOT EXISTS \(\s*SELECT 1\s+FROM ads_sync\.sync_stream_leases AS lease\s+WHERE lease\.run_id = r\.id\s+AND lease\.expires_at > now\(\)/u
    );
    expect(sweep?.params).toStrictEqual([
      expect.stringContaining("lost its executor"),
      "example_connection",
      startedBefore,
      "stuck-run",
      "stuck-run",
    ]);
    for (const query of queries) {
      for (const param of query.params) {
        expect(Array.isArray(param)).toBeFalsy();
      }
    }
    // releaseRunLeases: stream runs, run row, leases, all for the orphan.
    expect(releases).toHaveLength(3);
    for (const query of releases) {
      expect(query.params).toStrictEqual(["stuck-run"]);
    }
  });

  it("sweeps every stale run of the connection when no run id is given", async () => {
    const { queries, sql } = capturingSql(() => []);

    const result = await failOrphanedRuns(sql, {
      connectionId: "example_connection",
      startedBefore,
    });

    expect(result).toStrictEqual({ runIds: [] });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.params).toStrictEqual([
      expect.stringContaining("lost its executor"),
      "example_connection",
      startedBefore,
      null,
      null,
    ]);
  });
});

describe(failInterruptedRun, () => {
  it("fails the run and releases only an expired lease", async () => {
    const { queries, sql } = capturingSql((text) => {
      if (text.includes("error_type = 'orphaned'")) {
        return [{ id: "dead-run" }];
      }
      if (text.includes("DELETE FROM ads_sync.sync_stream_leases")) {
        return [{ lease_key: "expired-lease" }];
      }
      return [];
    });

    await expect(
      failInterruptedRun(sql, {
        connectionId: "example_connection",
        runId: "dead-run",
      })
    ).resolves.toStrictEqual({
      failed: true,
      heldLeases: [],
      releasedLeases: ["expired-lease"],
    });
    const [update, streams, release] = queries;
    expect(queries).toHaveLength(4);
    expect(update?.text).toContain("status IN ('queued', 'running')");
    expect(update?.params).toStrictEqual([
      expect.stringContaining("interrupted"),
      "example_connection",
      "dead-run",
    ]);
    expect(streams?.text).toContain("UPDATE ads_sync.sync_stream_runs");
    // The attempt's Containers may still be writing: an unexpired lease is
    // never released here, only one whose TTL has ended.
    expect(release?.text).toMatch(
      /DELETE FROM ads_sync\.sync_stream_leases\s+WHERE run_id = \$\s+AND expires_at <= now\(\)/u
    );
    expect(release?.params).toStrictEqual(["dead-run"]);
  });

  it("reports the unexpired lease it leaves in place", async () => {
    const expiresAt = new Date("2026-08-18T07:40:00.000Z");
    const { queries, sql } = capturingSql((text) => {
      if (text.includes("error_type = 'orphaned'")) {
        return [{ id: "dead-run" }];
      }
      if (text.includes("SELECT lease_key, expires_at")) {
        return [
          { expires_at: expiresAt.toISOString(), lease_key: "live-lease" },
        ];
      }
      return [];
    });

    await expect(
      failInterruptedRun(sql, {
        connectionId: "example_connection",
        runId: "dead-run",
      })
    ).resolves.toStrictEqual({
      failed: true,
      heldLeases: [{ expiresAt, leaseKey: "live-lease" }],
      releasedLeases: [],
    });
    const held = queries.at(-1);
    expect(held?.text).toMatch(
      /FROM ads_sync\.sync_stream_leases\s+WHERE run_id = \$\s+AND expires_at > now\(\)/u
    );
    expect(held?.params).toStrictEqual(["dead-run"]);
  });
});
