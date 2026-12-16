import {
  resolveUtmParameters,
  utmQueryString,
} from "@patronage/connector-lifecycle";
import type {
  LinkTracking,
  LinkTrackingDefaults,
} from "@patronage/connector-lifecycle";
import { z } from "zod";

import {
  ambiguousWrite,
  invalidInput,
  send,
  thrownBeforeSend,
  unverifiedTarget,
} from "./internal/code-mode-errors.js";
import { namedInputMessage } from "./internal/code-mode-input.js";
import {
  firstUnverifiedField,
  googleMoney,
  sentFields,
} from "./internal/code-mode-readback.js";
import type { GoogleMoney } from "./internal/code-mode-readback.js";
import type { GoogleAdsClient, MutateResult } from "./rest/index.js";
import { assertNegativesSpareKeywords } from "./workflows/negative-keywords.js";

// ---------------------------------------------------------------------------
// Google Ads writes in Code Mode
//
// Each write method reads its target and proves it belongs to the connected
// customer before the host saves a durable attempt. Only the returned `run`
// closure sends a write: one googleAds:mutate with partialFailure false, so
// Google applies all of its operations or none. The host then checkpoints the
// acknowledged write and calls `verification.unverifiedField`, which reads
// the objects back and names the first sent field Google does not show, so a
// mismatch is reported as ambiguous and never replayed.
//
// Nothing here starts delivery as a side effect: every create leaves the new
// campaign or ad group PAUSED, and turning one on is its own update, with
// status ENABLED sent alone, after every create that could fail.

/** What the host supplies to a write method. Credentials never cross it. */
export interface GoogleCodeModeWriteContext {
  /** The ten-digit customer id, without dashes. */
  customerId: string;
  client: GoogleAdsClient;
  /** The Project's UTM source and medium for Google links, when set. */
  linkTracking?: LinkTrackingDefaults;
  /** The current time in ms; tests pass a fixed clock. */
  now?: () => number;
}

type Row = Record<string, unknown>;
type Snapshot = Record<string, unknown>;

const record = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;
const flag = (value: unknown) =>
  typeof value === "boolean" ? value : undefined;

/**
 * A criterion's negative flag: omitted is Google's default, false; anything
 * but a boolean is unreadable, undefined.
 */
const polarity = (value: unknown) =>
  value === undefined ? false : flag(value);

// A criterion type Loop can classify: Google's UNSPECIFIED and UNKNOWN name
// none, so they are as unreadable as a missing type.
const KNOWN_TYPE = /^(?!UNSPECIFIED$|UNKNOWN$)[A-Z][A-Z0-9_]*$/u;

const MAX_PAGES = 20;

// Each row's page request id, kept privately so a check that refuses on a
// row can name the response that decided it, in the activity log only.
const rowTraces = new WeakMap<Row, string>();

/** The request id of the search page that returned this row, if any. */
const traceOf = (row: Row) => rowTraces.get(row);

/** Every row of one GAQL query, following nextPageToken. */
async function searchAll(
  client: GoogleAdsClient,
  customerId: string,
  query: string,
  pageToken?: string,
  rows: Row[] = [],
  page = 0
): Promise<Row[]> {
  if (page >= MAX_PAGES) {
    throw new Error(`A Google Ads read needed more than ${MAX_PAGES} pages.`);
  }
  const result = await client.search({
    customerId,
    query,
    ...(pageToken === undefined ? {} : { pageToken }),
  });
  for (const row of result.rows) {
    if (result.requestId && typeof row === "object" && row !== null) {
      rowTraces.set(row, result.requestId);
    }
    rows.push(row);
  }
  return result.nextPageToken
    ? searchAll(client, customerId, query, result.nextPageToken, rows, page + 1)
    : rows;
}

const id = z.string().regex(/^[1-9]\d{0,19}$/u);

/**
 * A resource of this customer, by collection; its trailing id, or undefined.
 * Composite ids join parts with `~`, and a campaign asset's ends in its field
 * type, such as `401~9~SITELINK`.
 */
function ownedId(
  customerId: string,
  collection: string,
  resourceName: unknown
): string | undefined {
  const match = new RegExp(
    `^customers/${customerId}/${collection}/(?<id>[0-9][0-9A-Z_~]*)$`,
    "u"
  ).exec(text(resourceName) ?? "");
  return match?.groups?.id;
}

function resource(customerId: string, collection: string, objectId: string) {
  return `customers/${customerId}/${collection}/${objectId}`;
}

// ---------------------------------------------------------------------------
// Account, schedule and money

interface Account {
  currency: string;
  timeZone: string;
}

const accountRow = z.object({
  customer: z.object({
    currencyCode: z.string().regex(/^[A-Z]{3}$/u),
    id: z.string(),
    timeZone: z.string().min(1).max(64),
  }),
});

/** The connected customer's currency and time zone, after proving it. */
async function account(
  client: GoogleAdsClient,
  customerId: string
): Promise<Account> {
  const rows = await searchAll(
    client,
    customerId,
    "SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1"
  );
  const parsed = accountRow.safeParse(rows[0]);
  if (
    rows.length !== 1 ||
    !parsed.success ||
    parsed.data.customer.id !== customerId
  ) {
    throw unverifiedTarget();
  }
  return {
    currency: parsed.data.customer.currencyCode,
    timeZone: parsed.data.customer.timeZone,
  };
}

/** The account's local time as Google writes schedules: YYYY-MM-DD HH:MM:SS. */
function localDateTime(now: number, timeZone: string) {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      timeZone,
      year: "numeric",
    }).formatToParts(now);
  } catch {
    throw unverifiedTarget();
  }
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

const startOf = (date: string) => `${date} 00:00:00`;
// Google ends a campaign at the end of its last day, in the account's time.
const endOf = (date: string) => `${date} 23:59:59`;

function refuseCurrency(input: { currency?: string }, live: Account) {
  if (input.currency !== undefined && input.currency !== live.currency) {
    throw invalidInput(
      "currency: the account bills in a different currency; amounts are in the account currency"
    );
  }
}

/** Whole cents of the account currency, in micros. */
const toMicros = (amount: number) => Math.round(amount * 100) * 10_000;

