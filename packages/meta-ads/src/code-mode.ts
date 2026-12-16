import type { LinkTracking } from "@patronage/connector-lifecycle";
import { z } from "zod";

import {
  META_BOOST_CALL_TO_ACTION_TYPES,
  META_LINK_CALL_TO_ACTION_TYPES,
} from "./internal/boost-options.js";
import {
  invalidInput,
  namedInputMessage,
  REFUSAL_REASONS,
  RestrictedTargetError,
  unverifiedTarget,
} from "./internal/code-mode-method.js";
import type {
  ActivationTree,
  History,
  HistoryValue,
  Method,
  MethodContext,
  RefusalReason,
  RestrictionCode,
  ValidateOnlyOutcome,
  VerificationMismatch,
} from "./internal/code-mode-method.js";
import { metaCodeModeReads } from "./internal/code-mode-reads.js";
import { metaCreativeUrlTags } from "./internal/creative-url-tags.js";
import {
  destinationSpecMismatch,
  WEBSITE_ONLY_DESTINATION_SPEC,
} from "./internal/destination-spec.js";
import { isIsoCountryCode } from "./internal/iso-country-codes.js";
import { buildLinkCreativeInput } from "./internal/link-creative-input.js";
import type { LinkCreativeSource } from "./internal/link-creative-input.js";
import { MetaAdsAmbiguousWriteError } from "./internal/meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./internal/meta-ads-api-error.js";
import type { MetaAdsClient } from "./internal/meta-ads-client.js";
import { MetaAdsContractDriftError } from "./internal/meta-ads-contract-drift-error.js";
import { MetaAdsRateLimitError } from "./internal/meta-ads-rate-limit-error.js";
import { MetaAdsTransientWriteError } from "./internal/meta-ads-transient-write-error.js";
import { creativeMismatch } from "./internal/post-creative-check.js";
import {
  isSensitiveKey,
  REDACTED,
  redactQueryKeys,
  redactSensitive,
} from "./internal/redact.js";
import { requestTraceOf } from "./internal/request-trace.js";
import type {
  CreateAdCreativeInput,
  MetaAdCreative,
  MetaAdSet,
  MetaBoostCallToActionType,
  MetaCampaign,
  MetaMutationIdResult,
  MetaMutationUpdateResult,
  MetaPageAccess,
  MetaValidateCreateInput,
} from "./internal/types.js";

const id = z.string().regex(/^[1-9]\d{0,31}$/u);
// Fixed-field readbacks bind both the requested id and the connected account.
// Missing or conflicting classifications cannot enter the ordinary write path.
async function checkCampaign(client: MetaAdsClient, campaignId: string) {
  const campaign = await client.getCampaign({
    campaignId: id.parse(campaignId),
  });
  if (!campaign.special_ad_categories?.every((value) => value === "NONE")) {
    throw new RestrictedTargetError();
  }
  return campaign;
}

async function checkCreative(client: MetaAdsClient, creativeId: string) {
  const creative = await client.getAdCreative({
    creativeId: id.parse(creativeId),
  });
  const categories = [
    creative.authorization_category,
    creative.effective_authorization_category,
  ];
  if (
    categories.includes("POLITICAL") ||
    categories.includes("POLITICAL_WITH_DIGITALLY_CREATED_MEDIA")
  ) {
    throw new RestrictedTargetError("political_creative");
  }
  if (
    !categories.includes("NONE") ||
    categories.some((value) => value !== undefined && value !== "NONE")
  ) {
    throw new RestrictedTargetError();
  }
  return creative;
}

// Graph returns budgets in minor units as strings and omits an unset budget.
function hasCampaignBudget(campaign: MetaCampaign) {
  return [campaign.daily_budget, campaign.lifetime_budget].some(
    (value) => Number(value ?? 0) > 0
  );
}

async function checkAdSet(client: MetaAdsClient, adSetId: string) {
  const adSet = await client.getAdSet({ adSetId });
  const campaign = await checkCampaign(client, adSet.campaign_id);
  return { campaign, adSet };
}

async function checkAd(client: MetaAdsClient, adId: string) {
  const ad = await client.getAd({ adId });
  await checkCampaign(client, ad.campaign_id);
  return ad;
}

function updateResult({
  success,
  providerRequestId,
}: MetaMutationUpdateResult) {
  return { providerRequestId, success, value: { success } };
}

function createResult(result: MetaMutationIdResult) {
  if (
    result &&
    typeof result === "object" &&
    "success" in result &&
    result.success === false
  ) {
    return updateResult({
      success: false,
      providerRequestId: result.providerRequestId,
    });
  }
  const parsed = id.safeParse(result?.id);
  if (!parsed.success) {
    throw new MetaAdsAmbiguousWriteError({
      method: "POST",
      path: "create",
      providerRequestId: result?.providerRequestId,
    });
  }
  return {
    success: true,
    providerRequestId: result.providerRequestId,
    returnedObjectIds: [parsed.data],
    value: { id: parsed.data },
  };
}

/** Records the dry run's outcome and Meta's trace in the activity detail. */
type AuditValidation = (
  outcome: ValidateOnlyOutcome,
  providerRequestId?: string
) => void;

function validationAudit(context: MethodContext | undefined): AuditValidation {
  return (outcome, providerRequestId) =>
    context?.audit?.({
      validateOnly: outcome,
      ...(providerRequestId
        ? { validateOnlyRequestId: providerRequestId }
        : {}),
    });
}

/** The dry run's outcome when Meta's validate-only request throws. */
function validationFailure(error: unknown): {
  outcome: ValidateOnlyOutcome;
  providerRequestId?: string;
} {
  if (error instanceof MetaAdsAmbiguousWriteError) {
    return {
      outcome: "ambiguous",
      providerRequestId: error.providerRequestId,
    };
  }
  if (error instanceof MetaAdsApiError) {
    return { outcome: "refused", providerRequestId: error.fbtraceId };
  }
  return { outcome: "ambiguous" };
}

/**
 * Sends the create, after Meta's validate-only dry run of exactly the same
 * request when `validateFirst` is set, as deploy_campaign does before each
 * campaign, ad set, creative and ad. A dry run Meta refuses stops here with
 * Meta's error and trace (provider_refused); one that does not report
 * success refuses the same way; one answered with an object id is
 * provider_ambiguous. In every case no create is sent. The activity detail
 * records each dry run's outcome (validateOnly) and Meta's trace
 * (validateOnlyRequestId).
 */
async function validatedCreate<T>(
  client: MetaAdsClient,
  validateFirst: boolean | undefined,
  request: MetaValidateCreateInput,
  create: () => Promise<T>,
  audit: AuditValidation
): Promise<T> {
  if (validateFirst) {
    let validation: Awaited<ReturnType<MetaAdsClient["validateCreate"]>>;
    try {
      validation = await client.validateCreate(request);
    } catch (error) {
      const failure = validationFailure(error);
      audit(failure.outcome, failure.providerRequestId);
      throw error;
    }
    if (validation.success !== true) {
      audit("unsuccessful", validation.providerRequestId);
      throw new MetaAdsApiError({
        fbtrace_id: validation.providerRequestId,
        message: "Meta's validate-only check did not report success",
      });
    }
    audit("passed", validation.providerRequestId);
  }
  return create();
}

const validateFirst = z.boolean().optional();
const validateFirstGuidance =
  "Set validateFirst to true to have Meta validate the exact create first (validate_only), as deploy_campaign does: Loop sends the create only when Meta reports success, and otherwise stops with provider_refused and Meta's reason, sending no create.";

// A cut at 255 UTF-16 units can split an emoji, and Postgres JSON rejects
// the lone surrogate left behind.
const name = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) => !/\p{Surrogate}/u.test(value),
    "must not contain a split character (an unpaired UTF-16 surrogate)"
  );
const writeStatus = z.enum(["PAUSED", "ACTIVE", "ARCHIVED"]);
const paused = z.literal("PAUSED").optional();
const money = z
  .number()
  .positive()
  .max(Number.MAX_SAFE_INTEGER / 100);
const time = z.iso.datetime({ offset: true }).max(40);
const budget = {
  dailyBudget: money.optional(),
  lifetimeBudget: money.optional(),
};
const schedule = {
  startTime: time.optional(),
  endTime: time.optional(),
};

const campaignScheduleGuidance =
  "Set startTime and endTime on the ad set with createAdSet or updateAdSet. A lifetime budget requires an ad set schedule.";

// Meta sets the floor per ad set from currency, schedule and optimization
// goal, so Loop cannot check it ahead of the write.
const budgetMinimumGuidance =
  "Meta enforces a minimum budget for each ad set that depends on currency, schedule and optimization goal: a one-week USD lifetime budget for one ad set needed at least 6.00. A campaign budget must cover the minimum for all its ad sets. If Meta refuses a budget as too low, read the minimum from providerError and retry with at least that amount.";

// The schema cannot see the campaign, so its bid messages cover both cases.
const campaignBiddingGuidance =
  "Under a campaign with a campaign budget, the campaign controls bidding: omit both bidStrategy and bidAmount.";

function campaignInputMessage(error: z.ZodError) {
  const named = namedInputMessage(error);
  if (
    error.issues.some(
      (issue) =>
        issue.code === "unrecognized_keys" &&
        issue.keys.some((key) => key === "startTime" || key === "endTime")
    )
  ) {
    return `${named}. ${campaignScheduleGuidance}`;
  }
  return named;
}

interface ScheduleFields {
  dailyBudget?: number;
  lifetimeBudget?: number;
  startTime?: string;
  endTime?: string;
}

function checkSchedule(input: ScheduleFields, ctx: z.RefinementCtx) {
  if (input.dailyBudget && input.lifetimeBudget) {
    ctx.addIssue({
      code: "custom",
      path: ["lifetimeBudget"],
      message: "set dailyBudget or lifetimeBudget, not both",
    });
  }
  if (
    input.startTime &&
    input.endTime &&
    Date.parse(input.startTime) >= Date.parse(input.endTime)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["endTime"],
      message: "must be after startTime",
    });
  }
}

const updateFields = z.strictObject({
  ...budget,
  status: writeStatus.optional(),
  activateChildren: z.literal(true).optional(),
});

// Placements Code Mode may set. Meta also has Instagram, Messenger and
// Audience Network positions; Code Mode narrows only Facebook positions.
// https://developers.facebook.com/docs/marketing-api/audiences/reference/placement-targeting
const publisherPlatform = z.enum([
  "facebook",
  "instagram",
  "messenger",
  "audience_network",
]);
const facebookPosition = z.enum([
  "feed",
  "profile_feed",
  "marketplace",
  "video_feeds",
  "right_hand_column",
  "story",
  "search",
  "instream_video",
  "facebook_reels",
  "facebook_reels_overlay",
]);
// Graph API v26.0 removed the Instagram Explore Feed placement (explore) and
// Messenger Stories (story in messenger_positions), so a write names neither.
// An ad set created earlier may still hold them, so its readback accepts both.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog/version26.0
const instagramPosition = z.enum([
  "stream",
  "story",
  "explore_home",
  "reels",
  "profile_feed",
  "profile_reels",
  "ig_search",
]);
const messengerPosition = z.enum(["messenger_home", "sponsored_messages"]);
const heldInstagramPosition = z.enum([...instagramPosition.options, "explore"]);
const heldMessengerPosition = z.enum([...messengerPosition.options, "story"]);
const audienceNetworkPosition = z.enum([
  "classic",
  "instream_video",
  "rewarded_video",
]);
const distinct = (values: readonly string[]) =>
  new Set(values).size === values.length;
// Regions and locales are Meta's numeric keys, from GET /search with
// type=adgeolocation (location_types ["region"]) and type=adlocale. The
// bounds are deploy_campaign's: 100 regions and 50 locales.
// https://developers.facebook.com/docs/marketing-api/audiences/reference/targeting-search
const MAX_REGIONS = 100;
const MAX_LOCALES = 50;
const regionKey = z.string().regex(/^[1-9]\d{0,9}$/u);
const localeKey = z.int().min(1).max(99_999);
const placementFields = {
  publisher_platforms: z
    .array(publisherPlatform)
    .min(1)
    .max(4)
    .refine(distinct, "must not repeat a platform")
    .optional(),
  facebook_positions: z
    .array(facebookPosition)
    .min(1)
    .max(10)
    .refine(distinct, "must not repeat a position")
    .optional(),
};
type Placements = {
  [K in keyof typeof placementFields]?: z.infer<(typeof placementFields)[K]>;
};
/** The targeting an ad set write verifies on readback. */
type Targeting = Placements & {
  geo_locations?: { countries?: string[]; regions?: { key: string }[] };
  locales?: number[];
};

function checkPlacements(input: Placements, ctx: z.RefinementCtx) {
  if (
    input.facebook_positions &&
    !input.publisher_platforms?.includes("facebook")
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["facebook_positions"],
      message: 'needs publisher_platforms that includes "facebook"',
    });
  }
}

// Meta replaces an ad set's whole targeting on update and offers no
// conditional write, so changing placements on an existing ad set could
// silently undo another editor's audience change. Placements are set only
// when the ad set is created, which has no concurrent editor.
const placementsAtCreationOnly =
  "placements can only be set when the ad set is created; create a new ad set to change placements";

const adSetUpdateFields = updateFields.extend({
  ...schedule,
  targeting: z
    .unknown()
    .refine((value) => value === undefined, placementsAtCreationOnly)
    .optional(),
});

const changeKeys = [
  "dailyBudget",
  "lifetimeBudget",
  "startTime",
  "endTime",
  "bidStrategy",
] as const;

function checkUpdate(
  input: ScheduleFields & {
    status?: string;
    activateChildren?: true;
    bidStrategy?: string;
    targeting?: unknown;
  },
  ctx: z.RefinementCtx
) {
  // Refused field by field; one message is enough.
  if (input.targeting !== undefined) {
    return;
  }
  const changed = changeKeys.filter((key) => input[key] !== undefined);
  if (input.status === "ACTIVE") {
    for (const key of changed) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: "cannot change together with status ACTIVE; send ACTIVE alone",
      });
    }
    return;
  }
  if (input.activateChildren) {
    ctx.addIssue({
      code: "custom",
      path: ["activateChildren"],
      message: 'needs status "ACTIVE"',
    });
  }
  if (!(input.status || changed.length)) {
    ctx.addIssue({
      code: "custom",
      path: [],
      message: "set status or at least one field to change",
    });
  }
  checkSchedule(input, ctx);
}

const updateCampaignInput = updateFields
  .extend({
    campaignId: id,
    bidStrategy: z.literal("LOWEST_COST_WITHOUT_CAP").optional(),
  })
  .superRefine(checkUpdate);
const updateAdSetInput = adSetUpdateFields
  .extend({ adSetId: id })
  .superRefine(checkUpdate);
const updateAdInput = z
  .strictObject({
    adId: id,
    creativeId: id.optional(),
    name: name.optional(),
    status: writeStatus.optional(),
  })
  .refine(
    (args) => args.status !== "ACTIVE" || !(args.creativeId || args.name),
    {
      path: ["status"],
      message: "send ACTIVE alone, without creativeId or name",
    }
  )
  .refine((args) => Boolean(args.status || args.creativeId || args.name), {
    path: [],
    message: "set status, creativeId or name",
  });

const createCampaignInput = z
  .strictObject({
    ...budget,
    name,
    objective: z.enum([
      "OUTCOME_AWARENESS",
      "OUTCOME_ENGAGEMENT",
      "OUTCOME_LEADS",
      "OUTCOME_SALES",
      "OUTCOME_TRAFFIC",
    ]),
    bidStrategy: z.literal("LOWEST_COST_WITHOUT_CAP").optional(),
    isAdSetBudgetSharingEnabled: z.boolean().optional(),
    status: paused,
    validateFirst,
  })
  .superRefine(checkSchedule);

