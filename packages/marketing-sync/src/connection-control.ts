/**
 * The connection-control contract between Loop and the shared runtime
 * (#2353 decisions 4 to 7).
 *
 * The runtime keeps itself up to date and owns the connection list, run state,
 * and progress. Loop is a client: it changes a connection through one route,
 * asks for a backfill through another, and reads outcomes from the
 * `ads_sync.sync_progress` view. Both halves parse these schemas, so a field
 * one half stops sending fails the other half closed.
 *
 * A request states its tenant as a Client Key and carries no secret value: a
 * credential ref is a name and a version (ADR 0054 decision 2).
 */
import { z } from "zod";

import { CLIENT_KEY_PATTERN } from "./credentials.js";
import { providerIdSchemaOf, providerManifests } from "./providers.js";

/** The runtime route that changes or checks one connection. */
export const connectionControlPath = (connectionId: string) =>
  `/connections/${encodeURIComponent(connectionId)}`;

/** The runtime route that queues a backfill plan for one connection. */
export const backfillPlanPath = (connectionId: string) =>
  `${connectionControlPath(connectionId)}/backfill-plans`;

const nonEmpty = z.string().min(1);

/**
 * A Client Key: the tenant identifier every deployment shares.
 *
 * It is the same key a client-scoped Logical Secret Handle names, so one
 * tenant reads the same on the wire, on a handle, and in a store entry name.
 */
export const ClientKeySchema = z.string().regex(CLIENT_KEY_PATTERN, {
  message: "A Client Key is lowercase letters, digits, and hyphens",
});

export type ClientKey = z.infer<typeof ClientKeySchema>;

/**
 * An opaque pointer to deployment-provided secret material. The version is an
 * exact pin; the ref carries no value.
 */
export const CredentialRefSchema = z.object({
  name: nonEmpty,
  version: nonEmpty,
});

export type CredentialRef = z.infer<typeof CredentialRefSchema>;

/** Derived from the registry, so Loop's runtime provider type follows it. */
const ProviderSchema = providerIdSchemaOf(providerManifests);

/** The lifecycle states a runtime connection can hold. */
export const SYNC_CONNECTION_STATUSES = [
  "disabled",
  "enabled",
  "paused",
  "revoked",
] as const;

const expectedVersion = z.int().positive().optional();

/**
 * One change to one connection.
 *
 * `enroll` pins the credential a provisioned connection runs with and enables
 * it. `pause`, `restore`, and `revoke` move its lifecycle. `check_now` runs
 * the normal check at once (decision 6). `expectedVersion` makes a lifecycle
 * change compare-and-swap and is required when starting work. Enrollment can
 * explicitly preserve a paused status while transferring its credential pin.
 */
export const ConnectionChangeRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("enroll"),
    clientKey: ClientKeySchema,
    credentialRef: CredentialRefSchema,
    expectedVersion,
    property: nonEmpty,
    provider: ProviderSchema,
    status: z.enum(["enabled", "paused"]).optional(),
  }),
  z.object({
    action: z.enum(["pause", "restore", "revoke"]),
    clientKey: ClientKeySchema,
    expectedVersion,
  }),
  z.object({
    action: z.literal("check_now"),
    clientKey: ClientKeySchema,
    expectedVersion: z.int().positive(),
  }),
]);

export type ConnectionChangeRequest = z.infer<
  typeof ConnectionChangeRequestSchema
>;

/** A connection as the runtime holds it after a change. */
export const SyncConnectionStateSchema = z.object({
  clientKey: ClientKeySchema,
  connectionId: nonEmpty,
  connectionVersion: z.int().positive(),
  credentialRef: CredentialRefSchema.nullable(),
  property: nonEmpty.nullable(),
  provider: ProviderSchema,
  status: z.enum(SYNC_CONNECTION_STATUSES),
});

export type SyncConnectionState = z.infer<typeof SyncConnectionStateSchema>;

const isoTimestamp = z
  .string()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: "A timestamp is an ISO 8601 string",
  });

/** What one connection check did. */
export const ConnectionCheckOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("not_enabled") }),
  z.object({ nextRunAt: isoTimestamp, outcome: z.literal("backing_off") }),
  z.object({
    outcome: z.literal("already_active"),
    restarted: z.boolean(),
    runId: nonEmpty,
    status: z.enum(["queued", "running"]),
  }),
  z.object({
    committedThrough: isoTimestamp.nullable(),
    outcome: z.literal("current"),
  }),
  z.object({
    backfillPlanId: nonEmpty.optional(),
    outcome: z.literal("queued"),
    runId: nonEmpty,
    window: z.object({
      id: nonEmpty,
      windowEnd: isoTimestamp,
      windowStart: isoTimestamp,
    }),
  }),
]);

export type ConnectionCheckOutcome = z.infer<
  typeof ConnectionCheckOutcomeSchema
>;

