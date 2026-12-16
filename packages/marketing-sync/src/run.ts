/**
 * `@patronage/marketing-sync/run` — the Qualified Run seam.
 *
 * A Qualified Run is one execution of one Sync Connection at an exact
 * connection version. Both the open-source Reference Deployment and Loop
 * execute runs only through this entry point. The seam hides, with the
 * invariants built in:
 *
 * - source-container invocation with an exact `connectorImage` +
 *   `wrapperVersion` metadata pin, and a bounded, unavailable-only cold-start
 *   retry that still fails at once on a responding image with the wrong pin;
 * - artifact bounds and redaction, including non-JSON secret representations
 *   and bounded failure text;
 * - destination write;
 * - state commit only after destination success and a fresh lifecycle check.
 *
 * ## Shape
 *
 * `createQualifiedRunAdapter(dependencies)` returns one adapter whose methods
 * are the durable step boundaries of a run (`prepare`, `acquireLease`,
 * `readSource`, `compileDestinationInput`, `writeDestination`, `commitState`,
 * `recordGeneration`, `finalizeSucceeded`, `finalizeFailed`, `releaseLease`)
 * plus `run()`, which executes them inline in order. A Cloudflare Workflow
 * wraps each method in `step.do`; a local runner calls `run()`.
 *
 * ## What the caller supplies
 *
 * Cloudflare-native by identity, Postgres-generic by contract (ADR 0011):
 *
 * - `containers`: source and destination container handles (Cloudflare
 *   Container stubs) keyed by provider, plus the exact image pins;
 * - `artifacts`: an R2 bucket (or any object with `get`/`put`);
 * - `sql()`: a fresh postgres.js client per step (Hyperdrive on Cloudflare);
 * - `custody`: a `QualifiedRunCustodyAdapter` (ADR 0047). The seam never
 *   reads deployment env fields itself and never accepts caller routing. This
 *   package ships the single-tenant `workerSecretsCustodyAdapter`;
 * - `connections.configuredCatalog`: the app-owned catalog for a connection;
 * - optional policy hooks: `runWindow`, `onSucceeded`, `onFailed` for
 *   backfill bookkeeping, `progress` for event publication, `limits`,
 *   `coldStart`.
 *
 * Destination provisioning (schemas, roles, DDL), scheduling, provider
 * admission, and Dockerfiles stay outside this seam.
 */
import type postgres from "postgres";

import {
  artifactKeys,
  artifactManifestForText,
  destinationConfigForProvider,
  firstConfiguredStreamGeneration,
  sourceConfigStateKeyInput,
  stampConfiguredCatalog,
} from "./core.js";
import type {
  ArtifactKeys,
  ArtifactLimitConfig,
  ArtifactManifest,
  SyncConnectionDefinition,
  summarizeAirbyteMessages,
} from "./core.js";
import type { AdsSyncProvider } from "./provider-contract.js";
import { sourceConfigForReporting } from "./providers.js";
import { transformArtifactStream } from "./run-artifacts.js";
import type { ArtifactStreamResult } from "./run-artifacts.js";
import {
  boundedFailureText,
  connectorContainerIdForStreamRun,
  readSourceArtifact,
  sanitizeConnectorFailureText,
  writeDestination as writeDestinationContainer,
} from "./run-containers.js";
import type {
  ColdStartRetryPolicy,
  ConnectorContainerHandle,
  ConnectorArtifactSession,
  ContainerImagePin,
  ContainerKind,
} from "./run-containers.js";
import {
  acquireStreamLease,
  assertRunMayCommit,
  extendStreamLease,
  hasStateCommit,
  insertArtifact,
  insertStateCommit,
  loadCommittedState,
  loadEnabledConnection,
  releaseStreamLease,
  RunLifecycleError,
} from "./run-control.js";
import type { ControlSql, StreamLease } from "./run-control.js";
import type { QualifiedRunCustodyAdapter } from "./run-custody.js";
import { publishTenantReporting } from "./run-publish.js";
import type { DestinationWriterConnect } from "./run-publish.js";

