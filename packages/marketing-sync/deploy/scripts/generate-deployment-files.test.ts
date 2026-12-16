/**
 * The drift check for the Reference Deployment's generated files (ADR 0070
 * decision 7). The committed files must equal what the generator writes from
 * `provider-set.ts`, the package manifests and the committed ledger. After a
 * set change, run `pnpm generate` in `packages/marketing-sync/deploy`.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type {
  ProviderSet,
  ProviderSetEntry,
} from "@patronage/marketing-sync/providers";
import { afterEach, describe, expect, it } from "vitest";

import { deploymentFixed, providerSet } from "../provider-set.js";
import {
  allowlistOf,
  appendToLedger,
  buildImageName,
  buildInputs,
  deploymentFileAccess,
  DeploymentGenerationError,
  driftedFiles,
  findArraySpan,
  FROZEN_SHARED_DOCKERIGNORE,
  generateDeploymentFiles,
  generateReferenceDeployment,
  ignoreExcludes,
  readLedger,
  referenceDeploymentRoot,
  renderDockerfileIgnore,
  renderInlinedFiles,
  wranglerBuildProblems,
} from "./generate-deployment-files.js";
import type {
  GeneratorInput,
  LedgerMigration,
} from "./generate-deployment-files.js";

/**
 * The reference ledger as it shipped before provider sets. It stays a prefix
 * of the committed ledger forever; the base-branch check below is the
 * stronger form, and this pin is what holds when no base ref resolves.
 */
const SHIPPED_LEDGER: readonly LedgerMigration[] = [
  {
    new_sqlite_classes: [
      "AirbyteGoogleAdsSourceContainer",
      "AirbyteGoogleSearchConsoleSourceContainer",
      "AirbyteMetaAdsSourceContainer",
      "AirbytePostgresDestinationContainer",
    ],
    tag: "v1",
  },
  { new_sqlite_classes: ["RunDispatcher"], tag: "v2" },
];

/**
 * The generator tests' own Provider Set and manifests: the three live
 * sources, stated here rather than read from the committed set or registry,
 * so a port's committed set line, registry entry and ledger tag change none
 * of these tests (#2538).
 */
const FIXTURE_ENTRIES: GeneratorInput["entries"] = [
  { dockerfile: "Dockerfile", provider: "google_ads" },
  { dockerfile: "Dockerfile.gsc", provider: "google_search_console" },
  { dockerfile: "Dockerfile.meta", provider: "meta_ads" },
];
const FIXTURE_MANIFESTS: GeneratorInput["manifests"] = [
  { id: "google_ads", runner: { dockerfile: "Dockerfile" } },
  {
    id: "google_search_console",
    runner: {
      dockerfile: "Dockerfile.gsc",
      imageVariants: { "access-token": "Dockerfile.gsc.access-token" },
    },
  },
  { id: "meta_ads", runner: { dockerfile: "Dockerfile.meta" } },
];

const access = deploymentFileAccess(referenceDeploymentRoot);

/** JSON with object keys sorted, so key order never decides equality. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([left], [right]) =>
            left < right ? -1 : 1
          )
        )
      : inner
  );

/**
 * The base branch's ledger must be a prefix of the committed one: an edited,
 * reordered or deleted tag is never allowed.
 */
function ledgerPrefixProblems(
  base: readonly LedgerMigration[],
  committed: readonly LedgerMigration[]
): string[] {
  if (committed.length < base.length) {
    return [
      `the base ledger has ${base.length} migration(s) but the committed ledger has ${committed.length}; a shipped tag was deleted`,
    ];
  }
  return base.flatMap((migration, index) =>
    canonical(migration) === canonical(committed[index])
      ? []
      : [
          `migration ${migration.tag} differs from the base ledger: shipped ${canonical(migration)}, committed ${canonical(committed[index])}`,
        ]
  );
}

const committedWrangler = access.read("wrangler.jsonc") ?? "";

const tempDirs: string[] = [];
const removeTempDirs = () => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
};

/** A copy of the deployment files the generator reads and writes. */
function deploymentCopy() {
  const root = mkdtempSync(path.join(tmpdir(), "ads-sync-provider-set-"));
  tempDirs.push(root);
  for (const entry of ["wrangler.jsonc", "src", "images"]) {
    cpSync(path.join(referenceDeploymentRoot, entry), path.join(root, entry), {
      recursive: true,
    });
  }
  return { access: deploymentFileAccess(root), root };
}

