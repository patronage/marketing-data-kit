export interface GraphApiError {
  code?: number;
  error_subcode?: number;
  error_user_msg?: string;
  error_user_title?: string;
  fbtrace_id?: string;
  /** Meta marks an error it expects to clear on a retry. */
  is_transient?: boolean;
  message: string;
  type?: string;
}

export interface GraphApiResponse<T> {
  data?: T;
  error?: GraphApiError;
  paging?: {
    cursors?: {
      after?: string;
      before?: string;
    };
    next?: string;
  };
}

export type MetaAdsInsightLevel = "ad" | "adset" | "campaign";

export type MetaAdsActionAttributionWindow =
  | "1d_click"
  | "1d_ev"
  | "1d_view"
  | "7d_click"
  | "7d_view"
  | "7d_view_all_conversions"
  | "7d_view_first_conversion"
  | "28d_click"
  | "28d_view"
  | "28d_view_all_conversions"
  | "28d_view_first_conversion"
  | "dda"
  | "default"
  | "skan_click"
  | "skan_click_second_postback"
  | "skan_click_third_postback"
  | "skan_view"
  | "skan_view_second_postback"
  | "skan_view_third_postback";

export type MetaAdsInsightBreakdownPreset =
  | "action"
  | "age"
  | "age-gender"
  | "device"
  | "gender"
  | "placement"
  | "platform"
  | "region";

export type MetaCampaignStatus = "ACTIVE" | "ARCHIVED" | "PAUSED";
export type MetaCampaignObjective =
  | "OUTCOME_APP_PROMOTION"
  | "OUTCOME_AWARENESS"
  | "OUTCOME_ENGAGEMENT"
  | "OUTCOME_LEADS"
  | "OUTCOME_SALES"
  | "OUTCOME_TRAFFIC";

export type MetaBillingEvent = "IMPRESSIONS" | "LINK_CLICKS" | "THRUPLAY";
export type MetaOptimizationGoal =
  | "APP_INSTALLS"
  | "CONVERSIONS"
  | "IMPRESSIONS"
  | "LANDING_PAGE_VIEWS"
  | "LEAD_GENERATION"
  | "LINK_CLICKS"
  | "POST_ENGAGEMENT"
  | "REACH"
  | "THRUPLAY"
  | "VALUE";

export interface MetaTargetingSpec {
  age_max?: number;
  age_min?: number;
  custom_audiences?: { id: string }[];
  device_platforms?: ("desktop" | "mobile")[];
  excluded_custom_audiences?: { id: string }[];
  facebook_positions?: string[];
  genders?: (0 | 1 | 2)[];
  geo_locations: {
    cities?: { distance_unit?: string; key: string; radius?: number }[];
    countries?: string[];
    regions?: { key: string }[];
    zips?: { key: string }[];
  };
  instagram_positions?: string[];
  /** Ad locale keys from `search?type=adlocale`, e.g. 1001 for English (All). */
  locales?: number[];
  publisher_platforms?: string[];
  /** `advantage_audience: 0` keeps delivery inside the stated audience. */
  targeting_automation?: { advantage_audience: 0 | 1 };
}

/**
 * A normalized targeting description returned for an ad.
 *
 * @see https://developers.facebook.com/docs/marketing-api/reference/targeting-sentence-line/?version=v27.0
 */
/** One line of Meta's description of an ad's targeting, such as "Age:". */
export interface MetaTargetingSentenceLine {
  content: string;
  children: string[];
}

/** Fixed-field resource reads for account-scoped deployment verification. */
export interface MetaCampaign {
  account_id: string;
  /** Set when the campaign carries the budget (Advantage campaign budget). */
  bid_strategy?: string;
  daily_budget?: string;
  effective_status: string;
  id: string;
  lifetime_budget?: string;
  name?: string;
  objective?: string;
  special_ad_categories?: string[];
  start_time?: string;
  status: string;
  stop_time?: string;
}

export interface MetaAdSet {
  account_id: string;
  billing_event?: string;
  campaign_id: string;
  daily_budget?: string;
  effective_status: string;
  end_time?: string;
  id: string;
  lifetime_budget?: string;
  name?: string;
  optimization_goal?: string;
  start_time?: string;
  status: string;
  /** Provider targeting can contain fields beyond the supported creation spec. */
  targeting?: Record<string, unknown>;
}

