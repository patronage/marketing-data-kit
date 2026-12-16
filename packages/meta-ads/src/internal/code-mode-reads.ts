import { z } from "zod";

import {
  invalidInput,
  namedInputMessage,
  RestrictedTargetError,
  unverifiedTarget,
} from "./code-mode-method.js";
import type { Method, MethodContext } from "./code-mode-method.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import {
  INSIGHT_BREAKDOWN_PRESETS,
  INSIGHT_FIELDS_BY_LEVEL,
} from "./meta-ads-client.js";
import type { MetaAdsClient } from "./meta-ads-client.js";
import { MetaAdsContractDriftError } from "./meta-ads-contract-drift-error.js";
import { MetaAdsRateLimitError } from "./meta-ads-rate-limit-error.js";

/**
 * Typed Code Mode reads that cover `meta_ads_report_run` and
 * `meta_ads_research_run` (#3122). Each takes the old operation's inputs and
 * bounds, makes the same Graph requests, and keeps its ownership checks:
 * a lead form must belong to the Project's Page, and an ad named for
 * targeting or previews must belong to the Project's ad account.
 */

const id = z.string().regex(/^[1-9]\d{0,31}$/u);
// The old tools' Graph id pattern, kept so both accept the same ids.
const graphId = z.string().regex(/^\d{1,32}$/u);
const resultLimit = z.int().min(1).max(100).optional();
const DEFAULT_LIMIT = 100;

const distinct = (values: readonly string[]) =>
  new Set(values).size === values.length;

const REDACTED_ACCOUNT_IDENTIFIER = "[redacted-account-identifier]";
const ACCOUNT_KEYS = new Set([
  "account_id",
  "account_name",
  "ad_account_id",
  "adAccountId",
]);

/** Drops account keys and any value that names the connected account. */
function withoutAccountIdentifiers(value: unknown, accountId: string): unknown {
  const identifiers = new Set([accountId, `act_${accountId}`]);
  function redact(entry: unknown): unknown {
    if (
      (typeof entry === "string" || typeof entry === "number") &&
      identifiers.has(String(entry))
    ) {
      return REDACTED_ACCOUNT_IDENTIFIER;
    }
    if (Array.isArray(entry)) {
      return entry.map(redact);
    }
    if (entry && typeof entry === "object") {
      return Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).flatMap(
          ([key, nested]) =>
            ACCOUNT_KEYS.has(key) ? [] : [[key, redact(nested)]]
        )
      );
    }
    return entry;
  }
  return redact(value);
}

const numericInsightFields = new Set([
  "clicks",
  "cost_per_inline_link_click",
  "cost_per_inline_post_engagement",
  "cpc",
  "cpm",
  "cpp",
  "ctr",
  "frequency",
  "impressions",
  "inline_link_click_ctr",
  "inline_link_clicks",
  "inline_post_engagement",
  "reach",
  "spend",
  "unique_clicks",
  "unique_ctr",
]);

function numericValue(value: unknown): unknown {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/u.test(value)) {
    return value;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : value;
}

/** Metric strings as numbers, as the old report returns them. */
function normalizeInsightRow(row: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(row).map(([key, entry]) => {
      if (numericInsightFields.has(key)) {
        return [key, numericValue(entry)];
      }
      if (Array.isArray(entry)) {
        return [
          key,
          entry.map((item) =>
            item && typeof item === "object" && !Array.isArray(item)
              ? {
                  ...(item as Record<string, unknown>),
                  value: numericValue((item as Record<string, unknown>).value),
                }
              : item
          ),
        ];
      }
      return [key, entry];
    })
  );
}

const metric = z.string().regex(/^\d{1,20}(?:\.\d{1,8})?$/u);
const basicInsight = z.object({
  ad_id: id.optional(),
  adset_id: id.optional(),
  campaign_id: id,
  date_start: z.iso.date().optional(),
  date_stop: z.iso.date().optional(),
  clicks: metric.optional(),
  impressions: metric.optional(),
  spend: metric.optional(),
});

const entityId = {
  campaign: "campaign_id",
  adset: "adset_id",
  ad: "ad_id",
} as const;

/** Meta keeps insights for 37 months, so no wider range returns data. */
const INSIGHTS_RANGE_MONTHS = 37;
const DAY_MS = 86_400_000;

/**
 * The last day a range starting on since may end: the day before the same
 * day 37 months later, or before the target month's last day when that
 * month is shorter. 2023-11-01 may run to 2026-11-30; 2023-01-31 to
 * 2026-02-27.
 */
