import type {
  LinkedInConversionEvent,
  LinkedInConversionRuleInput,
} from "../conversion-events.js";
import type { LinkedInLeadSyncSubscription } from "../lead-sync.js";
/* oxlint-disable no-use-before-define, require-await -- The fetch adapter preserves the public promise-based client interface; several methods return an existing request promise directly, and the factory intentionally precedes its private implementation. */
import { LinkedInAdsApiError } from "./linkedin-ads-api-error.js";
import { LinkedInAnalyticsFieldError } from "./linkedin-analytics-field-error.js";
import {
  LINKEDIN_AD_ACCOUNT_ROLES,
  LINKEDIN_AD_ACCOUNT_SERVING_STATUSES,
  LINKEDIN_AD_ACCOUNT_STATUSES,
  LINKEDIN_AD_ACCOUNT_TYPES,
  LINKEDIN_ANALYTICS_PIVOTS,
  LINKEDIN_ANALYTICS_STATISTICS_PIVOTS,
  LINKEDIN_CAMPAIGN_PACING_STRATEGIES,
  LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES,
  LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUSES,
  LINKEDIN_CAMPAIGN_READ_STATUSES,
  LINKEDIN_CAMPAIGN_SERVING_STATUSES,
  LINKEDIN_CREATIVE_INTENDED_STATUSES,
  LINKEDIN_CREATIVE_REVIEW_STATUSES,
  LINKEDIN_CREATIVE_SERVING_HOLD_REASONS,
  LINKEDIN_CONVERSION_ATTRIBUTION_TYPES,
  LINKEDIN_CONVERSION_TYPES,
  LINKEDIN_TIME_GRANULARITIES,
} from "./types.js";
import type {
  LinkedInAdAccountUser,
  LinkedInOrganizationRole,
  LinkedInAdAccount,
  LinkedInAnalyticsElement,
  LinkedInAnalyticsPivot,
  LinkedInAnalyticsStatisticsPivot,
  LinkedInAudienceCount,
  LinkedInApiErrorBody,
  LinkedInCampaign,
  LinkedInCampaignConversionAssociation,
  LinkedInCampaignGroup,
  LinkedInCampaignGroupBudgetOptimization,
  LinkedInCreative,
  LinkedInConversion,
  LinkedInDate,
  LinkedInElementsResponse,
  LinkedInLeadForm,
  LinkedInLeadFormResponse,
  LinkedInImageUploadInput,
  LinkedInImageUploadReceipt,
  LinkedInMoney,
  LinkedInCampaignTargetingCriteria,
  LinkedInOrganizationPost,
  LinkedInPaging,
  LinkedInTargetingCriteria,
  LinkedInTimeGranularity,
  LinkedInTargetingEntity,
  LinkedInTargetingFacet,
  BoostLinkedInPostInput,
  BoostLinkedInPostPlan,
  CreateLinkedInCampaignInput,
  CreateLinkedInCampaignGroupInput,
  CreateLinkedInCreativeInput,
  CreateLinkedInInlineImageCreativeInput,
  CreateLinkedInLeadFormInput,
  GetLinkedInAudienceCountsInput,
  GetLinkedInCampaignConversionInput,
  ListLeadFormResponsesInput,
  ListLinkedInCreativesInput,
  ListLinkedInTargetingEntitiesInput,
  SearchLinkedInTargetingEntitiesInput,
  SearchLinkedInAdAccountsInput,
  UpdateLinkedInCampaignInput,
  UpdateLinkedInCampaignGroupInput,
  UpdateLinkedInCreativeInput,
} from "./types.js";

const DEFAULT_API_BASE_URL = "https://api.linkedin.com";
// LinkedIn's August 2026 release is the current supported version as of the
// connector's 2026-08 release. Callers may pin an older supported version for
// a controlled migration; unsupported values are deliberately sent through.
export const DEFAULT_LINKEDIN_MARKETING_API_VERSION = "202608";
export const DEFAULT_ANALYTICS_FIELDS: readonly string[] = [
  "pivotValues",
  "dateRange",
  "impressions",
  "clicks",
  "costInLocalCurrency",
  "oneClickLeads",
  "oneClickLeadFormOpens",
  "landingPageClicks",
  "totalEngagements",
  "reactions",
  "comments",
  "shares",
  "videoStarts",
  "videoCompletions",
];
const LINKEDIN_ANALYTICS_STATISTICS_PIVOT_SET = new Set<string>(
  LINKEDIN_ANALYTICS_STATISTICS_PIVOTS
);
const LINKEDIN_AD_ACCOUNT_ROLE_SET = new Set<string>(LINKEDIN_AD_ACCOUNT_ROLES);
const LINKEDIN_AD_ACCOUNT_SERVING_STATUS_SET = new Set<string>(
  LINKEDIN_AD_ACCOUNT_SERVING_STATUSES
);
const LINKEDIN_AD_ACCOUNT_STATUS_SET = new Set<string>(
  LINKEDIN_AD_ACCOUNT_STATUSES
);
const LINKEDIN_AD_ACCOUNT_TYPE_SET = new Set<string>(LINKEDIN_AD_ACCOUNT_TYPES);
const LINKEDIN_CAMPAIGN_PACING_STRATEGY_SET = new Set<string>(
  LINKEDIN_CAMPAIGN_PACING_STRATEGIES
);
const LINKEDIN_CAMPAIGN_GROUP_READ_STATUS_SET = new Set<string>(
  LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES
);
const LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUS_SET = new Set<string>(
  LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUSES
);
const LINKEDIN_CAMPAIGN_READ_STATUS_SET = new Set<string>(
  LINKEDIN_CAMPAIGN_READ_STATUSES
);
const LINKEDIN_CAMPAIGN_SERVING_STATUS_SET = new Set<string>(
  LINKEDIN_CAMPAIGN_SERVING_STATUSES
);
const LINKEDIN_CREATIVE_INTENDED_STATUS_SET = new Set<string>(
  LINKEDIN_CREATIVE_INTENDED_STATUSES
);
const LINKEDIN_CREATIVE_REVIEW_STATUS_SET = new Set<string>(
  LINKEDIN_CREATIVE_REVIEW_STATUSES
);
const LINKEDIN_CREATIVE_SERVING_HOLD_REASON_SET = new Set<string>(
  LINKEDIN_CREATIVE_SERVING_HOLD_REASONS
);
const LINKEDIN_CONVERSION_ATTRIBUTION_TYPE_SET = new Set<string>(
  LINKEDIN_CONVERSION_ATTRIBUTION_TYPES
);
const LINKEDIN_CONVERSION_TYPE_SET = new Set<string>(LINKEDIN_CONVERSION_TYPES);

