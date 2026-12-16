/**
 * The replay fixture reader.
 *
 * A replay fixture is the capture kit's format (#2503): under a provider's
 * `fixtures.replay` directory, one `<provider-id>/` folder holds a
 * `manifest.json` and one Airbyte `RECORD` JSONL file per stream. The kit
 * writes the format and validates records against the stream's JSON Schema;
 * this reader does not own it and runs no JSON Schema library. It checks only
 * what loading needs: the manifest's shape and its counts, that every line is
 * a `RECORD` of its stream with an object for data, and that every field a
 * record carries is a column of the configured stream.
 *
 * Discovery walks the registry's manifests and reads each one's
 * `fixtures.replay` folder, so it holds no provider list. A provider with no
 * folder has no fixtures yet and is skipped.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  AdsSyncProvider,
  ConfiguredCatalog,
} from "../provider-contract.js";
import { providerManifests } from "../providers.js";

/** One stream's records, in file order. */
interface ReplayStream {
  readonly records: readonly ReplayRecord[];
  readonly stream: string;
}

interface ReplayRecord {
  readonly data: Readonly<Record<string, unknown>>;
  /** Airbyte's `emitted_at`, in epoch milliseconds. */
  readonly emittedAt: number;
}

/** One provider's replay fixtures, read and checked. */
export interface ReplayFixtureSet {
  readonly provider: AdsSyncProvider;
  readonly streams: readonly ReplayStream[];
}

interface ReplayFixtureIssue {
  /** 1-based line in the stream's JSONL file. */
  readonly line?: number;
  readonly message: string;
  readonly stream?: string;
}

const MANIFEST_FILE = "manifest.json";
const STREAM_EXTENSION = ".jsonl";
const FIXTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The folder a provider's fixtures sit in: `<directory>/<provider>/`. */
const providerFolder = (directory: string, provider: string) =>
  path.join(directory, provider);

function readManifest(
  folder: string
):
  | { readonly manifest: Readonly<Record<string, unknown>> }
  | { readonly problem: string } {
  const file = path.join(folder, MANIFEST_FILE);
  if (!existsSync(file)) {
    return { problem: `No ${MANIFEST_FILE} in ${folder}.` };
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return { problem: `${MANIFEST_FILE} is not JSON.` };
  }
  return isObject(manifest)
    ? { manifest }
    : { problem: `${MANIFEST_FILE} must be a JSON object.` };
}

function manifestIssues(
  manifest: Readonly<Record<string, unknown>>,
  provider: string
): ReplayFixtureIssue[] {
  const issues: ReplayFixtureIssue[] = [];
  if (manifest.synthetic !== true) {
    issues.push({ message: "Manifest must declare synthetic: true." });
  }
  if (manifest.provider !== provider) {
    issues.push({
      message: `Manifest provider is ${String(manifest.provider)}, expected ${provider}.`,
    });
  }
  if (
    typeof manifest.capturedAt !== "string" ||
    !ISO_DATE.test(manifest.capturedAt)
  ) {
    issues.push({ message: "Manifest capturedAt must be a YYYY-MM-DD date." });
  }
  return issues;
}

/** Parses one line, or says why it is not a `RECORD` of this stream. */
function parseLine(
  line: string,
  stream: string,
  columns: ReadonlySet<string>
): ReplayRecord | string {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return "The line is not JSON.";
  }
  if (
    !isObject(message) ||
    message.type !== "RECORD" ||
    !isObject(message.record) ||
    message.record.stream !== stream
  ) {
    return `Expected a RECORD message for stream ${stream}.`;
  }
  const { data, emitted_at: emittedAt } = message.record;
  if (!isObject(data)) {
    return "The record's data must be a JSON object.";
  }
  if (typeof emittedAt !== "number" || !Number.isInteger(emittedAt)) {
    return "The record's emitted_at must be an integer.";
  }
  const unknown = Object.keys(data).filter((field) => !columns.has(field));
  if (unknown.length > 0) {
    return `The catalog stream has no field ${unknown.join(", ")}.`;
  }
  return { data, emittedAt };
}

function readStream(
  folder: string,
  entry: { readonly records: number; readonly stream: string },
  catalog: ConfiguredCatalog
): { issues: ReplayFixtureIssue[]; stream?: ReplayStream } {
  const { stream } = entry;
  const configured = catalog.streams.find(
    (candidate) => candidate.stream.name === stream
  );
  if (configured === undefined) {
    return {
      issues: [{ message: "The catalog has no such stream.", stream }],
    };
  }
  const file = path.join(folder, `${stream}${STREAM_EXTENSION}`);
  if (!existsSync(file)) {
    return { issues: [{ message: "The stream file is missing.", stream }] };
  }
  const columns = new Set(
    Object.keys(configured.stream.json_schema.properties ?? {})
  );
  const lines = readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const issues: ReplayFixtureIssue[] = [];
  if (lines.length !== entry.records) {
    issues.push({
      message: `Manifest counts ${entry.records} records; the file has ${lines.length}.`,
      stream,
    });
  }
  const records: ReplayRecord[] = [];
  for (const [offset, line] of lines.entries()) {
    const parsed = parseLine(line, stream, columns);
    if (typeof parsed === "string") {
      issues.push({ line: offset + 1, message: parsed, stream });
    } else {
      records.push(parsed);
    }
  }
  return { issues, stream: { records, stream } };
}

