import {
  assertResumePlanFingerprint,
  fingerprintMutationPlan,
} from "@patronage/connector-lifecycle";
import type {
  GuardedMutationReceipt,
  MutationStepStatus,
} from "@patronage/connector-lifecycle";

import { MetaAdsAmbiguousWriteError } from "./meta-ads-ambiguous-write-error.js";
import { MetaAdsApiError } from "./meta-ads-api-error.js";
import type { MetaAdsClient } from "./meta-ads-client.js";
import { creativeMismatch } from "./post-creative-check.js";
import type {
  CreateAdCreativeInput,
  MetaAdCreative,
  MetaPostCampaignPlan,
  MetaPostCampaignResult,
} from "./types.js";

export interface MetaPostCampaignDeploymentStep {
  attempted: boolean;
  /** Why a step failed or needs manual review, without provider identifiers. */
  detail?: string;
  /**
   * On the creative step of an Instagram post: the Instagram media Meta made
   * for the ad from the approved post, which differs from the source media.
   */
  effectiveInstagramMediaId?: string;
  /** `campaign`, then `ad-set:<n>`, `ad-creative:<n>`, and `ad:<n>` per post. */
  key: string;
  providerRequestId?: string;
  providerResourceId?: string;
  stableIdentity: string;
  status: MutationStepStatus | "manual-review";
}

export interface MetaPostCampaignDeploymentReceipt extends GuardedMutationReceipt<
  MetaPostCampaignDeploymentStep,
  "ambiguous" | "failed" | "manual-review" | "pending" | "succeeded",
  "post-campaign.deploy"
> {
  provider: "meta";
}

export interface DeployMetaPostCampaignPlanOptions {
  operationId: string;
  /**
   * A deployment `prepareMetaPostCampaignDeployment` prepared ahead, so a
   * caller's final authorization can sit right before the first write. The
   * deployment refuses it unless it was prepared by this connector for this
   * exact plan and operation.
   */
  prepared?: PreparedMetaPostCampaignDeployment;
  resumeReceipt?: MetaPostCampaignDeploymentReceipt;
}

/**
 * An opaque, frozen deployment the connector prepared: the plan as deployed
 * under one operation and the fingerprint computed from it. Only
 * `prepareMetaPostCampaignDeployment` makes one; a look-alike object or a
 * bare fingerprint string is refused.
 */
export interface PreparedMetaPostCampaignDeployment {
  readonly operationId: string;
  readonly planFingerprint: string;
}

interface PreparedDeploymentRecord {
  /** The bound plan as canonical JSON, the exact input of the fingerprint. */
  canonicalPlan: string;
  deploymentPlan: MetaPostCampaignPlan;
  operationId: string;
  planFingerprint: string;
}

/** Connector-owned preparations; nothing outside this module can add one. */
const preparedDeployments = new WeakMap<object, PreparedDeploymentRecord>();