export interface CreateLinkedInAdsClientOptions {
  accessToken: string;
  adAccountId: string;
  apiBaseUrl?: string;
  apiVersion?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

type OnRequestId = (id: string) => void;

interface LinkedInRequestOptions {
  onRequestId?: OnRequestId;
  body?: unknown;
  headers?: Record<string, string>;
  method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  params?: Record<string, boolean | number | string | undefined>;
  /** Receives the successful response's `x-restli-id` header, when sent. */
  onRestliId?: (id: string) => void;
}

export interface GetAnalyticsInput {
  campaignGroups?: string[];
  campaigns?: string[];
  companies?: string[];
  count?: number;
  creatives?: string[];
  fields?: string[];
  pivot: LinkedInAnalyticsPivot;
  shares?: string[];
  since: LinkedInDate;
  start?: number;
  timeGranularity?: LinkedInTimeGranularity;
  until: LinkedInDate;
}

export interface LinkedInAnalyticsPage {
  paging: LinkedInPaging & { nextStart?: number };
  rows: LinkedInAnalyticsElement[];
}

export interface GetAnalyticsStatisticsInput extends Omit<
  GetAnalyticsInput,
  "pivot"
> {
  pivots: LinkedInAnalyticsStatisticsPivot[];
}

export interface ListCampaignsInput {
  /** Only campaigns in these campaign groups. */
  campaignGroups?: string[];
  count?: number;
  /** The cursor a previous page returned as `nextPageToken`. */
  pageToken?: string;
  start?: number;
  statuses?: string[];
}

export interface ListCampaignGroupsInput {
  count?: number;
  /** The cursor a previous page returned as `nextPageToken`. */
  pageToken?: string;
  start?: number;
  statuses?: string[];
}

interface LinkedInCollectionRejections {
  rejected?: { count: number; reasons: string[] };
}

export interface LinkedInAdsClient {
  checkToken: () => Promise<{ valid: boolean }>;
  createCampaign: (
    input: CreateLinkedInCampaignInput
  ) => Promise<LinkedInCampaign>;
  createCampaignGroup: (
    input: CreateLinkedInCampaignGroupInput
  ) => Promise<LinkedInCampaignGroup>;
  createCreative: (
    input: CreateLinkedInCreativeInput
  ) => Promise<LinkedInCreative>;
  /**
   * Creates a single-image Sponsored Content creative and its dark post in
   * one `createInline` request.
   */
  createInlineImageCreative: (
    input: CreateLinkedInInlineImageCreativeInput
  ) => Promise<LinkedInCreative>;
  createLeadForm: (
    input: CreateLinkedInLeadFormInput
  ) => Promise<LinkedInLeadForm>;
  /** One campaign, group or creative in the account, unparsed. */
  getAccountObjectRecord: (
    kind: "adCampaignGroups" | "adCampaigns" | "creatives",
    objectId: string
  ) => Promise<Record<string, unknown>>;
  getAdAccount: () => Promise<Record<string, unknown>>;
  getAdAccountUser: (userUrn: string) => Promise<LinkedInAdAccountUser>;
  getImage: (imageUrn: string) => Promise<Record<string, unknown>>;
  /** Reads one post, such as the dark post an inline creative created. */
  getPost: (postUrn: string) => Promise<Record<string, unknown>>;
  getAnalytics: (input: GetAnalyticsInput) => Promise<LinkedInAnalyticsPage>;
  getAnalyticsStatistics: (
    input: GetAnalyticsStatisticsInput
  ) => Promise<LinkedInAnalyticsPage>;
  getAudienceCounts: (
    input: GetLinkedInAudienceCountsInput
  ) => Promise<LinkedInAudienceCount[]>;
  getCampaign: (
    campaignId: string,
    onRequestId?: OnRequestId
  ) => Promise<LinkedInCampaign>;
  getCampaignGroup: (
    campaignGroupId: string,
    onRequestId?: OnRequestId
  ) => Promise<LinkedInCampaignGroup>;
  getCreative: (
    creativeUrn: string,
    onRequestId?: OnRequestId
  ) => Promise<LinkedInCreative>;
  getConversion: (conversionId: string) => Promise<LinkedInConversion>;
  getCampaignConversion: (
    input: GetLinkedInCampaignConversionInput
  ) => Promise<LinkedInCampaignConversionAssociation>;
  getLeadFormResponses: (
    input: ListLeadFormResponsesInput
  ) => Promise<{ leads: LinkedInLeadFormResponse[]; total: number }>;
  listCampaigns: (input?: ListCampaignsInput) => Promise<{
    campaigns: LinkedInCampaign[];
    /** The cursor for the next page; absent on the last page. */
    nextPageToken?: string;
    total: number;
  }>;
  listAdAccountUsers: () => Promise<
    {
      total: number;
      users: LinkedInAdAccountUser[];
    } & LinkedInCollectionRejections
  >;
  listAuthenticatedUserAdAccountAccess: () => Promise<
    {
      total: number;
      users: LinkedInAdAccountUser[];
    } & LinkedInCollectionRejections
  >;
  /**
   * The authenticated member's approved roles on LinkedIn Pages
   * (organizations), such as ADMINISTRATOR or DIRECT_SPONSORED_CONTENT_POSTER.
   * Needs `rw_organization_admin` or `r_organization_admin`.
   */
  listAuthenticatedUserOrganizationRoles: () => Promise<
    LinkedInOrganizationRole[]
  >;
  listCampaignGroups: (input?: ListCampaignGroupsInput) => Promise<{
    campaignGroups: LinkedInCampaignGroup[];
    /** The cursor for the next page; absent on the last page. */
    nextPageToken?: string;
    total: number;
  }>;
  listCreatives: (input: ListLinkedInCreativesInput) => Promise<{
    creatives: LinkedInCreative[];
    /** The cursor for the next page; absent on the last page. */
    nextPageToken?: string;
    total: number;
  }>;
  listLeadForms: (input?: {
    count?: number;
    start?: number;
  }) => Promise<{ forms: LinkedInLeadForm[]; total: number }>;
  listTargetingEntities: (
    input: ListLinkedInTargetingEntitiesInput
  ) => Promise<{ entities: LinkedInTargetingEntity[]; total: number }>;
  listTargetingFacets: () => Promise<LinkedInTargetingFacet[]>;
  listOrganizationPosts: (input: {
    count?: number;
    organizationUrn: string;
    start?: number;
  }) => Promise<{
    /** The next page's start, when LinkedIn links one. */
    nextStart?: number;
    posts: LinkedInOrganizationPost[];
    total: number;
  }>;
  pauseCampaign: (campaignId: string) => Promise<void>;
  prepareImageUpload: (
    input: LinkedInImageUploadInput
  ) => Promise<LinkedInImageUploadReceipt>;
  setCreativeStatus: (
    creativeId: string,
    status: "ACTIVE" | "PAUSED"
  ) => Promise<void>;
  searchTargetingEntities: (
    input: SearchLinkedInTargetingEntitiesInput
  ) => Promise<{ entities: LinkedInTargetingEntity[]; total: number }>;
  searchAdAccounts: (input?: SearchLinkedInAdAccountsInput) => Promise<
    {
      accounts: LinkedInAdAccount[];
      nextPageToken?: string;
    } & LinkedInCollectionRejections
  >;
  uploadImage: (input: LinkedInImageUploadInput) => Promise<string>;
  uploadPreparedImage: (
    receipt: LinkedInImageUploadReceipt,
    input: LinkedInImageUploadInput
  ) => Promise<string>;
  updateCampaign: (
    campaignId: string,
    input: UpdateLinkedInCampaignInput
  ) => Promise<void>;
  updateCampaignGroup: (
    campaignGroupId: string,
    input: UpdateLinkedInCampaignGroupInput
  ) => Promise<void>;
  deleteCampaignGroup: (campaignGroupId: string) => Promise<void>;
  deleteCampaign: (campaignId: string) => Promise<void>;
  updateCreative: (
    creativeId: string,
    input: UpdateLinkedInCreativeInput
  ) => Promise<void>;
  deleteCreative: (creativeId: string) => Promise<void>;
  createLeadSyncSubscription: (
    input: LinkedInLeadSyncSubscription
  ) => Promise<LinkedInLeadSyncSubscription>;
  getLeadSyncSubscription: (
    id: string
  ) => Promise<LinkedInLeadSyncSubscription>;
  deleteLeadSyncSubscription: (id: string) => Promise<void>;
  createConversionRule: (
    input: LinkedInConversionRuleInput
  ) => Promise<LinkedInConversion>;
  associateCampaignConversion: (input: {
    campaign: string;
    conversion: string;
  }) => Promise<void>;
  sendConversionEvents: (events: LinkedInConversionEvent[]) => Promise<void>;
}

export function createLinkedInAdsClient(
  options: CreateLinkedInAdsClientOptions
): LinkedInAdsClient {
  return new FetchLinkedInAdsClient(options);
}

export function buildBoostPostPlan(
  input: BoostLinkedInPostInput,
  adAccountId: string
): BoostLinkedInPostPlan {
  const organizationUrn = requireOrganizationUrn(input.organizationUrn);
  const status = input.status ?? "PAUSED";
  const now = Date.now();
  const runSchedule: { end?: number; start: number } = { start: now };
  if (input.days) {
    runSchedule.end = now + input.days * 86_400_000;
  }
  const name =
    input.campaignName ?? `Boost: ${input.postUrn.split(":").pop() ?? "post"}`;
  const dailyBudget = input.dailyBudget ?? 25;

  const campaign: CreateLinkedInCampaignInput = {
    account: normalizeSponsoredAccount(adAccountId),
    associatedEntity: organizationUrn,
    audienceExpansionEnabled: false,
    campaignGroup: normalizeCampaignGroup(input.campaignGroup),
    costType: "CPM",
    creativeSelection: "OPTIMIZED",
    dailyBudget: {
      amount: String(dailyBudget),
      currencyCode: "USD",
    },
    name,
    objectiveType: input.objectiveType ?? "ENGAGEMENT",
    offsiteDeliveryEnabled: false,
    optimizationTargetType: "MAX_CLICK",
    ...(input.pacingStrategy === undefined
      ? {}
      : { pacingStrategy: input.pacingStrategy }),
    runSchedule,
    status,
    targetingCriteria: input.targetingCriteria
      ? toCampaignTargetingCriteria(input.targetingCriteria)
      : {
          include: {
            and: [
              {
                or: {
                  "urn:li:adTargetingFacet:locations": ["urn:li:geo:103644278"],
                },
              },
              {
                or: {
                  "urn:li:adTargetingFacet:interfaceLocales": [
                    "urn:li:locale:en_US",
                  ],
                },
              },
            ],
          },
        },
    type: "SPONSORED_UPDATES",
    unitCost: {
      amount: "10",
      currencyCode: "USD",
    },
  };

  if (input.totalBudget) {
    campaign.totalBudget = {
      amount: String(input.totalBudget),
      currencyCode: "USD",
    };
  }

  return {
    campaign,
    creative: {
      campaign: "$campaignId",
      content: { reference: input.postUrn },
      intendedStatus: "ACTIVE",
      reference: input.postUrn,
    },
  };
}

class FetchLinkedInAdsClient implements LinkedInAdsClient {
  private readonly accessToken: string;
  private readonly adAccountId: string;
  private readonly apiBaseUrl: string;
  private readonly apiVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(options: CreateLinkedInAdsClientOptions) {
    if (!options.accessToken.trim()) {
      throw new Error("LinkedIn accessToken is required.");
    }
    if (!options.adAccountId.trim()) {
      throw new Error("LinkedIn adAccountId is required.");
    }

    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (!fetchImpl) {
      throw new Error("A fetch implementation is required.");
    }

    this.accessToken = options.accessToken;
    this.adAccountId = normalizeSponsoredAccount(options.adAccountId);
    this.apiBaseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE_URL;
    this.apiVersion =
      options.apiVersion ?? DEFAULT_LINKEDIN_MARKETING_API_VERSION;
    // Workers' fetch throws "Illegal invocation" when called as a method of
    // another object, so the client calls it only as a plain function.
    this.fetchImpl = (input, init) => fetchImpl(input, init);
    this.now = options.now ?? Date.now;
  }

  private async request<T>(
    endpoint: string,
    options: LinkedInRequestOptions = {}
  ): Promise<T> {
    const response = await this.fetchImpl(this.buildUrl(endpoint, options), {
      body: options.body ? JSON.stringify(options.body) : undefined,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "LinkedIn-Version": this.apiVersion,
        "X-Restli-Protocol-Version": "2.0.0",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      method: options.method ?? "GET",
    });

    if (!response.ok) {
      let body: LinkedInApiErrorBody | undefined;
      try {
        body = (await response.json()) as LinkedInApiErrorBody;
      } catch {
        body = undefined;
      }
      // Parallel filter lookups can finish out of order. Keep the ID of the
      // response that failed, even if another request finished more recently.
      throw new LinkedInAdsApiError(
        response.status,
        body,
        response.headers.get("x-li-uuid") ?? undefined
      );
    }

    const requestId = response.headers.get("x-li-uuid");
    if (requestId) {
      options.onRequestId?.(requestId);
    }
    const restliId = response.headers.get("x-restli-id");
    if (restliId) {
      options.onRestliId?.(restliId);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    if (!text) {
      return (restliId ? { id: restliId } : undefined) as T;
    }

    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new Error(
        `LinkedIn returned malformed JSON for successful ${options.method ?? "GET"} ${endpoint}.`,
        { cause: error }
      );
    }
  }

  async checkToken(): Promise<{ valid: boolean }> {
    try {
      await this.request(`/rest/adAccounts/${this.adAccountNumericId}`);
      return { valid: true };
    } catch (error) {
      if (
        error instanceof LinkedInAdsApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        return { valid: false };
      }
      throw error;
    }
  }

  async getAdAccount(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/rest/adAccounts/${this.adAccountNumericId}`
    );
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-account-users?view=li-lms-2026-06
  async getAdAccountUser(userUrn: string): Promise<LinkedInAdAccountUser> {
    const user = requirePersonUrn(userUrn);
    // Live evidence (2026-08-03): the documented equals-sign example returns
    // 400, while `(account:urn%3Ali...,user:urn%3Ali...)` returns 200. Keep
    // encoded URNs and colon separators for this Rest.li composite key.
    const response = await this.request<unknown>(
      `/rest/adAccountUsers/(account:${encodeRfc3986(this.adAccountId)},user:${encodeRfc3986(user)})`
    );
    const [access] = parseAdAccountUsersResponse(
      { elements: [response] },
      true
    ).users;
    if (
      !access ||
      access.account !== this.adAccountId ||
      access.user !== user
    ) {
      throw new Error(
        "LinkedIn returned an invalid success response: ad account user identifiers did not match the request."
      );
    }
    return access;
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-06
  async getCampaign(
    campaignId: string,
    onRequestId?: OnRequestId
  ): Promise<LinkedInCampaign> {
    const id = requireNumericResourceId(campaignId, "campaignId");
    const response = await this.request<unknown>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaigns/${id}`,
      { onRequestId }
    );
    return parseCampaignResponse(response);
  }

