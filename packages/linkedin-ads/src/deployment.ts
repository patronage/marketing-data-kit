import {
  assertResumePlanFingerprint,
  fingerprintMutationPlan,
} from "@patronage/connector-lifecycle";
import type {
  GuardedMutationReceipt,
  LinkTracking,
} from "@patronage/connector-lifecycle";

import type {
  LinkedInBriefDeploymentPlan,
  LinkedInBriefConcept,
} from "./internal/brief-deployment.js";
import { LinkedInAdsApiError } from "./internal/linkedin-ads-api-error.js";
import type { LinkedInAdsClient } from "./internal/linkedin-ads-client.js";
import type {
  BoostLinkedInPostPlan,
  CreateLinkedInCreativeInput,
  LinkedInCampaign,
  LinkedInCreative,
  LinkedInCampaignGroup,
  LinkedInLeadForm,
} from "./internal/types.js";
import {
  LINKEDIN_LINK_AD_OBJECTIVES,
  LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN,
  listAllLinkedInCreatives,
  requireLinkedInOrganizationUrn,
  tagLinkedInWebsiteVisitAds,
  validateLinkedInWebsiteVisitAds,
} from "./website-visit.js";
import type {
  LinkedInWebsiteVisitAd,
  LinkedInWebsiteVisitPlan,
  LinkedInWebsiteVisitPlanAd,
} from "./website-visit.js";

export type LinkedInDeploymentStatus =
  | "ambiguous"
  | "failed"
  | "manual-review"
  | "pending"
  | "succeeded";

export interface LinkedInDeploymentStep {
  attempted: boolean;
  /** Why the step's write failed or was ambiguous, for the operator. */
  failure?: {
    /** LinkedIn's error details as JSON, cut to a bounded length. */
    details?: string;
    message: string;
    status?: number;
  };
  key: string;
  providerResourceId?: string;
  stableIdentity: string;
  status: LinkedInDeploymentStatus;
}

export interface LinkedInDeploymentReceipt extends GuardedMutationReceipt<
  LinkedInDeploymentStep,
  LinkedInDeploymentStatus,
  | "boost.deploy"
  | "brief.deploy"
  | "website-visit.add-ads"
  | "website-visit.deploy"
> {
  provider: "linkedin";
}

export interface LinkedInDeploymentOptions {
  operationId: string;
  resumeReceipt?: LinkedInDeploymentReceipt;
}

export interface LinkedInBriefDeploymentResult {
  campaign?: LinkedInCampaign;
  creatives?: LinkedInCreative[];
  leadForm?: LinkedInLeadForm;
  plan: LinkedInBriefDeploymentPlan;
  receipt: LinkedInDeploymentReceipt;
}

export interface LinkedInBoostDeploymentResult {
  campaign?: LinkedInCampaign;
  creative?: LinkedInCreative;
  plan: BoostLinkedInPostPlan;
  receipt: LinkedInDeploymentReceipt;
}

export interface LinkedInWebsiteVisitDeploymentResult {
  campaign?: LinkedInCampaign;
  campaignGroup?: LinkedInCampaignGroup;
  /** Creatives in plan order, each with the ad ID it was built from. */
  creatives?: (LinkedInCreative & { adId: string; imageUrn: string })[];
  plan: LinkedInWebsiteVisitPlan;
  receipt: LinkedInDeploymentReceipt;
}

/**
 * Ads to add, as DRAFT creatives, to any DRAFT or PAUSED single-image
 * Sponsored Content campaign in the ad account, whoever created it.
 */
export interface LinkedInWebsiteVisitAddAdsSpec {
  ads: LinkedInWebsiteVisitAd[];
  /** The campaign's numeric ID or `urn:li:sponsoredCampaign` URN. */
  campaignId: string;
  /**
   * The campaign's name, for its links' `utm_campaign`. The plan is built
   * offline and the campaign need not come from this package, so without a
   * name the links carry the campaign ID; `tracking.campaign` beats both.
   */
  campaignName?: string;
  /** The company Page that authors the ads. */
  organizationUrn: string;
  /** See `tagLinkedInWebsiteVisitAds`; unset tags by default. */
  tracking?: LinkTracking;
}

export interface LinkedInWebsiteVisitAddAdsPlan {
  /** The numeric ID of the ad account the campaign must read back from. */
  adAccountId: string;
  ads: LinkedInWebsiteVisitPlanAd[];
  /** The campaign's numeric ID. */
  campaignId: string;
  organizationUrn: string;
}

export interface LinkedInWebsiteVisitAddAdsResult {
  campaignId: string;
  /** Creatives in plan order, each with the ad ID it was built from. */
  creatives?: (LinkedInCreative & { adId: string; imageUrn: string })[];
  plan: LinkedInWebsiteVisitAddAdsPlan;
  receipt: LinkedInDeploymentReceipt;
}

export type LinkedInImageResolver = (reference: string) => Promise<{
  bytes: ArrayBuffer | ArrayBufferView;
  contentType: "image/gif" | "image/jpeg" | "image/png";
}>;

interface DeploymentDefinition {
  kind: LinkedInDeploymentReceipt["operationKind"];
  plan: unknown;
  steps: {
    execute: (receipt: LinkedInDeploymentReceipt) => Promise<string>;
    key: string;
    reconcile: (
      receipt: LinkedInDeploymentReceipt
    ) => Promise<string | undefined>;
    stableIdentity: string;
  }[];
}

