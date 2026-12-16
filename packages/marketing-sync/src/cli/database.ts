/**
 * How `marketing-sync status` and `marketing-sync report campaigns` reach a deployment's
 * database: the shared options, where the connection comes from, and the one
 * read-only transaction each command runs in.
 *
 * The connection comes from one place: a connection string in
 * `ADS_SYNC_DATABASE_URL` (or the variable `--database-url-env` names), or a
 * short-lived PlanetScale role minted for `--pscale` (or `ADS_SYNC_PSCALE`).
 * Naming both is refused. The connection string and the minted password are
 * never printed and never passed to another process, and every error is
 * scrubbed of them.
 *
 * Every read runs in a `READ ONLY` transaction opened before its first query,
 * so even an administrator's connection string cannot write.
 */
import {
  databaseUrlVariable,
  describeHostedFailure,
  HostedSeedRefusalError,
  targetFromUrl,
} from "./demo/hosted.js";
import type { HostedTarget } from "./demo/hosted.js";
import {
  createPscaleRole,
  DEFAULT_PSCALE_TTL,
  deletePscaleRole,
  describeBranch,
  PSCALE_VARIABLE,
  pscaleBranch,
  pscaleTtl,
} from "./pscale.js";
import type { PscaleBranch, PscaleRole } from "./pscale.js";
import { assertSingleDeployment } from "./reads.js";
import type { ReadQuery } from "./reads.js";
import { replaceControlCharacters } from "./terminal-text.js";

const DEFAULT_DATABASE_URL_VARIABLE = "ADS_SYNC_DATABASE_URL";
const CONNECT_TIMEOUT_SECONDS = 10;
/**
 * One snapshot for the whole command, so a report's rows and its
 * committed-through days describe the same moment, and no write.
 */
const READ_TRANSACTION = "isolation level repeatable read read only";

/** The options every database command takes. Commands set `toKebab`. */
export const databaseArgs = {
  databaseUrlEnv: {
    description: `The environment variable that holds the database's connection string (default ${DEFAULT_DATABASE_URL_VARIABLE})`,
    type: "string",
  },
  json: {
    description: "Print JSON instead of a table",
    type: "boolean",
  },
  pscale: {
    description: `Read a PlanetScale branch, <org>/<database>[/<branch>] (default branch main), through a read-only role minted for this command (default: the ${PSCALE_VARIABLE} environment variable)`,
    type: "string",
  },
  pscaleTtl: {
    description: `How long the minted role lives, such as 10m or 1h (default ${DEFAULT_PSCALE_TTL})`,
    type: "string",
  },
} as const;

interface DatabaseValues {
  readonly databaseUrlEnv?: string;
  readonly json?: boolean;
  readonly pscale?: string;
  readonly pscaleTtl?: string;
}

export interface DatabaseDeps {
  /** Where the connection string or the PlanetScale branch is read, and the environment `pscale` runs with. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  /** Where a line that is not the command's output goes, such as a failed role delete. */
  readonly warn?: (line: string) => void;
}

/** Where the connection comes from, decided before anything is run. */
type Source =
  | { readonly kind: "url"; readonly variable: string }
  | {
      readonly branch: PscaleBranch;
      readonly kind: "pscale";
      readonly ttl: string;
    };

const present = (value: string | undefined) =>
  value !== undefined && value !== "";

/** postgres.js would log each server notice; the CLI has no use for them. */
const discardNotice = (): undefined => undefined;

function sourceOf(values: DatabaseValues, deps: DatabaseDeps): Source {
  const variable = databaseUrlVariable(
    values.databaseUrlEnv,
    DEFAULT_DATABASE_URL_VARIABLE
  );
  const pscale = values.pscale ?? deps.env?.[PSCALE_VARIABLE];
  const namesUrl =
    values.databaseUrlEnv !== undefined || present(deps.env?.[variable]);
  const namesPscale = values.pscaleTtl !== undefined || present(pscale);
  if (namesUrl && namesPscale) {
    throw new HostedSeedRefusalError(
      `Name the database one way: a connection string in ${variable}, or a PlanetScale branch with --pscale or ${PSCALE_VARIABLE}, not both`
    );
  }
  if (namesPscale) {
    if (!present(pscale)) {
      throw new HostedSeedRefusalError(
        `--pscale-ttl needs a PlanetScale branch from --pscale or ${PSCALE_VARIABLE}`
      );
    }
    return {
      branch: pscaleBranch(pscale ?? ""),
      kind: "pscale",
      ttl: pscaleTtl(values.pscaleTtl),
    };
  }
  if (!present(deps.env?.[variable])) {
    throw new HostedSeedRefusalError(
      `Set ${variable} to the database's connection string, or name a PlanetScale branch with --pscale <org>/<database>[/<branch>]`
    );
  }
  return { kind: "url", variable };
}

/**
 * Runs `read` on `target` in one read-only transaction, after checking it is
 * a single-deployment Ads Sync database, with every failure one scrubbed
 * line. The client is postgres.js, loaded only when a command reads.
 */
async function readTarget<T>(
  target: HostedTarget,
  where: string,
  read: (query: ReadQuery) => Promise<T>
): Promise<T> {
  const { default: postgres } = await import("postgres");
  const sql = postgres({
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    database: target.database,
    host: target.host,
    max: 1,
    onnotice: discardNotice,
    pass: target.password,
    port: target.port,
    // An unnamed statement works through a transaction-mode pooler too.
    prepare: false,
    ssl: target.ssl,
    user: target.username,
  });
  try {
    return (await sql.begin(READ_TRANSACTION, async (tx) => {
      const query: ReadQuery = async (text, parameters = []) => [
        ...(await tx.unsafe(text, parameters as never[])),
      ];
      await assertSingleDeployment(query);
      return read(query);
    })) as T;
  } catch (error) {
    throw describeHostedFailure(error, target, where, "read");
  } finally {
    try {
      await sql.end();
    } catch {
      // A failure to close says nothing about the read, and its message
      // would name the host, so it is dropped.
    }
  }
}

async function readWithPscale<T>(
  source: Extract<Source, { kind: "pscale" }>,
  deps: DatabaseDeps,
  read: (query: ReadQuery) => Promise<T>
): Promise<T> {
  const warn = deps.warn ?? deps.log;
  const role: PscaleRole = await createPscaleRole(
    source.branch,
    source.ttl,
    deps.env,
    warn
  );
  try {
    return await readTarget(
      role.target,
      `the PlanetScale branch ${describeBranch(source.branch)}`,
      read
    );
  } finally {
    await deletePscaleRole(source.branch, role, source.ttl, deps.env, warn);
  }
}

/**
 * Runs `read` on the database the options name, in one read-only
 * transaction, after checking it is a single-deployment Ads Sync database.
 * Callers check their own options before calling, so a bad option is refused
 * before anything connects or any role is minted.
 */
export async function withDatabase<T>(
  values: DatabaseValues,
  deps: DatabaseDeps,
  read: (query: ReadQuery) => Promise<T>
): Promise<T> {
  try {
    const source = sourceOf(values, deps);
    if (source.kind === "pscale") {
      return await readWithPscale(source, deps, read);
    }
    const target = targetFromUrl(
      deps.env?.[source.variable] ?? "",
      `The connection string in ${source.variable}`
    );
    return await readTarget(target, `the database in ${source.variable}`, read);
  } catch (error) {
    // A refusal can quote database text, so it is made printable like a
    // table cell.
    throw new Error(
      replaceControlCharacters(
        error instanceof Error ? error.message : String(error)
      ),
      { cause: error }
    );
  }
}