  /**
   * One campaign, campaign group or creative in the account, as LinkedIn
   * returned it. A detail read projects each field on its own, so one odd
   * optional field never discards the rest; every write verification reads
   * through the strict getters instead.
   */
  async getAccountObjectRecord(
    kind: "adCampaignGroups" | "adCampaigns" | "creatives",
    objectId: string
  ): Promise<Record<string, unknown>> {
    const segment =
      kind === "creatives"
        ? encodeRfc3986(requireCreativeUrn(objectId))
        : requireNumericResourceId(objectId, `${kind} id`);
    return requireRecord(
      await this.request<unknown>(
        `/rest/adAccounts/${this.adAccountNumericId}/${kind}/${segment}`
      ),
      `${kind} read`
    );
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaign-groups?view=li-lms-2026-06
  async getCampaignGroup(
    campaignGroupId: string,
    onRequestId?: OnRequestId
  ): Promise<LinkedInCampaignGroup> {
    const id = requireNumericResourceId(campaignGroupId, "campaignGroupId");
    const response = await this.request<unknown>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaignGroups/${id}`,
      { onRequestId }
    );
    return parseCampaignGroupResponse(response);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-creatives?view=li-lms-2026-06
  async getCreative(
    creativeUrn: string,
    onRequestId?: OnRequestId
  ): Promise<LinkedInCreative> {
    const creative = requireCreativeUrn(creativeUrn);
    const response = await this.request<unknown>(
      `/rest/adAccounts/${this.adAccountNumericId}/creatives/${encodeRfc3986(creative)}`,
      { onRequestId }
    );
    return parseCreativeResponse(response, creative);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking?view=li-lms-2026-06
  async getConversion(conversionId: string): Promise<LinkedInConversion> {
    const id = requirePositiveNumericResourceId(conversionId, "conversionId");
    const response = await this.request<unknown>(`/rest/conversions/${id}`, {
      params: { account: this.adAccountId },
    });
    return parseConversionResponse(response, id, this.adAccountId);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking?view=li-lms-2026-06
  async getCampaignConversion(
    input: GetLinkedInCampaignConversionInput
  ): Promise<LinkedInCampaignConversionAssociation> {
    const campaign = requireCampaignConversionUrn(
      input.campaign,
      "urn:li:sponsoredCampaign:",
      "campaign"
    );
    const conversion = requireCampaignConversionUrn(
      input.conversion,
      "urn:lla:llaPartnerConversion:",
      "conversion"
    );
    const response = await this.request<unknown>(
      `/rest/campaignConversions/(campaign:${encodeRfc3986(campaign)},conversion:${encodeRfc3986(conversion)})`
    );
    return parseCampaignConversionResponse(response, campaign, conversion);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-account-users?view=li-lms-2026-06
  async listAdAccountUsers(): Promise<
    {
      total: number;
      users: LinkedInAdAccountUser[];
    } & LinkedInCollectionRejections
  > {
    const response = await this.request<unknown>("/rest/adAccountUsers", {
      params: {
        accounts: `List(${this.adAccountId})`,
        q: "accounts",
      },
    });
    return parseAdAccountUsersResponse(response);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-account-users?view=li-lms-2026-06
  async listAuthenticatedUserAdAccountAccess(): Promise<
    {
      total: number;
      users: LinkedInAdAccountUser[];
    } & LinkedInCollectionRejections
  > {
    const response = await this.request<unknown>("/rest/adAccountUsers", {
      params: { q: "authenticatedUser" },
    });
    return parseAdAccountUsersResponse(response);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role?view=li-lms-2026-06
  async listAuthenticatedUserOrganizationRoles(): Promise<
    LinkedInOrganizationRole[]
  > {
    const response = await this.request<unknown>("/rest/organizationAcls", {
      params: { count: 100, q: "roleAssignee", state: "APPROVED" },
    });
    return parseOrganizationRolesResponse(response);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-accounts?view=li-lms-2026-06
  async searchAdAccounts(input: SearchLinkedInAdAccountsInput = {}): Promise<
    {
      accounts: LinkedInAdAccount[];
      nextPageToken?: string;
    } & LinkedInCollectionRejections
  > {
    const response = await this.request<unknown>("/rest/adAccounts", {
      params: buildAdAccountSearchParams(input),
    });
    return parseAdAccountSearchResponse(response);
  }

  async getImage(imageUrn: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/rest/images/${encodeURIComponent(imageUrn)}`
    );
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-06
  async getPost(postUrn: string): Promise<Record<string, unknown>> {
    return requireRecord(
      await this.request<unknown>(`/rest/posts/${encodeRfc3986(postUrn)}`),
      "post read"
    );
  }

  async createCampaign(
    input: CreateLinkedInCampaignInput
  ): Promise<LinkedInCampaign> {
    return this.request<LinkedInCampaign>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaigns`,
      {
        body: {
          account: input.account ?? this.adAccountId,
          audienceExpansionEnabled: input.audienceExpansionEnabled ?? false,
          campaignGroup: normalizeCampaignGroup(input.campaignGroup),
          costType: input.costType ?? "CPM",
          creativeSelection: input.creativeSelection ?? "OPTIMIZED",
          dailyBudget: input.dailyBudget,
          locale: input.locale ?? { country: "US", language: "en" },
          name: input.name,
          objectiveType: input.objectiveType ?? "LEAD_GENERATION",
          offsiteDeliveryEnabled: input.offsiteDeliveryEnabled ?? false,
          optimizationTargetType: input.optimizationTargetType ?? "MAX_CLICK",
          ...(input.pacingStrategy === undefined
            ? {}
            : { pacingStrategy: input.pacingStrategy }),
          ...(input.politicalIntent === undefined
            ? {}
            : { politicalIntent: input.politicalIntent }),
          runSchedule: input.runSchedule ?? { start: Date.now() },
          status: input.status ?? "DRAFT",
          targetingCriteria: toCampaignTargetingCriteria(
            input.targetingCriteria ?? { include: { and: [] } }
          ),
          totalBudget: input.totalBudget,
          type: input.type ?? "SPONSORED_UPDATES",
          unitCost: input.unitCost,
          ...(input.associatedEntity
            ? { associatedEntity: input.associatedEntity }
            : {}),
        },
        method: "POST",
      }
    );
  }

  async createCampaignGroup(
    input: CreateLinkedInCampaignGroupInput
  ): Promise<LinkedInCampaignGroup> {
    const group = await this.request<LinkedInCampaignGroup>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaignGroups`,
      {
        body: {
          account: this.adAccountId,
          name: input.name,
          runSchedule: input.runSchedule ?? { start: Date.now() },
          status: input.status ?? "ACTIVE",
        },
        method: "POST",
      }
    );
    if (!group?.id) {
      throw new Error(
        "LinkedIn campaign group creation returned no resource ID."
      );
    }
    return {
      ...group,
      id: normalizeCampaignGroup(group.id),
      name: group.name ?? input.name,
    };
  }

