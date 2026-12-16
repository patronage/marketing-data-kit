import { describe, expect, it } from "vitest";

import {
  analyzeNegativeKeywords,
  negativeKeywordMatchesSearchTerm,
} from "./negative-keywords.js";
import type {
  NegativeKeywordAnalysisInput,
  NegativeKeywordSearchTermObservation,
} from "./negative-keywords.js";

const complete = {
  intent: true,
  metrics: true,
  negativeCoverage: true,
  positiveCoverage: true,
  protectedTerms: true,
} as const;

function observation(
  overrides: Partial<NegativeKeywordSearchTermObservation> = {}
): NegativeKeywordSearchTermObservation {
  return {
    adGroupId: "2001",
    adGroupName: "Synthetic Ad Group",
    campaignId: "1001",
    campaignName: "Synthetic Search Campaign",
    destinationUrls: ["https://example.org/topic"],
    evidenceId: "search-term:1",
    intentSignals: [
      {
        classification: "irrelevant",
        rationale: "The query seeks an unrelated product.",
        source: "synthetic-intent-review",
      },
    ],
    metrics: { clicks: 12, conversions: 0, cost: 30, impressions: 80 },
    term: "free unrelated product",
    ...overrides,
  };
}

function input(
  overrides: Partial<NegativeKeywordAnalysisInput> = {}
): NegativeKeywordAnalysisInput {
  return {
    completeness: complete,
    existingNegatives: [],
    existingPositives: [],
    missionRelevantTerms: [],
    observations: [observation()],
    protectedTerms: [],
    window: { endDate: "2026-08-20", startDate: "2026-07-22" },
    ...overrides,
  };
}

describe("negative keyword matching", () => {
  it("implements exact, phrase, and broad negative matching without close variants", () => {
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "EXACT", text: "running shoes" },
        "running shoes"
      )
    ).toBeTruthy();
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "EXACT", text: "running shoes" },
        "red running shoes"
      )
    ).toBeFalsy();
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "PHRASE", text: "running shoes" },
        "red running shoes sale"
      )
    ).toBeTruthy();
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "PHRASE", text: "running shoes" },
        "shoes for running"
      )
    ).toBeFalsy();
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "BROAD", text: "running shoes" },
        "shoes for trail running"
      )
    ).toBeTruthy();
    expect(
      negativeKeywordMatchesSearchTerm(
        { matchType: "BROAD", text: "running shoes" },
        "runner shoe"
      )
    ).toBeFalsy();
  });
});