export {
  ADS_SYNC_MANAGED_SECRET_NAMES,
  ADS_SYNC_RUNNER_TOKEN_SECRET_NAME,
  assertManagedSecretName,
  assertReceiptCarriesNoValue,
  assertTenantCustodyPlan,
  managedSecretNamesOf,
  assertVersionPinnedRef,
  BINDING_RECEIPT_SCHEMA_VERSION,
  CustodyFenceError,
  optionalManagedJsonSecret,
  POSTGRES_DESTINATION_CONFIG_SECRET_NAME,
  requireManagedJsonSecret,
  SECRET_REF_NAME_PATTERN,
  secretRefCustody,
  TENANT_SECRET_CUSTODY_SURFACES,
  tenantSecretsCustodyAdapter,
  workerSecretsCustodyAdapter,
} from "./run-custody.js";
export type {
  BindingReceipt,
  BindingReceiptEntry,
  CredentialPlacement,
  QualifiedRunCustodyAdapter,
  SecretRef,
  TenantCredentialBinding,
  TenantCustodyContext,
  TenantCustodyOptions,
  TenantCustodyPlan,
  TenantSecretCustodySurface,
  TenantSecretStore,
} from "./run-custody.js";
export {
  connectionStringField,
  planetScalePostgresJsConnection,
  planRuntimeTenantCustody,
  PLANETSCALE_POSTGRES_PORT,
  tenantDestinationTemplate,
} from "./run-custody-plan.js";
export type {
  RuntimeCustodyPlanResult,
  RuntimeCustodyRefusal,
  RuntimeCustodyRefusalReason,
  RuntimeTenantCustodyDependencies,
  RuntimeTenantCustodyInput,
  TenantCustodyRefSource,
} from "./run-custody-plan.js";
export {
  exchangeAccessToken,
  GOOGLE_SEARCH_CONSOLE_READONLY_SCOPE,
  mintGoogleServiceAccountAccessToken,
  parseGoogleServiceAccountKey,
} from "./google-service-account.js";
export type {
  GoogleServiceAccountKey,
  MintGoogleAccessTokenOptions,
} from "./google-service-account.js";
export {
  BackfillPlanRequestSchema,
  BackfillPlanResponseSchema,
  backfillPlanPath,
  ClientKeySchema,
  CONNECTION_REFUSAL_REASONS,
  ConnectionChangeRequestSchema,
  ConnectionChangeResponseSchema,
  ConnectionCheckOutcomeSchema,
  ConnectionContractError,
  connectionControlPath,
  ConnectionRefusalSchema,
  CredentialRefSchema,
  parseBackfillPlanRequest,
  parseBackfillPlanResponse,
  parseConnectionChangeRequest,
  parseConnectionChangeResponse,
  parseConnectionRefusal,
  parseSyncProgressRow,
  SYNC_CONNECTION_STATUSES,
  SyncConnectionStateSchema,
  SyncProgressRowSchema,
} from "./connection-control.js";
export type {
  BackfillPlanRequest,
  BackfillPlanResponse,
  ClientKey,
  ConnectionChangeRequest,
  ConnectionChangeResponse,
  ConnectionCheckOutcome,
  ConnectionRefusal,
  ConnectionRefusalReason,
  CredentialRef,
  SyncConnectionState,
  SyncProgressRow,
} from "./connection-control.js";
export {
  assertContainerImagePin,
  boundedFailureText,
  connectorContainerIdForStreamRun,
  ContainerQualificationError,
  DEFAULT_COLD_START_RETRY,
  MAX_FAILURE_TEXT_BYTES,
  readSourceArtifact,
  sanitizeConnectorFailureText,
  writeDestination as writeDestinationContainer,
} from "./run-containers.js";
export type {
  ColdStartRetryPolicy,
  ConnectorContainerHandle,
  ConnectorArtifactSession,
  ConnectorSessionReceipt,
  ContainerImagePin,
  ContainerKind,
} from "./run-containers.js";
export {
  acquireStreamLease,
  applyTenantSessionScope,
  assertRunMayCommit,
  connectionRunAdmissionLockKey,
  extendStreamLease,
  insertArtifact,
  loadCommittedState,
  loadEnabledConnection,
  normalizedSourceIdentity,
  releaseRunLeases,
  releaseStreamLease,
  RunLifecycleError,
  syncConnectionFromRow,
  tenantScopedSql,
  tenantSessionScope,
  withTenantSession,
} from "./run-control.js";
export type {
  AdsSyncTenancy,
  ControlSql,
  StreamLease,
  SyncConnectionRow,
  TenantSessionScope,
} from "./run-control.js";
export {
  assertPinnedReportingRef,
  assertReportingValueFitsStoreCap,
  resolveTenantReportingCredential,
  SECRETS_STORE_VALUE_MAX_BYTES,
  secretsStoreValueByteLength,
  TENANT_REPORTING_HANDLE_OPERATION,
  TENANT_REPORTING_HANDLE_SUBJECT,
  TENANT_REPORTING_READER_ROLE,
  TENANT_REPORTING_RECEIPT_SCHEMA_VERSION,
  TENANT_REPORTING_REFUSAL_REASONS,
  TenantReportingCustodyError,
  tenantReportingEntryName,
  tenantGscQueryPageDailyIdentityQuery,
  tenantGscQueryPageDailyQuery,
  tenantReportingHandle,
  tenantReportingHandleKey,
  withTenantReportingConnection,
} from "./run-reporting.js";
export { ReportingPublishError } from "./run-publish.js";
export type {
  DestinationWriterConnect,
  DestinationWriterCoordinates,
} from "./run-publish.js";
export type {
  TenantReportingAccessOptions,
  TenantReportingConnection,
  TenantReportingContext,
  TenantReportingCredentialSource,
  TenantGscQueryPageDailyInput,
  TenantReportingQuery,
  TenantReportingReceipt,
  TenantReportingRefusalReason,
} from "./run-reporting.js";

/** The streaming subset of an R2 bucket used by Qualified Runs. */
export interface ArtifactBucket {
  delete: (key: string) => Promise<unknown>;
  get: (
    key: string
  ) => Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  put: (
    key: string,
    body: ReadableStream<Uint8Array> | string,
    options?: {
      httpMetadata?: { contentType?: string };
      /** Exact transformed byte length for stores that require fixed streams. */
      size?: number;
    }
  ) => Promise<unknown>;
}

export interface QualifiedRunWindow {
  id: string;
  windowEnd: string;
  windowStart: string;
}

export interface QualifiedRunParams {
  connectionId: string;
  runId: string;
}

export interface PreparedQualifiedRun {
  catalogHash: string;
  connection: SyncConnectionDefinition;
  configuredCatalogHash: string;
  generationId: number;
  generationMetadata: ReturnType<typeof firstConfiguredStreamGeneration>;
  keys: ArtifactKeys;
  lockKey: string;
  runId: string;
  runWindow?: QualifiedRunWindow;
  sourceConfigHash: string;
  streamRunId: string;
}

export interface SourceReadResult {
  source: ReturnType<typeof summarizeAirbyteMessages>;
  sourceStderrManifest: ArtifactManifest;
  sourceStdoutManifest: ArtifactManifest;
}

export interface DestinationInputResult {
  destinationInputManifest: ArtifactManifest;
  droppedLines: number;
  summary: ReturnType<typeof summarizeAirbyteMessages>;
}

export interface DestinationWriteResult {
  destination: ReturnType<typeof summarizeAirbyteMessages>;
  destinationStderrManifest: ArtifactManifest;
  destinationStdoutManifest: ArtifactManifest;
  stateCommit: StateCommitResult;
}

export type StateCommitResult =
  | { alreadyCommitted?: boolean; committed: true }
  | { committed: false; reason: "no_state" };

