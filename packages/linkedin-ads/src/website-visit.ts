import {
  parseLinkTracking,
  resolveUtmParameters,
  tagDestinationUrl,
} from "@patronage/connector-lifecycle";
import type { LinkTracking } from "@patronage/connector-lifecycle";

import { LinkedInActivationError } from "./internal/linkedin-activation-error.js";
import type { LinkedInActivationStep } from "./internal/linkedin-activation-error.js";
import type { LinkedInAdsClient } from "./internal/linkedin-ads-client.js";
import {
  LINKEDIN_CALL_TO_ACTION_LABELS,
  LINKEDIN_POLITICAL_INTENTS,
} from "./internal/types.js";
import type {
  CreateLinkedInCampaignGroupInput,
  CreateLinkedInCampaignInput,
  LinkedInCallToActionLabel,
  LinkedInCampaignTargetingCriteria,
  LinkedInPoliticalIntent,
} from "./internal/types.js";

/** LinkedIn serves at most 15 active creatives in one campaign. */
export const LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN = 15;
/**
 * LinkedIn's minimum daily budget for a Sponsored Content campaign, in USD.
 * LinkedIn sets the minimum for other currencies itself and refuses a lower
 * budget when the draft is created.
 */
export const LINKEDIN_MIN_DAILY_BUDGET_USD = 10;
/** LinkedIn's single-image ad limits, in characters. */
export const LINKEDIN_SINGLE_IMAGE_INTRO_TEXT_MAX = 600;
export const LINKEDIN_SINGLE_IMAGE_HEADLINE_MAX = 200;

/**
 * The objectives a single-image Sponsored Content ad that links to a landing
 * page can serve. Lead generation needs a lead form (the brief deploy), and
 * video views and job applicants need other creatives, so they are not here.
 */
export const LINKEDIN_LINK_AD_OBJECTIVES = [
  "BRAND_AWARENESS",
  "ENGAGEMENT",
  "WEBSITE_CONVERSION",
  "WEBSITE_VISIT",
] as const;
export type LinkedInLinkAdObjective =
  (typeof LINKEDIN_LINK_AD_OBJECTIVES)[number];

/**
 * The currencies the connector writes campaign amounts in, each with two
 * decimal places. A campaign's currency must be its ad account's; LinkedIn
 * refuses a draft in any other.
 */
const LINKEDIN_CAMPAIGN_CURRENCIES = [
  "AUD",
  "CAD",
  "EUR",
  "GBP",
  "NZD",
  "USD",
] as const;
export type LinkedInCampaignCurrency =
  (typeof LINKEDIN_CAMPAIGN_CURRENCIES)[number];

const LOCATION_FACETS = new Set([
  "urn:li:adTargetingFacet:locations",
  "urn:li:adTargetingFacet:profileLocations",
]);
const AD_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const CENTS_PATTERN = /^\d+(?:\.\d{1,2})?$/u;
const ORGANIZATION_URN_PATTERN = /^urn:li:organization:\d+$/u;
const COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const LANGUAGE_PATTERN = /^[a-z]{2}$/u;

export interface LinkedInWebsiteVisitAd {
  callToAction: LinkedInCallToActionLabel;
  headline: string;
  /** Unique within the campaign; names the creative and its receipt steps. */
  id: string;
  /** An image reference the deploy's `resolveImage` turns into bytes. */
  image: string;
  introText: string;
  landingPageUrl: string;
  /** The creative name in Campaign Manager; defaults to the ad ID. */
  name?: string;
}

/**
 * A single-image Sponsored Content campaign whose ads link to a landing page.
 * The website-visit name is historical: the objective, currency, locale and
 * bid type are inputs. Bidding is always manual, with an explicit bid as the
 * cap, so activation can bound what the campaign spends.
 */