export interface MetaAdCreative {
  account_id: string;
  /** The placement asset feed of a creative with an image per placement. */
  asset_feed_spec?: Record<string, unknown>;
  /** Where the creative sends people, when Meta reports it. */
  destination_spec?: unknown;
  /** A link creative's Page, Instagram actor, link and button. */
  object_story_spec?: Record<string, unknown>;
  url_tags?: string;
  authorization_category?: string;
  call_to_action?: { type?: unknown; value?: unknown };
  call_to_action_type?: string;
  effective_authorization_category?: string;
  effective_instagram_media_id?: string;
  effective_object_story_id?: string;
  id: string;
  image_hash?: string;
  instagram_user_id?: string;
  name?: string;
  object_id?: string;
  object_story_id?: string;
  object_url?: string;
  source_instagram_media_id?: string;
  video_id?: string;
}

export interface MetaAd {
  account_id: string;
  adset_id: string;
  campaign_id: string;
  creative: { id: string };
  effective_status: string;
  id: string;
  name?: string;
  status: string;
}

/**
 * How an ad set bids. `LOWEST_COST_WITH_BID_CAP` and `COST_CAP` need a
 * `bidAmount`: the most Meta may bid per optimization event.
 * @see https://developers.facebook.com/docs/marketing-api/bidding/overview/bid-strategy
 */
export type MetaBidStrategy =
  | "COST_CAP"
  | "LOWEST_COST_WITH_BID_CAP"
  | "LOWEST_COST_WITHOUT_CAP";

export interface CreateCampaignInput {
  /** Sent with a campaign-level budget (Advantage campaign budget). */
  bidStrategy?: "LOWEST_COST_WITHOUT_CAP";
  dailyBudget?: number;
  endTime?: string;
  /**
   * With no campaign budget, Meta asks whether ad sets may share up to 20% of
   * their budgets. `false` keeps each ad set inside its own budget.
   */
  isAdSetBudgetSharingEnabled?: boolean;
  /** A campaign-level lifetime budget; its ad sets carry none and each must end. */
  lifetimeBudget?: number;
  name: string;
  objective: MetaCampaignObjective;
  specialAdCategories?: string[];
  /** ISO 3166-1 alpha-2 countries; Meta requires them with any special ad category. */
  specialAdCategoryCountry?: string[];
  startTime?: string;
  status?: MetaCampaignStatus;
}

export interface CreateAdSetInput {
  /** Maximum bid per optimization event, in account currency major units. */
  bidAmount?: number;
  bidStrategy?: MetaBidStrategy;
  billingEvent: MetaBillingEvent;
  campaignId: string;
  dailyBudget?: number;
  destinationType?: string;
  endTime?: string;
  lifetimeBudget?: number;
  name: string;
  optimizationGoal: MetaOptimizationGoal;
  promotedObject?: Record<string, unknown>;
  startTime?: string;
  status?: MetaCampaignStatus;
  targeting: MetaTargetingSpec;
}

export interface MetaAdCreativeAssetLabel {
  name: string;
}

export type MetaAdCreativeAssetFeedFormat =
  | "AUTOMATIC_FORMAT"
  | "CAROUSEL"
  | "SINGLE_IMAGE"
  | "SINGLE_VIDEO";

export type MetaAdCreativeAuthorizationCategory =
  | "NONE"
  | "POLITICAL"
  | "POLITICAL_WITH_DIGITALLY_CREATED_MEDIA";

export interface MetaAdCreativeImageAsset {
  /** Labels an `asset_customization_rules` entry selects the image by. */
  adlabels?: MetaAdCreativeAssetLabel[];
  hash: string;
}

export interface MetaAdCreativeLinkUrlAsset {
  display_url?: string;
  /** The query Meta appends to `website_url` when the asset serves. */
  url_tags?: string;
  website_url: string;
}

export interface MetaAdCreativeTextAsset {
  text: string;
}

export interface MetaAdCreativeVideoAsset {
  adlabels?: MetaAdCreativeAssetLabel[];
  video_id: string;
}

/**
 * Asset-feed fields are documented separately from the `adcreatives` edge.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/asset-feed-spec
 */
