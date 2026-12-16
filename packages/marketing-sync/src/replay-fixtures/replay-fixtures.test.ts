import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Ajv } from "ajv";
import { describe, expect, it, onTestFinished } from "vitest";

import type { ConfiguredCatalog } from "../provider-contract.js";
import { providerManifests } from "../providers.js";
import { startReportingDatabase } from "../test-support/reporting-database.js";
import {
  discoverReplayFixtures,
  inspectReplayFixtures,
  loadReplayFixtures,
  shippedProvidersDirectory,
} from "./index.js";

const providersDirectory = shippedProvidersDirectory();

/** Every provider folder that ships replay fixtures, found on disk. */
const shippedFolders = providerManifests.flatMap((manifest) => {
  const directory = path.join(
    providersDirectory,
    manifest.id,
    manifest.fixtures.replay
  );
  try {
    return readdirSync(directory).includes(manifest.id)
      ? [{ directory, manifest }]
      : [];
  } catch {
    return [];
  }
});

const streamSchemas = (catalog: ConfiguredCatalog) =>
  Object.fromEntries(
    catalog.streams.map(({ stream }) => [stream.name, stream.json_schema])
  );

const readJsonLines = (file: string) =>
  readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { record: { data: unknown } });

describe("shipped replay fixtures", () => {
  // Without this, an empty scan would pass every check below.
  it("are found for at least the three live sources", () => {
    expect(shippedFolders.map(({ manifest }) => manifest.id)).toStrictEqual(
      expect.arrayContaining([
        "google_ads",
        "google_search_console",
        "meta_ads",
      ])
    );
  });

  it.each(
    shippedFolders.map(
      ({ directory, manifest }) => [manifest.id, directory, manifest] as const
    )
  )(
    "%s validates against its catalog and says synthetic: true",
    (provider, directory, manifest) => {
      const folder = path.join(directory, provider);
      const replay = JSON.parse(
        readFileSync(path.join(folder, "manifest.json"), "utf-8")
      ) as { streams: { stream: string }[]; synthetic: unknown };

      expect(replay.synthetic).toBeTruthy();
      const ajv = new Ajv({
        allErrors: true,
        formats: { date: /^\d{4}-\d{2}-\d{2}$/u },
        strict: false,
      });
      for (const { stream } of replay.streams) {
        const configured = manifest.streams.configuredCatalog.streams.find(
          (candidate) => candidate.stream.name === stream
        );
        const validate = ajv.compile(configured?.stream.json_schema ?? false);
        for (const { record } of readJsonLines(
          path.join(folder, `${stream}.jsonl`)
        )) {
          validate(record.data);
          expect(validate.errors ?? []).toStrictEqual([]);
        }
      }
      expect(
        inspectReplayFixtures({
          catalog: manifest.streams.configuredCatalog,
          directory,
          provider,
        }).issues
      ).toStrictEqual([]);
    }
  );

  // The capture kit's contract test validates this corpus against the
  // admission catalog file beside it, so that file must carry the same
  // stream schemas as the manifest's configured catalog.
  it.each(
    shippedFolders.map(({ manifest }) => [manifest.id, manifest] as const)
  )(
    "%s's admission catalog file carries the manifest's stream schemas",
    (provider, manifest) => {
      const file = JSON.parse(
        readFileSync(
          path.join(
            providersDirectory,
            provider,
            manifest.fixtures.admission,
            "catalog.json"
          ),
          "utf-8"
        )
      ) as ConfiguredCatalog;
      expect(streamSchemas(file)).toStrictEqual(
        structuredClone(streamSchemas(manifest.streams.configuredCatalog))
      );
    }
  );

  it("are each discovered once, in registry order", () => {
    expect(
      discoverReplayFixtures(providersDirectory).map(({ provider }) => provider)
    ).toStrictEqual(shippedFolders.map(({ manifest }) => manifest.id));
  });
});

