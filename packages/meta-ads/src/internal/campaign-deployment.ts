import {
  assertResumePlanFingerprint,
  fingerprintMutationPlan,
  parseLinkTracking,
} from "@patronage/connector-lifecycle";
import type {
  GuardedMutationReceipt,
  LinkTracking,
} from "@patronage/connector-lifecycle";

import { assertSpecialAdCategoryCountry } from "./boost-options.js";
import { metaCreativeUrlTags } from "./creative-url-tags.js";
import { destinationSpecMismatch } from "./destination-spec.js";
import { buildLinkCreativeInput } from "./link-creative-input.js";
import type { MetaCampaignPlanPlacements } from "./link-creative-input.js";
import { MetaAdsAmbiguousWriteError } from "./meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import { metaCurrencyOffset } from "./meta-ads-client.js";
import type { MetaAdsClient } from "./meta-ads-client.js";
import { removedMetaPlacement } from "./removed-placements.js";
import type {
  CreateAdCreativeInput,
  CreateAdInput,
  CreateAdSetInput,
  CreateCampaignInput,
  MetaBoostCallToActionType,
  MetaMediaUploadBytes,
} from "./types.js";

export type { MetaCampaignPlanPlacements } from "./link-creative-input.js";

/** One image of a planned creative: its bytes or a public URL to fetch it from. */
export interface MetaCampaignPlanImage {
  bytes?: MetaMediaUploadBytes;
  filename: string;
  /** Names the image in placement rules, e.g. `square` or `landscape`. */
  label: string;
  /** Required when a creative has more than one image. */
  placements?: MetaCampaignPlanPlacements;
  /**
   * Hex SHA-256 of the image bytes. When set, the deployment refuses bytes
   * that differ, so a plan naming a URL still pins the exact image.
   */
  sha256?: string;
  sourceUrl?: string;
}

/** Copy and images the deployment turns into an uploaded, created creative. */
/** Buttons a planned link creative may carry. */
export type MetaCampaignPlanCallToActionType =
  | MetaBoostCallToActionType
  | "CONTACT_US"
  | "GET_QUOTE";

export interface MetaCampaignPlanCreative {
  callToActionType: MetaCampaignPlanCallToActionType;
  description?: string;
  displayUrl?: string;
  headline: string;
  images: MetaCampaignPlanImage[];
  instagramUserId?: string;
  linkUrl: string;
  name?: string;
  pageId: string;
  primaryText: string;
  /**
   * Meta's url_tags: the query Meta appends to every link the creative
   * opens. `tagMetaCampaignPlan` fills it from the plan's tracking.
   */
  urlTags?: string;
}

/** An ad whose creative the deployment uploads and creates. */
export interface MetaCampaignPlanCreativeAd {
  adsetId: string;
  creative: MetaCampaignPlanCreative;
  name: string;
  status?: CreateAdInput["status"];
}

export type MetaCampaignPlanAd = CreateAdInput | MetaCampaignPlanCreativeAd;

export interface MetaCampaignDeploymentPlan {
  ads?: MetaCampaignPlanAd[];
  adSets?: CreateAdSetInput[];
  campaign: CreateCampaignInput;
  /**
   * UTM tagging for each new creative's link. Unset tags with source
   * facebook, medium paid_social, the campaign name, and the ad name as
   * content; false sends no url_tags. A creative's own urlTags wins.
   */
  tracking?: LinkTracking;
}

/**
 * The plan with each new creative's `urlTags` filled from the plan's
 * tracking and the campaign and ad names as people see them, before the
 * deployment binds them to an operation. A creative that already has
 * urlTags keeps them, and a key its link already carries is left out.
 * Ads that reuse an existing creative are unchanged.
 * https://developers.facebook.com/docs/marketing-api/reference/ad-creative/
 */
export function tagMetaCampaignPlan(
  plan: MetaCampaignDeploymentPlan
): MetaCampaignDeploymentPlan {
  if (plan.tracking === false || !plan.ads) {
    return plan;
  }
  return {
    ...plan,
    ads: plan.ads.map((ad) => {
      if (!("creative" in ad) || ad.creative.urlTags !== undefined) {
        return ad;
      }
      const urlTags = metaCreativeUrlTags({
        adName: ad.name,
        campaignName: plan.campaign.name,
        linkUrl: ad.creative.linkUrl,
        tracking: plan.tracking,
      });
      return urlTags === ""
        ? ad
        : { ...ad, creative: { ...ad.creative, urlTags } };
    }),
  };
}

/**
 * A deployment refused before its first provider write: nothing was created,
 * so the caller may treat it as failed rather than ambiguous.
 */
export class MetaCampaignDeploymentRefusalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MetaCampaignDeploymentRefusalError";
  }
}

export type MetaCampaignDeploymentStatus =
  | "ambiguous"
  | "failed"
  | "manual-review"
  | "pending"
  | "succeeded";

export interface MetaCampaignDeploymentStep {
  attempted: boolean;
  /** Meta's error message when the step failed or its validation did. */
  failureDetail?: string;
  key: string;
  providerRequestId?: string;
  providerResourceId?: string;
  stableIdentity: string;
  status: MetaCampaignDeploymentStatus;
}

export interface MetaCampaignDeploymentReceipt extends GuardedMutationReceipt<
  MetaCampaignDeploymentStep,
  MetaCampaignDeploymentStatus,
  "campaign.deploy"
> {
  provider: "meta";
}

export interface DeployMetaCampaignPlanOptions {
  /** See `PreviewMetaCampaignPlanOptions.allowActive`. */
  allowActive?: boolean;
  operationId: string;
  resumeReceipt?: MetaCampaignDeploymentReceipt;
  /**
   * Sends each campaign, ad set, creative, and ad create with
   * `execution_options=["validate_only"]` first and stops at the first one
   * Meta refuses, before that object is written.
   */
  validateBeforeCreate?: boolean;
  /**
   * Fetches a `sourceUrl` image so the deployment uploads its bytes rather
   * than asking Meta to fetch the URL. The plan, and its fingerprint, keep
   * the URL; pin the content with the image's `sha256`.
   */
  fetchImage?: (url: string) => Promise<ArrayBuffer>;
}