export interface MetaAdCreativeAssetFeedSpec {
  ad_formats: [MetaAdCreativeAssetFeedFormat];
  asset_customization_rules?: Record<string, unknown>[];
  bodies: MetaAdCreativeTextAsset[];
  call_to_action_types?: string[];
  descriptions?: MetaAdCreativeTextAsset[];
  images?: MetaAdCreativeImageAsset[];
  link_urls: MetaAdCreativeLinkUrlAsset[];
  /** `PLACEMENT` serves a different labelled asset per placement. */
  optimization_type?: "PLACEMENT" | "REGULAR";
  titles: MetaAdCreativeTextAsset[];
  videos?: MetaAdCreativeVideoAsset[];
}

export interface MetaAdCreativeObjectStorySpec {
  instagram_user_id?: string;
  link_data?: Record<string, unknown>;
  page_id: string;
  photo_data?: Record<string, unknown>;
  product_data?: Record<string, unknown>;
  template_data?: Record<string, unknown>;
  text_data?: Record<string, unknown>;
  video_data?: Record<string, unknown>;
}

/** Button types a boost may carry; see `META_BOOST_CALL_TO_ACTION_TYPES`. */
export type MetaBoostCallToActionType =
  | "APPLY_NOW"
  | "DONATE_NOW"
  | "LEARN_MORE"
  | "SIGN_UP";

/** Objectives a boost of an existing post may use. */
export type MetaBoostObjective = "OUTCOME_ENGAGEMENT" | "OUTCOME_TRAFFIC";

/** Optimization goals a boost of an existing post may use. */
export type MetaBoostOptimizationGoal = Extract<
  MetaOptimizationGoal,
  | "IMPRESSIONS"
  | "LANDING_PAGE_VIEWS"
  | "LINK_CLICKS"
  | "POST_ENGAGEMENT"
  | "REACH"
>;

/** A creative's `call_to_action` button with a web link. */
export interface MetaAdCreativeCallToAction {
  type: MetaBoostCallToActionType;
  value: { link: string };
}

export interface CreateAdCreativeInput {
  assetFeedSpec?: MetaAdCreativeAssetFeedSpec;
  authorizationCategory?: MetaAdCreativeAuthorizationCategory;
  /** Button on an existing-post creative (`object_story_id` or `source_instagram_media_id`). */
  callToAction?: MetaAdCreativeCallToAction;
  /**
   * Where the creative sends people. Loop's website creatives send
   * `WEBSITE_ONLY_DESTINATION_SPEC` so a shop default cannot replace the link.
   */
  destinationSpec?: { destination_type: string };
  instagramUserId?: string;
  name: string;
  objectId?: string;
  objectStoryId?: string;
  objectStorySpec?: MetaAdCreativeObjectStorySpec;
  sourceInstagramMediaId?: string;
  /** Query Meta appends to the links the creative opens, e.g. `utm_source=facebook`. */
  urlTags?: string;
}

export interface CreateAdInput {
  adsetId: string;
  creativeId: string;
  name: string;
  status?: MetaCampaignStatus;
}

/** A create Meta checks with `execution_options=["validate_only"]`; nothing is written. */
export type MetaValidateCreateInput =
  | { input: CreateAdCreativeInput; kind: "adCreative" }
  | { input: CreateAdInput; kind: "ad" }
  | { input: CreateAdSetInput; kind: "adSet" }
  | { input: CreateCampaignInput; kind: "campaign" };

export interface MetaValidationResult {
  providerRequestId?: string;
  success: boolean;
}

export interface MetaAdImage {
  hash: string;
  height?: number;
  name?: string;
  status?: string;
  width?: number;
}

/** A scheduled budget increase on a campaign or ad set. */
export interface MetaBudgetSchedule {
  budget_value?: string;
  budget_value_type?: string;
  id: string;
  status?: string;
  time_end?: number | string;
  time_start?: number | string;
}

/**
 * One read of everything that sets how much a campaign may spend and bid:
 * its own budget, bid strategy, and end; whether its ad sets share budget;
 * each ad set's budget, end, bid strategy, bid amount, and bid adjustments;
 * each ad's own bid; and scheduled budget increases. Field values are as Meta returns them
 * (money in minor units); the caller decides what each one proves.
 * `complete` is false when Meta paged the ad sets or schedules.
 */
