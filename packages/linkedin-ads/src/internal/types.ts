export interface LinkedInDate {
  day: number;
  month: number;
  year: number;
}

export const LINKEDIN_AD_ACCOUNT_ROLES = [
  "VIEWER",
  "CREATIVE_MANAGER",
  "CAMPAIGN_MANAGER",
  "ACCOUNT_MANAGER",
  "ACCOUNT_BILLING_ADMIN",
] as const;

export type LinkedInAdAccountRole = (typeof LINKEDIN_AD_ACCOUNT_ROLES)[number];

export interface LinkedInAdAccountUser {
  account: string;
  changeAuditStamps?: Record<string, unknown>;
  createdAt?: number;
  lastModifiedAt?: number;
  role: LinkedInAdAccountRole;
  user: string;
  version?: { versionTag?: string };
}

/** One approved role the authenticated member holds on a LinkedIn Page. */
export interface LinkedInOrganizationRole {
  /** `urn:li:organization:<id>`. */
  organization: string;
  /** Such as ADMINISTRATOR, CONTENT_ADMINISTRATOR, or DIRECT_SPONSORED_CONTENT_POSTER. */
  role: string;
  state: string;
}

export const LINKEDIN_AD_ACCOUNT_STATUSES = [
  "ACTIVE",
  "CANCELED",
  "DRAFT",
  "PENDING_DELETION",
  "REMOVED",
] as const;

export type LinkedInAdAccountStatus =
  (typeof LINKEDIN_AD_ACCOUNT_STATUSES)[number];

export const LINKEDIN_AD_ACCOUNT_TYPES = ["BUSINESS", "ENTERPRISE"] as const;

export type LinkedInAdAccountType = (typeof LINKEDIN_AD_ACCOUNT_TYPES)[number];

export const LINKEDIN_AD_ACCOUNT_SERVING_STATUSES = [
  "RUNNABLE",
  "STOPPED",
  "BILLING_HOLD",
  "ACCOUNT_TOTAL_BUDGET_HOLD",
  "ACCOUNT_END_DATE_HOLD",
  "RESTRICTED_HOLD",
  "INTERNAL_HOLD",
] as const;

export type LinkedInAdAccountServingStatus =
  (typeof LINKEDIN_AD_ACCOUNT_SERVING_STATUSES)[number];

export interface LinkedInAdAccount {
  currency: string;
  id: string;
  name: string;
  reference?: string;
  servingStatuses?: LinkedInAdAccountServingStatus[];
  status: LinkedInAdAccountStatus;
  test: boolean;
  type: LinkedInAdAccountType;
}

export interface SearchLinkedInAdAccountsInput {
  pageSize?: number;
  pageToken?: string;
  sortOrder?: "ASCENDING" | "DESCENDING";
  statuses?: LinkedInAdAccountStatus[];
  test?: boolean;
  types?: LinkedInAdAccountType[];
}

export const LINKEDIN_ANALYTICS_PIVOTS = [
  "COMPANY",
  "ACCOUNT",
  "SHARE",
  "CAMPAIGN",
  "CREATIVE",
  "CAMPAIGN_GROUP",
  "CONVERSION",
  "CONVERSATION_NODE",
  "CONVERSATION_NODE_OPTION_INDEX",
  "SERVING_LOCATION",
  "CARD_INDEX",
  "MEMBER_COMPANY_SIZE",
  "MEMBER_INDUSTRY",
  "MEMBER_SENIORITY",
  "MEMBER_JOB_TITLE",
  "MEMBER_JOB_FUNCTION",
  "MEMBER_COUNTRY_V2",
  "MEMBER_REGION_V2",
  "MEMBER_COMPANY",
  "PLACEMENT_NAME",
  "IMPRESSION_DEVICE_TYPE",
  "EVENT_STAGE",
] as const;

export type LinkedInAnalyticsPivot = (typeof LINKEDIN_ANALYTICS_PIVOTS)[number];

