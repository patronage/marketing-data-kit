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
  AdActionStepDefinition,
  AddAdsInput,
  AdConnectorManifest,
  AdObjectRef,
  Money,
  AdPlanReview,
  AdSpec,
  BidEffect,
  CallToAction,
  CampaignSpec,
  ClassifiedFailure,
  CoreLevel,
  EditInput,
  ExtensionValidator,
  GoverningBudget,
  GoverningSpend,
  OmittedText,
  PlanContext,
  ResolvedSchedule,
  Schedule,
  SpecProblem,
  SpendEffect,
  TargetInput,
  TurnOnInput,
} from "@patronage/ad-connector-contract";
import {
  addMoney,
  currencyExponent,
  moneyFromMajor,
  moneyToMajor,
} from "@patronage/ad-connector-contract/money";
import { trackAdLink } from "@patronage/ad-connector-contract/tracking";

import {
  deployMetaCampaignPlan,
  MetaCampaignDeploymentRefusalError,
  previewMetaCampaignPlan,
} from "./campaign-deployment.js";
import type {
  MetaCampaignDeploymentPlan,
  MetaCampaignDeploymentReceipt,
  MetaCampaignPlanCallToActionType,
  MetaCampaignPlanCreativeAd,
} from "./campaign-deployment.js";
import { MetaAdsAmbiguousWriteError } from "./meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import { metaCurrencyOffset } from "./meta-ads-client.js";
import type { MetaAdsClient } from "./meta-ads-client.js";
import { MetaAdsDeadlineError } from "./meta-ads-deadline-error.js";
import { MetaAdsRateLimitError } from "./meta-ads-rate-limit-error.js";
import type {
  CreateAdSetInput,
  CreateCampaignInput,
  MetaCampaignBudgetState,
  MetaCampaignObjective,
  MetaMutationUpdateResult,
  MetaOptimizationGoal,
} from "./types.js";

export const META_ADS_CONNECTOR_ID = "meta_ads";
type Id = typeof META_ADS_CONNECTOR_ID;

/** What every Meta action runs with. */
export interface MetaAdConnectorClient {
  readonly api: MetaAdsClient;
  /**
   * Reads an image's bytes by its `ref`, so a plan pinned by `sha256` uploads
   * exactly the approved image. Without it, Meta fetches an https `ref`
   * itself and a pinned image is refused before any write.
   */
  readonly readAsset?: (ref: string) => Promise<ArrayBuffer>;
}

interface MetaExtension {
  readonly instagramUserId?: string;
  readonly pageId: string;
  readonly specialAdCategories: readonly string[];
  readonly specialAdCategoryCountry?: readonly string[];
}

interface DraftNative {
  readonly currency: string;
  readonly deployment: MetaCampaignDeploymentPlan;
  /** As written in the spec; `execute` resolves it and records the dates. */
  readonly schedule: Schedule;
}

interface AddAdsNative {
  readonly adSetId: string;
  readonly ads: readonly MetaCampaignPlanCreativeAd[];
}

interface UpdateNative {
  readonly updates: readonly MetaUpdate[];
}

type MetaUpdate =
  | {
      readonly id: string;
      readonly kind: "ad";
      readonly name?: string;
      readonly status?: "ACTIVE" | "ARCHIVED" | "PAUSED";
    }
  | {
      readonly dailyBudget?: number;
      readonly endTime?: string;
      readonly id: string;
      readonly kind: "adSet" | "campaign";
      readonly lifetimeBudget?: number;
      readonly startTime?: string;
      readonly status?: "ACTIVE" | "ARCHIVED" | "PAUSED";
    };

const OBJECTIVES: Readonly<
  Record<
    CampaignSpec["objective"],
    | {
        readonly objective: MetaCampaignObjective;
        readonly goal: MetaOptimizationGoal;
        readonly per: "click" | "thousand_impressions";
      }
    | { readonly unsupported: string }
  >
> = {
  awareness: {
    goal: "REACH",
    objective: "OUTCOME_AWARENESS",
    per: "thousand_impressions",
  },
  conversions: {
    unsupported:
      "Sales campaigns need a pixel and a conversion event, which this connector does not set up yet.",
  },
  engagement: {
    unsupported:
      "Engagement campaigns boost an existing post; use the boost workflow.",
  },
  leads: {
    unsupported:
      "Lead campaigns need an instant form or a pixel, which this connector does not set up yet.",
  },
  traffic: { goal: "LINK_CLICKS", objective: "OUTCOME_TRAFFIC", per: "click" },
};

const CALLS_TO_ACTION: Readonly<
  Partial<Record<CallToAction, MetaCampaignPlanCallToActionType>>
> = {
  apply_now: "APPLY_NOW",
  contact_us: "CONTACT_US",
  donate_now: "DONATE_NOW",
  get_quote: "GET_QUOTE",
  learn_more: "LEARN_MORE",
  sign_up: "SIGN_UP",
};

/** Ad locale keys from `search?type=adlocale`. Only verified keys are listed. */
const LOCALES: Readonly<Record<string, number>> = { en: 1001 };

const GRAPH_ID = /^\d+$/u;
const POLITICAL = "ISSUES_ELECTIONS_POLITICS";

