import { normalizeCustomerId } from "../core/index.js";
import { GoogleAdsInputError } from "../internal/input-error.js";
import {
  languageResource,
  resolveAdGroup,
  resolveGeoTarget,
} from "../resolvers/index.js";
import type { GoogleAdsServiceClient } from "../rest/index.js";

export interface KeywordIdea {
  keyword: string;
  avgMonthlySearches: number | null;
  competition: string;
  competitionIndex: number | null;
  lowBidCents: number | null;
  highBidCents: number | null;
  avgCpcCents: number | null;
  closeVariants: string[];
}
export interface KeywordHistoricalMetrics extends Omit<
  KeywordIdea,
  "closeVariants"
> {
  monthlyVolumes: { month: number; searches: number; year: number }[];
}
/**
 * Google Ads API v24 `KeywordForecastMetrics`. v24 dropped impressions,
 * click-through rate and conversion rate from the planless forecast; clicks
 * come only under Manual CPC or Maximize Clicks, and conversions only under
 * Maximize Conversions.
 */
export interface KeywordForecastMetrics {
  averageCpaCents: number | null;
  averageCpcCents: number | null;
  clicks: number | null;
  conversions: number | null;
  costCents: number | null;
}
export type KeywordMatchType = "BROAD" | "EXACT" | "PHRASE";
export interface ForecastKeywordInput {
  matchType?: KeywordMatchType;
  text: string;
}
export interface ForecastAdGroupInput {
  keywords: ForecastKeywordInput[];
}
/**
 * The campaign bidding a forecast assumes: v24's `CampaignBiddingStrategy`
 * oneof, in account currency units.
 */
export type ForecastBiddingStrategy =
  | {
      type: "MANUAL_CPC";
      maxCpcDollars: number;
      dailyBudgetDollars?: number;
    }
  | {
      type: "MAXIMIZE_CLICKS";
      dailyTargetSpendDollars: number;
      maxCpcCeilingDollars?: number;
    }
  | { type: "MAXIMIZE_CONVERSIONS"; dailyTargetSpendDollars: number };
export interface KeywordForecastInput {
  adGroups: ForecastAdGroupInput[];
  /** Defaults to Manual CPC at campaignMaxCpcDollars, or $1. */
  biddingStrategy?: ForecastBiddingStrategy;
  /** Manual CPC shorthand; refused together with biddingStrategy. */
  campaignMaxCpcDollars?: number;
  currencyCode?: string;
  customerId: string;
  endDate?: string;
  language?: string;
  location?: string;
  startDate?: string;
}
export interface AdGroupThemesResult {
  suggestions: {
    keywordText: string;
    suggestedAdGroup: string;
    suggestedCampaign: string;
    suggestedKeywordText: string;
    suggestedMatchType: string;
  }[];
  unusableAdGroups: { adGroup: string; campaign: string }[];
}

export async function getKeywordIdeas(
  client: GoogleAdsServiceClient,
  input: {
    customerId: string;
    keywords?: string[];
    url?: string;
    location?: string;
    language?: string;
    limit?: number;
  }
): Promise<KeywordIdea[]> {
  const keywords = normalizeKeywords(input.keywords);
  const url = input.url?.trim();
  if (!(keywords.length || url)) {
    throw new Error("Keyword ideas require keywords, a URL, or both.");
  }
  if (keywords.length > 20) {
    throw new Error("Keyword ideas accept at most 20 seed keywords.");
  }
  const limit = input.limit ?? 100;
  const body: Record<string, unknown> = await targeting(client, input);
  body.pageSize = limit;
  body.includeAdultKeywords = false;
  body.keywordPlanNetwork = "GOOGLE_SEARCH";
  if (keywords.length && url) {
    body.keywordAndUrlSeed = { keywords, url };
  } else if (keywords.length) {
    body.keywordSeed = { keywords };
  } else {
    body.urlSeed = { url };
  }
  const response = await client.request({
    body,
    path: `customers/${normalizeCustomerId(input.customerId)}:generateKeywordIdeas`,
  });
  // Google may return more ideas than pageSize asks for.
  return array(record(response.data).results)
    .slice(0, limit)
    .map(normalizeIdea);
}