class LocalDeploymentError extends Error {
  /**
   * Set when LinkedIn could not process an uploaded image: that image step
   * fails and drops the image, so a resume uploads it again.
   */
  readonly imageStepKey: string | undefined;

  constructor(
    message: string,
    options?: ErrorOptions & { imageStepKey?: string }
  ) {
    super(message, options);
    this.name = "LocalDeploymentError";
    this.imageStepKey = options?.imageStepKey;
  }
}

export async function deployLinkedInBriefResumable(input: {
  client: LinkedInAdsClient;
  options: LinkedInDeploymentOptions;
  plan: LinkedInBriefDeploymentPlan;
  resolveImage: (path: string) => Promise<{
    bytes: ArrayBuffer | ArrayBufferView;
    contentType: "image/gif" | "image/jpeg" | "image/png";
  }>;
}): Promise<LinkedInBriefDeploymentResult> {
  assertOperationId(input.options.operationId);
  assertUniqueConceptIds(input.plan.concepts);
  const plan = bindBriefPlan(input.plan, input.options.operationId);
  const definition = briefDefinition(input.client, plan, input.resolveImage);
  const receipt = await runDeployment(definition, input.options);
  if (receipt.status !== "succeeded") {
    return { plan, receipt };
  }
  return {
    campaign: {
      id: requireResource(receipt, "campaign"),
      name: plan.campaign.name,
    },
    creatives: plan.concepts.map((concept) => ({
      id: requireResource(receipt, creativeKey(concept)),
    })),
    leadForm: {
      id: requireResource(receipt, "lead-form"),
      name: plan.leadForm.name,
    },
    plan,
    receipt,
  };
}

/**
 * Creates a single-image campaign group, campaign, images and single-image
 * creatives in dependency order, recording each in a resumable receipt. Names
 * are the stable identities: a rerun finds an object it may have created by
 * its exact name, and stops for manual review when the name is not unique.
 */
export async function deployLinkedInWebsiteVisitResumable(input: {
  client: LinkedInAdsClient;
  options: LinkedInDeploymentOptions;
  plan: LinkedInWebsiteVisitPlan;
  resolveImage: LinkedInImageResolver;
  /** Waits between image status reads; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
  /** The most the whole deployment waits for images to process, in ms. */
  imageWaitBudgetMs?: number;
}): Promise<LinkedInWebsiteVisitDeploymentResult> {
  assertOperationId(input.options.operationId);
  const { client, plan } = input;
  const imageWait = imageWaitOf(input);
  const listGroups = () => allCampaignGroups(client);
  const definition: DeploymentDefinition = {
    kind: "website-visit.deploy",
    plan,
    steps: [
      {
        execute: async () => {
          assertNameUnused(
            await beforeWrite(listGroups),
            plan.campaignGroup.name,
            "campaign group"
          );
          const created = await client.createCampaignGroup(plan.campaignGroup);
          return created.id;
        },
        key: "campaign-group",
        reconcile: async () =>
          uniqueId(await listGroups(), plan.campaignGroup.name),
        stableIdentity: plan.campaignGroup.name,
      },
      {
        execute: async (receipt) => {
          assertNameUnused(
            await beforeWrite(() => allCampaigns(client)),
            plan.campaign.name,
            "campaign"
          );
          const created = await client.createCampaign({
            ...plan.campaign,
            campaignGroup: requireResource(receipt, "campaign-group"),
          });
          return created.id;
        },
        key: "campaign",
        reconcile: async () =>
          uniqueId(await allCampaigns(client), plan.campaign.name),
        stableIdentity: plan.campaign.name,
      },
      ...plan.ads.flatMap((ad) => [
        websiteVisitImageStep(
          client,
          plan.organizationUrn,
          ad,
          input.resolveImage
        ),
        websiteVisitCreativeStep(client, ad, {
          // Creatives start DRAFT like their campaign; activation is separate.
          intendedStatus:
            plan.campaign.status === "PAUSED" ? "PAUSED" : "DRAFT",
          imageWait,
          organizationUrn: plan.organizationUrn,
        }),
      ]),
    ],
  };
  const receipt = await runDeployment(definition, input.options);
  if (receipt.status !== "succeeded") {
    return { plan, receipt };
  }
  return {
    campaign: {
      id: requireResource(receipt, "campaign"),
      name: plan.campaign.name,
    },
    campaignGroup: {
      id: requireResource(receipt, "campaign-group"),
      name: plan.campaignGroup.name,
    },
    creatives: plan.ads.map((ad) => ({
      adId: ad.id,
      id: requireResource(receipt, adCreativeKey(ad)),
      imageUrn: requireResource(receipt, adImageKey(ad)),
      name: ad.name,
    })),
    plan,
    receipt,
  };
}

/**
 * Builds a plan to add DRAFT creatives to an existing campaign. The campaign
 * need not be one this package created: the deploy reads it live before any
 * write and refuses one outside the ad account, one that could be serving, or
 * one whose objective a single-image link ad cannot serve.
 */
