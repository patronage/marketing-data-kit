import {
  computedSpendEffect,
  createAdActionPlan,
  editPatchProblems,
  highestBid,
  inertSpendEffect,
  prepareAdsFor,
  prepareSpecFor,
  reconcileAdActionSteps,
  refuse,
  resolveSchedule,
  runAdActionSteps,
  spendEffectsEqual,
  unprovable,
} from "@patronage/ad-connector-contract";
import type {
  AccountSpend,
  AdAction,
  AdActionPlan,
  AdActionReceipt,
  AdActionStatus,
  AdActionStepDefinition,
  AddAdsInput,
  AdConnectorManifest,
  AdObjectRef,
  AdSpec,
  BidEffect,
  CampaignSpec,
  ClassifiedFailure,
  EditInput,
  ExecuteInput,
  ExtensionValidator,
  GeoTarget,
  GoverningSpend,
  Money,
  PlanContext,
  Schedule,
  SpecProblem,
  SpecRefusal,
  SpendEffect,
  TargetInput,
  TurnOnInput,
} from "@patronage/ad-connector-contract";
import {
  moneyFromMicros,
  moneyToMicros,
} from "@patronage/ad-connector-contract/money";
import { trackAdLink } from "@patronage/ad-connector-contract/tracking";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";

import { normalizeCustomerId } from "./core/index.js";
import type {
  BriefBiddingStrategy,
  CampaignBrief,
  DeployCampaignInput,
} from "./deploy/types.js";
import { GoogleAdsRequestError } from "./rest/index.js";
import type { GoogleAdsClient } from "./rest/index.js";
import { runDeployCampaignLifecycle } from "./workflows/deploy-campaign.js";

export const GOOGLE_ADS_CONNECTOR_ID = "google_ads";
type Id = typeof GOOGLE_ADS_CONNECTOR_ID;

/** What every Google Ads action runs with. */
export interface GoogleAdConnectorClient {
  readonly api: GoogleAdsClient;
}

interface Keyword {
  readonly match: "broad" | "exact" | "phrase";
  readonly text: string;
}

interface GroupExtension {
  readonly keywords: readonly Keyword[];
  readonly negativeKeywords?: readonly Keyword[];
}

interface DraftNative {
  readonly input: DeployCampaignInput;
  readonly schedule: Schedule;
}

interface MutateNative {
  readonly customerId: string;
  readonly operations: readonly unknown[];
  readonly recheck?: RecheckSpec;
}

interface RecheckSpec {
  readonly campaignId: string;
  readonly change?: {
    readonly bid?: Money;
    readonly daily?: Money;
    readonly groupId?: string;
  };
  readonly on?: boolean;
  readonly refs?: readonly AdObjectRef[];
}

const OBJECTIVES: Readonly<
  Record<CampaignSpec["objective"], string | { readonly unsupported: string }>
> = {
  awareness: {
    unsupported:
      "Search campaigns serve people who search; awareness needs Display or Video, which this connector does not build.",
  },
  conversions: "SEARCH",
  engagement: { unsupported: "Search campaigns have no engagement objective." },
  leads: "SEARCH",
  traffic: "SEARCH",
};

/** Google geo target constants for ISO countries. Only verified ids are listed. */
const COUNTRY_GEO: Readonly<Record<string, string>> = {
  CA: "2124",
  US: "2840",
};
const LANGUAGES = new Set(["de", "en", "es", "fr", "ja", "ko", "pt", "zh"]);
const MATCH_TYPES = {
  broad: "BROAD",
  exact: "EXACT",
  phrase: "PHRASE",
} as const;
const MAX_CPC_MICROS = 1_000_000_000;

const linkTracking = {
  defaults: { medium: "cpc", source: "google" },
  field: "finalUrlSuffix",
  mechanism: "native",
} as const;

function problem(
  path: readonly (number | string)[],
  message: string
): SpecProblem {
  return { message, path };
}

function keywordProblems(
  value: unknown,
  path: readonly (number | string)[],
  required: boolean
): SpecProblem[] {
  if (value === undefined && !required) {
    return [];
  }
  if (!Array.isArray(value) || (required && value.length === 0)) {
    return [
      problem(
        path,
        required
          ? "A Search ad group needs at least one keyword."
          : "Keywords must be a list."
      ),
    ];
  }
  return value.flatMap((keyword, index) => {
    const entry = keyword as Partial<Keyword> | null;
    const valid =
      typeof entry?.text === "string" &&
      entry.text.trim() !== "" &&
      entry.text.length <= 80 &&
      entry.match !== undefined &&
      entry.match in MATCH_TYPES;
    return valid
      ? []
      : [
          problem(
            [...path, index],
            'A keyword is { text, match: "broad" | "phrase" | "exact" }, at most 80 characters.'
          ),
        ];
  });
}

const validateGroupExtension: ExtensionValidator = (value, path) => {
  if (typeof value !== "object" || value === null) {
    return [problem(path, "Google needs { keywords } on every group.")];
  }
  const entry = value as Record<string, unknown>;
  return [
    ...keywordProblems(entry.keywords, [...path, "keywords"], true),
    ...keywordProblems(
      entry.negativeKeywords,
      [...path, "negativeKeywords"],
      false
    ),
    ...Object.keys(entry).flatMap((key) =>
      key === "keywords" || key === "negativeKeywords"
        ? []
        : [
            problem(
              [...path, key],
              `Google takes no group extension named ${key}.`
            ),
          ]
    ),
  ];
};

