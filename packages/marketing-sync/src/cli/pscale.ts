/**
 * A short-lived, read-only PlanetScale role for one CLI command.
 *
 * `--pscale <org>/<database>[/<branch>]` makes the CLI run `pscale role
 * create` with a generated name, a TTL and only `pg_read_all_data`, connect
 * with what it returns, and run `pscale role delete` when the command ends.
 *
 * `pscale` runs as a child process from an argument array, never through a
 * shell, with its output captured. Every argument is either a
 * constant, a value the CLI generated, or a segment checked to be a plain
 * name that cannot start with `-`. The password `pscale` returns is never
 * printed and never passed to another process.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";

import { HostedSeedRefusalError, targetFromUrl } from "./demo/hosted.js";
import type { HostedTarget } from "./demo/hosted.js";
import { replaceControlCharacters } from "./terminal-text.js";

export const PSCALE_VARIABLE = "ADS_SYNC_PSCALE";
export const DEFAULT_PSCALE_TTL = "10m";
const DEFAULT_BRANCH = "main";
/** The only privilege the minted role inherits. */
const READ_ROLE = "pg_read_all_data";
const ROLE_NAME_PREFIX = "ads-sync-cli-";
const ROLE_NAME_BYTES = 6;
/** PlanetScale Postgres listens for direct connections here. */
const POSTGRES_PORT = 5432;
const PSCALE_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1_048_576;
const MAX_DETAIL_LENGTH = 200;

/** An organization, database or branch name; it cannot start with `-`. */
const NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
/** A TTL `pscale` accepts: a positive whole number of seconds, minutes or hours. */
const TTL = /^[1-9]\d{0,5}[smh]$/u;
/** A role id as PlanetScale writes one. */
const ROLE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
/** A hostname, with an optional port. */
const ACCESS_HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252})(?::\d{1,5})?$/u;
const NOT_SIGNED_IN = /auth login|not authenticated|unauthori[sz]ed/iu;

const refuse = (message: string) => new HostedSeedRefusalError(message);
const execFileAsync = promisify(execFile);

/** The branch `--pscale` names. */
export interface PscaleBranch {
  readonly branch: string;
  readonly database: string;
  readonly org: string;
}

/** A role `pscale role create` minted, and how to reach the branch with it. */
export interface PscaleRole {
  readonly id: string;
  readonly name: string;
  readonly target: HostedTarget;
}

/** `org/database/branch`, for messages. */
export const describeBranch = ({ branch, database, org }: PscaleBranch) =>
  `${org}/${database}/${branch}`;

/**
 * Parses `<org>/<database>[/<branch>]`. The refusal repeats none of it, in
 * case a connection string was pasted in its place.
 */
export function pscaleBranch(spec: string): PscaleBranch {
  const segments = spec.split("/");
  const [org, database, branch = DEFAULT_BRANCH] = segments;
  if (
    segments.length < 2 ||
    segments.length > 3 ||
    [org, database, branch].some(
      (segment) => segment === undefined || !NAME_SEGMENT.test(segment)
    )
  ) {
    throw refuse(
      `--pscale and ${PSCALE_VARIABLE} take <org>/<database>[/<branch>], each a PlanetScale name`
    );
  }
  return { branch, database: database ?? "", org: org ?? "" };
}

/** The role's lifetime: `--pscale-ttl`, or 10 minutes. */
export function pscaleTtl(ttl: string | undefined): string {
  const value = ttl ?? DEFAULT_PSCALE_TTL;
  if (!TTL.test(value)) {
    throw refuse(
      "--pscale-ttl takes a whole number of seconds, minutes or hours, such as 10m"
    );
  }
  return value;
}

interface PscaleResult {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
}

class PscaleMissingError extends Error {
  constructor() {
    super("pscale is not installed");
    this.name = "PscaleMissingError";
  }
}

/** What `execFile` rejects with: the exit code or a spawn error code, and the output. */
interface ExecFailure {
  readonly code?: number | string;
  readonly stderr?: string;
  readonly stdout?: string;
}

/**
 * Runs `pscale` with `args`: `execFile` takes the argument array and never
 * starts a shell. A non-zero exit is a result, not a throw; only a failure to
 * run it throws.
 */
async function runPscale(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> | undefined
): Promise<PscaleResult> {
  try {
    const { stderr, stdout } = await execFileAsync("pscale", [...args], {
      encoding: "utf-8",
      env,
      maxBuffer: MAX_OUTPUT_BYTES,
      timeout: PSCALE_TIMEOUT_MS,
    });
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failure = error as ExecFailure;
    if (failure.code === "ENOENT") {
      throw new PscaleMissingError();
    }
    if (typeof failure.code !== "number") {
      throw error;
    }
    return {
      code: failure.code,
      stderr: failure.stderr ?? "",
      stdout: failure.stdout ?? "",
    };
  }
}