const createAdSetInput = z
  .strictObject({
    ...budget,
    ...schedule,
    name,
    campaignId: id,
    billingEvent: z.enum(["IMPRESSIONS", "LINK_CLICKS", "THRUPLAY"]),
    optimizationGoal: z.enum([
      "IMPRESSIONS",
      "LANDING_PAGE_VIEWS",
      "LINK_CLICKS",
      "POST_ENGAGEMENT",
      "REACH",
      "THRUPLAY",
    ]),
    bidStrategy: z
      .enum(["LOWEST_COST_WITHOUT_CAP", "COST_CAP", "LOWEST_COST_WITH_BID_CAP"])
      .optional(),
    bidAmount: money.optional(),
    destinationType: z.enum(["ON_POST", "WEBSITE"]).optional(),
    validateFirst,
    targeting: z
      .strictObject({
        geo_locations: z
          .strictObject({
            countries: z
              .array(
                z
                  .string()
                  .refine(
                    isIsoCountryCode,
                    "must be an ISO 3166-1 alpha-2 country code"
                  )
              )
              .min(1)
              .max(249)
              .refine(distinct, "must not repeat a country")
              .optional(),
            regions: z
              .array(z.strictObject({ key: regionKey }))
              .min(1)
              .max(MAX_REGIONS)
              .refine(
                (regions) => distinct(regions.map(({ key }) => key)),
                "must not repeat a region"
              )
              .optional(),
          })
          .refine(
            ({ countries, regions }) =>
              countries !== undefined || regions !== undefined,
            { message: "set countries, regions or both" }
          ),
        locales: z
          .array(localeKey)
          .min(1)
          .max(MAX_LOCALES)
          .refine(
            (locales) => distinct(locales.map(String)),
            "must not repeat a locale"
          )
          .optional(),
        age_min: z.int().min(18).max(65).optional(),
        age_max: z.int().min(18).max(65).optional(),
        targeting_automation: z
          .strictObject({
            advantage_audience: z.literal([0, 1]),
          })
          .default({ advantage_audience: 0 }),
        ...placementFields,
      })
      .refine(
        ({ age_min, age_max }) => !age_min || !age_max || age_min <= age_max,
        { path: ["age_max"], message: "must be at least age_min" }
      )
      .superRefine(checkPlacements),
    status: paused,
  })
  .superRefine(checkSchedule)
  .superRefine(({ bidStrategy, bidAmount }, ctx) => {
    const capped =
      bidStrategy === "COST_CAP" || bidStrategy === "LOWEST_COST_WITH_BID_CAP";
    if (capped !== Boolean(bidAmount)) {
      ctx.addIssue({
        code: "custom",
        path: ["bidAmount"],
        message: capped
          ? `is required with bidStrategy ${bidStrategy} when the ad set controls bidding. ${campaignBiddingGuidance}`
          : `needs bidStrategy COST_CAP or LOWEST_COST_WITH_BID_CAP when the ad set controls bidding. ${campaignBiddingGuidance}`,
      });
    }
  });

// Each position list belongs to one platform. Meta's placements, and Loop's
// Instagram identity check, read publisher_platforms, so a position list
// whose platform is not listed, or an empty list, is a contradiction.
const PLATFORM_OF_POSITIONS = {
  audience_network_positions: "audience_network",
  facebook_positions: "facebook",
  instagram_positions: "instagram",
  messenger_positions: "messenger",
} as const;
type PositionLists = {
  [K in keyof typeof PLATFORM_OF_POSITIONS]?: readonly string[];
};

/** Why the position lists contradict the platforms, or undefined. */
function placementConflict(
  platforms: readonly string[] | undefined,
  positions: PositionLists
): string | undefined {
  if (platforms?.length === 0) {
    return "publisher_platforms must name at least one platform";
  }
  for (const [field, platform] of Object.entries(PLATFORM_OF_POSITIONS)) {
    const list = positions[field as keyof PositionLists];
    if (list === undefined) {
      continue;
    }
    if (list.length === 0) {
      return `${field} must name at least one position`;
    }
    if (!platforms?.includes(platform)) {
      return `${field} needs publisher_platforms that includes "${platform}"`;
    }
  }
}

// Each entry must be a known value, exactly: "", "instagram " or an unknown
// position leaves the parent ad set unverified rather than Facebook-only.
const parentPlacements = z.object({
  audience_network_positions: z.array(audienceNetworkPosition).optional(),
  facebook_positions: z.array(facebookPosition).optional(),
  instagram_positions: z.array(heldInstagramPosition).optional(),
  messenger_positions: z.array(heldMessengerPosition).optional(),
  publisher_platforms: z.array(publisherPlatform).optional(),
});

/**
 * The parent ad set's platforms as Meta holds them: undefined for automatic
 * placements. Placements Loop cannot read, an empty platform list or a
 * position list without its platform leave the ad set unverified, never
 * Facebook-only.
 */
function verifiedPlatforms(targeting: unknown): string[] | undefined {
  if (targeting === undefined) {
    return;
  }
  const placements = parentPlacements.safeParse(targeting);
  if (
    !placements.success ||
    placementConflict(placements.data.publisher_platforms, placements.data) !==
      undefined
  ) {
    throw new RestrictedTargetError();
  }
  return placements.data.publisher_platforms;
}

const EXISTING_CREATIVE_WITHOUT_INSTAGRAM =
  'creativeId: the creative has no Instagram identity, and Loop cannot add one to a creative that already exists. Create a new creative with createAdCreative, which attaches the Project\'s Instagram identity, or use an ad set with publisher_platforms ["facebook"]';

/**
 * An ad's creative must carry an Instagram identity when its ad set serves
 * Instagram (automatic placements do). Loop attaches one only to a creative
 * it creates, so an existing creative without one refuses before any write:
 * with guidance to create a new creative when the Project has an identity,
 * or to drop Instagram placements when it has none.
 */
async function checkAdInstagramIdentity(
  client: MetaAdsClient,
  parentTargeting: unknown,
  creative: { instagram_user_id?: unknown },
  pageId: string | undefined,
  context: MethodContext | undefined
) {
  const platforms = verifiedPlatforms(parentTargeting);
  // An actor counts only as a valid numeric id; " " is none.
  if (
    !includesInstagram(platforms) ||
    id.safeParse(creative.instagram_user_id).success
  ) {
    return;
  }
  const identity = await instagramIdentity(client, pageId, context);
  throw invalidInput(
    identity ? EXISTING_CREATIVE_WITHOUT_INSTAGRAM : NO_INSTAGRAM_IDENTITY
  );
}

const createAdInput = z.strictObject({
  adsetId: id,
  creativeId: id,
  name,
  status: paused,
  validateFirst,
});
const imageHash = z.string().regex(/^[a-fA-F0-9]{32}$/u);
const httpsLink = z.url({ protocol: /^https$/u }).max(2048);
const trackingValue = z.string().trim().min(1).max(255);
// The same tracking request deploy_campaign resolves into url_tags.
const tracking = z.union([
  z.literal(false),
  z.strictObject({
    campaign: trackingValue.optional(),
    content: trackingValue.optional(),
    medium: trackingValue.optional(),
    source: trackingValue.optional(),
  }),
]);
// A Page post as `<pageId>_<postId>`, or a bare post id on the Project Page.
const postId = z.string().regex(/^[1-9]\d{0,31}(?:_[1-9]\d{0,31})?$/u);
// Where one image of a several-image link creative serves, as
// deploy_campaign's images[].placements and Meta's asset_customization_rules
// name placements.
const imagePositions = (position: z.ZodType<string>) =>
  z
    .array(position)
    .min(1)
    .max(20)
    .refine(distinct, "must not repeat a position")
    .optional();
const MAX_PLACEMENT_IMAGES = 4;
const placementImage = z.strictObject({
  label: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/u),
  imageHash,
  placements: z
    .strictObject({
      publisherPlatforms: z
        .array(publisherPlatform)
        .min(1)
        .max(4)
        .refine(distinct, "must not repeat a platform"),
      facebookPositions: imagePositions(facebookPosition),
      instagramPositions: imagePositions(instagramPosition),
      audienceNetworkPositions: imagePositions(audienceNetworkPosition),
      messengerPositions: imagePositions(messengerPosition),
    })
    .superRefine((placements, ctx) => {
      const conflict = placementConflict(placements.publisherPlatforms, {
        audience_network_positions: placements.audienceNetworkPositions,
        facebook_positions: placements.facebookPositions,
        instagram_positions: placements.instagramPositions,
        messenger_positions: placements.messengerPositions,
      });
      if (conflict) {
        ctx.addIssue({ code: "custom", message: conflict });
      }
    }),
});
const primaryText = z.string().trim().min(1).max(4096);
// A carousel in a fixed order (multi_share_optimized false, as Loop sends
// it) takes 2 to 5 cards in Graph API v27.0; only Meta's optimized order
// takes up to 10. The schema sets no count, so every other count refuses
// with the fixed reason carousel_card_count before any Graph call.
// https://developers.facebook.com/docs/marketing-api/reference/ad-creative-link-data/v27.0/
const MIN_CAROUSEL_CARDS = 2;
const MAX_CAROUSEL_CARDS = 5;
// Bounds a carousel read back; more cards than this read as unreadable.
const MAX_READBACK_CARDS = 50;
const carouselCard = z.strictObject({
  image_hash: imageHash,
  link: httpsLink,
  // The card's headline.
  name,
  description: name.optional(),
});
// A new video ad: a video from uploadAdVideo, a thumbnail image from
// uploadAdImage, and the button callToAction names.
// https://developers.facebook.com/docs/marketing-api/reference/ad-creative-video-data/
const videoData = z.strictObject({
  video_id: id,
  image_hash: imageHash,
  message: primaryText,
  title: name.optional(),
  link_description: name.optional(),
});
const createAdCreativeInputShape = z.strictObject({
  name,
  objectStorySpec: z
    .strictObject({
      page_id: id,
      link_data: z
        .strictObject({
          image_hash: imageHash.optional(),
          link: httpsLink,
          message: primaryText,
          name: name.optional(),
          description: name.optional(),
          child_attachments: z.array(carouselCard).optional(),
        })
        .optional(),
      video_data: videoData.optional(),
    })
    .optional(),
  placementImages: z
    .array(placementImage)
    .min(2)
    .max(MAX_PLACEMENT_IMAGES)
    .refine(
      (images) => distinct(images.map(({ label }) => label)),
      "must not repeat a label"
    )
    .optional(),
  campaignId: id.optional(),
  tracking: tracking.optional(),
  objectStoryId: postId.optional(),
  sourceInstagramMediaId: id.optional(),
  callToAction: z
    .strictObject({
      type: z.enum(META_LINK_CALL_TO_ACTION_TYPES),
      link: httpsLink.optional(),
    })
    .optional(),
  validateFirst,
});
const createAdCreativeInput = createAdCreativeInputShape.superRefine(
  (args, ctx) => {
    const sources = [
      args.objectStorySpec,
      args.objectStoryId,
      args.sourceInstagramMediaId,
    ].filter((value) => value !== undefined);
    if (sources.length !== 1) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message:
          "set exactly one of objectStorySpec, objectStoryId or sourceInstagramMediaId",
      });
      return;
    }
    const spec = args.objectStorySpec;
    if (
      spec &&
      (spec.link_data === undefined) === (spec.video_data === undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["objectStorySpec"],
        message: "set exactly one of link_data or video_data",
      });
      return;
    }
    const link = spec !== undefined;
    for (const key of ["campaignId", "tracking"] as const) {
      if (!link && args[key] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "applies only to a link creative (objectStorySpec)",
        });
      }
    }
    checkCreativeImages(args, ctx);
    checkCreativeButton(args, ctx);
    if (link && args.tracking && args.campaignId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["tracking"],
        message:
          "needs campaignId: utm_campaign is the campaign's name, so pass the campaign the ad will run in, or set tracking to false",
      });
    }
  }
);
type CreateAdCreativeArgs = z.output<typeof createAdCreativeInput>;

/**
 * A single-image link creative has one image_hash, or 2 to 4
 * placementImages; a carousel has its cards' images only.
 */
function checkCreativeImages(
  args: z.output<typeof createAdCreativeInputShape>,
  ctx: z.RefinementCtx
) {
  const linkData = args.objectStorySpec?.link_data;
  const carousel = linkData?.child_attachments !== undefined;
  if (args.placementImages && (!linkData || carousel)) {
    ctx.addIssue({
      code: "custom",
      path: ["placementImages"],
      message: linkData
        ? "applies only to a single-image link creative, not a carousel"
        : "applies only to a link creative (objectStorySpec.link_data)",
    });
  }
  if (!linkData) {
    return;
  }
  if (carousel) {
    for (const key of ["image_hash", "name", "description"] as const) {
      if (linkData[key] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["objectStorySpec", "link_data", key],
          message:
            "is set on each card of a carousel (child_attachments), not on link_data",
        });
      }
    }
    return;
  }
  if ((linkData.image_hash === undefined) === !args.placementImages) {
    ctx.addIssue({
      code: "custom",
      path: ["objectStorySpec", "link_data", "image_hash"],
      message:
        "set exactly one of objectStorySpec.link_data.image_hash or placementImages",
    });
  }
  if (args.placementImages && linkData.name === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["objectStorySpec", "link_data", "name"],
      message: "is required with placementImages: it is the creative's title",
    });
  }
}

/**
 * A link creative's button opens its own link, as deploy_campaign's does.
 * A post or Instagram creative takes a boost's button types and a link.
 */
function checkCreativeButton(
  args: z.output<typeof createAdCreativeInputShape>,
  ctx: z.RefinementCtx
) {
  const requested = args.callToAction;
  if (args.objectStorySpec?.video_data) {
    if (requested?.link === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["callToAction", requested ? "link" : "type"],
        message:
          "is required on a video creative: its button opens callToAction.link",
      });
    }
    return;
  }
  if (!requested) {
    return;
  }
  const linkData = args.objectStorySpec?.link_data;
  if (linkData?.child_attachments) {
    if (requested.link !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["callToAction", "link"],
        message:
          "must be left off on a carousel: each card's button opens that card's link",
      });
    }
    return;
  }
  const link = linkData?.link;
  if (link !== undefined) {
    if (requested.link !== undefined && requested.link !== link) {
      ctx.addIssue({
        code: "custom",
        path: ["callToAction", "link"],
        message:
          "must equal objectStorySpec.link_data.link, or be left off: a link creative's button opens its link",
      });
    }
    return;
  }
  if (!isBoostButton(requested.type)) {
    ctx.addIssue({
      code: "custom",
      path: ["callToAction", "type"],
      message: `on a post or Instagram creative must be ${META_BOOST_CALL_TO_ACTION_TYPES.map((type) => JSON.stringify(type)).join(" or ")}`,
    });
  }
  if (requested.link === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["callToAction", "link"],
      message: "is required on a post or Instagram creative",
    });
  }
}

const verifyBoostSourceInput = z
  .strictObject({
    objectStoryId: postId.optional(),
    sourceInstagramMediaId: id.optional(),
  })
  .refine(
    (args) =>
      (args.objectStoryId === undefined) !==
      (args.sourceInstagramMediaId === undefined),
    { message: "set exactly one of objectStoryId or sourceInstagramMediaId" }
  );

const uploadAdImageInput = z.strictObject({
  imageUrl: httpsLink,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  label: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}$/u)
    .default("image"),
});

// The client's answer to a sent upload: the video id and the POST's trace.
const uploadedVideoAnswer = z.object({
  id: z.unknown(),
  providerRequestId: z.string().optional(),
});

const uploadAdVideoInput = z.strictObject({
  videoUrl: httpsLink,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  label: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}$/u)
    .default("video"),
});

// Graph can omit the colon in its UTC offset.
const graphTime = z
  .string()
  .max(40)
  .refine(
    (value) =>
      time.safeParse(
        value.replace(
          /(?<hours>[+-]\d{2})(?<minutes>\d{2})$/u,
          "$<hours>:$<minutes>"
        )
      ).success
  );
// Graph can report an epoch placeholder when no delivery date exists.
const deliveryTime = graphTime
  .optional()
  .transform((value) => (value && Date.parse(value) > 0 ? value : undefined));
const readbackStatus = z.enum(["PAUSED", "ACTIVE", "ARCHIVED", "DELETED"]);
const budgetReadback = {
  id,
  status: readbackStatus,
  daily_budget: z
    .string()
    .regex(/^\d{1,20}$/u)
    .optional(),
  lifetime_budget: z
    .string()
    .regex(/^\d{1,20}$/u)
    .optional(),
  start_time: deliveryTime,
};
const campaignReadback = z.object({
  ...budgetReadback,
  bid_strategy: z
    .string()
    .regex(/^[A-Z_]{1,64}$/u)
    .optional(),
  stop_time: deliveryTime,
});

