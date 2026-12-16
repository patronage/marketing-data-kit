import { assertMutationReceiptConformance } from "@patronage/connector-lifecycle";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";

import type { GoogleAdsClient } from "../rest/index.js";
import {
  assertNonEmptyArray,
  assertNumericId,
  customerResourceName,
  normalizeAndAssertCustomerId,
  validateOnlyFromMode,
} from "./shared.js";
import type { WorkflowMode } from "./shared.js";

export interface RemoveDeployedCampaignInput {
  /** The customer the deployment ran in; it must match the receipt. */
  customerId: string;
  /**
   * The ad group ids the deployment created. Removal refuses a campaign
   * that now has any other live ad group, because removing it would also
   * take down work the deployment did not create.
   */
  deployedAdGroupIds: string[];
  /** The deployed campaign's name, from the deploy brief. */
  expectedCampaignName: string;
  mode?: WorkflowMode;
  /** The receipt `runDeployCampaignLifecycle` returned for the deployment. */
  receipt: unknown;
}

export interface DeployedCampaign {
  campaignId: string;
  customerId: string;
}

const CAMPAIGN_RESOURCE_PATTERN =
  /^customers\/(?<customer>\d+)\/campaigns\/(?<campaign>\d+)$/u;

/**
 * Read the one campaign a Google Ads campaign deployment created from its
 * receipt. The receipt must be a conformant, executed, succeeded
 * `campaign.deploy` receipt that records exactly one campaign, so cleanup
 * only reaches what that deployment created.
 */
export function deployedCampaignFromReceipt(
  receipt: unknown,
  customerId?: string
): DeployedCampaign {
  try {
    assertMutationReceiptConformance(receipt as ConnectorMutationReceipt);
  } catch (error) {
    throw new Error(
      `The deployment receipt is not a valid connector receipt: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  const conformant = receipt as ConnectorMutationReceipt;

  if (
    conformant.provider !== "google-ads" ||
    conformant.operationKind !== "campaign.deploy"
  ) {
    throw new Error(
      "Only a Google Ads campaign.deploy receipt can authorize campaign removal."
    );
  }

  const execution = conformant.steps.find((step) => step.key === "execution");
  if (
    conformant.stage !== "executed" ||
    conformant.status !== "succeeded" ||
    execution?.status !== "succeeded" ||
    !execution.providerRequestId
  ) {
    throw new Error(
      "The deployment receipt does not record a succeeded execution, so it proves no created campaign."
    );
  }

  const campaigns = (execution.providerResourceIds ?? []).flatMap(
    (resourceName) => {
      const groups = CAMPAIGN_RESOURCE_PATTERN.exec(resourceName)?.groups;
      return groups?.customer && groups.campaign
        ? [{ campaignId: groups.campaign, customerId: groups.customer }]
        : [];
    }
  );
  const [campaign] = campaigns;
  if (!campaign || campaigns.length !== 1) {
    throw new Error(
      `A campaign deployment creates one campaign; this receipt records ${campaigns.length}.`
    );
  }
  if (
    customerId !== undefined &&
    normalizeAndAssertCustomerId(customerId) !== campaign.customerId
  ) {
    throw new Error(
      `Deployment receipt campaign belongs to customer ${campaign.customerId}, not ${normalizeAndAssertCustomerId(customerId)}.`
    );
  }

  return campaign;
}

const MAX_AD_GROUP_PAGES = 20;

async function readAllRows(
  client: GoogleAdsClient,
  customerId: string,
  query: string
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_AD_GROUP_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's token.
    const result = await client.search({
      customerId,
      query,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    rows.push(...result.rows);
    if (!result.nextPageToken) {
      return rows;
    }
    pageToken = result.nextPageToken;
  }
  throw new Error(
    "The campaign's ad groups could not be read completely, so it is not removed."
  );
}

export function buildRemoveCampaignOperations(input: {
  campaignIds: string[];
  customerId: string;
}): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);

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
        remove: customerResourceName(
          customerId,
          "campaigns",
          campaignId,
          "campaignId"
        ),
      },
    };
  });
}

export function buildRemoveDeployedCampaignOperations(
  input: RemoveDeployedCampaignInput
): unknown[] {
  const campaign = deployedCampaignFromReceipt(input.receipt, input.customerId);
  return buildRemoveCampaignOperations({
    campaignIds: [campaign.campaignId],
    customerId: campaign.customerId,
  });
}

/**
 * Remove the campaign a prior deployment created. It reads the campaign
 * first and removes it only when it is PAUSED, carries the deployment's
 * name, and has no live ad group the deployment did not create. Google Ads
 * removal is permanent: a removed campaign cannot be enabled again.
 * Validate-only unless mode is "execute".
 */
export async function removeDeployedCampaign(
  client: GoogleAdsClient,
  input: RemoveDeployedCampaignInput
) {
  const campaign = deployedCampaignFromReceipt(input.receipt, input.customerId);
  assertNonEmptyArray(
    input.deployedAdGroupIds,
    "The deployment's ad group ids are required."
  );
  for (const adGroupId of input.deployedAdGroupIds) {
    assertNumericId(adGroupId, "deployedAdGroupIds");
  }
  const { rows } = await client.search({
    customerId: campaign.customerId,
    query: `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.id = ${campaign.campaignId}`,
  });
  const live = (rows[0] as { campaign?: { name?: string; status?: string } })
    ?.campaign;

  if (!live) {
    throw new Error(`Campaign ${campaign.campaignId} was not found.`);
  }
  // Allow-list: only a campaign Google reports as PAUSED is removed, so an
  // enabled, removed, missing, or unknown status is refused.
  if (live.status !== "PAUSED") {
    throw new Error(
      `Campaign ${campaign.campaignId} is ${live.status ?? "of unknown status"}; only a PAUSED campaign can be removed.`
    );
  }
  if (live.name !== input.expectedCampaignName) {
    throw new Error(
      `Campaign ${campaign.campaignId} is named "${live.name ?? ""}", not "${input.expectedCampaignName}".`
    );
  }
  const deployed = new Set(input.deployedAdGroupIds);
  const adGroupRows = await readAllRows(
    client,
    campaign.customerId,
    `SELECT ad_group.id FROM ad_group WHERE campaign.id = ${campaign.campaignId} AND ad_group.status != 'REMOVED'`
  );
  const foreign: string[] = [];
  for (const row of adGroupRows) {
    const id = String((row as { adGroup?: { id?: string } }).adGroup?.id);
    if (!deployed.has(id)) {
      foreign.push(id);
    }
  }
  if (foreign.length > 0) {
    throw new Error(
      `Campaign ${campaign.campaignId} has ad groups the deployment did not create (${foreign.join(", ")}); remove it by hand if that is intended.`
    );
  }

  return client.mutate({
    customerId: campaign.customerId,
    operations: buildRemoveCampaignOperations({
      campaignIds: [campaign.campaignId],
      customerId: campaign.customerId,
    }),
    validateOnly: validateOnlyFromMode(input.mode),
  });
}
