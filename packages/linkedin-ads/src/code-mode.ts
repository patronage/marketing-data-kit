import {
  resolveUtmParameters,
  tagDestinationUrl,
} from "@patronage/connector-lifecycle";
import type {
  LinkTracking,
  LinkTrackingDefaults,
} from "@patronage/connector-lifecycle";
import { z } from "zod";

import { LinkedInWriteError } from "./internal/code-mode-errors.js";
import { documentedFacet, FACET_VALUES } from "./internal/code-mode-facets.js";
import {
  describeLinkedInCodeModeGeos,
  LINKEDIN_CODE_MODE_GEOS,
  LINKEDIN_LOCATION_FACETS,
  LINKEDIN_NOT_POLITICAL_DECLARATION,
} from "./internal/code-mode-geos.js";
import { namedInputMessage } from "./internal/code-mode-input.js";
import { showsField } from "./internal/code-mode-readback.js";
import {
  linkedInHiddenIdentifiers,
  redactLinkedInIdentifiers,
} from "./internal/code-mode-redaction.js";
import { readLinkedInTargeting } from "./internal/code-mode-targeting-read.js";
import { LinkedInAdsApiError } from "./internal/linkedin-ads-api-error.js";
import {
  DEFAULT_ANALYTICS_FIELDS,
  linkedInInlineImagePost,
  parseCampaignGroupDailyBudget,
  toCampaignTargetingCriteria,
} from "./internal/linkedin-ads-client.js";
import type { LinkedInAdsClient } from "./internal/linkedin-ads-client.js";
import { LinkedInAnalyticsFieldError } from "./internal/linkedin-analytics-field-error.js";
import {
  LINKEDIN_TIME_GRANULARITIES,
  LINKEDIN_CAMPAIGN_READ_STATUSES,
  LINKEDIN_CREATIVE_INTENDED_STATUSES,
  LINKEDIN_AD_ACCOUNT_STATUSES,
  LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES,
  LINKEDIN_CALL_TO_ACTION_LABELS,
} from "./internal/types.js";
import type {
  CreateLinkedInCampaignGroupInput,
  CreateLinkedInCampaignInput,
  CreateLinkedInCreativeInput,
  CreateLinkedInInlineImageCreativeInput,
  LinkedInCampaign,
  LinkedInCampaignGroup,
  LinkedInCreative,
  LinkedInMoney,
  LinkedInOrganizationPost,
  UpdateLinkedInCampaignGroupInput,
  UpdateLinkedInCampaignInput,
  UpdateLinkedInCreativeInput,
} from "./internal/types.js";
import { linkedInAnalyticsCoverage } from "./reporting.js";
import {
  LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN,
  linkedInActivationSchedule,
  linkedInGroupActivationRefusal,
  listAllLinkedInCreatives,
} from "./website-visit.js";

export { LINKEDIN_NOT_POLITICAL_DECLARATION } from "./internal/code-mode-geos.js";
// The one source of LinkedIn id redaction: Loop's reports and Provider
// Actions use these too, so every surface hides the same ids the same way.
export {
  linkedInHiddenIdentifiers,
  REDACTED_LINKEDIN_IDENTIFIER,
  redactLinkedInIdentifiers,
} from "./internal/code-mode-redaction.js";

class UnverifiedTargetError extends Error {
  override name = "UnverifiedTargetError";
  /** Which identity field failed: the object's id or its sponsored account. */
  readonly field?: "account" | "id";
  readonly objectId?: string;
  readonly providerRequestId?: string;
  constructor(
    objectId?: string,
    cause?: unknown,
    providerRequestId?: string,
    field?: "account" | "id"
  ) {
    super("LinkedIn target lookup failed", { cause });
    this.field = field;
    this.objectId = objectId;
    this.providerRequestId = providerRequestId;
  }
}

function invalidInput(message: string) {
  return new LinkedInWriteError("invalid_input", { message });
}

function ambiguousWrite(cause?: unknown, providerRequestId?: string) {
  return new LinkedInWriteError("provider_ambiguous", {
    cause,
    providerRequestId,
  });
}

// Diagnostics can echo URLs, request bodies, JSON or credentials. Discard a
// suspect message in full before truncating, so a cut cannot hide a
// sensitive suffix. The same filter guards Meta diagnostics.
function diagnosticText(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > 4096) {
    return;
  }
  // PostgreSQL rejects NUL even inside a JSON string.
  const text = value.replaceAll(/\p{Cc}/gu, (unit) =>
    unit === "\t" || unit === "\n" ? unit : ""
  );
  if (
    /[{}[\]<>@=\\]|https?:|%[a-f0-9]{2}|token|secret|bearer|password|authorization|api[_-]?key|request body|\bAQ[\w-]{20,}|\beyJ[\w-]+\.|[\w-]{32,}/iu.test(
      text
    )
  ) {
    return;
  }
  // A UTF-16 cut can split an emoji. jsonb rejects unpaired surrogates.
  return (
    text
      .trim()
      .replaceAll(/\s+/gu, " ")
      .slice(0, limit)
      .replaceAll(/\p{Surrogate}/gu, "") || undefined
  );
}

const LINKEDIN_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;

/** LinkedIn's own code, service code, HTTP status and a bounded message. */
function providerError(error: LinkedInAdsApiError): {
  code?: string;
  subcode?: number;
  status?: number;
  message?: string;
} {
  const code = error.body?.code;
  const subcode = error.body?.serviceErrorCode;
  const message = diagnosticText(error.body?.message, 256);
  return {
    ...(typeof code === "string" && LINKEDIN_ERROR_CODE.test(code)
      ? { code }
      : {}),
    ...(Number.isSafeInteger(subcode) ? { subcode } : {}),
    ...(Number.isSafeInteger(error.status) ? { status: error.status } : {}),
    ...(message ? { message } : {}),
  };
}

export function classifyLinkedInCodeModeError(error: unknown): {
  code: string;
  field?: string;
  inputMessage?: string;
  providerError?: ReturnType<typeof providerError>;
  refusedObjectId?: string;
  providerRequestId?: string;
} {
  if (error instanceof LinkedInWriteError) {
    if (error.code === "invalid_input") {
      return { code: error.code, inputMessage: error.message };
    }
    return {
      code: error.code,
      ...(error.providerRequestId
        ? { providerRequestId: error.providerRequestId }
        : {}),
    };
  }
  if (error instanceof UnverifiedTargetError) {
    return error.objectId
      ? {
          ...classifyLinkedInCodeModeError(error.cause),
          refusedObjectId: error.objectId,
          ...(error.providerRequestId
            ? { providerRequestId: error.providerRequestId }
            : {}),
        }
      : { code: "target_unverified" };
  }
  if (
    error instanceof LinkedInAnalyticsFieldError ||
    error instanceof z.ZodError
  ) {
    // Only a known schema key can cross into Code Mode and the activity log.
    const field =
      error instanceof LinkedInAnalyticsFieldError
        ? error.field
        : error.issues[0]?.path[0];
    if (
      typeof field === "string" &&
      (Object.hasOwn(row.shape, field) ||
        Object.hasOwn(analyticsPaging.shape, field) ||
        Object.hasOwn(organizationPost.shape, field))
    ) {
      return { code: "invalid_output", field };
    }
    return { code: "invalid_output" };
  }
  if (!(error instanceof LinkedInAdsApiError)) {
    return { code: "connector_failed" };
  }
  const providerRequestId = error.requestId;
  if (error.status === 401 || error.status === 403) {
    return { code: "provider_permission_denied", providerRequestId };
  }
  if (error.status === 429 || error.status >= 500) {
    return { code: "provider_transient", providerRequestId };
  }
  return {
    providerRequestId,
    code: "provider_refused",
    providerError: providerError(error),
  };
}

interface ReadResult {
  value: unknown;
  returnedObjectIds?: string[];
}

/** What the host supplies to a read besides the client and account. */
export interface LinkedInCodeModeReadContext {
  /** The Project's Company Page, whose posts listOrganizationPosts reads. */
  organizationUrn?: string;
}

interface Method {
  description: string;
  inputSchema: z.ZodType;
  rwClass: "read";
  prepare: (input: unknown) => {
    objectId?: string;
    relatedObjectId?: string;
    run: (
      client: LinkedInAdsClient,
      accountId: string,
      signal: AbortSignal,
      context?: LinkedInCodeModeReadContext
    ) => Promise<ReadResult>;
  };
}

const id = z.string().regex(/^[1-9]\d{0,19}$/u);
const pivot = z.enum(["CAMPAIGN", "CAMPAIGN_GROUP", "CREATIVE"]);
type Pivot = z.infer<typeof pivot>;
const prefix = {
  CAMPAIGN: "urn:li:sponsoredCampaign:",
  CAMPAIGN_GROUP: "urn:li:sponsoredCampaignGroup:",
  CREATIVE: "urn:li:sponsoredCreative:",
};

function bareId(kind: Pivot, value: string) {
  return id.parse(
    value.startsWith(prefix[kind]) ? value.slice(prefix[kind].length) : value
  );
}

const statuses = {
  CAMPAIGN: z.enum(LINKEDIN_CAMPAIGN_READ_STATUSES).optional(),
  CAMPAIGN_GROUP: z.enum(LINKEDIN_CAMPAIGN_GROUP_READ_STATUSES).optional(),
  CREATIVE: z.enum(LINKEDIN_CREATIVE_INTENDED_STATUSES).optional(),
};
const accountStatus = z.enum(LINKEDIN_AD_ACCOUNT_STATUSES).optional();

const sponsoredAccount = (accountId: string) =>
  `urn:li:sponsoredAccount:${accountId}`;

/**
 * The identity field of a read object that does not match the connected
 * account and the requested id: a missing account counts as another one.
 * Every lookup before a write and every readback after one checks it.
 */
function ownershipMismatch(
  kind: Pivot,
  entity: { account?: unknown; id?: unknown },
  accountId: string,
  expectedId?: string
): "account" | "id" | undefined {
  const rawId = typeof entity.id === "number" ? String(entity.id) : entity.id;
  const objectId =
    typeof rawId === "string" ? id.safeParse(bareIdOrRaw(kind, rawId)) : null;
  if (!objectId?.success || (expectedId && objectId.data !== expectedId)) {
    return "id";
  }
  return entity.account === sponsoredAccount(accountId) ? undefined : "account";
}

function owned(
  kind: Pivot,
  entity: {
    account?: unknown;
    id?: unknown;
    intendedStatus?: unknown;
    status?: unknown;
  },
  accountId: string,
  expectedId?: string
) {
  const field = ownershipMismatch(kind, entity, accountId, expectedId);
  if (field) {
    throw new UnverifiedTargetError(undefined, undefined, undefined, field);
  }
  return {
    id: bareId(kind, String(entity.id)),
    status: statuses[kind].parse(
      kind === "CREATIVE" ? entity.intendedStatus : entity.status
    ),
  };
}

async function lookup(
  client: LinkedInAdsClient,
  accountId: string,
  kind: Pivot,
  objectId: string,
  onRequestId?: (id: string) => void
) {
  if (kind === "CREATIVE") {
    const creative = await client.getCreative(
      prefix.CREATIVE + objectId,
      onRequestId
    );
    return owned(kind, creative, accountId, objectId);
  }
  const entity =
    kind === "CAMPAIGN"
      ? await client.getCampaign(objectId, onRequestId)
      : await client.getCampaignGroup(objectId, onRequestId);
  return owned(kind, entity, accountId, objectId);
}