const placementValue = z.string().regex(/^[a-z_]{1,40}$/u);
function samePlacements(expected: readonly string[], actual: unknown) {
  const parsed = z.array(placementValue).safeParse(actual);
  return parsed.success && sameValues(expected, parsed.data);
}

/** The same values, each once, in any order. */
function sameValues(expected: readonly string[], actual: readonly string[]) {
  return (
    actual.length === expected.length &&
    distinct(actual) &&
    expected.every((value) => actual.includes(value))
  );
}

const graphKey = z.union([z.string().max(64), z.int()]).transform(String);
// Metadata Meta adds to each matched region record, such as its name and
// country, is allowed; only the key is compared. Graph may report the key
// as a string or a number.
const regionReadback = z
  .array(z.object({ key: graphKey }))
  .max(MAX_REGIONS * 2);
const countryReadback = z.array(z.string().max(8)).max(300);
// The location types a region or country read-back may carry: Meta's
// defaults (people who live in or were recently in the place) and
// frequently_in, which Meta adds to a region ad set sent with no location
// type (live readback 2026-12-15: ["frequently_in","home","recent"]). Each
// is a residency signal for the same place, so none widens the geography.
// Any other value, such as travel_in (people travelling there), reaches more
// people and leaves the geo field unverified.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/basic-targeting
const DEFAULT_LOCATION_TYPES: ReadonlySet<string> = new Set([
  "frequently_in",
  "home",
  "recent",
]);
const MAX_MISMATCH_TEXT = 200;
// A provider key safe to show by name, such as cities or hasOwnProperty.
const READBACK_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u;

/** A readback value as bounded JSON text for the ambiguous result. */
function shown(value: unknown): string {
  if (value === undefined) {
    return "absent";
  }
  let text: string;
  try {
    text = JSON.stringify(redactSensitive(value)) ?? "unreadable";
  } catch {
    text = "unreadable";
  }
  // Printable ASCII only, so the ledger can keep it as it is.
  const printable = text.replaceAll(/[^\u0020-\u007E]/gu, "?");
  return printable.length > MAX_MISMATCH_TEXT
    ? `${printable.slice(0, MAX_MISMATCH_TEXT - 3)}...`
    : printable;
}

function mismatch(
  key: string,
  expected: unknown,
  observed: unknown
): VerificationMismatch {
  // A value under a sensitive key name is redacted whatever it holds.
  if (isSensitiveKey(key.slice(key.lastIndexOf(".") + 1))) {
    return { key, expected: shown(REDACTED), observed: shown(REDACTED) };
  }
  return { key, expected: shown(expected), observed: shown(observed) };
}

/** A geo_locations key, or ? when Meta's key is not a plain name. */
function geoKey(key: string) {
  return `geo_locations.${READBACK_KEY.test(key) ? key : "?"}`;
}

/**
 * A mismatch on one of Meta's geo_locations keys. The shared filter
 * classifies the original key before it is shortened for display, and a
 * key shown as ? has both values redacted, since its name no longer says
 * what it held.
 */
function geoKeyMismatch(
  key: string,
  expected: unknown,
  observed: unknown
): VerificationMismatch {
  return isSensitiveKey(key) || !READBACK_KEY.test(key)
    ? mismatch(geoKey(key), REDACTED, REDACTED)
    : mismatch(geoKey(key), expected, observed);
}

/** The same values, each at least once, in any order: repeats cannot widen. */
function sameSet(expected: readonly string[], actual: readonly string[]) {
  const values = new Set(actual);
  return (
    values.size === new Set(expected).size &&
    expected.every((value) => values.has(value))
  );
}

/** The geo field a read-back that widens the audience leaves unverified. */
function geoField(expected: Targeting["geo_locations"]) {
  return expected?.regions ? "regions" : "countries";
}

// The geo_locations keys Meta documents. Only one of these may be reported
// empty beside the request; an unknown key fails even when empty.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/reference/basic-targeting
const KNOWN_GEO_KEYS: ReadonlySet<string> = new Set([
  "cities",
  "countries",
  "country_groups",
  "custom_locations",
  "electoral_districts",
  "geo_markets",
  "large_geo_areas",
  "location_cluster_ids",
  "location_types",
  "medium_geo_areas",
  "metro_areas",
  "neighborhoods",
  "places",
  "regions",
  "small_geo_areas",
  "subcities",
  "subneighborhoods",
  "zips",
]);

/** An empty documented inclusion Meta may report beside the requested one. */
function isEmptyInclusion(key: string, value: unknown) {
  return KNOWN_GEO_KEYS.has(key) && isEmptyValue(value);
}

function isEmptyValue(value: unknown) {
  return (
    value === null ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  );
}

/**
 * The raw own keys and values of a parsed JSON object, before any record
 * parsing or projection: a record parse drops an own "__proto__" key, which
 * must still be checked. Undefined for anything but a plain object.
 */
function ownEntries(value: unknown): [string, unknown][] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return;
  }
  return Object.keys(value).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(value, key)?.value,
  ]);
}

/** Each readback key outside the request, unless it cannot widen. */
function extraGeoKeyMismatch(
  geo: readonly [string, unknown][],
  requested: ReadonlySet<string>
): VerificationMismatch | undefined {
  for (const [key, value] of geo.toSorted(([a], [b]) => a.localeCompare(b))) {
    if (key === "location_types") {
      const types = z.array(z.string()).safeParse(value);
      if (
        !(
          types.success &&
          types.data.every((type) => DEFAULT_LOCATION_TYPES.has(type))
        )
      ) {
        return geoKeyMismatch(key, [...DEFAULT_LOCATION_TYPES], value);
      }
    } else if (!(requested.has(key) || isEmptyInclusion(key, value))) {
      return geoKeyMismatch(key, undefined, value);
    }
  }
}

/**
 * Why Meta's geo_locations differ from the request, or undefined: it must
 * hold exactly the requested countries and regions and no other inclusion.
 * Each key of the read-back geo_locations must be one the request set (an
 * allowlist), so cities, zips, country_groups, a country beside a requested
 * region, or any key Meta adds later leave the geo field unverified. Beside
 * them only location_types with Meta's defaults (it narrows rather than
 * widens) and an empty list (it adds no place) are allowed.
 */
function geoMismatch(
  expected: NonNullable<Targeting["geo_locations"]>,
  actual: unknown
): VerificationMismatch | undefined {
  const geo = z.record(z.string(), z.unknown()).safeParse(actual);
  if (!geo.success) {
    return mismatch("geo_locations", expected, actual);
  }
  // An explicit set of the requested field names, so a returned key such
  // as constructor or toString cannot match an inherited property.
  const requested: ReadonlySet<string> = new Set(
    (["countries", "regions"] as const).filter(
      (field) => expected[field] !== undefined
    )
  );
  const extra = extraGeoKeyMismatch(ownEntries(actual) ?? [], requested);
  if (extra) {
    return extra;
  }
  if (expected.regions) {
    const wanted = expected.regions.map(({ key }) => key);
    const regions = regionReadback.safeParse(geo.data.regions);
    if (
      !(
        regions.success &&
        sameSet(
          wanted,
          regions.data.map(({ key }) => key)
        )
      )
    ) {
      return mismatch("geo_locations.regions", wanted, geo.data.regions);
    }
  }
  if (expected.countries) {
    const countries = countryReadback.safeParse(geo.data.countries);
    if (!(countries.success && sameSet(expected.countries, countries.data))) {
      return mismatch(
        "geo_locations.countries",
        expected.countries,
        geo.data.countries
      );
    }
  }
}

function sameLocales(expected: readonly number[], actual: unknown) {
  const parsed = z
    .array(graphKey)
    .max(MAX_LOCALES * 2)
    .safeParse(actual);
  return parsed.success && sameSet(expected.map(String), parsed.data);
}

type WriteResult =
  | ReturnType<typeof createResult>
  | ReturnType<typeof updateResult>;

// The host checkpoints the acknowledged POST before starting this read.
// A refused or malformed GET leaves the first requested field unverified.
// describe, when given, reports the key and values behind the last
// unverified field, so the ambiguous result names what differed.
function withVerification<Result extends { success: boolean }>(
  result: Result,
  objectId: string | undefined,
  fields: readonly string[],
  unverifiedField: () => Promise<string | undefined>,
  describe?: () => VerificationMismatch | undefined
) {
  const [field] = fields;
  if (!result.success || !objectId || !field) {
    return result;
  }
  return {
    ...result,
    verification: {
      objectId,
      field,
      unverifiedField,
      ...(describe ? { mismatch: describe } : {}),
    },
  };
}

const placementKeys = {
  publisherPlatforms: "publisher_platforms",
  facebookPositions: "facebook_positions",
} as const;

/** The first field of an ad set readback that differs from the request. */
function adSetMismatch(
  input: {
    startTime?: string;
    endTime?: string;
    campaignId: string;
    targeting?: Targeting;
  },
  actual: MetaAdSet,
  firstField: string
): { field: string; mismatch: VerificationMismatch } | undefined {
  if (actual.campaign_id !== input.campaignId) {
    return {
      field: firstField,
      mismatch: mismatch("campaign_id", input.campaignId, actual.campaign_id),
    };
  }
  for (const [field, key, value] of [
    ["startTime", "start_time", actual.start_time],
    ["endTime", "end_time", actual.end_time],
  ] as const) {
    const expected = input[field];
    const readback = deliveryTime.safeParse(value);
    if (
      expected &&
      (!readback.data || Date.parse(readback.data) !== Date.parse(expected))
    ) {
      return { field, mismatch: mismatch(key, expected, value) };
    }
  }
  const targeting = actual.targeting ?? {};
  for (const [field, key] of Object.entries(placementKeys) as [
    keyof typeof placementKeys,
    (typeof placementKeys)[keyof typeof placementKeys],
  ][]) {
    const expected = input.targeting?.[key];
    if (expected && !samePlacements(expected, targeting[key])) {
      return {
        field,
        mismatch: mismatch(`targeting.${key}`, expected, targeting[key]),
      };
    }
  }
  const geo = input.targeting?.geo_locations;
  const geoDiff = geo && geoMismatch(geo, targeting.geo_locations);
  if (geo && geoDiff) {
    return { field: geoField(geo), mismatch: geoDiff };
  }
  const locales = input.targeting?.locales;
  if (locales && !sameLocales(locales, targeting.locales)) {
    return {
      field: "locales",
      mismatch: mismatch("targeting.locales", locales, targeting.locales),
    };
  }
}

// Campaign dates aggregate the schedules of their ad sets.
// https://developers.facebook.com/docs/marketing-api/reference/adcampaigngroup/
function withAdSetVerification(
  client: MetaAdsClient,
  input: {
    startTime?: string;
    endTime?: string;
    adSetId?: string;
    campaignId: string;
    targeting?: Targeting;
  },
  result: WriteResult
) {
  const adSetId = "id" in result.value ? result.value.id : input.adSetId;
  const geo = input.targeting?.geo_locations;
  const fields = [
    ...(["startTime", "endTime"] as const).filter((field) => input[field]),
    ...(Object.keys(placementKeys) as (keyof typeof placementKeys)[]).filter(
      (field) => input.targeting?.[placementKeys[field]]
    ),
    ...(geo ? [geoField(geo)] : []),
    ...(input.targeting?.locales ? ["locales"] : []),
  ];
  let found: VerificationMismatch | undefined;
  return withVerification(
    result,
    adSetId,
    fields,
    async () => {
      found = undefined;
      const actual = await client.getAdSet({ adSetId: adSetId ?? "" });
      const differs = adSetMismatch(input, actual, fields[0] ?? "object");
      found = differs?.mismatch;
      return differs?.field;
    },
    () => found
  );
}

// The audience an operator checks after a write: places, languages, ages,
// placements and Advantage+ audience. Each field is read on its own, so one
// field in an unexpected shape is left out rather than failing the read.
const readableRegion = z.object({
  key: graphKey,
  name: z.string().max(200).optional(),
  country: z.string().max(8).optional(),
});
const readableTargeting = {
  age_max: z.int().min(13).max(65),
  age_min: z.int().min(13).max(65),
  audience_network_positions: z.array(placementValue).max(40),
  facebook_positions: z.array(placementValue).max(40),
  instagram_positions: z.array(placementValue).max(40),
  locales: z.array(graphKey).max(MAX_LOCALES * 2),
  messenger_positions: z.array(placementValue).max(40),
  publisher_platforms: z.array(placementValue).max(20),
  targeting_automation: z.object({ advantage_audience: z.literal([0, 1]) }),
};
const readableGeo = {
  countries: countryReadback,
  location_types: z.array(z.string().max(32)).max(10),
  regions: z.array(readableRegion).max(MAX_REGIONS * 2),
};

function readableFields<Shape extends Record<string, z.ZodType>>(
  shape: Shape,
  value: Record<string, unknown>
) {
  return Object.fromEntries(
    Object.entries(shape).flatMap(([key, schema]) => {
      if (!Object.hasOwn(value, key)) {
        return [];
      }
      const parsed = schema.safeParse(value[key]);
      return value[key] !== undefined && parsed.success
        ? [[key, parsed.data]]
        : [];
    })
  );
}

/**
 * The ad set's targeting as an operator verifies a write: geo_locations
 * (countries, regions with Meta's name and country, location_types, and
 * otherKeys naming any other inclusion such as cities), locales, ages,
 * placements (absent means automatic) and targeting_automation.
 */
function targetingView(value: unknown) {
  const targeting = z.record(z.string(), z.unknown()).safeParse(value);
  if (!targeting.success) {
    return {};
  }
  const geo = z
    .record(z.string(), z.unknown())
    .safeParse(targeting.data.geo_locations);
  // Raw own keys, so a key the record parse drops (__proto__) is named too.
  const rawGeo = ownEntries(targeting.data.geo_locations);
  const otherKeys = rawGeo
    ? rawGeo
        .filter(
          ([key, inclusion]) =>
            !Object.hasOwn(readableGeo, key) &&
            !isEmptyInclusion(key, inclusion)
        )
        .map(([key]) => key)
        .map((key) => (READBACK_KEY.test(key) ? key : "?"))
        .toSorted()
    : [];
  // The shared filter runs before Loop returns any readback text.
  return redactSensitive({
    ...readableFields(readableTargeting, targeting.data),
    ...(geo.success
      ? {
          geo_locations: {
            ...readableFields(readableGeo, geo.data),
            ...(otherKeys.length ? { otherKeys } : {}),
          },
        }
      : {}),
  }) as Record<string, unknown>;
}

const adSetReadback = z.object({
  ...budgetReadback,
  campaign_id: id,
  end_time: deliveryTime,
  // Absent when Meta reports none, as a fake or an archived ad set may.
  targeting: z.unknown().transform(targetingView).optional(),
});
const adReadback = z.object({
  id,
  status: readbackStatus,
  campaign_id: id,
  adset_id: id,
  creative: z.object({ id }),
});

// The activity detail keeps each in-place edit as a before/after pair, so an
// object's history can be rebuilt from Loop activity alone. "Before" comes
// from the ownership read that precedes the write. null means the field was
// unset; a prior value Loop cannot read is omitted and only "after" is kept.
type HistoryPair = readonly [
  field: string,
  before: HistoryValue | undefined,
  after: HistoryValue | undefined,
];

function history(pairs: readonly HistoryPair[]): History {
  const entries: [string, HistoryValue][] = [];
  for (const [field, before, after] of pairs) {
    if (after === undefined) {
      continue;
    }
    if (before !== undefined) {
      entries.push([`${field}Before`, before]);
    }
    entries.push([`${field}After`, after]);
  }
  return Object.fromEntries(entries);
}

const minorAmount = z.string().regex(/^\d{1,20}$/u);

// Budgets read back in minor units; the activity records account currency
// units, the same as the write. Graph omits an unset budget or reports "0".
function budgetBefore(offset: number, value: unknown) {
  if (value === undefined) {
    return null;
  }
  const parsed = minorAmount.safeParse(value);
  if (!parsed.success) {
    return;
  }
  return Number(parsed.data) > 0 ? Number(parsed.data) / offset : null;
}

// Graph omits an unset time or reports an epoch placeholder.
function timeBefore(value: unknown) {
  if (value === undefined) {
    return null;
  }
  const parsed = graphTime.safeParse(value);
  if (!parsed.success) {
    return;
  }
  return Date.parse(parsed.data) > 0
    ? parsed.data.replace(
        /(?<hours>[+-]\d{2})(?<minutes>\d{2})$/u,
        "$<hours>:$<minutes>"
      )
    : null;
}