// Currencies Google bills in whole units (currency_constant
// billable_unit_micros 1,000,000). Every other currency bills in cents or
// finer, which whole-cent amounts already meet.
const WHOLE_UNIT_CURRENCIES: ReadonlySet<string> = new Set([
  "CLP",
  "COP",
  "DJF",
  "GNF",
  "IDR",
  "ISK",
  "JPY",
  "KRW",
  "PKR",
  "PYG",
  "ROL",
  "RSD",
  "RWF",
  "TRL",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const WHOLE_UNIT_MICROS = 1_000_000;

/**
 * Refuses, before any send, an amount finer than the account currency's
 * billable unit, such as 2.40 JPY: Google bills yen in whole units.
 */
function refuseSubUnit(
  field: string,
  amounts: readonly (number | undefined)[],
  live: Account
) {
  if (
    WHOLE_UNIT_CURRENCIES.has(live.currency) &&
    amounts.some(
      (amount) =>
        amount !== undefined && toMicros(amount) % WHOLE_UNIT_MICROS !== 0
    )
  ) {
    throw invalidInput(
      `${field}: the account currency bills in whole units; send a whole amount`
    );
  }
}

const microsOf = (value: unknown) => {
  const micros =
    text(value) ?? (typeof value === "number" ? String(value) : undefined);
  return micros !== undefined && /^\d{1,18}$/u.test(micros)
    ? micros
    : undefined;
};

function moneyOf(micros: unknown, currency: unknown): GoogleMoney | undefined {
  const amount = microsOf(micros);
  const code = text(currency);
  return amount === undefined || code === undefined
    ? undefined
    : { amountMicros: amount, currencyCode: code };
}

// ---------------------------------------------------------------------------
// History: an in-place edit keeps each changed field as a before/after pair,
// read from the ownership lookup that precedes the write. null means the
// field was unset; a prior value Loop cannot read is omitted.

type HistoryValue = string | number | null;
type History = Record<string, HistoryValue>;

function history(
  pairs: readonly (readonly [
    string,
    HistoryValue | undefined,
    HistoryValue | undefined,
  ])[]
): History {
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

function amountBefore(micros: unknown) {
  const value = microsOf(micros);
  return value === undefined ? undefined : Number(value) / 1_000_000;
}

const dateOf = (dateTime: unknown) =>
  /^\d{4}-\d{2}-\d{2}/u.exec(text(dateTime) ?? "")?.[0];

// ---------------------------------------------------------------------------
// Live objects

const CAMPAIGN_FIELDS = [
  "customer.id",
  "customer.currency_code",
  "campaign.resource_name",
  "campaign.id",
  "campaign.name",
  "campaign.status",
  "campaign.experiment_type",
  "campaign.advertising_channel_type",
  "campaign.bidding_strategy_type",
  "campaign.bidding_strategy",
  "campaign.manual_cpc.enhanced_cpc_enabled",
  "campaign.target_spend.cpc_bid_ceiling_micros",
  "campaign.start_date_time",
  "campaign.end_date_time",
  "campaign.final_url_suffix",
  "campaign.network_settings.target_google_search",
  "campaign.network_settings.target_search_network",
  "campaign.network_settings.target_content_network",
  "campaign.geo_target_type_setting.positive_geo_target_type",
  "campaign.geo_target_type_setting.negative_geo_target_type",
  "campaign.contains_eu_political_advertising",
  "campaign_budget.resource_name",
  "campaign_budget.amount_micros",
  "campaign_budget.total_amount_micros",
  "campaign_budget.period",
  "campaign_budget.type",
  "campaign_budget.explicitly_shared",
  "campaign_budget.delivery_method",
].join(", ");

interface LiveCampaign {
  budget: Row;
  /** The id of the budget, when it is this customer's. */
  budgetId?: string;
  campaign: Row;
  currency?: string;
  id: string;
}

/** One campaign of this customer, with its budget, or target_unverified. */
async function readCampaign(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string
): Promise<LiveCampaign> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ${CAMPAIGN_FIELDS} FROM campaign WHERE campaign.id = ${id.parse(campaignId)}`
  );
  const [row] = rows;
  const campaign = record(row?.campaign);
  if (
    rows.length !== 1 ||
    text(record(row?.customer).id) !== customerId ||
    ownedId(customerId, "campaigns", campaign.resourceName) !== campaignId
  ) {
    throw unverifiedTarget();
  }
  return {
    budget: record(row?.campaignBudget),
    budgetId: ownedId(
      customerId,
      "campaignBudgets",
      record(row?.campaignBudget).resourceName
    ),
    campaign,
    currency: text(record(row?.customer).currencyCode),
    id: campaignId,
  };
}

/** The campaign as Loop compares it: every field a write may send. */
function campaignSnapshot(live: LiveCampaign): Snapshot {
  const { budget, campaign, currency } = live;
  const strategy = text(campaign.biddingStrategyType);
  const network = record(campaign.networkSettings);
  const geo = record(campaign.geoTargetTypeSetting);
  const manual = record(campaign.manualCpc);
  return {
    advertisingChannelType: text(campaign.advertisingChannelType),
    biddingStrategyType: strategy,
    budgetDeliveryMethod: text(budget.deliveryMethod),
    budgetExplicitlyShared: flag(budget.explicitlyShared),
    budgetId: live.budgetId ?? null,
    containsEuPoliticalAdvertising: text(
      campaign.containsEuPoliticalAdvertising
    ),
    dailyBudget: moneyOf(budget.amountMicros, currency),
    // Google's REST JSON omits enhancedCpcEnabled when it is false, so a
    // manual CPC campaign that does not show it is not enhanced.
    enhancedCpcEnabled:
      strategy === "MANUAL_CPC"
        ? (flag(manual.enhancedCpcEnabled) ?? false)
        : flag(manual.enhancedCpcEnabled),
    endDateTime: text(campaign.endDateTime),
    finalUrlSuffix: text(campaign.finalUrlSuffix),
    geoTargetTypeSetting: {
      negativeGeoTargetType: text(geo.negativeGeoTargetType),
      positiveGeoTargetType: text(geo.positiveGeoTargetType),
    },
    maxCpc: moneyOf(record(campaign.targetSpend).cpcBidCeilingMicros, currency),
    name: text(campaign.name),
    networkSettings: {
      targetContentNetwork: flag(network.targetContentNetwork),
      targetGoogleSearch: flag(network.targetGoogleSearch),
      targetSearchNetwork: flag(network.targetSearchNetwork),
    },
    portfolioBiddingStrategy: text(campaign.biddingStrategy) ?? null,
    startDateTime: text(campaign.startDateTime),
    status: text(campaign.status),
  };
}

const keywordView = (keyword: unknown) => {
  const value = record(keyword);
  return { matchType: text(value.matchType), text: text(value.text) };
};

/**
 * Google may list a default DEVICE row per device. One with no bid
 * modifier, or 1.0, changes nothing; any other modifier is an adjustment.
 */
function isNeutralDevice(type: unknown, negative: boolean, modifier: unknown) {
  return (
    type === "DEVICE" &&
    !negative &&
    (modifier === undefined || Number(modifier) === 1)
  );
}

/**
 * A campaign's live criteria, grouped as Loop sends them. Anything else
 * (an excluded location, a device or audience rule) lands in
 * `otherCriteria`, which every create expects empty.
 */
async function readCampaignCriteria(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string
): Promise<Snapshot> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT campaign_criterion.resource_name, campaign_criterion.type, campaign_criterion.negative, campaign_criterion.bid_modifier, campaign_criterion.location.geo_target_constant, campaign_criterion.language.language_constant, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.status != 'REMOVED'`
  );
  const locations: unknown[] = [];
  const languages: unknown[] = [];
  const negativeKeywords: unknown[] = [];
  const otherCriteria: unknown[] = [];
  for (const row of rows) {
    const criterion = record(row.campaignCriterion);
    const owned = ownedId(
      customerId,
      "campaignCriteria",
      criterion.resourceName
    );
    if (!owned?.startsWith(`${campaignId}~`)) {
      throw unverifiedTarget();
    }
    const type = text(criterion.type);
    const negative = criterion.negative === true;
    if (type === "LOCATION" && !negative) {
      locations.push(text(record(criterion.location).geoTargetConstant));
    } else if (type === "LANGUAGE" && !negative) {
      languages.push(text(record(criterion.language).languageConstant));
    } else if (type === "KEYWORD" && negative) {
      negativeKeywords.push(keywordView(criterion.keyword));
    } else if (!isNeutralDevice(type, negative, criterion.bidModifier)) {
      otherCriteria.push(`${negative ? "NEGATIVE_" : ""}${type ?? "UNKNOWN"}`);
    }
  }
  return { languages, locations, negativeKeywords, otherCriteria };
}

const AD_GROUP_FIELDS = [
  "customer.id",
  "customer.currency_code",
  "ad_group.resource_name",
  "ad_group.id",
  "ad_group.name",
  "ad_group.status",
  "ad_group.type",
  "ad_group.cpc_bid_micros",
  "ad_group.final_url_suffix",
  "campaign.resource_name",
  "campaign.status",
  "campaign.bidding_strategy_type",
  "campaign.bidding_strategy",
  "campaign.end_date_time",
  "campaign.experiment_type",
].join(", ");

interface LiveAdGroup {
  adGroup: Row;
  campaign: Row;
  campaignId: string;
  currency?: string;
  id: string;
}

/** One ad group of this customer, with its campaign, or target_unverified. */
async function readAdGroup(
  client: GoogleAdsClient,
  customerId: string,
  adGroupId: string
): Promise<LiveAdGroup> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ${AD_GROUP_FIELDS} FROM ad_group WHERE ad_group.id = ${id.parse(adGroupId)}`
  );
  const [row] = rows;
  const adGroup = record(row?.adGroup);
  const campaign = record(row?.campaign);
  const campaignId = ownedId(customerId, "campaigns", campaign.resourceName);
  if (
    rows.length !== 1 ||
    text(record(row?.customer).id) !== customerId ||
    ownedId(customerId, "adGroups", adGroup.resourceName) !== adGroupId ||
    !campaignId
  ) {
    throw unverifiedTarget();
  }
  return {
    adGroup,
    campaign,
    campaignId,
    currency: text(record(row?.customer).currencyCode),
    id: adGroupId,
  };
}

function adGroupSnapshot(live: LiveAdGroup): Snapshot {
  const { adGroup, campaign, currency } = live;
  return {
    campaignBiddingStrategyType: text(campaign.biddingStrategyType),
    campaignId: live.campaignId,
    cpcBid: moneyOf(adGroup.cpcBidMicros, currency),
    finalUrlSuffix: text(adGroup.finalUrlSuffix),
    name: text(adGroup.name),
    status: text(adGroup.status),
    type: text(adGroup.type),
  };
}

/**
 * The GAQL fields that read a keyword's own bid, as money: its micros and
 * the customer's currency. Selected only when a write sent keyword bids, so
 * a write without one reads its keywords as before.
 */
const KEYWORD_BID_FIELDS =
  ", ad_group_criterion.cpc_bid_micros, customer.currency_code";

/**
 * A positive keyword's own bid, as money, when Google shows one. A keyword
 * that takes its ad group's bid has none.
 */
const keywordBid = (row: Row, criterion: Row) =>
  moneyOf(criterion.cpcBidMicros, record(row.customer).currencyCode);

/** An ad group's live keywords and negatives, and any other criterion. */
async function readAdGroupCriteria(
  client: GoogleAdsClient,
  customerId: string,
  adGroupId: string,
  options: { bids?: boolean } = {}
): Promise<Snapshot> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ad_group_criterion.resource_name, ad_group_criterion.type, ad_group_criterion.negative, ad_group_criterion.status, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type${options.bids ? KEYWORD_BID_FIELDS : ""} FROM ad_group_criterion WHERE ad_group.id = ${adGroupId} AND ad_group_criterion.status != 'REMOVED'`
  );
  const keywords: unknown[] = [];
  const negativeKeywords: unknown[] = [];
  const otherCriteria: unknown[] = [];
  for (const row of rows) {
    const criterion = record(row.adGroupCriterion);
    const owned = ownedId(
      customerId,
      "adGroupCriteria",
      criterion.resourceName
    );
    if (!owned?.startsWith(`${adGroupId}~`)) {
      throw unverifiedTarget(traceOf(row), "criterion_mismatch");
    }
    // A criterion Loop cannot classify could be a keyword a negative
    // blocks, so the check fails closed on it (#3208).
    const type = text(criterion.type);
    const negative = polarity(criterion.negative);
    if (!(type && KNOWN_TYPE.test(type)) || negative === undefined) {
      throw unverifiedTarget(traceOf(row), "keyword_unreadable");
    }
    if (type !== "KEYWORD") {
      otherCriteria.push(type);
    } else if (negative) {
      negativeKeywords.push(keywordView(criterion.keyword));
    } else {
      if (!text(record(criterion.keyword).text)?.trim()) {
        throw unverifiedTarget(traceOf(row), "keyword_unreadable");
      }
      keywords.push({
        ...keywordView(criterion.keyword),
        ...(options.bids ? { cpcBid: keywordBid(row, criterion) } : {}),
        status: text(criterion.status),
      });
    }
  }
  return { keywords, negativeKeywords, otherCriteria };
}

const adTexts = (assets: unknown) =>
  Array.isArray(assets) ? assets.map((asset) => text(record(asset).text)) : [];

