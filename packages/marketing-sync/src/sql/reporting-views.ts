/**
 * The Reporting Contract as this package's providers render it: the
 * single-deployment script and each tenant's refresh.
 */
import type { AdsSyncProvider } from "../provider-contract.js";
import { assertPostgresIdentifier } from "./identifiers.js";
import { reportingContract, reportingContractFor } from "./provider-set.js";
import type {
  AdsSyncConnectionProfileKey,
  ReportingContractViewName,
} from "./provider-set.js";
import { actionHelperFunctionsSql } from "./reporting-assembler.js";
import {
  assertTenantDestinationPlan,
  tenantReportingSchema,
} from "./tenant-destination.js";
import type { TenantDestinationPlan } from "./tenant-destination.js";

/**
 * Tables a deployment must provision before the Reporting Contract views.
 *
 * The views tolerate an absent Direct Load table on their own, so nothing is
 * required. The list stays because the runtime preflight reads it.
 */
export const requiredReportingViewTables = [] as const;

/**
 * The single-deployment rendering.
 *
 * A one-off deployment owns its whole database, so its reporting schema and
 * its Airbyte schemas carry no tenant prefix and every profile is enrolled.
 */
const renderSingleDeployment = (
  contract: Pick<
    ReturnType<typeof reportingContractFor>,
    "render" | "singleDeploymentSchemas"
  >
) =>
  contract.render({
    controlSchema: "ads_sync",
    connectionSchemas: contract.singleDeploymentSchemas,
    reportingSchema: "ads_sync_reporting",
  });

/**
 * The single-deployment rendering for the providers one deployment runs
 * (`reportingContractFor`). A source the deployment does not run adds nothing
 * to its script.
 */
export const reportingViewSqlFor = (providers: readonly AdsSyncProvider[]) =>
  renderSingleDeployment(reportingContractFor(providers));

/** The single-deployment rendering for every provider in the package. */
export const reportingViewSql = renderSingleDeployment(reportingContract);

/**
 * The schema-qualified name of one Reporting Contract view for one tenant.
 *
 * A reporting consumer needs the relation to put in a `FROM` clause and
 * nothing else about how the view is built. The name is derived from the
 * Client Key, so a consumer never types a schema and never reaches another
 * tenant by getting one wrong.
 */
export const tenantReportingViewRelation = (
  clientKey: string,
  view: ReportingContractViewName
) => `${tenantReportingSchema(clientKey)}.${view}`;

/** What the owner's source schema adds to the tenant's reporting schema name. */
export const TENANT_REPORTING_SOURCE_SUFFIX = "_source";

/**
 * The owner-only schema that holds a tenant's Reporting Contract views.
 *
 * The views compute the contract from raw Direct Load rows, so reading one
 * costs the tenant's whole sync history. They stay the one definition of
 * every column, but the reader never reads them: `publish_committed()` copies
 * their rows into the typed, indexed tables of the same names in the
 * reporting schema, once per committed run.
 */
export const tenantReportingSourceSchema = (reportingSchema: string) =>
  assertPostgresIdentifier(
    `${reportingSchema}${TENANT_REPORTING_SOURCE_SUFFIX}`,
    "reportingSourceSchema"
  );

/** The function a run calls, after it commits, to publish the contract. */
export const TENANT_REPORTING_PUBLISH_FUNCTION = "publish_committed";

/**
 * Clear the way for one contract name in the reporting schema: a view an
 * earlier refresh made there always goes, and a table goes too when the
 * tenant no longer enrolls a profile that fills it.
 */
const clearContractRelation = (
  schema: string,
  name: string,
  enrolled: boolean
) => `  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = '${schema}' AND relation.relname = '${name}';
  IF kind = 'v' THEN
    DROP VIEW ${schema}.${name};${
      enrolled
        ? ""
        : `
  ELSIF kind = 'r' THEN
    DROP TABLE ${schema}.${name};`
    }
  END IF;`;

/** One contract table the refresh builds and every publish keeps current. */
export interface TenantReportingContractTable {
  /** Whether rows carry a `date_day`, so a publish can rewrite only some days. */
  readonly dated: boolean;
  readonly key: readonly string[];
  readonly name: string;
}

