/**
 * One reader for the `GOOGLE_ADS_*` variables. Every local entry point
 * (CLI, agent runners) resolves credentials here, so a missing variable
 * fails the same way everywhere. The reader takes an environment record of
 * already-resolved values; it never reads the process environment itself,
 * and it knows nothing about how an operator stores or resolves secrets.
 * A value is either present or missing/blank.
 */

import { createGoogleOAuthRefreshAdapter } from "./oauth.js";
import { createGoogleAdsClient } from "./rest/index.js";
import type { GoogleAdsServiceClient } from "./rest/index.js";

export const GOOGLE_ADS_ENVIRONMENT_NAMES = {
  clientId: "GOOGLE_ADS_CLIENT_ID",
  clientSecret: "GOOGLE_ADS_CLIENT_SECRET",
  loginCustomerId: "GOOGLE_ADS_LOGIN_CUSTOMER_ID",
  refreshToken: "GOOGLE_ADS_REFRESH_TOKEN",
} as const;

const REQUIRED = ["clientId", "clientSecret", "refreshToken"] as const;

export interface GoogleAdsEnvironment {
  clientId: string;
  clientSecret: string;
  loginCustomerId?: string;
  refreshToken: string;
}

export type GoogleAdsEnvironmentResolution =
  | { environment: GoogleAdsEnvironment; ok: true }
  | {
      /** Required names that are absent or blank. */
      missing: string[];
      ok: false;
    };

type EnvironmentRecord = Readonly<Record<string, string | undefined>>;

/** The trimmed value, or `undefined` when the name is absent or blank. */
function readValue(env: EnvironmentRecord, name: string): string | undefined {
  const value = env[name]?.trim() ?? "";
  return value.length === 0 ? undefined : value;
}

export function resolveGoogleAdsEnvironment(
  env: EnvironmentRecord
): GoogleAdsEnvironmentResolution {
  const missing: string[] = [];
  const values: Partial<GoogleAdsEnvironment> = {};
  for (const key of REQUIRED) {
    const name = GOOGLE_ADS_ENVIRONMENT_NAMES[key];
    const value = readValue(env, name);
    if (value === undefined) {
      missing.push(name);
    } else {
      values[key] = value;
    }
  }
  if (missing.length > 0) {
    return { missing, ok: false };
  }
  const loginCustomerId = readValue(
    env,
    GOOGLE_ADS_ENVIRONMENT_NAMES.loginCustomerId
  );
  return {
    environment: {
      clientId: values.clientId as string,
      clientSecret: values.clientSecret as string,
      refreshToken: values.refreshToken as string,
      ...(loginCustomerId === undefined ? {} : { loginCustomerId }),
    },
    ok: true,
  };
}

export class GoogleAdsEnvironmentError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`
    );
    this.name = "GoogleAdsEnvironmentError";
    this.missing = missing;
  }
}

/** Build a report-read client, or throw a `GoogleAdsEnvironmentError` that names every missing variable. */
export function createGoogleAdsClientFromEnvironment(
  env: EnvironmentRecord
): GoogleAdsServiceClient {
  const resolution = resolveGoogleAdsEnvironment(env);
  if (!resolution.ok) {
    throw new GoogleAdsEnvironmentError(resolution.missing);
  }
  const { environment } = resolution;
  return createGoogleAdsClient({
    auth: createGoogleOAuthRefreshAdapter({
      credentials: {
        clientId: environment.clientId,
        clientSecret: environment.clientSecret,
        refreshToken: environment.refreshToken,
      },
    }),
    ...(environment.loginCustomerId
      ? { loginCustomerId: environment.loginCustomerId }
      : {}),
  });
}

/** Build a client when the environment is complete; otherwise `undefined`. */
export function tryCreateGoogleAdsClientFromEnvironment(
  env: EnvironmentRecord
): GoogleAdsServiceClient | undefined {
  return resolveGoogleAdsEnvironment(env).ok
    ? createGoogleAdsClientFromEnvironment(env)
    : undefined;
}
