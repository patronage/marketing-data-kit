import { WEBSITE_ONLY_DESTINATION_SPEC } from "./destination-spec.js";
import { removedMetaPlacement } from "./removed-placements.js";
import type {
  CreateAdCreativeInput,
  MetaAdCreativeAssetFeedSpec,
} from "./types.js";

/**
 * Placements an image serves in, as `asset_customization_rules` names them.
 * @see https://developers.facebook.com/docs/marketing-api/dynamic-creative/placement-asset-customization
 */
export interface MetaCampaignPlanPlacements {
  audienceNetworkPositions?: string[];
  facebookPositions?: string[];
  instagramPositions?: string[];
  messengerPositions?: string[];
  publisherPlatforms: (
    | "audience_network"
    | "facebook"
    | "instagram"
    | "messenger"
  )[];
}

/**
 * A new link creative's copy, images and button, as deploy_campaign plans
 * one and Code Mode's createAdCreative takes one. Both build the Graph
 * request here, so the two paths send the same creative.
 */
export interface LinkCreativeSource {
  /** deploy_campaign always sets one; Code Mode may leave the button off. */
  callToActionType?: string;
  description?: string;
  displayUrl?: string;
  headline?: string;
  images: readonly {
    label: string;
    placements?: MetaCampaignPlanPlacements | undefined;
  }[];
  /** The Project's Instagram account, from the server-side connection. */
  instagramUserId?: string | undefined;
  linkUrl: string;
  name?: string;
  pageId: string;
  primaryText: string;
  urlTags?: string | undefined;
}

/**
 * One image: a link ad (`object_story_spec.link_data`). Several: an asset
 * feed whose `asset_customization_rules` pick an image per placement.
 * @see https://developers.facebook.com/docs/marketing-api/dynamic-creative/placement-asset-customization
 */
export function buildLinkCreativeInput(
  creative: LinkCreativeSource,
  imageHash: (label: string) => string
): CreateAdCreativeInput {
  const name = creative.name ?? "";
  const [firstImage] = creative.images;
  const actor = creative.instagramUserId
    ? { instagram_user_id: creative.instagramUserId }
    : {};
  if (creative.images.length === 1 && firstImage) {
    return {
      destinationSpec: WEBSITE_ONLY_DESTINATION_SPEC,
      name,
      ...(creative.urlTags ? { urlTags: creative.urlTags } : {}),
      objectStorySpec: {
        ...actor,
        link_data: {
          ...(creative.callToActionType
            ? {
                call_to_action: {
                  type: creative.callToActionType,
                  value: { link: creative.linkUrl },
                },
              }
            : {}),
          ...(creative.description
            ? { description: creative.description }
            : {}),
          ...(creative.displayUrl ? { caption: creative.displayUrl } : {}),
          image_hash: imageHash(firstImage.label),
          link: creative.linkUrl,
          message: creative.primaryText,
          ...(creative.headline ? { name: creative.headline } : {}),
        },
        page_id: creative.pageId,
      },
    };
  }
  const assetFeedSpec: MetaAdCreativeAssetFeedSpec = {
    ad_formats: ["SINGLE_IMAGE"],
    asset_customization_rules: creative.images.map((image, index) => ({
      customization_spec: placementSpec(image.placements),
      image_label: { name: image.label },
      priority: index + 1,
    })),
    bodies: [{ text: creative.primaryText }],
    ...(creative.callToActionType
      ? { call_to_action_types: [creative.callToActionType] }
      : {}),
    ...(creative.description
      ? { descriptions: [{ text: creative.description }] }
      : {}),
    images: creative.images.map((image) => ({
      adlabels: [{ name: image.label }],
      hash: imageHash(image.label),
    })),
    link_urls: [
      {
        ...(creative.displayUrl ? { display_url: creative.displayUrl } : {}),
        ...(creative.urlTags ? { url_tags: creative.urlTags } : {}),
        website_url: creative.linkUrl,
      },
    ],
    optimization_type: "PLACEMENT",
    titles: [{ text: creative.headline ?? "" }],
  };
  return {
    assetFeedSpec,
    destinationSpec: WEBSITE_ONLY_DESTINATION_SPEC,
    name,
    objectStorySpec: { ...actor, page_id: creative.pageId },
  };
}

function placementSpec(
  placements: MetaCampaignPlanPlacements | undefined
): Record<string, unknown> {
  if (!placements) {
    return {};
  }
  // Every caller refuses these first; this keeps a removed placement from
  // ever reaching Meta, and never strips one.
  const removed = removedMetaPlacement(placements);
  if (removed) {
    throw new Error(
      `Meta image placements name ${removed}, which Graph API v26.0 removed.`
    );
  }
  return {
    ...(placements.audienceNetworkPositions
      ? { audience_network_positions: placements.audienceNetworkPositions }
      : {}),
    ...(placements.facebookPositions
      ? { facebook_positions: placements.facebookPositions }
      : {}),
    ...(placements.instagramPositions
      ? { instagram_positions: placements.instagramPositions }
      : {}),
    ...(placements.messengerPositions
      ? { messenger_positions: placements.messengerPositions }
      : {}),
    publisher_platforms: placements.publisherPlatforms,
  };
}
