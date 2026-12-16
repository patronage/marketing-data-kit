import {
  computedSpendEffect,
  createAdActionPlan,
  editPatchProblems,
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
  AdActionStepDefinition,
  AddAdsInput,
  AdConnectorManifest,
  AdObjectRef,
  AdObjectState,
  AdSpec,
  Bid,
  BidEffect,
  CallToAction,
  CampaignSpec,
  ClassifiedFailure,
  EditInput,
  ExecuteInput,
  ExtensionValidator,
  GeoTarget,
  GoverningSpend,
  GroupSpec,
  Money,
  PlanContext,
  ResolvedSchedule,
  Schedule,
  SpecProblem,
  SpecRefusal,
  SpendEffect,
  TargetInput,
  TurnOnInput,
} from "@patronage/ad-connector-contract";
import {
  moneyFromNative,
  moneyToNative,
} from "@patronage/ad-connector-contract/money";
import { trackAdLink } from "@patronage/ad-connector-contract/tracking";

import {
  addLinkedInWebsiteVisitAdsResumable,
  buildLinkedInWebsiteVisitAddAdsPlan,
  deployLinkedInWebsiteVisitResumable,
} from "../deployment.js";
import type {
  LinkedInDeploymentReceipt,
  LinkedInImageResolver,
  LinkedInWebsiteVisitAddAdsPlan,
} from "../deployment.js";
import { isAmbiguousLinkedInWriteError } from "../guarded-lifecycle.js";
import {
  activateLinkedInCampaign,
  buildLinkedInWebsiteVisitPlan,
  listAllLinkedInCreatives,
} from "../website-visit.js";
import type {
  LinkedInLinkAdObjective,
  LinkedInWebsiteVisitAd,
  LinkedInWebsiteVisitPlan,
} from "../website-visit.js";
import { LinkedInAdsApiError } from "./linkedin-ads-api-error.js";
import type { LinkedInAdsClient } from "./linkedin-ads-client.js";
import type {
  LinkedInCallToActionLabel,
  LinkedInCampaign,
  LinkedInPoliticalIntent,
} from "./types.js";

export const LINKEDIN_ADS_CONNECTOR_ID = "linkedin_ads";
type Id = typeof LINKEDIN_ADS_CONNECTOR_ID;

/** What every LinkedIn action runs with. */
export interface LinkedInAdConnectorClient {
  readonly api: LinkedInAdsClient;
  /**
   * Turns a creative's `ref` into image bytes. The manifest checks the bytes
   * against the creative's `sha256` before uploading them.
   */
  readonly resolveImage: LinkedInImageResolver;
}

interface LinkedInExtension {
  readonly organization: string;
  readonly politicalIntent: "not_declared" | "not_political" | "political";
}

interface DraftNative {
  /** Image refs and the sha256 each must match, by ad id. */
  readonly pins: Readonly<Record<string, string>>;
  readonly plan: LinkedInWebsiteVisitPlan;
  readonly schedule: Schedule;
}

interface AddAdsNative {
  readonly pins: Readonly<Record<string, string>>;
  readonly plan: LinkedInWebsiteVisitAddAdsPlan;
}

type LinkedInUpdate =
  | {
      readonly id: string;
      readonly kind: "campaign";
      readonly set: Parameters<LinkedInAdsClient["updateCampaign"]>[1];
    }
  | {
      readonly id: string;
      readonly kind: "campaignGroup";
      readonly set: Parameters<LinkedInAdsClient["updateCampaignGroup"]>[1];
    }
  | {
      readonly id: string;
      readonly kind: "creative";
      readonly set: Parameters<LinkedInAdsClient["updateCreative"]>[1];
    };

interface RecheckSpec {
  readonly campaignId: string;
  readonly change?: { readonly bid?: Money; readonly daily?: Money };
  readonly on?: boolean;
  readonly refs?: readonly AdObjectRef[];
}

interface UpdateNative {
  readonly recheck?: RecheckSpec;
  readonly updates: readonly LinkedInUpdate[];
}

interface TurnOnNative {
  readonly campaignId: string;
  readonly creativeIds: readonly string[];
  readonly recheck: RecheckSpec;
}

const OBJECTIVES: Readonly<
  Record<
    CampaignSpec["objective"],
    LinkedInLinkAdObjective | { readonly unsupported: string }
  >
> = {
  awareness: "BRAND_AWARENESS",
  conversions: "WEBSITE_CONVERSION",
  engagement: "ENGAGEMENT",
  leads: {
    unsupported:
      "LinkedIn lead campaigns need a lead form; use the brief deploy.",
  },
  traffic: "WEBSITE_VISIT",
};

const CALLS_TO_ACTION: Readonly<
  Partial<Record<CallToAction, LinkedInCallToActionLabel>>
> = {
  apply_now: "APPLY",
  download: "DOWNLOAD",
  learn_more: "LEARN_MORE",
  register: "REGISTER",
  sign_up: "SIGN_UP",
  subscribe: "SUBSCRIBE",
};

/** LinkedIn geo URNs for ISO countries. Only verified ids are listed. */
const COUNTRY_GEO: Readonly<Record<string, string>> = {
  CA: "urn:li:geo:101174742",
  US: "urn:li:geo:103644278",
};

const LOCATIONS_FACET = "urn:li:adTargetingFacet:locations";
const ORGANIZATION = /^urn:li:organization:\d+$/u;
const INTENTS: Readonly<
  Record<LinkedInExtension["politicalIntent"], LinkedInPoliticalIntent>
