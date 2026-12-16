import type { GoogleAdsServiceClient } from "@patronage/google-ads";
import {
  createGoogleAdsClientFromEnvironment,
  GOOGLE_ADS_ENVIRONMENT_NAMES,
} from "@patronage/google-ads/environment";

import { assertResolvedEnv, loadLocalDotenv, requireEnv } from "./local-env.js";

const cliSourceDirectory = import.meta.dirname;

/**
 * Build the client from an already-loaded environment. Unresolved secret
 * locators are rejected here, before the public reader sees the record,
 * so locator text can never reach the provider as a credential.
 */
export function createGoogleAdsClientFromLocalEnvironment(
  env: NodeJS.ProcessEnv
): GoogleAdsServiceClient {
  assertResolvedEnv(Object.values(GOOGLE_ADS_ENVIRONMENT_NAMES), env);
  return createGoogleAdsClientFromEnvironment(env);
}

/** Load `.env`, then build the client through the shared `GOOGLE_ADS_*` reader. */
export function createLocalGoogleAdsClient(): GoogleAdsServiceClient {
  loadLocalDotenv([process.cwd(), cliSourceDirectory]);
  return createGoogleAdsClientFromLocalEnvironment(process.env);
}

export function readLocalGoogleAdsEnvironment(): {
  clientId: string;
  clientSecret: string;
} {
  loadLocalDotenv([process.cwd(), cliSourceDirectory]);
  return {
    clientId: requireEnv("GOOGLE_ADS_CLIENT_ID"),
    clientSecret: requireEnv("GOOGLE_ADS_CLIENT_SECRET"),
  };
}
