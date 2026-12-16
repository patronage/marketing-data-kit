import {
  prepareBodyCredentialRequest,
  unwrapBatchResponse,
} from "./body-credential-transport.js";
import {
  assertCallToAction,
  boostCallToAction,
  resolveBoostDelivery,
  resolveSpecialAdCategoryCountry,
} from "./boost-options.js";
import { assertLookalikeTakesNoLocation } from "./lookalike-location.js";
import { MetaAdsAmbiguousWriteError } from "./meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import { MetaAdsContractDriftError } from "./meta-ads-contract-drift-error.js";
import { MetaAdsTransientWriteError } from "./meta-ads-transient-write-error.js";
import { DEFAULT_META_GRAPH_API_VERSION } from "./provider-version.js";
import {
  isMetaRateLimitCode,
  MetaRateLimitBudget,
  resolveMetaRateLimitPolicy,
} from "./rate-limit.js";
import type {
  MetaRateLimitPolicy,
  ResolvedMetaRateLimitPolicy,
} from "./rate-limit.js";
/* oxlint-disable no-use-before-define, require-await -- The fetch adapter preserves the public promise-based client interface; several methods return an existing request promise directly, and the factory intentionally precedes its private implementation. */
import { attachRequestTrace } from "./request-trace.js";
import { readbackFields, validateReadback } from "./resource-readback.js";
import type {
  AdLibraryResult,
  AdvertiserSummary,
  AudienceSchemaField,
  CampaignSummary,
  CreateAdCreativeInput,
  CreateAdInput,
  CreateAdSetInput,
  CreateCampaignInput,
  CreateCustomAudienceInput,
  CreateLookalikeAudienceInput,
  CustomAudienceAdAccount,
  CustomAudienceInfo,
  CustomAudienceSharingData,
  CustomAudienceSharingPermission,
  DebugTokenResult,
  GraphApiError,
  GraphApiResponse,
  LeadFieldData,
  LeadForm,
  LeadRecord,
  LongLivedUserTokenResult,
  ManagedPageInfo,
  MetaAd,
  MetaAdCreative,
  MetaAdImage,
  MetaAdVideo,
  MetaCampaignBudgetState,
  MetaAdSet,
  MetaCampaign,
  MetaCampaignStatus,
  MetaLeadFormPage,
  MetaLeadFormQuestions,
  MetaPostCampaignAdPlan,
  MetaPostCampaignInput,
  MetaPostCampaignPlan,
  MetaPostCampaignPostInput,
  MetaAdAccount,
  MetaAdAccountActivity,
  MetaAdAccountStatus,
  MetaAdLabel,
  MetaAdLabelApplyResult,
  MetaAdLabelSyncResult,
  MetaAdPreview,
  MetaAdPreviewFormat,
  MetaAsyncInsightsJob,
  MetaAsyncInsightsJobCreateResult,
  MetaAdsActionAttributionWindow,
  MetaAdsInsightBreakdownPreset,
  MetaAdsInsight,
  MetaAdsInsightLevel,
  MetaAutomatedRule,
  MetaAutomatedRuleStatus,
  MetaMutationIdResult,
  MetaMutationUpdateResult,
  MetaAdAccountInstagramAccount,
  MetaPageAccess,
  MetaTokenPermission,
  MetaInstagramMedia,
  MetaPageInstagramAccount,
  MetaPagePost,
  MetaMutationSuccessResult,
  MetaTargetingSentenceLine,
  MetaValidateCreateInput,
  MetaValidationResult,
  ReachEstimateInput,
  ReachEstimateResult,
  SendConversionEventsInput,
  SendConversionEventsResult,
  ShareCustomAudienceResult,
  SyncAudienceUsersInput,
  SyncAudienceUsersResult,
  UpdateAdInput,
  UpdateAdSetInput,
  UpdateCampaignInput,
  UploadAdImageInput,
  UploadAdImageResult,
  UploadAdVideoInput,
  UploadAdVideoResult,
} from "./types.js";

const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";
const GRAPH_RETRY_BASE_DELAY_MS = 500;
const GRAPH_RETRY_MAX_ATTEMPTS = 3;
const INSIGHTS_MAX_RESULTS = 5000;
const ASYNC_INSIGHTS_JOB_FIELDS = [
  "id",
  "account_id",
  "async_status",
  "async_percent_completion",
  "date_start",
  "date_stop",
  "time_ref",
  "time_completed",
  "error_code",
  "error_message",
  "error_subcode",
  "error_user_msg",
  "error_user_title",
].join(",");
const AD_ACCOUNT_FIELDS = [
  "id",
  "account_id",
  "name",
  "account_status",
  "currency",
  "timezone_id",
  "timezone_name",
  "timezone_offset_hours_utc",
  "spend_cap",
  "amount_spent",
  "balance",
  "funding_source",
].join(",");
// Local URL-construction hardening. Meta's Graph API overview does not
// prescribe this validation; we apply it before interpolating caller input.
const GRAPH_OBJECT_ID_PATTERN = /^[0-9_]+$/u;
const AD_ACCOUNT_REQUIRED_STRING_FIELDS = [
  "id",
  "account_id",
  "name",
  "currency",
] as const satisfies readonly (keyof MetaAdAccount)[];
const AD_ACCOUNT_OPTIONAL_STRING_FIELDS = [
  "spend_cap",
  "amount_spent",
  "balance",
  "funding_source",
] as const satisfies readonly (keyof MetaAdAccount)[];
const AD_ACCOUNT_STATUSES = new Set<number>([
  1, 2, 3, 7, 8, 9, 100, 101, 201, 202,
] as const satisfies readonly MetaAdAccountStatus[]);
const AD_ACCOUNT_ACTIVITY_FIELDS = [
  "actor_id",
  "actor_name",
  "application_id",
  "application_name",
  "date_time_in_timezone",
  "event_time",
  "event_type",
  "translated_event_type",
  "object_id",
  "object_name",
  "object_type",
  "extra_data",
].join(",");
const AUTOMATED_RULE_FIELDS = [
  "id",
  "name",
  "account_id",
  "status",
  "disable_error_code",
  "created_by",
  "created_time",
  "updated_time",
  "evaluation_spec",
  "execution_spec",
  "schedule_spec",
].join(",");
const AD_LABEL_FIELDS = ["id", "name"].join(",");
const LEAD_FORM_FIELDS = ["id", "name"].join(",");
const LEAD_FIELDS = [
  "id",
  "created_time",
  "ad_id",
  "form_id",
  "field_data",
].join(",");
const AUDIENCE_USERS_MAX_RECORDS = 10_000;
const CONVERSION_EVENTS_MAX_BATCH_SIZE = 1000;
const DIRECT_VIDEO_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
/** How many of the account's newest videos a video lookup reads at most. */
const AD_VIDEO_LOOKUP_MAX_RESULTS = 1000;
const HASHED_CONVERSION_USER_DATA_FIELDS = [
  "country",
  "ct",
  "db",
  "em",
  "fn",
  "ge",
  "ln",
  "ph",
  "st",
  "zp",
] as const;
const HASHED_AUDIENCE_SCHEMA_FIELDS = new Set<AudienceSchemaField>([
  "COUNTRY",
  "CT",
  "DOBD",
  "DOBM",
  "DOBY",
  "EMAIL",
  "FI",
  "FN",
  "GEN",
  "LN",
  "PHONE",
  "ST",
  "ZIP",
]);
const NUMERIC_ID_PATTERN = /^\d+$/u;
const SHA256_HEX_PATTERN = /^[\da-f]{64}$/u;
const COMMON_FIELDS = [
  "impressions",
  "reach",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
  "cpp",
  "spend",
  "frequency",
  "unique_clicks",
  "unique_ctr",
  "inline_link_clicks",
  "inline_link_click_ctr",
  "inline_post_engagement",
  "outbound_clicks",
  "outbound_clicks_ctr",
  "cost_per_inline_link_click",
  "cost_per_inline_post_engagement",
  "cost_per_outbound_click",
  "cost_per_unique_click",
  "actions",
  "cost_per_action_type",
  "unique_actions",
  "cost_per_unique_action_type",
  "action_values",
  "video_thruplay_watched_actions",
  "cost_per_thruplay",
  "video_play_actions",
  "video_avg_time_watched_actions",
  "video_continuous_2_sec_watched_actions",
  "video_p25_watched_actions",
  "video_p50_watched_actions",
  "video_p75_watched_actions",
  "video_p95_watched_actions",
  "video_p100_watched_actions",
  "video_30_sec_watched_actions",
  "website_purchase_roas",
];
export const INSIGHT_FIELDS_BY_LEVEL: Record<MetaAdsInsightLevel, string> = {
  ad: [
    "ad_id",
    "ad_name",
    "adset_id",
    "adset_name",
    "campaign_id",
    "campaign_name",
    ...COMMON_FIELDS,
    "quality_ranking",
    "engagement_rate_ranking",
    "conversion_rate_ranking",
  ].join(","),
  adset: [
    "adset_id",
    "adset_name",
    "campaign_id",
    "campaign_name",
    "optimization_goal",
    ...COMMON_FIELDS,
  ].join(","),
  campaign: [
    "campaign_id",
    "campaign_name",
    "objective",
    ...COMMON_FIELDS,
  ].join(","),
};
const AD_LIBRARY_FIELDS = [
  "id",
  "ad_creation_time",
  "ad_delivery_start_time",
  "ad_delivery_stop_time",
  "ad_creative_bodies",
  "ad_creative_link_captions",
  "ad_creative_link_titles",
  "ad_creative_link_descriptions",
  "ad_snapshot_url",
  "page_id",
  "page_name",
  "publisher_platforms",
  "estimated_audience_size",
  "impressions",
  "spend",
  "currency",
  "bylines",
  "languages",
].join(",");
export const INSIGHT_BREAKDOWN_PRESETS: Record<
  MetaAdsInsightBreakdownPreset,
  { actionBreakdowns?: string[]; breakdowns?: string[] }
> = {
  action: { actionBreakdowns: ["action_type"] },
  age: { breakdowns: ["age"] },
  "age-gender": { breakdowns: ["age", "gender"] },
  device: { breakdowns: ["device_platform"] },
  gender: { breakdowns: ["gender"] },
  placement: { breakdowns: ["publisher_platform", "platform_position"] },
  platform: { breakdowns: ["publisher_platform"] },
  region: { breakdowns: ["region"] },
};

export interface CreateMetaAdsClientOptions {
  accessToken: string;
  adAccountId: string;
  /**
   * The ad account's currency, such as USD or JPY. Money is sent in Meta's
   * minor units, which are hundredths for most currencies and whole units for
   * a few (JPY, KRW, and others). Without it the client assumes hundredths.
   */
  accountCurrency?: string;
  apiVersion?: string;
  /**
   * With `credentialTransport: "body"`, the client computes each request's
   * `appsecret_proof` for its own token, including a Page token a request
   * supplies, from this secret. A given `appSecretProof` for `accessToken` is
   * used as-is for that token.
   */
  appSecret?: string;
  appSecretProof?: string;
  /**
   * `query` (the default) sends `access_token` in the URL. `body` keeps every
   * token and proof out of request URLs: POSTs carry them as form fields, and
   * reads go as one-request Graph batches.
   */
  credentialTransport?: "body" | "query";
  fetch?: typeof fetch;
  graphBaseUrl?: string;
  /**
   * Hears Meta's trace (x-fb-trace-id, else x-fb-request-id), or none, of
   * each successful answer, so a host can name a read that succeeded. A
   * failed request never reports here: its trace, or none, travels on the
   * error it throws, after the client's credential-echo filter (#3182 r4).
   */
  onProviderRequestId?: (providerRequestId: string | undefined) => void;
  /**
   * How long one request keeps retrying when Meta throttles it (Graph codes
   * 4, 17, 32, 613, 80000–80014), reads and writes alike: Meta refuses a
   * throttled call before acting on it. When the budget runs out the request
   * throws MetaAdsRateLimitError. Defaults: 4 attempts, 30 s of waiting, no
   * deadline. Nothing is sent at or after `deadlineAt` (whole epoch ms),
   * across the client's calls: the call throws MetaAdsDeadlineError before
   * sending. A NaN, infinite, or out-of-range value throws here.
   */
  rateLimit?: MetaRateLimitPolicy;
}

export interface MetaAdsRequestOptions {
  accessToken?: string;
  appSecretProof?: string;
}

interface GraphRequestOptions extends MetaAdsRequestOptions {
  /** A validate-only POST, which writes nothing whatever Meta answers. */
  dryRun?: boolean;
  onTruncated?: () => void;
  onProviderRequestId?: (id: string) => void;
  body?: Record<string, unknown>;
  method?: "DELETE" | "GET" | "POST";
  params?: Record<string, boolean | number | string | undefined>;
}

interface GraphFormDataRequestOptions extends MetaAdsRequestOptions {
  formData: FormData;
}

interface InsightsInput extends MetaAdsRequestOptions {
  /** Receives the request id of each page, when Graph supplies one. */
  onProviderRequestId?: (id: string) => void;
  actionAttributionWindows?: MetaAdsActionAttributionWindow[];
  breakdown?: string;
  breakdownPreset?: MetaAdsInsightBreakdownPreset;
  campaignId?: string;
  fields?: string;
  level: MetaAdsInsightLevel;
  since: string;
  until: string;
}

interface InsightsPage {
  rows: MetaAdsInsight[];
  rowCount: number;
  limit: number;
  truncated: boolean;
}

export interface GetInsightsInput extends InsightsInput {
  adId?: string;
  adSetId?: string;
  time_increment?: 1;
}

export interface SearchAdLibraryInput extends MetaAdsRequestOptions {
  activeOnly?: boolean;
  category?: string;
  count?: number;
  country?: string;
  pageId?: string;
  platform?: "ALL" | "FACEBOOK" | "INSTAGRAM";
  query: string;
}

export interface FindCampaignByNameInput extends MetaAdsRequestOptions {
  name: string;
}

export interface CreateAsyncInsightsJobInput extends InsightsInput {
  limit?: number;
}

export interface GetAsyncInsightsJobInput extends MetaAdsRequestOptions {
  fields?: string;
  reportRunId: string;
}

export interface GetAsyncInsightsJobResultsInput extends MetaAdsRequestOptions {
  fields?: string;
  maxResults?: number;
  pageSize?: number;
  reportRunId: string;
}

export interface GetCampaignInput extends MetaAdsRequestOptions {
  campaignId: string;
}

export interface GetAdSetInput extends MetaAdsRequestOptions {
  adSetId: string;
}

export interface GetAdCreativeInput extends MetaAdsRequestOptions {
  creativeId: string;
}

export interface GetAdInput extends MetaAdsRequestOptions {
  adId: string;
}

export interface GetPagePostInput extends MetaAdsRequestOptions {
  postId: string;
}

export interface GetInstagramMediaInput extends MetaAdsRequestOptions {
  mediaId: string;
}

export interface GetPageInput extends MetaAdsRequestOptions {
  pageId: string;
}

interface ListInstagramAccountsInput extends MetaAdsRequestOptions {
  /** The account whose page decides the trace onRequestId hears. */
  lookingFor?: string;
  onRequestId?: (providerRequestId: string | undefined) => void;
}

interface GetPageAccessInput extends GetPageInput {
  /**
   * Receives Meta's trace for the page of GET /me/accounts that listed the
   * Page, or else for the last page read.
   */
  onRequestId?: (providerRequestId: string | undefined) => void;
}

export interface GetAdPreviewsInput extends MetaAdsRequestOptions {
  adFormat: MetaAdPreviewFormat;
  adId: string;
  dynamicCreativeSpec?: Record<string, unknown>;
  fields?: string;
  height?: number;
  locale?: string;
  width?: number;
}

export interface GenerateAdCreativePreviewsInput extends MetaAdsRequestOptions {
  adFormat: MetaAdPreviewFormat;
  creative: Record<string, unknown>;
  fields?: string;
  height?: number;
  locale?: string;
  width?: number;
}

export interface ListAdAccountActivitiesInput extends MetaAdsRequestOptions {
  businessId?: string;
  category?: string;
  fields?: string;
  maxResults?: number;
  /**
   * Called when the read stops at maxResults while Meta holds more, so a
   * caller can report truncated without reading a page it would discard.
   */
  onTruncated?: () => void;
  pageSize?: number;
  since?: number | string;
  until?: number | string;
}

interface ListAdImagesInput extends MetaAdsRequestOptions {
  /** Only these image hashes, when set. */
  hashes?: string[];
  maxResults?: number;
  /** Receives Meta's trace for the first page read. */
  onRequestId?: (providerRequestId: string | undefined) => void;
  /** Called when the read stops at maxResults while Meta holds more. */
  onTruncated?: () => void;
  pageSize?: number;
}

/** One ad image of an account, as `GET /act_<id>/adimages` reports it. */
interface MetaAdImageListing {
  account_id?: string;
  created_time?: string;
  hash: string;
  height?: number;
  id?: string;
  name?: string;
  status?: string;
  width?: number;
}

interface ListAccountObjectsInput extends MetaAdsRequestOptions {
  /** The most rows the list returns; 500 by default. */
  maxResults?: number;
  /** Receives Meta's trace for the first page read. */
  onRequestId?: (providerRequestId: string | undefined) => void;
  /**
   * Hears each page's rows with that page's trace before the next page is
   * requested. A throw stops the list there.
   */
  onPage?: (rows: MetaListedObject[], providerRequestId?: string) => void;
  /** Called when the read stops at maxResults while Meta holds more. */
  onTruncated?: () => void;
}

/**
 * One campaign, ad set or ad as its listing edge reports it. account_id
 * binds the row to an account; campaign_id and adset_id name its parents.
 */