> = {
  not_declared: "NOT_DECLARED",
  not_political: "NOT_POLITICAL",
  political: "POLITICAL",
};

const linkTracking = {
  defaults: { medium: "paid_social", source: "linkedin" },
  mechanism: "append",
} as const;

function problem(
  path: readonly (number | string)[],
  message: string
): SpecProblem {
  return { message, path };
}

const validateCampaignExtension: ExtensionValidator = (value, path) => {
  if (typeof value !== "object" || value === null) {
    return [
      problem(
        path,
        "LinkedIn needs { organization, politicalIntent } for the campaign."
      ),
    ];
  }
  const entry = value as Record<string, unknown>;
  const found: SpecProblem[] = [];
  if (
    typeof entry.organization !== "string" ||
    !ORGANIZATION.test(entry.organization)
  ) {
    found.push(
      problem(
        [...path, "organization"],
        "organization must look like urn:li:organization:<id>."
      )
    );
  }
  if (
    typeof entry.politicalIntent !== "string" ||
    !(entry.politicalIntent in INTENTS)
  ) {
    found.push(
      problem(
        [...path, "politicalIntent"],
        "politicalIntent is not_political, political or not_declared."
      )
    );
  }
  for (const key of Object.keys(entry)) {
    if (key !== "organization" && key !== "politicalIntent") {
      found.push(
        problem(
          [...path, key],
          `LinkedIn takes no campaign extension named ${key}.`
        )
      );
    }
  }
  return found;
};

const validateAdExtension: ExtensionValidator = (value, path) => {
  if (value === undefined) {
    return [];
  }
  const organization = (value as { organization?: unknown } | null)
    ?.organization;
  return typeof organization === "string" &&
    ORGANIZATION.test(organization) &&
    Object.keys(value as object).length === 1
    ? []
    : [
        problem(
          path,
          "LinkedIn's ad extension is { organization }, the company Page that authors the ad."
        ),
      ];
};

export function classifyLinkedInFailure(error: unknown): ClassifiedFailure {
  const detail = error instanceof Error ? error.message : String(error);
  if (error instanceof LinkedInAdsApiError) {
    if (error.status === 401) {
      return { detail, kind: "authentication", outcome: "failed" };
    }
    if (error.status === 403) {
      return { detail, kind: "permission", outcome: "failed" };
    }
    if (error.status === 429) {
      return { detail, kind: "rate_limit", outcome: "failed" };
    }
    if (error.status >= 400 && error.status < 500) {
      return { detail, kind: "validation", outcome: "failed" };
    }
    return {
      detail,
      kind: "provider",
      outcome: error.status >= 500 ? "ambiguous" : "failed",
    };
  }
  return {
    detail,
    kind: "provider",
    outcome: isAmbiguousLinkedInWriteError(error) ? "ambiguous" : "failed",
  };
}

function extensionOf(spec: {
  readonly extensions?: Readonly<Record<string, unknown>>;
}): LinkedInExtension | undefined {
  return spec.extensions?.[LINKEDIN_ADS_CONNECTOR_ID] as
    | LinkedInExtension
    | undefined;
}

function decimal(money: Money): number {
  return Number(moneyToNative(money, "decimal_string"));
}

function geoProblems(
  targets: readonly GeoTarget[],
  key: string
): SpecProblem[] {
  return targets.flatMap((target, index) =>
    target.kind === "country" && COUNTRY_GEO[target.code] === undefined
      ? [
          problem(
            ["audience", "locations", key, index],
            `LinkedIn's location id for ${target.code} is not mapped yet; give it as a native location.`
          ),
        ]
      : []
  );
}

function geoUrns(targets: readonly GeoTarget[]): string[] {
  return targets.flatMap((target) => {
    if (target.kind === "country") {
      return COUNTRY_GEO[target.code] ? [COUNTRY_GEO[target.code] ?? ""] : [];
    }
    return target.kind === "native" ? [target.id] : [];
  });
}

function pinOf(ad: AdSpec): Record<string, string> {
  return ad.creative.kind === "image"
    ? { [ad.creative.ref]: ad.creative.sha256 }
    : {};
}

function websiteVisitAd(ad: AdSpec, url: string): LinkedInWebsiteVisitAd {
  return {
    callToAction:
      CALLS_TO_ACTION[ad.callToAction ?? "learn_more"] ?? "LEARN_MORE",
    headline: ad.text.headlines[0] ?? "",
    id: ad.id,
    image: ad.creative.kind === "image" ? ad.creative.ref : "",
    introText: ad.text.bodies[0] ?? "",
    landingPageUrl: url,
    name: ad.name,
  };
}

function adProblems(
  ads: readonly AdSpec[],
  pathOf: (index: number) => (number | string)[]
): SpecProblem[] {
  return ads.flatMap((ad, index) =>
    ad.callToAction && !CALLS_TO_ACTION[ad.callToAction]
      ? [
          problem(
            [...pathOf(index), "callToAction"],
            `LinkedIn single-image ads offer no ${ad.callToAction} button.`
          ),
        ]
      : []
  );
}