/** A prepared deployment that does not belong to this plan or operation. */
export class MetaPostCampaignPreparationError extends Error {
  constructor() {
    super(
      "The prepared deployment was not prepared by this connector for this exact plan and operation, so no provider request was sent."
    );
    this.name = "MetaPostCampaignPreparationError";
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Prepares a post-based campaign deployment ahead of its first write: binds
 * the plan to the operation, freezes a copy, and fingerprints exactly that
 * copy. The fingerprint is the one the deployment binds its receipt to.
 */
export async function prepareMetaPostCampaignDeployment(
  plan: MetaPostCampaignPlan,
  operationId: string
): Promise<PreparedMetaPostCampaignDeployment> {
  assertOperationId(operationId);
  const bound = jsonSafe(bindPlan(plan, operationId));
  const canonicalPlan = JSON.stringify(bound);
  const planFingerprint = await fingerprintMutationPlan(bound);
  const prepared = Object.freeze({ operationId, planFingerprint });
  preparedDeployments.set(prepared, {
    canonicalPlan,
    deploymentPlan: deepFreeze(
      JSON.parse(canonicalPlan) as MetaPostCampaignPlan
    ),
    operationId,
    planFingerprint,
  });
  return prepared;
}

/**
 * The prepared deployment for this plan and operation, or a refusal. The
 * plan is compared with the frozen copy the fingerprint was computed from,
 * synchronously and before any provider request, so a preparation can never
 * vouch for a different plan.
 */
function preparedDeploymentFor(
  plan: MetaPostCampaignPlan,
  options: DeployMetaPostCampaignPlanOptions
): PreparedDeploymentRecord {
  const record =
    typeof options.prepared === "object" && options.prepared !== null
      ? preparedDeployments.get(options.prepared)
      : undefined;
  if (
    !record ||
    record.operationId !== options.operationId ||
    JSON.stringify(jsonSafe(bindPlan(plan, options.operationId))) !==
      record.canonicalPlan
  ) {
    throw new MetaPostCampaignPreparationError();
  }
  return record;
}

export interface MetaPostCampaignDeploymentResult {
  plan: MetaPostCampaignPlan;
  receipt: MetaPostCampaignDeploymentReceipt;
  result?: MetaPostCampaignResult;
}

type Receipt = MetaPostCampaignDeploymentReceipt;

interface StepDefinition {
  /** On an ad step: the creative that must read back as approved first. */
  creative?: { expected: CreateAdCreativeInput; key: string };
  execute: (
    receipt: Receipt
  ) => Promise<{ id: string; providerRequestId?: string }>;
  key: string;
  reconcile: (receipt: Receipt) => Promise<{ id: string } | undefined>;
  stableIdentity: string;
}

/**
 * The plan as deployed and the fingerprint its receipt binds to: from a
 * verified preparation, or computed now.
 */
async function boundDeployment(
  plan: MetaPostCampaignPlan,
  options: DeployMetaPostCampaignPlanOptions
): Promise<{ deploymentPlan: MetaPostCampaignPlan; planFingerprint: string }> {
  if (options.prepared !== undefined) {
    const prepared = preparedDeploymentFor(plan, options);
    return {
      deploymentPlan: prepared.deploymentPlan,
      planFingerprint: prepared.planFingerprint,
    };
  }
  const deploymentPlan = bindPlan(plan, options.operationId);
  return {
    deploymentPlan,
    planFingerprint: await fingerprintMutationPlan(jsonSafe(deploymentPlan)),
  };
}

/**
 * Deploys a post-based campaign in dependency order: the campaign, then for
 * each post its ad set, creative, and ad. Each ad is created only after its
 * creative reads back as the approved post, button, and authorization.
 */
export async function deployMetaPostCampaignPlan(
  client: MetaAdsClient,
  plan: MetaPostCampaignPlan,
  options: DeployMetaPostCampaignPlanOptions
): Promise<MetaPostCampaignDeploymentResult> {
  assertOperationId(options.operationId);
  const { deploymentPlan, planFingerprint } = await boundDeployment(
    plan,
    options
  );
  const definitions = stepDefinitions(client, deploymentPlan);
  let receipt =
    options.resumeReceipt ??
    createReceipt(definitions, options.operationId, planFingerprint);
  assertReceipt(receipt, options.operationId, definitions);
  assertResumePlanFingerprint(receipt, planFingerprint);

  if (["manual-review", "succeeded"].includes(receipt.status)) {
    return resultFromReceipt(deploymentPlan, receipt);
  }
  if (options.resumeReceipt) {
    receipt = await verifySucceededSteps(definitions, receipt);
    if (receipt.status === "manual-review") {
      return resultFromReceipt(deploymentPlan, receipt);
    }
  }

  for (const definition of definitions) {
    const { key } = definition;
    const step = requireStep(receipt, key);
    if (step.status === "succeeded") {
      continue;
    }
    if (step.status === "ambiguous") {
      let found: { id: string } | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- reconciliation follows the first unresolved provider step in order.
        found = await definition.reconcile(receipt);
      } catch {
        found = undefined;
      }
      if (!found) {
        return resultFromReceipt(
          deploymentPlan,
          setOutcome(receipt, key, { status: "manual-review" })
        );
      }
      receipt = updateStep(receipt, key, {
        ...step,
        attempted: true,
        providerResourceId: found.id,
        status: "succeeded",
      });
      continue;
    }

    if (definition.creative) {
      const { expected, key: creativeKey } = definition.creative;
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- the creative must be verified before the ad that runs it is created.
      const { effectiveInstagramMediaId, mismatch } = await creativeCheck(
        client,
        expected,
        requireResourceId(receipt, creativeKey)
      );
      if (effectiveInstagramMediaId) {
        receipt = updateStep(receipt, creativeKey, {
          ...requireStep(receipt, creativeKey),
          effectiveInstagramMediaId,
        });
      }
      if (mismatch) {
        return resultFromReceipt(
          deploymentPlan,
          setOutcome(receipt, creativeKey, {
            detail: mismatch,
            status: "manual-review",
          })
        );
      }
    }

    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each provider resource depends on the preceding resource ID.
      const created = await definition.execute(receipt);
      receipt = updateStep(receipt, key, {
        ...step,
        attempted: true,
        ...(created.providerRequestId
          ? { providerRequestId: created.providerRequestId }
          : {}),
        providerResourceId: created.id,
        status: "succeeded",
      });
    } catch (error) {
      if (error instanceof MetaAdsAmbiguousWriteError) {
        return resultFromReceipt(
          deploymentPlan,
          setOutcome(receipt, key, {
            providerRequestId: error.providerRequestId,
            status: "ambiguous",
          })
        );
      }
      return resultFromReceipt(
        deploymentPlan,
        setOutcome(receipt, key, {
          detail: createFailureDetail(key, error),
          providerRequestId:
            error instanceof MetaAdsApiError ? error.fbtraceId : undefined,
          status: "failed",
        })
      );
    }
  }

