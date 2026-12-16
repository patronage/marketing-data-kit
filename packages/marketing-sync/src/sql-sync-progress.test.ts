/**
 * Proofs for the cross-client progress view and committed progress (#2353).
 *
 * These read the emitted DDL; the shape of the grants and the columns is the
 * contract. The live boundary is proven against Postgres in the PR evidence.
 */
import { describe, expect, it } from "vitest";

import {
  controlSchemaSql,
  SYNC_PROGRESS_SOURCE_TABLES,
  SYNC_PROGRESS_VIEW_OWNER,
  syncProgressViewSql,
} from "./sql.js";

const READER = "ads_sync_progress_reader";
const viewSql = syncProgressViewSql(READER);
const viewBody = viewSql.slice(
  viewSql.indexOf("CREATE VIEW"),
  viewSql.indexOf("ALTER VIEW")
);

describe("committed progress", () => {
  it("counts only succeeded forward runs that wrote a state commit", () => {
    const fn = controlSchemaSql.slice(
      controlSchemaSql.indexOf("FUNCTION ads_sync.committed_through"),
      controlSchemaSql.indexOf("$committed_through$;")
    );
    expect(fn).toContain("run.status = 'succeeded'");
    expect(fn).toContain("run.backfill_plan_id IS NULL");
    expect(fn).toContain(
      "run.trigger_type NOT IN ('attended_backfill', 'backfill')"
    );
    expect(fn).toMatch(
      /EXISTS \([\s\S]*sync_state_commits[\s\S]*run_id = run\.id/u
    );
    expect(fn).toContain("SECURITY INVOKER");
  });

  it("reads the same rule in the view as in the function", () => {
    expect(viewBody).toContain("AND run.backfill_plan_id IS NULL");
    expect(viewBody).not.toContain("ads_sync.committed_through(");
  });
});

describe(syncProgressViewSql, () => {
  it("states no secret, state, or ad data column", () => {
    for (const column of [
      "state_json",
      "source_identity",
      "source_config",
      "workflow_params ->",
      "catalog_json",
      "error_message",
    ]) {
      expect(viewBody).not.toContain(column);
    }
  });

  it("states the credential pin as a name and a version only", () => {
    // Loop holds the pin against the tenant's provider account before it
    // routes a report to the warehouse.
    expect(viewBody).toContain("connection.credential_ref_name,");
    expect(viewBody).toContain("connection.credential_ref_version,");
  });

  it("grants the reader the view and no control table", () => {
    expect(viewSql).toContain(
      `GRANT SELECT ON ads_sync.sync_progress TO "${READER}";`
    );
    expect(viewSql).not.toMatch(
      new RegExp(`ON TABLE ads_sync\\.\\w+ TO "${READER}"`, "u")
    );
  });

  it("lets only the no-login owner read every tenant's source rows", () => {
    for (const table of SYNC_PROGRESS_SOURCE_TABLES) {
      expect(viewSql).toContain(
        `CREATE POLICY ads_sync_progress_rows ON ads_sync.${table}\n  FOR SELECT TO "${SYNC_PROGRESS_VIEW_OWNER}" USING (true);`
      );
    }
    expect(viewSql).toContain(
      `CREATE ROLE "${SYNC_PROGRESS_VIEW_OWNER}" NOLOGIN;`
    );
    expect(viewSql).toContain(
      `ALTER VIEW ads_sync.sync_progress OWNER TO "${SYNC_PROGRESS_VIEW_OWNER}";`
    );
  });

  it("refuses a reader that is not a Postgres identifier", () => {
    expect(() => syncProgressViewSql('reader"; DROP')).toThrow(/identifier/u);
  });
});