/** Wraps the caller's resolver so every image matches the sha256 the plan pinned. */
function pinnedResolver(
  resolve: LinkedInImageResolver,
  pins: Readonly<Record<string, string>>
): LinkedInImageResolver {
  return async (reference) => {
    const image = await resolve(reference);
    const expected = pins[reference];
    if (expected) {
      const source = ArrayBuffer.isView(image.bytes)
        ? new Uint8Array(
            image.bytes.buffer,
            image.bytes.byteOffset,
            image.bytes.byteLength
          )
        : new Uint8Array(image.bytes);
      const copy = new Uint8Array(source.byteLength);
      copy.set(source);
      const digest = await crypto.subtle.digest("SHA-256", copy);
      const hex = [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      if (hex !== expected) {
        throw new Error(
          `The image ${reference} does not match its sha256 pin; it changed since the plan.`
        );
      }
    }
    return image;
  };
}

function draftRefusals(spec: CampaignSpec): SpecProblem[] {
  const objective = OBJECTIVES[spec.objective];
  const found: SpecProblem[] = [];
  if (typeof objective !== "string") {
    found.push(problem(["objective"], objective.unsupported));
  }
  if (spec.groups.length !== 1) {
    found.push(
      problem(
        ["groups"],
        "LinkedIn drafts one campaign per campaign group here; more groups are not supported yet."
      )
    );
  }
  const [group] = spec.groups;
  const audience = group?.audience ?? spec.audience;
  found.push(...geoProblems(audience.locations.include, "include"));
  if ((audience.locations.exclude ?? []).length > 0) {
    found.push(
      problem(
        ["audience", "locations", "exclude"],
        "Excluded locations are not supported yet on LinkedIn."
      )
    );
  }
  if ((audience.languages ?? []).length > 1) {
    found.push(
      problem(
        ["audience", "languages"],
        "A LinkedIn campaign serves one language."
      )
    );
  }
  found.push(
    ...adProblems(group?.ads ?? [], (index) => ["groups", 0, "ads", index])
  );
  return found;
}

function draftNotes(spec: CampaignSpec, bid: Bid): string[] {
  return [
    ...(spec.budget
      ? [
          "LinkedIn holds daily budgets on its campaigns, so the budget sits on the one campaign.",
        ]
      : []),
    ...(bid.kind === "capped"
      ? [
          `LinkedIn bids manually here: the cap of ${bid.max.amount} ${bid.max.currency} is the bid.`,
        ]
      : []),
  ];
}

function draftPlan(
  spec: CampaignSpec,
  group: GroupSpec,
  bid: Exclude<Bid, { kind: "automatic" }>,
  objective: LinkedInLinkAdObjective,
  links: readonly { ad: string; url: string }[]
): LinkedInWebsiteVisitPlan | SpecRefusal {
  const extension = extensionOf(spec);
  const budget = group.budget ?? spec.budget;
  const audience = group.audience ?? spec.audience;
  const firstCountry = audience.locations.include.find(
    (target) => target.kind === "country"
  );
  try {
    return buildLinkedInWebsiteVisitPlan({
      ads: group.ads.map((ad, index) =>
        websiteVisitAd(ad, links[index]?.url ?? ad.destination.url)
      ),
      campaignGroupName: spec.name,
      campaignName: group.name,
      currencyCode: spec.currency as "USD",
      dailyBudget: budget ? decimal(budget.amount) : 0,
      locale: {
        country: firstCountry?.kind === "country" ? firstCountry.code : "US",
        language: audience.languages?.[0] ?? "en",
      },
      ...(bid.per === "thousand_impressions"
        ? { maxCpm: decimal(bid.max) }
        : { maxCpc: decimal(bid.max) }),
      objectiveType: objective,
      organizationUrn: extension?.organization ?? "",
      politicalIntent: INTENTS[extension?.politicalIntent ?? "not_declared"],
      status: "DRAFT",
      targetingCriteria: {
        include: {
          and: [
            { or: { [LOCATIONS_FACET]: geoUrns(audience.locations.include) } },
          ],
        },
      },
      tracking: false,
    });
  } catch (error) {
    return refuse(LINKEDIN_ADS_CONNECTOR_ID, [
      problem([], error instanceof Error ? error.message : String(error)),
    ]);
  }
}

async function planDraft(
  spec: CampaignSpec,
  context: PlanContext<LinkedInAdConnectorClient>
): Promise<AdActionPlan<DraftNative> | SpecRefusal> {
  const account = await context.client.api.getAdAccount();
  const { currency } = account;
  if (typeof currency !== "string") {
    return refuse(LINKEDIN_ADS_CONNECTOR_ID, [
      problem(["currency"], "LinkedIn did not return the account currency."),
    ]);
  }
  return planDraftIn(spec, context, currency);
}

function planDraftIn(
  spec: CampaignSpec,
  context: PlanContext<LinkedInAdConnectorClient>,
  accountCurrency: string
): Promise<AdActionPlan<DraftNative> | SpecRefusal> {
  const prepared = prepareSpecFor(linkedInAdsManifest, spec, accountCurrency);
  if ("problems" in prepared) {
    return Promise.resolve(
      refuse(LINKEDIN_ADS_CONNECTOR_ID, prepared.problems)
    );
  }
  const found = draftRefusals(spec);
  const objective = OBJECTIVES[spec.objective];
  const [group] = spec.groups;
  const bid = group?.bid ?? spec.bid;
  if (
    found.length > 0 ||
    !group ||
    typeof objective !== "string" ||
    bid.kind === "automatic"
  ) {
    return Promise.resolve(refuse(LINKEDIN_ADS_CONNECTOR_ID, found));
  }
  const links = group.ads.map((ad) => ({
    ad: ad.id,
    url: trackAdLink({
      ad,
      campaign: spec,
      group,
      mechanism: linkTracking,
      ...(context.tracking ? { policy: context.tracking } : {}),
    }).finalUrl,
  }));
  const plan = draftPlan(spec, group, bid, objective, links);
  if ("problems" in plan) {
    return Promise.resolve(plan);
  }
  return createAdActionPlan({
    account: context.account,
    action: "draft",
    authorization: "connection",
    connector: LINKEDIN_ADS_CONNECTOR_ID,
    effect: inertSpendEffect(),
    native: {
      pins: Object.assign({}, ...group.ads.map(pinOf)) as Record<
        string,
        string
      >,
      plan,
      schedule: spec.schedule,
    },
    review: {
      links,
      notes: draftNotes(spec, bid),
      objects: [
        { level: "campaign", name: spec.name, state: "draft" },
        { level: "group", name: group.name, state: "draft" },
        ...group.ads.map((ad) => ({
          level: "ad" as const,
          name: ad.name,
          state: "draft" as const,
        })),
      ],
      omittedText: prepared.omittedText.map(
        ({ ad, field: omittedField, text }) => ({
          ad,
          field: omittedField,
          text,
        })
      ),
      summary: `Create the campaign group "${spec.name}" with one campaign and ${group.ads.length} creative(s), all draft.`,
    },
  });
}

function runSchedule(
  resolved: ResolvedSchedule,
  now: Date
): { end?: number; start: number } | undefined {
  if (!(resolved.start || resolved.end)) {
    return undefined;
  }
  const start = resolved.start
    ? Date.parse(`${resolved.start}T00:00:00Z`)
    : now.getTime();
  return {
    ...(resolved.end ? { end: Date.parse(`${resolved.end}T23:59:59Z`) } : {}),
    start,
  };
}

function wrap(
  plan: AdActionPlan,
  operationId: string,
  native: LinkedInDeploymentReceipt,
  resolved?: ResolvedSchedule
): AdActionReceipt {
  return {
    native,
    operationId,
    operationKind: plan.action,
    planFingerprint: plan.fingerprint,
    provider: LINKEDIN_ADS_CONNECTOR_ID,
    ...(resolved ? { resolvedSchedule: resolved } : {}),
    status: native.status,
    steps: native.steps.map(({ failure, ...step }) => ({
      ...step,
      ...(failure ? { failureDetail: failure.message } : {}),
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

const draft: AdAction<LinkedInAdConnectorClient, CampaignSpec, DraftNative> = {
  execute: async (plan, input) => {
    assertSameIdentity(plan, input.operationId, input.resumeReceipt);
    const now = input.now ?? new Date();
    const resolved =
      input.resumeReceipt?.resolvedSchedule ??
      resolveSchedule(plan.native.schedule, now);
    const schedule = runSchedule(resolved, now);
    const deployment: LinkedInWebsiteVisitPlan = schedule
      ? {
          ...plan.native.plan,
          campaign: { ...plan.native.plan.campaign, runSchedule: schedule },
          campaignGroup: {
            ...plan.native.plan.campaignGroup,
            runSchedule: schedule,
          },
        }
      : plan.native.plan;
    const result = await deployLinkedInWebsiteVisitResumable({
      client: input.client.api,
      options: {
        operationId: input.operationId,
        ...(input.resumeReceipt?.native
          ? {
              resumeReceipt: input.resumeReceipt
                .native as LinkedInDeploymentReceipt,
            }
          : {}),
      },
      plan: deployment,
      resolveImage: pinnedResolver(input.client.resolveImage, plan.native.pins),
    });
    return wrap(plan, input.operationId, result.receipt, resolved);
  },
  plan: planDraft,
  validate: async (_plan, client) => {
    try {
      await client.api.getAdAccount();
      return { status: "valid" };
    } catch (error) {
      return {
        detail: error instanceof Error ? error.message : String(error),
        status: "invalid",
      };
    }
  },
};

const addAds: AdAction<LinkedInAdConnectorClient, AddAdsInput, AddAdsNative> = {
  execute: async (plan, input) => {
    assertSameIdentity(plan, input.operationId, input.resumeReceipt);
    const result = await addLinkedInWebsiteVisitAdsResumable({
      client: input.client.api,
      options: {
        operationId: input.operationId,
        ...(input.resumeReceipt?.native
          ? {
              resumeReceipt: input.resumeReceipt
                .native as LinkedInDeploymentReceipt,
            }
          : {}),
      },
      plan: plan.native.plan,
      resolveImage: pinnedResolver(input.client.resolveImage, plan.native.pins),
    });
    return wrap(plan, input.operationId, result.receipt);
  },
  plan: async (input, context) => {
    const prepared = prepareAdsFor(linkedInAdsManifest, input.ads);
    if ("problems" in prepared) {
      return refuse(LINKEDIN_ADS_CONNECTOR_ID, prepared.problems);
    }
    const found = adProblems(prepared.ads, (index) => ["ads", index]);
    if (input.group.level !== "group") {
      found.push(
        problem(
          ["group"],
          "Creatives are added to a LinkedIn campaign (the group level)."
        )
      );
    }
    const organizations = new Set(
      prepared.ads.map((ad) => extensionOf(ad)?.organization)
    );
    const [organization] = organizations;
    if (organizations.size !== 1 || organization === undefined) {
      found.push(
        problem(
          ["ads"],
          "Every LinkedIn ad needs the same extensions.linkedin_ads.organization."
        )
      );
    }
    if (found.length > 0) {
      return refuse(LINKEDIN_ADS_CONNECTOR_ID, found);
    }
    const campaign = await context.client.api.getCampaign(input.group.id);
    const group = campaign.campaignGroup
      ? await context.client.api.getCampaignGroup(campaign.campaignGroup)
      : undefined;
    const campaignName = input.campaignName ?? group?.name ?? campaign.name;
    const links = prepared.ads.map((ad) => ({
      ad: ad.id,
      url: trackAdLink({
        ad,
        campaign: {
          name: campaignName,
          ...(input.tracking ? { tracking: input.tracking } : {}),
        },
        group: { name: campaign.name },
        mechanism: linkTracking,
        ...(context.tracking ? { policy: context.tracking } : {}),
      }).finalUrl,
    }));
    let plan: LinkedInWebsiteVisitAddAdsPlan;
    try {
      plan = buildLinkedInWebsiteVisitAddAdsPlan(
        {
          ads: prepared.ads.map((ad, index) =>
            websiteVisitAd(ad, links[index]?.url ?? ad.destination.url)
          ),
          campaignId: input.group.id,
          campaignName,
          organizationUrn: organization ?? "",
          tracking: false,
        },
        { adAccountId: context.account }
      );
    } catch (error) {
      return refuse(LINKEDIN_ADS_CONNECTOR_ID, [
        problem([], error instanceof Error ? error.message : String(error)),
      ]);
    }
    return createAdActionPlan({
      account: context.account,
      action: "addAds",
      authorization: "connection",
      connector: LINKEDIN_ADS_CONNECTOR_ID,
      effect: inertSpendEffect(),
      native: {
        pins: Object.assign({}, ...prepared.ads.map(pinOf)) as Record<
          string,
          string
        >,
        plan,
      },
      review: {
        links,
        notes: [],
        objects: prepared.ads.map((ad) => ({
          level: "ad" as const,
          name: ad.name,
          state: "draft" as const,
        })),
        omittedText: prepared.omittedText.map(({ ad, field, text }) => ({
          ad,
          field,
          text,
        })),
        summary: `Add ${prepared.ads.length} draft creative(s) to the LinkedIn campaign "${campaign.name}".`,
      },
      target: input.group,
    });
  },
  validate: async (plan, client) => {
    const campaign = await client.api.getCampaign(plan.native.plan.campaignId);
    return campaign.status === "DRAFT" || campaign.status === "PAUSED"
      ? { status: "valid" }
      : {
          detail: `The campaign is ${campaign.status ?? "of unknown status"}; creatives are added to a draft or paused campaign.`,
          status: "invalid",
        };
  },
};

// What governs spend for one LinkedIn campaign (the core group level).

interface TreeModel {
  bid: BidEffect;
  campaign: { id: string; name: string; on: boolean };
  creatives: { id: string; on: boolean }[];
  currency: string;
  daily?: Money;
  ends: boolean;
  group: { id: string; on: boolean };
}

const LIVE = "ACTIVE";

function bidOf(campaign: LinkedInCampaign, currency: string): BidEffect {
  if (!campaign.unitCost || campaign.optimizationTargetType !== "NONE") {
    return { kind: "automatic" };
  }
  return {
    kind: "capped",
    max: moneyFromNative(campaign.unitCost.amount, "decimal_string", currency),
    per: campaign.costType === "CPM" ? "thousand_impressions" : "click",
  };
}

async function readModel(
  api: LinkedInAdsClient,
  campaignId: string
): Promise<TreeModel | { reason: string }> {
  const campaign = await api.getCampaign(campaignId);
  if (!campaign.campaignGroup) {
    return { reason: "LinkedIn returned a campaign with no campaign group." };
  }
  const [group, creatives] = await Promise.all([
    api.getCampaignGroup(campaign.campaignGroup),
    listAllLinkedInCreatives(api, campaign.id),
  ]);
  if (
    group.budgetOptimization?.budgetOptimizationStrategy === "DYNAMIC" ||
    group.totalBudget ||
    campaign.totalBudget
  ) {
    return {
      reason:
        "The campaign shares a group budget or has a total budget, which this connector does not model yet.",
    };
  }
  const currency =
    campaign.dailyBudget?.currencyCode ?? campaign.unitCost?.currencyCode;
  if (!currency) {
    return { reason: "LinkedIn returned a campaign with no currency." };
  }
  return {
    bid: bidOf(campaign, currency),
    campaign: {
      id: campaign.id,
      name: campaign.name,
      on: campaign.status === LIVE,
    },
    creatives: creatives.map((creative) => ({
      id: creative.id,
      on: creative.intendedStatus === LIVE,
    })),
    currency,
    ...(campaign.dailyBudget
      ? {
          daily: moneyFromNative(
            campaign.dailyBudget.amount,
            "decimal_string",
            currency
          ),
        }
      : {}),
    ends: campaign.runSchedule?.end !== undefined,
    group: { id: group.id, on: group.status === LIVE },
  };
}

function governing(model: TreeModel): GoverningSpend {
  const delivering =
    model.group.on &&
    model.campaign.on &&
    model.creatives.some((creative) => creative.on);
  if (!(delivering && model.daily)) {
    return { bid: delivering ? model.bid : { kind: "none" }, budget: null };
  }
  return {
    bid: model.bid,
    budget: {
      daily: model.daily,
      ...(model.ends ? {} : { uncappedTotal: true as const }),
    },
  };
}

function refKey(ref: AdObjectRef): string {
  return `${ref.level}:${ref.id}`;
}

function withChange(model: TreeModel, spec: RecheckSpec): TreeModel {
  const on = new Set((spec.refs ?? []).map(refKey));
  const turn = (
    level: AdObjectRef["level"],
    id: string,
    current: boolean
  ): boolean => (on.has(`${level}:${id}`) ? spec.on === true : current);
  const bid: BidEffect =
    spec.change?.bid && model.bid.kind === "capped"
      ? { ...model.bid, max: spec.change.bid }
      : model.bid;
  return {
    ...model,
    bid,
    campaign: {
      ...model.campaign,
      on: turn("group", model.campaign.id, model.campaign.on),
    },
    creatives: model.creatives.map((creative) => ({
      ...creative,
      on: turn("ad", creative.id, creative.on),
    })),
    ...(spec.change?.daily ? { daily: spec.change.daily } : {}),
    group: {
      ...model.group,
      on: turn("campaign", model.group.id, model.group.on),
    },
  };
}

function effectFor(model: TreeModel, spec: RecheckSpec): SpendEffect {
  const isOn = (ref: AdObjectRef): boolean => {
    if (ref.level === "campaign") {
      return model.group.on;
    }
    if (ref.level === "group") {
      return model.campaign.on;
    }
    return model.creatives.some(
      (creative) => creative.id === ref.id && creative.on
    );
  };
  const turnsOn = spec.on ? (spec.refs ?? []).filter((ref) => !isOn(ref)) : [];
  return computedSpendEffect(
    governing(model),
    governing(withChange(model, spec)),
    turnsOn
  );
}

async function campaignOf(
  api: LinkedInAdsClient,
  target: AdObjectRef
): Promise<string | undefined> {
  if (target.level === "group") {
    return target.id;
  }
  if (target.level === "ad") {
    const creative = await api.getCreative(target.id);
    return creative.campaign;
  }
  return undefined;
}

async function recheckEffect(
  client: LinkedInAdConnectorClient,
  spec: RecheckSpec | undefined,
  fallback: SpendEffect
): Promise<SpendEffect> {
  if (!spec) {
    return fallback;
  }
  const model = await readModel(client.api, spec.campaignId);
  return "reason" in model ? unprovable(model.reason) : effectFor(model, spec);
}

function updateStep(
  update: LinkedInUpdate
): AdActionStepDefinition<LinkedInAdConnectorClient> {
  return {
    key: `update:${update.kind}:${update.id}`,
    run: async ({ api }) => {
      if (update.kind === "campaign") {
        await api.updateCampaign(update.id, update.set);
      } else if (update.kind === "campaignGroup") {
        await api.updateCampaignGroup(update.id, update.set);
      } else {
        await api.updateCreative(update.id, update.set);
      }
      return { providerResourceId: update.id };
    },
  };
}

function runUpdates(
  plan: AdActionPlan<UpdateNative>,
  input: ExecuteInput<LinkedInAdConnectorClient>,
  withRecheck: boolean
): Promise<AdActionReceipt> {
  return runAdActionSteps({
    classifyFailure: classifyLinkedInFailure,
    execute: input,
    plan,
    ...(withRecheck
      ? {
          recheck: () =>
            recheckEffect(input.client, plan.native.recheck, plan.effect),
        }
      : {}),
    steps: plan.native.updates.map(updateStep),
  });
}

function statusUpdate(
  ref: AdObjectRef,
  status: "ARCHIVED" | "PAUSED"
): LinkedInUpdate {
  if (ref.level === "campaign") {
    return { id: ref.id, kind: "campaignGroup", set: { status } };
  }
  if (ref.level === "group") {
    return { id: ref.id, kind: "campaign", set: { status } };
  }
  return { id: ref.id, kind: "creative", set: { intendedStatus: status } };
}

function stopAction(
  kind: "pause" | "remove"
): AdAction<LinkedInAdConnectorClient, TargetInput, UpdateNative> {
  const status = kind === "pause" ? "PAUSED" : "ARCHIVED";
  const state: AdObjectState = kind === "pause" ? "paused" : "removed";
  return {
    execute: (plan, input) => runUpdates(plan, input, false),
    plan: async ({ target }, context) => {
      const campaignId = await campaignOf(context.client.api, target);
      const model = campaignId
        ? await readModel(context.client.api, campaignId)
        : undefined;
      const spec: RecheckSpec | undefined = campaignId
        ? { campaignId, on: false, refs: [target] }
        : undefined;
      const effect =
        model && spec && !("reason" in model)
          ? effectFor(model, spec)
          : inertSpendEffect();
      return createAdActionPlan({
        account: context.account,
        action: kind,
        authorization: "connection",
        connector: LINKEDIN_ADS_CONNECTOR_ID,
        effect:
          effect.status === "computed" ? { ...effect, turnsOn: [] } : effect,
        native: { updates: [statusUpdate(target, status)] },
        review: {
          links: [],
          notes:
            kind === "remove"
              ? ["LinkedIn archives the object; it stops delivering."]
              : [],
          objects: [
            { id: target.id, level: target.level, name: target.id, state },
          ],
          omittedText: [],
          summary: `${kind === "pause" ? "Pause" : "Archive"} the LinkedIn ${linkedInAdsManifest.levels[target.level]} ${target.id}.`,
        },
        target,
      });
    },
    validate: async (plan, client) => {
      const campaignId = await campaignOf(
        client.api,
        plan.target ?? { id: "", level: "campaign" }
      );
      if (campaignId) {
        await client.api.getCampaign(campaignId);
      }
      return { status: "valid" };
    },
  };
}

const turnOn: AdAction<LinkedInAdConnectorClient, TurnOnInput, TurnOnNative> = {
  execute: (plan, input) =>
    runAdActionSteps({
      classifyFailure: classifyLinkedInFailure,
      execute: input,
      plan,
      recheck: () =>
        recheckEffect(input.client, plan.native.recheck, plan.effect),
      steps: [
        {
          key: `activate:${plan.native.campaignId}`,
          run: async ({ api }) => {
            const after =
              plan.effect.status === "computed" ? plan.effect.after : undefined;
            const daily = after?.budget?.daily;
            await activateLinkedInCampaign({
              campaignId: plan.native.campaignId,
              client: api,
              creativeIds: [...plan.native.creativeIds],
              limits: {
                currencyCode: daily?.currency ?? "USD",
                maxDailyBudget: daily ? decimal(daily) : 0,
                ...(after?.bid.kind === "capped"
                  ? { maxCpc: decimal(after.bid.max) }
                  : {}),
              },
            });
            return { providerResourceId: plan.native.campaignId };
          },
        },
      ],
    }),
  plan: async ({ scope, target }, context) => {
    if (target.level !== "group") {
      return refuse(LINKEDIN_ADS_CONNECTOR_ID, [
        problem(
          ["target"],
          "Turn on a LinkedIn campaign (the group level); it turns on its group and the creatives named."
        ),
      ]);
    }
    const model = await readModel(context.client.api, target.id);
    if ("reason" in model) {
      return createAdActionPlan({
        account: context.account,
        action: "turnOn",
        authorization: "connection",
        connector: LINKEDIN_ADS_CONNECTOR_ID,
        effect: unprovable(model.reason),
        native: {
          campaignId: target.id,
          creativeIds: [],
          recheck: { campaignId: target.id },
        },
        review: {
          links: [],
          notes: [model.reason],
          objects: [],
          omittedText: [],
          summary: `Turn on the LinkedIn campaign ${target.id}.`,
        },
        target,
      });
    }
    const creatives =
      scope === "tree"
        ? model.creatives.map(({ id }) => ({ id, level: "ad" as const }))
        : [];
    const refs: AdObjectRef[] = [
      { id: model.group.id, level: "campaign" },
      target,
      ...creatives,
    ];
    const spec: RecheckSpec = { campaignId: target.id, on: true, refs };
    const effect = effectFor(model, spec);
    return createAdActionPlan({
      account: context.account,
      action: "turnOn",
      authorization: "connection",
      connector: LINKEDIN_ADS_CONNECTOR_ID,
      effect,
      native: {
        campaignId: target.id,
        creativeIds: creatives.map(({ id }) => id),
        recheck: spec,
      },
      review: {
        links: [],
        notes: [
          "LinkedIn moves a draft object's past start date to now when it turns on.",
        ],
        objects: refs.map((ref) => ({
          id: ref.id,
          level: ref.level,
          name: ref.id === target.id ? model.campaign.name : ref.id,
          state: "on" as const,
        })),
        omittedText: [],
        summary: `Turn on the LinkedIn campaign "${model.campaign.name}"${scope === "tree" ? " with its creatives" : ""}.`,
      },
      target,
    });
  },
  validate: async (plan, client) => {
    const current = await recheckEffect(
      client,
      plan.native.recheck,
      plan.effect
    );
    return spendEffectsEqual(plan.effect, current)
      ? { status: "valid" }
      : { detail: "The spend effect changed since the plan.", status: "stale" };
  },
};

const edit: AdAction<LinkedInAdConnectorClient, EditInput, UpdateNative> = {
  execute: (plan, input) => runUpdates(plan, input, true),
  plan: async ({ patch, target }, context) => {
    const allowed = new Set(
      linkedInAdsManifest.editable[target.level].map(({ field }) => field)
    );
    const campaignId = await campaignOf(context.client.api, target);
    const model = campaignId
      ? await readModel(context.client.api, campaignId)
      : undefined;
    const currency =
      model && !("reason" in model)
        ? model.currency
        : (patch.budget?.amount.currency ?? "USD");
    const found = editRefusals(patch, target, currency, allowed);
    if (found.length > 0) {
      return refuse(LINKEDIN_ADS_CONNECTOR_ID, found);
    }
    const bidMax =
      patch.bid && patch.bid.kind !== "automatic" ? patch.bid.max : undefined;
    const change = {
      ...(patch.budget ? { daily: patch.budget.amount } : {}),
      ...(bidMax ? { bid: bidMax } : {}),
    };
    const update = editUpdate(patch, target);
    const spec: RecheckSpec | undefined = campaignId
      ? { campaignId, change }
      : undefined;
    let effect: SpendEffect = inertSpendEffect();
    if (model && "reason" in model) {
      effect = unprovable(model.reason);
    } else if (model && spec) {
      effect = effectFor(model, spec);
    }
    return createAdActionPlan({
      account: context.account,
      action: "edit",
      authorization: "connection",
      connector: LINKEDIN_ADS_CONNECTOR_ID,
      effect,
      native: { ...(spec ? { recheck: spec } : {}), updates: [update] },
      review: {
        links: [],
        notes: [],
        objects: [
          {
            id: target.id,
            level: target.level,
            name: target.id,
            state: "paused",
          },
        ],
        omittedText: [],
        summary: `Edit ${Object.keys(patch).join(", ")} on the LinkedIn ${linkedInAdsManifest.levels[target.level]} ${target.id}.`,
      },
      target,
    });
  },
  validate: async (plan, client) => {
    const current = await recheckEffect(
      client,
      plan.native.recheck,
      plan.effect
    );
    return spendEffectsEqual(plan.effect, current)
      ? { status: "valid" }
      : { detail: "The spend effect changed since the plan.", status: "stale" };
  },
};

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
          `LinkedIn cannot edit ${key} on a ${linkedInAdsManifest.levels[target.level]} through this connector.`
        )
      );
    }
  }
  if (patch.budget?.period === "total") {
    found.push(
      problem(
        ["patch", "budget", "period"],
        "LinkedIn campaigns here hold a daily budget."
      )
    );
  }
  if (patch.bid && patch.bid.kind === "automatic") {
    found.push(
      problem(["patch", "bid"], "LinkedIn campaigns here bid manually.")
    );
  }
  const { schedule } = patch;
  if (
    schedule &&
    (schedule.start === "on_execute" ||
      schedule.start === "on_turn_on" ||
      typeof schedule.end === "object")
  ) {
    found.push(
      problem(
        ["patch", "schedule"],
        "An edit takes calendar dates, not relative ones."
      )
    );
  }
  return found;
}

function editUpdate(
  patch: EditInput["patch"],
  target: AdObjectRef
): LinkedInUpdate {
  const resolved = patch.schedule
    ? resolveSchedule(patch.schedule, new Date())
    : undefined;
  const run = resolved ? runSchedule(resolved, new Date()) : undefined;
  const bidMax =
    patch.bid && patch.bid.kind !== "automatic" ? patch.bid.max : undefined;
  let update: LinkedInUpdate;
  if (target.level === "group") {
    update = {
      id: target.id,
      kind: "campaign",
      set: {
        ...(patch.budget
          ? {
              dailyBudget: {
                amount: moneyToNative(
                  patch.budget.amount,
                  "decimal_string"
                ) as string,
                currencyCode: patch.budget.amount.currency,
              },
            }
          : {}),
        ...(bidMax
          ? {
              unitCost: {
                amount: moneyToNative(bidMax, "decimal_string") as string,
                currencyCode: bidMax.currency,
              },
            }
          : {}),
        ...(patch.name ? { name: patch.name } : {}),
        ...(run ? { runSchedule: run } : {}),
      },
    };
  } else if (target.level === "campaign") {
    update = {
      id: target.id,
      kind: "campaignGroup",
      set: {
        ...(patch.name ? { name: patch.name } : {}),
        ...(run ? { runSchedule: run } : {}),
      },
    };
  } else {
    update = {
      id: target.id,
      kind: "creative",
      set: patch.name ? { name: patch.name } : {},
    };
  }
  return update;
}

function readAccount(
  _client: LinkedInAdConnectorClient,
  account: string
): Promise<AccountSpend> {
  return Promise.reject(
    new Error(
      `Reading every delivering campaign in ${account} is not supported yet on LinkedIn.`
    )
  );
}

async function readTree(
  client: LinkedInAdConnectorClient,
  _account: string,
  target: AdObjectRef
): Promise<GoverningSpend | { readonly reason: string }> {
  const campaignId = await campaignOf(client.api, target);
  if (!campaignId) {
    return {
      reason:
        "Reading a whole LinkedIn campaign group is not supported yet; read one of its campaigns.",
    };
  }
  const model = await readModel(client.api, campaignId);
  return "reason" in model ? model : governing(model);
}

function reconcile(
  _client: LinkedInAdConnectorClient,
  receipt: AdActionReceipt
): Promise<AdActionReceipt> {
  // Updates are safe to send again. A deployment's resume finds an
  // ambiguous create by its exact name before writing it again.
  return reconcileAdActionSteps(receipt, () => Promise.resolve("retry"));
}

export const linkedInAdsManifest: AdConnectorManifest<
  Id,
  LinkedInAdConnectorClient
> = {
  actions: {
    addAds,
    draft,
    edit,
    pause: stopAction("pause"),
    remove: stopAction("remove"),
    turnOn,
  } as AdConnectorManifest<Id, LinkedInAdConnectorClient>["actions"],
  audience: { geo: ["country", "native"], languages: true },
  bids: {
    automatic: {
      unsupported:
        "LinkedIn campaigns here bid manually, so turning one on can bound what it spends.",
    },
    capped: ["click", "thousand_impressions"],
    manual: ["click", "thousand_impressions"],
  },
  budgets: { daily: ["group"], total: [] },
  capabilities: {
    extensions: {
      ad: validateAdExtension,
      campaign: validateCampaignExtension,
    },
    rateLimit: {
      description: "LinkedIn limits calls per application and member per day.",
    },
  },
  classifyFailure: classifyLinkedInFailure,
  creatives: {
    kinds: ["image"],
    text: {
      bodies: { max: 1, maxLength: 600, min: 1 },
      headlines: { max: 1, maxLength: 200, min: 1 },
    },
  },
  displayName: "LinkedIn Ads",
  editable: {
    ad: [{ effect: "none", field: "name" }],
    campaign: [
      { effect: "none", field: "name" },
      { effect: "schedule", field: "schedule" },
    ],
    group: [
      { effect: "money", field: "budget" },
      { effect: "bid", field: "bid" },
      { effect: "none", field: "name" },
      { effect: "schedule", field: "schedule" },
    ],
  },
  effects: { readAccount, readTree },
  fixtures: { directory: "src/fixtures/ad-connector" },
  id: LINKEDIN_ADS_CONNECTOR_ID,
  levels: { ad: "creative", campaign: "campaign group", group: "campaign" },
  linkTracking,
  money: {
    currencies: ["AUD", "CAD", "EUR", "GBP", "NZD", "USD"],
    units: {
      "campaign.dailyBudget.amount": "decimal_string",
      "campaign.unitCost.amount": "decimal_string",
    },
  },
  objectives: OBJECTIVES,
  reconcile,
  statuses: {
    draft: "DRAFT",
    on: "ACTIVE",
    paused: "PAUSED",
    removed: { mode: "archive", status: "ARCHIVED" },
  },
};
