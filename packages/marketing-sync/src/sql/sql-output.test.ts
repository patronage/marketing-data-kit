/**
 * Byte pins for everything the `./sql` entry point emits.
 *
 * The reporting SQL is split into provider-owned modules (#2504). The split is
 * only safe if the text every caller runs does not move by one byte, so these
 * snapshots were committed before any of it moved. Each output lands in its
 * own file, so a reviewer reads real SQL and a later test cannot rewrite a
 * shared snapshot.
 *
 * The export surface is pinned from the module namespace: every runtime name,
 * its kind, and every non-SQL value in declaration order. Key order is part of
 * the contract (`ADS_SYNC_CONNECTION_PROFILE_KEYS` and
 * `REPORTING_CONTRACT_VIEW_NAMES` are read from it), and the snapshot
 * serializer sorts keys, so values are pinned as JSON text instead.
 *
 * Every pin is rendered for an explicit list of the three live sources,
 * through the list-taking forms, so a source joining the package moves none of
 * them (#2538). The registry-wide exports are held equal to the same forms
 * over the whole registry instead of being pinned.
 */
import { describe, expect, it } from "vitest";

import { supportedProviders } from "../providers.js";
import * as sql from "../sql.js";
import type {
  AdsSyncConnectionProfileKey,
  ReportingContractViewName,
  TenantConnectionSchemas,
  TenantDestinationPlan,
  TenantPrincipalRole,
  TenantSchemaGrant,
} from "../sql.js";
import { reportingContractFor } from "./provider-set.js";

const SNAPSHOTS = "./__snapshots__/sql-output";

const CLIENT_KEY = "tenant-alpha";
const OWNER = "ads_sync_shared_migration_owner";
const AIRBYTE_WRITER = "tenant_alpha_airbyte_writer";
const REPORTING_READER = "tenant_alpha_reporting_reader";
const RUNTIME_ROLE = "ads_sync_shared_runtime";
const PROGRESS_READER = "ads_sync_progress_reader";

/** The sources every pin is rendered for. */
const LIVE_PROVIDERS = [
  "google_ads",
  "google_search_console",
  "meta_ads",
] as const;

/** Their connection profiles, sorted by profile key. */
const PROFILES = [
  "google_ads_default",
  "google_search_console_default",
  "meta_ads_metadata",
  "meta_ads_performance",
] as const satisfies readonly AdsSyncConnectionProfileKey[];

const liveContract = reportingContractFor(LIVE_PROVIDERS);
const registryContract = reportingContractFor(supportedProviders);

/** The contract views the three live sources feed, in contract order. */
const LIVE_VIEWS = Object.keys(
  liveContract.views
) as ReportingContractViewName[];

/**
 * The `./sql` values that are a function of the provider list, and how each
 * one reads off a contract.
 */
const contractValues = (contract: typeof liveContract) => ({
  ADS_SYNC_CONNECTION_PROFILE_KEYS: Object.keys(
    contract.connectionSchemaTokens
  ),
  CONNECTION_PROFILE_PROVIDERS: contract.connectionProfileProviders,
  CONNECTION_SCHEMA_TOKENS: contract.connectionSchemaTokens,
  REPORTING_CONTRACT_VIEW_NAMES: Object.keys(contract.views),
  REPORTING_CONTRACT_VIEWS: contract.views,
  reportingViewSql: sql.reportingViewSqlFor(
    contract === liveContract ? LIVE_PROVIDERS : supportedProviders
  ),
});
type ContractValueName = keyof ReturnType<typeof contractValues>;
const LIVE_VALUES = contractValues(liveContract);
const isContractValue = (name: string): name is ContractValueName =>
  Object.hasOwn(LIVE_VALUES, name);

/** Every subset of the connection profiles, in a stable order. */
const profileSubsets = (): AdsSyncConnectionProfileKey[][] => {
  let subsets: AdsSyncConnectionProfileKey[][] = [[]];
  for (const profile of PROFILES) {
    subsets = subsets.flatMap((subset) => [subset, [...subset, profile]]);
  }
  return subsets;
};

const connectionSchemasFor = (
  profiles: readonly AdsSyncConnectionProfileKey[]
): TenantConnectionSchemas[] =>
  profiles.map((profile) => ({
    finalSchema: sql.tenantConnectionFinalSchema(CLIENT_KEY, profile),
    profile,
    rawSchema: sql.tenantConnectionRawSchema(CLIENT_KEY, profile),
  }));

