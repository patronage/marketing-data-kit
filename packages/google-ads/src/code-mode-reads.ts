import { z } from "zod";

import { normalizeCustomerId } from "./core/index.js";
import type { GoogleAdsRow } from "./core/index.js";
import { invalidInput, unverifiedTarget } from "./internal/code-mode-errors.js";
import { namedInputMessage } from "./internal/code-mode-input.js";
import { GoogleAdsInputError } from "./internal/input-error.js";
import { RESOURCE_NAME_POSITIONS } from "./internal/resource-name-positions.js";
import {
  DAILY_PERFORMANCE_LEVELS,
  getAdGroupPerformance,
  getAdInventory,
  getAdPerformance,
  getAdPolicyDiagnostics,
  getAssetPerformance,
  getAssetPolicyDiagnostics,
  getCampaignPerformance,
  getChangeEvents,
  getConversionsByAction,
  getDailyPerformance,
  getDevicePerformance,
  getGeographicPerformance,
  getKeywordInventory,
  getKeywordPerformance,
  getSearchTerms,
  getVideoPerformance,
} from "./reports/index.js";
import {
  getAdGroupThemes,
  getKeywordForecastMetrics,
  getKeywordHistoricalMetrics,
  getKeywordIdeas,
} from "./research/index.js";
import type {
  GoogleAdsClient,
  GoogleAdsServiceClient,
  SearchInput,
  ServiceRequestInput,
} from "./rest/index.js";
import { getConversionActions } from "./workflows/conversion-goals.js";
import { getRecommendations } from "./workflows/recommendations.js";

// Typed Code Mode reads for the reports and research that the retired
// google_ads_report_run and google_ads_research_run served (#3112, #3118,
// #3123). Each takes that operation's bounds and returns its rows; none takes
// GAQL.

const id = z.string().regex(/^[1-9]\d{0,19}$/u);
const day = z.iso.date();
const rowLimit = (fallback: number, maximum = 100) =>
  z
    .int()
    .min(1)
    .max(maximum)
    .default(fallback)
    .describe(
      `Return up to ${fallback} rows by default, at most ${maximum}. Check truncated before totaling rows.`
    );
const approvalStatus = z.enum([
  "APPROVED",
  "APPROVED_LIMITED",
  "AREA_OF_INTEREST_ONLY",
  "DISAPPROVED",
  "UNKNOWN",
  "UNSPECIFIED",
]);
const reviewStatus = z.enum([
  "ELIGIBLE_MAY_SERVE",
  "REVIEWED",
  "REVIEW_IN_PROGRESS",
  "UNDER_APPEAL",
  "UNKNOWN",
  "UNSPECIFIED",
]);
const changeEventResourceType = z.enum([
  "AD",
  "AD_GROUP",
  "AD_GROUP_AD",
  "AD_GROUP_ASSET",
  "AD_GROUP_CRITERION",
  "ASSET",
  "ASSET_GROUP",
  "CAMPAIGN",
  "CAMPAIGN_ASSET",
  "CAMPAIGN_BUDGET",
  "CAMPAIGN_CRITERION",
  "CUSTOMER_ASSET",
]);

interface DateRange {
  days?: number;
  since?: string;
  until?: string;
}

/**
 * The longest since/until span of the four rebuilt performance reads, in days
 * counting both ends (#3123). The retired report took any span; a bound keeps
 * one read from scanning an account's whole history, while still allowing
 * 90-day and year-over-year windows. The other date-range reads keep the
 * report's unbounded span.
 */
const MAX_RANGE_DAYS = 1096;
const DAY_MS = 86_400_000;

/** The report's range rule: since with until, never with days. */
function rangeIssue(input: object, maxDays?: number) {
  const range: DateRange = {
    days: Reflect.get(input, "days"),
    since: Reflect.get(input, "since"),
    until: Reflect.get(input, "until"),
  };
  if ((range.since === undefined) !== (range.until === undefined)) {
    return "since and until must be provided together";
  }
  if (range.days !== undefined && range.since !== undefined) {
    return "use either days or since/until, not both";
  }
  if (range.since && range.until && range.since > range.until) {
    return "since must be on or before until";
  }
  if (
    maxDays !== undefined &&
    range.since &&
    range.until &&
    (Date.parse(range.until) - Date.parse(range.since)) / DAY_MS + 1 > maxDays
  ) {
    return `since and until may span at most ${maxDays} days`;
  }
}

function dateRange<T extends z.ZodRawShape>(
  shape: T,
  days: z.ZodType<number>,
  maxDays?: number
) {
  return z
    .strictObject({
      ...shape,
      days: days
        .optional()
        .describe("A trailing window; defaults to 30 without since/until."),
      since: day.optional(),
      until: day.optional(),
    })
    .superRefine((input, context) => {
      const message = rangeIssue(input, maxDays);
      if (message) {
        context.addIssue({ code: "custom", message });
      }
    });
}

function rangeOf(input: DateRange) {
  return input.since !== undefined && input.until !== undefined
    ? { since: input.since, until: input.until }
    : { days: input.days ?? 30 };
}

const reportDays = z.union([
  z.literal(7),
  z.literal(14),
  z.literal(30),
  z.literal(90),
]);
const campaignShape = { campaignId: id.optional(), rowLimit: rowLimit(100) };

// Google names a customer's resources customers/<id>/...; a row naming
// another customer, or a campaign or ad group other than the filtered one, in
// a resource-name field is refused, so a manager grant cannot carry another
// account's data into the script.
//
// A field is a resource-name field by its position: the message field that
// holds it and its own key (campaign.labels), taken from the v24 protos. A key
// alone is not enough, because Google reuses keys for free text: a page feed
// asset's labels or a custom audience member's keyword. Names, keywords and
// search terms are never checked, however much they look like a path.
// resourceName names its own message's resource wherever it appears.
const OWN_RESOURCE_NAME = "resourceName";

const camelCase = (name: string) =>
  name.replaceAll(/_(?<letter>[a-z0-9])/gu, (_match, letter: string) =>
    letter.toUpperCase()
  );

const RESOURCE_NAME_FIELDS: ReadonlySet<string> = new Set(
  Object.entries(RESOURCE_NAME_POSITIONS).flatMap(([parent, keys]) =>
    keys.map((key) => `${parent}.${key}`)
  )
);

/**
 * Whether a string under `key` in the message held by `parent` is a resource
 * name, in either spelling: Google's REST answers in camelCase, and the
 * package normalizers also read the snake_case form.
 */
function isResourceNameField(parent: string, key: string) {
  const field = camelCase(key);
  return (
    field === OWN_RESOURCE_NAME ||
    RESOURCE_NAME_FIELDS.has(`${camelCase(parent)}.${field}`)
  );
}

// The start of a resource name: customers/<id>, then a collection and its
// id when present, which may join several ids with ~ (adGroupAds/<adGroup>~<ad>).
// In a resource-name field the start decides, whether or not the rest
// parses: customers/<other id>/campaigns/1/x names another customer. A value
// that does not start with customers/<id> names no customer's resource.
const RESOURCE_NAME_START =
  /^customers\/(?<customer>\d+)(?:\/(?<collection>[A-Za-z]+)(?:\/(?<ids>[^/]+))?)?(?=\/|$)/u;

// Where a resource name carries a campaign or ad group id: that id's place
// among the name's ~-separated ids. A collection not listed here is checked
// for its customer only.
const FILTERED_IDS: Readonly<
  Record<string, { adGroup?: number; campaign?: number }>
> = {
  adGroupAds: { adGroup: 0 },
  adGroupCriteria: { adGroup: 0 },
  adGroups: { adGroup: 0 },
  campaignCriteria: { campaign: 0 },
  campaigns: { campaign: 0 },
  keywordViews: { adGroup: 0 },
  searchTermViews: { adGroup: 1, campaign: 0 },
};