export interface LinkedInWebsiteVisitCampaignSpec {
  ads: LinkedInWebsiteVisitAd[];
  campaignGroupName: string;
  campaignName: string;
  /**
   * The currency of the daily budget and the bid, which must be the ad
   * account's. Defaults to USD.
   */
  currencyCode?: LinkedInCampaignCurrency;
  /** Daily budget, in `currencyCode`. */
  dailyBudget: number;
  /** The audience's country and language. Defaults to US English. */
  locale?: { country: string; language: string };
  /**
   * Manual cost-per-click bid, in `currencyCode`: the most LinkedIn may
   * charge for one click. Give exactly one of `maxCpc` and `maxCpm`.
   */
  maxCpc?: number;
  /**
   * Manual cost-per-1,000-impressions bid, in `currencyCode`. Brand
   * awareness campaigns bid only this way.
   */
  maxCpm?: number;
  /** Defaults to WEBSITE_VISIT. */
  objectiveType?: LinkedInLinkAdObjective;
  /** The company Page that authors the ads. */
  organizationUrn: string;
  politicalIntent: LinkedInPoliticalIntent;
  runSchedule?: { end?: number; start: number };
  /** DRAFT (the default) or PAUSED; activation is a separate, explicit step. */
  status?: "DRAFT" | "PAUSED";
  targetingCriteria: LinkedInCampaignTargetingCriteria;
  /** See `tagLinkedInWebsiteVisitAds`; unset tags by default. */
  tracking?: LinkTracking;
}

export interface LinkedInWebsiteVisitPlanAd extends LinkedInWebsiteVisitAd {
  name: string;
}

export interface LinkedInWebsiteVisitPlan {
  ads: LinkedInWebsiteVisitPlanAd[];
  campaign: Omit<CreateLinkedInCampaignInput, "campaignGroup">;
  campaignGroup: CreateLinkedInCampaignGroupInput;
  organizationUrn: string;
}

export interface LinkedInWebsiteVisitPlanLimits {
  /** Refuse a plan whose daily budget exceeds this, in the plan's currency. */
  maxDailyBudget?: number;
  /** Refuse a plan whose bid exceeds this, in the plan's currency. */
  maxCpc?: number;
}

/**
 * Builds a single-image Sponsored Content campaign: manual CPC or CPM bidding
 * with an explicit bid, a daily budget, and every object created DRAFT unless
 * the spec asks for PAUSED.
 */
export function buildLinkedInWebsiteVisitPlan(
  spec: LinkedInWebsiteVisitCampaignSpec,
  limits: LinkedInWebsiteVisitPlanLimits = {}
): LinkedInWebsiteVisitPlan {
  const status = spec.status ?? "DRAFT";
  if (status !== "DRAFT" && status !== "PAUSED") {
    throw new Error(
      "LinkedIn website-visit deploys create DRAFT or PAUSED campaigns only; activate them separately."
    );
  }
  requireText(spec.campaignGroupName, "campaignGroupName", 255);
  requireText(spec.campaignName, "campaignName", 255);
  if (!ORGANIZATION_URN_PATTERN.test(spec.organizationUrn.trim())) {
    throw new Error("organizationUrn must look like urn:li:organization:<id>.");
  }
  requireOneOf(
    spec.politicalIntent,
    LINKEDIN_POLITICAL_INTENTS,
    "politicalIntent"
  );
  const objectiveType = requireOneOf(
    spec.objectiveType ?? "WEBSITE_VISIT",
    LINKEDIN_LINK_AD_OBJECTIVES,
    "objectiveType"
  );
  const { bid, currency, dailyBudget } = planSpend(spec, objectiveType, limits);
  const locale = planLocale(spec.locale);
  assertLocationTargeting(spec.targetingCriteria);
  const ads = tagLinkedInWebsiteVisitAds(
    validateAds(spec.ads),
    spec.campaignName.trim(),
    spec.tracking
  );
  return {
    ads,
    campaign: {
      audienceExpansionEnabled: false,
      costType: bid.costType,
      creativeSelection: "OPTIMIZED",
      dailyBudget: { amount: String(dailyBudget), currencyCode: currency },
      locale,
      name: spec.campaignName.trim(),
      objectiveType,
      offsiteDeliveryEnabled: false,
      // NONE is LinkedIn's manual bidding: unitCost is the maximum bid.
      optimizationTargetType: "NONE",
      politicalIntent: spec.politicalIntent,
      ...(spec.runSchedule ? { runSchedule: spec.runSchedule } : {}),
      status,
      targetingCriteria: spec.targetingCriteria,
      type: "SPONSORED_UPDATES",
      unitCost: { amount: String(bid.amount), currencyCode: currency },
    },
    campaignGroup: {
      name: spec.campaignGroupName.trim(),
      ...(spec.runSchedule ? { runSchedule: spec.runSchedule } : {}),
      status: "DRAFT",
    },
    organizationUrn: spec.organizationUrn.trim(),
  };
}