/**
 * Days added on each side of a run's window when a publish rewrites the days
 * that run wrote. A window is a UTC range and a platform reports days in the
 * account's own time zone, so a run's rows can sit a day outside it.
 */
export const TENANT_REPORTING_PUBLISH_MARGIN_DAYS = 2;

/**
 * The typed contract tables, built from the source views, and the functions
 * that keep them current.
 *
 * A rebuild has three parts. `prepare` creates each new table empty beside
 * the live one, with its indexes, and records which runs it will hold.
 * `fill` copies rows into the new tables, as one statement or as many short
 * ones (see `tenantReportingRefreshFor`), and `swap` puts them in place. Each
 * table carries a unique index on the view's declared grain (nulls equal, as
 * the views deduplicate them), and a `date_day` index where it has one.
 *
 * A publish never rereads a tenant's whole history. It rewrites the days the
 * runs since the last publish covered, and the undated tables whole: they hold
 * one row per entity and stay small.
 */
const FILL_DAY = /^\d{4}-\d{2}-\d{2}$/u;

const fillDay = (day: string) => {
  if (!FILL_DAY.test(day)) {
    throw new Error(`A rebuild piece names a day as YYYY-MM-DD, not ${day}.`);
  }
  return `'${day}'::date`;
};

/** The rows of one rebuild piece, as a `WHERE` clause on the view. */
const fillScope = ({
  lowerBound,
  upperBound,
  whole,
}: TenantReportingFillChunk) => {
  if (whole) {
    return "";
  }
  if (lowerBound === null && upperBound === null) {
    return " WHERE date_day IS NULL";
  }
  const bounds = [
    lowerBound === null ? null : `date_day >= ${fillDay(lowerBound)}`,
    upperBound === null ? null : `date_day < ${fillDay(upperBound)}`,
  ].filter((bound) => bound !== null);
  return ` WHERE ${bounds.join(" AND ")}`;
};

/** A key's column names as a Postgres text array literal. */
const keyArray = (key: readonly string[]) =>
  `ARRAY[${key.map((column) => `'${column}'`).join(", ")}]::text[]`;

