BEGIN;
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas-reporting-refresh'));
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas-reporting-views'));
DO $$
BEGIN
  IF to_regnamespace('t_tenant_alpha__ads_sync_reporting') IS NULL THEN
    RAISE EXCEPTION 'Ads Sync tenant reporting refresh requires a provisioned tenant reporting schema';
  END IF;
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__ads_sync_reporting"
  GRANT SELECT ON TABLES TO "tenant_alpha_reporting_reader";
CREATE SCHEMA IF NOT EXISTS "t_tenant_alpha__ads_sync_reporting_source" AUTHORIZATION "ads_sync_shared_migration_owner";
REVOKE ALL ON SCHEMA "t_tenant_alpha__ads_sync_reporting_source" FROM PUBLIC;
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting.committed_generation_ids(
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
  PERFORM set_config('ads_sync.client_key', 'tenant-alpha', true);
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
      WHERE committed_generation.client_key = 'tenant-alpha'
        AND committed_run.client_key = 'tenant-alpha'
        AND committed_stream_run.client_key = 'tenant-alpha'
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
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting.committed_generation_ids(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting.committed_generation_ids(text, text) FROM "tenant_alpha_reporting_reader";

DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.ads_ad_daily;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.meta_ad_creative_context;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.ads_group_daily;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.ads_campaign_daily;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.gsc_query_page_daily;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.ads_ad_context;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.google_ads_keyword_daily;
DROP VIEW IF EXISTS t_tenant_alpha__ads_sync_reporting_source.google_ads_search_term_daily;

DO $$
BEGIN
  IF to_regclass('t_tenant_alpha__airbyte_google_search_console.search_analytics_query_page') IS NOT NULL THEN
    EXECUTE $view$
      CREATE OR REPLACE VIEW t_tenant_alpha__ads_sync_reporting_source.gsc_query_page_daily AS
      SELECT
        property,
        search_type,
        date_day,
        query,
        page,
        impressions,
        clicks,
        ctr,
        position,
        source_table,
        source_generation_id,
        extracted_at,
        raw_record_id
      FROM (
        SELECT
          g.site_url AS property,
          g.search_type,
          g.date::date AS date_day,
          g.query,
          g.page,
          NULLIF(g.impressions::text, '')::numeric AS impressions,
          NULLIF(g.clicks::text, '')::numeric AS clicks,
          NULLIF(g.ctr::text, '')::numeric AS ctr,
          NULLIF(g.position::text, '')::numeric AS position,
          't_tenant_alpha__airbyte_google_search_console.search_analytics_query_page'::text AS source_table,
          g._airbyte_generation_id::text AS source_generation_id,
          g._airbyte_extracted_at::timestamptz AS extracted_at,
          g._airbyte_raw_id::text AS raw_record_id,
          row_number() OVER (
            PARTITION BY g.site_url, g.search_type, g.date, g.query, g.page
            ORDER BY
              g._airbyte_extracted_at DESC NULLS LAST,
              g._airbyte_raw_id DESC NULLS LAST
          ) AS row_rank
        FROM t_tenant_alpha__airbyte_google_search_console.search_analytics_query_page AS g
        WHERE NULLIF(to_jsonb(g) ->> '_airbyte_generation_id', '')::bigint IN (
          SELECT committed.generation_id
          FROM t_tenant_alpha__ads_sync_reporting.committed_generation_ids('google_search_console', 't_tenant_alpha__airbyte_google_search_console') AS committed(generation_id)
        )
      ) AS ranked
      WHERE row_rank = 1
    $view$;
  ELSE
    EXECUTE $view$
      CREATE OR REPLACE VIEW t_tenant_alpha__ads_sync_reporting_source.gsc_query_page_daily AS
      SELECT
        NULL::text AS property,
        NULL::text AS search_type,
        NULL::date AS date_day,
        NULL::text AS query,
        NULL::text AS page,
        NULL::numeric AS impressions,
        NULL::numeric AS clicks,
        NULL::numeric AS ctr,
        NULL::numeric AS position,
        NULL::text AS source_table,
        NULL::text AS source_generation_id,
        NULL::timestamptz AS extracted_at,
        NULL::text AS raw_record_id
      WHERE false
    $view$;
  END IF;
END $$;


-- A key column holding free text (a Search Console query or page URL) can
-- outgrow a B-tree index row, so the unique index holds its digest instead.
-- The publish's conflict target names the same terms.
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting_source.contract_key_terms(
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
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting_source.finished_runs()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $finished$
DECLARE
  previous_client_key text := current_setting('ads_sync.client_key', true);
  result record;
BEGIN
  PERFORM set_config('ads_sync.client_key', 'tenant-alpha', true);
  BEGIN
    SELECT COALESCE(jsonb_object_agg(latest.connection_id, latest.finished_at), '{}'::jsonb) AS runs
    INTO result
    FROM (
      SELECT run.connection_id, max(run.finished_at) AS finished_at
      FROM ads_sync.sync_runs AS run
      WHERE run.client_key = 'tenant-alpha'
        AND run.connection_id IS NOT NULL
        AND run.finished_at IS NOT NULL
      GROUP BY run.connection_id
    ) AS latest;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
    RAISE;
  END;
  PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
  RETURN result.runs;
END;
$finished$;
-- The days the tenant's committed runs read, from the first window's start to
-- the last one's end; a rebuild copies them in pieces.
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting_source.run_days(
  OUT lower_bound date,
  OUT upper_bound date
)
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $days$
DECLARE
  previous_client_key text := current_setting('ads_sync.client_key', true);
  result record;
BEGIN
  PERFORM set_config('ads_sync.client_key', 'tenant-alpha', true);
  BEGIN
    SELECT
      min(coalesce(
        run.window_start,
        (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz
      ))::date AS lower_bound,
      max(coalesce(
        run.window_end,
        (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
      ))::date + 1 AS upper_bound
    INTO result
    FROM ads_sync.sync_runs AS run
    WHERE run.client_key = 'tenant-alpha'
      AND run.status = 'succeeded';
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
    RAISE;
  END;
  PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
  lower_bound := result.lower_bound;
  upper_bound := result.upper_bound;
END;
$days$;
-- The days the runs between two markers read, widened by the margin. A run
-- with no recorded window could have written any day, so it asks for all.
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting_source.published_days(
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
DECLARE
  previous_client_key text := current_setting('ads_sync.client_key', true);
  result record;
BEGIN
  PERFORM set_config('ads_sync.client_key', 'tenant-alpha', true);
  BEGIN
    SELECT
      count(*) > 0 AS has_runs,
      bool_or(coalesce(
        run.window_start,
        (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz
      ) IS NULL OR coalesce(
        run.window_end,
        (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
      ) IS NULL) AS whole,
      min(coalesce(
        run.window_start,
        (run.workflow_params #>> '{qualifiedRun,window,windowStart}')::timestamptz
      ))::date - 2 AS lower_bound,
      max(coalesce(
        run.window_end,
        (run.workflow_params #>> '{qualifiedRun,window,windowEnd}')::timestamptz
      ))::date + 1 + 2 AS upper_bound
    INTO result
    FROM ads_sync.sync_runs AS run
    WHERE run.client_key = 'tenant-alpha'
      AND run.status = 'succeeded'
      AND run.finished_at IS NOT NULL
      AND run.finished_at <= (current ->> run.connection_id)::timestamptz
      AND (
        previous ->> run.connection_id IS NULL
        OR run.finished_at > (previous ->> run.connection_id)::timestamptz
      );
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
    RAISE;
  END;
  PERFORM set_config('ads_sync.client_key', coalesce(previous_client_key, ''), true);
  has_runs := result.has_runs;
  whole := coalesce(result.whole, false);
  lower_bound := result.lower_bound;
  upper_bound := result.upper_bound;
END;
$days$;
-- Make one contract table match its view over some days: every day when
-- `whole`, rows with no day when neither bound is set, else the days in
-- [lower_bound, upper_bound) with either end open. The upsert writes only
-- rows whose value changed and the delete removes keys the view no longer
-- holds in that scope; the view runs once, and only over that scope, because
-- a day filter reaches beneath its deduplication.
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting_source.publish_table(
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
  key_terms := t_tenant_alpha__ads_sync_reporting_source.contract_key_terms(destination, key);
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
    destination, column_list, 't_tenant_alpha__ads_sync_reporting_source', view_name, key_terms, assignments,
    format(key_value, 'contract_row.'), scope, format(key_value, 'source_row.')
  );
END;
$copy$;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting_source.contract_key_terms(regclass, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting_source.finished_runs() FROM PUBLIC;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting_source.run_days() FROM PUBLIC;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting_source.published_days(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting_source.publish_table(regclass, text, text[], boolean, date, date) FROM PUBLIC;
CREATE TABLE IF NOT EXISTS t_tenant_alpha__ads_sync_reporting_source.rebuild_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  finished_runs jsonb NOT NULL
);
INSERT INTO t_tenant_alpha__ads_sync_reporting_source.rebuild_state (singleton, finished_runs)
VALUES (true, t_tenant_alpha__ads_sync_reporting_source.finished_runs())
ON CONFLICT (singleton) DO UPDATE SET finished_runs = excluded.finished_runs;
DROP TABLE IF EXISTS t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next;
CREATE TABLE t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next AS SELECT * FROM t_tenant_alpha__ads_sync_reporting_source.gsc_query_page_daily WITH NO DATA;
DO $$
BEGIN
  EXECUTE format(
    'CREATE UNIQUE INDEX gsc_query_page_daily_key__next ON t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next (%s) NULLS NOT DISTINCT',
    t_tenant_alpha__ads_sync_reporting_source.contract_key_terms('t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next'::regclass, ARRAY['property', 'search_type', 'query', 'page', 'date_day']::text[])
  );
END $$;
CREATE INDEX gsc_query_page_daily_date_day__next ON t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next (date_day);
INSERT INTO t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next SELECT * FROM t_tenant_alpha__ads_sync_reporting_source.gsc_query_page_daily;
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas-reporting-views'));
DO $$
DECLARE
  kind "char";
BEGIN
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'ads_ad_context';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.ads_ad_context;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.ads_ad_context;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'ads_ad_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.ads_ad_daily;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.ads_ad_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'ads_campaign_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.ads_campaign_daily;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.ads_campaign_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'ads_group_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.ads_group_daily;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.ads_group_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'google_ads_keyword_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.google_ads_keyword_daily;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.google_ads_keyword_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'google_ads_search_term_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.google_ads_search_term_daily;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.google_ads_search_term_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'gsc_query_page_daily';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily;
  END IF;
  SELECT relation.relkind INTO kind
  FROM pg_class AS relation
  JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 't_tenant_alpha__ads_sync_reporting' AND relation.relname = 'meta_ad_creative_context';
  IF kind = 'v' THEN
    DROP VIEW t_tenant_alpha__ads_sync_reporting.meta_ad_creative_context;
  ELSIF kind = 'r' THEN
    DROP TABLE t_tenant_alpha__ads_sync_reporting.meta_ad_creative_context;
  END IF;
END $$;
DROP TABLE IF EXISTS t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily;
ALTER TABLE t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily__next RENAME TO gsc_query_page_daily;
ALTER INDEX t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily_key__next RENAME TO gsc_query_page_daily_key;
ALTER INDEX t_tenant_alpha__ads_sync_reporting.gsc_query_page_daily_date_day__next RENAME TO gsc_query_page_daily_date_day;
CREATE TABLE IF NOT EXISTS t_tenant_alpha__ads_sync_reporting.publish_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  published_at timestamptz
);
-- Each connection's latest finished run the tables hold, as an ISO time: a
-- reader compares it with the run its coverage comes from.
ALTER TABLE t_tenant_alpha__ads_sync_reporting.publish_state
  ADD COLUMN IF NOT EXISTS finished_runs jsonb NOT NULL DEFAULT '{}'::jsonb;
-- The new tables hold the runs the rebuild recorded before it copied a row;
-- the next publish rewrites the days of any run that finished since.
INSERT INTO t_tenant_alpha__ads_sync_reporting.publish_state (singleton, published_at, finished_runs)
SELECT true, now(), rebuild.finished_runs FROM t_tenant_alpha__ads_sync_reporting_source.rebuild_state AS rebuild
ON CONFLICT (singleton) DO UPDATE
SET published_at = excluded.published_at, finished_runs = excluded.finished_runs;
-- A run calls this right after its success commits. It runs as the shared
-- owner, reads only committed generations through the source views, and is
-- idempotent: a retried or skipped call is caught up by the next one, which
-- rewrites the days of every run since the last publish.
CREATE OR REPLACE FUNCTION t_tenant_alpha__ads_sync_reporting.publish_committed()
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
  PERFORM pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas-reporting-views'));
  SELECT finished_runs INTO previous_runs
  FROM t_tenant_alpha__ads_sync_reporting.publish_state WHERE singleton FOR UPDATE;
  -- Each statement below reads a fresh snapshot (READ COMMITTED), so the run
  -- marker is read before any table is copied: every run it names committed
  -- before the copies began, and every copy holds that run's rows. A run
  -- that commits during the copies is left out until the next publish.
  published_runs := t_tenant_alpha__ads_sync_reporting_source.finished_runs();
  SELECT * INTO days
  FROM t_tenant_alpha__ads_sync_reporting_source.published_days(coalesce(previous_runs, '{}'::jsonb), published_runs);
  IF days.has_runs THEN
    FOR target IN
      SELECT * FROM (VALUES
        ('gsc_query_page_daily', ARRAY['property', 'search_type', 'query', 'page', 'date_day']::text[], true)
      ) AS contract_table(name, key, dated)
    LOOP
      IF target.dated AND NOT days.whole THEN
        PERFORM t_tenant_alpha__ads_sync_reporting_source.publish_table(
          format('%I.%I', 't_tenant_alpha__ads_sync_reporting', target.name)::regclass,
          target.name, target.key, false, days.lower_bound, days.upper_bound
        );
      ELSE
        PERFORM t_tenant_alpha__ads_sync_reporting_source.publish_table(
          format('%I.%I', 't_tenant_alpha__ads_sync_reporting', target.name)::regclass,
          target.name, target.key, true, NULL, NULL
        );
      END IF;
    END LOOP;
  END IF;
  UPDATE t_tenant_alpha__ads_sync_reporting.publish_state
  SET published_at = now(), finished_runs = published_runs
  WHERE singleton;
END;
$publish$;
REVOKE ALL ON FUNCTION t_tenant_alpha__ads_sync_reporting.publish_committed() FROM PUBLIC;
-- The run publishes as the tenant's Airbyte writer, the credential it already
-- holds for the destination write. The writer may call the function and see
-- the schema's names, and reads nothing in it.
GRANT USAGE ON SCHEMA "t_tenant_alpha__ads_sync_reporting" TO "tenant_alpha_airbyte_writer";
GRANT EXECUTE ON FUNCTION t_tenant_alpha__ads_sync_reporting.publish_committed() TO "tenant_alpha_airbyte_writer";
-- The per-row lookup the views used before; nothing references it now.
DROP FUNCTION IF EXISTS t_tenant_alpha__ads_sync_reporting.generation_is_committed(text, text, bigint);
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__ads_sync_reporting" TO "tenant_alpha_reporting_reader";
DO $$
BEGIN
  IF to_regnamespace('t_tenant_alpha__airbyte_google_search_console') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA "t_tenant_alpha__airbyte_google_search_console" FROM "tenant_alpha_reporting_reader";
  END IF;
END $$;
DO $$
BEGIN
  IF to_regnamespace('t_tenant_alpha__airbyte_raw_google_search_console') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console" FROM "tenant_alpha_reporting_reader";
  END IF;
END $$;
COMMIT;