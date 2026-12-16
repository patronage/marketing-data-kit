import { describe, expect, it } from "vitest";

import {
  backfillPlanPath,
  ConnectionContractError,
  connectionControlPath,
  parseBackfillPlanRequest,
  parseConnectionChangeRequest,
  parseSyncProgressRow,
} from "./connection-control.js";

const CLIENT_KEY = "tenant-alpha";

describe(parseConnectionChangeRequest, () => {
  it("reads an enrollment that pins a credential ref", () => {
    expect(
      parseConnectionChangeRequest({
        action: "enroll",
        clientKey: CLIENT_KEY,
        credentialRef: { name: "client_tenant_alpha__key__v2", version: "2" },
        property: "service_account_key_json",
        provider: "google_search_console",
      })
    ).toMatchObject({ action: "enroll", credentialRef: { version: "2" } });
  });

  it("refuses an enrollment without a credential pin", () => {
    expect(() =>
      parseConnectionChangeRequest({
        action: "enroll",
        clientKey: CLIENT_KEY,
        property: "service_account_key_json",
        provider: "google_search_console",
      })
    ).toThrow(ConnectionContractError);
  });

  it("requires the reviewed version when checking a connection", () => {
    expect(
      parseConnectionChangeRequest({
        action: "check_now",
        clientKey: CLIENT_KEY,
        expectedVersion: 1,
      })
    ).toStrictEqual({
      action: "check_now",
      clientKey: CLIENT_KEY,
      expectedVersion: 1,
    });
    expect(() =>
      parseConnectionChangeRequest({
        action: "check_now",
        clientKey: CLIENT_KEY,
      })
    ).toThrow(ConnectionContractError);
  });

  it("refuses a request that states no valid Client Key", () => {
    expect(() =>
      parseConnectionChangeRequest({ action: "pause", clientKey: "Tenant A" })
    ).toThrow(/Client Key/u);
  });

  it("refuses an unknown action", () => {
    expect(() =>
      parseConnectionChangeRequest({ action: "delete", clientKey: CLIENT_KEY })
    ).toThrow(ConnectionContractError);
  });
});

describe(parseBackfillPlanRequest, () => {
  it("reads a window of real calendar dates", () => {
    expect(
      parseBackfillPlanRequest({
        clientKey: CLIENT_KEY,
        expectedVersion: 1,
        windowEnd: "2026-10-01",
        windowStart: "2026-07-03",
      })
    ).toMatchObject({ windowStart: "2026-07-03" });
  });

  it("refuses a window that ends before it starts or names no real date", () => {
    expect(() =>
      parseBackfillPlanRequest({
        clientKey: CLIENT_KEY,
        expectedVersion: 1,
        windowEnd: "2026-07-03",
        windowStart: "2026-10-01",
      })
    ).toThrow(/ends after it starts/u);
    expect(() =>
      parseBackfillPlanRequest({
        clientKey: CLIENT_KEY,
        expectedVersion: 1,
        windowEnd: "2026-02-30",
        windowStart: "2026-01-01",
      })
    ).toThrow(/calendar date/u);
  });
});

describe(parseSyncProgressRow, () => {
  it("normalizes timestamps and counts from a Postgres row", () => {
    const row = parseSyncProgressRow({
      backfill_covered_back_to: null,
      backfill_last_error_type: null,
      backfill_plan_id: null,
      backfill_status: null,
      backfill_stop_reason: null,
      backfill_window_end: null,
      backfill_window_start: null,
      backfill_windows_done: "0",
      backfill_windows_total: null,
      client_key: CLIENT_KEY,
      committed_through: new Date("2026-10-25T00:00:00.000Z"),
      connection_id: "google_ads_default",
      connection_status: "enabled",
      connection_version: 3,
      consecutive_failures: 1,
      covered_from: "2026-09-01T00:00:00Z",
      credential_ref_name: "client_tenant_alpha__developer_token__v1",
      credential_ref_version: "1",
      destination_schema: "t_tenant_alpha__airbyte_google_ads",
      enabled: true,
      latest_run_error_type: "credential_error",
      latest_run_finished_at: "2026-10-27T09:20:00Z",
      latest_run_id: "run-1",
      latest_run_started_at: "2026-10-27T09:00:00Z",
      latest_run_status: "failed",
      next_run_at: "2026-10-27T10:20:00Z",
      property: "developer_token",
      provider: "google_ads",
    });
    expect(row.committed_through).toBe("2026-10-25T00:00:00.000Z");
    expect(row.backfill_windows_done).toBe(0);
    expect(row.latest_run_error_type).toBe("credential_error");
  });
});

describe(connectionControlPath, () => {
  it("encodes the connection id into both routes", () => {
    expect(connectionControlPath("a/b")).toBe("/connections/a%2Fb");
    expect(backfillPlanPath("gsc")).toBe("/connections/gsc/backfill-plans");
  });
});