const reportingContractTablesSql = (
  plan: TenantDestinationPlan,
  contractViews: readonly string[],
  tables: readonly TenantReportingContractTable[]
) => {
  const reporting = plan.reportingSchema;
  const source = tenantReportingSourceSchema(reporting);
  const enrolledNames = new Set(tables.map(({ name }) => name));
  // Earlier refreshes made views here, and a profile that left takes its
  // table with it.
  const cleanup = contractViews
    .toSorted()
    .map((name) =>
      clearContractRelation(reporting, name, enrolledNames.has(name))
    )
    .join("\n");
  const scopeTenant = (body: string) => `DECLARE
  previous_client_key text := current_setting('ads_sync.client_key', true);
  result record;
BEGIN
  PERFORM set_config('ads_sync.client_key', '${plan.tenantKey}', true);
  BEGIN
${body}
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
    RAISE;
  END;
  PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);`;
  const runWindow = `coalesce(
        run.window_start,
        (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz
      )`;
  const runWindowEnd = `coalesce(
        run.window_end,
        (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
      )`;
  // Helpers in the owner's source schema. None is granted to anyone: the
  // refresh and `publish_committed()` run them as the owner.
  const helpers = `-- A key column holding free text (a Search Console query or page URL) can
-- outgrow a B-tree index row, so the unique index holds its digest instead.
-- The publish's conflict target names the same terms.
CREATE OR REPLACE FUNCTION ${source}.contract_key_terms(
  target regclass,
  key text[]
) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $terms$
  SELECT string_agg(
    CASE
      WHEN attribute.atttypid IN ('text'::regtype, 'varchar'::regtype, 'bpchar'::regtype)
        THEN format('md5(%I::text)', key_column.name)
      ELSE format('%I', key_column.name)
    END,
    ', ' ORDER BY key_column.position
  )
  FROM unnest(key) WITH ORDINALITY AS key_column(name, position)
  JOIN pg_attribute AS attribute
    ON attribute.attrelid = target
   AND attribute.attname = key_column.name
   AND NOT attribute.attisdropped;
$terms$;
-- What each tenant run has finished, as far as this statement can see: a
-- publish records it, so a reader knows which runs the tables hold.
CREATE OR REPLACE FUNCTION ${source}.finished_runs()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $finished$
${scopeTenant(`    SELECT COALESCE(jsonb_object_agg(latest.connection_id, latest.finished_at), '{}'::jsonb) AS runs
    INTO result
    FROM (
      SELECT run.connection_id, max(run.finished_at) AS finished_at
      FROM ads_sync.sync_runs AS run
      WHERE run.client_key = '${plan.tenantKey}'
        AND run.connection_id IS NOT NULL
        AND run.finished_at IS NOT NULL
      GROUP BY run.connection_id
    ) AS latest;`)}
  RETURN result.runs;
END;
$finished$;
-- The days the tenant's committed runs read, from the first window's start to
-- the last one's end; a rebuild copies them in pieces.
CREATE OR REPLACE FUNCTION ${source}.run_days(
  OUT lower_bound date,
  OUT upper_bound date
)
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $days$
${scopeTenant(`    SELECT
      min(${runWindow})::date AS lower_bound,
      max(${runWindowEnd})::date + 1 AS upper_bound
    INTO result
    FROM ads_sync.sync_runs AS run
    WHERE run.client_key = '${plan.tenantKey}'
      AND run.status = 'succeeded';`)}
  lower_bound := result.lower_bound;
  upper_bound := result.upper_bound;
END;
$days$;
-- The days the runs between two markers read, widened by the margin. A run
-- with no recorded window could have written any day, so it asks for all.
CREATE OR REPLACE FUNCTION ${source}.published_days(
  previous jsonb,
  current jsonb,
  OUT has_runs boolean,
  OUT whole boolean,
  OUT lower_bound date,
  OUT upper_bound date
)
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $days$
${scopeTenant(`    SELECT
      count(*) > 0 AS has_runs,
      bool_or(${runWindow} IS NULL OR ${runWindowEnd} IS NULL) AS whole,
      min(${runWindow})::date - ${TENANT_REPORTING_PUBLISH_MARGIN_DAYS} AS lower_bound,
      max(${runWindowEnd})::date + 1 + ${TENANT_REPORTING_PUBLISH_MARGIN_DAYS} AS upper_bound
    INTO result
    FROM ads_sync.sync_runs AS run
    WHERE run.client_key = '${plan.tenantKey}'
      AND run.status = 'succeeded'
      AND run.finished_at IS NOT NULL
      AND run.finished_at <= (current ->> run.connection_id)::timestamptz
      AND (
        previous ->> run.connection_id IS NULL
        OR run.finished_at > (previous ->> run.connection_id)::timestamptz
      );`)}
  has_runs := result.has_runs;
  whole := coalesce(result.whole, false);
  lower_bound := result.lower_bound;
  upper_bound := result.upper_bound;
END;
$days$;
-- Make one contract table match its view over some days: every day when
-- \`whole\`, rows with no day when neither bound is set, else the days in
-- [lower_bound, upper_bound) with either end open. The upsert writes only
-- rows whose value changed and the delete removes keys the view no longer
-- holds in that scope; the view runs once, and only over that scope, because
-- a day filter reaches beneath its deduplication.
CREATE OR REPLACE FUNCTION ${source}.publish_table(
  destination regclass,
  view_name text,
  key text[],
  whole boolean,
  lower_bound date,
  upper_bound date
) RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $copy$
DECLARE
  column_list text;
  assignments text;
  key_terms text;
  key_value text;
  scope text;
BEGIN
  SELECT
    string_agg(format('%I', attribute.attname), ', ' ORDER BY attribute.attnum),
    string_agg(format('%1$I = excluded.%1$I', attribute.attname), ', ' ORDER BY attribute.attnum)
  INTO column_list, assignments
  FROM pg_attribute AS attribute
  WHERE attribute.attrelid = destination
    AND attribute.attnum > 0
    AND NOT attribute.attisdropped;
  key_terms := ${source}.contract_key_terms(destination, key);
  -- One comparable value per key, nulls equal, so the delete's anti-join
  -- hashes rather than comparing every pair of rows.
  SELECT format(
    'jsonb_build_array(%s)',
    string_agg(format('%%1$s%I', key_column), ', ')
  )
  INTO key_value
  FROM unnest(key) AS key_column;
  IF whole THEN
    scope := 'true';
  ELSIF lower_bound IS NULL AND upper_bound IS NULL THEN
    scope := 'date_day IS NULL';
  ELSE
    scope := concat_ws(
      ' AND ',
      CASE WHEN lower_bound IS NOT NULL THEN format('date_day >= %L::date', lower_bound) END,
      CASE WHEN upper_bound IS NOT NULL THEN format('date_day < %L::date', upper_bound) END
    );
  END IF;
  EXECUTE format(
    $statement$
    WITH source_row AS MATERIALIZED (
      SELECT %2$s FROM %3$I.%4$I WHERE %8$s
    ),
    upserted AS (
      INSERT INTO %1$s AS contract_row (%2$s)
      SELECT %2$s FROM source_row
      ON CONFLICT (%5$s) DO UPDATE SET %6$s
      WHERE contract_row IS DISTINCT FROM excluded
      RETURNING 1
    )
    DELETE FROM %1$s AS contract_row
    WHERE %8$s
      AND NOT EXISTS (
        SELECT 1 FROM source_row WHERE %9$s = %7$s
      )
    $statement$,
    destination, column_list, '${source}', view_name, key_terms, assignments,
    format(key_value, 'contract_row.'), scope, format(key_value, 'source_row.')
  );
END;
$copy$;
REVOKE ALL ON FUNCTION ${source}.contract_key_terms(regclass, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION ${source}.finished_runs() FROM PUBLIC;
REVOKE ALL ON FUNCTION ${source}.run_days() FROM PUBLIC;
REVOKE ALL ON FUNCTION ${source}.published_days(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION ${source}.publish_table(regclass, text, text[], boolean, date, date) FROM PUBLIC;`;
  // Under READ COMMITTED every statement reads a fresh snapshot, so the run
  // marker is read before any row is copied: a run it names committed before
  // the copies began, and every copy holds its rows. A run that commits
  // during the copies is left out and counts at the next publish.
  const prepare = `${helpers}
CREATE TABLE IF NOT EXISTS ${source}.rebuild_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  finished_runs jsonb NOT NULL
);
INSERT INTO ${source}.rebuild_state (singleton, finished_runs)
VALUES (true, ${source}.finished_runs())
ON CONFLICT (singleton) DO UPDATE SET finished_runs = excluded.finished_runs;
${tables
  .map(
    ({ dated, key, name }) => `DROP TABLE IF EXISTS ${reporting}.${name}__next;
CREATE TABLE ${reporting}.${name}__next AS SELECT * FROM ${source}.${name} WITH NO DATA;
DO $$
BEGIN
  EXECUTE format(
    'CREATE UNIQUE INDEX ${name}_key__next ON ${reporting}.${name}__next (%s) NULLS NOT DISTINCT',
    ${source}.contract_key_terms('${reporting}.${name}__next'::regclass, ${keyArray(key)})
  );
END $$;${
      dated
        ? `
CREATE INDEX ${name}_date_day__next ON ${reporting}.${name}__next (date_day);`
        : ""
    }`
  )
  .join("\n")}`;
  // A rebuild fills empty tables, and each piece holds its own rows, so the
  // copy is a plain insert: nothing to compare against or prune, and no
  // statement grows slower as the new table grows.
  const fillWhole = tables
    .map(
      ({ name }) =>
        `INSERT INTO ${reporting}.${name}__next SELECT * FROM ${source}.${name};`
    )
    .join("\n");
  const fillStatement = (
    table: TenantReportingContractTable,
    chunk: TenantReportingFillChunk
  ) =>
    `INSERT INTO ${reporting}.${table.name}__next SELECT * FROM ${source}.${table.name}${fillScope(chunk)};`;
  const swaps = tables
    .map(
      ({ dated, name }) => `DROP TABLE IF EXISTS ${reporting}.${name};
ALTER TABLE ${reporting}.${name}__next RENAME TO ${name};
ALTER INDEX ${reporting}.${name}_key__next RENAME TO ${name}_key;${
        dated
          ? `
ALTER INDEX ${reporting}.${name}_date_day__next RENAME TO ${name}_date_day;`
          : ""
      }`
    )
    .join("\n");
  const targets = tables
    .map(({ dated, key, name }) => `('${name}', ${keyArray(key)}, ${dated})`)
    .join(",\n      ");
  const loop =
    tables.length === 0
      ? ""
      : `  IF days.has_runs THEN
    FOR target IN
      SELECT * FROM (VALUES
        ${targets}
      ) AS contract_table(name, key, dated)
    LOOP
      IF target.dated AND NOT days.whole THEN
        PERFORM ${source}.publish_table(
          format('%I.%I', '${reporting}', target.name)::regclass,
          target.name, target.key, false, days.lower_bound, days.upper_bound
        );
      ELSE
        PERFORM ${source}.publish_table(
          format('%I.%I', '${reporting}', target.name)::regclass,
          target.name, target.key, true, NULL, NULL
        );
      END IF;
    END LOOP;
  END IF;
`;
  const swap = `DO $$
DECLARE
  kind "char";
BEGIN
${cleanup}
END $$;
${swaps}
CREATE TABLE IF NOT EXISTS ${reporting}.publish_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  published_at timestamptz
);
-- Each connection's latest finished run the tables hold, as an ISO time: a
-- reader compares it with the run its coverage comes from.
ALTER TABLE ${reporting}.publish_state
  ADD COLUMN IF NOT EXISTS finished_runs jsonb NOT NULL DEFAULT '{}'::jsonb;
-- The new tables hold the runs the rebuild recorded before it copied a row;
-- the next publish rewrites the days of any run that finished since.
INSERT INTO ${reporting}.publish_state (singleton, published_at, finished_runs)
SELECT true, now(), rebuild.finished_runs FROM ${source}.rebuild_state AS rebuild
ON CONFLICT (singleton) DO UPDATE
SET published_at = excluded.published_at, finished_runs = excluded.finished_runs;
-- A run calls this right after its success commits. It runs as the shared
-- owner, reads only committed generations through the source views, and is
-- idempotent: a retried or skipped call is caught up by the next one, which
-- rewrites the days of every run since the last publish.
CREATE OR REPLACE FUNCTION ${reporting}.${TENANT_REPORTING_PUBLISH_FUNCTION}()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $publish$
DECLARE
  target record;
  days record;
  previous_runs jsonb;
  published_runs jsonb;
BEGIN
  -- A publish takes the refresh's lock first, so it waits for a rebuild
  -- rather than meeting one halfway through its table swaps; two publishes of
  -- one tenant then serialize on its state row.
  PERFORM pg_advisory_xact_lock(hashtext('${plan.lockKey}${TENANT_REPORTING_VIEW_LOCK_SUFFIX}'));
  SELECT finished_runs INTO previous_runs
  FROM ${reporting}.publish_state WHERE singleton FOR UPDATE;
  -- Each statement below reads a fresh snapshot (READ COMMITTED), so the run
  -- marker is read before any table is copied: every run it names committed
  -- before the copies began, and every copy holds that run's rows. A run
  -- that commits during the copies is left out until the next publish.
  published_runs := ${source}.finished_runs();
  SELECT * INTO days
  FROM ${source}.published_days(coalesce(previous_runs, '{}'::jsonb), published_runs);
${loop}  UPDATE ${reporting}.publish_state
  SET published_at = now(), finished_runs = published_runs
  WHERE singleton;
END;
$publish$;
REVOKE ALL ON FUNCTION ${reporting}.${TENANT_REPORTING_PUBLISH_FUNCTION}() FROM PUBLIC;
-- The run publishes as the tenant's Airbyte writer, the credential it already
-- holds for the destination write. The writer may call the function and see
-- the schema's names, and reads nothing in it.
GRANT USAGE ON SCHEMA "${reporting}" TO "${plan.airbyteWriter}";
GRANT EXECUTE ON FUNCTION ${reporting}.${TENANT_REPORTING_PUBLISH_FUNCTION}() TO "${plan.airbyteWriter}";`;
  return { fillStatement, fillWhole, prepare, swap };
};

