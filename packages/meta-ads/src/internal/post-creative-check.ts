/**
 * The readback check of a creative made from an existing Facebook post or
 * Instagram media, shared by the post-based campaign deployment and Code
 * Mode's createAdCreative.
 */
import type { CreateAdCreativeInput, MetaAdCreative } from "./types.js";

/**
 * Whether a Facebook creative fails to identify the approved post. Meta
 * reports the post on `object_story_id` and the Page post the ad runs on on
 * `effective_object_story_id`; at least one must be present, and every one
 * present must be the approved post.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-creative#fields
 */
function facebookPostMismatch(
  creative: MetaAdCreative,
  approved: string
): boolean {
  const reported = [
    creative.object_story_id,
    creative.effective_object_story_id,
  ].filter((id) => id !== undefined);
  return reported.length === 0 || reported.some((id) => id !== approved);
}

/** Why a created post or Instagram creative is not the one requested, or undefined. */
export function creativeMismatch(
  creative: MetaAdCreative,
  expected: CreateAdCreativeInput
): string | undefined {
  if (
    expected.objectStoryId &&
    facebookPostMismatch(creative, expected.objectStoryId)
  ) {
    return "The ad creative Meta returned does not boost the approved Facebook post, so Loop did not create the ad.";
  }
  if (
    expected.sourceInstagramMediaId &&
    (creative.source_instagram_media_id !== expected.sourceInstagramMediaId ||
      creative.instagram_user_id !== expected.instagramUserId ||
      creative.object_id !== expected.objectId)
  ) {
    // Loop cannot read Instagram media without `instagram_basic`, so this
    // readback is the media check: Meta enforces media ownership when it
    // creates the creative, and the ad waits until all three ids match.
    // `effective_instagram_media_id` is not compared: a live, approved,
    // delivering boost with a button read back a different effective media
    // than its source on 2026-11-24 (dispatch evidence-effective.json), so
    // Meta makes its own media for the ad. Loop records it in the receipt.
    return "The ad creative Meta returned does not boost the approved Instagram media from the approved Instagram account and Page, so Loop did not create the ad.";
  }
  const approved = expected.authorizationCategory ?? "NONE";
  const authorization = creative.authorization_category ?? "NONE";
  if (authorization !== approved) {
    return `The ad creative Meta returned has authorization category ${authorization}, not the approved ${approved}, so Loop did not create the ad.`;
  }
  // Meta may classify a creative as political whatever it declares, and
  // reports that on `effective_authorization_category`. Live political
  // creatives read back POLITICAL on both fields (evidence-effective.json),
  // so a political ad also needs Meta's own POLITICAL classification.
  const effective = creative.effective_authorization_category;
  if (approved === "POLITICAL" && effective === undefined) {
    return "Meta did not confirm the ad creative it returned is classified POLITICAL, so Loop did not create the ad.";
  }
  if (effective !== undefined && effective !== approved) {
    return `Meta classifies the ad creative it returned as ${effective}, not the approved ${approved}, so Loop did not create the ad.`;
  }
  return buttonMismatch(creative, expected.callToAction);
}

/**
 * Whether the creative Meta returned carries exactly the approved button.
 * Facebook and Instagram creatives both read back the button as the
 * `call_to_action {type, value.link}` object, beside `call_to_action_type`.
 * The object is the evidence: its type and link must match the plan.
 * `call_to_action_type`, and `object_url` should Meta return it, must agree
 * with the object when present. A `NO_BUTTON` beside an approved button is a
 * conflict, not an absence. Without an approved button, the creative must
 * carry none.
 *
 * Live v25.0 readbacks on 2026-11-24 (dispatch evidence-fb2.json and
 * evidence-ig.json) returned this shape for both platforms, with no
 * `object_url`.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-creative#fields (call_to_action, call_to_action_type)
 */
function buttonMismatch(
  creative: MetaAdCreative,
  button: CreateAdCreativeInput["callToAction"]
): string | undefined {
  const object = creative.call_to_action;
  if (!button) {
    const carriesButton =
      (object !== undefined && object.type !== "NO_BUTTON") ||
      (creative.call_to_action_type !== undefined &&
        creative.call_to_action_type !== "NO_BUTTON");
    return carriesButton
      ? "The ad creative Meta returned carries a button the plan did not approve, so Loop did not create the ad."
      : undefined;
  }
  const value =
    object?.value && typeof object.value === "object"
      ? (object.value as { link?: unknown })
      : undefined;
  const objectMatches =
    object?.type === button.type && value?.link === button.value.link;
  const typeAgrees =
    creative.call_to_action_type === undefined ||
    creative.call_to_action_type === button.type;
  const urlAgrees =
    creative.object_url === undefined ||
    creative.object_url === button.value.link;
  if (!(objectMatches && typeAgrees && urlAgrees)) {
    return `The ad creative Meta returned does not carry the approved ${button.type} button and link, so Loop did not create the ad.`;
  }
  return undefined;
}
