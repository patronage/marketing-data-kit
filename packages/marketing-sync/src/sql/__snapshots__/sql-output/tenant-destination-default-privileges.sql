BEGIN;
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas-default-privileges'));
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_google_ads"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_google_ads" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_google_ads"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_google_ads" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_ads"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_ads" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_ads"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_ads" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_google_search_console"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_google_search_console" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_google_search_console"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_google_search_console" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_google_search_console" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_metadata" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_metadata" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" TO "ads_sync_shared_migration_owner";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance"
  REVOKE ALL ON TABLES FROM "tenant_alpha_reporting_reader";
REVOKE ALL ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" FROM "tenant_alpha_reporting_reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance"
  GRANT SELECT ON TABLES TO "ads_sync_shared_migration_owner";
GRANT SELECT ON ALL TABLES IN SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" TO "ads_sync_shared_migration_owner";
COMMIT;