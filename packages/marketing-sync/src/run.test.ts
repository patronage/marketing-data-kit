import { createHash } from "node:crypto";

import type postgres from "postgres";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  providerDefinitions,
  providerManifest,
  providerManifests,
  recordByProvider,
} from "./providers.js";
import type {
  ArtifactBucket,
  ContainerImagePin,
  QualifiedRunDependencies,
} from "./run.js";
import {
  createQualifiedRunAdapter,
  MAX_FAILURE_TEXT_BYTES,
  RunLifecycleError,
  sanitizeAirbyteStdout,
} from "./run.js";
import {
  staticCustodyAdapter,
  syncConnectionFixture,
} from "./test-fixtures/qualified-run-doubles.js";

const searchConsole = providerManifest("google_search_console");

const CONNECTION_ID = "example_gsc_connection";
const RUN_ID = "example-run-id";
const STREAM_NAME = searchConsole.streams.primaryStream;

const SOURCE_PIN: ContainerImagePin = {
  connectorImage: "example/source-google-search-console:1.0.0@sha256:aaa",
  wrapperVersion: "ads-sync-wrapper-v0.4",
};
const DESTINATION_PIN: ContainerImagePin = {
  connectorImage: "example/destination-postgres:1.0.0@sha256:bbb",
  wrapperVersion: "ads-sync-wrapper-v0.4",
};

const CONFIGURED_CATALOG = {
  streams: [
    {
      destination_sync_mode: "append_dedup",
      stream: { name: STREAM_NAME },
      sync_mode: "incremental",
    },
  ],
};

const SOURCE_STDOUT = [
  JSON.stringify({
    record: { data: { clicks: 1 }, emitted_at: 1, stream: STREAM_NAME },
    type: "RECORD",
  }),
  JSON.stringify({
    state: {
      stream: {
        stream_descriptor: { name: STREAM_NAME },
        stream_state: { date: "2026-01-01" },
      },
      type: "STREAM",
    },
    type: "STATE",
  }),
].join("\n");

const CONNECTION_ROW = {
  account_id: null,
  airbyte_schema:
    providerDefinitions.google_search_console.defaultAirbyteSchema,
  configured_catalog_hash: "0".repeat(64),
  configured_catalog_ref: "ads-sync.config.ts#example.catalog",
  display_name: "Example Search Console connection",
  id: CONNECTION_ID,
  next_run_at: null,
  provider: "google_search_console",
  reporting_enabled: true,
  schedule_cron: null,
  schedule_every_minutes: 1440,
  selected_streams: [STREAM_NAME],
  source_config_fingerprint: "1".repeat(64),
  source_config_ref: "GOOGLE_SEARCH_CONSOLE_SOURCE_CONFIG_JSON",
  source_identity: { site_url: "sc-domain:example.com" },
  state_config_ref: "GOOGLE_SEARCH_CONSOLE_SOURCE_STATE_JSON",
  status: "enabled",
  stream_group: STREAM_NAME,
  stream_name: STREAM_NAME,
};

interface RecordedStatement {
  text: string;
  values: unknown[];
}

interface FakeControlStore {
  events: string[];
  /**
   * The stream run that already holds the ledger's generation, if any. When
   * set, the ledger insert conflicts as Postgres would.
   */
  ledgerHolder: { streamRunId: string | null };
  lifecycle: Record<string, unknown>;
  sql: () => postgres.Sql;
  statements: RecordedStatement[];
}

