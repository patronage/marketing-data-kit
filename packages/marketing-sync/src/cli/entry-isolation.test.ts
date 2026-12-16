/**
 * The package entry points run in Workers. The CLI is Node-only and reached
 * only through the `bin`, so no entry point may import gunshi or a CLI
 * module, in source or in the built output.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

interface PackageManifest {
  readonly bin: Record<string, string>;
  readonly exports: Record<string, { default: string; types: string }>;
}

const packageRoot = new URL("../../", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("package.json", packageRoot), "utf-8")
) as PackageManifest;

const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](?<specifier>[^"']+)["']/gu;

/** Every module reachable from `entry` and every bare specifier they import. */
async function importGraph(entry: string, sourceExtension: string) {
  const files = new Set<string>();
  const bareSpecifiers = new Set<string>();
  const pending = [new URL(entry, packageRoot).href];
  while (pending.length > 0) {
    const href = pending.pop() ?? "";
    if (files.has(href)) {
      continue;
    }
    files.add(href);
    // oxlint-disable-next-line no-await-in-loop -- the walk discovers its next files from this read.
    const text = await readFile(new URL(href), "utf-8");
    for (const match of text.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match.groups?.specifier ?? "";
      if (specifier.startsWith(".")) {
        pending.push(
          new URL(specifier.replace(/\.js$/u, sourceExtension), href).href
        );
      } else {
        bareSpecifiers.add(specifier);
      }
    }
  }
  return {
    bareSpecifiers: [...bareSpecifiers],
    files: [...files].map((href) =>
      fileURLToPath(href).slice(fileURLToPath(packageRoot).length)
    ),
  };
}

const importsGunshi = (specifiers: readonly string[]) =>
  specifiers.filter((specifier) => /^gunshi(?:\/|$)/u.test(specifier));
const cliFiles = (files: readonly string[], cliDirectory: string) =>
  files.filter((file) => file.startsWith(cliDirectory));

const entryPoints = Object.entries(manifest.exports);
const [binTarget = ""] = Object.values(manifest.bin);
const binSource = binTarget
  .replace(/^\.\/dist\//u, "./src/")
  .replace(/\.mjs$/u, ".ts");

describe("Worker-safe entry points", () => {
  it.each(entryPoints)(
    "%s imports neither gunshi nor the CLI in source",
    async (_subpath, { types }) => {
      const graph = await importGraph(types, ".ts");

      expect(importsGunshi(graph.bareSpecifiers)).toStrictEqual([]);
      expect(cliFiles(graph.files, "src/cli/")).toStrictEqual([]);
    }
  );

  it.each(entryPoints)(
    "%s imports neither gunshi nor the CLI when built",
    async (_subpath, target) => {
      const graph = await importGraph(target.default, ".js");

      expect(importsGunshi(graph.bareSpecifiers)).toStrictEqual([]);
      expect(cliFiles(graph.files, "dist/cli/")).toStrictEqual([]);
    }
  );

  // Without this, an empty walk would pass every check above.
  it("finds gunshi from the bin, in source and when built", async () => {
    const source = await importGraph(binSource, ".ts");
    const built = await importGraph(binTarget, ".js");

    expect(importsGunshi(source.bareSpecifiers)).not.toStrictEqual([]);
    expect(importsGunshi(built.bareSpecifiers)).not.toStrictEqual([]);
  });
});