interface MetaListedObject {
  account_id: string;
  adset_id?: string;
  campaign_id?: string;
  daily_budget?: string;
  effective_status: string;
  id: string;
  lifetime_budget?: string;
  name: string;
  status: string;
}

interface SearchAdTargetingInput extends MetaAdsRequestOptions {
  /** region: `type=adgeolocation` with `location_types ["region"]`; locale: `type=adlocale`. */
  kind: "locale" | "region";
  query: string;
  /** For regions, an ISO country code that narrows the search. */
  countryCode?: string;
  limit?: number;
  /** Receives Meta's trace for the first page read. */
  onRequestId?: (providerRequestId: string | undefined) => void;
}

/** One `GET /search` match for a targeting key. */
interface MetaTargetingSearchResult {
  country_code?: string;
  country_name?: string;
  key: number | string;
  name?: string;
  supports_city?: boolean;
  supports_region?: boolean;
  type?: string;
}

export interface CreateAutomatedRuleInput extends MetaAdsRequestOptions {
  evaluationSpec: Record<string, unknown>;
  executionSpec: Record<string, unknown>;
  name: string;
  scheduleSpec: Record<string, unknown>;
  status?: MetaAutomatedRuleStatus;
}

export interface ListAutomatedRulesInput extends MetaAdsRequestOptions {
  fields?: string;
  maxResults?: number;
  pageSize?: number;
}

export interface UpdateAutomatedRuleInput extends MetaAdsRequestOptions {
  evaluationSpec?: Record<string, unknown>;
  executionSpec?: Record<string, unknown>;
  name?: string;
  ruleId: string;
  scheduleSpec?: Record<string, unknown>;
  status?: MetaAutomatedRuleStatus;
}

export interface DeleteAutomatedRuleInput extends MetaAdsRequestOptions {
  ruleId: string;
}

export interface CreateAdLabelInput extends MetaAdsRequestOptions {
  name: string;
}

export interface ListAdLabelsInput extends MetaAdsRequestOptions {
  fields?: string;
  maxResults?: number;
  pageSize?: number;
}

/**
 * Lists forms owned by a Page. The access token must be a Page access token.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/create?version=v27.0#readform
 */
export interface ListLeadFormsInput extends MetaAdsRequestOptions {
  maxResults?: number;
  pageId: string;
  pageSize?: number;
}

/**
 * Lists the normalized targeting description for an ad.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/graph-api/reference/adgroup/targetingsentencelines?version=v27.0
 */
export interface ListAdTargetingSentenceLinesInput extends MetaAdsRequestOptions {
  adId: string;
  maxResults?: number;
  /** Receives Meta's trace for the read. */
  onRequestId?: (providerRequestId: string | undefined) => void;
  /** Called when Meta returns more lines than maxResults. */
  onTruncated?: () => void;
}

/**
 * Retrieves lead data using a Page or User access token with lead access.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/retrieving?version=v27.0#bulk-read
 */
/**
 * Reads which Page owns a lead form.
 *
 * @see https://developers.facebook.com/docs/graph-api/reference/lead-gen-form/
 */
export interface GetLeadFormPageInput extends MetaAdsRequestOptions {
  formId: string;
}

export interface GetLeadsInput extends MetaAdsRequestOptions {
  createdAfterUnix?: number;
  formId: string;
  maxResults?: number;
  /**
   * Called when the read stops at maxResults while Meta holds more, so a
   * caller can report truncated without reading a page it would discard.
   */
  onTruncated?: () => void;
  pageSize?: number;
}

/** @see https://developers.facebook.com/docs/marketing-api/reference/custom-audience/adaccounts/v27.0/ */
export interface ListCustomAudienceAdAccountsInput extends MetaAdsRequestOptions {
  audienceId: string;
  maxResults?: number;
  pageSize?: number;
  permissions?: CustomAudienceSharingPermission;
}

/** @see https://developers.facebook.com/docs/marketing-api/reference/custom-audience/ad_accounts/v27.0/ */
export interface ShareCustomAudienceInput extends MetaAdsRequestOptions {
  adAccountIds: string[];
  audienceId: string;
  permissions?: CustomAudienceSharingPermission;
  relationshipType?: string[];
  replace?: boolean;
}

export interface UnshareCustomAudienceInput extends MetaAdsRequestOptions {
  adAccountIds: string[];
  audienceId: string;
}

export interface SyncAdLabelsInput extends MetaAdsRequestOptions {
  fields?: string;
  names: string[];
}

export interface ApplyAdLabelsInput extends MetaAdsRequestOptions {
  labelIds: string[];
  objectIds: string[];
}

export interface MetaAdsClient {
  applyAdLabels: (
    input: ApplyAdLabelsInput
  ) => Promise<MetaAdLabelApplyResult[]>;
  createAd: (input: CreateAdInput) => Promise<MetaMutationIdResult>;
  createAdCreative: (
    input: CreateAdCreativeInput
  ) => Promise<MetaMutationIdResult>;
  createAdLabel: (input: CreateAdLabelInput) => Promise<MetaAdLabel>;
  createAdSet: (input: CreateAdSetInput) => Promise<MetaMutationIdResult>;
  createAsyncInsightsJob: (
    input: CreateAsyncInsightsJobInput
  ) => Promise<MetaAsyncInsightsJobCreateResult>;
  createAutomatedRule: (
    input: CreateAutomatedRuleInput
  ) => Promise<MetaMutationIdResult>;
  createCampaign: (input: CreateCampaignInput) => Promise<MetaMutationIdResult>;
  deleteObject: (input: { id: string }) => Promise<MetaMutationUpdateResult>;
  getCampaignBudgetState: (input: {
    campaignId: string;
  }) => Promise<MetaCampaignBudgetState>;
  /** Minor units per currency unit this client writes money in. */
  getMoneyOffset?: () => number;
  listChildIds: (input: {
    edge: "ads" | "adsets";
    excludeArchivedAds?: boolean;
    parentId: string;
  }) => Promise<string[]>;
  findAdImageByHash: (input: {
    hash: string;
  }) => Promise<MetaAdImage | undefined>;
  listAdImages: (input?: ListAdImagesInput) => Promise<MetaAdImageListing[]>;
  listCampaigns: (
    input?: ListAccountObjectsInput
  ) => Promise<MetaListedObject[]>;
  listAdSets: (
    input: ListAccountObjectsInput & { campaignId: string }
  ) => Promise<MetaListedObject[]>;
  listAds: (
    input: ListAccountObjectsInput & { adSetId: string }
  ) => Promise<MetaListedObject[]>;
  findAdVideoById: (input: { videoId: string }) => Promise<{
    video: MetaAdVideo | undefined;
    providerRequestId?: string;
  }>;
  getPageBackedInstagramAccount: (
    input: GetPageInput
  ) => Promise<{ id: string } | undefined>;
  searchAdTargeting: (
    input: SearchAdTargetingInput
  ) => Promise<MetaTargetingSearchResult[]>;
  createCustomAudience: (
    input: CreateCustomAudienceInput
  ) => Promise<MetaMutationIdResult>;
  createLookalikeAudience: (
    input: CreateLookalikeAudienceInput
  ) => Promise<MetaMutationIdResult>;
  deleteCustomAudience: (audienceId: string) => Promise<{ success: boolean }>;
  deleteAutomatedRule: (
    input: DeleteAutomatedRuleInput
  ) => Promise<MetaMutationSuccessResult>;
  findCampaignByName: (
    input: FindCampaignByNameInput
  ) => Promise<CampaignSummary | undefined>;
  findAdByName: (input: {
    adSetId: string;
    name: string;
  }) => Promise<{ id: string; name?: string } | undefined>;
  findAdCreativeByName: (input: {
    name: string;
  }) => Promise<{ id: string; name?: string } | undefined>;
  findAdSetByName: (input: {
    campaignId: string;
    name: string;
  }) => Promise<{ id: string; name?: string } | undefined>;
  getCampaign: (input: GetCampaignInput) => Promise<MetaCampaign>;
  getAdSet: (input: GetAdSetInput) => Promise<MetaAdSet>;
  getAdCreative: (input: GetAdCreativeInput) => Promise<MetaAdCreative>;
  getAd: (input: GetAdInput) => Promise<MetaAd>;
  getAdAccount: (input?: MetaAdsRequestOptions) => Promise<MetaAdAccount>;
  getInstagramMedia: (
    input: GetInstagramMediaInput
  ) => Promise<MetaInstagramMedia>;
  getPageInstagramAccount: (
    input: GetPageInput
  ) => Promise<MetaPageInstagramAccount>;
  getPageAccess: (
    input: GetPageAccessInput
  ) => Promise<MetaPageAccess | undefined>;
  getPagePost: (input: GetPagePostInput) => Promise<MetaPagePost>;
  getAdSetReachEstimate: (
    input: ReachEstimateInput
  ) => Promise<ReachEstimateResult>;
  generateAdCreativePreviews: (
    input: GenerateAdCreativePreviewsInput
  ) => Promise<MetaAdPreview[]>;
  getAdvertiserSummary: (
    input: SearchAdLibraryInput
  ) => Promise<AdvertiserSummary>;
  getAdPreviews: (input: GetAdPreviewsInput) => Promise<MetaAdPreview[]>;
  getAsyncInsightsJob: (
    input: GetAsyncInsightsJobInput
  ) => Promise<MetaAsyncInsightsJob>;
  getAsyncInsightsJobResults: (
    input: GetAsyncInsightsJobResultsInput
  ) => Promise<MetaAdsInsight[]>;
  /** Request includePagination for a bounded page. Array reads require complete results. */
  getInsights: FetchMetaAdsClient["getInsights"];
  getLeadFormPage: (input: GetLeadFormPageInput) => Promise<MetaLeadFormPage>;
  getLeadFormQuestions: (
    input: GetLeadFormPageInput
  ) => Promise<MetaLeadFormQuestions>;
  getLeads: (input: GetLeadsInput) => Promise<LeadRecord[]>;
  listAdAccountActivities: (
    input?: ListAdAccountActivitiesInput
  ) => Promise<MetaAdAccountActivity[]>;
  listInstagramAccounts: (
    input?: ListInstagramAccountsInput
  ) => Promise<MetaAdAccountInstagramAccount[]>;
  listAdTargetingSentenceLines: (
    input: ListAdTargetingSentenceLinesInput
  ) => Promise<MetaTargetingSentenceLine[]>;
  listAdLabels: (input?: ListAdLabelsInput) => Promise<MetaAdLabel[]>;
  listAutomatedRules: (
    input?: ListAutomatedRulesInput
  ) => Promise<MetaAutomatedRule[]>;
  inspectToken: (input: {
    appId: string;
    appSecret: string;
    token: string;
  }) => Promise<DebugTokenResult>;
  listCustomAudiences: () => Promise<CustomAudienceInfo[]>;
  listCustomAudienceAdAccounts: (
    input: ListCustomAudienceAdAccountsInput
  ) => Promise<CustomAudienceAdAccount[]>;
  listLeadForms: (input: ListLeadFormsInput) => Promise<LeadForm[]>;
  listManagedPages: (input?: {
    accessToken?: string;
  }) => Promise<ManagedPageInfo[]>;
  /** The permissions the client's token was granted or declined. */
  listTokenPermissions: () => Promise<MetaTokenPermission[]>;
  removeAudienceUsers: (
    audienceId: string,
    input: SyncAudienceUsersInput
  ) => Promise<SyncAudienceUsersResult>;
  searchAdLibrary: (input: SearchAdLibraryInput) => Promise<AdLibraryResult[]>;
  sendConversionEvents: (input: {
    events: SendConversionEventsInput;
    pixelId: string;
  }) => Promise<SendConversionEventsResult>;
  exchangeLongLivedUserToken: (input: {
    appId: string;
    appSecret: string;
    shortLivedToken: string;
  }) => Promise<LongLivedUserTokenResult>;
  syncAudienceUsers: (
    audienceId: string,
    input: SyncAudienceUsersInput
  ) => Promise<SyncAudienceUsersResult>;
  shareCustomAudience: (
    input: ShareCustomAudienceInput
  ) => Promise<ShareCustomAudienceResult>;
  syncAdLabels: (input: SyncAdLabelsInput) => Promise<MetaAdLabelSyncResult>;
  updateAd: (input: UpdateAdInput) => Promise<MetaMutationUpdateResult>;
  updateAdSet: (input: UpdateAdSetInput) => Promise<MetaMutationUpdateResult>;
  updateAutomatedRule: (
    input: UpdateAutomatedRuleInput
  ) => Promise<MetaMutationSuccessResult>;
  updateCampaign: (
    input: UpdateCampaignInput
  ) => Promise<MetaMutationUpdateResult>;
  unshareCustomAudience: (
    input: UnshareCustomAudienceInput
  ) => Promise<MetaMutationSuccessResult>;
  uploadAdImage: (input: UploadAdImageInput) => Promise<UploadAdImageResult>;
  uploadAdVideo: (input: UploadAdVideoInput) => Promise<UploadAdVideoResult>;
  validateCreate: (
    input: MetaValidateCreateInput
  ) => Promise<MetaValidationResult>;
}

export function createMetaAdsClient(
  options: CreateMetaAdsClientOptions
): MetaAdsClient {
  return new FetchMetaAdsClient(options);
}