function budgetHistory(
  client: MetaAdsClient,
  current: { daily_budget?: string; lifetime_budget?: string },
  args: { dailyBudget?: number; lifetimeBudget?: number }
) {
  // Without a currency offset no budget pair is kept.
  const offset = client.getMoneyOffset?.();
  if (!offset) {
    return [];
  }
  return (
    [
      ["dailyBudget", current.daily_budget],
      ["lifetimeBudget", current.lifetime_budget],
    ] as const
  ).map(([field, readback]): HistoryPair => [
    field,
    budgetBefore(offset, readback),
    args[field],
  ]);
}

function read<T extends z.ZodType>(
  description: string,
  inputSchema: T,
  readObject: (
    client: MetaAdsClient,
    args: z.output<T>
  ) => Promise<{ id: string }>
): Method {
  return {
    description,
    inputSchema,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    prepare(client, input) {
      const args = inputSchema.parse(input);
      return Promise.resolve({
        run: async () => {
          const value = await readObject(client, args);
          return { success: true, returnedObjectIds: [value.id], value };
        },
      });
    },
  };
}

async function activationTree(
  client: MetaAdsClient,
  campaign: MetaCampaign,
  selected?: MetaAdSet
): Promise<ActivationTree> {
  const campaignId = campaign.id;
  const adSetId = selected?.id;
  const seen = new Set([campaign.id]);
  async function children(parentId: string, edge: "ads" | "adsets") {
    const ids = await client.listChildIds({
      parentId,
      edge,
      excludeArchivedAds: true,
    });
    for (const child of ids) {
      if (!id.safeParse(child).success || seen.has(child)) {
        throw new RestrictedTargetError();
      }
      if (seen.size >= 50) {
        throw new RestrictedTargetError("tree_too_large");
      }
      seen.add(child);
    }
    return ids.toSorted();
  }
  const live = (value: string) => value === "ACTIVE" || value === "PAUSED";
  if (!live(campaign.status)) {
    throw new RestrictedTargetError();
  }
  const sets = adSetId ? [adSetId] : await children(campaignId, "adsets");
  if (adSetId) {
    seen.add(adSetId);
  }
  const adSets = await Promise.all(
    sets.map(async (setId) => {
      const set = selected ?? (await client.getAdSet({ adSetId: setId }));
      if (
        set.campaign_id !== campaignId ||
        !readbackStatus.safeParse(set.status).success ||
        (adSetId && !live(set.status))
      ) {
        throw new RestrictedTargetError();
      }
      const ids = live(set.status) ? await children(setId, "ads") : [];
      const ads = await Promise.all(
        ids.map(async (adId) => {
          const ad = await client.getAd({ adId });
          if (
            ad.campaign_id !== campaignId ||
            ad.adset_id !== setId ||
            !readbackStatus.safeParse(ad.status).success
          ) {
            throw new RestrictedTargetError();
          }
          if (live(ad.status)) {
            await checkCreative(client, ad.creative.id);
          }
          return { id: adId, status: ad.status };
        })
      );
      return { id: setId, status: set.status, ads };
    })
  );
  return {
    target: adSetId ? { adSetId } : { campaignId },
    campaign: { id: campaign.id, status: campaign.status },
    adSets,
  };
}

const IMAGE_EXTENSION = /\.(?<extension>gif|jpe?g|png)$/iu;

/** The upload's filename, as deploy_campaign names it: label, hash, extension. */
function imageFilename(image: {
  imageUrl: string;
  label: string;
  sha256: string;
}) {
  const extension =
    IMAGE_EXTENSION.exec(new URL(image.imageUrl).pathname)?.groups?.extension ??
    "png";
  return `${image.label}-${image.sha256.slice(0, 12)}.${extension.toLowerCase()}`;
}

const isBoostButton = (type: string): type is MetaBoostCallToActionType =>
  (META_BOOST_CALL_TO_ACTION_TYPES as readonly string[]).includes(type);

/** A post or Instagram creative's button; the schema already checked it. */
function button(args: CreateAdCreativeArgs) {
  const requested = args.callToAction;
  if (!requested) {
    return {};
  }
  const { link, type } = requested;
  if (!(link && isBoostButton(type))) {
    throw invalidInput("callToAction: needs a boost button type and a link");
  }
  return { callToAction: { type, value: { link } } };
}

/**
 * The Project's defaults under the request's own values, false when it opts
 * out: the instruction deploy_campaign's plan stores.
 */
function plannedTracking(
  requested: CreateAdCreativeArgs["tracking"],
  defaults: MethodContext["linkTracking"]
): LinkTracking {
  if (requested === false) {
    return false;
  }
  return { ...defaults, ...requested };
}

/** What a new creative on the Project Page needs confirmed before the write. */
interface CreativeSources {
  /** Every image hash the creative uses, each in the ad account. */
  hashes: readonly string[];
  /** The link url_tags tag, and every other link the creative opens. */
  linkUrl: string;
  otherLinkUrls?: readonly string[];
  /** Several images that each name their placements. */
  placementImages?: CreateAdCreativeArgs["placementImages"];
  /** A video creative's video, which must be the account's and ready. */
  videoId?: string;
}

/**
 * The video a creative uses: the ad account's, and ready to serve. Each
 * refusal carries the trace of the library page that decided it, kept in
 * the activity log only. Meta's video_status tells a video still processing
 * (retry later) from one that failed (error; upload it again). Any other
 * or absent status is treated as failed.
 * https://developers.facebook.com/docs/graph-api/reference/video-status/
 */
function checkVideo(
  lookup: Awaited<ReturnType<MetaAdsClient["findAdVideoById"]>>,
  videoId: string
) {
  const { video, providerRequestId } = lookup;
  if (video?.id !== videoId) {
    throw unverifiedTarget("video_not_in_account", providerRequestId);
  }
  const status = video.status?.video_status;
  if (status === "ready") {
    return;
  }
  const reason = status === "processing" ? "video_not_ready" : "video_unusable";
  throw invalidInput(REFUSAL_REASONS[reason], {
    reason,
    ...(providerRequestId ? { providerRequestId } : {}),
  });
}

/** The url_tags deploy_campaign would send for this creative's links. */
function creativeUrlTags(
  args: CreateAdCreativeArgs,
  campaign: MetaCampaign,
  sources: CreativeSources,
  context: MethodContext | undefined
) {
  if (!campaign.name) {
    throw new RestrictedTargetError();
  }
  return metaCreativeUrlTags({
    adName: args.name,
    campaignName: campaign.name,
    linkUrl: sources.linkUrl,
    ...(sources.otherLinkUrls ? { otherLinkUrls: sources.otherLinkUrls } : {}),
    tracking: plannedTracking(args.tracking, context?.linkTracking),
  });
}

/**
 * The Project Page with the ADVERTISE task, every image (and a video) in the
 * ad account and the tagging campaign, read together as deploy_campaign
 * reads them; then the Project's Instagram identity and the url_tags.
 */
async function checkedCreativeSources(
  client: MetaAdsClient,
  args: CreateAdCreativeArgs,
  pageId: string | undefined,
  context: MethodContext | undefined,
  sources: CreativeSources
): Promise<{ instagramUserId?: string; pageId: string; urlTags?: string }> {
  const spec = args.objectStorySpec;
  if (!spec || pageId !== spec.page_id) {
    throw new RestrictedTargetError();
  }
  const hashes = [...new Set(sources.hashes)];
  const tagged = args.campaignId !== undefined && args.tracking !== false;
  const [page, found, campaign, video] = await Promise.all([
    client.getPageAccess({ pageId }),
    Promise.all(hashes.map((hash) => client.findAdImageByHash({ hash }))),
    tagged && args.campaignId
      ? checkCampaign(client, args.campaignId)
      : undefined,
    sources.videoId
      ? client.findAdVideoById({ videoId: sources.videoId })
      : undefined,
  ]);
  if (
    page?.id !== pageId ||
    !page.tasks.includes("ADVERTISE") ||
    hashes.some((hash, index) => found[index]?.hash !== hash)
  ) {
    throw new RestrictedTargetError();
  }
  if (sources.videoId) {
    checkVideo(video ?? { video: undefined }, sources.videoId);
  }
  // Several images name their placements; one image's are the ad set's.
  const instagramUserId = await instagramIdentity(
    client,
    pageId,
    context,
    page
  );
  if (
    !instagramUserId &&
    sources.placementImages?.some((image) =>
      image.placements.publisherPlatforms.includes("instagram")
    )
  ) {
    throw invalidInput(NO_INSTAGRAM_IDENTITY);
  }
  const urlTags = campaign
    ? creativeUrlTags(args, campaign, sources, context)
    : undefined;
  return {
    pageId,
    ...(instagramUserId ? { instagramUserId } : {}),
    ...(urlTags ? { urlTags } : {}),
  };
}

async function linkCreative(
  client: MetaAdsClient,
  args: CreateAdCreativeArgs,
  pageId: string | undefined,
  context: MethodContext | undefined
): Promise<CreateAdCreativeInput> {
  const linkData = args.objectStorySpec?.link_data;
  if (!linkData) {
    throw new RestrictedTargetError();
  }
  // One image under its own label, or each placement image under its label.
  const images = args.placementImages ?? [
    { imageHash: linkData.image_hash ?? "", label: "image" },
  ];
  const checked = await checkedCreativeSources(client, args, pageId, context, {
    hashes: images.map(({ imageHash: hash }) => hash),
    linkUrl: linkData.link,
    placementImages: args.placementImages,
  });
  return buildLinkCreativeInput(
    linkSource(args, linkData, {
      images,
      // The Project's Instagram account, or its Page's page-backed one:
      // the input has no actor field.
      instagramUserId: checked.instagramUserId,
      pageId: checked.pageId,
      urlTags: checked.urlTags,
    }),
    (label) => images.find((image) => image.label === label)?.imageHash ?? ""
  );
}

type StorySpecField =
  | "childAttachments"
  | "destinationSpec"
  | "pageId"
  | "videoId";

/**
 * A website creative's destination as Meta holds it: the shop opt-out Loop
 * sent, or none reported. Anything else returns provider_ambiguous with
 * field destinationSpec (#3159).
 */
function destinationCheck(
  creative: MetaAdCreative
): { field: StorySpecField; mismatch: VerificationMismatch } | undefined {
  const differed = destinationSpecMismatch(creative.destination_spec);
  return differed
    ? {
        field: "destinationSpec",
        mismatch: mismatch(
          "destination_spec.destination_type",
          WEBSITE_ONLY_DESTINATION_SPEC.destination_type,
          differed.observed
        ),
      }
    : undefined;
}

// The story's Page id, read with no other field of the story spec.
const storyPageId = z.object({ page_id: z.unknown() });

/**
 * The readback a carousel or video creative gets: first the Page the
 * story runs on, which must be the bound Project Page, then its cards or
 * its video. The first difference names its field and key.
 */
function storySpecReadback(args: CreateAdCreativeArgs):
  | {
      field: "childAttachments" | "videoId";
      check: (
        creative: MetaAdCreative
      ) =>
        | { field: StorySpecField; mismatch: VerificationMismatch }
        | undefined;
    }
  | undefined {
  const spec = args.objectStorySpec;
  const video = spec?.video_data;
  const cards = spec?.link_data?.child_attachments;
  if (!(spec && (video || cards))) {
    return undefined;
  }
  const media = video
    ? {
        field: "videoId" as const,
        mismatch: (creative: MetaAdCreative) =>
          videoMismatch(creative, video.video_id),
      }
    : {
        field: "childAttachments" as const,
        mismatch: (creative: MetaAdCreative) =>
          carouselMismatch(creative, cards ?? []),
      };
  return {
    field: media.field,
    check: (creative) => {
      // The Page alone, so an unreadable sibling (a null actor, a long
      // link) neither hides a matching Page nor is blamed on it.
      const pageId = storyPageId.safeParse(creative.object_story_spec).data
        ?.page_id;
      if (pageId !== spec.page_id) {
        return {
          field: "pageId",
          mismatch: mismatch("page_id", spec.page_id, pageId),
        };
      }
      const differed = media.mismatch(creative);
      return differed ? { field: media.field, mismatch: differed } : undefined;
    },
  };
}

/** A refused card count, before any Graph request (fixed reason). */
function checkCardCount(args: CreateAdCreativeArgs) {
  const cards = args.objectStorySpec?.link_data?.child_attachments;
  if (
    cards &&
    (cards.length < MIN_CAROUSEL_CARDS || cards.length > MAX_CAROUSEL_CARDS)
  ) {
    throw invalidInput(REFUSAL_REASONS.carousel_card_count, {
      reason: "carousel_card_count",
    });
  }
}

/**
 * A carousel: each card's image, headline, link and optional description
 * in link_data.child_attachments, in the order given. Meta's
 * multi_share_optimized is off, so Meta serves the cards in that order and
 * readback can compare it. A button applies to every card and opens that
 * card's own link.
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/videoads
 */
async function carouselCreative(
  client: MetaAdsClient,
  args: CreateAdCreativeArgs,
  pageId: string | undefined,
  context: MethodContext | undefined
): Promise<CreateAdCreativeInput> {
  checkCardCount(args);
  const linkData = args.objectStorySpec?.link_data;
  const cards = linkData?.child_attachments;
  if (!(linkData && cards)) {
    throw new RestrictedTargetError();
  }
  const checked = await checkedCreativeSources(client, args, pageId, context, {
    hashes: cards.map((card) => card.image_hash),
    linkUrl: linkData.link,
    otherLinkUrls: cards.map((card) => card.link),
  });
  const buttonType = args.callToAction?.type;
  return {
    destinationSpec: WEBSITE_ONLY_DESTINATION_SPEC,
    name: args.name,
    ...(checked.urlTags ? { urlTags: checked.urlTags } : {}),
    objectStorySpec: {
      ...(checked.instagramUserId
        ? { instagram_user_id: checked.instagramUserId }
        : {}),
      link_data: {
        child_attachments: cards.map((card) => ({
          ...(buttonType
            ? {
                call_to_action: {
                  type: buttonType,
                  value: { link: card.link },
                },
              }
            : {}),
          ...(card.description ? { description: card.description } : {}),
          image_hash: card.image_hash,
          link: card.link,
          name: card.name,
        })),
        link: linkData.link,
        message: linkData.message,
        multi_share_optimized: false,
      },
      page_id: checked.pageId,
    },
  };
}

/**
 * A new video ad: video_data with the account's ready video, a thumbnail
 * image in the account, the primary text and the button and link
 * callToAction names.
 * https://developers.facebook.com/docs/marketing-api/reference/ad-creative-video-data/
 */
async function videoCreative(
  client: MetaAdsClient,
  args: CreateAdCreativeArgs,
  pageId: string | undefined,
  context: MethodContext | undefined
): Promise<CreateAdCreativeInput> {
  const video = args.objectStorySpec?.video_data;
  const requested = args.callToAction;
  if (!(video && requested?.link)) {
    throw new RestrictedTargetError();
  }
  const checked = await checkedCreativeSources(client, args, pageId, context, {
    hashes: [video.image_hash],
    linkUrl: requested.link,
    videoId: video.video_id,
  });
  return {
    destinationSpec: WEBSITE_ONLY_DESTINATION_SPEC,
    name: args.name,
    ...(checked.urlTags ? { urlTags: checked.urlTags } : {}),
    objectStorySpec: {
      ...(checked.instagramUserId
        ? { instagram_user_id: checked.instagramUserId }
        : {}),
      page_id: checked.pageId,
      video_data: {
        call_to_action: {
          type: requested.type,
          value: { link: requested.link },
        },
        image_hash: video.image_hash,
        ...(video.link_description
          ? { link_description: video.link_description }
          : {}),
        message: video.message,
        ...(video.title ? { title: video.title } : {}),
        video_id: video.video_id,
      },
    },
  };
}

/** The link creative's copy and button, as deploy_campaign names them. */
function linkSource(
  args: CreateAdCreativeArgs,
  linkData: NonNullable<
    NonNullable<CreateAdCreativeArgs["objectStorySpec"]>["link_data"]
  >,
  bound: Pick<
    LinkCreativeSource,
    "images" | "instagramUserId" | "pageId" | "urlTags"
  >
): LinkCreativeSource {
  return {
    ...bound,
    ...(args.callToAction ? { callToActionType: args.callToAction.type } : {}),
    ...(linkData.description ? { description: linkData.description } : {}),
    ...(linkData.name ? { headline: linkData.name } : {}),
    linkUrl: linkData.link,
    name: args.name,
    primaryText: linkData.message,
  };
}