export function classifyGoogleAdsFailure(error: unknown): ClassifiedFailure {
  const detail = error instanceof Error ? error.message : String(error);
  if (error instanceof GoogleAdsRequestError) {
    const requestId = error.requestId
      ? { providerRequestId: error.requestId }
      : {};
    if (error.status === 401) {
      return {
        detail,
        kind: "authentication",
        outcome: "failed",
        ...requestId,
      };
    }
    if (error.status === 403) {
      return { detail, kind: "permission", outcome: "failed", ...requestId };
    }
    if (error.status === 429) {
      return { detail, kind: "rate_limit", outcome: "failed", ...requestId };
    }
    if (error.status >= 500) {
      return { detail, kind: "provider", outcome: "ambiguous", ...requestId };
    }
    return { detail, kind: "validation", outcome: "failed", ...requestId };
  }
  const network =
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      /fetch failed|network|socket|timed? ?out/iu.test(error.message));
  return {
    detail,
    kind: "provider",
    outcome: network ? "ambiguous" : "failed",
  };
}

function geoProblems(
  targets: readonly GeoTarget[],
  key: string
): SpecProblem[] {
  return targets.flatMap((target, index) => {
    if (target.kind === "country" && COUNTRY_GEO[target.code] === undefined) {
      return [
        problem(
          ["audience", "locations", key, index],
          `Google's geo target for ${target.code} is not mapped yet; give it as a native location.`
        ),
      ];
    }
    if (target.kind === "region") {
      return [
        problem(
          ["audience", "locations", key, index],
          "Regions are not mapped to Google geo targets yet; give one as a native location."
        ),
      ];
    }
    return [];
  });
}

function geoIds(targets: readonly GeoTarget[]): string[] {
  return targets.flatMap((target) => {
    if (target.kind === "country") {
      return COUNTRY_GEO[target.code] ? [COUNTRY_GEO[target.code] ?? ""] : [];
    }
    return target.kind === "native" ? [target.id] : [];
  });
}

function groupExtension(group: {
  readonly extensions?: Readonly<Record<string, unknown>>;
}): GroupExtension {
  return (
    (group.extensions?.[GOOGLE_ADS_CONNECTOR_ID] as
      | GroupExtension
      | undefined) ?? { keywords: [] }
  );
}

/** Whole cents, as the brief's max_cpc. */
function cents(money: Money): number {
  return moneyToMicros(money) / 1_000_000;
}

function bidding(spec: CampaignSpec): {
  found: SpecProblem[];
  maxCpc?: number;
  strategy: BriefBiddingStrategy;
} {
  const { bid } = spec;
  const found: SpecProblem[] = [];
  if (spec.groups.some((group) => group.bid !== undefined)) {
    found.push(
      problem(
        ["groups"],
        "Google bids here at the campaign level; group bids are not supported yet."
      )
    );
  }
  if (bid.kind === "automatic") {
    return {
      found,
      strategy:
        spec.objective === "traffic"
          ? "maximize-clicks"
          : "maximize-conversions",
    };
  }
  if (spec.objective !== "traffic") {
    found.push(
      problem(
        ["bid"],
        "A capped or manual bid on Google sets a cost per click, which this connector uses only for traffic."
      )
    );
  }
  const bidMicros = moneyToMicros(bid.max);
  if (bidMicros % 10_000 !== 0 || bidMicros > MAX_CPC_MICROS) {
    found.push(
      problem(
        ["bid", "max"],
        "Google's bid here is a whole number of cents up to 1,000."
      )
    );
  }
  return {
    found,
    maxCpc: cents(bid.max),
    strategy: bid.kind === "capped" ? "maximize-clicks" : "manual-cpc",
  };
}

function suffixFor(
  spec: Pick<CampaignSpec, "name" | "tracking">,
  ad: AdSpec,
  groupName: string,
  context: PlanContext<GoogleAdConnectorClient>
): { finalUrl: string; nativeQuery?: string } {
  return trackAdLink({
    ad,
    campaign: spec,
    group: { name: groupName },
    mechanism: linkTracking,
    ...(context.tracking ? { policy: context.tracking } : {}),
  });
}

// Google amounts are micros with no currency code, so the spec's currency
// must be the account's before any amount is converted.
async function planDraft(
  spec: CampaignSpec,
  context: PlanContext<GoogleAdConnectorClient>
): Promise<AdActionPlan<DraftNative> | SpecRefusal> {
  const [customer] = await rows(
    context.client.api,
    normalizeCustomerId(context.account),
    "SELECT customer.currency_code FROM customer"
  );
  const currency = field(customer ?? {}, "customer", "currencyCode");
  if (typeof currency !== "string") {
    return refuse(GOOGLE_ADS_CONNECTOR_ID, [
      problem(["currency"], "Google Ads did not return the account currency."),
    ]);
  }
  return planDraftIn(spec, context, currency);
}

