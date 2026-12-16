import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { transformArtifactStream } from "./run-artifacts.js";

const streamChunks = (...chunks: string[]) => {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
};

describe(transformArtifactStream, () => {
  it("preserves data lines across arbitrary chunk boundaries and sanitizes diagnostics", async () => {
    const transformed = transformArtifactStream(
      streamChunks(
        '{"type":"RE',
        'CORD","record":{"stream":"rows","data":{"token":"kept"}}}\n',
        'refresh_token=secret\n{"type":"STATE","state":{"cursor":2}}\n'
      ),
      {
        kind: "source_stdout",
        maxBytes: 10_000,
        maxLines: 10,
        mode: "messages",
      }
    );

    const text = await new Response(transformed.body).text();
    const result = await transformed.result;

    expect(text).toContain('"token":"kept"');
    expect(text).toContain("refresh_token=<redacted>");
    expect(text).not.toContain("refresh_token=secret");
    expect(result.summary).toMatchObject({ invalid: 1, records: 1, states: 1 });
    expect(Object.getPrototypeOf(result.summary.recordsByStream)).toBe(
      Object.prototype
    );
    expect(result.summary.recordsByStream).toStrictEqual({ rows: 1 });
    expect(result.states).toStrictEqual([{ cursor: 2 }]);
    expect(result.manifest.byteCount).toBe(
      new TextEncoder().encode(text).length
    );
    expect(result.manifest.sha256).toBe(
      createHash("sha256").update(text).digest("hex")
    );
    expect(result.manifest.lineCount).toBe(3);
    const input =
      '{"type":"RECORD","record":{"stream":"rows","data":{"token":"kept"}}}\n' +
      'refresh_token=secret\n{"type":"STATE","state":{"cursor":2}}\n';
    expect(result.inputByteCount).toBe(new TextEncoder().encode(input).length);
    expect(result.inputSha256).toBe(
      createHash("sha256").update(input).digest("hex")
    );
  });

  it("redacts malformed and duplicate-type data envelopes", async () => {
    const transformed = transformArtifactStream(
      streamChunks(
        '{"type":"RECORD","password":"secret"}\n' +
          '{"type":"RECORD","record":{"data":{}},"type":"LOG","password":"secret"}\n' +
          '{"type":"STATE","state":null,"password":"secret"}\n'
      ),
      {
        kind: "source_stdout",
        maxBytes: 10_000,
        maxLines: 10,
        mode: "messages",
      }
    );

    const text = await new Response(transformed.body).text();
    await transformed.result;

    expect(text).not.toContain("secret");
    expect(text.match(/<redacted>/gu)).toHaveLength(3);
  });

  it("counts object-prototype stream names in a serializable record", async () => {
    const transformed = transformArtifactStream(
      streamChunks(
        ["__proto__", "constructor", "toString", "__proto__"]
          .map((stream) =>
            JSON.stringify({ record: { data: {}, stream }, type: "RECORD" })
          )
          .join("\n")
      ),
      {
        kind: "source_stdout",
        maxBytes: 10_000,
        maxLines: 10,
        mode: "messages",
      }
    );

    await new Response(transformed.body).text();
    const result = await transformed.result;

    expect(Object.getPrototypeOf(result.summary.recordsByStream)).toBe(
      Object.prototype
    );
    expect(result.summary.recordsByStream).toStrictEqual(
      Object.fromEntries([
        ["__proto__", 2],
        ["constructor", 1],
        ["toString", 1],
      ])
    );
  });

  it("fails before retaining unbounded stream metadata", async () => {
    const input = Array.from({ length: 1001 }, (_, index) =>
      JSON.stringify({
        record: { data: {}, stream: `stream-${index}` },
        type: "RECORD",
      })
    ).join("\n");
    const transformed = transformArtifactStream(streamChunks(input), {
      kind: "source_stdout",
      maxBytes: 1_000_000,
      maxLines: 2000,
      mode: "messages",
    });

    await expect(new Response(transformed.body).text()).rejects.toThrow(
      /more than 1000 record streams/u
    );
    await expect(transformed.result).rejects.toThrow(
      /more than 1000 record streams/u
    );
  });

  it("filters destination input without accumulating all records", async () => {
    const lines = Array.from({ length: 20_000 }, (_, id) =>
      JSON.stringify({
        record: { data: { id }, stream: "rows" },
        type: "RECORD",
      })
    );
    const transformed = transformArtifactStream(
      streamChunks(`${lines.join("\n")}\nconnector log\n`),
      {
        kind: "destination_input",
        maxBytes: 4 * 1024 * 1024,
        maxLines: 25_000,
        mode: "destination-input",
      }
    );

    const body = await new Response(transformed.body).text();
    const result = await transformed.result;

    expect(result.summary.records).toBe(20_000);
    expect(result.droppedLines).toBe(1);
    expect(body).not.toContain("connector log");
  });

  it("fails on an individual line above the configured bound", async () => {
    const transformed = transformArtifactStream(streamChunks("x".repeat(101)), {
      kind: "source_stdout",
      maxBytes: 1000,
      maxLineBytes: 100,
      maxLines: 10,
      mode: "messages",
    });

    await expect(new Response(transformed.body).text()).rejects.toThrow(
      /line is 101 bytes/u
    );
    await expect(transformed.result).rejects.toThrow(/line is 101 bytes/u);
  });
});