  async updateCampaign(
    campaignId: string,
    input: UpdateLinkedInCampaignInput
  ): Promise<void> {
    await this.request<undefined>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaigns/${numericId(campaignId)}`,
      {
        body: { patch: { $set: input } },
        headers: { "X-RestLi-Method": "PARTIAL_UPDATE" },
        method: "POST",
      }
    );
  }

  async updateCampaignGroup(
    campaignGroupId: string,
    input: UpdateLinkedInCampaignGroupInput
  ): Promise<void> {
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaignGroups/${numericId(campaignGroupId)}`,
      {
        body: { patch: { $set: input } },
        headers: { "X-RestLi-Method": "PARTIAL_UPDATE" },
        method: "POST",
      }
    );
  }

  async deleteCampaignGroup(campaignGroupId: string): Promise<void> {
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaignGroups/${numericId(campaignGroupId)}`,
      { method: "DELETE" }
    );
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-08#delete-a-campaign
  // DELETE removes only a DRAFT campaign; any other needs PENDING_DELETION.
  async deleteCampaign(campaignId: string): Promise<void> {
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaigns/${numericId(campaignId)}`,
      { method: "DELETE" }
    );
  }

  async updateCreative(
    creativeId: string,
    input: UpdateLinkedInCreativeInput
  ): Promise<void> {
    const creativeUrn = requireCreativeUrn(creativeId);
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/creatives/${encodeRfc3986(creativeUrn)}`,
      {
        body: { patch: { $set: input } },
        headers: { "X-RestLi-Method": "PARTIAL_UPDATE" },
        method: "POST",
      }
    );
  }

  async deleteCreative(creativeId: string): Promise<void> {
    const creativeUrn = requireCreativeUrn(creativeId);
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/creatives/${encodeRfc3986(creativeUrn)}`,
      { headers: { "X-RestLi-Method": "DELETE" }, method: "DELETE" }
    );
  }

  async pauseCampaign(campaignId: string): Promise<void> {
    await this.updateCampaign(campaignId, { status: "PAUSED" });
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-creatives?view=li-lms-2026-08
  // `account` is read-only on a creative: LinkedIn sets it from the URL and
  // refuses a create that sends it (422 "ReadOnly field present").
  async createCreative(
    input: CreateLinkedInCreativeInput
  ): Promise<LinkedInCreative> {
    return this.request<LinkedInCreative>(
      `/rest/adAccounts/${this.adAccountNumericId}/creatives`,
      {
        body: {
          campaign: normalizeCampaign(input.campaign),
          content: input.content ?? { reference: input.reference },
          intendedStatus: input.intendedStatus ?? input.status ?? "ACTIVE",
        },
        method: "POST",
      }
    );
  }

  async createInlineImageCreative(
    input: CreateLinkedInInlineImageCreativeInput
  ): Promise<LinkedInCreative> {
    let restliId: string | undefined;
    const response = await this.request<{
      creative?: { id?: unknown };
      id?: unknown;
      value?: { creative?: unknown };
    }>(`/rest/adAccounts/${this.adAccountNumericId}/creatives`, {
      body: {
        creative: {
          campaign: normalizeCampaign(input.campaign),
          inlineContent: {
            post: linkedInInlineImagePost(input, this.adAccountId),
          },
          intendedStatus: input.intendedStatus,
          name: input.name,
        },
      },
      method: "POST",
      onRestliId: (id) => {
        restliId = id;
      },
      params: { action: "createInline" },
    });
    const id =
      restliId ??
      [response?.value?.creative, response?.creative?.id, response?.id].find(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.length > 0
      );
    if (!id) {
      throw new Error("LinkedIn inline creative creation returned no ID.");
    }
    return {
      campaign: normalizeCampaign(input.campaign),
      id: normalizeCreative(id),
      intendedStatus: input.intendedStatus,
      name: input.name,
    };
  }

  async listCampaignGroups(input: ListCampaignGroupsInput = {}): Promise<{
    campaignGroups: LinkedInCampaignGroup[];
    nextPageToken?: string;
    total: number;
  }> {
    const response = await this.request<
      LinkedInElementsResponse<LinkedInCampaignGroup>
    >(`/rest/adAccounts/${this.adAccountNumericId}/adCampaignGroups`, {
      params: {
        pageSize: Math.min(input.count ?? 50, 100),
        pageToken: input.pageToken,
        q: "search",
        search: `(status:(values:List(${(input.statuses?.length ? input.statuses : ["ACTIVE", "PAUSED", "DRAFT"]).join(",")})))`,
      },
    });
    assertElementsResponse<LinkedInCampaignGroup>(
      response,
      "campaign group listing"
    );
    const { metadata } = response as { metadata?: { nextPageToken?: unknown } };
    const nextPageToken = metadata?.nextPageToken;
    return {
      campaignGroups: (response.elements ?? []).map((group) => ({
        ...group,
        id: normalizeCampaignGroup(group.id),
      })),
      ...(typeof nextPageToken === "string" && nextPageToken
        ? { nextPageToken }
        : {}),
      total: response.paging?.total ?? response.elements?.length ?? 0,
    };
  }

  async listCreatives(input: ListLinkedInCreativesInput): Promise<{
    creatives: LinkedInCreative[];
    nextPageToken?: string;
    total: number;
  }> {
    const response = await this.request<
      LinkedInElementsResponse<LinkedInCreative>
    >(`/rest/adAccounts/${this.adAccountNumericId}/creatives`, {
      params: {
        campaigns: `List(${normalizeCampaign(input.campaignId)})`,
        pageSize: Math.min(input.count ?? 100, 100),
        pageToken: input.pageToken,
        q: "criteria",
      },
    });
    assertElementsResponse<LinkedInCreative>(response, "creative listing");
    const { metadata } = response as { metadata?: { nextPageToken?: unknown } };
    const nextPageToken = metadata?.nextPageToken;
    return {
      creatives: response.elements ?? [],
      ...(typeof nextPageToken === "string" && nextPageToken
        ? { nextPageToken }
        : {}),
      total: response.paging?.total ?? response.elements?.length ?? 0,
    };
  }

  async setCreativeStatus(
    creativeId: string,
    status: "ACTIVE" | "PAUSED"
  ): Promise<void> {
    const creativeUrn = requireCreativeUrn(creativeId);
    await this.request(
      `/rest/adAccounts/${this.adAccountNumericId}/creatives/${encodeRfc3986(creativeUrn)}`,
      {
        body: { patch: { $set: { intendedStatus: status } } },
        headers: { "X-RestLi-Method": "PARTIAL_UPDATE" },
        method: "POST",
      }
    );
  }

  async uploadImage(input: LinkedInImageUploadInput): Promise<string> {
    const receipt = await this.prepareImageUpload(input);
    return this.uploadPreparedImage(receipt, input);
  }

  async prepareImageUpload(
    input: LinkedInImageUploadInput
  ): Promise<LinkedInImageUploadReceipt> {
    const initialized = await this.request<{
      value?: {
        image?: string;
        uploadInstructions?: { image?: string; uploadUrl?: string };
        uploadUrl?: string;
      };
    }>("/rest/images?action=initializeUpload", {
      body: { initializeUploadRequest: { owner: this.imageOwner(input) } },
      method: "POST",
    });
    const instructions =
      initialized.value?.uploadInstructions ?? initialized.value;
    if (!instructions?.uploadUrl || !instructions.image) {
      throw new Error(
        "LinkedIn image upload initialization returned no upload URL or image URN."
      );
    }
    const bytes = toUploadBytes(input.bytes);
    return {
      contentLength: bytes.byteLength,
      contentSha256: await sha256Hex(bytes),
      contentType: input.contentType,
      imageUrn: instructions.image,
      owner: this.imageOwner(input),
      uploadUrl: instructions.uploadUrl,
    };
  }

  async uploadPreparedImage(
    receipt: LinkedInImageUploadReceipt,
    input: LinkedInImageUploadInput
  ): Promise<string> {
    const bytes = toUploadBytes(input.bytes);
    if (
      receipt.owner !== this.imageOwner(input) ||
      receipt.contentType !== input.contentType ||
      receipt.contentLength !== bytes.byteLength ||
      receipt.contentSha256 !== (await sha256Hex(bytes))
    ) {
      throw new Error(
        "LinkedIn prepared image upload receipt does not match the upload input."
      );
    }
    const response = await this.fetchImpl(receipt.uploadUrl, {
      body: bytes,
      headers: { "Content-Type": input.contentType },
      method: "PUT",
    });
    if (!response.ok) {
      throw new LinkedInAdsApiError(response.status, {
        message: `LinkedIn image upload failed with status ${response.status}.`,
      });
    }
    return receipt.imageUrn;
  }

  private imageOwner(input: LinkedInImageUploadInput): string {
    return input.owner === undefined
      ? this.adAccountId
      : requireOrganizationEntityUrn(input.owner);
  }

  async createLeadForm(
    input: CreateLinkedInLeadFormInput
  ): Promise<LinkedInLeadForm> {
    return this.request<LinkedInLeadForm>("/rest/leadForms", {
      body: {
        ...input,
        owner: input.owner ?? this.adAccountId,
      },
      method: "POST",
    });
  }

  async createLeadSyncSubscription(
    input: LinkedInLeadSyncSubscription
  ): Promise<LinkedInLeadSyncSubscription> {
    const webhook = new URL(input.webhook);
    if (webhook.protocol !== "https:") {
      throw new Error("LinkedIn Lead Sync webhooks must use HTTPS.");
    }
    return this.request<LinkedInLeadSyncSubscription>(
      "/rest/leadNotifications",
      {
        body: {
          leadType: input.leadType,
          owner: input.owner,
          ...(input.versionedFormUrn
            ? { versionedForm: input.versionedFormUrn }
            : {}),
          webhook: input.webhook,
        },
        method: "POST",
      }
    );
  }

  async getLeadSyncSubscription(
    id: string
  ): Promise<LinkedInLeadSyncSubscription> {
    const subscriptionId = requirePositiveNumericResourceId(
      id,
      "lead notification subscription id"
    );
    return this.request<LinkedInLeadSyncSubscription>(
      `/rest/leadNotifications/${subscriptionId}`
    );
  }

  async deleteLeadSyncSubscription(id: string): Promise<void> {
    const subscriptionId = requirePositiveNumericResourceId(
      id,
      "lead notification subscription id"
    );
    await this.request(`/rest/leadNotifications/${subscriptionId}`, {
      method: "DELETE",
    });
  }

  async createConversionRule(
    input: LinkedInConversionRuleInput
  ): Promise<LinkedInConversion> {
    const { validateLinkedInConversionRule } =
      await import("../conversion-events.js");
    validateLinkedInConversionRule(input);
    return this.request<LinkedInConversion>("/rest/conversions", {
      body: Object.fromEntries(
        Object.entries({
          ...input,
          conversionMethod: "CONVERSIONS_API",
        }).filter(([key]) => key !== "autoAssociationType")
      ),
      method: "POST",
      params: { autoAssociationType: input.autoAssociationType },
    });
  }

  async associateCampaignConversion(input: {
    campaign: string;
    conversion: string;
  }): Promise<void> {
    if (
      !/^urn:li:sponsoredCampaign:\d+$/u.test(input.campaign) ||
      !/^urn:lla:llaPartnerConversion:\d+$/u.test(input.conversion)
    ) {
      throw new Error(
        "LinkedIn campaign conversion association requires campaign and conversion URNs."
      );
    }
    await this.request(
      `/rest/campaignConversions/(campaign:${encodeRfc3986(input.campaign)},conversion:${encodeRfc3986(input.conversion)})`,
      { body: input, method: "PUT" }
    );
  }

  async sendConversionEvents(events: LinkedInConversionEvent[]): Promise<void> {
    if (!events.length || events.length > 5000) {
      throw new Error(
        "LinkedIn conversion event batches must contain 1 to 5,000 events."
      );
    }
    const { dedupeLinkedInConversionEvents, validateLinkedInConversionEvent } =
      await import("../conversion-events.js");
    const uniqueEvents = dedupeLinkedInConversionEvents(events);
    for (const event of uniqueEvents) {
      validateLinkedInConversionEvent(event, { now: this.now() });
    }
    await this.request("/rest/conversionEvents", {
      body:
        uniqueEvents.length === 1
          ? uniqueEvents[0]
          : { elements: uniqueEvents },
      headers:
        uniqueEvents.length === 1 ? {} : { "X-RestLi-Method": "BATCH_CREATE" },
      method: "POST",
    });
  }

  async listLeadForms(input: { count?: number; start?: number } = {}): Promise<{
    forms: LinkedInLeadForm[];
    total: number;
  }> {
    const response = await this.request<
      LinkedInElementsResponse<LinkedInLeadForm>
    >("/rest/leadForms", {
      params: {
        count: Math.min(input.count ?? 25, 100),
        owner: `(sponsoredAccount:${this.adAccountId})`,
        q: "owner",
        start: input.start ?? 0,
      },
    });
    assertElementsResponse<LinkedInLeadForm>(response, "lead form listing");
    return {
      forms: response.elements ?? [],
      total: response.paging?.total ?? response.elements?.length ?? 0,
    };
  }

  async listOrganizationPosts(input: {
    count?: number;
    organizationUrn: string;
    start?: number;
  }): Promise<{
    nextStart?: number;
    posts: LinkedInOrganizationPost[];
    total: number;
  }> {
    const response = await this.request<
      LinkedInElementsResponse<LinkedInOrganizationPost>
    >("/rest/posts", {
      params: {
        author: normalizeOrganization(input.organizationUrn),
        count: Math.min(input.count ?? 10, 100),
        q: "author",
        start: input.start ?? 0,
      },
    });
    assertElementsResponse<LinkedInOrganizationPost>(
      response,
      "organization post listing"
    );
    const nextStart = nextPageStart(response.paging);
    return {
      ...(nextStart === undefined ? {} : { nextStart }),
      posts: response.elements ?? [],
      total: response.paging?.total ?? response.elements?.length ?? 0,
    };
  }

  async getLeadFormResponses(input: ListLeadFormResponsesInput): Promise<{
    leads: LinkedInLeadFormResponse[];
    total: number;
  }> {
    const response = await this.request<
      LinkedInElementsResponse<LinkedInLeadFormResponse>
    >("/rest/leadFormResponses", {
      params: {
        q: "owner",
        owner: formatLeadFormResponseOwner(
          input.owner ?? { sponsoredAccount: this.adAccountId }
        ),
        leadType: `(leadType:${input.leadType ?? "SPONSORED"})`,
        limitedToTestLeads: input.limitedToTestLeads ?? false,
        versionedLeadGenFormUrn:
          input.versionedLeadGenFormUrn === undefined
            ? undefined
            : encodeRfc3986(
                requireVersionedLeadGenFormUrn(input.versionedLeadGenFormUrn)
              ),
        submittedAtTimeRange: formatSubmittedAtTimeRange(
          input.submittedAtTimeRange
        ),
        count: Math.min(input.count ?? 100, 100),
        start: input.start ?? 0,
      },
    });
    assertElementsResponse<LinkedInLeadFormResponse>(
      response,
      "lead form response listing"
    );
    return {
      leads: response.elements ?? [],
      total: response.paging?.total ?? response.elements?.length ?? 0,
    };
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-06
  async listTargetingFacets(): Promise<LinkedInTargetingFacet[]> {
    const response = await this.request<unknown>("/rest/adTargetingFacets");
    return parseTargetingFacetsResponse(response);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-06
  async listTargetingEntities(
    input: ListLinkedInTargetingEntitiesInput
  ): Promise<{ entities: LinkedInTargetingEntity[]; total: number }> {
    return this.findTargetingEntities("adTargetingFacet", input);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-06
  async searchTargetingEntities(
    input: SearchLinkedInTargetingEntitiesInput
  ): Promise<{ entities: LinkedInTargetingEntity[]; total: number }> {
    if (!input.query.trim()) {
      throw new Error("LinkedIn targeting typeahead query is required.");
    }

    return this.findTargetingEntities("typeahead", input);
  }

  // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/audience-counts?view=li-lms-2026-06
  async getAudienceCounts(
    input: GetLinkedInAudienceCountsInput
  ): Promise<LinkedInAudienceCount[]> {
    if (!input || typeof input !== "object") {
      throw new TypeError(
        "LinkedIn audience counts requires targetingCriteria."
      );
    }
    const targetingCriteria = formatAudienceTargetingCriteria(
      input.targetingCriteria
    );
    const response = await this.request<unknown>("/rest/audienceCounts", {
      params: { q: "targetingCriteriaV2", targetingCriteria },
    });
    return parseAudienceCountsResponse(response);
  }

  async getAnalytics(input: GetAnalyticsInput): Promise<LinkedInAnalyticsPage> {
    // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-06
    const response = await this.request<unknown>("/rest/adAnalytics", {
      params: buildAnalyticsParams(this.adAccountId, input, "analytics"),
    });
    return parseAnalyticsResponse(response);
  }

  async getAnalyticsStatistics(
    input: GetAnalyticsStatisticsInput
  ): Promise<LinkedInAnalyticsPage> {
    if (input.pivots.length < 1 || input.pivots.length > 3) {
      throw new Error(
        "LinkedIn analytics statistics requires between one and three pivots."
      );
    }

    // API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-06
    const response = await this.request<unknown>("/rest/adAnalytics", {
      params: buildAnalyticsParams(this.adAccountId, input, "statistics"),
    });
    return parseAnalyticsResponse(response);
  }

  // API: campaign search is cursor-paginated: pageSize and pageToken in, the
  // next cursor in metadata.nextPageToken.
  // https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-06
  async listCampaigns(input: ListCampaignsInput = {}): Promise<{
    campaigns: LinkedInCampaign[];
    nextPageToken?: string;
    total: number;
  }> {
    const params: Record<string, number | string> = {
      pageSize: Math.min(input.count ?? 25, 100),
      q: "search",
    };
    if (input.pageToken) {
      params.pageToken = input.pageToken;
    }
    const criteria = [
      ...(input.campaignGroups?.length
        ? [
            `campaignGroup:(values:List(${input.campaignGroups.map(normalizeCampaignGroup).join(",")}))`,
          ]
        : []),
      ...(input.statuses?.length
        ? [`status:(values:List(${input.statuses.join(",")}))`]
        : []),
    ];
    if (criteria.length > 0) {
      params.search = `(${criteria.join(",")})`;
    }

    const response = await this.request<unknown>(
      `/rest/adAccounts/${this.adAccountNumericId}/adCampaigns`,
      { params }
    );

    assertElementsResponse<unknown>(response, "campaign listing");
    const { metadata } = response as { metadata?: { nextPageToken?: unknown } };
    const nextPageToken =
      typeof metadata?.nextPageToken === "string" && metadata.nextPageToken
        ? metadata.nextPageToken
        : undefined;
    return {
      campaigns: response.elements.map((campaign) =>
        parseCampaignResponse(campaign)
      ),
      ...(nextPageToken === undefined ? {} : { nextPageToken }),
      total: response.paging?.total ?? response.elements.length,
    };
  }

  private get adAccountNumericId(): string {
    return this.adAccountId.replace(/^urn:li:sponsoredAccount:/u, "");
  }

  private async findTargetingEntities(
    finder: "adTargetingFacet" | "typeahead",
    input:
      | ListLinkedInTargetingEntitiesInput
      | SearchLinkedInTargetingEntitiesInput
  ): Promise<{ entities: LinkedInTargetingEntity[]; total: number }> {
    const response = await this.request<unknown>("/rest/adTargetingEntities", {
      params: {
        entityType: "entityType" in input ? input.entityType : undefined,
        facet: normalizeTargetingFacet(input.facet),
        locale: formatTargetingLocale(input.locale),
        q: finder,
        query: "query" in input ? input.query.trim() : undefined,
        queryVersion: "QUERY_USES_URNS",
        totals: input.totals,
      },
    });
    return parseTargetingEntitiesResponse(response);
  }

  private buildUrl(endpoint: string, options: LinkedInRequestOptions): URL {
    const params = Object.entries(options.params ?? {})
      .filter(
        (entry): entry is [string, boolean | number | string] =>
          entry[1] !== undefined
      )
      .map(
        ([key, value]) =>
          `${encodeURIComponent(key)}=${encodeLinkedInQueryValue(String(value))}`
      );
    const query =
      params.length === 0
        ? ""
        : `${endpoint.includes("?") ? "&" : "?"}${params.join("&")}`;

    // LinkedIn's Rest.li query grammar requires structural colons, commas, and
    // parentheses to remain literal, while URN values remain percent-encoded.
    // URLSearchParams encodes both classes, causing malformed finder values.
    // LinkedIn can report INVALID_ACCESS_TOKEN for unrecognized routes or
    // malformed queries, so a 401 is not conclusive token evidence here.
    return new URL(`${this.apiBaseUrl}${endpoint}${query}`);
  }
}

function assertElementsResponse<T>(
  value: unknown,
  operation: string
): asserts value is LinkedInElementsResponse<T> & { elements: T[] } {
  if (
    !value ||
    typeof value !== "object" ||
    !("elements" in value) ||
    !Array.isArray(value.elements)
  ) {
    throw new Error(
      `LinkedIn ${operation} returned an invalid success response: expected an elements array.`
    );
  }

  if (
    "paging" in value &&
    value.paging !== undefined &&
    (!value.paging || typeof value.paging !== "object")
  ) {
    throw new Error(
      `LinkedIn ${operation} returned an invalid success response: paging must be an object.`
    );
  }
}

function buildAnalyticsParams(
  account: string,
  input: GetAnalyticsInput,
  finder: "analytics"
): Record<string, string>;
function buildAnalyticsParams(
  account: string,
  input: GetAnalyticsStatisticsInput,
  finder: "statistics"
): Record<string, string>;
function buildAnalyticsParams(
  account: string,
  input: GetAnalyticsInput | GetAnalyticsStatisticsInput,
  finder: "analytics" | "statistics"
): Record<string, string> {
  const fields = input.fields ?? DEFAULT_ANALYTICS_FIELDS;
  if (fields.length < 1 || fields.length > 20) {
    throw new Error("LinkedIn ad analytics accepts between one and 20 fields.");
  }
  if (
    input.timeGranularity !== undefined &&
    !LINKEDIN_TIME_GRANULARITIES.includes(input.timeGranularity)
  ) {
    throw new Error(
      `Unsupported LinkedIn analytics time granularity: ${input.timeGranularity}`
    );
  }
  // LinkedIn documents that adAnalytics does not paginate, so count and start
  // are sent only when a caller asks for them.
  const { count, start } = input;
  if (
    count !== undefined &&
    (!Number.isInteger(count) || count < 1 || count > 1000)
  ) {
    throw new Error("LinkedIn ad analytics count must be from 1 to 1000.");
  }
  if (start !== undefined && (!Number.isInteger(start) || start < 0)) {
    throw new Error("LinkedIn ad analytics start must be non-negative.");
  }

  const params: Record<string, string> = {
    accounts: `List(${account})`,
    ...(count === undefined ? {} : { count: String(count) }),
    dateRange: formatDateRange(input.since, input.until),
    fields: fields.join(","),
    q: finder,
    ...(start === undefined ? {} : { start: String(start) }),
    timeGranularity: input.timeGranularity ?? "ALL",
  };

  if (finder === "analytics") {
    const analyticsInput = input as GetAnalyticsInput;
    if (!LINKEDIN_ANALYTICS_PIVOTS.includes(analyticsInput.pivot)) {
      throw new Error(
        `Unsupported LinkedIn analytics pivot: ${analyticsInput.pivot}`
      );
    }
    params.pivot = analyticsInput.pivot;
  } else {
    const statisticsInput = input as GetAnalyticsStatisticsInput;
    for (const pivot of statisticsInput.pivots) {
      if (!LINKEDIN_ANALYTICS_STATISTICS_PIVOT_SET.has(pivot)) {
        throw new Error(`Unsupported LinkedIn statistics pivot: ${pivot}`);
      }
    }
    params.pivots = `List(${statisticsInput.pivots.join(",")})`;
  }

  setListParam(params, "campaigns", input.campaigns, normalizeCampaign);
  setListParam(
    params,
    "campaignGroups",
    input.campaignGroups,
    normalizeCampaignGroup
  );
  setListParam(params, "companies", input.companies, normalizeOrganization);
  setListParam(params, "creatives", input.creatives, normalizeCreative);
  setListParam(params, "shares", input.shares, normalizeShare);
  return params;
}

function parseOrganizationRolesResponse(
  value: unknown
): LinkedInOrganizationRole[] {
  assertElementsResponse<unknown>(value, "organization role listing");
  return value.elements.map((element, index) => {
    const label = `organization role at index ${index}`;
    const record = requireRecord(element, label);
    // Versioned APIs name the Page `organization`; v2 named it
    // `organizationalTarget`.
    const organization = record.organization ?? record.organizationalTarget;
    return {
      organization: requireString(organization, `${label}.organization`),
      role: requireString(record.role, `${label}.role`),
      state: requireString(record.state, `${label}.state`),
    };
  });
}

function parseAdAccountUsersResponse(
  value: unknown,
  strict = false
): {
  total: number;
  users: LinkedInAdAccountUser[];
} & LinkedInCollectionRejections {
  assertElementsResponse<unknown>(value, "ad account user listing");
  const users: LinkedInAdAccountUser[] = [];
  const reasons: string[] = [];
  for (const [index, element] of value.elements.entries()) {
    try {
      const record = requireRecord(
        element,
        `ad account user at index ${index}`
      );
      const role = requireString(
        record.role,
        `ad account user at index ${index}.role`
      );
      if (!isLinkedInAdAccountRole(role)) {
        throw new Error(
          `LinkedIn returned an invalid success response: ad account user at index ${index}.role is unsupported.`
        );
      }

      const user: LinkedInAdAccountUser = {
        account: requireString(
          record.account,
          `ad account user at index ${index}.account`
        ),
        role,
        user: requireString(
          record.user,
          `ad account user at index ${index}.user`
        ),
      };
      if (record.createdAt !== undefined) {
        user.createdAt = requireNumber(
          record.createdAt,
          `ad account user at index ${index}.createdAt`
        );
      }
      if (record.lastModifiedAt !== undefined) {
        user.lastModifiedAt = requireNumber(
          record.lastModifiedAt,
          `ad account user at index ${index}.lastModifiedAt`
        );
      }
      if (record.changeAuditStamps !== undefined) {
        user.changeAuditStamps = requireRecord(
          record.changeAuditStamps,
          `ad account user at index ${index}.changeAuditStamps`
        );
      }
      if (record.version !== undefined) {
        const version = requireRecord(
          record.version,
          `ad account user at index ${index}.version`
        );
        user.version =
          version.versionTag === undefined
            ? {}
            : {
                versionTag: requireString(
                  version.versionTag,
                  `ad account user at index ${index}.version.versionTag`
                ),
              };
      }
      users.push(user);
    } catch (error) {
      if (strict) {
        throw error;
      }
      reasons.push(
        error instanceof Error
          ? error.message
          : `Rejected user at index ${index}.`
      );
    }
  }

  const total = value.paging?.total;
  return {
    total:
      total === undefined
        ? users.length
        : requireNumber(total, "ad account user listing paging.total"),
    users,
    ...(reasons.length === 0
      ? {}
      : { rejected: { count: reasons.length, reasons } }),
  };
}

function isLinkedInAdAccountRole(
  value: string
): value is LinkedInAdAccountUser["role"] {
  return LINKEDIN_AD_ACCOUNT_ROLE_SET.has(value);
}

function setListParam(
  params: Record<string, string>,
  key: string,
  values: string[] | undefined,
  normalize: (value: string) => string
): void {
  if (values?.length) {
    params[key] = `List(${values.map(normalize).join(",")})`;
  }
}

function parseAnalyticsResponse(value: unknown): LinkedInAnalyticsPage {
  assertElementsResponse<unknown>(value, "analytics read");
  const rows = value.elements.map((element, index) => {
    const record = requireRecord(
      element,
      `analytics element at index ${index}`
    );
    if (
      record.pivotValues !== undefined &&
      (!Array.isArray(record.pivotValues) ||
        !record.pivotValues.every((item) => typeof item === "string"))
    ) {
      throw new LinkedInAnalyticsFieldError("pivotValues", index);
    }
    if (
      record.costInLocalCurrency !== undefined &&
      typeof record.costInLocalCurrency !== "string"
    ) {
      throw new LinkedInAnalyticsFieldError("costInLocalCurrency", index);
    }
    return record;
  });
  const paging = value.paging ?? {};
  const start =
    paging.start === undefined
      ? 0
      : requireNonNegativeInteger(paging.start, "analytics paging.start");
  const count =
    paging.count === undefined
      ? rows.length
      : requireNonNegativeInteger(paging.count, "analytics paging.count");
  const total =
    paging.total === undefined
      ? rows.length
      : requireNonNegativeInteger(paging.total, "analytics paging.total");
  return {
    paging: {
      ...paging,
      count,
      start,
      total,
      ...(start + rows.length < total
        ? { nextStart: start + rows.length }
        : {}),
    },
    rows,
  };
}

function parseTargetingFacetsResponse(
  value: unknown
): LinkedInTargetingFacet[] {
  assertElementsResponse<unknown>(value, "targeting facet listing");
  return value.elements.map((element, index) => {
    const record = requireRecord(element, `targeting facet at index ${index}`);
    return {
      adTargetingFacetUrn: requireString(
        record.adTargetingFacetUrn,
        `targeting facet at index ${index}.adTargetingFacetUrn`
      ),
      availableEntityFinders: requireStringArray(
        record.availableEntityFinders,
        `targeting facet at index ${index}.availableEntityFinders`
      ),
      entityTypes: requireStringArray(
        record.entityTypes,
        `targeting facet at index ${index}.entityTypes`
      ),
      facetName: requireString(
        record.facetName,
        `targeting facet at index ${index}.facetName`
      ),
    };
  });
}

function parseTargetingEntitiesResponse(value: unknown): {
  entities: LinkedInTargetingEntity[];
  total: number;
} {
  assertElementsResponse<unknown>(value, "targeting entity listing");
  const entities = value.elements.map((element, index) => {
    const record = requireRecord(element, `targeting entity at index ${index}`);
    return {
      facetUrn: requireString(
        record.facetUrn,
        `targeting entity at index ${index}.facetUrn`
      ),
      name: requireString(
        record.name,
        `targeting entity at index ${index}.name`
      ),
      urn: requireString(record.urn, `targeting entity at index ${index}.urn`),
    };
  });
  return {
    entities,
    total: value.paging?.total ?? entities.length,
  };
}

function parseAudienceCountsResponse(value: unknown): LinkedInAudienceCount[] {
  assertElementsResponse<unknown>(value, "audience count read");
  if (value.paging !== undefined) {
    const paging = requireRecord(value.paging, "audience count paging");
    if (paging.count !== undefined) {
      requireNonNegativeInteger(paging.count, "audience count paging.count");
    }
    if (paging.start !== undefined) {
      requireNonNegativeInteger(paging.start, "audience count paging.start");
    }
    if (paging.links !== undefined && !Array.isArray(paging.links)) {
      throw new Error(
        "LinkedIn returned an invalid success response: audience count paging.links must be an array."
      );
    }
  }

  return value.elements.map((element, index) => {
    const record = requireRecord(element, `audience count at index ${index}`);
    return {
      active: requireNonNegativeInteger(
        record.active,
        `audience count at index ${index}.active`
      ),
      total: requireNonNegativeInteger(
        record.total,
        `audience count at index ${index}.total`
      ),
    };
  });
}

function parseCampaignResponse(value: unknown): LinkedInCampaign {
  const record = requireRecord(value, "campaign read");
  const status =
    record.status === undefined
      ? undefined
      : requireString(record.status, "campaign read.status");
  if (status !== undefined && !LINKEDIN_CAMPAIGN_READ_STATUS_SET.has(status)) {
    throw new Error(
      `LinkedIn returned an invalid success response: campaign read.status is unsupported: ${status}.`
    );
  }
  const dailyBudget = parseCampaignMoney(
    record.dailyBudget,
    "campaign read.dailyBudget",
    true
  );
  const totalBudget = parseCampaignMoney(
    record.totalBudget,
    "campaign read.totalBudget",
    true
  );
  const unitCost = parseCampaignMoney(
    record.unitCost,
    "campaign read.unitCost",
    false
  );
  const runSchedule = parseCampaignRunSchedule(record.runSchedule);
  const pacingStrategy = parseCampaignPacingStrategy(record.pacingStrategy);
  const servingStatuses = parseCampaignServingStatuses(record.servingStatuses);
  const locale = parseCampaignLocale(record.locale);

  return {
    ...(record.account === undefined
      ? {}
      : { account: requireString(record.account, "campaign read.account") }),
    ...parseCampaignWriteSettings(record),
    ...(record.campaignGroup === undefined
      ? {}
      : {
          campaignGroup: requireString(
            record.campaignGroup,
            "campaign read.campaignGroup"
          ),
        }),
    ...(record.costType === undefined
      ? {}
      : { costType: requireString(record.costType, "campaign read.costType") }),
    ...(record.creativeSelection === undefined
      ? {}
      : {
          creativeSelection: requireString(
            record.creativeSelection,
            "campaign read.creativeSelection"
          ),
        }),
    ...(record.format === undefined
      ? {}
      : { format: requireString(record.format, "campaign read.format") }),
    id: parseCampaignId(record.id),
    ...(locale === undefined ? {} : { locale }),
    name: requireString(record.name, "campaign read.name"),
    ...(record.objectiveType === undefined
      ? {}
      : {
          objectiveType: requireString(
            record.objectiveType,
            "campaign read.objectiveType"
          ),
        }),
    ...(record.optimizationTargetType === undefined
      ? {}
      : {
          optimizationTargetType: requireString(
            record.optimizationTargetType,
            "campaign read.optimizationTargetType"
          ),
        }),
    ...(status === undefined
      ? {}
      : { status: status as LinkedInCampaign["status"] }),
    ...(dailyBudget === undefined ? {} : { dailyBudget }),
    ...(pacingStrategy === undefined ? {} : { pacingStrategy }),
    ...(runSchedule === undefined ? {} : { runSchedule }),
    ...(servingStatuses === undefined ? {} : { servingStatuses }),
    ...(totalBudget === undefined ? {} : { totalBudget }),
    ...(record.type === undefined
      ? {}
      : { type: requireString(record.type, "campaign read.type") }),
    ...(unitCost === undefined ? {} : { unitCost }),
  };
}

/**
 * The dark post an inline image creative sends, built once so a caller can
 * compare its readback with exactly what went out.
 */
export function linkedInInlineImagePost(
  input: CreateLinkedInInlineImageCreativeInput,
  adAccountUrn: string
): Record<string, unknown> {
  return {
    adContext: { dscAdAccount: adAccountUrn, dscStatus: "ACTIVE" },
    author: requireOrganizationEntityUrn(input.organizationUrn),
    commentary: escapeLinkedInLittleText(input.commentary),
    content: { media: { id: input.imageUrn, title: input.headline } },
    contentCallToActionLabel: input.callToAction,
    contentLandingPage: input.landingPageUrl,
    isReshareDisabledByAuthor: false,
    lifecycleState: "PUBLISHED",
    visibility: "PUBLIC",
  };
}

/** The campaign settings a write sends that LinkedIn reads back as-is. */
function parseCampaignWriteSettings(
  record: Record<string, unknown>
): Pick<
  LinkedInCampaign,
  | "associatedEntity"
  | "audienceExpansionEnabled"
  | "offsiteDeliveryEnabled"
  | "politicalIntent"
  | "targetingCriteria"
> {
  return {
    ...(record.associatedEntity === undefined
      ? {}
      : {
          associatedEntity: requireString(
            record.associatedEntity,
            "campaign read.associatedEntity"
          ),
        }),
    ...(record.audienceExpansionEnabled === undefined
      ? {}
      : {
          audienceExpansionEnabled: requireBoolean(
            record.audienceExpansionEnabled,
            "campaign read.audienceExpansionEnabled"
          ),
        }),
    ...(record.offsiteDeliveryEnabled === undefined
      ? {}
      : {
          offsiteDeliveryEnabled: requireBoolean(
            record.offsiteDeliveryEnabled,
            "campaign read.offsiteDeliveryEnabled"
          ),
        }),
    ...(record.politicalIntent === undefined
      ? {}
      : {
          politicalIntent: requireString(
            record.politicalIntent,
            "campaign read.politicalIntent"
          ),
        }),
    ...(record.targetingCriteria === undefined
      ? {}
      : {
          targetingCriteria: requireRecord(
            record.targetingCriteria,
            "campaign read.targetingCriteria"
          ),
        }),
  };
}

function parseCampaignLocale(value: unknown): LinkedInCampaign["locale"] {
  if (value === undefined) {
    return undefined;
  }
  const locale = requireRecord(value, "campaign read.locale");
  return {
    country: requireString(locale.country, "campaign read.locale.country"),
    language: requireString(locale.language, "campaign read.locale.language"),
  };
}

function parseAdAccountSearchResponse(value: unknown): {
  accounts: LinkedInAdAccount[];
  nextPageToken?: string;
} & LinkedInCollectionRejections {
  const response = requireRecord(value, "ad account search");
  if (!Array.isArray(response.elements)) {
    throw new TypeError(
      "LinkedIn returned an invalid success response: ad account search.elements must be an array."
    );
  }
  const accounts: LinkedInAdAccount[] = [];
  const reasons: string[] = [];
  for (const [index, element] of response.elements.entries()) {
    try {
      accounts.push(parseAdAccount(element, index));
    } catch (error) {
      reasons.push(
        error instanceof Error
          ? error.message
          : `Rejected ad account at index ${index}.`
      );
    }
  }
  const rejected =
    reasons.length === 0
      ? {}
      : { rejected: { count: reasons.length, reasons } };
  if (response.metadata === undefined) {
    return { accounts, ...rejected };
  }
  const metadata = requireRecord(
    response.metadata,
    "ad account search.metadata"
  );
  if (metadata.nextPageToken === undefined) {
    return { accounts, ...rejected };
  }
  return {
    accounts,
    ...rejected,
    nextPageToken: requireString(
      metadata.nextPageToken,
      "ad account search.metadata.nextPageToken"
    ),
  };
}

function parseAdAccount(value: unknown, index: number): LinkedInAdAccount {
  const field = `ad account at index ${index}`;
  const record = requireRecord(value, field);
  const status = requireString(record.status, `${field}.status`);
  if (!LINKEDIN_AD_ACCOUNT_STATUS_SET.has(status)) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field}.status is unsupported: ${status}.`
    );
  }
  const type = requireString(record.type, `${field}.type`);
  if (!LINKEDIN_AD_ACCOUNT_TYPE_SET.has(type)) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field}.type is unsupported: ${type}.`
    );
  }
  const servingStatuses = parseAdAccountServingStatuses(
    record.servingStatuses,
    field
  );
  return {
    currency: requireString(record.currency, `${field}.currency`),
    id: parseAdAccountId(record.id, field),
    name: requireString(record.name, `${field}.name`),
    status: status as LinkedInAdAccount["status"],
    test: requireBoolean(record.test, `${field}.test`),
    type: type as LinkedInAdAccount["type"],
    ...(record.reference === undefined
      ? {}
      : { reference: requireString(record.reference, `${field}.reference`) }),
    ...(servingStatuses === undefined ? {} : { servingStatuses }),
  };
}