export function buildLinkedInWebsiteVisitAddAdsPlan(
  spec: LinkedInWebsiteVisitAddAdsSpec,
  context: {
    /** The ad account the ads are added in, which the campaign must be in. */
    adAccountId: string;
  }
): LinkedInWebsiteVisitAddAdsPlan {
  const campaignId = bareCampaignId(spec.campaignId);
  const adAccountId = context.adAccountId
    .trim()
    .replace(SPONSORED_ACCOUNT_URN_PREFIX, "");
  if (!NUMERIC_ID_PATTERN.test(adAccountId)) {
    throw new Error("adAccountId must be a LinkedIn ad account ID.");
  }
  return {
    adAccountId,
    ads: tagLinkedInWebsiteVisitAds(
      validateLinkedInWebsiteVisitAds(spec.ads),
      spec.campaignName?.trim() || campaignId,
      spec.tracking
    ),
    campaignId,
    organizationUrn: requireLinkedInOrganizationUrn(spec.organizationUrn),
  };
}

/**
 * Adds single-image DRAFT creatives to a DRAFT or PAUSED campaign in the ad
 * account, in its own resumable receipt. The first step writes nothing: it
 * reads the campaign and refuses one in another ad account, one that is not
 * DRAFT or PAUSED, one that is not Sponsored Content with an objective a
 * single-image link ad serves, one set to another ad format (video,
 * carousel and the like), one that already holds a creative with one of
 * the plan's names, or one that would hold more than 15 creatives. Each
 * creative repeats the status, name and count checks right before it is
 * created. Nothing it writes can serve: activation is a separate step, which
 * still demands manual bidding within the caller's limits.
 */
export async function addLinkedInWebsiteVisitAdsResumable(input: {
  client: LinkedInAdsClient;
  options: LinkedInDeploymentOptions;
  plan: LinkedInWebsiteVisitAddAdsPlan;
  resolveImage: LinkedInImageResolver;
  /** Waits between image status reads; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
  /** The most the whole deployment waits for images to process, in ms. */
  imageWaitBudgetMs?: number;
}): Promise<LinkedInWebsiteVisitAddAdsResult> {
  assertOperationId(input.options.operationId);
  const { client, plan } = input;
  const imageWait = imageWaitOf(input);
  const definition: DeploymentDefinition = {
    kind: "website-visit.add-ads",
    plan,
    steps: [
      {
        execute: async () => {
          await beforeWrite(async () => {
            const creatives = await editableCampaignCreatives(client, plan);
            const planned = new Set(plan.ads.map(({ name }) => name));
            const taken = creatives.find(
              (creative) => creative.name && planned.has(creative.name)
            );
            if (taken) {
              throw new LocalDeploymentError(
                `LinkedIn campaign ${plan.campaignId} already has a creative named "${taken.name}".`
              );
            }
            assertCreativeRoom(plan.campaignId, creatives, plan.ads.length);
          });
          return plan.campaignId;
        },
        key: "campaign",
        reconcile: async () => {
          await editableCampaignCreatives(client, plan);
          return plan.campaignId;
        },
        stableIdentity: `urn:li:sponsoredCampaign:${plan.campaignId}`,
      },
      ...plan.ads.flatMap((ad) => [
        websiteVisitImageStep(
          client,
          plan.organizationUrn,
          ad,
          input.resolveImage
        ),
        websiteVisitCreativeStep(client, ad, {
          beforeCreate: async () => {
            const creatives = await editableCampaignCreatives(client, plan);
            if (creatives.some((creative) => creative.name === ad.name)) {
              throw new LocalDeploymentError(
                `LinkedIn campaign ${plan.campaignId} already has a creative named "${ad.name}".`
              );
            }
            assertCreativeRoom(plan.campaignId, creatives, 1);
          },
          intendedStatus: "DRAFT",
          imageWait,
          organizationUrn: plan.organizationUrn,
        }),
      ]),
    ],
  };
  const receipt = await runDeployment(definition, input.options);
  if (receipt.status !== "succeeded") {
    return { campaignId: plan.campaignId, plan, receipt };
  }
  return {
    campaignId: plan.campaignId,
    creatives: plan.ads.map((ad) => ({
      adId: ad.id,
      id: requireResource(receipt, adCreativeKey(ad)),
      imageUrn: requireResource(receipt, adImageKey(ad)),
      name: ad.name,
    })),
    plan,
    receipt,
  };
}

const CAMPAIGN_URN_PREFIX = "urn:li:sponsoredCampaign:";
const SPONSORED_ACCOUNT_URN_PREFIX = "urn:li:sponsoredAccount:";
/** LinkedIn's campaign format for single-image Sponsored Content. */
const SINGLE_IMAGE_FORMAT = "STANDARD_UPDATE";
const NUMERIC_ID_PATTERN = /^[1-9]\d{0,19}$/u;

function bareCampaignId(value: string): string {
  const trimmed = value.trim();
  const id = trimmed.startsWith(CAMPAIGN_URN_PREFIX)
    ? trimmed.slice(CAMPAIGN_URN_PREFIX.length)
    : trimmed;
  if (!NUMERIC_ID_PATTERN.test(id)) {
    throw new Error(
      "campaignId must be a LinkedIn campaign ID or urn:li:sponsoredCampaign URN."
    );
  }
  return id;
}