async function account(client: LinkedInAdsClient, accountId: string) {
  const data = await client.getAdAccount();
  if (String(data.id) !== id.parse(accountId)) {
    throw new UnverifiedTargetError();
  }
  return {
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .parse(data.currency),
    status: accountStatus.parse(data.status),
  };
}

// What a read shows an operator checking a write: the budget, bid, schedule,
// parent and targeting of a campaign, and the parent and post of a creative.
// Names, ad copy and the ad account and Company Page ids stay out.
const readAmount = z
  .string()
  .max(128)
  .regex(/^\d{1,20}(?:\.\d+)?$/u);
const readCurrency = z.string().regex(/^[A-Z]{3}$/u);
/** A budget: an amount means nothing without its currency. */
const readMoney = z
  .object({ amount: readAmount, currencyCode: readCurrency })
  .transform(({ amount, currencyCode }) => ({ amount, currencyCode }));
/** An amount LinkedIn may hold without a currency, such as a bid. */
const readOptionalCurrencyMoney = z
  .object({ amount: readAmount, currencyCode: readCurrency.optional() })
  .transform(({ amount, currencyCode }) => ({
    amount,
    ...(currencyCode ? { currencyCode } : {}),
  }));
const readBid = readOptionalCurrencyMoney;
const readToken = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u);
const readTime = z.int().positive().max(253_402_300_799_999);
const readLocale = z.object({
  country: z.string().regex(/^[A-Z]{2}$/u),
  language: z.string().regex(/^[a-z]{2}$/u),
});

type ReadField = readonly [key: string, schema: z.ZodType, value: unknown];

/**
 * The fields of one read. A field LinkedIn does not hold is left out; one it
 * holds that fails its bound is left out too and named in
 * `unreadableFields`, so an odd value never hides the id and status or reads
 * as unset.
 */
function readFields(entries: readonly ReadField[]) {
  const fields: Record<string, unknown> = {};
  const unreadable: string[] = [];
  for (const [key, schema, value] of entries) {
    if (value === undefined) {
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) {
      fields[key] = parsed.data;
    } else {
      unreadable.push(key);
    }
  }
  return {
    ...fields,
    ...(unreadable.length > 0 ? { unreadableFields: unreadable } : {}),
  };
}

const isoTime = readTime.transform((time) => new Date(time).toISOString());

type RawObject = Record<string, unknown>;

/** A key of a value LinkedIn returned, when that value is an object. */
function member(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RawObject)[key]
    : undefined;
}

/** A run schedule as ISO times, each boundary only when LinkedIn has one. */
const scheduleFields = (schedule: unknown): ReadField[] => [
  ["startTime", isoTime, member(schedule, "start")],
  ["endTime", isoTime, member(schedule, "end")],
];

/** A field decoded by a function that returns undefined when it cannot. */
function decoded<T>(decode: (value: unknown) => T | undefined) {
  return z.unknown().transform((value, context) => {
    let result: T | undefined;
    try {
      result = decode(value);
    } catch {
      result = undefined;
    }
    if (result === undefined) {
      context.issues.push({
        code: "custom",
        input: value,
        message: "unreadable",
      });
      return z.NEVER;
    }
    return result;
  });
}

/** Targeting as LinkedIn holds it, decoded, checked, then redacted. */
const readTargetingOf = (identifiers: readonly string[]) =>
  decoded((value) => readLinkedInTargeting(value, identifiers));

/**
 * A group's shared daily budget, decoded as the client decodes it, then held
 * to the same bounded amount and optional currency as any read amount: the
 * decoder accepts LinkedIn's BigDecimal forms, not any string it is handed.
 */
const readGroupDailyBudget = decoded(parseCampaignGroupDailyBudget).pipe(
  readOptionalCurrencyMoney
);

const parentIdOf = (kind: Pivot) =>
  z
    .string()
    .transform((value) => bareIdOrRaw(kind, value))
    .pipe(id);

/**
 * The campaign fields an operator needs to verify a write. Targeting is the
 * longest field, so lists leave it to getCampaign.
 */
function campaignDetail(
  campaign: RawObject,
  identifiers: readonly string[],
  withTargeting: boolean
) {
  return readFields([
    ["campaignGroupId", parentIdOf("CAMPAIGN_GROUP"), campaign.campaignGroup],
    ["objectiveType", readToken, campaign.objectiveType],
    ["costType", readToken, campaign.costType],
    ["optimizationTargetType", readToken, campaign.optimizationTargetType],
    ["dailyBudget", readMoney, campaign.dailyBudget],
    ["totalBudget", readMoney, campaign.totalBudget],
    ["unitCost", readBid, campaign.unitCost],
    ["pacingStrategy", readToken, campaign.pacingStrategy],
    ["locale", readLocale, campaign.locale],
    ...scheduleFields(campaign.runSchedule),
    ...(withTargeting
      ? ([
          [
            "targetingCriteria",
            readTargetingOf(identifiers),
            campaign.targetingCriteria,
          ],
        ] as const)
      : []),
  ]);
}

function campaignGroupDetail(group: RawObject) {
  return readFields([
    ["totalBudget", readMoney, group.totalBudget],
    // A shared daily budget, which LinkedIn allows only with the DYNAMIC
    // budget optimization strategy.
    ["dailyBudget", readGroupDailyBudget, group.dailyBudget],
    [
      "budgetOptimizationStrategy",
      readToken,
      member(group.budgetOptimization, "budgetOptimizationStrategy"),
    ],
    ...scheduleFields(group.runSchedule),
  ]);
}

const creativeReference = z
  .string()
  .regex(/^urn:li:(?:share|ugcPost):[1-9]\d{0,24}$/u);

function creativeDetail(creative: RawObject) {
  // Only a sponsored post is a postUrn; other content references are left
  // out rather than reported unreadable.
  const reference = member(creative.content, "reference");
  const post =
    typeof reference === "string" &&
    /^urn:li:(?:share|ugcPost):/u.test(reference)
      ? reference
      : undefined;
  return readFields([
    ["campaignId", parentIdOf("CAMPAIGN"), creative.campaign],
    ["postUrn", creativeReference, post],
    ["isServing", z.boolean(), creative.isServing],
    ["reviewStatus", readToken, member(creative.review, "status")],
  ]);
}

/** One owned object's id, status and the fields its kind shows. */
function entityDetail(
  kind: Pivot,
  entity: object,
  accountId: string,
  options: {
    expectedId?: string;
    organizationUrn?: string;
    withTargeting: boolean;
  }
) {
  const raw = entity as RawObject;
  const base = owned(kind, raw, accountId, options.expectedId);
  if (kind === "CAMPAIGN") {
    return {
      ...base,
      ...campaignDetail(
        raw,
        linkedInHiddenIdentifiers(accountId, options.organizationUrn),
        options.withTargeting
      ),
    };
  }
  return {
    ...base,
    ...(kind === "CAMPAIGN_GROUP"
      ? campaignGroupDetail(raw)
      : creativeDetail(raw)),
  };
}

const RECORD_KIND = {
  CAMPAIGN: "adCampaigns",
  CAMPAIGN_GROUP: "adCampaignGroups",
  CREATIVE: "creatives",
} as const;

/** The object as LinkedIn returned it, so one odd field never fails the read. */
function fetchEntity(
  client: LinkedInAdsClient,
  kind: Pivot,
  objectId: string
): Promise<RawObject> {
  return client.getAccountObjectRecord(
    RECORD_KIND[kind],
    kind === "CREATIVE" ? prefix.CREATIVE + objectId : objectId
  );
}

const READ_FIELDS: Record<Pivot, string> = {
  CAMPAIGN:
    "id, status, campaignGroupId, objectiveType, costType, optimizationTargetType (NONE is manual bidding), dailyBudget, totalBudget and unitCost (each amount and currencyCode), pacingStrategy, locale, startTime and endTime (ISO), and targetingCriteria as LinkedIn holds it",
  CAMPAIGN_GROUP:
    "id, status, totalBudget, dailyBudget (shared by its campaigns under the DYNAMIC budgetOptimizationStrategy), budgetOptimizationStrategy, and startTime and endTime (ISO)",
  CREATIVE:
    "id, status, campaignId, postUrn (the sponsored post), isServing and reviewStatus",
};

function entityRead(kind: Pivot, key: string): Method {
  const inputSchema = z.strictObject({ [key]: id });
  return {
    description: `Read one ${kind.toLowerCase().replace("_", " ")} in the connected account: ${READ_FIELDS[kind]}. A field LinkedIn does not hold is left out; one Loop cannot read safely is left out and named in unreadableFields. Names are not returned.`,
    inputSchema,
    rwClass: "read",
    prepare(input) {
      const objectId = id.parse(inputSchema.parse(input)[key]);
      return {
        objectId,
        async run(client, accountId, _signal, context) {
          const entity = await fetchEntity(client, kind, objectId);
          return {
            value: entityDetail(kind, entity, accountId, {
              expectedId: objectId,
              organizationUrn: context?.organizationUrn,
              withTargeting: true,
            }),
            returnedObjectIds: [objectId],
          };
        },
      };
    },
  };
}

const count = z.int().nonnegative().optional();
// LinkedIn reports BigDecimal strings without a fixed scale. Bound the
// output size and preserve every digit, including trailing zeroes.
const money = z
  .string()
  .max(128)
  .regex(/^\d{1,20}(?:\.\d+)?$/u)
  .optional();
const monetaryFields = {
  conversionValueInLocalCurrency: money,
  costInLocalCurrency: money,
  costInUsd: money,
  costPerQualifiedLead: money,
};
const analyticsPaging = z.object({
  start: count,
  count,
  total: count,
  nextStart: count,
});
const day = z.object({
  day: z.int().min(1).max(31),
  month: z.int().min(1).max(12),
  year: z.int().min(1900).max(9999),
});
const row = z.object({
  pivotValues: z.array(z.string()).min(1).max(3),
  dateRange: z.object({ start: day, end: day.optional() }).optional(),
  ...monetaryFields,
  impressions: count,
  clicks: count,
  oneClickLeads: count,
  oneClickLeadFormOpens: count,
  landingPageClicks: count,
  totalEngagements: count,
  reactions: count,
  comments: count,
  shares: count,
  videoStarts: count,
  videoCompletions: count,
  follows: count,
  otherEngagements: count,
  approximateMemberReach: count,
});

const ids = z.array(id).min(1).max(6).optional();
const analytics = {
  campaigns: ids,
  campaignGroups: ids,
  creatives: ids,
  fields: z.array(row.keyof()).min(1).max(20).optional(),
  since: z.iso.date(),
  until: z.iso.date(),
  timeGranularity: z.enum(LINKEDIN_TIME_GRANULARITIES).optional(),
};
const inRange = ({ since, until }: { since: string; until: string }) =>
  since <= until && Date.parse(until) - Date.parse(since) < 31 * 86_400_000;

function date(value: string) {
  const d = new Date(value);
  return {
    day: d.getUTCDate(),
    month: d.getUTCMonth() + 1,
    year: d.getUTCFullYear(),
  };
}