function planDraftIn(
  spec: CampaignSpec,
  context: PlanContext<GoogleAdConnectorClient>,
  accountCurrency: string
): Promise<AdActionPlan<DraftNative> | SpecRefusal> {
  const prepared = prepareSpecFor(googleAdsManifest, spec, accountCurrency);
  if ("problems" in prepared) {
    return Promise.resolve(refuse(GOOGLE_ADS_CONNECTOR_ID, prepared.problems));
  }
  const { found, maxCpc, strategy } = bidding(spec);
  const { audience } = spec;
  found.push(...geoProblems(audience.locations.include, "include"));
  if ((audience.locations.exclude ?? []).length > 0) {
    found.push(
      problem(
        ["audience", "locations", "exclude"],
        "Excluded locations are not supported yet on Google."
      )
    );
  }
  if (spec.groups.some((group) => group.audience !== undefined)) {
    found.push(
      problem(
        ["groups"],
        "Google targets locations on the campaign; group audiences are not supported."
      )
    );
  }
  const languages = audience.languages ?? ["en"];
  if (languages.length !== 1 || !LANGUAGES.has(languages[0] ?? "")) {
    found.push(
      problem(
        ["audience", "languages"],
        `Google drafts here target one language, one of ${[...LANGUAGES].join(", ")}.`
      )
    );
  }
  if (spec.schedule.end === undefined) {
    found.push(
      problem(
        ["schedule", "end"],
        "Google campaigns here need an end date; open-ended campaigns are not supported yet."
      )
    );
  }
  if (found.length > 0 || !spec.budget) {
    return Promise.resolve(refuse(GOOGLE_ADS_CONNECTOR_ID, found));
  }
  const links: { ad: string; url: string }[] = [];
  const brief: CampaignBrief = {
    ad_groups: spec.groups.map((group) => {
      const extension = groupExtension(group);
      return {
        ads: group.ads.map((ad) => {
          const tracked = suffixFor(spec, ad, group.name, context);
          links.push({ ad: ad.id, url: tracked.finalUrl });
          return {
            descriptions: ad.text.bodies.slice(
              0,
              googleAdsManifest.creatives.text.bodies.max
            ),
            final_url: ad.destination.url,
            ...(tracked.nativeQuery
              ? { final_url_suffix: tracked.nativeQuery }
              : {}),
            headlines: ad.text.headlines.slice(
              0,
              googleAdsManifest.creatives.text.headlines.max
            ),
          };
        }),
        keywords: extension.keywords.map(({ match, text }) => ({
          match_type: MATCH_TYPES[match],
          text,
        })),
        name: group.name,
        negative_keywords: (extension.negativeKeywords ?? []).map(
          ({ match, text }) => ({ match_type: MATCH_TYPES[match], text })
        ),
        theme: group.name,
      };
    }),
    campaign_negative_keywords: [],
    extensions: { callouts: [], sitelinks: [], structured_snippets: [] },
    frontmatter: {
      bidding: strategy,
      budget_daily: moneyToMicros(spec.budget.amount) / 1_000_000,
      campaign_name: spec.name,
      campaign_type: "SEARCH",
      client: context.account,
      // Filled from the schedule when the plan runs; never fingerprinted resolved.
      end_date: "",
      geographic_targets: geoIds(audience.locations.include),
      language: languages[0] ?? "en",
      ...(maxCpc === undefined ? {} : { max_cpc: maxCpc }),
      start_date: "",
      tracking: false,
    },
    objective: spec.objective,
  };
  const imageAds = spec.groups.some((group) =>
    group.ads.some((ad) => ad.creative.kind !== "text")
  );
  return createAdActionPlan({
    account: context.account,
    action: "draft",
    authorization: "connection",
    connector: GOOGLE_ADS_CONNECTOR_ID,
    effect: inertSpendEffect(),
    native: {
      input: {
        adGroupStatus: "PAUSED",
        brief,
        customerId: normalizeCustomerId(context.account),
        status: "PAUSED",
      },
      schedule: spec.schedule,
    },
    review: {
      links,
      notes: [
        ...(imageAds
          ? ["Search ads are text only; Google does not use the images."]
          : []),
        ...(strategy === "maximize-clicks" && maxCpc !== undefined
          ? [
              `Maximize Clicks with a ${maxCpc} ${spec.currency} cost-per-click ceiling.`,
            ]
          : []),
      ],
      objects: [
        { level: "campaign", name: spec.name, state: "paused" },
        ...spec.groups.flatMap((group) => [
          {
            level: "group" as const,
            name: group.name,
            state: "paused" as const,
          },
          ...group.ads.map((ad) => ({
            level: "ad" as const,
            name: ad.name,
            state: "paused" as const,
          })),
        ]),
      ],
      omittedText: prepared.omittedText.map(
        ({ ad, field: omittedField, text }) => ({
          ad,
          field: omittedField,
          text,
        })
      ),
      summary: `Create the Search campaign "${spec.name}" with ${spec.groups.length} ad group(s), all paused.`,
    },
  });
}

const STATUS_OF: Readonly<
  Record<ConnectorMutationReceipt["status"], AdActionStatus>
> = {
  ambiguous: "ambiguous",
  failed: "failed",
  planned: "pending",
  succeeded: "succeeded",
  validated: "pending",
};

function wrap(
  plan: AdActionPlan,
  operationId: string,
  native: ConnectorMutationReceipt,
  resolved?: { end?: string; start?: string }
): AdActionReceipt {
  return {
    native,
    operationId,
    operationKind: plan.action,
    planFingerprint: plan.fingerprint,
    provider: GOOGLE_ADS_CONNECTOR_ID,
    ...(resolved ? { resolvedSchedule: resolved } : {}),
    status: STATUS_OF[native.status],
    steps: native.steps.map((step) => ({
      attempted: step.attempted,
      key: step.key,
      status: step.status,
      ...(step.failureDetail ? { failureDetail: step.failureDetail } : {}),
      ...(step.providerRequestId
        ? { providerRequestId: step.providerRequestId }
        : {}),
      ...(step.providerResourceIds?.[0]
        ? { providerResourceId: step.providerResourceIds[0] }
        : {}),
    })),
  };
}

function assertSameIdentity(
  plan: AdActionPlan,
  operationId: string,
  receipt: AdActionReceipt | undefined
): void {
  if (
    receipt &&
    (receipt.planFingerprint !== plan.fingerprint ||
      receipt.operationId !== operationId ||
      receipt.operationKind !== plan.action ||
      receipt.provider !== plan.connector)
  ) {
    throw new Error(
      "The resume receipt belongs to another operation, plan or connector."
    );
  }
}

function datedInput(
  native: DraftNative,
  now: Date,
  resolved?: { end?: string; start?: string }
): { input: DeployCampaignInput; resolved: { end?: string; start?: string } } {
  const schedule = resolved ?? resolveSchedule(native.schedule, now);
  const start = schedule.start ?? now.toISOString().slice(0, 10);
  const frontmatter = {
    ...native.input.brief.frontmatter,
    end_date: schedule.end ?? "",
    start_date: start,
  };
  return {
    input: { ...native.input, brief: { ...native.input.brief, frontmatter } },
    resolved: { ...schedule, start },
  };
}