function parseAdAccountId(value: unknown, field: string): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/u.test(value) && value !== "0") {
    return value;
  }
  throw new TypeError(
    `LinkedIn returned an invalid success response: ${field}.id must be a positive safe integer.`
  );
}

function parseAdAccountServingStatuses(
  value: unknown,
  field: string
): LinkedInAdAccount["servingStatuses"] {
  if (value === undefined) {
    return undefined;
  }
  const statuses = requireStringArray(value, `${field}.servingStatuses`);
  for (const status of statuses) {
    if (!LINKEDIN_AD_ACCOUNT_SERVING_STATUS_SET.has(status)) {
      throw new Error(
        `LinkedIn returned an invalid success response: ${field}.servingStatuses contains unsupported value: ${status}.`
      );
    }
  }
  return statuses as LinkedInAdAccount["servingStatuses"];
}

function parseCampaignConversionResponse(
  value: unknown,
  expectedCampaign: string,
  expectedConversion: string
): LinkedInCampaignConversionAssociation {
  const record = requireRecord(value, "campaign conversion read");
  const campaign = requireString(
    record.campaign,
    "campaign conversion read.campaign"
  );
  const conversion = requireString(
    record.conversion,
    "campaign conversion read.conversion"
  );
  if (campaign !== expectedCampaign || conversion !== expectedConversion) {
    throw new Error(
      "LinkedIn returned an invalid success response: campaign conversion identifiers did not match the request."
    );
  }
  return {
    associatedAt: requireNonNegativeInteger(
      record.associatedAt,
      "campaign conversion read.associatedAt"
    ),
    campaign,
    conversion,
  };
}