/** One piece of a rebuild's copy: see `tenantReportingFillChunks`. */
export interface TenantReportingFillChunk {
  readonly lowerBound: string | null;
  readonly upperBound: string | null;
  readonly whole: boolean;
}

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/**
 * The pieces a rebuild copies one table in, each its own short statement.
 *
 * An undated table is copied whole. A dated one is copied a few days at a
 * time across the days the tenant's runs read, then the days before and after
 * them, then rows with no day, so every row lands in exactly one piece and no
 * statement sorts more than a few days of rows.
 */
export const tenantReportingFillChunks = (
  table: Pick<TenantReportingContractTable, "dated">,
  days: { lowerBound: string | null; upperBound: string | null },
  chunkDays: number
): readonly TenantReportingFillChunk[] => {
  if (!table.dated) {
    return [{ lowerBound: null, upperBound: null, whole: true }];
  }
  if (!(days.lowerBound && days.upperBound)) {
    return [{ lowerBound: null, upperBound: null, whole: true }];
  }
  if (!(Number.isInteger(chunkDays) && chunkDays > 0)) {
    throw new Error("A rebuild copies at least one day per piece.");
  }
  if (days.lowerBound > days.upperBound) {
    throw new Error("A rebuild's first day cannot follow its last.");
  }
  const chunks: TenantReportingFillChunk[] = [
    { lowerBound: null, upperBound: days.lowerBound, whole: false },
  ];
  for (
    let start = days.lowerBound;
    start < days.upperBound;
    start = addDays(start, chunkDays)
  ) {
    const end = addDays(start, chunkDays);
    chunks.push({
      lowerBound: start,
      upperBound: end < days.upperBound ? end : days.upperBound,
      whole: false,
    });
  }
  chunks.push(
    { lowerBound: days.upperBound, upperBound: null, whole: false },
    { lowerBound: null, upperBound: null, whole: false }
  );
  return chunks;
};