describe(analyzeNegativeKeywords, () => {
  it("returns an exact, ad-group-scoped candidate for sufficient irrelevant waste", async () => {
    const result = await analyzeNegativeKeywords(input());

    expect(result.eligible).toHaveLength(1);
    expect(result.eligible[0]).toMatchObject({
      category: "eligible",
      matchType: "EXACT",
      reasonCode: "IRRELEVANT_INTENT_WITH_EXPOSURE",
      target: { adGroupId: "2001", campaignId: "1001", scope: "ad-group" },
    });
  });

  it("protects converted terms even when intent appears irrelevant", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        observations: [
          observation({
            metrics: { clicks: 12, conversions: 1, cost: 30, impressions: 80 },
          }),
        ],
      })
    );

    expect(result.protected[0]?.reasonCode).toBe("HAS_CONVERSIONS");
    expect(result.eligible).toHaveLength(0);
  });

  it("protects configured and mission-relevant language", async () => {
    const result = await analyzeNegativeKeywords(
      input({ missionRelevantTerms: ["unrelated product"] })
    );

    expect(result.protected[0]?.reasonCode).toBe("MISSION_RELEVANT");
  });

  it("protects terms matching configured protected language", async () => {
    const result = await analyzeNegativeKeywords(
      input({ protectedTerms: ["unrelated product"] })
    );

    expect(result.protected[0]?.reasonCode).toBe("PROTECTED_TERM");
    expect(result.eligible).toHaveLength(0);
  });

  it("protects search terms covered by enabled positive keywords", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        existingPositives: [
          {
            adGroupId: "2001",
            campaignId: "1001",
            matchType: "PHRASE",
            text: "unrelated product",
          },
        ],
      })
    );

    expect(result.protected[0]?.reasonCode).toBe("POSITIVE_KEYWORD_COVERAGE");
  });

  it("describes paused positive coverage as non-removed", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        existingPositives: [
          {
            adGroupId: "2001",
            campaignId: "1001",
            matchType: "PHRASE",
            status: "PAUSED",
            text: "unrelated product",
          },
        ],
      })
    );

    expect(result.protected[0]?.rationale).toContain(
      "Non-removed positive keyword coverage"
    );
  });

  it("ignores removed positive keyword coverage", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        existingPositives: [
          {
            adGroupId: "2001",
            campaignId: "1001",
            matchType: "PHRASE",
            status: "REMOVED",
            text: "unrelated product",
          },
        ],
      })
    );

    expect(result.eligible).toHaveLength(1);
    expect(result.protected).toHaveLength(0);
  });

  it("keeps terms already covered by an applicable negative", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        existingNegatives: [
          { matchType: "BROAD", scope: "account", text: "free product" },
        ],
      })
    );

    expect(result.kept[0]?.reasonCode).toBe("ALREADY_EXCLUDED");
  });

  it("ignores removed negative keyword coverage", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        existingNegatives: [
          {
            matchType: "BROAD",
            scope: "account",
            status: "REMOVED",
            text: "free product",
          },
        ],
      })
    );

    expect(result.eligible).toHaveLength(1);
    expect(result.kept).toHaveLength(0);
  });

  it("monitors sparse and contradictory evidence", async () => {
    const sparse = await analyzeNegativeKeywords(
      input({
        observations: [
          observation({
            metrics: { clicks: 1, conversions: 0, cost: 1, impressions: 4 },
          }),
        ],
      })
    );
    const contradictory = await analyzeNegativeKeywords(
      input({
        observations: [
          observation({
            intentSignals: [
              {
                classification: "irrelevant",
                rationale: "Mismatch.",
                source: "one",
              },
              {
                classification: "relevant",
                rationale: "Mission fit.",
                source: "two",
              },
            ],
          }),
        ],
      })
    );

    expect(sparse.monitoring[0]?.reasonCode).toBe("SPARSE_EVIDENCE");
    expect(contradictory.monitoring[0]?.reasonCode).toBe(
      "CONTRADICTORY_INTENT"
    );
  });

  it("abstains when destructive evidence is incomplete", async () => {
    const result = await analyzeNegativeKeywords(
      input({ completeness: { ...complete, negativeCoverage: false } })
    );

    expect(result.abstentions[0]?.reasonCode).toBe("INCOMPLETE_EVIDENCE");
    expect(result.eligible).toHaveLength(0);
  });

  it("deduplicates equivalent observations, preserves evidence, and fingerprints replay stably", async () => {
    const request = input({
      observations: [
        observation(),
        observation({
          evidenceId: "search-term:2",
          metrics: { clicks: 3, conversions: 0, cost: 5, impressions: 10 },
        }),
      ],
    });
    const first = await analyzeNegativeKeywords(request);
    const replay = await analyzeNegativeKeywords(request);

    expect(first.records).toHaveLength(1);
    expect(first.records[0]?.evidenceIds).toStrictEqual([
      "search-term:1",
      "search-term:2",
    ]);
    expect(first.records[0]?.metrics.cost).toBe(35);
    expect(first.records[0]?.fingerprint).toBe(replay.records[0]?.fingerprint);
  });

  it.each([
    [
      "evidence IDs",
      input({
        observations: [observation({ evidenceId: "search-term:changed" })],
      }),
    ],
    [
      "window",
      input({ window: { endDate: "2026-08-21", startDate: "2026-07-22" } }),
    ],
    [
      "metrics",
      input({
        observations: [
          observation({
            metrics: { clicks: 13, conversions: 0, cost: 30, impressions: 80 },
          }),
        ],
      }),
    ],
    ["target", input({ observations: [observation({ adGroupId: "2002" })] })],
    [
      "term",
      input({
        observations: [observation({ term: "another unrelated product" })],
      }),
    ],
    [
      "completeness",
      input({ completeness: { ...complete, negativeCoverage: false } }),
    ],
    [
      "intent classification",
      input({
        observations: [
          observation({
            intentSignals: [
              {
                classification: "relevant",
                rationale: "Mission fit.",
                source: "synthetic-intent-review",
              },
            ],
          }),
        ],
      }),
    ],
    ["thresholds", input({ thresholds: { minClicks: 13 } })],
    ["protected-term match", input({ protectedTerms: ["unrelated product"] })],
    [
      "mission-term match",
      input({ missionRelevantTerms: ["unrelated product"] }),
    ],
    [
      "positive coverage",
      input({
        existingPositives: [
          {
            adGroupId: "2001",
            campaignId: "1001",
            matchType: "PHRASE",
            text: "unrelated product",
          },
        ],
      }),
    ],
    [
      "negative coverage",
      input({
        existingNegatives: [
          { matchType: "BROAD", scope: "account", text: "free product" },
        ],
      }),
    ],
  ] as const)("binds %s into the fingerprint", async (_label, changedInput) => {
    const baseline = await analyzeNegativeKeywords(input());
    const changed = await analyzeNegativeKeywords(changedInput);

    expect(changed.records[0]?.fingerprint).not.toBe(
      baseline.records[0]?.fingerprint
    );
  });

  it("keeps classification-incidental presentation data out of the fingerprint", async () => {
    const baseline = await analyzeNegativeKeywords(input());
    const presentationOnly = await analyzeNegativeKeywords(
      input({
        observations: [
          observation({
            adGroupName: "Renamed Ad Group",
            campaignName: "Renamed Campaign",
            destinationUrls: ["https://example.org/renamed"],
            intentSignals: [
              {
                classification: "irrelevant",
                rationale: "Updated explanation.",
                source: "updated-source-label",
              },
            ],
          }),
        ],
      })
    );

    expect(presentationOnly.records[0]?.fingerprint).toBe(
      baseline.records[0]?.fingerprint
    );
  });

  it("returns a valid exhaustive no-action result", async () => {
    const result = await analyzeNegativeKeywords(
      input({
        observations: [
          observation({
            intentSignals: [
              {
                classification: "relevant",
                rationale: "Mission aligned.",
                source: "policy",
              },
            ],
          }),
        ],
      })
    );

    expect(result.eligible).toHaveLength(0);
    expect(result.records).toHaveLength(1);
    expect(result.kept[0]?.reasonCode).toBe("RELEVANT_INTENT");
  });
});
