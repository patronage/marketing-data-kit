/**
 * Moves replay fixtures in time, so a demo seeded today shows recent weeks.
 *
 * One rule covers every source: a string field whose value starts with an ISO
 * calendar date (`2026-11-07`, `2026-11-07T09:00:00+0000`,
 * `2026-11-07 00:00:00`) moves by a whole
 * number of days, and so does each record's `emitted_at`. The rule reads
 * values, not catalogs, because a catalog does not always say a field is a
 * date (Microsoft Ads' `TimePeriod`, LinkedIn's `start_date` and Meta's
 * `date_start` are plain strings), and a source added later gets the same
 * treatment with no change here. Only the date part of a string changes; a
 * time and an offset after it stay as they are.
 *
 * Every set moves by the same number of days, so the newest date in any
 * record lands on the reference date, and sources keep their positions
 * against each other.
 */
import type { ReplayFixtureSet } from "./fixtures.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A string that starts with a calendar date, alone or before a time: ISO's
 * `T`, or the space TikTok puts before one (`2026-11-07 00:00:00`).
 */
const LEADING_DATE = /^(?<date>\d{4}-\d{2}-\d{2})(?=$|T| \d{2}:\d{2})/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_DATE_LENGTH = 10;

/** The day of `date` at UTC midnight, in epoch milliseconds, or NaN. */
const dayValue = (date: string) => Date.parse(`${date}T00:00:00.000Z`);

const leadingDate = (value: unknown) =>
  typeof value === "string"
    ? LEADING_DATE.exec(value)?.groups?.date
    : undefined;

/** Refuses anything that is not a real `YYYY-MM-DD` day. */
export function parseReferenceDate(value: string) {
  const day = dayValue(value);
  if (
    !ISO_DATE.test(value) ||
    Number.isNaN(day) ||
    new Date(day).toISOString().slice(0, ISO_DATE_LENGTH) !== value
  ) {
    throw new Error(
      `The reference date must be a YYYY-MM-DD day, not ${value}`
    );
  }
  return value;
}

/** The UTC day `date` falls on, as `YYYY-MM-DD`. */
export const utcDay = (date: Date) =>
  date.toISOString().slice(0, ISO_DATE_LENGTH);

/** The newest date any record's fields carry, or undefined when none does. */
export function newestReplayDate(sets: readonly ReplayFixtureSet[]) {
  let newest: string | undefined;
  for (const { streams } of sets) {
    for (const { records } of streams) {
      for (const { data } of records) {
        for (const value of Object.values(data)) {
          const date = leadingDate(value);
          if (date !== undefined && (newest === undefined || date > newest)) {
            newest = date;
          }
        }
      }
    }
  }
  return newest;
}

const shiftValue = (value: unknown, days: number) => {
  const date = leadingDate(value);
  if (date === undefined) {
    return value;
  }
  const moved = utcDay(new Date(dayValue(date) + days * DAY_MS));
  return `${moved}${(value as string).slice(date.length)}`;
};

/**
 * The sets with every date moved so the newest one is `referenceDate`.
 * The input is not changed. Sets that carry no date are refused, since there
 * would be nothing to line up.
 */
export function shiftReplayFixtures(
  sets: readonly ReplayFixtureSet[],
  referenceDate: string
): readonly ReplayFixtureSet[] {
  const newest = newestReplayDate(sets);
  if (newest === undefined) {
    throw new Error("The replay fixtures carry no date to shift");
  }
  const days = Math.round(
    (dayValue(parseReferenceDate(referenceDate)) - dayValue(newest)) / DAY_MS
  );
  return sets.map(({ provider, streams }) => ({
    provider,
    streams: streams.map(({ records, stream }) => ({
      records: records.map(({ data, emittedAt }) => ({
        data: Object.fromEntries(
          Object.entries(data).map(([field, value]) => [
            field,
            shiftValue(value, days),
          ])
        ),
        emittedAt: emittedAt + days * DAY_MS,
      })),
      stream,
    })),
  }));
}
