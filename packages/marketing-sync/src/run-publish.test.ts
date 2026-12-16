import type postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import type { SyncConnectionDefinition } from "./core.js";
import { CustodyFenceError } from "./run-custody.js";
import type { QualifiedRunCustodyAdapter } from "./run-custody.js";
import {
  destinationWriterCoordinates,
  publishTenantReporting,
  ReportingPublishError,
} from "./run-publish.js";
import type { DestinationWriterCoordinates } from "./run-publish.js";

const PASSWORD = "pscale_pw_example_not_a_secret";

const WRITER_CONFIG = {
  database: "postgres",
  host: "aws-us-west-2.example.psdb.cloud",
  password: PASSWORD,
  port: 5432,
  raw_data_schema: "t_example_client__airbyte_raw_google_ads",
  schema: "t_example_client__airbyte_google_ads",
  ssl: true,
  username: "t_example_client_airbyte_writer.abcdefghij12",
};

const connectionFor = (clientKey: string | null) =>
  ({ clientKey, connectionId: "connection-1" }) as SyncConnectionDefinition;

const custodyWith = (config: unknown) =>
  ({
    destinationConfig: vi.fn<() => Promise<unknown>>(async () => config),
  }) as unknown as QualifiedRunCustodyAdapter;

const fakeWriter = (outcome: "fails" | "succeeds") => {
  const statements: string[] = [];
  const end = vi.fn<() => Promise<void>>(async () => {});
  const unsafe = vi.fn<(statement: string) => Promise<never[]>>(
    async (statement) => {
      statements.push(statement);
      if (outcome === "fails") {
        throw new Error(`connection to ${WRITER_CONFIG.host} as ${PASSWORD}`);
      }
      return [];
    }
  );
  const connect = vi.fn<
    (coordinates: DestinationWriterCoordinates) => {
      end: () => Promise<void>;
      sql: postgres.Sql;
    }
  >(() => ({
    end,
    sql: { unsafe } as unknown as postgres.Sql,
  }));
  return { connect, end, statements };
};

describe(publishTenantReporting, () => {
  it("publishes the tenant's reporting schema as its writer", async () => {
    const writer = fakeWriter("succeeds");
    await expect(
      publishTenantReporting({
        connect: writer.connect,
        connection: connectionFor("example-client"),
        custody: custodyWith(WRITER_CONFIG),
      })
    ).resolves.toStrictEqual({
      published: true,
      reportingSchema: "t_example_client__ads_sync_reporting",
    });
    expect(writer.connect).toHaveBeenCalledExactlyOnceWith({
      database: "postgres",
      host: WRITER_CONFIG.host,
      password: PASSWORD,
      port: 5432,
      username: WRITER_CONFIG.username,
    });
    expect(writer.statements).toStrictEqual([
      "SELECT t_example_client__ads_sync_reporting.publish_committed()",
    ]);
    expect(writer.end).toHaveBeenCalledOnce();
  });

  it("publishes nothing on a one-off deployment, which reads its views", async () => {
    const writer = fakeWriter("succeeds");
    const custody = custodyWith(WRITER_CONFIG);
    await expect(
      publishTenantReporting({
        connect: writer.connect,
        connection: connectionFor(null),
        custody,
      })
    ).resolves.toStrictEqual({ published: false });
    expect(custody.destinationConfig).not.toHaveBeenCalled();
    expect(writer.connect).not.toHaveBeenCalled();
  });

  it("refuses a tenant run that has no writer connection to publish with", async () => {
    await expect(
      publishTenantReporting({
        connect: undefined,
        connection: connectionFor("example-client"),
        custody: custodyWith(WRITER_CONFIG),
      })
    ).rejects.toThrow(ReportingPublishError);
  });

  it("names the schema, not what the driver said, and still closes", async () => {
    const writer = fakeWriter("fails");
    const publish = publishTenantReporting({
      connect: writer.connect,
      connection: connectionFor("example-client"),
      custody: custodyWith(WRITER_CONFIG),
    });
    const refusal = await publish.then(
      () => null,
      (error: unknown) => error
    );
    expect(refusal).toStrictEqual(
      new ReportingPublishError(
        "publishing t_example_client__ads_sync_reporting failed"
      )
    );
    expect(String(refusal)).not.toContain(PASSWORD);
    expect(String(refusal)).not.toContain(WRITER_CONFIG.host);
    expect(writer.end).toHaveBeenCalledOnce();
  });
});

describe(destinationWriterCoordinates, () => {
  it.each(["host", "database", "username", "password"] as const)(
    "refuses a destination config with no %s",
    (field) => {
      expect(() =>
        destinationWriterCoordinates({ ...WRITER_CONFIG, [field]: "" })
      ).toThrow(CustodyFenceError);
    }
  );

  it("refuses a port that is not a whole number", () => {
    expect(() =>
      destinationWriterCoordinates({ ...WRITER_CONFIG, port: "5432" })
    ).toThrow(CustodyFenceError);
  });
});