function requireOneOf<T extends string>(
  value: string,
  allowed: readonly T[],
  field: string
): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) {
    throw new Error(`${field} must be one of ${allowed.join(", ")}.`);
  }
  return found;
}

/**
 * The campaign's currency, daily budget and manual bid, checked against
 * LinkedIn's USD minimum and the caller's limits, which are in the same
 * currency.
 */
function planSpend(
  spec: LinkedInWebsiteVisitCampaignSpec,
  objectiveType: LinkedInLinkAdObjective,
  limits: LinkedInWebsiteVisitPlanLimits
): {
  bid: ReturnType<typeof manualBid>;
  currency: LinkedInCampaignCurrency;
  dailyBudget: number;
} {
  const currency = requireOneOf(
    spec.currencyCode ?? "USD",
    LINKEDIN_CAMPAIGN_CURRENCIES,
    "currencyCode"
  );
  const dailyBudget = requireAmount(spec.dailyBudget, "dailyBudget", currency);
  if (currency === "USD" && dailyBudget < LINKEDIN_MIN_DAILY_BUDGET_USD) {
    throw new Error(
      `dailyBudget must be at least ${LINKEDIN_MIN_DAILY_BUDGET_USD} USD, LinkedIn's minimum.`
    );
  }
  if (dailyBudget <= 0) {
    throw new Error("dailyBudget must be above 0.");
  }
  if (
    limits.maxDailyBudget !== undefined &&
    dailyBudget > limits.maxDailyBudget
  ) {
    throw new Error(
      `dailyBudget ${dailyBudget} ${currency} exceeds the ${limits.maxDailyBudget} ${currency} limit.`
    );
  }
  const bid = manualBid(spec, objectiveType, currency);
  if (bid.amount <= 0 || bid.amount > dailyBudget) {
    throw new Error(
      `${bid.field} must be above 0 and at most the daily budget.`
    );
  }
  if (limits.maxCpc !== undefined && bid.amount > limits.maxCpc) {
    throw new Error(
      `${bid.field} ${bid.amount} ${currency} exceeds the ${limits.maxCpc} ${currency} limit.`
    );
  }
  return { bid, currency, dailyBudget };
}

function planLocale(locale: LinkedInWebsiteVisitCampaignSpec["locale"]): {
  country: string;
  language: string;
} {
  const { country, language } = locale ?? { country: "US", language: "en" };
  if (!COUNTRY_PATTERN.test(country) || !LANGUAGE_PATTERN.test(language)) {
    throw new Error(
      'locale must be a two-letter country and language, like { "country": "CA", "language": "fr" }.'
    );
  }
  return { country, language };
}

/**
 * Checks a campaign's single-image ads and fills in each creative name.
 * Shared by a full deploy and by adding ads to an existing campaign.
 */
export function validateLinkedInWebsiteVisitAds(
  ads: LinkedInWebsiteVisitAd[]
): LinkedInWebsiteVisitPlanAd[] {
  return validateAds(ads);
}

/**
 * Appends UTM parameters to each ad's landing page URL: source linkedin,
 * medium paid_social, the campaign name, and the creative name as content,
 * unless `tracking` overrides them or is false. A key the URL already
 * carries keeps its value. LinkedIn serves the URL as written, so the
 * planned URL is the one people land on. LinkedIn's campaign-level tracking
 * parameters (adTrackingParameters) are a separate write this flow does not
 * make yet.
 */
export function tagLinkedInWebsiteVisitAds(
  ads: LinkedInWebsiteVisitPlanAd[],
  campaignName: string,
  tracking: LinkTracking | undefined
): LinkedInWebsiteVisitPlanAd[] {
  // A spec read from a file reaches here unchecked.
  const checked = parseLinkTracking(tracking, "tracking");
  return ads.map((ad) => ({
    ...ad,
    landingPageUrl: tagDestinationUrl(
      ad.landingPageUrl,
      resolveUtmParameters({
        campaign: campaignName,
        content: ad.name,
        platform: "linkedin",
        tracking: checked,
      })
    ),
  }));
}

