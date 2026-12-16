/**
 * A database the CLI reaches by connection string: the one `marketing-sync demo
 * seed` writes, and the one `marketing-sync status` and `marketing-sync report` read.
 * Where it is, how to reach it, and what a failure may say about it.
 *
 * The connection string comes from an environment variable or from `pscale`
 * and is never printed, in output or in an error. A failure names where the
 * string came from and an error code; any part of the connection string is
 * scrubbed from a server message, and no error keeps the original as its
 * `cause`.
 */
import type { DemoSession } from "./demo.js";
import { JSON_TEXT_TYPES } from "./demo.js";

export const DEFAULT_DATABASE_URL_VARIABLE = "ADS_SYNC_DEMO_DATABASE_URL";

/** Upper-case, as environment variables are by convention. */
const ENV_VARIABLE_NAME = /^[A-Z_][A-Z0-9_]*$/u;
const DEFAULT_PORT = 5432;
const MAX_PORT = 65_535;
const CONNECT_TIMEOUT_SECONDS = 10;
const LOCAL_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);
/** `sslmode` values that allow a connection without TLS. */
const PLAINTEXT_SSL_MODES = new Set(["allow", "disable", "prefer"]);
const REDACTED = "[redacted]";

/** Where the CLI connects. Every field is explicit, so no `PG*` default applies. */
export interface HostedTarget {
  readonly database: string;
  readonly host: string;
  readonly password: string;
  readonly port: number;
  /** `false` only for a local host; otherwise TLS with a verified certificate. */
  readonly ssl: false | "verify-full";
  readonly username: string;
}

/** A hosted database the seed writes inside one transaction. */
export interface HostedDatabase {
  close: () => Promise<void>;
  transaction: <T>(run: (session: DemoSession) => Promise<T>) => Promise<T>;
}

/** A refusal the CLI raises itself; its message names no part of the target. */
export class HostedSeedRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostedSeedRefusalError";
  }
}

const refuse = (message: string) => new HostedSeedRefusalError(message);

/** postgres.js would log each server notice; the seed has no use for them. */
const discardNotice = (): undefined => undefined;

/** The variable that holds the connection string, checked to be a name. */
export function databaseUrlVariable(
  databaseUrlEnv: string | undefined,
  defaultVariable = DEFAULT_DATABASE_URL_VARIABLE
) {
  const variable = databaseUrlEnv ?? defaultVariable;
  // A connection string pasted into --database-url-env must not come back
  // in an error message.
  if (!ENV_VARIABLE_NAME.test(variable)) {
    throw refuse(
      "--database-url-env takes the name of an environment variable, not a connection string"
    );
  }
  return variable;
}

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** `value` as a URL, refused unless it names one postgres host. */
function connectionUrl(value: string, where: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url === undefined ||
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
  ) {
    throw refuse(`${where} is not a postgres:// URL`);
  }
  if (
    url.hostname === "" ||
    url.hostname.includes(",") ||
    url.searchParams.has("host") ||
    url.searchParams.has("hostaddr")
  ) {
    throw refuse(`${where} must name exactly one host`);
  }
  return url;
}

/** No TLS only on this machine; anywhere else, TLS with a verified certificate. */
function tlsFor(url: URL, where: string): HostedTarget["ssl"] {
  if (LOCAL_HOSTS.has(url.hostname)) {
    return false;
  }
  const sslMode = url.searchParams.get("sslmode");
  if (sslMode !== null && PLAINTEXT_SSL_MODES.has(sslMode)) {
    throw refuse(
      `${where} allows a connection without TLS (sslmode=${sslMode}); a database that is not on this machine needs TLS`
    );
  }
  return "verify-full";
}

/**
 * Resolves a connection string to explicit connection fields. A host the
 * client would fill in from elsewhere (an empty host, several hosts, a `host`
 * query parameter) is refused, so the host checked for TLS is the host
 * connected to. `where` names the string's source in a refusal, such as
 * "The connection string in ADS_SYNC_DATABASE_URL"; no refusal repeats any
 * part of the string.
 */
