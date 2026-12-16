/**
 * The tenant reporting reader reaches the Reporting Contract and nothing
 * beneath it, on a real Postgres.
 *
 * The harness creates each Direct Load table as the tenant's Airbyte writer
 * and each view as the shared owner, as a deployment does. So these reads show
 * that the views need no reader grant on an Airbyte schema (a view reads as
 * its owner), and that without one a reporting query cannot read a generation
 * the contract has not committed (ADR 0061).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startReportingDatabase } from "./test-support/reporting-database.js";
import type { ReportingDatabase } from "./test-support/reporting-database.js";

const CLIENT_KEY = "tenant-alpha";
const READER = "tenant_alpha_reporting_reader";
const STREAM = "campaign_daily_performance";

const campaignValues = (spend: number) => ({
  campaign_id: 42,
  campaign_name: "Example campaign",
  campaign_status: "ENABLED",
  customer_currency_code: "USD",
  customer_descriptive_name: "Example account",
  customer_id: 1_000_000_001,
  metrics_clicks: 12,
  metrics_conversions: 1,
  metrics_conversions_value: 30,
  metrics_cost_micros: spend * 1_000_000,
  metrics_impressions: 340,
  segments_date: "2026-11-01",
});

describe("the tenant reporting reader", () => {
  let database: ReportingDatabase;
  let finalSchema: string;

  beforeAll(async () => {
    database = await startReportingDatabase({
      clientKey: CLIENT_KEY,
      kind: "tenant",
      profiles: ["google_ads_default"],
    });
    finalSchema = database.destinationSchema("google_ads_default");
    await database.insertRows("google_ads_default", STREAM, [
      {
        extractedAt: "2026-11-02T10:00:00.000Z",
        generationId: 1,
        rawId: "raw-committed",
        values: campaignValues(10),
      },
      {
        extractedAt: "2026-11-02T12:00:00.000Z",
        generationId: 2,
        rawId: "raw-uncommitted",
        values: campaignValues(99),
      },
    ]);
    await database.recordGeneration({
      generationId: 1,
      profile: "google_ads_default",
      stream: STREAM,
    });
  });

  afterAll(async () => {
    await database.close();
  });

  it("reads committed rows through the contract view without any Airbyte grant", async () => {
    const { rows } = await database.queryAsReportingReader(
      "SELECT raw_record_id FROM ads_campaign_daily"
    );
    expect(rows).toStrictEqual([{ raw_record_id: "raw-committed" }]);
  });

  it("cannot read the Direct Load table beneath the view", async () => {
    await expect(
      database.queryAsReportingReader(
        `SELECT _airbyte_raw_id FROM ${finalSchema}.${STREAM}`
      )
    ).rejects.toThrow(/permission denied for schema/u);
  });

  it("reads tables, so no caller predicate runs beneath a view's filter", async () => {
    // A view runs a caller's predicate wherever the planner likes, and one
    // that raises an error beneath the committed-generation filter would
    // answer questions about uncommitted rows. The reader reads published
    // tables, which hold committed rows only, and the views that compute
    // them sit in a schema the reader cannot use.
    const { rows } = await database.query(
      `SELECT relkind::text AS kind, count(*)::int AS relations
FROM pg_class
WHERE relnamespace = $1::regnamespace AND relkind IN ('r', 'v')
  AND relname <> 'publish_state'
GROUP BY relkind`,
      [database.reportingSchema]
    );
    expect(rows).toStrictEqual([{ kind: "r", relations: 6 }]);
  });

  it("loses a reach an earlier provisioning gave it when the tenant converges", async () => {
    // What a tenant provisioned before this rule holds: schema usage from the
    // owner and table select from the writer's default privileges.
    await database.query(`GRANT USAGE ON SCHEMA ${finalSchema} TO ${READER}`);
    await database.query(
      `GRANT SELECT ON ALL TABLES IN SCHEMA ${finalSchema} TO ${READER}`
    );
    const leaked = await database.queryAsReportingReader(
      `SELECT _airbyte_raw_id FROM ${finalSchema}.${STREAM} ORDER BY 1`
    );
    expect(leaked.rows).toHaveLength(2);

    await database.refreshReportingViews();

    await expect(
      database.queryAsReportingReader(
        `SELECT _airbyte_raw_id FROM ${finalSchema}.${STREAM}`
      )
    ).rejects.toThrow(/permission denied for schema/u);
    const { rows } = await database.queryAsReportingReader(
      "SELECT raw_record_id FROM ads_campaign_daily"
    );
    expect(rows).toStrictEqual([{ raw_record_id: "raw-committed" }]);
  });
});