export interface QualifiedRunSummary {
  destination: ReturnType<typeof summarizeAirbyteMessages>;
  destinationInput: {
    droppedLines: number;
    manifest: ArtifactManifest;
    summary: ReturnType<typeof summarizeAirbyteMessages>;
  };
  provider: AdsSyncProvider;
  source: ReturnType<typeof summarizeAirbyteMessages>;
  stateCommit: StateCommitResult;
  streamName: string;
  streamRunId: string;
}

export interface QualifiedRunDependencies {
  /** R2 bucket for raw connector artifacts. */
  artifacts: ArtifactBucket;
  /** Cold-start retry policy for the `/metadata` probe. */
  coldStart?: ColdStartRetryPolicy;
  /** App-owned catalog and connection policy. */
  connections: {
    configuredCatalog: (connection: SyncConnectionDefinition) => unknown;
  };
  /** Container handles and exact image pins. */
  containers: {
    destination: (containerId: string) => ConnectorContainerHandle;
    pins: Readonly<Record<ContainerKind, ContainerImagePin>>;
    source: (
      provider: AdsSyncProvider,
      containerId: string
    ) => ConnectorContainerHandle;
  };
  /**
   * Opens a connection as the tenant's Airbyte writer, from the destination
   * config custody placed, so a run can publish its Reporting Contract tables
   * after it commits. A tenant run without one cannot publish.
   */
  connectDestinationWriter?: DestinationWriterConnect;
  /** Custody adapter that resolves secret material (ADR 0047). */
  custody: QualifiedRunCustodyAdapter;
  /** Artifact bounds. Defaults are the package defaults. */
  limits?: ArtifactLimitConfig;
  /** Called inside the failed-run bookkeeping; app policy hook. */
  onFailed?: (sql: postgres.Sql, runId: string) => Promise<void>;
  /** Called inside the success transaction; app policy hook. */
  onSucceeded?: (
    sql: ControlSql,
    prepared: PreparedQualifiedRun
  ) => Promise<void>;
  /** Progress event sink. Events never carry secret material. */
  progress?: (runId: string, event: Record<string, unknown>) => void;
  /** Loads the run window (backfill policy) for a run, if any. */
  runWindow?: (
    sql: postgres.Sql,
    runId: string
  ) => Promise<QualifiedRunWindow | undefined>;
  /** Fresh control-store client per step. Caller owns `end()`. */
  sql: () => postgres.Sql;
  /** Lease refresh interval during long container calls. */
  streamLeaseRefreshIntervalMs?: number;
  /**
   * Seconds a stream lease lives without a refresh. The lease is what proves a
   * run alive, so a scheduler sweeps a run whose lease lapsed. Defaults to two
   * hours, which exceeds the connector write timeout.
   */
  streamLeaseTtlSeconds?: number;
}

export const DEFAULT_ARTIFACT_LIMITS: ArtifactLimitConfig = {
  maxDestinationInputBytes: 2 * 1024 * 1024 * 1024,
  maxLines: 10_000_000,
  maxSourceStdoutBytes: 2 * 1024 * 1024 * 1024,
};

const DEFAULT_LEASE_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const DEFAULT_STREAM_LEASE_TTL_SECONDS = 2 * 60 * 60;

const observePromiseFailure = async (result: Promise<unknown>) => {
  try {
    await result;
  } catch {
    // The consuming pipe or storage operation owns the stage failure.
  }
};

function isAirbyteDataEnvelope(line: string) {
  try {
    const message: unknown = JSON.parse(line);
    if (
      typeof message !== "object" ||
      message === null ||
      Array.isArray(message) ||
      !Object.hasOwn(message, "type")
    ) {
      return false;
    }
    if (countTopLevelJsonKeys(line, "type") !== 1) {
      return false;
    }
    const envelope = message as Record<string, unknown>;
    return (
      (envelope.type === "RECORD" && isJsonObject(envelope.record)) ||
      (envelope.type === "STATE" && isJsonObject(envelope.state))
    );
  } catch {
    return false;
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Counts decoded keys on the outer object without mistaking nested data keys. */
function countTopLevelJsonKeys(line: string, expectedKey: string) {
  let count = 0;
  let depth = 0;
  let expectsKey = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      const start = index;
      for (index += 1; index < line.length; index += 1) {
        if (line[index] === "\\") {
          index += 1;
        } else if (line[index] === '"') {
          break;
        }
      }
      if (depth === 1 && expectsKey) {
        if (JSON.parse(line.slice(start, index + 1)) === expectedKey) {
          count += 1;
        }
        expectsKey = false;
      }
    } else if (character === "{" || character === "[") {
      depth += 1;
      if (depth === 1) {
        expectsKey = true;
      }
    } else if (character === "}" || character === "]") {
      depth -= 1;
    } else if (character === "," && depth === 1) {
      expectsKey = true;
    }
  }

  return count;
}

/**
 * Redacts every Airbyte stdout line that is not a RECORD or STATE message.
 * Data lines stay byte-identical so a cursor field such as `next_page_token`
 * reaches the destination unchanged; LOG, TRACE, and unparseable lines carry
 * connector diagnostics and are the lines that can echo a config value.
 */
export function sanitizeAirbyteStdout(stdout: string) {
  if (stdout.length === 0) {
    return stdout;
  }
  return stdout
    .split("\n")
    .map((line) =>
      isAirbyteDataEnvelope(line) ? line : sanitizeConnectorFailureText(line)
    )
    .join("\n");
}

