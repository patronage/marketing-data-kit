export interface TikTokApiResponse<T> {
  code: number;
  data?: T;
  message: string;
  request_id?: string;
}

export type TikTokApiErrorBody = TikTokApiResponse<unknown>;

/**
 * Wire payload for exchanging an authorization code for a long-term access
 * token. The connector intentionally does not read credentials from env.
 * @see https://raw.githubusercontent.com/tiktok/tiktok-business-api-sdk/f809c396520df2d7b201a9ccc5378d822b728ed3/js_sdk/docs/AuthenticationApi.md
 * @see https://raw.githubusercontent.com/tiktok/tiktok-business-api-sdk/f809c396520df2d7b201a9ccc5378d822b728ed3/js_sdk/docs/Oauth2AccessTokenBody.md
 */
export interface TikTokAccessTokenRequest {
  app_id: string;
  auth_code: string;
  return_advertiser_ids?: boolean;
  secret: string;
}

export interface TikTokAccessTokenResult {
  access_token: string;
  advertiser_ids: string[];
  scope: number[];
}

export type TikTokAccessTokenResponse =
  TikTokApiResponse<TikTokAccessTokenResult>;

export interface TikTokAuthorizedAdvertiser {
  advertiser_id: string;
  advertiser_name: string;
}

export interface TikTokAdvertiserInfo {
  advertiser_id: string;
  name: string;
}

export interface TikTokTargetingLanguage {
  code: string;
  name: string;
}

export type TikTokInterestCategoryVersion = 1 | 2;

export type TikTokInterestCategoryLanguage =
  | "ar"
  | "de"
  | "en"
  | "es"
  | "fr"
  | "id"
  | "it"
  | "ja"
  | "ko"
  | "ms"
  | "pt"
  | "ru"
  | "th"
  | "tr"
  | "vi"
  | "zh";

export const TIKTOK_SPECIAL_INDUSTRIES = [
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
] as const;
export type TikTokSpecialIndustry = (typeof TIKTOK_SPECIAL_INDUSTRIES)[number];

export const TIKTOK_PLACEMENTS = [
  "PLACEMENT_TIKTOK",
  "PLACEMENT_PANGLE",
  "PLACEMENT_GLOBAL_APP_BUNDLE",
  "PLACEMENT_TOPBUZZ",
  "PLACEMENT_HELO",
] as const;
export type TikTokPlacement = (typeof TIKTOK_PLACEMENTS)[number];

export interface TikTokInterestCategory {
  interest_category_id: string;
  interest_category_name: string;
  level: number;
  placements: TikTokPlacement[];
  special_industries: TikTokSpecialIndustry[];
  sub_category_ids: string[];
}

export interface TikTokIdentityCreationResult {
  identity_id: string;
}

export const TIKTOK_IDENTITY_TYPES = [
  "CUSTOMIZED_USER",
  "AUTH_CODE",
  "TT_USER",
  "BC_AUTH_TT",
] as const;
export type TikTokIdentityType = (typeof TIKTOK_IDENTITY_TYPES)[number];

export interface TikTokIdentity {
  display_name: string;
  identity_id: string;
  identity_type: TikTokIdentityType;
  profile_image: string;
}

export interface TikTokIdentityListResult {
  identities: TikTokIdentity[];
  pageInfo: TikTokPageInfo;
}

export type TikTokAdFormat =
  | "CAROUSEL_ADS"
  | "CATALOG_CAROUSEL"
  | "LIVE_CONTENT"
  | "SINGLE_IMAGE"
  | "SINGLE_VIDEO";

export type TikTokSparkPullCallToAction = "LEARN_MORE";

export interface TikTokAdCreationResult {
  ad_ids: string[];
}

export const TIKTOK_CREATIVE_PORTFOLIO_TYPES = [
  "CARD",
  "WEB_INFO_CARD",
  "DOWNLOAD_CARD",
  "INVENTORY_CARD",
  "PRODUCT_CARD",
  "PRODUCT_TILE",
  "COUNTDOWN_STICKER",
  "REMINDER_COUNTDOWN_STICKER",
  "LIVE_REMINDER_COUNTDOWN_STICKER",
  "GIFTCODE_STICKER",
  "PREMIUM_BADGE",
  "GESTURE",
  "SUPER_LIKE",
] as const;
export type TikTokCreativePortfolioType =
  (typeof TIKTOK_CREATIVE_PORTFOLIO_TYPES)[number];