function recordFinalization(
  lifecycle: Record<string, unknown>,
  text: string,
  values: unknown[]
): { id: string }[] | undefined {
  const [runId, streamRunId] = values;
  if (
    text.includes("UPDATE ads_sync.sync_runs") &&
    text.includes("SET status = 'succeeded'")
  ) {
    if (lifecycle.run_status !== "running") {
      return [];
    }
    lifecycle.run_status = "succeeded";
    return [{ id: RUN_ID }];
  }
  if (text.includes("INSERT INTO ads_sync.sync_stream_runs")) {
    [lifecycle.stream_run_id] = values;
  }
  if (
    text.includes("SELECT run.id") &&
    text.includes("JOIN ads_sync.sync_stream_runs")
  ) {
    return runId === RUN_ID &&
      streamRunId === lifecycle.stream_run_id &&
      lifecycle.run_status === "succeeded" &&
      lifecycle.stream_status === "succeeded"
      ? [{ id: RUN_ID }]
      : [];
  }
  if (
    text.includes("UPDATE ads_sync.sync_stream_runs") &&
    text.includes("WHERE id = ?")
  ) {
    if (text.includes("status = 'succeeded'")) {
      lifecycle.stream_status = "succeeded";
    } else if (
      text.includes("status = 'failed'") &&
      (!text.includes("AND status IN ('queued', 'running')") ||
        lifecycle.stream_status === "queued" ||
        lifecycle.stream_status === "running")
    ) {
      lifecycle.stream_status = "failed";
    }
  }
  return undefined;
}

function fakeControlStore(events: string[]): FakeControlStore {
  const statements: RecordedStatement[] = [];
  const lifecycle: Record<string, unknown> = {
    connection_status: "enabled",
    lease_run_id: RUN_ID,
    run_status: "running",
    stream_status: "running",
  };
  const ledgerHolder: { streamRunId: string | null } = { streamRunId: null };

  const query = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    statements.push({ text, values });
    if (text.includes("INSERT INTO ads_sync.sync_state_commits")) {
      events.push("state_commit");
    }
    if (
      text.includes("FROM ads_sync.sync_connections") &&
      text.includes("status = 'enabled'")
    ) {
      return Promise.resolve([CONNECTION_ROW]);
    }
    if (
      text.includes("UPDATE ads_sync.sync_runs") &&
      text.includes("SET status = 'running'")
    ) {
      return Promise.resolve(
        lifecycle.run_status === "queued" || lifecycle.run_status === "running"
          ? [{ id: RUN_ID }]
          : []
      );
    }
    const finalized = recordFinalization(lifecycle, text, values);
    if (finalized !== undefined) {
      return Promise.resolve(finalized);
    }
    if (text.includes("INSERT INTO ads_sync.sync_generation_ledger")) {
      return Promise.resolve(
        ledgerHolder.streamRunId === null ? [{ id: "ledger-row" }] : []
      );
    }
    if (text.includes("FROM ads_sync.sync_generation_ledger")) {
      return Promise.resolve(
        ledgerHolder.streamRunId === null
          ? []
          : [{ stream_run_id: ledgerHolder.streamRunId }]
      );
    }
    if (text.includes("INSERT INTO ads_sync.sync_stream_leases")) {
      return Promise.resolve([{ lease_key: `lease-${CONNECTION_ID}` }]);
    }
    if (text.includes("UPDATE ads_sync.sync_stream_leases")) {
      return Promise.resolve([{ lease_key: `lease-${CONNECTION_ID}` }]);
    }
    if (text.includes("SELECT state_commits.state_json")) {
      return Promise.resolve([]);
    }
    if (text.includes("AS connection_status")) {
      return Promise.resolve([lifecycle]);
    }
    return Promise.resolve([]);
  };

  const client = Object.assign(vi.fn(query), {
    begin: (handler: (transaction: unknown) => Promise<unknown>) =>
      handler(client),
    end: () => Promise.resolve(),
    json: (value: unknown) => value,
  }) as unknown as postgres.Sql;

  return { events, ledgerHolder, lifecycle, sql: () => client, statements };
}

function memoryArtifacts(): ArtifactBucket & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    delete: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
    get: (key: string) => {
      const body = store.get(key);
      return Promise.resolve(
        body === undefined
          ? null
          : {
              body: new Blob([body]).stream(),
              size: new TextEncoder().encode(body).byteLength,
            }
      );
    },
    put: async (key: string, body: ReadableStream<Uint8Array> | string) => {
      store.set(
        key,
        typeof body === "string" ? body : await new Response(body).text()
      );
    },
    store,
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  Response.json(body, { status });

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const textResponse = (text: string) =>
  new Response(text, { headers: { "content-length": String(text.length) } });

const caughtError = (value: unknown) => value;