function analyticsRead(statistics: boolean): Method {
  const inputSchema = statistics
    ? z
        .strictObject({ ...analytics, pivots: z.array(pivot).min(1).max(3) })
        .refine(inRange)
    : z.strictObject({ ...analytics, pivot }).refine(inRange);
  return {
    description:
      "Read up to 31 days of LinkedIn analytics. Use numeric ids for campaigns, campaignGroups and creatives. Includes pivotValues for each row.",
    inputSchema,
    rwClass: "read",
    prepare(input) {
      const args = inputSchema.parse(input);
      const filters = {
        CAMPAIGN: args.campaigns,
        CAMPAIGN_GROUP: args.campaignGroups,
        CREATIVE: args.creatives,
      };
      const targets = pivot.options.flatMap((kind) =>
        (filters[kind] ?? []).map((objectId) => ({ kind, objectId }))
      );
      const pivots = "pivot" in args ? [args.pivot] : args.pivots;
      return {
        objectId: targets[0]?.objectId,
        relatedObjectId: targets[1]?.objectId,
        async run(client, accountId, signal) {
          await (targets.length
            ? Promise.all(
                targets.map(async ({ kind, objectId }) => {
                  // A 200 response can still fail ownership validation. Keep
                  // its trace local to this lookup, independent of finish order.
                  let requestId: string | undefined;
                  try {
                    await lookup(client, accountId, kind, objectId, (value) => {
                      requestId = value;
                    });
                  } catch (error) {
                    throw new UnverifiedTargetError(objectId, error, requestId);
                  }
                })
              )
            : account(client, accountId));
          signal.throwIfAborted();
          const fields = args.fields
            ? [...new Set(["pivotValues", ...args.fields])]
            : [...DEFAULT_ANALYTICS_FIELDS];
          const options = {
            ...args,
            fields,
            since: date(args.since),
            until: date(args.until),
          };
          const page =
            "pivot" in options
              ? await client.getAnalytics(options)
              : await client.getAnalyticsStatistics(options);
          const returned = new Set<string>();
          const rows = page.rows.map((data) => {
            if (
              "account" in data &&
              data.account !== `urn:li:sponsoredAccount:${accountId}`
            ) {
              throw new UnverifiedTargetError();
            }
            const safe = row.parse(data);
            if (safe.pivotValues.length !== pivots.length) {
              throw new UnverifiedTargetError();
            }
            for (const [index, kind] of pivots.entries()) {
              const urn = safe.pivotValues[index] ?? "";
              const objectId = bareId(kind, urn);
              const filter = filters[kind];
              if (
                urn !== prefix[kind] + objectId ||
                (filter && !filter.includes(objectId))
              ) {
                throw new UnverifiedTargetError();
              }
              returned.add(objectId);
            }
            return Object.fromEntries(
              Object.entries(safe).filter(([key]) => fields.includes(key))
            );
          });
          // Never forward raw paging links, which may contain account details.
          const paging = analyticsPaging.parse(page.paging);
          return {
            value: {
              rows,
              rowCount: rows.length,
              paging,
              ...linkedInAnalyticsCoverage(page),
            },
            returnedObjectIds: [...returned],
          };
        },
      };
    },
  };
}

async function listEntities(
  client: LinkedInAdsClient,
  kind: Pivot,
  options: { count: number; statuses: string[] },
  campaignId?: string
) {
  if (campaignId) {
    const { creatives, nextPageToken, total } = await client.listCreatives({
      campaignId,
      count: options.count,
    });
    return { entities: creatives, nextPageToken, total };
  }
  if (kind === "CAMPAIGN") {
    const { campaigns, nextPageToken, total } =
      await client.listCampaigns(options);
    return { entities: campaigns, nextPageToken, total };
  }
  const { campaignGroups, nextPageToken, total } =
    await client.listCampaignGroups(options);
  return { entities: campaignGroups, nextPageToken, total };
}

const listing = { count: z.int().min(1).max(100).optional() };
const GET_METHOD: Record<Pivot, string> = {
  CAMPAIGN: "getCampaign",
  CAMPAIGN_GROUP: "getCampaignGroup",
  CREATIVE: "getCreative",
};
function listRead(kind: Pivot): Method {
  const inputSchema =
    kind === "CREATIVE"
      ? z.strictObject({ ...listing, campaignId: id })
      : z.strictObject(listing);
  return {
    description: `List up to 100 ${kind.toLowerCase().replace("_", " ")}s in the connected account, each with the fields ${GET_METHOD[kind]} returns${kind === "CAMPAIGN" ? " except targetingCriteria" : ""}.${kind === "CREATIVE" ? "" : " Includes only ACTIVE, DRAFT and PAUSED."} Check truncated for additional results.`,
    inputSchema,
    rwClass: "read",
    prepare(input) {
      const args = inputSchema.parse(input);
      const campaignId =
        "campaignId" in args ? id.parse(args.campaignId) : undefined;
      return {
        objectId: campaignId,
        async run(client, accountId, signal, context) {
          const options = {
            count: args.count ?? 100,
            statuses: ["ACTIVE", "DRAFT", "PAUSED"],
          };
          await (campaignId
            ? lookup(client, accountId, "CAMPAIGN", campaignId)
            : account(client, accountId));
          signal.throwIfAborted();
          const { entities, nextPageToken, total } = await listEntities(
            client,
            kind,
            options,
            campaignId
          );
          const rows = entities.map((entity) => {
            if (
              campaignId &&
              (!("campaign" in entity) ||
                entity.campaign !== prefix.CAMPAIGN + campaignId)
            ) {
              throw new UnverifiedTargetError();
            }
            return entityDetail(kind, entity, accountId, {
              organizationUrn: context?.organizationUrn,
              withTargeting: false,
            });
          });
          return {
            value: {
              rows,
              rowCount: rows.length,
              truncated: Boolean(nextPageToken) || total > rows.length,
            },
            returnedObjectIds: rows.map((item) => item.id),
          };
        },
      };
    },
  };
}

const NO_COMPANY_PAGE =
  "the Project's LinkedIn account has no Company Page (organizationUrn); ask a Loop admin to set it";
/** createCreative sponsors only a post among the Page's 500 most recent. */
const MAX_POST_LOOKBACK = 500;
const postUrnSchema = z
  .string()
  .regex(/^urn:li:(?:share|ugcPost):[1-9]\d{0,24}$/u);
const postToken = z
  .string()
  .regex(/^[A-Z][A-Z_]{0,63}$/u)
  .optional();
const postTime = z.int().nonnegative().optional();
// LinkedIn caps commentary at 3,000 characters; escaping can lengthen it.
const organizationPost = z.object({
  id: postUrnSchema,
  commentary: z.string().max(10_000).optional(),
  lifecycleState: postToken,
  visibility: postToken,
  createdAt: postTime,
  lastModifiedAt: postTime,
  publishedAt: postTime,
});
const organizationPostsInput = z.strictObject({});

function organizationOf(context: { organizationUrn?: string } | undefined) {
  const organizationUrn = context?.organizationUrn;
  if (!organizationUrn) {
    throw invalidInput(NO_COMPANY_PAGE);
  }
  return organizationUrn.startsWith("urn:li:")
    ? organizationUrn
    : `urn:li:organization:${organizationUrn}`;
}

interface PostWindow {
  /** The inspected posts, newest first. */
  posts: LinkedInOrganizationPost[];
  /**
   * The walk stopped while LinkedIn still offered more posts: at the
   * 500-post cap, on extra elements past it, on an empty page whose cursor
   * still pointed forward, or after too many pages that brought no new post.
   */
  more: boolean;
  /**
   * The elements an overlapping page repeated, by URN, which the window
   * lists once; a caller that checks every post LinkedIn returned checks
   * these too.
   */
  repeats: LinkedInOrganizationPost[];
}

/**
 * How many pages in a row may bring no new post while the cursor moves
 * forward. Overlapping pages can repeat a whole page and still lead on to
 * new posts; a provider that only ever repeats ends the walk here.
 */
const MAX_STALE_POST_PAGES = 3;

/**
 * The one walk over the Company Page's posts that listOrganizationPosts and
 * createCreative share, so the posts one lists are exactly the posts the other
 * accepts. It follows LinkedIn's cursor newest first and inspects at most the
 * 500 most recent posts, counting inspected posts rather than LinkedIn
 * offsets, and trims a page that returns more elements than asked. A post an
 * overlapping page repeats is counted once, by URN, and a page of repeats
 * does not end the walk while its cursor moves forward. It ends at the cap,
 * at a page with no forward cursor, at an empty page, or after
 * MAX_STALE_POST_PAGES pages in a row with no new post, so a provider that
 * repeats forever cannot loop; `found` stops it early.
 */
function walkOrganizationPosts(
  client: LinkedInAdsClient,
  organizationUrn: string,
  options: PostWalkOptions = {}
): Promise<PostWindow> {
  return walkPostPages(client, organizationUrn, options, {
    posts: [],
    repeats: [],
    stale: 0,
    start: 0,
  });
}

interface PostWalkOptions {
  found?: (post: LinkedInOrganizationPost) => boolean;
  signal?: AbortSignal;
}

/** One page of the walk, from what the pages before it found. */
async function walkPostPages(
  client: LinkedInAdsClient,
  organizationUrn: string,
  options: PostWalkOptions,
  walked: Omit<PostWindow, "more"> & { stale: number; start: number }
): Promise<PostWindow> {
  options.signal?.throwIfAborted();
  const { posts, repeats, start } = walked;
  const remaining = MAX_POST_LOOKBACK - posts.length;
  const page = await client.listOrganizationPosts({
    count: Math.min(100, remaining),
    organizationUrn,
    start,
  });
  const seen = new Set(posts.map((post) => post.id));
  const fresh: LinkedInOrganizationPost[] = [];
  for (const post of page.posts) {
    if (seen.has(post.id)) {
      repeats.push(post);
    } else {
      seen.add(post.id);
      fresh.push(post);
    }
  }
  const inspected = fresh.slice(0, remaining);
  posts.push(...inspected);
  const stale = inspected.length === 0 ? walked.stale + 1 : 0;
  const { nextStart } = page;
  const forward = nextStart !== undefined && nextStart > start;
  const more = fresh.length > inspected.length || forward;
  if (
    nextStart === undefined ||
    !forward ||
    (options.found && inspected.some(options.found)) ||
    page.posts.length === 0 ||
    stale >= MAX_STALE_POST_PAGES ||
    posts.length >= MAX_POST_LOOKBACK
  ) {
    return { more, posts, repeats };
  }
  return walkPostPages(client, organizationUrn, options, {
    posts,
    repeats,
    stale,
    start: nextStart,
  });
}

/** The connected account is the Project's and belongs to its Company Page. */
async function ownedPage(
  client: LinkedInAdsClient,
  accountId: string,
  organizationUrn: string
) {
  const data = await client.getAdAccount();
  if (
    String(data.id) !== id.parse(accountId) ||
    data.reference !== organizationUrn
  ) {
    throw new UnverifiedTargetError();
  }
}