export interface MetaCampaignBudgetState {
  adSets: {
    /** The ad set's ads, with any ad-level bid. */
    ads: { bid_amount?: unknown; id?: unknown; status?: unknown }[];
    bid_adjustments?: unknown;
    bid_amount?: unknown;
    bid_strategy?: unknown;
    budgetSchedules: MetaBudgetSchedule[];
    daily_budget?: unknown;
    effective_status?: unknown;
    end_time?: unknown;
    id: string;
    lifetime_budget?: unknown;
    status?: unknown;
  }[];
  budgetSchedules: MetaBudgetSchedule[];
  campaign: {
    bid_strategy?: unknown;
    daily_budget?: unknown;
    effective_status?: unknown;
    id: string;
    is_adset_budget_sharing_enabled?: unknown;
    lifetime_budget?: unknown;
    status?: unknown;
    stop_time?: unknown;
  };
  complete: boolean;
}

export type MetaMediaUploadBytes = ArrayBuffer | Blob;

export interface UploadAdImageInput {
  accessToken?: string;
  appSecretProof?: string;
  bytes?: MetaMediaUploadBytes;
  filename?: string;
  sourceUrl?: string;
}

export interface UploadedAdImage {
  hash: string;
  height?: number;
  url?: string;
  url_128?: string;
  width?: number;
}

export interface UploadAdImageResult {
  images: Record<string, UploadedAdImage>;
  /** Meta's trace for the upload POST, when it sent one. */
  providerRequestId?: string;
}

export interface UploadAdVideoInput {
  accessToken?: string;
  appSecretProof?: string;
  bytes?: MetaMediaUploadBytes;
  description?: string;
  filename?: string;
  fileUrl?: string;
  title?: string;
}

export interface UploadAdVideoResult {
  id: string;
  /** Meta's trace for the upload POST, when it sent one. */
  providerRequestId?: string;
}

/**
 * One video of the ad account's library, as `GET /act_<id>/advideos`
 * reports it. `status.video_status` is `ready` once Meta can serve it.
 * @see https://developers.facebook.com/docs/graph-api/reference/video-status/
 */
export interface MetaAdVideo {
  id: string;
  status?: { video_status?: unknown };
}

export type KnownMetaAdPreviewFormat =
  | "AUDIENCE_NETWORK_INSTREAM_VIDEO"
  | "AUDIENCE_NETWORK_INSTREAM_VIDEO_MOBILE"
  | "AUDIENCE_NETWORK_OUTSTREAM_VIDEO"
  | "AUDIENCE_NETWORK_REWARDED_VIDEO"
  | "DESKTOP_FEED_STANDARD"
  | "FACEBOOK_REELS_BANNER"
  | "FACEBOOK_REELS_MOBILE"
  | "FACEBOOK_STORY_DESKTOP"
  | "FACEBOOK_STORY_MOBILE"
  | "INSTREAM_VIDEO_DESKTOP"
  | "INSTREAM_VIDEO_IMAGE"
  | "INSTREAM_VIDEO_MOBILE"
  | "INSTAGRAM_REELS"
  | "INSTAGRAM_STANDARD"
  | "INSTAGRAM_STORY"
  | "INSTAGRAM_EXPLORE_CONTEXTUAL"
  | "MARKETPLACE_DESKTOP"
  | "MARKETPLACE_MOBILE"
  | "MESSENGER_MOBILE_INBOX_MEDIA"
  | "MESSENGER_MOBILE_STORY_MEDIA"
  | "MOBILE_FEED_STANDARD"
  | "MOBILE_FULLWIDTH"
  | "RIGHT_COLUMN_STANDARD"
  | "SUGGESTED_VIDEO_DESKTOP"
  | "SUGGESTED_VIDEO_MOBILE"
  | "WATCH_FEED_MOBILE";

export type MetaAdPreviewFormat =
  | KnownMetaAdPreviewFormat
  | (string & Record<never, never>);

export interface MetaAdPreview {
  body?: string;
  transformation_spec?: Record<string, unknown>;
}

export interface UpdateCampaignInput {
  /** Only meaningful when the campaign carries the budget. */
  bidStrategy?: MetaBidStrategy;
  campaignId: string;
  dailyBudget?: number;
  endTime?: string;
  lifetimeBudget?: number;
  startTime?: string;
  status?: MetaCampaignStatus;
}

export interface UpdateAdSetInput {
  adSetId: string;
  dailyBudget?: number;
  endTime?: string;
  lifetimeBudget?: number;
  startTime?: string;
  status?: MetaCampaignStatus;
}

/** At least one of `creativeId`, `name`, or `status` is required. */
export interface UpdateAdInput {
  adId: string;
  /** A bare numeric ad creative ID; the ad starts serving this creative. */
  creativeId?: string;
  name?: string;
  status?: MetaCampaignStatus;
}