export interface QualifiedRunAdapter {
  acquireLease: (
    prepared: PreparedQualifiedRun
  ) => Promise<{ leaseKey: string }>;
  commitState: (prepared: PreparedQualifiedRun) => Promise<StateCommitResult>;
  compileDestinationInput: (
    prepared: PreparedQualifiedRun
  ) => Promise<DestinationInputResult>;
  finalizeFailed: (
    params: QualifiedRunParams,
    prepared: PreparedQualifiedRun | undefined,
    message: string
  ) => Promise<void>;
  finalizeSucceeded: (
    prepared: PreparedQualifiedRun,
    result: {
      destination: DestinationWriteResult;
      destinationInput: DestinationInputResult;
      source: SourceReadResult;
    }
  ) => Promise<QualifiedRunSummary>;
  prepare: (params: QualifiedRunParams) => Promise<PreparedQualifiedRun>;
  /**
   * Publish the tenant's committed generations into its Reporting Contract
   * tables. Call it only after `finalizeSucceeded`; a failure leaves the
   * tables one run behind and does not change the run's verdict.
   */
  publishReporting: (
    prepared: PreparedQualifiedRun
  ) => Promise<{ published: boolean; reportingSchema?: string }>;
  readSource: (prepared: PreparedQualifiedRun) => Promise<SourceReadResult>;
  recordGeneration: (
    prepared: PreparedQualifiedRun
  ) => Promise<{ recorded: boolean }>;
  releaseLease: (
    prepared: PreparedQualifiedRun
  ) => Promise<{ error?: string; released: boolean }>;
  run: (params: QualifiedRunParams) => Promise<QualifiedRunSummary>;
  writeDestination: (
    prepared: PreparedQualifiedRun
  ) => Promise<DestinationWriteResult>;
}