/**
 * The advisory-lock suffix a reporting refresh takes.
 *
 * A refresh is not provisioning: it runs on a tenant that already holds its
 * schemas, and it runs again every time the enrolled profiles or the Direct
 * Load tables change. It takes its own subject so a refresh and a connection
 * add do not block each other, and so two refreshes of one tenant serialize.
 */
export const TENANT_REPORTING_VIEW_LOCK_SUFFIX = "-reporting-views";

/**
 * The advisory-lock suffix a whole refresh holds, from before it prepares
 * until after it swaps.
 *
 * A refresh in pieces commits between them, so the view lock alone would let
 * a second refresh rebuild the shared `__next` tables while the first is
 * still filling them, and the first would swap in a partial copy. A publish
 * never takes this lock, so runs keep publishing while a refresh fills.
 */
const TENANT_REPORTING_REFRESH_LOCK_SUFFIX = "-reporting-refresh";

/**
 * Refresh one tenant's Reporting Contract views and the reader's reach on them.
 *
 * The reach is the contract and only the contract: the refresh also revokes
 * any schema grant the reader holds on the tenant's Airbyte schemas, so a live
 * tenant provisioned before that rule converges by running this script.
 *
 * The script is idempotent, which is the whole convergence story. Provisioning
 * runs it once on a tenant whose Direct Load tables do not exist yet and gets
 * the typed placeholders; the same script run after the first sync replaces
 * each placeholder with the bound view. Nothing about it refuses an existing
 * tenant, so an already-provisioned tenant converges by running it rather than
 * by being provisioned again.
 *
 * It runs as the shared owner, which is the principal that owns every schema
 * in every tenant. The reporting reader holds no `CREATE` anywhere and never
 * runs this: it is the grantee, not the grantor.
 *
 * Two grants, because they answer two different questions. `ALTER DEFAULT
 * PRIVILEGES` runs first so every view the same transaction creates is
 * readable, and it keeps reaching views a later refresh creates. `GRANT SELECT
 * ON ALL TABLES` runs last and reaches whatever is already there, including
 * views an earlier refresh made before the default privileges existed.
 */
