/**
 * Generates the Reference Deployment's Cloudflare files from its Provider Set
 * (ADR 0070 decision 7).
 *
 * From `provider-set.ts`, the package's Provider Manifests and the committed
 * Migration Ledger, it writes:
 *
 * - the `containers`, `durable_objects.bindings` and `migrations` arrays of
 *   `wrangler.jsonc` (everything else in that file stays hand-written);
 * - `src/containers.ts`, `src/container-pins.ts`, one Container class file
 *   per set entry, and the container export statement in `src/worker.ts`;
 * - `images/build-images.sh`, whose image list covers every Dockerfile any
 *   manifest in the package names, plus the destination Dockerfiles;
 * - `images/<Dockerfile>.dockerignore` for every Dockerfile the frozen shared
 *   `images/.dockerignore` does not list;
 * - the body of every here-document a Dockerfile marks with
 *   `# ads-sync-inline: <file>`, written from that file in `images/`.
 *
 * The ledger is append-only. A required class that is not in it gets exactly
 * one new `v<n+1>` migration. A ledger class the set no longer requires is
 * refused, because removal needs a `deleted_classes` migration this ADR does
 * not design.
 *
 * `generateDeploymentFiles` is pure: it reads through the functions it is
 * given and returns the file map, so the drift test and the CLI run the same
 * code. Usage, from `packages/marketing-sync/deploy`:
 *
 *   pnpm generate            # write the generated files
 *   pnpm generate -- --check # exit 1 and name each file that would change
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  providerCloudflareNames,
  providerManifests,
  resolveProviderSet,
} from "@patronage/marketing-sync/providers";
import type {
  ProviderSet,
  ResolvedProviderSetEntry,
} from "@patronage/marketing-sync/providers";

import {
  CONTAINER_EXPORT,
  CONTAINERS_FILE,
  findArraySpan,
  PINS_FILE,
  WORKER,
  WRANGLER,
  WRANGLER_BINDINGS,
  WRANGLER_CONTAINERS,
  WRANGLER_MIGRATIONS,
} from "./generated-spans.ts";

export { findArraySpan } from "./generated-spans.ts";

/** The manifest facts the generator reads. */
export interface GeneratorManifest {
  readonly id: string;
  readonly runner: {
    readonly dockerfile: string;
    readonly imageVariants?: Readonly<Record<string, string>>;
  };
}

/** A container the deployment runs that is not a provider. */
export interface FixedContainer {
  readonly bindingName: string;
  readonly classFile: string;
  readonly className: string;
  readonly dockerfile: string;
  readonly imageVariants?: Readonly<Record<string, string>>;
  /** The container kind whose package image pin this container reports. */
  readonly kind?: "destination";
}

/** The deployment-fixed entries `provider-set.ts` declares beside the set. */
export interface DeploymentFixed {
  readonly containerSettings: {
    readonly instance_type: string;
    readonly max_instances: number;
  };
  readonly containers: readonly FixedContainer[];
  readonly durableObjects: readonly {
    readonly bindingName: string;
    readonly className: string;
  }[];
}

export interface GeneratorInput {
  /** The resolved Provider Set, in set order. */
  readonly entries: readonly ResolvedProviderSetEntry<string>[];
  readonly fixed: DeploymentFixed;
  /** File names in a directory relative to the deployment root. */
  readonly list: (directory: string) => readonly string[];
  /** The package registry, sorted by provider id. */
  readonly manifests: readonly GeneratorManifest[];
  /** A file's text, relative to the deployment root, or undefined. */
  readonly read: (file: string) => string | undefined;
}

export interface LedgerMigration {
  readonly new_classes?: readonly string[];
  readonly new_sqlite_classes?: readonly string[];
  readonly tag: string;
}

export interface GeneratedDeployment {
  /** The migration the run appended to the ledger, if any. */
  readonly appended?: LedgerMigration;
  /** Generated text per file; `null` means the file must not exist. */
  readonly files: ReadonlyMap<string, string | null>;
}

/** A refusal the generator explains instead of writing anything. */
export class DeploymentGenerationError extends Error {
  override name = "DeploymentGenerationError";
}

const IMAGES = "images";
const SHARED_IGNORE = `${IMAGES}/.dockerignore`;
const PRINT_WIDTH = 80;
const SOURCE_CLASS_FILE = /^airbyte-[a-z0-9-]+-source-container\.ts$/u;

/**
 * The shared ignore file, frozen at the entries today's six images build with
 * (ADR 0070 decision 7). Alchemy hashes a build context together with the
 * ignore file it selects, so this file never grows: a new Dockerfile gets its
 * own `<Dockerfile>.dockerignore` instead, and no existing image's hash moves.
 */
export const FROZEN_SHARED_DOCKERIGNORE = `# Keep this allowlist aligned with every Dockerfile COPY/ADD input; otherwise
# a context memo can produce a stable tag for a changed build context.
**
!.dockerignore
!Dockerfile
!Dockerfile.gsc
!Dockerfile.gsc.access-token
!Dockerfile.meta
!Dockerfile.postgres
!Dockerfile.postgres.preprovisioned
!airbyte-source-server.py
!patch-gsc-manifest-auth.py
!patch-postgres-preprovisioned-schema.py
!pin-postgres-java-cacerts.sh
`;

/** The names the frozen shared ignore file allowlists. */
export const allowlistOf = (ignoreFile: string) =>
  new Set(
    ignoreFile
      .split("\n")
      .filter((line) => line.startsWith("!"))
      .map((line) => line.slice(1).trim())
  );

const frozenAllowlist = allowlistOf(FROZEN_SHARED_DOCKERIGNORE);

