BEGIN;
SELECT pg_advisory_xact_lock(hashtext('t_tenant_alpha-ads-sync-tenant-schemas'));
DO $$
BEGIN
  IF (
    SELECT count(*) FROM information_schema.schemata
    WHERE schema_name IN ('t_tenant_alpha__ads_sync', 't_tenant_alpha__ads_sync_reporting')
  ) <> 2 THEN
    RAISE EXCEPTION 'Ads Sync tenant connection add requires a provisioned tenant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.schemata
    WHERE schema_name IN ('t_tenant_alpha__airbyte_meta_ads_performance', 't_tenant_alpha__airbyte_raw_meta_ads_performance')
  ) THEN
    RAISE EXCEPTION 'Ads Sync tenant connection add requires the connection schemas to be absent';
  END IF;
END $$;
CREATE SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" AUTHORIZATION "ads_sync_shared_migration_owner";
CREATE SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" AUTHORIZATION "ads_sync_shared_migration_owner";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_meta_ads_performance" TO "tenant_alpha_airbyte_writer";
GRANT USAGE, CREATE ON SCHEMA "t_tenant_alpha__airbyte_raw_meta_ads_performance" TO "tenant_alpha_airbyte_writer";
COMMIT;