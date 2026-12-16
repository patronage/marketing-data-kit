import { describe, expect, it } from "vitest";

import { showsField, showsTargeting } from "./code-mode-readback.js";

/** The lenient comparison every field outside targeting gets. */
const shows = (actual: unknown, sent: unknown) =>
  showsField("locale", actual, sent);

const california = "urn:li:geo:102095887";
const unitedStates = "urn:li:geo:103644278";

describe("readback comparison", () => {
  it.each([
    ["reordered", [california, unitedStates], [unitedStates, california], true],
    ["substituted", [california], [unitedStates], false],
    [
      "one value read for two (review r6: duplicate)",
      [california, california],
      [unitedStates, california],
      false,
    ],
    [
      "duplicates read as sent",
      [california, california],
      [california, california],
      true,
    ],
    ["shorter", [california, unitedStates], [california], false],
  ] as const)(
    "matches lists one to one: %s",
    (_label, sent, actual, matches) => {
      expect(shows([...actual], [...sent])).toBe(matches);
    }
  );

  it("consumes a matched object once", () => {
    const clause = { or: { facet: [california] } };
    expect(
      shows([clause, { or: { facet: [unitedStates] } }], [clause, clause])
    ).toBeFalsy();
  });

  it.each([
    ["same amount and currency", { amount: "5.0", currencyCode: "USD" }, true],
    ["another currency", { amount: "5", currencyCode: "EUR" }, false],
    ["no currency", { amount: "5" }, false],
  ] as const)(
    "compares money by amount and currency: %s",
    (_label, actual, matches) => {
      expect(shows(actual, { amount: "5", currencyCode: "USD" })).toBe(matches);
    }
  );

  const locations = "urn:li:adTargetingFacet:locations";
  const skills = "urn:li:adTargetingFacet:skills";
  const seniorities = "urn:li:adTargetingFacet:seniorities";
  interface Targeting {
    exclude?: { or: Record<string, string[]> };
    include: { and: { or: Record<string, string[]> }[] };
  }
  const sentTargeting: Targeting = {
    exclude: { or: { [seniorities]: ["urn:li:seniority:1"] } },
    include: {
      and: [
        { or: { [locations]: [unitedStates] } },
        { or: { [skills]: ["urn:li:skill:17"] } },
      ],
    },
  };
  const readTargeting = (change: (read: Targeting) => void) => {
    const read = structuredClone(sentTargeting);
    change(read);
    return read;
  };

  it.each([
    ["as sent", () => {}, true],
    [
      "clauses reordered (review r7: reorder)",
      (read: Targeting) => {
        read.include.and.reverse();
      },
      true,
    ],
    [
      "an extra OR facet in a clause (review r7: extraOr)",
      (read: Targeting) => {
        const [, second] = read.include.and;
        if (second) {
          second.or[seniorities] = ["urn:li:seniority:1"];
        }
      },
      false,
    ],
    [
      "an extra exclude value (review r7: extraValue)",
      (read: Targeting) => {
        read.exclude?.or[seniorities]?.push("urn:li:seniority:2");
      },
      false,
    ],
    [
      "an extra exclude facet (review r7: extraExclude)",
      (read: Targeting) => {
        if (read.exclude) {
          read.exclude.or[locations] = [california];
        }
      },
      false,
    ],
    [
      "an extra include clause",
      (read: Targeting) => {
        read.include.and.push({ or: { [locations]: [california] } });
      },
      false,
    ],
    [
      "a missing exclude",
      (read: Targeting) => {
        delete read.exclude;
      },
      false,
    ],
  ] as const)("compares targeting exactly: %s", (_label, change, matches) => {
    expect(
      showsField("targetingCriteria", readTargeting(change), sentTargeting)
    ).toBe(matches);
  });

  it("adds an exclusion the request never had (review r7: extraRule)", () => {
    const { include } = sentTargeting;
    expect(
      showsField(
        "targetingCriteria",
        { exclude: { or: { [locations]: [california] } }, include },
        { include }
      )
    ).toBeFalsy();
  });

  it("keeps extra provider keys outside targeting lenient", () => {
    expect(
      shows(
        { country: "US", language: "en", variant: "x" },
        {
          country: "US",
          language: "en",
        }
      )
    ).toBeTruthy();
  });

  const interfaceLocales = "urn:li:adTargetingFacet:interfaceLocales";
  const enUS = { country: "US", language: "en" };
  const californiaOnly = {
    include: { and: [{ or: { [locations]: [california] } }] },
  };
  const withClause = (clause: Record<string, string[]>) => ({
    include: { and: [...californiaOnly.include.and, { or: clause }] },
  });

  it.each([
    [
      "LinkedIn's interface-locale clause for the campaign locale (#3149)",
      withClause({ [interfaceLocales]: ["urn:li:locale:en_US"] }),
      true,
    ],
    [
      "an interface-locale clause for another locale",
      withClause({ [interfaceLocales]: ["urn:li:locale:es_US"] }),
      false,
    ],
    [
      "an interface-locale clause with a second locale",
      withClause({
        [interfaceLocales]: ["urn:li:locale:en_US", "urn:li:locale:es_US"],
      }),
      false,
    ],
    [
      "a percent-encoded URN",
      {
        include: {
          and: [{ or: { [locations]: ["urn%3Ali%3Ageo%3A102095887"] } }],
        },
      },
      true,
    ],
    [
      "an unknown facet with no values beside the location (#2909 r1)",
      {
        include: {
          and: [
            {
              or: {
                [locations]: [california],
                "urn:li:adTargetingFacet:futureGeo": [],
              },
            },
          ],
        },
      },
      false,
    ],
    [
      "an unknown facet named without its URN prefix",
      {
        include: {
          and: [{ or: { [locations]: [california], futureGeo: [] } }],
        },
      },
      false,
    ],
    [
      "a percent-encoded facet key beside the same facet (#2909 r1)",
      {
        include: {
          and: [
            {
              or: {
                [locations]: [california],
                [encodeURIComponent(locations)]: [california],
              },
            },
          ],
        },
      },
      false,
    ],
    [
      "the same facet split across its key and encoded alias",
      {
        include: {
          and: [
            {
              or: {
                [locations]: [],
                [encodeURIComponent(locations)]: [california],
              },
            },
          ],
        },
      },
      false,
    ],
    [
      "a single percent-encoded facet key",
      {
        include: {
          and: [{ or: { [encodeURIComponent(locations)]: [california] } }],
        },
      },
      true,
    ],
    [
      "a facet named without its URN prefix",
      { include: { and: [{ or: { locations: [california] } }] } },
      true,
    ],
    [
      "an empty exclusion",
      { exclude: { or: {} }, include: californiaOnly.include },
      true,
    ],
    [
      "the same clause twice",
      {
        include: {
          and: [...californiaOnly.include.and, ...californiaOnly.include.and],
        },
      },
      true,
    ],
    [
      "a widened location (another value in the clause)",
      {
        include: {
          and: [{ or: { [locations]: [california, unitedStates] } }],
        },
      },
      false,
    ],
    ["every clause dropped (widest audience)", { include: { and: [] } }, false],
    [
      "an added clause that is not the locale",
      withClause({ [skills]: ["urn:li:skill:17"] }),
      false,
    ],
    [
      "an added exclusion",
      {
        exclude: { or: { [skills]: ["urn:li:skill:17"] } },
        include: californiaOnly.include,
      },
      false,
    ],
    [
      "a key outside LinkedIn's shape",
      { ...californiaOnly, targetingVersion: 2 },
      false,
    ],
    ["no targeting at all", undefined, false],
  ] as const)(
    "compares targeting as an audience: %s",
    (_label, actual, matches) => {
      expect(showsTargeting(actual, californiaOnly, enUS)).toBe(matches);
    }
  );

  it("allows no locale clause when the request named its own interface locale", () => {
    const sent = withClause({ [interfaceLocales]: ["urn:li:locale:es_US"] });
    expect(
      showsTargeting(
        {
          include: {
            and: [
              ...sent.include.and,
              { or: { [interfaceLocales]: ["urn:li:locale:en_US"] } },
            ],
          },
        },
        sent,
        enUS
      )
    ).toBeFalsy();
  });

  it("allows no locale clause without a sent locale", () => {
    expect(
      showsTargeting(
        withClause({ [interfaceLocales]: ["urn:li:locale:en_US"] }),
        californiaOnly
      )
    ).toBeFalsy();
  });

  it("reads the locale from the body Loop sent", () => {
    const read = withClause({ [interfaceLocales]: ["urn:li:locale:en_US"] });
    expect(
      showsField("targetingCriteria", read, californiaOnly, { locale: enUS })
    ).toBeTruthy();
    expect(showsField("targetingCriteria", read, californiaOnly)).toBeFalsy();
  });
});