  return resultFromReceipt(deploymentPlan, { ...receipt, status: "succeeded" });
}

function postKey(kind: "ad" | "ad-creative" | "ad-set", index: number): string {
  return `${kind}:${index + 1}`;
}

function stepDefinitions(
  client: MetaAdsClient,
  plan: MetaPostCampaignPlan
): StepDefinition[] {
  const campaignId = (receipt: Receipt) =>
    requireResourceId(receipt, "campaign");
  return [
    {
      execute: () => client.createCampaign(plan.campaign),
      key: "campaign",
      reconcile: () => client.findCampaignByName({ name: plan.campaign.name }),
      stableIdentity: plan.campaign.name,
    },
    ...plan.posts.flatMap(({ ad, adCreative, adSet }, index) => {
      const adSetKey = postKey("ad-set", index);
      const creativeKey = postKey("ad-creative", index);
      const adSetId = (receipt: Receipt) =>
        requireResourceId(receipt, adSetKey);
      return [
        {
          execute: (receipt: Receipt) =>
            client.createAdSet({ ...adSet, campaignId: campaignId(receipt) }),
          key: adSetKey,
          reconcile: (receipt: Receipt) =>
            client.findAdSetByName({
              campaignId: campaignId(receipt),
              name: adSet.name,
            }),
          stableIdentity: adSet.name,
        },
        {
          execute: () => client.createAdCreative(adCreative),
          key: creativeKey,
          reconcile: () =>
            client.findAdCreativeByName({ name: adCreative.name }),
          stableIdentity: adCreative.name,
        },
        {
          creative: { expected: adCreative, key: creativeKey },
          execute: (receipt: Receipt) =>
            client.createAd({
              ...ad,
              adsetId: adSetId(receipt),
              creativeId: requireResourceId(receipt, creativeKey),
            }),
          key: postKey("ad", index),
          reconcile: (receipt: Receipt) =>
            client.findAdByName({ adSetId: adSetId(receipt), name: ad.name }),
          stableIdentity: ad.name,
        },
      ];
    }),
  ];
}

