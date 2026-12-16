/**
 * Proofs for the Reporting Contract views on the shared multi-tenant runtime.
 *
 * The contract used to exist only for a one-off deployment, whose reporting
 * schema and Airbyte schemas are fixed names. A shared-runtime tenant derives
 * every one of those names from its Client Key, so the definitions are
 * rendered rather than written twice. These tests read the emitted DDL and
 * assert what it means; no test reaches a database. Live behaviour on a real
 * warehouse is separate evidence and is not claimed here.
 */
import { describe, expect, it } from "vitest";

import {
  campaignDailyPerformanceGaql,
  googleAdsConfiguredCatalog,
} from "./google-ads.js";
import {
  ADS_SYNC_CONNECTION_PROFILE_KEYS,
  REPORTING_CONTRACT_VIEW_NAMES,
  REPORTING_CONTRACT_VIEWS,
  reportingContractViewsForProfiles,
  reportingViewProfiles,
  reportingViewSqlFor,
  TENANT_REPORTING_VIEW_LOCK_SUFFIX,
  tenantConnectionFinalSchema,
  tenantConnectionRawSchema,
  tenantProvisioningLockKey,
  TENANT_SCHEMA_SEPARATOR,
  tenantReportingSchema,
  tenantReportingViewRelation,
  TENANT_REPORTING_PUBLISH_FUNCTION,
  tenantReportingSourceSchema,
  tenantReportingViewsSql,
  tenantReportingViewsSqlFor,
  tenantSchemaPrefix,
  tenantReportingFillChunks,
  tenantReportingRefreshFor,
} from "./sql.js";
import type {
  AdsSyncConnectionProfileKey,
  ReportingContractViewName,
  TenantDestinationPlan,
} from "./sql.js";
import { REPORTING_CONTRACT_VIEW_KEYS } from "./sql/provider-set.js";

const CLIENT_KEY = "tenant-alpha";
const SIBLING_KEY = "tenant-beta";
const OWNER = "ads_sync_shared_migration_owner";
const AIRBYTE_WRITER = "tenant_alpha_airbyte_writer";
const REPORTING_READER = "tenant_alpha_reporting_reader";

const ALL_PROFILES = [
  "google_ads_default",
  "google_search_console_default",
  "meta_ads_metadata",
  "meta_ads_performance",
] as const satisfies readonly AdsSyncConnectionProfileKey[];

/** The three live sources every rendering here is for (#2538). */
const LIVE_PROVIDERS = [
  "google_ads",
  "google_search_console",
  "meta_ads",
] as const;

/** The views the three live sources feed. */
const LIVE_VIEWS = reportingContractViewsForProfiles(ALL_PROFILES);

/** The single-deployment script for the three live sources. */
const liveReportingViewSql = reportingViewSqlFor(LIVE_PROVIDERS);

/** One tenant's refresh for the three live sources. */
const liveTenantReportingViewsSql = (plan: TenantDestinationPlan) =>
  tenantReportingViewsSqlFor(LIVE_PROVIDERS, plan);

/** The live sources' profiles one view can read. */
const liveViewProfiles = (view: ReportingContractViewName) =>
  reportingViewProfiles(view).filter((profile) =>
    (ALL_PROFILES as readonly string[]).includes(profile)
  );

/** A plan for one tenant enrolling exactly the named connection profiles. */
const planFor = (
  clientKey: string,
  profiles: readonly AdsSyncConnectionProfileKey[]
): TenantDestinationPlan => ({
  airbyteWriter: AIRBYTE_WRITER,
  tenantKey: clientKey,
  connectionSchemas: profiles.map((profile) => ({
    finalSchema: tenantConnectionFinalSchema(clientKey, profile),
    profile,
    rawSchema: tenantConnectionRawSchema(clientKey, profile),
  })),
  controlSchema: `t_${clientKey.replaceAll("-", "_")}__ads_sync`,
  lockKey: tenantProvisioningLockKey(clientKey),
  owner: OWNER,
  reportingReader: REPORTING_READER,
  reportingSchema: tenantReportingSchema(clientKey),
});

const createsView = (sql: string, schema: string, view: string) =>
  sql.includes(`CREATE OR REPLACE VIEW ${schema}.${view} AS`);

/**
 * Whether a tenant refresh serves `view` to its reader: the contract view is
 * computed in the owner's source schema and published into a table of the
 * same name in the reporting schema.
 */
const servesContractTable = (sql: string, reporting: string, view: string) =>
  createsView(sql, tenantReportingSourceSchema(reporting), view) &&
  sql.includes(
    `CREATE TABLE ${reporting}.${view}__next AS SELECT * FROM ${tenantReportingSourceSchema(reporting)}.${view} WITH NO DATA;`
  ) &&
  sql.includes(
    `INSERT INTO ${reporting}.${view}__next SELECT * FROM ${tenantReportingSourceSchema(reporting)}.${view};`
  );