/**
 * Reads a campaign ads may be added to and returns every creative it holds.
 * Refuses a campaign outside the plan's ad account, one that could be
 * serving, or one that is not Sponsored Content with an objective a
 * single-image link ad serves.
 */
async function editableCampaignCreatives(
  client: LinkedInAdsClient,
  plan: LinkedInWebsiteVisitAddAdsPlan
): Promise<LinkedInCreative[]> {
  const { campaignId } = plan;
  const campaign = await client.getCampaign(campaignId);
  if (
    campaign.account !== `${SPONSORED_ACCOUNT_URN_PREFIX}${plan.adAccountId}`
  ) {
    throw new LocalDeploymentError(
      `LinkedIn campaign ${campaignId} is not in ad account ${plan.adAccountId}.`
    );
  }
  if (campaign.status !== "DRAFT" && campaign.status !== "PAUSED") {
    throw new LocalDeploymentError(
      `LinkedIn campaign ${campaignId} is ${String(campaign.status)}; ads are added only to a DRAFT or PAUSED campaign.`
    );
  }
  if (
    campaign.type !== "SPONSORED_UPDATES" ||
    !(LINKEDIN_LINK_AD_OBJECTIVES as readonly (string | undefined)[]).includes(
      campaign.objectiveType
    )
  ) {
    throw new LocalDeploymentError(
      `LinkedIn campaign ${campaignId} is ${String(campaign.objectiveType)} ${String(campaign.type)}; single-image ads are added only to a Sponsored Content campaign with objective ${LINKEDIN_LINK_AD_OBJECTIVES.join(", ")}.`
    );
  }
  // A campaign whose format is set serves only that format; an unset format
  // takes its first creative's.
  if (
    campaign.format !== undefined &&
    campaign.format !== SINGLE_IMAGE_FORMAT
  ) {
    throw new LocalDeploymentError(
      `LinkedIn campaign ${campaignId} serves ${campaign.format} ads; single-image ads are added only to a ${SINGLE_IMAGE_FORMAT} campaign or one with no format yet.`
    );
  }
  return listAllLinkedInCreatives(client, campaignId);
}

/**
 * Counts every creative the campaign lists, whatever its status, against
 * LinkedIn's 15-creative limit.
 */
function assertCreativeRoom(
  campaignId: string,
  creatives: LinkedInCreative[],
  adding: number
): void {
  if (creatives.length + adding > LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN) {
    throw new LocalDeploymentError(
      `LinkedIn campaign ${campaignId} holds ${creatives.length} creatives; adding ${adding} would pass LinkedIn's limit of ${LINKEDIN_MAX_CREATIVES_PER_CAMPAIGN}.`
    );
  }
}

function websiteVisitImageStep(
  client: LinkedInAdsClient,
  organizationUrn: string,
  ad: LinkedInWebsiteVisitPlanAd,
  resolveImage: LinkedInImageResolver
): DeploymentDefinition["steps"][number] {
  const key = adImageKey(ad);
  return {
    execute: async () => {
      let image: Awaited<ReturnType<LinkedInImageResolver>>;
      try {
        image = await resolveImage(ad.image);
      } catch (error) {
        throw new LocalDeploymentError("LinkedIn image resolution failed.", {
          cause: error,
        });
      }
      return client.uploadImage({ ...image, owner: organizationUrn });
    },
    key,
    reconcile: async (receipt) => {
      const urn = requireStep(receipt, key).providerResourceId;
      if (!urn) {
        // An upload with an unknown outcome leaves no URN to look up.
        return;
      }
      await client.getImage(urn);
      return urn;
    },
    stableIdentity: `${ad.id}:${ad.image}`,
  };
}

function websiteVisitCreativeStep(
  client: LinkedInAdsClient,
  ad: LinkedInWebsiteVisitPlanAd,
  options: {
    /**
     * Checks that run after the image is ready, right before the write; they
     * must throw to refuse it.
     */
    beforeCreate?: () => Promise<void>;
    imageWait: ImageWait;
    intendedStatus: "DRAFT" | "PAUSED";
    organizationUrn: string;
  }
): DeploymentDefinition["steps"][number] {
  return {
    execute: async (receipt) => {
      await imageAvailable(
        client,
        adImageKey(ad),
        requireResource(receipt, adImageKey(ad)),
        options.imageWait
      );
      if (options.beforeCreate) {
        await beforeWrite(options.beforeCreate);
      }
      const created = await client.createInlineImageCreative({
        callToAction: ad.callToAction,
        campaign: requireResource(receipt, "campaign"),
        commentary: ad.introText,
        headline: ad.headline,
        imageUrn: requireResource(receipt, adImageKey(ad)),
        intendedStatus: options.intendedStatus,
        landingPageUrl: ad.landingPageUrl,
        name: ad.name,
        organizationUrn: options.organizationUrn,
      });
      return created.id;
    },
    key: adCreativeKey(ad),
    reconcile: async (receipt) => {
      const creatives = await listAllLinkedInCreatives(
        client,
        requireResource(receipt, "campaign")
      );
      const ids = creatives.flatMap((creative) =>
        creative.name === ad.name ? [creative.id] : []
      );
      return ids.length === 1 ? ids[0] : undefined;
    },
    stableIdentity: ad.name,
  };
}

