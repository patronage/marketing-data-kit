import { FACET_PREFIX, FACET_VALUES } from "./code-mode-facets.js";
import { canonicalUrn } from "./code-mode-readback.js";
import { redactLinkedInIdentifiers } from "./code-mode-redaction.js";

// A campaign's targeting as a read returns it. Each facet key and value is
// decoded once, the same way the write readback compares them, then checked
// against the facets LinkedIn documents and the entity each facet takes.
// Only then are the hidden ids redacted. Any key, facet or value outside
// these shapes leaves the whole targeting out: echoing it could leak free
// text, and dropping part of an audience would misstate who it reaches.
// API: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-08
// Facets and values: https://learn.microsoft.com/en-us/linkedin/shared/references/v2/ads/targeting-criteria-facet-urns?view=li-lms-2026-08

const MAX_CLAUSES = 30;
const MAX_FACETS = 30;
const MAX_VALUES = 200;

type Facets = Record<string, string[]>;

/** Targeting as a read returns it. */
export interface LinkedInTargetingRead {
  exclude?: { or: Facets };
  include: { and: { or: Facets }[] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when the record holds exactly the allowed keys it has. */
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function readFacets(
  value: unknown,
  identifiers: readonly string[],
  allowEmpty = false
): Facets | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if ((entries.length === 0 && !allowEmpty) || entries.length > MAX_FACETS) {
    return undefined;
  }
  const facets: Facets = {};
  for (const [rawFacet, rawValues] of entries) {
    const facet = canonicalUrn(rawFacet);
    const name = facet.startsWith(FACET_PREFIX)
      ? facet.slice(FACET_PREFIX.length)
      : "";
    const shape = Object.hasOwn(FACET_VALUES, name)
      ? FACET_VALUES[name]
      : undefined;
    if (
      !shape ||
      Object.hasOwn(facets, facet) ||
      !Array.isArray(rawValues) ||
      rawValues.length === 0 ||
      rawValues.length > MAX_VALUES
    ) {
      return undefined;
    }
    const values: string[] = [];
    for (const rawValue of rawValues) {
      if (typeof rawValue !== "string") {
        return undefined;
      }
      const decoded = canonicalUrn(rawValue);
      if (!shape.test(decoded)) {
        return undefined;
      }
      values.push(redactLinkedInIdentifiers(decoded, identifiers));
    }
    facets[facet] = values;
  }
  return facets;
}

/**
 * The targeting LinkedIn holds, decoded, checked and redacted, or undefined
 * when any part of it is outside the documented shapes.
 */
export function readLinkedInTargeting(
  value: unknown,
  identifiers: readonly string[]
): LinkedInTargetingRead | undefined {
  if (!(isRecord(value) && onlyKeys(value, ["include", "exclude"]))) {
    return;
  }
  const { exclude, include } = value;
  if (!(isRecord(include) && onlyKeys(include, ["and"]))) {
    return;
  }
  const clauses = include.and;
  if (!Array.isArray(clauses) || clauses.length > MAX_CLAUSES) {
    return;
  }
  const and: { or: Facets }[] = [];
  for (const clause of clauses) {
    if (!(isRecord(clause) && onlyKeys(clause, ["or"]))) {
      return;
    }
    const or = readFacets(clause.or, identifiers);
    if (!or) {
      return;
    }
    and.push({ or });
  }
  if (exclude === undefined) {
    return { include: { and } };
  }
  if (!(isRecord(exclude) && onlyKeys(exclude, ["or"]))) {
    return;
  }
  // LinkedIn may hold an empty exclusion; it excludes no one.
  const excluded = readFacets(exclude.or, identifiers, true);
  return excluded ? { exclude: { or: excluded }, include: { and } } : undefined;
}