/** An ad group's live responsive search ads, as Loop compares them. */
async function readAdGroupAds(
  client: GoogleAdsClient,
  customerId: string,
  adGroupId: string
): Promise<unknown[]> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2 FROM ad_group_ad WHERE ad_group.id = ${adGroupId} AND ad_group_ad.status != 'REMOVED'`
  );
  return rows.map((row) => {
    const adGroupAd = record(row.adGroupAd);
    if (
      !ownedId(customerId, "adGroupAds", adGroupAd.resourceName)?.startsWith(
        `${adGroupId}~`
      )
    ) {
      throw unverifiedTarget();
    }
    const ad = record(adGroupAd.ad);
    const rsa = record(ad.responsiveSearchAd);
    return {
      descriptions: adTexts(rsa.descriptions),
      finalUrls: Array.isArray(ad.finalUrls) ? ad.finalUrls : undefined,
      headlines: adTexts(rsa.headlines),
      path1: text(rsa.path1),
      path2: text(rsa.path2),
      status: text(adGroupAd.status),
      type: text(ad.type),
    };
  });
}

// ---------------------------------------------------------------------------
// Sending and verifying

interface WriteVerification {
  objectId: string;
  field: string;
  unverifiedField: () => Promise<string | undefined>;
}

interface WriteResult {
  success: boolean;
  providerRequestId?: string;
  returnedObjectIds?: string[];
  value: unknown;
  verification?: WriteVerification;
}

interface PreparedWrite {
  /** Before/after pairs for the fields this in-place edit changes. */
  history?: History;
  objectId?: string;
  parentId?: string;
  run: () => Promise<WriteResult>;
}

export interface GoogleWriteMethod {
  description: string;
  inputSchema: z.ZodType;
  invalidInputMessage: (error: z.ZodError) => string | undefined;
  rwClass: "write";
  prepare: (
    context: GoogleCodeModeWriteContext,
    input: unknown
  ) => Promise<PreparedWrite>;
}

/** One all-or-nothing mutate; its result, or ambiguous when unreadable. */
async function mutate(
  { client, customerId }: GoogleCodeModeWriteContext,
  operations: unknown[]
): Promise<MutateResult> {
  const result = await send(() =>
    client.mutate({
      customerId,
      operations,
      partialFailure: false,
      validateOnly: false,
    })
  );
  // Google answers every operation of an applied mutate, in order. A reply
  // without them, or with a partial failure Loop did not ask for, is a
  // success Loop cannot read.
  if (
    result.partialFailureError !== undefined ||
    result.mutateOperationResponses.length !== operations.length
  ) {
    throw ambiguousWrite(undefined, result.requestId ?? undefined);
  }
  return result;
}

/** The id Google gave the object an operation created, or ambiguous. */
function createdId(
  result: MutateResult,
  index: number,
  customerId: string,
  collection: string
): string {
  const response = record(result.mutateOperationResponses[index]);
  const [created] = Object.values(response).map(
    (value) => record(value).resourceName
  );
  const objectId = ownedId(customerId, collection, created);
  if (!objectId) {
    throw ambiguousWrite(undefined, result.requestId ?? undefined);
  }
  return objectId;
}

/**
 * A successful write and the readback that confirms it: `expected` holds
 * every field sent (plus anything the write relies on), `read` returns the
 * live object as Loop compares it.
 */
function verified(
  result: MutateResult,
  objectId: string,
  value: unknown,
  expected: Snapshot,
  read: () => Promise<Snapshot>,
  returnedObjectIds?: string[]
): WriteResult {
  const [field = "object"] = sentFields(expected);
  return {
    success: true,
    ...(result.requestId ? { providerRequestId: result.requestId } : {}),
    ...(returnedObjectIds ? { returnedObjectIds } : {}),
    value,
    verification: {
      field,
      objectId,
      unverifiedField: async () => firstUnverifiedField(expected, await read()),
    },
  };
}

// ---------------------------------------------------------------------------
// Inputs

// Text that reaches Postgres JSON must be well formed: no unpaired UTF-16
// surrogate (a cut emoji) and no control character such as NUL.
const wellFormed = (value: string) =>
  !(/\p{Surrogate}/u.test(value) || /\p{Cc}/u.test(value));
const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      wellFormed,
      "must not contain a control character or a split character (an unpaired UTF-16 surrogate)"
    );
const objectName = plainText(255);
const writeMoney = z
  .number()
  .positive()
  .max(1_000_000)
  .refine(
    (value) => Math.round(value * 100) / 100 === value,
    "must have at most two decimal places"
  );
const currency = z
  .string()
  .regex(/^[A-Z]{3}$/u)
  .optional();
const httpUrl = z
  .url({ protocol: /^https?$/u })
  .max(2048)
  .refine(wellFormed, "must be well formed");
const isoDate = z.iso.date();

// Google's KeywordInfo text limit: 80 characters and 10 words.
const MAX_KEYWORD_WORDS = 10;
const keywordText = plainText(80).refine(
  (value) => value.split(/\s+/u).length <= MAX_KEYWORD_WORDS,
  `must have at most ${MAX_KEYWORD_WORDS} words`
);
const matchType = z.enum(["BROAD", "EXACT", "PHRASE"]);
const negativeMatchType = z.enum(["EXACT", "PHRASE"]);
// A positive keyword. cpcBid is its own Manual CPC bid; without one it takes
// its ad group's bid.
const keyword = z.strictObject({
  matchType,
  text: keywordText,
  cpcBid: writeMoney.optional(),
});
type KeywordInput = z.infer<typeof keyword>;
const hasKeywordBid = (keywords: readonly KeywordInput[]) =>
  keywords.some((item) => item.cpcBid !== undefined);

/** One ENABLED positive keyword create, with its own bid when it has one. */
function keywordCreate(adGroup: string, item: KeywordInput) {
  return {
    adGroup,
    ...(item.cpcBid === undefined
      ? {}
      : { cpcBidMicros: String(toMicros(item.cpcBid)) }),
    keyword: { matchType: item.matchType, text: item.text },
    status: "ENABLED",
  };
}

/** A sent keyword as its readback must show it: bids as money. */
function expectedKeyword(item: KeywordInput, currencyCode: string) {
  return {
    matchType: item.matchType,
    text: item.text,
    ...(item.cpcBid === undefined
      ? {}
      : { cpcBid: googleMoney(toMicros(item.cpcBid), currencyCode) }),
    status: "ENABLED",
  };
}
const negativeKeyword = z.strictObject({
  matchType: negativeMatchType,
  text: keywordText,
});

/** No keyword twice: the same text (any case) and match type. */
function distinctKeywords(
  keywords: readonly { matchType: string; text: string }[],
  path: string,
  ctx: z.RefinementCtx
) {
  const seen = new Set<string>();
  for (const [index, item] of keywords.entries()) {
    const key = `${item.matchType}:${item.text.toLocaleLowerCase()}`;
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        message: "repeats an earlier keyword",
        path: [path, index],
      });
    }
    seen.add(key);
  }
}

const distinctIds = (values: readonly string[]) =>
  new Set(values).size === values.length;

const trackingInput = z.union([
  z.literal(false),
  z.strictObject({
    campaign: plainText(255).optional(),
    content: plainText(255).optional(),
    medium: plainText(255).optional(),
    source: plainText(255).optional(),
  }),
]);

function finalUrlSuffix(input: {
  campaign: string;
  content?: string;
  defaults?: LinkTrackingDefaults;
  destinations: readonly string[];
  tracking?: false | Record<string, string | undefined>;
}) {
  return utmQueryString(
    resolveUtmParameters({
      campaign: input.campaign,
      ...(input.content === undefined ? {} : { content: input.content }),
      ...(input.defaults ? { defaults: input.defaults } : {}),
      platform: "google",
      ...(input.tracking === undefined
        ? {}
        : { tracking: input.tracking as LinkTracking }),
    }),
    input.destinations
  );
}

const ACTIVE_STATUSES = new Set(["ENABLED", "PAUSED"]);

function refuseRemoved(name: string, status: unknown) {
  if (!ACTIVE_STATUSES.has(text(status) ?? "")) {
    throw invalidInput(`${name}: is removed or not ENABLED or PAUSED`);
  }
}

/** Refuses a change that would serve under a campaign whose end has passed. */
function refuseEnded(
  name: string,
  endDateTime: unknown,
  live: Account,
  now: number
) {
  const end = text(endDateTime);
  if (end !== undefined && end <= localDateTime(now, live.timeZone)) {
    throw invalidInput(
      `${name}: the campaign's schedule has ended; set a later endDate with updateCampaign first`
    );
  }
}

/**
 * Refuses activation under an experiment or draft. A campaign whose type
 * the readback does not show counts as not BASE.
 */
function refuseNotBase(name: string, experimentType: unknown) {
  if (text(experimentType) !== "BASE") {
    throw invalidInput(
      `${name}: the campaign is an experiment or draft; turn on only an ordinary campaign`
    );
  }
}

/** A change needs ENABLED alone, or at least one other field. */
function checkUpdate(changeKeys: readonly string[]) {
  return (input: Record<string, unknown>, ctx: z.RefinementCtx) => {
    const changed = changeKeys.filter((key) => input[key] !== undefined);
    if (input.status === "ENABLED") {
      for (const key of changed) {
        ctx.addIssue({
          code: "custom",
          message:
            "cannot change together with status ENABLED; send ENABLED alone",
          path: [key],
        });
      }
      return;
    }
    if (!(input.status || changed.length)) {
      ctx.addIssue({
        code: "custom",
        message: "set status or at least one field to change",
        path: [],
      });
    }
  };
}

const MANUAL_CPC = "MANUAL_CPC";
const MAXIMIZE_CLICKS = "TARGET_SPEND";

// ---------------------------------------------------------------------------
// Methods

const createCampaignInput = z
  .strictObject({
    name: objectName,
    dailyBudget: writeMoney,
    currency,
    bidding: z.enum(["MANUAL_CPC", "MAXIMIZE_CLICKS"]),
    maxCpc: writeMoney.optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    locations: z
      .array(z.string().regex(/^[1-9]\d{0,9}$/u))
      .min(1)
      .max(50)
      .refine(distinctIds, "must not repeat a location"),
    languages: z
      .array(z.string().regex(/^[1-9]\d{0,5}$/u))
      .min(1)
      .max(10)
      .refine(distinctIds, "must not repeat a language"),
    negativeKeywords: z.array(negativeKeyword).max(200).optional(),
    tracking: trackingInput.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.bidding === "MAXIMIZE_CLICKS" && input.maxCpc === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "MAXIMIZE_CLICKS needs maxCpc, its CPC bid ceiling",
        path: ["maxCpc"],
      });
    }
    if (input.bidding === "MANUAL_CPC" && input.maxCpc !== undefined) {
      ctx.addIssue({
        code: "custom",
        message:
          "MANUAL_CPC has no campaign bid; set cpcBid on each ad group with createAdGroup",
        path: ["maxCpc"],
      });
    }
    if (input.maxCpc !== undefined && input.maxCpc > input.dailyBudget) {
      ctx.addIssue({
        code: "custom",
        message: "cannot exceed dailyBudget",
        path: ["maxCpc"],
      });
    }
    if (input.startDate && input.endDate && input.endDate < input.startDate) {
      ctx.addIssue({
        code: "custom",
        message: "must not be before startDate",
        path: ["endDate"],
      });
    }
    distinctKeywords(input.negativeKeywords ?? [], "negativeKeywords", ctx);
  });

const updateCampaignChanges = ["name", "dailyBudget", "maxCpc", "endDate"];
const updateCampaignInput = z
  .strictObject({
    campaignId: id,
    status: z.enum(["ENABLED", "PAUSED"]).optional(),
    name: objectName.optional(),
    dailyBudget: writeMoney.optional(),
    maxCpc: writeMoney.optional(),
    endDate: isoDate.optional(),
    currency,
  })
  .superRefine(checkUpdate(updateCampaignChanges));

const responsiveSearchAd = z.strictObject({
  headlines: z.array(plainText(30)).min(3).max(15),
  descriptions: z.array(plainText(90)).min(2).max(4),
  finalUrl: httpUrl,
  path1: plainText(15).optional(),
  path2: plainText(15).optional(),
});

const createAdGroupInput = z
  .strictObject({
    campaignId: id,
    name: objectName,
    cpcBid: writeMoney.optional(),
    currency,
    keywords: z.array(keyword).min(1).max(200),
    negativeKeywords: z.array(negativeKeyword).max(200).optional(),
    ads: z.array(responsiveSearchAd).min(1).max(3),
    tracking: trackingInput.optional(),
  })
  .superRefine((input, ctx) => {
    distinctKeywords(input.keywords, "keywords", ctx);
    distinctKeywords(input.negativeKeywords ?? [], "negativeKeywords", ctx);
    for (const [index, ad] of input.ads.entries()) {
      if (ad.path2 !== undefined && ad.path1 === undefined) {
        ctx.addIssue({
          code: "custom",
          message: "needs path1",
          path: ["ads", index, "path2"],
        });
      }
    }
  });

const updateAdGroupInput = z
  .strictObject({
    adGroupId: id,
    status: z.enum(["ENABLED", "PAUSED"]).optional(),
    name: objectName.optional(),
    cpcBid: writeMoney.optional(),
    currency,
  })
  .superRefine(checkUpdate(["name", "cpcBid"]));

const addKeywordsInput = z
  .strictObject({
    adGroupId: id,
    keywords: z.array(keyword).min(1).max(200),
    currency,
  })
  .superRefine((input, ctx) =>
    distinctKeywords(input.keywords, "keywords", ctx)
  );

