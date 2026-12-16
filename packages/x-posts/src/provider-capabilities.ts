import type { XProviderCapabilities, XProviderName } from "./types.js";

const X_API_CAPABILITIES = {
  "create-post": false,
  "delete-post": false,
  "list-recent-posts": true,
  "list-post-reposting-users": true,
  "lookup-posts": true,
  "lookup-users": true,
  "search-recent-posts": true,
  "upload-media": false,
} as const satisfies XProviderCapabilities;

const XAI_GROK_CAPABILITIES = {
  "create-post": false,
  "delete-post": false,
  "list-recent-posts": true,
  "list-post-reposting-users": false,
  "lookup-posts": false,
  "lookup-users": false,
  "search-recent-posts": false,
  "upload-media": false,
} as const satisfies XProviderCapabilities;

export function getProviderCapabilities(
  provider: XProviderName
): XProviderCapabilities {
  return provider === "x-api" ? X_API_CAPABILITIES : XAI_GROK_CAPABILITIES;
}