/** Code-point order, so output does not depend on the host locale. */
const byText = (left: string, right: string) => {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

// ---------------------------------------------------------------------------
// the deployment model

interface ContainerUnit {
  readonly bindingName: string;
  readonly classFile: string;
  readonly className: string;
  readonly dockerfile: string;
  /** The `ContainerKind` it is bound for, when it is one. */
  readonly kind?: string;
  /** True for a source the set names; its class file is generated. */
  readonly source: boolean;
}

const sourceUnits = (
  entries: readonly ResolvedProviderSetEntry<string>[]
): ContainerUnit[] =>
  entries.map(({ dockerfile, provider }) => {
    const names = providerCloudflareNames(provider);
    return {
      bindingName: names.bindingName,
      classFile: names.containerClassFile,
      className: names.containerClassName,
      dockerfile,
      kind: provider,
      source: true,
    };
  });

const fixedUnits = (fixed: DeploymentFixed): ContainerUnit[] =>
  fixed.containers.map((container) => ({
    bindingName: container.bindingName,
    classFile: container.classFile,
    className: container.className,
    dockerfile: container.dockerfile,
    kind: container.kind,
    source: false,
  }));

/** Every class the deployment's ledger must hold, in set order. */
const requiredClasses = (
  units: readonly ContainerUnit[],
  fixed: DeploymentFixed
) => [
  ...units.map(({ className }) => className),
  ...fixed.durableObjects.map(({ className }) => className),
];

// ---------------------------------------------------------------------------
// wrangler.jsonc

/** Drops comments and trailing commas so `JSON.parse` reads JSONC. */
const jsoncValue = (text: string): unknown => {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') {
        end += text[end] === "\\" ? 2 : 1;
      }
      out += text.slice(i, end + 1);
      i = end + 1;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return JSON.parse(out.replaceAll(/,(?<tail>\s*[}\]])/gu, "$<tail>"));
};

const requireSpan = (text: string, keyPath: readonly string[]) => {
  const span = findArraySpan(text, keyPath);
  if (!span) {
    throw new DeploymentGenerationError(
      `${WRANGLER} has no ${keyPath.join(".")} array to generate`
    );
  }
  return span;
};

/** The classes one migration creates. */
const migrationClasses = (migration: LedgerMigration) => [
  ...(migration.new_sqlite_classes ?? []),
  ...(migration.new_classes ?? []),
];

/** Reads the committed ledger and refuses a tag out of `v1..vN` sequence. */
export function readLedger(wrangler: string): LedgerMigration[] {
  const span = requireSpan(wrangler, WRANGLER_MIGRATIONS);
  const value = jsoncValue(wrangler.slice(span.start, span.end + 1));
  if (!Array.isArray(value)) {
    throw new DeploymentGenerationError(`${WRANGLER} migrations is not a list`);
  }
  return value.map((entry: unknown, index) => {
    const migration = entry as LedgerMigration;
    const expected = `v${index + 1}`;
    if (typeof migration?.tag !== "string" || migration.tag !== expected) {
      throw new DeploymentGenerationError(
        `${WRANGLER} migration ${index + 1} is tagged ${String(migration?.tag)}; the Migration Ledger must run v1, v2, … in sequence, so it expected ${expected}`
      );
    }
    return migration;
  });
}

/**
 * Applies decision 7's ledger steps: refuse a ledger class the deployment no
 * longer requires, and append one migration for the required classes the
 * ledger does not hold yet.
 */
export function appendToLedger(
  ledger: readonly LedgerMigration[],
  required: readonly string[]
): LedgerMigration | undefined {
  const requiredSet = new Set(required);
  for (const migration of ledger) {
    for (const className of migrationClasses(migration)) {
      if (!requiredSet.has(className)) {
        throw new DeploymentGenerationError(
          `${className} was created by migration ${migration.tag}, but the Provider Set no longer requires it. Removing a provider from a set needs a deleted_classes migration, which ADR 0070 does not design, so the generator refuses to drop the class. Put the provider back in provider-set.ts.`
        );
      }
    }
  }
  const migrated = new Set(ledger.flatMap(migrationClasses));
  const missing = required.filter((className) => !migrated.has(className));
  if (missing.length === 0) {
    return undefined;
  }
  return { new_sqlite_classes: missing, tag: `v${ledger.length + 1}` };
}

const jsonString = (value: string) => JSON.stringify(value);

/** A string list on one line when it fits, else one item per line. */
const renderStringList = (
  indent: string,
  key: string,
  values: readonly string[]
) => {
  const inline = `${indent}${jsonString(key)}: [${values.map(jsonString).join(", ")}],`;
  if (inline.length <= PRINT_WIDTH) {
    return inline;
  }
  return [
    `${indent}${jsonString(key)}: [`,
    ...values.map((value) => `${indent}  ${jsonString(value)},`),
    `${indent}],`,
  ].join("\n");
};

const renderObjects = (
  indent: string,
  objects: readonly (readonly [string, string | number][])[]
) => {
  const item = `${indent}  `;
  const field = `${indent}    `;
  return [
    "[",
    ...objects.flatMap((fields) => [
      `${item}{`,
      ...fields.map(
        ([key, value]) =>
          `${field}${jsonString(key)}: ${JSON.stringify(value)},`
      ),
      `${item}},`,
    ]),
    `${indent}]`,
  ].join("\n");
};

const renderMigration = (indent: string, migration: LedgerMigration) =>
  [
    `${indent}  {`,
    `${indent}    "tag": ${jsonString(migration.tag)},`,
    renderStringList(
      `${indent}    `,
      "new_sqlite_classes",
      migration.new_sqlite_classes ?? []
    ),
    `${indent}  },`,
  ].join("\n");