const removeKeywordsInput = z.strictObject({
  adGroupId: id,
  criterionIds: z
    .array(id)
    .min(1)
    .max(100)
    .refine(distinctIds, "must not repeat a criterion"),
  expect: z.enum(["negative", "positive"]),
});

const updateKeywordInput = z
  .strictObject({
    adGroupId: id,
    criterionId: id,
    status: z.enum(["ENABLED", "PAUSED"]).optional(),
    cpcBid: writeMoney.optional(),
    currency,
  })
  .superRefine(checkUpdate(["cpcBid"]));

const addAdGroupNegativeKeywordsInput = z
  .strictObject({
    adGroupId: id,
    keywords: z.array(negativeKeyword).min(1).max(200),
  })
  .superRefine((input, ctx) =>
    distinctKeywords(input.keywords, "keywords", ctx)
  );

const addCampaignNegativeKeywordsInput = z
  .strictObject({
    campaignId: id,
    keywords: z.array(negativeKeyword).min(1).max(200),
  })
  .superRefine((input, ctx) =>
    distinctKeywords(input.keywords, "keywords", ctx)
  );

const createNegativeKeywordListInput = z
  .strictObject({
    listName: objectName,
    keywords: z.array(negativeKeyword).min(1).max(200),
    campaignIds: z
      .array(id)
      .min(1)
      .max(100)
      .refine(distinctIds, "must not repeat a campaign"),
  })
  .superRefine((input, ctx) =>
    distinctKeywords(input.keywords, "keywords", ctx)
  );

const updateAdInput = z.strictObject({
  adId: id,
  finalUrls: z
    .array(httpUrl)
    .min(1)
    .max(10)
    .refine(
      (urls) => new Set(urls).size === urls.length,
      "must not repeat a URL"
    ),
});

const addCampaignAssetsInput = z
  .strictObject({
    campaignId: id,
    sitelinks: z
      .array(
        z.strictObject({
          linkText: plainText(25),
          finalUrl: httpUrl,
          description1: plainText(35).optional(),
          description2: plainText(35).optional(),
        })
      )
      .max(20)
      .optional(),
    callouts: z.array(plainText(25)).max(20).optional(),
    structuredSnippets: z
      .array(
        z.strictObject({
          header: plainText(40),
          values: z.array(plainText(25)).min(3).max(10),
        })
      )
      .max(10)
      .optional(),
  })
  .superRefine((input, ctx) => {
    const count =
      (input.sitelinks?.length ?? 0) +
      (input.callouts?.length ?? 0) +
      (input.structuredSnippets?.length ?? 0);
    if (count === 0) {
      ctx.addIssue({
        code: "custom",
        message: "add at least one sitelink, callout or structured snippet",
        path: [],
      });
    }
    for (const [index, sitelink] of (input.sitelinks ?? []).entries()) {
      const lone =
        sitelink.description1 === undefined ? "description2" : "description1";
      if (
        (sitelink.description1 === undefined) !==
        (sitelink.description2 === undefined)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "set description1 and description2 together, or neither",
          path: ["sitelinks", index, lone],
        });
      }
    }
  });

const createCampaign: GoogleWriteMethod = {
  description:
    "Create a PAUSED Search campaign on Google Search only (no search partners, no Display), with its own daily budget (in account currency units, whole cents) and its targeting, in one all-or-nothing write. bidding MANUAL_CPC sets each ad group's cpcBid later (createAdGroup); MAXIMIZE_CLICKS needs maxCpc, its CPC bid ceiling. locations are Google geo target constant ids (2840 is the United States, 2124 Canada) and languages are language constant ids (1000 English, 1003 Spanish, 1002 French); Loop targets people located in those places. negativeKeywords are campaign negatives (EXACT or PHRASE). startDate and endDate are dates in the account's time zone; the campaign ends at the end of endDate. Loop sets a final URL suffix with utm_source, utm_medium and utm_campaign (the campaign name) unless tracking is false; tracking overrides any value. Set currency to refuse an account billing in another currency. Loop declares no EU political advertising, verifies every field it sends on readback, money by amount and currency, and the criteria exactly. Code Mode makes no spend checks. Turn the campaign on with updateCampaign once its ad groups exist.",
  inputSchema: createCampaignInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = createCampaignInput.parse(input);
    const { client, customerId, now = Date.now } = context;
    const live = await account(client, customerId);
    refuseCurrency(args, live);
    refuseSubUnit("dailyBudget", [args.dailyBudget], live);
    refuseSubUnit("maxCpc", [args.maxCpc], live);
    const today = localDateTime(now(), live.timeZone).slice(0, 10);
    if (args.startDate !== undefined && args.startDate < today) {
      throw invalidInput(
        "startDate: is before today in the account's time zone"
      );
    }
    if (args.endDate !== undefined && args.endDate < today) {
      throw invalidInput("endDate: is before today in the account's time zone");
    }
    const budgetName = resource(customerId, "campaignBudgets", "-1");
    const campaignName = resource(customerId, "campaigns", "-2");
    const dailyBudget = toMicros(args.dailyBudget);
    const maxCpc =
      args.maxCpc === undefined ? undefined : toMicros(args.maxCpc);
    const suffix = finalUrlSuffix({
      campaign: args.name,
      ...(context.linkTracking ? { defaults: context.linkTracking } : {}),
      destinations: [],
      ...(args.tracking === undefined ? {} : { tracking: args.tracking }),
    });
    const networkSettings = {
      targetContentNetwork: false,
      targetGoogleSearch: true,
      targetSearchNetwork: false,
    };
    const geoTargetTypeSetting = {
      negativeGeoTargetType: "PRESENCE",
      positiveGeoTargetType: "PRESENCE",
    };
    const euPolitical = "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING";
    const strategy =
      args.bidding === "MANUAL_CPC" ? MANUAL_CPC : MAXIMIZE_CLICKS;
    const locations = args.locations.map(
      (value) => `geoTargetConstants/${value}`
    );
    const languages = args.languages.map(
      (value) => `languageConstants/${value}`
    );
    const negatives = args.negativeKeywords ?? [];
    const operations = [
      {
        campaignBudgetOperation: {
          create: {
            amountMicros: String(dailyBudget),
            deliveryMethod: "STANDARD",
            explicitlyShared: false,
            name: `${args.name} Budget`,
            resourceName: budgetName,
          },
        },
      },
      {
        campaignOperation: {
          create: {
            advertisingChannelType: "SEARCH",
            campaignBudget: budgetName,
            containsEuPoliticalAdvertising: euPolitical,
            ...(args.startDate
              ? { startDateTime: startOf(args.startDate) }
              : {}),
            ...(args.endDate ? { endDateTime: endOf(args.endDate) } : {}),
            ...(suffix ? { finalUrlSuffix: suffix } : {}),
            geoTargetTypeSetting,
            ...(maxCpc === undefined
              ? { manualCpc: { enhancedCpcEnabled: false } }
              : { targetSpend: { cpcBidCeilingMicros: String(maxCpc) } }),
            name: args.name,
            networkSettings,
            resourceName: campaignName,
            status: "PAUSED",
          },
        },
      },
      ...locations.map((geoTargetConstant) => ({
        campaignCriterionOperation: {
          create: {
            campaign: campaignName,
            location: { geoTargetConstant },
            negative: false,
          },
        },
      })),
      ...languages.map((languageConstant) => ({
        campaignCriterionOperation: {
          create: { campaign: campaignName, language: { languageConstant } },
        },
      })),
      ...negatives.map((item) => ({
        campaignCriterionOperation: {
          create: { campaign: campaignName, keyword: item, negative: true },
        },
      })),
    ];
    // Everything sent, every default spelled out, so the readback can be
    // compared with exactly what went out: the bidding strategy gives the
    // bid its meaning, money carries its currency, and the criteria must
    // match with nothing added.
    const expected: Snapshot = {
      name: args.name,
      status: "PAUSED",
      advertisingChannelType: "SEARCH",
      biddingStrategyType: strategy,
      portfolioBiddingStrategy: null,
      ...(maxCpc === undefined
        ? { enhancedCpcEnabled: false }
        : { maxCpc: googleMoney(maxCpc, live.currency) }),
      dailyBudget: googleMoney(dailyBudget, live.currency),
      budgetDeliveryMethod: "STANDARD",
      budgetExplicitlyShared: false,
      startDateTime: args.startDate ? startOf(args.startDate) : undefined,
      endDateTime: args.endDate ? endOf(args.endDate) : undefined,
      finalUrlSuffix: suffix || undefined,
      networkSettings,
      geoTargetTypeSetting,
      containsEuPoliticalAdvertising: euPolitical,
      locations,
      languages,
      negativeKeywords: negatives,
      otherCriteria: [],
    };
    return {
      async run() {
        const result = await mutate(context, operations);
        const campaignId = createdId(result, 1, customerId, "campaigns");
        return verified(
          result,
          campaignId,
          { id: campaignId, ...(suffix ? { finalUrlSuffix: suffix } : {}) },
          expected,
          async () => {
            const [campaign, criteria] = await Promise.all([
              readCampaign(client, customerId, campaignId),
              readCampaignCriteria(client, customerId, campaignId),
            ]);
            return { ...campaignSnapshot(campaign), ...criteria };
          },
          [campaignId]
        );
      },
    };
  },
};

type UpdateCampaignArgs = z.infer<typeof updateCampaignInput>;

/**
 * Every refusal an in-place campaign edit needs, before any send; the id of
 * the budget the campaign owns.
 */
function refuseCampaignUpdate(
  args: UpdateCampaignArgs,
  campaign: LiveCampaign,
  live: Account,
  now: number
) {
  const before = campaignSnapshot(campaign);
  refuseRemoved("campaignId", before.status);
  if (args.status === "ENABLED") {
    refuseNotBase("status", campaign.campaign.experimentType);
    refuseEnded("status", before.endDateTime, live, now);
  }
  const { budgetId } = campaign;
  const ownsDailyBudget =
    budgetId !== undefined &&
    campaign.budget.explicitlyShared === false &&
    text(campaign.budget.period) === "DAILY" &&
    text(campaign.budget.type) === "STANDARD";
  if (args.dailyBudget !== undefined && !ownsDailyBudget) {
    throw invalidInput(
      "dailyBudget: the campaign does not own a standard daily budget; Loop changes only a daily budget one campaign owns"
    );
  }
  const ownMaximizeClicks =
    before.biddingStrategyType === MAXIMIZE_CLICKS &&
    before.portfolioBiddingStrategy === null;
  if (args.maxCpc !== undefined && !ownMaximizeClicks) {
    throw invalidInput(
      "maxCpc: this campaign does not use its own Maximize Clicks strategy, so maxCpc is not its bid ceiling"
    );
  }
  if (args.endDate !== undefined) {
    const today = localDateTime(now, live.timeZone).slice(0, 10);
    const start = dateOf(before.startDateTime);
    if (args.endDate < today || (start && args.endDate < start)) {
      throw invalidInput(
        "endDate: must not be before today in the account's time zone or before the campaign's start"
      );
    }
    refuseRestart(args, before, live, now);
  }
  return budgetId;
}

