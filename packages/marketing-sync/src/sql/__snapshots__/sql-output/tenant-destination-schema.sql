BEGIN;
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas'));
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.schemata
    WHERE schema_name IN ('t_tenant_alpha__ads_sync', 't_tenant_alpha__ads_sync_reporting', 't_tenant_alpha__airbyte_google_ads', 't_tenant_alpha__airbyte_raw_google_ads', 't_tenant_alpha__airbyte_google_search_console', 't_tenant_alpha__airbyte_raw_google_search_console', 't_tenant_alpha__airbyte_meta_ads_metadata', 't_tenant_alpha__airbyte_raw_meta_ads_metadata', 't_tenant_alpha__airbyte_meta_ads_performance', 't_tenant_alpha__airbyte_raw_meta_ads_performance')
  ) THEN
    RAISE EXCEPTION 'Ads Sync tenant provisioning requires all target schemas to be absent';
  END IF;
END $$;
CREATE SCHEMA "t_tenant_alpha__ads_sync" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__ads_sync_reporting" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_google_ads" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_raw_google_ads" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_google_search_console" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" AUTHORIZATION "ads_sync_shared_migration_owner";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_google_ads" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_raw_google_ads" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_google_search_console" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" TO "tenant_alpha_airbyte_writer";
GRANT USAGE ON SCHEMA "t_tenant_alpha__ads_sync_reporting" TO "tenant_alpha_reporting_reader";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__ads_sync_reporting" TO "tenant_alpha_reporting_reader";
COMMIT;