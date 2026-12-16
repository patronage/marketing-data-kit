import { spawnSync } from "node:child_process";

import { transformArtifactStream } from "../src/run-artifacts.js";

const DAYS = 30;
const ROWS_PER_DAY = Number(
  process.env.ADS_SYNC_BENCHMARK_ROWS_PER_DAY ?? 10_000
);
const RECORDS = DAYS * ROWS_PER_DAY;

type Mode = "legacy" | "streaming";

const record = (index: number) => {
  const day = String(Math.floor(index / ROWS_PER_DAY) + 1).padStart(2, "0");
  return JSON.stringify({
    record: {
      data: {
        clicks: index % 37,
        date: `2026-08-${day}`,
        impressions: 100 + (index % 997),
        page: `https://example.invalid/pages/${index % 5000}`,
        position: (index % 100) / 10,
        query: `deterministic search query ${index}`,
        site_url: "sc-domain:example.invalid",
      },
      emitted_at: 1_775_000_000_000 + index,
      stream: "search_analytics_query_page",
    },
    type: "RECORD",
  });
};

const sourceStream = () => {
  let index = 0;
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= RECORDS) {
        controller.close();
        return;
      }
      const lines: string[] = [];
      const end = Math.min(RECORDS, index + 64);
      for (; index < end; index += 1) {
        lines.push(record(index));
      }
      controller.enqueue(encoder.encode(`${lines.join("\n")}\n`));
    },
  });
};

const measure = async (mode: Mode) => {
  global.gc?.();
  const baseline = process.memoryUsage().heapUsed;
  let peak = baseline;
  const sample = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }, 1);
  const started = performance.now();
  let bytes = 0;
  if (mode === "legacy") {
    const lines = Array.from({ length: RECORDS }, (_, index) => record(index));
    const source = `${lines.join("\n")}\n`;
    const destination = `${source
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.stringify(JSON.parse(line)))
      .join("\n")}\n`;
    bytes = Buffer.byteLength(destination);
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  } else {
    const transformed = transformArtifactStream(sourceStream(), {
      kind: "destination_input",
      maxBytes: 2 * 1024 * 1024 * 1024,
      maxLines: 10_000_000,
      mode: "destination-input",
    });
    await transformed.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          bytes += chunk.byteLength;
        },
      })
    );
    await transformed.result;
  }
  clearInterval(sample);
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  return {
    artifactBytes: bytes,
    elapsedMs: Math.round(performance.now() - started),
    mode,
    peakHeapDeltaBytes: Math.max(0, peak - baseline),
    records: RECORDS,
  };
};

const selected = process.argv.find((argument) =>
  argument.startsWith("--mode=")
);
if (selected) {
  const mode = selected.slice("--mode=".length) as Mode;
  process.stdout.write(`${JSON.stringify(await measure(mode))}\n`);
} else {
  const results = (["legacy", "streaming"] as const).map((mode) => {
    const child = spawnSync(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        "tsx",
        import.meta.filename,
        `--mode=${mode}`,
      ],
      { encoding: "utf-8", env: process.env }
    );
    if (child.status !== 0) {
      throw new Error(
        child.stderr || `${mode} benchmark exited ${String(child.status)}`
      );
    }
    return JSON.parse(child.stdout) as Awaited<ReturnType<typeof measure>>;
  });
  process.stdout.write(`${JSON.stringify({ days: DAYS, results }, null, 2)}\n`);
  const streaming = results.find(({ mode }) => mode === "streaming");
  if (!streaming || streaming.peakHeapDeltaBytes > 64 * 1024 * 1024) {
    throw new Error(
      "Streaming artifact benchmark exceeded the 64 MiB Worker heap budget"
    );
  }
}
