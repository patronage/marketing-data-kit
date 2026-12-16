/**
 * The sandbox host patch `Dockerfile.microsoft-ads` applies when built with
 * `MICROSOFT_ADS_ENVIRONMENT=sandbox`, run against synthetic upstream files
 * that carry the host literal counts of the pinned 3.0.26 release.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

const PATCH = path.resolve(
  import.meta.dirname,
  "../../../deploy/images/patch-microsoft-ads-sandbox-hosts.py"
);

const host = (service: string, sandbox = false) =>
  `https://${service}.api.${sandbox ? "sandbox." : ""}bingads.microsoft.com`;

/** Host literal counts in the pinned release's two files. */
const PINNED_COUNTS = {
  "components.py": { bulk: 0, campaign: 0, clientcenter: 0, reporting: 1 },
  "manifest.yaml": { bulk: 2, campaign: 3, clientcenter: 2, reporting: 2 },
} as const;

const fileText = (counts: Readonly<Record<string, number>>) =>
  Object.entries(counts)
    .flatMap(([service, count]) =>
      Array.from(
        { length: count },
        (_, index) => `url_${service}_${index}: ${host(service)}/v13/Path`
      )
    )
    .join("\n");

/** An integration_code tree with the given files, keyed by file name. */
const tree = (files: Readonly<Record<string, string>>) => {
  const root = mkdtempSync(path.join(tmpdir(), "microsoft-ads-patch-"));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const sourceDeclarativeManifest = path.join(
    root,
    "source_declarative_manifest"
  );
  mkdirSync(sourceDeclarativeManifest);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(sourceDeclarativeManifest, name), text);
  }
  const run = spawnSync("python3", [PATCH, root], { encoding: "utf-8" });
  const read = (name: string) =>
    readFileSync(path.join(sourceDeclarativeManifest, name), "utf-8");
  return { read, run };
};

const pinnedFiles = () => ({
  "components.py": fileText(PINNED_COUNTS["components.py"]),
  "manifest.yaml": fileText(PINNED_COUNTS["manifest.yaml"]),
});

describe("patch-microsoft-ads-sandbox-hosts.py", () => {
  it("rewrites every production API host to its sandbox host", () => {
    const { read, run } = tree(pinnedFiles());

    expect(run.status).toBe(0);
    for (const name of ["manifest.yaml", "components.py"]) {
      expect(read(name)).not.toMatch(
        /https:\/\/\w+\.api\.bingads\.microsoft\.com/u
      );
    }
    expect(read("manifest.yaml")).toContain(
      `${host("campaign", true)}/v13/Path`
    );
    expect(read("components.py")).toContain(
      `${host("reporting", true)}/v13/Path`
    );
  });

  it("fails the build when a host count drifted from the pinned release", () => {
    const { read, run } = tree({
      ...pinnedFiles(),
      "manifest.yaml": fileText({
        ...PINNED_COUNTS["manifest.yaml"],
        campaign: 4,
      }),
    });

    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(
      /has 4 https:\/\/campaign\.api\.bingads\.microsoft\.com literals, expected 3; upstream drifted/u
    );
    expect(read("manifest.yaml")).toContain(host("campaign"));
  });

  it("fails the build when a production host it does not know remains", () => {
    const { run } = tree({
      ...pinnedFiles(),
      "manifest.yaml": `${fileText(PINNED_COUNTS["manifest.yaml"])}\nads: https://ads.api.bingads.microsoft.com`,
    });

    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/still names a production API host/u);
  });

  it("fails the build when the manifest is missing", () => {
    const { run } = tree({ "components.py": pinnedFiles()["components.py"] });

    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(
      /expected at least one manifest\.yaml under .+, found none/u
    );
  });

  describe("an image that carries a second copy of each file", () => {
    // The pinned 3.0.26 image holds byte-identical copies in integration_code
    // and in integration_code/source_declarative_manifest, the package its
    // run.py loads. A patch that rewrote one copy, or refused two, would not
    // build the sandbox image.
    const COPIES = ["", "source_declarative_manifest"] as const;

    /** An integration_code tree with the given files in every copy. */
    const copiedTree = (
      files: Readonly<Record<string, string>>,
      overrides: Readonly<Record<string, string>> = {}
    ) => {
      const root = mkdtempSync(path.join(tmpdir(), "microsoft-ads-patch-"));
      onTestFinished(() => rmSync(root, { force: true, recursive: true }));
      for (const copy of COPIES) {
        mkdirSync(path.join(root, copy), { recursive: true });
        for (const [name, text] of Object.entries(files)) {
          writeFileSync(path.join(root, copy, name), text);
        }
      }
      for (const [file, text] of Object.entries(overrides)) {
        writeFileSync(path.join(root, file), text);
      }
      const run = spawnSync("python3", [PATCH, root], { encoding: "utf-8" });
      const read = (file: string) =>
        readFileSync(path.join(root, file), "utf-8");
      return { read, run };
    };

    it("rewrites every copy to the sandbox hosts", () => {
      const { read, run } = copiedTree(pinnedFiles());

      expect(run.status).toBe(0);
      for (const copy of COPIES) {
        for (const name of ["manifest.yaml", "components.py"]) {
          const text = read(path.join(copy, name));
          expect(text).not.toMatch(
            /https:\/\/\w+\.api\.bingads\.microsoft\.com/u
          );
          expect(text).toContain(host("reporting", true));
        }
      }
      expect(read("manifest.yaml")).toBe(
        read("source_declarative_manifest/manifest.yaml")
      );
    });

    it("fails the build when any one copy drifted, and writes no copy", () => {
      const drifted = fileText({
        ...PINNED_COUNTS["manifest.yaml"],
        bulk: 1,
      });
      const { read, run } = copiedTree(pinnedFiles(), {
        "source_declarative_manifest/manifest.yaml": drifted,
      });

      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(
        /source_declarative_manifest\/manifest\.yaml has 1 https:\/\/bulk\.api\.bingads\.microsoft\.com literals, expected 2; upstream drifted/u
      );
      // Checked before any write, so the copy that matched is still upstream.
      expect(read("manifest.yaml")).toBe(pinnedFiles()["manifest.yaml"]);
      expect(read("components.py")).toBe(pinnedFiles()["components.py"]);
    });
  });
});