/**
 * Reads one provider's fixtures from `<directory>/<provider>/` and returns
 * them with every problem found. The set is usable only when `issues` is
 * empty.
 */
export function inspectReplayFixtures(options: {
  readonly catalog: ConfiguredCatalog;
  readonly directory: string;
  readonly provider: AdsSyncProvider;
}): { issues: readonly ReplayFixtureIssue[]; set: ReplayFixtureSet } {
  const { catalog, directory, provider } = options;
  const folder = providerFolder(directory, provider);
  const empty = { provider, streams: [] };
  const read = readManifest(folder);
  if ("problem" in read) {
    return { issues: [{ message: read.problem }], set: empty };
  }
  const { manifest } = read;
  const issues = manifestIssues(manifest, provider);
  const { streams: entries } = manifest;
  if (!Array.isArray(entries)) {
    issues.push({ message: "Manifest streams must be a list." });
    return { issues, set: empty };
  }
  if (entries.length === 0) {
    issues.push({ message: "Manifest lists no streams." });
  }
  const listed = new Set<string>();
  const streams: ReplayStream[] = [];
  for (const entry of entries as unknown[]) {
    if (!isObject(entry) || typeof entry.stream !== "string") {
      issues.push({
        message: "Manifest has a stream entry without a stream name.",
      });
      continue;
    }
    if (!Number.isInteger(entry.records)) {
      issues.push({
        message: "Manifest has a stream entry without a record count.",
        stream: entry.stream,
      });
      continue;
    }
    if (!FIXTURE_NAME.test(entry.stream)) {
      issues.push({
        message: `Manifest names an invalid stream ${entry.stream}.`,
      });
      continue;
    }
    listed.add(entry.stream);
    const result = readStream(
      folder,
      { records: entry.records as number, stream: entry.stream },
      catalog
    );
    issues.push(...result.issues);
    if (result.stream !== undefined) {
      streams.push(result.stream);
    }
  }
  for (const file of readdirSync(folder).toSorted()) {
    if (!file.endsWith(STREAM_EXTENSION)) {
      continue;
    }
    const stream = file.slice(0, -STREAM_EXTENSION.length);
    if (!listed.has(stream)) {
      issues.push({
        message: "The manifest does not list this stream file.",
        stream,
      });
    }
  }
  return { issues, set: { provider, streams } };
}

const describeIssue = ({ line, message, stream }: ReplayFixtureIssue) =>
  [stream, line === undefined ? undefined : `line ${line}`, message]
    .filter((part) => part !== undefined)
    .join(": ");

/**
 * Every provider's shipped replay fixtures under `providersDirectory`, in
 * registry order. Throws, naming each problem, when any fixture is unusable.
 */
export function discoverReplayFixtures(
  providersDirectory: string
): readonly ReplayFixtureSet[] {
  const sets: ReplayFixtureSet[] = [];
  for (const manifest of providerManifests) {
    const directory = path.join(
      providersDirectory,
      manifest.id,
      manifest.fixtures.replay
    );
    if (!existsSync(providerFolder(directory, manifest.id))) {
      continue;
    }
    const { issues, set } = inspectReplayFixtures({
      catalog: manifest.streams.configuredCatalog,
      directory,
      provider: manifest.id,
    });
    if (issues.length > 0) {
      throw new Error(
        `The ${manifest.id} replay fixtures are not usable:\n${issues.map(describeIssue).join("\n")}`
      );
    }
    sets.push(set);
  }
  return sets;
}

const PACKAGE_NAME = "@patronage/marketing-sync";

/**
 * The package's provider folders, found from this module's own location. The
 * walk goes up to the package root, so it holds in source and when the CLI
 * is bundled into `dist/`, whatever chunk this module lands in.
 */
export function shippedProvidersDirectory(from: string = import.meta.url) {
  let directory = path.dirname(fileURLToPath(from));
  for (;;) {
    const manifest = path.join(directory, "package.json");
    if (
      existsSync(manifest) &&
      (JSON.parse(readFileSync(manifest, "utf-8")) as { name?: string })
        .name === PACKAGE_NAME
    ) {
      return path.join(directory, "src", "providers");
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error(`No ${PACKAGE_NAME} package root above ${from}`);
    }
    directory = parent;
  }
}
