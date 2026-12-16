import {
  resolveUtmParameters,
  utmQueryString,
} from "@patronage/connector-lifecycle";
import type { LinkTracking } from "@patronage/connector-lifecycle";

/**
 * A new creative's url_tags: the UTM parameters for its campaign and ad
 * names under `tracking`, leaving out any key one of its links already
 * carries: url_tags apply to every link of the creative.
 * Empty when tracking is false or nothing is left to add. deploy_campaign
 * and Code Mode's createAdCreative both tag through this one function.
 */
export function metaCreativeUrlTags(input: {
  /** The ad's name as people see it: utm_content. */
  adName: string;
  /** The campaign's name as people see it: utm_campaign. */
  campaignName: string;
  linkUrl: string;
  /** Every other link the creative opens, such as a carousel's card links. */
  otherLinkUrls?: readonly string[];
  tracking?: LinkTracking;
}): string {
  return utmQueryString(
    resolveUtmParameters({
      campaign: input.campaignName,
      content: input.adName,
      platform: "meta",
      tracking: input.tracking,
    }),
    [input.linkUrl, ...(input.otherLinkUrls ?? [])]
  );
}