export interface PreviewMetaCampaignPlanOptions {
  /**
   * Plans create PAUSED objects. Set this to let a plan create its campaign,
   * ad sets, or ads ACTIVE, which starts spend as soon as Meta approves them.
   */
  allowActive?: boolean;
  operationId: string;
}

export interface MetaCampaignDeploymentResult {
  plan: MetaCampaignDeploymentPlan;
  receipt: MetaCampaignDeploymentReceipt;
  result?: {
    adIds: string[];
    adSetIds: string[];
    campaignId: string;
    /** Created creative IDs by ad index; absent for ads given a creativeId. */
    creativeIds: (string | undefined)[];
    /** Uploaded image hashes by ad index and image label. */
    imageHashes: Record<string, string>[];
  };
}

export type MetaCampaignPlanPreview = Omit<
  MetaCampaignDeploymentResult,
  "result"
>;

interface CampaignStepDefinition {
  execute: (
    receipt: MetaCampaignDeploymentReceipt
  ) => Promise<{ id: string; providerRequestId?: string }>;
  key: string;
  validate?: (
    receipt: MetaCampaignDeploymentReceipt
  ) => Promise<{ success: boolean }>;
  reconcile: (
    receipt: MetaCampaignDeploymentReceipt
  ) => Promise<{ id: string } | undefined>;
  stableIdentity: string;
}

export async function deployMetaCampaignPlan(
  client: MetaAdsClient,
  sourcePlan: MetaCampaignDeploymentPlan,
  options: DeployMetaCampaignPlanOptions
): Promise<MetaCampaignDeploymentResult> {
  // A plan refused here was never sent to Meta.
  const preview = await previewMetaCampaignPlan(sourcePlan, options).catch(
    (error: unknown) => {
      throw new MetaCampaignDeploymentRefusalError(
        errorMessage(error) ?? "The plan was refused before any write.",
        { cause: error }
      );
    }
  );
  const { plan } = preview;
  const definitions = campaignStepDefinitions(client, plan, options.fetchImage);
  const fingerprint = preview.receipt.planFingerprint;
  let receipt = options.resumeReceipt ?? preview.receipt;
  assertResumePlanFingerprint(receipt, fingerprint);
  assertReceipt(receipt, definitions, options.operationId);
  if (["manual-review", "succeeded"].includes(receipt.status)) {
    return campaignResult(plan, receipt);
  }
  if (options.resumeReceipt) {
    receipt = await verifySucceededSteps(definitions, receipt);
    if (receipt.status === "manual-review") {
      return campaignResult(plan, receipt);
    }
  }
  await assertReadyToWrite(client, plan, receipt, options.fetchImage);
  for (const definition of definitions) {
    const step = requireStep(receipt, definition.key);
    if (step.status === "succeeded") {
      continue;
    }
    if (step.status === "ambiguous") {
      let found: { id: string } | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- reconciliation follows the provider dependency chain.
        found = await definition.reconcile(receipt);
      } catch (error) {
        // Re-uploading a content-addressed image cannot duplicate it, so a
        // failed image reconcile stays retryable instead of manual review.
        if (definition.key.startsWith("image:")) {
          return campaignResult(
            plan,
            setOutcome(
              receipt,
              definition.key,
              "failed",
              requestId(error),
              errorMessage(error)
            )
          );
        }
        found = undefined;
      }
      if (!found) {
        return campaignResult(
          plan,
          setOutcome(receipt, definition.key, "manual-review")
        );
      }
      receipt = updateStep(receipt, definition.key, {
        ...step,
        providerResourceId: found.id,
        status: "succeeded",
      });
      continue;
    }
    if (options.validateBeforeCreate && definition.validate) {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each validation needs resolved predecessor IDs.
      const stopped = await validateStep(definition, receipt);
      if (stopped) {
        return campaignResult(plan, stopped);
      }
    }
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- every child write depends on resolved predecessor IDs.
      const created = await definition.execute(receipt);
      if (!created.id.trim()) {
        throw new MetaAdsAmbiguousWriteError({
          method: "POST",
          path: definition.key,
          providerRequestId: created.providerRequestId,
        });
      }
      receipt = updateStep(receipt, definition.key, {
        ...step,
        attempted: true,
        ...(created.providerRequestId
          ? { providerRequestId: created.providerRequestId }
          : {}),
        providerResourceId: created.id,
        status: "succeeded",
      });
    } catch (error) {
      const status =
        error instanceof MetaAdsAmbiguousWriteError ? "ambiguous" : "failed";
      return campaignResult(
        plan,
        setOutcome(
          receipt,
          definition.key,
          status,
          requestId(error),
          errorMessage(error)
        )
      );
    }
  }
  return campaignResult(plan, { ...receipt, status: "succeeded" });
}

/**
 * Runs a step's validate-only check. Returns the receipt to stop with when
 * Meta refuses it, or answers with an object id (a possible real create).
 */
async function validateStep(
  definition: CampaignStepDefinition,
  receipt: MetaCampaignDeploymentReceipt
): Promise<MetaCampaignDeploymentReceipt | undefined> {
  try {
    const validation = await definition.validate?.(receipt);
    return validation?.success === false
      ? setOutcome(
          receipt,
          definition.key,
          "failed",
          undefined,
          "Meta validate_only did not report success."
        )
      : undefined;
  } catch (error) {
    if (error instanceof MetaAdsAmbiguousWriteError) {
      // Meta answered the check with an id: it may have created the object,
      // so reconcile it rather than create it again.
      return setOutcome(
        receipt,
        definition.key,
        "ambiguous",
        requestId(error),
        "Meta answered a validate-only check with an object id."
      );
    }
    return setOutcome(
      receipt,
      definition.key,
      "failed",
      undefined,
      errorMessage(error)
    );
  }
}

