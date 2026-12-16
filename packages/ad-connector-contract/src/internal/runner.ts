import {
  fingerprintMutationPlan,
  MutationPlanMismatchError,
} from "@patronage/connector-lifecycle";

import { spendEffectsEqual } from "./spend.js";
import type {
  AdActionPlan,
  AdActionReceipt,
  AdActionStatus,
  AdActionStep,
  AdConnectorId,
  ClassifiedFailure,
  ExecuteInput,
  SpecProblem,
  SpecRefusal,
  SpendEffect,
} from "./types.js";

/** Builds a plan and its fingerprint over `native`, `effect` and `authorization`. */
export async function createAdActionPlan<TNative>(
  input: Omit<AdActionPlan<TNative>, "fingerprint">
): Promise<AdActionPlan<TNative>> {
  const fingerprint = await fingerprintMutationPlan(
    // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- the fingerprint covers the JSON a caller stores.
    JSON.parse(
      JSON.stringify({
        authorization: input.authorization,
        effect: input.effect,
        native: input.native,
      })
    ) as unknown
  );
  return { ...input, fingerprint };
}

export function refuse(
  connector: AdConnectorId,
  problems: readonly SpecProblem[]
): SpecRefusal {
  return { connector, problems, status: "refused" };
}

export interface AdActionStepDefinition<TClient> {
  readonly key: string;
  /** Names the object the step writes, so `reconcile` can find it. */
  readonly stableIdentity?: string;
  readonly run: (
    client: TClient,
    earlier: ReadonlyMap<string, string>
  ) => Promise<{
    readonly providerRequestId?: string;
    readonly providerResourceId?: string;
  }>;
}

export interface RunAdActionStepsInput<TClient> {
  readonly classifyFailure: (error: unknown) => ClassifiedFailure;
  readonly execute: ExecuteInput<TClient>;
  readonly plan: AdActionPlan;
  /**
   * Reads the Spend Effect again before the first write. When it differs
   * from the plan's, nothing is written and the receipt fails as stale.
   */
  readonly recheck?: () => Promise<SpendEffect>;
  readonly resolvedSchedule?: AdActionReceipt["resolvedSchedule"];
  readonly steps: readonly AdActionStepDefinition<TClient>[];
}

/** A new receipt for a plan, before any step runs. */
export function startAdActionReceipt(
  plan: AdActionPlan,
  operationId: string,
  steps: readonly { readonly key: string; readonly stableIdentity?: string }[]
): AdActionReceipt {
  if (operationId.trim() === "") {
    throw new Error("An operation id is required.");
  }
  return {
    operationId,
    operationKind: plan.action,
    planFingerprint: plan.fingerprint,
    provider: plan.connector,
    status: "pending",
    steps: steps.map(({ key, stableIdentity }) => ({
      attempted: false,
      key,
      status: "pending",
      ...(stableIdentity === undefined ? {} : { stableIdentity }),
    })),
  };
}

/**
 * Refuses a resume receipt from another operation, action, connector or
 * plan. A receipt is only ever resumed by the plan that started it.
 */
export function assertResumableReceipt(
  plan: AdActionPlan,
  operationId: string,
  receipt: AdActionReceipt
): void {
  if (receipt.planFingerprint !== plan.fingerprint) {
    throw new MutationPlanMismatchError(
      receipt.planFingerprint,
      plan.fingerprint
    );
  }
  if (
    receipt.operationId !== operationId ||
    receipt.operationKind !== plan.action ||
    receipt.provider !== plan.connector
  ) {
    throw new Error(
      "The resume receipt belongs to another operation, action or connector."
    );
  }
}

function withStep(
  receipt: AdActionReceipt,
  key: string,
  patch: Partial<AdActionStep>
): AdActionReceipt {
  return {
    ...receipt,
    steps: receipt.steps.map((step) =>
      step.key === key ? { ...step, ...patch } : step
    ),
  };
}

function settle(
  receipt: AdActionReceipt,
  status: AdActionStatus
): AdActionReceipt {
  return { ...receipt, status };
}

function openReceipt<TClient>(
  input: RunAdActionStepsInput<TClient>
): AdActionReceipt {
  const { execute, plan, steps } = input;
  const resume = execute.resumeReceipt;
  if (resume) {
    assertResumableReceipt(plan, execute.operationId, resume);
    const keys = resume.steps.map(({ key }) => key).join("\n");
    if (keys !== steps.map(({ key }) => key).join("\n")) {
      throw new Error("The resume receipt's steps differ from the plan's.");
    }
  }
  const receipt =
    resume ?? startAdActionReceipt(plan, execute.operationId, steps);
  return input.resolvedSchedule && !receipt.resolvedSchedule
    ? { ...receipt, resolvedSchedule: input.resolvedSchedule }
    : receipt;
}