/** Replaces spans from the end so earlier indexes stay valid. */
const splice = (
  text: string,
  edits: readonly { end: number; start: number; value: string }[]
) => {
  let out = text;
  for (const edit of edits.toSorted(
    (left, right) => right.start - left.start
  )) {
    out = `${out.slice(0, edit.start)}${edit.value}${out.slice(edit.end)}`;
  }
  return out;
};

function renderWrangler(
  wrangler: string,
  units: readonly ContainerUnit[],
  fixed: DeploymentFixed,
  appended: LedgerMigration | undefined
) {
  const containers = requireSpan(wrangler, WRANGLER_CONTAINERS);
  const bindings = requireSpan(wrangler, WRANGLER_BINDINGS);
  const migrations = requireSpan(wrangler, WRANGLER_MIGRATIONS);
  const { instance_type, max_instances } = fixed.containerSettings;
  const edits = [
    {
      end: containers.end + 1,
      start: containers.start,
      value: renderObjects(
        containers.indent,
        units.map((unit) => [
          ["class_name", unit.className],
          ["image", `./${IMAGES}/${unit.dockerfile}`],
          ["instance_type", instance_type],
          ["max_instances", max_instances],
        ])
      ),
    },
    {
      end: bindings.end + 1,
      start: bindings.start,
      value: renderObjects(bindings.indent, [
        ...fixed.durableObjects.map(
          ({ bindingName, className }): [string, string][] => [
            ["name", bindingName],
            ["class_name", className],
          ]
        ),
        ...units.map((unit): [string, string][] => [
          ["name", unit.bindingName],
          ["class_name", unit.className],
        ]),
      ]),
    },
  ];
  if (appended) {
    const lineStart = wrangler.lastIndexOf("\n", migrations.end) + 1;
    const empty =
      wrangler.slice(migrations.start + 1, migrations.end).trim() === "";
    edits.push(
      empty
        ? {
            end: migrations.end + 1,
            start: migrations.start,
            value: `[\n${renderMigration(migrations.indent, appended)}\n${migrations.indent}]`,
          }
        : {
            end: lineStart,
            start: lineStart,
            value: `${renderMigration(migrations.indent, appended)}\n`,
          }
    );
  }
  return splice(wrangler, edits);
}

// ---------------------------------------------------------------------------
// TypeScript sources

const CONTAINER_CLASS = (
  className: string
) => `import { Container } from "@cloudflare/containers";

export class ${className} extends Container {
  override defaultPort = 8080;
  override sleepAfter = "2m";
}
`;

const specifierOf = (classFile: string) =>
  `./${classFile.replace(/\.ts$/u, ".js")}`;

/** One import or export line; the formatter keeps one name on one line. */
const namedLine = (keyword: string, name: string, specifier: string) =>
  `${keyword} { ${name} } from "${specifier}";`;

const bindingLine = (unit: ContainerUnit) =>
  `  ${unit.bindingName}?: DurableObjectNamespace<${unit.className}>;`;

function renderContainers(units: readonly ContainerUnit[]) {
  const byFile = units.toSorted((left, right) =>
    byText(left.classFile, right.classFile)
  );
  const byBinding = units.toSorted((left, right) =>
    byText(left.bindingName, right.bindingName)
  );
  return `/**
 * Cloudflare Container classes and the seam's container dependency for the
 * Reference Deployment.
 *
 * Generated from \`provider-set.ts\` by \`scripts/generate-deployment-files.ts\`;
 * do not edit by hand. Each set entry has one Container class bound by name in
 * \`wrangler.jsonc\`. The image pins come from the package; the wrapper
 * version pin is the reference deployment's exact-match expectation.
 */
import { getContainer } from "@cloudflare/containers";
import type { Container } from "@cloudflare/containers";
import type {
  ConnectorContainerHandle,
  ContainerKind,
  QualifiedRunDependencies,
} from "@patronage/marketing-sync/run";

${byFile.map((unit) => namedLine("import type", unit.className, specifierOf(unit.classFile))).join("\n")}
import { CONTAINER_BINDINGS, containerImagePins } from "./container-pins.js";

${byFile.map((unit) => namedLine("export", unit.className, specifierOf(unit.classFile))).join("\n")}

export interface ContainerBindings {
${byBinding.map(bindingLine).join("\n")}
}

/** Container dependency for \`createQualifiedRunAdapter\`. */
export function connectorContainers(
  env: ContainerBindings
): QualifiedRunDependencies["containers"] {
  return {
    destination: (containerId) =>
      containerHandle(env, bindingFor("destination"), containerId),
    pins: containerImagePins,
    source: (provider, containerId) =>
      containerHandle(env, bindingFor(provider), containerId),
  };
}

/** A provider outside the Provider Set has no binding in this deployment. */
function bindingFor(kind: ContainerKind) {
  const binding = CONTAINER_BINDINGS[kind];
  if (binding === undefined) {
    throw new Error(\`\${kind} is not enabled in this deployment\`);
  }
  return binding;
}

function containerHandle(
  env: ContainerBindings,
  bindingName: string,
  containerId: string
): ConnectorContainerHandle {
  const namespace = (
    env as Partial<Record<string, DurableObjectNamespace<Container>>>
  )[bindingName];
  if (!namespace) {
    throw new Error(\`Missing container binding \${bindingName}\`);
  }
  return getContainer(namespace, containerId);
}
`;
}