export interface MetaMutationSuccessResult {
  success: boolean;
}

/** A Page post's id and the Page or user that published it. */
export interface MetaPagePost {
  from?: { id: string };
  id: string;
  /** Whether Meta lets the post be promoted in an ad. */
  is_eligible_for_promotion?: boolean;
  /** The id Meta builds ads from, which may differ from `id`. */
  promotable_id?: string;
  /** Connector evidence, not a Graph field. */
  providerRequestId?: string;
}

/**
 * An Instagram media object. Meta returns `owner` only when the requesting
 * account owns the media.
 */
export interface MetaInstagramMedia {
  id: string;
  owner?: { id: string };
  /** Connector evidence, not a Graph field. */
  providerRequestId?: string;
}

/** One entry of `me/permissions`. */
export interface MetaTokenPermission {
  permission: string;
  /** `granted`, `declined`, or `expired`. */
  status: string;
}

/**
 * The connection token's access to one Page, from `me/accounts`. The Page
 * access token is for request-time reads only: never store or log it.
 */
export interface MetaPageAccess {
  accessToken?: string;
  id: string;
  tasks: string[];
}

/** An Instagram account the ad account may advertise as. */
export interface MetaAdAccountInstagramAccount {
  id: string;
  username?: string;
}

/** A Page and the Instagram business account linked to it, if any. */
export interface MetaPageInstagramAccount {
  id: string;
  instagram_business_account?: { id: string };
  /** Connector evidence, not a Graph field. */
  providerRequestId?: string;
}

/** An update's Graph result with the Meta request id that proves it ran. */
export interface MetaMutationUpdateResult extends MetaMutationSuccessResult {
  providerRequestId?: string;
}

export interface MetaMutationIdResult {
  id: string;
  providerRequestId?: string;
}

export interface MetaAsyncInsightsJobCreateResult {
  report_run_id: string;
}

export type MetaAsyncInsightsJobStatus =
  | "Job Completed"
  | "Job Failed"
  | "Job Not Started"
  | "Job Running"
  | "Job Skipped"
  | "Job Started";

export interface MetaAsyncInsightsJob {
  account_id?: string;
  async_percent_completion?: number;
  async_status?: MetaAsyncInsightsJobStatus;
  date_start?: string;
  date_stop?: string;
  error_code?: number;
  error_message?: string;
  error_subcode?: number;
  error_user_msg?: string;
  error_user_title?: string;
  id: string;
  time_completed?: number;
  time_ref?: number;
}

export type MetaAdAccountStatus = 1 | 2 | 3 | 7 | 8 | 9 | 100 | 101 | 201 | 202;

export interface MetaAdAccount {
  account_id: string;
  account_status: MetaAdAccountStatus;
  amount_spent?: string;
  balance?: string;
  currency: string;
  funding_source?: string;
  id: string;
  name: string;
  /**
   * Connector evidence, not a Graph field: the Meta request id of the read
   * that returned this account, when Meta sent one.
   */
  providerRequestId?: string;
  spend_cap?: string;
  timezone_id: number;
  timezone_name: string;
  timezone_offset_hours_utc: number;
}

export interface MetaAdAccountActivity {
  actor_id?: string;
  actor_name?: string;
  application_id?: string;
  application_name?: string;
  date_time_in_timezone?: string;
  event_time?: string;
  event_type?: string;
  extra_data?: Record<string, unknown> | string;
  object_id?: string;
  object_name?: string;
  object_type?: string;
  translated_event_type?: string;
}

export type MetaAutomatedRuleStatus =
  | "DELETED"
  | "DISABLED"
  | "ENABLED"
  | "HAS_ISSUES"
  | (string & Record<never, never>);

export interface MetaAutomatedRule {
  account_id?: string;
  created_by?: string;
  created_time?: string;
  disable_error_code?: number;
  evaluation_spec?: Record<string, unknown>;
  execution_spec?: Record<string, unknown>;
  id: string;
  name?: string;
  schedule_spec?: Record<string, unknown>;
  status?: MetaAutomatedRuleStatus;
  updated_time?: string;
}

export interface MetaAdLabel {
  id: string;
  name?: string;
}

export interface MetaAdLabelSyncResult {
  created: MetaAdLabel[];
  existing: MetaAdLabel[];
  labels: MetaAdLabel[];
}

export interface MetaAdLabelApplyResult {
  objectId: string;
  success: boolean;
}