const organizationPostsRead: Method = {
  description:
    "List every post createCreative can sponsor: the Project Company Page's 500 most recent posts, newest first. Takes no input and has no cursor; one call walks LinkedIn's pages until they end or 500 posts have been read. A post that overlapping pages repeat is listed once. truncated is true only on evidence of more posts: the walk stopped while LinkedIn still offered older posts, which createCreative cannot sponsor either. It is false at exactly 500 posts when LinkedIn offered no further page. Each row has the post's URN (id, which createCreative takes as postUrn), commentary, lifecycleState, visibility and createdAt, lastModifiedAt and publishedAt in epoch ms. Loop first checks that the connected ad account belongs to the Page, and replaces the ad account and Page ids in commentary with [redacted-linkedin-identifier].",
  inputSchema: organizationPostsInput,
  rwClass: "read",
  prepare(input) {
    organizationPostsInput.parse(input);
    return {
      async run(client, accountId, signal, context) {
        const organizationUrn = organizationOf(context);
        await ownedPage(client, accountId, organizationUrn);
        // The same walk createCreative runs, so these rows are exactly the
        // posts it accepts.
        const window = await walkOrganizationPosts(client, organizationUrn, {
          signal,
        });
        const author = z.object({ author: z.literal(organizationUrn) });
        // A repeated URN is listed once, but every element LinkedIn
        // returned must be the Page's own.
        if (
          [...window.posts, ...window.repeats].some(
            (entry) => !author.safeParse(entry).success
          )
        ) {
          throw new UnverifiedTargetError();
        }
        const identifiers = linkedInHiddenIdentifiers(
          accountId,
          organizationUrn
        );
        const rows = window.posts.map((entry) => {
          const safe = organizationPost.parse(entry);
          return safe.commentary === undefined
            ? safe
            : {
                ...safe,
                commentary: redactLinkedInIdentifiers(
                  safe.commentary,
                  identifiers
                ),
              };
        });
        return {
          value: {
            rows,
            rowCount: rows.length,
            truncated: window.more,
          },
        };
      },
    };
  },
};

// ---------------------------------------------------------------------------
// Writes
//
// Each write method reads its target and proves it belongs to the connected
// sponsored account before the host saves a durable attempt. Only the
// returned `run` closure sends a write, once. The host then checkpoints the
// acknowledged write and calls `verification.unverifiedField`, which reads
// the object back and names the first requested field LinkedIn does not
// show, so a mismatch is reported as ambiguous and never replayed.

/** What the host supplies to a write method. Credentials never cross it. */
export interface LinkedInCodeModeWriteContext {
  /** The bare numeric sponsored account id. */
  accountId: string;
  client: LinkedInAdsClient;
  /**
   * Fetches an https image within the run's deadline. The host owns the
   * network policy: only a PNG, JPEG or GIF under LinkedIn's 5 MB cap.
   */
  fetchImage?: (url: string) => Promise<{
    bytes: Uint8Array;
    contentType: "image/gif" | "image/jpeg" | "image/png";
    sha256: string;
  }>;
  /** The Project's UTM source and medium for LinkedIn links, when set. */
  linkTracking?: LinkTrackingDefaults;
  /** The current time in ms; tests pass a fixed clock. */
  now?: () => number;
  /** The Project's Company Page, which authors and owns its ad content. */
  organizationUrn?: string;
}

type HistoryValue = string | number | null;

/** A status LinkedIn read back, kept only in its documented token shape. */
function statusOf(value: unknown) {
  return typeof value === "string" && /^[A-Z_]{1,32}$/u.test(value)
    ? value
    : undefined;
}
type History = Record<string, HistoryValue>;
type HistoryPair = readonly [
  field: string,
  before: HistoryValue | undefined,
  after: HistoryValue | undefined,
];

// The activity detail keeps each in-place edit as the value read before the
// write (<field>Before, from the ownership lookup) and the value requested
// (<field>Requested), recorded before the send. Only what the readback
// observes becomes <field>After: the host copies a request once its readback
// verifies, and a write that observes something else (deleteCampaign) says
// so itself. null means the field was unset; a prior value Loop cannot read
// is omitted.
function history(pairs: readonly HistoryPair[]): History {
  const entries: [string, HistoryValue][] = [];
  for (const [field, before, requested] of pairs) {
    if (requested === undefined) {
      continue;
    }
    if (before !== undefined) {
      entries.push([`${field}Before`, before]);
    }
    entries.push([`${field}Requested`, requested]);
  }
  return Object.fromEntries(entries);
}

function moneyBefore(value: { amount?: unknown } | undefined) {
  if (value === undefined) {
    return null;
  }
  const amount = Number(value.amount);
  return typeof value.amount === "string" &&
    Number.isFinite(amount) &&
    amount >= 0
    ? amount
    : undefined;
}

function timeBefore(value: number | undefined) {
  if (value === undefined) {
    return null;
  }
  return Number.isSafeInteger(value) && value > 0
    ? new Date(value).toISOString()
    : undefined;
}

function nameBefore(value: unknown) {
  if (value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : undefined;
}

interface WriteVerification {
  objectId: string;
  field: string;
  unverifiedField: () => Promise<string | undefined>;
  /**
   * What the readback saw, as <field>After entries, once it has run. Only a
   * write whose observed state can differ from a verified request sets it.
   */
  observed?: () => History | undefined;
}

interface WriteResult {
  success: boolean;
  returnedObjectIds?: string[];
  value: unknown;
  verification?: WriteVerification;
}

interface PreparedWrite {
  /** Before/after pairs for the fields this in-place edit changes. */
  history?: History;
  objectId?: string;
  parentId?: string;
  relatedObjectId?: string;
  run: () => Promise<WriteResult>;
}

/**
 * The individual writes an activation expands into. The host re-enters every
 * gate, ownership read and durable attempt for each step.
 */
interface PreparedActivation {
  activation: {
    steps: { name: string; input: unknown; parentId?: string }[];
  };
}

interface WriteMethod {
  description: string;
  inputSchema: z.ZodType;
  invalidInputMessage: (error: z.ZodError) => string | undefined;
  rwClass: "write";
  prepare: (
    context: LinkedInCodeModeWriteContext,
    input: unknown
  ) => Promise<PreparedActivation | PreparedWrite>;
}

/**
 * Sends one write. A 4xx other than a timeout means LinkedIn refused it and
 * nothing changed; every other failure leaves the outcome unknown.
 */
async function send<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      error instanceof LinkedInAdsApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      throw error;
    }
    throw ambiguousWrite(
      error,
      error instanceof LinkedInAdsApiError ? error.requestId : undefined
    );
  }
}

/** A created object's id, or an ambiguous write when LinkedIn sent none. */
function createdId(kind: Pivot, value: unknown, requestId?: string) {
  const parsed =
    typeof value === "string" ? id.safeParse(bareIdOrRaw(kind, value)) : null;
  if (!parsed?.success) {
    throw ambiguousWrite(undefined, requestId);
  }
  return parsed.data;
}

function bareIdOrRaw(kind: Pivot, value: string) {
  return value.startsWith(prefix[kind])
    ? value.slice(prefix[kind].length)
    : value;
}

function verified(
  result: WriteResult,
  objectId: string,
  fields: readonly string[],
  unverifiedField: () => Promise<string | undefined>,
  observed?: () => History | undefined
): WriteResult {
  const [field] = fields;
  if (!field) {
    return result;
  }
  // A readback LinkedIn answered but Loop could not parse names its field;
  // any other failure reaches the host, which marks the whole object.
  const readbackField = async () => {
    try {
      return await unverifiedField();
    } catch (error) {
      // A readback of another object or account names the identity field.
      if (error instanceof UnverifiedTargetError && error.field) {
        return error.field;
      }
      const failed = failedReadField(error);
      if (failed) {
        return failed;
      }
      throw error;
    }
  };
  return {
    ...result,
    verification: {
      objectId,
      field,
      unverifiedField: readbackField,
      ...(observed ? { observed } : {}),
    },
  };
}

// A cut at 255 UTF-16 units can split an emoji, and Postgres JSON rejects
// the lone surrogate left behind.
const objectName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) => !/\p{Surrogate}/u.test(value),
    "must not contain a split character (an unpaired UTF-16 surrogate)"
  );
const writeMoney = z
  .number()
  .positive()
  .max(100_000_000)
  .refine(
    (value) => Math.round(value * 100) / 100 === value,
    "must have at most two decimal places"
  );
const writeTime = z.iso.datetime({ offset: true }).max(40);
const createStatus = z.enum(["DRAFT", "PAUSED"]).default("DRAFT");
const updateStatus = z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]);
const httpsUrl = z.url({ protocol: /^https$/u }).max(2048);

const NON_EU_GEOS = describeLinkedInCodeModeGeos(false);
const EU_GEOS = describeLinkedInCodeModeGeos(true);
// Fixed reasons, never the caller's value: each names the rule and where
// to find what is allowed. Each stays at most 100 characters, so three named
// issues fit under the 512-character input message cap whole. The consent
// literal is never part of a refusal: a capped message could cut it, and a
// cut quote cannot satisfy LinkedIn. The full text is the field's const and
// is quoted in createCampaign's description, which codemode_search returns.
const LINKEDIN_TARGETING_REASONS = {
  declarationMismatch:
    "must be LinkedIn's consent text exactly, as quoted in codemode_search for createCampaign",
  declarationMissing:
    "an EU location needs LinkedIn's consent, passed exactly as quoted in codemode_search",
  invalidFacetValue:
    "has a value of the wrong entity for its facet, such as a geo in interfaceLocales",
  noLocation:
    "must include locations or profileLocations, with geos listed in codemode_search",
  unknownFacet: "has a facet LinkedIn does not document for targeting",
  unlistedLocation:
    "locations and profileLocations take only geos listed in codemode_search",
} as const;
const {
  declarationMismatch: DECLARATION_MISMATCH,
  declarationMissing: DECLARATION_MISSING,
  invalidFacetValue: INVALID_FACET_VALUE,
  noLocation: NO_LOCATION,
  unknownFacet: UNKNOWN_FACET,
  unlistedLocation: UNLISTED_LOCATION,
} = LINKEDIN_TARGETING_REASONS;

const facets = z
  .record(
    z.string().regex(/^urn:li:adTargetingFacet:[A-Za-z]{1,64}$/u),
    z
      .array(z.string().regex(/^urn:li:[A-Za-z]+:\S{1,200}$/u))
      .min(1)
      .max(200)
  )
  .refine((value) => Object.keys(value).length <= 30, "at most 30 facets")
  .superRefine((value, ctx) => {
    let unknown = false;
    let invalid = false;
    let unlisted = false;
    for (const [facet, values] of Object.entries(value)) {
      const name = documentedFacet(facet);
      const shape = name === undefined ? undefined : FACET_VALUES[name];
      if (!shape) {
        unknown = true;
        continue;
      }
      if (!values.every((item) => shape.test(item))) {
        invalid = true;
        continue;
      }
      if (
        LINKEDIN_LOCATION_FACETS.has(facet) &&
        values.some((item) => !Object.hasOwn(LINKEDIN_CODE_MODE_GEOS, item))
      ) {
        unlisted = true;
      }
    }
    for (const [failed, message] of [
      [unknown, UNKNOWN_FACET],
      [invalid, INVALID_FACET_VALUE],
      [unlisted, UNLISTED_LOCATION],
    ] as const) {
      if (failed) {
        ctx.addIssue({ code: "custom", message });
      }
    }
  });

/** The included locations: every value under a location facet. */
function includedGeos(included: Record<string, string[]>) {
  return Object.entries(included)
    .filter(([facet]) => LINKEDIN_LOCATION_FACETS.has(facet))
    .flatMap(([, values]) => values);
}

/** Whether any included location is in the EU. */
function targetsEu(included: Record<string, string[]>): boolean {
  return includedGeos(included).some(
    (value) =>
      Object.hasOwn(LINKEDIN_CODE_MODE_GEOS, value) &&
      LINKEDIN_CODE_MODE_GEOS[value]?.eu
  );
}

const targetingCriteria = z.strictObject({
  excludedTargetingFacets: facets.optional(),
  includedTargetingFacets: facets.refine(
    (included) => includedGeos(included).length > 0,
    NO_LOCATION
  ),
});

interface ScheduleFields {
  startTime?: string;
  endTime?: string;
}