/** How often, and how many times, a creative waits for its image. */
const IMAGE_POLL_INTERVAL_MS = 2000;
const IMAGE_POLL_ATTEMPTS = 15;
/**
 * The most one deployment waits for its images, across all of them, so a
 * deployment of 15 ads stays well inside Loop's execution lease.
 */
const IMAGE_WAIT_BUDGET_MS = 60_000;

/** How a deployment waits for images, and how much waiting it has left. */
interface ImageWait {
  remainingMs: number;
  sleep: (ms: number) => Promise<void>;
}

function imageWaitOf(input: {
  imageWaitBudgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): ImageWait {
  return {
    remainingMs: input.imageWaitBudgetMs ?? IMAGE_WAIT_BUDGET_MS,
    sleep: input.sleep ?? sleep,
  };
}

function sleep(ms: number): Promise<void> {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in the Workers runtime, where Loop runs this.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Waits until LinkedIn has processed an uploaded image, since a creative that
 * names an image still processing is refused. Every failure here precedes the
 * creative's write, so the step fails and a resume tries again; an image
 * LinkedIn failed to process fails its own step, so a resume uploads it again.
 */
async function imageAvailable(
  client: LinkedInAdsClient,
  imageStepKey: string,
  imageUrn: string,
  wait: ImageWait
): Promise<void> {
  for (let attempt = 0; attempt < IMAGE_POLL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      if (wait.remainingMs < IMAGE_POLL_INTERVAL_MS) {
        throw new LocalDeploymentError(
          `LinkedIn image ${imageUrn} is still processing and this deployment has used its image wait; resume the deployment later.`
        );
      }
      wait.remainingMs -= IMAGE_POLL_INTERVAL_MS;
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- polling waits between reads.
      await wait.sleep(IMAGE_POLL_INTERVAL_MS);
    }
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- polling reads one status at a time.
    const image = await beforeWrite(() => client.getImage(imageUrn));
    const status = String(image.status ?? "");
    if (status === "AVAILABLE") {
      return;
    }
    if (status === "PROCESSING_FAILED") {
      throw new LocalDeploymentError(
        `LinkedIn could not process image ${imageUrn}; a resume uploads it again.`,
        { imageStepKey }
      );
    }
    if (status !== "PROCESSING" && status !== "WAITING_UPLOAD") {
      throw new LocalDeploymentError(
        `LinkedIn image ${imageUrn} is ${status || "in an unknown state"}, so no creative can use it.`
      );
    }
  }
  throw new LocalDeploymentError(
    `LinkedIn image ${imageUrn} is still processing; resume the deployment later.`
  );
}

/** Names identify website-visit objects, so a second create would be unfindable. */
function assertNameUnused(
  resources: { name: string }[],
  name: string,
  kind: string
): void {
  if (resources.some((resource) => resource.name === name)) {
    throw new LocalDeploymentError(
      `A LinkedIn ${kind} named "${name}" already exists; resume its receipt or choose another name.`
    );
  }
}

function adImageKey(ad: LinkedInWebsiteVisitPlanAd): string {
  return `ad:${ad.id}:image`;
}

function adCreativeKey(ad: LinkedInWebsiteVisitPlanAd): string {
  return `ad:${ad.id}:creative`;
}

export async function deployLinkedInBoostResumable(input: {
  client: LinkedInAdsClient;
  options: LinkedInDeploymentOptions;
  plan: BoostLinkedInPostPlan;
}): Promise<LinkedInBoostDeploymentResult> {
  assertOperationId(input.options.operationId);
  const plan = bindBoostPlan(input.plan, input.options.operationId);
  const definition = boostDefinition(input.client, plan);
  const receipt = await runDeployment(definition, input.options);
  if (receipt.status !== "succeeded") {
    return { plan, receipt };
  }
  return {
    campaign: {
      id: requireResource(receipt, "campaign"),
      name: plan.campaign.name,
    },
    creative: { id: requireResource(receipt, "creative") },
    plan,
    receipt,
  };
}

async function runDeployment(
  definition: DeploymentDefinition,
  options: LinkedInDeploymentOptions
): Promise<LinkedInDeploymentReceipt> {
  const planFingerprint = await fingerprintMutationPlan(
    jsonSafe(definition.plan)
  );
  let receipt =
    options.resumeReceipt ??
    createReceipt(definition, options.operationId, planFingerprint);
  assertResumePlanFingerprint(receipt, planFingerprint);
  assertReceipt(receipt, definition, options.operationId);
  if (["manual-review", "succeeded"].includes(receipt.status)) {
    return receipt;
  }
  if (options.resumeReceipt) {
    receipt = await verifySucceededSteps(definition, receipt);
    if (receipt.status === "manual-review") {
      return receipt;
    }
  }
  for (const stepDefinition of definition.steps) {
    const step = requireStep(receipt, stepDefinition.key);
    if (step.status === "succeeded") {
      continue;
    }
    if (step.status === "ambiguous") {
      let found: string | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- reconciliation follows provider dependency order.
        found = await stepDefinition.reconcile(receipt);
      } catch {
        found = undefined;
      }
      if (!found) {
        return setOutcome(receipt, step.key, "manual-review");
      }
      receipt = updateStep(receipt, step.key, {
        ...withoutFailure(step),
        providerResourceId: found,
        status: "succeeded",
      });
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- provider resources form a strict dependency chain.
      const providerResourceId = await stepDefinition.execute(receipt);
      if (!providerResourceId.trim()) {
        throw new Error(
          `LinkedIn ${stepDefinition.key} write returned no resource ID.`
        );
      }
      receipt = updateStep(receipt, step.key, {
        ...withoutFailure(step),
        attempted: true,
        providerResourceId,
        status: "succeeded",
      });
    } catch (error) {
      if (error instanceof LocalDeploymentError && error.imageStepKey) {
        return imageStepFailed(receipt, error.imageStepKey, error.message);
      }
      return setOutcome(
        receipt,
        step.key,
        classifyWriteError(error),
        describeWriteError(error)
      );
    }
  }
  return { ...receipt, status: "succeeded" };
}