export async function getKeywordHistoricalMetrics(
  client: GoogleAdsServiceClient,
  input: {
    customerId: string;
    keywords: string[];
    location?: string;
    language?: string;
  }
): Promise<KeywordHistoricalMetrics[]> {
  const keywords = normalizeKeywords(input.keywords);
  if (!keywords.length) {
    throw new Error("Historical metrics require at least one keyword.");
  }
  const body = {
    ...(await targeting(client, input)),
    includeAdultKeywords: false,
    keywordPlanNetwork: "GOOGLE_SEARCH",
    keywords,
  };
  const response = await client.request({
    body,
    path: `customers/${normalizeCustomerId(input.customerId)}:generateKeywordHistoricalMetrics`,
  });
  return array(record(response.data).results).map((value) => {
    const row = record(value);
    const metrics = record(row.keywordMetrics ?? row.keyword_metrics);
    return {
      ...normalizeMetrics(String(row.text ?? ""), metrics),
      monthlyVolumes: array(
        metrics.monthlySearchVolumes ?? metrics.monthly_search_volumes
      ).map((month) => {
        const item = record(month);
        return {
          month: calendarMonth(item.month),
          searches: number(item.monthlySearches ?? item.monthly_searches) ?? 0,
          year: number(item.year) ?? 0,
        };
      }),
    };
  });
}

export async function getAdGroupThemes(
  client: GoogleAdsServiceClient,
  input: { customerId: string; keywords: string[]; adGroups: string[] }
): Promise<AdGroupThemesResult> {
  if (!normalizeKeywords(input.keywords).length || !input.adGroups.length) {
    throw new Error("Themes require keywords and ad groups.");
  }
  const adGroups = await Promise.all(
    input.adGroups.map(async (value) => {
      if (!/^\d+$/u.test(value.trim())) {
        return value.trim();
      }
      const resource = await resolveAdGroup(client, {
        customerId: input.customerId,
        value,
      });
      return resource.resourceName;
    })
  );
  const response = await client.request({
    body: {
      adGroups,
      customerId: normalizeCustomerId(input.customerId),
      keywords: normalizeKeywords(input.keywords),
    },
    path: `customers/${normalizeCustomerId(input.customerId)}:generateAdGroupThemes`,
  });
  const data = record(response.data);
  return {
    suggestions: array(
      data.adGroupKeywordSuggestions ?? data.ad_group_keyword_suggestions
    ).map((value) => {
      const row = record(value);
      return {
        keywordText: String(row.keywordText ?? row.keyword_text ?? ""),
        suggestedAdGroup: String(
          row.suggestedAdGroup ?? row.suggested_ad_group ?? ""
        ),
        suggestedCampaign: String(
          row.suggestedCampaign ?? row.suggested_campaign ?? ""
        ),
        suggestedKeywordText: String(
          row.suggestedKeywordText ??
            row.suggested_keyword_text ??
            row.keywordText ??
            row.keyword_text ??
            ""
        ),
        suggestedMatchType: String(
          row.suggestedMatchType ?? row.suggested_match_type ?? "UNSPECIFIED"
        ),
      };
    }),
    unusableAdGroups: array(
      data.unusableAdGroups ?? data.unusable_ad_groups
    ).map((value) => {
      const row = record(value);
      return {
        adGroup: String(row.adGroup ?? row.ad_group ?? ""),
        campaign: String(row.campaign ?? ""),
      };
    }),
  };
}

/**
 * The v24 `GenerateKeywordForecastMetricsRequest` (#3163). v24 reshaped
 * `CampaignToForecast`: locations are `geoTargetConstants`, an ad group holds
 * plain `keywords`, and the campaign carries no network, negatives,
 * conversion rate or keyword and ad-group bids. Google refuses any of those
 * v23 fields with a 400 before the request reaches Google Ads, so this sends
 * only fields the v24 proto defines.
 *
 * @see https://developers.google.com/google-ads/api/reference/rpc/v24/GenerateKeywordForecastMetricsRequest
 */
export async function buildKeywordForecastRequest(
  client: GoogleAdsServiceClient,
  input: KeywordForecastInput
): Promise<Record<string, unknown>> {
  refuseRetiredForecastFields(input);
  if (!input.adGroups.length) {
    throw new GoogleAdsInputError(
      "Forecasting requires at least one ad group."
    );
  }
  const adGroups = input.adGroups.map(buildForecastAdGroup);
  const biddingStrategy = buildForecastBidding(input);
  const forecastPeriod = buildForecastPeriod(input.startDate, input.endDate);
  const language = languageResource(input.language ?? "en");
  const geo = await resolveGeoTarget(client, {
    customerId: input.customerId,
    value: input.location ?? "United States",
  });
  return {
    customerId: normalizeCustomerId(input.customerId),
    ...(input.currencyCode?.trim()
      ? { currencyCode: input.currencyCode.trim().toUpperCase() }
      : {}),
    ...(forecastPeriod ? { forecastPeriod } : {}),
    campaign: {
      adGroups,
      biddingStrategy,
      geoTargetConstants: [geo.resourceName],
      languageConstants: [language],
    },
  };
}

