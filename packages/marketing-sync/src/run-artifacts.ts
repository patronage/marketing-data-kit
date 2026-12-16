import { createHash } from "node:crypto";

import type { AirbyteMessageSummary, ArtifactManifest } from "./core.js";
import { sanitizeConnectorFailureText } from "./run-containers.js";

export type ArtifactStreamMode =
  | "diagnostic"
  | "destination-input"
  | "messages";

export interface ArtifactStreamResult {
  droppedLines: number;
  inputByteCount: number;
  inputSha256: string;
  manifest: ArtifactManifest;
  states: unknown[];
  summary: AirbyteMessageSummary;
}

export function transformArtifactStream(
  input: ReadableStream<Uint8Array>,
  options: {
    kind: string;
    maxBytes: number;
    maxLineBytes?: number;
    maxLines: number;
    mode: ArtifactStreamMode;
  }
) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const digest = createHash("sha256");
  const inputDigest = createHash("sha256");
  const summary = emptySummary();
  const states = new Map<string, unknown>();
  let buffer = "";
  let byteCount = 0;
  let droppedLines = 0;
  let lineCount = 0;
  let inputByteCount = 0;
  let retainedStateBytes = 0;
  let retainedStreamCount = 0;
  let retainedStreamNameBytes = 0;
  let resolveResult!: (result: ArtifactStreamResult) => void;
  let rejectResult!: (error: unknown) => void;
  // oxlint-disable-next-line promise/avoid-new -- TransformStream has no completion promise to reuse
  const result = new Promise<ArtifactStreamResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const transform = new TransformStream<Uint8Array, Uint8Array>({
    flush(controller) {
      try {
        const tail = decoder.decode();
        buffer += tail;
        if (buffer.length > 0) {
          emitLine(buffer, false, controller);
        }
        resolveResult({
          droppedLines,
          inputByteCount,
          inputSha256: inputDigest.digest("hex"),
          manifest: {
            byteCount,
            firstRecordEmittedAt: summary.firstRecordEmittedAt,
            kind: options.kind,
            lastRecordEmittedAt: summary.lastRecordEmittedAt,
            lineCount,
            logCount: summary.logs,
            recordCount: summary.records,
            sha256: digest.digest("hex"),
            stateCount: summary.states,
            traceCount: summary.traces,
          },
          states: [...states.values()],
          summary,
        });
      } catch (error) {
        rejectResult(error);
        throw error;
      }
    },
    transform(chunk, controller) {
      try {
        inputByteCount += chunk.byteLength;
        inputDigest.update(chunk);
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          emitLine(buffer.slice(0, newline), true, controller);
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
        }
        enforceLineBound(buffer);
      } catch (error) {
        rejectResult(error);
        throw error;
      }
    },
  });

  function emitLine(
    rawLine: string,
    hadNewline: boolean,
    controller: TransformStreamDefaultController<Uint8Array>
  ) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0) {
      return;
    }
    enforceLineBound(line);
    const parsed = parseMessage(line);
    const dataEnvelope = parsed && isDataEnvelope(line, parsed);
    let output: string | undefined;
    if (options.mode === "destination-input") {
      if (parsed && isDestinationMessage(line, parsed)) {
        output = line;
      } else {
        droppedLines += 1;
      }
    } else if (options.mode === "diagnostic") {
      output = sanitizeConnectorFailureText(line);
    } else {
      output = dataEnvelope ? line : sanitizeConnectorFailureText(line);
    }
    if (output === undefined) {
      return;
    }
    const bytes = encoder.encode(`${output}${hadNewline ? "\n" : ""}`);
    byteCount += bytes.byteLength;
    lineCount += 1;
    if (byteCount > options.maxBytes) {
      throw new Error(
        `${options.kind} is ${byteCount} bytes, above limit ${options.maxBytes}`
      );
    }
    if (lineCount > options.maxLines) {
      throw new Error(
        `${options.kind} has ${lineCount} lines, above limit ${options.maxLines}`
      );
    }
    digest.update(bytes);
    updateSummary(
      summary,
      summaryMessageFor(parsed, dataEnvelope),
      retainStreamName
    );
    retainState(parsed, dataEnvelope);
    controller.enqueue(bytes);
  }

  function retainState(
    parsed: AirbyteMessage | undefined,
    dataEnvelope: boolean | undefined
  ) {
    if (!dataEnvelope || parsed?.type !== "STATE") {
      return;
    }
    const key = stateDescriptorKey(parsed.state);
    const encodedState = encoder.encode(JSON.stringify(parsed.state));
    const previous = states.get(key);
    const previousBytes = previous
      ? encoder.encode(JSON.stringify(previous)).byteLength
      : 0;
    if (!previous && states.size >= 1000) {
      throw new Error(`${options.kind} has more than 1000 state descriptors`);
    }
    retainedStateBytes += encodedState.byteLength - previousBytes;
    if (retainedStateBytes > 8 * 1024 * 1024) {
      throw new Error(`${options.kind} retains more than 8388608 state bytes`);
    }
    states.set(key, parsed.state);
  }

  function retainStreamName(stream: string) {
    if (Object.hasOwn(summary.recordsByStream, stream)) {
      return;
    }
    if (retainedStreamCount >= 1000) {
      throw new Error(`${options.kind} has more than 1000 record streams`);
    }
    retainedStreamCount += 1;
    retainedStreamNameBytes += encoder.encode(stream).byteLength;
    if (retainedStreamNameBytes > 1024 * 1024) {
      throw new Error(
        `${options.kind} retains more than 1048576 stream-name bytes`
      );
    }
  }

  function enforceLineBound(line: string) {
    const maxLineBytes = options.maxLineBytes ?? 8 * 1024 * 1024;
    const length = encoder.encode(line).byteLength;
    if (length > maxLineBytes) {
      throw new Error(
        `${options.kind} line is ${length} bytes, above limit ${maxLineBytes}`
      );
    }
  }

  return { body: input.pipeThrough(transform), result };
}