/**
 * Fails the image step whose upload LinkedIn could not process and drops its
 * image, so a resume uploads the image again before the creative. The step
 * that found it stays as it was: nothing was written for it.
 */
function imageStepFailed(
  receipt: LinkedInDeploymentReceipt,
  imageStepKey: string,
  message: string
): LinkedInDeploymentReceipt {
  const { providerResourceId: _unusable, ...image } = withoutFailure(
    requireStep(receipt, imageStepKey)
  );
  return {
    ...updateStep(receipt, imageStepKey, {
      ...image,
      attempted: true,
      failure: { message },
      status: "failed",
    }),
    status: "failed",
  };
}

async function verifySucceededSteps(
  definition: DeploymentDefinition,
  receipt: LinkedInDeploymentReceipt
): Promise<LinkedInDeploymentReceipt> {
  for (const stepDefinition of definition.steps) {
    const step = requireStep(receipt, stepDefinition.key);
    if (step.status !== "succeeded") {
      break;
    }
    let found: string | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- stored dependencies must be verified before resumed writes.
      found = await stepDefinition.reconcile(receipt);
    } catch {
      found = undefined;
    }
    if (!found || found !== step.providerResourceId) {
      return setOutcome(receipt, step.key, "manual-review");
    }
  }
  return receipt;
}

function briefDefinition(
  client: LinkedInAdsClient,
  plan: LinkedInBriefDeploymentPlan,
  resolveImage: (path: string) => Promise<{
    bytes: ArrayBuffer | ArrayBufferView;
    contentType: "image/gif" | "image/jpeg" | "image/png";
  }>
): DeploymentDefinition {
  return {
    kind: "brief.deploy",
    plan,
    steps: [
      {
        execute: async () => {
          const created = await client.createLeadForm(plan.leadForm);
          return created.id;
        },
        key: "lead-form",
        reconcile: async () =>
          uniqueId(await allLeadForms(client), plan.leadForm.name),
        stableIdentity: plan.leadForm.name,
      },
      campaignStep(client, plan.campaign),
      ...plan.concepts.flatMap((concept) => [
        imageStep(client, concept, resolveImage),
        creativeStep(client, concept),
      ]),
    ],
  };
}

function boostDefinition(
  client: LinkedInAdsClient,
  plan: BoostLinkedInPostPlan
): DeploymentDefinition {
  return {
    kind: "boost.deploy",
    plan,
    steps: [
      campaignStep(client, plan.campaign),
      {
        execute: async (receipt) => {
          const created = await client.createCreative({
            ...plan.creative,
            campaign: requireResource(receipt, "campaign"),
          });
          return created.id;
        },
        key: "creative",
        reconcile: async (receipt) =>
          uniqueCreativeId(
            await listAllLinkedInCreatives(
              client,
              requireResource(receipt, "campaign")
            ),
            plan.creative
          ),
        stableIdentity: creativeIdentity(plan.creative),
      },
    ],
  };
}

function campaignStep(
  client: LinkedInAdsClient,
  campaign: LinkedInBriefDeploymentPlan["campaign"]
): DeploymentDefinition["steps"][number] {
  return {
    execute: async () => {
      const created = await client.createCampaign(campaign);
      return created.id;
    },
    key: "campaign",
    reconcile: async () => uniqueId(await allCampaigns(client), campaign.name),
    stableIdentity: campaign.name,
  };
}

function imageStep(
  client: LinkedInAdsClient,
  concept: LinkedInBriefConcept,
  resolveImage: (path: string) => Promise<{
    bytes: ArrayBuffer | ArrayBufferView;
    contentType: "image/gif" | "image/jpeg" | "image/png";
  }>
): DeploymentDefinition["steps"][number] {
  const key = imageKey(concept);
  return {
    execute: async () => {
      let image: Awaited<ReturnType<typeof resolveImage>>;
      try {
        image = await resolveImage(concept.image);
      } catch (error) {
        throw new LocalDeploymentError("LinkedIn image resolution failed.", {
          cause: error,
        });
      }
      return client.uploadImage(image);
    },
    key,
    reconcile: async (receipt) => {
      const urn = requireResource(receipt, key);
      await client.getImage(urn);
      return urn;
    },
    stableIdentity: `${concept.id}:${concept.image}`,
  };
}

