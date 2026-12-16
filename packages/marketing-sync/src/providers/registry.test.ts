/**
 * The generated Provider Manifest registry (ADR 0070 decision 6, amended).
 *
 * `registry.generated.ts` is rendered from the provider folders. This test is
 * its generator and its drift check: it renders the file from the folder set
 * and holds the committed file to it. After adding or removing a provider
 * folder, regenerate with `pnpm vitest run src/providers/registry.test.ts -u`.
 * The run that regenerates it fails once, because the registry it loaded is
 * the previous one; the next run passes.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  REPORT_FAMILY_BRANCHES,
  REPORT_FAMILY_VIEWS,
} from "../provider-contract.js";
import type { ProviderManifest } from "../provider-contract.js";
import type { ReportingSqlProvider } from "../sql/reporting-provider.js";

/**
 * Loaded without a static import: after a provider folder is removed the
 * committed registry no longer resolves, and the drift check must still run so
 * `-u` can regenerate it.
 */
const registry = await import("./registry.generated.js").catch(
  (error: unknown) => {
    console.error(error);
    return null;
  }
);
const providerManifests: readonly ProviderManifest[] =
  registry?.providerManifests ?? [];
const providerReportingSql: readonly ReportingSqlProvider[] =
  registry?.providerReportingSql ?? [];

const PROVIDERS_DIRECTORY = new URL("./", import.meta.url);
const PRINT_WIDTH = 80;
const IMPORT_SPECIFIER =
  /\b(?:from|import)\s*\(?\s*["'](?<specifier>[^"']+)["']/gu;

/** `google_search_console` becomes `googleSearchConsole`. */
const camelCase = (id: string) =>
  id
    .split("_")
    .map((segment, index) =>
      index === 0
        ? segment
        : `${segment.charAt(0).toUpperCase()}${segment.slice(1)}`
    )
    .join("");

/** Code-point order, so the registry does not depend on the host locale. */
const compareIds = (left: string, right: string) => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};

