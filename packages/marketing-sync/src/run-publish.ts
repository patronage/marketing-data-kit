/**
 * Publishing a tenant's Reporting Contract tables after a run commits.
 *
 * The contract's views compute every row from the tenant's whole Direct Load
 * history, so the reader does not read them. It reads typed, indexed tables
 * of the same names, and `publish_committed()` brings those tables up to the
 * views. A run calls it right after its success commits (ADR 0061: only a
 * committed generation is visible), as the tenant's Airbyte writer: the one
 * tenant credential a run already holds. The function runs as the shared
 * owner, so the writer gains no read of the reporting schema by calling it.
 *
 * A publish is idempotent and catches up anything an earlier one missed, so a
 * failed publish leaves the tables one run behind, never wrong, and the run
 * that failed to publish is still a succeeded run.
 */
import type postgres from "postgres";

import type { SyncConnectionDefinition } from "./core.js";
import { CustodyFenceError } from "./run-custody.js";
import type { QualifiedRunCustodyAdapter } from "./run-custody.js";
import {
  TENANT_REPORTING_PUBLISH_FUNCTION,
  tenantReportingSchema,
} from "./sql.js";

/** Where and as whom the tenant's Airbyte writer connects. */
export interface DestinationWriterCoordinates {
  database: string;
  host: string;
  password: string;
  port: number;
  username: string;
}

/** Opens one connection as the tenant's Airbyte writer. */
export type DestinationWriterConnect = (
  coordinates: DestinationWriterCoordinates
) => { end: () => Promise<void>; sql: postgres.Sql };

/**
 * A publish that did not complete. It carries the tenant's reporting schema
 * and nothing a driver said, because a driver message can carry the
 * connection's coordinates.
 */
export class ReportingPublishError extends Error {
  override name = "ReportingPublishError";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requiredText = (config: Record<string, unknown>, field: string) => {
  const value = config[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new CustodyFenceError(
      `the destination config custody placed states no ${field}`
    );
  }
  return value;
};

/** The writer's coordinates from the destination config custody placed. */
export const destinationWriterCoordinates = (
  config: unknown
): DestinationWriterCoordinates => {
  if (!isRecord(config)) {
    throw new CustodyFenceError("the destination config is not an object");
  }
  const { port } = config;
  if (typeof port !== "number" || !Number.isInteger(port)) {
    throw new CustodyFenceError(
      "the destination config custody placed states no port"
    );
  }
  return {
    database: requiredText(config, "database"),
    host: requiredText(config, "host"),
    password: requiredText(config, "password"),
    port,
    username: requiredText(config, "username"),
  };
};

/**
 * Publish one tenant's committed generations into its contract tables.
 *
 * A one-off deployment reads its views directly and has nothing to publish.
 */
export async function publishTenantReporting(options: {
  connect: DestinationWriterConnect | undefined;
  connection: SyncConnectionDefinition;
  custody: QualifiedRunCustodyAdapter;
}): Promise<{ published: boolean; reportingSchema?: string }> {
  const { clientKey } = options.connection;
  if (clientKey === null) {
    return { published: false };
  }
  const reportingSchema = tenantReportingSchema(clientKey);
  if (options.connect === undefined) {
    throw new ReportingPublishError(
      `no writer connection is configured to publish ${reportingSchema}`
    );
  }
  const coordinates = destinationWriterCoordinates(
    await options.custody.destinationConfig(options.connection)
  );
  let connection: ReturnType<DestinationWriterConnect>;
  try {
    connection = options.connect(coordinates);
  } catch {
    throw new ReportingPublishError(
      `the writer connection to publish ${reportingSchema} could not be opened`
    );
  }
  try {
    // The schema name is derived from a validated Client Key, never taken
    // from input, so it is safe to place in the statement.
    await connection.sql.unsafe(
      `SELECT ${reportingSchema}.${TENANT_REPORTING_PUBLISH_FUNCTION}()`
    );
  } catch {
    throw new ReportingPublishError(`publishing ${reportingSchema} failed`);
  } finally {
    try {
      await connection.end();
    } catch {
      console.error(
        "Could not close the Ads Sync reporting publish connection",
        {
          reportingSchema,
        }
      );
    }
  }
  return { published: true, reportingSchema };
}
