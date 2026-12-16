/**
 * Cloudflare Container classes and the seam's container dependency for the
 * Reference Deployment.
 *
 * Generated from `provider-set.ts` by `scripts/generate-deployment-files.ts`;
 * do not edit by hand. Each set entry has one Container class bound by name in
 * `wrangler.jsonc`. The image pins come from the package; the wrapper
 * version pin is the reference deployment's exact-match expectation.
 */
import { getContainer } from "@cloudflare/containers";
import type { Container } from "@cloudflare/containers";
import type {
  ConnectorContainerHandle,
  ContainerKind,
  QualifiedRunDependencies,
} from "@patronage/marketing-sync/run";

import type { AirbyteGoogleAdsSourceContainer } from "./airbyte-google-ads-source-container.js";
import type { AirbyteGoogleSearchConsoleSourceContainer } from "./airbyte-google-search-console-source-container.js";
import type { AirbyteLinkedinAdsSourceContainer } from "./airbyte-linkedin-ads-source-container.js";
import type { AirbyteMetaAdsSourceContainer } from "./airbyte-meta-ads-source-container.js";
import type { AirbyteMicrosoftAdsSourceContainer } from "./airbyte-microsoft-ads-source-container.js";
import type { AirbytePostgresDestinationContainer } from "./airbyte-postgres-destination-container.js";
import type { AirbyteTiktokAdsSourceContainer } from "./airbyte-tiktok-ads-source-container.js";
import { CONTAINER_BINDINGS, containerImagePins } from "./container-pins.js";

export { AirbyteGoogleAdsSourceContainer } from "./airbyte-google-ads-source-container.js";
export { AirbyteGoogleSearchConsoleSourceContainer } from "./airbyte-google-search-console-source-container.js";
export { AirbyteLinkedinAdsSourceContainer } from "./airbyte-linkedin-ads-source-container.js";
export { AirbyteMetaAdsSourceContainer } from "./airbyte-meta-ads-source-container.js";
export { AirbyteMicrosoftAdsSourceContainer } from "./airbyte-microsoft-ads-source-container.js";
export { AirbytePostgresDestinationContainer } from "./airbyte-postgres-destination-container.js";
export { AirbyteTiktokAdsSourceContainer } from "./airbyte-tiktok-ads-source-container.js";

export interface ContainerBindings {
  AIRBYTE_GOOGLE_ADS_SOURCE?: DurableObjectNamespace<AirbyteGoogleAdsSourceContainer>;
  AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE?: DurableObjectNamespace<AirbyteGoogleSearchConsoleSourceContainer>;
  AIRBYTE_LINKEDIN_ADS_SOURCE?: DurableObjectNamespace<AirbyteLinkedinAdsSourceContainer>;
  AIRBYTE_META_ADS_SOURCE?: DurableObjectNamespace<AirbyteMetaAdsSourceContainer>;
  AIRBYTE_MICROSOFT_ADS_SOURCE?: DurableObjectNamespace<AirbyteMicrosoftAdsSourceContainer>;
  AIRBYTE_POSTGRES_DESTINATION?: DurableObjectNamespace<AirbytePostgresDestinationContainer>;
  AIRBYTE_TIKTOK_ADS_SOURCE?: DurableObjectNamespace<AirbyteTiktokAdsSourceContainer>;
}

/** Container dependency for `createQualifiedRunAdapter`. */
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
    throw new Error(`${kind} is not enabled in this deployment`);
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
    throw new Error(`Missing container binding ${bindingName}`);
  }
  return getContainer(namespace, containerId);
}