function creativeStep(
  client: LinkedInAdsClient,
  concept: LinkedInBriefConcept
): DeploymentDefinition["steps"][number] {
  const key = creativeKey(concept);
  return {
    execute: async (receipt) => {
      const created = await client.createCreative({
        campaign: requireResource(receipt, "campaign"),
        content: {
          callToAction: concept.cta,
          description: concept.body,
          headline: concept.headline,
          leadGenerationForm: requireResource(receipt, "lead-form"),
          media: requireResource(receipt, imageKey(concept)),
        },
        intendedStatus: "ACTIVE",
      });
      return created.id;
    },
    key,
    reconcile: async (receipt) =>
      uniqueCreativeId(
        await listAllLinkedInCreatives(
          client,
          requireResource(receipt, "campaign")
        ),
        { campaign: "", content: { headline: concept.headline } }
      ),
    stableIdentity: concept.headline,
  };
}

function bindBriefPlan(
  plan: LinkedInBriefDeploymentPlan,
  operationId: string
): LinkedInBriefDeploymentPlan {
  const marker = ` [patronage:${operationId}]`;
  return {
    campaign: { ...plan.campaign, name: `${plan.campaign.name}${marker}` },
    concepts: plan.concepts.map((concept) => ({
      ...concept,
      headline: `${concept.headline} [patronage:${operationId}:concept:${concept.id}]`,
    })),
    leadForm: { ...plan.leadForm, name: `${plan.leadForm.name}${marker}` },
  };
}

function bindBoostPlan(
  plan: BoostLinkedInPostPlan,
  operationId: string
): BoostLinkedInPostPlan {
  return {
    campaign: {
      ...plan.campaign,
      name: `${plan.campaign.name} [patronage:${operationId}]`,
    },
    creative: { ...plan.creative },
  };
}

/** The most listing pages read before a name search is refused as untrustworthy. */
const MAX_LISTING_PAGES = 50;

async function allCampaigns(
  client: LinkedInAdsClient
): Promise<LinkedInCampaign[]> {
  const found: LinkedInCampaign[] = [];
  let pageToken: string | undefined;
  for (let pages = 0; pages < MAX_LISTING_PAGES; pages += 1) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- duplicate-safe reconciliation consumes every page in cursor order.
    const page = await client.listCampaigns({
      count: 100,
      ...(pageToken ? { pageToken } : {}),
      statuses: [
        "ACTIVE",
        "ARCHIVED",
        "CANCELED",
        "COMPLETED",
        "DRAFT",
        "PAUSED",
      ],
    });
    found.push(...page.campaigns);
    pageToken = page.nextPageToken;
    if (!pageToken) {
      return found;
    }
  }
  throw new LocalDeploymentError(
    "LinkedIn campaign listing did not end, so a name search cannot be trusted."
  );
}

async function allCampaignGroups(
  client: LinkedInAdsClient
): Promise<LinkedInCampaignGroup[]> {
  const found: LinkedInCampaignGroup[] = [];
  let pageToken: string | undefined;
  for (let pages = 0; pages < MAX_LISTING_PAGES; pages += 1) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- duplicate-safe reconciliation consumes every page in cursor order.
    const page = await client.listCampaignGroups({
      count: 100,
      ...(pageToken ? { pageToken } : {}),
      statuses: ["ACTIVE", "ARCHIVED", "CANCELED", "DRAFT", "PAUSED"],
    });
    found.push(...page.campaignGroups);
    pageToken = page.nextPageToken;
    if (!pageToken) {
      return found;
    }
  }
  throw new LocalDeploymentError(
    "LinkedIn campaign group listing did not end, so a name search cannot be trusted."
  );
}

/**
 * Runs a read that precedes a step's write. Its failure proves nothing was
 * written, so the step fails instead of becoming ambiguous.
 */
async function beforeWrite<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof LocalDeploymentError) {
      throw error;
    }
    throw new LocalDeploymentError(
      "A LinkedIn read before the write failed; nothing was written.",
      { cause: error }
    );
  }
}

async function allLeadForms(
  client: LinkedInAdsClient
): Promise<LinkedInLeadForm[]> {
  const found: LinkedInLeadForm[] = [];
  let start = 0;
  let hasMore = true;
  while (hasMore) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- duplicate-safe reconciliation consumes every page.
    const page = await client.listLeadForms({ count: 100, start });
    found.push(...page.forms);
    start += page.forms.length;
    hasMore = start < page.total && page.forms.length > 0;
  }
  return found;
}

function uniqueId(
  resources: { id: string; name: string }[],
  name: string
): string | undefined {
  const ids = resources.flatMap((item) =>
    item.name === name ? [item.id] : []
  );
  return ids.length === 1 ? ids[0] : undefined;
}

function uniqueCreativeId(
  resources: LinkedInCreative[],
  input: CreateLinkedInCreativeInput
): string | undefined {
  const identity = creativeIdentity(input);
  const ids = resources.flatMap((creative) =>
    creativeIdentity({ campaign: "", content: creative.content }) === identity
      ? [creative.id]
      : []
  );
  return ids.length === 1 ? ids[0] : undefined;
}

function creativeIdentity(input: CreateLinkedInCreativeInput): string {
  const content = input.content ?? {};
  return JSON.stringify({
    headline: content.headline,
    reference: content.reference ?? input.reference,
  });
}