function lastInsightsDay(since: string) {
  const start = new Date(`${since}T00:00:00Z`);
  const months = start.getUTCMonth() + INSIGHTS_RANGE_MONTHS;
  const year = start.getUTCFullYear() + Math.floor(months / 12);
  const month = months % 12;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const end = Date.UTC(year, month, Math.min(start.getUTCDate(), daysInMonth));
  return new Date(end - DAY_MS).toISOString().slice(0, 10);
}

const isoDate = z.iso.date();

function withinInsightsRange(since: string, until: string) {
  // A malformed date fails its own field check, with its path; month
  // arithmetic on it would throw.
  if (!(isoDate.safeParse(since).success && isoDate.safeParse(until).success)) {
    return true;
  }
  return since <= until && until <= lastInsightsDay(since);
}

const insightsInput = z
  .strictObject({
    adId: id.optional(),
    adSetId: id.optional(),
    campaignId: id.optional(),
    level: z.enum(["campaign", "adset", "ad"]),
    time_increment: z.literal(1).optional(),
    metrics: z.enum(["basic", "full"]).optional(),
    breakdown: z
      .enum([
        "action",
        "age",
        "age-gender",
        "device",
        "gender",
        "placement",
        "platform",
        "region",
      ])
      .optional(),
    actionAttributionWindows: z
      .array(
        z.enum([
          "1d_click",
          "1d_view",
          "7d_click",
          "7d_view",
          "28d_click",
          "28d_view",
          "dda",
          "default",
        ])
      )
      .min(1)
      .max(8)
      .optional(),
    since: isoDate,
    until: isoDate,
  })
  .refine(({ since, until }) => withinInsightsRange(since, until), {
    path: ["until"],
    message: `must be on or after since, within ${INSIGHTS_RANGE_MONTHS} months`,
  })
  .refine(
    (args) =>
      args.metrics === "full" ||
      !(args.breakdown || args.actionAttributionWindows),
    {
      path: ["metrics"],
      message: 'must be "full" with breakdown or actionAttributionWindows',
    }
  );

type InsightsArgs = z.output<typeof insightsInput>;

/** The request fields: the basic three, or the old report's full set. */
function insightFields(args: InsightsArgs) {
  if (args.metrics === "full") {
    // account_id binds every row to the connected account.
    return ["account_id", INSIGHT_FIELDS_BY_LEVEL[args.level]].join(",");
  }
  return [
    "account_id",
    "campaign_id",
    "clicks",
    "impressions",
    "spend",
    ...(args.level === "campaign" ? [] : ["adset_id"]),
    ...(args.level === "ad" ? ["ad_id"] : []),
    ...(args.time_increment ? ["date_start", "date_stop"] : []),
  ].join(",");
}

/**
 * The report's projection: the level's metric set, the breakdown keys and
 * the dates, so a field Meta adds that no one asked for never passes.
 */
function insightProjection(args: InsightsArgs) {
  const preset = args.breakdown
    ? INSIGHT_BREAKDOWN_PRESETS[args.breakdown]
    : undefined;
  return new Set([
    ...INSIGHT_FIELDS_BY_LEVEL[args.level].split(","),
    ...(preset?.breakdowns ?? []),
    "date_start",
    "date_stop",
  ]);
}

/** Refuses a row of another account, object, filter or day. */
function checkInsightRow(
  row: Record<string, unknown>,
  args: InsightsArgs,
  accountId: string
) {
  const objectId = row[entityId[args.level]];
  if (
    row.account_id !== accountId ||
    typeof objectId !== "string" ||
    !objectId ||
    (args.campaignId && row.campaign_id !== args.campaignId) ||
    (args.level !== "campaign" &&
      (!row.adset_id || (args.adSetId && row.adset_id !== args.adSetId))) ||
    (args.level === "ad" && args.adId && row.ad_id !== args.adId) ||
    (args.time_increment &&
      (typeof row.date_start !== "string" ||
        row.date_start !== row.date_stop ||
        row.date_start < args.since ||
        row.date_start > args.until))
  ) {
    throw new RestrictedTargetError();
  }
  return objectId;
}