// Fields that name another customer on purpose: the manager that shares a
// conversion action. The read replaces it with a flag before the script sees
// the row.
const FOREIGN_BY_DESIGN = new Set([
  "conversionAction.ownerCustomer",
  "conversion_action.owner_customer",
]);

// The most values one row or response may hold. The walk has no depth limit,
// so deep policy data is checked in full. A row with more values cannot be
// checked, so it is refused before more of it is queued.
const MAX_WALKED_VALUES = 1_000_000;

interface RowFilter {
  customerId: string;
  campaignId?: string;
  adGroupId?: string;
}

function resourceMatchesFilter(value: string, filter: RowFilter) {
  const groups = RESOURCE_NAME_START.exec(value)?.groups;
  if (!groups) {
    return true;
  }
  if (groups.customer !== filter.customerId) {
    return false;
  }
  const places = groups.collection
    ? FILTERED_IDS[groups.collection]
    : undefined;
  const ids = groups.ids?.split("~") ?? [];
  const matches = (place: number | undefined, expected: string | undefined) =>
    place === undefined || expected === undefined || ids[place] === expected;
  return (
    matches(places?.campaign, filter.campaignId) &&
    matches(places?.adGroup, filter.adGroupId)
  );
}

interface PendingValue {
  /** The key of the message field that holds this value's message. */
  parent: string;
  key: string;
  path: string;
  value: unknown;
}

/**
 * Walks a raw row or response at any depth, without recursion, and refuses it
 * when a resource-name field (top-level, segment or nested message, in either
 * spelling, or an array under one) names another customer or a campaign or ad
 * group other than the filtered one. Each value is counted as it is queued,
 * so neither the walk nor its queue grows past the bound.
 */
function assertRowResources(
  row: unknown,
  filter: RowFilter,
  providerRequestId: string | undefined
): void {
  const pending: PendingValue[] = [];
  let queued = 0;
  const enqueue = (entry: PendingValue) => {
    queued += 1;
    if (queued > MAX_WALKED_VALUES) {
      throw unverifiedTarget(providerRequestId);
    }
    pending.push(entry);
  };
  enqueue({ key: "", parent: "", path: "", value: row });
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { key, parent, path, value } = next;
    if (typeof value === "string") {
      if (
        isResourceNameField(parent, key) &&
        !FOREIGN_BY_DESIGN.has(path) &&
        !resourceMatchesFilter(value, filter)
      ) {
        throw unverifiedTarget(providerRequestId);
      }
    } else if (Array.isArray(value)) {
      // An array's entries keep its field name and parent: campaign.labels.
      for (const entry of value) {
        enqueue({ key, parent, path, value: entry });
      }
    } else if (value !== null && typeof value === "object") {
      for (const childKey in value) {
        if (Object.hasOwn(value, childKey)) {
          enqueue({
            key: childKey,
            parent: key,
            path: path ? `${path}.${childKey}` : childKey,
            value: (value as Record<string, unknown>)[childKey],
          });
        }
      }
    }
  }
}

/**
 * An input the schema cannot check, such as a location name no geo target
 * matches, refused as invalid input with the package's static reason.
 */
function inputRefusal(error: unknown) {
  return error instanceof GoogleAdsInputError
    ? invalidInput(error.reason)
    : error;
}

const campaignRow = z.object({
  campaign: z.object({ id, resourceName: z.string() }),
});

/** An ad group or asset group a report filters by. */
interface ChildTarget {
  kind: "adGroup" | "assetGroup";
  id: string;
}

const CHILD_RESOURCES = {
  adGroup: { collection: "adGroups", resource: "ad_group" },
  assetGroup: { collection: "assetGroups", resource: "asset_group" },
} as const;

function targetQuery(campaignId?: string, child?: ChildTarget) {
  if (child) {
    const { resource } = CHILD_RESOURCES[child.kind];
    return `SELECT customer.id, campaign.id, ${resource}.id, ${resource}.resource_name FROM ${resource} WHERE ${resource}.id = ${child.id} LIMIT 1`;
  }
  return campaignId
    ? `SELECT customer.id, campaign.id FROM campaign WHERE campaign.id = ${campaignId} LIMIT 1`
    : "SELECT customer.id FROM customer LIMIT 1";
}

/**
 * Proves the connected customer answers as itself, and that the campaign and
 * the filtered ad group or asset group are its own (the child under that
 * campaign when both are given), before any report request. The lookup takes
 * no date or status filter, so an empty period still checks the target and an
 * unknown or foreign id is refused rather than read as an empty report.
 */
async function verifyTarget(
  client: GoogleAdsClient,
  customerId: string,
  campaignId: string | undefined,
  signal: AbortSignal,
  child?: ChildTarget
) {
  if (!/^\d{10}$/u.test(customerId)) {
    throw unverifiedTarget();
  }
  const { requestId, rows } = await client.search({
    customerId,
    query: targetQuery(campaignId, child),
    signal,
  });
  const childResource =
    child &&
    `customers/${customerId}/${CHILD_RESOURCES[child.kind].collection}/${child.id}`;
  const target = z.object({
    customer: z.object({ id: z.literal(customerId) }),
    ...(campaignId
      ? { campaign: z.object({ id: z.literal(campaignId) }) }
      : {}),
    ...(child && childResource
      ? {
          [child.kind]: z.object({
            id: z.literal(child.id),
            resourceName: z.literal(childResource),
          }),
        }
      : {}),
  });
  if (rows.length !== 1 || !target.safeParse(rows[0]).success) {
    throw unverifiedTarget(requestId ?? undefined);
  }
}

interface Scope {
  customerId: string;
  campaignId?: string;
  child?: ChildTarget;
  signal: AbortSignal;
  /**
   * Throws when a row is not the Project's, with the request id of the page
   * that carried it.
   */
  checkRow?: (row: GoogleAdsRow, providerRequestId?: string) => void;
  /** Throws before a service request that names an unrequested target. */
  checkRequest?: (input: ServiceRequestInput) => void;
  /**
   * The requested id a refused row answers for, so the audit names it. Read
   * only from the row's id, never from the foreign resource name.
   */
  refusedObjectOf?: (row: GoogleAdsRow) => string | undefined;
  /**
   * Also match each row's resource names against the campaign or ad group
   * filter, not only the customer.
   */
  walkRows?: boolean;
}

/**
 * The only client a read sees. It verifies the target before the first
 * provider request, checks every row and response for another customer's
 * resources, carries the deadline, and refuses writes. The trace is the first
 * search's request id until a service request answers; the service response
 * then names the read, not its location lookup.
 */
function scopedClient(client: GoogleAdsServiceClient, scope: Scope) {
  let verified: Promise<void> | undefined;
  let providerRequestId: string | undefined;
  const verify = () => {
    verified ??= verifyTarget(
      client,
      scope.customerId,
      scope.campaignId,
      scope.signal,
      scope.child
    );
    return verified;
  };
  const refuseWrite = () => {
    throw new Error("Code Mode reads cannot write.");
  };
  const scoped: GoogleAdsServiceClient = {
    mutate: refuseWrite,
    async request(input: ServiceRequestInput) {
      await verify();
      scope.checkRequest?.(input);
      const response = await client.request({
        ...input,
        signal: scope.signal,
      });
      providerRequestId = response.requestId ?? undefined;
      assertRowResources(
        response.data,
        { customerId: scope.customerId },
        providerRequestId
      );
      return response;
    },
    async search(input: SearchInput) {
      await verify();
      const page = await client.search({ ...input, signal: scope.signal });
      const pageRequestId = page.requestId ?? undefined;
      providerRequestId ??= pageRequestId;
      for (const row of page.rows) {
        try {
          assertRowResources(
            row,
            { customerId: scope.customerId },
            pageRequestId
          );
        } catch (error) {
          const refused = scope.refusedObjectOf?.(row);
          throw refused === undefined ? error : refusedFor(error, refused);
        }
        if (scope.walkRows) {
          assertRowResources(
            row,
            {
              adGroupId:
                scope.child?.kind === "adGroup" ? scope.child.id : undefined,
              campaignId: scope.campaignId,
              customerId: scope.customerId,
            },
            pageRequestId
          );
        }
        scope.checkRow?.(row, pageRequestId);
      }
      return page;
    },
    searchStream: refuseWrite,
  };
  return { client: scoped, providerRequestId: () => providerRequestId };
}

