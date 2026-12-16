import { describe, expect, it } from "vitest";

import {
  newestReplayDate,
  parseReferenceDate,
  shiftReplayFixtures,
} from "./date-shift.js";
import type { ReplayFixtureSet } from "./fixtures.js";
import { discoverReplayFixtures, shippedProvidersDirectory } from "./index.js";

const EMITTED_AT = Date.parse("2026-11-08T12:00:00.000Z");

const set = (data: Record<string, unknown>): ReplayFixtureSet => ({
  provider: "meta_ads",
  streams: [{ records: [{ data, emittedAt: EMITTED_AT }], stream: "ads" }],
});

describe(shiftReplayFixtures, () => {
  it("moves every date by whole days, keeping a time and offset after it", () => {
    const input = [
      set({
        created_time: "2026-10-20T09:00:00+0000",
        date_start: "2026-11-07",
        id: "9000000221",
        impressions: "1,025",
        name: "2026-11-07 launch",
        spend: 30.5,
        stat_time_day: "2026-11-06 00:00:00",
      }),
    ];

    const [shifted] = shiftReplayFixtures(input, "2026-12-02");

    expect(shifted?.streams[0]?.records[0]).toStrictEqual({
      data: {
        created_time: "2026-11-14T09:00:00+0000",
        date_start: "2026-12-02",
        id: "9000000221",
        impressions: "1,025",
        // A name that starts with a date and goes on is not a date.
        name: "2026-11-07 launch",
        spend: 30.5,
        // TikTok puts a space, not a `T`, between the date and the time.
        stat_time_day: "2026-12-01 00:00:00",
      },
      emittedAt: Date.parse("2026-12-03T12:00:00.000Z"),
    });
    expect(input[0]?.streams[0]?.records[0]?.data.date_start).toBe(
      "2026-11-07"
    );
  });

  it("puts the newest date in the shipped fixtures on the reference date, earlier or later", () => {
    const shipped = discoverReplayFixtures(shippedProvidersDirectory());

    for (const referenceDate of ["2025-01-03", "2026-11-07", "2027-03-01"]) {
      expect(
        newestReplayDate(shiftReplayFixtures(shipped, referenceDate))
      ).toBe(referenceDate);
    }
  });

  it("refuses sets that carry no date", () => {
    expect(() => shiftReplayFixtures([set({ id: "1" })], "2026-12-01")).toThrow(
      "The replay fixtures carry no date to shift"
    );
  });
});

describe(parseReferenceDate, () => {
  it.each(["2026-02-30", "2026-13-01", "26-11-01", "2026-11-01T00:00:00Z", ""])(
    "refuses %j",
    (value) => {
      expect(() => parseReferenceDate(value)).toThrow(
        "The reference date must be a YYYY-MM-DD day"
      );
    }
  );

  it("takes a real day", () => {
    expect(parseReferenceDate("2028-02-29")).toBe("2028-02-29");
  });
});
