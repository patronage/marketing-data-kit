/**
 * What a post-based campaign (a boost of existing posts) may ask Meta for: the button types, the
 * campaign objective and ad set optimization goal pairs, and the special ad
 * category country. Each list is an allowlist. The connector pins Graph API
 * v27.0 (`DEFAULT_META_GRAPH_API_VERSION`). The references below were read
 * on 2026-11-24 against v25.0; the v26.0 and v27.0 changelogs, re-read on
 * 2026-12-15 (#3159), change none of the fields or enums used here.
 */
import { isIsoCountryCode } from "./iso-country-codes.js";
import type {
  MetaAdCreativeCallToAction,
  MetaBoostCallToActionType,
  MetaBoostObjective,
  MetaBoostOptimizationGoal,
  MetaTargetingSpec,
} from "./types.js";

/**
 * Button types a boost may carry. Each is a documented create-time
 * `call_to_action.type` that sends people to a web link, and also a value of
 * the Ad Creative read field `call_to_action_type`, so Loop can verify the
 * button on the creative Meta returns before it creates the ad.
 * `REGISTER_NOW` is a create-time type but not a documented
 * `call_to_action_type` value, so Loop could not verify it and does not offer
 * it.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adcreatives#parameters (call_to_action.type)
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-creative#fields (call_to_action_type)
 */
export const META_BOOST_CALL_TO_ACTION_TYPES: readonly [
  MetaBoostCallToActionType,
  ...MetaBoostCallToActionType[],
] = ["APPLY_NOW", "DONATE_NOW", "LEARN_MORE", "SIGN_UP"];

/**
 * Button types a new link creative may carry: a boost's, plus CONTACT_US and
 * GET_QUOTE. deploy_campaign and Code Mode's createAdCreative share this list.
 */
export const META_LINK_CALL_TO_ACTION_TYPES: readonly [
  MetaBoostCallToActionType,
  ...(MetaBoostCallToActionType | "CONTACT_US" | "GET_QUOTE")[],
] = [...META_BOOST_CALL_TO_ACTION_TYPES, "CONTACT_US", "GET_QUOTE"];

/**
 * Objective and optimization-goal pairs for a boost of an existing post, with
 * the ad set destination type each pair takes. The first goal of each
 * objective is its default.
 *
 * - `OUTCOME_ENGAGEMENT` keeps people on the post (`ON_POST`).
 * - `OUTCOME_TRAFFIC` sends people to the button link (`WEBSITE`). Only the
 *   goals the ODAX mapping and restriction tables both list for a website
 *   destination without an app promoted object are allowed.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-campaign-group#odax-mapping
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-campaign#odax (Restrictions)
 * @see https://developers.facebook.com/docs/marketing-api/adset/destination_type/
 */
export const META_BOOST_OPTIMIZATION_GOALS: Readonly<
  Record<
    MetaBoostObjective,
    readonly [MetaBoostOptimizationGoal, ...MetaBoostOptimizationGoal[]]
  >
> = {
  OUTCOME_ENGAGEMENT: ["POST_ENGAGEMENT", "REACH", "IMPRESSIONS"],
  OUTCOME_TRAFFIC: ["LINK_CLICKS", "LANDING_PAGE_VIEWS", "IMPRESSIONS"],
};

const DESTINATION_TYPES: Record<MetaBoostObjective, string> = {
  OUTCOME_ENGAGEMENT: "ON_POST",
  OUTCOME_TRAFFIC: "WEBSITE",
};

const MAX_LINK_LENGTH = 2048;

export interface ResolvedBoostDelivery {
  destinationType: string;
  objective: MetaBoostObjective;
  optimizationGoal: MetaBoostOptimizationGoal;
}

/**
 * Resolves the objective and goal of a boost: engagement on the post unless
 * the caller chose otherwise, and the objective's default goal when no goal
 * is given. A traffic boost needs a button link to send people to.
 */
export function resolveBoostDelivery(input: {
  callToAction?: { link: string; type: string };
  objective?: string;
  optimizationGoal?: string;
}): ResolvedBoostDelivery {
  const objective = input.objective ?? "OUTCOME_ENGAGEMENT";
  if (!isBoostObjective(objective)) {
    throw new Error(
      `Boost objective ${objective} is not one Loop supports for an existing post.`
    );
  }
  const goals: readonly string[] = META_BOOST_OPTIMIZATION_GOALS[objective];
  const optimizationGoal = input.optimizationGoal ?? goals[0];
  if (!optimizationGoal || !goals.includes(optimizationGoal)) {
    throw new Error(
      `Boost objective ${objective} does not support optimization goal ${String(optimizationGoal)}; use one of ${goals.join(", ")}.`
    );
  }
  if (objective === "OUTCOME_TRAFFIC" && !input.callToAction) {
    throw new Error(
      "A traffic campaign needs a button link on every post to send people to: set callToAction."
    );
  }
  return {
    destinationType: DESTINATION_TYPES[objective],
    objective,
    optimizationGoal: optimizationGoal as MetaBoostOptimizationGoal,
  };
}

