import type { Schedule } from "./types.js";

export interface ResolvedSchedule {
  /** Absent when the platform starts the object when it turns on. */
  readonly end?: string;
  readonly start?: string;
}

const DAY_MS = 86_400_000;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return isoDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS));
}

/**
 * The dates a schedule means at `now`, in UTC. `on_execute` starts today;
 * `on_turn_on` leaves the start to the platform, which starts the object when
 * it turns on. An `afterDays` end counts from the start, or from today.
 * Connectors call this in `execute` and record the result in the receipt,
 * never in the plan.
 */
export function resolveSchedule(
  schedule: Schedule,
  now: Date
): ResolvedSchedule {
  const todayDate = isoDate(now);
  const { start: from } = schedule;
  let start: string | undefined;
  if (from === "on_execute") {
    start = todayDate;
  } else if (from !== "on_turn_on") {
    start = from;
  }
  const { end: written } = schedule;
  let end: string | undefined;
  if (typeof written === "string") {
    end = written;
  } else if (written) {
    end = addDays(start ?? todayDate, written.afterDays);
  }
  return {
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
  };
}