interface HarnessOptions {
  destinationMetadata?: unknown;
  destinationOutput?: { stderr?: string; stdout?: string };
  destinationWrite?: () => Response;
  sourceMetadata?: () => Response;
  sourceOutput?: { stderr?: string; stdout?: string };
}

function harness(options: HarnessOptions = {}) {
  const events: string[] = [];
  const control = fakeControlStore(events);
  const artifacts = memoryArtifacts();
  const sourceMetadataFetch = vi.fn<() => Response>(
    options.sourceMetadata ?? (() => jsonResponse(SOURCE_PIN))
  );
  const destinationMetadataFetch = vi.fn<() => Response>(() =>
    jsonResponse(options.destinationMetadata ?? DESTINATION_PIN)
  );

  const sourceContainer = {
    fetch: vi.fn<(request: Request) => Promise<Response>>((request) => {
      if (request.url.endsWith("/metadata")) {
        return Promise.resolve(sourceMetadataFetch());
      }
      if (request.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (request.url.endsWith("/stdout")) {
        return Promise.resolve(
          textResponse(options.sourceOutput?.stdout ?? SOURCE_STDOUT)
        );
      }
      if (request.url.endsWith("/stderr")) {
        return Promise.resolve(
          textResponse(options.sourceOutput?.stderr ?? "")
        );
      }
      return Promise.resolve(
        jsonResponse({
          exitCode: 0,
          sessionId: "source-session",
          stderrLength: (options.sourceOutput?.stderr ?? "").length,
          stderrSha256: sha256(options.sourceOutput?.stderr ?? ""),
          stdoutLength: (options.sourceOutput?.stdout ?? SOURCE_STDOUT).length,
          stdoutSha256: sha256(options.sourceOutput?.stdout ?? SOURCE_STDOUT),
          success: true,
        })
      );
    }),
    stop: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };

  const destinationContainer = {
    fetch: vi.fn<(request: Request) => Promise<Response>>(async (request) => {
      if (request.url.endsWith("/metadata")) {
        return destinationMetadataFetch();
      }
      if (request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (request.url.endsWith("/write-sessions")) {
        return jsonResponse({ sessionId: "destination-session" }, 201);
      }
      if (request.url.endsWith("/stdout")) {
        return textResponse(options.destinationOutput?.stdout ?? SOURCE_STDOUT);
      }
      if (request.url.endsWith("/stderr")) {
        return textResponse(options.destinationOutput?.stderr ?? "");
      }
      events.push("destination_write");
      if (options.destinationWrite) {
        return options.destinationWrite();
      }
      const input = await request.text();
      return jsonResponse({
        exitCode: 0,
        inputLength: new TextEncoder().encode(input).byteLength,
        inputSha256: sha256(input),
        sessionId: "destination-session",
        stderrLength: (options.destinationOutput?.stderr ?? "").length,
        stderrSha256: sha256(options.destinationOutput?.stderr ?? ""),
        stdoutLength: (options.destinationOutput?.stdout ?? SOURCE_STDOUT)
          .length,
        stdoutSha256: sha256(
          options.destinationOutput?.stdout ?? SOURCE_STDOUT
        ),
        success: true,
      });
    }),
    stop: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };

  const custody = {
    destinationConfig: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve({ host: "db.example.invalid" })
    ),
    seedState: vi.fn<() => Promise<unknown>>(() => Promise.resolve()),
    sourceConfig: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve({ site_urls: ["sc-domain:example.com"] })
    ),
  };

  const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());

  const dependencies: QualifiedRunDependencies = {
    artifacts,
    coldStart: { maxAttempts: 1, retryDelayMs: 0, sleep },
    connections: { configuredCatalog: () => CONFIGURED_CATALOG },
    containers: {
      destination: () => destinationContainer,
      // The double pins every container kind the registry can dispatch.
      pins: {
        destination: DESTINATION_PIN,
        ...recordByProvider(providerManifests, () => SOURCE_PIN),
      },
      source: () => sourceContainer,
    },
    custody,
    sql: control.sql,
  };

  return {
    artifacts,
    control,
    custody,
    dependencies,
    destinationContainer,
    destinationMetadataFetch,
    events,
    sleep,
    sourceContainer,
    sourceMetadataFetch,
  };
}