const getInsights: Method = {
  description: `Read campaign, ad set or ad insights for up to ${INSIGHTS_RANGE_MONTHS} months (Meta's retention). metrics "basic" (the default) returns clicks, impressions and spend as Meta's strings. metrics "full" returns the meta_ads_report_run metric set for the level (reach, CTR, CPC, CPM, frequency, actions, video and ranking fields) as numbers, and accepts breakdown and actionAttributionWindows. Set time_increment to 1 for daily rows. Loop follows Meta's pages up to 5000 rows; check truncated.`,
  inputSchema: insightsInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "read",
  prepare: (client: MetaAdsClient, input: unknown, accountId: string) => {
    const args = insightsInput.parse(input);
    return Promise.resolve({
      run: async () => {
        let providerRequestId: string | undefined;
        const { breakdown, metrics: _metrics, ...filters } = args;
        const { rows, limit, truncated } = await client.getInsights({
          includePagination: true,
          onProviderRequestId: (requestId) => {
            providerRequestId ??= requestId;
          },
          ...filters,
          breakdownPreset: breakdown,
          fields: insightFields(args),
        });
        const ids = new Set<string>();
        const selected = insightProjection(args);
        const value = rows.map((row) => {
          const entry = row as Record<string, unknown>;
          ids.add(checkInsightRow(entry, args, accountId));
          if (args.metrics !== "full") {
            return basicInsight.parse(entry);
          }
          const projected = Object.fromEntries(
            Object.entries(entry).filter(([key]) => selected.has(key))
          );
          return withoutAccountIdentifiers(
            normalizeInsightRow(projected),
            accountId
          );
        });
        return {
          providerRequestId,
          returnedObjectIds: [...ids],
          success: true,
          value: { rows: value, rowCount: value.length, limit, truncated },
        };
      },
    });
  },
};

/**
 * Reads at most `limit` items: the client stops once it holds them, without
 * following Meta's continuation, and reports whether Meta holds more.
 */
async function boundedRead<T>(
  limit: number,
  read: (bounds: {
    maxResults: number;
    onTruncated: () => void;
    pageSize: number;
  }) => Promise<T[]>
) {
  let truncated = false;
  const items = await read({
    maxResults: limit,
    onTruncated: () => {
      truncated = true;
    },
    pageSize: limit,
  });
  return { items: items.slice(0, limit), limit, truncated };
}

const activityInput = z
  .strictObject({
    category: z.string().trim().min(1).max(128).optional(),
    limit: resultLimit,
    since: z.iso.date().optional(),
    until: z.iso.date().optional(),
  })
  .refine(({ since, until }) => !(since && until) || since <= until, {
    path: ["until"],
    message: "must be on or after since",
  });

const listAdAccountActivities: Method = {
  description:
    "Read the ad account's activity log, newest first: who changed what and when (event_type, object_id, object_name, actor_name, extra_data). Filter by category and since/until dates. Returns at most limit rows (100 by default and at most); check truncated.",
  inputSchema: activityInput,
  invalidInputMessage: namedInputMessage,
  rwClass: "read",
  prepare: (
    client: MetaAdsClient,
    input: unknown,
    accountId: string,
    _pageId?: string,
    context?: MethodContext
  ) => {
    const args = activityInput.parse(input);
    const limit = args.limit ?? DEFAULT_LIMIT;
    return Promise.resolve({
      run: async () => {
        const page = await boundedRead(limit, (bounds) =>
          client.listAdAccountActivities({
            ...bounds,
            businessId: context?.businessId,
            category: args.category,
            since: args.since,
            until: args.until,
          })
        );
        const rows = withoutAccountIdentifiers(page.items, accountId);
        return {
          success: true,
          value: {
            rows,
            rowCount: page.items.length,
            limit,
            truncated: page.truncated,
          },
        };
      },
    });
  },
};

/**
 * The lead form questions a caller may read. Meta's standard question keys
 * only: a custom question's key is free text the form author chose.
 * https://developers.facebook.com/docs/marketing-api/guides/lead-ads/create
 */
const META_LEAD_FIELDS = [
  "city",
  "company_name",
  "country",
  "date_of_birth",
  "email",
  "first_name",
  "full_name",
  "gender",
  "job_title",
  "last_name",
  "marital_status",
  "military_status",
  "phone_number",
  "post_code",
  "province",
  "relationship_status",
  "state",
  "street_address",
  "work_email",
  "work_phone_number",
  "zip_code",
] as const;

/**
 * Meta's error text can repeat what a lead submitted. A refused lead read
 * keeps Meta's codes and trace, and replaces its text with a fixed message.
 */
