import { describe, expect, it } from "vitest";

import {
  appendQueryString,
  parseLinkTracking,
  resolveUtmParameters,
  tagDestinationUrl,
  utmQueryString,
} from "./index.js";

describe(resolveUtmParameters, () => {
  it("tags with the platform defaults when the campaign says nothing", () => {
    expect(
      resolveUtmParameters({
        campaign: "Move off WordPress",
        content: "emdash",
        platform: "linkedin",
      })
    ).toStrictEqual({
      utm_campaign: "Move off WordPress",
      utm_content: "emdash",
      utm_medium: "paid_social",
      utm_source: "linkedin",
    });
    expect(
      resolveUtmParameters({ campaign: "Search", platform: "google" })
    ).toStrictEqual({
      utm_campaign: "Search",
      utm_medium: "cpc",
      utm_source: "google",
    });
    expect(
      resolveUtmParameters({ campaign: "Spring", platform: "meta" })
    ).toMatchObject({ utm_medium: "paid_social", utm_source: "facebook" });
  });

  it("lets a campaign override beat the Project default, which beats the platform", () => {
    expect(
      resolveUtmParameters({
        campaign: "Spring",
        content: "ad-1",
        defaults: { medium: "paidsocial", source: "fb" },
        platform: "meta",
        tracking: { campaign: "spring-2027", source: "meta" },
      })
    ).toStrictEqual({
      utm_campaign: "spring-2027",
      utm_content: "ad-1",
      utm_medium: "paidsocial",
      utm_source: "meta",
    });
  });

  it("returns null when the campaign opts out", () => {
    expect(
      resolveUtmParameters({
        campaign: "Spring",
        defaults: { source: "fb" },
        platform: "meta",
        tracking: false,
      })
    ).toBeNull();
  });

  it("refuses an empty campaign name", () => {
    expect(() =>
      resolveUtmParameters({ campaign: " ", platform: "google" })
    ).toThrow("Tracking campaign must be 1 to 255 characters.");
  });
});

describe(utmQueryString, () => {
  const parameters = {
    utm_campaign: "Move off WordPress",
    utm_content: "a&b",
    utm_medium: "cpc",
    utm_source: "google",
  };

  it("encodes values in source, medium, campaign, content order", () => {
    expect(utmQueryString(parameters)).toBe(
      "utm_source=google&utm_medium=cpc&utm_campaign=Move%20off%20WordPress&utm_content=a%26b"
    );
  });

  it("leaves out a key any destination link already carries", () => {
    expect(
      utmQueryString(parameters, [
        "https://example.com/a?v=emdash",
        "https://example.com/b?UTM_Source=newsletter#top",
      ])
    ).toBe(
      "utm_medium=cpc&utm_campaign=Move%20off%20WordPress&utm_content=a%26b"
    );
  });

  it("is empty when tracking is off", () => {
    expect(utmQueryString(null, ["https://example.com/"])).toBe("");
  });
});

describe(tagDestinationUrl, () => {
  const parameters = {
    utm_campaign: "Spring",
    utm_medium: "paid_social",
    utm_source: "linkedin",
  };

  it("keeps the link's own query and fragment untouched", () => {
    expect(
      tagDestinationUrl(
        "https://example.com/move-off-wordpress?v=emdash&x=a+b#form",
        parameters
      )
    ).toBe(
      "https://example.com/move-off-wordpress?v=emdash&x=a+b&utm_source=linkedin&utm_medium=paid_social&utm_campaign=Spring#form"
    );
  });

  it("never duplicates a parameter the link already sets", () => {
    expect(
      tagDestinationUrl(
        "https://example.com/?utm_source=partner&utm_campaign=x",
        parameters
      )
    ).toBe(
      "https://example.com/?utm_source=partner&utm_campaign=x&utm_medium=paid_social"
    );
  });

  it("returns a fully tagged link unchanged, so tagging twice is safe", () => {
    const once = tagDestinationUrl("https://example.com/", parameters);
    expect(tagDestinationUrl(once, parameters)).toBe(once);
  });

  it("returns the link unchanged when tracking is off", () => {
    expect(tagDestinationUrl("https://example.com/?v=1", null)).toBe(
      "https://example.com/?v=1"
    );
  });
});

describe(appendQueryString, () => {
  it("joins with ? or & and adds nothing for an empty query", () => {
    expect(appendQueryString("https://example.com/", "a=1")).toBe(
      "https://example.com/?a=1"
    );
    expect(appendQueryString("https://example.com/?", "a=1")).toBe(
      "https://example.com/?a=1"
    );
    expect(appendQueryString("https://example.com/?b=2", "a=1")).toBe(
      "https://example.com/?b=2&a=1"
    );
    expect(appendQueryString("https://example.com/", "")).toBe(
      "https://example.com/"
    );
  });
});

describe(parseLinkTracking, () => {
  it("reads absent, opt-out and override instructions", () => {
    expect(parseLinkTracking(undefined, "tracking")).toBeUndefined();
    expect(parseLinkTracking(false, "tracking")).toBeFalsy();
    expect(
      parseLinkTracking({ campaign: " spring ", medium: "email" }, "tracking")
    ).toStrictEqual({ campaign: "spring", medium: "email" });
  });

  it("refuses unknown keys, non-strings and true", () => {
    expect(() => parseLinkTracking({ term: "x" }, "tracking")).toThrow(
      "tracking.term is not a tracking value"
    );
    expect(() => parseLinkTracking({ source: 1 }, "tracking")).toThrow(
      "tracking.source must be a string."
    );
    expect(() => parseLinkTracking(true, "tracking")).toThrow(
      "tracking must be false (no tracking) or an object"
    );
  });
});