export function createQualifiedRunAdapter(
  deps: QualifiedRunDependencies
): QualifiedRunAdapter {
  const limits = deps.limits ?? DEFAULT_ARTIFACT_LIMITS;
  const leaseRefreshMs =
    deps.streamLeaseRefreshIntervalMs ?? DEFAULT_LEASE_REFRESH_INTERVAL_MS;
  const leaseTtlSeconds =
    deps.streamLeaseTtlSeconds ?? DEFAULT_STREAM_LEASE_TTL_SECONDS;
  const leaseOfRun = (prepared: PreparedQualifiedRun) =>
    leaseOf(prepared, leaseTtlSeconds);

  const withSql = async <T>(operation: (sql: postgres.Sql) => Promise<T>) => {
    const sql = deps.sql();
    try {
      return await operation(sql);
    } finally {
      await sql.end();
    }
  };

  const withLeaseRefresh = async <T>(
    prepared: PreparedQualifiedRun,
    operation: () => Promise<T>
  ) => {
    let refreshError: unknown;
    const refresh = async () => {
      try {
        await withSql((sql) => extendStreamLease(sql, leaseOfRun(prepared)));
      } catch (error) {
        refreshError = error;
        clearInterval(interval);
      }
    };
    const interval = setInterval(() => {
      void refresh();
    }, leaseRefreshMs);
    try {
      // oxlint-disable-next-line react-doctor/async-defer-await -- the operation result and a concurrent lease error are both required
      const result = await operation();
      if (refreshError) {
        throw refreshError instanceof Error
          ? refreshError
          : new Error(String(refreshError));
      }
      return result;
    } finally {
      clearInterval(interval);
    }
  };

  const sourceConfigFor = async (prepared: {
    connection: SyncConnectionDefinition;
    runWindow?: QualifiedRunWindow;
  }) =>
    sourceConfigForReporting(
      prepared.connection.provider,
      await deps.custody.sourceConfig(prepared.connection),
      deps.connections.configuredCatalog(prepared.connection),
      {
        endDate: prepared.runWindow?.windowEnd,
        startDate: prepared.runWindow?.windowStart,
      }
    );

  const putText = async (key: string, body: string, contentType: string) => {
    await deps.artifacts.put(key, body, { httpMetadata: { contentType } });
  };
  const putJson = (key: string, body: unknown) =>
    putText(
      key,
      JSON.stringify(body, null, 2),
      "application/json; charset=utf-8"
    );
  const readBody = async (key: string) => {
    const object = await deps.artifacts.get(key);
    if (!object) {
      throw new Error(`Artifact ${key} was not found`);
    }
    return object;
  };

  const persistSessionArtifact = async (options: {
    contentType: string;
    key: string;
    kind: string;
    maxBytes: number;
    mode: "diagnostic" | "destination-input" | "messages";
    source: () => Promise<ReadableStream<Uint8Array>>;
  }) => {
    const transform = (source: ReadableStream<Uint8Array>) =>
      transformArtifactStream(source, {
        kind: options.kind,
        maxBytes: options.maxBytes,
        maxLines: limits.maxLines,
        mode: options.mode,
      });
    // R2 accepts streams only when their exact length is known. Connector
    // sessions are repeatable until this step deletes them, so measure the
    // bounded, redacted output first and then replay it into the fixed-length
    // upload without buffering an artifact that may be gigabytes large.
    const measured = transform(await options.source());
    const measuredResult = measured.result;
    void observePromiseFailure(measuredResult);
    await measured.body.pipeTo(new WritableStream());
    const expected = await measuredResult;
    const transformed = transform(await options.source());
    const transformedResult = transformed.result;
    const sameArtifact = async () => {
      const persisted = await transformedResult;
      if (
        persisted.manifest.byteCount !== expected.manifest.byteCount ||
        persisted.manifest.sha256 !== expected.manifest.sha256 ||
        persisted.inputByteCount !== expected.inputByteCount ||
        persisted.inputSha256 !== expected.inputSha256
      ) {
        throw new Error(
          `${options.kind} changed between measurement and upload`
        );
      }
      return persisted;
    };
    const verifiedResult = sameArtifact();
    // A storage failure can stop consuming before the transform flushes. The
    // handler prevents a later transform rejection from becoming unhandled;
    // the storage error remains the stage failure reported below.
    void observePromiseFailure(verifiedResult);
    try {
      await deps.artifacts.put(options.key, transformed.body, {
        httpMetadata: { contentType: options.contentType },
        size: expected.manifest.byteCount,
      });
      return await verifiedResult;
    } catch (error) {
      await deps.artifacts.delete(options.key);
      throw error;
    }
  };

  const persistSessionPair = async (
    sql: ControlSql,
    prepared: PreparedQualifiedRun,
    session: ConnectorArtifactSession,
    prefix: "destination" | "source"
  ) => {
    const stdoutKey =
      prefix === "source"
        ? prepared.keys.sourceStdoutKey
        : prepared.keys.destinationStdoutKey;
    const stderrKey =
      prefix === "source"
        ? prepared.keys.sourceStderrKey
        : prepared.keys.destinationStderrKey;
    const transfers = await Promise.allSettled([
      persistSessionArtifact({
        contentType: "application/x-ndjson; charset=utf-8",
        key: stdoutKey,
        kind: `${prefix}_stdout`,
        maxBytes: limits.maxSourceStdoutBytes,
        mode: "messages",
        source: () => session.open("stdout"),
      }),
      persistSessionArtifact({
        contentType: "text/plain; charset=utf-8",
        key: stderrKey,
        kind: `${prefix}_stderr`,
        maxBytes: limits.maxSourceStdoutBytes,
        mode: "diagnostic",
        source: () => session.open("stderr"),
      }),
    ]);
    const cleanupPair = async () => {
      await Promise.allSettled([
        deps.artifacts.delete(stdoutKey),
        deps.artifacts.delete(stderrKey),
      ]);
    };
    const failed = transfers.find(
      (transfer): transfer is PromiseRejectedResult =>
        transfer.status === "rejected"
    );
    if (failed) {
      await cleanupPair();
      throw failed.reason;
    }
    const stdout = (
      transfers[0] as PromiseFulfilledResult<ArtifactStreamResult>
    ).value;
    const stderr = (
      transfers[1] as PromiseFulfilledResult<ArtifactStreamResult>
    ).value;
    const receiptMatches =
      stdout.inputByteCount === session.receipt.stdoutLength &&
      stdout.inputSha256 === session.receipt.stdoutSha256 &&
      stderr.inputByteCount === session.receipt.stderrLength &&
      stderr.inputSha256 === session.receipt.stderrSha256;
    if (!receiptMatches) {
      await cleanupPair();
      throw new Error(
        `${prefix} artifact session receipt did not match transferred bytes`
      );
    }
    try {
      await (sql as postgres.Sql).begin(async (transaction) => {
        const common = {
          provider: prepared.connection.provider,
          runId: prepared.runId,
          streamRunId: prepared.streamRunId,
        };
        await insertArtifact(transaction, {
          ...common,
          contentType: "application/x-ndjson; charset=utf-8",
          key: stdoutKey,
          kind: `${prefix}_stdout`,
          manifest: stdout.manifest,
        });
        await insertArtifact(transaction, {
          ...common,
          contentType: "text/plain; charset=utf-8",
          key: stderrKey,
          kind: `${prefix}_stderr`,
          manifest: stderr.manifest,
        });
      });
    } catch (error) {
      await cleanupPair();
      throw error;
    }
    return { stderr, stdout };
  };

  const prepare = (params: QualifiedRunParams) =>
    withSql(async (sql) => {
      const connection = await loadEnabledConnection(sql, params.connectionId);
      // oxlint-disable-next-line react-doctor/server-sequential-independent-await -- control-store reads preserve observable ordering
      const runWindow = await deps.runWindow?.(sql, params.runId);
      const configuredCatalogSource =
        deps.connections.configuredCatalog(connection);
      const sourceConfig = await sourceConfigFor({ connection, runWindow });
      const sourceConfigHash = await sha256Json(
        sourceConfigStateKeyInput(sourceConfig)
      );
      // oxlint-disable-next-line react-doctor/server-sequential-independent-await -- hashes are computed in a fixed order
      const configuredCatalogHash = await sha256Json(configuredCatalogSource);
      const generationId = Date.now();
      const configuredCatalog = stampConfiguredCatalog(
        configuredCatalogSource,
        generationId
      );
      const generationMetadata = firstConfiguredStreamGeneration(
        configuredCatalog,
        generationId
      );
      const streamRunId = crypto.randomUUID();
      const keys = artifactKeys({
        provider: connection.provider,
        runId: params.runId,
        streamName: connection.streamName,
      });

      // A run that a sweep already failed closed must not come back to life
      // when a late executor reaches it: only a `queued` or `running` row is
      // promoted. The guarded UPDATE is the whole check; no separate read.
      const promoted = await sql<{ id: string }[]>`
        UPDATE ads_sync.sync_runs
        SET status = 'running'
        WHERE id = ${params.runId}
          AND status IN ('queued', 'running')
        RETURNING id
      `;
      if (promoted.length === 0) {
        throw new RunLifecycleError(
          `Run ${params.runId} is not queued or running; it was already finalized and does not restart`
        );
      }
      await sql`
        INSERT INTO ads_sync.sync_stream_runs (
          id, run_id, connection_id, provider, stream_name, status, generation_id
        )
        VALUES (
          ${streamRunId}, ${params.runId}, ${connection.connectionId},
          ${connection.provider}, ${connection.streamName}, 'running', ${generationId}
        )
        ON CONFLICT (id) DO NOTHING
      `;
      deps.progress?.(params.runId, {
        connectionId: connection.connectionId,
        event: "stream_started",
        provider: connection.provider,
        runId: params.runId,
        streamName: connection.streamName,
        streamRunId,
      });

      return {
        catalogHash: connection.catalogHash,
        connection,
        configuredCatalogHash,
        generationId,
        generationMetadata,
        keys,
        lockKey: `ads_sync:${connection.connectionId}:${connection.streamName}`,
        runId: params.runId,
        runWindow,
        sourceConfigHash,
        streamRunId,
      } satisfies PreparedQualifiedRun;
    });

  const acquireLease = (prepared: PreparedQualifiedRun) =>
    withSql(async (sql) => {
      await acquireStreamLease(sql, leaseOfRun(prepared));
      return { leaseKey: prepared.lockKey };
    });

  const releaseLease = async (prepared: PreparedQualifiedRun) => {
    try {
      await withSql((sql) => releaseStreamLease(sql, leaseOfRun(prepared)));
      return { released: true };
    } catch (error) {
      const message = boundedFailureText(
        error instanceof Error ? error.message : String(error)
      );
      console.warn("Could not release ads sync stream lease", {
        connectionId: prepared.connection.connectionId,
        error: message,
        runId: prepared.runId,
        streamRunId: prepared.streamRunId,
      });
      return { error: message, released: false };
    }
  };

  const readSource = (prepared: PreparedQualifiedRun) =>
    withSql(async (sql): Promise<SourceReadResult> => {
      await extendStreamLease(sql, leaseOfRun(prepared));
      const catalogSource = deps.connections.configuredCatalog(
        prepared.connection
      );
      const sourceConfig = await sourceConfigFor(prepared);
      const configuredCatalog = stampConfiguredCatalog(
        catalogSource,
        prepared.generationId
      );
      const sourceState = prepared.runWindow
        ? undefined
        : ((await loadCommittedState(sql, {
            configuredCatalogHash: prepared.configuredCatalogHash,
            connectionId: prepared.connection.connectionId,
            provider: prepared.connection.provider,
            sourceConfigHash: prepared.sourceConfigHash,
            streamName: prepared.connection.streamName,
          })) ?? (await deps.custody.seedState(prepared.connection)));

      // oxlint-disable-next-line react-doctor/async-parallel -- artifact and control writes preserve observable ordering
      await putJson(prepared.keys.catalogKey, configuredCatalog);
      await insertArtifact(sql, {
        contentType: "application/json; charset=utf-8",
        key: prepared.keys.catalogKey,
        kind: "configured_catalog",
        manifest: await artifactManifestForText(
          "configured_catalog",
          JSON.stringify(configuredCatalog, null, 2)
        ),
        provider: prepared.connection.provider,
        runId: prepared.runId,
        streamRunId: prepared.streamRunId,
      });
      await sql`
        INSERT INTO ads_sync.sync_catalog_snapshots (
          id, run_id, stream_run_id, provider, stream_name, catalog_hash, catalog_json
        )
        VALUES (
          ${crypto.randomUUID()}, ${prepared.runId}, ${prepared.streamRunId},
          ${prepared.connection.provider}, ${prepared.connection.streamName},
          ${prepared.configuredCatalogHash}, ${sql.json(configuredCatalog as never)}
        )
        ON CONFLICT DO NOTHING
      `;

      if (sourceState !== undefined && prepared.keys.stateInputKey) {
        await putJson(prepared.keys.stateInputKey, sourceState);
        await insertArtifact(sql, {
          contentType: "application/json; charset=utf-8",
          key: prepared.keys.stateInputKey,
          kind: "state_input",
          manifest: await artifactManifestForText(
            "state_input",
            JSON.stringify(sourceState, null, 2)
          ),
          provider: prepared.connection.provider,
          runId: prepared.runId,
          streamRunId: prepared.streamRunId,
        });
      }

      deps.progress?.(prepared.runId, {
        connectionId: prepared.connection.connectionId,
        event: "source_read_started",
        provider: prepared.connection.provider,
        runId: prepared.runId,
        streamRunId: prepared.streamRunId,
      });
      const { provider } = prepared.connection;
      return withLeaseRefresh(prepared, () =>
        readSourceArtifact(
          deps.containers.source(
            provider,
            connectorContainerIdForStreamRun(provider, prepared.streamRunId)
          ),
          {
            coldStart: deps.coldStart,
            consume: async (session) => {
              const persisted = await persistSessionPair(
                sql,
                prepared,
                session,
                "source"
              );
              return {
                source: persisted.stdout.summary,
                sourceStderrManifest: persisted.stderr.manifest,
                sourceStdoutManifest: persisted.stdout.manifest,
              };
            },
            expected: deps.containers.pins[provider],
            payload: {
              catalog: configuredCatalog,
              config: sourceConfig,
              state: sourceState,
            },
            provider,
            sessionId: `source-${prepared.streamRunId}`,
          }
        )
      );
    });

  const compileDestinationInputStep = (
    prepared: PreparedQualifiedRun
  ): Promise<DestinationInputResult> =>
    withSql(async (sql) => {
      const destinationInput = await persistSessionArtifact({
        contentType: "application/x-ndjson; charset=utf-8",
        key: prepared.keys.destinationInputKey,
        kind: "destination_input",
        maxBytes: limits.maxDestinationInputBytes,
        mode: "destination-input",
        source: async () => {
          const artifact = await readBody(prepared.keys.sourceStdoutKey);
          return artifact.body;
        },
      });
      try {
        await insertArtifact(sql, {
          contentType: "application/x-ndjson; charset=utf-8",
          key: prepared.keys.destinationInputKey,
          kind: "destination_input",
          manifest: destinationInput.manifest,
          provider: prepared.connection.provider,
          runId: prepared.runId,
          streamRunId: prepared.streamRunId,
        });
      } catch (error) {
        await deps.artifacts.delete(prepared.keys.destinationInputKey);
        throw error;
      }
      return {
        destinationInputManifest: destinationInput.manifest,
        droppedLines: destinationInput.droppedLines,
        summary: destinationInput.summary,
      };
    });

  const writeDestination = (prepared: PreparedQualifiedRun) =>
    withSql(async (sql): Promise<DestinationWriteResult> => {
      await extendStreamLease(sql, leaseOfRun(prepared));
      const configuredCatalog = stampConfiguredCatalog(
        deps.connections.configuredCatalog(prepared.connection),
        prepared.generationId
      );
      const destinationConfig = destinationConfigForProvider(
        await deps.custody.destinationConfig(prepared.connection),
        prepared.connection.provider,
        prepared.connection.airbyteSchema
      );
      const messages = await readBody(prepared.keys.destinationInputKey);
      deps.progress?.(prepared.runId, {
        connectionId: prepared.connection.connectionId,
        event: "destination_write_started",
        provider: prepared.connection.provider,
        runId: prepared.runId,
        streamRunId: prepared.streamRunId,
      });
      return withLeaseRefresh(prepared, () =>
        writeDestinationContainer(
          deps.containers.destination(
            connectorContainerIdForStreamRun(
              "destination",
              prepared.streamRunId
            )
          ),
          {
            coldStart: deps.coldStart,
            consume: async (session) => {
              const persisted = await persistSessionPair(
                sql,
                prepared,
                session,
                "destination"
              );
              const stateCommit = await commitStates(
                sql,
                prepared,
                persisted.stdout.states
              );
              return {
                destination: persisted.stdout.summary,
                destinationStderrManifest: persisted.stderr.manifest,
                destinationStdoutManifest: persisted.stdout.manifest,
                stateCommit,
              };
            },
            expected: deps.containers.pins.destination,
            messages: messages.body,
            messagesByteLength: messages.size,
            payload: {
              catalog: configuredCatalog,
              config: destinationConfig,
            },
            sessionId: `destination-${prepared.streamRunId}`,
          }
        )
      );
    });

  const commitState = async (
    prepared: PreparedQualifiedRun
  ): Promise<StateCommitResult> => {
    const already = await withSql((sql) =>
      hasStateCommit(sql, prepared.streamRunId)
    );
    if (already) {
      return { alreadyCommitted: true, committed: true };
    }
    const destinationStdout = await readBody(
      prepared.keys.destinationStdoutKey
    );
    const scanned = transformArtifactStream(destinationStdout.body, {
      kind: "destination_stdout",
      maxBytes: limits.maxSourceStdoutBytes,
      maxLines: limits.maxLines,
      mode: "messages",
    });
    await scanned.body.pipeTo(new WritableStream());
    const result = await scanned.result;
    const commit = await withSql((sql) =>
      commitStates(sql, prepared, result.states)
    );
    if (!commit.committed) {
      // Committed progress is read from state commits, so a run that commits
      // none moves nothing. Succeeding it would reset the failure backoff and
      // let the next check plan the same window straight away.
      throw new RunLifecycleError(
        `Run ${prepared.runId} committed no state: the destination echoed no state message, so no progress moved`
      );
    }
    return commit;
  };

  const recordGeneration = (prepared: PreparedQualifiedRun) =>
    withSql(async (sql) => {
      const inserted = await sql<{ id: string }[]>`
        INSERT INTO ads_sync.sync_generation_ledger (
          id, run_id, stream_run_id, connection_id, provider, stream_name,
          destination_schema, generation_id, sync_id, minimum_generation_id
        )
        VALUES (
          ${crypto.randomUUID()}, ${prepared.runId}, ${prepared.streamRunId},
          ${prepared.connection.connectionId}, ${prepared.connection.provider},
          ${prepared.connection.streamName}, ${prepared.connection.airbyteSchema},
          ${prepared.generationMetadata.generationId},
          ${prepared.generationMetadata.syncId}, ${prepared.generationMetadata.minimumGenerationId}
        )
        ON CONFLICT DO NOTHING
        RETURNING id
      `;
      if (inserted.length > 0) {
        return { recorded: true };
      }
      // A conflict is success only when the ledger already holds this stream
      // run's own generation, as after a retried step. Any other holder means
      // reporting would never see this run's rows, so the run must not succeed.
      const [existing] = await sql<{ stream_run_id: string }[]>`
        SELECT stream_run_id
        FROM ads_sync.sync_generation_ledger
        WHERE connection_id = ${prepared.connection.connectionId}
          AND stream_name = ${prepared.connection.streamName}
          AND generation_id = ${prepared.generationMetadata.generationId}
      `;
      if (existing?.stream_run_id !== prepared.streamRunId) {
        throw new RunLifecycleError(
          `Generation ${prepared.generationMetadata.generationId} of ${prepared.connection.connectionId}/${prepared.connection.streamName} is already recorded by another stream run; this run's rows would never be visible`
        );
      }
      return { recorded: true };
    });

  const finalizeSucceeded = (
    prepared: PreparedQualifiedRun,
    result: {
      destination: DestinationWriteResult;
      destinationInput: DestinationInputResult;
      source: SourceReadResult;
    }
  ) =>
    withSql(async (sql) => {
      const sourceSummary = result.source.source;
      const summary: QualifiedRunSummary = {
        destination: result.destination.destination,
        destinationInput: {
          droppedLines: result.destinationInput.droppedLines,
          manifest: result.destinationInput.destinationInputManifest,
          summary: result.destinationInput.summary,
        },
        provider: prepared.connection.provider,
        source: sourceSummary,
        stateCommit: result.destination.stateCommit,
        streamName: prepared.connection.streamName,
        streamRunId: prepared.streamRunId,
      };
      const summaryManifest = await artifactManifestForText(
        "summary",
        JSON.stringify(summary, null, 2)
      );
      await sql.begin(async (transaction) => {
        // A sweep may have failed this run while it was still working. Its
        // first verdict stands: only a `running` run becomes `succeeded`.
        // oxlint-disable-next-line react-doctor/async-parallel -- the success transaction is ordered on purpose
        const finalized = await transaction<{ id: string }[]>`
          UPDATE ads_sync.sync_runs
          SET status = 'succeeded', finished_at = now()
          WHERE id = ${prepared.runId}
            AND status = 'running'
          RETURNING id
        `;
        if (finalized.length === 0) {
          // A durable step can retry after the transaction committed but its
          // acknowledgement was lost. Recognize this run's completed stream
          // without repeating the success hook or reviving a failed run.
          const [completed] = await transaction<{ id: string }[]>`
            SELECT run.id
            FROM ads_sync.sync_runs AS run
            JOIN ads_sync.sync_stream_runs AS stream_run
              ON stream_run.run_id = run.id
            WHERE run.id = ${prepared.runId}
              AND stream_run.id = ${prepared.streamRunId}
              AND run.status = 'succeeded'
              AND stream_run.status = 'succeeded'
          `;
          if (completed) {
            return;
          }
          throw new RunLifecycleError(
            `Run ${prepared.runId} is no longer running; it was already finalized and stays that way`
          );
        }
        await deps.onSucceeded?.(transaction, prepared);
        await transaction`
          UPDATE ads_sync.sync_stream_runs
          SET
            status = 'succeeded',
            source_record_count = ${sourceSummary.records},
            state_count = ${sourceSummary.states},
            finished_at = now()
          WHERE id = ${prepared.streamRunId}
        `;
      });
      try {
        await putJson(prepared.keys.summaryKey, summary);
        await insertArtifact(sql, {
          contentType: "application/json; charset=utf-8",
          key: prepared.keys.summaryKey,
          kind: "summary",
          manifest: summaryManifest,
          provider: prepared.connection.provider,
          runId: prepared.runId,
          streamRunId: prepared.streamRunId,
        });
      } catch (error) {
        console.warn("Could not persist ads sync success summary artifact", {
          error: boundedFailureText(
            error instanceof Error ? error.message : String(error)
          ),
          runId: prepared.runId,
          streamRunId: prepared.streamRunId,
        });
      }
      try {
        deps.progress?.(prepared.runId, {
          event: "run_succeeded",
          runId: prepared.runId,
          ...summary,
        });
      } catch (error) {
        console.warn("Could not publish ads sync success progress", {
          error: boundedFailureText(
            error instanceof Error ? error.message : String(error)
          ),
          runId: prepared.runId,
        });
      }
      return summary;
    });

  const finalizeFailed = (
    params: QualifiedRunParams,
    prepared: PreparedQualifiedRun | undefined,
    rawMessage: string
  ) =>
    withSql(async (sql) => {
      const message = boundedFailureText(rawMessage);
      if (prepared) {
        await sql`
          UPDATE ads_sync.sync_stream_runs
          SET status = 'failed', finished_at = now(), error_type = 'runtime_error', error_message = ${message}
          WHERE id = ${prepared.streamRunId}
            AND status IN ('queued', 'running')
        `;
      }
      // A run that is already terminal (failed by a sweep, for example) keeps
      // its first verdict; only an active run is moved to `failed` here.
      // oxlint-disable-next-line react-doctor/async-parallel -- failure bookkeeping is ordered so the run is terminal first
      await sql`
        UPDATE ads_sync.sync_runs
        SET status = 'failed', finished_at = now(), error_type = 'runtime_error', error_message = ${message}
        WHERE id = ${params.runId}
          AND status IN ('queued', 'running')
      `;
      await deps.onFailed?.(sql, params.runId);
      await sql`
        UPDATE ads_sync.sync_run_windows
        SET status = 'failed', finished_at = now(), error_message = ${message}, updated_at = now()
        WHERE run_id = ${params.runId}
          AND status IN ('queued', 'running')
      `;
      await sql`
        INSERT INTO ads_sync.sync_errors (id, run_id, stream_run_id, provider, error_type, error_message, error_json)
        VALUES (
          ${crypto.randomUUID()}, ${params.runId}, ${prepared?.streamRunId ?? null},
          ${prepared?.connection.provider ?? null}, 'runtime_error', ${message},
          ${sql.json({ message })}
        )
      `;
      deps.progress?.(params.runId, {
        connectionId: params.connectionId,
        error: message,
        event: "run_failed",
        runId: params.runId,
      });
    });

  const publishReporting = (prepared: PreparedQualifiedRun) =>
    publishTenantReporting({
      connect: deps.connectDestinationWriter,
      connection: prepared.connection,
      custody: deps.custody,
    });

  /** A publish after the commit; its failure is logged, not the run's. */
  const publishAfterCommit = async (prepared: PreparedQualifiedRun) => {
    try {
      await publishReporting(prepared);
    } catch (error) {
      console.warn("Ads Sync run committed but its reporting publish failed", {
        error: error instanceof Error ? error.message : String(error),
        runId: prepared.runId,
      });
    }
  };

  const run = async (params: QualifiedRunParams) => {
    let prepared: PreparedQualifiedRun | undefined;
    try {
      prepared = await prepare(params);
      // oxlint-disable-next-line react-doctor/async-parallel -- a Qualified Run is a strict step sequence
      await acquireLease(prepared);
      const source = await readSource(prepared);
      const destinationInput = await compileDestinationInputStep(prepared);
      const destination = await writeDestination(prepared);
      await commitState(prepared);
      await recordGeneration(prepared);
      const summary = await finalizeSucceeded(prepared, {
        destination,
        destinationInput,
        source,
      });
      await publishAfterCommit(prepared);
      return summary;
    } catch (error) {
      await finalizeFailed(
        params,
        prepared,
        error instanceof Error ? error.message : String(error)
      );
      throw error;
    } finally {
      if (prepared) {
        await releaseLease(prepared);
      }
    }
  };

  return {
    acquireLease,
    commitState,
    compileDestinationInput: compileDestinationInputStep,
    finalizeFailed,
    finalizeSucceeded,
    prepare,
    publishReporting,
    readSource,
    recordGeneration,
    releaseLease,
    run,
    writeDestination,
  };
}

function leaseOf(
  prepared: PreparedQualifiedRun,
  ttlSeconds: number
): StreamLease {
  return {
    leaseKey: prepared.lockKey,
    runId: prepared.runId,
    streamRunId: prepared.streamRunId,
    ttlSeconds,
  };
}

async function commitStates(
  sql: ControlSql,
  prepared: PreparedQualifiedRun,
  committedState: unknown[]
): Promise<StateCommitResult> {
  if (committedState.length === 0) {
    return { committed: false, reason: "no_state" };
  }
  await assertRunMayCommit(sql, {
    connectionId: prepared.connection.connectionId,
    leaseKey: prepared.lockKey,
    runId: prepared.runId,
    streamRunId: prepared.streamRunId,
  });
  await insertStateCommit(sql, {
    configuredCatalogHash: prepared.configuredCatalogHash,
    connectionId: prepared.connection.connectionId,
    provider: prepared.connection.provider,
    runId: prepared.runId,
    sourceConfigHash: prepared.sourceConfigHash,
    state: committedState,
    streamName: prepared.connection.streamName,
    streamRunId: prepared.streamRunId,
  });
  return { committed: true };
}

async function sha256Json(value: unknown) {
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}
