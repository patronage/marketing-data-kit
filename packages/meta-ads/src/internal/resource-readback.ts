import { MetaAdsContractDriftError } from "./meta-ads-contract-drift-error.js";
import type {
  MetaAd,
  MetaAdCreative,
  MetaAdSet,
  MetaCampaign,
} from "./types.js";

interface ReadbackResources {
  ad: MetaAd;
  adSet: MetaAdSet;
  campaign: MetaCampaign;
  creative: MetaAdCreative;
}

export const readbackFields = {
  ad: [
    "id",
    "account_id",
    "name",
    "status",
    "effective_status",
    "campaign_id",
    "adset_id",
    "creative{id}",
  ],
  adSet: [
    "id",
    "account_id",
    "name",
    "status",
    "effective_status",
    "campaign_id",
    "daily_budget",
    "lifetime_budget",
    "start_time",
    "end_time",
    "targeting",
    "billing_event",
    "optimization_goal",
  ],
  campaign: [
    "id",
    "account_id",
    "name",
    "status",
    "effective_status",
    "objective",
    "special_ad_categories",
    "bid_strategy",
    "daily_budget",
    "lifetime_budget",
    "start_time",
    "stop_time",
  ],
  creative: [
    "id",
    "account_id",
    "name",
    "object_story_id",
    "effective_object_story_id",
    "object_id",
    "instagram_user_id",
    "source_instagram_media_id",
    "authorization_category",
    "effective_authorization_category",
    "effective_instagram_media_id",
    "call_to_action",
    "call_to_action_type",
    "object_url",
    "image_hash",
    "video_id",
    // A link creative's Page, Instagram actor, link and button, and the
    // placement asset feed that picks an image per placement (#3179).
    "object_story_spec",
    "asset_feed_spec",
    "url_tags",
    // A website creative's destination, to confirm the shop opt-out (#3159).
    "destination_spec",
  ],
} as const;

const requiredStrings = {
  ad: [
    "id",
    "account_id",
    "status",
    "effective_status",
    "campaign_id",
    "adset_id",
  ],
  adSet: ["id", "account_id", "status", "effective_status", "campaign_id"],
  campaign: ["id", "account_id", "status", "effective_status"],
  creative: ["id", "account_id"],
} as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValidSpecialCategories(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every((category) => typeof category === "string"))
  );
}

function hasCreativeId(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    value.id.trim().length > 0
  );
}

/** Missing optional fields stay absent; verification policy belongs to the caller. */
export function validateReadback<K extends keyof ReadbackResources>(
  kind: K,
  value: unknown,
  evidence: {
    accountId: string;
    id: string;
    operation: string;
    providerRequestId?: string;
    providerVersion: string;
  }
): ReadbackResources[K] {
  const fail = () =>
    new MetaAdsContractDriftError({
      operation: evidence.operation,
      providerRequestId: evidence.providerRequestId,
      providerVersion: evidence.providerVersion,
    });
  if (
    !isObject(value) ||
    value.id !== evidence.id ||
    value.account_id !== evidence.accountId
  ) {
    throw fail();
  }
  for (const field of requiredStrings[kind]) {
    if (typeof value[field] !== "string" || !value[field].trim()) {
      throw fail();
    }
  }
  for (const field of readbackFields[kind]) {
    if (
      field === "targeting" ||
      field === "creative{id}" ||
      field === "special_ad_categories" ||
      field === "call_to_action" ||
      field === "object_story_spec" ||
      field === "asset_feed_spec" ||
      field === "destination_spec"
    ) {
      continue;
    }
    if (value[field] !== undefined && typeof value[field] !== "string") {
      throw fail();
    }
  }
  if (!hasValidStructuredFields(kind, value)) {
    throw fail();
  }
  return value as unknown as ReadbackResources[K];
}

/** The non-string fields each resource kind reads back. */
function hasValidStructuredFields(
  kind: keyof ReadbackResources,
  value: Record<string, unknown>
): boolean {
  switch (kind) {
    case "ad": {
      return hasCreativeId(value.creative);
    }
    case "adSet": {
      return value.targeting === undefined || isObject(value.targeting);
    }
    case "campaign": {
      return hasValidSpecialCategories(value.special_ad_categories);
    }
    default: {
      return [
        "call_to_action",
        "object_story_spec",
        "asset_feed_spec",
        "destination_spec",
      ].every((field) => value[field] === undefined || isObject(value[field]));
    }
  }
}
