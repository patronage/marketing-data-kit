/**
 * The hosted per-tenant layout a demo tenant's replay lands in: the layout
 * Loop reads, as the package renders it for a real tenant.
 *
 * A tenant of the shared warehouse owns a control schema, a reporting schema,
 * and a Direct Load and raw schema per enrolled profile, all named from its
 * Client Key. Its views read the shared `ads_sync` control ledger, filtered
 * to its Client Key. The DDL here is the package's own tenant provisioning,
 * reporting refresh and default-privilege scripts, unchanged, with each
 * script's `BEGIN` and `COMMIT` taken off so the seed runs them inside its
 * one transaction.
 */
import { ADS_SYNC_CONNECTION_PROFILE_KEYS } from "../sql/provider-set.js";
import type { AdsSyncConnectionProfileKey } from "../sql/provider-set.js";
import {
  TENANT_REPORTING_PUBLISH_FUNCTION,
  tenantReportingSourceSchema,
  tenantReportingViewsSql,
} from "../sql/reporting-views.js";
import {
  tenantConnectionFinalSchema,
  tenantConnectionRawSchema,
  tenantControlSchema,
  tenantDestinationDefaultPrivilegesSql,
  tenantDestinationSchemaSql,
  tenantProvisioningLockKey,
  tenantReportingSchema,
} from "../sql/tenant-destination.js";
import type { TenantDestinationPlan } from "../sql/tenant-destination.js";
import { directLoadTableSql, profileRelations } from "./direct-load.js";
import type { ReplayTarget } from "./load.js";

/** Who the tenant's schemas are for. Every name is an existing role. */
export interface ReplayTenant {
  /** The tenant's Airbyte writer; the layout grants it, nothing writes as it. */
  readonly airbyteWriter: string;
  /** The role that owns the tenant's schemas and runs the seed. */
  readonly owner: string;
  /** The tenant's reporting reader: the role Loop reads the tenant as. */
  readonly reportingReader: string;
  /** The tenant's Loop Client Key. */
  readonly tenantKey: string;
}

/** The provisioning plan for a tenant that enrolls `profiles`. */
export const tenantReplayPlan = (
  tenant: ReplayTenant,
  profiles: readonly AdsSyncConnectionProfileKey[]
): TenantDestinationPlan => ({
  airbyteWriter: tenant.airbyteWriter,
  connectionSchemas: profiles.map((profile) => ({
    finalSchema: tenantConnectionFinalSchema(tenant.tenantKey, profile),
    profile,
    rawSchema: tenantConnectionRawSchema(tenant.tenantKey, profile),
  })),
  controlSchema: tenantControlSchema(tenant.tenantKey),
  lockKey: tenantProvisioningLockKey(tenant.tenantKey),
  owner: tenant.owner,
  reportingReader: tenant.reportingReader,
  reportingSchema: tenantReportingSchema(tenant.tenantKey),
  tenantKey: tenant.tenantKey,
});

/** Where a tenant's replayed rows and control evidence land. */
export const tenantReplayTarget = (tenantKey: string): ReplayTarget => ({
  destinationSchema: (profile) =>
    tenantConnectionFinalSchema(tenantKey, profile),
  // Keys and profiles carry no `/`, so no two tenants share an id.
  idPrefix: `${tenantKey}/`,
  publishSql: `SELECT ${tenantReportingSchema(tenantKey)}.${TENANT_REPORTING_PUBLISH_FUNCTION}()`,
  reportingSchema: tenantReportingSchema(tenantKey),
});

/**
 * Every schema the tenant could own, whichever profiles it enrolls: the set a
 * fresh start clears.
 */
export const tenantReplaySchemas = (tenantKey: string): readonly string[] => [
  tenantControlSchema(tenantKey),
  tenantReportingSchema(tenantKey),
  tenantReportingSourceSchema(tenantReportingSchema(tenantKey)),
  ...ADS_SYNC_CONNECTION_PROFILE_KEYS.flatMap((profile) => [
    tenantConnectionFinalSchema(tenantKey, profile),
    tenantConnectionRawSchema(tenantKey, profile),
  ]),
];

const TRANSACTION_START = "BEGIN;\n";
const TRANSACTION_END = "\nCOMMIT;";

/** A one-transaction script without its `BEGIN` and `COMMIT`. */
function transactionBody(script: string) {
  if (
    !script.startsWith(TRANSACTION_START) ||
    !script.endsWith(TRANSACTION_END)
  ) {
    throw new Error(
      "A tenant script no longer reads as one BEGIN ... COMMIT transaction, so the seed cannot run it inside its own"
    );
  }
  return script.slice(TRANSACTION_START.length, -TRANSACTION_END.length);
}

/**
 * The DDL for an absent tenant, in a deployment's order: schemas and grants,
 * the tables Direct Load creates, the reader's reach on them, then the views,
 * which bind to the tables that exist when they are created.
 */
export function tenantReplaySchemaSql(
  plan: TenantDestinationPlan
): readonly string[] {
  return [
    transactionBody(tenantDestinationSchemaSql(plan)),
    ...plan.connectionSchemas.flatMap(({ finalSchema, profile }) =>
      profileRelations(profile).map((relation) =>
        directLoadTableSql(finalSchema, profile, relation)
      )
    ),
    transactionBody(tenantDestinationDefaultPrivilegesSql(plan)),
    transactionBody(tenantReportingViewsSql(plan)),
  ];
}