/**
 * Moving the end of an ended ENABLED campaign would start it delivering
 * again, so that extension must pause it in the same write. Turning it on
 * stays its own call.
 */
function refuseRestart(
  args: UpdateCampaignArgs,
  before: Snapshot,
  live: Account,
  now: number
) {
  const end = text(before.endDateTime);
  const ended = end !== undefined && end <= localDateTime(now, live.timeZone);
  if (ended && before.status === "ENABLED" && args.status !== "PAUSED") {
    throw invalidInput(
      "endDate: the campaign is ENABLED and its schedule has ended, so a later end would restart it; send status PAUSED with the endDate, then turn it on with its own updateCampaign"
    );
  }
}

const updateCampaign: GoogleWriteMethod = {
  description:
    "Pause or turn on an owned campaign, rename it, set the daily budget it owns, its Maximize Clicks CPC bid ceiling (maxCpc, only on a campaign using Maximize Clicks; for Manual CPC set each ad group's cpcBid with updateAdGroup), or its endDate (in the account's time zone). Send ENABLED alone: it starts spending at once, up to the daily budget, so turn a campaign on only when a person has asked for it, after its ad groups exist. Loop refuses ENABLED when the campaign's end has passed, a shared or non-daily budget, and a removed campaign. To extend an ENABLED campaign whose end has passed, send status PAUSED with the endDate, then turn it on in its own call. Amounts are in account currency units, whole cents; set currency to refuse another currency. Loop verifies every field it sends on readback, money by amount and currency, and the bidding strategy a bid ceiling relies on. Code Mode makes no spend checks. To stop a campaign, pause it; Code Mode never removes one.",
  inputSchema: updateCampaignInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = updateCampaignInput.parse(input);
    const { client, customerId, now = Date.now } = context;
    const [live, campaign] = await Promise.all([
      account(client, customerId),
      readCampaign(client, customerId, args.campaignId),
    ]);
    refuseCurrency(args, live);
    refuseSubUnit("dailyBudget", [args.dailyBudget], live);
    refuseSubUnit("maxCpc", [args.maxCpc], live);
    const before = campaignSnapshot(campaign);
    const budgetId = refuseCampaignUpdate(args, campaign, live, now());
    const dailyBudget =
      args.dailyBudget === undefined ? undefined : toMicros(args.dailyBudget);
    const maxCpc =
      args.maxCpc === undefined ? undefined : toMicros(args.maxCpc);
    const update: Row = {};
    const mask: string[] = [];
    const set = (key: string, path: string, value: unknown) => {
      if (value !== undefined) {
        update[key] = value;
        mask.push(path);
      }
    };
    set("status", "status", args.status);
    set("name", "name", args.name);
    set(
      "targetSpend",
      "target_spend.cpc_bid_ceiling_micros",
      maxCpc === undefined ? undefined : { cpcBidCeilingMicros: String(maxCpc) }
    );
    set("endDateTime", "end_date_time", args.endDate && endOf(args.endDate));
    const operations = [
      ...(dailyBudget !== undefined && budgetId
        ? [
            {
              campaignBudgetOperation: {
                update: {
                  amountMicros: String(dailyBudget),
                  resourceName: resource(
                    customerId,
                    "campaignBudgets",
                    budgetId
                  ),
                },
                updateMask: "amount_micros",
              },
            },
          ]
        : []),
      ...(mask.length > 0
        ? [
            {
              campaignOperation: {
                update: {
                  ...update,
                  resourceName: resource(
                    customerId,
                    "campaigns",
                    args.campaignId
                  ),
                },
                updateMask: mask.join(","),
              },
            },
          ]
        : []),
    ];
    // A bid ceiling is a cap only under the campaign's own Maximize Clicks,
    // and a budget edit only counts on the budget the campaign still owns, so
    // the readback must show both with the amounts.
    const expected: Snapshot = {
      status: args.status,
      name: args.name,
      ...(maxCpc === undefined
        ? {}
        : {
            maxCpc: googleMoney(maxCpc, live.currency),
            biddingStrategyType: MAXIMIZE_CLICKS,
            portfolioBiddingStrategy: null,
          }),
      ...(dailyBudget === undefined
        ? {}
        : {
            dailyBudget: googleMoney(dailyBudget, live.currency),
            budgetExplicitlyShared: false,
            budgetId,
          }),
      endDateTime: args.endDate && endOf(args.endDate),
    };
    return {
      history: history([
        ["status", text(before.status) ?? null, args.status],
        ["name", text(before.name) ?? null, args.name],
        [
          "dailyBudget",
          amountBefore(campaign.budget.amountMicros),
          args.dailyBudget,
        ],
        [
          "maxCpc",
          amountBefore(
            record(campaign.campaign.targetSpend).cpcBidCeilingMicros
          ) ?? null,
          args.maxCpc,
        ],
        ["endDate", dateOf(before.endDateTime) ?? null, args.endDate],
      ]),
      objectId: args.campaignId,
      async run() {
        const result = await mutate(context, operations);
        return verified(
          result,
          args.campaignId,
          { success: true },
          expected,
          async () =>
            campaignSnapshot(
              await readCampaign(client, customerId, args.campaignId)
            )
        );
      },
    };
  },
};

/** Refuses a bid the campaign's strategy would ignore, before any send. */
function refuseMeaninglessBid(
  strategy: unknown,
  portfolio: unknown,
  field = "cpcBid",
  bid = "an ad group cpcBid"
) {
  if (text(strategy) !== MANUAL_CPC || text(portfolio)) {
    throw invalidInput(
      `${field}: this campaign does not use its own Manual CPC bidding, so ${bid} is not the bid`
    );
  }
}

const KEYWORD_BID_FIELD = "keywords.cpcBid";
const KEYWORD_BID = "a keyword cpcBid";

const createAdGroup: GoogleWriteMethod = {
  description:
    "Create a PAUSED standard Search ad group in an owned Search campaign, with its keywords (ENABLED; each may set its own cpcBid, only under the campaign's own Manual CPC), optional ad group negatives (EXACT or PHRASE) and one to three ENABLED responsive search ads, in one all-or-nothing write. cpcBid (account currency units, whole cents) is required under Manual CPC and refused under any other bidding. Loop refuses negatives that would block one of the ad group's own keywords. Loop sets the ad group's final URL suffix with utm_source, utm_medium, utm_campaign (the campaign name) and utm_content (the ad group name) unless tracking is false; a parameter a final URL already carries keeps its value. Returns the ad group id and suffix. Loop verifies every field it sends on readback, money (keyword bids included) by amount and currency, and the keywords, negatives and ads exactly. Turn it on with updateAdGroup.",
  inputSchema: createAdGroupInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = createAdGroupInput.parse(input);
    const { client, customerId } = context;
    const [live, campaign] = await Promise.all([
      account(client, customerId),
      readCampaign(client, customerId, args.campaignId),
    ]);
    refuseCurrency(args, live);
    refuseSubUnit("cpcBid", [args.cpcBid], live);
    refuseSubUnit(
      KEYWORD_BID_FIELD,
      args.keywords.map((item) => item.cpcBid),
      live
    );
    const parent = campaignSnapshot(campaign);
    refuseRemoved("campaignId", parent.status);
    if (parent.advertisingChannelType !== "SEARCH") {
      throw invalidInput("campaignId: is not a Search campaign");
    }
    const manual = parent.biddingStrategyType === MANUAL_CPC;
    if (args.cpcBid === undefined && manual) {
      throw invalidInput(
        "cpcBid: the campaign uses Manual CPC, so the ad group needs its bid"
      );
    }
    if (args.cpcBid !== undefined) {
      refuseMeaninglessBid(
        parent.biddingStrategyType,
        parent.portfolioBiddingStrategy
      );
    }
    const keywordBids = hasKeywordBid(args.keywords);
    if (keywordBids) {
      refuseMeaninglessBid(
        parent.biddingStrategyType,
        parent.portfolioBiddingStrategy,
        KEYWORD_BID_FIELD,
        KEYWORD_BID
      );
    }
    const negatives = args.negativeKeywords ?? [];
    try {
      assertNegativesSpareKeywords(
        negatives,
        args.keywords.map((item) => item.text),
        "the ad group"
      );
    } catch {
      throw invalidInput(
        "negativeKeywords: one would block one of the ad group's own keywords"
      );
    }
    const adGroupName = resource(customerId, "adGroups", "-10");
    const cpcBid =
      args.cpcBid === undefined ? undefined : toMicros(args.cpcBid);
    const suffix = finalUrlSuffix({
      campaign: text(parent.name) ?? args.name,
      content: args.name,
      ...(context.linkTracking ? { defaults: context.linkTracking } : {}),
      destinations: args.ads.map((ad) => ad.finalUrl),
      ...(args.tracking === undefined ? {} : { tracking: args.tracking }),
    });
    const ads = args.ads.map((ad) => ({
      descriptions: ad.descriptions,
      finalUrls: [ad.finalUrl],
      headlines: ad.headlines,
      path1: ad.path1,
      path2: ad.path2,
      status: "ENABLED",
      type: "RESPONSIVE_SEARCH_AD",
    }));
    const operations = [
      {
        adGroupOperation: {
          create: {
            campaign: resource(customerId, "campaigns", args.campaignId),
            ...(cpcBid === undefined ? {} : { cpcBidMicros: String(cpcBid) }),
            ...(suffix ? { finalUrlSuffix: suffix } : {}),
            name: args.name,
            resourceName: adGroupName,
            status: "PAUSED",
            type: "SEARCH_STANDARD",
          },
        },
      },
      ...args.keywords.map((item) => ({
        adGroupCriterionOperation: { create: keywordCreate(adGroupName, item) },
      })),
      ...negatives.map((item) => ({
        adGroupCriterionOperation: {
          create: { adGroup: adGroupName, keyword: item, negative: true },
        },
      })),
      ...args.ads.map((ad) => ({
        adGroupAdOperation: {
          create: {
            ad: {
              finalUrls: [ad.finalUrl],
              responsiveSearchAd: {
                descriptions: ad.descriptions.map((value) => ({ text: value })),
                headlines: ad.headlines.map((value) => ({ text: value })),
                ...(ad.path1 ? { path1: ad.path1 } : {}),
                ...(ad.path2 ? { path2: ad.path2 } : {}),
              },
            },
            adGroup: adGroupName,
            status: "ENABLED",
          },
        },
      })),
    ];
    const expected: Snapshot = {
      name: args.name,
      status: "PAUSED",
      type: "SEARCH_STANDARD",
      campaignId: args.campaignId,
      ...(cpcBid === undefined
        ? {}
        : { cpcBid: googleMoney(cpcBid, live.currency) }),
      ...(cpcBid === undefined && !keywordBids
        ? {}
        : { campaignBiddingStrategyType: MANUAL_CPC }),
      finalUrlSuffix: suffix || undefined,
      keywords: args.keywords.map((item) =>
        expectedKeyword(item, live.currency)
      ),
      negativeKeywords: negatives,
      ads,
      otherCriteria: [],
    };
    return {
      objectId: args.campaignId,
      async run() {
        const result = await mutate(context, operations);
        const adGroupId = createdId(result, 0, customerId, "adGroups");
        return verified(
          result,
          adGroupId,
          { id: adGroupId, ...(suffix ? { finalUrlSuffix: suffix } : {}) },
          expected,
          async () => {
            const [adGroup, criteria, readAds] = await Promise.all([
              readAdGroup(client, customerId, adGroupId),
              readAdGroupCriteria(client, customerId, adGroupId, {
                bids: keywordBids,
              }),
              readAdGroupAds(client, customerId, adGroupId),
            ]);
            return { ...adGroupSnapshot(adGroup), ...criteria, ads: readAds };
          },
          [adGroupId]
        );
      },
    };
  },
};