const POST_NOT_PROMOTABLE =
  "objectStoryId: Meta says this post can't be promoted; pass the promotable_id of an eligible Page feed post from GET /<pageId>/posts?fields=promotable_id,is_eligible_for_promotion";
const POST_PROMOTED_UNDER_OTHER_ID =
  "objectStoryId: Meta promotes this post under its promotable_id; pass that id, from GET /<pageId>/posts?fields=promotable_id,is_eligible_for_promotion";

/**
 * The post id Meta promotes, from a bare id on the Project Page or a full
 * `<pageId>_<postId>`. Decided without Graph: an id naming another Page
 * refuses before any request.
 */
function projectStoryId(requested: string, pageId: string | undefined) {
  if (!pageId) {
    throw new RestrictedTargetError("page_not_configured");
  }
  const storyId = requested.includes("_")
    ? requested
    : `${pageId}_${requested}`;
  if (!storyId.startsWith(`${pageId}_`)) {
    // Decided without Graph, so there is no trace to name.
    throw unverifiedTarget("post_not_on_page");
  }
  return storyId;
}

/**
 * One read of a boost source's ownership evidence. Meta refusing it (a
 * missing permission, an unreadable or deleted object) leaves the source
 * unconfirmed, so it refuses as target_unverified, whichever read it was.
 * A rate limit also stops the boost, but keeps Meta's refusal
 * (provider_refused with Meta's error), so the caller can retry later.
 */
async function ownershipRead<T>(
  send: () => Promise<T>,
  reason?: RefusalReason
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (
      error instanceof MetaAdsApiError &&
      !(error instanceof MetaAdsRateLimitError)
    ) {
      throw new RestrictedTargetError("target_unverified", undefined, {
        ...(reason ? { reason } : {}),
        ...(error.fbtraceId ? { providerRequestId: error.fbtraceId } : {}),
      });
    }
    throw error;
  }
}

/**
 * The token's access to the Project Page, refused with the reason when
 * GET /me/accounts does not hold the Page with the ADVERTISE task. Only this
 * check may use the host's page access client (campaign-write); without one
 * it uses the method's own client. Carries the trace of the deciding page.
 */
async function advertisablePage(
  client: MetaAdsClient,
  pageId: string,
  context: MethodContext | undefined
): Promise<MetaPageAccess & { providerRequestId?: string }> {
  let trace: string | undefined;
  const pageClient = context?.pageAccessClient ?? client;
  const page = await ownershipRead(
    () =>
      pageClient.getPageAccess({
        onRequestId: (requestId) => {
          trace = requestId;
        },
        pageId,
      }),
    "page_read_refused"
  );
  if (page?.id !== pageId) {
    throw unverifiedTarget("page_not_managed", trace);
  }
  if (!page.tasks.includes("ADVERTISE")) {
    throw unverifiedTarget("page_advertise_task_missing", trace);
  }
  return trace ? { ...page, providerRequestId: trace } : page;
}

/**
 * The connection's own Instagram account, when it holds one. An actor counts
 * only as a valid numeric id: any other value, such as " ", stops the step
 * before any send rather than counting as an account or as none.
 */
function configuredInstagram(
  context: MethodContext | undefined
): string | undefined {
  const value = context?.instagramUserId;
  if (value === undefined || value === "") {
    return;
  }
  if (!id.safeParse(value).success) {
    throw unverifiedTarget("instagram_account_invalid");
  }
  return value;
}

const NO_INSTAGRAM_IDENTITY =
  'placements: no Instagram identity. The Project has no Instagram account and its Page has no Page-backed Instagram account. Create a Page-backed Instagram account in Ads Manager (Instagram profile: Use Facebook Page), or drop Instagram placements (publisher_platforms ["facebook"])';

// Shown as the observed value when a boost that sent the Project's
// Instagram account reads back with none, so the ambiguous result itself
// says what to do (#3205). Printable and within the ledger's bounds.
const MISSING_PROJECT_ACTOR =
  'none. The creative has no Instagram account and Loop cannot add one to it: create a new creative with createAdCreative, or use an ad set with publisher_platforms ["facebook"]';

/**
 * Why a boost creative's Instagram actor is not the Project's account it
 * sent, as a mismatch, or undefined when it matches or none was required.
 */
function projectActorMismatch(
  expected: string | undefined,
  observed: unknown
): VerificationMismatch | undefined {
  if (expected === undefined || observed === expected) {
    return;
  }
  return observed === undefined || observed === null || observed === ""
    ? {
        key: "instagram_user_id",
        expected: shown(expected),
        observed: MISSING_PROJECT_ACTOR,
      }
    : mismatch("instagram_user_id", expected, observed);
}

/** Automatic placements (no list) include Instagram. */
const includesInstagram = (platforms: readonly string[] | undefined) =>
  !platforms || platforms.includes("instagram");

/**
 * The Instagram identity a Page-only Project's ads use: the Project's own
 * Instagram account when the connection holds one, otherwise the Page's
 * page-backed Instagram account, the identity behind Ads Manager's
 * "Instagram profile: Use Facebook Page". The Page must be the Project's,
 * with the ADVERTISE task, before Loop reads it. Meta refusing that read
 * leaves no identity (a rate limit still stops the call), so a step that
 * needs one refuses rather than guessing. Loop never creates one.
 * https://developers.facebook.com/documentation/ads-commerce/instagram/ads-api/guides/pages-ig-account
 */
async function instagramIdentity(
  client: MetaAdsClient,
  pageId: string | undefined,
  context: MethodContext | undefined,
  confirmed?: MetaPageAccess
): Promise<string | undefined> {
  const own = configuredInstagram(context);
  if (!pageId) {
    return own;
  }
  // The Project Page is checked whichever identity applies.
  const page = confirmed ?? (await advertisablePage(client, pageId, context));
  if (page.id !== pageId || !page.tasks.includes("ADVERTISE")) {
    throw unverifiedTarget("page_not_managed");
  }
  if (own) {
    return own;
  }
  try {
    const account = await client.getPageBackedInstagramAccount({
      pageId,
      ...(page.accessToken ? { accessToken: page.accessToken } : {}),
    });
    return account && id.safeParse(account.id).success ? account.id : undefined;
  } catch (error) {
    if (
      error instanceof MetaAdsApiError &&
      !(error instanceof MetaAdsRateLimitError)
    ) {
      return;
    }
    throw error;
  }
}

/**
 * Positive Meta evidence that the Project Page published the post and that
 * Meta promotes it under exactly this id, as deploy_post_campaign requires.
 * A post id naming another Page refuses before any Graph call. A System
 * User cannot read a Page post, so Loop derives the Page's token from
 * me/accounts for this read only and never stores or returns it.
 */
async function verifiedPagePost(
  client: MetaAdsClient,
  requested: string,
  pageId: string | undefined,
  context: MethodContext | undefined
): Promise<{ storyId: string; page: MetaPageAccess }> {
  const storyId = projectStoryId(requested, pageId);
  const access = await advertisablePage(client, pageId ?? "", context);
  if (!access.accessToken) {
    throw unverifiedTarget("page_token_missing", access.providerRequestId);
  }
  const { accessToken } = access;
  const post = await ownershipRead(
    () => client.getPagePost({ accessToken, postId: storyId }),
    "post_read_refused"
  );
  if (post.from?.id !== pageId) {
    throw unverifiedTarget("post_not_on_page", post.providerRequestId);
  }
  if (post.is_eligible_for_promotion === false) {
    throw invalidInput(POST_NOT_PROMOTABLE, {
      reason: "post_not_promotable",
      ...(post.providerRequestId
        ? { providerRequestId: post.providerRequestId }
        : {}),
    });
  }
  if (
    post.is_eligible_for_promotion !== true ||
    post.promotable_id === undefined
  ) {
    throw unverifiedTarget(
      "post_promotion_unconfirmed",
      post.providerRequestId
    );
  }
  if (post.promotable_id !== storyId) {
    throw invalidInput(POST_PROMOTED_UNDER_OTHER_ID, {
      reason: "post_promoted_under_other_id",
      ...(post.providerRequestId
        ? { providerRequestId: post.providerRequestId }
        : {}),
    });
  }
  return { storyId, page: access };
}

/**
 * Positive Meta evidence that the media belongs to the Project's Instagram
 * account, which the ad account lists in instagram_accounts. Only these two
 * reads run before the decision. A media whose owner Meta does not report,
 * or either read Meta refuses (the token may lack instagram_basic), refuses
 * as target_unverified: no boost write is sent without the owner confirmed. Returns the Project's
 * Instagram account id.
 */
async function verifiedInstagramMedia(
  client: MetaAdsClient,
  mediaId: string,
  context: MethodContext | undefined
): Promise<string> {
  const instagramUserId = configuredInstagram(context);
  if (!instagramUserId) {
    throw new RestrictedTargetError("page_not_configured");
  }
  let accountsTrace: string | undefined;
  const accounts = await ownershipRead(
    () =>
      client.listInstagramAccounts({
        lookingFor: instagramUserId,
        onRequestId: (trace) => {
          accountsTrace = trace;
        },
      }),
    "instagram_accounts_read_refused"
  );
  if (!accounts.some((account) => account.id === instagramUserId)) {
    throw unverifiedTarget("instagram_account_not_listed", accountsTrace);
  }
  const media = await ownershipRead(
    () => client.getInstagramMedia({ mediaId }),
    "instagram_media_read_refused"
  );
  const owner = media.owner?.id;
  if (owner !== instagramUserId) {
    throw unverifiedTarget(
      "instagram_media_not_owned",
      media.providerRequestId
    );
  }
  return instagramUserId;
}

/** A post or Instagram creative, its source confirmed as the Project's. */
async function boostCreative(
  client: MetaAdsClient,
  args: CreateAdCreativeArgs,
  pageId: string,
  context: MethodContext | undefined
): Promise<CreateAdCreativeInput> {
  if (args.sourceInstagramMediaId) {
    return {
      instagramUserId: await verifiedInstagramMedia(
        client,
        args.sourceInstagramMediaId,
        context
      ),
      name: args.name,
      objectId: pageId,
      sourceInstagramMediaId: args.sourceInstagramMediaId,
      ...button(args),
    };
  }
  const { storyId, page } = await verifiedPagePost(
    client,
    args.objectStoryId ?? "",
    pageId,
    context
  );
  // A Page post boost runs in Instagram placements under the Project's own
  // Instagram account, or, with only a Page, under the Page's page-backed
  // account when it has one. deploy_post_campaign sends none; without one,
  // createAd refuses the creative under Instagram placements and the agent
  // has no creative it could make instead (#3170).
  const instagramUserId = await instagramIdentity(
    client,
    pageId,
    context,
    page
  );
  return {
    ...(instagramUserId ? { instagramUserId } : {}),
    name: args.name,
    objectStoryId: storyId,
    ...button(args),
  };
}

/**
 * The image at imageUrl, fetched by the host and checked against sha256.
 * Needs no Graph request: changed bytes refuse before any.
 */
async function checkedImage(
  args: z.output<typeof uploadAdImageInput>,
  context: MethodContext | undefined
) {
  const fetchImage = context?.fetchImage;
  if (!fetchImage) {
    throw invalidInput("imageUrl: image upload is unavailable here");
  }
  let image: Awaited<ReturnType<typeof fetchImage>>;
  try {
    image = await fetchImage(args.imageUrl);
  } catch {
    throw invalidInput(
      "imageUrl: Loop could not fetch a PNG, JPEG or GIF of at most 5 MB from this https URL"
    );
  }
  if (image.sha256 !== args.sha256) {
    throw invalidInput("sha256: does not match the image at imageUrl");
  }
  return image;
}

/**
 * The video at videoUrl, fetched by the host and checked against sha256.
 * Needs no Graph request: an unsupported or changed video refuses before
 * any, with the fixed reason video_unsupported.
 */
async function checkedVideo(
  args: z.output<typeof uploadAdVideoInput>,
  context: MethodContext | undefined
) {
  const unsupported = (field: "sha256" | "videoUrl") =>
    invalidInput(`${field}: ${REFUSAL_REASONS.video_unsupported}`, {
      reason: "video_unsupported",
    });
  const fetchVideo = context?.fetchVideo;
  if (!fetchVideo) {
    throw invalidInput("videoUrl: video upload is unavailable here");
  }
  let video: Awaited<ReturnType<typeof fetchVideo>>;
  try {
    video = await fetchVideo(args.videoUrl);
  } catch {
    throw unsupported("videoUrl");
  }
  if (video.sha256 !== args.sha256) {
    throw unsupported("sha256");
  }
  return video;
}

/** The video's filename: label, the first 12 hex of sha256, extension. */
function videoFilename(
  args: z.output<typeof uploadAdVideoInput>,
  contentType: "video/mp4" | "video/quicktime"
) {
  const extension = contentType === "video/quicktime" ? "mov" : "mp4";
  return `${args.label}-${args.sha256.slice(0, 12)}.${extension}`;
}

/** The refusal a post id on another Page earns, before any Graph request. */
async function checkPostIdBeforeGraph(
  objectStoryId: string | undefined,
  pageId: string | undefined
) {
  await Promise.resolve();
  if (objectStoryId !== undefined) {
    projectStoryId(objectStoryId, pageId);
  }
}

const accountReadInput = z.strictObject({}).optional();

const listAdImagesInput = z.strictObject({
  hashes: z
    .array(imageHash)
    .min(1)
    .max(50)
    .refine(distinct, "must not repeat a hash")
    .optional(),
  limit: z.int().min(1).max(100).optional(),
});
const DEFAULT_IMAGE_LIMIT = 100;
const listedImage = z.object({
  hash: imageHash,
  name: z.string().max(255).optional(),
  width: z.int().nonnegative().optional(),
  height: z.int().nonnegative().optional(),
  status: z
    .string()
    .regex(/^[A-Z_]{1,32}$/u)
    .optional(),
  created_time: graphTime.optional(),
});

const searchAdTargetingInput = z
  .strictObject({
    kind: z.enum(["region", "locale"]),
    query: z.string().trim().min(1).max(100),
    countryCode: z
      .string()
      .refine(isIsoCountryCode, "must be an ISO 3166-1 alpha-2 country code")
      .optional(),
    limit: z.int().min(1).max(50).optional(),
  })
  .refine((args) => args.kind === "region" || !args.countryCode, {
    path: ["countryCode"],
    message: 'applies only to kind "region"',
  });
const DEFAULT_SEARCH_LIMIT = 25;

interface TargetingMatch {
  key: number | string;
  name: string;
  countryCode?: string;
  countryName?: string;
}
const regionMatch = z.object({
  key: graphKey.pipe(regionKey),
  name: z.string().max(200),
  type: z.literal("region").optional(),
  country_code: z.string().max(8).optional(),
  country_name: z.string().max(200).optional(),
});
const localeMatch = z.object({
  key: z
    .union([z.int(), z.string().regex(/^\d{1,5}$/u)])
    .transform(Number)
    .pipe(localeKey),
  name: z.string().max(200),
});

function localeMatches(row: unknown): TargetingMatch[] {
  const locale = localeMatch.safeParse(row);
  return locale.success ? [locale.data] : [];
}

function regionMatches(row: unknown): TargetingMatch[] {
  const region = regionMatch.safeParse(row);
  if (!region.success) {
    return [];
  }
  const { country_code: countryCode, country_name: countryName } = region.data;
  return [
    {
      key: region.data.key,
      name: region.data.name,
      ...(countryCode ? { countryCode } : {}),
      ...(countryName ? { countryName } : {}),
    },
  ];
}

