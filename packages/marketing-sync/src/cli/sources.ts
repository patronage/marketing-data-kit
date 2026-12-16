/**
 * `marketing-sync sources`: what each Supported Provider runs, read only from its
 * Provider Manifest. Every value comes from a manifest field; the CLI keeps no
 * list of its own, so a new provider folder appears here with no CLI change.
 */
import type {
  CredentialRoleDeclaration,
  ProviderManifest,
  ReportFamily,
} from "../provider-contract.js";
import { EMPTY_CELL, renderTable } from "./table.js";

/** One source as `marketing-sync sources --json` prints it. The shape is stable. */
export interface SourceSummary {
  readonly id: string;
  readonly displayName: string;
  readonly runner: {
    readonly kind: ProviderManifest["runner"]["kind"];
    /** `sourceImage` without its digest, such as `airbyte/source-x:1.2.3`. */
    readonly image: string;
    /** The digest-pinned image the runner starts. */
    readonly sourceImage: string;
  };
  /** The configured catalog's stream names, in catalog order. */
  readonly streams: readonly string[];
  readonly credentialRoles: readonly Pick<
    CredentialRoleDeclaration,
    "role" | "scope"
  >[];
  /** `capabilities.reports[].family`, in declaration order. */
  readonly reportFamilies: readonly ReportFamily[];
}

const IMAGE_DIGEST = /@sha256:[0-9a-f]+$/u;

/** A digest-pinned image reference without its digest. */
export const shortImage = (sourceImage: string): string =>
  sourceImage.replace(IMAGE_DIGEST, "");

const sourceSummary = (manifest: ProviderManifest): SourceSummary => ({
  credentialRoles: manifest.credentials.roles.map(({ role, scope }) => ({
    role,
    scope,
  })),
  displayName: manifest.displayName,
  id: manifest.id,
  reportFamilies: (manifest.capabilities.reports ?? []).map(
    ({ family }) => family
  ),
  runner: {
    image: shortImage(manifest.runner.sourceImage),
    kind: manifest.runner.kind,
    sourceImage: manifest.runner.sourceImage,
  },
  streams: manifest.streams.configuredCatalog.streams.map(
    ({ stream }) => stream.name
  ),
});

/** The `--json` document: `{ "sources": [...] }`, in manifest-list order. */
export const sourcesJson = (manifests: readonly ProviderManifest[]): string =>
  JSON.stringify({ sources: manifests.map(sourceSummary) }, null, 2);

const listCell = (values: readonly string[]) =>
  values.length > 0 ? values.join(", ") : EMPTY_CELL;

const SOURCE_COLUMNS = [
  ["SOURCE", (source) => source.displayName],
  ["ID", (source) => source.id],
  ["IMAGE", (source) => source.runner.image],
  ["STREAMS", (source) => listCell(source.streams)],
  [
    "CREDENTIAL ROLES",
    (source) => listCell(source.credentialRoles.map(({ role }) => role)),
  ],
  ["REPORT FAMILIES", (source) => listCell(source.reportFamilies)],
] as const satisfies readonly (readonly [
  string,
  (source: SourceSummary) => string,
])[];

/** The human table: a header line, then one line per source. */
export const sourcesTable = (
  manifests: readonly ProviderManifest[]
): string[] =>
  renderTable(
    SOURCE_COLUMNS.map(([header]) => ({ header })),
    manifests
      .map(sourceSummary)
      .map((source) => SOURCE_COLUMNS.map(([, cell]) => cell(source)))
  );