const PROVIDER = "google_search_console";
const STREAM = "search_analytics_query_page";
const CATALOG: ConfiguredCatalog = {
  streams: [
    {
      cursor_field: [],
      destination_sync_mode: "append",
      primary_key: [],
      stream: {
        json_schema: {
          properties: { date: { type: "string" }, query: { type: "string" } },
          type: "object",
        },
        name: STREAM,
        supported_sync_modes: ["full_refresh"],
      },
      sync_mode: "full_refresh",
    },
  ],
};
const VALID_MANIFEST = {
  capturedAt: "2026-11-08",
  provider: PROVIDER,
  streams: [{ records: 1, stream: STREAM }],
  synthetic: true,
};
const recordLine = (data: unknown, stream = STREAM, emittedAt: unknown = 1) =>
  JSON.stringify({
    record: { data, emitted_at: emittedAt, stream },
    type: "RECORD",
  });
const VALID_LINE = recordLine({ date: "2026-11-01", query: "demo" });

function fixture(options: {
  readonly files?: Readonly<Record<string, string>>;
  /** The stream file's lines; `null` leaves the file out. */
  readonly lines?: readonly string[] | null;
  readonly manifest?: unknown;
}) {
  const directory = mkdtempSync(path.join(tmpdir(), "replay-reader-"));
  onTestFinished(() => rmSync(directory, { force: true, recursive: true }));
  const folder = path.join(directory, PROVIDER);
  mkdirSync(folder);
  const manifest = options.manifest ?? VALID_MANIFEST;
  writeFileSync(
    path.join(folder, "manifest.json"),
    typeof manifest === "string" ? manifest : JSON.stringify(manifest)
  );
  if (options.lines !== null) {
    writeFileSync(
      path.join(folder, `${STREAM}.jsonl`),
      `${(options.lines ?? [VALID_LINE]).join("\n")}\n`
    );
  }
  for (const [name, content] of Object.entries(options.files ?? {})) {
    writeFileSync(path.join(folder, name), content);
  }
  return inspectReplayFixtures({
    catalog: CATALOG,
    directory,
    provider: PROVIDER,
  });
}