const renderTenantReportingViews = (
  contract: Pick<
    ReturnType<typeof reportingContractFor>,
    "connectionSchemaTokens" | "render" | "viewKeys" | "viewsForProfiles"
  >,
  plan: TenantDestinationPlan
) => {
  assertTenantDestinationPlan(plan);
  for (const { profile } of plan.connectionSchemas) {
    if (!Object.hasOwn(contract.connectionSchemaTokens, profile)) {
      throw new Error(
        `Tenant reporting refresh enrolls ${profile}, whose provider the deployment does not run.`
      );
    }
  }
  const connectionSchemas = Object.fromEntries(
    plan.connectionSchemas.map(({ finalSchema, profile }) => [
      profile,
      finalSchema,
    ])
  ) as Partial<Record<AdsSyncConnectionProfileKey, string>>;
  const sourceSchema = tenantReportingSourceSchema(plan.reportingSchema);
  // The contract's views compute it from raw rows. They live in the owner's
  // source schema, where the reader has no reach; the reader reads the tables
  // `publish_committed()` fills from them.
  const views = contract.render({
    connectionSchemas,
    controlSchema: plan.controlSchema,
    reportingSchema: sourceSchema,
  });
  // Agents call the action helpers in their own queries, so a tenant whose
  // views use them keeps a copy where the reader can reach it.
  const readerActionHelpers = views.includes("airbyte_action_sum")
    ? actionHelperFunctionsSql(plan.reportingSchema)
    : "";
  const tables = contract
    .viewsForProfiles(plan.connectionSchemas.map(({ profile }) => profile))
    .toSorted()
    .map((name): TenantReportingContractTable => {
      const key = contract.viewKeys[name];
      return { dated: key.includes("date_day"), key, name };
    });
  const contractTables = reportingContractTablesSql(
    plan,
    Object.keys(contract.viewKeys),
    tables
  );
  // The function sets the tenant's session scope for the ledger's row policy,
  // so it is VOLATILE. Each view calls it once, never once per raw row.
  const generationLookup = `CREATE OR REPLACE FUNCTION ${plan.reportingSchema}.committed_generation_ids(
  target_provider text,
  target_destination_schema text
) RETURNS SETOF bigint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $generation$
DECLARE
  previous_client_key text := current_setting('ads_sync.client_key', true);
BEGIN
  PERFORM set_config('ads_sync.client_key', '${plan.tenantKey}', true);
  BEGIN
    RETURN QUERY
      SELECT DISTINCT committed_generation.generation_id
      FROM ads_sync.sync_generation_ledger AS committed_generation
      JOIN ads_sync.sync_runs AS committed_run
        ON committed_run.id = committed_generation.run_id
       AND committed_run.status = 'succeeded'
      JOIN ads_sync.sync_stream_runs AS committed_stream_run
        ON committed_stream_run.id = committed_generation.stream_run_id
       AND committed_stream_run.status = 'succeeded'
      WHERE committed_generation.client_key = '${plan.tenantKey}'
        AND committed_run.client_key = '${plan.tenantKey}'
        AND committed_stream_run.client_key = '${plan.tenantKey}'
        AND committed_generation.provider = target_provider
        AND committed_generation.destination_schema = target_destination_schema;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
    RAISE;
  END;
  PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
END;
$generation$;
-- Only the owner's source views call it; the reader reads published tables.
REVOKE ALL ON FUNCTION ${plan.reportingSchema}.committed_generation_ids(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ${plan.reportingSchema}.committed_generation_ids(text, text) FROM "${plan.reportingReader}";`;
  // The reader reads the contract and nothing beneath it (ADR 0061). Its
  // schema reach is the shared owner's to take back, because the owner owns
  // every tenant schema and made the grant; without `USAGE` no table grant the
  // connector's writer made earlier is reachable either.
  // A declared connection whose schemas a lane has not created yet has no
  // reach to take back, and a bare REVOKE on it would abort the refresh.
  const revokeIfPresent = (schema: string) => `DO $$
BEGIN
  IF to_regnamespace('${schema}') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA "${schema}" FROM "${plan.reportingReader}";
  END IF;
END $$;`;
  const rawReach = plan.connectionSchemas
    .flatMap(({ finalSchema, rawSchema }) => [
      revokeIfPresent(finalSchema),
      revokeIfPresent(rawSchema),
    ])
    .join("\n");
  const lock = `SELECT pg_advisory_xact_lock(hashtext('${plan.lockKey}${TENANT_REPORTING_VIEW_LOCK_SUFFIX}'));`;
  const refreshLockKey = `hashtext('${plan.lockKey}${TENANT_REPORTING_REFRESH_LOCK_SUFFIX}')`;
  const prepareSql = `${lock}
DO $$
BEGIN
  IF to_regnamespace('${plan.reportingSchema}') IS NULL THEN
    RAISE EXCEPTION 'Ads Sync tenant reporting refresh requires a provisioned tenant reporting schema';
  END IF;
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA "${plan.reportingSchema}"
  GRANT SELECT ON TABLES TO "${plan.reportingReader}";
CREATE SCHEMA IF NOT EXISTS "${sourceSchema}" AUTHORIZATION "${plan.owner}";
REVOKE ALL ON SCHEMA "${sourceSchema}" FROM PUBLIC;
${generationLookup}
${views}
${readerActionHelpers}
${contractTables.prepare}`;
  const swapSql = `${lock}
${contractTables.swap}
-- The per-row lookup the views used before; nothing references it now.
DROP FUNCTION IF EXISTS ${plan.reportingSchema}.generation_is_committed(text, text, bigint);
GRANT SELECT ON ALL TABLES IN SCHEMA "${plan.reportingSchema}" TO "${plan.reportingReader}";
${rawReach}`;
  return {
    fillStatement: contractTables.fillStatement,
    // A session lock, taken on the one connection that runs every piece and
    // released after the swap, so two refreshes never share `__next` tables.
    lockSql: `SELECT pg_advisory_lock(${refreshLockKey})`,
    // A refresh in one transaction: provisioning, a tenant with little
    // history, and the tests run this. It waits for a refresh in pieces.
    oneShotSql: `BEGIN;
SELECT pg_advisory_xact_lock(${refreshLockKey});
${prepareSql}
${contractTables.fillWhole}
${swapSql}
COMMIT;`,
    prepareSql: `BEGIN;
${prepareSql}
COMMIT;`,
    runDaysSql: `SELECT lower_bound::text AS "lowerBound", upper_bound::text AS "upperBound" FROM ${sourceSchema}.run_days()`,
    swapSql: `BEGIN;
${swapSql}
COMMIT;`,
    tables,
    unlockSql: `SELECT pg_advisory_unlock(${refreshLockKey})`,
  };
};