/** `SHIPPED_LEDGER` as wrangler.jsonc writes it: the fixture's own ledger. */
const SHIPPED_LEDGER_TEXT = `[
    {
      "tag": "v1",
      "new_sqlite_classes": [
        "AirbyteGoogleAdsSourceContainer",
        "AirbyteGoogleSearchConsoleSourceContainer",
        "AirbyteMetaAdsSourceContainer",
        "AirbytePostgresDestinationContainer",
      ],
    },
    {
      "tag": "v2",
      "new_sqlite_classes": ["RunDispatcher"],
    },
  ]`;

/** Replaces a wrangler.jsonc's Migration Ledger with the shipped one. */
const withShippedLedger = (wrangler: string) => {
  const span = findArraySpan(wrangler, ["migrations"]);
  if (!span) {
    throw new Error("wrangler.jsonc has no migrations array");
  }
  const text = `${wrangler.slice(0, span.start)}${SHIPPED_LEDGER_TEXT}${wrangler.slice(span.end + 1)}`;
  expect(readLedger(text)).toStrictEqual(SHIPPED_LEDGER);
  return text;
};

/**
 * A deployment copy holding the fixture set and the shipped ledger, whatever
 * the committed set holds: the copy's ledger is reset to v1 and v2, and the
 * fixture set's files are generated into it, which drops any other source's
 * class file and ignore file.
 */
function fixtureDeployment() {
  const copy = deploymentCopy();
  const wranglerPath = path.join(copy.root, "wrangler.jsonc");
  writeFileSync(
    wranglerPath,
    withShippedLedger(copy.access.read("wrangler.jsonc") ?? "")
  );
  const generated = generateDeploymentFiles({
    ...copy.access,
    entries: FIXTURE_ENTRIES,
    fixed: deploymentFixed,
    manifests: FIXTURE_MANIFESTS,
  });
  writeGenerated(copy.root, generated.files);
  return copy;
}