/** Requires the row's campaign to be the customer's, and the filtered one. */
function campaignCheck(customerId: string, campaignId?: string) {
  return (row: GoogleAdsRow, providerRequestId?: string) => {
    const campaign = campaignRow.safeParse(row).data?.campaign;
    if (
      !campaign ||
      campaign.resourceName !==
        `customers/${customerId}/campaigns/${campaign.id}` ||
      (campaignId !== undefined && campaign.id !== campaignId)
    ) {
      throw unverifiedTarget(providerRequestId);
    }
  };
}

function childCheck(
  row: GoogleAdsRow,
  key: "adGroup" | "assetGroup",
  expected: string | undefined,
  providerRequestId?: string
) {
  if (expected === undefined) {
    return;
  }
  const child = z.object({ id }).safeParse(row[key]).data;
  if (child?.id !== expected) {
    throw unverifiedTarget(providerRequestId);
  }
}

export interface GoogleReadMethod {
  description: string;
  inputSchema: z.ZodType;
  /** Named-field schema diagnostics; never the caller's values. */
  invalidInputMessage?: (error: z.ZodError) => string | undefined;
  rwClass: "read";
  prepare: (input: unknown) => {
    objectId?: string;
    relatedObjectId?: string;
    run: (
      client: GoogleAdsServiceClient,
      accountId: string,
      signal: AbortSignal
    ) => Promise<{
      providerRequestId?: string;
      returnedObjectIds: string[];
      value: unknown;
    }>;
  };
}

interface ReportSpec<Input extends { rowLimit: number; campaignId?: string }> {
  description: string;
  inputSchema: z.ZodType<Input, unknown>;
  checkRow: (
    input: Input,
    customerId: string
  ) => (row: GoogleAdsRow, providerRequestId?: string) => void;
  /** The ad group or asset group the input filters by, if any. */
  childOf?: (input: Input) => ChildTarget | undefined;
  /** Match each raw row's resource names against the filter (#3124). */
  walkRows?: boolean;
  output: z.ZodType;
  /** The campaign ids the returned rows name; defaults to each row's campaignId. */
  returnedOf?: (rows: unknown[]) => string[];
  /**
   * Fetches up to `limit` rows; the read asks for one more than it returns.
   * A null entry is a fetched row the report skips: it still counts
   * toward `truncated`. A report that reads one page also says whether
   * Google offered another.
   */
  report: (
    client: GoogleAdsServiceClient,
    input: Input,
    customerId: string,
    limit: number
  ) => Promise<unknown[] | { nextPage: boolean; rows: unknown[] }>;
}

function reportRead<Input extends { rowLimit: number; campaignId?: string }>(
  spec: ReportSpec<Input>
): GoogleReadMethod {
  return {
    description: `${spec.description} Check truncated before totaling rows.`,
    inputSchema: spec.inputSchema,
    rwClass: "read",
    prepare(raw) {
      const input = spec.inputSchema.parse(raw);
      const child = spec.childOf?.(input);
      // The audit names the filtered child, with its campaign as related.
      return {
        objectId: child?.id ?? input.campaignId,
        ...(child && input.campaignId
          ? { relatedObjectId: input.campaignId }
          : {}),
        async run(client, accountId, signal) {
          const customerId = normalizeCustomerId(accountId);
          const scoped = scopedClient(client, {
            campaignId: input.campaignId,
            child,
            checkRow: spec.checkRow(input, customerId),
            customerId,
            signal,
            walkRows: spec.walkRows,
          });
          const limit = input.rowLimit;
          const fetched = await spec
            .report(scoped.client, input, customerId, limit + 1)
            .catch((error: unknown) => {
              throw inputRefusal(error);
            });
          const page = Array.isArray(fetched)
            ? { nextPage: false, rows: fetched }
            : fetched;
          const rows = page.rows
            .filter((row) => row !== null)
            .slice(0, limit)
            .map((row) => spec.output.parse(row));
          return {
            providerRequestId: scoped.providerRequestId(),
            returnedObjectIds: spec.returnedOf?.(rows) ?? campaignIdsOf(rows),
            value: {
              limit,
              rowCount: rows.length,
              rows,
              truncated: page.rows.length > limit || page.nextPage,
            },
          };
        },
      };
    },
  };
}

function campaignIdsOf(rows: unknown[], key = "campaignId") {
  const ids = new Set<string>();
  for (const row of rows) {
    const campaignId = id.safeParse(
      row && typeof row === "object" ? Reflect.get(row, key) : undefined
    ).data;
    if (campaignId) {
      ids.add(campaignId);
    }
  }
  return [...ids];
}

const text = z.string();
const nullableText = z.string().nullable();
const count = z.number();
const record = z.record(z.string(), z.unknown());
const policyTopics = z.array(
  z.strictObject({
    constraints: z.array(record),
    evidences: z.array(record),
    topic: text,
    type: text,
  })
);
const campaignMetrics = {
  campaignId: text,
  campaignName: text,
  clicks: count,
  conversions: count,
  cost: count,
  impressions: count,
};

const campaignInventoryRow = z.looseObject({
  campaign: z.looseObject({
    advertisingChannelType: z.string().optional(),
    id: z.union([z.string(), z.number()]),
    name: z.string(),
    status: z.string(),
  }),
});

/** The report's campaign list, with its query, order and row projection. */
const getCampaignInventory = reportRead({
  checkRow: (_input, customerId) => campaignCheck(customerId),
  description:
    "List the Project's campaigns by id with name, status and channel type. Defaults to 25 rows (maximum 100). truncated is also true when Google offers another page, even after fewer rows than the limit.",
  inputSchema: z.strictObject({ rowLimit: rowLimit(25) }),
  output: z.strictObject({
    campaignId: text,
    channelType: text,
    name: text,
    status: text,
  }),
  async report(client, _input, customerId, limit) {
    const { nextPageToken, rows } = await client.search({
      customerId,
      query: `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type FROM campaign ORDER BY campaign.id LIMIT ${limit}`,
    });
    // As the report does, skip a row without a readable campaign. The read
    // takes no cursor, so a further page only marks the result truncated.
    const projected = rows.map((row) => {
      const parsed = campaignInventoryRow.safeParse(row);
      if (!parsed.success) {
        return null;
      }
      const { campaign } = parsed.data;
      return {
        campaignId: String(campaign.id),
        channelType: campaign.advertisingChannelType ?? "UNSPECIFIED",
        name: campaign.name,
        status: campaign.status,
      };
    });
    return { nextPage: Boolean(nextPageToken), rows: projected };
  },
});

const performanceInput = dateRange(campaignShape, reportDays);
const PERFORMANCE_RANGE =
  "Use days (7, 14, 30 or 90; default 30) or since and until.";

const getSearchTermsRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read search terms with impressions, by cost. Set includeMatchedKeyword to add the keyword each term matched; Google then returns one row per search term and matched keyword, and leaves out terms no Search keyword matched, such as Dynamic Search Ads and Shopping terms, so totals cover keyword traffic only. ${PERFORMANCE_RANGE} Defaults to 100 rows (maximum 100).`,
  inputSchema: dateRange(
    {
      ...campaignShape,
      includeMatchedKeyword: z
        .boolean()
        .optional()
        .describe(
          "Add matchedKeyword and matchedKeywordMatchType. Leaves out Dynamic Search Ads, Shopping and other terms no Search keyword matched; defaults to false."
        ),
    },
    reportDays
  ),
  output: z.strictObject({
    ...campaignMetrics,
    adGroupId: text,
    adGroupName: text,
    avgCpc: count,
    ctr: count,
    matchedKeyword: nullableText.optional(),
    matchedKeywordMatchType: nullableText.optional(),
    searchTerm: text,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getSearchTerms(client, {
      campaignId: input.campaignId,
      customerId,
      matchedKeyword: input.includeMatchedKeyword === true,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

const getVideoPerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read Video campaign performance with views and quartile rates. ${PERFORMANCE_RANGE} Defaults to 100 rows (maximum 100).`,
  inputSchema: performanceInput,
  output: z.strictObject({
    ...campaignMetrics,
    averageCpv: count,
    averageVideoWatchTimeSeconds: count.nullable(),
    campaignResourceName: nullableText,
    cpm: count,
    p100Rate: count,
    p25Rate: count,
    p50Rate: count,
    p75Rate: count,
    status: text,
    viewRate: count,
    views: count,
  }),
  report: (client, input, customerId, limit) =>
    getVideoPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

const getGeographicPerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read Video campaign performance by location. ${PERFORMANCE_RANGE} Defaults to 100 rows (maximum 100).`,
  inputSchema: performanceInput,
  output: z.strictObject({
    ...campaignMetrics,
    adGroupId: text,
    adGroupName: text,
    adGroupResourceName: nullableText,
    campaignResourceName: nullableText,
    geoTargetCity: nullableText,
    geoTargetCountry: nullableText,
    geoTargetMostSpecificLocation: nullableText,
    geoTargetPostalCode: nullableText,
    geoTargetRegion: nullableText,
    locationType: text,
    providerResourceName: nullableText,
    viewRate: count,
    views: count,
  }),
  report: (client, input, customerId, limit) =>
    getGeographicPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

const getAssetPerformanceRead = reportRead({
  childOf: (input) =>
    input.assetGroupId === undefined
      ? undefined
      : { id: input.assetGroupId, kind: "assetGroup" },
  checkRow: (input, customerId) => {
    const campaign = campaignCheck(customerId, input.campaignId);
    return (row, providerRequestId) => {
      campaign(row, providerRequestId);
      childCheck(row, "assetGroup", input.assetGroupId, providerRequestId);
    };
  },
  description: `Read Performance Max asset group asset performance. ${PERFORMANCE_RANGE} Defaults to 100 rows (maximum 100).`,
  inputSchema: dateRange(
    { ...campaignShape, assetGroupId: id.optional() },
    reportDays
  ),
  output: z.strictObject({
    ...campaignMetrics,
    assetGroupId: nullableText,
    assetGroupName: nullableText,
    assetGroupResourceName: nullableText,
    assetId: nullableText,
    assetName: nullableText,
    assetResourceName: nullableText,
    assetSource: nullableText,
    assetText: nullableText,
    campaignResourceName: nullableText,
    fieldType: text,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getAssetPerformance(client, {
      assetGroupId: input.assetGroupId,
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

// The four performance reports google_ads_report_run served (#3123): the
// report's date options and full normalized rows, with Code Mode's higher row
// cap of 1000.
const PERFORMANCE_ROWS = `since and until may span up to ${MAX_RANGE_DAYS} days. Defaults to 100 rows (maximum 1000).`;
const performanceShape = {
  campaignId: id.optional(),
  rowLimit: rowLimit(100, 1000),
};
const performanceReadInput = dateRange(
  performanceShape,
  reportDays,
  MAX_RANGE_DAYS
);

const getCampaignPerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read campaign performance with name, status, channel, bidding strategy, daily budget and conversion value, by impressions. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: performanceReadInput,
  output: z.strictObject({
    avgCpc: count,
    biddingStrategyType: nullableText,
    channelType: text,
    clicks: count,
    conversions: count,
    conversionsValue: count,
    cost: count,
    ctr: count,
    dailyBudget: count,
    id: text,
    impressions: count,
    name: text,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getCampaignPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
  returnedOf: (rows) => campaignIdsOf(rows, "id"),
});

const getAdGroupPerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read ad group performance with ad group and campaign names and status, by impressions. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: performanceReadInput,
  output: z.strictObject({
    campaignId: text,
    campaignName: text,
    clicks: count,
    conversions: count,
    cost: count,
    ctr: count,
    id: text,
    impressions: count,
    name: text,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getAdGroupPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

const getDevicePerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read campaign performance by device, by impressions. Set videoOnly to read only Video campaigns. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: dateRange(
    {
      ...performanceShape,
      videoOnly: z
        .boolean()
        .optional()
        .describe("Read only Video campaigns; defaults to all campaigns."),
    },
    reportDays,
    MAX_RANGE_DAYS
  ),
  output: z.strictObject({
    campaignId: text,
    campaignName: text,
    clicks: count,
    conversions: count,
    cost: count,
    ctr: count,
    device: text,
    impressions: count,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getDevicePerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      videoOnly: input.videoOnly,
      ...rangeOf(input),
    }),
});

const getKeywordPerformanceRead = reportRead({
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read keyword performance with keyword text, match type, status, negative flag, quality score and its components, and search impression share, by impressions. Rows include negative keywords: check negative. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: performanceReadInput,
  output: z.strictObject({
    adGroupId: text,
    adGroupName: text,
    avgCpc: count,
    campaignId: text,
    campaignName: text,
    clicks: count,
    conversions: count,
    cost: count,
    creativeQuality: nullableText,
    criterionId: text,
    ctr: count,
    impressions: count,
    keyword: text,
    landingPageExperience: nullableText,
    matchType: text,
    negative: z.boolean(),
    qualityScore: count.nullable(),
    searchImpressionShare: count.nullable(),
    searchPredictedCtr: nullableText,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getKeywordPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

// Reads only raw GAQL reached before #3121 (#3124): conversion actions,
// recommendations, per-day rows, ad performance, ad creative and keyword
// status. Each is scoped, ownership-checked and capped as the reports are.

const CONVERSION_TOTALS_CAP = 1000;
const conversionActionStatus = z.enum(["ENABLED", "HIDDEN", "REMOVED"]);
const conversionActionRow = z.object({
  conversionAction: z.object({ id, resourceName: z.string() }),
});
const conversionTotalsRow = z.object({
  allConversions: count,
  conversionActionResourceName: z.string(),
  conversions: count,
  conversionsValue: count,
});

/** Conversion actions and, on request, their conversions over a period. */
const getConversionActionsRead = reportRead({
  walkRows: true,
  checkRow: (_input, customerId) => (row, providerRequestId) => {
    if (!("conversionAction" in row)) {
      return;
    }
    const action = conversionActionRow.safeParse(row).data?.conversionAction;
    if (
      action?.resourceName !==
      `customers/${customerId}/conversionActions/${action?.id}`
    ) {
      throw unverifiedTarget(providerRequestId);
    }
  },
  description: `List the Project's conversion actions by name with category, type, origin, status, primary-goal and counting settings, attribution, value settings and last conversion date. Leaves out removed actions unless status or includeRemoved asks for them. Set includeConversions to add each action's conversions, all conversions and conversion value over days (7, 14, 30 or 90; default 30) or since and until; an action with none shows 0. Defaults to 100 rows (maximum 500).`,
  inputSchema: z
    .strictObject({
      days: reportDays
        .optional()
        .describe(
          "With includeConversions, a trailing window; defaults to 30 without since/until."
        ),
      includeConversions: z
        .boolean()
        .optional()
        .describe(
          "Add conversions, allConversions and conversionsValue for the period; defaults to false."
        ),
      includeRemoved: z
        .boolean()
        .optional()
        .describe("Also list removed actions when status is unset."),
      rowLimit: rowLimit(100, 500),
      since: day.optional(),
      status: conversionActionStatus.optional(),
      until: day.optional(),
    })
    .superRefine((input, context) => {
      const message =
        input.includeConversions !== true &&
        (input.days ?? input.since ?? input.until) !== undefined
          ? "days, since and until apply only with includeConversions"
          : rangeIssue(input, MAX_RANGE_DAYS);
      if (message) {
        context.addIssue({ code: "custom", message });
      }
    }),
  output: z.strictObject({
    allConversions: count.optional(),
    alwaysUseDefaultValue: z.boolean(),
    attributionModel: nullableText,
    category: text,
    clickThroughLookbackWindowDays: count.nullable(),
    conversions: count.optional(),
    conversionsValue: count.optional(),
    countingType: nullableText,
    dataDrivenModelStatus: nullableText,
    defaultCurrencyCode: nullableText,
    defaultValue: count.nullable(),
    googleAnalytics4Settings: z
      .strictObject({
        eventName: nullableText,
        propertyId: nullableText,
        propertyName: nullableText,
      })
      .nullable(),
    id: text,
    includeInConversionsMetric: z.boolean(),
    lastConversionDate: nullableText,
    lastReceivedRequestDateTime: nullableText,
    name: text,
    origin: text,
    primaryForGoal: z.boolean().nullable(),
    resourceName: text,
    sharedFromManager: z.boolean(),
    status: text,
    type: text,
    viewThroughLookbackWindowDays: count.nullable(),
  }),
  async report(client, input, customerId, limit) {
    const actions = await getConversionActions(client, {
      customerId,
      includeRemoved: input.includeRemoved,
      rowLimit: limit,
      status: input.status,
    });
    // The manager that owns a shared action is another customer: say only
    // that it is shared, never which manager.
    const rows = actions.map(
      ({ ownerCustomer, tagSnippets: _tagSnippets, ...action }) => ({
        ...action,
        sharedFromManager:
          ownerCustomer !== null && ownerCustomer !== `customers/${customerId}`,
      })
    );
    if (input.includeConversions !== true) {
      return rows;
    }
    const totals = z.array(conversionTotalsRow).parse(
      await getConversionsByAction(client, {
        customerId,
        level: "account",
        rowLimit: CONVERSION_TOTALS_CAP + 1,
        ...rangeOf(input),
      })
    );
    // More actions converted than the cap: an action outside it would read
    // as 0, so the read refuses rather than understate.
    if (totals.length > CONVERSION_TOTALS_CAP) {
      throw invalidInput(
        `More than ${CONVERSION_TOTALS_CAP} conversion actions converted in the period; read conversions with a shorter period.`
      );
    }
    const byAction = new Map(
      totals.map((total) => [total.conversionActionResourceName, total])
    );
    return rows.map((row) => {
      const total = byAction.get(row.resourceName);
      return {
        ...row,
        allConversions: total?.allConversions ?? 0,
        conversions: total?.conversions ?? 0,
        conversionsValue: total?.conversionsValue ?? 0,
      };
    });
  },
});

const recommendationType = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/u)
  .describe("A Google recommendation type, such as KEYWORD or SITELINK_ASSET.");
const impactMetrics = z.strictObject({
  clicks: count,
  conversions: count,
  cost: count,
  impressions: count,
});

/** Google's recommendations for the account, read-only. */
const getRecommendationsRead = reportRead({
  walkRows: true,
  checkRow: (input, customerId) => (row, providerRequestId) => {
    const recommendation = z
      .object({ recommendation: z.object({ resourceName: z.string() }) })
      .safeParse(row).data?.recommendation;
    if (
      !recommendation?.resourceName.startsWith(
        `customers/${customerId}/recommendations/`
      )
    ) {
      throw unverifiedTarget(providerRequestId);
    }
    if (input.campaignId !== undefined) {
      campaignCheck(customerId, input.campaignId)(row, providerRequestId);
    }
  },
  description:
    "Read Google's recommendations for the Project's account, by type, with each one's campaign, dismissed flag, base and potential impact metrics and type-specific details. Read-only: Loop never applies or dismisses a recommendation. Filter by campaignId or types. Defaults to 50 rows (maximum 100).",
  inputSchema: z.strictObject({
    campaignId: id.optional(),
    rowLimit: rowLimit(50, 100),
    types: z.array(recommendationType).min(1).max(20).optional(),
  }),
  output: z.strictObject({
    baseMetrics: impactMetrics,
    campaignId: nullableText,
    campaignResourceName: nullableText,
    dismissed: z.boolean().nullable(),
    potentialMetrics: impactMetrics,
    resourceName: text,
    type: text,
    typeSpecificPayload: z
      .strictObject({ field: text, message: record })
      .nullable(),
  }),
  report: (client, input, customerId, limit) =>
    getRecommendations(client, {
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      types: input.types,
    }),
});

const dailyLevel = z
  .enum(DAILY_PERFORMANCE_LEVELS)
  .describe(
    "One row per day for each campaign, ad group, ad, keyword or search term."
  );

const getDailyPerformanceRead = reportRead({
  walkRows: true,
  checkRow: (input, customerId) => campaignCheck(customerId, input.campaignId),
  description: `Read one row per day at the level asked for (campaign, adGroup, ad, keyword or searchTerm), oldest day first, with impressions, clicks, cost, conversions, conversion value and the account currency. Rows include every status, so a period's rows total the selected view's own figures; check status. The searchTerm level reads search_term_view, which leaves out Performance Max. When truncated is false, no rows were omitted because of rowLimit. Fields of another level are null. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: dateRange(
    { ...performanceShape, level: dailyLevel },
    reportDays,
    MAX_RANGE_DAYS
  ),
  output: z.strictObject({
    adGroupId: nullableText,
    adGroupName: nullableText,
    adId: nullableText,
    adName: nullableText,
    campaignId: text,
    campaignName: text,
    clicks: count,
    conversions: count,
    conversionsValue: count,
    cost: count,
    criterionId: nullableText,
    currencyCode: nullableText,
    date: text,
    impressions: count,
    keyword: nullableText,
    level: dailyLevel,
    matchType: nullableText,
    searchTerm: nullableText,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getDailyPerformance(client, {
      campaignId: input.campaignId,
      customerId,
      level: input.level,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

/** An ad group filter, checked as the customer's own before the read. */
const adGroupScope = {
  walkRows: true,
  childOf: (input: { adGroupId?: string }) =>
    input.adGroupId === undefined
      ? undefined
      : { id: input.adGroupId, kind: "adGroup" as const },
  checkRow:
    (input: { adGroupId?: string; campaignId?: string }, customerId: string) =>
    (row: GoogleAdsRow, providerRequestId?: string) => {
      campaignCheck(customerId, input.campaignId)(row, providerRequestId);
      childCheck(row, "adGroup", input.adGroupId, providerRequestId);
    },
};

const getAdPerformanceRead = reportRead({
  ...adGroupScope,
  description: `Read ad performance by ad, by impressions, with ad name, type and status, ad group and campaign, conversion value and the account currency, for ads that are not removed. ${PERFORMANCE_RANGE} ${PERFORMANCE_ROWS}`,
  inputSchema: dateRange(
    { ...performanceShape, adGroupId: id.optional() },
    reportDays,
    MAX_RANGE_DAYS
  ),
  output: z.strictObject({
    adGroupId: text,
    adGroupName: text,
    adId: text,
    adName: nullableText,
    adType: text,
    avgCpc: count,
    campaignId: text,
    campaignName: text,
    clicks: count,
    conversions: count,
    conversionsValue: count,
    cost: count,
    ctr: count,
    currencyCode: nullableText,
    impressions: count,
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getAdPerformance(client, {
      adGroupId: input.adGroupId,
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
      ...rangeOf(input),
    }),
});

const textAsset = z.strictObject({ pinnedField: nullableText, text });

const getAdInventoryRead = reportRead({
  ...adGroupScope,
  description:
    "List the Project's ads that are not removed, with final URLs and creative text: responsive search ad headlines, descriptions and paths; responsive display ad headlines, long headline and descriptions; expanded text ad fields; and the image ad URL. A creative a type does not use is null. Defaults to 50 rows (maximum 200).",
  inputSchema: z.strictObject({
    adGroupId: id.optional(),
    campaignId: id.optional(),
    rowLimit: rowLimit(50, 200),
  }),
  output: z.strictObject({
    adGroupId: text,
    adGroupName: text,
    adId: text,
    adName: nullableText,
    adType: text,
    campaignId: text,
    campaignName: text,
    channelType: text,
    expandedTextAd: z
      .strictObject({
        description: nullableText,
        headlinePart1: nullableText,
        headlinePart2: nullableText,
      })
      .nullable(),
    finalUrls: z.array(text),
    imageAd: z.strictObject({ imageUrl: nullableText }).nullable(),
    responsiveDisplayAd: z
      .strictObject({
        descriptions: z.array(text),
        headlines: z.array(text),
        longHeadline: nullableText,
      })
      .nullable(),
    responsiveSearchAd: z
      .strictObject({
        descriptions: z.array(textAsset),
        headlines: z.array(textAsset),
        path1: nullableText,
        path2: nullableText,
      })
      .nullable(),
    status: text,
  }),
  report: (client, input, customerId, limit) =>
    getAdInventory(client, {
      adGroupId: input.adGroupId,
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
    }),
});

const getKeywordInventoryRead = reportRead({
  ...adGroupScope,
  description:
    "List the Project's keywords that are not removed, in every channel, with text, match type, status, negative flag, approval status and system serving status. Rows include negative keywords: check negative. Defaults to 100 rows (maximum 1000).",
  inputSchema: z.strictObject({
    adGroupId: id.optional(),
    campaignId: id.optional(),
    rowLimit: rowLimit(100, 1000),
  }),
  output: z.strictObject({
    adGroupId: text,
    adGroupName: text,
    approvalStatus: text,
    campaignId: text,
    campaignName: text,
    channelType: text,
    criterionId: text,
    keyword: text,
    matchType: text,
    negative: z.boolean(),
    status: text,
    systemServingStatus: text,
  }),
  report: (client, input, customerId, limit) =>
    getKeywordInventory(client, {
      adGroupId: input.adGroupId,
      campaignId: input.campaignId,
      customerId,
      rowLimit: limit,
    }),
});

const changeEventInput = dateRange(
  {
    resourceTypes: z.array(changeEventResourceType).min(1).max(12).optional(),
    rowLimit: rowLimit(100),
  },
  z.union([z.literal(7), z.literal(14), z.literal(30)])
);

const getChangeEventsRead = reportRead({
  checkRow: (_input, customerId) => (row, providerRequestId) => {
    const event = z
      .object({ changeEvent: z.object({ resourceName: z.string() }) })
      .safeParse(row).data?.changeEvent;
    if (!event?.resourceName.startsWith(`customers/${customerId}/`)) {
      throw unverifiedTarget(providerRequestId);
    }
  },
  description:
    "Read the account's change history, newest first. Use days (7, 14 or 30; default 30) or since and until within the past 30 days. Defaults to 100 rows (maximum 100).",
  inputSchema: changeEventInput,
  output: z.strictObject({
    adGroupResourceName: nullableText,
    assetResourceName: nullableText,
    campaignResourceName: nullableText,
    changeDateTime: text,
    changedFields: z.array(text),
    changedResourceName: nullableText,
    clientType: text,
    newResource: record.nullable(),
    oldResource: record.nullable(),
    operation: text,
    resourceName: text,
    resourceType: text,
    userEmail: nullableText,
  }),
  report: (client, input, customerId, limit) =>
    getChangeEvents(client, {
      customerId,
      limit,
      resourceTypes: input.resourceTypes,
      ...rangeOf(input),
    }),
});

const statusFilters = {
  approvalStatuses: z.array(approvalStatus).min(1).max(6).optional(),
  reviewStatuses: z.array(reviewStatus).min(1).max(6).optional(),
};

const getAdPolicyDiagnosticsRead = reportRead({
  childOf: (input) =>
    input.adGroupId === undefined
      ? undefined
      : { id: input.adGroupId, kind: "adGroup" },
  checkRow: (input, customerId) => {
    const campaign = campaignCheck(customerId, input.campaignId);
    return (row, providerRequestId) => {
      campaign(row, providerRequestId);
      childCheck(row, "adGroup", input.adGroupId, providerRequestId);
    };
  },
  description:
    "Read ad policy approval and review status with policy topics, for ads that are not removed. Defaults to 100 rows (maximum 100).",
  inputSchema: z.strictObject({
    ...campaignShape,
    ...statusFilters,
    adGroupId: id.optional(),
  }),
  output: z.strictObject({
    adGroupId: nullableText,
    adGroupName: nullableText,
    adGroupResourceName: nullableText,
    adId: nullableText,
    adResourceName: nullableText,
    adStatus: text,
    adType: text,
    approvalStatus: text,
    campaignId: nullableText,
    campaignName: nullableText,
    campaignResourceName: nullableText,
    policyTopics,
    primaryStatus: text,
    primaryStatusReasons: z.array(text),
    resourceName: text,
    reviewStatus: text,
  }),
  report: (client, input, customerId, limit) =>
    getAdPolicyDiagnostics(client, {
      adGroupId: input.adGroupId,
      approvalStatuses: input.approvalStatuses,
      campaignId: input.campaignId,
      customerId,
      reviewStatuses: input.reviewStatuses,
      rowLimit: limit,
    }),
});

const getAssetPolicyDiagnosticsRead = reportRead({
  checkRow: (_input, customerId) => (row, providerRequestId) => {
    const asset = z
      .object({ asset: z.object({ id, resourceName: z.string() }) })
      .safeParse(row).data?.asset;
    if (asset?.resourceName !== `customers/${customerId}/assets/${asset?.id}`) {
      throw unverifiedTarget(providerRequestId);
    }
  },
  description:
    "Read asset policy approval and review status with policy topics. Defaults to 100 rows (maximum 100).",
  inputSchema: z.strictObject({ ...statusFilters, rowLimit: rowLimit(100) }),
  output: z.strictObject({
    approvalStatus: text,
    assetId: nullableText,
    assetName: nullableText,
    assetResourceName: text,
    assetSource: nullableText,
    assetType: text,
    policyTopics,
    reviewStatus: text,
  }),
  report: (client, input, customerId, limit) =>
    getAssetPolicyDiagnostics(client, {
      approvalStatuses: input.approvalStatuses,
      customerId,
      reviewStatuses: input.reviewStatuses,
      rowLimit: limit,
    }),
});

// Research. The keyword planner takes no GAQL; location and language are
// resolved to constants as the retired google_ads_research_run resolved them.
const keyword = z.string().trim().min(1).max(80);
const targeting = {
  language: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("A language name, code or constant ID; defaults to English."),
  location: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "A geo target name or constant ID; defaults to the United States."
    ),
};
// Google keeps a keyword to 10 words, as the Code Mode writes do.
const MAX_FORECAST_KEYWORD_WORDS = 10;
const forecastKeyword = z.strictObject({
  matchType: z.enum(["BROAD", "EXACT", "PHRASE"]).optional(),
  text: keyword.refine(
    (value) => value.split(/\s+/u).length <= MAX_FORECAST_KEYWORD_WORDS,
    `must have at most ${MAX_FORECAST_KEYWORD_WORDS} words`
  ),
});
const forecastMoney = z.number().nonnegative().max(1000);
// Google takes whole micros, and a spend must stay positive once converted.
const forecastSpend = z
  .number()
  .positive()
  .max(1_000_000)
  .refine(
    (value) => Math.round(value * 1_000_000) > 0,
    "must be at least one millionth of a unit"
  );
const forecastBidding = z.discriminatedUnion("type", [
  z.strictObject({
    dailyBudgetDollars: forecastSpend.optional(),
    maxCpcDollars: forecastMoney,
    type: z.literal("MANUAL_CPC"),
  }),
  z.strictObject({
    dailyTargetSpendDollars: forecastSpend,
    maxCpcCeilingDollars: forecastMoney.optional(),
    type: z.literal("MAXIMIZE_CLICKS"),
  }),
  z.strictObject({
    dailyTargetSpendDollars: forecastSpend,
    type: z.literal("MAXIMIZE_CONVERSIONS"),
  }),
]);
const cents = z.number().nullable();
const keywordMetrics = {
  avgCpcCents: cents,
  avgMonthlySearches: z.number().nullable(),
  competition: text,
  competitionIndex: z.number().nullable(),
  highBidCents: cents,
  keyword: text,
  lowBidCents: cents,
};

function researchRead<Input, Output>(spec: {
  description: string;
  inputSchema: z.ZodType<Input, unknown>;
  output: z.ZodType<Output>;
  /** Throws before a service request that names an unrequested target. */
  checkRequest?: (
    input: Input,
    customerId: string
  ) => (request: ServiceRequestInput) => void;
  /**
   * Throws when the normalized result names an unrequested target, with the
   * service response's request id.
   */
  checkOutput?: (
    input: Input,
    customerId: string,
    value: Output,
    providerRequestId?: string
  ) => void;
  /**
   * The one requested object, audited as objectId before the call and
   * carried as refusedObjectId on every failure.
   */
  targetOf?: (input: Input) => string | undefined;
  /** The requested id a refused search row answers for, if any. */
  refusedObjectOf?: (input: Input) => (row: GoogleAdsRow) => string | undefined;
  /** The object ids the result names, audited as returnedObjectIds. */
  returnedOf?: (value: Output) => string[];
  research: (
    client: GoogleAdsServiceClient,
    input: Input,
    customerId: string
  ) => Promise<unknown>;
}): GoogleReadMethod {
  return {
    description: spec.description,
    inputSchema: spec.inputSchema,
    // Research inputs are nested (ad groups, keywords, bidding), so a
    // refusal names the failed field and rule, as the writes do.
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    prepare(raw) {
      const input = spec.inputSchema.parse(raw);
      const objectId = spec.targetOf?.(input);
      const research = async (
        client: GoogleAdsServiceClient,
        accountId: string,
        signal: AbortSignal
      ) => {
        const customerId = normalizeCustomerId(accountId);
        const scoped = scopedClient(client, {
          checkRequest: spec.checkRequest?.(input, customerId),
          refusedObjectOf: spec.refusedObjectOf?.(input),
          customerId,
          signal,
        });
        const value = spec.output.parse(
          await spec
            .research(scoped.client, input, customerId)
            .catch((error: unknown) => {
              throw inputRefusal(error);
            })
        );
        spec.checkOutput?.(
          input,
          customerId,
          value,
          scoped.providerRequestId()
        );
        return {
          providerRequestId: scoped.providerRequestId(),
          returnedObjectIds: spec.returnedOf?.(value) ?? [],
          value,
        };
      };
      if (objectId === undefined) {
        return { run: research };
      }
      return {
        objectId,
        async run(client, accountId, signal) {
          try {
            return await research(client, accountId, signal);
          } catch (error) {
            throw refusedFor(error, objectId);
          }
        },
      };
    },
  };
}

/**
 * Marks a failure with the object it refused, so Loop's activity names that
 * object whatever the failure (see classifyGoogleCodeModeError).
 */
function refusedFor(error: unknown, objectId: string) {
  // A non-Error throw keeps the objectId recorded before the call. The first
  // mark wins: it names the narrowest refused object.
  if (error instanceof Error && !Object.hasOwn(error, "refusedObjectId")) {
    Object.defineProperty(error, "refusedObjectId", { value: objectId });
  }
  return error;
}

const rowsOf = <T extends z.ZodType>(row: T) =>
  z.array(row).transform((rows) => ({ rowCount: rows.length, rows }));

const getKeywordIdeasRead = researchRead({
  description:
    "Generate keyword ideas from up to 20 seed keywords, a URL, or both. Returns up to 100 ideas by default (maximum 100).",
  inputSchema: z
    .strictObject({
      ...targeting,
      keywords: z.array(keyword).min(1).max(20).optional(),
      rowLimit: z.int().min(1).max(100).default(100),
      url: z.url().optional(),
    })
    .refine((input) => Boolean(input.keywords?.length || input.url), {
      message: "keyword ideas require keywords, a URL, or both",
    }),
  output: rowsOf(
    z.strictObject({ ...keywordMetrics, closeVariants: z.array(text) })
  ),
  research: (client, input, customerId) =>
    getKeywordIdeas(client, {
      customerId,
      keywords: input.keywords,
      language: input.language,
      limit: input.rowLimit,
      location: input.location,
      url: input.url,
    }),
});

const getKeywordHistoricalMetricsRead = researchRead({
  description:
    "Read historical search volume, competition and bids for up to 20 keywords.",
  inputSchema: z.strictObject({
    ...targeting,
    keywords: z.array(keyword).min(1).max(20),
  }),
  output: rowsOf(
    z.strictObject({
      ...keywordMetrics,
      monthlyVolumes: z.array(
        z.strictObject({ month: count, searches: count, year: count })
      ),
    })
  ),
  research: (client, input, customerId) =>
    getKeywordHistoricalMetrics(client, {
      customerId,
      keywords: input.keywords,
      language: input.language,
      location: input.location,
    }),
});

const adGroupResource = (adGroupId: string, customerId: string) =>
  `customers/${customerId}/adGroups/${adGroupId}`;

const MAX_THEME_AD_GROUPS = 100;
const adGroupLookupRow = z.object({
  adGroup: z.object({ id, resourceName: z.string() }),
});

/**
 * Proves in one lookup that every requested ad group is the connected
 * customer's, before the themes request, and returns their resource names in
 * the requested order. An unknown, foreign or unrequested ad group is refused
 * with the lookup's request id, naming the first requested id it could not
 * confirm.
 */
async function ownAdGroups(
  client: GoogleAdsServiceClient,
  customerId: string,
  adGroupIds: readonly string[]
) {
  const { requestId, rows } = await client.search({
    customerId,
    query: `SELECT ad_group.id, ad_group.resource_name FROM ad_group WHERE ad_group.id IN (${adGroupIds.join(", ")}) LIMIT ${adGroupIds.length + 1}`,
  });
  const trace = requestId ?? undefined;
  const found = new Map<string, string>();
  for (const row of rows) {
    const adGroup = adGroupLookupRow.safeParse(row).data?.adGroup;
    if (
      !(adGroup && adGroupIds.includes(adGroup.id)) ||
      found.has(adGroup.id)
    ) {
      throw unverifiedTarget(trace);
    }
    found.set(adGroup.id, adGroup.resourceName);
  }
  return adGroupIds.map((adGroupId) => {
    const expected = adGroupResource(adGroupId, customerId);
    if (found.get(adGroupId) !== expected) {
      throw refusedFor(unverifiedTarget(trace), adGroupId);
    }
    return expected;
  });
}

/**
 * Themes name each ad group by resource. The service request must carry
 * exactly the requested ad groups of the connected customer, in order: a
 * request naming another customer's or an unrequested ad group, or dropping
 * one, is refused before the call.
 */
function themesRequestCheck(
  input: { adGroupIds: string[] },
  customerId: string
) {
  const expected = input.adGroupIds.map((adGroupId) =>
    adGroupResource(adGroupId, customerId)
  );
  return (request: ServiceRequestInput) => {
    const sent = z
      .object({ adGroups: z.array(z.string()) })
      .safeParse(request.body).data?.adGroups;
    if (
      sent?.length !== expected.length ||
      sent.some((resource, index) => resource !== expected[index])
    ) {
      throw unverifiedTarget();
    }
  };
}

/**
 * Normalized suggestions and unusable groups may name only the requested ad
 * groups and the connected customer's campaigns. Empty means none named.
 */
function themesOutputCheck(
  input: { adGroupIds: string[] },
  customerId: string,
  value: {
    suggestions: { suggestedAdGroup: string; suggestedCampaign: string }[];
    unusableAdGroups: { adGroup: string; campaign: string }[];
  },
  providerRequestId?: string
) {
  const adGroups = new Set(
    input.adGroupIds.map((adGroupId) => adGroupResource(adGroupId, customerId))
  );
  const ownCampaign = new RegExp(
    `^customers/${customerId}/campaigns/\\d+$`,
    "u"
  );
  const pairs = [
    ...value.suggestions.map((row) => [
      row.suggestedAdGroup,
      row.suggestedCampaign,
    ]),
    ...value.unusableAdGroups.map((row) => [row.adGroup, row.campaign]),
  ];
  for (const [named, campaign] of pairs) {
    if (
      (named && !adGroups.has(named)) ||
      (campaign && !ownCampaign.test(campaign))
    ) {
      throw unverifiedTarget(providerRequestId);
    }
  }
}

const AD_GROUP_ID = /\/adGroups\/(?<adGroupId>\d+)$/u;

/** The ad group ids that suggestions and unusable groups name, in order. */
function themesReturned(value: {
  suggestions: { suggestedAdGroup: string }[];
  unusableAdGroups: { adGroup: string }[];
}) {
  const ids = new Set<string>();
  for (const resource of [
    ...value.suggestions.map((row) => row.suggestedAdGroup),
    ...value.unusableAdGroups.map((row) => row.adGroup),
  ]) {
    const adGroupId = AD_GROUP_ID.exec(resource)?.groups?.adGroupId;
    if (adGroupId) {
      ids.add(adGroupId);
    }
  }
  return [...ids];
}

const getAdGroupThemesRead = researchRead({
  checkOutput: themesOutputCheck,
  checkRequest: themesRequestCheck,
  description: `Suggest how up to 20 keywords fit up to ${MAX_THEME_AD_GROUPS} of the Project's ad groups, by numeric adGroupIds.`,
  inputSchema: z.strictObject({
    adGroupIds: z
      .array(id)
      .min(1)
      .max(MAX_THEME_AD_GROUPS)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "adGroupIds must not repeat an id",
      }),
    keywords: z.array(keyword).min(1).max(20),
  }),
  output: z.strictObject({
    suggestions: z.array(
      z.strictObject({
        keywordText: text,
        suggestedAdGroup: text,
        suggestedCampaign: text,
        suggestedKeywordText: text,
        suggestedMatchType: text,
      })
    ),
    unusableAdGroups: z.array(
      z.strictObject({ adGroup: text, campaign: text })
    ),
  }),
  async research(client, input, customerId) {
    const adGroups = await ownAdGroups(client, customerId, input.adGroupIds);
    return getAdGroupThemes(client, {
      adGroups,
      customerId,
      keywords: input.keywords,
    });
  },
  refusedObjectOf: (input) => (row) => {
    const adGroupId = adGroupLookupRow.safeParse(row).data?.adGroup.id;
    return adGroupId && input.adGroupIds.includes(adGroupId)
      ? adGroupId
      : undefined;
  },
  returnedOf: themesReturned,
  // One requested ad group is the audited target; with several, a refusal
  // names the one it could not confirm.
  targetOf: (input) =>
    input.adGroupIds.length === 1 ? input.adGroupIds[0] : undefined,
});

const getKeywordForecastMetricsRead = researchRead({
  description:
    "Forecast clicks, cost, average CPC and (under MAXIMIZE_CONVERSIONS) conversions for a planned Search campaign of up to 20 ad groups, for one location and language. biddingStrategy is MANUAL_CPC (maxCpcDollars, optional dailyBudgetDollars), MAXIMIZE_CLICKS (dailyTargetSpendDollars, optional maxCpcCeilingDollars) or MAXIMIZE_CONVERSIONS (dailyTargetSpendDollars), in account currency units; campaignMaxCpcDollars alone is Manual CPC shorthand, and the default is Manual CPC at 1. Google Ads API v24 forecasts take no negatives, conversion rate, or keyword or ad group bids. The forecast period defaults to next Sunday through the following Saturday; startDate must be in the future. Forecasting never creates a campaign.",
  inputSchema: z
    .strictObject({
      ...targeting,
      adGroups: z
        .array(
          z.strictObject({
            keywords: z.array(forecastKeyword).min(1).max(200),
          })
        )
        .min(1)
        .max(20),
      biddingStrategy: forecastBidding.optional(),
      campaignMaxCpcDollars: forecastMoney.optional(),
      currencyCode: z.string().trim().length(3).optional(),
      endDate: day.optional(),
      startDate: day.optional(),
    })
    .refine(
      (input) =>
        (input.startDate === undefined) === (input.endDate === undefined),
      { message: "startDate and endDate must be provided together" }
    )
    .refine(
      (input) =>
        input.biddingStrategy === undefined ||
        input.campaignMaxCpcDollars === undefined,
      { message: "set biddingStrategy or campaignMaxCpcDollars, not both" }
    ),
  output: z.strictObject({
    averageCpaCents: cents,
    averageCpcCents: cents,
    clicks: z.number().nullable(),
    conversions: z.number().nullable(),
    costCents: cents,
  }),
  research: (client, input, customerId) =>
    getKeywordForecastMetrics(client, { ...input, customerId }),
});

/**
 * Reads that replace google_ads_report_run, google_ads_research_run and the
 * raw GAQL search (#3124).
 */
export const googleCodeModeReads = {
  getAdGroupPerformance: getAdGroupPerformanceRead,
  getAdGroupThemes: getAdGroupThemesRead,
  getAdInventory: getAdInventoryRead,
  getAdPerformance: getAdPerformanceRead,
  getAdPolicyDiagnostics: getAdPolicyDiagnosticsRead,
  getAssetPerformance: getAssetPerformanceRead,
  getAssetPolicyDiagnostics: getAssetPolicyDiagnosticsRead,
  getCampaignInventory,
  getCampaignPerformance: getCampaignPerformanceRead,
  getChangeEvents: getChangeEventsRead,
  getConversionActions: getConversionActionsRead,
  getDailyPerformance: getDailyPerformanceRead,
  getDevicePerformance: getDevicePerformanceRead,
  getGeographicPerformance: getGeographicPerformanceRead,
  getKeywordForecastMetrics: getKeywordForecastMetricsRead,
  getKeywordHistoricalMetrics: getKeywordHistoricalMetricsRead,
  getKeywordIdeas: getKeywordIdeasRead,
  getKeywordInventory: getKeywordInventoryRead,
  getKeywordPerformance: getKeywordPerformanceRead,
  getRecommendations: getRecommendationsRead,
  getSearchTerms: getSearchTermsRead,
  getVideoPerformance: getVideoPerformanceRead,
} as const satisfies Record<string, GoogleReadMethod>;