export const LINKEDIN_ANALYTICS_STATISTICS_PIVOTS = [
  "COMPANY",
  "ACCOUNT",
  "SHARE",
  "CAMPAIGN",
  "CREATIVE",
  "CAMPAIGN_GROUP",
  "CONVERSION",
  "CONVERSATION_NODE",
  "CONVERSATION_NODE_OPTION_INDEX",
  "SERVING_LOCATION",
  "OBJECTIVE_TYPE",
  "CARD_INDEX",
  "PLACEMENT_NAME",
  "IMPRESSION_DEVICE_TYPE",
  "EVENT_STAGE",
] as const;

export type LinkedInAnalyticsStatisticsPivot =
  (typeof LINKEDIN_ANALYTICS_STATISTICS_PIVOTS)[number];

export const LINKEDIN_TIME_GRANULARITIES = [
  "ALL",
  "DAILY",
  "MONTHLY",
  "YEARLY",
] as const;

export type LinkedInTimeGranularity =
  (typeof LINKEDIN_TIME_GRANULARITIES)[number];

export interface LinkedInAnalyticsElement {
  actionClicks?: number;
  approximateMemberReach?: number;
  approximateUniqueImpressions?: number;
  clicks?: number;
  comments?: number;
  companyPageClicks?: number;
  costInLocalCurrency?: string;
  dateRange?: {
    end?: LinkedInDate;
    start?: LinkedInDate;
  };
  externalWebsiteConversions?: number;
  follows?: number;
  impressions?: number;
  landingPageClicks?: number;
  leadGenerationMailContactInfoShares?: number;
  likes?: number;
  oneClickLeadFormOpens?: number;
  oneClickLeads?: number;
  opens?: number;
  otherEngagements?: number;
  pivotValues?: string[];
  reactions?: number;
  shares?: number;
  totalEngagements?: number;
  videoCompletions?: number;
  videoFirstQuartileCompletions?: number;
  videoMidpointCompletions?: number;
  videoStarts?: number;
  videoThirdQuartileCompletions?: number;
  viralClicks?: number;
  viralImpressions?: number;
}

export const LINKEDIN_CAMPAIGN_READ_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "ARCHIVED",
  "COMPLETED",
  "CANCELED",
  "DRAFT",
  "PENDING_DELETION",
  "REMOVED",
] as const;

export type LinkedInCampaignReadStatus =
  (typeof LINKEDIN_CAMPAIGN_READ_STATUSES)[number];

export const LINKEDIN_CAMPAIGN_PACING_STRATEGIES = [
  "LIFETIME",
  "ACCELERATED",
] as const;

export type LinkedInCampaignPacingStrategy =
  (typeof LINKEDIN_CAMPAIGN_PACING_STRATEGIES)[number];

export const LINKEDIN_CAMPAIGN_SERVING_STATUSES = [
  "RUNNABLE",
  "STOPPED",
  "ACCOUNT_TOTAL_BUDGET_HOLD",
  "ACCOUNT_END_DATE_HOLD",
  "CAMPAIGN_START_DATE_HOLD",
  "CAMPAIGN_END_DATE_HOLD",
  "CAMPAIGN_TOTAL_BUDGET_HOLD",
  "CAMPAIGN_AUDIENCE_COUNT_HOLD",
  "CAMPAIGN_GROUP_START_DATE_HOLD",
  "CAMPAIGN_GROUP_END_DATE_HOLD",
  "CAMPAIGN_GROUP_TOTAL_BUDGET_HOLD",
  "CAMPAIGN_GROUP_STATUS_HOLD",
  "ACCOUNT_SERVING_HOLD",
] as const;

export type LinkedInCampaignServingStatus =
  (typeof LINKEDIN_CAMPAIGN_SERVING_STATUSES)[number];

export const LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES = [
  "ACTIVE",
  "ARCHIVED",
  "CANCELED",
  "CANCELLED",
  "DRAFT",
  "PAUSED",
  "PENDING_DELETION",
  "REMOVED",
] as const;

export type LinkedInCampaignGroupReadStatus =
  (typeof LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES)[number];

export const LINKEDIN_CAMPAIGN_GROUP_CREATE_STATUSES = [
  "ACTIVE",
  "DRAFT",
] as const;

export type LinkedInCampaignGroupCreateStatus =
  (typeof LINKEDIN_CAMPAIGN_GROUP_CREATE_STATUSES)[number];