function withoutLeadText(error: unknown): unknown {
  if (!(error instanceof MetaAdsApiError)) {
    return error;
  }
  const safe = new MetaAdsApiError({
    code: error.code,
    error_subcode: error.errorSubcode,
    fbtrace_id: error.fbtraceId,
    message: "Meta refused the lead read.",
    type: error.type,
  });
  safe.refusedObjectId = error.refusedObjectId;
  return safe;
}

const STANDARD_LEAD_FIELDS = new Set<string>(META_LEAD_FIELDS);
const MAX_LEAD_FIELDS = 30;
/**
 * A question key's shape: Meta's standard keys and the custom keys its
 * forms return are lowercase identifiers, so a phone number, ZIP or email
 * pasted into fields fails here, before any request or record.
 */
const LEAD_FIELD = /^[a-z][a-z0-9_]{0,63}$/u;
const UNKNOWN_LEAD_FIELD = "is not a standard key or a question on this form";

const leadsInput = z.strictObject({
  formId: graphId,
  // A standard key, or a custom question's key that Loop checks against
  // the form's own questions before reading any lead.
  fields: z
    .array(z.string().regex(LEAD_FIELD))
    .min(1)
    .max(MAX_LEAD_FIELDS)
    .refine(distinct, "must not repeat a field"),
  createdAfterUnix: z.int().nonnegative().optional(),
  limit: resultLimit,
});

const getLeads: Method = {
  description: `Read lead form submissions for a form on the Project's own Meta Page. Name each answer to return in fields: a standard key (${META_LEAD_FIELDS.join(", ")}) or the key of a custom question on that form, each a lowercase identifier; there is no all-fields default. Each row keeps id, created_time, ad_id and form_id, and field_data holds only the named answers. Loop first confirms with Meta that the Project's Page owns the form, refusing with page_not_configured or target_unverified, and refuses a custom key the form does not ask with invalid_input, naming only its index, before reading leads. Activity records the form, the confirmed field names and the row count, never an answer. Returns at most limit rows (100 by default and at most); check truncated.`,
  inputSchema: leadsInput,
  // A script could pass an answer as a key; never name an unknown one.
  invalidInputMessage: (error) =>
    namedInputMessage(error, { nameUnknownKeys: false }),
  rwClass: "read",
  prepare: async (
    client: MetaAdsClient,
    input: unknown,
    _accountId: string,
    pageId?: string,
    context?: MethodContext
  ) => {
    const args = leadsInput.parse(input);
    // A standard name is recorded at once; a custom one only once the
    // form's questions confirm it, so a value a script passes as a name
    // never reaches the activity detail.
    const standard = args.fields.filter((field) =>
      STANDARD_LEAD_FIELDS.has(field)
    );
    if (standard.length > 0) {
      context?.audit?.({ leadFields: standard.join(",") });
    }
    // The token may reach other Pages' forms. A Project with no Page, or a
    // failed lookup, reads no leads.
    if (!pageId) {
      throw new RestrictedTargetError("page_not_configured");
    }
    const form = await client
      .getLeadFormPage({ formId: args.formId })
      .catch(() => null);
    if (form?.id !== args.formId || form.page.id !== pageId) {
      throw new RestrictedTargetError();
    }
    // Only a custom key needs the form's questions; a standard key reads
    // exactly what the report reads.
    const custom = args.fields.filter(
      (field) => !STANDARD_LEAD_FIELDS.has(field)
    );
    if (custom.length > 0) {
      const questions = await client
        .getLeadFormQuestions({ formId: args.formId })
        .catch(() => null);
      if (questions?.id !== args.formId) {
        throw new RestrictedTargetError();
      }
      const asked = new Set(questions.questionKeys);
      // Name the failing positions only, never the caller's text.
      const unknown = args.fields.flatMap((field, index) =>
        STANDARD_LEAD_FIELDS.has(field) || asked.has(field)
          ? []
          : [`fields[${index}]`]
      );
      if (unknown.length > 0) {
        throw invalidInput(`${unknown.join(", ")}: ${UNKNOWN_LEAD_FIELD}`);
      }
      context?.audit?.({ leadFields: args.fields.join(",") });
    }
    const limit = args.limit ?? DEFAULT_LIMIT;
    const wanted = new Set<string>(args.fields);
    return {
      objectId: args.formId,
      run: async () => {
        // The client stops once it holds limit leads and reports truncated
        // from Meta's continuation, so it never reads answers it discards.
        const page = await boundedRead(limit, (bounds) =>
          client.getLeads({
            ...bounds,
            createdAfterUnix: args.createdAfterUnix,
            formId: args.formId,
          })
        ).catch((error: unknown) => {
          throw withoutLeadText(error);
        });
        const rows = page.items.map((lead) => {
          if (lead.form_id !== args.formId) {
            throw new RestrictedTargetError();
          }
          return {
            id: lead.id,
            created_time: lead.created_time,
            ...(lead.ad_id === undefined ? {} : { ad_id: lead.ad_id }),
            form_id: lead.form_id,
            field_data: lead.field_data
              .filter((answer) => wanted.has(answer.name))
              .map((answer) => ({
                name: answer.name,
                values: [...answer.values],
              })),
          };
        });
        return {
          audit: { leadRowCount: rows.length, leadTruncated: page.truncated },
          success: true,
          value: {
            rows,
            rowCount: rows.length,
            limit,
            truncated: page.truncated,
          },
        };
      },
    };
  },
};