export const ConnectionChangeResponseSchema = z.object({
  check: ConnectionCheckOutcomeSchema.optional(),
  connection: SyncConnectionStateSchema,
});

export type ConnectionChangeResponse = z.infer<
  typeof ConnectionChangeResponseSchema
>;

/** A calendar date, `YYYY-MM-DD`. Backfill windows are whole UTC days. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine(
    (value) =>
      !Number.isNaN(new Date(value).getTime()) &&
      new Date(value).toISOString().slice(0, 10) === value,
    { message: "A date is a real YYYY-MM-DD calendar date" }
  );

/** A historical window, `[windowStart, windowEnd)`, of any allowed length. */
export const BackfillPlanRequestSchema = z
  .object({
    clientKey: ClientKeySchema,
    expectedVersion: z.int().positive(),
    windowEnd: isoDate,
    windowStart: isoDate,
  })
  .refine((request) => request.windowStart < request.windowEnd, {
    message: "A backfill window ends after it starts",
  });

export type BackfillPlanRequest = z.infer<typeof BackfillPlanRequestSchema>;

/** The plan a backfill request queued, answered before any window runs. */
export const BackfillPlanResponseSchema = z.object({
  planId: nonEmpty,
  status: z.literal("queued"),
  windowEnd: isoDate,
  windowStart: isoDate,
  windowsTotal: z.int().positive(),
});

export type BackfillPlanResponse = z.infer<typeof BackfillPlanResponseSchema>;

/** Why the runtime refused a connection request. */
export const CONNECTION_REFUSAL_REASONS = [
  "connection_not_found",
  "initial_feed_required",
  "invalid_request",
  "invalid_transition",
  "invalid_window",
  "plan_in_progress",
  "property_mismatch",
  "provider_mismatch",
  "version_conflict",
] as const;

export type ConnectionRefusalReason =
  (typeof CONNECTION_REFUSAL_REASONS)[number];

export const ConnectionRefusalSchema = z.object({
  error: nonEmpty,
  reason: z.enum(CONNECTION_REFUSAL_REASONS),
});

export type ConnectionRefusal = z.infer<typeof ConnectionRefusalSchema>;

const timestampOrNull = z
  .union([z.date(), isoTimestamp])
  .nullable()
  .transform((value) =>
    value === null ? null : new Date(value).toISOString()
  );

/** One row of `ads_sync.sync_progress`, as Loop reads it. */
export const SyncProgressRowSchema = z.object({
  backfill_covered_back_to: timestampOrNull,
  backfill_last_error_type: z.string().nullable(),
  backfill_plan_id: z.string().nullable(),
  backfill_status: z.string().nullable(),
  backfill_stop_reason: z.string().nullable(),
  backfill_window_end: timestampOrNull,
  backfill_window_start: timestampOrNull,
  backfill_windows_done: z.coerce.number().int(),
  backfill_windows_total: z.coerce.number().int().nullable(),
  client_key: ClientKeySchema,
  committed_through: timestampOrNull,
  connection_id: nonEmpty,
  connection_status: z.enum(SYNC_CONNECTION_STATUSES),
  connection_version: z.coerce.number().int().positive(),
  consecutive_failures: z.coerce.number().int(),
  covered_from: timestampOrNull,
  credential_ref_name: z.string().nullable(),
  credential_ref_version: z.string().nullable(),
  destination_schema: nonEmpty,
  enabled: z.boolean(),
  latest_run_error_type: z.string().nullable(),
  latest_run_finished_at: timestampOrNull,
  latest_run_id: z.string().nullable(),
  latest_run_started_at: timestampOrNull,
  latest_run_status: z.string().nullable(),
  next_run_at: timestampOrNull,
  property: z.string().nullable(),
  provider: ProviderSchema,
});

export type SyncProgressRow = z.output<typeof SyncProgressRowSchema>;

export class ConnectionContractError extends Error {
  override name = "ConnectionContractError";
}

const parseWith =
  <T>(schema: z.ZodType<T>, label: string) =>
  (value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new ConnectionContractError(
        `${label} does not match the connection-control contract: ${parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`
          )
          .join("; ")}`
      );
    }
    return parsed.data;
  };

export const parseConnectionChangeRequest = parseWith(
  ConnectionChangeRequestSchema,
  "A connection change request"
);
export const parseConnectionChangeResponse = parseWith(
  ConnectionChangeResponseSchema,
  "A connection change response"
);
export const parseBackfillPlanRequest = parseWith(
  BackfillPlanRequestSchema,
  "A backfill plan request"
);
export const parseBackfillPlanResponse = parseWith(
  BackfillPlanResponseSchema,
  "A backfill plan response"
);
export const parseConnectionRefusal = parseWith(
  ConnectionRefusalSchema,
  "A connection refusal"
);
export const parseSyncProgressRow = parseWith(
  SyncProgressRowSchema,
  "A sync progress row"
);