export const LINKEDIN_CAMPAIGN_GROUP_UPDATE_STATUSES = [
  "ACTIVE",
  "ARCHIVED",
  "DRAFT",
  "PAUSED",
  "PENDING_DELETION",
] as const;

export type LinkedInCampaignGroupUpdateStatus =
  (typeof LINKEDIN_CAMPAIGN_GROUP_UPDATE_STATUSES)[number];

export const LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUSES = [
  "RUNNABLE",
  "STOPPED",
  "BILLING_HOLD",
  "ACCOUNT_TOTAL_BUDGET_HOLD",
  "ACCOUNT_END_DATE_HOLD",
  "CAMPAIGN_GROUP_TOTAL_BUDGET_HOLD",
  "CAMPAIGN_GROUP_START_DATE_HOLD",
  "CAMPAIGN_GROUP_END_DATE_HOLD",
] as const;

export type LinkedInCampaignGroupServingStatus =
  (typeof LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUSES)[number];

export interface LinkedInCampaign {
  account?: string;
  associatedEntity?: string;
  audienceExpansionEnabled?: boolean;
  campaignGroup?: string;
  costType?: string;
  creativeSelection?: string;
  dailyBudget?: LinkedInMoney;
  /**
   * The ad format the campaign serves, such as STANDARD_UPDATE (single image),
   * SINGLE_VIDEO or CAROUSEL. LinkedIn may leave it unset until a creative
   * exists.
   */
  format?: string;
  id: string;
  locale?: {
    country: string;
    language: string;
  };
  name: string;
  objectiveType?: string;
  offsiteDeliveryEnabled?: boolean;
  /** NONE is manual bidding, where `unitCost` caps each bid. */
  optimizationTargetType?: string;
  pacingStrategy?: LinkedInCampaignPacingStrategy;
  politicalIntent?: string;
  runSchedule?: { end?: number; start: number };
  servingStatuses?: LinkedInCampaignServingStatus[];
  status?: LinkedInCampaignReadStatus;
  /** As LinkedIn returns it, in the versioned shape. */
  targetingCriteria?: Record<string, unknown>;
  totalBudget?: LinkedInMoney;
  type?: string;
  unitCost?: { amount: string; currencyCode?: string };
}

/**
 * A campaign group's budget optimization. Under the DYNAMIC strategy, the
 * group's daily and total budgets are shared among its campaigns.
 */
export interface LinkedInCampaignGroupBudgetOptimization {
  bidStrategy?: string;
  budgetOptimizationStrategy?: string;
}

export interface LinkedInCampaignGroup {
  account?: string;
  backfilled?: boolean;
  budgetOptimization?: LinkedInCampaignGroupBudgetOptimization;
  /** Shared among the group's campaigns; LinkedIn allows it only under DYNAMIC. */
  dailyBudget?: { amount: string; currencyCode?: string };
  id: string;
  name: string;
  runSchedule?: { end?: number; start: number };
  servingStatuses?: LinkedInCampaignGroupServingStatus[];
  status?: LinkedInCampaignGroupReadStatus;
  test?: boolean;
  totalBudget?: LinkedInMoney;
}

export interface LinkedInCampaignConversionAssociation {
  associatedAt: number;
  campaign: string;
  conversion: string;
}

export const LINKEDIN_CONVERSION_ATTRIBUTION_TYPES = [
  "LAST_TOUCH_BY_CAMPAIGN",
  "LAST_TOUCH_BY_CONVERSION",
] as const;

export type LinkedInConversionAttributionType =
  (typeof LINKEDIN_CONVERSION_ATTRIBUTION_TYPES)[number];

export const LINKEDIN_CONVERSION_TYPES = [
  "ADD_TO_CART",
  "DOWNLOAD",
  "INSTALL",
  "KEY_PAGE_VIEW",
  "LEAD",
  "PURCHASE",
  "SIGN_UP",
  "OTHER",
  "SAVE",
  "START_CHECKOUT",
  "SCHEDULE",
  "VIEW_CONTENT",
  "VIEW_VIDEO",
  "ADD_BILLING_INFO",
  "BOOK_APPOINTMENT",
  "REQUEST_QUOTE",
  "SEARCH",
  "SUBSCRIBE",
  "AD_CLICK",
  "AD_VIEW",
  "COMPLETE_SIGNUP",
  "SUBMIT_APPLICATION",
  "PHONE_CALL",
  "INVITE",
  "LOGIN",
  "SHARE",
  "DONATE",
  "ADD_TO_LIST",
  "START_TRIAL",
  "OUTBOUND_CLICK",
  "CONTACT",
  "QUALIFIED_LEAD",
  "MARKETING_QUALIFIED_LEAD",
  "SALES_QUALIFIED_LEAD",
] as const;

