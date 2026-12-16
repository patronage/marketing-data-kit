/**
 * SQL DDL for the Ads Sync control schema and reporting views.
 *
 * The control schema is provider-neutral. The reporting view definitions
 * normalize each provider's Airbyte output tables into the shared
 * `ads_sync_reporting` views listed by each provider module's
 * `reportingViews`. Each provider's reporting SQL lives in its provider
 * folder as `providers/<id>/report-sql.ts`, and `sql/reporting-assembler.ts`
 * renders the contract from them.
 */
export {
  CONTROL_SCHEMA_MIGRATION_ID,
  controlSchemaCatalogSnapshotSql,
  controlSchemaMigrationInput,
  controlSchemaMigrationLedgerSql,
  controlSchemaSha256,
  controlSchemaSql,
  RETIRED_CONTROL_FUNCTIONS,
  RETIRED_CONTROL_TABLES,
  recordControlSchemaMigrationSql,
} from "./sql/control-schema.js";
export {
  POSTGRES_IDENTIFIER_MAX_LENGTH,
  POSTGRES_IDENTIFIER_PATTERN,
} from "./sql/identifiers.js";
export {
  ADS_SYNC_CONNECTION_PROFILE_KEYS,
  type AdsSyncConnectionProfileKey,
  adsSyncConnectionProfileKey,
  adsSyncConnectionProfileProvider,
  CONNECTION_PROFILE_PROVIDERS,
  CONNECTION_SCHEMA_TOKENS,
  REPORTING_CONTRACT_VIEW_NAMES,
  REPORTING_CONTRACT_VIEWS,
  type ReportingContractViewName,
  reportingContractViewsForProfiles,
  reportingViewProfiles,
} from "./sql/provider-set.js";
export {
  requiredReportingViewTables,
  reportingViewSql,
  reportingViewSqlFor,
  TENANT_REPORTING_PUBLISH_FUNCTION,
  TENANT_REPORTING_PUBLISH_MARGIN_DAYS,
  TENANT_REPORTING_VIEW_LOCK_SUFFIX,
  TENANT_REPORTING_SOURCE_SUFFIX,
  tenantReportingSourceSchema,
  tenantReportingViewRelation,
  tenantReportingViewsSql,
  tenantReportingViewsSqlFor,
  tenantReportingFillChunks,
  tenantReportingRefreshFor,
} from "./sql/reporting-views.js";
export type {
  TenantReportingContractTable,
  TenantReportingFillChunk,
} from "./sql/reporting-views.js";
export {
  SYNC_PROGRESS_POLICY_NAME,
  SYNC_PROGRESS_SOURCE_TABLES,
  SYNC_PROGRESS_VIEW_OWNER,
  syncProgressViewSql,
} from "./sql/sync-progress.js";
export {
  dropSingleTenantPolicySql,
  revokePublicSchemaUsageSql,
  SHARED_CONTROL_RUNTIME_GRANTS,
  SINGLE_TENANT_POLICY_NAME,
  sharedControlRuntimeGrantSql,
  TENANT_CLIENT_KEY_SETTING,
  TENANT_CONTROL_BOUNDARY_SQL,
  TENANT_POLICY_NAME,
  TENANT_SCOPED_CONTROL_TABLES,
  TENANT_TENANCY_SETTING,
} from "./sql/tenant-boundary.js";
export {
  TENANT_SCHEMA_PREFIX,
  TENANT_SCHEMA_SEPARATOR,
  type TenantConnectionSchemas,
  type TenantDestinationPlan,
  type TenantPrincipalRole,
  type TenantSchemaGrant,
  tenantConnectionFinalSchema,
  tenantConnectionGrantMatrix,
  tenantConnectionRawSchema,
  tenantConnectionSchemaSql,
  tenantControlSchema,
  tenantDestinationDefaultPrivilegesSql,
  tenantDestinationGrantMatrix,
  tenantDestinationSchemaSql,
  tenantProvisioningLockKey,
  tenantReportingSchema,
  tenantSchemaName,
  tenantSchemaPrefix,
} from "./sql/tenant-destination.js";