/** One existing post in a post-based campaign: one ad set and one ad. */
export interface MetaPostCampaignPostInput {
  /** Optional button; its link must be https. Independent of the objective. */
  callToAction?: { link: string; type: MetaBoostCallToActionType };
  /** The ad set's end; defaults to the campaign input's `endTime`. */
  endTime?: string;
  instagramMediaId?: string;
  /** Defaults to the objective's first allowed goal. */
  optimizationGoal?: MetaBoostOptimizationGoal;
  postId?: string;
  /** Audience without placements: Loop restricts each ad set to its post's platform. */
  targeting?: MetaTargetingSpec;
}

/**
 * A campaign built from existing posts, which Meta calls a boost: one
 * campaign-level budget, and one ad set and one ad per post.
 */
export interface MetaPostCampaignInput {
  dailyBudget?: number;
  /** Every ad set's end unless its post sets one; required with a lifetime budget. */
  endTime?: string;
  instagramUserId?: string;
  lifetimeBudget?: number;
  name: string;
  /** Defaults to OUTCOME_ENGAGEMENT; OUTCOME_TRAFFIC needs a button on every post. */
  objective?: MetaBoostObjective;
  pageId: string;
  posts: MetaPostCampaignPostInput[];
  specialAdCategories?: string[];
  /** Derived from targeting when a special ad category is set; must match it. */
  specialAdCategoryCountry?: string[];
  startTime?: string;
  status?: MetaCampaignStatus;
}

/** The ad set, creative, and ad Loop creates for one post. */
export interface MetaPostCampaignAdPlan {
  ad: CreateAdInput;
  adCreative: CreateAdCreativeInput;
  adSet: CreateAdSetInput;
}

export interface MetaPostCampaignPlan {
  campaign: CreateCampaignInput;
  posts: MetaPostCampaignAdPlan[];
}

export interface MetaPostCampaignResult {
  campaignId: string;
  plan: MetaPostCampaignPlan;
  posts: {
    adId: string;
    adSetId: string;
    creativeId: string;
    /** The Instagram media Meta made for an Instagram post's ad. */
    effectiveInstagramMediaId?: string;
  }[];
}

export interface CustomAudienceInfo {
  approximate_count_lower_bound?: number;
  approximate_count_upper_bound?: number;
  delivery_status?: { status?: string };
  description?: string;
  id: string;
  name: string;
  operation_status?: { description?: string; status?: number };
  subtype?: string;
  time_created?: string;
  time_updated?: string;
}

export type CustomAudienceSharingPermission =
  | "targeting"
  | "targeting_and_insights";

export interface CustomAudienceAdAccount {
  id: string;
}

export interface CustomAudienceSharingData {
  ad_acct_id: string;
  audience_share_status: string;
  business_id: string;
  errors: string[];
}

export interface ShareCustomAudienceResult {
  sharing_data: CustomAudienceSharingData[];
  success: boolean;
}

export type CustomAudienceSubtype =
  | "APP"
  | "CUSTOM"
  | "ENGAGEMENT"
  | "LOOKALIKE"
  | "OFFLINE"
  | "WEBSITE";

export type CustomAudienceCustomerFileSource =
  | "BOTH_USER_AND_PARTNER_PROVIDED"
  | "PARTNER_PROVIDED_ONLY"
  | "USER_PROVIDED_ONLY";

export interface CreateCustomAudienceInput {
  customerFileSource?: CustomAudienceCustomerFileSource;
  description?: string;
  name: string;
  pixelId?: string;
  retentionDays?: number;
  rule?: Record<string, unknown>;
  subtype: CustomAudienceSubtype;
}

/**
 * A lookalike takes no location. Graph API v27.0 rejects `country` and
 * `location_spec` in `lookalike_spec`, and from about 90 days after its
 * 2026-11-04 release every version does: the audience delivers to the
 * locations of the ad sets that target it.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version27.0
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/guides/lookalike-audiences
 */
interface CreateLookalikeAudienceBaseInput {
  country?: never;
  location_spec?: never;
  locationSpec?: never;
  name: string;
  originAudienceId: string;
}

export type CreateLookalikeAudienceInput =
  | (CreateLookalikeAudienceBaseInput & {
      ratio: number;
      type?: never;
    })
  | (CreateLookalikeAudienceBaseInput & {
      ratio?: never;
      type: "reach" | "similarity";
    });