export function extractAdPreviewUrl(
  preview: MetaAdPreview | string
): string | undefined {
  const body = typeof preview === "string" ? preview : preview.body;
  if (!body) {
    return undefined;
  }

  const match = body.match(
    /<iframe\b[^>]*\ssrc=(?:"(?<doubleQuoted>[^"]+)"|'(?<singleQuoted>[^']+)')[^>]*>/iu
  );
  const src = match?.groups?.doubleQuoted ?? match?.groups?.singleQuoted;
  if (!src) {
    return undefined;
  }

  const decoded = decodeHtmlAttribute(src);
  try {
    const url = new URL(decoded);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds a post-based campaign, which Meta and its users call a boost: one
 * campaign with an Advantage campaign budget, and for each existing post one
 * ad set restricted to that post's platform and one ad whose creative is the
 * post. Every name is unique within the plan so deployment can reconcile it.
 */
export function buildMetaPostCampaignPlan(
  input: MetaPostCampaignInput
): MetaPostCampaignPlan {
  if (input.posts.length === 0) {
    throw new Error("A post-based campaign needs at least one post.");
  }
  if (
    (input.lifetimeBudget === undefined) ===
    (input.dailyBudget === undefined)
  ) {
    throw new Error(
      "A post-based campaign takes one campaign budget: lifetimeBudget or dailyBudget."
    );
  }
  const status = input.status ?? "PAUSED";
  // A political campaign also flags each creative POLITICAL. Meta then requires
  // the Page to be authorized for political ads with an active disclaimer.
  // @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-creative (Ads About Social Issues, Elections, and Politics)
  const authorizationCategory = input.specialAdCategories?.includes(
    "ISSUES_ELECTIONS_POLITICS"
  )
    ? "POLITICAL"
    : undefined;
  const posts = input.posts.map((post, index) =>
    buildPostAdPlan(input, post, index, { authorizationCategory, status })
  );
  // Every ad set must run in the one country the special category names.
  const countries = posts.map(({ adSet }) =>
    resolveSpecialAdCategoryCountry(
      input.specialAdCategories,
      input.specialAdCategoryCountry,
      adSet.targeting
    )
  );
  if (new Set(countries.map((country) => JSON.stringify(country))).size > 1) {
    throw new Error(
      "Every ad set in a campaign with a special ad category must target the same country."
    );
  }
  const [specialAdCategoryCountry] = countries;
  return {
    campaign: {
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      dailyBudget: input.dailyBudget,
      lifetimeBudget: input.lifetimeBudget,
      name: input.name,
      // Each post resolved and checked the objective above.
      objective: input.objective ?? "OUTCOME_ENGAGEMENT",
      specialAdCategories: input.specialAdCategories,
      specialAdCategoryCountry,
      status,
    },
    posts,
  };
}

/** Placement keys Loop sets itself, so each ad set runs only on its post's platform. */
const PLACEMENT_KEY = /^(?:publisher_platforms|[a-z_]+_positions)$/u;

function buildPostAdPlan(
  input: MetaPostCampaignInput,
  post: MetaPostCampaignPostInput,
  index: number,
  shared: {
    authorizationCategory: "POLITICAL" | undefined;
    status: MetaCampaignStatus;
  }
): MetaPostCampaignAdPlan {
  const label = `post ${index + 1}`;
  if (Boolean(post.postId) === Boolean(post.instagramMediaId)) {
    throw new Error(
      `${label} needs exactly one of postId or instagramMediaId.`
    );
  }
  if (post.instagramMediaId && !input.instagramUserId) {
    throw new Error("Instagram posts require instagramUserId.");
  }
  // Validate the objective and goal pair and button before building anything.
  const delivery = resolveBoostDelivery({
    callToAction: post.callToAction,
    objective: input.objective,
    optimizationGoal: post.optimizationGoal,
  });
  const callToAction = post.callToAction
    ? boostCallToAction(post.callToAction)
    : undefined;
  const audience = post.targeting ?? { geo_locations: { countries: ["US"] } };
  if (Object.keys(audience).some((key) => PLACEMENT_KEY.test(key))) {
    throw new Error(
      `${label} targeting may not set placements: Loop runs each post only on its own platform.`
    );
  }
  const platform = post.instagramMediaId ? "instagram" : "facebook";
  const endTime = post.endTime ?? input.endTime;
  if (input.lifetimeBudget !== undefined && !endTime) {
    throw new Error(
      `A lifetime budget needs an end time on every ad set: set endTime for ${label}.`
    );
  }
  if (
    endTime &&
    input.startTime &&
    Date.parse(endTime) <= Date.parse(input.startTime)
  ) {
    throw new Error(`${label} must end after the campaign starts.`);
  }
  const name = `${input.name} - ${index + 1} ${platform === "instagram" ? "Instagram" : "Facebook"}`;
  const { authorizationCategory, status } = shared;
  return {
    ad: {
      adsetId: "$adSetId",
      creativeId: "$creativeId",
      name: `${name} - Ad`,
      status,
    },
    adCreative: post.instagramMediaId
      ? {
          authorizationCategory,
          callToAction,
          instagramUserId: input.instagramUserId,
          name: `${name} - Creative`,
          objectId: input.pageId,
          sourceInstagramMediaId: post.instagramMediaId,
        }
      : {
          authorizationCategory,
          callToAction,
          name: `${name} - Creative`,
          objectStoryId: post.postId,
        },
    adSet: {
      billingEvent: "IMPRESSIONS",
      campaignId: "$campaignId",
      destinationType: delivery.destinationType,
      endTime,
      name: `${name} - Ad Set`,
      optimizationGoal: delivery.optimizationGoal,
      promotedObject: { page_id: input.pageId },
      startTime: input.startTime,
      status,
      targeting: { ...audience, publisher_platforms: [platform] },
    },
  };
}

class FetchMetaAdsClient implements MetaAdsClient {
  private readonly accessToken: string;
  private readonly adAccountId: string;
  private readonly moneyOffset: number;
  private readonly apiVersion: string;
  private readonly appSecret: string | undefined;
  private readonly appSecretProof: string | undefined;
  private readonly credentialTransport: "body" | "query";
  private readonly fetchImpl: typeof fetch;
  private readonly graphBaseUrl: string;
  private readonly onProviderRequestId?: (
    providerRequestId: string | undefined
  ) => void;
  private readonly rateLimitPolicy: ResolvedMetaRateLimitPolicy;

  constructor(options: CreateMetaAdsClientOptions) {
    if (!options.accessToken.trim()) {
      throw new Error("Meta accessToken is required.");
    }
    if (!options.adAccountId.trim()) {
      throw new Error("Meta adAccountId is required.");
    }

    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (!fetchImpl) {
      throw new Error("A fetch implementation is required.");
    }

    this.accessToken = options.accessToken;
    this.adAccountId = options.adAccountId;
    this.moneyOffset = metaCurrencyOffset(options.accountCurrency ?? "USD");
    this.apiVersion = options.apiVersion ?? DEFAULT_META_GRAPH_API_VERSION;
    this.appSecret = options.appSecret;
    this.appSecretProof = options.appSecretProof;
    this.credentialTransport = options.credentialTransport ?? "query";
    // Workers' fetch throws "Illegal invocation" when called as a method of
    // another object, so the client calls it only as a plain function.
    this.fetchImpl = (input, init) => fetchImpl(input, init);
    this.graphBaseUrl = options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL;
    if (options.onProviderRequestId) {
      this.onProviderRequestId = options.onProviderRequestId;
    }
    this.rateLimitPolicy = resolveMetaRateLimitPolicy(options.rateLimit);
  }

  private async request<T>(
    path: string,
    options: GraphRequestOptions = {}
  ): Promise<T> {
    const result = await this.requestWithEvidence<T>(path, options);
    return result.data;
  }

  private async requestWithEvidence<T>(
    path: string,
    options: GraphRequestOptions = {}
  ): Promise<{ data: T; providerRequestId?: string }> {
    const body = buildRequestBody(options.body);
    const { json, response, trace } = await this.fetchJsonWithRetry<
      GraphApiResponse<T> | T
    >(this.buildUrl(path, options), {
      body,
      headers: body
        ? { "content-type": "application/x-www-form-urlencoded" }
        : undefined,
      method: options.method ?? "GET",
    });

    if (isGraphApiErrorResponse<T>(json)) {
      const method = options.method ?? "GET";
      throw method === "GET" || options.dryRun
        ? new MetaAdsApiError(json.error)
        : this.writeError(json.error, { method, path, response });
    }

    if (!response.ok) {
      throw new MetaAdsApiError({
        code: response.status,
        fbtrace_id: trace,
        message: `Meta Graph API request failed: HTTP ${response.status}`,
        type: "HTTPError",
      });
    }

    return { data: json as T, providerRequestId: trace };
  }

  private async requestMutationId(
    path: string,
    options: GraphRequestOptions
  ): Promise<MetaMutationIdResult> {
    const { data, providerRequestId } =
      await this.requestWithEvidence<MetaMutationIdResult>(path, options);
    return providerRequestId ? { ...data, providerRequestId } : data;
  }

  private async requestUpdate(
    path: string,
    options: GraphRequestOptions
  ): Promise<MetaMutationUpdateResult> {
    const { data, providerRequestId } = await this.requestWithEvidence<unknown>(
      path,
      options
    );
    if (!isRecord(data) || typeof data.success !== "boolean") {
      // The write was sent and Meta answered, but not with the documented
      // result, so whether it applied is unknown.
      throw new MetaAdsAmbiguousWriteError({
        method: "POST",
        path: `/${this.apiVersion}${path}`,
        providerRequestId,
      });
    }
    const result = { success: data.success };
    return providerRequestId ? { ...result, providerRequestId } : result;
  }

  private async requestFormData<T>(
    path: string,
    options: GraphFormDataRequestOptions
  ): Promise<{ data: T; providerRequestId?: string }> {
    const { json, response, trace } = await this.fetchJsonWithRetry<
      GraphApiResponse<T> | T
    >(this.buildUrl(path, options), {
      body: options.formData,
      method: "POST",
    });

    if (isGraphApiErrorResponse<T>(json)) {
      throw this.writeError(json.error, { method: "POST", path, response });
    }

    if (!response.ok) {
      throw new MetaAdsApiError({
        code: response.status,
        fbtrace_id: trace,
        message: `Meta Graph API request failed: HTTP ${response.status}`,
        type: "HTTPError",
      });
    }

    return { data: json as T, providerRequestId: trace };
  }

  /**
   * The error for a Graph error answer to a sent write: a transient one
   * (code 1 or 2, or is_transient) may have landed, and any other is Meta
   * refusing the write (#2831).
   */
  private writeError(
    error: GraphApiError,
    request: { method: string; path: string; response: Response }
  ): MetaAdsApiError {
    return isTransientGraphError(error)
      ? new MetaAdsTransientWriteError(error, {
          method: request.method,
          path: `/${this.apiVersion}${request.path}`,
          status: request.response.status,
        })
      : new MetaAdsApiError(error);
  }

  async createCampaign(
    input: CreateCampaignInput
  ): Promise<MetaMutationIdResult> {
    return this.requestMutationId(`/${this.adAccountId}/campaigns`, {
      body: campaignBody(input, this.moneyOffset),
      method: "POST",
    });
  }

  async createAdSet(input: CreateAdSetInput): Promise<MetaMutationIdResult> {
    assertAdSetBid(input);
    return this.requestMutationId(`/${this.adAccountId}/adsets`, {
      body: adSetBody(input, this.moneyOffset),
      method: "POST",
    });
  }

  async createAdCreative(
    input: CreateAdCreativeInput
  ): Promise<MetaMutationIdResult> {
    assertAdCreativeInput(input);
    return this.requestMutationId(`/${this.adAccountId}/adcreatives`, {
      body: adCreativeBody(input),
      method: "POST",
    });
  }

  async createAd(input: CreateAdInput): Promise<MetaMutationIdResult> {
    return this.requestMutationId(`/${this.adAccountId}/ads`, {
      body: adBody(input),
      method: "POST",
    });
  }

  /**
   * Sends a create with `execution_options=["validate_only"]`: Meta runs its
   * checks and answers `{ success: true }` or the error the create would hit,
   * and writes nothing.
   * @see https://developers.facebook.com/docs/marketing-api/reference/ad-account/campaigns#parameters
   */
  async validateCreate(
    request: MetaValidateCreateInput
  ): Promise<MetaValidationResult> {
    const { body, edge } = validateCreateRequest(request, this.moneyOffset);
    const { data, providerRequestId } = await this.requestWithEvidence<unknown>(
      `/${this.adAccountId}/${edge}`,
      {
        body: {
          ...body,
          execution_options: JSON.stringify(["validate_only"]),
        },
        dryRun: true,
        method: "POST",
      }
    );
    // A validate-only answer carries no id; one that does may have created
    // the object, so its outcome is unknown.
    if (isRecord(data) && data.id !== undefined) {
      throw new MetaAdsAmbiguousWriteError({
        method: "POST",
        path: `/${this.apiVersion}/${this.adAccountId}/${edge}`,
        providerRequestId,
      });
    }
    const success = isRecord(data) && data.success === true;
    return providerRequestId ? { providerRequestId, success } : { success };
  }

  /** Deletes a campaign, ad set, ad, or ad creative by ID. */
  async deleteObject(input: { id: string }): Promise<MetaMutationUpdateResult> {
    assertGraphObjectId(input.id, "Object ID");
    return this.requestUpdate(`/${input.id}`, { method: "DELETE" });
  }

  getMoneyOffset(): number {
    return this.moneyOffset;
  }

  /**
   * A delete must include archived children across all pages. Code Mode can
   * exclude terminal ads before bounding the number of individual readbacks.
   */
  async listChildIds(input: {
    edge: "ads" | "adsets";
    excludeArchivedAds?: boolean;
    parentId: string;
  }): Promise<string[]> {
    assertGraphObjectId(input.parentId, "Parent ID");
    const liveAds = input.edge === "ads" && input.excludeArchivedAds;
    const statuses = UNDELETED_EFFECTIVE_STATUSES[input.edge];
    const children = await this.requestAllPages<{
      id: string;
      status?: string;
    }>(`/${input.parentId}/${input.edge}`, {
      params: {
        effective_status: JSON.stringify(
          liveAds ? statuses.filter((value) => value !== "ARCHIVED") : statuses
        ),
        fields: liveAds ? "id,status" : "id",
        limit: 200,
      },
    });
    // Only an explicit terminal status can skip the full ad and creative checks.
    return children
      .filter(
        ({ status }) =>
          !liveAds || (status !== "ARCHIVED" && status !== "DELETED")
      )
      .map(({ id }) => id);
  }

  /**
   * Reads a campaign's budget, bid strategy, end, and budget sharing, and,
   * as explicit edges, its scheduled budget increases, its ad sets (budget,
   * end, bidding), and each ad set's scheduled increases and ads (with any
   * ad-level bid). Each edge must answer with a data array; a missing one is
   * contract drift, and a paged edge or a malformed row marks the read
   * incomplete. The campaign must be in this account.
   * @see https://developers.facebook.com/docs/marketing-api/bidding/guides/budget-scheduling
   */
  async getCampaignBudgetState(input: {
    campaignId: string;
  }): Promise<MetaCampaignBudgetState> {
    assertGraphObjectId(input.campaignId, "Campaign ID");
    const operation = `/${input.campaignId}`;
    const { data, providerRequestId } = await this.requestWithEvidence<unknown>(
      operation,
      {
        params: {
          fields: ["id", "account_id", ...CAMPAIGN_BUDGET_FIELDS].join(","),
        },
      }
    );
    if (
      !(isRecord(data) && typeof data.id === "string") ||
      data.account_id !== this.adAccountId.replace(/^act_/u, "")
    ) {
      throw this.driftError(operation, providerRequestId);
    }
    const [campaignSchedules, adSetEdge] = await Promise.all([
      this.readBudgetEdge(
        `${operation}/budget_schedules`,
        BUDGET_SCHEDULE_FIELDS
      ),
      this.readBudgetEdge(`${operation}/adsets`, [
        "id",
        ...AD_SET_BUDGET_FIELDS,
      ]),
    ]);
    let complete = campaignSchedules.complete && adSetEdge.complete;
    const adSets: MetaCampaignBudgetState["adSets"] = [];
    for (const adSet of adSetEdge.data) {
      if (typeof adSet.id !== "string") {
        complete = false;
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each ad set's edges are read in turn, bounded by one page of ad sets.
      const schedules = await this.readBudgetEdge(
        `/${adSet.id}/budget_schedules`,
        BUDGET_SCHEDULE_FIELDS
      );
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- as above.
      const ads = await this.readBudgetEdge(`/${adSet.id}/ads`, AD_BID_FIELDS);
      complete &&= schedules.complete && ads.complete;
      adSets.push({
        ...pick(adSet, AD_SET_BUDGET_FIELDS),
        ads: ads.data.map((ad) => ({ ...pick(ad, AD_BID_FIELDS) })),
        budgetSchedules: schedules.data.map((entry) => ({
          ...entry,
          id: String(entry.id ?? ""),
        })),
        id: adSet.id,
      });
    }
    return {
      adSets,
      budgetSchedules: campaignSchedules.data.map((entry) => ({
        ...entry,
        id: String(entry.id ?? ""),
      })),
      campaign: { ...pick(data, CAMPAIGN_BUDGET_FIELDS), id: data.id },
      complete,
    };
  }

  /** One page of a budget edge; a response with no data array is drift. */
  private async readBudgetEdge(
    path: string,
    fields: readonly string[]
  ): Promise<{ complete: boolean; data: Record<string, unknown>[] }> {
    const { data, providerRequestId } = await this.requestWithEvidence<unknown>(
      path,
      { params: { fields: fields.join(","), limit: BUDGET_STATE_PAGE } }
    );
    const edge = edgeData(data);
    if (!edge) {
      throw this.driftError(path, providerRequestId);
    }
    return edge;
  }

  /** Reads one ad image of this account by its content hash. */
  async findAdImageByHash(input: {
    hash: string;
  }): Promise<MetaAdImage | undefined> {
    assertNonBlankString(input.hash, "Ad image hash");
    const response = await this.request<{ data?: MetaAdImage[] }>(
      `/${this.adAccountId}/adimages`,
      {
        params: {
          fields: "hash,name,width,height,status",
          hashes: JSON.stringify([input.hash]),
        },
      }
    );
    return response.data?.find((image) => image.hash === input.hash);
  }

  /**
   * The ad account's video with this id, from the account's own video
   * library, so a found video is the account's. Meta documents no id filter
   * and no order on this edge, so Loop reads it page by page, in the order
   * Meta returns, and stops at the video or after
   * AD_VIDEO_LOOKUP_MAX_RESULTS videos: a video past that bound is not
   * found. providerRequestId is the trace of the page that decided: the
   * page holding the video, or the last page read when none did.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/advideos
   */
  async findAdVideoById(input: { videoId: string }): Promise<{
    video: MetaAdVideo | undefined;
    providerRequestId?: string;
  }> {
    assertGraphObjectId(input.videoId, "Ad video ID");
    let found: MetaAdVideo | undefined;
    let deciding: string | undefined;
    let seen = 0;
    await this.requestAllPages<MetaAdVideo>(
      `/${this.adAccountId}/advideos`,
      { params: { fields: "id,status", limit: 100 } },
      {
        itemGuard: isAdVideo,
        maxResults: AD_VIDEO_LOOKUP_MAX_RESULTS,
        onPageRead: (videos, providerRequestId) => {
          // Only the rows still inside the bound can match.
          const inBound = videos.slice(
            0,
            Math.max(AD_VIDEO_LOOKUP_MAX_RESULTS - seen, 0)
          );
          seen += videos.length;
          if (found === undefined) {
            found = inBound.find((video) => video.id === input.videoId);
            deciding = providerRequestId;
          }
        },
        stopAfter: () => found !== undefined,
      }
    );
    return deciding
      ? { providerRequestId: deciding, video: found }
      : { video: found };
  }

  /**
   * Lists the account's ad images, newest first as Meta orders them.
   * account_id binds each image to this account.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adimages
   */
  async listAdImages(
    input: ListAdImagesInput = {}
  ): Promise<MetaAdImageListing[]> {
    return this.requestAllPages<MetaAdImageListing>(
      `/${this.adAccountId}/adimages`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: "account_id,hash,name,width,height,status,created_time",
          hashes: input.hashes ? JSON.stringify(input.hashes) : undefined,
          limit: input.pageSize ?? 100,
        },
      },
      {
        itemGuard: isAdImageListing,
        maxResults: input.maxResults,
        onRequestId: input.onRequestId,
        onTruncated: input.onTruncated,
      }
    );
  }

  /**
   * Lists the account's campaigns in every status but DELETED, as Meta
   * orders them. account_id binds each row to an account.
   * @see https://developers.facebook.com/docs/marketing-api/reference/ad-account/campaigns
   */
  async listCampaigns(
    input: ListAccountObjectsInput = {}
  ): Promise<MetaListedObject[]> {
    return this.listObjects(
      `/${this.adAccountId}/campaigns`,
      "campaigns",
      ["daily_budget", "lifetime_budget"],
      input
    );
  }

  /**
   * Lists a campaign's ad sets in every status but DELETED.
   * @see https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/adsets
   */
  async listAdSets(
    input: ListAccountObjectsInput & { campaignId: string }
  ): Promise<MetaListedObject[]> {
    assertGraphObjectId(input.campaignId, "Campaign ID");
    return this.listObjects(
      `/${input.campaignId}/adsets`,
      "adsets",
      ["campaign_id", "daily_budget", "lifetime_budget"],
      input
    );
  }

  /**
   * Lists an ad set's ads in every status but DELETED.
   * @see https://developers.facebook.com/docs/marketing-api/reference/ad-campaign/ads
   */
  async listAds(
    input: ListAccountObjectsInput & { adSetId: string }
  ): Promise<MetaListedObject[]> {
    assertGraphObjectId(input.adSetId, "Ad set ID");
    return this.listObjects(
      `/${input.adSetId}/ads`,
      "ads",
      ["campaign_id", "adset_id"],
      input
    );
  }

  /**
   * Pages through one list edge with a fixed query: the configured Graph
   * host, the edge, limit, fields and status filter on every page, and only
   * Meta's validated `paging.cursors.after` from the page before. A repeated
   * cursor, a malformed page or continuation is contract drift with that
   * page's trace. Page requests are bounded on their own, so empty pages
   * cannot loop: past the bound the list stops and reports truncated.
   */
  private async listObjects(
    path: string,
    edge: keyof typeof UNDELETED_EFFECTIVE_STATUSES,
    extraFields: readonly string[],
    input: ListAccountObjectsInput
  ): Promise<MetaListedObject[]> {
    const maxResults = Math.min(
      input.maxResults ?? LIST_MAX_RESULTS,
      LIST_MAX_RESULTS
    );
    const params = {
      // Without a filter Meta leaves out archived objects.
      effective_status: JSON.stringify(UNDELETED_EFFECTIVE_STATUSES[edge]),
      fields: [
        "id",
        "account_id",
        "name",
        "status",
        "effective_status",
        ...extraFields,
      ].join(","),
      limit: LIST_PAGE_SIZE,
    };
    const state = {
      cursors: new Set<string>(),
      pagesLeft: Math.ceil(maxResults / LIST_PAGE_SIZE) + 1,
      rows: [] as MetaListedObject[],
    };
    return this.listFrom(path, params, maxResults, input, state);
  }

  /** One list page, then the next by its cursor, until a stop. */
  private async listFrom(
    path: string,
    params: Record<string, number | string>,
    maxResults: number,
    input: ListAccountObjectsInput,
    state: {
      cursors: Set<string>;
      pagesLeft: number;
      rows: MetaListedObject[];
    },
    after?: string
  ): Promise<MetaListedObject[]> {
    const { cursors, rows } = state;
    if (state.pagesLeft <= 0) {
      // Meta still offered a page after the page bound.
      input.onTruncated?.();
      return rows;
    }
    state.pagesLeft -= 1;
    const { data, providerRequestId } = await this.requestWithEvidence<unknown>(
      path,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: after ? { ...params, after } : params,
      }
    );
    if (!after) {
      input.onRequestId?.(providerRequestId);
    }
    const listed = listPage(data);
    if (!listed) {
      throw this.driftError(path, providerRequestId);
    }
    // A repeated cursor is drift even on the page that reaches the cap.
    const { after: cursor } = listed;
    if (cursor !== undefined && cursors.has(cursor)) {
      throw this.driftError(path, providerRequestId);
    }
    input.onPage?.(listed.rows, providerRequestId);
    rows.push(...listed.rows);
    if (rows.length >= maxResults) {
      if (rows.length > maxResults || cursor !== undefined) {
        input.onTruncated?.();
      }
      return rows.slice(0, maxResults);
    }
    if (cursor === undefined) {
      return rows;
    }
    cursors.add(cursor);
    return this.listFrom(path, params, maxResults, input, state, cursor);
  }

  /**
   * Finds Meta's region or locale keys for ad set targeting. Reads Meta's
   * public targeting catalog; it names no account.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/targeting-search
   */
  async searchAdTargeting(
    input: SearchAdTargetingInput
  ): Promise<MetaTargetingSearchResult[]> {
    assertNonBlankString(input.query, "Targeting search query");
    const limit = input.limit ?? 25;
    const params =
      input.kind === "region"
        ? {
            country_code: input.countryCode,
            limit,
            location_types: JSON.stringify(["region"]),
            q: input.query,
            type: "adgeolocation",
          }
        : { limit, q: input.query, type: "adlocale" };
    return this.requestAllPages<MetaTargetingSearchResult>(
      "/search",
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params,
      },
      {
        itemGuard: isTargetingSearchResult,
        maxResults: limit,
        onRequestId: input.onRequestId,
      }
    );
  }

  async createAdLabel(input: CreateAdLabelInput): Promise<MetaAdLabel> {
    assertNonBlankString(input.name, "Ad label name");

    const result = await this.request<MetaAdLabel>(
      `/${this.adAccountId}/adlabels`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: { name: input.name },
        method: "POST",
      }
    );

    return { ...result, name: result.name ?? input.name };
  }

  async createAutomatedRule(
    input: CreateAutomatedRuleInput
  ): Promise<MetaMutationIdResult> {
    return this.request<MetaMutationIdResult>(
      `/${this.adAccountId}/adrules_library`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: buildAutomatedRuleBody(input),
        method: "POST",
      }
    );
  }

  async updateCampaign(
    input: UpdateCampaignInput
  ): Promise<MetaMutationUpdateResult> {
    assertCompatibleBudgetUpdate(
      input.dailyBudget,
      input.lifetimeBudget,
      "Campaign update"
    );
    assertHasUpdateFields(
      {
        bidStrategy: input.bidStrategy,
        dailyBudget: input.dailyBudget,
        endTime: input.endTime,
        lifetimeBudget: input.lifetimeBudget,
        startTime: input.startTime,
        status: input.status,
      },
      "Campaign update"
    );

    return this.requestUpdate(`/${input.campaignId}`, {
      body: {
        bid_strategy: input.bidStrategy,
        daily_budget: toMinorCurrency(input.dailyBudget, this.moneyOffset),
        lifetime_budget: toMinorCurrency(
          input.lifetimeBudget,
          this.moneyOffset
        ),
        start_time: input.startTime,
        stop_time: input.endTime,
        status: input.status,
      },
      method: "POST",
    });
  }

  async updateAdSet(
    input: UpdateAdSetInput
  ): Promise<MetaMutationUpdateResult> {
    assertCompatibleBudgetUpdate(
      input.dailyBudget,
      input.lifetimeBudget,
      "Ad set update"
    );
    assertHasUpdateFields(
      {
        dailyBudget: input.dailyBudget,
        endTime: input.endTime,
        lifetimeBudget: input.lifetimeBudget,
        startTime: input.startTime,
        status: input.status,
      },
      "Ad set update"
    );

    return this.requestUpdate(`/${input.adSetId}`, {
      body: {
        daily_budget: toMinorCurrency(input.dailyBudget, this.moneyOffset),
        end_time: input.endTime,
        lifetime_budget: toMinorCurrency(
          input.lifetimeBudget,
          this.moneyOffset
        ),
        start_time: input.startTime,
        status: input.status,
      },
      method: "POST",
    });
  }

  /**
   * Updates an existing ad's status, name, or creative. Meta takes the new
   * creative as `creative={"creative_id":"<id>"}`, the same shape as create.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/adgroup?version=v27.0#Updating
   */
  async updateAd(input: UpdateAdInput): Promise<MetaMutationUpdateResult> {
    assertHasUpdateFields(
      {
        creativeId: input.creativeId,
        name: input.name,
        status: input.status,
      },
      "Ad update"
    );
    // RegExp#test coerces its argument, so a number or a one-element array
    // would pass the pattern; require a string first.
    if (
      input.creativeId !== undefined &&
      (typeof input.creativeId !== "string" ||
        !NUMERIC_ID_PATTERN.test(input.creativeId))
    ) {
      throw new Error("Ad update creativeId must be a bare numeric ID.");
    }
    if (input.name !== undefined) {
      if (typeof input.name !== "string") {
        throw new TypeError("Ad update name must be a string.");
      }
      assertNonBlankString(input.name, "Ad update name");
    }

    return this.requestUpdate(`/${input.adId}`, {
      body: {
        creative:
          input.creativeId === undefined
            ? undefined
            : JSON.stringify({ creative_id: input.creativeId }),
        name: input.name,
        status: input.status,
      },
      method: "POST",
    });
  }

  async updateAutomatedRule(
    input: UpdateAutomatedRuleInput
  ): Promise<MetaMutationSuccessResult> {
    assertHasUpdateFields(
      {
        evaluationSpec: input.evaluationSpec,
        executionSpec: input.executionSpec,
        name: input.name,
        scheduleSpec: input.scheduleSpec,
        status: input.status,
      },
      "Automated rule update"
    );

    return this.request<MetaMutationSuccessResult>(`/${input.ruleId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: buildAutomatedRuleBody(input),
      method: "POST",
    });
  }

  async deleteAutomatedRule(
    input: DeleteAutomatedRuleInput
  ): Promise<MetaMutationSuccessResult> {
    return this.request<MetaMutationSuccessResult>(`/${input.ruleId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      method: "DELETE",
    });
  }

  async applyAdLabels(
    input: ApplyAdLabelsInput
  ): Promise<MetaAdLabelApplyResult[]> {
    assertNonEmptyStringList(input.objectIds, "Ad label objectIds");
    assertNonEmptyStringList(input.labelIds, "Ad label labelIds");

    return Promise.all(
      input.objectIds.map(async (objectId) => {
        const result = await this.request<MetaMutationSuccessResult>(
          `/${objectId}/adlabels`,
          {
            accessToken: input.accessToken,
            appSecretProof: input.appSecretProof,
            body: {
              adlabels: JSON.stringify(
                input.labelIds.map((labelId) => ({ id: labelId }))
              ),
            },
            method: "POST",
          }
        );

        return { objectId, success: result.success };
      })
    );
  }

  async uploadAdImage(input: UploadAdImageInput): Promise<UploadAdImageResult> {
    assertSingleMediaSource(
      input.sourceUrl,
      input.bytes,
      "Ad image upload",
      "sourceUrl"
    );

    if (input.sourceUrl) {
      return this.request<UploadAdImageResult>(
        `/${this.adAccountId}/adimages`,
        {
          accessToken: input.accessToken,
          appSecretProof: input.appSecretProof,
          body: {
            filename: input.filename,
            url: input.sourceUrl,
          },
          method: "POST",
        }
      );
    }

    // Keep Meta's trace for the POST, so an upload whose readback fails
    // still names the request that wrote it.
    const { data, providerRequestId } =
      await this.requestWithEvidence<UploadAdImageResult>(
        `/${this.adAccountId}/adimages`,
        {
          accessToken: input.accessToken,
          appSecretProof: input.appSecretProof,
          body: {
            bytes: await encodeMediaUploadBytesToBase64(
              input.bytes,
              "Ad image upload"
            ),
            filename: input.filename,
          },
          method: "POST",
        }
      );
    return providerRequestId ? { ...data, providerRequestId } : data;
  }

  async uploadAdVideo(input: UploadAdVideoInput): Promise<UploadAdVideoResult> {
    assertSingleMediaSource(
      input.fileUrl,
      input.bytes,
      "Ad video upload",
      "fileUrl"
    );

    if (input.fileUrl) {
      const { data, providerRequestId } =
        await this.requestWithEvidence<unknown>(
          `/${this.adAccountId}/advideos`,
          {
            accessToken: input.accessToken,
            appSecretProof: input.appSecretProof,
            body: {
              description: input.description,
              file_url: input.fileUrl,
              title: input.title,
            },
            method: "POST",
          }
        );
      return this.uploadedVideo(data, providerRequestId);
    }

    assertDirectVideoUploadSize(input.bytes);

    const formData = buildMediaUploadFormData({
      bytes: input.bytes,
      fieldName: "source",
      filename: input.filename ?? "video",
      label: "Ad video upload",
    });
    appendOptionalFormField(formData, "description", input.description);
    appendOptionalFormField(formData, "title", input.title);

    // Keep Meta's trace for the POST, so an upload whose readback fails
    // still names the request that wrote it.
    const { data, providerRequestId } = await this.requestFormData<unknown>(
      `/${this.adAccountId}/advideos`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        formData,
      }
    );
    return this.uploadedVideo(data, providerRequestId);
  }

  /**
   * A sent upload's answer: only the video id Meta returned, with the
   * POST's transport trace. A body without a usable id (null, a scalar, or
   * an object with no id) leaves the upload's outcome unknown, so it is
   * ambiguous and never resent; a trace inside the body is never taken.
   */
  private uploadedVideo(
    data: unknown,
    providerRequestId: string | undefined
  ): UploadAdVideoResult {
    if (
      !isRecord(data) ||
      typeof data.id !== "string" ||
      data.id.length === 0
    ) {
      throw new MetaAdsAmbiguousWriteError({
        method: "POST",
        path: `/${this.apiVersion}/${this.adAccountId}/advideos`,
        providerRequestId,
      });
    }
    return withEvidence({ id: data.id }, providerRequestId);
  }

  async getAdPreviews(input: GetAdPreviewsInput): Promise<MetaAdPreview[]> {
    assertGraphObjectId(input.adId, "Ad ID");
    return this.requestPaginated<MetaAdPreview>(`/${input.adId}/previews`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: buildAdPreviewParams(input),
    });
  }

  async generateAdCreativePreviews(
    input: GenerateAdCreativePreviewsInput
  ): Promise<MetaAdPreview[]> {
    return this.requestPaginated<MetaAdPreview>(
      `/${this.adAccountId}/generatepreviews`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          ...buildAdPreviewParams(input),
          creative: JSON.stringify(input.creative),
        },
      }
    );
  }

  async getInsights(
    input: GetInsightsInput & { includePagination?: false }
  ): Promise<MetaAdsInsight[]>;
  async getInsights(
    input: GetInsightsInput & { includePagination: true }
  ): Promise<InsightsPage>;
  async getInsights(
    input: GetInsightsInput & { includePagination?: boolean }
  ): Promise<InsightsPage | MetaAdsInsight[]> {
    const params = buildInsightsParams(input);
    // A token can reach several accounts. Verify every filter with the same
    // credentials before the insights request, even if it would return no rows.
    const { accessToken, appSecretProof, campaignId, adSetId, adId } = input;
    const auth = { accessToken, appSecretProof };
    const verify = async (objectId: string, lookup: Promise<unknown>) => {
      try {
        await lookup;
      } catch (error) {
        if (
          error instanceof MetaAdsContractDriftError ||
          error instanceof MetaAdsApiError
        ) {
          error.refusedObjectId = objectId;
        }
        throw error;
      }
    };
    await Promise.all([
      campaignId &&
        verify(campaignId, this.getCampaign({ ...auth, campaignId })),
      adSetId && verify(adSetId, this.getAdSet({ ...auth, adSetId })),
      adId && verify(adId, this.getAd({ ...auth, adId })),
    ]);
    let truncated = false;
    const data = await this.requestPaginated<MetaAdsInsight>(
      `/${this.adAccountId}/insights`,
      {
        accessToken: input.accessToken,
        onProviderRequestId: input.onProviderRequestId,
        onTruncated: () => {
          truncated = true;
        },
        appSecretProof: input.appSecretProof,
        params: {
          ...params,
          limit: INSIGHTS_MAX_RESULTS,
        },
      }
    );
    const rows = this.projectInsights(data, input, params.breakdowns);
    if (input.includePagination) {
      return {
        rows,
        rowCount: rows.length,
        limit: INSIGHTS_MAX_RESULTS,
        truncated,
      };
    }
    if (truncated) {
      throw new Error(
        `Meta insights exceeded ${INSIGHTS_MAX_RESULTS} rows. Narrow the dates or filters, or set includePagination to inspect the partial result.`
      );
    }
    return rows;
  }

  private projectInsights(
    rows: MetaAdsInsight[],
    input: GetInsightsInput,
    breakdowns?: string
  ): MetaAdsInsight[] {
    const { campaignId, adSetId, adId } = input;
    // With the default field set, only forward the requested metrics and
    // dimensions. Graph includes the dates even when they are implicit.
    if (
      input.fields !== undefined ||
      !(adId || adSetId || campaignId || input.time_increment)
    ) {
      return rows;
    }
    const selected = new Set([
      ...INSIGHT_FIELDS_BY_LEVEL[input.level].split(","),
      ...(breakdowns?.split(",") ?? []),
      "date_start",
      "date_stop",
    ]);
    const accountId = this.adAccountId.replace(/^act_/u, "");
    return rows.map((row) => {
      if (
        (row.account_id !== undefined && row.account_id !== accountId) ||
        (campaignId && row.campaign_id !== campaignId) ||
        (adSetId && input.level !== "campaign" && row.adset_id !== adSetId) ||
        (adId && input.level === "ad" && row.ad_id !== adId) ||
        (input.time_increment &&
          (!row.date_start || row.date_start !== row.date_stop))
      ) {
        throw new MetaAdsContractDriftError({
          operation: "insights",
          providerVersion: this.apiVersion,
        });
      }
      return Object.fromEntries(
        Object.entries(row).filter(([key]) => selected.has(key))
      );
    });
  }

  async createAsyncInsightsJob(
    input: CreateAsyncInsightsJobInput
  ): Promise<MetaAsyncInsightsJobCreateResult> {
    return this.request<MetaAsyncInsightsJobCreateResult>(
      `/${this.adAccountId}/insights`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        body: {
          ...buildInsightsParams(input),
          async: true,
          limit: input.limit,
        },
        method: "POST",
      }
    );
  }

  async getAsyncInsightsJob(
    input: GetAsyncInsightsJobInput
  ): Promise<MetaAsyncInsightsJob> {
    return this.request<MetaAsyncInsightsJob>(`/${input.reportRunId}`, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: {
        fields: input.fields ?? ASYNC_INSIGHTS_JOB_FIELDS,
      },
    });
  }

  async getAsyncInsightsJobResults(
    input: GetAsyncInsightsJobResultsInput
  ): Promise<MetaAdsInsight[]> {
    return this.requestAllPages<MetaAdsInsight>(
      `/${input.reportRunId}/insights`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields,
          limit: input.pageSize,
        },
      },
      { maxResults: input.maxResults }
    );
  }

  async getCampaign(input: GetCampaignInput): Promise<MetaCampaign> {
    return this.readResource("campaign", input.campaignId, input);
  }

  async getAdSet(input: GetAdSetInput): Promise<MetaAdSet> {
    return this.readResource("adSet", input.adSetId, input);
  }

  async getAdCreative(input: GetAdCreativeInput): Promise<MetaAdCreative> {
    return this.readResource("creative", input.creativeId, input);
  }

  async getAd(input: GetAdInput): Promise<MetaAd> {
    return this.readResource("ad", input.adId, input);
  }

  private async readResource<K extends keyof typeof readbackFields>(
    kind: K,
    id: string,
    input: MetaAdsRequestOptions
  ) {
    assertGraphObjectId(id, "Resource ID");
    const operation = `/${id}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: readbackFields[kind].join(",") },
    });
    return validateReadback(kind, result.data, {
      accountId: this.adAccountId.replace(/^act_/u, ""),
      id,
      operation,
      providerRequestId: result.providerRequestId,
      providerVersion: this.apiVersion,
    });
  }

  /**
   * Reads a fixed set of documented Ad Account fields. The reference lists
   * these fields but does not specify which may be omitted; this client accepts
   * absent monetary fields when validating a successful response.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/v27.0
   */
  async getAdAccount(
    input: MetaAdsRequestOptions = {}
  ): Promise<MetaAdAccount> {
    const operation = `/${this.adAccountId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: AD_ACCOUNT_FIELDS },
    });
    assertAdAccountResponse(result.data, {
      operation,
      providerRequestId: result.providerRequestId,
      providerVersion: this.apiVersion,
    });
    return result.providerRequestId
      ? { ...result.data, providerRequestId: result.providerRequestId }
      : result.data;
  }

  /**
   * Reads the token's access to one Page from `me/accounts`: the tasks it
   * may perform and a Page access token. A System User token with
   * `pages_read_engagement` still cannot read a Page post directly, but the
   * Page token it derives here can. The Page token is returned for one
   * request-time read; callers keep it in memory and never store or log it.
   * Returns undefined when the token does not manage the Page.
   * @see https://developers.facebook.com/docs/graph-api/reference/user/accounts
   */
  async getPageAccess(
    input: GetPageAccessInput
  ): Promise<MetaPageAccess | undefined> {
    assertGraphObjectId(input.pageId, "Page ID");
    // Whether a page listed the Page, apart from that page's trace, which
    // may be absent: a match without a trace never takes another's.
    let matched = false;
    let decided: string | undefined;
    const pages = await this.requestAllPages<ManagedPageAccessEntry>(
      "/me/accounts",
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: { fields: "id,tasks,access_token", limit: 100 },
      },
      {
        itemGuard: isManagedPageAccessEntry,
        onPageRead: (items, trace) => {
          if (matched) {
            return;
          }
          matched = items.some(({ id }) => id === input.pageId);
          decided = trace;
        },
      }
    );
    // The trace of the page that listed the Page, or else of the last page
    // read, whose answer completed the list without it. Either may be none.
    input.onRequestId?.(decided);
    const page = pages.find(({ id }) => id === input.pageId);
    if (!page) {
      return undefined;
    }
    return {
      ...(page.access_token ? { accessToken: page.access_token } : {}),
      id: page.id,
      tasks: page.tasks ?? [],
    };
  }

  /**
   * Reads who published a Page post and whether Meta lets it be promoted.
   * @see https://developers.facebook.com/docs/graph-api/reference/page-post
   */
  async getPagePost(input: GetPagePostInput): Promise<MetaPagePost> {
    assertGraphObjectId(input.postId, "Post ID");
    const operation = `/${input.postId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id,from{id},is_eligible_for_promotion,promotable_id" },
    });
    const { data } = result;
    if (
      !isRecord(data) ||
      data.id !== input.postId ||
      !isOptionalIdReference(data.from) ||
      (data.is_eligible_for_promotion !== undefined &&
        typeof data.is_eligible_for_promotion !== "boolean") ||
      (data.promotable_id !== undefined &&
        (typeof data.promotable_id !== "string" || !data.promotable_id))
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    return withEvidence(
      {
        id: data.id,
        ...(isRecord(data.from) ? { from: { id: String(data.from.id) } } : {}),
        ...(typeof data.is_eligible_for_promotion === "boolean"
          ? { is_eligible_for_promotion: data.is_eligible_for_promotion }
          : {}),
        ...(typeof data.promotable_id === "string"
          ? { promotable_id: data.promotable_id }
          : {}),
      },
      result.providerRequestId
    );
  }

  /**
   * Reads the Page's page-backed Instagram account, the identity Ads
   * Manager's "Instagram profile: Use Facebook Page" serves Instagram
   * placements under. A Page has at most one. Returns undefined when Meta
   * reports none (an empty list). Creating one is a POST this client does
   * not send.
   * @see https://developers.facebook.com/documentation/ads-commerce/instagram/ads-api/guides/pages-ig-account
   */
  async getPageBackedInstagramAccount(
    input: GetPageInput
  ): Promise<{ id: string } | undefined> {
    assertGraphObjectId(input.pageId, "Page ID");
    const operation = `/${input.pageId}/page_backed_instagram_accounts`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id" },
    });
    const { data } = result;
    const accounts = isRecord(data) ? data.data : undefined;
    if (
      !Array.isArray(accounts) ||
      accounts.length > 1 ||
      !accounts.every(
        (account) =>
          isRecord(account) &&
          (typeof account.id === "string" || typeof account.id === "number")
      )
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    const [account] = accounts as { id: string | number }[];
    return account ? { id: String(account.id) } : undefined;
  }

  /**
   * Reads an Instagram media object and, when the requester owns it, its
   * owner. Meta omits `owner` otherwise.
   * @see https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media
   */
  async getInstagramMedia(
    input: GetInstagramMediaInput
  ): Promise<MetaInstagramMedia> {
    assertGraphObjectId(input.mediaId, "Instagram media ID");
    const operation = `/${input.mediaId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id,owner{id}" },
    });
    const { data } = result;
    if (
      !isRecord(data) ||
      data.id !== input.mediaId ||
      !isOptionalIdReference(data.owner)
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    return withEvidence(
      {
        id: data.id,
        ...(isRecord(data.owner)
          ? { owner: { id: String(data.owner.id) } }
          : {}),
      },
      result.providerRequestId
    );
  }

  /**
   * Reads a Page and the Instagram business account linked to it.
   * @see https://developers.facebook.com/docs/graph-api/reference/page
   */
  async getPageInstagramAccount(
    input: GetPageInput
  ): Promise<MetaPageInstagramAccount> {
    assertGraphObjectId(input.pageId, "Page ID");
    const operation = `/${input.pageId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id,instagram_business_account{id}" },
    });
    const { data } = result;
    if (
      !isRecord(data) ||
      data.id !== input.pageId ||
      !isOptionalIdReference(data.instagram_business_account)
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    return withEvidence(
      {
        id: data.id,
        ...(isRecord(data.instagram_business_account)
          ? {
              instagram_business_account: {
                id: String(data.instagram_business_account.id),
              },
            }
          : {}),
      },
      result.providerRequestId
    );
  }

  /**
   * Lists the Instagram accounts this ad account may advertise as. Reading
   * the edge needs only `ads_read`, unlike reading an Instagram media object.
   * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/instagram_accounts
   */
  async listInstagramAccounts(
    input: ListInstagramAccountsInput = {}
  ): Promise<MetaAdAccountInstagramAccount[]> {
    let matched = false;
    let decided: string | undefined;
    const accounts = await this.requestAllPages<MetaAdAccountInstagramAccount>(
      `/${this.adAccountId}/instagram_accounts`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: { fields: "id,username", limit: 100 },
      },
      {
        itemGuard: isInstagramAccount,
        onPageRead: (items, trace) => {
          if (matched) {
            return;
          }
          matched = items.some(({ id }) => id === input.lookingFor);
          decided = trace;
        },
      }
    );
    // The trace of the page that listed the account looked for, or else of
    // the last page read. Either may be none.
    input.onRequestId?.(decided);
    return accounts.map(({ id, username }) => ({
      id,
      ...(username === undefined ? {} : { username }),
    }));
  }

  private driftError(
    operation: string,
    providerRequestId: string | undefined
  ): MetaAdsContractDriftError {
    return new MetaAdsContractDriftError({
      operation,
      providerRequestId,
      providerVersion: this.apiVersion,
    });
  }

  async listAdAccountActivities(
    input: ListAdAccountActivitiesInput = {}
  ): Promise<MetaAdAccountActivity[]> {
    return this.requestAllPages<MetaAdAccountActivity>(
      `/${this.adAccountId}/activities`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          business_id: input.businessId,
          category: input.category,
          fields: input.fields ?? AD_ACCOUNT_ACTIVITY_FIELDS,
          limit: input.pageSize ?? 100,
          since: input.since,
          until: input.until,
        },
      },
      { maxResults: input.maxResults, onTruncated: input.onTruncated }
    );
  }

  /**
   * Meta answers this edge with one object, not a page of rows:
   * `{ id: "<AD_ID>/targetingsentencelines", targetingsentencelines:
   * [{ content, children }] }`. Each returned line is one of those entries.
   * maxResults bounds the lines returned; onTruncated hears of any surplus.
   */
  async listAdTargetingSentenceLines(
    input: ListAdTargetingSentenceLinesInput
  ): Promise<MetaTargetingSentenceLine[]> {
    assertGraphObjectId(input.adId, "Ad ID");
    const operation = `/${input.adId}/targetingsentencelines`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
    });
    input.onRequestId?.(result.providerRequestId);
    const lines =
      isRecord(result.data) && Array.isArray(result.data.targetingsentencelines)
        ? result.data.targetingsentencelines
        : undefined;
    if (!lines?.every(isTargetingSentenceLine)) {
      throw new MetaAdsContractDriftError({
        operation,
        providerRequestId: result.providerRequestId,
        providerVersion: this.apiVersion,
      });
    }
    // Only the two documented fields pass; Loop drops any other field.
    const projected = lines.map(({ content, children }) => ({
      children: [...children],
      content,
    }));
    if (input.maxResults !== undefined && lines.length > input.maxResults) {
      input.onTruncated?.();
      return projected.slice(0, input.maxResults);
    }
    return projected;
  }

  async listAutomatedRules(
    input: ListAutomatedRulesInput = {}
  ): Promise<MetaAutomatedRule[]> {
    return this.requestAllPages<MetaAutomatedRule>(
      `/${this.adAccountId}/adrules_library`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields ?? AUTOMATED_RULE_FIELDS,
          limit: input.pageSize ?? 100,
        },
      },
      { maxResults: input.maxResults }
    );
  }

  async listAdLabels(input: ListAdLabelsInput = {}): Promise<MetaAdLabel[]> {
    return this.requestAllPages<MetaAdLabel>(
      `/${this.adAccountId}/adlabels`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: input.fields ?? AD_LABEL_FIELDS,
          limit: input.pageSize ?? 100,
        },
      },
      { maxResults: input.maxResults }
    );
  }

  async syncAdLabels(input: SyncAdLabelsInput): Promise<MetaAdLabelSyncResult> {
    const names = uniqueNonBlankStrings(input.names, "Ad label names");
    const existingLabels = await this.listAdLabels({
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      fields: ensureFields(input.fields, AD_LABEL_FIELDS),
    });
    const existingByName = new Map<string, MetaAdLabel>();
    for (const label of existingLabels) {
      if (label.name) {
        existingByName.set(label.name, label);
      }
    }
    const existing: MetaAdLabel[] = [];
    const created: MetaAdLabel[] = [];

    for (const name of names) {
      const label = existingByName.get(name);
      if (label) {
        existing.push(label);
        continue;
      }

      let createdLabel: MetaAdLabel;
      try {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- labels must be created serially to recover duplicate-name races deterministically (#507).
        createdLabel = await this.createAdLabel({
          accessToken: input.accessToken,
          appSecretProof: input.appSecretProof,
          name,
        });
      } catch (error) {
        if (!isLikelyDuplicateAdLabelError(error)) {
          throw error;
        }

        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- duplicate recovery depends on the preceding create attempt (#507).
        const recoveredLabel = await this.findAdLabelByName({
          accessToken: input.accessToken,
          appSecretProof: input.appSecretProof,
          name,
        });
        if (!recoveredLabel) {
          throw error;
        }
        createdLabel = recoveredLabel;
      }
      created.push(createdLabel);
      existingByName.set(name, createdLabel);
    }

    return {
      created,
      existing,
      labels: names.map((name) => {
        const label = existingByName.get(name);
        if (!label) {
          throw new Error(`Ad label sync failed to resolve label: ${name}.`);
        }
        return label;
      }),
    };
  }

  private async findAdLabelByName(input: {
    accessToken?: string;
    appSecretProof?: string;
    name: string;
  }): Promise<MetaAdLabel | undefined> {
    const labels = await this.listAdLabels({
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      fields: AD_LABEL_FIELDS,
    });
    return labels.find((label) => label.name === input.name);
  }

  async findCampaignByName(
    input: FindCampaignByNameInput
  ): Promise<CampaignSummary | undefined> {
    const results = await this.requestAllPages<CampaignSummary>(
      `/${this.adAccountId}/campaigns`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: "id,name",
          filtering: JSON.stringify([
            {
              field: "name",
              operator: "CONTAIN",
              value: input.name,
            },
          ]),
        },
      }
    );

    return requireUniqueNamedResource(results, input.name);
  }

  async findAdSetByName(input: {
    campaignId: string;
    name: string;
  }): Promise<{ id: string; name?: string } | undefined> {
    return this.findNamedResource(`/${input.campaignId}/adsets`, input.name);
  }

  async findAdCreativeByName(input: {
    name: string;
  }): Promise<{ id: string; name?: string } | undefined> {
    return this.findNamedResource(
      `/${this.adAccountId}/adcreatives`,
      input.name
    );
  }

  async findAdByName(input: {
    adSetId: string;
    name: string;
  }): Promise<{ id: string; name?: string } | undefined> {
    return this.findNamedResource(`/${input.adSetId}/ads`, input.name);
  }

  private async findNamedResource(
    path: string,
    name: string
  ): Promise<{ id: string; name?: string } | undefined> {
    const results = await this.requestAllPages<{ id: string; name?: string }>(
      path,
      { params: { fields: "id,name", limit: 100 } }
    );
    return requireUniqueNamedResource(results, name);
  }

  async searchAdLibrary(
    input: SearchAdLibraryInput
  ): Promise<AdLibraryResult[]> {
    const count = input.count ?? 20;
    const params: Record<string, boolean | number | string | undefined> = {
      ad_active_status: input.activeOnly ? "ACTIVE" : "ALL",
      ad_reached_countries: JSON.stringify([input.country ?? "US"]),
      ad_type: input.category ?? "ALL",
      fields: AD_LIBRARY_FIELDS,
      limit: count,
      search_page_ids: input.pageId,
      search_terms: input.query,
    };

    if (input.platform && input.platform !== "ALL") {
      params.publisher_platform = input.platform;
    }

    const results = await this.requestPaginated<AdLibraryResult>(
      "/ads_archive",
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params,
      }
    );

    return results.slice(0, count);
  }

  async getAdvertiserSummary(
    input: SearchAdLibraryInput
  ): Promise<AdvertiserSummary> {
    const ads = await this.searchAdLibrary({
      ...input,
      count: input.count ?? 50,
    });
    const now = new Date();
    const activeAds = ads.filter(
      (ad) =>
        !ad.ad_delivery_stop_time || new Date(ad.ad_delivery_stop_time) > now
    );
    const platforms = new Set(
      ads.flatMap((ad) => ad.publisher_platforms ?? [])
    );
    const spendRange = { lower_bound: 0, upper_bound: 0 };
    for (const ad of ads) {
      spendRange.lower_bound += ad.spend?.lower_bound ?? 0;
      spendRange.upper_bound += ad.spend?.upper_bound ?? 0;
    }

    const [latestAd] = ads
      .flatMap((ad) => (ad.ad_creation_time ? [ad.ad_creation_time] : []))
      .toSorted()
      .toReversed();

    return {
      activeAds: activeAds.length,
      latestAd,
      name: ads[0]?.page_name ?? input.query,
      platforms: [...platforms],
      spendRange: spendRange.upper_bound > 0 ? spendRange : undefined,
      totalAds: ads.length,
    };
  }

  async listCustomAudiences(): Promise<CustomAudienceInfo[]> {
    return this.requestPaginated<CustomAudienceInfo>(
      `/${this.adAccountId}/customaudiences`,
      {
        params: {
          fields: [
            "id",
            "name",
            "description",
            "subtype",
            "approximate_count_lower_bound",
            "approximate_count_upper_bound",
            "time_created",
            "time_updated",
            "delivery_status",
            "operation_status",
          ].join(","),
          limit: 500,
        },
      }
    );
  }

  async listCustomAudienceAdAccounts(
    input: ListCustomAudienceAdAccountsInput
  ): Promise<CustomAudienceAdAccount[]> {
    assertGraphObjectId(input.audienceId, "Custom audience ID");
    return this.requestAllPages<CustomAudienceAdAccount>(
      `/${input.audienceId}/adaccounts`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          limit: input.pageSize ?? 100,
          permissions: input.permissions,
        },
      },
      {
        itemGuard: isCustomAudienceAdAccount,
        maxResults: input.maxResults,
      }
    );
  }

  async createCustomAudience(
    input: CreateCustomAudienceInput
  ): Promise<MetaMutationIdResult> {
    const rule =
      input.rule ??
      (input.subtype === "WEBSITE" && input.pixelId
        ? {
            inclusions: {
              operator: "or",
              rules: [
                {
                  event_sources: [{ id: input.pixelId, type: "pixel" }],
                  filter: { filters: [], operator: "and" },
                  retention_seconds: (input.retentionDays ?? 30) * 86_400,
                },
              ],
            },
          }
        : undefined);

    return this.requestMutationId(`/${this.adAccountId}/customaudiences`, {
      body: {
        customer_file_source: input.customerFileSource,
        description: input.description,
        name: input.name,
        pixel_id: input.pixelId,
        retention_days: input.retentionDays,
        rule: rule ? JSON.stringify(rule) : undefined,
        subtype: input.subtype,
      },
      method: "POST",
    });
  }

  async createLookalikeAudience(
    input: CreateLookalikeAudienceInput
  ): Promise<MetaMutationIdResult> {
    const lookalikeType = input.type;
    assertLookalikeTakesNoLocation(input);
    if (
      lookalikeType === undefined &&
      (input.ratio < 0.01 || input.ratio > 0.2)
    ) {
      throw new Error("Lookalike ratio must be between 0.01 and 0.20.");
    }

    const lookalikeSpec =
      lookalikeType === undefined
        ? { ratio: input.ratio }
        : { type: lookalikeType };

    return this.requestMutationId(`/${this.adAccountId}/customaudiences`, {
      body: {
        lookalike_spec: JSON.stringify(lookalikeSpec),
        name: input.name,
        origin_audience_id: input.originAudienceId,
        subtype: "LOOKALIKE",
      },
      method: "POST",
    });
  }

  async deleteCustomAudience(
    audienceId: string
  ): Promise<{ success: boolean }> {
    assertGraphObjectId(audienceId, "Custom audience ID");
    return this.request<{ success: boolean }>(`/${audienceId}`, {
      method: "DELETE",
    });
  }

  async shareCustomAudience(
    input: ShareCustomAudienceInput
  ): Promise<ShareCustomAudienceResult> {
    assertGraphObjectId(input.audienceId, "Custom audience ID");
    const operation = `/${input.audienceId}/ad_accounts`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: buildAudienceSharingBody(input),
      method: "POST",
    });
    return this.assertCompletedWriteResponse(
      result.data,
      assertShareCustomAudienceResponse,
      {
        method: "POST",
        operation,
        providerRequestId: result.providerRequestId,
        providerVersion: this.apiVersion,
      }
    );
  }

  async unshareCustomAudience(
    input: UnshareCustomAudienceInput
  ): Promise<MetaMutationSuccessResult> {
    assertGraphObjectId(input.audienceId, "Custom audience ID");
    const operation = `/${input.audienceId}/ad_accounts`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      body: buildAudienceUnsharingBody(input),
      method: "DELETE",
    });
    return this.assertCompletedWriteResponse(
      result.data,
      assertMutationSuccessResponse,
      {
        method: "DELETE",
        operation,
        providerRequestId: result.providerRequestId,
        providerVersion: this.apiVersion,
      }
    );
  }

  async syncAudienceUsers(
    audienceId: string,
    input: SyncAudienceUsersInput
  ): Promise<SyncAudienceUsersResult> {
    assertGraphObjectId(audienceId, "Custom audience ID");
    return this.request<SyncAudienceUsersResult>(`/${audienceId}/users`, {
      body: buildAudienceUsersBody(input),
      method: "POST",
    });
  }

  async removeAudienceUsers(
    audienceId: string,
    input: SyncAudienceUsersInput
  ): Promise<SyncAudienceUsersResult> {
    assertGraphObjectId(audienceId, "Custom audience ID");
    return this.request<SyncAudienceUsersResult>(`/${audienceId}/users`, {
      body: buildAudienceUsersBody(input),
      method: "DELETE",
    });
  }

  async getAdSetReachEstimate(
    input: ReachEstimateInput
  ): Promise<ReachEstimateResult> {
    return this.request<ReachEstimateResult>(
      `/${this.adAccountId}/reachestimate`,
      {
        params: {
          billing_event: input.billingEvent ?? "IMPRESSIONS",
          optimization_goal: input.optimizationGoal ?? "POST_ENGAGEMENT",
          targeting_spec: JSON.stringify(input.targeting),
        },
      }
    );
  }

  async listLeadForms(input: ListLeadFormsInput): Promise<LeadForm[]> {
    assertGraphObjectId(input.pageId, "Page ID");
    return this.requestAllPages<LeadForm>(
      `/${input.pageId}/leadgen_forms`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: LEAD_FORM_FIELDS,
          limit: input.pageSize ?? 100,
        },
      },
      { itemGuard: isLeadForm, maxResults: input.maxResults }
    );
  }

  /**
   * Reads a lead form's owning Page, so a caller can confirm the form
   * belongs to a Page it expects before reading its leads.
   */
  async getLeadFormPage(
    input: GetLeadFormPageInput
  ): Promise<MetaLeadFormPage> {
    assertGraphObjectId(input.formId, "Lead form ID");
    const operation = `/${input.formId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id,page" },
    });
    const { data } = result;
    if (
      !isRecord(data) ||
      data.id !== input.formId ||
      !isRecord(data.page) ||
      typeof data.page.id !== "string" ||
      !data.page.id
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    return withEvidence(
      { id: data.id, page: { id: data.page.id } },
      result.providerRequestId
    );
  }

  /** Reads the keys of a lead form's questions, never an answer. */
  async getLeadFormQuestions(
    input: GetLeadFormPageInput
  ): Promise<MetaLeadFormQuestions> {
    assertGraphObjectId(input.formId, "Lead form ID");
    const operation = `/${input.formId}`;
    const result = await this.requestWithEvidence<unknown>(operation, {
      accessToken: input.accessToken,
      appSecretProof: input.appSecretProof,
      params: { fields: "id,questions{key}" },
    });
    const { data } = result;
    const questions = isRecord(data) ? data.questions : undefined;
    if (
      !isRecord(data) ||
      data.id !== input.formId ||
      !Array.isArray(questions) ||
      !questions.every(
        (question) => isRecord(question) && typeof question.key === "string"
      )
    ) {
      throw this.driftError(operation, result.providerRequestId);
    }
    return withEvidence(
      {
        id: data.id,
        questionKeys: questions.map(
          (question) => (question as { key: string }).key
        ),
      },
      result.providerRequestId
    );
  }

  async getLeads(input: GetLeadsInput): Promise<LeadRecord[]> {
    assertGraphObjectId(input.formId, "Lead form ID");
    if (input.createdAfterUnix !== undefined) {
      assertUnixTimestamp(input.createdAfterUnix, "createdAfterUnix");
    }

    return this.requestAllPages<LeadRecord>(
      `/${input.formId}/leads`,
      {
        accessToken: input.accessToken,
        appSecretProof: input.appSecretProof,
        params: {
          fields: LEAD_FIELDS,
          filtering:
            input.createdAfterUnix === undefined
              ? undefined
              : JSON.stringify([
                  {
                    field: "time_created",
                    operator: "GREATER_THAN",
                    value: input.createdAfterUnix,
                  },
                ]),
          limit: input.pageSize ?? 100,
        },
      },
      {
        itemGuard: isLeadRecord,
        maxResults: input.maxResults,
        onTruncated: input.onTruncated,
      }
    );
  }

  async sendConversionEvents(input: {
    events: SendConversionEventsInput;
    pixelId: string;
  }): Promise<SendConversionEventsResult> {
    assertGraphObjectId(input.pixelId, "Pixel ID");
    assertConversionEventsInput(input.events);

    const result = await this.requestWithEvidence<unknown>(
      `/${input.pixelId}/events`,
      {
        body: {
          data: JSON.stringify(input.events.events),
          test_event_code: input.events.testEventCode,
        },
        method: "POST",
      }
    );
    const operation = `/${input.pixelId}/events`;
    return this.assertCompletedWriteResponse(
      result.data,
      assertConversionEventsResponse,
      {
        method: "POST",
        operation,
        providerRequestId: result.providerRequestId,
        providerVersion: this.apiVersion,
      }
    );
  }

  async exchangeLongLivedUserToken(input: {
    appId: string;
    appSecret: string;
    shortLivedToken: string;
  }): Promise<LongLivedUserTokenResult> {
    return this.request<LongLivedUserTokenResult>("/oauth/access_token", {
      params: {
        client_id: input.appId,
        client_secret: input.appSecret,
        fb_exchange_token: input.shortLivedToken,
        grant_type: "fb_exchange_token",
      },
    });
  }

  async inspectToken(input: {
    appId: string;
    appSecret: string;
    token: string;
  }): Promise<DebugTokenResult> {
    return this.request<DebugTokenResult>("/debug_token", {
      accessToken: `${input.appId}|${input.appSecret}`,
      params: { input_token: input.token },
    });
  }

  async listManagedPages(
    input: {
      accessToken?: string;
    } = {}
  ): Promise<ManagedPageInfo[]> {
    return this.requestPaginated<ManagedPageInfo>("/me/accounts", {
      accessToken: input.accessToken,
      params: {
        fields: "id,name,category,fan_count,followers_count,link,access_token",
        limit: 100,
      },
    });
  }

  /**
   * Reads `me/permissions`: each permission the token's user or System User
   * was asked for, and whether it is granted.
   * @see https://developers.facebook.com/docs/graph-api/reference/user/permissions
   */
  async listTokenPermissions(): Promise<MetaTokenPermission[]> {
    return this.requestAllPages<MetaTokenPermission>(
      "/me/permissions",
      { params: { limit: 100 } },
      { itemGuard: isTokenPermission }
    );
  }

  private assertCompletedWriteResponse<T>(
    value: unknown,
    assertion: (
      value: unknown,
      evidence: {
        operation: string;
        providerRequestId?: string;
        providerVersion: string;
      }
    ) => asserts value is T,
    evidence: {
      method: "DELETE" | "POST";
      operation: string;
      providerRequestId?: string;
      providerVersion: string;
    }
  ): T {
    try {
      assertion(value, evidence);
      return value;
    } catch (error) {
      if (error instanceof MetaAdsContractDriftError) {
        throw new MetaAdsAmbiguousWriteError({
          cause: error,
          method: evidence.method,
          path: `/${this.apiVersion}${evidence.operation}`,
          providerRequestId: evidence.providerRequestId,
        });
      }
      throw error;
    }
  }

  private buildUrl(path: string, options: GraphRequestOptions): URL {
    const url = new URL(`${this.graphBaseUrl}/${this.apiVersion}${path}`);
    const accessToken = options.accessToken ?? this.accessToken;
    url.searchParams.set("access_token", accessToken);

    const appSecretProof =
      options.appSecretProof ??
      (accessToken === this.accessToken ? this.appSecretProof : undefined);
    if (appSecretProof) {
      url.searchParams.set("appsecret_proof", appSecretProof);
    }

    for (const [key, value] of Object.entries(options.params ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  private async requestPaginated<T>(
    path: string,
    options: GraphRequestOptions
  ): Promise<T[]> {
    const all: T[] = [];
    let nextUrl: string | undefined = this.buildUrl(path, options).toString();
    const limit = Number(options.params?.limit ?? 100);

    while (nextUrl) {
      const result: {
        json: GraphApiResponse<T[]>;
        response: Response;
        trace: string | undefined;
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the next request depends on the prior page cursor or mutation result (#507).
      } = await this.fetchJsonWithRetry<GraphApiResponse<T[]>>(
        new URL(nextUrl),
        {
          method: options.method ?? "GET",
        }
      );
      const { json, response, trace } = result;

      // A null or scalar body reaches the HTTP and shape checks, which carry
      // this answer's trace (#3190).
      if (isGraphApiErrorResponse(json)) {
        throw new MetaAdsApiError(json.error);
      }

      if (!response.ok) {
        throw new MetaAdsApiError({
          code: response.status,
          fbtrace_id: trace,
          message: `Meta Graph API request failed: HTTP ${response.status}`,
          type: "HTTPError",
        });
      }

      const providerRequestId = trace;
      assertPaginatedResponse(json, {
        operation: path,
        providerRequestId,
        providerVersion: this.apiVersion,
      });
      if (providerRequestId) {
        options.onProviderRequestId?.(providerRequestId);
      }
      all.push(...json.data);
      const next = json.paging?.next;
      if (all.length >= limit) {
        if (all.length > limit || next) {
          options.onTruncated?.();
        }
        return all.slice(0, limit);
      }

      nextUrl = next
        ? this.buildNextPageUrl(next, options).toString()
        : undefined;
    }

    return all;
  }

  private async requestAllPages<T>(
    path: string,
    options: GraphRequestOptions,
    pagination: {
      itemGuard?: (value: unknown) => value is T;
      maxResults?: number;
      /** Receives Meta's trace for the first page read. */
      onRequestId?: (providerRequestId: string | undefined) => void;
      /** Hears each page's rows with that page's trace, once validated. */
      onPageRead?: (items: T[], providerRequestId: string | undefined) => void;
      /** True once a page holds what the caller looks for: read no further. */
      stopAfter?: (items: T[]) => boolean;
      /**
       * Called when the read stops at maxResults while Meta holds more:
       * surplus rows on the last page read, or a continuation not followed.
       */
      onTruncated?: () => void;
    } = {}
  ): Promise<T[]> {
    const all: T[] = [];
    let firstPage = true;
    let nextUrl: string | undefined = this.buildUrl(path, options).toString();

    while (nextUrl) {
      const result: {
        json: GraphApiResponse<T[]>;
        response: Response;
        trace: string | undefined;
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the next request depends on the prior page cursor or mutation result (#507).
      } = await this.fetchJsonWithRetry<GraphApiResponse<T[]>>(
        new URL(nextUrl),
        {
          method: options.method ?? "GET",
        }
      );
      const { json, response, trace } = result;

      // A null or scalar body reaches the HTTP and shape checks, which carry
      // this answer's trace (#3190).
      if (isGraphApiErrorResponse(json)) {
        throw new MetaAdsApiError(json.error);
      }

      if (!response.ok) {
        throw new MetaAdsApiError({
          code: response.status,
          fbtrace_id: trace,
          message: `Meta Graph API request failed: HTTP ${response.status}`,
          type: "HTTPError",
        });
      }

      const evidence = {
        operation: path,
        providerRequestId: trace,
        providerVersion: this.apiVersion,
      };
      assertPaginatedResponse(json, evidence);
      if (firstPage) {
        firstPage = false;
        pagination.onRequestId?.(evidence.providerRequestId);
      }

      if (
        pagination.itemGuard &&
        !json.data.every((item) => pagination.itemGuard?.(item))
      ) {
        throw new MetaAdsContractDriftError(evidence);
      }

      pagination.onPageRead?.(json.data, evidence.providerRequestId);
      all.push(...json.data);
      const next = json.paging?.next;
      if (pagination.stopAfter?.(json.data)) {
        return all;
      }

      if (
        pagination.maxResults !== undefined &&
        all.length >= pagination.maxResults
      ) {
        if (all.length > pagination.maxResults || next) {
          pagination.onTruncated?.();
        }
        return all.slice(0, pagination.maxResults);
      }

      nextUrl = next
        ? this.buildNextPageUrl(next, options).toString()
        : undefined;
    }

    return all;
  }

  private buildNextPageUrl(
    nextUrl: string,
    options: MetaAdsRequestOptions
  ): URL {
    const url = new URL(nextUrl);
    const accessToken = options.accessToken ?? this.accessToken;
    if (!url.searchParams.has("access_token")) {
      url.searchParams.set("access_token", accessToken);
    }

    const appSecretProof =
      options.appSecretProof ??
      (accessToken === this.accessToken ? this.appSecretProof : undefined);
    if (appSecretProof && !url.searchParams.has("appsecret_proof")) {
      url.searchParams.set("appsecret_proof", appSecretProof);
    }

    return url;
  }

  private async fetchJsonWithRetry<T>(
    url: URL,
    init: RequestInit
  ): Promise<{ json: T; response: Response; trace: string | undefined }> {
    const method = (init.method ?? "GET").toUpperCase();
    const isWrite = method !== "GET" && method !== "HEAD";
    const prepared =
      this.credentialTransport === "body"
        ? await prepareBodyCredentialRequest(url, init, {
            appSecret: this.appSecret,
          })
        : { batched: false, init, url };

    const budget = new MetaRateLimitBudget(this.rateLimitPolicy, Date.now);
    // A trace or diagnostic that echoes one of these is dropped.
    const credentials = [
      url.searchParams.get("access_token"),
      url.searchParams.get("appsecret_proof"),
      this.appSecret,
    ];
    let transientRetries = 0;
    for (;;) {
      // Nothing is sent at or after the caller's deadline.
      budget.beforeSend({ method, path: url.pathname });
      let response: Response;
      try {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- retries are sequential and reads depend on the prior response (#692).
        const sent = await this.fetchImpl(prepared.url, prepared.init);
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the batch body belongs to this attempt's response.
        response = prepared.batched ? await unwrapBatchResponse(sent) : sent;
      } catch (error) {
        if (isWrite) {
          throw new MetaAdsAmbiguousWriteError({
            cause: error,
            method,
            path: url.pathname,
          });
        }
        throw error;
      }

      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- retries are sequential and reads depend on the prior response (#692).
      const json = await parseAnswer<T>(response, {
        credentials,
        isWrite,
        method,
        path: url.pathname,
      });

      const trace = filterAnswer(json, response, credentials);

      if (isWrite && isRetryableGraphStatus(response.status)) {
        throw new MetaAdsAmbiguousWriteError({
          method,
          path: url.pathname,
          providerRequestId: trace,
          status: response.status,
        });
      }

      // Meta refuses a throttled call before acting on it, so a write is as
      // safe to resend as a read; the budget throws MetaAdsRateLimitError.
      const throttled = rateLimitedError(json);
      if (throttled) {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the retry waits for Meta's throttle to clear.
        await delay(budget.throttled(throttled, response.headers));
        continue;
      }

      // A transient read failure is resent only within the same budget, so
      // a long Retry-After cannot hold the call past it or the deadline.
      const transientWaitMs =
        isRetryableGraphStatus(response.status) &&
        transientRetries < GRAPH_RETRY_MAX_ATTEMPTS - 1
          ? resolveGraphRetryDelayMs(response, transientRetries + 1)
          : undefined;
      if (transientWaitMs !== undefined && budget.reserve(transientWaitMs)) {
        transientRetries += 1;
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the next request depends on the prior page cursor or mutation result (#507).
        await delay(transientWaitMs);
        continue;
      }

      // Only a successful answer is heard; a failure's trace is on its error.
      if (response.ok && !isGraphApiErrorResponse(json)) {
        this.onProviderRequestId?.(trace);
      }
      return { json, response, trace };
    }
  }
}

function buildRequestBody(
  body: Record<string, unknown> | undefined
): URLSearchParams | undefined {
  if (!body) {
    return undefined;
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return params;
}

function buildAudienceUsersBody(
  input: SyncAudienceUsersInput
): Record<string, unknown> {
  assertAudienceUsersInput(input);
  return {
    payload: JSON.stringify({
      app_ids: input.appIds,
      data: input.data,
      data_source: input.dataSource,
      ig_account_ids: input.igAccountIds,
      page_ids: input.pageIds,
      schema: input.schema,
    }),
    session: input.session ? JSON.stringify(input.session) : undefined,
  };
}

export function buildAudienceSharingBody(
  input: Pick<
    ShareCustomAudienceInput,
    | "adAccountIds"
    | "audienceId"
    | "permissions"
    | "relationshipType"
    | "replace"
  >
): Record<string, unknown> {
  assertNonBlankString(input.audienceId, "Custom audience ID");
  assertNumericStringList(input.adAccountIds, "Ad account IDs");
  if (input.relationshipType !== undefined) {
    assertNonEmptyStringList(input.relationshipType, "Relationship types");
  }
  return {
    adaccounts: JSON.stringify(input.adAccountIds),
    permissions: input.permissions,
    relationship_type: input.relationshipType
      ? JSON.stringify(input.relationshipType)
      : undefined,
    replace: input.replace,
  };
}

export function buildAudienceUnsharingBody(
  input: Pick<UnshareCustomAudienceInput, "adAccountIds" | "audienceId">
): Record<string, unknown> {
  assertNonBlankString(input.audienceId, "Custom audience ID");
  assertNumericStringList(input.adAccountIds, "Ad account IDs");
  return { adaccounts: JSON.stringify(input.adAccountIds) };
}

function assertAudienceUsersInput(input: SyncAudienceUsersInput): void {
  if (input.data.length === 0) {
    throw new Error("Audience user upload requires at least one record.");
  }
  if (input.data.length > AUDIENCE_USERS_MAX_RECORDS) {
    throw new Error(
      `Audience user upload accepts at most ${AUDIENCE_USERS_MAX_RECORDS} records per request.`
    );
  }
  for (const [rowIndex, row] of input.data.entries()) {
    if (row.length !== input.schema.length) {
      throw new Error(
        `Audience user upload row ${rowIndex + 1} must match the schema length.`
      );
    }
    for (const [columnIndex, field] of input.schema.entries()) {
      if (!HASHED_AUDIENCE_SCHEMA_FIELDS.has(field)) {
        continue;
      }
      const value = row[columnIndex];
      if (typeof value !== "string" || !SHA256_HEX_PATTERN.test(value)) {
        throw new Error(
          `Audience user upload field ${field} at row ${rowIndex + 1} must be a lowercase SHA-256 hexadecimal value.`
        );
      }
    }
  }
}

export function assertConversionEventsInput(
  input: SendConversionEventsInput
): void {
  if (input.events.length === 0) {
    throw new Error("Conversions API requires at least one event.");
  }
  if (input.events.length > CONVERSION_EVENTS_MAX_BATCH_SIZE) {
    throw new Error(
      `Conversions API accepts at most ${CONVERSION_EVENTS_MAX_BATCH_SIZE} events per request.`
    );
  }
  for (const [eventIndex, event] of input.events.entries()) {
    if (!hasConversionUserDataValue(event.user_data)) {
      throw new Error(
        `Conversions API event ${eventIndex + 1} requires at least one non-empty user_data value.`
      );
    }
    if (
      event.action_source === "website" &&
      (!event.event_source_url || !event.user_data.client_user_agent)
    ) {
      throw new Error(
        `Conversions API website event ${eventIndex + 1} requires event_source_url and client_user_agent.`
      );
    }
    for (const field of HASHED_CONVERSION_USER_DATA_FIELDS) {
      const value = event.user_data[field];
      if (value === undefined) {
        continue;
      }
      const values = Array.isArray(value) ? value : [value];
      if (
        values.length === 0 ||
        values.some((item) => !SHA256_HEX_PATTERN.test(item))
      ) {
        throw new Error(
          `Conversions API user_data.${field} on event ${eventIndex + 1} must contain lowercase SHA-256 hexadecimal values.`
        );
      }
    }
  }
}

function hasConversionUserDataValue(
  value: SendConversionEventsInput["events"][number]["user_data"]
): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return Object.values(value).some((item) => {
    if (typeof item === "string") {
      return item.trim().length > 0;
    }
    if (typeof item === "number") {
      return Number.isSafeInteger(item) && item >= 0;
    }
    return (
      Array.isArray(item) &&
      item.length > 0 &&
      item.every(
        (arrayItem) =>
          typeof arrayItem === "string" && arrayItem.trim().length > 0
      )
    );
  });
}

function assertConversionEventsResponse(
  value: unknown,
  evidence: {
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): asserts value is SendConversionEventsResult {
  if (
    typeof value !== "object" ||
    value === null ||
    !("events_received" in value) ||
    typeof value.events_received !== "number" ||
    !Number.isInteger(value.events_received) ||
    value.events_received < 0 ||
    ("fbtrace_id" in value && typeof value.fbtrace_id !== "string") ||
    ("messages" in value &&
      (!Array.isArray(value.messages) ||
        value.messages.some((message) => typeof message !== "string")))
  ) {
    throw new MetaAdsContractDriftError(evidence);
  }
}

function assertAdAccountResponse(
  value: unknown,
  evidence: {
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): asserts value is MetaAdAccount {
  if (!isRecord(value)) {
    throw new MetaAdsContractDriftError(evidence);
  }

  if (
    !hasValidAdAccountStringFields(value) ||
    !hasValidAdAccountStatus(value) ||
    !hasValidAdAccountTimezone(value)
  ) {
    throw new MetaAdsContractDriftError(evidence);
  }
}

function hasValidAdAccountStringFields(
  value: Record<string, unknown>
): boolean {
  return (
    AD_ACCOUNT_REQUIRED_STRING_FIELDS.every(
      (field) => typeof value[field] === "string"
    ) &&
    AD_ACCOUNT_OPTIONAL_STRING_FIELDS.every(
      (field) => value[field] === undefined || typeof value[field] === "string"
    ) &&
    typeof value.id === "string" &&
    value.id.startsWith("act_")
  );
}

function hasValidAdAccountStatus(value: Record<string, unknown>): boolean {
  return (
    typeof value.account_status === "number" &&
    Number.isInteger(value.account_status) &&
    AD_ACCOUNT_STATUSES.has(value.account_status)
  );
}

function hasValidAdAccountTimezone(value: Record<string, unknown>): boolean {
  return (
    typeof value.timezone_id === "number" &&
    Number.isInteger(value.timezone_id) &&
    value.timezone_id >= 0 &&
    value.timezone_id <= 4_294_967_295 &&
    typeof value.timezone_name === "string" &&
    typeof value.timezone_offset_hours_utc === "number" &&
    Number.isFinite(value.timezone_offset_hours_utc)
  );
}

function isCustomAudienceAdAccount(
  value: unknown
): value is CustomAudienceAdAccount {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    NUMERIC_ID_PATTERN.test(value.id)
  );
}

function isCustomAudienceSharingData(
  value: unknown
): value is CustomAudienceSharingData {
  return (
    isRecord(value) &&
    typeof value.ad_acct_id === "string" &&
    typeof value.business_id === "string" &&
    NUMERIC_ID_PATTERN.test(value.business_id) &&
    typeof value.audience_share_status === "string" &&
    isStringArray(value.errors)
  );
}

function assertNumericStringList(values: string[], label: string): void {
  assertNonEmptyStringList(values, label);
  if (values.some((value) => !NUMERIC_ID_PATTERN.test(value))) {
    throw new Error(`${label} must contain bare numeric IDs.`);
  }
}

function assertShareCustomAudienceResponse(
  value: unknown,
  evidence: {
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): asserts value is ShareCustomAudienceResult {
  if (
    !isRecord(value) ||
    typeof value.success !== "boolean" ||
    !Array.isArray(value.sharing_data) ||
    !value.sharing_data.every(isCustomAudienceSharingData)
  ) {
    throw new MetaAdsContractDriftError(evidence);
  }
}

function assertMutationSuccessResponse(
  value: unknown,
  evidence: {
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): asserts value is MetaMutationSuccessResult {
  if (!isRecord(value) || typeof value.success !== "boolean") {
    throw new MetaAdsContractDriftError(evidence);
  }
}

function assertUnixTimestamp(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative Unix timestamp.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isLeadFieldData(value: unknown): value is LeadFieldData {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    isStringArray(value.values)
  );
}

function isLeadForm(value: unknown): value is LeadForm {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string"
  );
}

function isLeadRecord(value: unknown): value is LeadRecord {
  return (
    isRecord(value) &&
    (value.ad_id === undefined || typeof value.ad_id === "string") &&
    typeof value.created_time === "string" &&
    Array.isArray(value.field_data) &&
    value.field_data.every(isLeadFieldData) &&
    typeof value.form_id === "string" &&
    typeof value.id === "string"
  );
}

interface ManagedPageAccessEntry {
  access_token?: string;
  id: string;
  tasks?: string[];
}

function isTokenPermission(value: unknown): value is MetaTokenPermission {
  return (
    isRecord(value) &&
    typeof value.permission === "string" &&
    typeof value.status === "string"
  );
}

function isManagedPageAccessEntry(
  value: unknown
): value is ManagedPageAccessEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { access_token: token, id, tasks } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    (token === undefined || typeof token === "string") &&
    (tasks === undefined ||
      (Array.isArray(tasks) && tasks.every((task) => typeof task === "string")))
  );
}

function isInstagramAccount(
  value: unknown
): value is MetaAdAccountInstagramAccount {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { id, username } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    (username === undefined || typeof username === "string")
  );
}

function isTargetingSentenceLine(
  value: unknown
): value is MetaTargetingSentenceLine {
  return (
    isRecord(value) &&
    typeof value.content === "string" &&
    Array.isArray(value.children) &&
    value.children.every((child) => typeof child === "string")
  );
}

function isAdVideo(value: unknown): value is MetaAdVideo {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.status === undefined || isRecord(value.status))
  );
}

function isAdImageListing(value: unknown): value is MetaAdImageListing {
  return (
    isRecord(value) &&
    typeof value.hash === "string" &&
    (value.account_id === undefined || typeof value.account_id === "string")
  );
}

/** Rows a list asks Meta for per page, and the most it returns. */
const LIST_PAGE_SIZE = 100;
const LIST_MAX_RESULTS = 500;
// Meta's opaque cursors are base64url-like; anything else is not followed.
const LIST_CURSOR = /^[\w=-]{1,512}$/u;

/**
 * Whether Meta's `next` is a well-formed https URL. Loop never requests it:
 * it only says that Meta offers another page.
 */
function isContinuationUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * One list page: its rows and, when Meta offers another page, the `after`
 * cursor to ask for it. Undefined when the page, its paging object, its
 * `next` or its cursor has another shape: a malformed continuation is never
 * read as the last page.
 */
function listPage(
  value: unknown
): { rows: MetaListedObject[]; after?: string } | undefined {
  if (
    !(
      isRecord(value) &&
      Array.isArray(value.data) &&
      value.data.every(isListedObject)
    )
  ) {
    return;
  }
  const { paging } = value;
  if (paging === undefined) {
    return { rows: value.data };
  }
  if (!isRecord(paging) || Array.isArray(paging)) {
    return;
  }
  const { next } = paging;
  if (next === undefined) {
    return { rows: value.data };
  }
  if (typeof next !== "string" || !isContinuationUrl(next)) {
    return;
  }
  const after = isRecord(paging.cursors) ? paging.cursors.after : undefined;
  if (typeof after !== "string" || !LIST_CURSOR.test(after)) {
    return;
  }
  return { rows: value.data, after };
}

const optionalString = (value: unknown) =>
  value === undefined || typeof value === "string";

function isListedObject(value: unknown): value is MetaListedObject {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.account_id === "string" &&
    typeof value.status === "string" &&
    typeof value.effective_status === "string" &&
    typeof value.name === "string" &&
    [
      value.campaign_id,
      value.adset_id,
      value.daily_budget,
      value.lifetime_budget,
    ].every(optionalString)
  );
}

function isTargetingSearchResult(
  value: unknown
): value is MetaTargetingSearchResult {
  return (
    isRecord(value) &&
    (typeof value.key === "string" || typeof value.key === "number")
  );
}

function assertPaginatedResponse<T>(
  value: GraphApiResponse<T[]>,
  evidence: {
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): asserts value is GraphApiResponse<T[]> & { data: T[] } {
  const paging = value && typeof value === "object" ? value.paging : undefined;
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray(value.data) ||
    (paging !== undefined &&
      (typeof paging !== "object" ||
        paging === null ||
        (paging.next !== undefined && typeof paging.next !== "string")))
  ) {
    throw new MetaAdsContractDriftError(evidence);
  }
}

function buildInsightsParams(input: GetInsightsInput): Record<string, string> {
  if (input.breakdown && input.breakdownPreset) {
    throw new Error("Insights accepts breakdown or breakdownPreset, not both.");
  }

  const params: Record<string, string> = {
    fields: input.fields ?? INSIGHT_FIELDS_BY_LEVEL[input.level],
    level: input.level,
    time_range: JSON.stringify({ since: input.since, until: input.until }),
  };

  if (input.actionAttributionWindows) {
    params.action_attribution_windows = JSON.stringify(
      input.actionAttributionWindows
    );
  }

  if (input.time_increment !== undefined) {
    if (input.time_increment !== 1) {
      throw new Error("Insights supports only a daily time_increment of 1.");
    }
    params.time_increment = "1";
  }

  const filters = [
    ["campaign.id", input.campaignId],
    ["adset.id", input.adSetId],
    ["ad.id", input.adId],
  ].flatMap(([field, value]) => {
    if (value === undefined) {
      return [];
    }
    if (typeof value !== "string" || !/^[1-9]\d{0,31}$/u.test(value)) {
      throw new Error("Invalid insights filter id.");
    }
    return [{ field, operator: "EQUAL", value }];
  });
  if (filters.length) {
    params.filtering = JSON.stringify(filters);
  } else if (input.level === "campaign") {
    params.filtering = JSON.stringify([
      {
        field: "campaign.delivery_info",
        operator: "NOT_IN",
        value: ["deleted"],
      },
    ]);
  }

  if (input.breakdown) {
    params.breakdowns = input.breakdown;
  } else if (input.breakdownPreset) {
    const preset = INSIGHT_BREAKDOWN_PRESETS[input.breakdownPreset];
    if (preset.breakdowns) {
      params.breakdowns = preset.breakdowns.join(",");
    }
    if (preset.actionBreakdowns) {
      params.action_breakdowns = preset.actionBreakdowns.join(",");
    }
  }

  return params;
}

function buildAdPreviewParams(input: {
  adFormat: MetaAdPreviewFormat;
  dynamicCreativeSpec?: Record<string, unknown>;
  fields?: string;
  height?: number;
  locale?: string;
  width?: number;
}): Record<string, number | string | undefined> {
  return {
    ad_format: input.adFormat,
    dynamic_creative_spec: input.dynamicCreativeSpec
      ? JSON.stringify(input.dynamicCreativeSpec)
      : undefined,
    fields: input.fields ?? "body",
    height: input.height,
    locale: input.locale,
    width: input.width,
  };
}

function buildAutomatedRuleBody(
  input: CreateAutomatedRuleInput | UpdateAutomatedRuleInput
): Record<string, unknown> {
  return {
    evaluation_spec: input.evaluationSpec
      ? JSON.stringify(input.evaluationSpec)
      : undefined,
    execution_spec: input.executionSpec
      ? JSON.stringify(input.executionSpec)
      : undefined,
    name: input.name,
    schedule_spec: input.scheduleSpec
      ? JSON.stringify(input.scheduleSpec)
      : undefined,
    status: input.status,
  };
}

const BUDGET_STATE_PAGE = 200;

/** A Graph edge's rows, whether Meta paged it, or undefined when malformed. */
function edgeData(
  value: unknown
): { complete: boolean; data: Record<string, unknown>[] } | undefined {
  if (!(isRecord(value) && Array.isArray(value.data))) {
    return undefined;
  }
  const paging = isRecord(value.paging) ? value.paging : {};
  return {
    complete: paging.next === undefined && value.data.every(isRecord),
    data: value.data.filter(isRecord),
  };
}

const CAMPAIGN_BUDGET_FIELDS = [
  "bid_strategy",
  "daily_budget",
  "effective_status",
  "is_adset_budget_sharing_enabled",
  "lifetime_budget",
  "status",
  "stop_time",
] as const;
const BUDGET_SCHEDULE_FIELDS = [
  "id",
  "budget_value",
  "budget_value_type",
  "time_start",
  "time_end",
  "status",
] as const;
const AD_BID_FIELDS = ["bid_amount", "id", "status"] as const;
const AD_SET_BUDGET_FIELDS = [
  "bid_adjustments",
  "bid_amount",
  "bid_strategy",
  "daily_budget",
  "effective_status",
  "end_time",
  "lifetime_budget",
  "status",
] as const;

function pick<TKey extends string>(
  source: Record<string, unknown>,
  keys: readonly TKey[]
): Partial<Record<TKey, unknown>> {
  return Object.fromEntries(
    keys.flatMap((key) => (key in source ? [[key, source[key]]] : []))
  ) as Partial<Record<TKey, unknown>>;
}

function campaignBody(
  input: CreateCampaignInput,
  offset: number
): Record<string, unknown> {
  return {
    // Advantage campaign budget: the campaign carries the budget.
    // @see https://developers.facebook.com/docs/marketing-api/bidding/guides/campaign-budget-optimization/
    bid_strategy: input.bidStrategy,
    buying_type: "AUCTION",
    daily_budget: toMinorCurrency(input.dailyBudget, offset),
    is_adset_budget_sharing_enabled:
      input.isAdSetBudgetSharingEnabled === undefined
        ? undefined
        : String(input.isAdSetBudgetSharingEnabled),
    lifetime_budget: toMinorCurrency(input.lifetimeBudget, offset),
    name: input.name,
    objective: input.objective,
    special_ad_categories: JSON.stringify(input.specialAdCategories ?? []),
    // @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/special-ad-category#issues-elections-politics
    special_ad_category_country: input.specialAdCategoryCountry
      ? JSON.stringify(input.specialAdCategoryCountry)
      : undefined,
    start_time: input.startTime,
    stop_time: input.endTime,
    status: input.status ?? "PAUSED",
  };
}

function adSetBody(
  input: CreateAdSetInput,
  offset: number
): Record<string, unknown> {
  return {
    bid_amount: toMinorCurrency(input.bidAmount, offset),
    bid_strategy: input.bidStrategy,
    billing_event: input.billingEvent,
    campaign_id: input.campaignId,
    daily_budget: toMinorCurrency(input.dailyBudget, offset),
    destination_type: input.destinationType,
    end_time: input.endTime,
    lifetime_budget: toMinorCurrency(input.lifetimeBudget, offset),
    name: input.name,
    optimization_goal: input.optimizationGoal,
    promoted_object: input.promotedObject
      ? JSON.stringify(input.promotedObject)
      : undefined,
    start_time: input.startTime,
    status: input.status ?? "PAUSED",
    targeting: JSON.stringify(input.targeting),
  };
}

function adCreativeBody(input: CreateAdCreativeInput): Record<string, unknown> {
  return {
    asset_feed_spec: input.assetFeedSpec
      ? JSON.stringify(input.assetFeedSpec)
      : undefined,
    authorization_category: input.authorizationCategory,
    // `{ type, value: { link } }` on an existing-post creative.
    // @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adcreatives#parameters
    call_to_action: input.callToAction
      ? JSON.stringify(input.callToAction)
      : undefined,
    // @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/shops-ads
    destination_spec: input.destinationSpec
      ? JSON.stringify(input.destinationSpec)
      : undefined,
    instagram_user_id: input.instagramUserId,
    name: input.name,
    object_id: input.objectId,
    object_story_id: input.objectStoryId,
    object_story_spec: input.objectStorySpec
      ? JSON.stringify(input.objectStorySpec)
      : undefined,
    source_instagram_media_id: input.sourceInstagramMediaId,
    url_tags: input.urlTags,
  };
}

function adBody(input: CreateAdInput): Record<string, unknown> {
  return {
    adset_id: input.adsetId,
    creative: JSON.stringify({ creative_id: input.creativeId }),
    name: input.name,
    status: input.status ?? "PAUSED",
  };
}

function validateCreateRequest(
  request: MetaValidateCreateInput,
  offset: number
): {
  body: Record<string, unknown>;
  edge: string;
} {
  switch (request.kind) {
    case "campaign": {
      return { body: campaignBody(request.input, offset), edge: "campaigns" };
    }
    case "adSet": {
      assertAdSetBid(request.input);
      return { body: adSetBody(request.input, offset), edge: "adsets" };
    }
    case "adCreative": {
      assertAdCreativeInput(request.input);
      return { body: adCreativeBody(request.input), edge: "adcreatives" };
    }
    case "ad": {
      return { body: adBody(request.input), edge: "ads" };
    }
    default: {
      throw new Error("Unknown Meta validate-only create kind.");
    }
  }
}

function assertAdSetBid(input: CreateAdSetInput): void {
  const capped =
    input.bidStrategy === "LOWEST_COST_WITH_BID_CAP" ||
    input.bidStrategy === "COST_CAP";
  if (capped && !(input.bidAmount && input.bidAmount > 0)) {
    throw new Error(
      `Ad set bid strategy ${input.bidStrategy} needs a positive bidAmount.`
    );
  }
  if (!capped && input.bidAmount !== undefined) {
    throw new Error(
      "Ad set bidAmount needs bidStrategy LOWEST_COST_WITH_BID_CAP or COST_CAP."
    );
  }
}

/**
 * Every effective status each edge accepts except DELETED, so archived
 * children are listed too. Ad-only statuses are not valid on ad sets.
 */
const UNDELETED_EFFECTIVE_STATUSES = {
  campaigns: ["ACTIVE", "ARCHIVED", "IN_PROCESS", "PAUSED", "WITH_ISSUES"],
  ads: [
    "ACTIVE",
    "ADSET_PAUSED",
    "ARCHIVED",
    "CAMPAIGN_PAUSED",
    "DISAPPROVED",
    "IN_PROCESS",
    "PAUSED",
    "PENDING_BILLING_INFO",
    "PENDING_REVIEW",
    "PREAPPROVED",
    "WITH_ISSUES",
  ],
  adsets: [
    "ACTIVE",
    "ARCHIVED",
    "CAMPAIGN_PAUSED",
    "IN_PROCESS",
    "PAUSED",
    "WITH_ISSUES",
  ],
} as const;

/**
 * Currencies Meta writes in whole units (offset 1); every other currency it
 * writes in hundredths (offset 100).
 * @see https://developers.facebook.com/docs/marketing-api/currencies
 */
const WHOLE_UNIT_CURRENCIES = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "IDR",
  "ISK",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
]);

/** How many of Meta's minor units make one unit of the currency. */
export function metaCurrencyOffset(currency: string): number {
  return WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100;
}

function toMinorCurrency(
  amount: number | undefined,
  offset: number
): number | undefined {
  if (amount === undefined) {
    return undefined;
  }
  const minor = Math.round(amount * offset);
  if (amount > 0 && minor < 1) {
    throw new Error(
      `Meta amount ${amount} rounds to zero in the account currency's minor units.`
    );
  }
  return minor;
}

function assertCompatibleBudgetUpdate(
  dailyBudget: number | undefined,
  lifetimeBudget: number | undefined,
  label: string
): void {
  if (dailyBudget !== undefined && lifetimeBudget !== undefined) {
    throw new Error(
      `${label} accepts dailyBudget or lifetimeBudget, not both.`
    );
  }
}

function assertAdCreativeInput(input: CreateAdCreativeInput): void {
  if (input.objectStoryId && input.objectStorySpec) {
    throw new Error(
      "Ad creative accepts objectStoryId or objectStorySpec, not both."
    );
  }
  if (input.assetFeedSpec && !input.objectStorySpec) {
    throw new Error("Ad creative assetFeedSpec requires objectStorySpec.");
  }
  if (input.callToAction) {
    if (!input.objectStoryId && !input.sourceInstagramMediaId) {
      throw new Error(
        "Ad creative callToAction applies only to an existing post creative."
      );
    }
    assertCallToAction(input.callToAction.type, input.callToAction.value.link);
  }
}

function assertHasUpdateFields(
  fields: Record<string, unknown>,
  label: string
): void {
  if (Object.values(fields).every((value) => value === undefined)) {
    throw new Error(`${label} requires at least one field to update.`);
  }
}

function assertNonBlankString(value: string, label: string): void {
  if (!value.trim()) {
    throw new Error(`${label} is required.`);
  }
}

function isOptionalIdReference(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) && typeof value.id === "string" && value.id.length > 0)
  );
}

