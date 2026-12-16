/**
 * The Google Ads custom queries, their catalog, and the report SQL that reads
 * them agree: every field a view reads is a field its query selects.
 */
import { describe, expect, it } from "vitest";

import {
  GOOGLE_ADS_STREAMS,
  googleAdsConfiguredCatalog,
  googleAdsCustomQueries,
  googleAdsCustomQueryGaql,
} from "./catalog.js";
import { googleAdsReportingSql } from "./report-sql.js";

const TARGET = {
  controlSchema: "ads_sync",
  reportingSchema: "ads_sync_reporting",
  schema: "airbyte_google_ads",
} as const;

/** Airbyte Direct Load's column for a GAQL field: dots become underscores. */
const column = (field: string) => field.replaceAll(".", "_");

const SELECTED_FIELDS = /^SELECT\n(?<fields>[\s\S]*?)\nFROM /u;
const READ_COLUMN = /row ->>? '(?<column>[a-z0-9_]+)'/gu;

const selectedFields = (gaql: string) =>
  (SELECTED_FIELDS.exec(gaql)?.groups?.fields ?? "")
    .split(",")
    .map((field) => field.trim());

/** Each report SQL piece, rendered, with the one stream it reads. */
const pieces = [
  ...[
    googleAdsReportingSql.campaignDaily,
    googleAdsReportingSql.adGroupDaily,
    googleAdsReportingSql.adDaily,
    googleAdsReportingSql.adContext,
  ].map((branch) => ({
    sql: branch.renderCtes(TARGET),
    stream: branch.sources.required[0],
  })),
  ...googleAdsReportingSql.views.map((view) => ({
    sql: view.render(TARGET),
    stream: view.sources.required[0],
  })),
];

describe("the Google Ads custom queries", () => {
  it.each(GOOGLE_ADS_STREAMS)(
    "%s selects exactly the fields its catalog stream declares",
    (table) => {
      const stream = googleAdsConfiguredCatalog.streams.find(
        (candidate) => candidate.stream.name === table
      );
      const declared = Object.keys(
        (stream?.stream.json_schema.properties ?? {}) as object
      );

      expect(
        selectedFields(googleAdsCustomQueryGaql(table)).toSorted()
      ).toStrictEqual(declared.toSorted());
    }
  );

  it("windows every dated query and reads every ad's current record undated", () => {
    const windows = GOOGLE_ADS_STREAMS.map((table) => [
      table,
      googleAdsCustomQueryGaql(table).endsWith(
        "\nWHERE segments.date DURING LAST_7_DAYS"
      ),
    ]);
    expect(Object.fromEntries(windows)).toStrictEqual(
      Object.fromEntries(
        GOOGLE_ADS_STREAMS.map((table) => [
          table,
          googleAdsCustomQueries[table].dated,
        ])
      )
    );
    expect(googleAdsCustomQueryGaql("ads")).not.toContain("segments.date");
  });

  it.each(pieces.map((piece) => [piece.stream, piece] as const))(
    "reads only %s columns its query selects",
    (_stream, { sql, stream }) => {
      const selected = new Set(
        selectedFields(
          googleAdsCustomQueryGaql(
            stream as keyof typeof googleAdsCustomQueries
          )
        ).map(column)
      );
      const read = [...sql.matchAll(READ_COLUMN)]
        .map((match) => match.groups?.column ?? "")
        .filter((name) => !name.startsWith("_airbyte"));

      expect(read.length).toBeGreaterThan(0);
      for (const name of read) {
        expect(selected).toContain(name);
      }
    }
  );
});
