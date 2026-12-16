import type {
  LinkedInConversion,
  LinkedInConversionType,
  LinkedInMoney,
} from "./internal/types.js";
import {
  LINKEDIN_CONVERSION_ATTRIBUTION_TYPES,
  LINKEDIN_CONVERSION_TYPES,
} from "./internal/types.js";

export interface LinkedInConversionRuleInput {
  account: string;
  autoAssociationType?: "ALL_CAMPAIGNS" | "OBJECTIVE_BASED";
  attributionType: "LAST_TOUCH_BY_CAMPAIGN" | "LAST_TOUCH_BY_CONVERSION";
  name: string;
  postClickAttributionWindowSize: number;
  type: LinkedInConversionType;
  viewThroughAttributionWindowSize: number;
}

export interface LinkedInConversionEvent {
  conversion: string;
  conversionHappenedAt: number;
  conversionValue?: LinkedInMoney;
  eventId: string;
  user: {
    userIds: {
      idType:
        | "SHA256_EMAIL"
        | "LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID"
        | "ACXIOM_ID"
        | "PLAINTEXT_IP_ADDRESS"
        | "SHA256_IP_ADDRESS"
        | "GOOGLE_AID";
      idValue: string;
    }[];
  };
}

export function validateLinkedInConversionEvent(
  event: LinkedInConversionEvent,
  options: { now?: number } = {}
): LinkedInConversionEvent {
  const now = options.now ?? Date.now();
  if (!/^urn:lla:llaPartnerConversion:\d+$/u.test(event.conversion)) {
    throw new Error("LinkedIn conversion must be a conversion URN.");
  }
  if (
    !Number.isInteger(event.conversionHappenedAt) ||
    event.conversionHappenedAt <= 0 ||
    event.conversionHappenedAt > now ||
    event.conversionHappenedAt < now - 90 * 24 * 60 * 60 * 1000
  ) {
    throw new Error(
      "LinkedIn conversion timestamp must be epoch milliseconds within the past 90 days."
    );
  }
  if (!event.eventId.trim()) {
    throw new Error("LinkedIn conversion eventId must not be empty.");
  }
  if (!event.user.userIds.length) {
    throw new Error(
      "LinkedIn conversion requires at least one consented user identifier."
    );
  }
  for (const userId of event.user.userIds) {
    validateUserId(userId);
  }
  if (
    event.conversionValue &&
    (!event.conversionValue.currencyCode.trim() ||
      !Number.isFinite(Number(event.conversionValue.amount)) ||
      Number(event.conversionValue.amount) < 0)
  ) {
    throw new Error("LinkedIn conversion value is invalid.");
  }
  return event;
}

export function validateLinkedInConversionRule(
  input: LinkedInConversionRuleInput
): LinkedInConversionRuleInput {
  if (!input.name.trim()) {
    throw new Error("LinkedIn conversion rule name must not be empty.");
  }
  if (!/^urn:li:sponsoredAccount:\d+$/u.test(input.account)) {
    throw new Error("LinkedIn conversion rule account must be an account URN.");
  }
  if (!new Set<string>(LINKEDIN_CONVERSION_TYPES).has(input.type)) {
    throw new Error("LinkedIn conversion rule type is invalid.");
  }
  if (
    !new Set<string>(LINKEDIN_CONVERSION_ATTRIBUTION_TYPES).has(
      input.attributionType
    )
  ) {
    throw new Error("LinkedIn conversion rule attribution type is invalid.");
  }
  const ordinaryWindows = new Set([1, 7, 30, 90]);
  const longWindowTypes = new Set<LinkedInConversionType>([
    "SUBMIT_APPLICATION",
    "PURCHASE",
    "ADD_TO_CART",
    "QUALIFIED_LEAD",
    "LEAD",
  ]);
  for (const [name, value] of [
    ["post-click", input.postClickAttributionWindowSize],
    ["view-through", input.viewThroughAttributionWindowSize],
  ] as const) {
    if (
      !ordinaryWindows.has(value) &&
      !(value === 365 && longWindowTypes.has(input.type))
    ) {
      throw new Error(`LinkedIn ${name} attribution window is invalid.`);
    }
  }
  return input;
}

function validateUserId(
  userId: LinkedInConversionEvent["user"]["userIds"][number]
): void {
  const supportedTypes = new Set([
    "SHA256_EMAIL",
    "LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID",
    "ACXIOM_ID",
    "PLAINTEXT_IP_ADDRESS",
    "SHA256_IP_ADDRESS",
    "GOOGLE_AID",
  ]);
  if (!supportedTypes.has(userId.idType)) {
    throw new Error(
      `LinkedIn conversion identifier ${userId.idType} is unsupported.`
    );
  }
  const value = userId.idValue.trim();
  if (!value) {
    throw new Error(`LinkedIn ${userId.idType} must not be empty.`);
  }
  if (
    (userId.idType === "SHA256_EMAIL" ||
      userId.idType === "SHA256_IP_ADDRESS") &&
    !/^[a-f0-9]{64}$/u.test(value)
  ) {
    throw new Error(`LinkedIn ${userId.idType} must be SHA-256 hex.`);
  }
  if (userId.idType === "PLAINTEXT_IP_ADDRESS" && !isIpv4Address(value)) {
    throw new Error(
      "LinkedIn PLAINTEXT_IP_ADDRESS must be a valid IPv4 address."
    );
  }
}

function isIpv4Address(value: string): boolean {
  const parts = value.split(".");
  return (
    parts.length === 4 &&
    parts.every(
      (part) =>
        /^\d{1,3}$/u.test(part) && Number(part) >= 0 && Number(part) <= 255
    )
  );
}

export function hashLinkedInConversionIdentifier(value: string): string {
  void value;
  throw new Error(
    "Hash conversion identifiers at the consent-safe boundary before calling this connector; raw PII is intentionally not accepted."
  );
}

export interface LinkedInConversionOperations {
  createRule: (
    input: LinkedInConversionRuleInput
  ) => Promise<LinkedInConversion>;
  associateCampaign: (input: {
    campaign: string;
    conversion: string;
  }) => Promise<void>;
  sendEvents: (events: LinkedInConversionEvent[]) => Promise<void>;
}

/** Removes retries using the caller's stable event key without inspecting PII. */
export function dedupeLinkedInConversionEvents(
  events: LinkedInConversionEvent[]
): LinkedInConversionEvent[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    if (seen.has(event.eventId)) {
      return false;
    }
    seen.add(event.eventId);
    return true;
  });
}