/** Checks a company Page URN and returns it trimmed. */
export function requireLinkedInOrganizationUrn(value: string): string {
  const urn = value.trim();
  if (!ORGANIZATION_URN_PATTERN.test(urn)) {
    throw new Error("organizationUrn must look like urn:li:organization:<id>.");
  }
  return urn;
}

function validateAds(
  ads: LinkedInWebsiteVisitAd[]
): LinkedInWebsiteVisitPlanAd[] {
  if (ads.length === 0) {
    throw new Error("A LinkedIn website-visit campaign needs at least one ad.");
  }
  if (ads.length > LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN) {
    throw new Error(
      `A LinkedIn campaign serves at most ${LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN} creatives; the plan has ${ads.length}.`
    );
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  return ads.map((ad) => {
    if (!AD_ID_PATTERN.test(ad.id) || ids.has(ad.id)) {
      throw new Error(
        `LinkedIn ad ID "${ad.id}" must be unique and use [A-Za-z0-9._-].`
      );
    }
    ids.add(ad.id);
    const name = (ad.name ?? ad.id).trim();
    requireText(name, `ads.${ad.id}.name`, 255);
    if (names.has(name)) {
      throw new Error(`LinkedIn creative name "${name}" is used twice.`);
    }
    names.add(name);
    if (
      !(LINKEDIN_CALL_TO_ACTION_LABELS as readonly string[]).includes(
        ad.callToAction
      )
    ) {
      throw new Error(
        `ads.${ad.id}.callToAction "${ad.callToAction}" is not a LinkedIn label.`
      );
    }
    requireText(
      ad.introText,
      `ads.${ad.id}.introText`,
      LINKEDIN_SINGLE_IMAGE_INTRO_TEXT_MAX
    );
    requireText(
      ad.headline,
      `ads.${ad.id}.headline`,
      LINKEDIN_SINGLE_IMAGE_HEADLINE_MAX
    );
    requireText(ad.image, `ads.${ad.id}.image`, 2048);
    requireHttpsUrl(ad.landingPageUrl, `ads.${ad.id}.landingPageUrl`);
    return {
      ...ad,
      headline: ad.headline.trim(),
      introText: ad.introText.trim(),
      name,
    };
  });
}

function assertLocationTargeting(
  criteria: LinkedInCampaignTargetingCriteria
): void {
  const hasLocation = criteria.include.and.some((clause) =>
    Object.entries(clause.or).some(
      ([facet, values]) => LOCATION_FACETS.has(facet) && values.length > 0
    )
  );
  if (!hasLocation) {
    throw new Error("LinkedIn targeting must include a location facet.");
  }
}

function requireText(value: string, field: string, max: number): void {
  const { length } = value.trim();
  if (length === 0 || length > max) {
    throw new Error(`${field} must be 1 to ${max} characters.`);
  }
}

function requireHttpsUrl(value: string, field: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} must be an https URL.`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`${field} must be an https URL.`);
  }
}

function requireAmount(value: number, field: string, currency: string): number {
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    !CENTS_PATTERN.test(String(value))
  ) {
    throw new Error(
      `${field} must be a nonnegative ${currency} amount with at most two decimals.`
    );
  }
  return value;
}

/**
 * The campaign's manual bid: exactly one of `maxCpc` and `maxCpm`. Brand
 * awareness campaigns are charged per impression, so they need `maxCpm`.
 */
function manualBid(
  spec: Pick<LinkedInWebsiteVisitCampaignSpec, "maxCpc" | "maxCpm">,
  objectiveType: string,
  currency: string
): { amount: number; costType: "CPC" | "CPM"; field: "maxCpc" | "maxCpm" } {
  if ((spec.maxCpc === undefined) === (spec.maxCpm === undefined)) {
    throw new Error(
      "Give exactly one manual bid: maxCpc (per click) or maxCpm (per 1,000 impressions)."
    );
  }
  if (spec.maxCpm !== undefined) {
    return {
      amount: requireAmount(spec.maxCpm, "maxCpm", currency),
      costType: "CPM",
      field: "maxCpm",
    };
  }
  if (objectiveType === "BRAND_AWARENESS") {
    throw new Error(
      "BRAND_AWARENESS campaigns are charged per impression; give maxCpm instead of maxCpc."
    );
  }
  return {
    amount: requireAmount(spec.maxCpc ?? Number.NaN, "maxCpc", currency),
    costType: "CPC",
    field: "maxCpc",
  };
}

export interface LinkedInActivationLimits {
  /**
   * The currency the limits are in, which the campaign's budget and bid must
   * be in too. Defaults to USD.
   */
  currencyCode?: string;
  /** Refuse activation when the campaign's daily budget exceeds this. */
  maxDailyBudget: number;
  /** Refuse activation when the campaign's bid exceeds this. */
  maxCpc?: number;
}

export interface LinkedInActivationResult {
  campaign: string;
  campaignGroup: string;
  /** The writes this run made, in order; a write LinkedIn already showed done is skipped. */
  completedSteps: LinkedInActivationStep[];
  creatives: string[];
  /** The new start dates, in ms, of a group or campaign whose start had passed. */
  startsMoved: { campaign?: number; campaignGroup?: number };
}

const ACTIVATABLE_STATUSES = new Set(["ACTIVE", "DRAFT", "PAUSED"]);
const ALL_CAMPAIGN_STATUSES = [
  "ACTIVE",
  "ARCHIVED",
  "CANCELED",
  "COMPLETED",
  "DRAFT",
  "PAUSED",
];
const CAMPAIGN_URN_PREFIX = /^urn:li:sponsoredCampaign:/u;
const CREATIVE_URN_PREFIX = /^urn:li:sponsoredCreative:/u;
/** The most listing pages read before a listing is treated as unreadable. */
const MAX_LISTING_PAGES = 50;

type LinkedInCampaignRead = Awaited<
  ReturnType<LinkedInAdsClient["getCampaign"]>
>;
type LinkedInCreativeRead = Awaited<
  ReturnType<LinkedInAdsClient["listCreatives"]>
>["creatives"][number];

/** Every creative in a campaign, following LinkedIn's page cursor. */
export async function listAllLinkedInCreatives(
  client: LinkedInAdsClient,
  campaignId: string
): Promise<LinkedInCreativeRead[]> {
  const found: LinkedInCreativeRead[] = [];
  let pageToken: string | undefined;
  for (let pages = 0; pages < MAX_LISTING_PAGES; pages += 1) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- pages follow LinkedIn's cursor in order.
    const page = await client.listCreatives({
      campaignId,
      count: 100,
      ...(pageToken ? { pageToken } : {}),
    });
    found.push(...page.creatives);
    pageToken = page.nextPageToken;
    if (!pageToken) {
      return found;
    }
  }
  throw new Error(
    `LinkedIn creative listing for campaign ${campaignId} did not end.`
  );
}

/**
 * Why turning on this campaign's group would also turn on other campaigns, or
 * null when it would not. Activating a group restarts every ACTIVE-status
 * campaign in it, whose spend the activation never checked, so a group that
 * is not already ACTIVE may be turned on only when this campaign is its only
 * campaign.
 */
export async function linkedInGroupActivationRefusal(input: {
  campaign: LinkedInCampaignRead;
  client: LinkedInAdsClient;
}): Promise<string | null> {
  const { campaign, client } = input;
  if (!campaign.campaignGroup) {
    return `LinkedIn campaign ${campaign.id} names no campaign group.`;
  }
  const group = await client.getCampaignGroup(campaign.campaignGroup);
  if (group.status === "ACTIVE") {
    return null;
  }
  let pageToken: string | undefined;
  for (let pages = 0; pages < MAX_LISTING_PAGES; pages += 1) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- pages follow LinkedIn's cursor in order.
    const page = await client.listCampaigns({
      campaignGroups: [campaign.campaignGroup],
      count: 100,
      ...(pageToken ? { pageToken } : {}),
      statuses: ALL_CAMPAIGN_STATUSES,
    });
    if (
      page.campaigns.some((sibling) => !sameCampaign(sibling.id, campaign.id))
    ) {
      return `LinkedIn campaign group ${group.id} is ${String(group.status)} and holds other campaigns; turning it on would restart them without a spend check. Activate the group in Campaign Manager, or move this campaign to a group of its own.`;
    }
    pageToken = page.nextPageToken;
    if (!pageToken) {
      return null;
    }
  }
  return `LinkedIn campaign group ${group.id} has too many campaigns to confirm it holds no others.`;
}

function sameCampaign(left: string, right: string): boolean {
  return (
    left.replace(CAMPAIGN_URN_PREFIX, "") ===
    right.replace(CAMPAIGN_URN_PREFIX, "")
  );
}

function sameCreative(left: string, right: string): boolean {
  return (
    left.replace(CREATIVE_URN_PREFIX, "") ===
    right.replace(CREATIVE_URN_PREFIX, "")
  );
}

/**
 * How far ahead of the write a moved start date is set. LinkedIn refuses to
 * activate a group or campaign whose start is earlier than the request time.
 */
const ACTIVATION_START_MARGIN_MS = 120_000;
/**
 * A start this close to now is moved too, so it cannot pass while the
 * request is in flight.
 */
const ACTIVATION_START_SKEW_MS = 30_000;

/**
 * The `runSchedule` to send with a status change to ACTIVE: unchanged when
 * the start is still ahead, otherwise the start moved to just after `now`
 * with any end kept. Null when the schedule needs no change.
 */
export function linkedInActivationSchedule(
  schedule: { end?: number; start?: number } | undefined,
  now: number
): { end?: number; start: number } | null {
  const start = schedule?.start;
  if (start !== undefined && start >= now + ACTIVATION_START_SKEW_MS) {
    return null;
  }
  const moved = now + ACTIVATION_START_MARGIN_MS;
  if (schedule?.end !== undefined && schedule.end <= moved) {
    throw new Error(
      "The schedule ends before it could start; set a later end date before turning it on."
    );
  }
  return {
    start: moved,
    ...(schedule?.end === undefined ? {} : { end: schedule.end }),
  };
}

/**
 * Turns on a draft or paused campaign: its campaign group, then the named
 * creatives, then the campaign itself. Spend can start only once the campaign
 * is on, so a stop at any earlier step leaves nothing serving. Every check
 * runs before the first write, and each write is skipped when LinkedIn
 * already shows it done, so running the activation again after a partial
 * stop finishes it without repeating a write. A DRAFT group or campaign
 * whose start date has passed is turned on with its start moved to just
 * after the write, keeping any end date; LinkedIn refuses an earlier start
 * (DATE_TOO_EARLY). A PAUSED one keeps its start. A failed write throws a `LinkedInActivationError` that
 * names the step, the steps completed before it, and LinkedIn's answer.
 */
export async function activateLinkedInCampaign(input: {
  campaignId: string;
  client: LinkedInAdsClient;
  /** The creatives to turn on; any other creative is left as it is. */
  creativeIds: string[];
  limits: LinkedInActivationLimits;
  /** The current time in ms; tests pass a fixed clock. */
  now?: () => number;
}): Promise<LinkedInActivationResult> {
  const { client, limits } = input;
  const now = input.now ?? Date.now;
  const campaign = await client.getCampaign(input.campaignId);
  if (!campaign.status || !ACTIVATABLE_STATUSES.has(campaign.status)) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} is ${campaign.status ?? "of unknown status"}; only DRAFT or PAUSED campaigns can be activated.`
    );
  }
  assertCampaignSpendWithin(campaign, limits);
  const groupRefusal = await linkedInGroupActivationRefusal({
    campaign,
    client,
  });
  if (groupRefusal) {
    throw new Error(groupRefusal);
  }
  const creatives = await listAllLinkedInCreatives(client, campaign.id);
  const named = input.creativeIds.map((id) => {
    const found = creatives.find((creative) => sameCreative(creative.id, id));
    if (!found) {
      throw new Error(
        `LinkedIn creative ${id} is not in campaign ${campaign.id}.`
      );
    }
    return found;
  });
  const toActivate = named.filter(
    (creative) =>
      creative.intendedStatus === "DRAFT" ||
      creative.intendedStatus === "PAUSED"
  );
  const alreadyActive = creatives.filter(
    (creative) => creative.intendedStatus === "ACTIVE"
  ).length;
  if (toActivate.length + alreadyActive === 0) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} has no creative to activate.`
    );
  }
  const activeAfter = toActivate.length + alreadyActive;
  if (activeAfter > LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} would have ${activeAfter} active creatives; at most ${LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN} can be active.`
    );
  }
  const group = await client.getCampaignGroup(campaign.campaignGroup ?? "");
  // Only a DRAFT object's start moves: LinkedIn refused a DRAFT whose start
  // had passed, and a PAUSED one has served already, so its start stays.
  // Both are checked before any write, so an unusable end date stops the
  // activation with nothing changed; each is worked out again at its write,
  // so a start that passes during the run moves too.
  const scheduleAtWrite = (object: {
    runSchedule?: { end?: number; start?: number };
    status?: string;
  }) =>
    object.status === "DRAFT"
      ? linkedInActivationSchedule(object.runSchedule, now())
      : null;
  scheduleAtWrite(group);
  scheduleAtWrite(campaign);

  const completed: LinkedInActivationStep[] = [];
  const write = async (
    step: LinkedInActivationStep,
    run: () => Promise<void>
  ): Promise<void> => {
    try {
      await run();
    } catch (error) {
      throw new LinkedInActivationError({
        cause: error,
        completedSteps: completed,
        failedStep: step,
      });
    }
    completed.push(step);
  };

  const startsMoved: LinkedInActivationResult["startsMoved"] = {};
  if (group.status !== "ACTIVE") {
    // The group may have gained a campaign since the checks above.
    const latestRefusal = await linkedInGroupActivationRefusal({
      campaign,
      client,
    });
    if (latestRefusal) {
      throw new Error(latestRefusal);
    }
    const schedule = scheduleAtWrite(group);
    await write("campaign-group", () =>
      client.updateCampaignGroup(group.id, {
        status: "ACTIVE",
        ...(schedule ? { runSchedule: schedule } : {}),
      })
    );
    if (schedule) {
      startsMoved.campaignGroup = schedule.start;
    }
  }
  for (const creative of toActivate) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each creative is turned on in order so a failure stops the rest.
    await write(`creative:${creative.id}`, () =>
      client.setCreativeStatus(creative.id, "ACTIVE")
    );
  }
  if (campaign.status !== "ACTIVE") {
    const schedule = scheduleAtWrite(campaign);
    await write("campaign", () =>
      client.updateCampaign(campaign.id, {
        status: "ACTIVE",
        ...(schedule ? { runSchedule: schedule } : {}),
      })
    );
    if (schedule) {
      startsMoved.campaign = schedule.start;
    }
  }
  return {
    campaign: campaign.id,
    campaignGroup: group.id,
    completedSteps: completed,
    creatives: toActivate.map((creative) => creative.id),
    startsMoved,
  };
}