const linkTracking = {
  defaults: { medium: "paid_social", source: "facebook" },
  field: "url_tags",
  mechanism: "native",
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
        "Meta needs { pageId, specialAdCategories } for the campaign."
      ),
    ];
  }
  const entry = value as Record<string, unknown>;
  const found: SpecProblem[] = [];
  if (typeof entry.pageId !== "string" || !GRAPH_ID.test(entry.pageId)) {
    found.push(
      problem([...path, "pageId"], "pageId must be a numeric Facebook Page id.")
    );
  }
  if (
    !(
      Array.isArray(entry.specialAdCategories) &&
      entry.specialAdCategories.every((item) => typeof item === "string")
    )
  ) {
    found.push(
      problem(
        [...path, "specialAdCategories"],
        "specialAdCategories must list Meta's categories, or be empty."
      )
    );
  }
  if (
    entry.instagramUserId !== undefined &&
    (typeof entry.instagramUserId !== "string" ||
      !GRAPH_ID.test(entry.instagramUserId))
  ) {
    found.push(
      problem(
        [...path, "instagramUserId"],
        "instagramUserId must be a numeric id."
      )
    );
  }
  if (
    entry.specialAdCategoryCountry !== undefined &&
    !Array.isArray(entry.specialAdCategoryCountry)
  ) {
    found.push(
      problem(
        [...path, "specialAdCategoryCountry"],
        "specialAdCategoryCountry must list ISO country codes."
      )
    );
  }
  for (const key of Object.keys(entry)) {
    if (
      ![
        "instagramUserId",
        "pageId",
        "specialAdCategories",
        "specialAdCategoryCountry",
      ].includes(key)
    ) {
      found.push(
        problem(
          [...path, key],
          `Meta takes no campaign extension named ${key}.`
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
  if (typeof value !== "object" || value === null) {
    return [
      problem(path, "Meta's ad extension is { pageId, instagramUserId? }."),
    ];
  }
  const entry = value as Record<string, unknown>;
  return Object.entries(entry).flatMap(([key, item]) => {
    if (key !== "pageId" && key !== "instagramUserId") {
      return [
        problem([...path, key], `Meta takes no ad extension named ${key}.`),
      ];
    }
    return typeof item === "string" && GRAPH_ID.test(item)
      ? []
      : [problem([...path, key], `${key} must be a numeric id.`)];
  });
};

export function classifyMetaFailure(error: unknown): ClassifiedFailure {
  const detail = error instanceof Error ? error.message : String(error);
  if (
    error instanceof MetaAdsAmbiguousWriteError ||
    error instanceof MetaAdsDeadlineError
  ) {
    return { detail, kind: "provider", outcome: "ambiguous" };
  }
  if (error instanceof MetaAdsRateLimitError) {
    return {
      detail,
      kind: "rate_limit",
      outcome: "failed",
      ...(error.fbtraceId ? { providerRequestId: error.fbtraceId } : {}),
    };
  }
  if (error instanceof MetaAdsApiError) {
    const requestId = error.fbtraceId
      ? { providerRequestId: error.fbtraceId }
      : {};
    if (error.code === 190 || error.type === "OAuthException") {
      return {
        detail,
        kind: "authentication",
        outcome: "failed",
        ...requestId,
      };
    }
    if (
      error.code === 10 ||
      error.code === 200 ||
      (error.code !== undefined && error.code >= 200 && error.code < 300)
    ) {
      return { detail, kind: "permission", outcome: "failed", ...requestId };
    }
    if (error.code === 100) {
      return { detail, kind: "validation", outcome: "failed", ...requestId };
    }
    return { detail, kind: "provider", outcome: "failed", ...requestId };
  }
  if (error instanceof MetaCampaignDeploymentRefusalError) {
    return { detail, kind: "validation", outcome: "failed" };
  }
  return { detail, kind: "provider", outcome: "failed" };
}

function metaExtension(spec: {
  readonly extensions?: Readonly<Record<string, unknown>>;
}): MetaExtension {
  return spec.extensions?.[META_ADS_CONNECTOR_ID] as MetaExtension;
}

/** Meta writes money as a number of major units scaled by its own offset. */
function metaMajor(money: { amount: string; currency: string }): number {
  return moneyToMajor(money);
}

function precisionProblems(spec: CampaignSpec): SpecProblem[] {
  const offset = metaCurrencyOffset(spec.currency);
  const exponent = currencyExponent(spec.currency);
  if ((offset === 100 && exponent > 2) || (offset === 1 && exponent > 0)) {
    return [
      problem(
        ["currency"],
        `Meta counts ${spec.currency} in units of 1/${offset}, which cannot hold every ${spec.currency} amount exactly; not supported yet.`
      ),
    ];
  }
  return [];
}

function trackedAd(
  spec: Pick<CampaignSpec, "name" | "tracking">,
  ad: AdSpec,
  groupName: string,
  context: PlanContext<MetaAdConnectorClient>
): { finalUrl: string; nativeQuery?: string; url: string } {
  return trackAdLink({
    ad,
    campaign: spec,
    group: { name: groupName },
    mechanism: linkTracking,
    ...(context.tracking ? { policy: context.tracking } : {}),
  });
}

function planAd(
  ad: AdSpec,
  adSetRef: string,
  extension: MetaExtension,
  link: { nativeQuery?: string; url: string }
): MetaCampaignPlanCreativeAd {
  if (ad.creative.kind !== "image") {
    throw new Error("Only image creatives reach planAd.");
  }
  const callToActionType =
    CALLS_TO_ACTION[ad.callToAction ?? "learn_more"] ?? "LEARN_MORE";
  return {
    adsetId: adSetRef,
    creative: {
      callToActionType,
      headline: ad.text.headlines[0] ?? "",
      images: [
        {
          filename: `${ad.id}.image`,
          label: "image",
          sha256: ad.creative.sha256,
          sourceUrl: ad.creative.ref,
        },
      ],
      ...(extension.instagramUserId
        ? { instagramUserId: extension.instagramUserId }
        : {}),
      linkUrl: link.url,
      name: ad.name,
      pageId: extension.pageId,
      primaryText: ad.text.bodies[0] ?? "",
      ...(link.nativeQuery ? { urlTags: link.nativeQuery } : {}),
    },
    name: ad.name,
    status: "PAUSED",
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
            `Meta link ads offer no ${ad.callToAction} button here.`
          ),
        ]
      : []
  );
}

function omittedReview(
  omitted: readonly OmittedText[]
): AdPlanReview["omittedText"] {
  return omitted.map(({ ad, field, text }) => ({ ad, field, text }));
}

function authorizationOf(
  extension: MetaExtension | undefined
): "connection" | "person" {
  return extension?.specialAdCategories.includes(POLITICAL)
    ? "person"
    : "connection";
}

type SupportedObjective = Exclude<
  (typeof OBJECTIVES)[CampaignSpec["objective"]],
  { readonly unsupported: string }
>;

function draftRefusals(
  spec: CampaignSpec,
  mapping: SupportedObjective,
  campaignLevel: boolean
): { budgetOnCampaign: boolean; found: SpecProblem[] } {
  const found: SpecProblem[] = [...precisionProblems(spec)];
  const bids = [
    spec.bid,
    ...spec.groups.flatMap((group) => (group.bid ? [group.bid] : [])),
  ];
  for (const bid of bids) {
    if (bid.kind === "capped" && bid.per !== mapping.per) {
      found.push(
        problem(
          ["bid", "per"],
          `A Meta ${spec.objective} campaign caps its bid per ${mapping.per}.`
        )
      );
    }
  }
  const capped = bids.some((bid) => bid.kind === "capped");
  // Meta takes a bid cap only on ad sets, and an ad set under a campaign
  // budget cannot set one: the one-group rule moves the budget down.
  let budgetOnCampaign = campaignLevel;
  if (budgetOnCampaign && capped) {
    if (spec.groups.length === 1) {
      budgetOnCampaign = false;
    } else {
      found.push(
        problem(
          ["budget"],
          "Meta caps bids on ad sets, which cannot then share a campaign budget; put a budget on each group."
        )
      );
    }
  }
  for (const [index, group] of spec.groups.entries()) {
    found.push(
      ...adProblems(group.ads, (adIndex) => ["groups", index, "ads", adIndex])
    );
  }
  const languages = [...(spec.audience.languages ?? [])];
  for (const [index, language] of languages.entries()) {
    if (LOCALES[language] === undefined) {
      found.push(
        problem(
          ["audience", "languages", index],
          `Meta's ad locale for ${language} is not mapped yet.`
        )
      );
    }
  }
  return { budgetOnCampaign, found };
}

async function planDraft(
  spec: CampaignSpec,
  context: PlanContext<MetaAdConnectorClient>
): Promise<AdActionPlan<DraftNative> | ReturnType<typeof refuse>> {
  const account = await context.client.api.getAdAccount();
  const prepared = prepareSpecFor(metaAdsManifest, spec, account.currency);
  if ("problems" in prepared) {
    return refuse(META_ADS_CONNECTOR_ID, prepared.problems);
  }
  const mapping = OBJECTIVES[spec.objective];
  if ("unsupported" in mapping) {
    return refuse(META_ADS_CONNECTOR_ID, [
      problem(["objective"], mapping.unsupported),
    ]);
  }
  const extension = metaExtension(spec);
  const { budgetOnCampaign, found } = draftRefusals(
    spec,
    mapping,
    prepared.budgetLevel === "campaign"
  );
  if (found.length > 0) {
    return refuse(META_ADS_CONNECTOR_ID, found);
  }
  const campaignBudget = budgetOnCampaign ? spec.budget : undefined;
  const campaign: CreateCampaignInput = {
    ...(campaignBudget
      ? { bidStrategy: "LOWEST_COST_WITHOUT_CAP" }
      : { isAdSetBudgetSharingEnabled: false }),
    ...(campaignBudget?.period === "daily"
      ? { dailyBudget: metaMajor(campaignBudget.amount) }
      : {}),
    ...(campaignBudget?.period === "total"
      ? { lifetimeBudget: metaMajor(campaignBudget.amount) }
      : {}),
    name: spec.name,
    objective: mapping.objective,
    specialAdCategories: [...extension.specialAdCategories],
    ...(extension.specialAdCategoryCountry
      ? { specialAdCategoryCountry: [...extension.specialAdCategoryCountry] }
      : {}),
    status: "PAUSED",
  };
  const links: { ad: string; url: string }[] = [];
  const ads: MetaCampaignPlanCreativeAd[] = [];
  const adSets: CreateAdSetInput[] = spec.groups.map((group, index) => {
    const audience = group.audience ?? spec.audience;
    const bid = group.bid ?? spec.bid;
    const budget = budgetOnCampaign ? undefined : (group.budget ?? spec.budget);
    for (const ad of group.ads) {
      const link = trackedAd(spec, ad, group.name, context);
      links.push({ ad: ad.id, url: link.finalUrl });
      ads.push(planAd(ad, `$adSetId${index + 1}`, extension, link));
    }
    const locales = (audience.languages ?? []).flatMap((language) =>
      LOCALES[language] === undefined ? [] : [LOCALES[language]]
    );
    return {
      ...(bid.kind === "capped"
        ? {
            bidAmount: metaMajor(bid.max),
            bidStrategy: "LOWEST_COST_WITH_BID_CAP" as const,
          }
        : {}),
      ...(bid.kind === "automatic" && !budgetOnCampaign
        ? { bidStrategy: "LOWEST_COST_WITHOUT_CAP" as const }
        : {}),
      billingEvent: "IMPRESSIONS",
      campaignId: "$campaignId",
      ...(budget?.period === "daily"
        ? { dailyBudget: metaMajor(budget.amount) }
        : {}),
      ...(budget?.period === "total"
        ? { lifetimeBudget: metaMajor(budget.amount) }
        : {}),
      ...(mapping.objective === "OUTCOME_TRAFFIC"
        ? { destinationType: "WEBSITE" }
        : {}),
      name: group.name,
      optimizationGoal: mapping.goal,
      status: "PAUSED",
      targeting: {
        geo_locations: {
          countries: audience.locations.include.flatMap((target) =>
            target.kind === "country" ? [target.code] : []
          ),
        },
        ...(locales.length > 0 ? { locales } : {}),
      },
    };
  });
  const native: DraftNative = {
    currency: spec.currency,
    deployment: { adSets, ads, campaign, tracking: false },
    schedule: spec.schedule,
  };
  return createAdActionPlan({
    account: context.account,
    action: "draft",
    authorization: authorizationOf(extension),
    connector: META_ADS_CONNECTOR_ID,
    effect: inertSpendEffect(),
    native,
    review: {
      links,
      notes: [
        ...(spec.budget && !budgetOnCampaign
          ? [
              "Meta caps bids on ad sets, so the campaign's budget sits on its one ad set.",
            ]
          : []),
        "Schedule dates are sent in UTC.",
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
      omittedText: omittedReview(prepared.omittedText),
      summary: `Create "${spec.name}" on Meta with ${spec.groups.length} ad set(s), all paused.`,
    },
  });
}

function metaTime(date: string, endOfDay: boolean): string {
  return `${date}T${endOfDay ? "23:59:59" : "00:00:00"}+0000`;
}

function scheduled(
  deployment: MetaCampaignDeploymentPlan,
  resolved: ResolvedSchedule
): MetaCampaignDeploymentPlan {
  const times = {
    ...(resolved.start ? { startTime: metaTime(resolved.start, false) } : {}),
    ...(resolved.end ? { endTime: metaTime(resolved.end, true) } : {}),
  };
  const campaignHasLifetime = deployment.campaign.lifetimeBudget !== undefined;
  return {
    ...deployment,
    adSets: (deployment.adSets ?? []).map((adSet) => ({ ...adSet, ...times })),
    campaign: campaignHasLifetime
      ? { ...deployment.campaign, ...times }
      : deployment.campaign,
  };
}

function wrapDeployment(
  plan: AdActionPlan,
  operationId: string,
  native: MetaCampaignDeploymentReceipt,
  resolved: ResolvedSchedule | undefined
): AdActionReceipt {
  return {
    native,
    operationId,
    operationKind: plan.action,
    planFingerprint: plan.fingerprint,
    provider: META_ADS_CONNECTOR_ID,
    ...(resolved ? { resolvedSchedule: resolved } : {}),
    status: native.status,
    steps: native.steps.map((step) => ({ ...step })),
  };
}

function assertSameIdentity(
  plan: AdActionPlan,
  operationId: string,
  receipt: AdActionReceipt | undefined
): void {
  if (!receipt) {
    return;
  }
  if (
    receipt.planFingerprint !== plan.fingerprint ||
    receipt.operationId !== operationId ||
    receipt.operationKind !== plan.action ||
    receipt.provider !== plan.connector
  ) {
    throw new Error(
      "The resume receipt belongs to another operation, plan or connector."
    );
  }
}

async function runDeployment(
  plan: AdActionPlan,
  deployment: MetaCampaignDeploymentPlan,
  input: Parameters<AdAction<MetaAdConnectorClient, unknown>["execute"]>[1],
  resolved: ResolvedSchedule | undefined
): Promise<AdActionReceipt> {
  assertSameIdentity(plan, input.operationId, input.resumeReceipt);
  const { readAsset } = input.client;
  try {
    const result = await deployMetaCampaignPlan(input.client.api, deployment, {
      ...(readAsset ? { fetchImage: readAsset } : {}),
      operationId: input.operationId,
      ...(input.resumeReceipt?.native
        ? {
            resumeReceipt: input.resumeReceipt
              .native as MetaCampaignDeploymentReceipt,
          }
        : {}),
      validateBeforeCreate: true,
    });
    return wrapDeployment(plan, input.operationId, result.receipt, resolved);
  } catch (error) {
    if (!(error instanceof MetaCampaignDeploymentRefusalError)) {
      throw error;
    }
    return {
      operationId: input.operationId,
      operationKind: plan.action,
      planFingerprint: plan.fingerprint,
      provider: META_ADS_CONNECTOR_ID,
      status: "failed",
      steps: [
        {
          attempted: false,
          failureDetail: error.message,
          key: "preflight",
          status: "failed",
        },
      ],
    };
  }
}

const draft: AdAction<MetaAdConnectorClient, CampaignSpec, DraftNative> = {
  execute: (plan, input) => {
    const resolved =
      input.resumeReceipt?.resolvedSchedule ??
      resolveSchedule(plan.native.schedule, input.now ?? new Date());
    return runDeployment(
      plan,
      scheduled(plan.native.deployment, resolved),
      input,
      resolved
    );
  },
  plan: planDraft,
  validate: async (plan, client) => {
    try {
      const resolved = resolveSchedule(plan.native.schedule, new Date());
      const deployment = scheduled(plan.native.deployment, resolved);
      await previewMetaCampaignPlan(deployment, { operationId: "validate" });
      const result = await client.api.validateCreate({
        input: deployment.campaign,
        kind: "campaign",
      });
      return {
        ...(result.providerRequestId
          ? { providerRequestId: result.providerRequestId }
          : {}),
        status: result.success ? "valid" : "invalid",
      };
    } catch (error) {
      return {
        detail: error instanceof Error ? error.message : String(error),
        status: "invalid",
      };
    }
  },
};

/**
 * The approved bytes of an image pinned by sha256. Meta never fetches the
 * URL itself here, so what uploads is what the plan was approved with.
 */
async function pinnedImageBytes(
  image: MetaCampaignPlanCreativeAd["creative"]["images"][number] | undefined,
  readAsset: MetaAdConnectorClient["readAsset"]
): Promise<ArrayBuffer> {
  if (!(image?.sourceUrl && image.sha256 && readAsset)) {
    throw new Error(
      "Each image is pinned by sha256, so its bytes must be read with readAsset."
    );
  }
  const bytes = await readAsset(image.sourceUrl);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...digest]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  if (hex !== image.sha256) {
    throw new Error(
      `Image ${image.label} does not match its sha256 pin; it changed since the plan.`
    );
  }
  return bytes;
}

const addAds: AdAction<MetaAdConnectorClient, AddAdsInput, AddAdsNative> = {
  execute: (plan, input) => {
    assertSameIdentity(plan, input.operationId, input.resumeReceipt);
    const { api, readAsset } = input.client;
    const steps: AdActionStepDefinition<MetaAdConnectorClient>[] = [];
    for (const [index, ad] of plan.native.ads.entries()) {
      const [image] = ad.creative.images;
      steps.push(
        {
          key: `image:${index + 1}`,
          run: async () => {
            const bytes = await pinnedImageBytes(image, readAsset);
            const uploaded = await api.uploadAdImage({
              bytes,
              filename: image?.filename ?? `${ad.name}.image`,
            });
            const hash = Object.values(uploaded.images ?? {})[0]?.hash;
            if (!hash) {
              throw new MetaAdsAmbiguousWriteError({
                method: "POST",
                path: "adimages",
              });
            }
            return { providerResourceId: hash };
          },
        },
        {
          key: `creative:${index + 1}`,
          run: async (_client, earlier) => {
            const created = await api.createAdCreative({
              name: ad.creative.name ?? ad.name,
              objectStorySpec: {
                link_data: {
                  call_to_action: {
                    type: ad.creative.callToActionType,
                    value: { link: ad.creative.linkUrl },
                  },
                  image_hash: earlier.get(`image:${index + 1}`) ?? "",
                  link: ad.creative.linkUrl,
                  message: ad.creative.primaryText,
                  name: ad.creative.headline,
                },
                page_id: ad.creative.pageId,
              },
              ...(ad.creative.urlTags ? { urlTags: ad.creative.urlTags } : {}),
            });
            return { providerResourceId: created.id };
          },
          stableIdentity: ad.creative.name ?? ad.name,
        },
        {
          key: `ad:${index + 1}`,
          run: async (_client, earlier) => {
            const created = await api.createAd({
              adsetId: plan.native.adSetId,
              creativeId: earlier.get(`creative:${index + 1}`) ?? "",
              name: ad.name,
              status: "PAUSED",
            });
            return { providerResourceId: created.id };
          },
          stableIdentity: ad.name,
        }
      );
    }
    return runAdActionSteps({
      classifyFailure: classifyMetaFailure,
      execute: input,
      plan,
      steps,
    });
  },
  plan: async (input, context) => {
    const prepared = prepareAdsFor(metaAdsManifest, input.ads);
    if ("problems" in prepared) {
      return refuse(META_ADS_CONNECTOR_ID, prepared.problems);
    }
    if (input.group.level !== "group") {
      return refuse(META_ADS_CONNECTOR_ID, [
        problem(["group"], "Ads are added to an ad set (the group level)."),
      ]);
    }
    const adSet = await context.client.api.getAdSet({
      adSetId: input.group.id,
    });
    const campaign = await context.client.api.getCampaign({
      campaignId: adSet.campaign_id,
    });
    const extension = metaExtension(input.ads[0] ?? {}) ?? metaExtension({});
    const found = adProblems(prepared.ads, (index) => ["ads", index]);
    const pageIds = prepared.ads.map((ad) => metaExtension(ad)?.pageId);
    if (
      pageIds.some((pageId) => pageId === undefined || !GRAPH_ID.test(pageId))
    ) {
      found.push(
        problem(
          ["ads"],
          "Each Meta ad needs extensions.meta_ads.pageId, the Page it runs from."
        )
      );
    }
    if (!context.client.readAsset) {
      found.push(
        problem(
          ["ads"],
          "Adding Meta ads needs readAsset, so each image uploads the bytes its sha256 pins."
        )
      );
    }
    if (found.length > 0) {
      return refuse(META_ADS_CONNECTOR_ID, found);
    }
    const campaignName = input.campaignName ?? campaign.name ?? "";
    const links: { ad: string; url: string }[] = [];
    const ads = prepared.ads.map((ad) => {
      const link = trackAdLink({
        ad,
        campaign: {
          name: campaignName,
          ...(input.tracking ? { tracking: input.tracking } : {}),
        },
        group: { name: adSet.name ?? "" },
        mechanism: linkTracking,
        ...(context.tracking ? { policy: context.tracking } : {}),
      });
      links.push({ ad: ad.id, url: link.finalUrl });
      return planAd(ad, input.group.id, metaExtension(ad) ?? extension, link);
    });
    return createAdActionPlan({
      account: context.account,
      action: "addAds",
      authorization: "connection",
      connector: META_ADS_CONNECTOR_ID,
      effect: inertSpendEffect(),
      native: { adSetId: input.group.id, ads },
      review: {
        links,
        notes: [],
        objects: prepared.ads.map((ad) => ({
          level: "ad" as const,
          name: ad.name,
          state: "paused" as const,
        })),
        omittedText: omittedReview(prepared.omittedText),
        summary: `Add ${ads.length} paused ad(s) to the ad set "${adSet.name ?? input.group.id}".`,
      },
      target: input.group,
    });
  },
  validate: async (plan, client) => {
    try {
      await client.api.getAdSet({ adSetId: plan.native.adSetId });
      return { status: "valid" };
    } catch (error) {
      return {
        detail: error instanceof Error ? error.message : String(error),
        status: "invalid",
      };
    }
  },
};

// The tree model: what governs spend under one campaign.

interface TreeNode {
  ads: { id: string; on: boolean }[];
  bid: BidEffect;
  daily?: number;
  ends: boolean;
  id: string;
  lifetime?: number;
  on: boolean;
}

interface TreeModel {
  campaign: Omit<TreeNode, "ads" | "bid">;
  currency: string;
  groups: TreeNode[];
}

const LIVE = "ACTIVE";

function minorOf(raw: unknown): number | undefined {
  if (
    raw === undefined ||
    raw === null ||
    raw === "" ||
    raw === "0" ||
    raw === 0
  ) {
    return undefined;
  }
  const text = String(raw);
  if (!/^\d+$/u.test(text)) {
    throw new Error("Meta returned an unreadable budget.");
  }
  return Number(text);
}

function majorOf(raw: unknown, currency: string): number | undefined {
  const minor = minorOf(raw);
  return minor === undefined ? undefined : minor / metaCurrencyOffset(currency);
}

function modelOf(
  state: MetaCampaignBudgetState,
  currency: string
): TreeModel | { reason: string } {
  if (!state.complete) {
    return { reason: "Meta returned an incomplete campaign tree." };
  }
  if (
    state.budgetSchedules.length > 0 ||
    state.adSets.some((adSet) => adSet.budgetSchedules.length > 0)
  ) {
    return {
      reason:
        "The campaign has scheduled budget changes, which this connector does not model yet.",
    };
  }
  try {
    const campaignBid = state.campaign.bid_strategy;
    return {
      campaign: {
        ...(majorOf(state.campaign.daily_budget, currency) === undefined
          ? {}
          : { daily: majorOf(state.campaign.daily_budget, currency) }),
        ends:
          typeof state.campaign.stop_time === "string" &&
          state.campaign.stop_time !== "",
        id: state.campaign.id,
        ...(majorOf(state.campaign.lifetime_budget, currency) === undefined
          ? {}
          : { lifetime: majorOf(state.campaign.lifetime_budget, currency) }),
        on: state.campaign.status === LIVE,
      },
      currency,
      groups: state.adSets.map((adSet) => {
        const strategy = adSet.bid_strategy ?? campaignBid;
        const amount = majorOf(adSet.bid_amount, currency);
        const bid: BidEffect =
          strategy === "LOWEST_COST_WITH_BID_CAP" && amount !== undefined
            ? {
                kind: "capped",
                max: moneyFromMajor(amount, currency),
                per: "result",
              }
            : { kind: "automatic" };
        const daily = majorOf(adSet.daily_budget, currency);
        const lifetime = majorOf(adSet.lifetime_budget, currency);
        return {
          ads: adSet.ads.map((ad) => ({
            id: String(ad.id ?? ""),
            on: ad.status === LIVE,
          })),
          bid,
          ...(daily === undefined ? {} : { daily }),
          ends: typeof adSet.end_time === "string" && adSet.end_time !== "",
          id: adSet.id,
          ...(lifetime === undefined ? {} : { lifetime }),
          on: adSet.status === LIVE,
        };
      }),
    };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

function addMajor(
  existing: Money | undefined,
  major: number | undefined,
  currency: string
): Money | undefined {
  if (major === undefined) {
    return existing;
  }
  const amount = moneyFromMajor(major, currency);
  return existing ? addMoney(existing, amount) : amount;
}

const STATUS_WORDS = {
  pause: { state: "paused", verb: "Pause" },
  remove: { state: "removed", verb: "Archive" },
  turnOn: { state: "on", verb: "Turn on" },
} as const;

function statusEffect(
  kind: "pause" | "remove" | "turnOn",
  model: TreeModel | { readonly reason: string },
  spec: RecheckSpec
): SpendEffect {
  if ("reason" in model) {
    return kind === "turnOn" ? unprovable(model.reason) : inertSpendEffect();
  }
  const effect = effectFor(model, spec);
  return kind === "turnOn" || effect.status === "unprovable"
    ? effect
    : { ...effect, turnsOn: [] };
}

function addBudget(
  into: GoverningBudget | null,
  spender: { daily?: number; ends: boolean; lifetime?: number },
  currency: string
): GoverningBudget | null {
  if (spender.daily === undefined && spender.lifetime === undefined) {
    return into;
  }
  const current = into ?? {};
  const daily = addMajor(current.daily, spender.daily, currency);
  const total = addMajor(current.total, spender.lifetime, currency);
  const uncapped =
    current.uncappedTotal === true ||
    (spender.daily !== undefined && !spender.ends);
  return {
    ...(daily ? { daily } : {}),
    ...(total ? { total } : {}),
    ...(uncapped ? { uncappedTotal: true as const } : {}),
  };
}

function governing(model: TreeModel): GoverningSpend {
  const delivering = model.campaign.on
    ? model.groups.filter((group) => group.on && group.ads.some((ad) => ad.on))
    : [];
  if (delivering.length === 0) {
    return { bid: { kind: "none" }, budget: null };
  }
  let budget: GoverningBudget | null = addBudget(
    null,
    model.campaign,
    model.currency
  );
  let bid: BidEffect = { kind: "none" };
  for (const group of delivering) {
    budget = addBudget(budget, group, model.currency);
    bid = highestBid(bid, group.bid);
  }
  return { bid, budget };
}

interface Located {
  campaignId: string;
  name: string;
}

async function locate(
  api: MetaAdsClient,
  target: AdObjectRef
): Promise<Located> {
  if (target.level === "campaign") {
    const campaign = await api.getCampaign({ campaignId: target.id });
    return { campaignId: campaign.id, name: campaign.name ?? campaign.id };
  }
  if (target.level === "group") {
    const adSet = await api.getAdSet({ adSetId: target.id });
    return { campaignId: adSet.campaign_id, name: adSet.name ?? adSet.id };
  }
  const ad = await api.getAd({ adId: target.id });
  return { campaignId: ad.campaign_id, name: ad.name ?? ad.id };
}

async function readModel(
  client: MetaAdConnectorClient,
  campaignId: string
): Promise<TreeModel | { reason: string }> {
  const [account, state] = await Promise.all([
    client.api.getAdAccount(),
    client.api.getCampaignBudgetState({ campaignId }),
  ]);
  return modelOf(state, account.currency);
}

type StatusChange = "ACTIVE" | "ARCHIVED" | "PAUSED";

/** The objects a status change touches: the target, or its whole tree. */
function touched(
  model: TreeModel,
  target: AdObjectRef,
  tree: boolean
): AdObjectRef[] {
  if (target.level === "ad") {
    return [target];
  }
  if (target.level === "group") {
    const group = model.groups.find(({ id }) => id === target.id);
    return [
      target,
      ...(tree && group
        ? group.ads.map(({ id }) => ({ id, level: "ad" as const }))
        : []),
    ];
  }
  return [
    target,
    ...(tree
      ? model.groups.flatMap((group) => [
          { id: group.id, level: "group" as const },
          ...group.ads.map(({ id }) => ({ id, level: "ad" as const })),
        ])
      : []),
  ];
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

function withStatus(
  model: TreeModel,
  refs: readonly AdObjectRef[],
  on: boolean
): TreeModel {
  const ids = new Set(refs.map(({ id, level }) => `${level}:${id}`));
  const has = (level: CoreLevel, id: string): boolean =>
    ids.has(`${level}:${id}`);
  return {
    ...model,
    campaign: {
      ...model.campaign,
      on: has("campaign", model.campaign.id) ? on : model.campaign.on,
    },
    groups: model.groups.map((group) => ({
      ...group,
      ads: group.ads.map((ad) => ({
        ...ad,
        on: has("ad", ad.id) ? on : ad.on,
      })),
      on: has("group", group.id) ? on : group.on,
    })),
  };
}

function statusUpdates(
  refs: readonly AdObjectRef[],
  status: StatusChange
): MetaUpdate[] {
  return refs.map((ref) =>
    ref.level === "ad"
      ? { id: ref.id, kind: "ad" as const, status }
      : {
          id: ref.id,
          kind:
            ref.level === "group" ? ("adSet" as const) : ("campaign" as const),
          status,
        }
  );
}

function updateStep(
  update: MetaUpdate
): AdActionStepDefinition<MetaAdConnectorClient> {
  return {
    key: `update:${update.kind}:${update.id}`,
    run: async ({ api }) => {
      const { id, kind, ...fields } = update;
      let result: MetaMutationUpdateResult;
      if (kind === "ad") {
        result = await api.updateAd({ adId: id, ...fields });
      } else if (kind === "adSet") {
        result = await api.updateAdSet({ adSetId: id, ...fields });
      } else {
        result = await api.updateCampaign({ campaignId: id, ...fields });
      }
      if (result?.success === false) {
        throw new MetaAdsApiError({
          fbtrace_id: result.providerRequestId,
          message: "Meta update did not report success.",
        });
      }
      if (result?.success !== true) {
        throw new MetaAdsAmbiguousWriteError({ method: "POST", path: `/${id}` });
      }
      return {
        providerRequestId: result.providerRequestId,
        providerResourceId: id,
      };
    },
  };
}

async function recheck(
  client: MetaAdConnectorClient,
  plan: AdActionPlan<UpdateNative & { readonly recheck?: RecheckSpec }>
): Promise<SpendEffect> {
  const spec = plan.native.recheck;
  if (!(spec && plan.target)) {
    return plan.effect;
  }
  const model = await readModel(client, spec.campaignId);
  if ("reason" in model) {
    return unprovable(model.reason);
  }
  return effectFor(model, spec);
}

interface RecheckSpec {
  readonly campaignId: string;
  readonly kind: "budget" | "status";
  readonly budget?: {
    readonly daily?: number;
    readonly lifetime?: number;
    readonly target: AdObjectRef;
  };
  readonly on?: boolean;
  readonly refs?: readonly AdObjectRef[];
}

function effectFor(model: TreeModel, spec: RecheckSpec): SpendEffect {
  const before = governing(model);
  if (spec.kind === "status") {
    const refs = spec.refs ?? [];
    const after = governing(withStatus(model, refs, spec.on === true));
    const turnsOn = spec.on ? refs.filter((ref) => !isOn(model, ref)) : [];
    return computedSpendEffect(before, after, turnsOn);
  }
  const change = spec.budget;
  if (!change) {
    return computedSpendEffect(before, before, []);
  }
  const apply = <T extends { daily?: number; id: string; lifetime?: number }>(
    entry: T,
    level: CoreLevel
  ): T => {
    if (change.target.level !== level || change.target.id !== entry.id) {
      return entry;
    }
    const { daily: _daily, lifetime: _lifetime, ...rest } = entry;
    return {
      ...rest,
      ...(change.daily === undefined ? {} : { daily: change.daily }),
      ...(change.lifetime === undefined ? {} : { lifetime: change.lifetime }),
    } as T;
  };
  const after = governing({
    ...model,
    campaign: apply(model.campaign, "campaign"),
    groups: model.groups.map((group) => apply(group, "group")),
  });
  return computedSpendEffect(before, after, []);
}

function runUpdates(
  plan: AdActionPlan<UpdateNative & { readonly recheck?: RecheckSpec }>,
  input: Parameters<AdAction<MetaAdConnectorClient, unknown>["execute"]>[1],
  withRecheck: boolean
): Promise<AdActionReceipt> {
  return runAdActionSteps({
    classifyFailure: classifyMetaFailure,
    execute: input,
    plan,
    ...(withRecheck ? { recheck: () => recheck(input.client, plan) } : {}),
    steps: plan.native.updates.map(updateStep),
  });
}

function statusAction(
  kind: "pause" | "remove" | "turnOn",
  status: StatusChange
): AdAction<
  MetaAdConnectorClient,
  TargetInput | TurnOnInput,
  UpdateNative & { readonly recheck?: RecheckSpec }
> {
  const { state, verb } = STATUS_WORDS[kind];
  return {
    execute: (plan, input) => runUpdates(plan, input, kind === "turnOn"),
    plan: async (input, context) => {
      const tree = "scope" in input && input.scope === "tree";
      const located = await locate(context.client.api, input.target);
      const model = await readModel(context.client, located.campaignId);
      const refs =
        "reason" in model ? [input.target] : touched(model, input.target, tree);
      const spec: RecheckSpec = {
        campaignId: located.campaignId,
        kind: "status",
        on: kind === "turnOn",
        refs,
      };
      return createAdActionPlan({
        account: context.account,
        action: kind,
        authorization: "connection",
        connector: META_ADS_CONNECTOR_ID,
        effect: statusEffect(kind, model, spec),
        native: { recheck: spec, updates: statusUpdates(refs, status) },
        review: {
          links: [],
          notes:
            kind === "remove"
              ? [
                  "Meta archives the object; it stops delivering and cannot turn on again.",
                ]
              : [],
          objects: refs.map((ref) => ({
            id: ref.id,
            level: ref.level,
            name: ref.id === input.target.id ? located.name : ref.id,
            state,
          })),
          omittedText: [],
          summary: `${verb} "${located.name}"${tree ? " and everything under it" : ""}.`,
        },
        target: input.target,
      });
    },
    validate: async (plan, client) => {
      const current = await recheck(client, plan);
      return spendEffectsEqual(plan.effect, current) || plan.action !== "turnOn"
        ? { status: "valid" }
        : {
            detail: "The spend effect changed since the plan.",
            status: "stale",
          };
    },
  };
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
          `Meta cannot edit ${key} on ${metaAdsManifest.levels[target.level]}s through this connector.`
        )
      );
    }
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
  target: AdObjectRef,
  budget: RecheckSpec["budget"]
): MetaUpdate {
  if (target.level === "ad") {
    return {
      id: target.id,
      kind: "ad",
      ...(patch.name ? { name: patch.name } : {}),
    };
  }
  const schedule = patch.schedule
    ? resolveSchedule(patch.schedule, new Date(0))
    : undefined;
  return {
    id: target.id,
    kind: target.level === "group" ? "adSet" : "campaign",
    ...(budget?.daily === undefined ? {} : { dailyBudget: budget.daily }),
    ...(budget?.lifetime === undefined
      ? {}
      : { lifetimeBudget: budget.lifetime }),
    ...(schedule?.start ? { startTime: metaTime(schedule.start, false) } : {}),
    ...(schedule?.end ? { endTime: metaTime(schedule.end, true) } : {}),
  };
}

const edit: AdAction<
  MetaAdConnectorClient,
  EditInput,
  UpdateNative & { readonly recheck?: RecheckSpec }
> = {
  execute: (plan, input) => runUpdates(plan, input, true),
  plan: async ({ patch, target }, context) => {
    const allowed = new Set(
      metaAdsManifest.editable[target.level].map(({ field }) => field)
    );
    const account = await context.client.api.getAdAccount();
    const found = editRefusals(patch, target, account.currency, allowed);
    if (found.length > 0) {
      return refuse(META_ADS_CONNECTOR_ID, found);
    }
    const located = await locate(context.client.api, target);
    const model = await readModel(context.client, located.campaignId);
    const budget: RecheckSpec["budget"] = patch.budget
      ? {
          ...(patch.budget.period === "daily"
            ? { daily: metaMajor(patch.budget.amount) }
            : { lifetime: metaMajor(patch.budget.amount) }),
          target,
        }
      : undefined;
    const spec: RecheckSpec = {
      budget,
      campaignId: located.campaignId,
      kind: "budget",
    };
    const update = editUpdate(patch, target, budget);
    return createAdActionPlan({
      account: context.account,
      action: "edit",
      authorization: "connection",
      connector: META_ADS_CONNECTOR_ID,
      effect:
        "reason" in model ? unprovable(model.reason) : effectFor(model, spec),
      native: { recheck: spec, updates: [update] },
      review: {
        links: [],
        notes: [],
        objects: [
          {
            id: target.id,
            level: target.level,
            name: located.name,
            state:
              model && !("reason" in model) && isOn(model, target)
                ? "on"
                : "paused",
          },
        ],
        omittedText: [],
        summary: `Edit ${Object.keys(patch).join(", ")} on "${located.name}".`,
      },
      target,
    });
  },
  validate: async (plan, client) => {
    const current = await recheck(client, plan);
    return spendEffectsEqual(plan.effect, current)
      ? { status: "valid" }
      : { detail: "The spend effect changed since the plan.", status: "stale" };
  },
};

function readAccount(
  _client: MetaAdConnectorClient,
  account: string
): Promise<AccountSpend> {
  return Promise.reject(
    new Error(
      `Reading every delivering campaign in ${account} is not supported yet on Meta.`
    )
  );
}

async function readTree(
  client: MetaAdConnectorClient,
  _account: string,
  target: AdObjectRef
): Promise<GoverningSpend | { readonly reason: string }> {
  const located = await locate(client.api, target);
  const model = await readModel(client, located.campaignId);
  return "reason" in model ? model : governing(model);
}

function reconcile(
  _client: MetaAdConnectorClient,
  receipt: AdActionReceipt
): Promise<AdActionReceipt> {
  // Status and budget updates are safe to send again, and so is an image
  // upload, which Meta stores by content hash. A deployment's own resume
  // finds an ambiguous create by its bound name before writing it. Adding
  // ads creates creatives and ads with no such lookup, so an ambiguous one
  // goes to a person rather than risk a duplicate.
  return reconcileAdActionSteps(receipt, (step) =>
    Promise.resolve(
      receipt.operationKind === "addAds" && !step.key.startsWith("image:")
        ? undefined
        : "retry"
    )
  );
}

export const metaAdsManifest: AdConnectorManifest<Id, MetaAdConnectorClient> = {
  actions: {
    addAds,
    draft,
    edit,
    pause: statusAction("pause", "PAUSED"),
    remove: statusAction("remove", "ARCHIVED"),
    turnOn: statusAction("turnOn", "ACTIVE"),
  } as AdConnectorManifest<Id, MetaAdConnectorClient>["actions"],
  audience: { geo: ["country"], languages: true },
  bids: {
    automatic: [],
    capped: ["click", "thousand_impressions"],
    manual: {
      unsupported: "Meta has no manual bid; a capped bid sets Meta's bid cap.",
    },
  },
  budgets: { daily: ["campaign", "group"], total: ["campaign", "group"] },
  capabilities: {
    extensions: {
      ad: validateAdExtension,
      campaign: validateCampaignExtension,
    },
    personAuthorization: true,
    rateLimit: {
      description:
        "Meta throttles per ad account and app; the client waits and retries within its deadline.",
    },
  },
  classifyFailure: classifyMetaFailure,
  creatives: {
    kinds: ["image"],
    text: {
      bodies: { max: 1, maxLength: 2200, min: 1 },
      headlines: { max: 1, maxLength: 255, min: 1 },
    },
  },
  displayName: "Meta Ads",
  editable: {
    ad: [{ effect: "none", field: "name" }],
    campaign: [
      { effect: "money", field: "budget" },
      { effect: "schedule", field: "schedule" },
    ],
    group: [
      { effect: "money", field: "budget" },
      { effect: "schedule", field: "schedule" },
    ],
  },
  effects: { readAccount, readTree },
  fixtures: { directory: "src/fixtures/ad-connector" },
  id: META_ADS_CONNECTOR_ID,
  levels: { ad: "ad", campaign: "campaign", group: "ad set" },
  linkTracking,
  money: {
    currencies: "any",
    units: {
      "adset.bid_amount": "major",
      "adset.daily_budget": "major",
      "adset.lifetime_budget": "major",
      "campaign.daily_budget": "major",
      "campaign.lifetime_budget": "major",
    },
  },
  objectives: Object.fromEntries(
    Object.entries(OBJECTIVES).map(([key, value]) => [
      key,
      "unsupported" in value ? value : value.objective,
    ])
  ) as AdConnectorManifest<Id, MetaAdConnectorClient>["objectives"],
  reconcile,
  statuses: {
    draft: "PAUSED",
    on: "ACTIVE",
    paused: "PAUSED",
    removed: { mode: "archive", status: "ARCHIVED" },
  },
};
