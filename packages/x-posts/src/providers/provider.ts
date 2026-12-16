import type {
  ListRecentPostsResult,
  LookupUserResult,
  XProviderCapabilities,
} from "../types.js";

interface XPostsProvider {
  readonly capabilities: XProviderCapabilities;
}

export interface XRecentPostsProvider extends XPostsProvider {
  listRecentPosts: () => Promise<ListRecentPostsResult>;
}

export interface XUserLookupProvider extends XPostsProvider {
  lookupUser: () => Promise<LookupUserResult>;
}