function assertCampaignSpendWithin(
  campaign: LinkedInCampaignRead,
  limits: LinkedInActivationLimits
): void {
  const daily = Number(campaign.dailyBudget?.amount);
  if (!campaign.dailyBudget || !Number.isFinite(daily)) {
    throw new Error(`LinkedIn campaign ${campaign.id} has no daily budget.`);
  }
  const currency = limits.currencyCode ?? "USD";
  if (campaign.dailyBudget.currencyCode !== currency) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} budget is not in ${currency}.`
    );
  }
  if (daily > limits.maxDailyBudget) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} daily budget ${daily} ${currency} exceeds the ${limits.maxDailyBudget} ${currency} limit.`
    );
  }
  // Only manual bidding (optimizationTargetType NONE) makes unitCost a cap.
  if (campaign.optimizationTargetType !== "NONE") {
    throw new Error(
      `LinkedIn campaign ${campaign.id} does not use manual bidding, so its unitCost caps nothing.`
    );
  }
  const bid = Number(campaign.unitCost?.amount);
  if (!campaign.unitCost || !Number.isFinite(bid) || bid <= 0) {
    throw new Error(`LinkedIn campaign ${campaign.id} has no explicit bid.`);
  }
  if (campaign.unitCost.currencyCode !== currency) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} bid is not in ${currency}.`
    );
  }
  if (limits.maxCpc !== undefined && bid > limits.maxCpc) {
    throw new Error(
      `LinkedIn campaign ${campaign.id} bid ${bid} ${currency} exceeds the ${limits.maxCpc} ${currency} limit.`
    );
  }
}