/** A property key, quoted only when it is not an identifier. */
const propertyKey = (key: string) =>
  /^[A-Za-z_$][\w$]*$/u.test(key) ? key : jsonString(key);

function renderPins(
  units: readonly ContainerUnit[],
  manifests: readonly GeneratorManifest[],
  fixed: DeploymentFixed
) {
  const bound = units
    .filter(
      (unit): unit is ContainerUnit & { kind: string } =>
        unit.kind !== undefined
    )
    .toSorted((left, right) => byText(left.kind, right.kind));
  const pinned = [
    ...fixed.containers.flatMap(({ kind }) => (kind ? [kind] : [])),
    ...manifests.map(({ id }) => id),
  ].toSorted(byText);
  const pinValue = (kind: string) => {
    const read = `supportedImageVersions.${kind}`;
    const line = `    connectorImage: ${read},`;
    return line.length <= PRINT_WIDTH
      ? line
      : `    connectorImage:\n      ${read},`;
  };
  return `/**
 * Exact image and wrapper pins the Reference Deployment expects each running
 * container to report on \`/metadata\`, keyed by container kind, plus the
 * Durable Object binding names in \`wrangler.jsonc\`.
 *
 * Generated from \`provider-set.ts\` by \`scripts/generate-deployment-files.ts\`;
 * do not edit by hand. Bindings cover the set entries and the destination.
 * Pins cover every container kind the package names, because the Qualified
 * Run seam takes one pin per kind; a kind with no binding never runs here.
 */
import { supportedImageVersions } from "@patronage/marketing-sync";
import type {
  ContainerImagePin,
  ContainerKind,
} from "@patronage/marketing-sync/run";

/** Wrapper contract version the images in \`../images\` report on \`/metadata\`. */
export const WRAPPER_VERSION = "ads-sync-wrapper-v0.6";

export const CONTAINER_BINDINGS: Readonly<
  Partial<Record<ContainerKind, string>>
> = {
${bound.map((unit) => `  ${propertyKey(unit.kind)}: ${jsonString(unit.bindingName)},`).join("\n")}
};

export const containerImagePins: Readonly<
  Record<ContainerKind, ContainerImagePin>
> = {
${pinned
  .map(
    (kind) => `  ${propertyKey(kind)}: {
${pinValue(kind)}
    wrapperVersion: WRAPPER_VERSION,
  },`
  )
  .join("\n")}
};
`;
}

function renderWorkerExports(worker: string, units: readonly ContainerUnit[]) {
  const matches = [...worker.matchAll(CONTAINER_EXPORT)];
  if (matches.length !== 1 || matches[0]?.index === undefined) {
    throw new DeploymentGenerationError(
      `${WORKER} must hold exactly one \`export { … } from "./containers.js";\` statement for the generator to write (found ${matches.length})`
    );
  }
  const [match] = matches;
  const names = units.map(({ className }) => className).toSorted(byText);
  const single = `export { ${names.join(", ")} } from "./containers.js";`;
  const statement =
    single.length <= PRINT_WIDTH
      ? `${single}\n`
      : `export {\n${names.map((name) => `  ${name},\n`).join("")}} from "./containers.js";\n`;
  return `${worker.slice(0, match.index)}${statement}${worker.slice(match.index + match[0].length)}`;
}

// ---------------------------------------------------------------------------
// images

interface BuildImage {
  readonly dockerfile: string;
  readonly name: string;
  /** A build variant: built by name, never by default. */
  readonly variant: boolean;
}

/**
 * The build-script name of a Dockerfile: its suffix with dots turned to
 * dashes (`Dockerfile.gsc.access-token` is `gsc-access-token`), or, for a
 * bare `Dockerfile`, the kebab-cased provider id (`google-ads`).
 */
export function buildImageName(dockerfile: string, owner: string) {
  if (dockerfile === "Dockerfile") {
    return owner.replaceAll("_", "-");
  }
  if (!dockerfile.startsWith("Dockerfile.")) {
    throw new DeploymentGenerationError(
      `${owner} names ${dockerfile}; an image Dockerfile is named Dockerfile or Dockerfile.<name>`
    );
  }
  return dockerfile.slice("Dockerfile.".length).replaceAll(".", "-");
}

/** Every Dockerfile the package registry and the fixed containers name. */
function buildImages(
  manifests: readonly GeneratorManifest[],
  fixed: DeploymentFixed
): BuildImage[] {
  const owners = [
    ...manifests.map(({ id, runner }) => ({
      dockerfile: runner.dockerfile,
      owner: id,
      variants: runner.imageVariants ?? {},
    })),
    ...fixed.containers.map((container) => ({
      dockerfile: container.dockerfile,
      owner: container.kind ?? container.className,
      variants: container.imageVariants ?? {},
    })),
  ];
  const images = owners.flatMap(({ dockerfile, owner, variants }) => [
    { dockerfile, name: buildImageName(dockerfile, owner), variant: false },
    ...Object.values(variants).map((variant) => ({
      dockerfile: variant,
      name: buildImageName(variant, owner),
      variant: true,
    })),
  ]);
  const seen = new Map<string, string>();
  for (const image of images) {
    const previous = seen.get(image.name);
    if (previous !== undefined && previous !== image.dockerfile) {
      throw new DeploymentGenerationError(
        `${previous} and ${image.dockerfile} both build the image name ${image.name}`
      );
    }
    seen.set(image.name, image.dockerfile);
  }
  return images.filter(
    (image, index) =>
      images.findIndex(({ dockerfile }) => dockerfile === image.dockerfile) ===
      index
  );
}

