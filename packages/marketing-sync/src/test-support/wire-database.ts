/**
 * An in-process PGlite served over the Postgres wire on `127.0.0.1`, so the
 * CLI connects to it exactly as it connects to a deployment's database:
 * postgres.js from a connection string, with no TLS for a local host.
 *
 * The socket server runs every connection on the one PGlite session, so a
 * role set before it starts is the role each client reads as.
 *
 * Test support only. It is not a package entry point, and the folder's
 * `.npmignore` keeps it out of the published tarball.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import type { DemoSession } from "../cli/demo/demo.js";
import { seedDemoDatabase } from "../cli/demo/demo.js";
import {
  discoverReplayFixtures,
  shippedProvidersDirectory,
} from "../replay-fixtures/fixtures.js";

/** PGlite accepts any password; the URL carries one so redaction has a value to find. */
export const WIRE_PASSWORD = "synthetic-wire-pass-5d1c";
const WIRE_USER = "postgres";
const WIRE_DATABASE = "postgres";
/** A role that holds `pg_read_all_data` and nothing else. */
export const READ_ALL_ROLE = "synthetic_read_all";

export interface WireDatabase {
  close: () => Promise<void>;
  /** The in-process database, for setup and for checking what a read left behind. */
  readonly db: PGlite;
  readonly host: string;
  readonly port: number;
  /** A connection string that reaches it. */
  readonly url: string;
}

/** A session on `db` in the shape the demo's seed writes through. */
const sessionOn = (db: PGlite): DemoSession => ({
  exec: async (text) => {
    await db.exec(text);
  },
  query: async (text, parameters = []) => {
    const { rows } = await db.query<Record<string, unknown>>(text, [
      ...parameters,
    ]);
    return { rows };
  },
});

/** Starts PGlite, lets `prepare` fill it, then serves it on `127.0.0.1`. */
export async function startWireDatabase(
  prepare?: (db: PGlite) => Promise<void>
): Promise<WireDatabase> {
  const db = await PGlite.create();
  await prepare?.(db);
  const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
  await server.start();
  const [host = "", port = ""] = server.getServerConn().split(":");
  return {
    close: async () => {
      await server.stop();
      await db.close();
    },
    db,
    host,
    port: Number(port),
    url: `postgres://${WIRE_USER}:${WIRE_PASSWORD}@${host}:${port}/${WIRE_DATABASE}`,
  };
}

/**
 * Replays every shipped fixture set, or the providers `only` names, as
 * `marketing-sync demo up` and `marketing-sync demo seed` do.
 */
export async function seedFixtures(
  db: PGlite,
  now: Date,
  only?: ReadonlySet<string>
) {
  const sets = discoverReplayFixtures(shippedProvidersDirectory());
  await seedDemoDatabase(
    sessionOn(db),
    only === undefined
      ? sets
      : sets.filter(({ provider }) => only.has(provider)),
    now
  );
}

/** Every later read on `db` runs as a role that holds only `pg_read_all_data`. */
export async function readAsReadAllRole(db: PGlite) {
  await db.exec(
    `CREATE ROLE ${READ_ALL_ROLE} LOGIN IN ROLE pg_read_all_data; SET ROLE ${READ_ALL_ROLE};`
  );
}
