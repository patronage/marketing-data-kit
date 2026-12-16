import { createMetaSocialClient } from "./internal/meta-social-client.js";
import type {
  CreateMetaSocialClientOptions,
  MetaSocialClient,
} from "./internal/meta-social-client.js";

export type {
  GetPageInsightsInput,
  GetPagePostsInput,
  GetPostInsightsInput,
  ListPagePostsInput,
  MetaSocialRequestOptions,
  PublishPagePhotoInput,
  PublishPagePostInput,
} from "./internal/meta-social-client.js";
export type {
  GraphApiPaging,
  GraphPage,
  PageInfo,
  PageInsightMetric,
  PagePhotoPublishResult,
  PagePost,
  PagePostAttachment,
  PagePostCollection,
  PagePostInsightMetricName,
  PagePostPublishResult,
} from "./internal/types.js";
export {
  PAGE_POST_COLLECTIONS,
  PAGE_POST_INSIGHT_METRICS,
} from "./internal/types.js";

export type MetaPagesClient = Pick<
  MetaSocialClient,
  | "getPageInsights"
  | "getPagePosts"
  | "getPostInsights"
  | "listManagedPages"
  | "listPagePosts"
  | "publishPagePhoto"
  | "publishPagePost"
>;

export function createMetaPagesClient(
  options: CreateMetaSocialClientOptions
): MetaPagesClient {
  return createMetaSocialClient(options);
}