const keyOf = (view: string) =>
  REPORTING_CONTRACT_VIEW_KEYS[
    view as keyof typeof REPORTING_CONTRACT_VIEW_KEYS
  ] as readonly string[];

describe(reportingContractViewsForProfiles, () => {
  it("materializes only the views the enrolled profiles can fill", () => {
    expect(
      reportingContractViewsForProfiles(["google_search_console_default"])
    ).toStrictEqual(["gsc_query_page_daily"]);
    expect(
      reportingContractViewsForProfiles(["google_ads_default"])
    ).toStrictEqual([
      "ads_ad_context",
      "ads_ad_daily",
      "ads_campaign_daily",
      "ads_group_daily",
      "google_ads_keyword_daily",
      "google_ads_search_term_daily",
    ]);
    expect(
      reportingContractViewsForProfiles(["meta_ads_performance"])
    ).toStrictEqual(["ads_ad_daily", "ads_campaign_daily", "ads_group_daily"]);
    expect(
      reportingContractViewsForProfiles(["meta_ads_metadata"])
    ).toStrictEqual(["ads_ad_context", "meta_ad_creative_context"]);
    expect(
      reportingContractViewsForProfiles(["linkedin_ads_default"])
    ).toStrictEqual([
      "ads_ad_context",
      "ads_ad_daily",
      "ads_campaign_daily",
      "linkedin_accounts",
      "linkedin_campaigns",
    ]);
  });

  it("materializes the whole contract for a tenant that enrols everything", () => {
    expect(reportingContractViewsForProfiles(ALL_PROFILES)).toStrictEqual([
      "ads_ad_context",
      "ads_ad_daily",
      "ads_campaign_daily",
      "ads_group_daily",
      "google_ads_keyword_daily",
      "google_ads_search_term_daily",
      "gsc_query_page_daily",
      "meta_ad_creative_context",
    ] satisfies ReportingContractViewName[]);
    expect(
      reportingContractViewsForProfiles(ADS_SYNC_CONNECTION_PROFILE_KEYS)
    ).toStrictEqual([...REPORTING_CONTRACT_VIEW_NAMES]);
  });

  it("materializes nothing for a tenant with no connection", () => {
    expect(reportingContractViewsForProfiles([])).toStrictEqual([]);
  });

  it("names one grain served by two platforms as one view", () => {
    // A campaign day is one row shape whether it came from Google or Meta, so
    // either profile alone is enough to make the view worth having.
    expect(liveViewProfiles("ads_campaign_daily")).toStrictEqual([
      "google_ads_default",
      "meta_ads_performance",
    ]);
  });

  it("serves the ad group, ad and ad record grains from every ad platform that has them", () => {
    expect(reportingViewProfiles("ads_group_daily")).toStrictEqual([
      "google_ads_default",
      "meta_ads_performance",
    ]);
    expect(reportingViewProfiles("ads_ad_daily")).toStrictEqual([
      "google_ads_default",
      "linkedin_ads_default",
      "meta_ads_performance",
    ]);
    expect(reportingViewProfiles("ads_ad_context")).toStrictEqual([
      "google_ads_default",
      "linkedin_ads_default",
      "meta_ads_metadata",
    ]);
  });
});

describe(tenantReportingViewRelation, () => {
  it("derives the relation a reporting consumer puts in a FROM clause", () => {
    expect(tenantReportingViewRelation(CLIENT_KEY, "ads_campaign_daily")).toBe(
      "t_tenant_alpha__ads_sync_reporting.ads_campaign_daily"
    );
  });

  it("names a different relation for every tenant", () => {
    for (const view of LIVE_VIEWS) {
      expect(tenantReportingViewRelation(CLIENT_KEY, view)).not.toBe(
        tenantReportingViewRelation(SIBLING_KEY, view)
      );
    }
  });
});

describe("one definition, two renderings", () => {
  it("filters every raw branch to committed generations before deduplication", () => {
    expect(
      liveReportingViewSql.match(
        /sync_generation_ledger AS committed_generation/gu
      )
    ).toHaveLength(16);
    expect(liveReportingViewSql).toContain(
      "committed_generation.generation_id =\n              NULLIF(row ->> '_airbyte_generation_id', '')::bigint"
    );
    expect(liveReportingViewSql).toContain(
      "committed_run.status = 'succeeded'"
    );
    expect(liveReportingViewSql).toContain(
      "committed_stream_run.status = 'succeeded'"
    );
    expect(liveReportingViewSql.indexOf("sync_generation_ledger")).toBeLessThan(
      liveReportingViewSql.indexOf("row_number() OVER")
    );
  });

  it("keeps the single-deployment rendering free of any tenant schema", () => {
    // A one-off deployment owns its database, so no name it emits carries the
    // tenant prefix and separator a shared-runtime name is built from.
    expect(liveReportingViewSql).not.toContain(TENANT_SCHEMA_SEPARATOR);
    for (const view of LIVE_VIEWS) {
      expect(
        createsView(liveReportingViewSql, "ads_sync_reporting", view)
      ).toBeTruthy();
    }
  });
});

