/**
 * Tenant reporting access for a Qualified Run (ADR 0053, ADR 0054).
 *
 * A Qualified Run touches two different databases through two different
 * identities:
 *
 * - the **control store** — `ads_sync.sync_connections`, `sync_runs`, leases,
 *   state commits, artifacts, and errors. It is shared, it is reached through
 *   the shared Hyperdrive as the shared control-runtime identity, and every
 *   transaction states the tenant it acts for (`run-control.ts`).
 * - the **tenant reporting schemas** — the Airbyte Direct Load tables and the
 *   reporting views of exactly one tenant. The control-runtime identity holds
 *   no grant on them, so the shared Hyperdrive cannot reach them at all.
 *
 * This module owns the second half. It resolves the tenant's **reporting
 * reader** credential at dispatch, emits one non-secret receipt for the run,
 * opens a direct connection for that run only, and closes it afterwards.
 *
 * Three rules make it a boundary rather than a second connection string:
 *
 * 1. **No fallback.** Every refusal is named and terminal. Tenant data is
 *    never read through the shared Hyperdrive, so an absent credential fails
 *    the run instead of degrading it.
 * 2. **Exact pins.** The reader entry is immutable and version-pinned, and
 *    the version rides in the entry name (ADR 0054 decision 1). A name whose
 *    handle, property, or version disagrees with what the run asks for is two
 *    different credentials, and it is refused.
 * 3. **Receipt before material.** The run emits its receipt before the URL
 *    reaches a connection, and the receipt carries no value, no fragment of a
 *    value, no length, and no hash.
 *
 * The Airbyte **writer** credential is not this module's concern. Airbyte
 * consumes it through the destination connector config; the runner never
 * holds it.
 */
import {
  assertClientKey,
  DESTINATION_HANDLE_SUBJECT as REPORTING_HANDLE_SUBJECT,
  OPTIONAL_TENANT_DESTINATION_CREDENTIAL_ROLES,
  tenantCredentialHandle,
  tenantCredentialHandleKey,
} from "./credentials.js";
import { assertReceiptCarriesNoValue } from "./run-custody.js";
import type { SecretRef, TenantSecretStore } from "./run-custody.js";
import {
  tenantReportingSchema,
  tenantReportingSourceSchema,
  tenantReportingViewRelation,
} from "./sql.js";

export {
  ADS_SYNC_HANDLE_OPERATION as TENANT_REPORTING_HANDLE_OPERATION,
  DESTINATION_HANDLE_SUBJECT as TENANT_REPORTING_HANDLE_SUBJECT,
} from "./credentials.js";

/** The Credential Role the tenant's reporting reader fills. */
export const [TENANT_REPORTING_READER_ROLE] =
  OPTIONAL_TENANT_DESTINATION_CREDENTIAL_ROLES;

/**
 * The largest value one Cloudflare Secrets Store entry holds.
 *
 * A PlanetScale Postgres connection string is the longest value this custody
 * lane stores, so the cap is checked before an entry is trusted. The check
 * measures; it never displays the value or any part of it.
 */
export const SECRETS_STORE_VALUE_MAX_BYTES = 1024;

/**
 * Measures one stored value in bytes.
 *
 * The measurement exists so a store entry can be held against the cap without
 * anything reading, logging, or returning the value itself. UTF-8 bytes are
 * the unit the store counts in, so the length of the string is not enough.
 */
export function secretsStoreValueByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Every reason the reporting lane refuses to open a tenant connection. */
export const TENANT_REPORTING_REFUSAL_REASONS = [
  "reporting_credential_absent",
  "reporting_credential_ambiguous",
  "reporting_credential_oversized",
  "reporting_credential_unpinned",
  "reporting_connect_failed",
  "reporting_read_failed",
  "reporting_scope_mismatch",
  "reporting_store_unbound",
] as const;

export type TenantReportingRefusalReason =
  (typeof TENANT_REPORTING_REFUSAL_REASONS)[number];

/**
 * A named, terminal refusal of tenant reporting access.
 *
 * The reason is the outcome the run reports. It is never a signal to retry on
 * another connection: there is no other connection that may read tenant data.
 */
export class TenantReportingCustodyError extends Error {
  override name = "TenantReportingCustodyError";
  readonly reason: TenantReportingRefusalReason;