const adLibraryInput = z.strictObject({
  activeOnly: z.boolean().optional(),
  category: z.string().trim().min(1).max(64).optional(),
  count: z.int().min(1).max(100).optional(),
  country: z.string().trim().length(2).optional(),
  pageId: graphId.optional(),
  platform: z.enum(["ALL", "FACEBOOK", "INSTAGRAM"]).optional(),
  query: z.string().trim().min(1).max(200),
});

/** A research read whose result needs no ownership check. */
function research<T extends z.ZodType>(
  description: string,
  inputSchema: T,
  read: (client: MetaAdsClient, args: z.output<T>) => Promise<unknown>
): Method {
  return {
    description,
    inputSchema,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    prepare: (client: MetaAdsClient, input: unknown, accountId: string) => {
      const args = inputSchema.parse(input);
      return Promise.resolve({
        run: async () => ({
          success: true,
          value: withoutAccountIdentifiers(await read(client, args), accountId),
        }),
      });
    },
  };
}

const searchAdLibrary = research(
  "Search Meta's public Ad Library by query (count 20 by default, at most 100; country US by default). Returns the matching ads' public fields, such as page_name, ad_creative_bodies, ad_snapshot_url, spend and impressions ranges.",
  adLibraryInput,
  async (client, args) => {
    const rows = await client.searchAdLibrary(args);
    return { rows, rowCount: rows.length };
  }
);

const getAdvertiserSummary = research(
  "Summarize an advertiser from Meta's public Ad Library: total and active ads, platforms, spend range and latest ad, over up to count matching ads (50 by default, at most 100).",
  adLibraryInput,
  (client, args) => client.getAdvertiserSummary(args)
);

const metaTargeting = z.strictObject({
  age_max: z.int().min(13).max(65).optional(),
  age_min: z.int().min(13).max(65).optional(),
  custom_audiences: z
    .array(z.strictObject({ id: graphId }))
    .max(50)
    .optional(),
  device_platforms: z
    .array(z.enum(["desktop", "mobile"]))
    .max(2)
    .optional(),
  excluded_custom_audiences: z
    .array(z.strictObject({ id: graphId }))
    .max(50)
    .optional(),
  facebook_positions: z
    .array(z.string().trim().min(1).max(64))
    .max(20)
    .optional(),
  genders: z
    .array(z.union([z.literal(0), z.literal(1), z.literal(2)]))
    .max(3)
    .optional(),
  geo_locations: z.strictObject({
    cities: z
      .array(
        z.strictObject({
          distance_unit: z.string().trim().min(1).max(16).optional(),
          key: z.string().trim().min(1).max(64),
          radius: z.number().positive().max(1000).optional(),
        })
      )
      .max(100)
      .optional(),
    countries: z.array(z.string().trim().length(2)).max(50).optional(),
    regions: z
      .array(z.strictObject({ key: z.string().trim().min(1).max(64) }))
      .max(100)
      .optional(),
    zips: z
      .array(z.strictObject({ key: z.string().trim().min(1).max(64) }))
      .max(100)
      .optional(),
  }),
  instagram_positions: z
    .array(z.string().trim().min(1).max(64))
    .max(20)
    .optional(),
  locales: z.array(z.int().positive()).max(50).optional(),
  publisher_platforms: z
    .array(z.string().trim().min(1).max(64))
    .max(10)
    .optional(),
  targeting_automation: z
    .strictObject({ advantage_audience: z.union([z.literal(0), z.literal(1)]) })
    .optional(),
});