const planFor = (
  profiles: readonly AdsSyncConnectionProfileKey[]
): TenantDestinationPlan => ({
  airbyteWriter: AIRBYTE_WRITER,
  connectionSchemas: connectionSchemasFor(profiles),
  controlSchema: sql.tenantControlSchema(CLIENT_KEY),
  lockKey: sql.tenantProvisioningLockKey(CLIENT_KEY),
  owner: OWNER,
  reportingReader: REPORTING_READER,
  reportingSchema: sql.tenantReportingSchema(CLIENT_KEY),
  tenantKey: CLIENT_KEY,
});

const subsetName = (profiles: readonly AdsSyncConnectionProfileKey[]) =>
  profiles.length === 0 ? "none" : profiles.join("+");

const json = (value: unknown) =>
  `${JSON.stringify(
    value,
    (_key, entry: unknown) =>
      entry instanceof RegExp ? `RegExp(${String(entry)})` : entry,
    2
  )}\n`;

const thrownMessage = (render: () => unknown) => {
  try {
    render();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "did not throw";
};

const isSqlText = (value: unknown): value is string =>
  typeof value === "string" && value.includes("\n");

/** The entry point's runtime exports, by name, in code-point order. */
const exportedValues: [string, unknown][] = Object.entries({ ...sql }).toSorted(
  ([left], [right]) => (left < right ? -1 : 1)
);

describe("the ./sql export surface", () => {
  it("exports the same runtime names, kinds, and values", async () => {
    const surface = Object.fromEntries(
      exportedValues.map(([name, exported]) => {
        const value = isContractValue(name) ? LIVE_VALUES[name] : exported;
        if (typeof value === "function") {
          return [name, `function/${value.length}`];
        }
        if (isSqlText(value)) {
          return [name, `sql text, see ${name}.sql`];
        }
        return [name, value];
      })
    );
    await expect(json(surface)).toMatchFileSnapshot(
      `${SNAPSHOTS}/export-surface.json.txt`
    );
  });

  it.each(
    exportedValues
      .filter(([, value]) => isSqlText(value))
      .map(([name, exported]): [string, unknown] => [
        name,
        isContractValue(name) ? LIVE_VALUES[name] : exported,
      ])
  )("emits the same %s text", async (name, value) => {
    await expect(value).toMatchFileSnapshot(`${SNAPSHOTS}/${name}.sql`);
  });

  it.each(Object.keys(LIVE_VALUES))(
    "derives %s from the whole registry through the list-taking forms",
    (name) => {
      const registryValues: Readonly<Record<string, unknown>> =
        contractValues(registryContract);
      const exported: Readonly<Record<string, unknown>> = sql;
      // JSON text, so key order is held too.
      expect(json(exported[name])).toBe(json(registryValues[name]));
    }
  );

  it("keeps the control schema hash every drift guard reads", () => {
    expect(sql.controlSchemaSha256).toBe(
      "c9113af8124082b4f19797ab9ccdf9b0f3dcb450de780f2a395a33a353d374e9"
    );
    expect(sql.controlSchemaMigrationInput).toBe(
      `${sql.controlSchemaSql}\n${sql.controlSchemaCatalogSnapshotSql}`
    );
  });
});

describe("control and progress renderers", () => {
  it.each([
    [
      "record-control-schema-migration",
      () => sql.recordControlSchemaMigrationSql(sql.controlSchemaSha256),
    ],
    [
      "shared-control-runtime-grants",
      () => sql.sharedControlRuntimeGrantSql(RUNTIME_ROLE),
    ],
    ["sync-progress-view", () => sql.syncProgressViewSql(PROGRESS_READER)],
  ] as const)("renders %s the same", async (name, render) => {
    await expect(render()).toMatchFileSnapshot(`${SNAPSHOTS}/${name}.sql`);
  });
});

describe("tenant destination renderers", () => {
  const fullPlan = planFor(PROFILES);

  it("renders provisioning the same", async () => {
    await expect(sql.tenantDestinationSchemaSql(fullPlan)).toMatchFileSnapshot(
      `${SNAPSHOTS}/tenant-destination-schema.sql`
    );
  });

  it("renders the default privileges the same", async () => {
    await expect(
      sql.tenantDestinationDefaultPrivilegesSql(fullPlan)
    ).toMatchFileSnapshot(
      `${SNAPSHOTS}/tenant-destination-default-privileges.sql`
    );
  });

  it.each(PROFILES)("renders a %s connection add the same", async (profile) => {
    await expect(
      sql.tenantConnectionSchemaSql(planFor([profile]))
    ).toMatchFileSnapshot(
      `${SNAPSHOTS}/tenant-connection-schema--${profile}.sql`
    );
  });

  it("states the same grant matrices", async () => {
    const principals: TenantPrincipalRole[] = [
      "airbyteWriter",
      "reportingReader",
    ];
    const matrices: Record<string, readonly TenantSchemaGrant[]> = {
      connection: sql.tenantConnectionGrantMatrix(fullPlan),
      destination: sql.tenantDestinationGrantMatrix(fullPlan),
    };
    await expect(json({ matrices, principals })).toMatchFileSnapshot(
      `${SNAPSHOTS}/tenant-grant-matrices.json.txt`
    );
  });

  it("derives the same tenant names", async () => {
    const views = LIVE_VIEWS;
    await expect(
      json({
        connectionFinalSchemas: Object.fromEntries(
          PROFILES.map((profile) => [
            profile,
            sql.tenantConnectionFinalSchema(CLIENT_KEY, profile),
          ])
        ),
        connectionRawSchemas: Object.fromEntries(
          PROFILES.map((profile) => [
            profile,
            sql.tenantConnectionRawSchema(CLIENT_KEY, profile),
          ])
        ),
        controlSchema: sql.tenantControlSchema(CLIENT_KEY),
        provisioningLockKey: sql.tenantProvisioningLockKey(CLIENT_KEY),
        reportingSchema: sql.tenantReportingSchema(CLIENT_KEY),
        reportingViewRelations: Object.fromEntries(
          views.map((view) => [
            view,
            sql.tenantReportingViewRelation(CLIENT_KEY, view),
          ])
        ),
        schemaName: sql.tenantSchemaName(CLIENT_KEY, "role"),
        schemaPrefix: sql.tenantSchemaPrefix(CLIENT_KEY),
      })
    ).toMatchFileSnapshot(`${SNAPSHOTS}/tenant-names.json.txt`);
  });
});

describe("the Reporting Contract", () => {
  it.each(profileSubsets().filter((profiles) => profiles.length > 0))(
    "renders the tenant views for %j the same",
    async (...profiles) => {
      await expect(
        sql.tenantReportingViewsSqlFor(LIVE_PROVIDERS, planFor(profiles))
      ).toMatchFileSnapshot(
        `${SNAPSHOTS}/tenant-reporting-views--${subsetName(profiles)}.sql`
      );
    }
  );

  it("answers the same profile and view questions", async () => {
    const views = LIVE_VIEWS;
    await expect(
      json({
        profileKeyOf: Object.fromEntries(
          [...PROFILES, "google_ads", "unknown_profile"].map((value) => [
            value,
            sql.adsSyncConnectionProfileKey(value) ?? null,
          ])
        ),
        profileProvider: Object.fromEntries(
          PROFILES.map((profile) => [
            profile,
            sql.adsSyncConnectionProfileProvider(profile),
          ])
        ),
        viewProfiles: Object.fromEntries(
          views.map((view) => [view, Object.keys(liveContract.views[view])])
        ),
        viewsForProfiles: Object.fromEntries(
          profileSubsets().map((profiles) => [
            subsetName(profiles),
            sql.reportingContractViewsForProfiles(profiles),
          ])
        ),
      })
    ).toMatchFileSnapshot(`${SNAPSHOTS}/reporting-contract-queries.json.txt`);
  });

  it("states each view's profiles from the whole registry", () => {
    for (const view of sql.REPORTING_CONTRACT_VIEW_NAMES) {
      expect(sql.reportingViewProfiles(view)).toStrictEqual(
        Object.keys(registryContract.views[view])
      );
    }
  });
});

describe("the list-taking renderers", () => {
  it.each(profileSubsets().filter((profiles) => profiles.length > 0))(
    "render %j over the whole registry exactly as the default",
    (...profiles) => {
      expect(
        sql.tenantReportingViewsSqlFor(supportedProviders, planFor(profiles))
      ).toBe(sql.tenantReportingViewsSql(planFor(profiles)));
    }
  );

  it("renders the single deployment over the whole registry as the default", () => {
    expect(sql.reportingViewSqlFor(supportedProviders)).toBe(
      sql.reportingViewSql
    );
  });

  it("renders nothing for a source the deployment does not run", () => {
    const plan = planFor(["google_ads_default"]);
    expect(sql.tenantReportingViewsSql(plan)).toContain("meta_rows_sql");
    const googleOnly = sql.tenantReportingViewsSqlFor(["google_ads"], plan);
    expect(googleOnly).toContain("google_rows_sql");
    expect(googleOnly).not.toContain("meta_rows_sql");
    expect(googleOnly).not.toContain("gsc_query_page_daily");
    const singleDeployment = sql.reportingViewSqlFor(["google_ads"]);
    expect(singleDeployment).toContain("google_rows_sql");
    expect(singleDeployment).not.toContain("meta_rows_sql");
    expect(singleDeployment).not.toContain("gsc_query_page_daily");
  });

  it("does not depend on the order the deployment lists its sources", () => {
    const plan = planFor(PROFILES);
    expect(
      sql.tenantReportingViewsSqlFor(LIVE_PROVIDERS.toReversed(), plan)
    ).toBe(sql.tenantReportingViewsSqlFor(LIVE_PROVIDERS, plan));
    expect(sql.reportingViewSqlFor(LIVE_PROVIDERS.toReversed())).toBe(
      sql.reportingViewSqlFor(LIVE_PROVIDERS)
    );
  });

  it("refuses an unknown or repeated source, and a profile of a source not run", () => {
    expect(() =>
      sql.reportingViewSqlFor(["unknown_ads" as "google_ads"])
    ).toThrow("The Reporting Contract has no provider unknown_ads.");
    expect(() => sql.reportingViewSqlFor(["google_ads", "google_ads"])).toThrow(
      "The Reporting Contract lists provider google_ads twice."
    );
    expect(() =>
      sql.tenantReportingViewsSqlFor(
        ["google_ads"],
        planFor(["google_ads_default", "meta_ads_performance"])
      )
    ).toThrow(
      "Tenant reporting refresh enrolls meta_ads_performance, whose provider the deployment does not run."
    );
  });
});

describe("refusals", () => {
  it("refuses unsafe input with the same messages", async () => {
    const fullPlan = planFor(PROFILES);
    const refusals = {
      connectionAddWithTwoConnections: () =>
        sql.tenantConnectionSchemaSql(planFor(PROFILES.slice(0, 2))),
      duplicateSchema: () =>
        sql.tenantDestinationSchemaSql({
          ...fullPlan,
          connectionSchemas: [
            ...fullPlan.connectionSchemas,
            fullPlan.connectionSchemas[0] as TenantConnectionSchemas,
          ],
        }),
      emptyLockKey: () =>
        sql.tenantDestinationSchemaSql({ ...fullPlan, lockKey: "" }),
      mismatchedReportingSchema: () =>
        sql.tenantReportingViewsSql({
          ...fullPlan,
          reportingSchema: sql.tenantReportingSchema("tenant-beta"),
        }),
      noConnections: () => sql.tenantReportingViewsSql(planFor([])),
      ownerAsReader: () =>
        sql.tenantDestinationSchemaSql({
          ...fullPlan,
          reportingReader: OWNER,
        }),
      progressReader: () => sql.syncProgressViewSql("Reader"),
      recordMigrationHash: () => sql.recordControlSchemaMigrationSql("abc"),
      runtimeRole: () => sql.sharedControlRuntimeGrantSql("runtime-role"),
      unknownProfile: () =>
        sql.tenantReportingViewsSql({
          ...fullPlan,
          connectionSchemas: [
            {
              finalSchema: "t_tenant_alpha__airbyte_unknown",
              profile: "unknown_profile" as AdsSyncConnectionProfileKey,
              rawSchema: "t_tenant_alpha__airbyte_raw_unknown",
            },
          ],
        }),
      unsafeClientKey: () =>
        sql.tenantDestinationSchemaSql({ ...fullPlan, tenantKey: "Tenant" }),
      unsafeConnectionSchema: () =>
        sql.tenantReportingViewsSql({
          ...fullPlan,
          connectionSchemas: [
            {
              finalSchema: "bad-schema",
              profile: "google_ads_default",
              rawSchema: "t_tenant_alpha__airbyte_raw_google_ads",
            },
          ],
        }),
      writerAsReader: () =>
        sql.tenantDestinationSchemaSql({
          ...fullPlan,
          reportingReader: AIRBYTE_WRITER,
        }),
    };
    await expect(
      json(
        Object.fromEntries(
          Object.entries(refusals).map(([name, render]) => [
            name,
            thrownMessage(render),
          ])
        )
      )
    ).toMatchFileSnapshot(`${SNAPSHOTS}/refusals.json.txt`);
  });
});
