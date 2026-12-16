INSERT INTO ads_sync.schema_migrations (id, sha256, catalog_snapshot)
SELECT 'control-schema', 'c9113af8124082b4f19797ab9ccdf9b0f3dcb450de780f2a395a33a353d374e9', catalog_snapshot
FROM (
SELECT jsonb_build_object(
  'schemas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', namespace.nspname,
      'owner', pg_get_userbyid(namespace.nspowner),
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(namespace.nspacl) AS acl
      ), '[]'::jsonb)
    ) ORDER BY namespace.nspname)
    FROM pg_namespace AS namespace
    WHERE namespace.nspname IN (
      'ads_sync',
      'ads_sync_reporting',
      'airbyte_internal',
      'airbyte_google_ads',
      'airbyte_meta_ads',
      'airbyte_meta_ads_metadata'
    )
  ), '[]'::jsonb),
  'relations', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'name', relation.relname,
      'kind', relation.relkind,
      'owner', pg_get_userbyid(relation.relowner),
      'persistence', relation.relpersistence,
      'rowSecurity', relation.relrowsecurity,
      'forceRowSecurity', relation.relforcerowsecurity,
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(relation.relacl) AS acl
      ), '[]'::jsonb),
      'viewDefinition', CASE
        WHEN relation.relkind IN ('v', 'm') THEN pg_get_viewdef(relation.oid, true)
        ELSE NULL
      END
    ) ORDER BY namespace.nspname, relation.relname)
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
  ), '[]'::jsonb),
  'columns', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'position', attribute.attnum,
      'name', attribute.attname,
      'type', pg_catalog.format_type(attribute.atttypid, attribute.atttypmod),
      'notNull', attribute.attnotnull,
      'identity', attribute.attidentity,
      'generated', attribute.attgenerated,
      'default', pg_get_expr(default_value.adbin, default_value.adrelid),
      'collation', CASE
        WHEN attribute.attcollation = 0 THEN NULL
        ELSE collation_namespace.nspname || '.' || collation_row.collname
      END
    ) ORDER BY namespace.nspname, relation.relname, attribute.attnum)
    FROM pg_attribute AS attribute
    JOIN pg_class AS relation ON relation.oid = attribute.attrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    LEFT JOIN pg_attrdef AS default_value
      ON default_value.adrelid = attribute.attrelid
      AND default_value.adnum = attribute.attnum
    LEFT JOIN pg_collation AS collation_row
      ON collation_row.oid = attribute.attcollation
    LEFT JOIN pg_namespace AS collation_namespace
      ON collation_namespace.oid = collation_row.collnamespace
    WHERE namespace.nspname = 'ads_sync'
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ), '[]'::jsonb),
  'constraints', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'name', constraint_row.conname,
      'type', constraint_row.contype,
      'definition', pg_get_constraintdef(constraint_row.oid, true),
      'validated', constraint_row.convalidated,
      'deferrable', constraint_row.condeferrable,
      'deferred', constraint_row.condeferred
    ) ORDER BY namespace.nspname, relation.relname, constraint_row.conname)
    FROM pg_constraint AS constraint_row
    JOIN pg_class AS relation ON relation.oid = constraint_row.conrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'indexes', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'relation', relation.relname,
      'name', index_relation.relname,
      'definition', pg_get_indexdef(index_row.indexrelid),
      'valid', index_row.indisvalid,
      'ready', index_row.indisready,
      'live', index_row.indislive
    ) ORDER BY namespace.nspname, relation.relname, index_relation.relname)
    FROM pg_index AS index_row
    JOIN pg_class AS relation ON relation.oid = index_row.indrelid
    JOIN pg_class AS index_relation ON index_relation.oid = index_row.indexrelid
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'functions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'name', procedure_row.proname,
      'identityArguments', pg_get_function_identity_arguments(procedure_row.oid),
      'owner', pg_get_userbyid(procedure_row.proowner),
      'definition', pg_get_functiondef(procedure_row.oid)
    ) ORDER BY namespace.nspname, procedure_row.proname, pg_get_function_identity_arguments(procedure_row.oid))
    FROM pg_proc AS procedure_row
    JOIN pg_namespace AS namespace ON namespace.oid = procedure_row.pronamespace
    WHERE namespace.nspname = 'ads_sync'
  ), '[]'::jsonb),
  'defaultPrivileges', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', namespace.nspname,
      'owner', owner.rolname,
      'objectType', default_acl.defaclobjtype,
      'acl', COALESCE((
        SELECT jsonb_agg(acl::text ORDER BY acl::text)
        FROM unnest(default_acl.defaclacl) AS acl
      ), '[]'::jsonb)
    ) ORDER BY namespace.nspname, owner.rolname, default_acl.defaclobjtype)
    FROM pg_default_acl AS default_acl
    JOIN pg_namespace AS namespace ON namespace.oid = default_acl.defaclnamespace
    JOIN pg_roles AS owner ON owner.oid = default_acl.defaclrole
    WHERE namespace.nspname IN (
      'ads_sync',
      'ads_sync_reporting',
      'airbyte_internal',
      'airbyte_google_ads',
      'airbyte_meta_ads',
      'airbyte_meta_ads_metadata'
    )
  ), '[]'::jsonb)
) AS catalog_snapshot
) AS live_catalog
ON CONFLICT (id) DO UPDATE
SET sha256 = EXCLUDED.sha256,
  catalog_snapshot = EXCLUDED.catalog_snapshot,
  applied_at = now();