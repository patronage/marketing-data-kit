/**
 * The `./meta-ads` compatibility entry point. Meta Ads lives in
 * `providers/meta_ads/` (ADR 0070); this re-exports the names it always
 * exported.
 */
export type {
  AccessTokenSourceConfigInput,
  ConfiguredCatalog,
  ConfiguredCatalogStream,
} from "./provider-contract.js";
export { metaAdsConfiguredCatalog } from "./providers/meta_ads/catalog.js";
export {
  metaAdsAccessTokenSourceConfig,
  metaAdsSourceIdentity,
  type MetaAdsSourceIdentityInput,
} from "./providers/meta_ads/source-config.js";
