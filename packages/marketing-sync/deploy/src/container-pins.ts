/**
 * Exact image and wrapper pins the Reference Deployment expects each running
 * container to report on `/metadata`, keyed by container kind, plus the
 * Durable Object binding names in `wrangler.jsonc`.
 *
 * Generated from `provider-set.ts` by `scripts/generate-deployment-files.ts`;
 * do not edit by hand. Bindings cover the set entries and the destination.
 * Pins cover every container kind the package names, because the Qualified
 * Run seam takes one pin per kind; a kind with no binding never runs here.
 */
import { supportedImageVersions } from "@patronage/marketing-sync";
import type {
  ContainerImagePin,
  ContainerKind,
} from "@patronage/marketing-sync/run";

/** Wrapper contract version the images in `../images` report on `/metadata`. */
export const WRAPPER_VERSION = "ads-sync-wrapper-v0.6";

export const CONTAINER_BINDINGS: Readonly<
  Partial<Record<ContainerKind, string>>
> = {
  destination: "AIRBYTE_POSTGRES_DESTINATION",
  google_ads: "AIRBYTE_GOOGLE_ADS_SOURCE",
  google_search_console: "AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE",
  linkedin_ads: "AIRBYTE_LINKEDIN_ADS_SOURCE",
  meta_ads: "AIRBYTE_META_ADS_SOURCE",
  microsoft_ads: "AIRBYTE_MICROSOFT_ADS_SOURCE",
  tiktok_ads: "AIRBYTE_TIKTOK_ADS_SOURCE",
};

export const containerImagePins: Readonly<
  Record<ContainerKind, ContainerImagePin>
> = {
  destination: {
    connectorImage: supportedImageVersions.destination,
    wrapperVersion: WRAPPER_VERSION,
  },
  google_ads: {
    connectorImage: supportedImageVersions.google_ads,
    wrapperVersion: WRAPPER_VERSION,
  },
  google_search_console: {
    connectorImage: supportedImageVersions.google_search_console,
    wrapperVersion: WRAPPER_VERSION,
  },
  linkedin_ads: {
    connectorImage: supportedImageVersions.linkedin_ads,
    wrapperVersion: WRAPPER_VERSION,
  },
  meta_ads: {
    connectorImage: supportedImageVersions.meta_ads,
    wrapperVersion: WRAPPER_VERSION,
  },
  microsoft_ads: {
    connectorImage: supportedImageVersions.microsoft_ads,
    wrapperVersion: WRAPPER_VERSION,
  },
  tiktok_ads: {
    connectorImage: supportedImageVersions.tiktok_ads,
    wrapperVersion: WRAPPER_VERSION,
  },
};