const updateAdGroup: GoogleWriteMethod = {
  description:
    "Pause or turn on an owned ad group, rename it, or set its cpcBid (account currency units, whole cents; only under its campaign's own Manual CPC bidding). Send ENABLED alone: under an ENABLED campaign the ad group starts serving at once. Loop refuses ENABLED when the campaign's end has passed, whatever the campaign's status, or the campaign is an experiment or draft, and refuses a removed ad group. Loop verifies every field it sends on readback, money by amount and currency, and the bidding strategy a bid relies on.",
  inputSchema: updateAdGroupInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = updateAdGroupInput.parse(input);
    const { client, customerId, now = Date.now } = context;
    const [live, adGroup] = await Promise.all([
      account(client, customerId),
      readAdGroup(client, customerId, args.adGroupId),
    ]);
    refuseCurrency(args, live);
    refuseSubUnit("cpcBid", [args.cpcBid], live);
    const before = adGroupSnapshot(adGroup);
    refuseRemoved("adGroupId", before.status);
    if (args.status === "ENABLED") {
      refuseRemoved("adGroupId: its campaign", adGroup.campaign.status);
      refuseNotBase("status: its campaign", adGroup.campaign.experimentType);
      refuseEnded("status", adGroup.campaign.endDateTime, live, now());
    }
    if (args.cpcBid !== undefined) {
      refuseMeaninglessBid(
        adGroup.campaign.biddingStrategyType,
        adGroup.campaign.biddingStrategy
      );
    }
    const cpcBid =
      args.cpcBid === undefined ? undefined : toMicros(args.cpcBid);
    const update: Row = {
      resourceName: resource(customerId, "adGroups", args.adGroupId),
      ...(args.status ? { status: args.status } : {}),
      ...(args.name ? { name: args.name } : {}),
      ...(cpcBid === undefined ? {} : { cpcBidMicros: String(cpcBid) }),
    };
    const mask = [
      ...(args.status ? ["status"] : []),
      ...(args.name ? ["name"] : []),
      ...(cpcBid === undefined ? [] : ["cpc_bid_micros"]),
    ];
    const expected: Snapshot = {
      status: args.status,
      name: args.name,
      ...(cpcBid === undefined
        ? {}
        : {
            cpcBid: googleMoney(cpcBid, live.currency),
            campaignBiddingStrategyType: MANUAL_CPC,
          }),
    };
    return {
      history: history([
        ["status", text(before.status) ?? null, args.status],
        ["name", text(before.name) ?? null, args.name],
        ["cpcBid", amountBefore(adGroup.adGroup.cpcBidMicros), args.cpcBid],
      ]),
      objectId: args.adGroupId,
      parentId: adGroup.campaignId,
      async run() {
        const result = await mutate(context, [
          { adGroupOperation: { update, updateMask: mask.join(",") } },
        ]);
        return verified(
          result,
          args.adGroupId,
          { success: true },
          expected,
          async () =>
            adGroupSnapshot(
              await readAdGroup(client, customerId, args.adGroupId)
            )
        );
      },
    };
  },
};

/**
 * Criteria by resource name, as Loop compares keywords. With `bids`, an ad
 * group keyword also shows its own bid as money (absent when it takes the
 * ad group's bid).
 */
async function readCriteria(
  client: GoogleAdsClient,
  customerId: string,
  scope: "adGroup" | "campaign",
  resourceNames: readonly string[],
  options: { bids?: boolean } = {}
) {
  const [table, collection] =
    scope === "adGroup"
      ? ["ad_group_criterion", "adGroupCriteria"]
      : ["campaign_criterion", "campaignCriteria"];
  const bids = options.bids === true && scope === "adGroup";
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ${table}.resource_name, ${table}.type, ${table}.negative, ${table}.status, ${table}.keyword.text, ${table}.keyword.match_type${bids ? KEYWORD_BID_FIELDS : ""} FROM ${table} WHERE ${table}.resource_name IN (${resourceNames.map((name) => `'${name}'`).join(", ")})`
  );
  // Every row must be one Loop asked for, once: a row naming another
  // criterion, even one with the same text, proves nothing about these.
  const requested = new Set(resourceNames);
  const seen = new Set<string>();
  return rows.map((row) => {
    const criterion = record(
      scope === "adGroup" ? row.adGroupCriterion : row.campaignCriterion
    );
    const name = text(criterion.resourceName) ?? "";
    if (
      !ownedId(customerId, collection, name) ||
      !requested.has(name) ||
      seen.has(name)
    ) {
      throw unverifiedTarget(traceOf(row), "criterion_mismatch");
    }
    seen.add(name);
    return {
      ...keywordView(criterion.keyword),
      ...(bids ? { cpcBid: keywordBid(row, criterion) } : {}),
      // A malformed flag stays as sent, so it never matches true or false.
      negative: polarity(criterion.negative) ?? criterion.negative,
      status: text(criterion.status),
      type: text(criterion.type),
    };
  });
}

/**
 * The created criteria's resource names and their ids, or ambiguous: every
 * acknowledged name must be a distinct criterion of the parent Loop wrote
 * to, `<parentId>~<criterionId>`.
 */
function createdCriteria(
  result: MutateResult,
  customerId: string,
  collection: string,
  count: number,
  parentId: string
) {
  const composite = Array.from({ length: count }, (_, index) =>
    createdId(result, index, customerId, collection)
  );
  const ids = composite.map((objectId) =>
    objectId.startsWith(`${parentId}~`)
      ? objectId.slice(parentId.length + 1)
      : ""
  );
  if (
    ids.some((criterionId) => !/^[1-9]\d{0,19}$/u.test(criterionId)) ||
    new Set(ids).size !== ids.length
  ) {
    throw ambiguousWrite(undefined, result.requestId ?? undefined);
  }
  const names = composite.map((objectId) =>
    resource(customerId, collection, objectId)
  );
  return { ids, names };
}

const addKeywords: GoogleWriteMethod = {
  description:
    "Add ENABLED positive keywords (BROAD, EXACT or PHRASE) to an owned ad group, in one all-or-nothing write. A keyword takes the ad group's bid unless it sets its own cpcBid (account currency units, whole cents), which Loop allows only when the campaign uses its own Manual CPC bidding. They serve at once if the ad group and campaign are on. Returns the new criterion ids. Loop verifies each keyword on readback, a bid by amount and currency, and the bidding strategy a bid relies on.",
  inputSchema: addKeywordsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = addKeywordsInput.parse(input);
    const { client, customerId } = context;
    const bids = hasKeywordBid(args.keywords);
    const [adGroup, live] = await Promise.all([
      readAdGroup(client, customerId, args.adGroupId),
      bids || args.currency !== undefined
        ? account(client, customerId)
        : undefined,
    ]);
    if (live) {
      refuseCurrency(args, live);
      refuseSubUnit(
        KEYWORD_BID_FIELD,
        args.keywords.map((item) => item.cpcBid),
        live
      );
    }
    refuseRemoved("adGroupId", adGroup.adGroup.status);
    if (bids) {
      refuseMeaninglessBid(
        adGroup.campaign.biddingStrategyType,
        adGroup.campaign.biddingStrategy,
        KEYWORD_BID_FIELD,
        KEYWORD_BID
      );
    }
    const adGroupName = resource(customerId, "adGroups", args.adGroupId);
    const operations = args.keywords.map((item) => ({
      adGroupCriterionOperation: { create: keywordCreate(adGroupName, item) },
    }));
    const currencyCode = live?.currency ?? "";
    const expected: Snapshot = {
      keywords: args.keywords.map((item) => ({
        ...expectedKeyword(item, currencyCode),
        negative: false,
        type: "KEYWORD",
      })),
      ...(bids ? { campaignBiddingStrategyType: MANUAL_CPC } : {}),
    };
    return {
      objectId: args.adGroupId,
      parentId: adGroup.campaignId,
      async run() {
        const result = await mutate(context, operations);
        const { ids, names } = createdCriteria(
          result,
          customerId,
          "adGroupCriteria",
          operations.length,
          args.adGroupId
        );
        return verified(
          result,
          args.adGroupId,
          { criterionIds: ids },
          expected,
          async () => {
            const [keywords, parent] = await Promise.all([
              readCriteria(client, customerId, "adGroup", names, { bids }),
              bids
                ? readAdGroup(client, customerId, args.adGroupId)
                : undefined,
            ]);
            return {
              keywords,
              ...(parent ? adGroupSnapshot(parent) : {}),
            };
          },
          ids
        );
      },
    };
  },
};

/**
 * One ad group criterion by id, as updateKeyword reads it, or undefined when
 * Google shows none. A row naming another criterion is target_unverified.
 */
async function readKeyword(
  client: GoogleAdsClient,
  customerId: string,
  adGroupId: string,
  criterionId: string
) {
  const name = resource(
    customerId,
    "adGroupCriteria",
    `${adGroupId}~${criterionId}`
  );
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ad_group_criterion.resource_name, ad_group_criterion.type, ad_group_criterion.negative, ad_group_criterion.status, ad_group_criterion.cpc_bid_micros, customer.currency_code FROM ad_group_criterion WHERE ad_group_criterion.resource_name = '${name}'`
  );
  const [row] = rows;
  if (!row) {
    return;
  }
  const criterion = record(row.adGroupCriterion);
  // Name the page that holds the row deciding the mismatch: the wrong row,
  // else the first excess one.
  if (criterion.resourceName !== name) {
    throw unverifiedTarget(traceOf(row), "criterion_mismatch");
  }
  const [, excess] = rows;
  if (excess) {
    throw unverifiedTarget(traceOf(excess), "criterion_mismatch");
  }
  const negative = polarity(criterion.negative);
  if (negative === undefined) {
    throw unverifiedTarget(traceOf(row), "keyword_unreadable");
  }
  return {
    cpcBid: keywordBid(row, criterion),
    cpcBidMicros: microsOf(criterion.cpcBidMicros),
    live:
      text(criterion.type) === "KEYWORD" &&
      !negative &&
      ACTIVE_STATUSES.has(text(criterion.status) ?? ""),
    name,
    status: text(criterion.status),
  };
}