const draft: AdAction<GoogleAdConnectorClient, CampaignSpec, DraftNative> = {
  execute: async (plan, input) => {
    assertSameIdentity(plan, input.operationId, input.resumeReceipt);
    const { input: deploy, resolved } = datedInput(
      plan.native,
      input.now ?? new Date(),
      input.resumeReceipt?.resolvedSchedule
    );
    const result = await runDeployCampaignLifecycle(input.client.api, deploy, {
      operationId: input.operationId,
      ...(input.resumeReceipt?.native
        ? {
            resumeReceipt: input.resumeReceipt
              .native as ConnectorMutationReceipt,
          }
        : {}),
      targetStage: "executed",
    });
    return wrap(plan, input.operationId, result.receipt, resolved);
  },
  plan: planDraft,
  validate: async (plan, client) => {
    const { input } = datedInput(plan.native, new Date());
    const result = await runDeployCampaignLifecycle(client.api, input, {
      operationId: "validate",
      targetStage: "provider-validated",
    });
    const step = result.receipt.steps.find(
      ({ key }) => key === "provider-validation"
    );
    return {
      ...(step?.failureDetail ? { detail: step.failureDetail } : {}),
      ...(step?.providerRequestId
        ? { providerRequestId: step.providerRequestId }
        : {}),
      status: result.receipt.status === "validated" ? "valid" : "invalid",
    };
  },
};

// Reading what governs spend under one Search campaign.

interface TreeModel {
  bid: BidEffect;
  budgetResource?: string;
  campaign: { id: string; name: string; on: boolean };
  currency: string;
  daily?: Money;
  ends: boolean;
  groups: {
    ads: { id: string; on: boolean }[];
    bid?: Money;
    id: string;
    name: string;
    on: boolean;
  }[];
  manual: boolean;
}

type Row = Record<string, Record<string, unknown> | undefined>;

const ENABLED = "ENABLED";

function field(row: Row, entity: string, key: string): unknown {
  return row[entity]?.[key];
}

function micros(value: unknown, currency: string): Money | undefined {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    value === "0" ||
    value === 0
  ) {
    return undefined;
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new TypeError("Google Ads returned an unreadable amount.");
  }
  return moneyFromMicros(number, currency);
}

async function rows(
  api: GoogleAdsClient,
  customerId: string,
  query: string
): Promise<Row[]> {
  const found: Row[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- pages follow the cursor in order.
    const result = await api.search({
      customerId,
      query,
      ...(pageToken ? { pageToken } : {}),
    });
    found.push(...(result.rows as unknown as Row[]));
    pageToken = result.nextPageToken;
    if (!pageToken) {
      return found;
    }
  }
  throw new Error("Google Ads search did not end.");
}

const NUMERIC = /^\d+$/u;

function isBudgetResource(value: unknown, customerId: string): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const [root, owner, kind, id, extra] = value.split("/");
  return (
    root === "customers" &&
    owner === customerId &&
    NUMERIC.test(customerId) &&
    kind === "campaignBudgets" &&
    NUMERIC.test(id ?? "") &&
    extra === undefined
  );
}

async function readModel(
  api: GoogleAdsClient,
  customerId: string,
  campaignId: string
): Promise<TreeModel | { reason: string }> {
  if (!NUMERIC.test(campaignId)) {
    return { reason: `${campaignId} is not a Google Ads campaign id.` };
  }
  const [customer, campaigns, groups, ads] = await Promise.all([
    rows(api, customerId, "SELECT customer.currency_code FROM customer"),
    rows(
      api,
      customerId,
      `SELECT campaign.id, campaign.name, campaign.status, campaign.end_date_time, campaign.bidding_strategy_type, campaign.target_spend.cpc_bid_ceiling_micros, campaign.campaign_budget, campaign_budget.amount_micros, campaign_budget.total_amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${campaignId}`
    ),
    rows(
      api,
      customerId,
      `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.cpc_bid_micros FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED'`
    ),
    rows(
      api,
      customerId,
      `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status != 'REMOVED'`
    ),
  ]);
  const [customerRow] = customer;
  const [campaign] = campaigns;
  const currency = field(customerRow ?? {}, "customer", "currencyCode");
  if (typeof currency !== "string" || !campaign) {
    return {
      reason: "Google Ads did not return the campaign or the account currency.",
    };
  }
  if (
    field(campaign, "campaignBudget", "explicitlyShared") === true ||
    micros(field(campaign, "campaignBudget", "totalAmountMicros"), currency)
  ) {
    return {
      reason:
        "The campaign uses a shared or total budget, which this connector does not model yet.",
    };
  }
  const strategy = field(campaign, "campaign", "biddingStrategyType");
  const manual = strategy === "MANUAL_CPC";
  const ceiling = micros(
    (
      field(campaign, "campaign", "targetSpend") as
        | Record<string, unknown>
        | undefined
    )?.cpcBidCeilingMicros,
    currency
  );
  const daily = micros(
    field(campaign, "campaignBudget", "amountMicros"),
    currency
  );
  const budgetResource = field(campaign, "campaign", "campaignBudget");
  return {
    bid: ceiling
      ? { kind: "capped", max: ceiling, per: "click" }
      : { kind: manual ? "none" : "automatic" },
    ...(typeof budgetResource === "string" ? { budgetResource } : {}),
    campaign: {
      id: campaignId,
      name: String(field(campaign, "campaign", "name") ?? campaignId),
      on: field(campaign, "campaign", "status") === ENABLED,
    },
    currency,
    ...(daily ? { daily } : {}),
    ends:
      typeof field(campaign, "campaign", "endDateTime") === "string" &&
      !String(field(campaign, "campaign", "endDateTime")).startsWith(
        "2037-12-30"
      ),
    groups: groups.map((row) => {
      const id = String(field(row, "adGroup", "id") ?? "");
      const bid = manual
        ? micros(field(row, "adGroup", "cpcBidMicros"), currency)
        : undefined;
      return {
        ads: ads.flatMap((ad) =>
          String(field(ad, "adGroup", "id")) === id
            ? [
                {
                  id: `${id}~${String((field(ad, "adGroupAd", "ad") as Record<string, unknown> | undefined)?.id ?? "")}`,
                  on: field(ad, "adGroupAd", "status") === ENABLED,
                },
              ]
            : []
        ),
        ...(bid ? { bid } : {}),
        id,
        name: String(field(row, "adGroup", "name") ?? id),
        on: field(row, "adGroup", "status") === ENABLED,
      };
    }),
    manual,
  };
}