/** Validates, binds, and fingerprints a campaign plan without provider activity. */
export async function previewMetaCampaignPlan(
  sourcePlan: MetaCampaignDeploymentPlan,
  options: PreviewMetaCampaignPlanOptions
): Promise<MetaCampaignPlanPreview> {
  assertOperationId(options.operationId);
  assertCampaignPlan(sourcePlan);
  assertPausedUnlessAllowed(sourcePlan, options.allowActive === true);
  const plan = bindCampaignPlan(
    tagMetaCampaignPlan(sourcePlan),
    options.operationId
  );
  const definitions = campaignStepMetadata(plan);
  const fingerprint = await fingerprintMutationPlan(
    jsonSafe(await withImageDigests(plan))
  );
  return {
    plan,
    receipt: createReceipt(definitions, options.operationId, fingerprint),
  };
}

function campaignStepDefinitions(
  client: MetaAdsClient,
  plan: MetaCampaignDeploymentPlan,
  fetchImage?: (url: string) => Promise<ArrayBuffer>
): CampaignStepDefinition[] {
  const images = planImages(plan);
  return [
    // Each distinct image uploads once, before any campaign object exists,
    // so a changed or unreadable file stops the deployment with no campaign
    // created. Meta stores images by content hash: a repeated upload of the
    // same bytes returns the same hash and never duplicates it.
    ...images.map(({ image, key }): CampaignStepDefinition => ({
      execute: () => uploadPlanImage(client, image, fetchImage),
      key,
      reconcile: async (receipt) => {
        const hash = requireStep(receipt, key).providerResourceId;
        if (!hash) {
          return uploadPlanImage(client, image, fetchImage);
        }
        const found = await client.findAdImageByHash({ hash });
        return found ? { id: found.hash } : undefined;
      },
      stableIdentity: imageIdentity(image),
    })),
    {
      execute: () => client.createCampaign(plan.campaign),
      key: "campaign",
      reconcile: () => client.findCampaignByName({ name: plan.campaign.name }),
      stableIdentity: plan.campaign.name,
      validate: () =>
        client.validateCreate({ input: plan.campaign, kind: "campaign" }),
    },
    ...(plan.adSets ?? []).map((adSet, index) => ({
      execute: (receipt: MetaCampaignDeploymentReceipt) =>
        client.createAdSet({
          ...adSet,
          campaignId: resolveCampaignId(adSet.campaignId, receipt),
        }),
      key: adSetKey(index),
      reconcile: (receipt: MetaCampaignDeploymentReceipt) =>
        client.findAdSetByName({
          campaignId: resolveCampaignId(adSet.campaignId, receipt),
          name: adSet.name,
        }),
      stableIdentity: adSet.name,
      validate: (receipt: MetaCampaignDeploymentReceipt) =>
        client.validateCreate({
          input: {
            ...adSet,
            campaignId: resolveCampaignId(adSet.campaignId, receipt),
          },
          kind: "adSet",
        }),
    })),
    ...(plan.ads ?? []).flatMap((ad, index) =>
      adStepDefinitions(client, ad, index, images)
    ),
  ];
}

interface PlanImageStep {
  image: MetaCampaignPlanImage;
  key: string;
}

/**
 * What makes two plan images the same upload: their pinned content, else
 * their URL, else their file name.
 */
function imageIdentity(image: MetaCampaignPlanImage): string {
  if (image.sha256) {
    return `sha256:${image.sha256}`;
  }
  return image.sourceUrl ? `url:${image.sourceUrl}` : `file:${image.filename}`;
}

/** Each distinct image of the plan once, in order of first use. */
function planImages(plan: MetaCampaignDeploymentPlan): PlanImageStep[] {
  const seen = new Map<string, PlanImageStep>();
  for (const ad of plan.ads ?? []) {
    for (const image of "creative" in ad ? ad.creative.images : []) {
      const identity = imageIdentity(image);
      if (!seen.has(identity)) {
        seen.set(identity, { image, key: imageKey(seen.size) });
      }
    }
  }
  return [...seen.values()];
}

function imageStepKey(
  images: PlanImageStep[],
  image: MetaCampaignPlanImage
): string {
  const identity = imageIdentity(image);
  const step = images.find((entry) => imageIdentity(entry.image) === identity);
  if (!step) {
    throw new Error(
      `Meta campaign plan image ${image.label} has no upload step.`
    );
  }
  return step.key;
}

function adStepDefinitions(
  client: MetaAdsClient,
  ad: MetaCampaignPlanAd,
  index: number,
  images: PlanImageStep[]
): CampaignStepDefinition[] {
  const creative = "creative" in ad ? ad.creative : undefined;
  const createAdInput = (
    receipt: MetaCampaignDeploymentReceipt
  ): CreateAdInput => ({
    adsetId: resolveAdSetId(ad.adsetId, receipt),
    creativeId:
      "creativeId" in ad
        ? ad.creativeId
        : requireResource(receipt, creativeKey(index)),
    name: ad.name,
    ...(ad.status ? { status: ad.status } : {}),
  });
  const adStep: CampaignStepDefinition = {
    execute: (receipt) => client.createAd(createAdInput(receipt)),
    key: adKey(index),
    reconcile: (receipt) =>
      client.findAdByName({
        adSetId: resolveAdSetId(ad.adsetId, receipt),
        name: ad.name,
      }),
    stableIdentity: ad.name,
    validate: (receipt) =>
      client.validateCreate({ input: createAdInput(receipt), kind: "ad" }),
  };
  if (!creative) {
    return [adStep];
  }
  const creativeName = creative.name ?? "";
  const createCreativeInput = (
    receipt: MetaCampaignDeploymentReceipt
  ): CreateAdCreativeInput =>
    buildLinkCreativeInput(creative, (label) => {
      const image = creative.images.find((entry) => entry.label === label);
      if (!image) {
        throw new Error(`Meta campaign plan has no image ${label}.`);
      }
      return requireResource(receipt, imageStepKey(images, image));
    });
  const creativeStep: CampaignStepDefinition = {
    execute: async (receipt) =>
      confirmWebsiteDestination(
        client,
        await client.createAdCreative(createCreativeInput(receipt))
      ),
    key: creativeKey(index),
    // A creative found on resume must also keep the website; one that does
    // not leaves the step for manual review.
    reconcile: async () => {
      const found = await client.findAdCreativeByName({ name: creativeName });
      return found ? confirmWebsiteDestination(client, found) : undefined;
    },
    stableIdentity: creativeName,
    validate: (receipt) =>
      client.validateCreate({
        input: createCreativeInput(receipt),
        kind: "adCreative",
      }),
  };
  return [creativeStep, adStep];
}