export type LinkedInConversionType = (typeof LINKEDIN_CONVERSION_TYPES)[number];

export interface LinkedInConversion {
  account: string;
  attributionType: LinkedInConversionAttributionType;
  enabled: boolean;
  id: string;
  name: string;
  type: LinkedInConversionType;
}

export interface GetLinkedInCampaignConversionInput {
  campaign: string;
  conversion: string;
}

export interface CreateLinkedInCampaignGroupInput {
  name: string;
  runSchedule?: { end?: number; start: number };
  status?: LinkedInCampaignGroupCreateStatus;
}

export type LinkedInCampaignStatus =
  | "ACTIVE"
  | "ARCHIVED"
  | "CANCELED"
  | "COMPLETED"
  | "DRAFT"
  | "PAUSED";

export interface LinkedInMoney {
  amount: string;
  currencyCode: string;
}

/**
 * The legacy facet map. LinkedIn's versioned campaign API does not accept it;
 * `createCampaign` converts it to {@link LinkedInCampaignTargetingCriteria}.
 */
export interface LinkedInTargetingCriteria {
  excludedTargetingFacets?: Record<string, string[]>;
  includedTargetingFacets?: Record<string, string[]>;
}

/**
 * The versioned `targetingCriteria` LinkedIn's campaign API takes: every
 * `include.and` clause must match, any facet value inside one `or` matches it,
 * and `exclude.or` removes members matching any value. Facet keys are full
 * `urn:li:adTargetingFacet:*` URNs.
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-06
 */
export interface LinkedInCampaignTargetingCriteria {
  exclude?: { or: Record<string, string[]> };
  include: { and: { or: Record<string, string[]> }[] };
}

export interface CreateLinkedInCampaignInput {
  account?: string;
  associatedEntity?: string;
  audienceExpansionEnabled?: boolean;
  campaignGroup: string;
  costType?: string;
  creativeSelection?: string;
  dailyBudget?: LinkedInMoney;
  locale?: { country: string; language: string };
  name: string;
  objectiveType?: string;
  offsiteDeliveryEnabled?: boolean;
  optimizationTargetType?: string;
  /** Set on creation only; omitted, LinkedIn paces by the day's forecast. */
  pacingStrategy?: LinkedInCampaignPacingStrategy;
  /**
   * The advertiser's political-advertising declaration. LinkedIn's campaign
   * schema marks it required; omitted, the create request carries none.
   */
  politicalIntent?: LinkedInPoliticalIntent;
  runSchedule?: { end?: number; start: number };
  status?: LinkedInCampaignStatus;
  targetingCriteria?:
    | LinkedInCampaignTargetingCriteria
    | LinkedInTargetingCriteria;
  totalBudget?: LinkedInMoney;
  type?: string;
  unitCost?: LinkedInMoney;
}

export const LINKEDIN_POLITICAL_INTENTS = [
  "NOT_DECLARED",
  "NOT_POLITICAL",
  "POLITICAL",
] as const;

export type LinkedInPoliticalIntent =
  (typeof LINKEDIN_POLITICAL_INTENTS)[number];

export interface UpdateLinkedInCampaignInput {
  dailyBudget?: LinkedInMoney;
  name?: string;
  runSchedule?: { end?: number; start?: number };
  status?: LinkedInCampaignStatus;
  totalBudget?: LinkedInMoney;
  unitCost?: LinkedInMoney;
}

export interface UpdateLinkedInCampaignGroupInput {
  name?: string;
  runSchedule?: { end?: number; start?: number };
  status?: LinkedInCampaignGroupUpdateStatus;
  totalBudget?: LinkedInMoney;
}

export interface UpdateLinkedInCreativeInput {
  content?: Record<string, unknown>;
  intendedStatus?: LinkedInCreativeIntendedStatus;
  name?: string;
}