const updateKeyword: GoogleWriteMethod = {
  description:
    "Pause or turn on a positive keyword of an owned ad group, or set its own cpcBid (account currency units, whole cents; only under its campaign's own Manual CPC bidding). Send ENABLED alone: in an ENABLED ad group and campaign the keyword serves at once. Google keeps a keyword's text and match type fixed, so change those with removeKeywords and addKeywords. Loop refuses a keyword that is missing, removed or a negative, a removed ad group, and ENABLED when the campaign is removed, an experiment or draft, or past its end. Loop verifies every field it sends on readback, a bid by amount and currency, and the bidding strategy a bid relies on.",
  inputSchema: updateKeywordInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = updateKeywordInput.parse(input);
    const { client, customerId, now = Date.now } = context;
    const [live, adGroup] = await Promise.all([
      account(client, customerId),
      readAdGroup(client, customerId, args.adGroupId),
    ]);
    refuseCurrency(args, live);
    refuseSubUnit("cpcBid", [args.cpcBid], live);
    refuseRemoved("adGroupId", adGroup.adGroup.status);
    const before = await readKeyword(
      client,
      customerId,
      args.adGroupId,
      args.criterionId
    );
    if (!before?.live) {
      throw invalidInput(
        "criterionId: is not a live positive keyword of this ad group; read the ad group's keywords again"
      );
    }
    if (args.status === "ENABLED") {
      refuseRemoved("adGroupId: its campaign", adGroup.campaign.status);
      refuseNotBase("status: its campaign", adGroup.campaign.experimentType);
      refuseEnded("status", adGroup.campaign.endDateTime, live, now());
    }
    if (args.cpcBid !== undefined) {
      refuseMeaninglessBid(
        adGroup.campaign.biddingStrategyType,
        adGroup.campaign.biddingStrategy,
        "cpcBid",
        KEYWORD_BID
      );
    }
    const cpcBid =
      args.cpcBid === undefined ? undefined : toMicros(args.cpcBid);
    const update: Row = {
      resourceName: before.name,
      ...(args.status ? { status: args.status } : {}),
      ...(cpcBid === undefined ? {} : { cpcBidMicros: String(cpcBid) }),
    };
    const mask = [
      ...(args.status ? ["status"] : []),
      ...(cpcBid === undefined ? [] : ["cpc_bid_micros"]),
    ];
    const expected: Snapshot = {
      status: args.status,
      ...(cpcBid === undefined
        ? {}
        : {
            cpcBid: googleMoney(cpcBid, live.currency),
            campaignBiddingStrategyType: MANUAL_CPC,
          }),
      liveKeyword: true,
    };
    // A keyword with no bid of its own had none before: null.
    const bidBefore =
      before.cpcBidMicros === undefined
        ? null
        : Number(before.cpcBidMicros) / 1_000_000;
    return {
      history: history([
        ["status", before.status ?? null, args.status],
        ["cpcBid", bidBefore, args.cpcBid],
      ]),
      objectId: args.criterionId,
      parentId: args.adGroupId,
      async run() {
        const result = await mutate(context, [
          {
            adGroupCriterionOperation: { update, updateMask: mask.join(",") },
          },
        ]);
        // Google must acknowledge exactly the criterion Loop updated.
        const acknowledged = record(
          record(result.mutateOperationResponses[0]).adGroupCriterionResult
        ).resourceName;
        if (acknowledged !== before.name) {
          throw ambiguousWrite(undefined, result.requestId ?? undefined);
        }
        return verified(
          result,
          args.criterionId,
          { success: true },
          expected,
          async () => {
            const [after, parent] = await Promise.all([
              readKeyword(client, customerId, args.adGroupId, args.criterionId),
              readAdGroup(client, customerId, args.adGroupId),
            ]);
            return {
              campaignBiddingStrategyType: text(
                parent.campaign.biddingStrategyType
              ),
              cpcBid: after?.cpcBid,
              // Still a live positive keyword: not removed, not a negative.
              liveKeyword: after?.live,
              status: after?.status,
            };
          },
          [args.criterionId]
        );
      },
    };
  },
};

const removeKeywords: GoogleWriteMethod = {
  description:
    "Remove keywords from an owned ad group by criterion id. Removal cannot be undone. expect says whether they are positive keywords or negatives: Loop reads each criterion first and refuses, with nothing sent, when any is missing, already removed, not a keyword, or of the other kind. One all-or-nothing write; Loop verifies on readback that each criterion is gone.",
  inputSchema: removeKeywordsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = removeKeywordsInput.parse(input);
    const { client, customerId } = context;
    const adGroup = await readAdGroup(client, customerId, args.adGroupId);
    const names = args.criterionIds.map((criterionId) =>
      resource(
        customerId,
        "adGroupCriteria",
        `${args.adGroupId}~${criterionId}`
      )
    );
    const current = await readCriteria(client, customerId, "adGroup", names);
    const negative = args.expect === "negative";
    if (current.length !== names.length) {
      throw invalidInput(
        "criterionIds: one is not a keyword of this ad group; read the ad group's keywords again"
      );
    }
    for (const criterion of current) {
      if (criterion.type !== "KEYWORD" || criterion.status === "REMOVED") {
        throw invalidInput(
          "criterionIds: one is not a live keyword of this ad group"
        );
      }
      if (criterion.negative !== negative) {
        throw invalidInput(
          `expect: one criterion is ${criterion.negative ? "a negative" : "a positive keyword"}, not ${negative ? "a negative" : "a positive keyword"}`
        );
      }
    }
    const operations = names.map((name) => ({
      adGroupCriterionOperation: { remove: name },
    }));
    return {
      objectId: args.adGroupId,
      parentId: adGroup.campaignId,
      async run() {
        const result = await mutate(context, operations);
        return verified(
          result,
          args.adGroupId,
          { success: true },
          { remainingKeywords: [] },
          async () => {
            const criteria = await readCriteria(
              client,
              customerId,
              "adGroup",
              names
            );
            // Google reads a removed criterion back as REMOVED, or not at all.
            return {
              remainingKeywords: criteria.filter(
                (criterion) => criterion.status !== "REMOVED"
              ),
            };
          },
          args.criterionIds
        );
      },
    };
  },
};

const addAdGroupNegativeKeywords: GoogleWriteMethod = {
  description:
    "Add negative keywords (EXACT or PHRASE) to an existing owned ad group, blocking those searches for that ad group only, in one all-or-nothing write. Loop reads the ad group's keywords first and refuses, with nothing sent, a negative that would block one of them, as createAdGroup does. Returns the new criterion ids. Loop verifies each negative on readback.",
  inputSchema: addAdGroupNegativeKeywordsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = addAdGroupNegativeKeywordsInput.parse(input);
    const { client, customerId } = context;
    const [adGroup, criteria] = await Promise.all([
      readAdGroup(client, customerId, args.adGroupId),
      readAdGroupCriteria(client, customerId, args.adGroupId),
    ]);
    refuseRemoved("adGroupId", adGroup.adGroup.status);
    const own = (criteria.keywords as { text?: string }[]).flatMap((item) =>
      item.text === undefined ? [] : [item.text]
    );
    try {
      assertNegativesSpareKeywords(args.keywords, own, "the ad group");
    } catch {
      throw invalidInput(
        "keywords: one would block one of the ad group's own keywords"
      );
    }
    const adGroupName = resource(customerId, "adGroups", args.adGroupId);
    const operations = args.keywords.map((item) => ({
      adGroupCriterionOperation: {
        create: { adGroup: adGroupName, keyword: item, negative: true },
      },
    }));
    // An exclusion counts only while Google shows it in force.
    const expected: Snapshot = {
      negativeKeywords: args.keywords.map((item) => ({
        ...item,
        negative: true,
        status: "ENABLED",
        type: "KEYWORD",
      })),
    };
    return {
      objectId: args.adGroupId,
      parentId: adGroup.campaignId,
      async run() {
        const result = await mutate(context, operations);
        const { ids, names } = createdCriteria(
          result,
          customerId,
          "adGroupCriteria",
          operations.length,
          args.adGroupId
        );
        return verified(
          result,
          args.adGroupId,
          { criterionIds: ids },
          expected,
          async () => ({
            negativeKeywords: await readCriteria(
              client,
              customerId,
              "adGroup",
              names
            ),
          }),
          ids
        );
      },
    };
  },
};

const addCampaignNegativeKeywords: GoogleWriteMethod = {
  description:
    "Add negative keywords (EXACT or PHRASE) to an owned campaign, blocking those searches for every ad group in it, in one all-or-nothing write. Returns the new criterion ids. Loop verifies each negative on readback.",
  inputSchema: addCampaignNegativeKeywordsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = addCampaignNegativeKeywordsInput.parse(input);
    const { client, customerId } = context;
    const campaign = await readCampaign(client, customerId, args.campaignId);
    refuseRemoved("campaignId", campaign.campaign.status);
    const campaignName = resource(customerId, "campaigns", args.campaignId);
    const operations = args.keywords.map((item) => ({
      campaignCriterionOperation: {
        create: { campaign: campaignName, keyword: item, negative: true },
      },
    }));
    // An exclusion counts only while Google shows it in force.
    const expected: Snapshot = {
      negativeKeywords: args.keywords.map((item) => ({
        ...item,
        negative: true,
        status: "ENABLED",
        type: "KEYWORD",
      })),
    };
    return {
      objectId: args.campaignId,
      async run() {
        const result = await mutate(context, operations);
        const { ids, names } = createdCriteria(
          result,
          customerId,
          "campaignCriteria",
          operations.length,
          args.campaignId
        );
        return verified(
          result,
          args.campaignId,
          { criterionIds: ids },
          expected,
          async () => ({
            negativeKeywords: await readCriteria(
              client,
              customerId,
              "campaign",
              names
            ),
          }),
          ids
        );
      },
    };
  },
};

const createNegativeKeywordList: GoogleWriteMethod = {
  description:
    "Create an account-level negative keyword list (a shared set) with its negatives (EXACT or PHRASE) and attach it to owned campaigns, in one all-or-nothing write. listName must be unique in the account. Returns the list id. Loop verifies the list, every negative and every campaign link exactly on readback.",
  inputSchema: createNegativeKeywordListInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = createNegativeKeywordListInput.parse(input);
    const { client, customerId } = context;
    const campaigns = await Promise.all(
      args.campaignIds.map((campaignId) =>
        readCampaign(client, customerId, campaignId)
      )
    );
    for (const campaign of campaigns) {
      refuseRemoved("campaignIds", campaign.campaign.status);
    }
    const setName = resource(customerId, "sharedSets", "-1");
    const operations = [
      {
        sharedSetOperation: {
          create: {
            name: args.listName,
            resourceName: setName,
            type: "NEGATIVE_KEYWORDS",
          },
        },
      },
      ...args.keywords.map((item) => ({
        sharedCriterionOperation: {
          create: { keyword: item, sharedSet: setName },
        },
      })),
      ...args.campaignIds.map((campaignId) => ({
        campaignSharedSetOperation: {
          create: {
            campaign: resource(customerId, "campaigns", campaignId),
            sharedSet: setName,
          },
        },
      })),
    ];
    const expected: Snapshot = {
      name: args.listName,
      type: "NEGATIVE_KEYWORDS",
      status: "ENABLED",
      negativeKeywords: args.keywords,
      campaignIds: args.campaignIds,
    };
    return {
      async run() {
        const result = await mutate(context, operations);
        const sharedSetId = createdId(result, 0, customerId, "sharedSets");
        return verified(
          result,
          sharedSetId,
          { id: sharedSetId },
          expected,
          () => readNegativeKeywordList(client, customerId, sharedSetId),
          [sharedSetId]
        );
      },
    };
  },
};