describe(tenantReportingViewsSql, () => {
  const sql = liveTenantReportingViewsSql(planFor(CLIENT_KEY, ALL_PROFILES));
  const reportingSchema = tenantReportingSchema(CLIENT_KEY);
  const sourceSchema = tenantReportingSourceSchema(reportingSchema);

  it("pins committed-generation reads to this tenant in the shared control ledger", () => {
    expect(sql).toContain(
      `CREATE OR REPLACE FUNCTION ${reportingSchema}.committed_generation_ids(`
    );
    expect(sql).toContain(
      `PERFORM set_config('ads_sync.client_key', '${CLIENT_KEY}', true)`
    );
    expect(sql).toContain(
      "PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true)"
    );
    expect(sql).toContain(
      "FROM ads_sync.sync_generation_ledger AS committed_generation"
    );
    expect(sql).toContain(`committed_generation.client_key = '${CLIENT_KEY}'`);
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION ${reportingSchema}.committed_generation_ids(text, text) FROM PUBLIC`
    );
    // Only the owner's source views call the lookup; the reader reads the
    // published tables and loses any EXECUTE an earlier refresh granted.
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION ${reportingSchema}.committed_generation_ids(text, text) FROM "${REPORTING_READER}";`
    );
    expect(sql).not.toMatch(
      /GRANT EXECUTE ON FUNCTION \S+\.committed_generation_ids\(text, text\) TO/u
    );
    expect(sql).not.toContain(
      `FROM ${planFor(CLIENT_KEY, ALL_PROFILES).controlSchema}.sync_generation_ledger`
    );
  });

  it("looks up committed generations once per view, never once per raw row", () => {
    // Every committed-generation filter is a set membership test against one
    // call; no filter passes a raw row's generation into a function.
    expect(sql).not.toMatch(/generation_is_committed\(\s*'/u);
    const filters = [
      ...sql.matchAll(
        /IN \(\s*SELECT committed\.generation_id\s+FROM (?<schema>\S+)\.committed_generation_ids\('[a-z_]+', '[a-z0-9_]+'\)/gu
      ),
    ];
    expect(filters.length).toBeGreaterThan(0);
    for (const filter of filters) {
      expect(filter.groups?.schema).toBe(reportingSchema);
    }
    // The old per-row function is removed after the views stop naming it.
    expect(sql.indexOf("DROP FUNCTION IF EXISTS")).toBeGreaterThan(
      sql.lastIndexOf("CREATE OR REPLACE VIEW")
    );
  });

  it("serves every view the tenant's declared profiles materialize as a table", () => {
    for (const view of LIVE_VIEWS) {
      expect(servesContractTable(sql, reportingSchema, view)).toBeTruthy();
      expect(createsView(sql, reportingSchema, view)).toBeFalsy();
    }
  });

  it("keys and indexes each contract table on the view's declared grain", () => {
    for (const view of LIVE_VIEWS) {
      // The index terms come from the column types, so a text key column is
      // indexed by its digest.
      expect(sql).toContain(
        `'CREATE UNIQUE INDEX ${view}_key__next ON ${reportingSchema}.${view}__next (%s) NULLS NOT DISTINCT',
    ${sourceSchema}.contract_key_terms('${reportingSchema}.${view}__next'::regclass, ARRAY[${keyOf(
      view
    )
      .map((column) => `'${column}'`)
      .join(", ")}]::text[])`
      );
      // The swap replaces the table only after its successor is complete.
      expect(
        sql.indexOf(`DROP TABLE IF EXISTS ${reportingSchema}.${view};`)
      ).toBeGreaterThan(sql.indexOf(`CREATE UNIQUE INDEX ${view}_key__next`));
    }
  });

  it("keeps the computing views where the reader cannot reach them", () => {
    expect(sql).toContain(
      `CREATE SCHEMA IF NOT EXISTS "${sourceSchema}" AUTHORIZATION "ads_sync_shared_migration_owner";`
    );
    expect(sql).toContain(
      `REVOKE ALL ON SCHEMA "${sourceSchema}" FROM PUBLIC;`
    );
    expect(sql).not.toMatch(
      new RegExp(
        `GRANT [A-Z, ]+ ON (SCHEMA|ALL TABLES IN SCHEMA) "${sourceSchema}"`,
        "u"
      )
    );
  });

  it("lets only the Airbyte writer publish, as the owner", () => {
    const publish = `${reportingSchema}.${TENANT_REPORTING_PUBLISH_FUNCTION}()`;
    expect(sql).toContain(`CREATE OR REPLACE FUNCTION ${publish}`);
    expect(sql).toContain(
      "SECURITY DEFINER\nSET search_path = pg_catalog, pg_temp"
    );
    expect(sql).toContain(`REVOKE ALL ON FUNCTION ${publish} FROM PUBLIC;`);
    expect(sql).toContain(
      `GRANT EXECUTE ON FUNCTION ${publish} TO "${AIRBYTE_WRITER}";`
    );
    expect(sql).not.toContain(
      `GRANT EXECUTE ON FUNCTION ${publish} TO "${REPORTING_READER}";`
    );
  });

  it("reads each view from the tenant's own Direct Load schema", () => {
    expect(sql).toContain(
      `${tenantConnectionFinalSchema(CLIENT_KEY, "google_ads_default")}.campaign_daily_performance`
    );
    expect(sql).toContain(
      `${tenantConnectionFinalSchema(CLIENT_KEY, "google_search_console_default")}.search_analytics_query_page`
    );
    expect(sql).toContain(
      `${tenantConnectionFinalSchema(CLIENT_KEY, "meta_ads_performance")}.customad_daily_performance`
    );
    expect(sql).toContain(
      `${tenantConnectionFinalSchema(CLIENT_KEY, "meta_ads_metadata")}.ad_creatives`
    );
    // The single-deployment names must not survive into a tenant rendering:
    // every schema reference carries this tenant's prefix.
    for (const match of sql.matchAll(
      /(?<prefix>[a-z0-9_]*)(?<schema>airbyte_[a-z_]+|ads_sync_reporting)\./gu
    )) {
      expect(match.groups?.prefix).toBe(
        `${tenantSchemaPrefix(CLIENT_KEY)}${TENANT_SCHEMA_SEPARATOR}`
      );
    }
  });

  it("names no other tenant's schema", () => {
    const sibling = liveTenantReportingViewsSql(
      planFor(SIBLING_KEY, ALL_PROFILES)
    );
    expect(sql).not.toContain("t_tenant_beta");
    expect(sibling).not.toContain("t_tenant_alpha");
  });

  it("survives a first run, before any Direct Load table exists", () => {
    // Every source is probed rather than assumed, and an absent one falls back
    // to a typed empty placeholder. Provisioning therefore creates the whole
    // contract without waiting on a connector.
    for (const relation of [
      "campaign_daily_performance",
      "customadset_daily_performance",
      "customad_daily_performance",
      "search_analytics_query_page",
    ]) {
      expect(sql).toContain(`IS NOT NULL`);
      expect(sql).toContain(relation);
    }
    expect(sql).toContain("to_regclass(");
    expect(sql).toContain("SELECT NULL::jsonb AS row WHERE false");
    expect(sql).toContain("NULL::date AS date_day");
  });

  it("drops each view before it recreates it, so a placeholder can be replaced", () => {
    // `CREATE OR REPLACE VIEW` cannot change a column list, and a bound view
    // has a different one than the placeholder it replaces.
    for (const view of LIVE_VIEWS) {
      const dropped = sql.indexOf(
        `DROP VIEW IF EXISTS ${sourceSchema}.${view};`
      );
      const created = sql.indexOf(
        `CREATE OR REPLACE VIEW ${sourceSchema}.${view} AS`
      );
      expect(dropped).toBeGreaterThanOrEqual(0);
      expect(created).toBeGreaterThan(dropped);
    }
  });

  it("converges an existing tenant instead of provisioning one", () => {
    // Provisioning refuses a tenant whose schemas exist. This script is the
    // mirror image: it requires the reporting schema and creates only the
    // owner's source schema beside it.
    expect(
      sql.match(/CREATE SCHEMA [^;]+;/gu)?.map((statement) => statement)
    ).toStrictEqual([
      `CREATE SCHEMA IF NOT EXISTS "${sourceSchema}" AUTHORIZATION "ads_sync_shared_migration_owner";`,
    ]);
    expect(sql).toContain(
      `IF to_regnamespace('${reportingSchema}') IS NULL THEN`
    );
    expect(sql).toContain(
      "Ads Sync tenant reporting refresh requires a provisioned tenant reporting schema"
    );
  });

  it("takes a refresh lock, not the provisioning lock", () => {
    // A refresh runs while the tenant is live, so it must not wait behind or
    // block the subject provisioning and connection-add share.
    expect(sql).toContain(
      `SELECT pg_advisory_xact_lock(hashtext('${tenantProvisioningLockKey(CLIENT_KEY)}${TENANT_REPORTING_VIEW_LOCK_SUFFIX}'));`
    );
    expect(sql).not.toContain(
      `hashtext('${tenantProvisioningLockKey(CLIENT_KEY)}'))`
    );
  });

  it("runs as one transaction", () => {
    expect(sql.startsWith("BEGIN;")).toBeTruthy();
    expect(sql.endsWith("COMMIT;")).toBeTruthy();
  });

  it("makes the views readable now and keeps later ones readable", () => {
    const defaults = sql.indexOf(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA "${reportingSchema}"\n  GRANT SELECT ON TABLES TO "${REPORTING_READER}";`
    );
    const created = sql.indexOf(
      `CREATE TABLE ${reportingSchema}.ads_campaign_daily__next AS`
    );
    const immediate = sql.indexOf(
      `GRANT SELECT ON ALL TABLES IN SCHEMA "${reportingSchema}" TO "${REPORTING_READER}";`
    );
    expect(defaults).toBeGreaterThanOrEqual(0);
    // Default privileges are set before anything is created, so this refresh's
    // own views are covered; the all-tables grant runs last, so views an
    // earlier refresh created are covered too.
    expect(created).toBeGreaterThan(defaults);
    expect(immediate).toBeGreaterThan(created);
  });

  it("leaves the reporting reader read-only", () => {
    expect(sql).not.toContain(`CREATE ON SCHEMA "${reportingSchema}"`);
    expect(sql).not.toContain(`TO "${REPORTING_READER}" WITH GRANT OPTION`);
    expect(sql).not.toContain(`AUTHORIZATION "${REPORTING_READER}"`);
    const readerStatements = sql
      .split("\n")
      .filter((line) => line.includes(REPORTING_READER));
    expect(readerStatements.length).toBeGreaterThan(0);
    for (const statement of readerStatements) {
      expect(statement).toMatch(
        /SELECT|^\s*REVOKE ALL ON (?:SCHEMA "t_tenant_alpha__airbyte_|FUNCTION \S+\.committed_generation_ids)/u
      );
    }
  });

  it("takes the reader's reach on every enrolled Airbyte schema back", () => {
    // A tenant provisioned before the reader lost its raw reach converges by
    // running this refresh: without schema usage, no table grant is reachable.
    for (const { finalSchema, rawSchema } of planFor(CLIENT_KEY, ALL_PROFILES)
      .connectionSchemas) {
      for (const schema of [finalSchema, rawSchema]) {
        expect(sql).toContain(
          `REVOKE ALL ON SCHEMA "${schema}" FROM "${REPORTING_READER}";`
        );
      }
    }
    expect(sql.indexOf("REVOKE ALL ON SCHEMA")).toBeLessThan(
      sql.indexOf("COMMIT;")
    );
  });

  it("takes back reach only on Airbyte schemas that exist", () => {
    // A declared connection a lane has not created yet must not abort the
    // refresh with an unknown schema.
    for (const { finalSchema } of planFor(CLIENT_KEY, ALL_PROFILES)
      .connectionSchemas) {
      expect(sql).toContain(
        `IF to_regnamespace('${finalSchema}') IS NOT NULL THEN\n    REVOKE ALL ON SCHEMA "${finalSchema}"`
      );
    }
  });

  it("reads the run marker before it copies any table", () => {
    // Each statement reads a fresh snapshot, so a marker read after a copy
    // could name a run whose rows that copy missed.
    const marker = sql.indexOf(
      `VALUES (true, ${sourceSchema}.finished_runs())`
    );
    expect(marker).toBeGreaterThan(0);
    expect(marker).toBeLessThan(sql.indexOf(`INSERT INTO ${reportingSchema}.`));
    const body = sql.slice(sql.indexOf("AS $publish$"));
    const published = body.indexOf(
      `published_runs := ${sourceSchema}.finished_runs();`
    );
    expect(published).toBeGreaterThan(0);
    expect(published).toBeLessThan(body.indexOf("published_days("));
    expect(published).toBeLessThan(body.indexOf("publish_table("));
  });

  it("fills a piece with a plain insert of only its days", () => {
    const pieces = tenantReportingRefreshFor(
      LIVE_PROVIDERS,
      planFor(CLIENT_KEY, ALL_PROFILES)
    );
    const table = {
      dated: true,
      key: ["date_day"],
      name: "ads_campaign_daily",
    };
    const next = `${reportingSchema}.ads_campaign_daily__next`;
    const view = `${sourceSchema}.ads_campaign_daily`;
    expect(
      pieces.fillStatement(table, {
        lowerBound: "2026-01-01",
        upperBound: "2026-01-08",
        whole: false,
      })
    ).toBe(
      `INSERT INTO ${next} SELECT * FROM ${view} WHERE date_day >= '2026-01-01'::date AND date_day < '2026-01-08'::date;`
    );
    expect(
      pieces.fillStatement(table, {
        lowerBound: null,
        upperBound: null,
        whole: false,
      })
    ).toBe(`INSERT INTO ${next} SELECT * FROM ${view} WHERE date_day IS NULL;`);
    expect(() =>
      pieces.fillStatement(table, {
        lowerBound: "2026-01-01'; DROP TABLE x; --",
        upperBound: null,
        whole: false,
      })
    ).toThrow(/YYYY-MM-DD/u);
  });

  it("keeps two refreshes apart across every piece, and a publish out of it", () => {
    // A refresh in pieces commits between them; only a lock held across all of
    // them stops a second refresh from rebuilding the new tables mid-fill.
    const refreshKey = `hashtext('${tenantProvisioningLockKey(CLIENT_KEY)}-reporting-refresh')`;
    const pieces = tenantReportingRefreshFor(
      LIVE_PROVIDERS,
      planFor(CLIENT_KEY, ALL_PROFILES)
    );
    expect(pieces.lockSql).toBe(`SELECT pg_advisory_lock(${refreshKey})`);
    expect(pieces.unlockSql).toBe(`SELECT pg_advisory_unlock(${refreshKey})`);
    // A one-shot refresh waits for a refresh in pieces before it prepares.
    const oneShotLock = sql.indexOf(`pg_advisory_xact_lock(${refreshKey})`);
    expect(oneShotLock).toBeGreaterThan(0);
    expect(oneShotLock).toBeLessThan(
      sql.indexOf(TENANT_REPORTING_VIEW_LOCK_SUFFIX)
    );
    const publish = sql.slice(sql.indexOf("AS $publish$"));
    expect(publish).not.toContain("-reporting-refresh");
  });

  it("makes a publish wait for a refresh before it locks anything", () => {
    // A refresh holds this lock while it swaps tables; a publish that locked
    // its state row first and a table second would deadlock against it.
    const body = sql.slice(sql.indexOf("AS $publish$"));
    const refreshLock = `PERFORM pg_advisory_xact_lock(hashtext('${tenantProvisioningLockKey(CLIENT_KEY)}${TENANT_REPORTING_VIEW_LOCK_SUFFIX}'));`;
    expect(body).toContain(refreshLock);
    expect(body.indexOf(refreshLock)).toBeLessThan(body.indexOf("FOR UPDATE"));
  });

  it("builds every new table before it takes a live one away", () => {
    // Readers keep the live tables while the slow part runs; the exclusive
    // locks come only with the drops and renames at the end.
    const lastBuild = sql.lastIndexOf(`CREATE TABLE ${reportingSchema}.`);
    const firstLiveDrop = sql.search(
      new RegExp(
        `DROP (?:TABLE|VIEW) (?:IF EXISTS )?${reportingSchema}\\.[a-z_]+(?<!__next);`,
        "u"
      )
    );
    expect(lastBuild).toBeGreaterThan(0);
    expect(firstLiveDrop).toBeGreaterThan(lastBuild);
  });

  it("grants the Airbyte writer the publish call and nothing else", () => {
    expect(
      sql.split("\n").filter((line) => line.includes(AIRBYTE_WRITER))
    ).toStrictEqual([
      `GRANT USAGE ON SCHEMA "${reportingSchema}" TO "${AIRBYTE_WRITER}";`,
      `GRANT EXECUTE ON FUNCTION ${reportingSchema}.${TENANT_REPORTING_PUBLISH_FUNCTION}() TO "${AIRBYTE_WRITER}";`,
    ]);
  });
});

describe("profile-appropriate rendering", () => {
  it("gives a Search Console tenant its view and no ad-platform surface", () => {
    const clientKey = "gsc-only";
    const sql = liveTenantReportingViewsSql(
      planFor(clientKey, ["google_search_console_default"])
    );
    const reportingSchema = tenantReportingSchema(clientKey);

    expect(
      servesContractTable(sql, reportingSchema, "gsc_query_page_daily")
    ).toBeTruthy();
    for (const view of LIVE_VIEWS.filter(
      (name) => name !== "gsc_query_page_daily"
    )) {
      expect(servesContractTable(sql, reportingSchema, view)).toBeFalsy();
    }
    // Not merely unfilled: an unenrolled profile's schema is not named at all.
    for (const profile of [
      "google_ads_default",
      "linkedin_ads_default",
      "meta_ads_metadata",
      "meta_ads_performance",
    ] as const) {
      expect(sql).not.toContain(
        tenantConnectionFinalSchema(clientKey, profile)
      );
    }
    // The action helpers exist for the ad views, so an ad-free tenant gets none.
    expect(sql).not.toContain("airbyte_action_sum");
  });

  it("gives a Google Ads tenant a campaign view with no Meta branch", () => {
    const clientKey = "google-only";
    const sql = liveTenantReportingViewsSql(
      planFor(clientKey, ["google_ads_default"])
    );
    const reportingSchema = tenantReportingSchema(clientKey);

    expect(
      servesContractTable(sql, reportingSchema, "ads_campaign_daily")
    ).toBeTruthy();
    expect(sql).toContain("FROM google_deduped");
    expect(sql).not.toContain("FROM meta_deduped");
    expect(sql).not.toContain("UNION ALL");
    expect(sql).not.toContain("meta_ads");
    // Group, ad and ad record grains carry Google's branch alone.
    for (const view of ["ads_group_daily", "ads_ad_daily", "ads_ad_context"]) {
      expect(servesContractTable(sql, reportingSchema, view)).toBeTruthy();
    }
    expect(sql).toContain("FROM google_group_deduped");
    expect(sql).toContain("FROM google_ad_deduped");
    expect(sql).toContain("FROM google_context_deduped");
    expect(
      servesContractTable(sql, reportingSchema, "meta_ad_creative_context")
    ).toBeFalsy();
  });

  it("unions both platforms when both are enrolled", () => {
    const sql = liveTenantReportingViewsSql(
      planFor(CLIENT_KEY, ["google_ads_default", "meta_ads_performance"])
    );
    expect(sql).toContain("FROM google_deduped");
    expect(sql).toContain("UNION ALL");
    expect(sql).toContain("FROM meta_deduped");
    expect(sql).toContain("format($view$");
    expect(sql).toContain("$view$, google_rows_sql, meta_rows_sql);");
  });

  it("drops every contract view even where it creates only some", () => {
    // A tenant that stops syncing a profile must stop carrying its view rather
    // than keeping a stale one nothing refreshes.
    const clientKey = "gsc-only";
    const sql = liveTenantReportingViewsSql(
      planFor(clientKey, ["google_search_console_default"])
    );
    const reportingSchema = tenantReportingSchema(clientKey);
    for (const view of LIVE_VIEWS) {
      expect(sql).toContain(
        `DROP VIEW IF EXISTS ${tenantReportingSourceSchema(reportingSchema)}.${view};`
      );
      // The reader's copy goes too: a legacy view, or the table of a profile
      // the tenant no longer enrolls.
      expect(sql).toContain(`DROP VIEW ${reportingSchema}.${view};`);
    }
    expect(sql).toContain(`DROP TABLE ${reportingSchema}.ads_campaign_daily;`);
  });
});

describe("identifier safety", () => {
  const badPlan = (
    overrides: Partial<TenantDestinationPlan>
  ): TenantDestinationPlan => ({
    ...planFor(CLIENT_KEY, ALL_PROFILES),
    ...overrides,
  });

  it("refuses a reporting schema that is not a plain Postgres identifier", () => {
    expect(() =>
      liveTenantReportingViewsSql(
        badPlan({ reportingSchema: 'x"; DROP SCHEMA public; --' })
      )
    ).toThrow(/not a usable Postgres identifier/u);
  });

  it("refuses a connection schema that is not a plain Postgres identifier", () => {
    expect(() =>
      liveTenantReportingViewsSql(
        badPlan({
          connectionSchemas: [
            {
              finalSchema: "Airbyte Google Ads",
              profile: "google_ads_default",
              rawSchema: "t_tenant_alpha__airbyte_raw_google_ads",
            },
          ],
        })
      )
    ).toThrow(/not a usable Postgres identifier/u);
  });

  it("refuses a plan that names a connection profile the contract does not know", () => {
    expect(() =>
      liveTenantReportingViewsSql(
        badPlan({
          connectionSchemas: [
            {
              finalSchema: "t_tenant_alpha__airbyte_unregistered_ads",
              profile:
                "unregistered_ads_default" as AdsSyncConnectionProfileKey,
              rawSchema: "t_tenant_alpha__airbyte_raw_unregistered_ads",
            },
          ],
        })
      )
    ).toThrow(/unknown connection profile/u);
  });
});

describe("the contract's stated sources", () => {
  it("names a source relation the rendered SQL actually probes", () => {
    // The migration lane decides from the catalog which sources a correctly
    // refreshed view would be reading. That decision is only sound while the
    // map and the DDL agree, so every relation the map requires must be a
    // relation the DDL guards on, in that profile's own schema.
    const sql = liveTenantReportingViewsSql(planFor(CLIENT_KEY, ALL_PROFILES));

    for (const view of LIVE_VIEWS) {
      for (const profile of liveViewProfiles(view)) {
        const schema = tenantConnectionFinalSchema(CLIENT_KEY, profile);
        const contract = REPORTING_CONTRACT_VIEWS[view][
          profile as keyof (typeof REPORTING_CONTRACT_VIEWS)[typeof view]
        ] as { required: readonly string[]; optional: readonly string[] };
        for (const relation of [...contract.required, ...contract.optional]) {
          expect(sql).toContain(`to_regclass('${schema}.${relation}')`);
        }
      }
    }
  });

  it("requires both Meta metadata relations the creative join needs", () => {
    // `images` and `videos` only enrich columns, so their absence degrades a
    // value rather than the branch. `ads` and `ad_creatives` are the join.
    expect([
      ...REPORTING_CONTRACT_VIEWS.meta_ad_creative_context.meta_ads_metadata
        .required,
    ]).toStrictEqual(["ads", "ad_creatives"]);
  });
});

describe("the contract's view set", () => {
  it("names exactly the eight Reporting Contract views", () => {
    expect(REPORTING_CONTRACT_VIEW_NAMES).toStrictEqual(
      expect.arrayContaining([...LIVE_VIEWS])
    );
    expect([...LIVE_VIEWS]).toStrictEqual([
      "ads_ad_context",
      "ads_ad_daily",
      "ads_campaign_daily",
      "ads_group_daily",
      "google_ads_keyword_daily",
      "google_ads_search_term_daily",
      "gsc_query_page_daily",
      "meta_ad_creative_context",
    ] satisfies ReportingContractViewName[]);
  });
});

/** The provider columns `ads_campaign_daily` reads from a Google Ads row. */
const googleCampaignColumns = () => {
  const normalized =
    /google_normalized AS \((?<body>[\s\S]*?)FROM google_rows/u.exec(
      liveReportingViewSql
    )?.groups?.body;
  return [...(normalized ?? "").matchAll(/row ->> '(?<column>[a-z_]+)'/gu)]
    .map((match) => match.groups?.column ?? "")
    .filter((column) => !column.startsWith("_airbyte"));
};

describe("the Google Ads campaign query", () => {
  it("selects every field the campaign view reads, so none is always empty", () => {
    const columns = googleCampaignColumns();
    expect(columns).toContain("customer_currency_code");
    expect(columns).toContain("customer_descriptive_name");
    const selected = campaignDailyPerformanceGaql.split(/[\s,]+/u);
    const declared = Object.keys(
      (googleAdsConfiguredCatalog.streams[0]?.stream.json_schema.properties ??
        {}) as object
    );
    for (const column of columns) {
      // Airbyte writes `customer.currency_code` as `customer_currency_code`.
      const field = column.replace("_", ".");
      expect(selected).toContain(field);
      expect(declared).toContain(field);
    }
  });
});

describe("the pieces a reporting rebuild copies one table in", () => {
  const dated = { dated: true };

  it("copies an undated table, or one with no known days, whole", () => {
    const whole = [{ lowerBound: null, upperBound: null, whole: true }];
    expect(
      tenantReportingFillChunks(
        { dated: false },
        { lowerBound: "2026-01-01", upperBound: "2026-02-01" },
        7
      )
    ).toStrictEqual(whole);
    expect(
      tenantReportingFillChunks(
        dated,
        { lowerBound: null, upperBound: null },
        7
      )
    ).toStrictEqual(whole);
  });

  it("covers every day once: before, a few days at a time, after, and no day", () => {
    expect(
      tenantReportingFillChunks(
        dated,
        { lowerBound: "2026-02-26", upperBound: "2026-03-04" },
        3
      )
    ).toStrictEqual([
      { lowerBound: null, upperBound: "2026-02-26", whole: false },
      { lowerBound: "2026-02-26", upperBound: "2026-03-01", whole: false },
      { lowerBound: "2026-03-01", upperBound: "2026-03-04", whole: false },
      { lowerBound: "2026-03-04", upperBound: null, whole: false },
      { lowerBound: null, upperBound: null, whole: false },
    ]);
  });

  it("cuts the last stretch short at the last day", () => {
    const chunks = tenantReportingFillChunks(
      dated,
      { lowerBound: "2026-01-01", upperBound: "2026-01-06" },
      4
    );
    expect(chunks[2]).toStrictEqual({
      lowerBound: "2026-01-05",
      upperBound: "2026-01-06",
      whole: false,
    });
  });

  it("refuses a piece of no days and days that run backwards", () => {
    const days = { lowerBound: "2026-01-01", upperBound: "2026-01-06" };
    expect(() => tenantReportingFillChunks(dated, days, 0)).toThrow(
      /at least one day/u
    );
    expect(() => tenantReportingFillChunks(dated, days, 1.5)).toThrow(
      /at least one day/u
    );
    expect(() =>
      tenantReportingFillChunks(
        dated,
        { lowerBound: "2026-02-01", upperBound: "2026-01-01" },
        7
      )
    ).toThrow(/cannot follow its last/u);
  });
});