const providerFolders = () =>
  readdirSync(PROVIDERS_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .filter((name) =>
      existsSync(new URL(`${name}/manifest.ts`, PROVIDERS_DIRECTORY))
    )
    .toSorted(compareIds);

const hasReportSql = (id: string) =>
  existsSync(new URL(`${id}/report-sql.ts`, PROVIDERS_DIRECTORY));

const importLine = (name: string, specifier: string) => {
  const line = `import { ${name} } from "${specifier}";`;
  return line.length <= PRINT_WIDTH
    ? line
    : `import {\n  ${name},\n} from "${specifier}";`;
};

const listExport = (name: string, members: readonly string[]) => {
  const line = `export const ${name} = [${members.join(", ")}] as const;`;
  return line.length <= PRINT_WIDTH
    ? line
    : `export const ${name} = [\n${members.map((member) => `  ${member},\n`).join("")}] as const;`;
};

/** Renders the registry for a sorted list of provider folder names. */
const renderRegistry = (ids: readonly string[]) => {
  const reportSqlIds = ids.filter(hasReportSql);
  const imports = ids.flatMap((id) => [
    importLine(`${camelCase(id)}Manifest`, `./${id}/manifest.js`),
    ...(hasReportSql(id)
      ? [importLine(`${camelCase(id)}ReportingSql`, `./${id}/report-sql.js`)]
      : []),
  ]);
  return `/**
 * The Provider Manifest registry (ADR 0070 decision 6). Generated from the
 * provider folders by \`registry.test.ts\`; do not edit by hand.
 *
 * Both lists are sorted by provider id. A folder without \`report-sql.ts\` is
 * absent from \`providerReportingSql\`. This is the only module that imports a
 * provider folder's \`manifest.ts\` or \`report-sql.ts\`.
 */
${imports.join("\n")}

${listExport(
  "providerManifests",
  ids.map((id) => `${camelCase(id)}Manifest`)
)}

${listExport(
  "providerReportingSql",
  reportSqlIds.map((id) => `${camelCase(id)}ReportingSql`)
)}
`;
};

describe("the generated registry", () => {
  it("loads", () => {
    expect(registry).not.toBeNull();
  });

  it("matches the provider folders", async () => {
    await expect(renderRegistry(providerFolders())).toMatchFileSnapshot(
      "./registry.generated.ts"
    );
  });

  it("names each manifest by its folder", () => {
    expect(providerManifests.map(({ id }) => id)).toStrictEqual(
      providerFolders()
    );
  });

  it("names each report SQL module by its folder", () => {
    expect(providerReportingSql.map(({ provider }) => provider)).toStrictEqual(
      providerFolders().filter(hasReportSql)
    );
  });
});

describe("provider folders", () => {
  const files = providerFolders().flatMap((id) =>
    readdirSync(new URL(`${id}/`, PROVIDERS_DIRECTORY))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => `${id}/${file}`)
  );

  it.each(files)("%s imports no other provider folder", (file) => {
    const [own] = file.split("/");
    const source = readFileSync(new URL(file, PROVIDERS_DIRECTORY), "utf-8");
    // A folder reaches its own files (`./`) and the package core (`../../`
    // outside `providers/`). Any path that lands in a provider folder other
    // than its own is a sibling import, however it is spelled.
    const reached = [...source.matchAll(IMPORT_SPECIFIER)]
      .map((match) => match.groups?.specifier ?? "")
      .filter((specifier) => specifier.startsWith("."))
      .map(
        (specifier) =>
          new URL(specifier, new URL(file, PROVIDERS_DIRECTORY)).href
      )
      .filter((target) => target.startsWith(PROVIDERS_DIRECTORY.href))
      .map((target) => target.slice(PROVIDERS_DIRECTORY.href.length))
      .filter((target) => !target.startsWith(`${own}/`));
    expect(reached, `${own} reaches into a sibling folder`).toStrictEqual([]);
  });

  it("are imported only by the registry and the entry points", () => {
    // The entry points re-export public names from a folder's files
    // (ADR 0070 decision 8); only the registry reaches a manifest.
    const sourceRoot = new URL("../", import.meta.url);
    const importers = readdirSync(sourceRoot, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => !file.startsWith("providers/"))
      .filter((file) => {
        const source = readFileSync(new URL(file, sourceRoot), "utf-8");
        return [...source.matchAll(IMPORT_SPECIFIER)].some((match) =>
          /(?:^|\/)providers\/[a-z0-9_]+\//u.test(match.groups?.specifier ?? "")
        );
      })
      .toSorted(compareIds);
    expect(importers).toStrictEqual([
      "google-ads.ts",
      "google-search-console.ts",
      "meta-ads.ts",
      "providers.ts",
    ]);
  });

  it("never import a manifest or report SQL module from an entry point", () => {
    for (const entry of [
      "google-ads.ts",
      "google-search-console.ts",
      "meta-ads.ts",
      "providers.ts",
    ]) {
      const source = readFileSync(
        new URL(`../${entry}`, import.meta.url),
        "utf-8"
      );
      expect(source).not.toMatch(/\/(?:manifest|report-sql)\.js"/u);
    }
  });
});

describe("manifests and their report SQL", () => {
  const cases = providerManifests.map(
    (
      manifest
    ): [string, ProviderManifest, ReportingSqlProvider | undefined] => [
      manifest.id,
      manifest,
      providerReportingSql.find(({ provider }) => provider === manifest.id),
    ]
  );

  it.each(cases)(
    "%s states the profiles its SQL module declares",
    (id, manifest, sql) => {
      const profileKeys = manifest.streams.profiles.map(
        ({ name }) => `${id}_${name}`
      );
      expect(sql).toBeDefined();
      expect(
        Object.keys(sql?.connectionProfiles ?? {}).toSorted()
      ).toStrictEqual(profileKeys.toSorted());
      for (const key of profileKeys) {
        const profiles: Readonly<Record<string, { schemaToken: string }>> =
          sql?.connectionProfiles ?? {};
        expect(profiles[key]?.schemaToken).toBe(key.replace(/_default$/u, ""));
      }
    }
  );

  it.each(cases)(
    "%s references its SQL module's pieces, in its declaration order",
    (id, manifest, sql) => {
      const reports = manifest.capabilities.reports ?? [];
      const privateViews = manifest.capabilities.privateViews ?? [];
      for (const [family, key] of Object.entries(REPORT_FAMILY_BRANCHES)) {
        const entry = reports.find((report) => report.family === family);
        const branch = sql?.[key];
        expect(entry?.sql).toBe(branch);
        expect(branch?.profile).toBe(entry && `${id}_${entry.profile}`);
        expect(branch?.sources).toStrictEqual(entry?.streams);
      }
      const owned = [
        ...reports
          .filter(
            ({ family }) => !Object.hasOwn(REPORT_FAMILY_BRANCHES, family)
          )
          .map((entry) => ({
            entry,
            view: REPORT_FAMILY_VIEWS[entry.family],
          })),
        ...privateViews.map((entry) => ({ entry, view: entry.view })),
      ];
      expect(owned.map(({ entry }) => entry.sql)).toStrictEqual(sql?.views);
      for (const [index, { entry, view }] of owned.entries()) {
        const sqlView = sql?.views[index];
        expect(entry.sql).toBe(sqlView);
        expect(sqlView?.name).toBe(view);
        expect(sqlView?.profile).toBe(`${id}_${entry.profile}`);
        expect(sqlView?.sources).toStrictEqual(entry.streams);
      }
    }
  );
});