/**
 * Reads a website creative back before an ad uses it, after its create or
 * when a resume finds it by name. A destination other than the shop opt-out
 * Loop sent, or a readback that fails, leaves the creative ambiguous: it
 * exists, but Loop cannot show it keeps the link.
 */
async function confirmWebsiteDestination<
  Created extends { id: string; providerRequestId?: string },
>(client: MetaAdsClient, created: Created): Promise<Created> {
  if (!created.id.trim()) {
    return created;
  }
  const ambiguous = (cause?: unknown) =>
    new MetaAdsAmbiguousWriteError({
      cause,
      method: "POST",
      path: `adcreatives destination_spec of ${created.id}`,
      providerRequestId: created.providerRequestId,
    });
  let creative: Awaited<ReturnType<MetaAdsClient["getAdCreative"]>>;
  try {
    creative = await client.getAdCreative({ creativeId: created.id });
  } catch (error) {
    throw ambiguous(error);
  }
  if (destinationSpecMismatch(creative.destination_spec)) {
    throw ambiguous();
  }
  return created;
}

async function uploadPlanImage(
  client: MetaAdsClient,
  image: MetaCampaignPlanImage,
  fetchImage?: (url: string) => Promise<ArrayBuffer>
): Promise<{ id: string }> {
  const bytes =
    image.bytes ??
    (image.sourceUrl && fetchImage
      ? await fetchImage(image.sourceUrl)
      : undefined);
  if (image.sha256 && !bytes) {
    throw new Error(
      `Image ${image.label} is pinned by sha256, so its bytes must be given or fetched.`
    );
  }
  if (image.sha256 && bytes && (await sha256(bytes)) !== image.sha256) {
    throw new Error(
      `Image ${image.label} does not match its sha256 pin; it changed since the plan.`
    );
  }
  const uploaded = await client.uploadAdImage({
    filename: image.filename,
    ...(bytes ? { bytes } : { sourceUrl: image.sourceUrl }),
  });
  const hash = Object.values(uploaded.images ?? {})[0]?.hash;
  if (!hash) {
    throw new MetaAdsAmbiguousWriteError({
      method: "POST",
      path: "adimages",
    });
  }
  return { id: hash };
}

function campaignStepMetadata(
  plan: MetaCampaignDeploymentPlan
): Pick<CampaignStepDefinition, "key" | "stableIdentity">[] {
  return [
    ...planImages(plan).map(({ image, key }) => ({
      key,
      stableIdentity: imageIdentity(image),
    })),
    { key: "campaign", stableIdentity: plan.campaign.name },
    ...(plan.adSets ?? []).map((adSet, index) => ({
      key: adSetKey(index),
      stableIdentity: adSet.name,
    })),
    ...(plan.ads ?? []).flatMap((ad, index) => [
      ...("creative" in ad
        ? [
            {
              key: creativeKey(index),
              stableIdentity: ad.creative.name ?? "",
            },
          ]
        : []),
      { key: adKey(index), stableIdentity: ad.name },
    ]),
  ];
}

function bindCampaignPlan(
  plan: MetaCampaignDeploymentPlan,
  operationId: string
): MetaCampaignDeploymentPlan {
  return {
    ads: plan.ads?.map((ad, index) =>
      "creative" in ad
        ? {
            ...ad,
            creative: {
              ...ad.creative,
              name: `${ad.creative.name ?? ad.name} [patronage:${operationId}:creative:${index + 1}]`,
            },
            name: `${ad.name} [patronage:${operationId}:ad:${index + 1}]`,
          }
        : {
            ...ad,
            name: `${ad.name} [patronage:${operationId}:ad:${index + 1}]`,
          }
    ),
    adSets: plan.adSets?.map((adSet, index) => ({
      ...adSet,
      name: `${adSet.name} [patronage:${operationId}:ad-set:${index + 1}]`,
    })),
    campaign: {
      ...plan.campaign,
      name: `${plan.campaign.name} [patronage:${operationId}]`,
    },
  };
}

async function verifySucceededSteps(
  definitions: CampaignStepDefinition[],
  receipt: MetaCampaignDeploymentReceipt
): Promise<MetaCampaignDeploymentReceipt> {
  for (const definition of definitions) {
    const step = requireStep(receipt, definition.key);
    if (step.status !== "succeeded") {
      break;
    }
    let found: { id: string } | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- predecessor evidence must be verified before resumed writes.
      found = await definition.reconcile(receipt);
    } catch {
      found = undefined;
    }
    if (!found || found.id !== step.providerResourceId) {
      return setOutcome(receipt, definition.key, "manual-review");
    }
  }
  return receipt;
}

function createReceipt(
  definitions: Pick<CampaignStepDefinition, "key" | "stableIdentity">[],
  operationId: string,
  planFingerprint: string
): MetaCampaignDeploymentReceipt {
  return {
    operationId,
    operationKind: "campaign.deploy",
    planFingerprint,
    provider: "meta",
    status: "pending",
    steps: definitions.map((definition) => ({
      attempted: false,
      key: definition.key,
      stableIdentity: definition.stableIdentity,
      status: "pending",
    })),
  };
}