// A creative as Meta reads it back, in createAdCreative's terms, so a
// caller can check a write: its Page, Instagram actor, button, link and
// url_tags, and for a placement asset feed which image serves where.
// Each part Loop cannot read is left out rather than guessed.
// A link or query string read back: a parameter under a sensitive key name
// keeps its key and loses its value, by the shared key policy.
const readbackLink = z.string().max(2048).transform(redactQueryKeys);
const readbackButton = z.object({
  type: z.string().regex(/^[A-Z_]{1,64}$/u),
  value: z.object({ link: readbackLink.optional() }).optional(),
});
const readbackStorySpec = z.object({
  instagram_user_id: id.optional(),
  link_data: z
    .object({
      call_to_action: readbackButton.optional(),
      image_hash: imageHash.optional(),
      link: readbackLink.optional(),
    })
    .optional(),
  page_id: id.optional(),
  video_data: z
    .object({ call_to_action: readbackButton.optional() })
    .optional(),
});
const readbackLabel = z.object({ name: z.string().max(100) });
const readbackPlacementList = z.array(placementValue).max(40).optional();
const readbackAssetFeed = z.object({
  asset_customization_rules: z
    .array(
      z.object({
        customization_spec: z
          .object({
            audience_network_positions: readbackPlacementList,
            facebook_positions: readbackPlacementList,
            instagram_positions: readbackPlacementList,
            messenger_positions: readbackPlacementList,
            publisher_platforms: readbackPlacementList,
          })
          .optional(),
        image_label: readbackLabel.optional(),
      })
    )
    .max(20)
    .optional(),
  call_to_action_types: z
    .array(z.string().regex(/^[A-Z_]{1,64}$/u))
    .max(10)
    .optional(),
  images: z
    .array(
      z.object({
        adlabels: z.array(readbackLabel).max(10).optional(),
        hash: imageHash.optional(),
      })
    )
    .max(20)
    .optional(),
  link_urls: z
    .array(
      z.object({
        url_tags: readbackLink.optional(),
        website_url: readbackLink.optional(),
      })
    )
    .max(10)
    .optional(),
});

type ReadbackAssetFeed = z.output<typeof readbackAssetFeed>;

/** The entries whose value Loop read, so an unread part is left out. */
function readEntries(entries: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(entries).filter(([, value]) => value !== undefined)
  );
}

// Meta's customization_spec keys, by the name createAdCreative takes.
const PLACEMENT_KEYS = [
  ["publisherPlatforms", "publisher_platforms"],
  ["facebookPositions", "facebook_positions"],
  ["instagramPositions", "instagram_positions"],
  ["audienceNetworkPositions", "audience_network_positions"],
  ["messengerPositions", "messenger_positions"],
] as const;

/** Each image of an asset feed with the placements its rule serves it in. */
function placementImagesView(feed: ReadbackAssetFeed | undefined) {
  const rules = feed?.asset_customization_rules;
  if (!(feed && rules?.length)) {
    return;
  }
  return rules.map(({ customization_spec: spec = {}, image_label }) => {
    const label = image_label?.name;
    const image = feed.images?.find(({ adlabels }) =>
      adlabels?.some((adlabel) => adlabel.name === label)
    );
    return readEntries({
      label,
      imageHash: image?.hash,
      placements: readEntries(
        Object.fromEntries(
          PLACEMENT_KEYS.map(([field, key]) => [field, spec[key]])
        )
      ),
    });
  });
}

const buttonType = z.string().regex(/^[A-Z_]{1,64}$/u);

/** The creative's button: the link ad's, the creative's or the feed's. */
function callToActionView(
  creative: MetaAdCreative,
  story: z.output<typeof readbackStorySpec> | undefined,
  feed: ReadbackAssetFeed | undefined
) {
  const linkButton =
    story?.link_data?.call_to_action ??
    story?.video_data?.call_to_action ??
    readbackButton.safeParse(creative.call_to_action).data;
  if (linkButton) {
    return readEntries({
      type: linkButton.type,
      link: linkButton.value?.link,
    });
  }
  const [feedType] = feed?.call_to_action_types ?? [];
  if (feedType) {
    return readEntries({
      type: feedType,
      link: feed?.link_urls?.[0]?.website_url,
    });
  }
  const type = buttonType.safeParse(creative.call_to_action_type).data;
  return type ? { type } : null;
}

function creativeView(creative: MetaAdCreative) {
  const story = readbackStorySpec.safeParse(creative.object_story_spec).data;
  const feed = readbackAssetFeed.safeParse(creative.asset_feed_spec).data;
  const feedLink = feed?.link_urls?.[0];
  // The shared filter runs before Loop returns any readback text.
  return redactSensitive(
    readEntries({
      id: creative.id,
      // Bounded as createAdCreative bounds the name it sends.
      name: name.safeParse(creative.name).data,
      // A boost names its Page on object_id, not in a story spec.
      pageId: story?.page_id ?? id.safeParse(creative.object_id).data ?? null,
      instagramUserId:
        id.safeParse(creative.instagram_user_id).data ??
        story?.instagram_user_id ??
        null,
      callToAction: callToActionView(creative, story, feed),
      link: story?.link_data?.link ?? feedLink?.website_url,
      urlTags:
        readbackLink.safeParse(creative.url_tags).data ?? feedLink?.url_tags,
      imageHash: story?.link_data?.image_hash,
      placementImages: placementImagesView(feed),
      cards: cardsView(creative),
      videoId:
        readbackVideo.safeParse(creative.object_story_spec).data?.video_data
          .video_id ?? id.safeParse(creative.video_id).data,
      objectStoryId: postId.safeParse(creative.object_story_id).data,
      // The Page post Meta runs the ad on, which the boost check accepts
      // when Meta reports no object_story_id. Never merged into it.
      effectiveObjectStoryId: postId.safeParse(
        creative.effective_object_story_id
      ).data,
      sourceInstagramMediaId: id.safeParse(creative.source_instagram_media_id)
        .data,
    })
  ) as Record<string, unknown> & { id: string };
}

// A carousel's cards and a video creative's video as Meta reads them back.
const readbackCard = z.object({
  description: z.string().max(1000).optional(),
  image_hash: z.string().max(64).optional(),
  // Raw, so the comparison sees exactly what Meta holds; a link is redacted
  // only where it is shown (cardsView and a mismatch).
  link: z.string().max(2048).optional(),
  name: z.string().max(1000).optional(),
});
const readbackCards = z.object({
  link_data: z.object({
    child_attachments: z.array(readbackCard).max(MAX_READBACK_CARDS),
  }),
});
const readbackVideo = z.object({
  video_data: z.object({ video_id: id }),
});

type CarouselCard = z.output<typeof carouselCard>;

/**
 * The first way the created carousel differs from the cards sent: their
 * count, or a card's link, headline or image, in order. Meta may omit a
 * card's image hash on readback; one it reports must match. Unreadable
 * cards count as a mismatch.
 */
function carouselMismatch(
  creative: MetaAdCreative,
  cards: readonly CarouselCard[]
): VerificationMismatch | undefined {
  const parsed = readbackCards.safeParse(creative.object_story_spec).data;
  const observed = parsed?.link_data.child_attachments;
  if (!observed || observed.length !== cards.length) {
    return mismatch("child_attachments", cards.length, observed?.length);
  }
  for (const [index, card] of cards.entries()) {
    const actual = observed[index];
    const pairs = [
      ["link", card.link, actual?.link],
      ["name", card.name, actual?.name],
      ["image_hash", card.image_hash, actual?.image_hash ?? card.image_hash],
    ] as const;
    for (const [key, expected, value] of pairs) {
      if (value !== expected) {
        return key === "link"
          ? mismatch(
              `child_attachments.${index}.link`,
              redactQueryKeys(expected),
              value === undefined ? undefined : redactQueryKeys(value)
            )
          : mismatch(`child_attachments.${index}.${key}`, expected, value);
      }
    }
  }
  return undefined;
}

/**
 * Whether the created video creative holds exactly the video sent, in its
 * story spec and, when Meta reports one, its top-level video_id.
 */
function videoMismatch(
  creative: MetaAdCreative,
  videoId: string
): VerificationMismatch | undefined {
  const parsed = readbackVideo.safeParse(creative.object_story_spec).data;
  const observed = parsed?.video_data.video_id;
  if (observed !== videoId) {
    return mismatch("video_data.video_id", videoId, observed);
  }
  if (creative.video_id !== undefined && creative.video_id !== videoId) {
    return mismatch("video_id", videoId, creative.video_id);
  }
  return undefined;
}

/** A carousel's cards, in createAdCreative's terms, as Meta reads them. */
function cardsView(creative: MetaAdCreative) {
  const parsed = readbackCards.safeParse(creative.object_story_spec).data;
  return parsed?.link_data.child_attachments.map((card) =>
    readEntries({
      link: card.link === undefined ? undefined : redactQueryKeys(card.link),
      name: card.name,
      imageHash: imageHash.safeParse(card.image_hash).data,
      description: card.description,
    })
  );
}

