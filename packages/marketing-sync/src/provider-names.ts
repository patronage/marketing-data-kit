/**
 * The Cloudflare names of one provider's source container (ADR 0070
 * decision 7). Both deployments use this one rule, and neither copies it.
 *
 * A class name is persisted in migration history, so the rule never changes
 * for an id that is in a ledger. The Dockerfile is never derived: the
 * manifest states it.
 */

export interface ProviderCloudflareNames {
  /** The Durable Object binding: `AIRBYTE_` + the upper-cased id + `_SOURCE`. */
  readonly bindingName: string;
  /** `Airbyte` + the PascalCase of the id + `SourceContainer`. */
  readonly containerClassName: string;
  /** `airbyte-` + the id with `_` replaced by `-` + `-source-container.ts`. */
  readonly containerClassFile: string;
}

/**
 * Upper-cases the first letter of each `_`-separated segment and leaves the
 * rest of the segment unchanged: the made-up id `exampleco_ads` becomes
 * `ExamplecoAds`, never `ExampleCoAds`.
 */
const pascalCase = (id: string) =>
  id
    .split("_")
    .map((segment) => `${segment.charAt(0).toUpperCase()}${segment.slice(1)}`)
    .join("");

/** Turns a provider id into its Cloudflare names. */
export const providerCloudflareNames = (
  id: string
): ProviderCloudflareNames => ({
  bindingName: `AIRBYTE_${id.toUpperCase()}_SOURCE`,
  containerClassFile: `airbyte-${id.replaceAll("_", "-")}-source-container.ts`,
  containerClassName: `Airbyte${pascalCase(id)}SourceContainer`,
});