  constructor(reason: TenantReportingRefusalReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * The Logical Secret Handle of one tenant's shared-warehouse credentials.
 *
 * The derivation is mechanical, so the runtime never receives a handle on the
 * wire and never types one by hand. It mirrors the handle the enrollment lane
 * writes for the same tenant.
 */
export function tenantReportingHandle(clientKey: string): string {
  try {
    assertClientKey(clientKey);
  } catch {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      `${clientKey} is not a Client Key; the reporting handle cannot be derived`
    );
  }
  return tenantCredentialHandle(
    clientKey,
    TENANT_REPORTING_READER_ROLE,
    REPORTING_HANDLE_SUBJECT
  );
}

/**
 * The lowercased handle key a derived store entry name opens with (ADR 0054
 * decision 1).
 */
export function tenantReportingHandleKey(handle: string): string {
  return tenantCredentialHandleKey(handle);
}

/** The derived store entry name of one tenant's reader at one version. */
export function tenantReportingEntryName(
  clientKey: string,
  version: number
): string {
  if (!Number.isInteger(version) || version < 1) {
    throw new TenantReportingCustodyError(
      "reporting_credential_unpinned",
      `${version} is not a secret version; versions are integers starting at 1`
    );
  }
  const handleKey = tenantReportingHandleKey(tenantReportingHandle(clientKey));
  return `${handleKey}__${TENANT_REPORTING_READER_ROLE}__v${version}`;
}

/**
 * Names the pinned store entry this deployment holds for one tenant's
 * reporting reader, or answers `undefined` when it holds none.
 *
 * The deployment owns the pin: entries are immutable and the version rides in
 * the name, so the resolved ref is the whole answer. An absent answer is a
 * refusal, never a prompt to look somewhere else.
 */
export interface TenantReportingCredentialSource {
  resolve: (coordinates: {
    clientKey: string;
    handle: string;
    property: string;
  }) => Promise<SecretRef | undefined>;
}

/** The qualification coordinates a reporting receipt echoes back. */
export interface TenantReportingContext {
  clientKey: string;
  connectionId: string;
  runId: string;
}

/** The receipt schema version this module emits. */
export const TENANT_REPORTING_RECEIPT_SCHEMA_VERSION = 1;

/**
 * The non-secret custody record of one run's tenant reporting access.
 *
 * It carries the handle, the store id, the entry name, and the exact version.
 * It never carries a value, a fragment of a value, a length, or a hash.
 */
export interface TenantReportingReceipt {
  clientKey: string;
  connectionId: string;
  handle: string;
  resolvedAt: string;
  role: typeof TENANT_REPORTING_READER_ROLE;
  runId: string;
  schemaVersion: typeof TENANT_REPORTING_RECEIPT_SCHEMA_VERSION;
  secretName: string;
  secretVersion: number;
  storeId: string;
}

/** One open tenant connection and the way to close it. */
export interface TenantReportingConnection<Sql> {
  end: () => Promise<void>;
  sql: Sql;
}

export interface TenantReportingAccessOptions<Sql> {
  /** Opens a direct connection from the resolved reader URL. */
  connect: (url: string) => TenantReportingConnection<Sql>;
  context: TenantReportingContext;
  /** Receives the run's one receipt before the URL reaches `connect`. */
  emitReceipt: (receipt: TenantReportingReceipt) => Promise<void> | void;
  now?: () => Date;
  source: TenantReportingCredentialSource;
  store: TenantSecretStore;
}

/** The fixed reporting contract read used by Loop's GSC report operation. */
export interface TenantGscQueryPageDailyInput {
  clientKey: string;
  /** Exclusive calendar-date boundary. */
  endDate: string;
  /** Maximum rows returned to the caller. One extra row is read for proof. */
  limit: number;
  /** Number of ordered rows to skip before reading this page. */
  offset?: number;
  property: string;
  searchType: string;
  /** Inclusive calendar-date boundary. */
  startDate: string;
}

export interface TenantReportingQuery {
  parameters: readonly (number | string)[];
  sql: string;
}

const REPORT_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_REPORT_ROWS = 250_000;
const MAX_REPORT_OFFSET = 10_240_000;

/**
 * Builds the only tenant reporting query exposed to the GSC report reader.
 *
 * The relation is derived from the validated Client Key. Every request value
 * stays in a positional parameter, including a hostile property string. The
 * extra row lets the caller report truncation without returning it.
 */
export function tenantGscQueryPageDailyQuery(
  input: TenantGscQueryPageDailyInput
): TenantReportingQuery {
  const relation = tenantReportingViewRelation(
    input.clientKey,
    "gsc_query_page_daily"
  );

  if (
    !REPORT_DATE.test(input.startDate) ||
    !REPORT_DATE.test(input.endDate) ||
    input.startDate >= input.endDate
  ) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      "the GSC reporting window must be a non-empty half-open date range"
    );
  }
  if (!input.property.trim() || !input.searchType.trim()) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      "the GSC reporting property and search type are required"
    );
  }
  if (
    !Number.isSafeInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > MAX_REPORT_ROWS
  ) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      `the GSC reporting limit must be between 1 and ${MAX_REPORT_ROWS}`
    );
  }
  if (
    !Number.isSafeInteger(input.offset ?? 0) ||
    (input.offset ?? 0) < 0 ||
    (input.offset ?? 0) > MAX_REPORT_OFFSET
  ) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      `the GSC reporting offset must be between 0 and ${MAX_REPORT_OFFSET}`
    );
  }

  return {
    parameters: [
      input.property,
      input.searchType,
      input.startDate,
      input.endDate,
      input.limit + 1,
      input.offset ?? 0,
    ],
    sql: `SELECT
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
FROM ${relation}
WHERE property = $1
  AND search_type = $2
  AND date_day >= $3::date
  AND date_day < $4::date
ORDER BY date_day ASC, query ASC, page ASC
LIMIT $5 OFFSET $6`,
  };
}

