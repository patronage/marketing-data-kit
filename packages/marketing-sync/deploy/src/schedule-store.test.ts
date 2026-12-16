import type { ControlSql } from "@patronage/marketing-sync/run";
import { WatermarkRegressionError } from "@patronage/marketing-sync/schedule";
import { describe, expect, it } from "vitest";

import {
  commitWatermark,
  listRuns,
  loadRun,
  loadWatermark,
  scheduleSchemaSql,
} from "./schedule-store";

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

const PLANNING_TICK_JOIN =
  /LEFT JOIN ads_sync\.sync_schedule_ticks t\s+ON t\.run_id = r\.id AND t\.result <> 'already_active'/u;

describe(listRuns, () => {
  it("joins each run to its planning tick only, so a deferred tick never duplicates a run", async () => {
    const { queries, sql } = capturingSql(() => []);

    await listRuns(sql, 20);

    const [query] = queries;
    // An `already_active` tick carries the in-flight run's id and no window;
    // joining it would list the run twice and push a real run out of the
    // limit.
    expect(query?.text).toMatch(PLANNING_TICK_JOIN);
    expect(query?.text).toContain("ORDER BY r.started_at DESC");
    expect(query?.params).toStrictEqual([20]);
  });
});

describe(loadRun, () => {
  it("answers with the run's own planning tick after an already_active poll", async () => {
    const { queries, sql } = capturingSql(() => [
      { id: "run-1", window_start: "2026-08-13T00:00:00.000Z" },
    ]);

    const row = await loadRun(sql, "run-1");

    expect(row).toStrictEqual({
      id: "run-1",
      window_start: "2026-08-13T00:00:00.000Z",
    });
    const [query] = queries;
    expect(query?.text).toMatch(PLANNING_TICK_JOIN);
    // Deterministic when a run somehow has several ticks: the first one wins.
    expect(query?.text).toMatch(
      /ORDER BY t\.created_at ASC NULLS LAST\s+LIMIT 1/u
    );
    expect(query?.params).toStrictEqual(["run-1"]);
  });

  it("returns null for an unknown run", async () => {
    const { sql } = capturingSql(() => []);

    await expect(loadRun(sql, "missing")).resolves.toBeNull();
  });
});

describe(loadWatermark, () => {
  it("normalizes the persisted timestamp and preserves a missing watermark", async () => {
    const persisted = "2026-08-13T00:00:00.000Z";
    const present = capturingSql(() => [{ watermark_end: persisted }]);
    const missing = capturingSql(() => []);

    await expect(
      loadWatermark(present.sql, "example_connection")
    ).resolves.toStrictEqual(new Date(persisted));
    await expect(
      loadWatermark(missing.sql, "example_connection")
    ).resolves.toBeNull();
  });
});

describe(commitWatermark, () => {
  const input = {
    connectionId: "example_connection",
    runId: "run-1",
    watermarkEnd: new Date("2026-08-15T00:00:00.000Z"),
  };

  it("guards the upsert so a concurrent first commit cannot move the watermark back", async () => {
    // FOR UPDATE locks nothing before the first row exists, so the guard on
    // the upsert is the only thing that serializes two first-ever commits.
    const { queries, sql } = capturingSql((text) =>
      text.includes("INSERT INTO")
        ? [{ watermark_end: input.watermarkEnd }]
        : []
    );

    await expect(commitWatermark(sql, input)).resolves.toStrictEqual({
      changed: true,
    });
    const upsert = queries.find((query) => query.text.includes("INSERT INTO"));
    expect(upsert?.text).toContain(
      "WHERE EXCLUDED.watermark_end > ads_sync.sync_watermarks.watermark_end"
    );
    expect(upsert?.text).toContain("RETURNING watermark_end");
  });

  it("treats a rejected upsert against a higher concurrent commit as a regression", async () => {
    let reads = 0;
    const { sql } = capturingSql((text) => {
      if (text.includes("INSERT INTO")) {
        return [];
      }
      reads += 1;
      // First read: no row yet. Second read: a concurrent commit landed
      // with a later watermark.
      return reads === 1
        ? []
        : [{ watermark_end: new Date("2026-08-16T00:00:00.000Z") }];
    });

    await expect(commitWatermark(sql, input)).rejects.toBeInstanceOf(
      WatermarkRegressionError
    );
  });

  it("reports no change when the concurrent commit reached the same watermark", async () => {
    let reads = 0;
    const { sql } = capturingSql((text) => {
      if (text.includes("INSERT INTO")) {
        return [];
      }
      reads += 1;
      return reads === 1 ? [] : [{ watermark_end: input.watermarkEnd }];
    });

    await expect(commitWatermark(sql, input)).resolves.toStrictEqual({
      changed: false,
    });
  });
});

describe(scheduleSchemaSql, () => {
  it("creates the watermark and tick tables beside the control schema", () => {
    expect(scheduleSchemaSql).toContain(
      "CREATE TABLE IF NOT EXISTS ads_sync.sync_watermarks"
    );
    expect(scheduleSchemaSql).toContain(
      "CREATE TABLE IF NOT EXISTS ads_sync.sync_schedule_ticks"
    );
    expect(scheduleSchemaSql).not.toMatch(/secret|token|password/iu);
  });
});
