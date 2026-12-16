/**
 * UTC calendar days (`YYYY-MM-DD`), the unit the CLI reads and prints. A day
 * is complete once its UTC midnight has passed, so the latest day a
 * deployment can have committed is yesterday.
 */
const DAY_MS = 86_400_000;
const ISO_DAY_LENGTH = 10;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** Whether `value` is a real calendar day written as `YYYY-MM-DD`. */
export const isUtcDay = (value: string): boolean =>
  ISO_DAY.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  utcDay(new Date(`${value}T00:00:00Z`)) === value;

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

export const utcDay = (instant: Date): string =>
  instant.toISOString().slice(0, ISO_DAY_LENGTH);

export const addDays = (day: string, days: number): string =>
  utcDay(new Date((dayNumber(day) + days) * DAY_MS));

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  dayNumber(to) - dayNumber(from);

/** The latest complete UTC day at `now`. */
export const lastCompleteDay = (now: Date): string => addDays(utcDay(now), -1);
