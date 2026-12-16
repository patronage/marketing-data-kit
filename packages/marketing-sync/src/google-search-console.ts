/**
 * The `./google-search-console` compatibility entry point. Search Console
 * lives in `providers/google_search_console/` (ADR 0070); this re-exports the
 * names it always exported.
 */
export type {
  AccessTokenSourceConfigInput,
  ConfiguredCatalog,
  ConfiguredCatalogStream,
} from "./provider-contract.js";
export {
  GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_STREAM,
  googleSearchConsoleConfiguredCatalog,
} from "./providers/google_search_console/catalog.js";
export {
  GOOGLE_SEARCH_CONSOLE_COMPARISON_ROW_LIMIT,
  GOOGLE_SEARCH_CONSOLE_QUERY_PAGE_DIMENSIONS,
  googleSearchConsoleAccessTokenSourceConfig,
  googleSearchConsoleSourceIdentity,
  type GoogleSearchConsoleSourceIdentityInput,
} from "./providers/google_search_console/source-config.js";