function governing(model: TreeModel): GoverningSpend {
  const delivering = model.campaign.on
    ? model.groups.filter((group) => group.on && group.ads.some((ad) => ad.on))
    : [];
  if (delivering.length === 0) {
    return { bid: { kind: "none" }, budget: null };
  }
  let bid: BidEffect = model.manual ? { kind: "none" } : model.bid;
  if (model.manual) {
    for (const group of delivering) {
      bid = highestBid(
        bid,
        group.bid
          ? { kind: "capped", max: group.bid, per: "click" }
          : { kind: "none" }
      );
    }
  }
  return {
    bid,
    budget: model.daily
      ? {
          daily: model.daily,
          ...(model.ends ? {} : { uncappedTotal: true as const }),
        }
      : null,
  };
}

function withChange(model: TreeModel, spec: RecheckSpec): TreeModel {
  const on = new Set(
    (spec.refs ?? []).map(({ id, level }) => `${level}:${id}`)
  );
  const turn = (
    level: AdObjectRef["level"],
    id: string,
    current: boolean
  ): boolean => (on.has(`${level}:${id}`) ? spec.on === true : current);
  const { change } = spec;
  return {
    ...model,
    bid:
      change?.bid && !change.groupId && model.bid.kind === "capped"
        ? { ...model.bid, max: change.bid }
        : model.bid,
    campaign: {
      ...model.campaign,
      on: turn("campaign", model.campaign.id, model.campaign.on),
    },
    ...(change?.daily ? { daily: change.daily } : {}),
    groups: model.groups.map((group) => ({
      ...group,
      ads: group.ads.map((ad) => ({ ...ad, on: turn("ad", ad.id, ad.on) })),
      ...(change?.bid && change.groupId === group.id
        ? { bid: change.bid }
        : {}),
      on: turn("group", group.id, group.on),
    })),
  };
}

function isOn(model: TreeModel, ref: AdObjectRef): boolean {
  if (ref.level === "campaign") {
    return model.campaign.on;
  }
  if (ref.level === "group") {
    return model.groups.some((group) => group.id === ref.id && group.on);
  }
  return model.groups.some((group) =>
    group.ads.some((ad) => ad.id === ref.id && ad.on)
  );
}

function effectFor(model: TreeModel, spec: RecheckSpec): SpendEffect {
  const turnsOn = spec.on
    ? (spec.refs ?? []).filter((ref) => !isOn(model, ref))
    : [];
  return computedSpendEffect(
    governing(model),
    governing(withChange(model, spec)),
    turnsOn
  );
}

async function campaignOf(
  api: GoogleAdsClient,
  customerId: string,
  target: AdObjectRef
): Promise<string | undefined> {
  if (target.level === "campaign") {
    return target.id;
  }
  const groupId =
    target.level === "group" ? target.id : target.id.split("~")[0];
  if (!(groupId && NUMERIC.test(groupId))) {
    return undefined;
  }
  const found = await rows(
    api,
    customerId,
    `SELECT campaign.id FROM ad_group WHERE ad_group.id = ${groupId}`
  );
  const id = field(found[0] ?? {}, "campaign", "id");
  return id === undefined ? undefined : String(id);
}

function resourceOf(customerId: string, ref: AdObjectRef): string {
  if (ref.level === "campaign") {
    return `customers/${customerId}/campaigns/${ref.id}`;
  }
  if (ref.level === "group") {
    return `customers/${customerId}/adGroups/${ref.id}`;
  }
  return `customers/${customerId}/adGroupAds/${ref.id}`;
}

const OPERATION_KEYS = {
  ad: "adGroupAdOperation",
  campaign: "campaignOperation",
  group: "adGroupOperation",
} as const;

const STATUS_WORDS = {
  pause: { state: "paused", status: "PAUSED", verb: "Pause" },
  remove: { state: "removed", status: "REMOVED", verb: "Remove" },
  turnOn: { state: "on", status: "ENABLED", verb: "Turn on" },
} as const;