const reachEstimateInput = z.strictObject({
  billingEvent: z.enum(["IMPRESSIONS", "LINK_CLICKS", "THRUPLAY"]).optional(),
  optimizationGoal: z
    .enum([
      "APP_INSTALLS",
      "CONVERSIONS",
      "IMPRESSIONS",
      "LANDING_PAGE_VIEWS",
      "LEAD_GENERATION",
      "LINK_CLICKS",
      "POST_ENGAGEMENT",
      "REACH",
      "THRUPLAY",
      "VALUE",
    ])
    .optional(),
  targeting: metaTargeting,
});

const getAdSetReachEstimate = research(
  "Estimate the audience size of a targeting spec in this ad account. billingEvent defaults to IMPRESSIONS and optimizationGoal to POST_ENGAGEMENT. Sends no write and creates nothing.",
  reachEstimateInput,
  (client, args) => client.getAdSetReachEstimate(args)
);

/**
 * The token may reach other ad accounts, so an ad is read only after Meta
 * confirms it is in the Project's own account. A failed lookup reads nothing.
 */
async function checkAdInAccount(
  client: MetaAdsClient,
  adId: string,
  accountId: string
) {
  let ad: Awaited<ReturnType<MetaAdsClient["getAd"]>>;
  try {
    ad = await client.getAd({ adId });
  } catch (error) {
    // The client refuses an ad of another account as a readback that does
    // not match the request, with Meta's trace.
    if (error instanceof MetaAdsContractDriftError) {
      throw unverifiedTarget("ad_not_in_account", error.providerRequestId);
    }
    throw unverifiedTarget(
      "ad_read_refused",
      error instanceof MetaAdsApiError ? error.fbtraceId : undefined
    );
  }
  if (
    !accountId ||
    ad.id !== adId ||
    ad.account_id.replace(/^(?:act_)+/u, "") !== accountId
  ) {
    throw unverifiedTarget("ad_not_in_account");
  }
}

/** A research read of one ad, after its account check. */
function adResearch<T extends z.ZodType<{ adId: string }>>(
  description: string,
  inputSchema: T,
  read: (client: MetaAdsClient, args: z.output<T>) => Promise<unknown>
): Method {
  return {
    description,
    inputSchema,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    prepare: async (
      client: MetaAdsClient,
      input: unknown,
      accountId: string
    ) => {
      const args = inputSchema.parse(input);
      await checkAdInAccount(client, args.adId, accountId);
      return {
        objectId: args.adId,
        run: async () => ({
          success: true,
          value: withoutAccountIdentifiers(await read(client, args), accountId),
        }),
      };
    },
  };
}

const listAdTargetingSentenceLines = adResearch(
  'Explain an ad\'s targeting in Meta\'s own sentences (location, age, placements): each row is one line, with content (such as "Age:") and children (such as ["18 - 65+"]). Loop first confirms the ad is in the Project\'s ad account and refuses with target_unverified otherwise. Returns at most limit lines (100 by default and at most); check truncated.',
  z.strictObject({ adId: graphId, limit: resultLimit }),
  async (client, args) => {
    const limit = args.limit ?? DEFAULT_LIMIT;
    // Meta answers with one object holding every line, so Loop bounds the
    // lines it returns rather than Meta's page size.
    const page = await boundedRead(limit, ({ maxResults, onTruncated }) =>
      client.listAdTargetingSentenceLines({
        adId: args.adId,
        maxResults,
        onTruncated,
      })
    );
    return {
      rows: page.items,
      rowCount: page.items.length,
      limit,
      truncated: page.truncated,
    };
  }
);

const getAdPreviews = adResearch(
  "Render an ad's preview for one adFormat, such as DESKTOP_FEED_STANDARD or MOBILE_FEED_STANDARD. Each row's body is Meta's preview iframe HTML. Loop first confirms the ad is in the Project's ad account and refuses with target_unverified otherwise.",
  z.strictObject({
    adFormat: z.string().trim().min(1).max(128),
    adId: graphId,
    height: z.int().min(1).max(4000).optional(),
    locale: z.string().trim().min(2).max(32).optional(),
    width: z.int().min(1).max(4000).optional(),
  }),
  async (client, args) => {
    const rows = await client.getAdPreviews(args);
    return { rows, rowCount: rows.length };
  }
);