/** Words after a prefix, wrapped at the print width. */
const wrapWords = (
  first: string,
  continuation: string,
  words: readonly string[],
  lineEnd = ""
) => {
  const lines: string[] = [];
  let line = first;
  for (const word of words) {
    const candidate = line === first ? `${line}${word}` : `${line} ${word}`;
    if (candidate.length + lineEnd.length > PRINT_WIDTH && line !== first) {
      lines.push(`${line}${lineEnd}`);
      line = `${continuation}${word}`;
    } else {
      line = candidate;
    }
  }
  lines.push(line);
  return lines;
};

function renderBuildScript(images: readonly BuildImage[]) {
  const names = images.map(({ name }) => name);
  const defaults = images
    .filter(({ variant }) => !variant)
    .map(({ name }) => name);
  const subset = wrapWords(
    "#   IMAGES           optional; space-separated subset of: ",
    "#                    ",
    names
  );
  const last = subset.length - 1;
  subset[last] = `${subset[last]}.`;
  const dockerfileCases = images
    .map(({ dockerfile, name }) => `    ${name}) echo "${dockerfile}" ;;`)
    .join("\n");
  const grepLines = wrapWords(
    "grep -h '^FROM ' ",
    "  ",
    images.map(({ dockerfile }) => dockerfile),
    " \\"
  ).join("\n");
  return `#!/usr/bin/env bash
# Build every Ads Sync connector image from this directory.
#
# Generated by ../scripts/generate-deployment-files.ts from the Provider
# Manifests; edit the template there, not this file.
#
# Usage:
#   IMAGE_REGISTRY=registry.example.com/ads-sync bash build-images.sh          # build + load locally
#   IMAGE_REGISTRY=registry.example.com/ads-sync bash build-images.sh --push   # build + push to your registry
#
# Environment:
#   IMAGE_REGISTRY   required; repository prefix in the consumer's own registry
#   IMAGE_TAG        optional; default "0.4.0"
#   IMAGE_PLATFORM   optional; default "linux/amd64" (Cloudflare Containers)
#   GSC_AUTH_MODE    optional; refresh_token (default) or access_token. Applies
#                    to the "gsc" image only.
#   POSTGRES_SCHEMA_MODE optional; airbyte_owned (default) or preprovisioned.
#                    Applies to the "postgres" image only.
#   MICROSOFT_ADS_ENVIRONMENT optional; production (default) or sandbox.
#                    Applies to the "microsoft-ads" image only.
${subset.join("\n")}
#                    Default omits the build-argument-free hosted variants;
#                    build them to reproduce the shared runtime images. They
#                    take no mode arguments by design.
#
# Nothing in this repository publishes a built image. The consumer runs this
# script and pushes into a registry they own.
set -euo pipefail

cd "$(dirname "$0")"

: "\${IMAGE_REGISTRY:?IMAGE_REGISTRY is required (example: registry.example.com/ads-sync)}"
IMAGE_TAG="\${IMAGE_TAG:-0.4.0}"
IMAGE_PLATFORM="\${IMAGE_PLATFORM:-linux/amd64}"
GSC_AUTH_MODE="\${GSC_AUTH_MODE:-refresh_token}"
POSTGRES_SCHEMA_MODE="\${POSTGRES_SCHEMA_MODE:-airbyte_owned}"
MICROSOFT_ADS_ENVIRONMENT="\${MICROSOFT_ADS_ENVIRONMENT:-production}"
IMAGES="\${IMAGES:-${defaults.join(" ")}}"

output_flag="--load"
if [ "\${1:-}" = "--push" ]; then
  output_flag="--push"
elif [ -n "\${1:-}" ]; then
  echo "unknown argument: $1 (only --push is accepted)" >&2
  exit 2
fi

dockerfile_for() {
  case "$1" in
${dockerfileCases}
    *) echo "unknown image: $1" >&2; exit 2 ;;
  esac
}

# Each mode argument reaches only the image that declares it. Passing a mode
# to either hosted variant would override the very default that makes it
# build-argument-free, which is the whole reason it exists.
build_args_for() {
  case "$1" in
    gsc) echo "--build-arg GSC_AUTH_MODE=\${GSC_AUTH_MODE}" ;;
    postgres) echo "--build-arg POSTGRES_SCHEMA_MODE=\${POSTGRES_SCHEMA_MODE}" ;;
    microsoft-ads) echo "--build-arg MICROSOFT_ADS_ENVIRONMENT=\${MICROSOFT_ADS_ENVIRONMENT}" ;;
    *) echo "" ;;
  esac
}

for image in $IMAGES; do
  dockerfile="$(dockerfile_for "$image")"
  tag="\${IMAGE_REGISTRY}/ads-sync-\${image}:\${IMAGE_TAG}"
  echo "==> building \${tag} from \${dockerfile} (\${IMAGE_PLATFORM})"
  # shellcheck disable=SC2046 # word splitting is how the optional arg is passed
  docker buildx build \\
    --platform "$IMAGE_PLATFORM" \\
    --file "$dockerfile" \\
    $(build_args_for "$image") \\
    --tag "$tag" \\
    "$output_flag" \\
    .
done

echo "==> base image digests pinned in this directory"
${grepLines}
`;
}

