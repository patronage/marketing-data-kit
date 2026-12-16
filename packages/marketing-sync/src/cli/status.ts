/**
 * `marketing-sync status`: how fresh each Sync Connection of a deployment is, read
 * from its database's control schema.
 *
 * Freshness is counted in days behind the latest complete UTC day. A
 * connection committed through yesterday is current. The CLI states the lag
 * and sets no threshold of its own.
 */
import { daysBetween, lastCompleteDay, utcDay } from "./calendar.js";
import type { ConnectionStatus } from "./reads.js";
import { EMPTY_CELL, renderTable } from "./table.js";
import type { TableColumn } from "./table.js";
import { printableJson } from "./terminal-text.js";

/** One connection as `marketing-sync status --json` prints it. */
type ConnectionFreshness = ConnectionStatus & {
  /** Days `committedThrough` trails the latest complete day; `null` when nothing is committed. */
  readonly daysBehind: number | null;
};

const TIMESTAMP_MINUTES = 16;

const daysBehind = (
  committedThrough: string | null,
  latest: string
): number | null =>
  committedThrough === null
    ? null
    : Math.max(0, daysBetween(committedThrough, latest));

const freshnessCell = (behind: number | null) => {
  if (behind === null) {
    return "never committed";
  }
  if (behind === 0) {
    return "current";
  }
  return behind === 1 ? "1 day behind" : `${behind} days behind`;
};

const runCell = (timestamp: string | null) =>
  timestamp === null
    ? EMPTY_CELL
    : `${new Date(timestamp).toISOString().slice(0, TIMESTAMP_MINUTES).replace("T", " ")} UTC`;

const withFreshness = (
  connections: readonly ConnectionStatus[],
  now: Date
): ConnectionFreshness[] => {
  const latest = lastCompleteDay(now);
  return connections.map((connection) => ({
    ...connection,
    daysBehind: daysBehind(connection.committedThrough, latest),
  }));
};

/**
 * The `--json` document. Connections are in id order; `asOf` is the UTC day
 * freshness was counted on.
 */
export const statusJson = (
  connections: readonly ConnectionStatus[],
  now: Date
): string =>
  printableJson({
    asOf: utcDay(now),
    connections: withFreshness(connections, now),
  });

const CONNECTION_COLUMNS: readonly TableColumn[] = [
  { header: "SOURCE" },
  { header: "PROVIDER" },
  { header: "CONNECTION" },
  { header: "STATE" },
  { header: "LAST COMMITTED RUN" },
  { header: "COMMITTED THROUGH" },
  { header: "FRESHNESS" },
];

const connectionCells = (connection: ConnectionFreshness) => [
  connection.displayName,
  connection.provider,
  connection.connectionId,
  connection.state,
  runCell(connection.lastCommittedRunAt),
  connection.committedThrough ?? EMPTY_CELL,
  freshnessCell(connection.daysBehind),
];

/** The human table, one line per connection. */
export function statusTable(
  connections: readonly ConnectionStatus[],
  now: Date
): string[] {
  if (connections.length === 0) {
    return ["No sync connections"];
  }
  return renderTable(
    CONNECTION_COLUMNS,
    withFreshness(connections, now).map(connectionCells)
  );
}