export const LINKEDIN_CREATIVE_INTENDED_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "DRAFT",
  "ARCHIVED",
  "CANCELED",
  "PENDING_DELETION",
  "REMOVED",
] as const;

export type LinkedInCreativeIntendedStatus =
  (typeof LINKEDIN_CREATIVE_INTENDED_STATUSES)[number];

export const LINKEDIN_CREATIVE_REVIEW_STATUSES = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "NEEDS_REVIEW",
] as const;

export type LinkedInCreativeReviewStatus =
  (typeof LINKEDIN_CREATIVE_REVIEW_STATUSES)[number];

export const LINKEDIN_CREATIVE_SERVING_HOLD_REASONS = [
  "STOPPED",
  "UNDER_REVIEW",
  "REJECTED",
  "FORM_HOLD",
  "PROCESSING",
  "PROCESSING_FAILED",
  "REFERRED_CONTENT_QUALITY_HOLD",
  "JOB_POSTING_ON_HOLD",
  "JOB_POSTING_INVALID",
  "CAMPAIGN_STOPPED",
  "ACCOUNT_TOTAL_BUDGET_HOLD",
  "ACCOUNT_END_DATE_HOLD",
  "CAMPAIGN_START_DATE_HOLD",
  "CAMPAIGN_END_DATE_HOLD",
  "CAMPAIGN_TOTAL_BUDGET_HOLD",
  "CAMPAIGN_AUDIENCE_COUNT_HOLD",
  "CAMPAIGN_GROUP_START_DATE_HOLD",
  "CAMPAIGN_GROUP_END_DATE_HOLD",
  "CAMPAIGN_GROUP_TOTAL_BUDGET_HOLD",
  "CAMPAIGN_GROUP_STATUS_HOLD",
  "ACCOUNT_SERVING_HOLD",
] as const;

export type LinkedInCreativeServingHoldReason =
  (typeof LINKEDIN_CREATIVE_SERVING_HOLD_REASONS)[number];

export interface LinkedInCreative {
  account?: string;
  campaign?: string;
  content?: Record<string, unknown>;
  createdAt?: number;
  createdBy?: string;
  id: string;
  intendedStatus?: LinkedInCreativeIntendedStatus;
  isServing?: boolean;
  isTest?: boolean;
  lastModifiedAt?: number;
  lastModifiedBy?: string;
  name?: string;
  review?: {
    rejectionReasons?: string[];
    status: LinkedInCreativeReviewStatus;
  };
  servingHoldReasons?: LinkedInCreativeServingHoldReason[];
  status?: string;
}

export interface ListLinkedInCreativesInput {
  campaignId: string;
  count?: number;
  /** The cursor a previous page returned as `nextPageToken`. */
  pageToken?: string;
  start?: number;
}

export interface LinkedInImageUploadInput {
  bytes: ArrayBuffer | ArrayBufferView;
  contentType: "image/gif" | "image/jpeg" | "image/png";
  /**
   * The image owner URN. Omitted, the ad account owns it; an image shown in an
   * organization-authored ad post is owned by that organization.
   */
  owner?: string;
}

export interface LinkedInImageUploadReceipt {
  contentLength: number;
  contentSha256: string;
  contentType: LinkedInImageUploadInput["contentType"];
  imageUrn: string;
  owner: string;
  uploadUrl: string;
}

export interface CreateLinkedInCreativeInput {
  campaign: string;
  content?: { reference?: string } & Record<string, unknown>;
  intendedStatus?: string;
  reference?: string;
  status?: string;
}

export const LINKEDIN_CALL_TO_ACTION_LABELS = [
  "APPLY",
  "ATTEND",
  "DOWNLOAD",
  "JOIN",
  "LEARN_MORE",
  "REGISTER",
  "REQUEST_DEMO",
  "SEE_MORE",
  "SIGN_UP",
  "SUBSCRIBE",
  "VIEW_QUOTE",
] as const;

export type LinkedInCallToActionLabel =
  (typeof LINKEDIN_CALL_TO_ACTION_LABELS)[number];

/**
 * A single-image Sponsored Content creative created with its ad post in one
 * `createInline` request. The post is a dark post: it never appears on the
 * organization's Page feed.
 */