function statusOperation(
  customerId: string,
  ref: AdObjectRef,
  status: "ENABLED" | "PAUSED" | "REMOVED"
): unknown {
  const resourceName = resourceOf(customerId, ref);
  const key = OPERATION_KEYS[ref.level];
  return status === "REMOVED"
    ? { [key]: { remove: resourceName } }
    : { [key]: { update: { resourceName, status }, updateMask: "status" } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The spend effect captures amounts, but a different budget can cost the same.
function budgetMatches(
  native: MutateNative,
  attached: string | undefined
): boolean {
  if (!Array.isArray(native.operations)) {
    return false;
  }
  const budgets = native.operations
    .filter(isRecord)
    .filter((operation) => "campaignBudgetOperation" in operation);
  if (!native.recheck?.change?.daily) {
    return budgets.length === 0;
  }
  const operation = budgets[0]?.campaignBudgetOperation;
  return (
    budgets.length === 1 &&
    isRecord(operation) &&
    isRecord(operation.update) &&
    isBudgetResource(attached, native.customerId) &&
    operation.update.resourceName === attached
  );
}

async function recheckEffect(
  client: GoogleAdConnectorClient,
  native: MutateNative,
  fallback: SpendEffect
): Promise<SpendEffect> {
  const { recheck } = native;
  const model = recheck
    ? await readModel(client.api, native.customerId, recheck.campaignId)
    : undefined;
  if (model && "reason" in model) {
    return unprovable(model.reason);
  }
  if (!budgetMatches(native, model?.budgetResource)) {
    return unprovable(
      "The campaign budget could not be confirmed. Plan again."
    );
  }
  return model && recheck ? effectFor(model, recheck) : fallback;
}

function mutateStep(
  native: MutateNative,
  action: string
): AdActionStepDefinition<GoogleAdConnectorClient> {
  return {
    key: `mutate:${action}`,
    run: async ({ api }) => {
      const result = await api.mutate({
        customerId: native.customerId,
        operations: [...native.operations],
        partialFailure: false,
        validateOnly: false,
      });
      return result.requestId ? { providerRequestId: result.requestId } : {};
    },
  };
}

function runMutate(
  plan: AdActionPlan<MutateNative>,
  input: ExecuteInput<GoogleAdConnectorClient>,
  withRecheck: boolean
): Promise<AdActionReceipt> {
  return runAdActionSteps({
    classifyFailure: classifyGoogleAdsFailure,
    execute: input,
    plan,
    ...(withRecheck
      ? { recheck: () => recheckEffect(input.client, plan.native, plan.effect) }
      : {}),
    steps: [mutateStep(plan.native, plan.action)],
  });
}

async function validateMutate(
  plan: AdActionPlan<MutateNative>,
  client: GoogleAdConnectorClient
): Promise<{
  detail?: string;
  providerRequestId?: string;
  status: "invalid" | "stale" | "valid";
}> {
  if (plan.action === "turnOn" || plan.action === "edit") {
    const current = await recheckEffect(client, plan.native, plan.effect);
    if (!spendEffectsEqual(plan.effect, current)) {
      return {
        detail: "The spend effect changed since the plan.",
        status: "stale",
      };
    }
  }
  try {
    const result = await client.api.mutate({
      customerId: plan.native.customerId,
      operations: [...plan.native.operations],
      partialFailure: false,
      validateOnly: true,
    });
    return {
      ...(result.requestId ? { providerRequestId: result.requestId } : {}),
      status: "valid",
    };
  } catch (error) {
    return {
      detail: error instanceof Error ? error.message : String(error),
      status: "invalid",
    };
  }
}

function touched(
  model: TreeModel,
  target: AdObjectRef,
  tree: boolean
): AdObjectRef[] {
  if (!tree || target.level === "ad") {
    return [target];
  }
  const groups =
    target.level === "group"
      ? model.groups.filter((group) => group.id === target.id)
      : model.groups;
  return [
    target,
    ...groups.flatMap((group) => [
      ...(target.level === "campaign"
        ? [{ id: group.id, level: "group" as const }]
        : []),
      ...group.ads.map((ad) => ({ id: ad.id, level: "ad" as const })),
    ]),
  ];
}

function statusAction(
  kind: "pause" | "remove" | "turnOn"
): AdAction<GoogleAdConnectorClient, TargetInput | TurnOnInput, MutateNative> {
  const { state, status, verb } = STATUS_WORDS[kind];
  return {
    execute: (plan, input) => runMutate(plan, input, kind === "turnOn"),
    plan: async (input, context) => {
      const customerId = normalizeCustomerId(context.account);
      const tree = "scope" in input && input.scope === "tree";
      const campaignId = await campaignOf(
        context.client.api,
        customerId,
        input.target
      );
      const model = campaignId
        ? await readModel(context.client.api, customerId, campaignId)
        : { reason: "The object's campaign could not be found." };
      const refs =
        "reason" in model ? [input.target] : touched(model, input.target, tree);
      const recheck: RecheckSpec | undefined = campaignId
        ? { campaignId, on: kind === "turnOn", refs }
        : undefined;
      let effect: SpendEffect = inertSpendEffect();
      if ("reason" in model) {
        effect =
          kind === "turnOn" ? unprovable(model.reason) : inertSpendEffect();
      } else if (recheck) {
        const computed = effectFor(model, recheck);
        effect =
          kind === "turnOn" || computed.status !== "computed"
            ? computed
            : { ...computed, turnsOn: [] };
      }
      return createAdActionPlan({
        account: context.account,
        action: kind,
        authorization: "connection",
        connector: GOOGLE_ADS_CONNECTOR_ID,
        effect,
        native: {
          customerId,
          operations: refs.map((ref) =>
            statusOperation(customerId, ref, status)
          ),
          ...(recheck ? { recheck } : {}),
        },
        review: {
          links: [],
          notes:
            kind === "remove"
              ? ["Google removes the object; it cannot be turned on again."]
              : [],
          objects: refs.map((ref) => ({
            id: ref.id,
            level: ref.level,
            name: ref.id,
            state,
          })),
          omittedText: [],
          summary: `${verb} the Google Ads ${googleAdsManifest.levels[input.target.level]} ${input.target.id}${tree ? " and everything under it" : ""}.`,
        },
        target: input.target,
      });
    },
    validate: validateMutate,
  };
}

const edit: AdAction<GoogleAdConnectorClient, EditInput, MutateNative> = {
  execute: (plan, input) => runMutate(plan, input, true),
  plan: async ({ patch, target }, context) => {
    const customerId = normalizeCustomerId(context.account);
    const allowed = new Set(
      googleAdsManifest.editable[target.level].map(({ field: name }) => name)
    );
    const campaignId = await campaignOf(context.client.api, customerId, target);
    const model = campaignId
      ? await readModel(context.client.api, customerId, campaignId)
      : { reason: "The object's campaign could not be found." };
    const currency =
      "reason" in model
        ? (patch.budget?.amount.currency ?? "USD")
        : model.currency;
    const found = editRefusals(patch, target, currency, allowed);
    if ("reason" in model) {
      found.push(problem(["target"], model.reason));
    } else {
      found.push(...bidEditProblems(patch, target, model));
      if (patch.budget && !isBudgetResource(model.budgetResource, customerId)) {
        found.push(
          problem(
            ["patch", "budget"],
            "Google Ads did not identify a campaign budget for this customer."
          )
        );
      }
    }
    if (found.length > 0 || "reason" in model || !campaignId) {
      return refuse(GOOGLE_ADS_CONNECTOR_ID, found);
    }
    const bidMax =
      patch.bid && patch.bid.kind !== "automatic" ? patch.bid.max : undefined;
    const operations = editOperations(
      patch,
      target,
      customerId,
      model.budgetResource
    );
    const recheck: RecheckSpec = {
      campaignId,
      change: {
        ...(patch.budget ? { daily: patch.budget.amount } : {}),
        ...(bidMax ? { bid: bidMax } : {}),
        ...(target.level === "group" ? { groupId: target.id } : {}),
      },
    };
    return createAdActionPlan({
      account: context.account,
      action: "edit",
      authorization: "connection",
      connector: GOOGLE_ADS_CONNECTOR_ID,
      effect: effectFor(model, recheck),
      native: { customerId, operations, recheck },
      review: {
        links: [],
        notes: [],
        objects: [
          {
            id: target.id,
            level: target.level,
            name: target.id,
            state: isOn(model, target) ? "on" : "paused",
          },
        ],
        omittedText: [],
        summary: `Edit ${Object.keys(patch).join(", ")} on the Google Ads ${googleAdsManifest.levels[target.level]} ${target.id}.`,
      },
      target,
    });
  },
  validate: validateMutate,
};

// A campaign's cap is Maximize Clicks' CPC ceiling, and an ad group's bid
// only governs under manual CPC. Writing either elsewhere would change the
// bid strategy or do nothing, so those edits are refused.
function bidEditProblems(
  patch: EditInput["patch"],
  target: AdObjectRef,
  model: TreeModel
): SpecProblem[] {
  if (!patch.bid || patch.bid.kind === "automatic") {
    return [];
  }
  if (target.level === "campaign" && model.bid.kind !== "capped") {
    return [
      problem(
        ["patch", "bid"],
        "This campaign has no Maximize Clicks bid cap to edit; changing its bid strategy is not supported yet."
      ),
    ];
  }
  if (target.level === "group" && !model.manual) {
    return [
      problem(
        ["patch", "bid"],
        "An ad group's bid only applies under manual CPC; edit the campaign's cap instead."
      ),
    ];
  }
  return [];
}

function editRefusals(
  patch: EditInput["patch"],
  target: AdObjectRef,
  currency: string,
  allowed: ReadonlySet<string>
): SpecProblem[] {
  const found: SpecProblem[] = [...editPatchProblems(patch, currency)];
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) {
      found.push(
        problem(
          ["patch", key],
          `Google cannot edit ${key} on ${googleAdsManifest.levels[target.level]}s through this connector.`
        )
      );
    }
  }
  if (patch.budget?.period === "total") {
    found.push(
      problem(
        ["patch", "budget", "period"],
        "Google Search campaigns here hold a daily budget."
      )
    );
  }
  if (patch.bid?.kind === "automatic") {
    found.push(
      problem(
        ["patch", "bid"],
        "Changing the bid strategy is not supported yet; edit the cap."
      )
    );
  }
  return found;
}