/** Rows a list asks Meta for per page (the client's fixed size), and the most it returns. */
const LIST_PAGE_SIZE = 100;
const LIST_ROW_CAP = 500;

const listedStatus = z.string().regex(/^[A-Z_]{1,64}$/u);
const listedBudget = z
  .string()
  .regex(/^\d{1,20}$/u)
  .optional();
const listedRow = z.object({
  account_id: z.string(),
  adset_id: id.optional(),
  campaign_id: id.optional(),
  daily_budget: listedBudget,
  effective_status: listedStatus,
  id,
  lifetime_budget: listedBudget,
  name: z.string().max(1024),
  status: listedStatus,
});

type ListParent =
  | { kind: "campaign"; id: string }
  | { kind: "adSet"; id: string };

const PARENT_REFUSALS = {
  adSet: {
    notInAccount: "ad_set_not_in_account",
    readRefused: "ad_set_read_refused",
  },
  campaign: {
    notInAccount: "campaign_not_in_account",
    readRefused: "campaign_read_refused",
  },
} as const;

/**
 * The token may reach other ad accounts, so a campaign's or ad set's
 * children are listed only after Meta confirms the parent is in the
 * Project's own account. A refused lookup lists nothing. A rate limit keeps
 * Meta's own refusal.
 */
async function checkParentInAccount(
  client: MetaAdsClient,
  parent: ListParent,
  accountId: string
) {
  const refusals = PARENT_REFUSALS[parent.kind];
  let read: { account_id: string; id: string };
  try {
    read =
      parent.kind === "campaign"
        ? await client.getCampaign({ campaignId: parent.id })
        : await client.getAdSet({ adSetId: parent.id });
  } catch (error) {
    // The client refuses an object of another account as a readback that
    // does not match the request, with Meta's trace.
    if (error instanceof MetaAdsContractDriftError) {
      throw unverifiedTarget(refusals.notInAccount, error.providerRequestId);
    }
    if (error instanceof MetaAdsRateLimitError) {
      throw error;
    }
    if (error instanceof MetaAdsApiError) {
      throw unverifiedTarget(refusals.readRefused, error.fbtraceId);
    }
    throw error;
  }
  if (
    !accountId ||
    read.id !== parent.id ||
    read.account_id.replace(/^(?:act_)+/u, "") !== accountId
  ) {
    throw unverifiedTarget(refusals.notInAccount);
  }
}

/**
 * One listed row as Code Mode returns it, once its shape, account and parent
 * are confirmed. A row in another shape refuses with unexpected_response,
 * and one of another account or parent with listed_object_out_of_scope,
 * each with the trace of the page that carried it.
 */
function listedView(
  entry: unknown,
  accountId: string,
  parent: ListParent | undefined,
  budgets: boolean,
  pageTrace: string | undefined
) {
  const row = listedRow.safeParse(entry);
  if (!row.success) {
    throw unverifiedTarget("unexpected_response", pageTrace);
  }
  const {
    account_id: account,
    adset_id: adSetId,
    campaign_id: campaignId,
    daily_budget: dailyBudget,
    effective_status: effectiveStatus,
    lifetime_budget: lifetimeBudget,
    name,
    status,
  } = row.data;
  const parentId = parent?.kind === "campaign" ? campaignId : adSetId;
  if (
    account.replace(/^(?:act_)+/u, "") !== accountId ||
    (parent && parentId !== parent.id)
  ) {
    throw unverifiedTarget("listed_object_out_of_scope", pageTrace);
  }
  return {
    id: row.data.id,
    name,
    status,
    effective_status: effectiveStatus,
    ...(budgets && dailyBudget !== undefined
      ? { daily_budget: dailyBudget }
      : {}),
    ...(budgets && lifetimeBudget !== undefined
      ? { lifetime_budget: lifetimeBudget }
      : {}),
  };
}

type ListBounds = NonNullable<Parameters<MetaAdsClient["listCampaigns"]>[0]>;

/**
 * A list of the account's campaigns, or of one owned parent's children:
 * every status except DELETED, a fixed page size, and at most LIST_ROW_CAP
 * rows, with truncated when Meta holds more. Each row must name the
 * Project's account and the requested parent, or the read refuses.
 */