export type AudienceSchemaField =
  | "COUNTRY"
  | "CT"
  | "DOBD"
  | "DOBM"
  | "DOBY"
  | "EMAIL"
  | "EXTERN_ID"
  | "FI"
  | "FN"
  | "GEN"
  | "LN"
  | "LOOKALIKE_VALUE"
  | "MADID"
  | "PAGEUID"
  | "PHONE"
  | "ST"
  | "ZIP";

export type AudienceUserValue = number | string;

export type AudienceDataSourceType =
  | "UNKNOWN"
  | "FILE_IMPORTED"
  | "EVENT_BASED"
  | "SEED_BASED"
  | "THIRD_PARTY_IMPORTED"
  | "COPY_PASTE"
  | "CONTACT_IMPORTER"
  | "HOUSEHOLD_AUDIENCE";

/**
 * Meta documents `data_source` as an object and defines its type/sub_type
 * enums. The reference does not state whether `sub_type` is required; this
 * package permits its omission.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/custom-audience/users
 */
export interface AudienceDataSource {
  sub_type?: string;
  type: AudienceDataSourceType;
}

export interface AudienceUploadSession {
  batch_seq: number;
  estimated_num_total: number;
  last_batch_flag: boolean;
  session_id: number | string;
}

export interface SyncAudienceUsersInput {
  appIds?: string[];
  data: AudienceUserValue[][];
  dataSource?: AudienceDataSource;
  igAccountIds?: string[];
  pageIds?: string[];
  schema: AudienceSchemaField[];
  session?: AudienceUploadSession;
}

export interface SyncAudienceUsersResult {
  audience_id: string;
  invalid_entry_samples?: unknown;
  num_invalid_entries: number;
  num_received: number;
  session_id?: number | string;
}

export interface LeadForm {
  id: string;
  name: string;
}

/** A lead form and the Page that owns it. */
export interface MetaLeadFormPage {
  id: string;
  page: { id: string };
  /** Connector evidence, not a Graph field. */
  providerRequestId?: string;
}

/** A lead form and the keys of the questions it asks. */
export interface MetaLeadFormQuestions {
  id: string;
  questionKeys: string[];
  /** Connector evidence, not a Graph field. */
  providerRequestId?: string;
}

export interface LeadFieldData {
  name: string;
  values: string[];
}

export interface LeadRecord {
  ad_id?: string;
  created_time: string;
  field_data: LeadFieldData[];
  form_id: string;
  id: string;
}

/**
 * Raw `leadgen` Page webhook value.
 *
 * @see https://developers.facebook.com/docs/graph-api/webhooks/reference/page/?version=v27.0#leadgen
 */
export interface MetaLeadgenWebhookValue {
  ad_id?: number | string;
  adgroup_id?: number | string;
  created_time: number | string;
  form_id: number | string;
  leadgen_id: number | string;
  page_id: number | string;
}

export interface MetaLeadgenWebhookChange {
  field: "leadgen";
  value: MetaLeadgenWebhookValue;
}

export interface MetaLeadgenWebhookEntry {
  changes: MetaLeadgenWebhookChange[];
  id: string;
  time: number;
}

export interface MetaLeadgenWebhookPayload {
  entry: MetaLeadgenWebhookEntry[];
  object: "page";
}

export type ConversionActionSource =
  | "app"
  | "business_messaging"
  | "chat"
  | "email"
  | "other"
  | "phone_call"
  | "physical_store"
  | "system_generated"
  | "website";

export type ConversionHashedUserDataValue = string | string[];

export interface ConversionUserData {
  anon_id?: string;
  client_ip_address?: string;
  client_user_agent?: string;
  country?: ConversionHashedUserDataValue;
  ct?: ConversionHashedUserDataValue;
  ctwa_clid?: string;
  db?: ConversionHashedUserDataValue;
  em?: ConversionHashedUserDataValue;
  external_id?: ConversionHashedUserDataValue;
  fb_login_id?: number;
  fbc?: string;
  fbp?: string;
  fn?: ConversionHashedUserDataValue;
  ge?: ConversionHashedUserDataValue;
  ig_account_id?: string;
  ig_sid?: string;
  lead_id?: number;
  ln?: ConversionHashedUserDataValue;
  page_id?: string;
  page_scoped_user_id?: string;
  ph?: ConversionHashedUserDataValue;
  st?: ConversionHashedUserDataValue;
  subscription_id?: string;
  zp?: ConversionHashedUserDataValue;
}

