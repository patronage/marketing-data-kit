import { existsSync } from "node:fs";
import path from "node:path";

import { config as loadDotenv } from "dotenv";

export function findDotenvPath(startDirectories: string[]): string | undefined {
  const searched = new Set<string>();

  for (const startDirectory of startDirectories) {
    let currentDirectory = path.resolve(startDirectory);

    while (true) {
      if (!searched.has(currentDirectory)) {
        searched.add(currentDirectory);

        const candidate = path.join(currentDirectory, ".env");
        if (existsSync(candidate)) {
          return candidate;
        }
      }

      const parentDirectory = path.dirname(currentDirectory);
      if (parentDirectory === currentDirectory) {
        break;
      }

      currentDirectory = parentDirectory;
    }
  }

  return undefined;
}

export function loadLocalDotenv(
  startDirectories: string[]
): string | undefined {
  const envPath = findDotenvPath(startDirectories);

  if (envPath) {
    loadDotenv({ path: envPath, quiet: true });
  }

  return envPath;
}

function unresolvedLocatorError(names: readonly string[]): Error {
  return new Error(
    `${names.join(", ")} still contain${names.length > 1 ? "" : "s"} an unresolved 1Password reference. Run this connector through its attended op-fast or with-secrets flow.`
  );
}

/**
 * Throw when any of `names` holds an operator secret locator instead of a
 * resolved value. Absent and blank names pass; the shared connector readers
 * report those as missing. The public connector packages accept resolved
 * values only, so this check must run before an environment record reaches
 * them, or the locator text would be used as a real credential.
 */
export function assertResolvedEnv(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): void {
  const unresolved = names.filter((name) =>
    (env[name]?.trim() ?? "").startsWith("op://")
  );
  if (unresolved.length > 0) {
    throw unresolvedLocatorError(unresolved);
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  if (value.trim().startsWith("op://")) {
    throw unresolvedLocatorError([name]);
  }

  return value.trim();
}