function checkSchedule(input: ScheduleFields, ctx: z.RefinementCtx) {
  if (
    input.startTime &&
    input.endTime &&
    Date.parse(input.startTime) >= Date.parse(input.endTime)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["endTime"],
      message: "must be after startTime",
    });
  }
}

/** ACTIVE goes alone, and an update must change something. */
function checkUpdate(changeKeys: readonly string[]) {
  return (
    input: ScheduleFields & {
      status?: string;
      activateChildren?: true;
    } & Record<string, unknown>,
    ctx: z.RefinementCtx
  ) => {
    const changed = changeKeys.filter((key) => input[key] !== undefined);
    if (input.status === "ACTIVE") {
      for (const key of changed) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message:
            "cannot change together with status ACTIVE; send ACTIVE alone",
        });
      }
      return;
    }
    if (input.activateChildren) {
      ctx.addIssue({
        code: "custom",
        path: ["activateChildren"],
        message: 'needs status "ACTIVE"',
      });
    }
    if (!(input.status || changed.length)) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "set status or at least one field to change",
      });
    }
    checkSchedule(input, ctx);
  };
}

async function ownedCampaign(
  client: LinkedInAdsClient,
  accountId: string,
  campaignId: string
): Promise<LinkedInCampaign> {
  const campaign = await client.getCampaign(campaignId);
  owned("CAMPAIGN", campaign, accountId, campaignId);
  return campaign;
}

async function ownedCampaignGroup(
  client: LinkedInAdsClient,
  accountId: string,
  campaignGroupId: string
): Promise<LinkedInCampaignGroup> {
  const group = await client.getCampaignGroup(campaignGroupId);
  owned("CAMPAIGN_GROUP", group, accountId, campaignGroupId);
  return group;
}

async function ownedCreative(
  client: LinkedInAdsClient,
  accountId: string,
  creativeId: string
): Promise<LinkedInCreative & { campaignId: string }> {
  const creative = await client.getCreative(prefix.CREATIVE + creativeId);
  owned("CREATIVE", creative, accountId, creativeId);
  const campaignId = id.safeParse(
    bareIdOrRaw("CAMPAIGN", creative.campaign ?? "")
  );
  if (!campaignId.success) {
    throw new UnverifiedTargetError();
  }
  return { ...creative, campaignId: campaignId.data };
}

/** The connected account's currency, after proving its identity. */
async function accountCurrency(client: LinkedInAdsClient, accountId: string) {
  const { currency } = await account(client, accountId);
  return currency;
}

const toMoney = (amount: number, currencyCode: string): LinkedInMoney => ({
  amount: String(amount),
  currencyCode,
});

/** The names Loop reports for provider keys whose Code Mode input differs. */
const REPORTED_NAMES: Readonly<Record<string, string>> = {
  campaign: "campaignId",
  campaignGroup: "campaignGroupId",
  intendedStatus: "status",
};

type FieldNames = Readonly<Record<string, string>>;

/**
 * The one rule for every field name Loop reports: a camelCase identifier the
 * activity ledger accepts. A nested path joins in camelCase (`post` and
 * `commentary` become `postCommentary`); anything else names the whole
 * object.
 */
const LEDGER_FIELD = /^[a-z][a-zA-Z0-9]{0,63}$/u;
const WHOLE_OBJECT = "object";

function fieldName(...path: string[]) {
  const [head = "", ...rest] = path;
  const name = [
    head,
    ...rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)),
  ].join("");
  return LEDGER_FIELD.test(name) ? name : WHOLE_OBJECT;
}

const reportedName = (key: string, names: FieldNames) =>
  fieldName(names[key] ?? REPORTED_NAMES[key] ?? key);

const READ_FAILURE =
  /^LinkedIn returned an invalid success response: [a-z ]+ read\.(?<field>[A-Za-z]+)/u;

/**
 * The field a readback that could not be parsed names, such as `name` for
 * "campaign read.name must be a non-empty string", or undefined.
 */
function failedReadField(error: unknown) {
  const field =
    error instanceof Error
      ? READ_FAILURE.exec(error.message)?.groups?.field
      : undefined;
  return field === undefined ? undefined : reportedName(field, {});
}

/**
 * Every field of a sent body, as Loop reports it: a run schedule is its two
 * boundaries.
 */
function sentFields(sent: object, names: FieldNames = {}) {
  return Object.entries(sent).flatMap(([key, value]) => {
    if (value === undefined) {
      return [];
    }
    return key === "runSchedule"
      ? ["startTime", "endTime"]
      : [reportedName(key, names)];
  });
}

/**
 * The first field of the body Loop sent (plus anything the write relies on)
 * that the readback does not show: missing or different, it is unverified.
 */
function sentMismatch(sent: object, actual: object, names: FieldNames = {}) {
  const readback = actual as Record<string, unknown>;
  return firstMismatch(
    Object.entries(sent).flatMap(([key, value]): [string, boolean][] => {
      if (value === undefined) {
        return [];
      }
      if (key === "runSchedule") {
        return scheduleChecks(
          readback.runSchedule as RunSchedule | undefined,
          value as RunSchedule
        );
      }
      return [
        [
          reportedName(key, names),
          showsField(
            key,
            readback[key],
            value,
            sent as Record<string, unknown>
          ),
        ],
      ];
    })
  );
}

/** Targeting with each facet's repeated values sent once. */
function uniqueFacetValues(criteria: {
  excludedTargetingFacets?: Record<string, string[]>;
  includedTargetingFacets: Record<string, string[]>;
}) {
  const unique = (facetMap: Record<string, string[]>) =>
    Object.fromEntries(
      Object.entries(facetMap).map(([facet, values]) => [
        facet,
        [...new Set(values)],
      ])
    );
  return {
    ...(criteria.excludedTargetingFacets
      ? { excludedTargetingFacets: unique(criteria.excludedTargetingFacets) }
      : {}),
    includedTargetingFacets: unique(criteria.includedTargetingFacets),
  };
}

interface RunSchedule {
  end?: number;
  start: number;
}

/**
 * Both boundaries of a schedule Loop sent, including a start it chose or
 * moved and an end it kept: a missing or different boundary is unverified.
 */
function scheduleChecks(
  actual: { end?: number; start?: number } | undefined,
  sent: RunSchedule | null
): [string, boolean][] {
  return sent
    ? [
        ["startTime", actual?.start === sent.start],
        ["endTime", actual?.end === sent.end],
      ]
    : [];
}

/** The first field in `checks` whose readback differs, or undefined. */
function firstMismatch(checks: readonly (readonly [string, boolean])[]) {
  return checks.find(([, matches]) => !matches)?.[0];
}

const ACTIVATABLE = new Set(["ACTIVE", "DRAFT", "PAUSED"]);

/**
 * The run schedule to send when a DRAFT object turns on: LinkedIn refuses a
 * start that has passed (DATE_TOO_EARLY), so it moves to just after the
 * write and keeps any end. A PAUSED object has served already and keeps its
 * start.
 */
function activationStart(
  object: { runSchedule?: { end?: number; start?: number }; status?: string },
  now: number
) {
  const end = object.runSchedule?.end;
  if (object.status !== "DRAFT") {
    if (object.status !== "ACTIVE" && end !== undefined && end <= now) {
      throw invalidInput(
        "status: the schedule has ended; set a later endTime before turning it on"
      );
    }
    return null;
  }
  try {
    return linkedInActivationSchedule(object.runSchedule, now);
  } catch {
    throw invalidInput(
      "status: the schedule ends before it could start; set a later endTime before turning it on"
    );
  }
}

/** Merges a schedule change into the object's current run schedule. */
function mergedSchedule(
  current: { end?: number; start?: number } | undefined,
  input: ScheduleFields
) {
  if (!(input.startTime || input.endTime)) {
    return null;
  }
  const start = input.startTime ? Date.parse(input.startTime) : current?.start;
  const end = input.endTime ? Date.parse(input.endTime) : current?.end;
  if (start === undefined) {
    throw invalidInput("startTime: the object has no start date; set one");
  }
  if (end !== undefined && end <= start) {
    throw invalidInput("endTime: must be after the object's start date");
  }
  return { start, ...(end === undefined ? {} : { end }) };
}

const createCampaignGroupInput = z
  .strictObject({
    name: objectName,
    status: z.literal("DRAFT").optional(),
    startTime: writeTime.optional(),
    endTime: writeTime.optional(),
  })
  .superRefine(checkSchedule);

const createCampaignInput = z
  .strictObject({
    campaignGroupId: id,
    name: objectName,
    objectiveType: z.enum([
      "BRAND_AWARENESS",
      "ENGAGEMENT",
      "WEBSITE_CONVERSION",
      "WEBSITE_VISIT",
    ]),
    dailyBudget: writeMoney,
    totalBudget: writeMoney.optional(),
    maxCpc: writeMoney.optional(),
    maxCpm: writeMoney.optional(),
    startTime: writeTime.optional(),
    endTime: writeTime.optional(),
    lifetimePacing: z.literal(true).optional(),
    locale: z
      .strictObject({
        country: z.string().regex(/^[A-Z]{2}$/u),
        language: z.string().regex(/^[a-z]{2}$/u),
      })
      .optional(),
    // A refinement, not z.literal: a literal's refusal names its value, and
    // the consent must never appear in a capped message. Discovery still
    // shows the exact text as the field's const.
    politicalAdvertisingDeclaration: z
      .string()
      .refine(
        (value) => value === LINKEDIN_NOT_POLITICAL_DECLARATION,
        DECLARATION_MISMATCH
      )
      .meta({ const: LINKEDIN_NOT_POLITICAL_DECLARATION })
      .optional(),
    sponsorsCompanyPagePosts: z.literal(true).optional(),
    status: createStatus,
    targetingCriteria,
  })
  .superRefine(checkSchedule)
  .superRefine((input, ctx) => {
    if (
      !input.politicalAdvertisingDeclaration &&
      targetsEu(input.targetingCriteria.includedTargetingFacets)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["politicalAdvertisingDeclaration"],
        message: DECLARATION_MISSING,
      });
    }
  })
  .superRefine((input, ctx) => {
    if ((input.maxCpc === undefined) === (input.maxCpm === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["maxCpc"],
        message:
          "set exactly one manual bid: maxCpc (per click) or maxCpm (per 1,000 impressions)",
      });
    }
    if (input.objectiveType === "BRAND_AWARENESS" && input.maxCpc) {
      ctx.addIssue({
        code: "custom",
        path: ["maxCpc"],
        message: "BRAND_AWARENESS is charged per impression; set maxCpm",
      });
    }
    const bid = input.maxCpc ?? input.maxCpm;
    if (bid !== undefined && bid > input.dailyBudget) {
      ctx.addIssue({
        code: "custom",
        path: [input.maxCpc === undefined ? "maxCpm" : "maxCpc"],
        message: "cannot exceed dailyBudget",
      });
    }
    if (input.lifetimePacing && !input.endTime) {
      ctx.addIssue({
        code: "custom",
        path: ["lifetimePacing"],
        message: "needs endTime",
      });
    }
  });

const uploadImageInput = z.strictObject({
  imageUrl: httpsUrl,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
});

const imageUrn = z.string().regex(/^urn:li:image:[A-Za-z0-9_-]{1,128}$/u);

const trackingInput = z.union([
  z.literal(false),
  z.strictObject({
    campaign: z.string().trim().min(1).max(255).optional(),
    content: z.string().trim().min(1).max(255).optional(),
    medium: z.string().trim().min(1).max(255).optional(),
    source: z.string().trim().min(1).max(255).optional(),
  }),
]);