async function readNegativeKeywordList(
  client: GoogleAdsClient,
  customerId: string,
  sharedSetId: string
): Promise<Snapshot> {
  const setName = resource(customerId, "sharedSets", sharedSetId);
  const [sets, criteria, links] = await Promise.all([
    searchAll(
      client,
      customerId,
      `SELECT shared_set.resource_name, shared_set.name, shared_set.type, shared_set.status FROM shared_set WHERE shared_set.id = ${sharedSetId}`
    ),
    searchAll(
      client,
      customerId,
      `SELECT shared_criterion.resource_name, shared_criterion.type, shared_criterion.keyword.text, shared_criterion.keyword.match_type FROM shared_criterion WHERE shared_set.id = ${sharedSetId}`
    ),
    searchAll(
      client,
      customerId,
      `SELECT campaign_shared_set.resource_name, campaign_shared_set.campaign, campaign_shared_set.status FROM campaign_shared_set WHERE shared_set.id = ${sharedSetId} AND campaign_shared_set.status != 'REMOVED'`
    ),
  ]);
  const set = record(sets[0]?.sharedSet);
  if (sets.length !== 1 || text(set.resourceName) !== setName) {
    throw unverifiedTarget();
  }
  return {
    campaignIds: links.map((row) => {
      const link = record(row.campaignSharedSet);
      if (!ownedId(customerId, "campaignSharedSets", link.resourceName)) {
        throw unverifiedTarget();
      }
      return ownedId(customerId, "campaigns", link.campaign);
    }),
    name: text(set.name),
    negativeKeywords: criteria.map((row) => {
      const criterion = record(row.sharedCriterion);
      if (
        !ownedId(
          customerId,
          "sharedCriteria",
          criterion.resourceName
        )?.startsWith(`${sharedSetId}~`)
      ) {
        throw unverifiedTarget();
      }
      return text(criterion.type) === "KEYWORD"
        ? keywordView(criterion.keyword)
        : { type: text(criterion.type) };
    }),
    status: text(set.status),
    type: text(set.type),
  };
}

/** One ad of this customer, the ad group that holds it, and its final URLs. */
async function readAd(
  client: GoogleAdsClient,
  customerId: string,
  adId: string
) {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.resource_name, ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.ad.id = ${id.parse(adId)} AND ad_group_ad.status != 'REMOVED'`
  );
  const adGroupAd = record(rows[0]?.adGroupAd);
  const ad = record(adGroupAd.ad);
  const owned = ownedId(customerId, "adGroupAds", adGroupAd.resourceName);
  if (
    rows.length !== 1 ||
    ownedId(customerId, "ads", ad.resourceName) !== adId ||
    owned?.split("~")[1] !== adId
  ) {
    throw unverifiedTarget();
  }
  return {
    adGroupId: owned.split("~")[0] ?? "",
    finalUrls: Array.isArray(ad.finalUrls)
      ? (ad.finalUrls as unknown[])
      : undefined,
  };
}

/** A landing page's host for the activity history, never its path or query. */
const URL_HOST = /^https?:\/\/(?:[^/@?#]*@)?(?<host>[^/:?#]+)/iu;
function hostOf(url: unknown) {
  return URL_HOST.exec(String(url))?.groups?.host?.toLowerCase();
}

const updateAd: GoogleWriteMethod = {
  description:
    "Replace the final URLs (landing pages) of one owned ad. Headlines, descriptions and paths stay as they are; Google reviews the ad again against the new page. The campaign's and ad group's final URL suffixes still apply. Loop verifies the final URLs exactly on readback.",
  inputSchema: updateAdInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = updateAdInput.parse(input);
    const { client, customerId } = context;
    const ad = await readAd(client, customerId, args.adId);
    return {
      history: history([
        [
          "finalUrlHost",
          hostOf(ad.finalUrls?.[0]) ?? null,
          hostOf(args.finalUrls[0]),
        ],
      ]),
      objectId: args.adId,
      parentId: ad.adGroupId,
      async run() {
        const result = await mutate(context, [
          {
            adOperation: {
              update: {
                finalUrls: args.finalUrls,
                resourceName: resource(customerId, "ads", args.adId),
              },
              updateMask: "final_urls",
            },
          },
        ]);
        return verified(
          result,
          args.adId,
          { success: true },
          { finalUrls: args.finalUrls },
          async () => {
            const { finalUrls } = await readAd(client, customerId, args.adId);
            return { finalUrls };
          }
        );
      },
    };
  },
};

const addCampaignAssets: GoogleWriteMethod = {
  description:
    "Create text assets and link them to an owned campaign, in one all-or-nothing write: sitelinks (link text up to 25 characters, a final URL, and description1 with description2, both or neither), callouts (up to 25 characters) and structured snippets (a Google header such as Services, with 3 to 10 values). Google serves them with the campaign's ads; sitelinks take the campaign's final URL suffix. Code Mode uploads no image assets. Returns the new asset ids. Loop verifies every asset and link exactly on readback.",
  inputSchema: addCampaignAssetsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "write",
  async prepare(context, input) {
    const args = addCampaignAssetsInput.parse(input);
    const { client, customerId } = context;
    const campaign = await readCampaign(client, customerId, args.campaignId);
    refuseRemoved("campaignId", campaign.campaign.status);
    const campaignName = resource(customerId, "campaigns", args.campaignId);
    const sitelinks = (args.sitelinks ?? []).map((item) => ({
      description1: item.description1,
      description2: item.description2,
      finalUrls: [item.finalUrl],
      linkText: item.linkText,
    }));
    const callouts = args.callouts ?? [];
    const snippets = args.structuredSnippets ?? [];
    const assets: [string, Row][] = [
      ...sitelinks.map(({ finalUrls, ...sitelinkAsset }): [string, Row] => [
        "SITELINK",
        { finalUrls, sitelinkAsset },
      ]),
      ...callouts.map((calloutText): [string, Row] => [
        "CALLOUT",
        { calloutAsset: { calloutText } },
      ]),
      ...snippets.map((structuredSnippetAsset): [string, Row] => [
        "STRUCTURED_SNIPPET",
        { structuredSnippetAsset },
      ]),
    ];
    const operations = assets.flatMap(([fieldType, create], index) => {
      const assetName = resource(customerId, "assets", String(-100 - index));
      return [
        { assetOperation: { create: { ...create, resourceName: assetName } } },
        {
          campaignAssetOperation: {
            create: { asset: assetName, campaign: campaignName, fieldType },
          },
        },
      ];
    });
    const expected: Snapshot = {
      sitelinks,
      callouts,
      structuredSnippets: snippets,
    };
    return {
      objectId: args.campaignId,
      async run() {
        const result = await mutate(context, operations);
        const links = assets.map((_, index) =>
          resource(
            customerId,
            "campaignAssets",
            createdId(result, index * 2 + 1, customerId, "campaignAssets")
          )
        );
        const assetIds = assets.map((_, index) =>
          createdId(result, index * 2, customerId, "assets")
        );
        return verified(
          result,
          args.campaignId,
          { assetIds },
          expected,
          () => readCampaignAssets(client, customerId, args.campaignId, links),
          assetIds
        );
      },
    };
  },
};

async function readCampaignAssets(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string,
  links: readonly string[]
): Promise<Snapshot> {
  const rows = await searchAll(
    client,
    customerId,
    `SELECT campaign_asset.resource_name, campaign_asset.campaign, campaign_asset.field_type, campaign_asset.status, asset.final_urls, asset.sitelink_asset.link_text, asset.sitelink_asset.description1, asset.sitelink_asset.description2, asset.callout_asset.callout_text, asset.structured_snippet_asset.header, asset.structured_snippet_asset.values FROM campaign_asset WHERE campaign_asset.resource_name IN (${links.map((name) => `'${name}'`).join(", ")})`
  );
  const sitelinks: unknown[] = [];
  const callouts: unknown[] = [];
  const structuredSnippets: unknown[] = [];
  for (const row of rows) {
    const link = record(row.campaignAsset);
    const asset = record(row.asset);
    if (
      !ownedId(customerId, "campaignAssets", link.resourceName) ||
      ownedId(customerId, "campaigns", link.campaign) !== campaignId ||
      text(link.status) !== "ENABLED"
    ) {
      // A link Loop cannot attribute, or one not serving, leaves its asset
      // unread, so the list it belongs to comes back short.
      continue;
    }
    const sitelink = record(asset.sitelinkAsset);
    const snippet = record(asset.structuredSnippetAsset);
    switch (text(link.fieldType)) {
      case "SITELINK": {
        sitelinks.push({
          description1: text(sitelink.description1),
          description2: text(sitelink.description2),
          finalUrls: asset.finalUrls,
          linkText: text(sitelink.linkText),
        });
        break;
      }
      case "CALLOUT": {
        callouts.push(text(record(asset.calloutAsset).calloutText));
        break;
      }
      case "STRUCTURED_SNIPPET": {
        structuredSnippets.push({
          header: text(snippet.header),
          values: snippet.values,
        });
        break;
      }
      default: {
        break;
      }
    }
  }
  return { callouts, sitelinks, structuredSnippets };
}

/**
 * Google Ads Code Mode writes. Each replaces one or more Provider Action
 * operations; the parity table lives in the Loop authorization docs.
 */
/**
 * The method with every error its preparation throws marked as thrown
 * before the send: a lookup's trace then stays in the activity log only.
 */
function preparedBeforeSend(method: GoogleWriteMethod): GoogleWriteMethod {
  return {
    ...method,
    async prepare(context, input) {
      try {
        return await method.prepare(context, input);
      } catch (error) {
        throw thrownBeforeSend(error);
      }
    },
  };
}

export const googleCodeModeWrites = {
  addAdGroupNegativeKeywords: preparedBeforeSend(addAdGroupNegativeKeywords),
  addCampaignAssets: preparedBeforeSend(addCampaignAssets),
  addCampaignNegativeKeywords: preparedBeforeSend(addCampaignNegativeKeywords),
  addKeywords: preparedBeforeSend(addKeywords),
  createAdGroup: preparedBeforeSend(createAdGroup),
  createCampaign: preparedBeforeSend(createCampaign),
  createNegativeKeywordList: preparedBeforeSend(createNegativeKeywordList),
  removeKeywords: preparedBeforeSend(removeKeywords),
  updateAd: preparedBeforeSend(updateAd),
  updateAdGroup: preparedBeforeSend(updateAdGroup),
  updateCampaign: preparedBeforeSend(updateCampaign),
  updateKeyword: preparedBeforeSend(updateKeyword),
} as const satisfies Record<string, GoogleWriteMethod>;
