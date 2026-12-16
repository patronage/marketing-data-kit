import type { GoogleAdsClient } from "../rest/index.js";
import { maxCpcToMicros } from "./set-campaign-max-cpc.js";
import {
  assertNonEmptyArray,
  assertNumericId,
  customerResourceName,
  normalizeAndAssertCustomerId,
  updateMask,
  validateOnlyFromMode,
} from "./shared.js";
import type { WorkflowMode } from "./shared.js";

export interface AdGroupUpdate {
  adGroupId: string;
  /** New default max CPC in whole-cent dollars, for a manual CPC campaign. */
  cpcBid?: number;
  status?: "ENABLED" | "PAUSED";
}

export interface UpdateAdGroupsInput {
  /**
   * Allows changing ad groups in a campaign that is ENABLED. Without it,
   * every ad group must belong to a campaign that is not serving, so the
   * change cannot touch live spend by accident.
   */
  allowLiveCampaigns?: boolean;
  customerId: string;
  /** Refuses any cpcBid above this ceiling, in dollars. */
  maxBid?: number;
  mode?: WorkflowMode;
  updates: AdGroupUpdate[];
}

/** One ad group's live state beside the change the input asks for. */
export interface AdGroupUpdateState {
  adGroupId: string;
  biddingStrategyType?: string;
  campaignId?: string;
  campaignStatus?: string;
  currentCpcBid?: number;
  currentStatus?: string;
  name?: string;
  proposedCpcBid?: number;
  proposedStatus?: string;
}

const AD_GROUP_STATUSES: ReadonlySet<string> = new Set(["ENABLED", "PAUSED"]);
const MICROS_PER_UNIT = 1_000_000;

function bidMicros(cpcBid: number, maxBid: number | undefined): number {
  const micros = Number(maxCpcToMicros(cpcBid));
  if (maxBid !== undefined && micros > Number(maxCpcToMicros(maxBid))) {
    throw new Error(
      `cpcBid ${cpcBid.toFixed(2)} is above the ceiling of ${maxBid.toFixed(2)}.`
    );
  }
  return micros;
}

/**
 * Status and/or default max CPC updates for existing ad groups, each with
 * an update mask naming only the fields it changes. Local checks only; the
 * live checks are in updateAdGroups.
 */
export function buildUpdateAdGroupOperations(
  input: UpdateAdGroupsInput
): unknown[] {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  assertNonEmptyArray(
    input.updates,
    "At least one ad group update is required."
  );

  const seen = new Set<string>();
  return input.updates.map((update) => {
    assertNumericId(update.adGroupId, "adGroupId");
    if (seen.has(update.adGroupId)) {
      throw new Error(`duplicate ad group id: ${update.adGroupId}`);
    }
    seen.add(update.adGroupId);
    if (update.status === undefined && update.cpcBid === undefined) {
      throw new Error(
        `Ad group ${update.adGroupId} needs a status, a cpcBid, or both.`
      );
    }
    if (update.status !== undefined && !AD_GROUP_STATUSES.has(update.status)) {
      throw new Error("status must be ENABLED or PAUSED.");
    }

    const fields: string[] = [];
    const change: Record<string, unknown> = {
      resourceName: customerResourceName(
        customerId,
        "adGroups",
        update.adGroupId,
        "adGroupId"
      ),
    };
    if (update.cpcBid !== undefined) {
      change.cpcBidMicros = bidMicros(update.cpcBid, input.maxBid);
      fields.push("cpc_bid_micros");
    }
    if (update.status !== undefined) {
      change.status = update.status;
      fields.push("status");
    }
    return {
      adGroupOperation: { update: change, updateMask: updateMask(fields) },
    };
  });
}

interface AdGroupRow {
  adGroup?: {
    cpcBidMicros?: string;
    id?: string;
    name?: string;
    status?: string;
  };
  campaign?: { biddingStrategyType?: string; id?: string; status?: string };
}

/**
 * Reads each requested ad group with its campaign and pairs it with the
 * requested change. It refuses nothing, so a caller can show the diff
 * before deciding.
 */
export async function readAdGroupUpdateStates(
  client: GoogleAdsClient,
  input: UpdateAdGroupsInput
): Promise<AdGroupUpdateState[]> {
  const customerId = normalizeAndAssertCustomerId(input.customerId);
  const ids = input.updates.map(({ adGroupId }) => {
    assertNumericId(adGroupId, "adGroupId");
    return adGroupId;
  });
  // ids are validated digit strings, so the IN list is safe.
  const { rows } = await client.search({
    customerId,
    query: `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.cpc_bid_micros, campaign.id, campaign.status, campaign.bidding_strategy_type FROM ad_group WHERE ad_group.id IN (${ids.join(",")})`,
  });
  return input.updates.map((update) => {
    const row = (rows as AdGroupRow[]).find(
      ({ adGroup }) => adGroup?.id === update.adGroupId
    );
    const current = Number(row?.adGroup?.cpcBidMicros);
    return {
      adGroupId: update.adGroupId,
      biddingStrategyType: row?.campaign?.biddingStrategyType,
      campaignId: row?.campaign?.id,
      campaignStatus: row?.campaign?.status,
      currentCpcBid: Number.isFinite(current)
        ? current / MICROS_PER_UNIT
        : undefined,
      currentStatus: row?.adGroup?.status,
      name: row?.adGroup?.name,
      proposedCpcBid: update.cpcBid,
      proposedStatus: update.status,
    };
  });
}

/**
 * Refuses an update whose ad group is missing or removed, a bid on a
 * campaign that is not manual CPC, and, unless allowLiveCampaigns is set,
 * any ad group in an ENABLED campaign.
 */
export function assertAdGroupUpdatesAllowed(
  states: AdGroupUpdateState[],
  input: Pick<UpdateAdGroupsInput, "allowLiveCampaigns">
): void {
  for (const state of states) {
    if (
      state.currentStatus === undefined ||
      state.currentStatus === "REMOVED"
    ) {
      throw new Error(
        `Ad group ${state.adGroupId} was not found or is removed.`
      );
    }
    if (
      state.proposedCpcBid !== undefined &&
      state.biddingStrategyType !== "MANUAL_CPC"
    ) {
      throw new Error(
        `Ad group ${state.adGroupId} (${state.name ?? ""}) is in a ${state.biddingStrategyType ?? "untyped"} campaign; an ad-group cpcBid applies only under manual CPC.`
      );
    }
    if (state.campaignStatus !== "PAUSED" && !input.allowLiveCampaigns) {
      throw new Error(
        `Ad group ${state.adGroupId} (${state.name ?? ""}) is in campaign ${state.campaignId ?? "unknown"}, which is ${state.campaignStatus ?? "of unknown status"}. Pass allowLiveCampaigns (--allow-live) to change ad groups in a campaign that is not PAUSED.`
      );
    }
  }
}

/**
 * Updates the status and/or default max CPC of existing ad groups after
 * reading them live and applying the guards above, in validate mode too.
 * Validate-only unless mode is "execute".
 */
export async function updateAdGroups(
  client: GoogleAdsClient,
  input: UpdateAdGroupsInput
) {
  const operations = buildUpdateAdGroupOperations(input);
  assertAdGroupUpdatesAllowed(
    await readAdGroupUpdateStates(client, input),
    input
  );
  return client.mutate({
    customerId: normalizeAndAssertCustomerId(input.customerId),
    operations,
    validateOnly: validateOnlyFromMode(input.mode),
  });
}