/** Identifies the committed generations visible in the exact reporting window. */
export function tenantGscQueryPageDailyIdentityQuery(
  input: Pick<
    TenantGscQueryPageDailyInput,
    "clientKey" | "endDate" | "property" | "searchType" | "startDate"
  >
): TenantReportingQuery {
  // Reuse the report reader's scope validation and tenant relation derivation.
  const page = tenantGscQueryPageDailyQuery({ ...input, limit: 1 });
  const relation = tenantReportingViewRelation(
    input.clientKey,
    "gsc_query_page_daily"
  );
  // The reader reads a published table, which has no definition of its own.
  // The view that computes it does, and the catalog answers for it although
  // the reader cannot use the owner's source schema. A tenant that has not
  // converged yet still serves the view from its reporting schema, so that
  // definition answers until the source view exists.
  const reportingSchema = tenantReportingSchema(input.clientKey);
  const sourceSchema = tenantReportingSourceSchema(reportingSchema);
  return {
    parameters: page.parameters.slice(0, 4),
    sql: `SELECT
  count(*)::text AS row_count,
  md5(COALESCE(string_agg(DISTINCT source_generation_id, ',' ORDER BY source_generation_id), '')) AS generations_hash,
  md5(COALESCE((
    SELECT pg_get_viewdef(source_view.oid, true)
    FROM pg_class AS source_view
    JOIN pg_namespace AS source_namespace ON source_namespace.oid = source_view.relnamespace
    WHERE source_namespace.nspname IN ('${sourceSchema}', '${reportingSchema}')
      AND source_view.relname = 'gsc_query_page_daily'
      AND source_view.relkind = 'v'
    ORDER BY source_namespace.nspname = '${sourceSchema}' DESC
    LIMIT 1
  ), '')) AS view_hash
FROM ${relation}
WHERE property = $1
  AND search_type = $2
  AND date_day >= $3::date
  AND date_day < $4::date`,
  };
}

/**
 * Reads a tenant's reporting schemas on a connection opened for one run.
 *
 * The connection is opened after the receipt is emitted and closed before this
 * function returns, whether the read succeeds or throws. Nothing outside this
 * call holds the connection, and nothing outside this module sees the URL.
 *
 * The URL is also the reason no driver error crosses this boundary. A driver
 * that cannot parse or reach a connection string reports the string back in
 * its message, and a Workflow step records whatever a step throws. So a
 * failure to connect, to read, or to close becomes a named refusal that
 * carries the entry name and nothing else.
 */
export async function withTenantReportingConnection<Sql, T>(
  options: TenantReportingAccessOptions<Sql>,
  read: (sql: Sql) => Promise<T>
): Promise<T> {
  const { receipt, url } = await resolveTenantReportingCredential(options);

  let connection: TenantReportingConnection<Sql>;
  try {
    connection = options.connect(url);
  } catch {
    throw new TenantReportingCustodyError(
      "reporting_connect_failed",
      `the tenant reporting connection for ${receipt.secretName} could not be opened`
    );
  }

  try {
    return await read(connection.sql);
  } catch (error) {
    // A refusal this module already named carries no value by construction, so
    // it passes through. Anything else is a driver or app error of unknown
    // content and is replaced.
    if (error instanceof TenantReportingCustodyError) {
      throw error;
    }
    throw new TenantReportingCustodyError(
      "reporting_read_failed",
      `the tenant reporting read on ${receipt.secretName} failed`
    );
  } finally {
    try {
      await connection.end();
    } catch {
      // The close failed. Naming the entry is the whole record: a driver
      // message here would carry the connection string into a log.
      console.error(
        "Could not close the Ads Sync tenant reporting connection",
        {
          secretName: receipt.secretName,
        }
      );
    }
  }
}