describe(inspectReplayFixtures, () => {
  it("reads a valid set with no issues", () => {
    expect(fixture({})).toStrictEqual({
      issues: [],
      set: {
        provider: PROVIDER,
        streams: [
          {
            records: [
              { data: { date: "2026-11-01", query: "demo" }, emittedAt: 1 },
            ],
            stream: STREAM,
          },
        ],
      },
    });
  });

  it("reports a missing manifest", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "replay-reader-"));
    onTestFinished(() => rmSync(directory, { force: true, recursive: true }));

    expect(
      inspectReplayFixtures({ catalog: CATALOG, directory, provider: PROVIDER })
        .issues
    ).toStrictEqual([
      { message: `No manifest.json in ${path.join(directory, PROVIDER)}.` },
    ]);
  });

  it.each([
    ["not JSON", "{", "manifest.json is not JSON."],
    ["not an object", "[]", "manifest.json must be a JSON object."],
    [
      "not synthetic",
      { ...VALID_MANIFEST, synthetic: false },
      "Manifest must declare synthetic: true.",
    ],
    [
      "for another provider",
      { ...VALID_MANIFEST, provider: "meta_ads" },
      `Manifest provider is meta_ads, expected ${PROVIDER}.`,
    ],
    [
      "without a capture date",
      { ...VALID_MANIFEST, capturedAt: "yesterday" },
      "Manifest capturedAt must be a YYYY-MM-DD date.",
    ],
    [
      "streams that are not a list",
      { ...VALID_MANIFEST, streams: {} },
      "Manifest streams must be a list.",
    ],
    [
      "an entry with no stream",
      { ...VALID_MANIFEST, streams: [{ records: 1 }] },
      "Manifest has a stream entry without a stream name.",
    ],
    [
      "an invalid stream name",
      { ...VALID_MANIFEST, streams: [{ records: 1, stream: "../escape" }] },
      "Manifest names an invalid stream ../escape.",
    ],
  ] as const)(
    "reports a manifest %s, and only that",
    (_label, manifest, message) => {
      const { issues } = fixture({ manifest });

      expect(issues.filter((issue) => issue.stream !== STREAM)).toStrictEqual([
        { message },
      ]);
    }
  );

  it("reports a manifest that lists no streams", () => {
    expect(
      fixture({ manifest: { ...VALID_MANIFEST, streams: [] } }).issues
    ).toStrictEqual([
      { message: "Manifest lists no streams." },
      {
        message: "The manifest does not list this stream file.",
        stream: STREAM,
      },
    ]);
  });

  it("reports an entry with no record count", () => {
    expect(
      fixture({
        manifest: { ...VALID_MANIFEST, streams: [{ stream: STREAM }] },
      }).issues
    ).toStrictEqual([
      {
        message: "Manifest has a stream entry without a record count.",
        stream: STREAM,
      },
      {
        message: "The manifest does not list this stream file.",
        stream: STREAM,
      },
    ]);
  });

  it("reports a stream the catalog does not configure", () => {
    expect(
      fixture({
        files: { "ads.jsonl": `${recordLine({}, "ads")}\n` },
        manifest: {
          ...VALID_MANIFEST,
          streams: [...VALID_MANIFEST.streams, { records: 1, stream: "ads" }],
        },
      }).issues
    ).toStrictEqual([
      { message: "The catalog has no such stream.", stream: "ads" },
    ]);
  });

  it("reports a missing stream file", () => {
    expect(fixture({ lines: null }).issues).toStrictEqual([
      { message: "The stream file is missing.", stream: STREAM },
    ]);
  });

  it("reports a miscount", () => {
    expect(fixture({ lines: [VALID_LINE, VALID_LINE] }).issues).toStrictEqual([
      { message: "Manifest counts 1 records; the file has 2.", stream: STREAM },
    ]);
  });

  it("reports a stream file the manifest does not list", () => {
    expect(fixture({ files: { "extra.jsonl": "" } }).issues).toStrictEqual([
      {
        message: "The manifest does not list this stream file.",
        stream: "extra",
      },
    ]);
  });

  it.each([
    ["not JSON", "not json", "The line is not JSON."],
    [
      "a valid record in a non-RECORD message",
      JSON.stringify({
        record: { data: { query: "demo" }, emitted_at: 1, stream: STREAM },
        type: "LOG",
      }),
      `Expected a RECORD message for stream ${STREAM}.`,
    ],
    [
      "a RECORD of another stream",
      recordLine({ query: "demo" }, "ads"),
      `Expected a RECORD message for stream ${STREAM}.`,
    ],
    [
      "data that is not an object",
      recordLine(["demo"]),
      "The record's data must be a JSON object.",
    ],
    [
      "no integer emitted_at",
      recordLine({ query: "demo" }, STREAM, "now"),
      "The record's emitted_at must be an integer.",
    ],
    [
      "a field the catalog stream lacks",
      recordLine({ query: "demo", token: "x" }),
      "The catalog stream has no field token.",
    ],
  ])("reports a line that is %s", (_label, line, message) => {
    expect(fixture({ lines: [line] }).issues).toStrictEqual([
      { line: 1, message, stream: STREAM },
    ]);
  });
});

/**
 * The sources whose exact rows these tests pin. Discovery loads every
 * provider that ships fixtures, so a later port adds its own and leaves
 * these counts unchanged.
 */
const PINNED_PROVIDERS = new Set([
  "google_ads",
  "google_search_console",
  "meta_ads",
]);
const pinnedSets = () =>
  discoverReplayFixtures(providersDirectory).filter(({ provider }) =>
    PINNED_PROVIDERS.has(provider)
  );