export async function getKeywordForecastMetrics(
  client: GoogleAdsServiceClient,
  input: KeywordForecastInput
): Promise<KeywordForecastMetrics> {
  const body = await buildKeywordForecastRequest(client, input);
  const response = await client.request({
    body,
    path: `customers/${normalizeCustomerId(input.customerId)}:generateKeywordForecastMetrics`,
  });
  const metrics = record(
    record(response.data).campaignForecastMetrics ??
      record(response.data).campaign_forecast_metrics
  );
  return {
    averageCpaCents: cents(
      metrics.averageCpaMicros ?? metrics.average_cpa_micros
    ),
    averageCpcCents: cents(
      metrics.averageCpcMicros ?? metrics.average_cpc_micros
    ),
    clicks: number(metrics.clicks),
    conversions: number(metrics.conversions),
    costCents: cents(metrics.costMicros ?? metrics.cost_micros),
  };
}

/**
 * v23 inputs v24 has no field for. Dropping one silently would forecast a
 * different campaign than the caller described, so each is refused by name.
 */
const RETIRED_FORECAST_FIELDS = {
  adGroup: ["maxCpcDollars", "negativeKeywords"],
  campaign: ["conversionRate", "negativeKeywords"],
  keyword: ["maxCpcDollars"],
} as const;

function refuseRetiredForecastFields(input: KeywordForecastInput) {
  const retired = (value: object, keys: readonly string[], where: string) => {
    const key = keys.find((name) => Object.hasOwn(value, name));
    if (key !== undefined) {
      throw new GoogleAdsInputError(
        `${where}${key}: Google Ads API v24 forecasts take no ${key}; remove it.`
      );
    }
  };
  retired(input, RETIRED_FORECAST_FIELDS.campaign, "");
  for (const adGroup of input.adGroups) {
    retired(adGroup, RETIRED_FORECAST_FIELDS.adGroup, "adGroups[].");
    for (const keyword of adGroup.keywords) {
      retired(
        keyword,
        RETIRED_FORECAST_FIELDS.keyword,
        "adGroups[].keywords[]."
      );
    }
  }
}

function buildForecastBidding(
  input: KeywordForecastInput
): Record<string, unknown> {
  const strategy = input.biddingStrategy;
  if (strategy && input.campaignMaxCpcDollars !== undefined) {
    throw new GoogleAdsInputError(
      "Set biddingStrategy or campaignMaxCpcDollars, not both."
    );
  }
  if (!strategy) {
    return {
      manualCpcBiddingStrategy: {
        maxCpcBidMicros: dollarsToMicros(input.campaignMaxCpcDollars ?? 1),
      },
    };
  }
  switch (strategy.type) {
    case "MANUAL_CPC": {
      return {
        manualCpcBiddingStrategy: {
          ...(strategy.dailyBudgetDollars === undefined
            ? {}
            : {
                dailyBudgetMicros: positiveMicros(strategy.dailyBudgetDollars),
              }),
          maxCpcBidMicros: dollarsToMicros(strategy.maxCpcDollars),
        },
      };
    }
    case "MAXIMIZE_CLICKS": {
      return {
        maximizeClicksBiddingStrategy: {
          dailyTargetSpendMicros: positiveMicros(
            strategy.dailyTargetSpendDollars
          ),
          ...(strategy.maxCpcCeilingDollars === undefined
            ? {}
            : {
                maxCpcBidCeilingMicros: dollarsToMicros(
                  strategy.maxCpcCeilingDollars
                ),
              }),
        },
      };
    }
    case "MAXIMIZE_CONVERSIONS": {
      return {
        maximizeConversionsBiddingStrategy: {
          dailyTargetSpendMicros: positiveMicros(
            strategy.dailyTargetSpendDollars
          ),
        },
      };
    }
    default: {
      throw new GoogleAdsInputError(
        "biddingStrategy.type must be MANUAL_CPC, MAXIMIZE_CLICKS or MAXIMIZE_CONVERSIONS."
      );
    }
  }
}