function assertReceipt(
  receipt: MetaCampaignDeploymentReceipt,
  definitions: CampaignStepDefinition[],
  operationId: string
): void {
  if (
    receipt.operationId !== operationId ||
    receipt.operationKind !== "campaign.deploy" ||
    receipt.provider !== "meta" ||
    receipt.steps.length !== definitions.length
  ) {
    throw new Error("Meta campaign deployment receipt identity is invalid.");
  }
  let incomplete = false;
  for (const [index, step] of receipt.steps.entries()) {
    const definition = definitions[index];
    if (
      !definition ||
      step.key !== definition.key ||
      step.stableIdentity !== definition.stableIdentity ||
      (step.status === "pending") !== !step.attempted ||
      (step.status === "succeeded" && !step.providerResourceId)
    ) {
      throw new Error(`Meta campaign deployment step ${step.key} is invalid.`);
    }
    if (step.status !== "succeeded") {
      incomplete = true;
    } else if (incomplete) {
      throw new Error("Meta campaign deployment receipt success is unordered.");
    }
  }
  const expected =
    receipt.steps.find(({ status }) => status !== "succeeded")?.status ??
    "succeeded";
  if (receipt.status !== expected) {
    throw new Error("Meta campaign deployment receipt status is incoherent.");
  }
}

function campaignResult(
  plan: MetaCampaignDeploymentPlan,
  receipt: MetaCampaignDeploymentReceipt
): MetaCampaignDeploymentResult {
  if (receipt.status !== "succeeded") {
    return { plan, receipt };
  }
  return {
    plan,
    receipt,
    result: {
      adIds: (plan.ads ?? []).map((_, index) =>
        requireResource(receipt, adKey(index))
      ),
      adSetIds: (plan.adSets ?? []).map((_, index) =>
        requireResource(receipt, adSetKey(index))
      ),
      campaignId: requireResource(receipt, "campaign"),
      creativeIds: (plan.ads ?? []).map((ad, index) =>
        "creative" in ad
          ? requireResource(receipt, creativeKey(index))
          : undefined
      ),
      imageHashes: (plan.ads ?? []).map((ad) =>
        "creative" in ad
          ? Object.fromEntries(
              ad.creative.images.map((image) => [
                image.label,
                requireResource(receipt, imageStepKey(planImages(plan), image)),
              ])
            )
          : {}
      ),
    },
  };
}

function setOutcome(
  receipt: MetaCampaignDeploymentReceipt,
  key: string,
  status: "ambiguous" | "failed" | "manual-review",
  providerRequestId?: string,
  error?: string
): MetaCampaignDeploymentReceipt {
  const step = requireStep(receipt, key);
  return {
    ...updateStep(receipt, key, {
      ...step,
      attempted: true,
      ...(providerRequestId ? { providerRequestId } : {}),
      ...(error ? { failureDetail: error } : {}),
      status,
    }),
    status,
  };
}

function updateStep(
  receipt: MetaCampaignDeploymentReceipt,
  key: string,
  step: MetaCampaignDeploymentStep
): MetaCampaignDeploymentReceipt {
  return {
    ...receipt,
    steps: receipt.steps.map((candidate) =>
      candidate.key === key ? step : candidate
    ),
  };
}

function requireStep(
  receipt: MetaCampaignDeploymentReceipt,
  key: string
): MetaCampaignDeploymentStep {
  const step = receipt.steps.find((candidate) => candidate.key === key);
  if (!step) {
    throw new Error(`Meta campaign deployment receipt is missing ${key}.`);
  }
  return step;
}

function requireResource(
  receipt: MetaCampaignDeploymentReceipt,
  key: string
): string {
  const id = requireStep(receipt, key).providerResourceId;
  if (!id) {
    throw new Error(`Meta campaign deployment receipt has no ${key} ID.`);
  }
  return id;
}

function resolveAdSetId(
  source: string,
  receipt: MetaCampaignDeploymentReceipt
): string {
  if (source === "$adSetId") {
    return requireResource(receipt, adSetKey(0));
  }
  const match = /^\$adSetId(?<index>\d+)$/u.exec(source);
  return match?.groups?.index
    ? requireResource(receipt, adSetKey(Number(match.groups.index) - 1))
    : source;
}

function resolveCampaignId(
  source: string,
  receipt: MetaCampaignDeploymentReceipt
): string {
  return source === "$campaignId"
    ? requireResource(receipt, "campaign")
    : source;
}

/**
 * The same country rules a boost applies: an assigned ISO code, and only
 * with a declared special ad category. A political campaign has no boost
 * targeting to derive its country from, so it must name one: Meta requires
 * the field for ISSUES_ELECTIONS_POLITICS, and its tax-country default
 * covers only housing, employment, and financial products.
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/special-ad-category#issues-elections-politics
 */
function assertCampaignCountry(
  campaign: MetaCampaignDeploymentPlan["campaign"]
): void {
  const declared = assertSpecialAdCategoryCountry(
    campaign.specialAdCategories,
    campaign.specialAdCategoryCountry
  );
  if (
    declared.includes("ISSUES_ELECTIONS_POLITICS") &&
    campaign.specialAdCategoryCountry === undefined
  ) {
    throw new Error(
      "A political campaign (ISSUES_ELECTIONS_POLITICS) needs specialAdCategoryCountry: the ISO 3166-1 alpha-2 countries it runs in."
    );
  }
}

