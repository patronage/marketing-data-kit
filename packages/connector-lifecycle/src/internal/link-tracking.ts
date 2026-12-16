/**
 * Default UTM tagging for ad destination links (#2895). Silence means
 * tagged: a campaign with no tracking instruction gets the platform's source
 * and medium, the campaign name, and the ad's name as content. A Project can
 * replace the source and medium, and a campaign can override any value or
 * opt out with `false`.
 */

/** The ad platforms whose connectors tag links by default. */
export type LinkTrackingPlatform = "google" | "linkedin" | "meta";

/** A Project's tracking defaults for one platform. */
export interface LinkTrackingDefaults {
  medium?: string;
  source?: string;
}

/** A campaign's override of any default value. */
export interface LinkTrackingOverride extends LinkTrackingDefaults {
  campaign?: string;
  content?: string;
}

/**
 * A campaign's tracking instruction: `false` opts out, an object overrides.
 * Leaving it unset tags with the defaults.
 */
export type LinkTracking = false | LinkTrackingOverride;

/** The UTM parameters a destination link carries. */
export interface UtmParameters {
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content?: string;
}

/**
 * Each platform's source and medium. The source names the site, and a
 * `cpc` or `paid_` medium, so Google Analytics groups the visits as Paid
 * Search or Paid Social. Meta serves on Facebook, Instagram and more; the
 * source stays `facebook`, the name analytics tools expect.
 */
export const LINK_TRACKING_PLATFORM_DEFAULTS: Readonly<
  Record<LinkTrackingPlatform, Required<LinkTrackingDefaults>>
> = {
  google: { medium: "cpc", source: "google" },
  linkedin: { medium: "paid_social", source: "linkedin" },
  meta: { medium: "paid_social", source: "facebook" },
};

const MAX_VALUE_LENGTH = 255;
const UTM_KEY_ORDER = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
] as const satisfies readonly (keyof UtmParameters)[];
const OVERRIDE_KEYS = new Set(["campaign", "content", "medium", "source"]);

/**
 * The UTM parameters for one ad's link, or null when the campaign opts out.
 * A campaign override beats the Project default, which beats the platform.
 */
export function resolveUtmParameters(input: {
  /** The campaign's name as people see it. */
  campaign: string;
  /** The ad's or ad group's name as people see it. */
  content?: string;
  defaults?: LinkTrackingDefaults;
  platform: LinkTrackingPlatform;
  tracking?: LinkTracking;
}): UtmParameters | null {
  if (input.tracking === false) {
    return null;
  }
  const override = input.tracking ?? {};
  const platform = LINK_TRACKING_PLATFORM_DEFAULTS[input.platform];
  const content = override.content ?? input.content;
  const parameters: UtmParameters = {
    utm_source: requireValue(
      override.source ?? input.defaults?.source ?? platform.source,
      "source"
    ),
    utm_medium: requireValue(
      override.medium ?? input.defaults?.medium ?? platform.medium,
      "medium"
    ),
    utm_campaign: requireValue(override.campaign ?? input.campaign, "campaign"),
  };
  return content === undefined || content.trim() === ""
    ? parameters
    : { ...parameters, utm_content: requireValue(content, "content") };
}

/**
 * The parameters as a query string with no leading `?`, leaving out any key
 * one of `destinationUrls` already carries, so a link's own value wins and is
 * never duplicated. A platform that appends a suffix to every link in its
 * scope passes all of them. Empty when nothing is left to add.
 */
export function utmQueryString(
  parameters: UtmParameters | null,
  destinationUrls: readonly string[] = []
): string {
  if (!parameters) {
    return "";
  }
  const taken = new Set(destinationUrls.flatMap(queryKeysOf));
  return UTM_KEY_ORDER.flatMap((key) => {
    const value = parameters[key];
    return value === undefined || taken.has(key)
      ? []
      : [`${key}=${encodeURIComponent(value)}`];
  }).join("&");
}

/**
 * The link with the parameters it lacks appended after its own query and
 * before any fragment. The link's own text, query included, is kept as is.
 */
export function tagDestinationUrl(
  url: string,
  parameters: UtmParameters | null
): string {
  return appendQueryString(url, utmQueryString(parameters, [url]));
}

/**
 * The link a person lands on once a platform appends `query` (a Google final
 * URL suffix or Meta's url_tags) to it.
 */
export function appendQueryString(url: string, query: string): string {
  if (query === "") {
    return url;
  }
  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : url.slice(hashIndex);
  let separator = "&";
  if (!base.includes("?")) {
    separator = "?";
  } else if (base.endsWith("?") || base.endsWith("&")) {
    separator = "";
  }
  return `${base}${separator}${query}${fragment}`;
}

/**
 * Reads a tracking instruction from untyped input such as a brief file.
 * Returns undefined when it is absent and throws on anything malformed.
 */
export function parseLinkTracking(
  value: unknown,
  field: string
): LinkTracking | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value === false) {
    return false;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(
      `${field} must be false (no tracking) or an object with source, medium, campaign or content.`
    );
  }
  const override: LinkTrackingOverride = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!OVERRIDE_KEYS.has(key)) {
      throw new Error(
        `${field}.${key} is not a tracking value; use source, medium, campaign or content.`
      );
    }
    if (typeof entry !== "string") {
      throw new TypeError(`${field}.${key} must be a string.`);
    }
    override[key as keyof LinkTrackingOverride] = requireValue(
      entry,
      `${field}.${key}`
    );
  }
  return override;
}

function requireValue(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_VALUE_LENGTH) {
    throw new Error(
      `Tracking ${field} must be 1 to ${MAX_VALUE_LENGTH} characters.`
    );
  }
  return trimmed;
}

function queryKeysOf(url: string): string[] {
  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const queryIndex = base.indexOf("?");
  if (queryIndex === -1) {
    return [];
  }
  return [...new URLSearchParams(base.slice(queryIndex + 1)).keys()].map(
    (key) => key.toLowerCase()
  );
}