export function targetFromUrl(value: string, where: string): HostedTarget {
  const url = connectionUrl(value, where);
  const username = decoded(url.username);
  const database = decoded(url.pathname.slice(1));
  if (username === "" || database === "") {
    throw refuse(`${where} must name a user and a database`);
  }
  const port = url.port === "" ? DEFAULT_PORT : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw refuse(`${where} names a port outside 1 to ${MAX_PORT}`);
  }
  return {
    database,
    // postgres.js takes an IPv6 host without its brackets.
    host: url.hostname.replace(/^\[(?<address>.*)\]$/u, "$<address>"),
    password: decoded(url.password),
    port,
    ssl: tlsFor(url, where),
    username,
  };
}

/** Reads the connection string the seed writes to from `variable`. */
export function hostedTarget(
  variable: string,
  env: Readonly<Record<string, string | undefined>> | undefined
): HostedTarget {
  const value = env?.[variable] ?? "";
  if (value === "") {
    throw refuse(
      `Set ${variable} to the connection string of the database to seed`
    );
  }
  return targetFromUrl(value, `The connection string in ${variable}`);
}

/** The real client, postgres.js, loaded only when the seed runs. */
export async function connectHostedPostgres(
  target: HostedTarget
): Promise<HostedDatabase> {
  const { default: postgres } = await import("postgres");
  const sql = postgres({
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    database: target.database,
    host: target.host,
    max: 1,
    // The control schema's `IF EXISTS` drops raise notices on a fresh
    // database. A startup parameter could silence them, but a pooler may
    // refuse one, so the client drops them instead.
    onnotice: discardNotice,
    pass: target.password,
    port: target.port,
    ssl: target.ssl,
    types: JSON_TEXT_TYPES,
    user: target.username,
  });
  return {
    close: () => sql.end(),
    transaction: async (run) =>
      (await sql.begin((tx) =>
        run({
          exec: async (text) => {
            await tx.unsafe(text);
          },
          query: async (text, parameters = []) => ({
            rows: await tx.unsafe(text, parameters as never[]),
          }),
        })
      )) as Awaited<ReturnType<typeof run>>,
  };
}

/** Every part of the target a message could carry, longest first. */
function secretsOf(target: HostedTarget) {
  return [
    target.host,
    target.username,
    target.password,
    target.database,
    String(target.port),
  ]
    .filter((part) => part !== "")
    .toSorted((left, right) => right.length - left.length);
}

function scrub(message: string, target: HostedTarget) {
  let text = message;
  for (const secret of secretsOf(target)) {
    text = text.replaceAll(secret, REDACTED);
  }
  return text;
}

const errorField = (error: unknown, field: string) => {
  if (typeof error !== "object" || error === null || !(field in error)) {
    return;
  }
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * One error for a failed `action` ("seed" or "read") on the database `where`
 * names, such as "the database in ADS_SYNC_DEMO_DATABASE_URL", with an error
 * code and never the connection string. A server error keeps its message,
 * scrubbed of every part of the target; a network error, whose message names
 * the address, keeps only its code. Nothing is kept as `cause`.
 */
export function describeHostedFailure(
  error: unknown,
  target: HostedTarget,
  where: string,
  action = "seed"
): Error {
  if (error instanceof HostedSeedRefusalError) {
    return error;
  }
  const code = errorField(error, "code");
  if (errorField(error, "severity") !== undefined) {
    const detail = scrub(error instanceof Error ? error.message : "", target);
    return new Error(
      `${where.charAt(0).toUpperCase()}${where.slice(1)} refused the ${action} (SQLSTATE ${code ?? "unknown"}): ${detail}`
    );
  }
  if (code !== undefined) {
    return new Error(`Could not reach ${where} (${code})`);
  }
  const detail = scrub(
    error instanceof Error ? error.message : String(error),
    target
  );
  return new Error(`The ${action} of ${where} failed: ${detail}`);
}
