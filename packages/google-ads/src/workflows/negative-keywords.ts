import { normalizeCustomerId } from "../core/index.js";
import type { GoogleAdsClient } from "../rest/index.js";

/**
 * Maximum negative keywords one `addCampaignNegativeKeywords` call accepts.
 *
 * Why this number: the Google Ads `googleAds:mutate` endpoint accepts up to
 * 10,000 operations per request, so the provider is not the binding limit.
 * This helper deliberately caps far below that because the accepted mutation
 * lifecycle is one approved batch, one mutate request, one lifecycle receipt.
 * A 1,000-term list is the largest batch an operator can still review as a
 * single approval, and it matches the per-request caps this repository uses
 * for other providers' keyword endpoints. Loop's `add_campaign_negative_keywords`
 * action schema is stricter still (200 per request); this constant is the
 * backstop for direct callers of the public helper that bypass that schema.
 *
 * The helper never chunks. Callers with more terms must submit independent
 * batches with independent receipts so approval and partial-failure semantics
 * stay attached to exactly one request.
 */
export const MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST = 1000;

export interface CampaignNegativeKeywordInput {
  campaignId: string;
  customerId: string;
  keywords: { matchType: "EXACT" | "PHRASE"; text: string }[];
  mode?: "execute" | "validate";
}

export type NegativeKeyword = CampaignNegativeKeywordInput["keywords"][number];

export interface AdGroupNegativeKeywordInput {
  adGroupId: string;
  /**
   * When given, the live ad group must carry this name, so a mistyped id
   * cannot put negatives on another ad group.
   */
  expectedAdGroupName?: string;
  customerId: string;
  keywords: NegativeKeyword[];
  mode?: "execute" | "validate";
}

/**
 * Validates one batch of negative keywords: non-empty, at most
 * MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST, EXACT or PHRASE only, no
 * duplicates. Returns them trimmed, in order.
 */
export function normalizeNegativeKeywords(
  keywords: NegativeKeyword[]
): NegativeKeyword[] {
  if (keywords.length === 0) {
    throw new Error("At least one negative keyword is required.");
  }

  // Reject oversized batches before any operation is constructed so an
  // upstream planner bug never reaches `client.mutate`, in either mode.
  if (keywords.length > MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST) {
    throw new Error(
      `Too many negative keywords: received ${keywords.length}, but one request accepts at most ${MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST}. Submit independent batches instead.`
    );
  }

  const seen = new Set<string>();

  return keywords.map((keyword) => {
    const text = keyword.text.trim();

    if (text.length === 0) {
      throw new Error("Negative keyword text is required.");
    }

    if (!(keyword.matchType === "EXACT" || keyword.matchType === "PHRASE")) {
      throw new Error(
        `Unsupported negative keyword matchType: ${keyword.matchType}`
      );
    }

    const dedupeKey = `${keyword.matchType}:${text.toLocaleLowerCase()}`;

    if (seen.has(dedupeKey)) {
      throw new Error(`duplicate negative keyword: ${text}`);
    }

    seen.add(dedupeKey);

    return { matchType: keyword.matchType, text };
  });
}

function keywordWords(text: string): string[] {
  return text.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
}

/**
 * Whether a negative keyword would block the query that is exactly this
 * positive keyword's text: an EXACT negative when the words are the same, a
 * PHRASE negative when its words appear, in order and adjacent, inside the
 * keyword. Negatives match no close variants, so only the words count.
 */
export function negativeBlocksKeyword(
  negative: NegativeKeyword,
  keywordText: string
): boolean {
  const negativeWords = keywordWords(negative.text);
  const words = keywordWords(keywordText);
  if (negative.matchType === "EXACT") {
    return negativeWords.join(" ") === words.join(" ");
  }
  for (
    let start = 0;
    start + negativeWords.length <= words.length;
    start += 1
  ) {
    if (negativeWords.every((word, offset) => words[start + offset] === word)) {
      return true;
    }
  }
  return false;
}

/**
 * Refuses negatives that would block one of the same ad group's own
 * keywords, which would silence that keyword entirely.
 */
export function assertNegativesSpareKeywords(
  negatives: NegativeKeyword[],
  keywordTexts: string[],
  adGroupLabel: string
): void {
  for (const negative of negatives) {
    const blocked = keywordTexts.find((text) =>
      negativeBlocksKeyword(negative, text)
    );
    if (blocked !== undefined) {
      throw new Error(
        `Negative "${negative.text}" (${negative.matchType}) would block ${adGroupLabel}'s own keyword "${blocked}".`
      );
    }
  }
}