function withEvidence<T extends object>(
  value: T,
  providerRequestId: string | undefined
): T & { providerRequestId?: string } {
  return providerRequestId ? { ...value, providerRequestId } : value;
}

function assertGraphObjectId(value: string, label: string): void {
  if (!GRAPH_OBJECT_ID_PATTERN.test(value)) {
    throw new Error(`${label} must contain only digits and underscores.`);
  }
}

function assertNonEmptyStringList(values: string[], label: string): void {
  if (values.length === 0) {
    throw new Error(`${label} must include at least one value.`);
  }
  if (values.some((value) => !value.trim())) {
    throw new Error(`${label} cannot include blank values.`);
  }
}

function uniqueNonBlankStrings(values: string[], label: string): string[] {
  assertNonEmptyStringList(values, label);
  return [...new Set(values.map((value) => value.trim()))];
}

function ensureFields(
  fields: string | undefined,
  requiredFields: string
): string {
  if (!fields) {
    return requiredFields;
  }

  const values = fields.split(",").flatMap((field) => {
    const trimmed = field.trim();
    return trimmed ? [trimmed] : [];
  });
  const valueSet = new Set(values);
  for (const field of requiredFields.split(",")) {
    if (!valueSet.has(field)) {
      values.push(field);
      valueSet.add(field);
    }
  }
  return values.join(",");
}