const createImageCreativeInput = z.strictObject({
  campaignId: id,
  imageUrn,
  introText: z.string().trim().min(1).max(600),
  headline: z.string().trim().min(1).max(200),
  callToAction: z.enum(LINKEDIN_CALL_TO_ACTION_LABELS),
  landingPageUrl: httpsUrl,
  name: objectName.optional(),
  status: createStatus,
  tracking: trackingInput.optional(),
});

const createPostCreativeInput = z.strictObject({
  campaignId: id,
  postUrn: postUrnSchema,
  status: createStatus,
});

const campaignChangeKeys = [
  "name",
  "dailyBudget",
  "totalBudget",
  "unitCost",
  "startTime",
  "endTime",
] as const;
const updateCampaignInput = z
  .strictObject({
    campaignId: id,
    status: updateStatus.optional(),
    name: objectName.optional(),
    dailyBudget: writeMoney.optional(),
    totalBudget: writeMoney.optional(),
    unitCost: writeMoney.optional(),
    startTime: writeTime.optional(),
    endTime: writeTime.optional(),
    activateChildren: z.literal(true).optional(),
  })
  .superRefine(checkUpdate(campaignChangeKeys));

const groupChangeKeys = ["name", "startTime", "endTime"] as const;
const updateCampaignGroupInput = z
  .strictObject({
    campaignGroupId: id,
    status: updateStatus.optional(),
    name: objectName.optional(),
    startTime: writeTime.optional(),
    endTime: writeTime.optional(),
    soleCampaignId: id.optional(),
  })
  .superRefine(checkUpdate(groupChangeKeys))
  .superRefine((input, ctx) => {
    if (input.soleCampaignId !== undefined && input.status !== "ACTIVE") {
      ctx.addIssue({
        code: "custom",
        path: ["soleCampaignId"],
        message: 'needs status "ACTIVE"',
      });
    }
  });

const updateCreativeInput = z
  .strictObject({
    creativeId: id,
    status: updateStatus.optional(),
    name: objectName.optional(),
  })
  .superRefine(checkUpdate(["name"]));

const deleteCampaignInput = z.strictObject({ campaignId: id });

/** A campaign LinkedIn no longer holds, or holds only as deleted. */

/** The post is among the Company Page's 500 most recent posts. */
async function postOfOrganization(
  client: LinkedInAdsClient,
  organizationUrn: string,
  postUrn: string
): Promise<boolean> {
  const found = (post: LinkedInOrganizationPost) => post.id === postUrn;
  const { posts } = await walkOrganizationPosts(client, organizationUrn, {
    found,
  });
  return posts.some(found);
}

function requireOrganization(context: LinkedInCodeModeWriteContext) {
  if (!context.organizationUrn) {
    throw invalidInput(NO_COMPANY_PAGE);
  }
  return context.organizationUrn;
}

async function ownedImage(
  client: LinkedInAdsClient,
  organizationUrn: string,
  urn: string
) {
  const image = await client.getImage(urn);
  if (image.owner !== organizationUrn || image.id !== urn) {
    throw new UnverifiedTargetError();
  }
}

/**
 * Refuses turning on a group that holds any campaign besides `campaignId`.
 * The campaign is read again so its group is the one LinkedIn holds now.
 */
async function refuseSharedGroup(
  client: LinkedInAdsClient,
  accountId: string,
  campaignGroupId: string,
  campaignId: string
) {
  const campaign = await ownedCampaign(client, accountId, campaignId);
  if (campaign.campaignGroup !== prefix.CAMPAIGN_GROUP + campaignGroupId) {
    throw invalidInput("soleCampaignId: is not in this campaign group");
  }
  if (await linkedInGroupActivationRefusal({ campaign, client })) {
    throw invalidInput(
      "soleCampaignId: the campaign group holds other campaigns, so turning it on would restart them"
    );
  }
}

/**
 * Checks the group's and campaign's schedules before any activation step. A
 * DRAFT start that has passed must leave room before its end; it is moved
 * again at its own write. An end that has passed holds delivery whatever the
 * status, so an ACTIVE parent is checked too, and the activation sends
 * nothing.
 */
function refuseUnusableSchedules(
  [group, campaign]: readonly [LinkedInCampaignGroup, LinkedInCampaign],
  now: number
) {
  for (const [name, object] of [
    ["campaign group", group],
    ["campaign", campaign],
  ] as const) {
    if (object.status !== "ACTIVE") {
      activationStart(object, now);
    }
    const end = object.runSchedule?.end;
    if (end !== undefined && end <= now) {
      throw invalidInput(
        `activateChildren: the ${name}'s schedule has ended; set a later endTime before turning it on`
      );
    }
  }
}

// A campaign activation turns on the creatives, then the group, then the
// campaign. Delivery needs all three on, so whichever of group and campaign
// is off goes last, after every creative has succeeded: a refused creative
// leaves nothing newly serving. Each step is its own durable write. Every
// schedule is checked before the first step, and again at its own write. A
// shared group is never turned on here: that would restart its other
// campaigns, and the group step checks that again just before it sends.
async function campaignActivation(
  context: LinkedInCodeModeWriteContext,
  campaign: LinkedInCampaign,
  campaignId: string
): Promise<PreparedActivation> {
  const { client, accountId, now = Date.now } = context;
  const groupId = id.safeParse(
    bareIdOrRaw("CAMPAIGN_GROUP", campaign.campaignGroup ?? "")
  );
  if (!groupId.success) {
    throw new UnverifiedTargetError();
  }
  const group = await ownedCampaignGroup(client, accountId, groupId.data);
  if (group.status !== "ACTIVE") {
    if (!ACTIVATABLE.has(group.status ?? "")) {
      throw invalidInput(
        "activateChildren: the campaign group is not DRAFT, PAUSED or ACTIVE"
      );
    }
    if (await linkedInGroupActivationRefusal({ campaign, client })) {
      throw invalidInput(
        "activateChildren: the campaign group is not ACTIVE and holds other campaigns, so turning it on would restart them. Turn the group on with updateCampaignGroup first."
      );
    }
  }
  refuseUnusableSchedules([group, campaign], now());
  const creatives = await listAllLinkedInCreatives(client, campaignId);
  const campaignUrn = prefix.CAMPAIGN + campaignId;
  for (const creative of creatives) {
    if (
      creative.account !== sponsoredAccount(accountId) ||
      creative.campaign !== campaignUrn
    ) {
      throw new UnverifiedTargetError();
    }
  }
  const toActivate = creatives.filter(
    (creative) =>
      creative.intendedStatus === "DRAFT" ||
      creative.intendedStatus === "PAUSED"
  );
  const serving =
    toActivate.length +
    creatives.filter((creative) => creative.intendedStatus === "ACTIVE").length;
  if (serving === 0) {
    throw invalidInput(
      "activateChildren: the campaign has no DRAFT, PAUSED or ACTIVE creative"
    );
  }
  // A parent can turn on at any moment between this read and the writes, and
  // then each creative serves as soon as it turns on, so a later refusal
  // would leave the earlier ones live. One creative per call, always.
  if (toActivate.length > 1) {
    throw invalidInput(
      "activateChildren: more than one creative needs turning on; activate one creative per call with updateCreative, then activate the campaign"
    );
  }
  if (serving > LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN) {
    throw invalidInput(
      `activateChildren: at most ${LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN} creatives in a campaign can be active`
    );
  }
  return {
    activation: {
      steps: [
        ...toActivate.map((creative) => ({
          name: "updateCreative",
          input: {
            creativeId: bareId("CREATIVE", creative.id),
            status: "ACTIVE",
          },
          parentId: campaignId,
        })),
        ...(group.status === "ACTIVE"
          ? []
          : [
              {
                name: "updateCampaignGroup",
                input: {
                  campaignGroupId: groupId.data,
                  soleCampaignId: campaignId,
                  status: "ACTIVE",
                },
              },
            ]),
        ...(campaign.status === "ACTIVE"
          ? []
          : [
              {
                name: "updateCampaign",
                input: { campaignId, status: "ACTIVE" },
                parentId: groupId.data,
              },
            ]),
      ],
    },
  };
}

type CampaignUpdate = z.infer<typeof updateCampaignInput>;

/** LinkedIn's manual bidding, the only mode where unitCost caps each bid. */
const MANUAL_BIDDING = "NONE";
const BID_UNITS = new Set(["CPC", "CPM"]);

/**
 * Refuses a bid edit before any send unless the campaign bids manually in a
 * known unit: under automated bidding unitCost is a target, not a cap.
 */
function refuseUncappedBid(campaign: LinkedInCampaign) {
  if (campaign.optimizationTargetType !== MANUAL_BIDDING) {
    throw invalidInput(
      "unitCost: this campaign uses automated bidding; unitCost is not a bid cap"
    );
  }
  if (!BID_UNITS.has(campaign.costType ?? "")) {
    throw invalidInput(
      "unitCost: this campaign's billing unit is not CPC or CPM, so the bid cannot be verified"
    );
  }
}

function campaignPatch(
  args: CampaignUpdate,
  schedule: { end?: number; start: number } | null,
  currency: string | undefined
): UpdateLinkedInCampaignInput {
  const amount = (value: number | undefined) =>
    currency && value !== undefined ? toMoney(value, currency) : undefined;
  const dailyBudget = amount(args.dailyBudget);
  const totalBudget = amount(args.totalBudget);
  const unitCost = amount(args.unitCost);
  return {
    ...(args.status ? { status: args.status } : {}),
    ...(args.name ? { name: args.name } : {}),
    ...(schedule ? { runSchedule: schedule } : {}),
    ...(dailyBudget ? { dailyBudget } : {}),
    ...(totalBudget ? { totalBudget } : {}),
    ...(unitCost ? { unitCost } : {}),
  };
}

