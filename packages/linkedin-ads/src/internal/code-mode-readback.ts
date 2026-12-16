import { documentedFacet, FACET_PREFIX } from "./code-mode-facets.js";
import type { LinkedInMoney } from "./types.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMoney = (value: unknown): value is LinkedInMoney =>
  isRecord(value) &&
  typeof value.amount === "string" &&
  typeof value.currencyCode === "string";

/**
 * Whether a readback shows a sent value. Money matches on the decimal amount
 * and the currency, both required; an object matches on every key sent (the
 * provider may add its own); a list matches as a multiset, each returned
 * element answering at most one sent element, in any order.
 */
function shows(actual: unknown, sent: unknown): boolean {
  if (isMoney(sent)) {
    return (
      isRecord(actual) &&
      typeof actual.amount === "string" &&
      Number(actual.amount) === Number(sent.amount) &&
      actual.currencyCode === sent.currencyCode
    );
  }
  if (Array.isArray(sent)) {
    if (!Array.isArray(actual) || actual.length !== sent.length) {
      return false;
    }
    const unmatched = [...actual];
    return sent.every((item) => {
      const index = unmatched.findIndex((other) => shows(other, item));
      if (index === -1) {
        return false;
      }
      unmatched.splice(index, 1);
      return true;
    });
  }
  if (isRecord(sent)) {
    if (!isRecord(actual)) {
      return false;
    }
    const sentKeys = Object.keys(sent).filter((key) => sent[key] !== undefined);
    return sentKeys.every((key) => shows(actual[key], sent[key]));
  }
  return actual === sent;
}

const INTERFACE_LOCALES = `${FACET_PREFIX}interfaceLocales`;

/** A URN as LinkedIn means it, whether or not a response percent-encoded it. */
export function canonicalUrn(value: string): string {
  if (!value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const facetName = (facet: string) => {
  const urn = canonicalUrn(facet);
  return urn.startsWith(FACET_PREFIX) ? urn : `${FACET_PREFIX}${urn}`;
};

/**
 * One OR clause, or the exclusion, as a canonical key: each facet's values
 * as a sorted set, facets sorted. Undefined when the shape is not LinkedIn's:
 * a key that is not a documented facet (even with no values), or two keys
 * that name the same facet, such as a URN beside its percent-encoded alias.
 * An empty documented facet narrows nothing, so it does not count.
 */
function facetSetKey(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const facets = new Map<string, Set<string>>();
  for (const [facet, values] of Object.entries(value)) {
    const name = facetName(facet);
    if (
      !(
        Array.isArray(values) &&
        values.every((item) => typeof item === "string")
      ) ||
      documentedFacet(name) === undefined ||
      facets.has(name)
    ) {
      return undefined;
    }
    facets.set(name, new Set(values.map((item) => canonicalUrn(item))));
  }
  return JSON.stringify(
    [...facets.entries()]
      .filter(([, set]) => set.size > 0)
      .map(([facet, set]) => [facet, [...set].toSorted()])
      .toSorted(([a], [b]) => String(a).localeCompare(String(b)))
  );
}

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

interface CanonicalTargeting {
  /** Each distinct AND clause, by its canonical key. */
  include: Set<string>;
  /** The exclusion's canonical key; "[]" when nothing is excluded. */
  exclude: string;
  facets: Set<string>;
}

/**
 * Targeting as an audience rule rather than as JSON: clause order, value
 * order, a repeated value or clause, an empty exclusion and a URN's encoding
 * do not change who sees the ad, so none of them counts. Any key LinkedIn's
 * versioned shape does not have makes the whole value unreadable.
 */
function canonicalTargeting(value: unknown): CanonicalTargeting | undefined {
  if (!(isRecord(value) && onlyKeys(value, ["exclude", "include"]))) {
    return undefined;
  }
  const { include, exclude } = value;
  if (
    !(
      isRecord(include) &&
      onlyKeys(include, ["and"]) &&
      Array.isArray(include.and)
    )
  ) {
    return undefined;
  }
  const clauses = new Set<string>();
  const facets = new Set<string>();
  for (const clause of include.and) {
    if (!(isRecord(clause) && onlyKeys(clause, ["or"]))) {
      return undefined;
    }
    const key = facetSetKey(clause.or);
    if (key === undefined) {
      return undefined;
    }
    clauses.add(key);
    for (const facet of Object.keys(clause.or as object)) {
      facets.add(facetName(facet));
    }
  }
  let excluded = "[]";
  if (exclude !== undefined) {
    if (!(isRecord(exclude) && onlyKeys(exclude, ["or"]))) {
      return undefined;
    }
    const key = exclude.or === undefined ? "[]" : facetSetKey(exclude.or);
    if (key === undefined) {
      return undefined;
    }
    excluded = key;
  }
  return { exclude: excluded, facets, include: clauses };
}

/**
 * The profile-language clause LinkedIn derives from a campaign's locale when
 * the request names no interface locale, as every targeting example in its
 * campaign docs shows it:
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-08
 */
function localeClause(locale: unknown) {
  if (
    !(
      isRecord(locale) &&
      typeof locale.language === "string" &&
      typeof locale.country === "string"
    )
  ) {
    return;
  }
  return facetSetKey({
    [INTERFACE_LOCALES]: [`urn:li:locale:${locale.language}_${locale.country}`],
  });
}

/**
 * Whether read-back targeting is the audience Loop sent. Every sent clause
 * and the exclusion must read back the same, and no clause may go missing,
 * so a removed clause, an added value or a lost exclusion (each a wider
 * audience) still fails, and so does any other added clause. The one
 * addition allowed is LinkedIn's own interface-locale clause for the
 * campaign's locale, and only when the request set no interface locale.
 */
export function showsTargeting(
  actual: unknown,
  sent: unknown,
  locale?: unknown
): boolean {
  const read = canonicalTargeting(actual);
  const wanted = canonicalTargeting(sent);
  if (!(read && wanted) || read.exclude !== wanted.exclude) {
    return false;
  }
  if ([...wanted.include].some((clause) => !read.include.has(clause))) {
    return false;
  }
  const defaulted = wanted.facets.has(INTERFACE_LOCALES)
    ? undefined
    : localeClause(locale);
  return [...read.include].every(
    (clause) => wanted.include.has(clause) || clause === defaulted
  );
}

/**
 * Whether a readback field shows the sent value. Targeting compares as an
 * audience (see showsTargeting), with the locale from the rest of the body
 * Loop sent; every other field uses the lenient comparison.
 */
export function showsField(
  key: string,
  actual: unknown,
  sent: unknown,
  body?: Record<string, unknown>
): boolean {
  if (key === "targetingCriteria") {
    return showsTargeting(actual, sent, body?.locale);
  }
  return shows(actual, sent);
}
