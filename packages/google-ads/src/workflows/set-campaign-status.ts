import type { GoogleAdsClient } from "../rest/index.js";
import {
  assertNonEmptyArray,
  assertNumericId,
  customerResourceName,
  normalizeAndAssertCustomerId,
  validateOnlyFromMode,
} from "./shared.js";
import type { WorkflowMode } from "./shared.js";

export type CampaignStatusTarget = "ENABLED" | "PAUSED";

export interface SetCampaignStatusInput {
  campaignIds: string[];
  customerId: string;
  mode?: WorkflowMode;
  /** ENABLED publishes the campaign so it can spend; PAUSED stops it. */
  status: CampaignStatusTarget;
}

const CAMPAIGN_STATUS_TARGETS: ReadonlySet<string> = new Set([
  "ENABLED",
  "PAUSED",
]);

/**
 * Build campaign status updates. This is the publish step for a campaign
 * deployed PAUSED: ENABLED turns spend on, PAUSED turns it off. REMOVED is
 * deliberately not accepted here; see remove-campaigns.ts.
 */
export function buildSetCampaignStatusOperations(
  input: SetCampaignStatusInput
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);

  if (!CAMPAIGN_STATUS_TARGETS.has(input.status)) {
    throw new Error("status must be ENABLED or PAUSED.");
  }

  assertNonEmptyArray(
    input.campaignIds,
    "At least one campaign id is required."
  );

  const seen = new Set<string>();

  return input.campaignIds.map((campaignId) => {
    assertNumericId(campaignId, "campaignId");

    if (seen.has(campaignId)) {
      throw new Error(`duplicate campaign id: ${campaignId}`);
    }

    seen.add(campaignId);

    return {
      campaignOperation: {
        update: {
          resourceName: customerResourceName(
            customerId,
            "campaigns",
            campaignId,
            "campaignId"
          ),
          status: input.status,
        },
        updateMask: "status",
      },
    };
  });
}

export function setCampaignStatus(
  client: GoogleAdsClient,
  input: SetCampaignStatusInput
) {
  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations: buildSetCampaignStatusOperations(input),
    validateOnly: validateOnlyFromMode(input.mode),
  });
}