const methods = {
  ...metaCodeModeReads,
  getAdAccount: {
    description:
      "Read the connected ad account and the identities its ads use: name, currency (the unit of every budget and bid), accountStatus, timezoneName, pageId (the Project Page that link creatives and boosts use, or null), instagramUserId (the Instagram account Loop sends on link creatives and Page post boosts, or null) and instagramIdentity. instagramIdentity is instagram_account when the Project's connection holds an Instagram account; page_backed_instagram_account when it holds none and the Page has a Page-backed Instagram account (Ads Manager's \"Instagram profile: Use Facebook Page\"), whose id is then instagramUserId; or none, when only Facebook placements can run. Loop confirms that Meta reports the connected account, and that the Page is the Project's, before returning them. Every read uses the Project's report-read credential, except the Page check (GET /me/accounts with the ADVERTISE task), which asks the Project's campaign-write credential when Code Mode writes are on for the caller. A refusal returns target_unverified with the reason (such as page_not_managed or page_advertise_task_missing) and, for the Project's own Page, Meta's trace.",
    inputSchema: accountReadInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    pageCheckCredential: "campaign-write",
    usesCurrency: false,
    prepare: (client, input, accountId, pageId, context) => {
      accountReadInput.parse(input);
      return Promise.resolve({
        run: async () => {
          const account = await client.getAdAccount();
          if (
            account.account_id !== accountId ||
            account.id !== `act_${accountId}`
          ) {
            throw unverifiedTarget(
              "account_mismatch",
              account.providerRequestId
            );
          }
          const own = configuredInstagram(context);
          const instagramUserId =
            (await instagramIdentity(client, pageId, context)) ?? null;
          let identity = "none";
          if (own) {
            identity = "instagram_account";
          } else if (instagramUserId) {
            identity = "page_backed_instagram_account";
          }
          return {
            providerRequestId: account.providerRequestId,
            success: true,
            value: {
              name: account.name,
              currency: account.currency,
              accountStatus: account.account_status,
              timezoneName: account.timezone_name,
              pageId: pageId ?? null,
              instagramUserId,
              instagramIdentity: identity,
            },
          };
        },
      });
    },
  },
  listAdImages: {
    description:
      "List the ad account's images for createAdCreative: each image's imageHash, name, width, height, status and createdTime. Pass hashes to read only those images. Loop refuses with target_unverified when Meta reports an image of another account. Returns at most limit images (100 by default and at most); check truncated.",
    inputSchema: listAdImagesInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    usesCurrency: false,
    prepare: (client, input, accountId) => {
      const args = listAdImagesInput.parse(input);
      const limit = args.limit ?? DEFAULT_IMAGE_LIMIT;
      return Promise.resolve({
        run: async () => {
          let truncated = false;
          let providerRequestId: string | undefined;
          const rows = await client.listAdImages({
            ...(args.hashes ? { hashes: args.hashes } : {}),
            maxResults: limit,
            onRequestId: (trace) => {
              providerRequestId = trace;
            },
            onTruncated: () => {
              truncated = true;
            },
            pageSize: limit,
          });
          const images = rows.slice(0, limit).map((row) => {
            // account_id binds each image to the Project's ad account.
            const image = listedImage.safeParse(row);
            if (
              row.account_id?.replace(/^(?:act_)+/u, "") !== accountId ||
              !image.success
            ) {
              throw new RestrictedTargetError();
            }
            const { hash, created_time: createdTime, ...rest } = image.data;
            return {
              imageHash: hash,
              ...rest,
              ...(createdTime ? { createdTime } : {}),
            };
          });
          return {
            providerRequestId,
            success: true,
            value: {
              images,
              imageCount: images.length,
              limit,
              truncated: truncated || rows.length > limit,
            },
          };
        },
      });
    },
  },
  searchAdTargeting: {
    description:
      'Find Meta\'s keys for createAdSet targeting by name, with no write. kind "region" searches regions (GET /search?type=adgeolocation, location_types ["region"]) and takes an optional countryCode; each match has key (for targeting.geo_locations.regions [{key}]), name, countryCode and countryName. kind "locale" searches languages (GET /search?type=adlocale); each match has key (for targeting.locales) and name. Returns at most limit matches (25 by default, at most 50).',
    inputSchema: searchAdTargetingInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    usesCurrency: false,
    prepare: (client, input) => {
      const args = searchAdTargetingInput.parse(input);
      const limit = args.limit ?? DEFAULT_SEARCH_LIMIT;
      return Promise.resolve({
        run: async () => {
          let providerRequestId: string | undefined;
          const rows = await client.searchAdTargeting({
            kind: args.kind,
            limit,
            onRequestId: (trace) => {
              providerRequestId = trace;
            },
            query: args.query,
            ...(args.countryCode ? { countryCode: args.countryCode } : {}),
          });
          // Only matches of the requested kind, in the shape createAdSet takes.
          const matches = rows
            .slice(0, limit)
            .flatMap((row) =>
              args.kind === "locale" ? localeMatches(row) : regionMatches(row)
            );
          return {
            providerRequestId,
            success: true,
            value: { matches, matchCount: matches.length },
          };
        },
      });
    },
  },
  getCampaign: read(
    "Read a campaign's status, bid_strategy, aggregate dates from its ad sets and budgets in Meta minor units. bid_strategy is set when the campaign carries the budget.",
    z.strictObject({ campaignId: id }),
    async (client, { campaignId }) =>
      campaignReadback.parse(await checkCampaign(client, campaignId))
  ),
  getAdSet: read(
    "Read an ad set's status, schedule, budgets in Meta minor units and the audience Meta holds, to verify a write: targeting.geo_locations (countries, regions with Meta's key, name and country, location_types, and otherKeys naming any other inclusion such as cities or zips), targeting.locales, targeting.age_min and age_max, placements (targeting.publisher_platforms and the *_positions lists; absent means automatic placements) and targeting.targeting_automation.advantage_audience (0 keeps the stated audience).",
    z.strictObject({ adSetId: id }),
    async (client, { adSetId }) => {
      const { adSet } = await checkAdSet(client, adSetId);
      return adSetReadback.parse(adSet);
    }
  ),
  getAd: read(
    "Read an ad's status, parents and current creative ID.",
    z.strictObject({ adId: id }),
    async (client, { adId }) => adReadback.parse(await checkAd(client, adId))
  ),
  getAdCreative: read(
    "Read an ordinary creative in this account back, to verify a createAdCreative: id, name (at most 255 characters), pageId (the Page it runs on, from the story spec or, for a boost, object_id), instagramUserId (the Instagram actor Meta holds, or null: Facebook placements only), callToAction ({type, link}, or null), link and urlTags, imageHash for a single-image link creative, and placementImages for a creative with an image per placement ({label, imageHash, placements: {publisherPlatforms, facebookPositions, instagramPositions, audienceNetworkPositions, messengerPositions}}, as createAdCreative takes them). A carousel also returns cards ({link, name, imageHash, description}, in Meta's order) and a video creative videoId. A boost creative also returns objectStoryId (the post requested) or sourceInstagramMediaId, and effectiveObjectStoryId (the Page post Meta runs the ad on) when Meta reports it. The value of a link or urlTags parameter under a credential-like key name reads [redacted]. A field Meta omits, or reports in a shape Loop cannot read, is left out.",
    z.strictObject({ creativeId: id }),
    async (client, { creativeId }) =>
      creativeView(await checkCreative(client, creativeId))
  ),
  verifyBoostSource: {
    description:
      "The first step of a boost script: confirm that a post or Instagram media is the Project's to boost, with no write. Then call createAdCreative, which needs no campaign and repeats this check, and only then createCampaign, createAdSet and createAd: a source the creative's check refuses leaves no campaign or ad set. A parent that fails after the creative exists leaves the creative, which a later ad can reuse; the order does not make the boost atomic. Set exactly one source. objectStoryId: Loop refuses a post id naming another Page before any Graph request, then confirms with Meta that the Project Page published the post and that Meta promotes it under exactly that id. sourceInstagramMediaId: Loop reads only the ad account's instagram_accounts and the media, and confirms that Meta reports the media under the Project's Instagram account. Another Page or owner, no owner, or any ownership read Meta refuses returns target_unverified with the reason (such as post_not_on_page, post_promotion_unconfirmed or instagram_media_not_owned); the Page check alone asks the Project's campaign-write credential when Code Mode writes are on for the caller, and every other read uses report-read; a rate limit returns provider_refused with Meta's error. Returns the confirmed objectStoryId, or sourceInstagramMediaId with the Project's instagramUserId.",
    inputSchema: verifyBoostSourceInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    // It confirms a source for the creative write: its Page check asks the
    // write's credential when writes are effective. Its other reads do not.
    pageCheckCredential: "campaign-write",
    usesCurrency: false,
    checkBeforeGraph: (input, pageId) =>
      checkPostIdBeforeGraph(
        verifyBoostSourceInput.parse(input).objectStoryId,
        pageId
      ),
    prepare: async (client, input, _accountId, pageId, context) => {
      const args = verifyBoostSourceInput.parse(input);
      if (!pageId) {
        throw new RestrictedTargetError("page_not_configured");
      }
      const mediaId = args.sourceInstagramMediaId;
      const value = mediaId
        ? {
            instagramUserId: await verifiedInstagramMedia(
              client,
              mediaId,
              context
            ),
            sourceInstagramMediaId: mediaId,
          }
        : {
            objectStoryId: await verifiedPagePost(
              client,
              args.objectStoryId ?? "",
              pageId,
              context
            ).then(({ storyId }) => storyId),
          };
      return {
        objectId: pageId,
        run: () =>
          Promise.resolve({
            success: true,
            // A post id carries an underscore, which no activity id may hold.
            ...(mediaId ? { returnedObjectIds: [mediaId] } : {}),
            value,
          }),
      };
    },
  },
  createCampaign: {
    description: `Create a paused ordinary campaign. Specify budgets in account currency units. With a campaign budget, the campaign controls bidding and bidStrategy defaults to LOWEST_COST_WITHOUT_CAP; its ad sets then take no bidStrategy or bidAmount. Without a campaign budget, isAdSetBudgetSharingEnabled defaults to false. ${budgetMinimumGuidance} ${campaignScheduleGuidance} ${validateFirstGuidance}`,
    inputSchema: createCampaignInput,
    invalidInputMessage: campaignInputMessage,
    rwClass: "write",
    prepare: async (client, input, accountId, _pageId, context) => {
      const { validateFirst: validate, ...args } =
        createCampaignInput.parse(input);
      if (args.dailyBudget === undefined && args.lifetimeBudget === undefined) {
        args.isAdSetBudgetSharingEnabled ??= false;
      } else {
        // Without a campaign bid strategy, Meta demands a bid on every ad set.
        args.bidStrategy ??= "LOWEST_COST_WITHOUT_CAP";
      }
      const account = await client.getAdAccount();
      if (
        account.account_id !== accountId ||
        account.id !== `act_${accountId}`
      ) {
        throw new RestrictedTargetError();
      }
      return {
        run: async () =>
          createResult(
            await validatedCreate(
              client,
              validate,
              { input: args, kind: "campaign" },
              () => client.createCampaign(args),
              validationAudit(context)
            )
          ),
      };
    },
  },
  createAdSet: {
    description: `Create a paused ad set in an ordinary campaign. Specify budgets and bids in account currency units. Under a campaign with a campaign budget, the campaign controls bidding: leave bidStrategy and bidAmount off. For a lifetime budget, set startTime and endTime. Placements are automatic unless targeting.publisher_platforms is set. To run on Facebook only, set targeting.publisher_platforms to ["facebook"] and optionally targeting.facebook_positions (for example ["feed"]). Instagram placements (automatic placements include them) need an Instagram identity: the Project's Instagram account, or, for a Project with only a Page, the Page's Page-backed Instagram account (Ads Manager's "Instagram profile: Use Facebook Page"), which Loop reads and attaches itself. With neither, createAd refuses with invalid_input before any write; run on Facebook only, or create the Page-backed account in Ads Manager. getAdAccount reports which identity applies. Loop verifies supplied dates and placements. On provider_ambiguous, inspect the returned ad set ID before retrying. targeting.targeting_automation.advantage_audience defaults to 0 to keep the stated audience. Set it to 1 to allow expansion. For a boost of an existing post (a createAdCreative with objectStoryId or sourceInstagramMediaId), set destinationType ON_POST for an OUTCOME_ENGAGEMENT campaign or WEBSITE for OUTCOME_TRAFFIC, as deploy_post_campaign does: Loop then promotes the Project Page, and publisher_platforms should name only the post's platform. targeting.geo_locations takes countries, regions (1 to 100 Meta region keys as {key}, from GET /search?type=adgeolocation) or both, and targeting.locales takes 1 to 50 Meta locale keys (GET /search?type=adlocale) to reach people by language; Loop never widens a region to its country and verifies the audience on readback: geo_locations must hold exactly the requested countries and regions and no other inclusion such as cities, zips or country_groups (field regions, or countries when only countries were requested), and locales exactly those requested (field locales). Meta's region name and country, location_types drawn from home, recent and frequently_in (never travel_in) and an empty inclusion list pass. A provider_ambiguous result names the key that differed (mismatch.key) with the expected and observed values; read the ad set back with getAdSet before retrying. ${budgetMinimumGuidance} ${validateFirstGuidance}`,
    inputSchema: createAdSetInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    prepare: async (client, input, _accountId, pageId, context) => {
      const { validateFirst: validate, ...args } =
        createAdSetInput.parse(input);
      if (args.destinationType && !pageId) {
        throw new RestrictedTargetError("page_not_configured");
      }
      const campaign = await checkCampaign(client, args.campaignId);
      const bidField = args.bidStrategy ? "bidStrategy" : "bidAmount";
      if (hasCampaignBudget(campaign) && (args.bidStrategy || args.bidAmount)) {
        throw invalidInput(
          `${bidField}: the campaign has a campaign budget, so the campaign controls bidding. Leave bidStrategy and bidAmount off the ad set; change the campaign's bidStrategy with updateCampaign.`
        );
      }
      const sent =
        args.destinationType && pageId
          ? { ...args, promotedObject: { page_id: pageId } }
          : args;
      return {
        objectId: args.campaignId,
        run: async () =>
          withAdSetVerification(
            client,
            args,
            createResult(
              await validatedCreate(
                client,
                validate,
                { input: sent, kind: "adSet" },
                () => client.createAdSet(sent),
                validationAudit(context)
              )
            )
          ),
      };
    },
  },
  uploadAdImage: {
    description:
      "Upload a PNG, JPEG or GIF of at most 5 MB from a public https URL to the ad account's images, for createAdCreative. Pass the file's lowercase hex SHA-256: Loop fetches the URL before any write (at most 3 redirects, each https to a public host), refuses changed bytes with invalid_input, and uploads exactly the bytes it checked. label names the upload, as deploy_campaign's image label does (default image). Returns the image's imageHash. Loop verifies the image on readback.",
    inputSchema: uploadAdImageInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    usesCurrency: false,
    checkBeforeGraph: async (input, _pageId, context) => {
      await checkedImage(uploadAdImageInput.parse(input), context);
    },
    prepare: async (client, input, accountId, _pageId, context) => {
      const args = uploadAdImageInput.parse(input);
      // The image's bytes are checked before any Graph request.
      const { bytes } = await checkedImage(args, context);
      const account = await client.getAdAccount();
      if (
        account.account_id !== accountId ||
        account.id !== `act_${accountId}`
      ) {
        throw new RestrictedTargetError();
      }
      const filename = imageFilename(args);
      return {
        run: async () => {
          const uploaded = await client.uploadAdImage({
            bytes: bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength
            ) as ArrayBuffer,
            filename,
          });
          const { providerRequestId } = uploaded;
          const hash = imageHash.safeParse(
            Object.values(uploaded.images ?? {})[0]?.hash
          );
          if (!hash.success) {
            throw new MetaAdsAmbiguousWriteError({
              method: "POST",
              path: "adimages",
              providerRequestId,
            });
          }
          return withVerification(
            {
              providerRequestId,
              success: true,
              value: { imageHash: hash.data },
            },
            hash.data,
            ["imageHash"],
            async () => {
              const found = await client.findAdImageByHash({
                hash: hash.data,
              });
              return found?.hash === hash.data ? undefined : "imageHash";
            }
          );
        },
      };
    },
  },
  uploadAdVideo: {
    description:
      "Upload an MP4 or QuickTime (MOV) video of at most 8 MB from a public https URL to the ad account's videos, for a video creative (createAdCreative with objectStorySpec.video_data). Pass the file's lowercase hex SHA-256: Loop fetches the URL before any write (at most 3 redirects, each https to a public host), refuses an unsupported video (another type, a larger file, bytes that are not the declared type, or bytes that do not match sha256) with invalid_input and the fixed reason video_unsupported, and uploads exactly the bytes it checked. label names the upload (default video). Returns the video's videoId. Loop reads the ad account's videos back and reports provider_ambiguous with field videoId when the account does not list it. A 200 answer without a video id is provider_ambiguous and is never resent. Meta processes a video after upload: createAdCreative refuses a video Meta still processes with invalid_input (video_not_ready; retry later), and a video whose processing failed, or whose status is another value or absent, with invalid_input (video_unusable; upload it again).",
    inputSchema: uploadAdVideoInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    usesCurrency: false,
    checkBeforeGraph: async (input, _pageId, context) => {
      await checkedVideo(uploadAdVideoInput.parse(input), context);
    },
    prepare: async (client, input, accountId, _pageId, context) => {
      const args = uploadAdVideoInput.parse(input);
      // The video's bytes are checked before any Graph request.
      const { bytes, contentType } = await checkedVideo(args, context);
      const account = await client.getAdAccount();
      if (
        account.account_id !== accountId ||
        account.id !== `act_${accountId}`
      ) {
        throw new RestrictedTargetError();
      }
      const filename = videoFilename(args, contentType);
      return {
        run: async () => {
          const uploaded = await client.uploadAdVideo({
            bytes: bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength
            ) as ArrayBuffer,
            filename,
          });
          // Only the validated id and the client's transport trace are read;
          // any other answer leaves the upload ambiguous, never resent.
          const answer = uploadedVideoAnswer.safeParse(uploaded);
          const providerRequestId = answer.data?.providerRequestId;
          const videoId = id.safeParse(answer.data?.id);
          if (!videoId.success) {
            throw new MetaAdsAmbiguousWriteError({
              method: "POST",
              path: "advideos",
              providerRequestId,
            });
          }
          return withVerification(
            {
              providerRequestId,
              success: true,
              value: { videoId: videoId.data },
            },
            videoId.data,
            ["videoId"],
            async () => {
              const { video } = await client.findAdVideoById({
                videoId: videoId.data,
              });
              return video?.id === videoId.data ? undefined : "videoId";
            }
          );
        },
      };
    },
  },
  createAdCreative: {
    description:
      "Create an ordinary creative on the Project Page. Set exactly one source. objectStorySpec makes a link creative from an image already in the account (an imageHash from uploadAdImage). Pass campaignId, the campaign the ad will run in, to tag the link: Meta appends url_tags with utm_source and utm_medium from the Project's defaults or Meta's (facebook, paid_social), utm_campaign from the campaign name and utm_content from this creative's name, exactly as deploy_campaign does. Set tracking to override any value, or false to send no url_tags; a parameter the link already carries keeps its value. Without campaignId the link is untagged. objectStoryId boosts an existing Facebook post on the Project Page: pass the promotable_id of an eligible Page feed post (GET /<pageId>/posts?fields=promotable_id,is_eligible_for_promotion); Loop confirms with Meta that the Project Page published it and that it is eligible under exactly that id. sourceInstagramMediaId boosts a post of the Project's Instagram account: Loop confirms the ad account may advertise as that account and that Meta reports the media under it, and refuses when Meta reports another owner, no owner, or refuses either read. Any refused ownership read returns target_unverified. A post or Instagram creative may carry callToAction (a button and https link). Loop refuses a post or media outside the Project before any write, and reads the created post or Instagram creative back. In a boost script, call verifyBoostSource first and this second, before createCampaign: the creative needs no campaign, so a source its own check refuses leaves no campaign or ad set behind. A parent that fails afterwards leaves this creative for reuse. A link creative may carry callToAction, one of deploy_campaign's button types (APPLY_NOW, DONATE_NOW, LEARN_MORE, SIGN_UP, CONTACT_US, GET_QUOTE), which opens link_data.link: leave callToAction.link off or set it to that link. Instead of link_data.image_hash, placementImages takes 2 to 4 images ({label, imageHash from uploadAdImage, placements: {publisherPlatforms, facebookPositions, instagramPositions, audienceNetworkPositions, messengerPositions}}) and needs link_data.name; Loop sends deploy_campaign's asset feed, which serves each image in its placements. Loop attaches the Project's Instagram account itself: to a link creative, as deploy_campaign does, and to a Page post boost, so createAd can run it in Instagram or automatic placements (a boost read back with another Instagram account than the Project's, or none, returns provider_ambiguous with field instagramUserId); the input takes no actor. A Project with only a Page uses the Page's Page-backed Instagram account (Ads Manager's Instagram profile setting Use Facebook Page) on link creatives and Page post boosts when it has one, and sends none when it has none; placementImages that name Instagram then refuse with invalid_input before any write. A carousel sets objectStorySpec.link_data.child_attachments: 2 to 5 cards (Meta's limit for a carousel in a fixed order, Graph API v27.0), each {image_hash from uploadAdImage, link (https), name (the card's headline), description (optional)}, in the order they should show; link_data.link is the carousel's see-more link and link_data.message its primary text. A carousel sets no link_data.image_hash, name or description and no placementImages; callToAction.type puts the button on every card, opening that card's link (leave callToAction.link off). Any other card count refuses with invalid_input and the fixed reason carousel_card_count before any Graph request. Loop sends multi_share_optimized false so Meta keeps the cards' order. A video creative sets objectStorySpec.video_data instead of link_data: {video_id from uploadAdVideo, image_hash (the thumbnail, from uploadAdImage), message, title (optional), link_description (optional)}, and needs callToAction with type and link (the link campaignId tags). Before the write Loop confirms the video is in the ad account (target_unverified with reason video_not_in_account otherwise) and that Meta finished processing it (invalid_input with reason video_not_ready while Meta still processes it, or video_unusable when its processing failed or its status is another value or absent). Loop reads a carousel or video creative back: a Page other than the Project Page returns provider_ambiguous with field pageId; a different card count, or a card whose link, headline or reported image differs at the same position, returns provider_ambiguous with field childAttachments, and a different video returns provider_ambiguous with field videoId; mismatch names the key, such as child_attachments.2.link. On a link, placement-image, carousel or video creative Loop sends destination_spec WEBSITE_AND_SHOP_OPT_OUT, so Meta's Graph API v26.0 shop default cannot send people to a shop instead of the link, and reads it back: any other reported destination returns provider_ambiguous with field destinationSpec. A boost keeps Meta's destination. Set validateFirst to true to have Meta validate the exact create first, as deploy_campaign does; a refused check sends no create. Returns the creative ID, and urlTags when the link is tagged.",
    inputSchema: createAdCreativeInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    usesCurrency: false,
    checkBeforeGraph: async (input, pageId) => {
      const args = createAdCreativeInput.parse(input);
      checkCardCount(args);
      await checkPostIdBeforeGraph(args.objectStoryId, pageId);
    },
    prepare: async (client, input, _accountId, pageId, context) => {
      const args = createAdCreativeInput.parse(input);
      if (args.objectStorySpec) {
        const media = storySpecReadback(args);
        let sent: CreateAdCreativeInput;
        if (args.objectStorySpec.video_data) {
          sent = await videoCreative(client, args, pageId, context);
        } else if (args.objectStorySpec.link_data?.child_attachments) {
          sent = await carouselCreative(client, args, pageId, context);
        } else {
          sent = await linkCreative(client, args, pageId, context);
        }
        return {
          objectId: pageId,
          relatedObjectId: args.campaignId,
          run: async () => {
            const result = createResult(
              await validatedCreate(
                client,
                args.validateFirst,
                { input: sent, kind: "adCreative" },
                () => client.createAdCreative(sent),
                validationAudit(context)
              )
            );
            if (!("id" in result.value)) {
              return result;
            }
            // The ledger names the creative, not the Page it runs on (#3179).
            const created = { ...result, createdObjectId: result.value.id };
            const tagged = sent.urlTags
              ? {
                  ...created,
                  value: { ...result.value, urlTags: sent.urlTags },
                }
              : created;
            // The Page, a carousel's cards and a video's id are read back
            // exactly, and every website creative's destination; any
            // difference leaves the create ambiguous.
            const creativeId = result.value.id;
            let differed: VerificationMismatch | undefined;
            return withVerification(
              tagged,
              creativeId,
              media
                ? [media.field, "pageId", "destinationSpec"]
                : ["destinationSpec"],
              async () => {
                const creative = await client.getAdCreative({ creativeId });
                const found =
                  media?.check(creative) ?? destinationCheck(creative);
                differed = found?.mismatch;
                return found?.field;
              },
              () => differed
            );
          },
        };
      }
      if (!pageId) {
        throw new RestrictedTargetError("page_not_configured");
      }
      const sent = await boostCreative(client, args, pageId, context);
      const field = args.sourceInstagramMediaId
        ? "sourceInstagramMediaId"
        : "objectStoryId";
      // A Page post boost that sent the Project's own Instagram account
      // must read it back (#3170). A Page-backed account is not checked:
      // Meta may omit it, and a Facebook-only ad needs none.
      const projectActor =
        sent.objectStoryId &&
        sent.instagramUserId !== undefined &&
        sent.instagramUserId === configuredInstagram(context)
          ? sent.instagramUserId
          : undefined;
      return {
        objectId: pageId,
        // A post id carries an underscore, which no activity id may hold.
        relatedObjectId: sent.sourceInstagramMediaId,
        run: async () => {
          const result = createResult(
            await validatedCreate(
              client,
              args.validateFirst,
              { input: sent, kind: "adCreative" },
              () => client.createAdCreative(sent),
              validationAudit(context)
            )
          );
          const creativeId = "id" in result.value ? result.value.id : undefined;
          // Meta may answer a create that reuses a post with an existing
          // creative, so the creative is read back before an ad uses it.
          let actor: VerificationMismatch | undefined;
          return withVerification(
            result,
            creativeId,
            [field],
            async () => {
              const creative = await client.getAdCreative({
                creativeId: creativeId ?? "",
              });
              actor = projectActorMismatch(
                projectActor,
                creative.instagram_user_id
              );
              if (actor) {
                return "instagramUserId";
              }
              const reason = creativeMismatch(creative, sent);
              return reason === undefined ? undefined : field;
            },
            () => actor
          );
        },
      };
    },
  },
  createAd: {
    description: `Create a paused ad with an owned ad set and ordinary creative. An ad set with Instagram placements, or automatic placements, needs a creative with an Instagram identity. Loop attaches the Project's Instagram account, or its Page's page-backed Instagram account, only to a creative it creates; an existing creative without one refuses with invalid_input before any write (create a new creative, or use a Facebook-only ad set), as does a Project with no Instagram identity at all. An ad set whose placements Loop cannot read, with an empty platform list or a position list without its platform, returns target_unverified. ${validateFirstGuidance}`,
    inputSchema: createAdInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    prepare: async (client, input, _accountId, pageId, context) => {
      const { validateFirst: validate, ...args } = createAdInput.parse(input);
      const [{ adSet: parent }, creative] = await Promise.all([
        checkAdSet(client, args.adsetId),
        checkCreative(client, args.creativeId),
      ]);
      await checkAdInstagramIdentity(
        client,
        parent.targeting,
        creative,
        pageId,
        context
      );
      return {
        objectId: args.adsetId,
        relatedObjectId: args.creativeId,
        run: async () =>
          createResult(
            await validatedCreate(
              client,
              validate,
              { input: args, kind: "ad" },
              () => client.createAd(args),
              validationAudit(context)
            )
          ),
      };
    },
  },
  updateAd: {
    description:
      "Rename, replace the creative, pause, activate or archive an ordinary ad. Use ACTIVE alone. A replacement creative under an ad set with Instagram placements, or automatic placements, must carry an Instagram identity, as with createAd.",
    inputSchema: updateAdInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    prepare: async (client, input, _accountId, pageId, context) => {
      const args = updateAdInput.parse(input);
      const ad = await checkAd(client, args.adId);
      if (args.creativeId || args.status === "ACTIVE") {
        const creative = await checkCreative(
          client,
          args.creativeId ?? ad.creative.id
        );
        // A replacement creative serves the ad set's placements too.
        if (args.creativeId && args.creativeId !== ad.creative.id) {
          const { adSet: parent } = await checkAdSet(client, ad.adset_id);
          await checkAdInstagramIdentity(
            client,
            parent.targeting,
            creative,
            pageId,
            context
          );
        }
      }
      return {
        objectId: ad.id,
        parentId: ad.adset_id,
        relatedObjectId: args.creativeId,
        history: history([
          ["creativeId", ad.creative.id, args.creativeId],
          ["name", ad.name ?? null, args.name],
          ["status", ad.status, args.status],
        ]),
        run: async () => updateResult(await client.updateAd(args)),
      };
    },
  },
  updateCampaign: {
    description: `Set a campaign budget in account currency units, set the campaign bidStrategy, pause, activate or archive. bidStrategy LOWEST_COST_WITHOUT_CAP applies only to a campaign with a campaign budget; set it to repair a campaign whose ad sets Meta refuses without a bid amount. Loop verifies bidStrategy when supplied. ${budgetMinimumGuidance} ${campaignScheduleGuidance} ACTIVE alone targets this object. Set activateChildren to also activate live ad sets then ads.`,
    inputSchema: updateCampaignInput,
    invalidInputMessage: campaignInputMessage,
    rwClass: "write",
    prepare: async (client, input) => {
      const args = updateCampaignInput.parse(input);
      const campaign = await checkCampaign(client, args.campaignId);
      if (
        args.bidStrategy &&
        !(
          args.dailyBudget ||
          args.lifetimeBudget ||
          hasCampaignBudget(campaign)
        )
      ) {
        throw invalidInput(
          "bidStrategy: applies only to a campaign with a campaign budget. Set bidding on each ad set instead."
        );
      }
      if ((args.status ?? campaign.status) === "ACTIVE") {
        const activation = await activationTree(client, campaign);
        if (args.activateChildren) {
          return { activation };
        }
      }
      return {
        objectId: campaign.id,
        history: history([
          ["status", campaign.status, args.status],
          ...budgetHistory(client, campaign, args),
          ["bidStrategy", campaign.bid_strategy ?? null, args.bidStrategy],
        ]),
        run: async () =>
          withVerification(
            updateResult(await client.updateCampaign(args)),
            campaign.id,
            args.bidStrategy ? ["bidStrategy"] : [],
            async () => {
              const actual = await client.getCampaign({
                campaignId: campaign.id,
              });
              return actual.bid_strategy === args.bidStrategy
                ? undefined
                : "bidStrategy";
            }
          ),
      };
    },
  },
  updateAdSet: {
    description: `Set an ad set budget in account currency units, schedule, pause, activate or archive. Placements cannot change here: set them with createAdSet, and create a new ad set to change them. Loop verifies startTime and endTime when supplied. On provider_ambiguous, inspect the ad set before retrying. ACTIVE alone targets this object. Set activateChildren to also activate its live ads. ${budgetMinimumGuidance}`,
    inputSchema: updateAdSetInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    prepare: async (client, input) => {
      const args = updateAdSetInput.parse(input);
      const { adSet, campaign } = await checkAdSet(client, args.adSetId);
      if ((args.status ?? adSet.status) === "ACTIVE") {
        const activation = await activationTree(client, campaign, adSet);
        if (args.activateChildren) {
          return { activation };
        }
      }
      return {
        objectId: adSet.id,
        parentId: adSet.campaign_id,
        history: history([
          ["status", adSet.status, args.status],
          ...budgetHistory(client, adSet, args),
          ["startTime", timeBefore(adSet.start_time), args.startTime],
          ["endTime", timeBefore(adSet.end_time), args.endTime],
        ]),
        run: async () =>
          withAdSetVerification(
            client,
            { ...args, campaignId: campaign.id },
            updateResult(await client.updateAdSet(args))
          ),
      };
    },
  },
} satisfies Partial<Record<keyof MetaAdsClient | "verifyBoostSource", Method>>;