function parseCampaignGroupResponse(value: unknown): LinkedInCampaignGroup {
  const record = requireRecord(value, "campaign group read");
  const status = requireString(record.status, "campaign group read.status");
  if (!LINKEDIN_CAMPAIGN_GROUP_READ_STATUS_SET.has(status)) {
    throw new Error(
      `LinkedIn returned an invalid success response: campaign group read.status is unsupported: ${status}.`
    );
  }
  const runSchedule = parseCampaignGroupRunSchedule(record.runSchedule);
  const servingStatuses = parseCampaignGroupServingStatuses(
    record.servingStatuses
  );
  const totalBudget = parseCampaignMoney(
    record.totalBudget,
    "campaign group read.totalBudget",
    true
  );
  const dailyBudget = parseCampaignGroupDailyBudget(record.dailyBudget);
  const budgetOptimization = parseCampaignGroupBudgetOptimization(
    record.budgetOptimization
  );
  return {
    account: requireString(record.account, "campaign group read.account"),
    id: parseCampaignGroupId(record.id),
    name: requireString(record.name, "campaign group read.name"),
    status: status as LinkedInCampaignGroup["status"],
    ...(record.backfilled === undefined
      ? {}
      : {
          backfilled: requireBoolean(
            record.backfilled,
            "campaign group read.backfilled"
          ),
        }),
    ...(budgetOptimization === undefined ? {} : { budgetOptimization }),
    ...(dailyBudget === undefined ? {} : { dailyBudget }),
    ...(runSchedule === undefined ? {} : { runSchedule }),
    ...(servingStatuses === undefined ? {} : { servingStatuses }),
    ...(record.test === undefined
      ? {}
      : { test: requireBoolean(record.test, "campaign group read.test") }),
    ...(totalBudget === undefined ? {} : { totalBudget }),
  };
}

const DECIMAL_AMOUNT_PATTERN = /^\d+(?:\.\d+)?$/u;

/**
 * The campaign group's shared daily budget. The pinned Campaign Group schema
 * types `dailyBudget` itself as BigDecimal, unlike the campaign's
 * `dailyBudget.amount` and `dailyBudget.currencyCode`, so a scalar decimal
 * (string or number) decodes to `{ amount }`. The money-object form is still
 * accepted because no live sample rules it out.
 * A currency is kept only when LinkedIn sends one. Code Mode reads validate
 * the decoded amount and currency again before echoing them.
 * API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaign-groups?view=li-lms-2026-08#schema
 */
