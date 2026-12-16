import type {
  ConversionActionManualSetting,
  ConversionActionManualSetup,
} from "../conversion-tracking-plan-operations.js";
import type { GoogleAdsClient } from "../rest/index.js";

/**
 * The tag reference the site's Google Tag Manager conversion tag needs (#2259).
 * v24 has no label field; the label is parsed from the action's event snippet
 * `send_to` (`AW-<conversion id>/<conversion label>`).
 * https://developers.google.com/google-ads/api/reference/rpc/v24/TagSnippet
 */
export interface ConversionTagReference {
  conversionActionId: string;
  conversionActionResourceName: string;
  /** Numeric account conversion ID, without the `AW-` prefix. */
  conversionId: string;
  conversionLabel: string;
  /** The approved GTM custom event, or null when the plan named none. */
  gtmEventName: string | null;
  /** `AW-<conversionId>/<conversionLabel>`, as gtag and GTM use it. */
  sendTo: string;
}

/** A read our own client can run to confirm a follow-up is done. */
export type ManualFollowUpCheck =
  | { customerId: string; kind: "customer-data-terms-accepted" }
  | { customerId: string; kind: "enhanced-conversions-for-leads-enabled" }
  | {
      conversionActionId: string;
      customerId: string;
      kind: "conversion-action-tag-received";
    }
  | {
      category: string;
      customerId: string;
      kind: "single-primary-action-for-goal";
      origin: string;
    };

export type ManualFollowUpCode =
  | "accept-customer-data-terms"
  | "api-read-only-setting"
  | "install-conversion-tag"
  | "review-double-counting"
  | "turn-on-enhanced-conversions";

/**
 * A step the Google Ads API cannot take (#2259). Generated only by trusted
 * code from the approved plan and live provider state, never by a model.
 */
export interface ManualFollowUp {
  appliesTo: { label: string; resourceName: string };
  /** True when the applied change does nothing until this is done. */
  blocking: boolean;
  /** Client wording when the client must act; null keeps it operator-only. */
  client: { summary: string } | null;
  code: ManualFollowUpCode;
  id: string;
  steps: string[];
  title: string;
  verify: { check: ManualFollowUpCheck | null; description: string };
  /** The UI or tool path where the step happens. */
  where: string;
  why: string;
}

/** Live state the follow-ups for one created conversion action read. */
export interface CreatedConversionActionFollowUpState {
  action: {
    category: string;
    id: string;
    name: string;
    origin: string;
    primaryForGoal: boolean;
  };
  customerId: string;
  /** Other enabled primary actions that count the same goal. */
  otherPrimaryActions: { id: string; name: string }[];
  tag: ConversionTagReference | null;
  /** Null when the read failed; a follow-up then stays open. */
  trackingSetting: {
    acceptedCustomerDataTerms: boolean;
    enhancedConversionsForLeadsEnabled: boolean;
  } | null;
}

const CUSTOMER_DATA_USE = "Google Ads › Goals › Settings › Customer data use";

/**
 * Read-only v24 settings a plan can require. An entry without its own
 * builder gets the generic follow-up, so no touched setting is left silent.
 */
const MANUAL_SETTINGS: Record<
  ConversionActionManualSetting,
  {
    check: ManualFollowUpCheck["kind"] | null;
    field: string;
    label: string;
    where: string;
  }
> = {
  ENHANCED_CONVERSIONS: {
    check: null,
    field: "enhanced conversions (no ConversionAction or customer field)",
    label: "enhanced conversions",
    where: CUSTOMER_DATA_USE,
  },
  ENHANCED_CONVERSIONS_FOR_LEADS: {
    check: "enhanced-conversions-for-leads-enabled",
    field:
      "customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled",
    label: "enhanced conversions for leads",
    where: CUSTOMER_DATA_USE,
  },
};

