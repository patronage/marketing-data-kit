/**
 * A deployment's Provider Set (ADR 0070 decision 7): the ordered list of
 * sources one deployment runs. Containers, bindings and migrations for that
 * deployment are generated from it and checked for drift; nothing reads it to
 * bind a container at run time.
 *
 * Both deployments import these types and this validation, so neither keeps a
 * second definition.
 */
import type { AdsSyncProvider, ProviderManifest } from "./provider-contract.js";
import { providerManifests } from "./providers/registry.generated.js";

/** A provider id, or a provider id with one of its manifest's image variants. */
export type ProviderSetEntry =
  | AdsSyncProvider
  | { readonly provider: AdsSyncProvider; readonly imageVariant: string };

export type ProviderSet = readonly [ProviderSetEntry, ...ProviderSetEntry[]];

/** One validated set entry, with the Dockerfile it builds. */
export interface ResolvedProviderSetEntry<Id extends string = AdsSyncProvider> {
  /** `runner.dockerfile`, or the variant's Dockerfile when one is named. */
  readonly dockerfile: string;
  readonly imageVariant?: string;
  readonly provider: Id;
}

/** A set entry over any manifest list's ids; `ProviderSetEntry` is one. */
type SetEntryOf<Id extends string> =
  | Id
  | { readonly provider: Id; readonly imageVariant: string };

/** A set entry in one shape, whichever way it was written. */
const entryParts = <Id extends string>(entry: SetEntryOf<Id>) =>
  typeof entry === "string"
    ? { imageVariant: undefined, provider: entry }
    : { imageVariant: entry.imageVariant, provider: entry.provider };

/**
 * Validates a Provider Set against a manifest list and resolves each entry to
 * its Dockerfile, in set order. Refuses an empty set, a provider with no
 * manifest in the list, a provider listed twice, and an image variant the
 * manifest does not declare.
 */
export function resolveProviderSetOf<Id extends string>(
  manifests: readonly ProviderManifest<Id>[],
  set: readonly SetEntryOf<Id>[]
): ResolvedProviderSetEntry<Id>[] {
  if (set.length === 0) {
    throw new Error("A Provider Set names at least one provider");
  }
  const seen = new Set<string>();
  return set.map((entry) => {
    const { imageVariant, provider } = entryParts(entry);
    const manifest = manifests.find(({ id }) => id === provider);
    if (!manifest) {
      throw new Error(
        `Provider Set entry ${provider} has no Provider Manifest (known: ${manifests.map(({ id }) => id).join(", ")})`
      );
    }
    if (seen.has(provider)) {
      throw new Error(`Provider Set lists ${provider} more than once`);
    }
    seen.add(provider);
    if (imageVariant === undefined) {
      return { dockerfile: manifest.runner.dockerfile, provider: manifest.id };
    }
    const variants = manifest.runner.imageVariants ?? {};
    const dockerfile = Object.hasOwn(variants, imageVariant)
      ? variants[imageVariant]
      : undefined;
    if (dockerfile === undefined) {
      const declared = Object.keys(variants);
      throw new Error(
        `Provider Set entry ${provider} names image variant "${imageVariant}", which its manifest does not declare (declared: ${declared.length > 0 ? declared.join(", ") : "none"})`
      );
    }
    return { dockerfile, imageVariant, provider: manifest.id };
  });
}

/** Validates a Provider Set against the package registry. */
export function resolveProviderSet(
  set: ProviderSet
): ResolvedProviderSetEntry[] {
  return resolveProviderSetOf(providerManifests, set);
}