export function parseCampaignGroupDailyBudget(
  value: unknown
): LinkedInCampaignGroup["dailyBudget"] {
  if (value === undefined || value === null) {
    return undefined;
  }
  const field = "campaign group read.dailyBudget";
  if (typeof value === "object") {
    return parseCampaignMoney(value, field, false);
  }
  const amount =
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? String(value)
      : value;
  if (typeof amount !== "string" || !DECIMAL_AMOUNT_PATTERN.test(amount)) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field} must be a decimal amount or a money object.`
    );
  }
  return { amount };
}

// API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaign-groups?view=li-lms-2026-08#schema
function parseCampaignGroupBudgetOptimization(
  value: unknown
): LinkedInCampaignGroupBudgetOptimization | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const record = requireRecord(value, "campaign group read.budgetOptimization");
  const optional = (key: "bidStrategy" | "budgetOptimizationStrategy") =>
    record[key] === undefined || record[key] === null
      ? {}
      : {
          [key]: requireString(
            record[key],
            `campaign group read.budgetOptimization.${key}`
          ),
        };
  return {
    ...optional("bidStrategy"),
    ...optional("budgetOptimizationStrategy"),
  };
}

function parseCampaignGroupId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return requireString(value, "campaign group read.id");
}

function parseCampaignGroupRunSchedule(
  value: unknown
): LinkedInCampaignGroup["runSchedule"] {
  if (value === undefined) {
    return undefined;
  }
  const schedule = requireRecord(value, "campaign group read.runSchedule");
  return {
    start: requireNonNegativeInteger(
      schedule.start,
      "campaign group read.runSchedule.start"
    ),
    ...(schedule.end === undefined
      ? {}
      : {
          end: requireNonNegativeInteger(
            schedule.end,
            "campaign group read.runSchedule.end"
          ),
        }),
  };
}

function parseCampaignGroupServingStatuses(
  value: unknown
): LinkedInCampaignGroup["servingStatuses"] {
  if (value === undefined) {
    return undefined;
  }
  const servingStatuses = requireStringArray(
    value,
    "campaign group read.servingStatuses"
  );
  for (const servingStatus of servingStatuses) {
    if (!LINKEDIN_CAMPAIGN_GROUP_SERVING_STATUS_SET.has(servingStatus)) {
      throw new Error(
        `LinkedIn returned an invalid success response: campaign group read.servingStatuses contains unsupported value: ${servingStatus}.`
      );
    }
  }
  return servingStatuses as LinkedInCampaignGroup["servingStatuses"];
}

function parseCreativeResponse(
  value: unknown,
  expectedCreative: string
): LinkedInCreative {
  const record = requireRecord(value, "creative read");
  const id = requireString(record.id, "creative read.id");
  if (id !== expectedCreative) {
    throw new Error(
      "LinkedIn returned an invalid success response: creative read.id did not match the request."
    );
  }
  const intendedStatus = parseCreativeIntendedStatus(record.intendedStatus);
  const review = parseCreativeReview(record.review);
  const servingHoldReasons = parseCreativeServingHoldReasons(
    record.servingHoldReasons
  );
  return {
    account: requireString(record.account, "creative read.account"),
    campaign: requireString(record.campaign, "creative read.campaign"),
    content: requireRecord(record.content, "creative read.content"),
    id,
    ...(record.createdAt === undefined
      ? {}
      : {
          createdAt: requireNonNegativeInteger(
            record.createdAt,
            "creative read.createdAt"
          ),
        }),
    ...(record.createdBy === undefined
      ? {}
      : {
          createdBy: requireString(record.createdBy, "creative read.createdBy"),
        }),
    ...(intendedStatus === undefined ? {} : { intendedStatus }),
    ...(record.isServing === undefined
      ? {}
      : {
          isServing: requireBoolean(
            record.isServing,
            "creative read.isServing"
          ),
        }),
    ...(record.isTest === undefined
      ? {}
      : { isTest: requireBoolean(record.isTest, "creative read.isTest") }),
    ...(record.lastModifiedAt === undefined
      ? {}
      : {
          lastModifiedAt: requireNonNegativeInteger(
            record.lastModifiedAt,
            "creative read.lastModifiedAt"
          ),
        }),
    ...(record.lastModifiedBy === undefined
      ? {}
      : {
          lastModifiedBy: requireString(
            record.lastModifiedBy,
            "creative read.lastModifiedBy"
          ),
        }),
    ...(record.name === undefined
      ? {}
      : { name: requireString(record.name, "creative read.name") }),
    ...(review === undefined ? {} : { review }),
    ...(servingHoldReasons === undefined ? {} : { servingHoldReasons }),
  };
}

function parseCreativeIntendedStatus(
  value: unknown
): LinkedInCreative["intendedStatus"] {
  if (value === undefined) {
    return undefined;
  }
  const status = requireString(value, "creative read.intendedStatus");
  if (!LINKEDIN_CREATIVE_INTENDED_STATUS_SET.has(status)) {
    throw new Error(
      `LinkedIn returned an invalid success response: creative read.intendedStatus is unsupported: ${status}.`
    );
  }
  return status as LinkedInCreative["intendedStatus"];
}

function parseCreativeReview(value: unknown): LinkedInCreative["review"] {
  if (value === undefined || value === null) {
    return undefined;
  }
  const record = requireRecord(value, "creative read.review");
  const status = requireString(record.status, "creative read.review.status");
  if (!LINKEDIN_CREATIVE_REVIEW_STATUS_SET.has(status)) {
    throw new Error(
      `LinkedIn returned an invalid success response: creative read.review.status is unsupported: ${status}.`
    );
  }
  return {
    status: status as NonNullable<LinkedInCreative["review"]>["status"],
    ...(record.rejectionReasons === undefined
      ? {}
      : {
          rejectionReasons: requireStringArray(
            record.rejectionReasons,
            "creative read.review.rejectionReasons"
          ),
        }),
  };
}

function parseCreativeServingHoldReasons(
  value: unknown
): LinkedInCreative["servingHoldReasons"] {
  if (value === undefined || value === null) {
    return undefined;
  }
  const reasons = requireStringArray(value, "creative read.servingHoldReasons");
  for (const reason of reasons) {
    if (!LINKEDIN_CREATIVE_SERVING_HOLD_REASON_SET.has(reason)) {
      throw new Error(
        `LinkedIn returned an invalid success response: creative read.servingHoldReasons contains unsupported value: ${reason}.`
      );
    }
  }
  return reasons as LinkedInCreative["servingHoldReasons"];
}

function parseConversionResponse(
  value: unknown,
  expectedId: string,
  expectedAccount: string
): LinkedInConversion {
  const record = requireRecord(value, "conversion read");
  const account = requireString(record.account, "conversion read.account");
  const id = parseConversionId(record.id);
  if (account !== expectedAccount || id !== expectedId) {
    throw new Error(
      "LinkedIn returned an invalid success response: conversion identifiers did not match the request."
    );
  }
  const attributionType = requireString(
    record.attributionType,
    "conversion read.attributionType"
  );
  if (!LINKEDIN_CONVERSION_ATTRIBUTION_TYPE_SET.has(attributionType)) {
    throw new Error(
      `LinkedIn returned an invalid success response: conversion read.attributionType is unsupported: ${attributionType}.`
    );
  }
  const type = requireString(record.type, "conversion read.type");
  if (!LINKEDIN_CONVERSION_TYPE_SET.has(type)) {
    throw new Error(
      `LinkedIn returned an invalid success response: conversion read.type is unsupported: ${type}.`
    );
  }
  return {
    account,
    attributionType: attributionType as LinkedInConversion["attributionType"],
    enabled: requireBoolean(record.enabled, "conversion read.enabled"),
    id,
    name: requireString(record.name, "conversion read.name"),
    type: type as LinkedInConversion["type"],
  };
}

function parseConversionId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/u.test(value) && value !== "0") {
    return value;
  }
  throw new TypeError(
    "LinkedIn returned an invalid success response: conversion read.id must be a positive safe integer."
  );
}

function parseCampaignRunSchedule(
  value: unknown
): LinkedInCampaign["runSchedule"] {
  if (value === undefined) {
    return undefined;
  }
  const schedule = requireRecord(value, "campaign read.runSchedule");
  return {
    start: requireNonNegativeInteger(
      schedule.start,
      "campaign read.runSchedule.start"
    ),
    ...(schedule.end === undefined
      ? {}
      : {
          end: requireNonNegativeInteger(
            schedule.end,
            "campaign read.runSchedule.end"
          ),
        }),
  };
}

function parseCampaignPacingStrategy(
  value: unknown
): LinkedInCampaign["pacingStrategy"] {
  if (value === undefined) {
    return undefined;
  }
  const pacingStrategy = requireString(value, "campaign read.pacingStrategy");
  if (!LINKEDIN_CAMPAIGN_PACING_STRATEGY_SET.has(pacingStrategy)) {
    throw new Error(
      `LinkedIn returned an invalid success response: campaign read.pacingStrategy is unsupported: ${pacingStrategy}.`
    );
  }
  return pacingStrategy as LinkedInCampaign["pacingStrategy"];
}

function parseCampaignServingStatuses(
  value: unknown
): LinkedInCampaign["servingStatuses"] {
  if (value === undefined) {
    return undefined;
  }
  const servingStatuses = requireStringArray(
    value,
    "campaign read.servingStatuses"
  );
  for (const servingStatus of servingStatuses) {
    if (!LINKEDIN_CAMPAIGN_SERVING_STATUS_SET.has(servingStatus)) {
      throw new Error(
        `LinkedIn returned an invalid success response: campaign read.servingStatuses contains unsupported value: ${servingStatus}.`
      );
    }
  }
  return servingStatuses as LinkedInCampaign["servingStatuses"];
}

function parseCampaignId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return requireString(value, "campaign read.id");
}

function parseCampaignMoney(
  value: unknown,
  field: string,
  requireCurrency: true
): LinkedInMoney | undefined;
function parseCampaignMoney(
  value: unknown,
  field: string,
  requireCurrency: false
): { amount: string; currencyCode?: string } | undefined;
function parseCampaignMoney(
  value: unknown,
  field: string,
  requireCurrency: boolean
): { amount: string; currencyCode?: string } | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = requireRecord(value, field);
  const currencyCode =
    record.currencyCode === undefined
      ? undefined
      : requireString(record.currencyCode, `${field}.currencyCode`);
  if (requireCurrency && currencyCode === undefined) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field}.currencyCode must be a non-empty string.`
    );
  }
  return {
    amount: requireString(record.amount, `${field}.amount`),
    ...(currencyCode === undefined ? {} : { currencyCode }),
  };
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field} must be an object.`
    );
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field} must be a non-empty string.`
    );
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new TypeError(
      `LinkedIn returned an invalid success response: ${field} must be a boolean.`
    );
  }
  return value;
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(
      `LinkedIn returned an invalid success response: ${field} must be a finite number.`
    );
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new TypeError(
      `LinkedIn returned an invalid success response: ${field} must be a non-negative integer.`
    );
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(
      `LinkedIn returned an invalid success response: ${field} must be a string array.`
    );
  }
  return value;
}

function buildAdAccountSearchParams(
  input: SearchLinkedInAdAccountsInput
): Record<string, boolean | number | string | undefined> {
  const search: string[] = [];
  if (input.types?.length) {
    requireSupportedSearchValues(
      input.types,
      LINKEDIN_AD_ACCOUNT_TYPE_SET,
      "types"
    );
    search.push(`type:(values:List(${input.types.join(",")}))`);
  }
  if (input.statuses?.length) {
    requireSupportedSearchValues(
      input.statuses,
      LINKEDIN_AD_ACCOUNT_STATUS_SET,
      "statuses"
    );
    search.push(`status:(values:List(${input.statuses.join(",")}))`);
  }
  if (input.test !== undefined) {
    search.push(`test:${input.test}`);
  }
  const pageSize = input.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new Error(
      "LinkedIn ad account search pageSize must be from 1 to 1000."
    );
  }
  const params: Record<string, boolean | number | string | undefined> = {
    pageSize,
    q: "search",
  };
  if (search.length) {
    params.search = `(${search.join(",")})`;
  }
  if (input.pageToken) {
    params.pageToken = input.pageToken;
  }
  if (input.sortOrder) {
    params.sortOrder = input.sortOrder;
  }
  return params;
}

function requireSupportedSearchValues(
  values: string[],
  supported: Set<string>,
  field: string
): void {
  for (const value of values) {
    if (!supported.has(value)) {
      throw new Error(
        `LinkedIn ad account search ${field} contains unsupported value: ${value}.`
      );
    }
  }
}