/** A BuildKit here-document word: `<<EOF`, `<<-EOF`, `<<'EOF'` or `<<"EOF"`. */
const HEREDOC_WORD =
  /^<<(?<strip>-?)(?<quote>['"]?)(?<delimiter>[A-Za-z_]\w*)\k<quote>$/u;

const heredocOf = (word: string) => {
  const groups = HEREDOC_WORD.exec(word)?.groups;
  return groups?.delimiter === undefined
    ? undefined
    : {
        delimiter: groups.delimiter,
        quoted: groups.quote !== "",
        strip: groups.strip === "-",
      };
};

/** The index of the line that closes a here-document opened before `from`. */
const heredocEnd = (
  lines: readonly string[],
  from: number,
  heredoc: { delimiter: string; strip: boolean }
) =>
  lines.findIndex(
    (line, index) =>
      index >= from &&
      (heredoc.strip ? line.replace(/^\t+/u, "") : line) === heredoc.delimiter
  );

/**
 * The local `COPY` and `ADD` sources a Dockerfile names. A here-document is
 * not a build-context file: its word is skipped, and so is its body. A
 * comment line is skipped. A here-document with no closing line is refused
 * rather than read as swallowing the rest of the file, which would hide every
 * later source from the checks that read them.
 */
export function buildInputs(dockerfile: string): string[] {
  const sources: string[] = [];
  const lines = dockerfile.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index] ?? "").trim();
    index += 1;
    if (line.startsWith("#")) {
      continue;
    }
    const words = line.split(/\s+/u);
    const heredocs = words.flatMap((word) => heredocOf(word) ?? []);
    for (const heredoc of heredocs) {
      const end = heredocEnd(lines, index, heredoc);
      if (end === -1) {
        throw new DeploymentGenerationError(
          `here-document <<${heredoc.delimiter} opened on line ${index} has no closing ${heredoc.delimiter} line`
        );
      }
      index = end + 1;
    }
    const [instruction = "", ...rest] = words;
    if (!/^(?:COPY|ADD)$/iu.test(instruction)) {
      continue;
    }
    if (rest.some((word) => word.startsWith("--from="))) {
      continue;
    }
    const paths = rest.filter((word) => !word.startsWith("--"));
    for (const source of paths.slice(0, -1)) {
      if (heredocOf(source) === undefined && !/^[a-z]+:\/\//iu.test(source)) {
        sources.push(source);
      }
    }
  }
  return [...new Set(sources)];
}

const INLINE_MARKER = /^# ads-sync-inline: (?<file>\S+)$/u;

/**
 * A Dockerfile with every marked here-document's body written from its file.
 *
 * Wrangler pipes a Dockerfile to `docker build -f -`, so BuildKit applies the
 * frozen shared `.dockerignore` to its context, and a context file that file
 * does not list is not there (ADR 0070, 2026-11-30 amendment). A build patch
 * therefore travels inside the Dockerfile:
 *
 *   # ads-sync-inline: patch-example.py
 *   COPY <<'ADS_SYNC_INLINE_EOF' /app/patch-example.py
 *   ADS_SYNC_INLINE_EOF
 *
 * The file in `images/` stays the one hand-kept copy, so its tests run the
 * same bytes the image does; this writes the body between the two lines.
 */
export function renderInlinedFiles(
  name: string,
  dockerfile: string,
  readImage: (file: string) => string | undefined
): string {
  const lines = dockerfile.split("\n");
  const output: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    output.push(line);
    index += 1;
    const file = INLINE_MARKER.exec(line)?.groups?.file;
    if (file === undefined) {
      continue;
    }
    const copy = lines[index] ?? "";
    const words = copy.trim().split(/\s+/u);
    const heredocs = words.flatMap((word) => heredocOf(word) ?? []);
    const [heredoc] = heredocs;
    if (words[0] !== "COPY" || heredocs.length !== 1 || !heredoc) {
      throw new DeploymentGenerationError(
        `${name}: "# ads-sync-inline: ${file}" must be followed by a COPY with one here-document`
      );
    }
    if (!heredoc.quoted || heredoc.strip) {
      throw new DeploymentGenerationError(
        `${name}: the here-document for ${file} must use a quoted delimiter and no "-", so BuildKit copies its bytes unexpanded`
      );
    }
    const end = heredocEnd(lines, index + 1, heredoc);
    if (end === -1) {
      throw new DeploymentGenerationError(
        `${name}: the here-document for ${file} has no ${heredoc.delimiter} line`
      );
    }
    const text = readImage(file);
    if (text === undefined) {
      throw new DeploymentGenerationError(
        `${name} inlines ${file}, but ${IMAGES}/ does not contain it`
      );
    }
    if (text !== "" && !text.endsWith("\n")) {
      throw new DeploymentGenerationError(
        `${file} does not end with a newline, so a here-document cannot carry its exact bytes`
      );
    }
    const body = text === "" ? [] : text.slice(0, -1).split("\n");
    if (body.includes(heredoc.delimiter)) {
      throw new DeploymentGenerationError(
        `${file} contains the line ${heredoc.delimiter}, which would end ${name}'s here-document early; choose another delimiter`
      );
    }
    output.push(copy, ...body, heredoc.delimiter);
    index = end + 1;
  }
  return output.join("\n");
}

/** A `.dockerignore` pattern as a regular expression, in Docker's syntax. */
const ignorePattern = (pattern: string) => {
  if (/[[\]\\]/u.test(pattern)) {
    throw new DeploymentGenerationError(
      `.dockerignore pattern ${pattern} uses a character class or escape this check does not read; refusing rather than guessing`
    );
  }
  const clean = path.posix.normalize(pattern).replace(/^\/+/u, "");
  let source = "";
  let index = 0;
  while (index < clean.length) {
    if (clean.startsWith("**/", index)) {
      source += "(?:.*/)?";
      index += 3;
    } else if (clean.startsWith("**", index)) {
      source += ".*";
      index += 2;
    } else if (clean[index] === "*") {
      source += "[^/]*";
      index += 1;
    } else if (clean[index] === "?") {
      source += "[^/]";
      index += 1;
    } else {
      source += (clean[index] ?? "").replaceAll(/[.+^${}()|]/gu, "\\$&");
      index += 1;
    }
  }
  return new RegExp(`^${source}$`, "u");
};