export function buildCampaignNegativeKeywordOperations(
  input: CampaignNegativeKeywordInput
): unknown[] {
  const customerId = normalizeCustomerId(input.customerId);

  assertNumericId(customerId, "customerId");
  assertNumericId(input.campaignId, "campaignId");

  return normalizeNegativeKeywords(input.keywords).map((keyword) => ({
    campaignCriterionOperation: {
      create: {
        campaign: `customers/${customerId}/campaigns/${input.campaignId}`,
        keyword,
        negative: true,
      },
    },
  }));
}

/**
 * Negative keywords on one existing ad group. They block a query for that
 * ad group only, unlike campaign negatives, which block it for every ad
 * group in the campaign.
 */
export function buildAdGroupNegativeKeywordOperations(
  input: AdGroupNegativeKeywordInput
): unknown[] {
  const customerId = normalizeCustomerId(input.customerId);

  assertNumericId(customerId, "customerId");
  assertNumericId(input.adGroupId, "adGroupId");

  return normalizeNegativeKeywords(input.keywords).map((keyword) => ({
    adGroupCriterionOperation: {
      create: {
        adGroup: `customers/${customerId}/adGroups/${input.adGroupId}`,
        keyword,
        negative: true,
      },
    },
  }));
}

const MAX_KEYWORD_PAGES = 20;

async function readAdGroupAndKeywords(
  client: GoogleAdsClient,
  customerId: string,
  adGroupId: string
): Promise<{ keywords: string[]; name?: string; status?: string } | null> {
  const { rows: groups } = await client.search({
    customerId,
    query: `SELECT ad_group.id, ad_group.name, ad_group.status FROM ad_group WHERE ad_group.id = ${adGroupId}`,
  });
  const group = (groups[0] as { adGroup?: { name?: string; status?: string } })
    ?.adGroup;
  if (!group) {
    return null;
  }
  const keywords: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_KEYWORD_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's token.
    const result = await client.search({
      customerId,
      query: `SELECT ad_group_criterion.keyword.text FROM ad_group_criterion WHERE ad_group.id = ${adGroupId} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'`,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    for (const row of result.rows as {
      adGroupCriterion?: { keyword?: { text?: string } };
    }[]) {
      const text = row.adGroupCriterion?.keyword?.text;
      if (text) {
        keywords.push(text);
      }
    }
    if (!result.nextPageToken) {
      return { keywords, name: group.name, status: group.status };
    }
    pageToken = result.nextPageToken;
  }
  throw new Error(
    `Ad group ${adGroupId}'s keywords could not be read completely, so no negatives are added.`
  );
}

/**
 * Adds negatives to one existing ad group. In both modes it first reads the
 * live ad group and its keywords, and refuses an ad group that is missing,
 * removed, or named differently from `expectedAdGroupName`, and negatives
 * that would block one of its own keywords. Validate-only unless mode is
 * "execute".
 */
export async function addAdGroupNegativeKeywords(
  client: GoogleAdsClient,
  input: AdGroupNegativeKeywordInput
) {
  const customerId = normalizeCustomerId(input.customerId);
  const operations = buildAdGroupNegativeKeywordOperations(input);
  const live = await readAdGroupAndKeywords(
    client,
    customerId,
    input.adGroupId
  );
  if (!live || live.status === "REMOVED") {
    throw new Error(`Ad group ${input.adGroupId} was not found or is removed.`);
  }
  if (
    input.expectedAdGroupName !== undefined &&
    live.name !== input.expectedAdGroupName
  ) {
    throw new Error(
      `Ad group ${input.adGroupId} is named "${live.name ?? ""}", not "${input.expectedAdGroupName}".`
    );
  }
  assertNegativesSpareKeywords(
    normalizeNegativeKeywords(input.keywords),
    live.keywords,
    `ad group ${input.adGroupId}`
  );
  return client.mutate({
    customerId,
    operations,
    validateOnly: input.mode !== "execute",
  });
}

export async function addCampaignNegativeKeywords(
  client: GoogleAdsClient,
  input: CampaignNegativeKeywordInput
) {
  return client.mutate({
    customerId: normalizeCustomerId(input.customerId),
    operations: buildCampaignNegativeKeywordOperations(input),
    validateOnly: input.mode !== "execute",
  });
}

function assertNumericId(value: string, fieldName: string): void {
  if (!/^\d+$/u.test(value)) {
    throw new Error(`${fieldName} must contain only digits.`);
  }
}