function accountList<T extends z.ZodType>(spec: {
  description: string;
  inputSchema: T;
  parent?: (args: z.output<T>) => ListParent;
  list: (
    client: MetaAdsClient,
    args: z.output<T>,
    bounds: ListBounds
  ) => ReturnType<MetaAdsClient["listCampaigns"]>;
  budgets: boolean;
}): Method {
  return {
    description: spec.description,
    inputSchema: spec.inputSchema,
    invalidInputMessage: namedInputMessage,
    rwClass: "read",
    // Budgets stay in Meta's minor units, so no currency lookup is needed.
    usesCurrency: false,
    prepare: async (
      client: MetaAdsClient,
      input: unknown,
      accountId: string
    ) => {
      const args = spec.inputSchema.parse(input);
      const parent = spec.parent?.(args);
      if (parent) {
        await checkParentInAccount(client, parent, accountId);
      }
      return {
        ...(parent ? { objectId: parent.id } : {}),
        run: async () => {
          let truncated = false;
          let providerRequestId: string | undefined;
          const rows: ReturnType<typeof listedView>[] = [];
          await spec.list(client, args, {
            maxResults: LIST_ROW_CAP,
            onRequestId: (trace) => {
              providerRequestId = trace;
            },
            // Each page is checked before the next is asked for, so a
            // refusal carries the trace of the page that failed.
            onPage: (page, pageTrace) => {
              for (const entry of page) {
                rows.push(
                  listedView(entry, accountId, parent, spec.budgets, pageTrace)
                );
              }
            },
            onTruncated: () => {
              truncated = true;
            },
          });
          const listed = rows.slice(0, LIST_ROW_CAP);
          return {
            providerRequestId,
            success: true,
            value: {
              rows: withoutAccountIdentifiers(listed, accountId),
              rowCount: listed.length,
              limit: LIST_ROW_CAP,
              truncated: truncated || rows.length > LIST_ROW_CAP,
            },
          };
        },
      };
    },
  };
}

const LIST_ROWS_GUIDANCE = `Lists every status except DELETED: paused, archived and in-review objects are included, deleted ones are not. Returns at most ${LIST_ROW_CAP} rows, ${LIST_PAGE_SIZE} per Meta page; check truncated. Loop checks each page before asking for the next and refuses with target_unverified (unexpected_response, or listed_object_out_of_scope for a row of another account or parent).`;

const listCampaigns = accountList({
  description: `List the Project ad account's campaigns, to find one by name or status without knowing its id: each row has id, name, status, effective_status and, when the campaign carries the budget, daily_budget or lifetime_budget in Meta minor units. ${LIST_ROWS_GUIDANCE}`,
  inputSchema: z.strictObject({}).optional(),
  list: (client, _args, bounds) => client.listCampaigns(bounds),
  budgets: true,
});

const listAdSets = accountList({
  description: `List a campaign's ad sets: each row has id, name, status, effective_status and, when the ad set carries the budget, daily_budget or lifetime_budget in Meta minor units. Loop first confirms the campaign is in the Project's ad account and refuses with target_unverified (campaign_not_in_account or campaign_read_refused) before listing. ${LIST_ROWS_GUIDANCE}`,
  inputSchema: z.strictObject({ campaignId: id }),
  parent: ({ campaignId }) => ({ kind: "campaign", id: campaignId }),
  list: (client, { campaignId }, bounds) =>
    client.listAdSets({ ...bounds, campaignId }),
  budgets: true,
});

const listAds = accountList({
  description: `List an ad set's ads: each row has id, name, status and effective_status. Loop first confirms the ad set is in the Project's ad account and refuses with target_unverified (ad_set_not_in_account or ad_set_read_refused) before listing. ${LIST_ROWS_GUIDANCE}`,
  inputSchema: z.strictObject({ adSetId: id }),
  parent: ({ adSetId }) => ({ kind: "adSet", id: adSetId }),
  list: (client, { adSetId }, bounds) => client.listAds({ ...bounds, adSetId }),
  budgets: false,
});

export const metaCodeModeReads: Readonly<
  Record<
    | "getInsights"
    | "getAdPreviews"
    | "getAdSetReachEstimate"
    | "getAdvertiserSummary"
    | "getLeads"
    | "listAdAccountActivities"
    | "listAdTargetingSentenceLines"
    | "listAdSets"
    | "listAds"
    | "listCampaigns"
    | "searchAdLibrary",
    Method
  >
> = {
  getInsights,
  getAdPreviews,
  getAdSetReachEstimate,
  getAdvertiserSummary,
  getLeads,
  listAdAccountActivities,
  listAdTargetingSentenceLines,
  listCampaigns,
  listAdSets,
  listAds,
  searchAdLibrary,
};