function assertCampaignPlan(plan: MetaCampaignDeploymentPlan): void {
  parseLinkTracking(plan.tracking, "tracking");
  assertCampaignCountry(plan.campaign);
  assertBudgetsAndBids(plan);
  assertPlanCreatives(plan);
  assertNoRemovedPlacements(plan);
  const adSetCount = plan.adSets?.length ?? 0;
  for (const adSet of plan.adSets ?? []) {
    if (
      adSet.campaignId.startsWith("$") &&
      adSet.campaignId !== "$campaignId"
    ) {
      throw new Error(
        `Meta campaign plan has invalid campaign placeholder ${adSet.campaignId}.`
      );
    }
  }
  for (const ad of plan.ads ?? []) {
    if (ad.adsetId === "$adSetId" && adSetCount === 0) {
      throw new Error("Meta campaign plan references a missing first ad set.");
    }
    const match = /^\$adSetId(?<index>\d+)$/u.exec(ad.adsetId);
    const referencedIndex = match?.groups?.index;
    if (ad.adsetId.startsWith("$") && ad.adsetId !== "$adSetId" && !match) {
      throw new Error(
        `Meta campaign plan has invalid ad set placeholder ${ad.adsetId}.`
      );
    }
    if (
      referencedIndex &&
      (Number(referencedIndex) < 1 || Number(referencedIndex) > adSetCount)
    ) {
      throw new Error(
        `Meta campaign plan references missing ad set ${referencedIndex}.`
      );
    }
  }
}

/**
 * Refuses a placement Graph API v26.0 removed, in an ad set's targeting or
 * a creative image's placements, before any upload, read or create: Meta
 * would otherwise refuse the ad set after the campaign exists.
 */
function assertNoRemovedPlacements(plan: MetaCampaignDeploymentPlan): void {
  for (const adSet of plan.adSets ?? []) {
    const removed = removedMetaPlacement(adSet.targeting);
    if (removed) {
      throw new Error(
        `Meta ad set "${adSet.name}" targets ${removed}, a placement Graph API v26.0 removed.`
      );
    }
  }
  for (const [index, ad] of (plan.ads ?? []).entries()) {
    const images = "creative" in ad ? ad.creative.images : [];
    for (const image of images) {
      const removed = removedMetaPlacement(image.placements);
      if (removed) {
        throw new Error(
          `Meta campaign plan ad ${index + 1} creative image ${image.label} names ${removed}, a placement Graph API v26.0 removed.`
        );
      }
    }
  }
}

const HTTPS_URL = /^https:\/\/\S+$/u;
const GRAPH_ID = /^\d+$/u;
const IMAGE_LABEL = /^[A-Za-z0-9_-]{1,40}$/u;

function hasBudget(input: {
  dailyBudget?: number;
  lifetimeBudget?: number;
}): boolean {
  return input.dailyBudget !== undefined || input.lifetimeBudget !== undefined;
}

/** A budget at one level only, and every capped bid strategy with its cap. */
function assertBudgetsAndBids(plan: MetaCampaignDeploymentPlan): void {
  const campaignBudget = hasBudget(plan.campaign);
  for (const adSet of plan.adSets ?? []) {
    if (campaignBudget && hasBudget(adSet)) {
      throw new Error(
        `Meta campaign plan puts a budget on both the campaign and ad set "${adSet.name}"; use one level.`
      );
    }
    if (campaignBudget && adSet.bidStrategy !== undefined) {
      throw new Error(
        `Meta ad set "${adSet.name}" sets a bid strategy under a campaign budget; Meta takes the bid strategy on the campaign then.`
      );
    }
    const capped =
      adSet.bidStrategy === "LOWEST_COST_WITH_BID_CAP" ||
      adSet.bidStrategy === "COST_CAP";
    if (capped && !(adSet.bidAmount && adSet.bidAmount > 0)) {
      throw new Error(
        `Meta ad set "${adSet.name}" uses ${adSet.bidStrategy} without a positive bidAmount.`
      );
    }
    if (!capped && adSet.bidAmount !== undefined) {
      throw new Error(
        `Meta ad set "${adSet.name}" has a bidAmount but no capped bid strategy.`
      );
    }
  }
}

function assertPlanCreatives(plan: MetaCampaignDeploymentPlan): void {
  for (const [index, ad] of (plan.ads ?? []).entries()) {
    if ("creative" in ad === "creativeId" in ad) {
      throw new Error(
        `Meta campaign plan ad ${index + 1} needs exactly one of creative or creativeId.`
      );
    }
    if ("creative" in ad) {
      assertPlanCreative(ad.creative, index);
    }
  }
  if (planImages(plan).length > MAX_DISTINCT_IMAGES) {
    throw new Error(
      `Meta campaign plan uses more than ${MAX_DISTINCT_IMAGES} distinct images.`
    );
  }
}

/** Checks made before the first write; a refusal here created nothing. */
async function assertReadyToWrite(
  client: MetaAdsClient,
  plan: MetaCampaignDeploymentPlan,
  receipt: MetaCampaignDeploymentReceipt,
  fetchImage: ((url: string) => Promise<ArrayBuffer>) | undefined
): Promise<void> {
  try {
    await assertMoneyScale(client, plan);
    assertPinnedImages(plan, receipt, fetchImage);
  } catch (error) {
    throw new MetaCampaignDeploymentRefusalError(
      errorMessage(error) ?? "The deployment was refused before any write.",
      { cause: error }
    );
  }
}

function planHasMoney(plan: MetaCampaignDeploymentPlan): boolean {
  return [plan.campaign, ...(plan.adSets ?? [])].some(
    (entry) =>
      hasBudget(entry) ||
      ("bidAmount" in entry && entry.bidAmount !== undefined)
  );
}

/**
 * Before any write, the account's currency must use the minor-unit scale the
 * client writes money in, so a budget or bid is never sent 100 times too
 * large (or small) in a whole-unit currency such as JPY.
 */
async function assertMoneyScale(
  client: MetaAdsClient,
  plan: MetaCampaignDeploymentPlan
): Promise<void> {
  if (!planHasMoney(plan)) {
    return;
  }
  const account = await client.getAdAccount();
  const expected = metaCurrencyOffset(account.currency);
  const written = client.getMoneyOffset?.() ?? 100;
  if (expected !== written) {
    throw new Error(
      `The ad account's currency ${account.currency} counts ${expected} minor unit(s) per unit, but this client writes ${written}; create the client with accountCurrency "${account.currency}".`
    );
  }
  for (const amount of planAmounts(plan)) {
    if (amount > 0 && Math.round(amount * expected) < 1) {
      throw new Error(
        `Meta amount ${amount} rounds to zero in ${account.currency}'s minor units.`
      );
    }
  }
}

