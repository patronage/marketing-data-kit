/**
 * Placement positions Graph API v26.0 removed: the Instagram Explore Feed
 * (`explore`) and Messenger Stories (`story` in `messenger_positions`). Meta
 * returns an error for an ad set that names Explore, and drops Messenger
 * Stories, so Loop refuses either before any request rather than strip it.
 * Instagram Explore home (`explore_home`) is a different placement and stays.
 * An ad set created before v26.0 may still report them; readbacks accept them.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version26.0
 */
export const META_REMOVED_PLACEMENTS: {
  readonly instagram_positions: readonly ["explore"];
  readonly messenger_positions: readonly ["story"];
} = {
  instagram_positions: ["explore"],
  messenger_positions: ["story"],
};

type RemovedPlacementField = keyof typeof META_REMOVED_PLACEMENTS;

/**
 * The first removed position in a targeting or placement object, as
 * `field "value"`, or undefined. Takes Graph keys (`instagram_positions`) or
 * the plan's camelCase keys (`instagramPositions`); a non-array is ignored,
 * because the caller's own schema refuses it.
 */
export function removedMetaPlacement(placements: unknown): string | undefined {
  if (typeof placements !== "object" || placements === null) {
    return undefined;
  }
  const record = placements as Record<string, unknown>;
  for (const [field, removed] of Object.entries(META_REMOVED_PLACEMENTS) as [
    RemovedPlacementField,
    readonly string[],
  ][]) {
    const camel = field.replaceAll(/_(?<letter>[a-z])/gu, (_match, letter) =>
      String(letter).toUpperCase()
    );
    for (const key of [field, camel]) {
      const values = record[key];
      if (!Array.isArray(values)) {
        continue;
      }
      const found = values.find(
        (value): value is string =>
          typeof value === "string" && removed.includes(value)
      );
      if (found !== undefined) {
        return `${key} "${found}"`;
      }
    }
  }
  return undefined;
}
