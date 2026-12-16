import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface ExportTarget {
  default: string;
  development: string;
  types?: string;
}

interface PackageManifest {
  exports: Record<string, ExportTarget>;
}

const packageManifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8")
) as PackageManifest;
const operationModuleExports = Object.entries(packageManifest.exports).filter(
  ([subpath, target]) =>
    ["optimization", "workflows"].some(
      (namespace) =>
        subpath.startsWith(`./${namespace}/`) ||
        target.types?.startsWith(`./src/${namespace}/`)
    )
);

describe("operation module export contract", () => {
  it("maps every workflow and optimization subpath directly to its module", () => {
    expect(operationModuleExports.length).toBeGreaterThan(0);
    for (const [subpath, target] of operationModuleExports) {
      const sourceSubpath = (target.types as string)
        .slice("./src/".length)
        .replace(/\.ts$/u, "");
      const sourceTarget = `./src/${sourceSubpath}.ts`;

      expect(subpath).toBe(`./${sourceSubpath}`);
      expect(target).toStrictEqual({
        types: sourceTarget,
        development: sourceTarget,
        default: `./dist/${sourceSubpath}.js`,
      });
    }
  });

  it("does not expose workflow internals through a wildcard or barrel", () => {
    expect(packageManifest.exports).not.toHaveProperty("./workflows");
    expect(packageManifest.exports).not.toHaveProperty("./workflows/*");
    expect(packageManifest.exports).not.toHaveProperty("./workflows/shared");
    expect(packageManifest.exports).not.toHaveProperty("./optimization");
    expect(packageManifest.exports).not.toHaveProperty("./optimization/*");
  });
});
