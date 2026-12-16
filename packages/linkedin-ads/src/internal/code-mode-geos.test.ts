import { describe, expect, it } from "vitest";

import { LINKEDIN_CODE_MODE_GEOS } from "./code-mode-geos.js";
import { DEFAULT_LINKEDIN_MARKETING_API_VERSION } from "./linkedin-ads-client.js";

const PINNED_SOURCE =
  /^https:\/\/learn\.microsoft\.com\/en-us\/linkedin\/marketing\/integrations\/.+\?view=li-lms-2026-08$/u;

describe("LinkedIn Code Mode geo allowlist (#2909)", () => {
  it("cites a page of the pinned API version for every geo", () => {
    expect(DEFAULT_LINKEDIN_MARKETING_API_VERSION).toBe("202608");
    for (const [urn, entry] of Object.entries(LINKEDIN_CODE_MODE_GEOS)) {
      expect(urn).toMatch(/^urn:li:geo:[1-9]\d{0,19}$/u);
      expect(entry.source).toMatch(PINNED_SOURCE);
    }
  });

  it("keeps Canada outside the EU and the Spanish and French geos inside it", () => {
    expect(LINKEDIN_CODE_MODE_GEOS["urn:li:geo:101174742"]?.eu).toBeFalsy();
    const eu = Object.values(LINKEDIN_CODE_MODE_GEOS)
      .filter((entry) => entry.eu)
      .map((entry) => entry.name);
    expect(eu.every((name) => /(?:Spain|France)$/u.test(name))).toBeTruthy();
    expect(eu).toHaveLength(5);
  });
});
