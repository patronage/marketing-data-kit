/**
 * Names the package wrote before it was renamed from `@patronage/ads-sync`
 * (#3146). Each one is stored in a database, a Docker daemon or a deployed
 * Worker and looked up again later, so a later release must keep the old
 * spelling. The literals are repeated here on purpose: renaming the source
 * constant has to fail this test.
 */
import { describe, expect, it } from "vitest";

import { DEMO_CONTAINER, DEMO_VOLUME } from "./cli/demo/docker.js";
import { DEMO_SEED_MARKER, DEMO_TENANT_SEED_MARKER } from "./cli/demo/seed.js";
import { connectorContainerIdForStreamRun } from "./run-containers.js";
import { connectionRunAdmissionLockKey } from "./run-control.js";

describe("names written before the rename", () => {
  it("finds a demo database an earlier CLI left in Docker", () => {
    expect([DEMO_CONTAINER, DEMO_VOLUME]).toStrictEqual([
      "ads-sync-demo",
      "ads-sync-demo-data",
    ]);
  });

  it("recognizes a hosted demo an earlier CLI seeded", () => {
    expect([DEMO_SEED_MARKER, DEMO_TENANT_SEED_MARKER]).toStrictEqual([
      "Written by ads-sync demo seed: synthetic replay fixtures, not a real deployment",
      "Written by ads-sync demo seed --tenant: synthetic replay fixtures for demo tenants, not a real warehouse",
    ]);
  });

  it("shares run locks and container ids with a deployed runtime", () => {
    expect([
      connectionRunAdmissionLockKey("google_ads_default"),
      connectorContainerIdForStreamRun("google_ads", "run-1"),
    ]).toStrictEqual([
      "ads-sync-run-admission:google_ads_default",
      "ads-sync-google_ads-run-1",
    ]);
  });
});