export interface CreateLinkedInInlineImageCreativeInput {
  callToAction: LinkedInCallToActionLabel;
  campaign: string;
  /** The intro text above the image, in plain text; the client escapes it. */
  commentary: string;
  /** The headline under the image. */
  headline: string;
  imageUrn: string;
  intendedStatus: "ACTIVE" | "DRAFT" | "PAUSED";
  landingPageUrl: string;
  /** The creative name shown in Campaign Manager. */
  name: string;
  organizationUrn: string;
}

export interface BoostLinkedInPostInput {
  campaignGroup: string;
  campaignName?: string;
  dailyBudget?: number;
  days?: number;
  objectiveType?: string;
  organizationUrn?: string;
  /** The campaign's pacing strategy; omitted, the create request carries none. */
  pacingStrategy?: LinkedInCampaignPacingStrategy;
  postUrn: string;
  status?: LinkedInCampaignStatus;
  targetingCriteria?:
    | LinkedInCampaignTargetingCriteria
    | LinkedInTargetingCriteria;
  totalBudget?: number;
}

export interface BoostLinkedInPostPlan {
  campaign: CreateLinkedInCampaignInput;
  creative: CreateLinkedInCreativeInput;
}

export interface LinkedInLeadForm {
  description?: string;
  headline?: string;
  id: string;
  name: string;
  owner?: string;
  status?: string;
}

export interface CreateLinkedInLeadFormInput {
  description: string;
  headline: string;
  name: string;
  owner?: string;
  privacyPolicyUrl: string;
  questions: unknown[];
  thankYouMessage: {
    landingPageCallToAction?: string;
    landingPageUrl?: string;
    message: string;
  };
}

export interface LinkedInLeadFormResponse {
  answers?: Record<string, unknown>;
  id: string;
  submittedAt?: number | string;
}

export type LinkedInLeadType =
  | "SPONSORED"
  | "EVENT"
  | "COMPANY"
  | "ORGANIZATION_PRODUCT";

export type LinkedInLeadFormResponseOwner =
  | { organization: string; sponsoredAccount?: never }
  | { organization?: never; sponsoredAccount: string };

export interface LinkedInOrganizationPost {
  commentary?: string;
  id: string;
  publishedAt?: number;
}

export interface ListLeadFormResponsesInput {
  count?: number;
  leadType?: LinkedInLeadType;
  limitedToTestLeads?: boolean;
  owner?: LinkedInLeadFormResponseOwner;
  start?: number;
  submittedAtTimeRange?: { end?: number; start?: number };
  versionedLeadGenFormUrn?: string;
}

export interface LinkedInPaging {
  count?: number;
  links?: unknown[];
  start?: number;
  total?: number;
}

export interface LinkedInElementsResponse<T> {
  elements?: T[];
  paging?: LinkedInPaging;
}

export interface LinkedInTargetingFacet {
  adTargetingFacetUrn: string;
  availableEntityFinders: string[];
  entityTypes: string[];
  facetName: string;
}

export interface LinkedInTargetingEntity {
  facetUrn: string;
  name: string;
  urn: string;
}

export interface LinkedInAudienceCount {
  active: number;
  total: number;
}

export interface LinkedInAudienceCountTargetingCriteria {
  exclude?: {
    or: Record<string, string[]>;
  };
  include: {
    and: {
      or: Record<string, string[]>;
    }[];
  };
}

export interface GetLinkedInAudienceCountsInput {
  targetingCriteria: LinkedInAudienceCountTargetingCriteria;
}

export interface LinkedInTargetingLocale {
  country: string;
  language: string;
}

export interface ListLinkedInTargetingEntitiesInput {
  facet: string;
  locale?: LinkedInTargetingLocale;
  totals?: boolean;
}

export interface SearchLinkedInTargetingEntitiesInput extends ListLinkedInTargetingEntitiesInput {
  entityType?: string;
  query: string;
}

export interface LinkedInApiErrorBody {
  code?: string;
  details?: unknown;
  /** LinkedIn's per-field validation errors, on a 400. */
  errorDetails?: unknown;
  message?: string;
  serviceErrorCode?: number;
  status?: number;
}