function planAmounts(plan: MetaCampaignDeploymentPlan): number[] {
  return [plan.campaign, ...(plan.adSets ?? [])].flatMap((entry) =>
    [
      entry.dailyBudget,
      entry.lifetimeBudget,
      "bidAmount" in entry ? entry.bidAmount : undefined,
    ].filter((amount): amount is number => amount !== undefined)
  );
}

const MAX_DISTINCT_IMAGES = 50;

/** Plans create PAUSED objects unless the caller opts in to ACTIVE. */
function assertPausedUnlessAllowed(
  plan: MetaCampaignDeploymentPlan,
  allowActive: boolean
): void {
  const active = [
    plan.campaign,
    ...(plan.adSets ?? []),
    ...(plan.ads ?? []),
  ].some((entry) => entry.status === "ACTIVE");
  if (active && !allowActive) {
    throw new Error(
      "Meta campaign plan creates ACTIVE objects; plans create PAUSED objects unless allowActive is set."
    );
  }
}

/**
 * Before any write, every image pinned by sha256 to a URL that is not
 * uploaded yet must have a fetcher to read it. Its content is checked when
 * its upload step fetches it, before the campaign exists.
 */
function assertPinnedImages(
  plan: MetaCampaignDeploymentPlan,
  receipt: MetaCampaignDeploymentReceipt,
  fetchImage: ((url: string) => Promise<ArrayBuffer>) | undefined
): void {
  for (const { image, key } of planImages(plan)) {
    const pending = requireStep(receipt, key).status !== "succeeded";
    if (pending && image.sha256 && !image.bytes && !fetchImage) {
      throw new Error(
        `Image ${image.label} is pinned by sha256 to a URL, and no fetchImage was given to read it.`
      );
    }
  }
}

function assertPlanCreative(
  creative: MetaCampaignPlanCreative,
  index: number
): void {
  const label = `Meta campaign plan ad ${index + 1} creative`;
  for (const [field, value] of [
    ["headline", creative.headline],
    ["primaryText", creative.primaryText],
  ] as const) {
    if (!value.trim()) {
      throw new Error(`${label} needs a ${field}.`);
    }
  }
  if (!HTTPS_URL.test(creative.linkUrl)) {
    throw new Error(`${label} linkUrl must be an https URL.`);
  }
  if (!GRAPH_ID.test(creative.pageId)) {
    throw new Error(`${label} pageId must be a numeric Page ID.`);
  }
  if (creative.images.length === 0) {
    throw new Error(`${label} needs at least one image.`);
  }
  const labels = new Set<string>();
  for (const image of creative.images) {
    if (!IMAGE_LABEL.test(image.label) || labels.has(image.label)) {
      throw new Error(
        `${label} image labels must be unique letters, digits, - or _.`
      );
    }
    labels.add(image.label);
    if (Boolean(image.bytes) === Boolean(image.sourceUrl)) {
      throw new Error(
        `${label} image ${image.label} needs exactly one of bytes or sourceUrl.`
      );
    }
    if (image.sourceUrl && !HTTPS_URL.test(image.sourceUrl)) {
      throw new Error(
        `${label} image ${image.label} sourceUrl must be an https URL.`
      );
    }
    if (image.sha256 !== undefined && !/^[a-f0-9]{64}$/u.test(image.sha256)) {
      throw new Error(
        `${label} image ${image.label} sha256 must be 64 lowercase hex characters.`
      );
    }
    if (!image.filename.trim()) {
      throw new Error(`${label} image ${image.label} needs a filename.`);
    }
    if (creative.images.length > 1 && !image.placements) {
      throw new Error(
        `${label} image ${image.label} needs placements: a creative with several images serves each by placement.`
      );
    }
  }
}

function adSetKey(index: number): string {
  return `ad-set:${index + 1}`;
}

function adKey(index: number): string {
  return `ad:${index + 1}`;
}

function creativeKey(index: number): string {
  return `creative:${index + 1}`;
}

function imageKey(index: number): string {
  return `image:${index + 1}`;
}

function errorMessage(error: unknown): string | undefined {
  return error instanceof Error ? error.message.slice(0, 500) : undefined;
}

/** Replaces image bytes with their SHA-256 so the fingerprint covers content. */
async function withImageDigests(
  plan: MetaCampaignDeploymentPlan
): Promise<MetaCampaignDeploymentPlan> {
  if (!plan.ads?.some((ad) => "creative" in ad)) {
    return plan;
  }
  return {
    ...plan,
    ads: await Promise.all(
      plan.ads.map(async (ad) => {
        if (!("creative" in ad)) {
          return ad;
        }
        return {
          ...ad,
          creative: {
            ...ad.creative,
            images: await Promise.all(
              ad.creative.images.map(async ({ bytes, ...image }) =>
                bytes ? { ...image, bytesSha256: await sha256(bytes) } : image
              )
            ),
          },
        };
      })
    ),
  };
}