/** The failed receipt when the effect moved since the plan, before any write. */
async function staleReceipt<TClient>(
  input: RunAdActionStepsInput<TClient>,
  receipt: AdActionReceipt
): Promise<AdActionReceipt | undefined> {
  const nothingWritten = receipt.steps.every(({ attempted }) => !attempted);
  if (!(input.recheck && nothingWritten)) {
    return undefined;
  }
  const current = await input.recheck();
  if (spendEffectsEqual(input.plan.effect, current)) {
    return undefined;
  }
  const [first] = input.steps;
  if (!first) {
    return settle(receipt, "failed");
  }
  const failureDetail =
    current.status === "unprovable"
      ? `The spend effect can no longer be proven: ${current.reason}`
      : "The spend effect changed since the plan was made; plan again.";
  return settle(
    withStep(receipt, first.key, { failureDetail, status: "failed" }),
    "failed"
  );
}

async function runStep<TClient>(
  input: RunAdActionStepsInput<TClient>,
  definition: AdActionStepDefinition<TClient>,
  receipt: AdActionReceipt,
  earlier: Map<string, string>
): Promise<{ failed: boolean; receipt: AdActionReceipt }> {
  try {
    const result = await definition.run(input.execute.client, earlier);
    if (result.providerResourceId) {
      earlier.set(definition.key, result.providerResourceId);
    }
    return {
      failed: false,
      receipt: withStep(receipt, definition.key, {
        attempted: true,
        failureDetail: undefined,
        status: "succeeded",
        ...(result.providerRequestId
          ? { providerRequestId: result.providerRequestId }
          : {}),
        ...(result.providerResourceId
          ? { providerResourceId: result.providerResourceId }
          : {}),
      }),
    };
  } catch (error) {
    const failure = input.classifyFailure(error);
    const failed = withStep(receipt, definition.key, {
      attempted: true,
      status: failure.outcome,
      ...(failure.detail ? { failureDetail: failure.detail } : {}),
      ...(failure.providerRequestId
        ? { providerRequestId: failure.providerRequestId }
        : {}),
    });
    return { failed: true, receipt: settle(failed, failure.outcome) };
  }
}

/**
 * Runs a plan's steps in order and records each one. Resumes from a
 * matching receipt, skipping steps that succeeded. A step whose outcome is
 * unknown stops the run until `reconcile` settles it.
 */
export async function runAdActionSteps<TClient>(
  input: RunAdActionStepsInput<TClient>
): Promise<AdActionReceipt> {
  let receipt = openReceipt(input);
  if (receipt.status === "succeeded" || receipt.status === "manual-review") {
    return receipt;
  }
  if (receipt.steps.some(({ status }) => status === "ambiguous")) {
    return settle(receipt, "ambiguous");
  }
  const stale = await staleReceipt(input, receipt);
  if (stale) {
    return stale;
  }
  const earlier = new Map<string, string>();
  for (const step of receipt.steps) {
    if (step.status === "succeeded" && step.providerResourceId) {
      earlier.set(step.key, step.providerResourceId);
    }
  }
  for (const definition of input.steps) {
    const recorded = receipt.steps.find(({ key }) => key === definition.key);
    if (recorded?.status === "succeeded") {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- each step may need the ids its predecessors created.
    const outcome = await runStep(input, definition, receipt, earlier);
    if (outcome.failed) {
      return outcome.receipt;
    }
    ({ receipt } = outcome);
  }
  return settle(receipt, "succeeded");
}

async function findQuietly(
  find: (step: AdActionStep) => Promise<string | "retry" | undefined>,
  step: AdActionStep
): Promise<string | "retry" | undefined> {
  try {
    return await find(step);
  } catch {
    return undefined;
  }
}

/**
 * Settles each ambiguous step. `find` returns the id of the object the step
 * wrote, so the step succeeded; `"retry"` when the write is safe to send
 * again, such as a status or budget update, so the step goes back to
 * pending; or undefined when nobody can tell, so a person decides.
 */
export async function reconcileAdActionSteps(
  receipt: AdActionReceipt,
  find: (step: AdActionStep) => Promise<string | "retry" | undefined>
): Promise<AdActionReceipt> {
  let next = receipt;
  for (const step of receipt.steps) {
    if (step.status !== "ambiguous") {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- steps settle in their dependency order.
    const found = await findQuietly(find, step);
    if (found === undefined) {
      return settle(
        withStep(next, step.key, { status: "manual-review" }),
        "manual-review"
      );
    }
    next =
      found === "retry"
        ? withStep(next, step.key, { status: "pending" })
        : withStep(next, step.key, {
            providerResourceId: found,
            status: "succeeded",
          });
  }
  if (next.status !== "ambiguous") {
    return next;
  }
  const done = next.steps.every(({ status }) => status === "succeeded");
  return settle(next, done ? "succeeded" : "pending");
}
