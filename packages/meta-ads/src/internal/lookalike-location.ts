/**
 * Location keys Graph API v27.0 rejects in `lookalike_spec`, in the spellings
 * an untyped CLI input might carry them.
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version27.0
 */
const LOOKALIKE_LOCATION_KEYS = [
  "country",
  "location_spec",
  "locationSpec",
] as const;

/**
 * Refuses a lookalike input that names a location. CLI input is untyped
 * JSON: dropping the key would send a ratio-only spec, so a caller who meant
 * a country or location would get an audience not limited to it.
 */
export function assertLookalikeTakesNoLocation(input: object): void {
  const location = LOOKALIKE_LOCATION_KEYS.find((key) =>
    Object.hasOwn(input, key)
  );
  if (location) {
    throw new Error(
      `A lookalike audience takes no ${location}: Graph API v27.0 rejects lookalike_spec.country and lookalike_spec.location_spec. Set locations on the ad sets that target it.`
    );
  }
}