function isLikelyDuplicateAdLabelError(error: unknown): boolean {
  if (!(error instanceof MetaAdsApiError)) {
    return false;
  }

  // Meta does not expose a stable typed duplicate-label error here across API
  // versions, so recovery is limited to clear duplicate/conflict diagnostics.
  const text = `${error.message} ${error.userMessage ?? ""}`.toLowerCase();
  return (
    text.includes("already exists") ||
    text.includes("conflict") ||
    text.includes("duplicate") ||
    text.includes("same name")
  );
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function assertSingleMediaSource(
  remoteUrl: string | undefined,
  bytes: ArrayBuffer | Blob | undefined,
  label: string,
  remoteFieldName: string
): void {
  if (!remoteUrl && bytes === undefined) {
    throw new Error(`${label} requires ${remoteFieldName} or bytes.`);
  }
  if (remoteUrl && bytes !== undefined) {
    throw new Error(`${label} accepts ${remoteFieldName} or bytes, not both.`);
  }
}

function assertDirectVideoUploadSize(
  bytes: ArrayBuffer | Blob | undefined
): void {
  if (bytes === undefined) {
    throw new Error("Ad video upload requires fileUrl or bytes.");
  }

  const size = bytes instanceof Blob ? bytes.size : bytes.byteLength;
  if (size > DIRECT_VIDEO_UPLOAD_MAX_BYTES) {
    throw new Error(
      `Ad video upload bytes must be ${DIRECT_VIDEO_UPLOAD_MAX_BYTES} bytes or smaller; use fileUrl or a resumable upload workflow for larger videos.`
    );
  }
}

async function encodeMediaUploadBytesToBase64(
  bytes: ArrayBuffer | Blob | undefined,
  label: string
): Promise<string> {
  if (bytes === undefined) {
    throw new Error(`${label} requires sourceUrl or bytes.`);
  }

  const arrayBuffer = bytes instanceof Blob ? await bytes.arrayBuffer() : bytes;
  const view = new Uint8Array(arrayBuffer);
  const chunkSize = 0x80_00;
  let binary = "";
  for (let offset = 0; offset < view.length; offset += chunkSize) {
    binary += String.fromCodePoint(
      ...view.subarray(offset, offset + chunkSize)
    );
  }
  return btoa(binary);
}

function buildMediaUploadFormData(input: {
  bytes: ArrayBuffer | Blob | undefined;
  fieldName: string;
  filename: string;
  label: string;
}): FormData {
  if (input.bytes === undefined) {
    throw new Error(`${input.label} requires fileUrl or bytes.`);
  }

  const formData = new FormData();
  const blob =
    input.bytes instanceof Blob ? input.bytes : new Blob([input.bytes]);
  formData.append(input.fieldName, blob, input.filename);
  return formData;
}

function appendOptionalFormField(
  formData: FormData,
  key: string,
  value: string | undefined
): void {
  if (value !== undefined) {
    formData.append(key, value);
  }
}

// A Graph diagnostic can echo even an opaque credential. Drop that field
// before constructing any exception, including a rate-limit refusal.
function dropCredentialEchoes(
  error: GraphApiError,
  credentials: (string | undefined | null)[]
) {
  for (const key of [
    "message",
    "error_user_title",
    "error_user_msg",
    "fbtrace_id",
  ] as const) {
    const value = error[key];
    if (
      typeof value === "string" &&
      credentials.some((secret) => secret && value.includes(secret))
    ) {
      error[key] = "";
    }
  }
}

function isGraphApiErrorResponse<T>(
  json: GraphApiResponse<T> | T
): json is GraphApiResponse<T> & { error: GraphApiError } {
  return (
    typeof json === "object" &&
    json !== null &&
    "error" in json &&
    Boolean(json.error)
  );
}

/** Graph error codes Meta documents as unknown (1) or temporary (2). */
const TRANSIENT_GRAPH_CODES: ReadonlySet<number> = new Set([1, 2]);

/**
 * Whether Meta reports an error it may not have finished handling: code 1
 * or 2, or is_transient. A throttle (rate-limit code) is handled before
 * this, because Meta refuses a throttled call before acting on it.
 */
function isTransientGraphError(error: GraphApiError): boolean {
  return (
    error.is_transient === true ||
    (error.code !== undefined && TRANSIENT_GRAPH_CODES.has(error.code))
  );
}

/** The Graph error of a throttled response, or undefined for any other. */
function rateLimitedError(json: unknown): GraphApiError | undefined {
  return isGraphApiErrorResponse(json) && isMetaRateLimitCode(json.error.code)
    ? json.error
    : undefined;
}

function isRetryableGraphStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * A response's trace: the first nonempty of the Graph error body's
 * fbtrace_id, the x-fb-trace-id header and the x-fb-request-id header.
 */
function responseTraceId(
  json: unknown,
  response: Response
): string | undefined {
  return getGraphTraceId(json) ?? getMetaRequestId(response);
}

/**
 * The answer's JSON body. An unreadable body throws with the answer's own
 * header trace, or none, attached: never another request's.
 */
async function parseAnswer<T>(
  response: Response,
  request: {
    credentials: (string | null | undefined)[];
    isWrite: boolean;
    method: string;
    path: string;
  }
): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (error) {
    const trace = withoutCredentials(
      getMetaRequestId(response),
      request.credentials
    );
    if (request.isWrite) {
      throw new MetaAdsAmbiguousWriteError({
        cause: error,
        method: request.method,
        path: request.path,
        providerRequestId: trace,
        status: response.status,
      });
    }
    throw attachRequestTrace(error, trace);
  }
}