interface AirbyteMessage {
  record?: { emitted_at?: unknown; stream?: unknown };
  state?: unknown;
  trace?: { type?: unknown };
  type?: unknown;
}

function parseMessage(line: string): AirbyteMessage | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

function isDataEnvelope(line: string, message: AirbyteMessage) {
  return (
    countTopLevelJsonKeys(line, "type") === 1 &&
    ((message.type === "RECORD" && isJsonObject(message.record)) ||
      (message.type === "STATE" && isJsonObject(message.state)))
  );
}

function isDestinationMessage(line: string, message: AirbyteMessage) {
  return (
    isDataEnvelope(line, message) ||
    (countTopLevelJsonKeys(line, "type") === 1 &&
      message.type === "TRACE" &&
      isJsonObject(message.trace) &&
      message.trace.type === "STREAM_STATUS")
  );
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summaryMessageFor(
  message: AirbyteMessage | undefined,
  dataEnvelope: boolean | undefined
) {
  if (
    message &&
    (message.type === "RECORD" || message.type === "STATE") &&
    !dataEnvelope
  ) {
    return;
  }
  return message;
}

/** Counts decoded outer-object keys without mistaking nested keys for them. */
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

function emptySummary(): AirbyteMessageSummary {
  return {
    firstRecordEmittedAt: null,
    invalid: 0,
    logs: 0,
    lastRecordEmittedAt: null,
    records: 0,
    // Workflow step outputs must use ordinary structured-cloneable objects.
    // Cloudflare rejects null-prototype records when persisting step results.
    recordsByStream: {},
    states: 0,
    traces: 0,
    total: 0,
  };
}

function updateSummary(
  summary: AirbyteMessageSummary,
  message: AirbyteMessage | undefined,
  retainStreamName: (stream: string) => void
) {
  summary.total += 1;
  if (!message) {
    summary.invalid += 1;
    return;
  }
  if (message.type === "RECORD") {
    summary.records += 1;
    const stream =
      typeof message.record?.stream === "string"
        ? message.record.stream
        : "unknown";
    retainStreamName(stream);
    const previous = Object.hasOwn(summary.recordsByStream, stream)
      ? (summary.recordsByStream[stream] ?? 0)
      : 0;
    Object.defineProperty(summary.recordsByStream, stream, {
      configurable: true,
      enumerable: true,
      value: previous + 1,
      writable: true,
    });
    const emittedAt =
      typeof message.record?.emitted_at === "number"
        ? new Date(message.record.emitted_at).toISOString()
        : null;
    summary.firstRecordEmittedAt ??= emittedAt;
    summary.lastRecordEmittedAt = emittedAt ?? summary.lastRecordEmittedAt;
  } else if (message.type === "STATE") {
    summary.states += 1;
  } else if (message.type === "LOG") {
    summary.logs += 1;
  } else if (message.type === "TRACE") {
    summary.traces += 1;
  }
}

function stateDescriptorKey(state: unknown) {
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    return "legacy";
  }
  const record = state as Record<string, unknown>;
  if (record.type === "GLOBAL") {
    return "global";
  }
  if (
    record.type === "STREAM" &&
    typeof record.stream === "object" &&
    record.stream !== null
  ) {
    const stream = record.stream as Record<string, unknown>;
    const descriptor =
      typeof stream.stream_descriptor === "object" &&
      stream.stream_descriptor !== null
        ? (stream.stream_descriptor as Record<string, unknown>)
        : {};
    return `stream:${JSON.stringify({
      name: descriptor.name ?? null,
      namespace: descriptor.namespace ?? null,
    })}`;
  }
  return "legacy";
}
