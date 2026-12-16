import { createMetaSocialClient } from "./internal/meta-social-client.js";
import type {
  CreateMetaSocialClientOptions,
  MetaSocialClient,
} from "./internal/meta-social-client.js";

export type {
  CreateInstagramCarouselImageInput,
  CreateInstagramCarouselItemInput,
  CreateInstagramCarouselVideoInput,
  GetInstagramBusinessDiscoveryInput,
  GetInstagramAccountInsightsInput,
  GetInstagramMediaInput,
  GetInstagramMediaInsightsInput,
  ListInstagramHashtagMediaInput,
  ListInstagramTaggedMediaInput,
  MetaSocialRequestOptions,
  PublishInstagramCarouselInput,
  PublishInstagramMediaInput,
  SearchInstagramHashtagInput,
} from "./internal/meta-social-client.js";
export type {
  InstagramAccountInsightMetric,
  InstagramBusinessDiscovery,
  InstagramBusinessDiscoveryField,
  InstagramDiscoveryMediaType,
  InstagramHashtag,
  InstagramHashtagMedia,
  InstagramHashtagMediaCollection,
  InstagramHashtagMediaField,
  InstagramInsight,
  InstagramInsightPeriod,
  InstagramMedia,
  InstagramMediaInsightMetric,
  InstagramMediaContainerResult,
  InstagramMediaContainerStatus,
  InstagramMediaPublishResult,
  InstagramMediaType,
  InstagramTaggedMedia,
  InstagramPublishMediaType,
  InstagramVideoPublishMediaType,
} from "./internal/types.js";
export {
  INSTAGRAM_BUSINESS_DISCOVERY_FIELDS,
  INSTAGRAM_DISCOVERY_MEDIA_TYPES,
  INSTAGRAM_HASHTAG_MEDIA_COLLECTIONS,
  INSTAGRAM_HASHTAG_MEDIA_FIELDS,
  INSTAGRAM_ACCOUNT_INSIGHT_METRICS,
  INSTAGRAM_INSIGHT_PERIODS,
  INSTAGRAM_MEDIA_INSIGHT_METRICS,
} from "./internal/types.js";

export type MetaInstagramClient = Pick<
  MetaSocialClient,
  | "createInstagramCarouselItem"
  | "getInstagramAccountInsights"
  | "getInstagramBusinessDiscovery"
  | "getInstagramMedia"
  | "getInstagramMediaInsights"
  | "listInstagramHashtagMedia"
  | "listInstagramTaggedMedia"
  | "publishInstagramMedia"
  | "searchInstagramHashtag"
>;

export function createMetaInstagramClient(
  options: CreateMetaSocialClientOptions
): MetaInstagramClient {
  return createMetaSocialClient(options);
}