/**
 * Whether a build context path is excluded by an ignore file, with Docker's
 * rules: the last pattern that matches the path or a parent of it decides,
 * and a `!` pattern re-includes.
 */
export function ignoreExcludes(ignoreFile: string) {
  const rules = ignoreFile
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const negated = line.startsWith("!");
      return {
        negated,
        pattern: ignorePattern(negated ? line.slice(1).trim() : line),
      };
    });
  return (file: string) => {
    const parts = path.posix.normalize(file).split("/");
    const candidates = parts.map((_, index) =>
      parts.slice(0, index + 1).join("/")
    );
    let excluded = false;
    for (const { negated, pattern } of rules) {
      if (candidates.some((candidate) => pattern.test(candidate))) {
        excluded = !negated;
      }
    }
    return excluded;
  };
}

/**
 * Why one `wrangler.jsonc` `containers[]` entry would not build under
 * `wrangler deploy`. Wrangler pipes the Dockerfile to `docker build -f -
 * <context>`, so BuildKit sees no Dockerfile name, ignores any
 * `<Dockerfile>.dockerignore`, and applies the context's `.dockerignore`. A
 * `COPY` or `ADD` source that file excludes is missing from the build.
 *
 * It reads the entry's Dockerfile and the ignore file in its build context,
 * and carries no list of its own. `read` takes a path relative to the
 * directory that holds `wrangler.jsonc`, which is what Wrangler resolves
 * against. Provider admission runs it on the provider's entry, and
 * `wranglerBuildProblems` on every entry.
 */