const SEND_TO_PATTERN =
  /send_to["']?\s*:\s*\[?\s*["'](?<sendTo>AW-(?<id>\d+)\/(?<label>[^"'\s\]]+))["']/u;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The one `send_to` every event snippet agrees on, or null when snippets are
 * missing or disagree: the operator then copies it from the UI instead.
 */
export function conversionTagFromSnippets(input: {
  gtmEventName: string | null;
  resourceName: string;
  tagSnippets: unknown[];
}): ConversionTagReference | null {
  const found = new Map<string, { id: string; label: string }>();
  for (const snippet of input.tagSnippets) {
    const value = record(snippet);
    const event = value.eventSnippet ?? value.event_snippet;
    const groups =
      typeof event === "string" ? SEND_TO_PATTERN.exec(event)?.groups : null;
    if (groups?.sendTo && groups.id && groups.label) {
      found.set(groups.sendTo, { id: groups.id, label: groups.label });
    }
  }
  const [only] = [...found];
  if (found.size !== 1 || !only) {
    return null;
  }
  const [sendTo, { id, label }] = only;
  return {
    conversionActionId: input.resourceName.split("/").at(-1) ?? "",
    conversionActionResourceName: input.resourceName,
    conversionId: id,
    conversionLabel: label,
    gtmEventName: input.gtmEventName,
    sendTo,
  };
}

function quoted(value: string): string {
  return `“${value}”`;
}

function installTagFollowUp(
  state: CreatedConversionActionFollowUpState,
  setup: ConversionActionManualSetup | undefined,
  resourceName: string
): ManualFollowUp {
  const { action, tag } = state;
  const enhanced = (setup?.settings ?? []).length > 0;
  const event = setup?.gtmEventName;
  return {
    appliesTo: { label: action.name, resourceName },
    blocking: true,
    client: null,
    code: "install-conversion-tag",
    id: `install-conversion-tag:${resourceName}`,
    steps: [
      tag
        ? `In the site's Google Tag Manager container, add a Google Ads Conversion Tracking tag with Conversion ID ${tag.conversionId} and Conversion label ${tag.conversionLabel} (send_to ${tag.sendTo}).`
        : `Our read returned no single event snippet, so copy the Conversion ID and Conversion label from Google Ads › Goals › Conversions › Summary › ${quoted(action.name)} › Tag setup › Use Google Tag Manager, then add a Google Ads Conversion Tracking tag with them in the site's Google Tag Manager container.`,
      event
        ? `Fire the tag on a Custom Event trigger for the event ${quoted(event)}, once per completed conversion.`
        : "Fire the tag on the Custom Event trigger the site sends after a completed conversion, once per conversion; confirm the event name in the data layer first.",
      "Send the conversion value, currency and a transaction ID from the data layer when the site has them, so repeat events are deduplicated.",
      ...(enhanced
        ? [
            "For enhanced conversions, add the user_data event parameter with a User-Provided Data variable to the Google tag (or add a Google Ads User-Provided Data Event tag).",
          ]
        : []),
      "Ship it as its own approved change on the site's container with the patronage-gtm skill: preview, confirm the tag fires once on a test conversion, then publish.",
    ],
    title: `Install the Google Ads tag for ${quoted(action.name)}`,
    verify: {
      check: {
        conversionActionId: action.id,
        customerId: state.customerId,
        kind: "conversion-action-tag-received",
      },
      description:
        "Google Ads records a tag request for this action (metrics.conversion_last_received_request_date_time is set). Check GTM Preview before publishing.",
    },
    where: "Google Tag Manager › the site's web container › Tags",
    why: "A website conversion action records nothing until its tag fires on the site, and the API cannot install tags.",
  };
}

function customerDataTermsFollowUp(
  state: CreatedConversionActionFollowUpState
): ManualFollowUp {
  const resourceName = `customers/${state.customerId}`;
  return {
    appliesTo: { label: "Google Ads account", resourceName },
    blocking: false,
    client: {
      summary:
        "Google needs your Google Ads account admin to accept its customer data terms before it uses the hashed contact details our tag sends to match conversions. Accepting them is your organization's decision, so we'll walk your admin through the steps in Google Ads.",
    },
    code: "accept-customer-data-terms",
    id: `accept-customer-data-terms:${resourceName}`,
    steps: [
      "The terms are the client's legal acceptance: the client's Google Ads account admin accepts them, and Patronage only guides them. Do not accept them on the client's behalf.",
      "Walk the admin through it: in Google Ads, open Goals, then Settings, and expand Customer data use.",
      "Check Turn on enhanced conversions. Turn on conversion-based customer lists is a separate choice for the client.",
      "Select Agree and save, review the customer data terms, and select Agree and continue.",
    ],
    title: "Accept the customer data terms",
    verify: {
      check: {
        customerId: state.customerId,
        kind: "customer-data-terms-accepted",
      },
      description:
        "customer.conversion_tracking_setting.accepted_customer_data_terms reads true.",
    },
    where: CUSTOMER_DATA_USE,
    why:
      state.trackingSetting === null
        ? "We could not read whether the customer data terms are accepted. Google ignores enhanced-conversion data until they are, and v24 cannot accept them."
        : "customer.conversion_tracking_setting.accepted_customer_data_terms is false. Google ignores enhanced-conversion data until the terms are accepted, and v24 cannot accept them.",
  };
}

function enhancedConversionsFollowUp(
  state: CreatedConversionActionFollowUpState
): ManualFollowUp {
  const resourceName = `customers/${state.customerId}`;
  return {
    appliesTo: { label: "Google Ads account", resourceName },
    blocking: false,
    client: null,
    code: "turn-on-enhanced-conversions",
    id: `turn-on-enhanced-conversions:${resourceName}`,
    steps: [
      "In Google Ads, open Goals, then Settings, and expand Customer data use.",
      "Make sure Turn on enhanced conversions is checked, and save if you change it.",
      "If the account still offers a setup method, choose Google Tag Manager.",
      `After the tag ships, check ${quoted(state.action.name)} in Goals › Conversions › Summary for enhanced conversions status.`,
    ],
    title: "Turn on enhanced conversions",
    verify: {
      check: null,
      description:
        "v24 has no field for this setting, so confirm it in Customer data use and on the conversion action.",
    },
    where: CUSTOMER_DATA_USE,
    why: "The conversion counts without it, but Google matches the tag's hashed contact details only when enhanced conversions is on, and the API cannot turn it on.",
  };
}

/** The generic follow-up for a read-only setting with no dedicated builder. */
function readOnlySettingFollowUp(
  state: CreatedConversionActionFollowUpState,
  setting: ConversionActionManualSetting
): ManualFollowUp {
  const spec = MANUAL_SETTINGS[setting];
  const resourceName = `customers/${state.customerId}`;
  const check =
    spec.check === "enhanced-conversions-for-leads-enabled"
      ? { customerId: state.customerId, kind: spec.check }
      : null;
  return {
    appliesTo: { label: "Google Ads account", resourceName },
    blocking: false,
    client: null,
    code: "api-read-only-setting",
    id: `api-read-only-setting:${setting}:${resourceName}`,
    steps: [
      `Open ${spec.where}.`,
      `Turn on ${spec.label} and save.`,
      "Record who changed it on the review case.",
    ],
    title: `Turn on ${spec.label}`,
    verify: {
      check,
      description: check
        ? `${spec.field} reads true.`
        : `Confirm ${spec.label} in ${spec.where}.`,
    },
    where: spec.where,
    why: `${spec.field} is read-only in Google Ads API v24, so the publisher cannot set it.`,
  };
}

function doubleCountingFollowUp(
  state: CreatedConversionActionFollowUpState,
  resourceName: string
): ManualFollowUp {
  const { action } = state;
  const others = state.otherPrimaryActions
    .map(({ name }) => quoted(name))
    .join(", ");
  return {
    appliesTo: { label: action.name, resourceName },
    blocking: false,
    client: null,
    code: "review-double-counting",
    id: `review-double-counting:${resourceName}`,
    steps: [
      `Decide which action counts ${action.category} conversions: ${quoted(action.name)} or ${others}.`,
      "Once the new tag records a conversion, make the other action secondary through an approved update-conversion-action change, so the change is prechecked and read back.",
    ],
    title: `Check ${quoted(action.name)} for double counting`,
    verify: {
      check: {
        category: action.category,
        customerId: state.customerId,
        kind: "single-primary-action-for-goal",
        origin: action.origin,
      },
      description: `Exactly one enabled primary action counts the ${action.category} goal.`,
    },
    where: "Google Ads Publisher review (update-conversion-action)",
    why: `${others} already counts the same goal as a primary action, so one completed conversion may count twice. This is a warning, not a refusal: the new action may be replacing an import.`,
  };
}

/**
 * Deterministic follow-ups for a created (or already-present) WEBPAGE action:
 * from the approved manual setup plus the live state read after the write.
 */
export function createdConversionActionFollowUps(input: {
  manualSetup: ConversionActionManualSetup | undefined;
  state: CreatedConversionActionFollowUpState;
}): ManualFollowUp[] {
  const { manualSetup, state } = input;
  const resourceName = `customers/${state.customerId}/conversionActions/${state.action.id}`;
  const settings = manualSetup?.settings ?? [];
  const followUps = [installTagFollowUp(state, manualSetup, resourceName)];
  if (
    settings.length > 0 &&
    state.trackingSetting?.acceptedCustomerDataTerms !== true
  ) {
    followUps.push(customerDataTermsFollowUp(state));
  }
  for (const setting of settings) {
    if (setting === "ENHANCED_CONVERSIONS") {
      followUps.push(enhancedConversionsFollowUp(state));
    } else if (
      !(
        setting === "ENHANCED_CONVERSIONS_FOR_LEADS" &&
        state.trackingSetting?.enhancedConversionsForLeadsEnabled === true
      )
    ) {
      followUps.push(readOnlySettingFollowUp(state, setting));
    }
  }
  if (state.action.primaryForGoal && state.otherPrimaryActions.length > 0) {
    followUps.push(doubleCountingFollowUp(state, resourceName));
  }
  return followUps;
}

/** One follow-up's verification: `manual` when no read can confirm it. */
export interface ManualFollowUpVerification {
  id: string;
  observed: unknown;
  requestId: string | null;
  status: "done" | "manual" | "pending";
}

function assertToken(value: string, pattern: RegExp): void {
  if (!pattern.test(value)) {
    throw new Error("Follow-up check has an unsupported identifier.");
  }
}

async function readOne(
  client: GoogleAdsClient,
  customerId: string,
  query: string
) {
  const response = await client.search({ customerId, query });
  return { requestId: response.requestId ?? null, rows: response.rows };
}

/**
 * Runs a follow-up's read-only check (#2259). It never writes and never
 * blocks the publisher: an operator or a later run calls it to see whether a
 * manual step has been done.
 */
export async function verifyManualFollowUp(
  client: GoogleAdsClient,
  followUp: Pick<ManualFollowUp, "id" | "verify">
): Promise<ManualFollowUpVerification> {
  const { check } = followUp.verify;
  if (!check) {
    return {
      id: followUp.id,
      observed: null,
      requestId: null,
      status: "manual",
    };
  }
  assertToken(check.customerId, /^\d+$/u);
  switch (check.kind) {
    case "customer-data-terms-accepted":
    case "enhanced-conversions-for-leads-enabled": {
      const field =
        check.kind === "customer-data-terms-accepted"
          ? "accepted_customer_data_terms"
          : "enhanced_conversions_for_leads_enabled";
      const { requestId, rows } = await readOne(
        client,
        check.customerId,
        `SELECT customer.conversion_tracking_setting.${field} FROM customer`
      );
      const setting = record(
        record(record(rows[0]).customer).conversionTrackingSetting ??
          record(record(rows[0]).customer).conversion_tracking_setting
      );
      const camel =
        check.kind === "customer-data-terms-accepted"
          ? "acceptedCustomerDataTerms"
          : "enhancedConversionsForLeadsEnabled";
      const value = setting[camel] ?? setting[field];
      return {
        id: followUp.id,
        observed: value ?? false,
        requestId,
        status: value === true ? "done" : "pending",
      };
    }
    case "conversion-action-tag-received": {
      assertToken(check.conversionActionId, /^\d+$/u);
      const { requestId, rows } = await readOne(
        client,
        check.customerId,
        `SELECT conversion_action.id, metrics.conversion_last_received_request_date_time FROM conversion_action WHERE conversion_action.id = ${check.conversionActionId}`
      );
      const metrics = record(record(rows[0]).metrics);
      const received =
        metrics.conversionLastReceivedRequestDateTime ??
        metrics.conversion_last_received_request_date_time;
      return {
        id: followUp.id,
        observed: received ?? null,
        requestId,
        status:
          typeof received === "string" && received.trim() ? "done" : "pending",
      };
    }
    case "single-primary-action-for-goal": {
      assertToken(check.category, /^[A-Z_]+$/u);
      assertToken(check.origin, /^[A-Z_]+$/u);
      const { requestId, rows } = await readOne(
        client,
        check.customerId,
        "SELECT conversion_action.id, conversion_action.category, conversion_action.origin, conversion_action.primary_for_goal FROM conversion_action WHERE conversion_action.status = 'ENABLED'"
      );
      const primary = rows.filter((row) => {
        const action = record(
          record(row).conversionAction ?? record(row).conversion_action
        );
        return (
          action.category === check.category &&
          action.origin === check.origin &&
          (action.primaryForGoal ?? action.primary_for_goal) === true
        );
      });
      return {
        id: followUp.id,
        observed: primary.length,
        requestId,
        status: primary.length === 1 ? "done" : "pending",
      };
    }
    default: {
      throw new Error("Unsupported follow-up check.");
    }
  }
}
