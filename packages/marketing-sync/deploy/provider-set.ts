/**
 * The Reference Deployment's Provider Set and its deployment-fixed entries
 * (ADR 0070 decision 7).
 *
 * The set names, in order, the sources this deployment runs. Its containers,
 * Durable Object bindings, migrations, Container classes, image pins and
 * container exports are generated from it by
 * `scripts/generate-deployment-files.ts`, and a drift test holds the committed
 * files to the generator. To run another Supported Provider, add one line to
 * the set and run `pnpm generate`.
 */
import type { ProviderSet } from "@patronage/marketing-sync/providers";

export const providerSet = [
  "google_ads",
  "google_search_console",
  "meta_ads",
  "linkedin_ads",
  "microsoft_ads",
  "tiktok_ads",
] as const satisfies ProviderSet;

/**
 * What this deployment runs that is not a provider, so the set never names
 * it. A Custom Provider (ADR 0010) is declared here as a fixed container.
 */
export const deploymentFixed = {
  /** Size settings every container entry carries. */
  containerSettings: { instance_type: "standard-1", max_instances: 2 },
  /** Container entries after the sources: the destination. */
  containers: [
    {
      bindingName: "AIRBYTE_POSTGRES_DESTINATION",
      classFile: "airbyte-postgres-destination-container.ts",
      className: "AirbytePostgresDestinationContainer",
      dockerfile: "Dockerfile.postgres",
      /** Built by the hosted stack; listed so `build-images.sh` builds it. */
      imageVariants: {
        preprovisioned: "Dockerfile.postgres.preprovisioned",
      },
      kind: "destination",
    },
  ],
  /** Durable Objects with a binding and a migration but no container. */
  durableObjects: [
    { bindingName: "RUN_DISPATCHER", className: "RunDispatcher" },
  ],
} as const;