const params = { connectionId: CONNECTION_ID, runId: RUN_ID };

const statementIndex = (
  statements: RecordedStatement[],
  ...needles: string[]
) =>
  statements.findIndex((entry) => needles.every((n) => entry.text.includes(n)));

describe(sanitizeAirbyteStdout, () => {
  it("preserves top-level RECORD and STATE envelopes byte-identically", () => {
    const record =
      '  { "record": {"data":{"password":"customer-data","type":"customer-type"}}, "type" : "RECORD" }  ';
    const state =
      '{"state":{"data":{"refresh_token":"cursor-value"}},"type":"STATE"}';

    expect(sanitizeAirbyteStdout(`${record}\n${state}`)).toBe(
      `${record}\n${state}`
    );
  });

  it.each([
    [
      "nested RECORD in a LOG envelope",
      '{"type":"LOG","log":{"message":{"type":"RECORD","refresh_token":"NESTED-SECRET"}}}',
      "NESTED-SECRET",
    ],
    [
      "nested STATE in an untyped envelope",
      '{"message":{"type":"STATE","password":"NESTED-SECRET"}}',
      "NESTED-SECRET",
    ],
    [
      "JSON string containing a RECORD envelope",
      '"{\\"type\\":\\"RECORD\\",\\"password\\":\\"STRING-SECRET\\"}"',
      "STRING-SECRET",
    ],
    [
      "malformed JSON containing a RECORD type",
      '{"type":"RECORD","password":"MALFORMED-SECRET"',
      "MALFORMED-SECRET",
    ],
    [
      "RECORD claim without a record payload",
      '{"type":"RECORD","password":"MISSING-PAYLOAD-SECRET"}',
      "MISSING-PAYLOAD-SECRET",
    ],
    [
      "duplicate top-level type claim",
      '{"type":"LOG","record":{},"\\u0074ype":"RECORD","password":"DUPLICATE-TYPE-SECRET"}',
      "DUPLICATE-TYPE-SECRET",
    ],
  ])("redacts %s", (_case, line, secret) => {
    const sanitized = sanitizeAirbyteStdout(line);

    expect(sanitized).not.toContain(secret);
    expect(sanitized).toContain("<redacted>");
  });
});