/**
 * Refresh one tenant's views for the providers its deployment runs
 * (`reportingContractFor`). A source the deployment does not run adds nothing
 * to the script, and a plan that enrolls one of its profiles is refused.
 */
export const tenantReportingViewsSqlFor = (
  providers: readonly AdsSyncProvider[],
  plan: TenantDestinationPlan
) =>
  renderTenantReportingViews(reportingContractFor(providers), plan).oneShotSql;

/** `tenantReportingViewsSqlFor` over every provider in the package. */
export const tenantReportingViewsSql = (plan: TenantDestinationPlan) =>
  renderTenantReportingViews(reportingContract, plan).oneShotSql;

/**
 * The same refresh as `tenantReportingViewsSqlFor`, in parts a lane runs one
 * at a time, so no statement runs long on a tenant with a large history.
 *
 * `lockSql` takes a session lock that `unlockSql` releases; a lane runs every
 * part between them on that one connection, so two refreshes never fill the
 * same new tables. `prepareSql` builds the views and empty new tables in one
 * transaction.
 * `runDaysSql` answers the days the tenant's runs read, which
 * `tenantReportingFillChunks` cuts into pieces, and `fillStatement` copies one
 * piece of one table, each in its own transaction. `swapSql` puts the tables
 * in place and takes back the reader's raw reach in one transaction. Readers
 * keep the live tables or views until the swap commits.
 */
export const tenantReportingRefreshFor = (
  providers: readonly AdsSyncProvider[],
  plan: TenantDestinationPlan
) => {
  const {
    fillStatement,
    lockSql,
    prepareSql,
    runDaysSql,
    swapSql,
    tables,
    unlockSql,
  } = renderTenantReportingViews(reportingContractFor(providers), plan);
  return {
    fillStatement,
    lockSql,
    prepareSql,
    runDaysSql,
    swapSql,
    tables,
    unlockSql,
  };
};