export interface ConversionEvent {
  action_source: ConversionActionSource;
  custom_data?: Record<string, unknown>;
  event_id?: string;
  event_name: string;
  event_source_url?: string;
  event_time: number;
  opt_out?: boolean;
  user_data: ConversionUserData;
}

export interface SendConversionEventsInput {
  events: ConversionEvent[];
  testEventCode?: string;
}

export interface SendConversionEventsResult {
  events_received: number;
  fbtrace_id?: string;
  messages?: string[];
}

export interface LongLivedUserTokenResult {
  access_token: string;
  expires_in?: number;
  token_type?: string;
}

export interface DebugTokenData {
  app_id?: string;
  application?: string;
  data_access_expires_at?: number;
  expires_at?: number;
  is_valid?: boolean;
  scopes?: string[];
  type?: string;
  user_id?: string;
}

export interface DebugTokenResult {
  data: DebugTokenData;
}

export interface ManagedPageInfo {
  access_token?: string;
  category?: string;
  fan_count?: number;
  followers_count?: number;
  id: string;
  link?: string;
  name: string;
}

export interface ReachEstimateInput {
  billingEvent?: MetaBillingEvent;
  optimizationGoal?: MetaOptimizationGoal;
  targeting: MetaTargetingSpec;
}

export interface ReachEstimateResult {
  estimate_ready?: boolean;
  users?: number;
}

export interface ActionValue {
  action_type: string;
  value: string;
}

export interface MetaAdsInsight {
  account_id?: string;
  action_values?: ActionValue[];
  actions?: ActionValue[];
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  age?: string;
  campaign_id?: string;
  campaign_name?: string;
  clicks?: string;
  conversion_rate_ranking?: string;
  cost_per_action_type?: ActionValue[];
  cost_per_inline_link_click?: string;
  cost_per_inline_post_engagement?: string;
  cost_per_outbound_click?: ActionValue[];
  cost_per_thruplay?: ActionValue[];
  cpc?: string;
  cpm?: string;
  cpp?: string;
  ctr?: string;
  date_start?: string;
  date_stop?: string;
  device_platform?: string;
  engagement_rate_ranking?: string;
  frequency?: string;
  gender?: string;
  impressions?: string;
  impression_device?: string;
  inline_link_click_ctr?: string;
  inline_link_clicks?: string;
  inline_post_engagement?: string;
  objective?: string;
  optimization_goal?: string;
  outbound_clicks?: ActionValue[];
  outbound_clicks_ctr?: ActionValue[];
  platform_position?: string;
  publisher_platform?: string;
  quality_ranking?: string;
  reach?: string;
  region?: string;
  spend?: string;
  unique_actions?: ActionValue[];
  unique_clicks?: string;
  unique_ctr?: string;
  video_30_sec_watched_actions?: ActionValue[];
  video_avg_time_watched_actions?: ActionValue[];
  video_continuous_2_sec_watched_actions?: ActionValue[];
  video_p100_watched_actions?: ActionValue[];
  video_p25_watched_actions?: ActionValue[];
  video_p50_watched_actions?: ActionValue[];
  video_p75_watched_actions?: ActionValue[];
  video_p95_watched_actions?: ActionValue[];
  video_play_actions?: ActionValue[];
  video_thruplay_watched_actions?: ActionValue[];
  website_purchase_roas?: ActionValue[];
}

export interface CampaignSummary {
  id: string;
  name: string;
}

export interface AdLibraryResult {
  ad_creation_time: string;
  ad_creative_bodies?: string[];
  ad_creative_link_captions?: string[];
  ad_creative_link_descriptions?: string[];
  ad_creative_link_titles?: string[];
  ad_delivery_start_time: string;
  ad_delivery_stop_time?: string;
  ad_snapshot_url: string;
  bylines?: string;
  currency?: string;
  estimated_audience_size?: { lower_bound: number; upper_bound: number };
  id: string;
  impressions?: { lower_bound: number; upper_bound: number };
  languages?: string[];
  page_id: string;
  page_name: string;
  publisher_platforms?: string[];
  spend?: { lower_bound: number; upper_bound: number };
}

export interface AdvertiserSummary {
  activeAds: number;
  latestAd?: string;
  name: string;
  platforms: string[];
  spendRange?: { lower_bound: number; upper_bound: number };
  totalAds: number;
}