describe(createQualifiedRunAdapter, () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Best-effort seam warnings are not under test.
    });
  });

  it("commits state only after the destination write succeeds", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const summary = await adapter.run(params);

    expect(summary.stateCommit).toMatchObject({ committed: true });
    expect(context.events.indexOf("destination_write")).toBeGreaterThanOrEqual(
      0
    );
    expect(context.events.indexOf("state_commit")).toBeGreaterThan(
      context.events.indexOf("destination_write")
    );
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_state_commits"
      )
    ).toBeGreaterThan(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_stream_runs"
      )
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("never commits state when the destination write reports failure", async () => {
    const context = harness({
      destinationWrite: () =>
        jsonResponse({
          exitCode: 1,
          sessionId: "destination-session",
          stderrLength: 29,
          stderrSha256: "stderr",
          stdoutLength: 0,
          stdoutSha256: "stdout",
          success: false,
        }),
    });
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(
      /Destination write failed/u
    );

    expect(context.events).not.toContain("state_commit");
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_state_commits"
      )
    ).toBe(-1);
    expect(
      statementIndex(
        context.control.statements,
        "UPDATE ads_sync.sync_runs",
        "status = 'failed'"
      )
    ).toBeGreaterThan(-1);
  });

  it("does not resurrect a run the sweep already failed closed", async () => {
    const context = harness();
    context.control.lifecycle.run_status = "failed";
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(/not queued or running/u);

    expect(context.events).not.toContain("destination_write");
    expect(context.sourceContainer.fetch).not.toHaveBeenCalled();
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_stream_runs"
      )
    ).toBe(-1);
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_stream_leases"
      )
    ).toBe(-1);
    const failedUpdate = context.control.statements.find(
      (entry) =>
        entry.text.includes("UPDATE ads_sync.sync_runs") &&
        entry.text.includes("status = 'failed'")
    );
    expect(failedUpdate?.text).toContain("AND status IN ('queued', 'running')");
  });

  it("keeps a run the sweep failed mid-flight failed instead of succeeding it", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);
    const source = await adapter.readSource(prepared);
    const destinationInput = await adapter.compileDestinationInput(prepared);
    const destination = await adapter.writeDestination(prepared);
    await adapter.commitState(prepared);
    await adapter.recordGeneration(prepared);
    context.control.lifecycle.run_status = "failed";

    await expect(
      adapter.finalizeSucceeded(prepared, {
        destination,
        destinationInput,
        source,
      })
    ).rejects.toBeInstanceOf(RunLifecycleError);
    const success = context.control.statements.find((entry) =>
      entry.text.includes("SET status = 'succeeded', finished_at = now()")
    );
    expect(success?.text).toContain("AND status = 'running'");
    expect(
      statementIndex(
        context.control.statements,
        "UPDATE ads_sync.sync_stream_runs",
        "status = 'succeeded'"
      )
    ).toBe(-1);
  });

  it("replays committed success without repeating bookkeeping or downgrading the stream", async () => {
    const context = harness();
    const onSucceeded =
      vi.fn<NonNullable<QualifiedRunDependencies["onSucceeded"]>>();
    context.dependencies.onSucceeded = onSucceeded;
    const adapter = createQualifiedRunAdapter(context.dependencies);
    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);
    const source = await adapter.readSource(prepared);
    const destinationInput = await adapter.compileDestinationInput(prepared);
    const destination = await adapter.writeDestination(prepared);
    await adapter.commitState(prepared);
    await adapter.recordGeneration(prepared);
    const result = { destination, destinationInput, source };

    const summary = await adapter.finalizeSucceeded(prepared, result);
    // The transaction committed, but the Workflow did not persist the step
    // result. A new adapter represents the retry in a fresh invocation.
    const retry = createQualifiedRunAdapter(context.dependencies);
    await expect(
      retry.finalizeSucceeded(prepared, result)
    ).resolves.toStrictEqual(summary);
    expect(onSucceeded).toHaveBeenCalledOnce();

    // Late failure cleanup must also preserve the successful stream verdict.
    await retry.finalizeFailed(params, prepared, "acknowledgement lost");
    expect(context.control.lifecycle.stream_status).toBe("succeeded");

    // A successful parent is insufficient if it is not this completed stream.
    await expect(
      retry.finalizeSucceeded(
        { ...prepared, streamRunId: "another-stream" },
        result
      )
    ).rejects.toBeInstanceOf(RunLifecycleError);
  });

  it("fails a run whose destination committed no state", async () => {
    const recordOnly = SOURCE_STDOUT.split("\n")[0] ?? "";
    const context = harness({ destinationOutput: { stdout: recordOnly } });
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(/committed no state/u);

    expect(
      statementIndex(
        context.control.statements,
        "UPDATE ads_sync.sync_runs",
        "SET status = 'succeeded'"
      )
    ).toBe(-1);
    expect(
      statementIndex(
        context.control.statements,
        "UPDATE ads_sync.sync_runs",
        "status = 'failed'"
      )
    ).toBeGreaterThan(-1);
  });

  it("refuses a generation another stream run already recorded", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);
    const prepared = await adapter.prepare(params);
    context.control.ledgerHolder.streamRunId = "another-stream-run";

    await expect(adapter.recordGeneration(prepared)).rejects.toBeInstanceOf(
      RunLifecycleError
    );
  });

  it("treats its own already-recorded generation as recorded", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);
    const prepared = await adapter.prepare(params);
    context.control.ledgerHolder.streamRunId = prepared.streamRunId;

    await expect(adapter.recordGeneration(prepared)).resolves.toStrictEqual({
      recorded: true,
    });
  });

  it("holds the stream lease for the configured lifetime", async () => {
    const context = harness();
    context.dependencies.streamLeaseTtlSeconds = 600;
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);

    const acquire = context.control.statements.find((entry) =>
      entry.text.includes("INSERT INTO ads_sync.sync_stream_leases")
    );
    expect(acquire?.text).toContain("make_interval(secs => ");
    expect(acquire?.values).toContain(600);
  });

  it("defaults the stream lease to two hours", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);

    const acquire = context.control.statements.find((entry) =>
      entry.text.includes("INSERT INTO ads_sync.sync_stream_leases")
    );
    expect(acquire?.values).toContain(7200);
  });

  it("refuses the state commit when the fresh lifecycle check fails", async () => {
    const context = harness();
    context.control.lifecycle.connection_status = "disabled";
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);
    await adapter.readSource(prepared);
    await adapter.compileDestinationInput(prepared);

    await expect(adapter.writeDestination(prepared)).rejects.toBeInstanceOf(
      RunLifecycleError
    );
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_state_commits"
      )
    ).toBe(-1);
  });

  it("fails the run when the source image pin mismatches, without retry", async () => {
    const context = harness({
      sourceMetadata: () =>
        jsonResponse({ ...SOURCE_PIN, wrapperVersion: "0" }),
    });
    context.dependencies.coldStart = {
      maxAttempts: 4,
      retryDelayMs: 1,
      sleep: context.sleep,
    };
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(/metadata mismatch/u);

    expect(context.sourceMetadataFetch).toHaveBeenCalledOnce();
    expect(context.sleep).not.toHaveBeenCalled();
  });

  it("fails closed when the destination image pin mismatches", async () => {
    const context = harness({
      destinationMetadata: { ...DESTINATION_PIN, wrapperVersion: "0" },
    });
    context.dependencies.coldStart = {
      maxAttempts: 4,
      retryDelayMs: 1,
      sleep: context.sleep,
    };
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(/metadata mismatch/u);

    expect(context.destinationMetadataFetch).toHaveBeenCalledOnce();
    expect(context.destinationContainer.fetch).toHaveBeenCalledOnce();
    expect(context.sleep).not.toHaveBeenCalled();
    expect(context.events).not.toContain("destination_write");
    expect(context.events).not.toContain("state_commit");
    expect(
      statementIndex(
        context.control.statements,
        "INSERT INTO ads_sync.sync_state_commits"
      )
    ).toBe(-1);
    expect(
      statementIndex(
        context.control.statements,
        "UPDATE ads_sync.sync_runs",
        "status = 'failed'"
      )
    ).toBeGreaterThan(-1);
  });

  it("retries an unavailable source container a bounded number of times", async () => {
    const context = harness({
      sourceMetadata: () => jsonResponse({ status: "starting" }, 500),
    });
    context.dependencies.coldStart = {
      maxAttempts: 3,
      retryDelayMs: 1,
      sleep: context.sleep,
    };
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const failure = await adapter.run(params).catch(caughtError);

    expect(failure).toMatchObject({ reason: "unavailable" });
    expect(context.sourceMetadataFetch).toHaveBeenCalledTimes(3);
    expect(context.sleep).toHaveBeenCalledTimes(2);
  });

  it("bounds and redacts failure text written to control rows", async () => {
    const context = harness({
      destinationWrite: () =>
        new Response(
          `{'refresh_token': 'SECRET-VALUE-123'} ${"x".repeat(MAX_FAILURE_TEXT_BYTES * 3)}`,
          { status: 500 }
        ),
    });
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await expect(adapter.run(params)).rejects.toThrow(
      /Destination write failed/u
    );

    const failureMessages = context.control.statements
      .filter(
        (entry) =>
          (entry.text.includes("UPDATE ads_sync.sync_runs") &&
            entry.text.includes("status = 'failed'")) ||
          entry.text.includes("INSERT INTO ads_sync.sync_errors")
      )
      .flatMap((entry) => entry.values.filter((v) => typeof v === "string"));

    const boundedMessages = failureMessages.filter((value) =>
      value.includes("Destination write failed")
    );
    expect(boundedMessages.length).toBeGreaterThanOrEqual(2);
    for (const message of boundedMessages) {
      expect(message).not.toContain("SECRET-VALUE-123");
      expect(message).toContain("<redacted>");
      expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(
        MAX_FAILURE_TEXT_BYTES
      );
    }
  });

  it("reads every secret through the custody adapter and never an environment", async () => {
    const context = harness();
    const adapter = createQualifiedRunAdapter(context.dependencies);

    await adapter.run(params);

    const connection = expect.objectContaining({
      connectionId: CONNECTION_ID,
      provider: "google_search_console",
    }) as unknown;
    expect(context.custody.sourceConfig).toHaveBeenCalledWith(connection);
    expect(context.custody.seedState).toHaveBeenCalledWith(connection);
    expect(context.custody.destinationConfig).toHaveBeenCalledWith(connection);

    // Compiles only while `env` is absent from the dependency contract.
    const forbidden: Exclude<"env", keyof QualifiedRunDependencies> = "env";
    expect(forbidden).toBe("env");
  });

  it("enforces artifact bounds on source stdout", async () => {
    const context = harness();
    context.dependencies.limits = {
      maxDestinationInputBytes: 10,
      maxLines: 1000,
      maxSourceStdoutBytes: 10,
    };
    const adapter = createQualifiedRunAdapter(context.dependencies);

    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);

    await expect(adapter.readSource(prepared)).rejects.toThrow(/above limit/u);
  });

  it("measures transformed connector artifacts before streaming them to storage", async () => {
    const context = harness();
    const originalPut = context.artifacts.put;
    const uploads: { key: string; size: number | undefined }[] = [];
    vi.spyOn(context.artifacts, "put").mockImplementation(
      async (key, body, options) => {
        if (typeof body !== "string") {
          uploads.push({ key, size: options?.size });
        }
        return originalPut(key, body, options);
      }
    );
    const adapter = createQualifiedRunAdapter(context.dependencies);
    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);

    await adapter.readSource(prepared);

    expect(uploads).toHaveLength(2);
    for (const upload of uploads) {
      const body = context.artifacts.store.get(upload.key);
      expect(upload.size).toBe(new TextEncoder().encode(body).byteLength);
    }
  });

  it("deletes an interrupted upload before releasing the connector session", async () => {
    const context = harness();
    const originalPut = context.artifacts.put;
    vi.spyOn(context.artifacts, "put").mockImplementation(
      async (key, body, options) => {
        if (key.includes("source-read.stdout") && typeof body !== "string") {
          const reader = body.getReader();
          const first = await reader.read();
          context.artifacts.store.set(
            key,
            first.done ? "" : new TextDecoder().decode(first.value)
          );
          await reader.cancel();
          throw new Error("simulated R2 interruption");
        }
        return originalPut(key, body, options);
      }
    );
    const adapter = createQualifiedRunAdapter(context.dependencies);
    const prepared = await adapter.prepare(params);
    await adapter.acquireLease(prepared);

    await expect(adapter.readSource(prepared)).rejects.toThrow(
      /simulated R2 interruption/u
    );
    expect(
      context.artifacts.store.has(prepared.keys.sourceStdoutKey)
    ).toBeFalsy();
    expect(
      context.artifacts.store.has(prepared.keys.sourceStderrKey)
    ).toBeFalsy();
    const artifactValues = context.control.statements
      .filter((statement) =>
        statement.text.includes("INSERT INTO ads_sync.sync_artifacts")
      )
      .flatMap((statement) => statement.values);
    expect(artifactValues).not.toContain("source_stdout");
    expect(artifactValues).not.toContain("source_stderr");
    expect(context.sourceContainer.stop).toHaveBeenCalledOnce();
    expect(
      context.sourceContainer.fetch.mock.calls.some(
        ([request]) => request.method === "DELETE"
      )
    ).toBeTruthy();
  });

  it("redacts secrets in every persisted artifact body", async () => {
    const secretLog = JSON.stringify({
      log: {
        level: "ERROR",
        message: "Config(refresh_token='SOURCE-STDOUT-SECRET') failed",
      },
      type: "LOG",
    });
    const context = harness({
      destinationOutput: {
        stderr:
          "psycopg2 error for postgres://writer:DEST-STDERR-SECRET@db.example.invalid:5432/app",
        stdout: `${SOURCE_STDOUT}\n{"type":"LOG","log":{"message":"password=DEST-STDOUT-SECRET"}}`,
      },
      sourceOutput: {
        stderr:
          "Traceback (most recent call last):\n  File x\nValueError: {'refresh_token': 'SOURCE-STDERR-SECRET'}",
        stdout: `${SOURCE_STDOUT}\n${secretLog}`,
      },
    });
    const adapter = createQualifiedRunAdapter(context.dependencies);
    await adapter.run(params);

    const bodies = [...context.artifacts.store.entries()];
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    for (const [, body] of bodies) {
      expect(body).not.toContain("SOURCE-STDOUT-SECRET");
      expect(body).not.toContain("SOURCE-STDERR-SECRET");
      expect(body).not.toContain("DEST-STDOUT-SECRET");
      expect(body).not.toContain("DEST-STDERR-SECRET");
    }
    const sourceStdout = [...context.artifacts.store.entries()].find(([key]) =>
      key.includes("source")
    );
    // Data lines are byte-identical; only diagnostic lines are redacted.
    expect(sourceStdout?.[1]).toContain(SOURCE_STDOUT);
    const redactedBodies = bodies.filter(([, body]) =>
      body.includes("<redacted>")
    );
    expect(redactedBodies.length).toBeGreaterThanOrEqual(4);
  });

  it("fails with an actionable bound and removes an incomplete stderr artifact", async () => {
    const stderr = `${"e".repeat(500)}\n`.repeat(20);
    const context = harness({
      destinationOutput: { stderr },
      sourceOutput: { stderr },
    });
    context.dependencies.limits = {
      maxDestinationInputBytes: 25 * 1024 * 1024,
      maxLines: 1000,
      maxSourceStdoutBytes: 2048,
    };
    const adapter = createQualifiedRunAdapter(context.dependencies);
    await expect(adapter.run(params)).rejects.toThrow(
      /source_stderr is \d+ bytes, above limit 2048/u
    );
    expect(
      [...context.artifacts.store.keys()].some((key) =>
        key.includes("source-read.stderr")
      )
    ).toBeFalsy();
  });

  it("redacts and bounds the lease release warning", async () => {
    const context = harness();
    const client = context.control.sql();
    const original = client as unknown as (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => Promise<unknown[]>;
    const failing = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) =>
        strings.join("?").includes("DELETE FROM ads_sync.sync_stream_leases")
          ? Promise.reject(
              new Error(
                `connection to postgres://writer:LEASE-SECRET@db.example.invalid/app failed ${"x".repeat(MAX_FAILURE_TEXT_BYTES * 2)}`
              )
            )
          : original(strings, ...values),
      { begin: client.begin, end: client.end, json: client.json }
    );
    context.dependencies.sql = () => failing as unknown as postgres.Sql;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const adapter = createQualifiedRunAdapter(context.dependencies);
      const prepared = await adapter.prepare(params);
      const released = await adapter.releaseLease(prepared);
      expect(released.released).toBeFalsy();
      expect(released.error).not.toContain("LEASE-SECRET");
      expect(released.error).toContain("<redacted>");
      expect(
        new TextEncoder().encode(released.error ?? "").length
      ).toBeLessThanOrEqual(MAX_FAILURE_TEXT_BYTES);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).not.toContain("LEASE-SECRET");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("uses the fixture connection shape the seam loads from the control store", async () => {
    expect(syncConnectionFixture()).toMatchObject({
      connectionId: CONNECTION_ID,
      sourceConfigRef: "GOOGLE_SEARCH_CONSOLE_SOURCE_CONFIG_JSON",
      stateConfigRef: "GOOGLE_SEARCH_CONSOLE_SOURCE_STATE_JSON",
      streamName: STREAM_NAME,
    });
    await expect(
      staticCustodyAdapter({ sourceConfig: { a: 1 } }).sourceConfig(
        syncConnectionFixture()
      )
    ).resolves.toStrictEqual({ a: 1 });
  });
});