/**
 * Filters the answer once and returns its one trace: the Graph error's
 * fbtrace_id, else the header's, or none, after the credential-echo
 * filter. Only a Graph error object is touched (a scalar, null or missing
 * error keeps its own retry, refusal and classification); it then carries
 * that same trace. Every consumer (errors, evidence, page callbacks, the
 * hook) gets this value, and nothing reads the raw header again (#3182 r5).
 */
function filterAnswer(
  json: unknown,
  response: Response,
  credentials: (string | null | undefined)[]
): string | undefined {
  const graphError =
    isGraphApiErrorResponse(json) && isRecord(json.error)
      ? json.error
      : undefined;
  if (graphError) {
    dropCredentialEchoes(graphError, credentials);
  }
  const trace = answerTrace(json, response, credentials);
  if (graphError) {
    if (trace) {
      graphError.fbtrace_id = trace;
    } else {
      delete graphError.fbtrace_id;
    }
  }
  return trace;
}

/** The answer's trace, unless it echoes a credential (dropCredentialEchoes). */
function answerTrace(
  json: unknown,
  response: Response,
  credentials: (string | null | undefined)[]
): string | undefined {
  return withoutCredentials(responseTraceId(json, response), credentials);
}

function withoutCredentials(
  trace: string | undefined,
  credentials: (string | null | undefined)[]
): string | undefined {
  return trace && credentials.some((secret) => secret && trace.includes(secret))
    ? undefined
    : trace;
}

function getGraphTraceId(json: unknown): string | undefined {
  if (!(isGraphApiErrorResponse(json) && isRecord(json.error))) {
    return undefined;
  }
  return nonEmptyTrace(json.error.fbtrace_id);
}

function getMetaRequestId(response: Response): string | undefined {
  return (
    nonEmptyTrace(response.headers.get("x-fb-trace-id")) ??
    nonEmptyTrace(response.headers.get("x-fb-request-id"))
  );
}

function nonEmptyTrace(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function requireUniqueNamedResource<T extends { id: string; name?: string }>(
  resources: T[],
  name: string
): T | undefined {
  const matches = resources.filter((resource) => resource.name === name);
  if (matches.length > 1) {
    throw new Error(
      `Meta Ads reconciliation found multiple resources named ${JSON.stringify(name)}.`
    );
  }
  return matches[0];
}

function resolveGraphRetryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000;
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.max(0, retryAt - Date.now());
    }
  }

  return GRAPH_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
}

function delay(ms: number): Promise<void> {
  // eslint-disable-next-line promise/avoid-new -- Fetch retry backoff needs a small timer primitive.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