/** Meta's "Post isn't owned by the Page of your ad" on creative creation. */
const POST_NOT_OWNED_SUBCODE = 3_858_759;
/** Meta's "Post ID ... can't be promoted in an ad" on ad creation. */
const POST_NOT_PROMOTABLE_SUBCODE = 1_487_472;

/**
 * A sanitized explanation of the Meta refusals a post-based campaign meets at
 * its real call sites, from the 2026-11-24 live build (dispatch
 * build2-result.json, evidence-fb.json). Meta's own message names the post
 * id, so Loop keeps only its own words.
 */
function createFailureDetail(key: string, error: unknown): string | undefined {
  if (!(error instanceof MetaAdsApiError)) {
    return undefined;
  }
  if (
    key.startsWith("ad:") &&
    error.errorSubcode === POST_NOT_PROMOTABLE_SUBCODE
  ) {
    return "Meta says this post can't be promoted. Use the promotable_id of a Page feed post from GET /<pageId>/posts whose is_eligible_for_promotion is true.";
  }
  if (
    key.startsWith("ad-creative:") &&
    error.errorSubcode === POST_NOT_OWNED_SUBCODE
  ) {
    return "Meta says the post isn't owned by the Page, or the token lacks Page access.";
  }
  return undefined;
}

function assertOperationId(operationId: string): void {
  if (!/^[A-Za-z0-9._:-]{1,64}$/u.test(operationId)) {
    throw new Error(
      "Meta post campaign operation ID must be 1-64 safe characters."
    );
  }
}

function bindPlan(
  plan: MetaPostCampaignPlan,
  operationId: string
): MetaPostCampaignPlan {
  const marker = ` [patronage:${operationId}]`;
  return {
    campaign: { ...plan.campaign, name: `${plan.campaign.name}${marker}` },
    posts: plan.posts.map(({ ad, adCreative, adSet }) => ({
      ad: { ...ad, name: `${ad.name}${marker}` },
      adCreative: { ...adCreative, name: `${adCreative.name}${marker}` },
      adSet: { ...adSet, name: `${adSet.name}${marker}` },
    })),
  };
}

function jsonSafe(plan: MetaPostCampaignPlan): unknown {
  // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- provider request semantics omit undefined optional fields before fingerprinting.
  return JSON.parse(JSON.stringify(plan)) as unknown;
}

function createReceipt(
  definitions: StepDefinition[],
  operationId: string,
  planFingerprint: string
): Receipt {
  return {
    operationId,
    operationKind: "post-campaign.deploy",
    planFingerprint,
    provider: "meta",
    status: "pending",
    steps: definitions.map(({ key, stableIdentity }) => ({
      attempted: false,
      key,
      stableIdentity,
      status: "pending",
    })),
  };
}

/**
 * Reads back the creative Meta returned and compares it with the approved
 * plan. Meta may answer a create that reuses an `object_story_id` with an
 * existing creative's ID, so the returned creative can carry another button
 * or no political authorization. The ad is created only from a creative
 * that promotes the approved post or media, carries the approved button type
 * and link, and has the approved authorization category. Without a planned
 * button, the creative must carry no button at all.
 *
 * @see https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adcreatives#limitations
 */
async function creativeCheck(
  client: MetaAdsClient,
  expected: CreateAdCreativeInput,
  creativeId: string
): Promise<{ effectiveInstagramMediaId?: string; mismatch?: string }> {
  let creative: MetaAdCreative;
  try {
    creative = await client.getAdCreative({ creativeId });
  } catch {
    return {
      mismatch:
        "Loop could not read back the ad creative Meta returned, so it did not create the ad.",
    };
  }
  const effective = creative.effective_instagram_media_id;
  const mismatch = creativeMismatch(creative, expected);
  return {
    ...(expected.sourceInstagramMediaId && effective
      ? { effectiveInstagramMediaId: effective }
      : {}),
    ...(mismatch ? { mismatch } : {}),
  };
}

