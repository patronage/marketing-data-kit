/**
 * Holds the deployment's Sync Connections to its Provider Set (ADR 0070
 * decision 7, "Secrets"). A connection may name only a provider in the set,
 * and only that provider's Worker secrets: the manifest's source-config and
 * state secret names.
 */
import type { AdsSyncProvider } from "@patronage/marketing-sync";
import { providerManifest } from "@patronage/marketing-sync/providers";
import type { ProviderSetEntry } from "@patronage/marketing-sync/providers";

/** The connection fields this rule reads. */
export interface SetConnection {
  readonly connectionId?: string;
  readonly provider: string;
  readonly sourceConfigSecret: string;
  readonly stateSecret?: string;
}

const entryProvider = (entry: ProviderSetEntry) =>
  typeof entry === "string" ? entry : entry.provider;

/** Each way a connection steps outside the set, as a named problem. */
export function connectionSetProblems(
  connections: readonly SetConnection[],
  providerSet: readonly ProviderSetEntry[]
): string[] {
  const enabled = new Set<string>(providerSet.map(entryProvider));
  return connections.flatMap((connection) => {
    const label = connection.connectionId ?? `${connection.provider}_default`;
    if (!enabled.has(connection.provider)) {
      return [
        `connection ${label} names ${connection.provider}, which is not in this deployment's Provider Set (${[...enabled].join(", ")})`,
      ];
    }
    const { secrets } = providerManifest(
      connection.provider as AdsSyncProvider
    );
    const problems: string[] = [];
    if (connection.sourceConfigSecret !== secrets.sourceConfig) {
      problems.push(
        `connection ${label} names source-config secret ${connection.sourceConfigSecret}, but ${connection.provider}'s is ${secrets.sourceConfig}`
      );
    }
    if (
      connection.stateSecret !== undefined &&
      connection.stateSecret !== secrets.state
    ) {
      problems.push(
        `connection ${label} names state secret ${connection.stateSecret}, but ${connection.provider}'s is ${secrets.state}`
      );
    }
    return problems;
  });
}

/** Refuses a connection set that steps outside the Provider Set. */
export function assertConnectionsInProviderSet(
  connections: readonly SetConnection[],
  providerSet: readonly ProviderSetEntry[]
) {
  const problems = connectionSetProblems(connections, providerSet);
  if (problems.length > 0) {
    throw new Error(
      `ads-sync.config.ts does not match provider-set.ts: ${problems.join("; ")}`
    );
  }
}
