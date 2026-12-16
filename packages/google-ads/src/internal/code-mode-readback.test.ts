import { describe, expect, it } from "vitest";

import {
  firstUnverifiedField,
  googleMoney,
  readbackShows,
  reportedField,
} from "./code-mode-readback.js";

describe("Google Ads Code Mode readback", () => {
  it.each([
    ["the same amount and currency", googleMoney(2_500_000, "USD"), true],
    [
      "the same amount as a number string",
      { amountMicros: "02500000", currencyCode: "USD" },
      true,
    ],
    ["another currency", googleMoney(2_500_000, "CAD"), false],
    ["another amount", googleMoney(2_510_000, "USD"), false],
    ["no currency", { amountMicros: "2500000" }, false],
    ["no amount", { currencyCode: "USD" }, false],
    ["a malformed amount", { amountMicros: "2.5", currencyCode: "USD" }, false],
  ])("compares money with %s", (_label, actual, shown) => {
    expect(readbackShows(actual, googleMoney(2_500_000, "USD"))).toBe(shown);
  });

  it.each([
    ["any order", ["b", "a"], true],
    ["a repeated element answering two sent ones", ["a", "a"], false],
    ["an added element", ["a", "b", "c"], false],
    ["a missing element", ["a"], false],
  ])("compares lists one to one, in %s", (_label, actual, shown) => {
    expect(readbackShows(actual, ["a", "b"])).toBe(shown);
  });

  it("lets one returned element answer only one sent element", () => {
    expect(readbackShows(["a", "b"], ["a", "a"])).toBeFalsy();
    expect(readbackShows(["a", "a"], ["a", "a"])).toBeTruthy();
  });

  it("compares objects exactly, refusing a key the readback adds", () => {
    const sent = { matchType: "EXACT", text: "jobs" };
    expect(readbackShows({ ...sent }, sent)).toBeTruthy();
    expect(readbackShows({ ...sent, negative: true }, sent)).toBeFalsy();
    expect(readbackShows({ matchType: "EXACT" }, sent)).toBeFalsy();
    expect(readbackShows({ ...sent, extra: undefined }, sent)).toBeTruthy();
  });

  it("names the first unverified field, ignoring top-level extras", () => {
    expect(
      firstUnverifiedField(
        { name: "A", status: "PAUSED" },
        { name: "A", status: "ENABLED", unrelated: 1 }
      )
    ).toBe("status");
    expect(
      firstUnverifiedField({ name: "A" }, { name: "A", unrelated: 1 })
    ).toBeUndefined();
  });

  it("reports only field names the activity ledger accepts", () => {
    expect(reportedField("finalUrlSuffix")).toBe("finalUrlSuffix");
    expect(reportedField("final_url_suffix")).toBe("object");
    expect(reportedField("Name")).toBe("object");
  });
});
