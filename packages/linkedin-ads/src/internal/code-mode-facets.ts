// The targeting facets LinkedIn documents and the value each one takes,
// shared by the read projection, the write readback and the write input.
// Facets and values: https://learn.microsoft.com/en-us/linkedin/shared/references/v2/ads/targeting-criteria-facet-urns?view=li-lms-2026-08

export const FACET_PREFIX = "urn:li:adTargetingFacet:";
const numeric = (entity: string) =>
  new RegExp(`^urn:li:${entity}:[1-9]\\d{0,19}$`, "u");
const organization = /^urn:li:(?:organization|company):[1-9]\d{0,19}$/u;
/** No upper limit, in LinkedIn's range URNs. */
const INT_MAX = 2_147_483_647;
/** A range facet takes only the buckets LinkedIn enumerates for it. */
const buckets = (
  entity: string,
  ranges: readonly (readonly [number, number])[]
) => {
  const allowed = new Set(
    ranges.map(([low, high]) => `urn:li:${entity}:(${low},${high})`)
  );
  return { test: (value: string) => allowed.has(value) };
};

/** Each documented facet and the value shape it takes. */
export const FACET_VALUES: Readonly<
  Record<string, { test: (value: string) => boolean }>
> = {
  ageRanges: buckets("ageRange", [
    [18, 24],
    [25, 34],
    [35, 54],
    [55, INT_MAX],
  ]),
  audienceMatchingSegments: numeric("adSegment"),
  buyerGroups: numeric("standardizedProductCategory"),
  companyCategory: numeric("organizationRankingList"),
  degrees: numeric("degree"),
  dynamicSegments: numeric("adSegment"),
  employers: organization,
  employersAll: organization,
  employersPast: organization,
  fieldsOfStudy: numeric("fieldOfStudy"),
  firstDegreeConnectionCompanies: organization,
  followedCompanies: organization,
  genders: /^urn:li:gender:(?:FEMALE|MALE)$/u,
  groups: numeric("group"),
  growthRate: buckets("growthRate", [
    [-INT_MAX, 0],
    [0, 3],
    [3, 10],
    [10, 20],
    [20, INT_MAX],
  ]),
  industries: numeric("industry"),
  interests: numeric("interest"),
  interfaceLocales: /^urn:li:locale:[a-z]{2}_[A-Z]{2}$/u,
  jobFunctions: numeric("function"),
  locations: numeric("geo"),
  memberBehaviors: numeric("memberBehavior"),
  profileLocations: numeric("geo"),
  schools: /^urn:li:(?:organization|school):[1-9]\d{0,19}$/u,
  seniorities: numeric("seniority"),
  skills: numeric("skill"),
  staffCountRanges: buckets("staffCountRange", [
    [1, 1],
    [2, 10],
    [11, 50],
    [51, 200],
    [201, 500],
    [501, 1000],
    [1001, 5000],
    [5001, 10_000],
    [10_001, INT_MAX],
  ]),
  titles: numeric("title"),
  titlesAll: numeric("title"),
  titlesPast: numeric("title"),
  // 1 to 12+ years.
  yearsOfExperienceRanges: /^urn:li:yearsOfExperience:(?:[1-9]|1[0-2])$/u,
};

/** The documented facet a key names, as its short name, or undefined. */
export function documentedFacet(urn: string): string | undefined {
  if (!urn.startsWith(FACET_PREFIX)) {
    return undefined;
  }
  const name = urn.slice(FACET_PREFIX.length);
  return Object.hasOwn(FACET_VALUES, name) ? name : undefined;
}