const writeMethods = {
  createCampaignGroup: {
    description:
      "Create a DRAFT campaign group with no group budget. startTime defaults to now. Loop verifies every field it sends on readback.",
    inputSchema: createCampaignGroupInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare({ client, accountId, now = Date.now }, input) {
      const args = createCampaignGroupInput.parse(input);
      await account(client, accountId);
      const runSchedule = {
        start: args.startTime ? Date.parse(args.startTime) : now(),
        ...(args.endTime ? { end: Date.parse(args.endTime) } : {}),
      };
      const body = {
        name: args.name,
        runSchedule,
        status: "DRAFT",
      } satisfies CreateLinkedInCampaignGroupInput;
      return {
        async run() {
          const group = await send(() => client.createCampaignGroup(body));
          const groupId = createdId("CAMPAIGN_GROUP", group.id);
          return verified(
            {
              success: true,
              returnedObjectIds: [groupId],
              value: { id: groupId },
            },
            groupId,
            sentFields(body),
            async () =>
              sentMismatch(
                body,
                await ownedCampaignGroup(client, accountId, groupId)
              )
          );
        },
      };
    },
  },
  createCampaign: {
    description: `Create a DRAFT or PAUSED Sponsored Content campaign in an owned campaign group, with manual bidding: exactly one of maxCpc or maxCpm, in account currency units. dailyBudget is required; LinkedIn documents that a day can reach 150% of it. totalBudget caps the campaign's lifetime. lifetimePacing (LinkedIn's Lifetime Pacing) needs endTime. Targeting must include urn:li:adTargetingFacet:locations or profileLocations. Every location, included or excluded, must be one of these: ${NON_EU_GEOS}; or in the EU: ${EU_GEOS}. Each other facet must be one LinkedIn documents, with values of the entity it takes (interfaceLocales takes urn:li:locale:<language>_<COUNTRY>). Including an EU location also needs politicalAdvertisingDeclaration: LinkedIn requires the advertiser to see and accept its consent first, so show the person this consent and, once they agree, pass it exactly: "${LINKEDIN_NOT_POLITICAL_DECLARATION}" Set sponsorsCompanyPagePosts to sponsor existing Company Page posts with createCreative. Loop sends politicalIntent NOT_POLITICAL and verifies every field it sends on readback, money by amount and currency. Code Mode makes no spend checks.`,
    inputSchema: createCampaignInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare(context, input) {
      const args = createCampaignInput.parse(input);
      const { client, accountId, now = Date.now } = context;
      const organizationUrn = args.sponsorsCompanyPagePosts
        ? requireOrganization(context)
        : undefined;
      const [currency, group] = await Promise.all([
        accountCurrency(client, accountId),
        ownedCampaignGroup(client, accountId, args.campaignGroupId),
      ]);
      if (!ACTIVATABLE.has(group.status ?? "")) {
        throw invalidInput(
          "campaignGroupId: the campaign group is not DRAFT, PAUSED or ACTIVE"
        );
      }
      const bid = args.maxCpc ?? args.maxCpm ?? 0;
      const costType = args.maxCpc === undefined ? "CPM" : "CPC";
      const optimizationTargetType = MANUAL_BIDDING;
      const runSchedule = {
        start: args.startTime ? Date.parse(args.startTime) : now(),
        ...(args.endTime ? { end: Date.parse(args.endTime) } : {}),
      };
      // The whole body, every default spelled out, so the readback can be
      // compared with exactly what went out: the billing unit and bidding
      // mode give the bid its meaning, and money carries its currency.
      const body = {
        account: sponsoredAccount(accountId),
        ...(organizationUrn ? { associatedEntity: organizationUrn } : {}),
        audienceExpansionEnabled: false,
        campaignGroup: prefix.CAMPAIGN_GROUP + args.campaignGroupId,
        costType,
        creativeSelection: "OPTIMIZED",
        dailyBudget: toMoney(args.dailyBudget, currency),
        locale: args.locale ?? { country: "US", language: "en" },
        name: args.name,
        objectiveType: args.objectiveType,
        offsiteDeliveryEnabled: false,
        optimizationTargetType,
        ...(args.lifetimePacing ? { pacingStrategy: "LIFETIME" as const } : {}),
        politicalIntent: "NOT_POLITICAL",
        runSchedule,
        status: args.status,
        targetingCriteria: toCampaignTargetingCriteria(
          uniqueFacetValues(args.targetingCriteria)
        ),
        ...(args.totalBudget
          ? { totalBudget: toMoney(args.totalBudget, currency) }
          : {}),
        type: "SPONSORED_UPDATES",
        unitCost: toMoney(bid, currency),
      } satisfies CreateLinkedInCampaignInput;
      return {
        objectId: args.campaignGroupId,
        async run() {
          const created = await send(() => client.createCampaign(body));
          const campaignId = createdId("CAMPAIGN", created?.id);
          return verified(
            {
              success: true,
              returnedObjectIds: [campaignId],
              value: { id: campaignId },
            },
            campaignId,
            sentFields(body),
            async () =>
              sentMismatch(
                body,
                await ownedCampaign(client, accountId, campaignId)
              )
          );
        },
      };
    },
  },
  uploadImage: {
    description:
      "Upload a PNG, JPEG or GIF of at most 5 MB from a public https URL, owned by the Project's Company Page, for createInlineImageCreative. Pass the file's lowercase hex SHA-256: Loop fetches the URL before any write and refuses changed bytes. Returns the image URN. Loop verifies the image's owner on readback; LinkedIn may still be processing it.",
    inputSchema: uploadImageInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare(context, input) {
      const args = uploadImageInput.parse(input);
      const { client, accountId, fetchImage } = context;
      const organizationUrn = requireOrganization(context);
      if (!fetchImage) {
        throw invalidInput("imageUrl: image upload is unavailable here");
      }
      await account(client, accountId);
      let image: Awaited<ReturnType<typeof fetchImage>>;
      try {
        image = await fetchImage(args.imageUrl);
      } catch {
        throw invalidInput(
          "imageUrl: Loop could not fetch a PNG, JPEG or GIF of at most 5 MB from this https URL"
        );
      }
      if (image.sha256 !== args.sha256) {
        throw invalidInput("sha256: does not match the image at imageUrl");
      }
      return {
        async run() {
          const urn = await send(() =>
            client.uploadImage({
              bytes: image.bytes,
              contentType: image.contentType,
              owner: organizationUrn,
            })
          );
          const parsed = imageUrn.safeParse(urn);
          if (!parsed.success) {
            throw ambiguousWrite();
          }
          return verified(
            { success: true, value: { imageUrn: parsed.data } },
            parsed.data,
            ["owner"],
            async () => {
              const readImage = await client.getImage(parsed.data);
              return readImage.id === parsed.data
                ? sentMismatch({ owner: organizationUrn }, readImage)
                : "id";
            }
          );
        },
      };
    },
  },
  createInlineImageCreative: {
    description:
      "Create a single-image Sponsored Content creative in an owned campaign, authored by the Project's Company Page as a dark post, from an image uploadImage returned. Starts DRAFT unless status is PAUSED. Loop tags landingPageUrl with UTM parameters: utm_source and utm_medium from the Project's defaults or LinkedIn's, utm_campaign from the campaign name and utm_content from the creative name. Set tracking to override any value, or false to send the link untagged; a parameter the link already carries keeps its value. Returns the creative ID and the final landing page URL. Loop verifies the creative and its dark post on readback, every field it sends.",
    inputSchema: createImageCreativeInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare(context, input) {
      const args = createImageCreativeInput.parse(input);
      const { client, accountId } = context;
      const organizationUrn = requireOrganization(context);
      const [campaign] = await Promise.all([
        ownedCampaign(client, accountId, args.campaignId),
        ownedImage(client, organizationUrn, args.imageUrn),
      ]);
      const name = args.name ?? args.headline;
      const landingPageUrl = tagDestinationUrl(
        args.landingPageUrl,
        resolveUtmParameters({
          campaign: campaign.name,
          content: name,
          ...(context.linkTracking ? { defaults: context.linkTracking } : {}),
          platform: "linkedin",
          ...(args.tracking === undefined
            ? {}
            : { tracking: args.tracking as LinkTracking }),
        })
      );
      const sent = {
        callToAction: args.callToAction,
        campaign: prefix.CAMPAIGN + args.campaignId,
        commentary: args.introText,
        headline: args.headline,
        imageUrn: args.imageUrn,
        intendedStatus: args.status,
        landingPageUrl,
        name,
        organizationUrn,
      } satisfies CreateLinkedInInlineImageCreativeInput;
      const creative = {
        campaign: sent.campaign,
        intendedStatus: sent.intendedStatus,
        name: sent.name,
      };
      // The dark post the request creates with the creative, as sent.
      const post = linkedInInlineImagePost(sent, sponsoredAccount(accountId));
      const postNames = Object.fromEntries(
        Object.keys(post).map((key) => [key, fieldName("post", key)])
      );
      return {
        objectId: args.campaignId,
        async run() {
          const created = await send(() =>
            client.createInlineImageCreative(sent)
          );
          const creativeId = createdId("CREATIVE", created.id);
          return verified(
            {
              success: true,
              returnedObjectIds: [creativeId],
              value: { id: creativeId, landingPageUrl },
            },
            creativeId,
            [...sentFields(creative), ...sentFields(post, postNames)],
            async () => {
              const actual = await ownedCreative(client, accountId, creativeId);
              const creativeMismatch = sentMismatch(creative, actual);
              const reference = actual.content?.reference;
              if (creativeMismatch || typeof reference !== "string") {
                return creativeMismatch ?? "postUrn";
              }
              let readPost: Record<string, unknown>;
              try {
                readPost = await client.getPost(reference);
              } catch {
                // An unreadable dark post leaves the post itself unverified.
                return "postUrn";
              }
              // Another post answering for this one is unverified too; its
              // account is the sent adContext.dscAdAccount, compared below.
              if (readPost.id !== reference) {
                return "postUrn";
              }
              return sentMismatch(post, readPost, postNames);
            }
          );
        },
      };
    },
  },
  createCreative: {
    description:
      "Sponsor an existing Company Page post in an owned campaign. The post must be among the Page's 500 most recent posts (find one with listOrganizationPosts). Starts DRAFT unless status is PAUSED. LinkedIn serves the post as published, so Loop adds no UTM tags. Loop verifies every field it sends on readback.",
    inputSchema: createPostCreativeInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare(context, input) {
      const args = createPostCreativeInput.parse(input);
      const { client, accountId } = context;
      const organizationUrn = requireOrganization(context);
      const [, found] = await Promise.all([
        ownedCampaign(client, accountId, args.campaignId),
        postOfOrganization(client, organizationUrn, args.postUrn),
      ]);
      if (!found) {
        throw invalidInput(
          "postUrn: is not among the Project Company Page's 500 most recent posts"
        );
      }
      // No `account`: it is read-only on a creative, and LinkedIn refuses a
      // create that sends it. The readback still proves the account.
      const body = {
        campaign: prefix.CAMPAIGN + args.campaignId,
        content: { reference: args.postUrn },
        intendedStatus: args.status,
      } satisfies CreateLinkedInCreativeInput;
      const names = { content: "postUrn" };
      return {
        objectId: args.campaignId,
        async run() {
          const created = await send(() => client.createCreative(body));
          const creativeId = createdId("CREATIVE", created?.id);
          return verified(
            {
              success: true,
              returnedObjectIds: [creativeId],
              value: { id: creativeId },
            },
            creativeId,
            sentFields(body, names),
            async () =>
              sentMismatch(
                body,
                await ownedCreative(client, accountId, creativeId),
                names
              )
          );
        },
      };
    },
  },
  deleteCampaign: {
    description:
      "Delete an owned DRAFT campaign. LinkedIn deletes only DRAFT campaigns, and the delete cannot be undone; archive any other campaign with updateCampaign. Use it to remove a campaign whose campaign group is DRAFT, where LinkedIn refuses PAUSED and ARCHIVED. Loop reads the campaign once, scoped to the connected account, and refuses a campaign in another account or one that is not DRAFT before any write. It may be a draft made outside Loop. Returns { id, status: 'DELETED' } once the readback shows a 404 or REMOVED, or { id, status: 'PENDING_DELETION' } when LinkedIn accepted the delete and has not finished it; read it again later. A campaign that still reads back DRAFT reports provider_ambiguous on status.",
    inputSchema: deleteCampaignInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare({ client, accountId }, input) {
      const args = deleteCampaignInput.parse(input);
      const campaign = await ownedCampaign(client, accountId, args.campaignId);
      if (campaign.status !== "DRAFT") {
        throw invalidInput(
          "campaignId: LinkedIn deletes only a DRAFT campaign; archive this one with updateCampaign status ARCHIVED"
        );
      }
      const parentId = id.safeParse(
        bareIdOrRaw("CAMPAIGN_GROUP", campaign.campaignGroup ?? "")
      );
      if (!parentId.success) {
        throw new UnverifiedTargetError();
      }
      return {
        objectId: args.campaignId,
        parentId: parentId.data,
        history: history([["status", campaign.status, "DELETED"]]),
        async run() {
          await send(() => client.deleteCampaign(args.campaignId));
          // Filled by the readback: the tool result and the activity's
          // statusAfter report what LinkedIn holds, never the request.
          const value: { id: string; status?: string } = {
            id: args.campaignId,
          };
          let statusAfter: string | undefined;
          return verified(
            { success: true, value },
            args.campaignId,
            ["status"],
            async () => {
              let after: LinkedInCampaign;
              try {
                // The same ownership read as before the write: a readback of
                // another campaign or account names that field.
                after = await ownedCampaign(client, accountId, args.campaignId);
              } catch (error) {
                if (
                  error instanceof LinkedInAdsApiError &&
                  error.status === 404
                ) {
                  statusAfter = "DELETED";
                  value.status = "DELETED";
                  return;
                }
                throw error;
              }
              statusAfter = statusOf(after.status);
              // REMOVED is deleted and kept for its performance data.
              // PENDING_DELETION is LinkedIn's accepted delete, not yet
              // finished: the write succeeded and reports it as pending.
              // Anything else (still DRAFT) leaves the delete unconfirmed.
              if (after.status === "REMOVED") {
                value.status = "DELETED";
                return;
              }
              if (after.status === "PENDING_DELETION") {
                value.status = "PENDING_DELETION";
                return;
              }
              return "status";
            },
            () => (statusAfter === undefined ? undefined : { statusAfter })
          );
        },
      };
    },
  },
  updateCampaign: {
    description:
      "Pause, activate or archive an owned campaign, rename it, or set its dailyBudget, totalBudget or manual bid (unitCost, only on a campaign with manual bidding in CPC or CPM; Loop verifies the mode and unit with the amount) in account currency units, or its startTime or endTime. Send ACTIVE alone: it turns on only this campaign, moving a DRAFT campaign's past start to just after the write. Set activateChildren to also turn on at most one DRAFT or PAUSED creative and its campaign group (unless the group is shared with other campaigns), in creative, group, campaign order, and Loop checks every schedule before the first step; with more than one creative to turn on, activate one creative per call with updateCreative first. Loop verifies every field it sends on readback, money by amount and currency, including both schedule dates. Code Mode makes no spend checks. To remove a campaign, archive it; LinkedIn refuses PAUSED and ARCHIVED for a campaign whose campaign group is DRAFT, so delete a DRAFT campaign with deleteCampaign instead.",
    inputSchema: updateCampaignInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare(context, input) {
      const args = updateCampaignInput.parse(input);
      const { client, accountId, now = Date.now } = context;
      const campaign = await ownedCampaign(client, accountId, args.campaignId);
      if (args.status === "ACTIVE" && !ACTIVATABLE.has(campaign.status ?? "")) {
        throw invalidInput(
          "status: only a DRAFT, PAUSED or ACTIVE campaign can be turned on"
        );
      }
      if (args.activateChildren) {
        return campaignActivation(context, campaign, args.campaignId);
      }
      if (args.unitCost !== undefined) {
        refuseUncappedBid(campaign);
      }
      const parentId = id.safeParse(
        bareIdOrRaw("CAMPAIGN_GROUP", campaign.campaignGroup ?? "")
      );
      if (!parentId.success) {
        throw new UnverifiedTargetError();
      }
      const monetary =
        args.dailyBudget !== undefined ||
        args.totalBudget !== undefined ||
        args.unitCost !== undefined;
      const currency = monetary
        ? await accountCurrency(client, accountId)
        : undefined;
      const moved =
        args.status === "ACTIVE" ? activationStart(campaign, now()) : null;
      const schedule = moved ?? mergedSchedule(campaign.runSchedule, args);
      const patch = campaignPatch(args, schedule, currency);
      // A new bid is a cap only under manual bidding in the unit read before
      // the write, so the readback must show both with the amount.
      const expected = {
        ...(patch.unitCost
          ? {
              costType: campaign.costType,
              optimizationTargetType: MANUAL_BIDDING,
            }
          : {}),
        ...patch,
      };
      return {
        objectId: args.campaignId,
        parentId: parentId.data,
        history: history([
          ["status", campaign.status ?? null, args.status],
          ["name", nameBefore(campaign.name), args.name],
          ["dailyBudget", moneyBefore(campaign.dailyBudget), args.dailyBudget],
          ["totalBudget", moneyBefore(campaign.totalBudget), args.totalBudget],
          ["unitCost", moneyBefore(campaign.unitCost), args.unitCost],
          [
            "startTime",
            timeBefore(campaign.runSchedule?.start),
            moved ? timeBefore(moved.start) : args.startTime,
          ],
          ["endTime", timeBefore(campaign.runSchedule?.end), args.endTime],
        ]),
        async run() {
          await send(() => client.updateCampaign(args.campaignId, patch));
          return verified(
            { success: true, value: { success: true } },
            args.campaignId,
            sentFields(expected),
            async () =>
              sentMismatch(
                expected,
                await ownedCampaign(client, accountId, args.campaignId)
              )
          );
        },
      };
    },
  },
  updateCampaignGroup: {
    description:
      "Pause, activate or archive an owned campaign group, rename it, or set its startTime or endTime. Send ACTIVE alone; a DRAFT group's past start moves to just after the write. Turning a group on restarts every ACTIVE campaign in it; set soleCampaignId with ACTIVE to refuse when the group holds any other campaign, checked just before the write. Loop verifies every field it sends on readback, money by amount and currency, including both schedule dates. To remove a group, archive it.",
    inputSchema: updateCampaignGroupInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare({ client, accountId, now = Date.now }, input) {
      const args = updateCampaignGroupInput.parse(input);
      const group = await ownedCampaignGroup(
        client,
        accountId,
        args.campaignGroupId
      );
      if (args.status === "ACTIVE" && !ACTIVATABLE.has(group.status ?? "")) {
        throw invalidInput(
          "status: only a DRAFT, PAUSED or ACTIVE campaign group can be turned on"
        );
      }
      const moved =
        args.status === "ACTIVE" ? activationStart(group, now()) : null;
      const schedule = moved ?? mergedSchedule(group.runSchedule, args);
      const patch: UpdateLinkedInCampaignGroupInput = {
        ...(args.status ? { status: args.status } : {}),
        ...(args.name ? { name: args.name } : {}),
        ...(schedule ? { runSchedule: schedule } : {}),
      };
      // Read last, just before the write: the group may have gained a
      // campaign since the activation that asked for this step was planned.
      if (args.soleCampaignId !== undefined) {
        await refuseSharedGroup(
          client,
          accountId,
          args.campaignGroupId,
          args.soleCampaignId
        );
      }
      return {
        objectId: args.campaignGroupId,
        history: history([
          ["status", group.status ?? null, args.status],
          ["name", nameBefore(group.name), args.name],
          [
            "startTime",
            timeBefore(group.runSchedule?.start),
            moved ? timeBefore(moved.start) : args.startTime,
          ],
          ["endTime", timeBefore(group.runSchedule?.end), args.endTime],
        ]),
        async run() {
          await send(() =>
            client.updateCampaignGroup(args.campaignGroupId, patch)
          );
          return verified(
            { success: true, value: { success: true } },
            args.campaignGroupId,
            sentFields(patch),
            async () =>
              sentMismatch(
                patch,
                await ownedCampaignGroup(
                  client,
                  accountId,
                  args.campaignGroupId
                )
              )
          );
        },
      };
    },
  },
  updateCreative: {
    description:
      "Pause, activate or archive an owned creative, or rename it. Send ACTIVE alone. A creative serves only while its campaign and campaign group are on. Loop verifies every field it sends on readback. To remove a creative, archive it.",
    inputSchema: updateCreativeInput,
    invalidInputMessage: namedInputMessage,
    rwClass: "write",
    async prepare({ client, accountId }, input) {
      const args = updateCreativeInput.parse(input);
      const creative = await ownedCreative(client, accountId, args.creativeId);
      const patch: UpdateLinkedInCreativeInput = {
        ...(args.status ? { intendedStatus: args.status } : {}),
        ...(args.name ? { name: args.name } : {}),
      };
      return {
        objectId: args.creativeId,
        parentId: creative.campaignId,
        history: history([
          ["status", creative.intendedStatus ?? null, args.status],
          ["name", nameBefore(creative.name), args.name],
        ]),
        async run() {
          await send(() =>
            client.updateCreative(prefix.CREATIVE + args.creativeId, patch)
          );
          return verified(
            { success: true, value: { success: true } },
            args.creativeId,
            sentFields(patch),
            async () =>
              sentMismatch(
                patch,
                await ownedCreative(client, accountId, args.creativeId)
              )
          );
        },
      };
    },
  },
} satisfies Partial<Record<keyof LinkedInAdsClient, WriteMethod>>;

