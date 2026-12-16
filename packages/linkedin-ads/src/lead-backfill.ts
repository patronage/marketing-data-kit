import type { LinkedInAdsClient } from "./internal/linkedin-ads-client.js";
import type {
  LinkedInLeadFormResponseOwner,
  LinkedInLeadType,
} from "./internal/types.js";
import {
  boundLinkedInLeadBackfill,
  ingestLinkedInLeadNotification,
} from "./lead-sync.js";
import type {
  LinkedInLeadNotification,
  LinkedInLeadSyncStore,
} from "./lead-sync.js";

export interface LinkedInLeadBackfillOptions {
  client: Pick<LinkedInAdsClient, "getLeadFormResponses">;
  leadType: LinkedInLeadType;
  limit?: number;
  limitedToTestLeads?: boolean;
  onAccepted: (notification: LinkedInLeadNotification) => Promise<void>;
  owner: LinkedInLeadFormResponseOwner;
  since?: number;
  store: LinkedInLeadSyncStore;
  until?: number;
  versionedLeadGenFormUrn?: string;
}

export interface LinkedInLeadBackfillResult {
  accepted: number;
  duplicates: number;
  fetched: number;
  exhausted: boolean;
}

/** Fetches bounded pages and routes every response through the same durable dedupe path as webhooks. */
export async function backfillLinkedInLeads(
  options: LinkedInLeadBackfillOptions
): Promise<LinkedInLeadBackfillResult> {
  const bounds = boundLinkedInLeadBackfill(options);
  const result: LinkedInLeadBackfillResult = {
    accepted: 0,
    duplicates: 0,
    exhausted: true,
    fetched: 0,
  };
  let responseStart = 0;
  let responseTotal: number | undefined;
  while (result.fetched < bounds.limit) {
    const requestedCount = Math.min(100, bounds.limit - result.fetched);
    // Provider pagination and durable claims are intentionally serialized.
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- provider pagination and durable claims are serialized
    const page = await options.client.getLeadFormResponses({
      count: requestedCount,
      leadType: options.leadType,
      limitedToTestLeads: options.limitedToTestLeads ?? false,
      owner: options.owner,
      start: responseStart,
      ...(bounds.since === undefined && bounds.until === undefined
        ? {}
        : {
            submittedAtTimeRange: {
              ...(bounds.since === undefined ? {} : { start: bounds.since }),
              ...(bounds.until === undefined ? {} : { end: bounds.until }),
            },
          }),
      ...(options.versionedLeadGenFormUrn === undefined
        ? {}
        : { versionedLeadGenFormUrn: options.versionedLeadGenFormUrn }),
    });
    responseTotal = page.total;
    if (!page.leads.length) {
      result.exhausted = responseStart >= page.total;
      break;
    }
    for (const lead of page.leads) {
      result.fetched += 1;
      // Dedupe writes must remain ordered for stores without transactions.
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- dedupe writes stay ordered for stores without transactions
      const ingestion = await ingestLinkedInLeadNotification(
        {
          leadAction: "CREATED",
          leadGenFormResponse: lead.id,
          leadType: options.leadType,
          occurredAt: readSubmittedAt(lead.submittedAt),
          response: lead,
        },
        options.store,
        options.onAccepted
      );
      if (ingestion.duplicate) {
        result.duplicates += 1;
      } else {
        result.accepted += 1;
      }
    }
    responseStart += page.leads.length;
    if (responseStart >= page.total) {
      break;
    }
  }
  if (responseTotal !== undefined) {
    result.exhausted = responseStart >= responseTotal;
  }
  return result;
}

function readSubmittedAt(value: number | string | undefined): number {
  const submittedAt = typeof value === "string" ? Number(value) : value;
  if (
    submittedAt === undefined ||
    !Number.isSafeInteger(submittedAt) ||
    submittedAt < 0
  ) {
    throw new Error(
      "LinkedIn lead backfill responses require submittedAt epoch milliseconds."
    );
  }
  return submittedAt;
}