/**
 * Resolves one tenant's reporting reader and emits the run's receipt.
 *
 * Every step is a fence: the handle is derived from the Client Key, the ref
 * the deployment answers with must be a derived, version-pinned name for that
 * handle and property, the stored value must exist and must fit the store's
 * cap, and the receipt must carry none of it.
 */
export async function resolveTenantReportingCredential<Sql>(
  options: TenantReportingAccessOptions<Sql>
): Promise<{ receipt: TenantReportingReceipt; url: string }> {
  const { context } = options;
  const handle = tenantReportingHandle(context.clientKey);
  const ref = await options.source.resolve({
    clientKey: context.clientKey,
    handle,
    property: TENANT_REPORTING_READER_ROLE,
  });

  if (!ref) {
    throw new TenantReportingCustodyError(
      "reporting_credential_absent",
      `this deployment holds no ${TENANT_REPORTING_READER_ROLE} entry for ${handle}; tenant reporting access fails closed`
    );
  }

  assertPinnedReportingRef(handle, ref);

  const stored = await options.store.read(ref);
  const value = stored?.trim();
  if (!value) {
    throw new TenantReportingCustodyError(
      "reporting_credential_absent",
      `${ref.secretName} is absent from store ${ref.storeId}; tenant reporting access fails closed`
    );
  }

  assertReportingValueFitsStoreCap(ref, value);

  const receipt: TenantReportingReceipt = {
    clientKey: context.clientKey,
    connectionId: context.connectionId,
    handle,
    resolvedAt: (options.now?.() ?? new Date()).toISOString(),
    role: TENANT_REPORTING_READER_ROLE,
    runId: context.runId,
    schemaVersion: TENANT_REPORTING_RECEIPT_SCHEMA_VERSION,
    secretName: ref.secretName,
    secretVersion: ref.secretVersion,
    storeId: ref.storeId,
  };

  assertReceiptCarriesNoValue(receipt, [value]);
  await options.emitReceipt(receipt);

  return { receipt, url: value };
}

/**
 * Holds a resolved ref to the handle, the property, and the version its own
 * name states. A ref that is exact in only two of the three is not a pin.
 */
export function assertPinnedReportingRef(handle: string, ref: SecretRef) {
  if (!ref.storeId.trim()) {
    throw new TenantReportingCustodyError(
      "reporting_store_unbound",
      `${TENANT_REPORTING_READER_ROLE} names no secrets store`
    );
  }

  const groups =
    /^(?<handleKey>[a-z0-9_]+)__(?<property>[a-z0-9_]+)__v(?<version>[1-9][0-9]*)$/u.exec(
      ref.secretName
    )?.groups;

  if (!groups) {
    throw new TenantReportingCustodyError(
      "reporting_credential_unpinned",
      `${ref.secretName} is not a version-pinned store entry name; tenant reporting access refuses it`
    );
  }
  if (groups.handleKey !== tenantReportingHandleKey(handle)) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      `${ref.secretName} does not name ${handle}; one tenant's reporting reader never resolves for another`
    );
  }
  if (groups.property !== TENANT_REPORTING_READER_ROLE) {
    throw new TenantReportingCustodyError(
      "reporting_scope_mismatch",
      `${ref.secretName} names property ${groups.property}, but the reporting reader is ${TENANT_REPORTING_READER_ROLE}`
    );
  }
  if (Number(groups.version) !== ref.secretVersion) {
    throw new TenantReportingCustodyError(
      "reporting_credential_unpinned",
      `${ref.secretName} names version ${groups.version}, but the ref pins version ${ref.secretVersion}`
    );
  }
}

/**
 * Holds a stored value to the Secrets Store cap.
 *
 * The message names the entry and the cap. It never names the measured
 * length, because a length is a fact about the value.
 */
export function assertReportingValueFitsStoreCap(
  ref: SecretRef,
  value: string
) {
  if (secretsStoreValueByteLength(value) > SECRETS_STORE_VALUE_MAX_BYTES) {
    throw new TenantReportingCustodyError(
      "reporting_credential_oversized",
      `${ref.secretName} exceeds the ${SECRETS_STORE_VALUE_MAX_BYTES}-byte secrets store limit; tenant reporting access refuses it`
    );
  }
}