// Diagnostics can echo URLs, form data, JSON or credentials. Discard suspect
// fields in full before truncating so a cut cannot hide a sensitive suffix.
function diagnosticText(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > 4096) {
    return;
  }
  // Normalize controls before checking for sensitive text. PostgreSQL
  // rejects NUL even inside a JSON string.
  const text = value.replaceAll(/\p{Cc}/gu, (unit) =>
    unit === "\t" || unit === "\n" ? unit : ""
  );
  if (
    redactSensitive(text) !== text ||
    /[{}[\]<>@=\\]|https?:|%[a-f0-9]{2}|token|secret|bearer|password|authorization|api[_-]?key|request body|field_data|\bEAA[\w-]+|\beyJ[\w-]+\.|[\w-]{32,}/iu.test(
      text
    )
  ) {
    return;
  }
  // A UTF-16 cut can split an emoji. jsonb rejects unpaired surrogates.
  return (
    text
      .trim()
      .replaceAll(/\s+/gu, " ")
      .slice(0, limit)
      .replaceAll(/\p{Surrogate}/gu, "") || undefined
  );
}

function providerError(error: MetaAdsApiError): {
  code?: number;
  subcode?: number;
  title?: string;
  message?: string;
} {
  const title = diagnosticText(error.userTitle, 128);
  const message =
    diagnosticText(error.userMessage, 256) ??
    diagnosticText(error.message, 256);
  return {
    ...(Number.isSafeInteger(error.code) ? { code: error.code } : {}),
    ...(Number.isSafeInteger(error.errorSubcode)
      ? { subcode: error.errorSubcode }
      : {}),
    ...(title ? { title } : {}),
    ...(message ? { message } : {}),
  };
}

// Refusals about the Project's own Page, post list or ad account may quote
// Meta's trace in the step message, so the caller can diagnose them from
// the tool response alone (#3179). The host quotes it only when it passes
// the same safe-trace rule as the activity ledger. A refusal about another
// account's object (a post or media Loop could not confirm as the
// Project's) keeps its trace in the ledger only.
const TRACE_QUOTING_REASONS: ReadonlySet<RefusalReason> = new Set([
  "instagram_account_not_listed",
  "instagram_accounts_read_refused",
  "page_advertise_task_missing",
  "page_not_managed",
  "page_read_refused",
  "page_token_missing",
  "post_not_promotable",
  "post_promoted_under_other_id",
  "post_promotion_unconfirmed",
]);

function refusalOf(
  reason: RefusalReason,
  message: string = REFUSAL_REASONS[reason]
) {
  return {
    reason,
    message,
    ...(TRACE_QUOTING_REASONS.has(reason) ? { quoteTrace: true as const } : {}),
  };
}

/**
 * A refusal's trace, for the activity log. Only a refusal about the
 * Project's own objects (quoteTrace) may show it in a script result: the
 * trace of any other refusal, a bare one included, is kept from every
 * receipt and step the script sees (#3182).
 */
function refusalTrace(
  reason: RefusalReason | undefined,
  providerRequestId: string | undefined
) {
  if (!providerRequestId) {
    return {};
  }
  return reason && TRACE_QUOTING_REASONS.has(reason)
    ? { providerRequestId }
    : { hideProviderRequestId: true as const, providerRequestId };
}

export function classifyMetaCodeModeError(error: unknown): {
  code:
    | "provider_ambiguous"
    | "provider_permission_denied"
    | "provider_refused"
    | RestrictionCode
    | "connector_failed";
  inputMessage?: string;
  providerRequestId?: string;
  providerError?: ReturnType<typeof providerError>;
  refusedObjectId?: string;
  /** The trace stays in the activity log only, never in a script result. */
  hideProviderRequestId?: true;
  /**
   * Why Loop refused: a fixed code and its static message. quoteTrace marks
   * a refusal about the Project's own objects, whose trace the host may
   * quote after its safe-trace check.
   */
  refusal?: { reason: RefusalReason; message: string; quoteTrace?: true };
} {
  if (error instanceof MetaAdsAmbiguousWriteError) {
    return {
      code: "provider_ambiguous",
      providerRequestId: error.providerRequestId,
    };
  }
  // Meta may have applied the write before its unknown or temporary error,
  // so the outcome is unknown, not refused (#2831).
  if (error instanceof MetaAdsTransientWriteError) {
    return { code: "provider_ambiguous", providerRequestId: error.fbtraceId };
  }
  if (error instanceof MetaAdsApiError) {
    const permission = error.code === 10 || error.code === 200;
    return {
      code: permission ? "provider_permission_denied" : "provider_refused",
      ...(permission ? {} : { providerError: providerError(error) }),
      providerRequestId: error.fbtraceId,
      refusedObjectId: error.refusedObjectId,
    };
  }
  if (error instanceof MetaAdsContractDriftError) {
    return {
      code: "target_unverified",
      refusedObjectId: error.refusedObjectId,
      providerRequestId: error.providerRequestId,
      refusal: refusalOf("unexpected_response"),
    };
  }
  if (error instanceof RestrictedTargetError) {
    if (error.code === "invalid_input") {
      const inputMessage = String(redactSensitive(error.message));
      // A provider-backed conflict keeps its guidance as the message and
      // also names its reason and the post's own trace (#3182 r2).
      return {
        code: error.code,
        inputMessage,
        ...(error.reason
          ? {
              ...refusalTrace(error.reason, error.providerRequestId),
              refusal: refusalOf(error.reason, inputMessage),
            }
          : {}),
      };
    }
    return {
      code: error.code,
      ...refusalTrace(error.reason, error.providerRequestId),
      ...(error.reason ? { refusal: refusalOf(error.reason) } : {}),
    };
  }
  // Only the failing request's own answer can name it, if the client saw one.
  const trace = requestTraceOf(error);
  return {
    code: "connector_failed",
    ...(trace
      ? { hideProviderRequestId: true as const, providerRequestId: trace }
      : {}),
  };
}

// Adding a method to the client requires an explicit exposure decision.
export const metaCodeModeInventory: Readonly<
  Record<keyof MetaAdsClient, "excluded" | Method> & {
    /** Loop's own check, with no client method of the same name. */
    verifyBoostSource: Method;
  }
> = {
  ...methods,
  applyAdLabels: "excluded",
  createAdLabel: "excluded",
  createAsyncInsightsJob: "excluded",
  createAutomatedRule: "excluded",
  createCustomAudience: "excluded",
  createLookalikeAudience: "excluded",
  deleteAutomatedRule: "excluded",
  deleteCustomAudience: "excluded",
  deleteObject: "excluded",
  exchangeLongLivedUserToken: "excluded",
  findAdByName: "excluded",
  findAdCreativeByName: "excluded",
  findAdImageByHash: "excluded",
  findAdSetByName: "excluded",
  findAdVideoById: "excluded",
  findCampaignByName: "excluded",
  generateAdCreativePreviews: "excluded",
  getAsyncInsightsJob: "excluded",
  getAsyncInsightsJobResults: "excluded",
  getCampaignBudgetState: "excluded",
  getInstagramMedia: "excluded",
  getLeadFormPage: "excluded",
  getLeadFormQuestions: "excluded",
  getMoneyOffset: "excluded",
  getPageAccess: "excluded",
  getPageBackedInstagramAccount: "excluded",
  getPageInstagramAccount: "excluded",
  getPagePost: "excluded",
  inspectToken: "excluded",
  listAdLabels: "excluded",
  listAutomatedRules: "excluded",
  listChildIds: "excluded",
  listCustomAudienceAdAccounts: "excluded",
  listCustomAudiences: "excluded",
  listInstagramAccounts: "excluded",
  listLeadForms: "excluded",
  listManagedPages: "excluded",
  listTokenPermissions: "excluded",
  removeAudienceUsers: "excluded",
  sendConversionEvents: "excluded",
  shareCustomAudience: "excluded",
  syncAdLabels: "excluded",
  syncAudienceUsers: "excluded",
  unshareCustomAudience: "excluded",
  updateAutomatedRule: "excluded",
  validateCreate: "excluded",
};