describe(loadReplayFixtures, () => {
  it("makes every shipped row visible through the committed-generation views", async () => {
    const database = await startReportingDatabase({
      kind: "single-deployment",
    });
    onTestFinished(() => database.close());
    const sets = pinnedSets();

    await loadReplayFixtures(database, sets, {
      now: new Date("2026-11-08T12:00:00.000Z"),
    });

    const campaign = await database.query(
      `SELECT platform, count(*)::int AS rows, min(date_day)::text AS first_day, max(date_day)::text AS last_day
FROM ads_sync_reporting.ads_campaign_daily GROUP BY platform ORDER BY platform`
    );
    expect(campaign.rows).toStrictEqual([
      {
        first_day: "2026-11-01",
        last_day: "2026-11-07",
        platform: "google_ads",
        rows: 14,
      },
      {
        first_day: "2026-11-01",
        last_day: "2026-11-07",
        platform: "meta_ads",
        rows: 14,
      },
    ]);
    const search = await database.query(
      "SELECT count(*)::int AS rows FROM ads_sync_reporting.gsc_query_page_daily"
    );
    expect(search.rows).toStrictEqual([{ rows: 21 }]);
    const creative = await database.query(
      "SELECT count(*)::int AS rows FROM ads_sync_reporting.meta_ad_creative_context"
    );
    expect(creative.rows).toStrictEqual([{ rows: 2 }]);
    const adLevel = await database.query(
      `SELECT 'ads_group_daily' AS view, platform, count(*)::int AS rows FROM ads_sync_reporting.ads_group_daily GROUP BY platform
UNION ALL SELECT 'ads_ad_daily', platform, count(*)::int FROM ads_sync_reporting.ads_ad_daily GROUP BY platform
UNION ALL SELECT 'ads_ad_context', platform, count(*)::int FROM ads_sync_reporting.ads_ad_context GROUP BY platform
ORDER BY 1, 2`
    );
    expect(adLevel.rows).toStrictEqual(
      [
        ["ads_ad_context", 2],
        ["ads_ad_daily", 14],
        ["ads_group_daily", 14],
      ].flatMap(([view, rows]) =>
        ["google_ads", "meta_ads"].map((platform) => ({ platform, rows, view }))
      )
    );

    // Meta reports clicks as text in a string-or-number field, which Direct
    // Load keeps as a JSON string in a jsonb column.
    const stored = await database.query(
      `SELECT DISTINCT jsonb_typeof(clicks) AS clicks, jsonb_typeof(actions) AS actions
FROM airbyte_meta_ads.customcampaign_daily_performance`
    );
    expect(stored.rows).toStrictEqual([{ actions: "array", clicks: "string" }]);

    const progress = await database.query(
      `SELECT id, ads_sync.committed_through(id) AS committed_through, ads_sync.covered_from(id) AS covered_from
FROM ads_sync.sync_connections ORDER BY id`
    );
    const through = new Date("2026-11-08T00:00:00.000Z");
    const from = new Date("2026-11-01T00:00:00.000Z");
    expect(progress.rows).toStrictEqual(
      [
        "google_ads_default",
        "google_search_console_default",
        "meta_ads_metadata",
        "meta_ads_performance",
      ].map((id) => ({ committed_through: through, covered_from: from, id }))
    );
  });

  it("shows no row without its committed-run evidence", async () => {
    const database = await startReportingDatabase({
      kind: "single-deployment",
    });
    onTestFinished(() => database.close());
    const sets = pinnedSets();
    await loadReplayFixtures(database, sets, {
      now: new Date("2026-11-08T12:00:00.000Z"),
    });

    await database.query("UPDATE ads_sync.sync_runs SET status = 'failed'");

    const { rows } = await database.query(
      "SELECT count(*)::int AS rows FROM ads_sync_reporting.ads_campaign_daily"
    );
    expect(rows).toStrictEqual([{ rows: 0 }]);
  });
});