async function verifySucceededSteps(
  definitions: StepDefinition[],
  receipt: Receipt
): Promise<Receipt> {
  for (const definition of definitions) {
    const step = requireStep(receipt, definition.key);
    if (step.status !== "succeeded") {
      break;
    }
    let found: { id: string } | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- predecessor identities must be verified in dependency order before another write.
      found = await definition.reconcile(receipt);
    } catch {
      found = undefined;
    }
    if (!found || found.id !== step.providerResourceId) {
      return setOutcome(receipt, definition.key, { status: "manual-review" });
    }
  }
  return receipt;
}

function resultFromReceipt(
  plan: MetaPostCampaignPlan,
  receipt: Receipt
): MetaPostCampaignDeploymentResult {
  if (receipt.status !== "succeeded") {
    return { plan, receipt };
  }
  return {
    plan,
    receipt,
    result: {
      campaignId: requireResourceId(receipt, "campaign"),
      plan,
      posts: plan.posts.map((_, index) => {
        const creativeKey = postKey("ad-creative", index);
        const { effectiveInstagramMediaId } = requireStep(receipt, creativeKey);
        return {
          adId: requireResourceId(receipt, postKey("ad", index)),
          adSetId: requireResourceId(receipt, postKey("ad-set", index)),
          creativeId: requireResourceId(receipt, creativeKey),
          ...(effectiveInstagramMediaId ? { effectiveInstagramMediaId } : {}),
        };
      }),
    },
  };
}

function requireStep(
  receipt: Receipt,
  key: string
): MetaPostCampaignDeploymentStep {
  const step = receipt.steps.find((candidate) => candidate.key === key);
  if (!step) {
    throw new Error(`Meta post campaign receipt is missing ${key}.`);
  }
  return step;
}

function requireResourceId(receipt: Receipt, key: string): string {
  const id = requireStep(receipt, key).providerResourceId;
  if (!id) {
    throw new Error(
      `Meta post campaign receipt has no resource ID for ${key}.`
    );
  }
  return id;
}

function updateStep(
  receipt: Receipt,
  key: string,
  update: MetaPostCampaignDeploymentStep
): Receipt {
  return {
    ...receipt,
    steps: receipt.steps.map((step) => (step.key === key ? update : step)),
  };
}

/** Records a step's terminal outcome as the receipt's status. */
function setOutcome(
  receipt: Receipt,
  key: string,
  outcome: {
    detail?: string;
    providerRequestId?: string;
    status: "ambiguous" | "failed" | "manual-review";
  }
): Receipt {
  const { detail, providerRequestId, status } = outcome;
  return {
    ...updateStep(receipt, key, {
      ...requireStep(receipt, key),
      attempted: true,
      ...(detail ? { detail } : {}),
      ...(providerRequestId ? { providerRequestId } : {}),
      status,
    }),
    status,
  };
}

function assertReceipt(
  receipt: Receipt,
  operationId: string,
  definitions: StepDefinition[]
): void {
  if (
    receipt.operationId !== operationId ||
    receipt.operationKind !== "post-campaign.deploy" ||
    receipt.provider !== "meta" ||
    receipt.steps.map(({ key }) => key).join(",") !==
      definitions.map(({ key }) => key).join(",")
  ) {
    throw new Error(
      "Meta post campaign receipt identity or step order is invalid."
    );
  }
  let encounteredIncomplete = false;
  for (const [index, step] of receipt.steps.entries()) {
    if (
      step.stableIdentity !== definitions[index]?.stableIdentity ||
      (step.status === "pending") === step.attempted ||
      (step.status === "succeeded" && !step.providerResourceId)
    ) {
      throw new Error(`Meta post campaign receipt ${step.key} is invalid.`);
    }
    if (step.status !== "succeeded") {
      encounteredIncomplete = true;
    } else if (encounteredIncomplete) {
      throw new Error(
        "Meta post campaign receipt has succeeded steps after an incomplete step."
      );
    }
  }
  const expectedStatus =
    receipt.steps.find(({ status }) => status !== "succeeded")?.status ??
    "succeeded";
  if (receipt.status !== expectedStatus) {
    throw new Error(
      "Meta post campaign receipt status does not match its next step."
    );
  }
}