const empty = z.strictObject({});
export const linkedInCodeModeInventory: Readonly<
  Record<keyof LinkedInAdsClient, Method | WriteMethod | "excluded">
> = {
  associateCampaignConversion: "excluded",
  checkToken: "excluded",
  ...writeMethods,
  createConversionRule: "excluded",
  createLeadForm: "excluded",
  createLeadSyncSubscription: "excluded",
  // LinkedIn deletes only DRAFT objects and the delete cannot be undone.
  // Code Mode deletes only a DRAFT campaign (writeMethods.deleteCampaign),
  // the one object LinkedIn cannot otherwise remove: a campaign in a DRAFT
  // group cannot be paused or archived. Groups and creatives archive.
  deleteCampaignGroup: "excluded",
  deleteCreative: "excluded",
  deleteLeadSyncSubscription: "excluded",
  // The detail reads' tolerant fetch, reached through getCampaign,
  // getCampaignGroup and getCreative.
  getAccountObjectRecord: "excluded",
  getAdAccount: {
    description: "Read the connected account currency and status.",
    inputSchema: empty,
    prepare(input) {
      empty.parse(input);
      return {
        run: async (client, accountId) => ({
          value: await account(client, accountId),
        }),
      };
    },
    rwClass: "read",
  },
  getAdAccountUser: "excluded",
  getAnalytics: analyticsRead(false),
  getAnalyticsStatistics: analyticsRead(true),
  getAudienceCounts: "excluded",
  getCampaign: entityRead("CAMPAIGN", "campaignId"),
  getCampaignConversion: "excluded",
  getCampaignGroup: entityRead("CAMPAIGN_GROUP", "campaignGroupId"),
  getConversion: "excluded",
  getCreative: entityRead("CREATIVE", "creativeId"),
  getImage: "excluded",
  getLeadFormResponses: "excluded",
  getLeadSyncSubscription: "excluded",
  getPost: "excluded",
  listAdAccountUsers: "excluded",
  listAuthenticatedUserAdAccountAccess: "excluded",
  listAuthenticatedUserOrganizationRoles: "excluded",
  listCampaignGroups: listRead("CAMPAIGN_GROUP"),
  listCampaigns: listRead("CAMPAIGN"),
  listCreatives: listRead("CREATIVE"),
  listLeadForms: "excluded",
  listOrganizationPosts: organizationPostsRead,
  listTargetingEntities: "excluded",
  listTargetingFacets: "excluded",
  // updateCampaign and uploadImage cover these.
  pauseCampaign: "excluded",
  prepareImageUpload: "excluded",
  searchAdAccounts: "excluded",
  searchTargetingEntities: "excluded",
  sendConversionEvents: "excluded",
  // updateCreative covers creative status.
  setCreativeStatus: "excluded",
  uploadPreparedImage: "excluded",
};