function formatDate(date: LinkedInDate): string {
  return `year:${date.year},month:${date.month},day:${date.day}`;
}

function requireOrganizationUrn(value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error(
      "organizationUrn is required for LinkedIn sponsored content boosts."
    );
  }
  return value.trim();
}

const ORGANIZATION_URN_PATTERN = /^urn:li:organization:\d+$/u;

function requireOrganizationEntityUrn(value: string): string {
  const urn = value.trim();
  if (!ORGANIZATION_URN_PATTERN.test(urn)) {
    throw new Error(
      "LinkedIn organization URN must look like urn:li:organization:<id>."
    );
  }
  return urn;
}

function requireNumericResourceId(value: string, field: string): string {
  const id = numericId(value.trim());
  if (!/^\d+$/u.test(id)) {
    throw new Error(`LinkedIn ${field} must be a numeric ID or URN.`);
  }
  return id;
}

function requirePositiveNumericResourceId(
  value: string,
  field: string
): string {
  const id = requireNumericResourceId(value, field);
  if (/^0+$/u.test(id)) {
    throw new Error(`LinkedIn ${field} must be positive.`);
  }
  return id;
}

function requireCampaignConversionUrn(
  value: unknown,
  prefix: string,
  field: string
): string {
  if (
    typeof value !== "string" ||
    !value.startsWith(prefix) ||
    value.length === prefix.length ||
    /\s/u.test(value)
  ) {
    throw new Error(
      `LinkedIn campaign conversion ${field} must be a ${prefix} URN without whitespace.`
    );
  }
  return value;
}

function requireCreativeUrn(value: unknown): string {
  const prefix = "urn:li:sponsoredCreative:";
  if (
    typeof value !== "string" ||
    !value.startsWith(prefix) ||
    value.length === prefix.length ||
    /\s/u.test(value)
  ) {
    throw new Error(
      "LinkedIn creativeUrn must be a full urn:li:sponsoredCreative: URN without whitespace."
    );
  }
  return value;
}

function requirePersonUrn(value: unknown): string {
  const prefix = "urn:li:person:";
  if (
    typeof value !== "string" ||
    !value.startsWith(prefix) ||
    value.length === prefix.length ||
    /\s/u.test(value)
  ) {
    throw new Error(
      "LinkedIn userUrn must be a full urn:li:person: URN without whitespace."
    );
  }
  return value;
}

function formatDateRange(start: LinkedInDate, end: LinkedInDate): string {
  return `(start:(${formatDate(start)}),end:(${formatDate(end)}))`;
}

function normalizeCampaign(campaign: string): string {
  return campaign.startsWith("urn:li:")
    ? campaign
    : `urn:li:sponsoredCampaign:${campaign}`;
}

function normalizeCreative(creative: string): string {
  return creative.startsWith("urn:li:")
    ? creative
    : `urn:li:sponsoredCreative:${creative}`;
}

function normalizeCampaignGroup(campaignGroup: string): string {
  const value = String(campaignGroup);
  return value.startsWith("urn:li:")
    ? value
    : `urn:li:sponsoredCampaignGroup:${value}`;
}

function normalizeOrganization(organization: string): string {
  return organization.startsWith("urn:li:")
    ? organization
    : `urn:li:organization:${organization}`;
}

function formatLeadFormResponseOwner(
  owner: NonNullable<ListLeadFormResponsesInput["owner"]>
): string {
  if (owner.sponsoredAccount !== undefined) {
    return `(sponsoredAccount:${normalizeSponsoredAccount(owner.sponsoredAccount)})`;
  }
  if (owner.organization !== undefined) {
    return `(organization:${normalizeOrganization(owner.organization)})`;
  }
  throw new Error(
    "LinkedIn lead response owner requires a sponsored account or organization."
  );
}

function formatSubmittedAtTimeRange(
  range: ListLeadFormResponsesInput["submittedAtTimeRange"]
): string | undefined {
  if (range === undefined) {
    return undefined;
  }
  const entries = [
    range.start === undefined ? undefined : `start:${range.start}`,
    range.end === undefined ? undefined : `end:${range.end}`,
  ].filter((entry): entry is string => entry !== undefined);
  if (entries.length === 0) {
    throw new Error(
      "LinkedIn lead response submittedAtTimeRange requires start or end."
    );
  }
  for (const value of [range.start, range.end]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(
        "LinkedIn lead response submittedAtTimeRange values must be non-negative epoch milliseconds."
      );
    }
  }
  if (
    range.start !== undefined &&
    range.end !== undefined &&
    range.start > range.end
  ) {
    throw new Error(
      "LinkedIn lead response submittedAtTimeRange start must not exceed end."
    );
  }
  return `(${entries.join(",")})`;
}

function requireVersionedLeadGenFormUrn(value: string): string {
  const urn = value.trim();
  if (!/^urn:li:versionedLeadGenForm:\(.+\)$/u.test(urn) || /\s/u.test(urn)) {
    throw new Error(
      "LinkedIn versionedLeadGenFormUrn must be a versioned Lead Gen Form URN."
    );
  }
  return urn;
}

function normalizeShare(share: string): string {
  return share.startsWith("urn:li:") ? share : `urn:li:share:${share}`;
}

function normalizeTargetingFacet(facet: string): string {
  const value = facet.trim();
  if (!value) {
    throw new Error("LinkedIn targeting facet is required.");
  }
  return value.startsWith("urn:li:")
    ? value
    : `urn:li:adTargetingFacet:${value}`;
}

function formatTargetingLocale(
  locale: { country: string; language: string } | undefined
): string {
  const value = locale ?? { country: "US", language: "en" };
  return `(language:${value.language},country:${value.country})`;
}

function formatAudienceTargetingCriteria(
  criteria: GetLinkedInAudienceCountsInput["targetingCriteria"]
): string {
  if (!criteria?.include || !Array.isArray(criteria.include.and)) {
    throw new TypeError(
      "LinkedIn audience targeting criteria must include an and array."
    );
  }
  if (criteria.include.and.length === 0) {
    throw new Error(
      "LinkedIn audience targeting criteria must include at least one and group."
    );
  }

  const include = criteria.include.and
    .map(
      (group, index) =>
        `(or:(${formatAudienceTargetingFacets(group?.or, `include.and[${index}].or`)}))`
    )
    .join(",");
  const excludeEntries = criteria.exclude
    ? Object.keys(criteria.exclude.or ?? {})
    : [];
  const exclude = excludeEntries.length
    ? `,exclude:(or:(${formatAudienceTargetingFacets(criteria.exclude?.or, "exclude.or")}))`
    : "";
  return `(include:(and:List(${include}))${exclude})`;
}

function formatAudienceTargetingFacets(
  facets: Record<string, string[]> | undefined,
  field: string
): string {
  if (!facets || Array.isArray(facets) || typeof facets !== "object") {
    throw new TypeError(
      `LinkedIn audience targeting criteria ${field} must be an object.`
    );
  }
  const entries = Object.entries(facets);
  if (entries.length === 0) {
    throw new Error(
      `LinkedIn audience targeting criteria ${field} must not be empty.`
    );
  }

  return entries
    .map(([facet, values]) => {
      requireTargetingUrn(facet, "urn:li:adTargetingFacet:", `${field} facet`);
      if (!Array.isArray(values) || values.length === 0) {
        throw new Error(
          `LinkedIn audience targeting criteria ${field}.${facet} must contain at least one entity URN.`
        );
      }
      const encodedValues = values.map((value, index) => {
        requireTargetingUrn(value, "urn:li:", `${field}.${facet}[${index}]`);
        return encodeRfc3986(value);
      });
      return `${encodeRfc3986(facet)}:List(${encodedValues.join(",")})`;
    })
    .join(",");
}

function requireTargetingUrn(
  value: unknown,
  prefix: string,
  field: string
): asserts value is string {
  if (
    typeof value !== "string" ||
    !value.startsWith(prefix) ||
    value.length === prefix.length ||
    /\s/u.test(value)
  ) {
    throw new Error(
      `LinkedIn audience targeting criteria ${field} must be a ${prefix} URN without whitespace.`
    );
  }
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replaceAll(/[!'()*]/gu, (character) => {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) {
      throw new Error("Cannot encode an empty URI character.");
    }
    return `%${codePoint.toString(16).toUpperCase()}`;
  });
}

function encodeLinkedInQueryValue(value: string): string {
  return value
    .split(/(?<escape>%[0-9a-f]{2})/iu)
    .map((part) => {
      if (/^%[0-9a-f]{2}$/iu.test(part)) {
        return part.toUpperCase();
      }
      return part
        .split(/(?<urn>urn:li:[A-Za-z0-9_-]+:[A-Za-z0-9_.-]+)/gu)
        .map((fragment) =>
          fragment.startsWith("urn:li:")
            ? encodeRfc3986(fragment)
            : encodeURIComponent(fragment)
                .replaceAll("%28", "(")
                .replaceAll("%29", ")")
                .replaceAll("%2C", ",")
                .replaceAll("%3A", ":")
        )
        .join("");
    })
    .join("");
}

function normalizeSponsoredAccount(account: string): string {
  return account.startsWith("urn:li:")
    ? account
    : `urn:li:sponsoredAccount:${account}`;
}

function toUploadBytes(
  value: ArrayBuffer | ArrayBufferView
): Uint8Array<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.byteLength);
    bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return bytes;
  }
  return new Uint8Array(value);
}

async function sha256Hex(value: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", value);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const TARGETING_FACET_PREFIX = "urn:li:adTargetingFacet:";

function facetUrn(facet: string): string {
  return facet.startsWith(TARGETING_FACET_PREFIX)
    ? facet
    : `${TARGETING_FACET_PREFIX}${facet}`;
}

/**
 * Converts the legacy facet map to the versioned `targetingCriteria` shape
 * LinkedIn's campaign API takes; a versioned value passes through. Each legacy
 * facet becomes one `include.and` clause, and excluded facets merge into one
 * `exclude.or`.
 */
export function toCampaignTargetingCriteria(
  criteria: LinkedInCampaignTargetingCriteria | LinkedInTargetingCriteria
): LinkedInCampaignTargetingCriteria {
  if ("include" in criteria) {
    return criteria;
  }
  const clauses: { or: Record<string, string[]> }[] = [];
  for (const [facet, values] of Object.entries(
    criteria.includedTargetingFacets ?? {}
  )) {
    if (values.length > 0) {
      clauses.push({ or: { [facetUrn(facet)]: [...values] } });
    }
  }
  const excluded: [string, string[]][] = [];
  for (const [facet, values] of Object.entries(
    criteria.excludedTargetingFacets ?? {}
  )) {
    if (values.length > 0) {
      excluded.push([facetUrn(facet), [...values]]);
    }
  }
  return {
    ...(excluded.length > 0
      ? { exclude: { or: Object.fromEntries(excluded) } }
      : {}),
    include: { and: clauses },
  };
}

/**
 * The `start` of the next page a Rest.li collection names in `paging.links`.
 * LinkedIn may return fewer elements than `count` while more remain, so the
 * link, not the page length, says whether another page exists.
 */
function nextPageStart(paging: LinkedInPaging | undefined): number | undefined {
  for (const link of paging?.links ?? []) {
    if (!link || typeof link !== "object") {
      continue;
    }
    const { href, rel } = link as { href?: unknown; rel?: unknown };
    if (rel !== "next" || typeof href !== "string") {
      continue;
    }
    const start = Number(
      new URL(href, "https://api.linkedin.com").searchParams.get("start")
    );
    if (Number.isSafeInteger(start) && start >= 0) {
      return start;
    }
  }
  return undefined;
}

function numericId(urnOrId: string): string {
  return urnOrId.split(":").pop() ?? urnOrId;
}

/** Characters LinkedIn's "little text" format reserves in post commentary. */
const LITTLE_TEXT_RESERVED = /[\\|{}@[\]()<>#*_~]/gu;

/**
 * Escapes plain text for a post's `commentary`, which LinkedIn reads as
 * "little text": an unescaped reserved character can drop the text after it.
 */
export function escapeLinkedInLittleText(value: string): string {
  return value.replaceAll(
    LITTLE_TEXT_RESERVED,
    (character) => `\\${character}`
  );
}
