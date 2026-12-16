// The locations a Code Mode campaign may include, each with the page of the
// pinned LinkedIn API version (li-lms-2026-08) that names it. An id that is
// not here is refused, because Loop cannot tell whether it reaches the EU.
// Add a geo only with such a source; mark it `eu` when any of it is in the
// European Union.
const CAMPAIGNS =
  "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-08";
const TARGETING =
  "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-08";
const BING_GEO =
  "https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/bing-geo-migration-guide?view=li-lms-2026-08";

export interface LinkedInCodeModeGeo {
  readonly eu: boolean;
  readonly name: string;
  readonly source: string;
}

export const LINKEDIN_CODE_MODE_GEOS: Readonly<
  Record<string, LinkedInCodeModeGeo>
> = {
  "urn:li:geo:103644278": {
    eu: false,
    name: "United States",
    source: CAMPAIGNS,
  },
  "urn:li:geo:102095887": {
    eu: false,
    name: "California, United States",
    source: TARGETING,
  },
  "urn:li:geo:101857797": {
    eu: false,
    name: "Sacramento, California, United States",
    source: TARGETING,
  },
  "urn:li:geo:104739033": {
    eu: false,
    name: "San Mateo County, California, United States",
    source: BING_GEO,
  },
  "urn:li:geo:90009453": {
    eu: false,
    name: "Crestview-Fort Walton Beach-Destin Area (Florida, United States)",
    source: BING_GEO,
  },
  "urn:li:geo:105243172": {
    eu: false,
    name: "York County (Pennsylvania, United States)",
    source: BING_GEO,
  },
  "urn:li:geo:102119762": {
    eu: false,
    name: "US Virgin Islands",
    source: BING_GEO,
  },
  // The campaigns page targets Canada beside the United States.
  "urn:li:geo:101174742": { eu: false, name: "Canada", source: CAMPAIGNS },
  "urn:li:geo:104035573": {
    eu: false,
    name: "South Africa",
    source: TARGETING,
  },
  "urn:li:geo:105149562": { eu: false, name: "South Korea", source: BING_GEO },
  "urn:li:geo:103619019": { eu: false, name: "Oman", source: BING_GEO },
  "urn:li:geo:105534858": {
    eu: false,
    name: "British Virgin Islands",
    source: BING_GEO,
  },
  "urn:li:geo:102436504": {
    eu: false,
    name: "Zurich, Switzerland",
    source: BING_GEO,
  },
  // EU. The migration guide maps a legacy Spanish region to these two geos
  // and a French one to the next three, naming them in the same order.
  "urn:li:geo:100146939": {
    eu: true,
    name: "Chartered Community of Navarre, Spain",
    source: BING_GEO,
  },
  "urn:li:geo:102688677": {
    eu: true,
    name: "Guipúzcoa, Basque Country, Spain",
    source: BING_GEO,
  },
  "urn:li:geo:107080171": {
    eu: true,
    name: "Somme, Hauts-de-France, France",
    source: BING_GEO,
  },
  "urn:li:geo:102672257": {
    eu: true,
    name: "Oise, Hauts-de-France, France",
    source: BING_GEO,
  },
  "urn:li:geo:105012670": {
    eu: true,
    name: "Aisne, Hauts-de-France, France",
    source: BING_GEO,
  },
};

/**
 * LinkedIn's consent for a campaign that targets the EU. An integration must
 * show it to the advertiser and pass the answer back as `politicalIntent`
 * (campaigns page, `politicalIntent`). The caller passes this text back as
 * `politicalAdvertisingDeclaration`, word for word, to give that answer.
 */
export const LINKEDIN_NOT_POLITICAL_DECLARATION =
  "I confirm this is not political advertising. None of my ads qualify as political advertising under the law of the targeted countries, including EU law for ads targeted to the EU.";

/** The included location facets the allowlist governs. */
export const LINKEDIN_LOCATION_FACETS: ReadonlySet<string> = new Set([
  "urn:li:adTargetingFacet:locations",
  "urn:li:adTargetingFacet:profileLocations",
]);

/** The allowlist as text for method descriptions and refusals. */
export function describeLinkedInCodeModeGeos(eu: boolean): string {
  return Object.entries(LINKEDIN_CODE_MODE_GEOS)
    .filter(([, geo]) => geo.eu === eu)
    .map(([urn, geo]) => `${geo.name} (${urn})`)
    .join(", ");
}