function createReceipt(
  definition: DeploymentDefinition,
  operationId: string,
  planFingerprint: string
): LinkedInDeploymentReceipt {
  return {
    operationId,
    operationKind: definition.kind,
    planFingerprint,
    provider: "linkedin",
    status: "pending",
    steps: definition.steps.map((step) => ({
      attempted: false,
      key: step.key,
      stableIdentity: step.stableIdentity,
      status: "pending",
    })),
  };
}

function assertReceipt(
  receipt: LinkedInDeploymentReceipt,
  definition: DeploymentDefinition,
  operationId: string
): void {
  if (
    receipt.operationId !== operationId ||
    receipt.operationKind !== definition.kind ||
    receipt.provider !== "linkedin" ||
    receipt.steps.length !== definition.steps.length ||
    new Set(definition.steps.map(({ key }) => key)).size !==
      definition.steps.length
  ) {
    throw new Error("LinkedIn deployment receipt identity is invalid.");
  }
  let incomplete = false;
  for (const [index, step] of receipt.steps.entries()) {
    const expected = definition.steps[index];
    if (
      !expected ||
      step.key !== expected.key ||
      step.stableIdentity !== expected.stableIdentity ||
      (step.status === "pending") !== !step.attempted ||
      (step.status === "succeeded" && !step.providerResourceId)
    ) {
      throw new Error(
        `LinkedIn deployment receipt step ${step.key} is invalid.`
      );
    }
    if (step.status !== "succeeded") {
      incomplete = true;
    } else if (incomplete) {
      throw new Error("LinkedIn deployment receipt has out-of-order success.");
    }
  }
  const expectedStatus =
    receipt.steps.find(({ status }) => status !== "succeeded")?.status ??
    "succeeded";
  if (receipt.status !== expectedStatus) {
    throw new Error("LinkedIn deployment receipt status is incoherent.");
  }
}

function setOutcome(
  receipt: LinkedInDeploymentReceipt,
  key: string,
  status: "ambiguous" | "failed" | "manual-review",
  failure?: LinkedInDeploymentStep["failure"]
): LinkedInDeploymentReceipt {
  const step = requireStep(receipt, key);
  return {
    ...updateStep(receipt, key, {
      ...step,
      attempted: true,
      ...(failure ? { failure } : {}),
      status,
    }),
    status,
  };
}

function withoutFailure(step: LinkedInDeploymentStep): LinkedInDeploymentStep {
  const { failure: _failure, ...rest } = step;
  return rest;
}

/** The most of LinkedIn's error details a receipt keeps. */
const MAX_FAILURE_DETAILS_LENGTH = 4000;

function describeWriteError(error: unknown): LinkedInDeploymentStep["failure"] {
  if (error instanceof LinkedInAdsApiError) {
    const details = error.body?.errorDetails ?? error.body?.details;
    return {
      ...(details === undefined
        ? {}
        : {
            details: JSON.stringify(details).slice(
              0,
              MAX_FAILURE_DETAILS_LENGTH
            ),
          }),
      message: error.message,
      status: error.status,
    };
  }
  if (error instanceof Error) {
    const cause =
      error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return { message: `${error.message}${cause}` };
  }
  return { message: String(error) };
}

function updateStep(
  receipt: LinkedInDeploymentReceipt,
  key: string,
  step: LinkedInDeploymentStep
): LinkedInDeploymentReceipt {
  return {
    ...receipt,
    steps: receipt.steps.map((candidate) =>
      candidate.key === key ? step : candidate
    ),
  };
}

function requireStep(
  receipt: LinkedInDeploymentReceipt,
  key: string
): LinkedInDeploymentStep {
  const step = receipt.steps.find((candidate) => candidate.key === key);
  if (!step) {
    throw new Error(`LinkedIn deployment receipt is missing ${key}.`);
  }
  return step;
}

function requireResource(
  receipt: LinkedInDeploymentReceipt,
  key: string
): string {
  const resource = requireStep(receipt, key).providerResourceId;
  if (!resource) {
    throw new Error(`LinkedIn deployment receipt has no resource for ${key}.`);
  }
  return resource;
}

function imageKey(concept: LinkedInBriefConcept): string {
  return `concept:${concept.id}:image`;
}

function creativeKey(concept: LinkedInBriefConcept): string {
  return `concept:${concept.id}:creative`;
}

function classifyWriteError(error: unknown): "ambiguous" | "failed" {
  if (error instanceof LocalDeploymentError) {
    return "failed";
  }
  return error instanceof LinkedInAdsApiError && error.status < 500
    ? "failed"
    : "ambiguous";
}

function assertUniqueConceptIds(concepts: LinkedInBriefConcept[]): void {
  const ids = concepts.map(({ id }) => id);
  if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) {
    throw new Error("LinkedIn brief concept IDs must be nonempty and unique.");
  }
}

function assertOperationId(operationId: string): void {
  if (!/^[A-Za-z0-9._:-]{1,64}$/u.test(operationId)) {
    throw new Error("LinkedIn deployment operation ID is invalid.");
  }
}

function jsonSafe(value: unknown): unknown {
  // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- provider plan fingerprint omits undefined fields.
  return JSON.parse(JSON.stringify(value)) as unknown;
}