/** Writes a generated file map into a deployment copy. */
function writeGenerated(
  root: string,
  files: ReadonlyMap<string, string | null>
) {
  for (const [file, text] of files) {
    const target = path.join(root, file);
    if (text === null) {
      rmSync(target, { force: true });
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  }
}

const git = (args: string[]) =>
  spawnSync("git", args, { cwd: referenceDeploymentRoot, encoding: "utf-8" });

/** The base branch's ledger, read through git, when a base ref resolves. */
function baseBranchLedger() {
  const candidates = [
    process.env.ADS_SYNC_LEDGER_BASE_REF,
    process.env.GITHUB_BASE_REF && `origin/${process.env.GITHUB_BASE_REF}`,
    "origin/main",
  ].filter((ref): ref is string => typeof ref === "string" && ref !== "");
  for (const ref of candidates) {
    const mergeBase = git(["merge-base", "HEAD", ref]);
    if (mergeBase.status !== 0) {
      continue;
    }
    const shown = git(["show", `${mergeBase.stdout.trim()}:./wrangler.jsonc`]);
    if (shown.status === 0) {
      return { ledger: readLedger(shown.stdout), ref };
    }
  }
  return null;
}

describe("the reference deployment's generated files", () => {
  afterEach(removeTempDirs);

  it("equal the generator's output for today's Provider Set", () => {
    const { access: committed, generated } = generateReferenceDeployment(
      providerSet,
      deploymentFixed
    );

    expect(generated.appended).toBeUndefined();
    expect(driftedFiles(generated, committed.read)).toStrictEqual([]);
  });

  it("keep wrangler.jsonc byte-identical, comments and all", () => {
    const { generated } = generateReferenceDeployment(
      providerSet,
      deploymentFixed
    );

    expect(generated.files.get("wrangler.jsonc")).toBe(committedWrangler);
  });

  it("keep the shared .dockerignore frozen at today's entries", () => {
    expect(access.read("images/.dockerignore")).toBe(
      FROZEN_SHARED_DOCKERIGNORE
    );
    // The three live sources' Dockerfiles are all in the frozen file, so
    // they get no ignore file of their own.
    const copy = fixtureDeployment();
    const fixture = generateDeploymentFiles({
      ...copy.access,
      entries: FIXTURE_ENTRIES,
      fixed: deploymentFixed,
      manifests: FIXTURE_MANIFESTS,
    });
    expect(
      [...fixture.files.keys()].filter((file) => file.endsWith(".dockerignore"))
    ).toStrictEqual([]);
    // Any other source in the committed set gets one, and only it.
    const frozen = allowlistOf(FROZEN_SHARED_DOCKERIGNORE);
    const { generated } = generateReferenceDeployment(
      providerSet,
      deploymentFixed
    );
    const ownIgnoreFiles = [...generated.files]
      .filter(([file, text]) => file.endsWith(".dockerignore") && text !== null)
      .map(([file]) => path.basename(file, ".dockerignore"));
    expect(
      ownIgnoreFiles.filter((dockerfile) => frozen.has(dockerfile))
    ).toStrictEqual([]);
  });

  it("go red when the set and the committed files disagree", () => {
    // The hosted stack builds the token-only Search Console image. Naming
    // that variant here changes the generated containers entry, so the
    // committed wrangler.jsonc no longer matches.
    const { access: committed, generated } = generateReferenceDeployment(
      providerSet.map((entry): ProviderSetEntry =>
        entry === "google_search_console"
          ? { imageVariant: "access-token", provider: entry }
          : entry
      ) as [ProviderSetEntry, ...ProviderSetEntry[]] satisfies ProviderSet,
      deploymentFixed
    );

    expect(driftedFiles(generated, committed.read)).toStrictEqual([
      "wrangler.jsonc",
    ]);
    expect(generated.files.get("wrangler.jsonc")).toContain(
      '"image": "./images/Dockerfile.gsc.access-token"'
    );
  });

  it("go red when a generated file is edited by hand", () => {
    const copy = deploymentCopy();
    writeFileSync(
      path.join(copy.root, "src", "container-pins.ts"),
      `${copy.access.read("src/container-pins.ts")}// hand edit\n`
    );
    writeFileSync(
      path.join(copy.root, "images", "Dockerfile.meta.dockerignore"),
      "**\n"
    );
    const { generated } = generateReferenceDeployment(
      providerSet,
      deploymentFixed,
      copy.root
    );

    expect(driftedFiles(generated, copy.access.read)).toStrictEqual([
      "src/container-pins.ts",
      "images/Dockerfile.meta.dockerignore",
    ]);
  });
});

describe("the Migration Ledger", () => {
  it("keeps the base branch's ledger as a prefix of the committed one", () => {
    const committed = readLedger(committedWrangler);
    const base = baseBranchLedger();
    if (!base) {
      console.warn(
        "no base ref resolved; holding the ledger to the shipped v1/v2 history only"
      );
    }

    expect(ledgerPrefixProblems(SHIPPED_LEDGER, committed)).toStrictEqual([]);
    expect(
      ledgerPrefixProblems(base?.ledger ?? SHIPPED_LEDGER, committed)
    ).toStrictEqual([]);
  });

  it("names an edited, reordered or deleted shipped tag", () => {
    const [v1, v2] = SHIPPED_LEDGER;
    expect(
      ledgerPrefixProblems(SHIPPED_LEDGER, [v1 as LedgerMigration])
    ).toStrictEqual([
      "the base ledger has 2 migration(s) but the committed ledger has 1; a shipped tag was deleted",
    ]);
    expect(
      ledgerPrefixProblems(SHIPPED_LEDGER, [
        v1 as LedgerMigration,
        { new_sqlite_classes: ["SomethingElse"], tag: "v2" },
      ])
    ).toHaveLength(1);
    expect(
      ledgerPrefixProblems(SHIPPED_LEDGER, [
        { ...(v2 as LedgerMigration), tag: "v1" },
        { ...(v1 as LedgerMigration), tag: "v2" },
      ])
    ).toHaveLength(2);
  });

  it("refuses a ledger whose tags are not v1, v2, … in sequence", () => {
    const skipped = committedWrangler.replace('"tag": "v2"', '"tag": "v3"');
    expect(() => readLedger(skipped)).toThrow(
      /migration 2 is tagged v3; the Migration Ledger must run v1, v2, … in sequence, so it expected v2/u
    );
  });

  it("refuses to drop a class that already has a migration, and says why", () => {
    expect(() =>
      generateReferenceDeployment(["google_ads", "meta_ads"], deploymentFixed)
    ).toThrow(DeploymentGenerationError);
    expect(() =>
      generateReferenceDeployment(["google_ads", "meta_ads"], deploymentFixed)
    ).toThrow(
      /AirbyteGoogleSearchConsoleSourceContainer was created by migration v1, but the Provider Set no longer requires it\. Removing a provider from a set needs a deleted_classes migration, which ADR 0070 does not design/u
    );
  });

  it("appends one tag for every class that is new, in set order", () => {
    expect(
      appendToLedger(SHIPPED_LEDGER, [
        "AirbyteGoogleAdsSourceContainer",
        "AirbyteZetaSourceContainer",
        "AirbyteAlphaSourceContainer",
        "AirbyteGoogleSearchConsoleSourceContainer",
        "AirbyteMetaAdsSourceContainer",
        "AirbytePostgresDestinationContainer",
        "RunDispatcher",
      ])
    ).toStrictEqual({
      new_sqlite_classes: [
        "AirbyteZetaSourceContainer",
        "AirbyteAlphaSourceContainer",
      ],
      tag: "v3",
    });
  });
});

describe("a provider added to the set", () => {
  afterEach(removeTempDirs);

  /**
   * A synthetic source in a copy of the deployment: one manifest, one
   * Dockerfile and its build patch in the image context, one set entry.
   * Nothing hand-written changes; the generator writes the rest.
   */
  function addSyntheticProvider() {
    const copy = fixtureDeployment();
    const images = path.join(copy.root, "images");
    writeFileSync(
      path.join(images, "Dockerfile.synthetic"),
      [
        "FROM example/source-synthetic:0.0.1@sha256:0000000000000000000000000000000000000000000000000000000000000000",
        "USER root",
        "COPY airbyte-source-server.py /app/airbyte-source-server.py",
        "COPY patch-synthetic.py /app/patch-synthetic.py",
        "USER airbyte",
        "",
      ].join("\n")
    );
    writeFileSync(path.join(images, "patch-synthetic.py"), "print('x')\n");
    const generate = () =>
      generateDeploymentFiles({
        ...copy.access,
        entries: [
          ...FIXTURE_ENTRIES,
          { dockerfile: "Dockerfile.synthetic", provider: "synthetic_source" },
        ],
        fixed: deploymentFixed,
        manifests: [
          ...FIXTURE_MANIFESTS,
          {
            id: "synthetic_source",
            runner: { dockerfile: "Dockerfile.synthetic" },
          },
        ],
      });
    return { copy, generate };
  }

  it("appends v3 and writes every generated touchpoint", () => {
    const { copy, generate } = addSyntheticProvider();
    const generated = generate();

    expect(generated.appended).toStrictEqual({
      new_sqlite_classes: ["AirbyteSyntheticSourceSourceContainer"],
      tag: "v3",
    });
    expect(driftedFiles(generated, copy.access.read)).toStrictEqual([
      "wrangler.jsonc",
      "src/worker.ts",
      "src/containers.ts",
      "src/container-pins.ts",
      "src/airbyte-synthetic-source-source-container.ts",
      "images/build-images.sh",
      "images/Dockerfile.synthetic.dockerignore",
    ]);
    const wrangler = generated.files.get("wrangler.jsonc") ?? "";
    expect(wrangler).toContain(`    {
      "tag": "v3",
      "new_sqlite_classes": ["AirbyteSyntheticSourceSourceContainer"],
    },
  ],`);
    expect(wrangler).toContain(`      {
        "name": "AIRBYTE_SYNTHETIC_SOURCE_SOURCE",
        "class_name": "AirbyteSyntheticSourceSourceContainer",
      },`);
    // The shipped tags and everything outside the three arrays stay put.
    expect(readLedger(wrangler).slice(0, 2)).toStrictEqual(SHIPPED_LEDGER);
    expect(generated.files.get("images/build-images.sh")).toContain(
      '    synthetic) echo "Dockerfile.synthetic" ;;'
    );
  });

  it("gives the new Dockerfile its own ignore file and leaves the shared one alone", () => {
    const { copy, generate } = addSyntheticProvider();
    const generated = generate();

    expect(generated.files.has("images/.dockerignore")).toBeFalsy();
    expect(copy.access.read("images/.dockerignore")).toBe(
      FROZEN_SHARED_DOCKERIGNORE
    );
    expect(generated.files.get("images/Dockerfile.synthetic.dockerignore"))
      .toBe(`# Generated by ../scripts/generate-deployment-files.ts from Dockerfile.synthetic; do not
# edit by hand. BuildKit and Alchemy read this file instead of the shared
# .dockerignore when they build Dockerfile.synthetic.
**
!Dockerfile.synthetic
!Dockerfile.synthetic.dockerignore
!airbyte-source-server.py
!patch-synthetic.py
`);
  });

  it("is idempotent once written, so the next drift check is green", () => {
    const { copy, generate } = addSyntheticProvider();
    writeGenerated(copy.root, generate().files);
    const again = generate();

    expect(again.appended).toBeUndefined();
    expect(driftedFiles(again, copy.access.read)).toStrictEqual([]);
  });

  it("removes a stale source class file but keeps a fixed container's own", () => {
    const { copy } = addSyntheticProvider();
    const src = path.join(copy.root, "src");
    writeFileSync(
      path.join(src, "airbyte-retired-source-container.ts"),
      "export {};\n"
    );
    writeFileSync(
      path.join(src, "airbyte-custom-source-container.ts"),
      "export {};\n"
    );
    writeFileSync(path.join(copy.root, "images", "Dockerfile.custom"), "");
    const generated = generateDeploymentFiles({
      ...copy.access,
      entries: FIXTURE_ENTRIES,
      fixed: {
        ...deploymentFixed,
        containers: [
          ...deploymentFixed.containers,
          {
            bindingName: "AIRBYTE_CUSTOM_SOURCE",
            classFile: "airbyte-custom-source-container.ts",
            className: "AirbyteCustomSourceContainer",
            dockerfile: "Dockerfile.custom",
          },
        ],
      },
      manifests: FIXTURE_MANIFESTS,
    });

    expect(
      generated.files.get("src/airbyte-retired-source-container.ts")
    ).toBeNull();
    expect(
      generated.files.has("src/airbyte-custom-source-container.ts")
    ).toBeFalsy();
    expect(generated.appended).toStrictEqual({
      new_sqlite_classes: ["AirbyteCustomSourceContainer"],
      tag: "v3",
    });
  });

  it("refuses an edited shared .dockerignore", () => {
    const { copy, generate } = addSyntheticProvider();
    writeFileSync(
      path.join(copy.root, "images", ".dockerignore"),
      `${FROZEN_SHARED_DOCKERIGNORE}!Dockerfile.synthetic\n`
    );

    expect(generate).toThrow(
      /images\/.dockerignore differs from its frozen entries/u
    );
  });

  it("refuses a manifest Dockerfile the image context does not hold", () => {
    const { copy, generate } = addSyntheticProvider();
    rmSync(path.join(copy.root, "images", "Dockerfile.synthetic"));

    expect(generate).toThrow(
      /Dockerfile.synthetic is named by a manifest or a fixed container, but images\/ does not contain it/u
    );
  });
});

describe("build-script image names", () => {
  it.each([
    ["Dockerfile", "google_ads", "google-ads"],
    ["Dockerfile.gsc", "google_search_console", "gsc"],
    [
      "Dockerfile.gsc.access-token",
      "google_search_console",
      "gsc-access-token",
    ],
    ["Dockerfile.meta", "meta_ads", "meta"],
    ["Dockerfile.postgres", "destination", "postgres"],
    [
      "Dockerfile.postgres.preprovisioned",
      "destination",
      "postgres-preprovisioned",
    ],
    ["Dockerfile.linkedin", "linkedin_ads", "linkedin"],
  ])("names %s %s", (dockerfile, owner, name) => {
    expect(buildImageName(dockerfile, owner)).toBe(name);
  });

  it("allowlists only a Dockerfile's own inputs", () => {
    expect(
      renderDockerfileIgnore(
        "Dockerfile.x",
        "FROM a@sha256:0\nCOPY --chown=airbyte a.py b.sh /app/\nCOPY --from=build /x /y\nADD https://example.com/z /z\n"
      )
    ).toContain(
      "**\n!Dockerfile.x\n!Dockerfile.x.dockerignore\n!a.py\n!b.sh\n"
    );
  });
});

/** A synthetic build patch and the Dockerfile that carries it. */
const PATCH = "print('patched')\n# a comment line\n\nraise SystemExit(0)\n";
const marked = (body = "") =>
  [
    "FROM example/source-synthetic:0.0.1@sha256:0000000000000000000000000000000000000000000000000000000000000000",
    "USER root",
    "COPY airbyte-source-server.py /app/airbyte-source-server.py",
    "# ads-sync-inline: patch-synthetic.py",
    "COPY <<'ADS_SYNC_INLINE_EOF' /app/patch-synthetic.py",
    `${body}ADS_SYNC_INLINE_EOF`,
    "USER airbyte",
    "",
  ].join("\n");

describe("a build patch carried as a here-document", () => {
  afterEach(removeTempDirs);

  /** The synthetic source, with its patch carried inside its Dockerfile. */
  function addInlinedProvider(dockerfile = marked(), patch = PATCH) {
    const copy = fixtureDeployment();
    const images = path.join(copy.root, "images");
    writeFileSync(path.join(images, "Dockerfile.synthetic"), dockerfile);
    writeFileSync(path.join(images, "patch-synthetic.py"), patch);
    const generate = () =>
      generateDeploymentFiles({
        ...copy.access,
        entries: [
          ...FIXTURE_ENTRIES,
          { dockerfile: "Dockerfile.synthetic", provider: "synthetic_source" },
        ],
        fixed: deploymentFixed,
        manifests: [
          ...FIXTURE_MANIFESTS,
          {
            id: "synthetic_source",
            runner: { dockerfile: "Dockerfile.synthetic" },
          },
        ],
      });
    return { copy, generate };
  }

  it("writes the body from the patch file and leaves it out of the ignore file", () => {
    const { copy, generate } = addInlinedProvider();
    const generated = generate();

    expect(generated.files.get("images/Dockerfile.synthetic")).toBe(
      marked(PATCH)
    );
    expect(
      generated.files.get("images/Dockerfile.synthetic.dockerignore")
    ).not.toContain("patch-synthetic.py");
    writeGenerated(copy.root, generated.files);
    expect(driftedFiles(generate(), copy.access.read)).toStrictEqual([]);
  });

  it("goes red when the body is edited by hand", () => {
    const { copy, generate } = addInlinedProvider(
      marked(PATCH.replace("patched", "edited"))
    );

    expect(driftedFiles(generate(), copy.access.read)).toContain(
      "images/Dockerfile.synthetic"
    );
  });

  it("leaves a Dockerfile without the marker out of the generated files", () => {
    const { generate } = addInlinedProvider();

    expect(generate().files.has("images/Dockerfile.meta")).toBeFalsy();
  });

  it.each([
    [
      "an unquoted delimiter",
      marked().replace("<<'ADS_SYNC_INLINE_EOF'", "<<ADS_SYNC_INLINE_EOF"),
      /must use a quoted delimiter/u,
    ],
    [
      "a tab-stripping delimiter",
      marked().replace("<<'ADS_SYNC_INLINE_EOF'", "<<-'ADS_SYNC_INLINE_EOF'"),
      /must use a quoted delimiter and no "-"/u,
    ],
    [
      "a marker with no here-document after it",
      marked().replace(
        "COPY <<'ADS_SYNC_INLINE_EOF' /app/patch-synthetic.py",
        "COPY patch-synthetic.py /app/patch-synthetic.py"
      ),
      /must be followed by a COPY with one here-document/u,
    ],
    [
      "a here-document with no closing line",
      marked().replace("ADS_SYNC_INLINE_EOF\nUSER", "USER"),
      /has no ADS_SYNC_INLINE_EOF line/u,
    ],
    [
      "a marker naming a file the context does not hold",
      marked().replace(
        "# ads-sync-inline: patch-synthetic.py",
        "# ads-sync-inline: patch-missing.py"
      ),
      /inlines patch-missing\.py, but images\/ does not contain it/u,
    ],
  ])("refuses %s", (_, dockerfile, message) => {
    const { generate } = addInlinedProvider(dockerfile);

    expect(generate).toThrow(message);
  });

  it("refuses a patch that holds the delimiter line, which would end the body early", () => {
    const { generate } = addInlinedProvider(
      marked(),
      `${PATCH}ADS_SYNC_INLINE_EOF\n`
    );

    expect(generate).toThrow(/contains the line ADS_SYNC_INLINE_EOF/u);
  });

  it("refuses a patch with no final newline, whose bytes a body cannot carry", () => {
    const { generate } = addInlinedProvider(marked(), "print('x')");

    expect(generate).toThrow(/does not end with a newline/u);
  });

  it("keeps every byte of a body, comment and blank lines included", () => {
    expect(
      renderInlinedFiles("Dockerfile.x", marked(), () => PATCH).split(
        "COPY <<'ADS_SYNC_INLINE_EOF' /app/patch-synthetic.py\n"
      )[1]
    ).toBe(`${PATCH}ADS_SYNC_INLINE_EOF\nUSER airbyte\n`);
  });
});

describe("Dockerfile build inputs", () => {
  it("skips a here-document's word and its body", () => {
    expect(
      buildInputs(
        "FROM a@sha256:0\nCOPY <<'EOF' /app/inline.py\nCOPY body.py /x\nEOF\nRUN <<EOF\nADD body.sh /y\nEOF\nCOPY real.py /app/real.py\n"
      )
    ).toStrictEqual(["real.py"]);
  });

  it("skips a comment line, even one that reads like a here-document", () => {
    expect(
      buildInputs(
        "FROM a@sha256:0\n# COPY <<'EOF' /app/x\nCOPY real.py /app/real.py\n"
      )
    ).toStrictEqual(["real.py"]);
  });

  it("refuses a here-document with no closing line instead of hiding what follows", () => {
    expect(() =>
      buildInputs(
        "FROM a@sha256:0\nCOPY <<'EOF' /app/x\nbody\nCOPY real.py /app/\n"
      )
    ).toThrow(/here-document <<EOF opened on line 2 has no closing EOF line/u);
  });

  it("closes a tab-stripping here-document at a tab-indented delimiter", () => {
    expect(
      buildInputs(
        "FROM a@sha256:0\nRUN <<-EOF\n\tCOPY body.py /x\n\tEOF\nCOPY real.py /app/\n"
      )
    ).toStrictEqual(["real.py"]);
  });
});

describe("the ignore file a Wrangler build reads", () => {
  afterEach(removeTempDirs);

  it("decides by the last matching pattern, parents included", () => {
    const excludes = ignoreExcludes(
      "# comment\n**\n!keep.py\n!dir\ndir/drop.py\n"
    );

    expect(excludes("keep.py")).toBeFalsy();
    expect(excludes("other.py")).toBeTruthy();
    expect(excludes("dir/kept.py")).toBeFalsy();
    expect(excludes("dir/drop.py")).toBeTruthy();
    expect(ignoreExcludes("")("anything.py")).toBeFalsy();
    expect(ignoreExcludes("*.py\n")("a.py")).toBeTruthy();
    expect(ignoreExcludes("*.py\n")("dir/a.py")).toBeFalsy();
  });

  it("refuses a pattern it cannot read rather than guessing", () => {
    for (const pattern of ["[ab].py", "a].py", "a\\.py"]) {
      expect(() => ignoreExcludes(`${pattern}\n`)).toThrow(
        /character class or escape/u
      );
    }
  });

  /** A deployment whose wrangler.jsonc builds one Dockerfile from images/. */
  function wranglerDeployment(dockerfile: string, extra: object = {}) {
    const copy = fixtureDeployment();
    writeFileSync(path.join(copy.root, "images", "Dockerfile.x"), dockerfile);
    const wrangler = `// a comment\n${JSON.stringify({
      containers: [
        { class_name: "X", image: "./images/Dockerfile.x", ...extra },
        { class_name: "Pulled", image: "registry.example.com/x:1" },
      ],
    })}\n`;
    return wranglerBuildProblems(wrangler, copy.access.read);
  }

  it("passes a Dockerfile whose context inputs the shared file allows", () => {
    expect(
      wranglerDeployment(
        "FROM a@sha256:0\nCOPY airbyte-source-server.py /app/\nCOPY <<'EOF' /app/p.py\nx\nEOF\n"
      )
    ).toStrictEqual([]);
  });

  it("fails a COPY source the shared file excludes, whatever its own ignore file says", () => {
    const copy = fixtureDeployment();
    const images = path.join(copy.root, "images");
    writeFileSync(
      path.join(images, "Dockerfile.x"),
      "FROM a@sha256:0\nCOPY patch-x.py /app/patch-x.py\n"
    );
    writeFileSync(path.join(images, "patch-x.py"), "x\n");
    // A `-f <file>` build would read this; Wrangler's stdin build does not.
    writeFileSync(
      path.join(images, "Dockerfile.x.dockerignore"),
      "**\n!Dockerfile.x\n!patch-x.py\n"
    );

    expect(
      wranglerBuildProblems(
        '{"containers": [{"image": "./images/Dockerfile.x"}]}',
        copy.access.read
      )
    ).toStrictEqual([
      './images/Dockerfile.x: images/.dockerignore excludes patch-x.py, so wrangler deploy cannot build it; carry it in the Dockerfile with "# ads-sync-inline: patch-x.py" or use a file the shared ignore file allows',
    ]);
  });

  it("reads the ignore file of an explicit build context", () => {
    const copy = fixtureDeployment();
    writeFileSync(
      path.join(copy.root, "images", "Dockerfile.x"),
      "FROM a@sha256:0\nCOPY images/airbyte-source-server.py /app/\n"
    );
    writeFileSync(path.join(copy.root, ".dockerignore"), "images\n");

    expect(
      wranglerBuildProblems(
        '{"containers": [{"image": "./images/Dockerfile.x", "image_build_context": "."}]}',
        copy.access.read
      )
    ).toStrictEqual([
      './images/Dockerfile.x: ./.dockerignore excludes images/airbyte-source-server.py, so wrangler deploy cannot build it; carry it in the Dockerfile with "# ads-sync-inline: images/airbyte-source-server.py" or use a file the shared ignore file allows',
    ]);
  });

  it("names a Dockerfile wrangler.jsonc names but the deployment lacks", () => {
    const copy = fixtureDeployment();

    expect(
      wranglerBuildProblems(
        '{"containers": [{"image": "./images/Dockerfile.gone"}]}',
        copy.access.read
      )
    ).toStrictEqual([
      "./images/Dockerfile.gone: wrangler.jsonc names it, but it does not exist",
    ]);
  });

  it("checks a Dockerfile path with no leading ./, as Wrangler builds any existing file", () => {
    const copy = fixtureDeployment();
    writeFileSync(
      path.join(copy.root, "images", "Dockerfile.x"),
      "FROM a@sha256:0\nCOPY patch-x.py /app/\n"
    );

    expect(
      wranglerBuildProblems(
        '{"containers": [{"image": "images/Dockerfile.x"}]}',
        copy.access.read
      )
    ).toStrictEqual([
      'images/Dockerfile.x: images/.dockerignore excludes patch-x.py, so wrangler deploy cannot build it; carry it in the Dockerfile with "# ads-sync-inline: patch-x.py" or use a file the shared ignore file allows',
    ]);
  });

  it("names a value that is neither an existing file nor a tagged registry image", () => {
    const copy = fixtureDeployment();

    expect(
      wranglerBuildProblems(
        '{"containers": [{"image": "images/Dockerfile.gone"}, {"image": "registry.example.com/x:1"}]}',
        copy.access.read
      )
    ).toStrictEqual([
      "images/Dockerfile.gone: wrangler.jsonc names it, but it does not exist",
    ]);
  });

  it("names a Dockerfile whose here-document never closes", () => {
    expect(
      wranglerDeployment("FROM a@sha256:0\nCOPY <<'EOF' /app/p.py\nx\n")
    ).toStrictEqual([
      "./images/Dockerfile.x: here-document <<EOF opened on line 2 has no closing EOF line",
    ]);
  });

  it("refuses a pattern source it cannot hold to the ignore file", () => {
    expect(
      wranglerDeployment("FROM a@sha256:0\nCOPY *.py /app/\n")
    ).toStrictEqual([
      "./images/Dockerfile.x: COPY/ADD source *.py is a pattern this check cannot hold to images/.dockerignore",
    ]);
  });
});
