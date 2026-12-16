import { describe, expect, it } from "vitest";

import type {
  ConfiguredCatalogStream,
  ProviderManifest,
  ReportContribution,
} from "../provider-contract.js";
import { providerManifests, supportedProviders } from "../providers.js";
import { run } from "./cli.js";
import { shortImage } from "./sources.js";

// Synthetic sources keep these snapshots independent of the live registry, so
// a provider port never edits this file. Every printed field is overridden.
const [baseManifest] = providerManifests;
const reportEntries: readonly ReportContribution[] = providerManifests.flatMap(
  (manifest) => [...(manifest.capabilities.reports ?? [])]
);
const campaignDailyEntry = reportEntries.find(
  ({ family }) => family === "campaign_daily"
);
const searchQueryPageEntry = reportEntries.find(
  ({ family }) => family === "search_query_page_daily"
);

const catalogStream = (name: string): ConfiguredCatalogStream => ({
  cursor_field: [],
  destination_sync_mode: "append",
  primary_key: [],
  stream: { json_schema: {}, name, supported_sync_modes: ["full_refresh"] },
  sync_mode: "full_refresh",
});

interface SyntheticSource {
  readonly id: string;
  readonly displayName: string;
  readonly sourceImage: string;
  readonly streams: readonly [string, ...string[]];
  readonly roles: ProviderManifest["credentials"]["roles"];
  readonly reports?: readonly ReportContribution[];
}

const syntheticManifest = (source: SyntheticSource): ProviderManifest => ({
  ...baseManifest,
  capabilities: source.reports ? { reports: source.reports } : {},
  credentials: { roles: source.roles },
  displayName: source.displayName,
  id: source.id,
  runner: {
    dockerfile: `Dockerfile.${source.id}`,
    kind: "airbyte-container",
    sourceImage: source.sourceImage,
  },
  streams: {
    configuredCatalog: { streams: source.streams.map(catalogStream) },
    primaryStream: source.streams[0],
    profiles: [{ name: "default", streams: source.streams }],
  },
});

const DIGEST = `@sha256:${"0".repeat(64)}`;

const syntheticAlpha = syntheticManifest({
  displayName: "Synthetic Alpha",
  id: "synthetic_alpha",
  reports: [campaignDailyEntry, searchQueryPageEntry].filter(
    (entry): entry is ReportContribution => entry !== undefined
  ),
  roles: [
    { placement: ["api_key"], role: "api_key", scope: "global" },
    {
      placement: ["credentials", "refresh_token"],
      role: "refresh_token",
      scope: "client",
    },
  ],
  sourceImage: `example/source-alpha:1.2.3${DIGEST}`,
  streams: ["alpha_daily", "alpha_accounts"],
});

const syntheticBeta = syntheticManifest({
  displayName: "Synthetic Beta",
  id: "synthetic_beta",
  roles: [{ placement: ["token"], role: "access_token", scope: "client" }],
  sourceImage: `example/source-beta:0.1.0${DIGEST}`,
  streams: ["beta_events"],
});

const syntheticManifests = [syntheticAlpha, syntheticBeta];

const exec = async (
  argv: readonly string[],
  manifests?: readonly ProviderManifest[]
) => {
  const lines: string[] = [];
  await run(argv, { log: (line) => lines.push(line), manifests });
  return lines;
};

const jsonIds = (lines: readonly string[]) =>
  (JSON.parse(lines.join("\n")) as { sources: { id: string }[] }).sources.map(
    ({ id }) => id
  );

describe("marketing-sync sources", () => {
  it("prints one table row per manifest", async () => {
    const lines = await exec(["sources"], syntheticManifests);

    expect(lines).toHaveLength(syntheticManifests.length + 1);
    expect(lines.join("\n")).toMatchSnapshot();
  });

  it("prints a stable JSON shape with --json", async () => {
    const lines = await exec(["sources", "--json"], syntheticManifests);

    expect(lines.join("\n")).toMatchSnapshot();
  });

  it("lists a synthetic manifest added to the registry with no CLI change", async () => {
    const manifests = [...providerManifests, syntheticBeta];
    const table = await exec(["sources"], manifests);
    const json = await exec(["sources", "--json"], manifests);

    expect(table.at(-1)).toMatch(
      /^Synthetic Beta\s+synthetic_beta\s+example\/source-beta:0\.1\.0\s+beta_events\s+access_token\s+-$/u
    );
    expect(jsonIds(json)).toStrictEqual([
      ...supportedProviders,
      "synthetic_beta",
    ]);
  });

  it("reads the package registry by default", async () => {
    const lines = await exec(["sources", "--json"]);

    expect(jsonIds(lines)).toStrictEqual(supportedProviders);
  });

  it("prints usage that names the sources command when given no command", async () => {
    const lines = await exec([]);

    expect(lines.join("\n")).toContain("sources <OPTIONS>");
  });

  it("refuses an unknown option", async () => {
    await expect(exec(["sources", "--bogus"])).rejects.toThrow(
      "Unknown option: --bogus"
    );
  });
});

describe(shortImage, () => {
  it("drops the digest and keeps the tag", () => {
    expect(shortImage(`airbyte/source-x:1.2.3${DIGEST}`)).toBe(
      "airbyte/source-x:1.2.3"
    );
    expect(shortImage("airbyte/source-x:1.2.3")).toBe("airbyte/source-x:1.2.3");
  });
});