function editOperations(
  patch: EditInput["patch"],
  target: AdObjectRef,
  customerId: string,
  budgetResource: string | undefined
): unknown[] {
  const operations: unknown[] = [];
  const bidMax =
    patch.bid && patch.bid.kind !== "automatic" ? patch.bid.max : undefined;
  if (patch.budget) {
    if (!budgetResource) {
      throw new Error("A budget edit requires a campaign budget resource.");
    }
    operations.push({
      campaignBudgetOperation: {
        update: {
          amountMicros: String(moneyToMicros(patch.budget.amount)),
          resourceName: budgetResource,
        },
        updateMask: "amount_micros",
      },
    });
  }
  if (patch.name) {
    const key =
      target.level === "campaign" ? "campaignOperation" : "adGroupOperation";
    operations.push({
      [key]: {
        update: {
          name: patch.name,
          resourceName: resourceOf(customerId, target),
        },
        updateMask: "name",
      },
    });
  }
  if (bidMax && target.level === "campaign") {
    operations.push({
      campaignOperation: {
        update: {
          resourceName: resourceOf(customerId, target),
          targetSpend: { cpcBidCeilingMicros: String(moneyToMicros(bidMax)) },
        },
        updateMask: "target_spend.cpc_bid_ceiling_micros",
      },
    });
  }
  if (bidMax && target.level === "group") {
    operations.push({
      adGroupOperation: {
        update: {
          cpcBidMicros: String(moneyToMicros(bidMax)),
          resourceName: resourceOf(customerId, target),
        },
        updateMask: "cpc_bid_micros",
      },
    });
  }
  return operations;
}

