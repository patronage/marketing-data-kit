/**
 * The `./google-ads` compatibility entry point. Google Ads lives in
 * `providers/google_ads/` (ADR 0070); this re-exports the names it always
 * exported.
 */
export type {
  AccessTokenSourceConfigInput,
  ConfiguredCatalog,
  ConfiguredCatalogStream,
} from "./provider-contract.js";
export { googleAdsConfiguredCatalog } from "./providers/google_ads/catalog.js";
export {
  campaignDailyPerformanceGaql,
  googleAdsSourceIdentity,
  type GoogleAdsSourceIdentityInput,
} from "./providers/google_ads/source-config.js";