export type TikTokCreativePortfolioFilterType = Exclude<
  TikTokCreativePortfolioType,
  "PRODUCT_CARD" | "PRODUCT_TILE"
>;

export interface TikTokCreativePortfolio {
  creative_portfolio_id: string;
  creative_portfolio_preview_url: string;
  creative_portfolio_type: TikTokCreativePortfolioType;
}

export interface TikTokCreativePortfolioListResult {
  pageInfo: TikTokPageInfo;
  portfolios: TikTokCreativePortfolio[];
}

export type TikTokCustomAudienceCalculateType =
  | "EMAIL_SHA256"
  | "FIRST_MD5"
  | "FIRST_SHA256"
  | "GAID_MD5"
  | "GAID_SHA256"
  | "IDFA_MD5"
  | "IDFA_SHA256"
  | "MULTIPLE_TYPES"
  | "PHONE_SHA256";

export interface TikTokCustomAudienceCreationResult {
  custom_audience_id: string;
}

export interface TikTokCustomAudienceFileUploadResult {
  file_path: string;
}

export type TikTokLookalikeMobileOs = "ALL" | "ANDROID" | "IOS";

export type TikTokLookalikeAudienceSize = "BALANCED" | "BROAD" | "NARROW";

export type TikTokLookalikePlacement =
  | "Pangle"
  | "TikTok"
  | "TopBuzz & BuzzVideo";

export type TikTokLookalikeLocationId =
  | "AE"
  | "AU"
  | "AZ"
  | "BG"
  | "BO"
  | "CA"
  | "CY"
  | "DE"
  | "DZ"
  | "EE"
  | "EG"
  | "ES"
  | "FR"
  | "GB"
  | "HR"
  | "ID"
  | "IL"
  | "IN"
  | "IT"
  | "JP"
  | "KE"
  | "KR"
  | "LK"
  | "LT"
  | "LV"
  | "MY"
  | "PL"
  | "PR"
  | "PY"
  | "RS"
  | "RU"
  | "SA"
  | "SI"
  | "SK"
  | "TH"
  | "TR"
  | "TW"
  | "US"
  | "VN";

export const TIKTOK_CAMPAIGN_OPERATION_STATUSES = [
  "DELETE",
  "DISABLE",
  "ENABLE",
] as const;
export type TikTokCampaignOperationStatus =
  (typeof TIKTOK_CAMPAIGN_OPERATION_STATUSES)[number];

export type TikTokCreateOperationStatus = "DISABLE" | "ENABLE";

export type TikTokCampaignObjectiveType =
  | "APP_PROMOTION"
  | "ENGAGEMENT"
  | "LEAD_GENERATION"
  | "PRODUCT_SALES"
  | "REACH"
  | "RF_REACH"
  | "TRAFFIC"
  | "VIDEO_VIEWS"
  | "WEB_CONVERSIONS";

export type TikTokCampaignBudgetMode =
  | "BUDGET_MODE_DAY"
  | "BUDGET_MODE_DYNAMIC_DAILY_BUDGET"
  | "BUDGET_MODE_INFINITE"
  | "BUDGET_MODE_TOTAL";

export interface TikTokCampaignCreationResult {
  campaign_id: string;
}

export interface TikTokCampaign {
  advertiser_id: string;
  campaign_id: string;
  campaign_name: string;
}

export interface TikTokCampaignListResult {
  campaigns: TikTokCampaign[];
  pageInfo: TikTokPageInfo;
}

export const TIKTOK_POSTBACK_WINDOW_MODES = [
  "POSTBACK_WINDOW_MODE1",
  "POSTBACK_WINDOW_MODE2",
  "POSTBACK_WINDOW_MODE3",
] as const;
export type TikTokPostbackWindowMode =
  (typeof TIKTOK_POSTBACK_WINDOW_MODES)[number];

export interface TikTokCampaignStatus {
  campaign_id: string;
  postback_window_mode?: TikTokPostbackWindowMode;
  status?: TikTokCampaignOperationStatus;
}

export interface TikTokCampaignStatusUpdateResult {
  campaign_ids: string[];
  campaign_list?: TikTokCampaignStatus[];
  status?: TikTokCampaignOperationStatus;
}