export function wranglerContainerProblems(
  container: unknown,
  read: (file: string) => string | undefined
): string[] {
  const { image, image_build_context: buildContext } = (container ?? {}) as {
    image?: unknown;
    image_build_context?: unknown;
  };
  if (typeof image !== "string") {
    return [];
  }
  // Wrangler's own rule: a value that names an existing file is a
  // Dockerfile it builds. Otherwise it is a registry reference, which must
  // carry a tag in its last segment, and is pulled, not built.
  const dockerfilePath = path.posix.normalize(image);
  const dockerfile = read(dockerfilePath);
  if (dockerfile === undefined) {
    const looksLikePath =
      /^\.{0,2}\//u.test(image) || !image.split("/").at(-1)?.includes(":");
    return looksLikePath
      ? [`${image}: ${WRANGLER} names it, but it does not exist`]
      : [];
  }
  const context =
    typeof buildContext === "string"
      ? path.posix.normalize(buildContext)
      : path.posix.dirname(dockerfilePath);
  let excludes: (file: string) => boolean;
  let inputs: string[];
  try {
    excludes = ignoreExcludes(read(`${context}/.dockerignore`) ?? "");
    inputs = buildInputs(dockerfile);
  } catch (error) {
    return [`${image}: ${(error as Error).message}`];
  }
  return inputs.flatMap((source) => {
    if (/[*?[]/u.test(source)) {
      return [
        `${image}: COPY/ADD source ${source} is a pattern this check cannot hold to ${context}/.dockerignore`,
      ];
    }
    return excludes(source)
      ? [
          `${image}: ${context}/.dockerignore excludes ${source}, so wrangler deploy cannot build it; carry it in the Dockerfile with "# ads-sync-inline: ${source}" or use a file the shared ignore file allows`,
        ]
      : [];
  });
}

/** `wranglerContainerProblems` for every `containers[]` entry. */
export function wranglerBuildProblems(
  wrangler: string,
  read: (file: string) => string | undefined
): string[] {
  const span = findArraySpan(wrangler, ["containers"]);
  if (span === undefined) {
    return [];
  }
  const containers = jsoncValue(wrangler.slice(span.start, span.end + 1));
  if (!Array.isArray(containers)) {
    return [`${WRANGLER} containers is not an array`];
  }
  return (containers as unknown[]).flatMap((container) =>
    wranglerContainerProblems(container, read)
  );
}

/** Whether a Dockerfile marks any here-document for the generator. */
const inlinesFiles = (dockerfile: string) =>
  dockerfile.split("\n").some((line) => INLINE_MARKER.test(line));

/**
 * The ignore file for one Dockerfile the shared file does not list. It
 * allowlists the Dockerfile, itself, and every build input the Dockerfile
 * names, so the image's context holds nothing another image adds.
 */
export function renderDockerfileIgnore(name: string, dockerfile: string) {
  const allowed = [
    name,
    `${name}.dockerignore`,
    ...buildInputs(dockerfile).toSorted(byText),
  ];
  return `# Generated by ../scripts/generate-deployment-files.ts from ${name}; do not
# edit by hand. BuildKit and Alchemy read this file instead of the shared
# .dockerignore when they build ${name}.
**
${[...new Set(allowed)].map((entry) => `!${entry}`).join("\n")}
`;
}

// ---------------------------------------------------------------------------
// the generator

export function generateDeploymentFiles(
  input: GeneratorInput
): GeneratedDeployment {
  const { entries, fixed, manifests, read } = input;
  const units = [...sourceUnits(entries), ...fixedUnits(fixed)];
  const files = new Map<string, string | null>();

  const sharedIgnore = read(SHARED_IGNORE);
  if (sharedIgnore !== FROZEN_SHARED_DOCKERIGNORE) {
    throw new DeploymentGenerationError(
      `${SHARED_IGNORE} differs from its frozen entries. ADR 0070 freezes the shared ignore file so no existing image's build hash changes; restore it, and let the generator write a <Dockerfile>.dockerignore for a new Dockerfile instead.`
    );
  }

  const wrangler = read(WRANGLER);
  if (wrangler === undefined) {
    throw new DeploymentGenerationError(`${WRANGLER} does not exist`);
  }
  const ledger = readLedger(wrangler);
  const appended = appendToLedger(ledger, requiredClasses(units, fixed));
  files.set(WRANGLER, renderWrangler(wrangler, units, fixed, appended));

  const worker = read(WORKER);
  if (worker === undefined) {
    throw new DeploymentGenerationError(`${WORKER} does not exist`);
  }
  files.set(WORKER, renderWorkerExports(worker, units));
  files.set(CONTAINERS_FILE, renderContainers(units));
  files.set(PINS_FILE, renderPins(units, manifests, fixed));

  // A fixed container's class file is hand-written, even when its name
  // looks like a generated one (a Custom Provider's, say), so it is kept.
  const classFiles = new Set<string>(
    fixed.containers.map(({ classFile }) => classFile)
  );
  for (const unit of units.filter(({ source }) => source)) {
    classFiles.add(unit.classFile);
    files.set(`src/${unit.classFile}`, CONTAINER_CLASS(unit.className));
  }
  for (const file of input.list("src")) {
    if (SOURCE_CLASS_FILE.test(file) && !classFiles.has(file)) {
      files.set(`src/${file}`, null);
    }
  }

  const images = buildImages(manifests, fixed);
  files.set(`${IMAGES}/build-images.sh`, renderBuildScript(images));
  const ignoreFiles = new Set<string>();
  for (const { dockerfile } of images) {
    const committed = read(`${IMAGES}/${dockerfile}`);
    if (committed === undefined) {
      throw new DeploymentGenerationError(
        `${dockerfile} is named by a manifest or a fixed container, but ${IMAGES}/ does not contain it`
      );
    }
    const text = renderInlinedFiles(dockerfile, committed, (file) =>
      read(`${IMAGES}/${file}`)
    );
    if (inlinesFiles(committed)) {
      files.set(`${IMAGES}/${dockerfile}`, text);
    }
    if (!frozenAllowlist.has(dockerfile)) {
      const ignore = `${dockerfile}.dockerignore`;
      ignoreFiles.add(ignore);
      files.set(
        `${IMAGES}/${ignore}`,
        renderDockerfileIgnore(dockerfile, text)
      );
    }
  }
  for (const file of input.list(IMAGES)) {
    if (
      file.endsWith(".dockerignore") &&
      file !== ".dockerignore" &&
      !ignoreFiles.has(file)
    ) {
      files.set(`${IMAGES}/${file}`, null);
    }
  }
  return { appended, files };
}

/** The files whose committed text differs from the generator's. */
export function driftedFiles(
  generated: GeneratedDeployment,
  read: (file: string) => string | undefined
): string[] {
  return [...generated.files.entries()]
    .filter(([file, text]) =>
      text === null ? read(file) !== undefined : read(file) !== text
    )
    .map(([file]) => file);
}

// ---------------------------------------------------------------------------
// CLI

export const referenceDeploymentRoot = path.resolve(import.meta.dirname, "..");

/** Reads and lists files under a deployment root. */
export const deploymentFileAccess = (root: string) => ({
  list: (directory: string) => {
    try {
      return readdirSync(path.join(root, directory));
    } catch {
      return [];
    }
  },
  read: (file: string): string | undefined => {
    try {
      return readFileSync(path.join(root, file), "utf-8");
    } catch {
      // A missing file reads as absent.
    }
  },
});

/** Generates the reference deployment's files from its `provider-set.ts`. */
export function generateReferenceDeployment(
  providerSet: ProviderSet,
  deploymentFixed: DeploymentFixed,
  root = referenceDeploymentRoot
) {
  const access = deploymentFileAccess(root);
  return {
    access,
    generated: generateDeploymentFiles({
      ...access,
      entries: resolveProviderSet(providerSet),
      fixed: deploymentFixed,
      manifests: providerManifests,
    }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const check = process.argv.slice(2).includes("--check");
  const { deploymentFixed, providerSet } = (await import(
    pathToFileURL(path.join(referenceDeploymentRoot, "provider-set.ts")).href
  )) as { deploymentFixed: DeploymentFixed; providerSet: ProviderSet };
  try {
    const { access, generated } = generateReferenceDeployment(
      providerSet,
      deploymentFixed
    );
    const drifted = driftedFiles(generated, access.read);
    if (check) {
      if (drifted.length > 0) {
        console.error(
          `generated deployment files are stale; run pnpm generate:\n${drifted.map((file) => `- ${file}`).join("\n")}`
        );
        process.exit(1);
      }
      console.log("generated deployment files are current");
    } else {
      for (const file of drifted) {
        const text = generated.files.get(file);
        const target = path.join(referenceDeploymentRoot, file);
        if (text === null || text === undefined) {
          rmSync(target, { force: true });
        } else {
          writeFileSync(target, text);
        }
      }
      if (generated.appended) {
        console.log(
          `appended migration ${generated.appended.tag}: ${(generated.appended.new_sqlite_classes ?? []).join(", ")}`
        );
      }
      console.log(
        drifted.length > 0
          ? `wrote ${drifted.join(", ")}`
          : "generated deployment files are current"
      );
    }
  } catch (error) {
    if (error instanceof DeploymentGenerationError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