function buildForecastAdGroup(
  input: ForecastAdGroupInput
): Record<string, unknown> {
  const keywords = normalizeForecastKeywords(input.keywords);
  if (!keywords.length) {
    throw new GoogleAdsInputError(
      "Forecast ad groups require at least one keyword."
    );
  }
  return { keywords: keywords.map(toKeywordInfo) };
}
function normalizeForecastKeywords(
  values: ForecastKeywordInput[]
): ForecastKeywordInput[] {
  return values.flatMap((value) => {
    const normalized = {
      matchType: normalizeMatchType(value.matchType),
      text: value.text.trim(),
    };
    return normalized.text ? [normalized] : [];
  });
}
function normalizeMatchType(value?: string): KeywordMatchType {
  const normalized = (value ?? "BROAD").toUpperCase();
  if (
    !(
      normalized === "BROAD" ||
      normalized === "EXACT" ||
      normalized === "PHRASE"
    )
  ) {
    throw new GoogleAdsInputError(
      `Unsupported keyword match type: ${value}`,
      "Keyword matchType must be BROAD, EXACT or PHRASE."
    );
  }
  return normalized;
}
function toKeywordInfo(value: ForecastKeywordInput): Record<string, unknown> {
  return {
    matchType: normalizeMatchType(value.matchType),
    text: value.text.trim(),
  };
}
function dollarsToMicros(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new GoogleAdsInputError("CPC values must be non-negative numbers.");
  }
  return Math.round(value * 1_000_000);
}
function positiveMicros(value: number): number {
  // Google takes whole micros: an amount that rounds to zero is zero.
  const micros = Number.isFinite(value) ? Math.round(value * 1_000_000) : 0;
  if (micros <= 0) {
    throw new GoogleAdsInputError(
      "Daily budget and target spend must be greater than zero."
    );
  }
  return micros;
}
function buildForecastPeriod(
  startDate?: string,
  endDate?: string
): Record<string, string> | undefined {
  if (!(startDate || endDate)) {
    return undefined;
  }
  if (!(startDate && endDate)) {
    throw new GoogleAdsInputError(
      "Forecast date ranges require both startDate and endDate."
    );
  }
  const pattern = /^\d{4}-\d{2}-\d{2}$/u;
  if (!(pattern.test(startDate) && pattern.test(endDate))) {
    throw new GoogleAdsInputError("Forecast dates must use YYYY-MM-DD format.");
  }
  if (startDate > endDate) {
    throw new GoogleAdsInputError(
      "Forecast startDate must be on or before endDate."
    );
  }
  return { endDate, startDate };
}

async function targeting(
  client: GoogleAdsServiceClient,
  input: { customerId: string; location?: string; language?: string }
): Promise<Record<string, unknown>> {
  const geo = await resolveGeoTarget(client, {
    customerId: input.customerId,
    value: input.location ?? "United States",
  });
  return {
    geoTargetConstants: [geo.resourceName],
    historicalMetricsOptions: { includeAverageCpc: true },
    language: languageResource(input.language ?? "en"),
  };
}
function normalizeIdea(value: unknown): KeywordIdea {
  const row = record(value);
  return {
    ...normalizeMetrics(
      String(row.text ?? ""),
      record(row.keywordIdeaMetrics ?? row.keyword_idea_metrics)
    ),
    closeVariants: array(row.closeVariants ?? row.close_variants).map(String),
  };
}
function normalizeMetrics(keyword: string, metrics: Record<string, unknown>) {
  return {
    keyword,
    avgMonthlySearches: number(
      metrics.avgMonthlySearches ?? metrics.avg_monthly_searches
    ),
    competition: String(metrics.competition ?? "UNSPECIFIED"),
    competitionIndex: number(
      metrics.competitionIndex ?? metrics.competition_index
    ),
    lowBidCents: cents(
      metrics.lowTopOfPageBidMicros ?? metrics.low_top_of_page_bid_micros
    ),
    highBidCents: cents(
      metrics.highTopOfPageBidMicros ?? metrics.high_top_of_page_bid_micros
    ),
    avgCpcCents: cents(metrics.averageCpcMicros ?? metrics.average_cpc_micros),
  };
}
function normalizeKeywords(values?: string[]): string[] {
  return [
    ...new Set(
      (values ?? []).flatMap((value) => {
        const trimmed = value.trim();
        return trimmed ? [trimmed] : [];
      })
    ),
  ];
}
function cents(value: unknown): number | null {
  const parsed = number(value);
  return parsed === null ? null : parsed / 10_000;
}
const MONTH_OF_YEAR_ENUM = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
] as const;

/**
 * #2233: the REST API returns `MonthOfYear` as an enum name ("SEPTEMBER"),
 * not a number, so a numeric parse recorded every month as 0. Returns 1-12,
 * or 0 when the provider sends UNSPECIFIED/UNKNOWN. The numeric proto form
 * numbers JANUARY as 2 because 0 and 1 are UNSPECIFIED and UNKNOWN.
 */
function calendarMonth(value: unknown): number {
  const index = MONTH_OF_YEAR_ENUM.indexOf(
    String(value).toUpperCase() as (typeof MONTH_OF_YEAR_ENUM)[number]
  );
  if (index !== -1) {
    return index + 1;
  }
  const parsed = number(value);
  return parsed !== null &&
    Number.isInteger(parsed) &&
    parsed >= 2 &&
    parsed <= 13
    ? parsed - 1
    : 0;
}

function number(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
