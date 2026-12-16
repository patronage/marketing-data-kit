/**
 * The creative destination Loop asks for on a website creative. From Graph
 * API v26.0, Meta defaults an eligible creative of an advertiser with an IAB
 * offsite checkout-enabled shop to `WEBSITE_AND_SHOP`, which can send people
 * to the shop instead of the link. Loop's website creatives keep the website
 * by sending Meta's documented opt-out. Boosts of existing posts and
 * Instagram media keep Meta's own destination and send nothing.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version26.0
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/shops-ads
 */
export const WEBSITE_ONLY_DESTINATION_SPEC = {
  destination_type: "WEBSITE_AND_SHOP_OPT_OUT",
} as const;

/**
 * The destination type Meta reports when it differs from the opt-out, or
 * undefined. A creative Meta reports with no `destination_spec` passes: the
 * changelog documents the opt-out on create, not that Meta echoes it.
 * Anything else, including a destination_spec Loop cannot read, differs.
 */
export function destinationSpecMismatch(
  reported: unknown
): { observed: unknown } | undefined {
  if (reported === undefined || reported === null) {
    return undefined;
  }
  const type =
    typeof reported === "object"
      ? (reported as { destination_type?: unknown }).destination_type
      : reported;
  return type === WEBSITE_ONLY_DESTINATION_SPEC.destination_type
    ? undefined
    : { observed: type };
}