async function sha256(bytes: MetaMediaUploadBytes): Promise<string> {
  const buffer = bytes instanceof Blob ? await bytes.arrayBuffer() : bytes;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function requestId(error: unknown): string | undefined {
  if (error instanceof MetaAdsAmbiguousWriteError) {
    return error.providerRequestId;
  }
  return error instanceof MetaAdsApiError ? error.fbtraceId : undefined;
}

function assertOperationId(operationId: string): void {
  if (!/^[A-Za-z0-9._:-]{1,64}$/u.test(operationId)) {
    throw new Error("Meta campaign deployment operation ID is invalid.");
  }
}

function jsonSafe(value: unknown): unknown {
  // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- provider plan fingerprint omits undefined values.
  return JSON.parse(JSON.stringify(value)) as unknown;
}

export type MetaCampaignRemovalMode = "archive" | "delete";

export interface MetaCampaignRemovalStep {
  action: "archived" | "deleted" | "kept" | "skipped" | "unresolved";
  error?: string;
  key: string;
  providerResourceId: string;
}

/**
 * Archives or deletes what a deployment receipt says this package created,
 * children first. Each object must still carry the name the deployment bound
 * to it (`[patronage:<operationId>...]`), so a wrong receipt cannot reach
 * another campaign. Uploaded images are kept: Meta stores them by content
 * hash and other ads may use the same image. Archive leaves creatives, which
 * spend nothing; delete removes them.
 */
export async function removeMetaCampaignDeployment(
  client: MetaAdsClient,
  receipt: MetaCampaignDeploymentReceipt,
  options: { mode: MetaCampaignRemovalMode }
): Promise<MetaCampaignRemovalStep[]> {
  assertOperationId(receipt.operationId);
  if (
    receipt.operationKind !== "campaign.deploy" ||
    receipt.provider !== "meta"
  ) {
    throw new Error("Meta campaign deployment receipt identity is invalid.");
  }
  const results: MetaCampaignRemovalStep[] = [];
  for (const step of receipt.steps.toReversed()) {
    const id = step.providerResourceId ?? "";
    if (step.status === "ambiguous") {
      // The write may have created an object Loop never learned the id of.
      results.push({
        action: "unresolved",
        error:
          "This write's outcome is unknown; find the object by its name in Ads Manager.",
        key: step.key,
        providerResourceId: id,
      });
      continue;
    }
    if (
      !id ||
      (step.status !== "succeeded" && step.status !== "manual-review")
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- children go before their parents.
    results.push(await removeStep(client, receipt, step, options.mode));
  }
  return results;
}

async function removeStep(
  client: MetaAdsClient,
  receipt: MetaCampaignDeploymentReceipt,
  step: MetaCampaignDeploymentStep,
  mode: MetaCampaignRemovalMode
): Promise<MetaCampaignRemovalStep> {
  const id = step.providerResourceId ?? "";
  const [kind] = step.key.split(":");
  if (kind === "image" || (kind === "creative" && mode === "archive")) {
    return { action: "kept", key: step.key, providerResourceId: id };
  }
  const skipped = (error: string): MetaCampaignRemovalStep => ({
    action: "skipped",
    error,
    key: step.key,
    providerResourceId: id,
  });
  try {
    const name = await readCreatedName(client, kind, id);
    if (
      !(name === step.stableIdentity && carriesTag(name, receipt.operationId))
    ) {
      return skipped("The object's name no longer matches this deployment.");
    }
    const children = await liveChildren(client, kind, id);
    // Meta deletes a parent's children with it, including ones this
    // deployment did not create or chose to keep; archiving a parent stops
    // every child under it. So a delete waits for every child to be gone,
    // and an archive refuses a parent with children it did not create.
    const created = new Set(
      receipt.steps.flatMap((entry) =>
        entry.providerResourceId ? [entry.providerResourceId] : []
      )
    );
    const blocking =
      mode === "delete"
        ? children
        : children.filter((child) => !created.has(child));
    if (blocking.length > 0) {
      return skipped(
        mode === "delete"
          ? `It still has children (${blocking.join(", ")}) that deleting it would also delete; remove or archive them first, or use archive mode.`
          : `It has children this deployment did not create (${blocking.join(", ")}) that archiving it would stop.`
      );
    }
    await removeCreated(client, kind, id, mode);
    return {
      action: mode === "archive" ? "archived" : "deleted",
      key: step.key,
      providerResourceId: id,
    };
  } catch (error) {
    return skipped(errorMessage(error) ?? "Meta refused the removal.");
  }
}

/** The name ends in exactly this operation's tag, not a longer id's. */
function carriesTag(name: string, operationId: string): boolean {
  const tag = `[patronage:${operationId}`;
  const start = name.lastIndexOf(tag);
  if (start === -1 || !name.endsWith("]")) {
    return false;
  }
  const next = name.at(start + tag.length) ?? "";
  return next === "]" || next === ":";
}

async function liveChildren(
  client: MetaAdsClient,
  kind: string | undefined,
  id: string
): Promise<string[]> {
  if (kind === "campaign") {
    const [adSets, ads] = await Promise.all([
      client.listChildIds({ edge: "adsets", parentId: id }),
      client.listChildIds({ edge: "ads", parentId: id }),
    ]);
    return [...adSets, ...ads];
  }
  if (kind === "ad-set") {
    return client.listChildIds({ edge: "ads", parentId: id });
  }
  return [];
}

async function readCreatedName(
  client: MetaAdsClient,
  kind: string | undefined,
  id: string
): Promise<string | undefined> {
  switch (kind) {
    case "campaign": {
      const campaign = await client.getCampaign({ campaignId: id });
      return campaign.name;
    }
    case "ad-set": {
      const adSet = await client.getAdSet({ adSetId: id });
      return adSet.name;
    }
    case "creative": {
      const creative = await client.getAdCreative({ creativeId: id });
      return creative.name;
    }
    case "ad": {
      const ad = await client.getAd({ adId: id });
      return ad.name;
    }
    default: {
      throw new Error(`Unknown Meta deployment step kind ${kind ?? ""}.`);
    }
  }
}

async function removeCreated(
  client: MetaAdsClient,
  kind: string | undefined,
  id: string,
  mode: MetaCampaignRemovalMode
): Promise<void> {
  if (mode === "delete") {
    await client.deleteObject({ id });
    return;
  }
  if (kind === "campaign") {
    await client.updateCampaign({ campaignId: id, status: "ARCHIVED" });
  } else if (kind === "ad-set") {
    await client.updateAdSet({ adSetId: id, status: "ARCHIVED" });
  } else {
    await client.updateAd({ adId: id, status: "ARCHIVED" });
  }
}