/**
 * The creative's button: `{ type, value: { link } }` for an existing Facebook
 * post (`object_story_id`) or Instagram post (`source_instagram_media_id`).
 * The link must be an absolute https URL without credentials.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adcreatives#parameters (call_to_action)
 * @see https://developers.facebook.com/documentation/ads-commerce/instagram/ads-api/guides/use-posts-as-ads
 */
export function boostCallToAction(input: {
  link: string;
  type: string;
}): MetaAdCreativeCallToAction {
  assertCallToAction(input.type, input.link);
  return {
    type: input.type as MetaBoostCallToActionType,
    value: { link: input.link },
  };
}

export function assertCallToAction(type: string, link: string): void {
  if (!(META_BOOST_CALL_TO_ACTION_TYPES as readonly string[]).includes(type)) {
    throw new Error(
      `Boost button type ${type} is not allowed; use one of ${META_BOOST_CALL_TO_ACTION_TYPES.join(", ")}.`
    );
  }
  assertHttpsLink(link);
}

function assertHttpsLink(link: string): void {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error("Boost button link must be an absolute https URL.");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    link.length > MAX_LINK_LENGTH
  ) {
    throw new Error(
      "Boost button link must be an absolute https URL without credentials, at most 2048 characters."
    );
  }
}

/**
 * Meta region keys whose country Loop knows. A region key is Meta's own
 * numeric id, not an ISO code: California is region `3847` in the United
 * States, while `CA` as a country code is Canada.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/basic-targeting (Location: regions)
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/targeting-search#regions
 */
const META_REGION_COUNTRIES: ReadonlyMap<string, string> = new Map([
  // California, United States.
  ["3847", "US"],
]);

/**
 * The one country a boost's location targeting runs in: its single targeted
 * country, or the country every targeted region belongs to. Cities, zips,
 * regions Loop does not know, and targeting that spans countries have no
 * single country Loop can establish.
 */
function targetingCountry(
  geo: MetaTargetingSpec["geo_locations"] | undefined
): string | undefined {
  if (!geo || (geo.cities?.length ?? 0) > 0 || (geo.zips?.length ?? 0) > 0) {
    return undefined;
  }
  const countries = new Set<string>();
  for (const country of geo.countries ?? []) {
    if (!isIsoCountryCode(country)) {
      return undefined;
    }
    countries.add(country);
  }
  for (const region of geo.regions ?? []) {
    // An own-entry lookup: only regions listed above are known.
    const country =
      typeof region?.key === "string"
        ? META_REGION_COUNTRIES.get(region.key)
        : undefined;
    if (!country) {
      return undefined;
    }
    countries.add(country);
  }
  return countries.size === 1 ? [...countries][0] : undefined;
}

/**
 * Checks an explicit special ad category country list: it needs a declared
 * special ad category, and each entry must be an assigned ISO 3166-1
 * alpha-2 code. Returns the declared categories.
 */
export function assertSpecialAdCategoryCountry(
  categories: string[] | undefined,
  countries: string[] | undefined
): string[] {
  const declared = (categories ?? []).filter((category) => category !== "NONE");
  if (declared.length === 0) {
    if (countries !== undefined) {
      throw new Error(
        "specialAdCategoryCountry applies only with a special ad category."
      );
    }
    return declared;
  }
  if (
    countries !== undefined &&
    (countries.length === 0 ||
      !countries.every((country) => isIsoCountryCode(country)))
  ) {
    throw new Error(
      "specialAdCategoryCountry must list ISO 3166-1 alpha-2 country codes."
    );
  }
  return declared;
}

/**
 * The country list a campaign with a special ad category names. For
 * `ISSUES_ELECTIONS_POLITICS`, the advertiser must be authorized in the
 * country where the ad runs, so Loop derives that country from the boost's
 * location targeting; an explicit country must match it, and targeting
 * without one establishable country is refused. Other categories pass an
 * explicit country through and otherwise leave it to Meta. Every explicit
 * country must be an assigned ISO 3166-1 alpha-2 code.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/special-ad-category#issues-elections-politics
 */
export function resolveSpecialAdCategoryCountry(
  categories: string[] | undefined,
  countries: string[] | undefined,
  targeting: MetaTargetingSpec
): string[] | undefined {
  const declared = assertSpecialAdCategoryCountry(categories, countries);
  if (declared.length === 0) {
    return undefined;
  }
  if (!declared.includes("ISSUES_ELECTIONS_POLITICS")) {
    // Housing, employment, and financial-product categories keep Meta's own
    // country rules: an explicit country passes through, and without one
    // Meta applies its documented default.
    // @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/special-ad-category#hec-restrictions
    return countries;
  }
  const derived = targetingCountry(targeting.geo_locations);
  if (!derived) {
    throw new Error(
      "Each ad set in a campaign with a special ad category must target one country Loop can establish: a single ISO 3166-1 alpha-2 country in geo_locations.countries, or regions Loop knows in one country (California is region 3847 in US)."
    );
  }
  if (
    countries !== undefined &&
    (countries.length !== 1 || countries[0] !== derived)
  ) {
    throw new Error(
      `specialAdCategoryCountry must be the country the campaign targets: ${derived}.`
    );
  }
  return [derived];
}

function isBoostObjective(value: string): value is MetaBoostObjective {
  return Object.hasOwn(META_BOOST_OPTIMIZATION_GOALS, value);
}