/** The first line `pscale` wrote to stderr, made printable and short. */
function firstLine(text: string) {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "no message";
  return replaceControlCharacters(line).slice(0, MAX_DETAIL_LENGTH);
}

const NOT_INSTALLED =
  "pscale, the PlanetScale CLI, is not installed or not on PATH; install it and run `pscale auth login`";

/** The one line a failed `pscale role create` becomes. */
function createFailure(result: PscaleResult, branch: PscaleBranch) {
  const output = `${result.stderr}\n${result.stdout}`;
  if (NOT_SIGNED_IN.test(output)) {
    return refuse(
      "pscale is not signed in; run `pscale auth login`, or set a PlanetScale service token, and try again"
    );
  }
  return refuse(
    `pscale could not create a role on ${describeBranch(branch)} (exit ${result.code}): ${firstLine(result.stderr)}`
  );
}

const stringField = (value: Record<string, unknown>, field: string) => {
  const found = value[field];
  return typeof found === "string" && found !== "" ? found : undefined;
};

/**
 * The connection the minted role gives, run through the same checks as a
 * connection string from the environment: one host, and TLS with a verified
 * certificate for any host that is not this machine.
 */
function roleTarget(role: Record<string, unknown>): HostedTarget | undefined {
  const host = stringField(role, "access_host_url");
  const username = stringField(role, "username");
  const password = stringField(role, "password");
  const database = stringField(role, "database_name") ?? "postgres";
  if (
    host === undefined ||
    username === undefined ||
    password === undefined ||
    !ACCESS_HOST.test(host)
  ) {
    return undefined;
  }
  const authority = host.includes(":") ? host : `${host}:${POSTGRES_PORT}`;
  const url = `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${authority}/${encodeURIComponent(database)}?sslmode=verify-full`;
  return targetFromUrl(url, "The connection pscale returned");
}

function parsedRole(stdout: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Deletes a role without a prompt. Resolves false when that failed. */
async function deleteRoleQuietly(
  branch: PscaleBranch,
  id: string,
  env: Readonly<Record<string, string | undefined>> | undefined
) {
  try {
    const result = await runPscale(
      [
        "role",
        "delete",
        branch.database,
        branch.branch,
        id,
        "--org",
        branch.org,
        "--force",
      ],
      env
    );
    return result.code === 0;
  } catch {
    return false;
  }
}

/**
 * Mints a read-only role on `branch` that expires after `ttl`. A role that
 * was created but cannot be used is deleted before the refusal.
 */
export async function createPscaleRole(
  branch: PscaleBranch,
  ttl: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
  warn: (line: string) => void
): Promise<PscaleRole> {
  const name = `${ROLE_NAME_PREFIX}${randomBytes(ROLE_NAME_BYTES).toString("hex")}`;
  let result: PscaleResult;
  try {
    result = await runPscale(
      [
        "role",
        "create",
        branch.database,
        branch.branch,
        name,
        "--org",
        branch.org,
        "--ttl",
        ttl,
        "--inherited-roles",
        READ_ROLE,
        "--format",
        "json",
      ],
      env
    );
  } catch (error) {
    throw error instanceof PscaleMissingError
      ? refuse(NOT_INSTALLED)
      : refuse(`pscale could not be run: ${firstLine(String(error))}`);
  }
  if (result.code !== 0) {
    throw createFailure(result, branch);
  }
  const role = parsedRole(result.stdout);
  const id = role === undefined ? undefined : stringField(role, "id");
  if (role === undefined || id === undefined || !ROLE_ID.test(id)) {
    throw refuse(
      `pscale created role ${name} on ${describeBranch(branch)} but returned no role this CLI can read; it expires on its own after ${ttl}`
    );
  }
  let target: HostedTarget | undefined;
  try {
    target = roleTarget(role);
  } catch (error) {
    await deletePscaleRole(branch, { id, name }, ttl, env, warn);
    throw error;
  }
  if (target === undefined) {
    await deletePscaleRole(branch, { id, name }, ttl, env, warn);
    throw refuse(
      `pscale returned role ${name} without a host, user and password this CLI can use`
    );
  }
  return { id, name, target };
}

/**
 * Deletes the role, best effort. A failure is one line naming the role and
 * when it expires; it does not change the command's exit code.
 */
export async function deletePscaleRole(
  branch: PscaleBranch,
  role: Pick<PscaleRole, "id" | "name">,
  ttl: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
  warn: (line: string) => void
) {
  if (!(await deleteRoleQuietly(branch, role.id, env))) {
    warn(
      `Could not delete PlanetScale role ${role.name} on ${describeBranch(branch)}; it expires on its own ${ttl} after it was created`
    );
  }
}