export type TikTokWebEventContentType = "product" | "product_group";

export type TikTokWebEventCustomerType = "new" | "returning";

export interface TikTokWebEventUser {
  /** Pre-normalized and SHA-256 hashed. */
  email?: string;
  /** Pre-normalized and SHA-256 hashed. */
  external_id?: string | string[];
  ip?: string;
  /** E.164-normalized, then SHA-256 hashed. */
  phone?: string | string[];
  ttclid?: string;
  ttp?: string;
  user_agent?: string;
}

export interface TikTokWebEventPage {
  referrer?: string;
  url: string;
}

export interface TikTokWebEventContent {
  brand?: string;
  content_category?: string;
  content_id?: string;
  content_name?: string;
  price?: number;
}

export interface TikTokWebEventProperties {
  content_ids?: string[];
  content_type?: TikTokWebEventContentType;
  contents?: TikTokWebEventContent[];
  currency?: string;
  customer_type?: TikTokWebEventCustomerType;
  description?: string;
  num_items?: number;
  order_id?: string;
  search_string?: string;
  shop_id?: string;
  value?: number;
}

export interface TikTokWebEvent {
  event: string;
  event_id?: string;
  event_time: number;
  limited_data_use?: boolean;
  page: TikTokWebEventPage;
  properties?: TikTokWebEventProperties;
  user?: TikTokWebEventUser;
}

export type TikTokBasicReportDataLevel =
  | "AUCTION_AD"
  | "AUCTION_ADGROUP"
  | "AUCTION_ADVERTISER"
  | "AUCTION_CAMPAIGN";

export type TikTokBasicReportDimension =
  | "ad_id"
  | "ad_id_v2"
  | "ad_type"
  | "adgroup_id"
  | "advertiser_id"
  | "campaign_id"
  | "component_name"
  | "country_code"
  | "custom_event_type"
  | "event_source_id"
  | "image_id"
  | "match_type"
  | "minis_id"
  | "page_id"
  | "post_id"
  | "room_id"
  | "search_keyword"
  | "search_terms"
  | "stat_time_day"
  | "stat_time_hour"
  | "video_material_id";

export type TikTokBasicReportMetric =
  | "billed_cost"
  | "cash_spend"
  | "clicks"
  | "conversion"
  | "conversion_rate"
  | "conversion_rate_v2"
  | "cost_per_1000_reached"
  | "cost_per_conversion"
  | "cost_per_result"
  | "cost_per_secondary_goal_result"
  | "cpc"
  | "cpm"
  | "ctr"
  | "frequency"
  | "gross_impressions"
  | "impressions"
  | "reach"
  | "real_time_conversion"
  | "real_time_conversion_rate"
  | "real_time_conversion_rate_v2"
  | "real_time_cost_per_conversion"
  | "real_time_cost_per_result"
  | "real_time_result"
  | "real_time_result_rate"
  | "result"
  | "result_rate"
  | "secondary_goal_result"
  | "secondary_goal_result_rate"
  | "spend"
  | "voucher_spend";

export type TikTokReportFilterType =
  | "BETWEEN"
  | "CONTAIN_ANY_OF"
  | "GREATER_EQUAL"
  | "GREATER_THAN"
  | "IN"
  | "LOWER_EQUAL"
  | "LOWER_THAN"
  | "MATCH"
  | "NOT_IN";

export type TikTokReportOrderType = "ASC" | "DESC";

export interface TikTokReportFilter {
  fieldName: string;
  filterType: TikTokReportFilterType;
  filterValue: string;
}

export interface TikTokReportRow {
  dimensions: Record<string, string>;
  metrics: Record<string, string>;
}

export interface TikTokBasicReportResult {
  list: TikTokReportRow[];
  pageInfo: TikTokPageInfo;
  totalMetrics?: Record<string, string>;
}

export interface TikTokPixel {
  pixel_code: string;
  pixel_id: string;
  pixel_name: string;
  settings?: Record<string, unknown>;
}

export interface TikTokPageInfo {
  page: number;
  page_size: number;
  total_number: number;
  total_page: number;
}

export interface TikTokPixelListResult {
  pageInfo: TikTokPageInfo;
  pixels: TikTokPixel[];
}
