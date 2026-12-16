import {
  appendQueryString,
  utmQueryString,
} from "@patronage/connector-lifecycle";
import type { UtmParameters } from "@patronage/connector-lifecycle";

import type {
  LinkTrackingMechanism,
  TrackingInstruction,
  TrackingKey,
  TrackingPolicy,
  TrackingValue,
} from "./internal/types.js";

export type {
  LinkTrackingMechanism,
  TrackingInstruction,
  TrackingKey,
  TrackingPolicy,
  TrackingValue,
} from "./internal/types.js";
export type { UtmParameters } from "@patronage/connector-lifecycle";

const MAX_VALUE_LENGTH = 255;

export interface TrackingNames {
  readonly ad: string;
  readonly campaign: string;
  readonly group?: string;
}

function valueOf(
  value: TrackingValue,
  names: TrackingNames,
  key: TrackingKey
): string {
  if ("literal" in value) {
    return value.literal;
  }
  switch (value.derived) {
    case "ad_name": {
      return names.ad;
    }
    case "campaign_name": {
      return names.campaign;
    }
    case "group_name": {
      if (names.group === undefined) {
        throw new Error(
          `Tracking ${key} uses group_name, but there is no group.`
        );
      }
      return names.group;
    }
    default: {
      throw new Error(`Tracking ${key} has an unknown derived value.`);
    }
  }
}

function checked(value: string, key: TrackingKey): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_VALUE_LENGTH) {
    throw new Error(
      `Tracking ${key} must be 1 to ${MAX_VALUE_LENGTH} characters.`
    );
  }
  return trimmed;
}

/** The most specific instruction wins: an ad's over its campaign's. */
export function effectiveInstruction(
  ...instructions: readonly (TrackingInstruction | undefined)[]
): TrackingInstruction {
  return instructions.findLast((entry) => entry !== undefined) ?? "default";
}

/**
 * The UTM parameters for one ad's link, or null when tracking is off.
 * An override beats the Project policy, which beats the platform's own
 * source and medium, the campaign name and the ad name.
 */
export function resolveTracking(input: {
  readonly instruction?: TrackingInstruction;
  readonly mechanism: LinkTrackingMechanism;
  readonly names: TrackingNames;
  readonly policy?: TrackingPolicy;
}): UtmParameters | null {
  const instruction = input.instruction ?? "default";
  if (instruction === "off") {
    return null;
  }
  const policy = input.policy ?? {};
  const override = instruction === "default" ? {} : instruction.override;
  const resolve = (key: TrackingKey, fallback: TrackingValue): string =>
    checked(
      override[key] ?? valueOf(policy[key] ?? fallback, input.names, key),
      key
    );
  return {
    utm_source: resolve("source", {
      literal: input.mechanism.defaults.source,
    }),
    utm_medium: resolve("medium", {
      literal: input.mechanism.defaults.medium,
    }),
    utm_campaign: resolve("campaign", { derived: "campaign_name" }),
    utm_content: resolve("content", { derived: "ad_name" }),
  };
}

/**
 * What the platform receives for one link: the query to put in its native
 * field, or the tagged URL itself, plus the link a person lands on either way.
 * A key the link already carries is never added again.
 */
export function applyTracking(
  url: string,
  parameters: UtmParameters | null,
  mechanism: LinkTrackingMechanism
): {
  readonly finalUrl: string;
  readonly nativeQuery?: string;
  readonly url: string;
} {
  const query = utmQueryString(parameters, [url]);
  const finalUrl = appendQueryString(url, query);
  return mechanism.mechanism === "native"
    ? { finalUrl, nativeQuery: query, url }
    : { finalUrl, url: finalUrl };
}

/**
 * One ad's link with its tracking, from the ad's own instruction, then its
 * campaign's, then the Project policy.
 */
export function trackAdLink(input: {
  readonly ad: {
    readonly destination: {
      readonly tracking?: TrackingInstruction;
      readonly url: string;
    };
    readonly name: string;
  };
  readonly campaign: {
    readonly name: string;
    readonly tracking?: TrackingInstruction;
  };
  readonly group?: { readonly name: string };
  readonly mechanism: LinkTrackingMechanism;
  readonly policy?: TrackingPolicy;
}): {
  readonly finalUrl: string;
  readonly nativeQuery?: string;
  readonly url: string;
} {
  const parameters = resolveTracking({
    instruction: effectiveInstruction(
      input.campaign.tracking,
      input.ad.destination.tracking
    ),
    mechanism: input.mechanism,
    names: {
      ad: input.ad.name,
      campaign: input.campaign.name,
      ...(input.group ? { group: input.group.name } : {}),
    },
    ...(input.policy ? { policy: input.policy } : {}),
  });
  return applyTracking(input.ad.destination.url, parameters, input.mechanism);
}