const addAds: AdAction<GoogleAdConnectorClient, AddAdsInput, MutateNative> = {
  execute: (plan, input) => runMutate(plan, input, false),
  plan: async (input, context) => {
    const prepared = prepareAdsFor(googleAdsManifest, input.ads);
    if ("problems" in prepared) {
      return refuse(GOOGLE_ADS_CONNECTOR_ID, prepared.problems);
    }
    if (input.group.level !== "group" || !NUMERIC.test(input.group.id)) {
      return refuse(GOOGLE_ADS_CONNECTOR_ID, [
        problem(
          ["group"],
          "Ads are added to a Google Ads ad group (the group level), by its numeric id."
        ),
      ]);
    }
    const customerId = normalizeCustomerId(context.account);
    const found = await rows(
      context.client.api,
      customerId,
      `SELECT campaign.name, ad_group.name FROM ad_group WHERE ad_group.id = ${input.group.id}`
    );
    const [row] = found;
    if (!row) {
      return refuse(GOOGLE_ADS_CONNECTOR_ID, [
        problem(
          ["group"],
          `Google Ads has no ad group ${input.group.id} in this account.`
        ),
      ]);
    }
    const campaignName =
      input.campaignName ?? String(field(row, "campaign", "name") ?? "");
    const groupName = String(field(row, "adGroup", "name") ?? input.group.id);
    const links: { ad: string; url: string }[] = [];
    const operations = prepared.ads.map((ad) => {
      const tracked = suffixFor(
        {
          name: campaignName,
          ...(input.tracking ? { tracking: input.tracking } : {}),
        },
        ad,
        groupName,
        context
      );
      links.push({ ad: ad.id, url: tracked.finalUrl });
      return {
        adGroupAdOperation: {
          create: {
            ad: {
              ...(tracked.nativeQuery
                ? { finalUrlSuffix: tracked.nativeQuery }
                : {}),
              finalUrls: [ad.destination.url],
              responsiveSearchAd: {
                descriptions: ad.text.bodies
                  .slice(0, googleAdsManifest.creatives.text.bodies.max)
                  .map((text) => ({ text })),
                headlines: ad.text.headlines
                  .slice(0, googleAdsManifest.creatives.text.headlines.max)
                  .map((text) => ({ text })),
              },
            },
            adGroup: `customers/${customerId}/adGroups/${input.group.id}`,
            status: "PAUSED",
          },
        },
      };
    });
    return createAdActionPlan({
      account: context.account,
      action: "addAds",
      authorization: "connection",
      connector: GOOGLE_ADS_CONNECTOR_ID,
      effect: inertSpendEffect(),
      native: { customerId, operations },
      review: {
        links,
        notes: [],
        objects: prepared.ads.map((ad) => ({
          level: "ad" as const,
          name: ad.name,
          state: "paused" as const,
        })),
        omittedText: prepared.omittedText.map(({ ad, field: name, text }) => ({
          ad,
          field: name,
          text,
        })),
        summary: `Add ${operations.length} paused responsive search ad(s) to the ad group "${groupName}".`,
      },
      target: input.group,
    });
  },
  validate: validateMutate,
};

function readAccount(
  _client: GoogleAdConnectorClient,
  account: string
): Promise<AccountSpend> {
  return Promise.reject(
    new Error(
      `Reading every delivering campaign in ${account} is not supported yet on Google Ads.`
    )
  );
}

async function readTree(
  client: GoogleAdConnectorClient,
  account: string,
  target: AdObjectRef
): Promise<GoverningSpend | { readonly reason: string }> {
  const customerId = normalizeCustomerId(account);
  const campaignId = await campaignOf(client.api, customerId, target);
  if (!campaignId) {
    return { reason: "The object's campaign could not be found." };
  }
  const model = await readModel(client.api, customerId, campaignId);
  return "reason" in model ? model : governing(model);
}

function reconcile(
  _client: GoogleAdConnectorClient,
  receipt: AdActionReceipt
): Promise<AdActionReceipt> {
  // A draft's resume reconciles by its operation label before writing again;
  // a status or field update is safe to send again. A mutate that created
  // ads cannot be told apart from one that did not, so a person decides.
  return reconcileAdActionSteps(receipt, (step) =>
    Promise.resolve(
      receipt.operationKind === "addAds" && step.key.startsWith("mutate:")
        ? undefined
        : "retry"
    )
  );
}

export const googleAdsManifest: AdConnectorManifest<
  Id,
  GoogleAdConnectorClient
> = {
  actions: {
    addAds,
    draft,
    edit,
    pause: statusAction("pause"),
    remove: statusAction("remove"),
    turnOn: statusAction("turnOn"),
  } as AdConnectorManifest<Id, GoogleAdConnectorClient>["actions"],
  audience: { geo: ["country", "native"], languages: true },
  bids: {
    automatic: [],
    capped: ["click"],
    manual: ["click"],
  },
  budgets: { daily: ["campaign"], total: [] },
  capabilities: {
    extensions: { group: validateGroupExtension },
    rateLimit: {
      description:
        "Google Ads limits operations per developer token per day and throttles bursts with HTTP 429.",
    },
  },
  classifyFailure: classifyGoogleAdsFailure,
  creatives: {
    kinds: ["image", "text"],
    text: {
      bodies: { max: 4, maxLength: 90, min: 2 },
      headlines: { max: 15, maxLength: 30, min: 3 },
    },
  },
  displayName: "Google Ads",
  editable: {
    ad: [],
    campaign: [
      { effect: "money", field: "budget" },
      { effect: "bid", field: "bid" },
      { effect: "none", field: "name" },
    ],
    group: [
      { effect: "bid", field: "bid" },
      { effect: "none", field: "name" },
    ],
  },
  effects: { readAccount, readTree },
  fixtures: { directory: "src/fixtures/ad-connector" },
  id: GOOGLE_ADS_CONNECTOR_ID,
  levels: { ad: "ad", campaign: "campaign", group: "ad group" },
  linkTracking,
  money: {
    currencies: "any",
    units: {
      "ad_group.cpc_bid_micros": "micros",
      "campaign.target_spend.cpc_bid_ceiling_micros": "micros",
      "campaign_budget.amount_micros": "micros",
    },
  },
  objectives: OBJECTIVES,
  reconcile,
  statuses: {
    draft: "PAUSED",
    on: "ENABLED",
    paused: "PAUSED",
    removed: { mode: "delete", status: "REMOVED" },
  },
};
