/**
 * The demo database's Docker lifecycle: one Postgres container from a pinned
 * image, with one named volume, published on `127.0.0.1` only.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execDocker = promisify(execFile);

/** Runs `docker` with `args` and returns its stdout. */
export type DockerRunner = (args: readonly string[]) => Promise<string>;

/** Postgres 16, pinned by the digest of its multi-platform index. */
export const DEMO_POSTGRES_IMAGE =
  "postgres:16.16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d";
export const DEMO_CONTAINER = "ads-sync-demo";
export const DEMO_VOLUME = "ads-sync-demo-data";
export const DEMO_DATABASE = "ads_sync_demo";
export const DEMO_USER = "ads_sync_demo";
const POSTGRES_PORT = "5432/tcp";
const LOCAL_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/**
 * The real `docker` CLI, run with `env` (the process environment when
 * omitted), so every call resolves the same daemon. A failure reports
 * Docker's own stderr, never the command line, which carries the database
 * password.
 */
export const dockerCli =
  (env?: Readonly<Record<string, string | undefined>>): DockerRunner =>
  async (args) => {
    let failure: { code?: unknown; stderr?: string };
    try {
      const { stdout } = await execDocker(
        "docker",
        [...args],
        env === undefined ? {} : { env: { ...env } }
      );
      return stdout;
    } catch (error) {
      // The caught error's message and `cmd` carry the command line, password
      // included, so only its exit code and stderr are kept.
      failure = error as { code?: unknown; stderr?: string };
    }
    const { code, stderr } = failure;
    throw new Error(
      code === "ENOENT"
        ? "The demo needs Docker; install it and make sure `docker` is on your PATH"
        : `docker ${args[0] ?? ""} failed: ${stderr?.trim() || `exit code ${String(code)}`}`
    );
  };

/**
 * True when a Docker endpoint is on this machine. An empty endpoint names no
 * daemon, so it is not local.
 */
export function isLocalDockerEndpoint(endpoint: string) {
  if (/^(?:unix|npipe):/u.test(endpoint)) {
    return true;
  }
  if (!URL.canParse(endpoint)) {
    return false;
  }
  return LOCAL_HOSTS.has(new URL(endpoint).hostname);
}

/**
 * Refuses any Docker daemon but a local one, before any command that changes
 * state. The daemon is the one the Docker CLI itself resolves: `docker
 * context inspect` with no name follows the CLI's own precedence of
 * `DOCKER_HOST`, `DOCKER_CONTEXT` and the current context, so an empty
 * `DOCKER_HOST` falls through to the active context, as it does for every
 * other `docker` command. A daemon that cannot be resolved is refused too.
 */
export async function assertLocalDocker(docker: DockerRunner) {
  let answer: string;
  try {
    answer = await docker([
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ]);
  } catch (error) {
    throw new Error(
      `The demo runs only against a local Docker daemon, and could not tell which daemon Docker would use: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  const endpoint = answer.trim();
  if (endpoint === "") {
    throw new Error(
      "The demo runs only against a local Docker daemon, and Docker named no daemon for the active context"
    );
  }
  if (!isLocalDockerEndpoint(endpoint)) {
    throw new Error(
      `The demo runs only against a local Docker daemon; Docker points at ${endpoint}`
    );
  }
}

const listed = (output: string, name: string) =>
  output.split("\n").some((line) => line.trim() === name);

/** True when the demo container exists, running or not. */
const containerExists = async (docker: DockerRunner) =>
  listed(
    await docker(["ps", "--all", "--format", "{{.Names}}"]),
    DEMO_CONTAINER
  );

/** True when the demo volume exists. */
const volumeExists = async (docker: DockerRunner) =>
  listed(await docker(["volume", "ls", "--quiet"]), DEMO_VOLUME);

/**
 * Starts the demo container and returns the local port Postgres is published
 * on. Docker picks the port, so the demo never collides with a Postgres the
 * machine already runs.
 */
export async function startDemoContainer(
  docker: DockerRunner,
  password: string
): Promise<number> {
  if ((await containerExists(docker)) || (await volumeExists(docker))) {
    throw new Error(
      "A demo database already exists. Run `marketing-sync demo down`, then `marketing-sync demo up` again"
    );
  }
  await docker([
    "run",
    "--detach",
    "--name",
    DEMO_CONTAINER,
    "--env",
    `POSTGRES_DB=${DEMO_DATABASE}`,
    "--env",
    `POSTGRES_USER=${DEMO_USER}`,
    "--env",
    `POSTGRES_PASSWORD=${password}`,
    "--publish",
    `127.0.0.1::${POSTGRES_PORT}`,
    "--volume",
    `${DEMO_VOLUME}:/var/lib/postgresql/data`,
    DEMO_POSTGRES_IMAGE,
  ]);
  const answer = await docker(["port", DEMO_CONTAINER, POSTGRES_PORT]);
  const published = answer
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("127.0.0.1:"));
  const port = Number(published?.slice("127.0.0.1:".length));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `Docker did not publish the demo database on 127.0.0.1 (it answered ${published ?? "nothing"})`
    );
  }
  return port;
}

/**
 * Removes the container and its volume, then checks that neither is left.
 * Returns what it removed; removing nothing is not an error.
 */
export async function removeDemoContainer(docker: DockerRunner) {
  const removed: string[] = [];
  if (await containerExists(docker)) {
    await docker(["rm", "--force", "--volumes", DEMO_CONTAINER]);
    removed.push(`container ${DEMO_CONTAINER}`);
  }
  if (await volumeExists(docker)) {
    await docker(["volume", "rm", DEMO_VOLUME]);
    removed.push(`volume ${DEMO_VOLUME}`);
  }
  if ((await containerExists(docker)) || (await volumeExists(docker))) {
    throw new Error(
      `Docker still lists the demo container or volume; remove ${DEMO_CONTAINER} and ${DEMO_VOLUME} by hand`
    );
  }
  return removed;
}
