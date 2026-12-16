import {
  verifyMutationLifecycleImplementationConformance,
  createPlannedMutationReceipt,
  recordMutationExecutionOutcome,
  recordProviderValidationOutcome,
} from "@patronage/connector-lifecycle";
import type { ConnectorMutationReceipt } from "@patronage/connector-lifecycle";

import {
  CONFORMANCE_SPECS,
  exampleSpec,
} from "./internal/fixtures/conformance-specs.js";
import { CORE_OBJECTIVES, isSpecRefusal } from "./internal/spec.js";
import type {
  AdActionPlan,
  AdActionReceipt,
  AdConnectorManifest,
  AdObjectRef,
  Budget,
  CampaignSpec,
  EditPatch,
  FailureKind,
  SpecRefusal,
} from "./internal/types.js";
import { moneyFromNative, moneyToNative, normalizeMoney } from "./money.js";

export {
  canadaLeadSpec,
  CONFORMANCE_SPECS,
  exampleSpec,
} from "./internal/fixtures/conformance-specs.js";

/** What a draft plan's native operations create, read by the connector's harness. */
export interface DraftInspection {
  /** Each budget the native operations set, converted back to core money. */
  readonly budgets: readonly Budget[];
  /** Each final link as the platform will serve it, tracking included. */
  readonly links: readonly string[];
  /** The native status of every object the plan creates. */
  readonly states: readonly string[];
}

export interface AdConnectorConformanceHarness<TClient> {
  readonly account: string;
  /** A fake ambiguous outcome: a receipt and a client where `reconcile` can settle it. */
  readonly ambiguous: {
    readonly client: () => TClient;
    readonly receipt: AdActionReceipt;
  };
  /** A fake client over recorded fixtures. Called once per check, with no network. */
  readonly client: () => TClient;
  /** Errors recorded from the platform. */
  readonly errors: readonly unknown[];
  /** An edit that touches only extension fields, when the manifest allows one. */
  readonly extensionEdit?: {
    readonly patch: EditPatch;
    readonly target: AdObjectRef;
  };
  readonly inspectDraft: (native: unknown) => DraftInspection;
  readonly manifest: AdConnectorManifest<string, TClient>;
  /** A daily budget edit the fake account accepts. */
  readonly moneyEdit: {
    readonly patch: EditPatch;
    readonly target: AdObjectRef;
  };
  /** An object to pause in the fake account. */
  readonly pauseTarget: AdObjectRef;
  /** The fake account's own currency. */
  readonly currency: string;
  /** A paused object with paused children, and every object turning it on starts. */
  readonly turnOn: {
    readonly target: AdObjectRef;
    readonly turnsOn: readonly AdObjectRef[];
  };
}

export class AdConnectorConformanceError extends Error {
  readonly failures: readonly string[];

  constructor(connector: string, failures: readonly string[]) {
    super(
      `${connector} fails ad connector conformance:\n- ${failures.join("\n- ")}`
    );
    this.name = "AdConnectorConformanceError";
    this.failures = failures;
  }
}

const CORE_MEMBERS = [
  "actions",
  "audience",
  "bids",
  "budgets",
  "capabilities",
  "classifyFailure",
  "creatives",
  "displayName",
  "editable",
  "effects",
  "fixtures",
  "id",
  "levels",
  "linkTracking",
  "money",
  "objectives",
  "reconcile",
  "statuses",
] as const;

const ACTIONS = [
  "addAds",
  "draft",
  "edit",
  "pause",
  "remove",
  "turnOn",
] as const;

const FAILURE_KINDS: ReadonlySet<FailureKind> = new Set([
  "authentication",
  "permission",
  "provider",
  "rate_limit",
  "validation",
]);

const ROUND_TRIP_AMOUNTS = [
  { amount: "20.00", currency: "USD" },
  { amount: "0.01", currency: "USD" },
  { amount: "1999", currency: "JPY" },
  { amount: "12.345", currency: "KWD" },
] as const;

const isPlan = (value: AdActionPlan | SpecRefusal): value is AdActionPlan =>
  !isSpecRefusal(value);

const json = (value: unknown): string => JSON.stringify(value);

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function checkManifest<TClient>(
  manifest: AdConnectorManifest<string, TClient>
): string[] {
  const failures: string[] = [];
  for (const member of CORE_MEMBERS) {
    if (
      (manifest as unknown as Record<string, unknown>)[member] === undefined
    ) {
      failures.push(`1: the manifest is missing ${member}.`);
    }
  }
  for (const objective of CORE_OBJECTIVES) {
    if (manifest.objectives?.[objective] === undefined) {
      failures.push(`1: objectives does not cover ${objective}.`);
    }
  }
  for (const action of ACTIONS) {
    const entry = manifest.actions?.[action];
    if (
      !entry ||
      typeof entry.plan !== "function" ||
      typeof entry.validate !== "function" ||
      typeof entry.execute !== "function"
    ) {
      failures.push(`1: actions.${action} needs plan, validate and execute.`);
    }
  }
  return failures;
}

async function draftAll<TClient>(
  harness: AdConnectorConformanceHarness<TClient>
): Promise<{
  failures: string[];
  plans: { plan: AdActionPlan; spec: CampaignSpec }[];
}> {
  const failures: string[] = [];
  const plans: { plan: AdActionPlan; spec: CampaignSpec }[] = [];
  const context = { account: harness.account, client: harness.client() };
  for (const spec of CONFORMANCE_SPECS) {
    try {
      // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- one fake client, one spec at a time.
      const result = await harness.manifest.actions.draft.plan(spec, context);
      if (isPlan(result)) {
        plans.push({ plan: result, spec });
      } else if (result.problems.length === 0) {
        failures.push(
          `2: draft refused "${spec.name}" without naming a problem.`
        );
      }
    } catch (error) {
      failures.push(`2: draft of "${spec.name}" threw: ${String(error)}`);
    }
  }
  return { failures, plans };
}

function checkDraftStates<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plans: readonly { plan: AdActionPlan; spec: CampaignSpec }[]
): string[] {
  const failures: string[] = [];
  for (const { plan, spec } of plans) {
    const inspection = harness.inspectDraft(plan.native);
    if (inspection.states.includes(harness.manifest.statuses.on)) {
      failures.push(
        `3: draft of "${spec.name}" creates an object in ${harness.manifest.statuses.on}.`
      );
    }
    if (plan.review.objects.some(({ state }) => state === "on")) {
      failures.push(`3: draft of "${spec.name}" reviews an object as on.`);
    }
  }
  return failures;
}

async function checkMoney<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plans: readonly { plan: AdActionPlan; spec: CampaignSpec }[]
): Promise<string[]> {
  const failures: string[] = [];
  for (const [field, unit] of Object.entries(harness.manifest.money.units)) {
    for (const money of ROUND_TRIP_AMOUNTS) {
      try {
        const back = moneyFromNative(
          moneyToNative(money, unit),
          unit,
          money.currency
        );
        if (json(normalizeMoney(back)) !== json(normalizeMoney(money))) {
          failures.push(
            `4: ${field} turns ${money.amount} ${money.currency} into ${back.amount}.`
          );
        }
      } catch (error) {
        failures.push(
          `4: ${field} cannot round-trip ${money.amount} ${money.currency}: ${String(error)}`
        );
      }
    }
  }
  const total: CampaignSpec = {
    ...exampleSpec,
    budget: { amount: { amount: "600.00", currency: "USD" }, period: "total" },
  };
  const totalPlan = await harness.manifest.actions.draft
    .plan(total, { account: harness.account, client: harness.client() })
    .catch((error: unknown) => {
      failures.push(`2: draft of a total budget threw: ${String(error)}`);
      return null;
    });
  const checked = [...plans];
  if (totalPlan && isPlan(totalPlan)) {
    checked.push({ plan: totalPlan, spec: total });
  }
  for (const { plan, spec } of checked) {
    const expected = spec.budget ?? spec.groups[0]?.budget;
    if (!expected) {
      continue;
    }
    const { budgets } = harness.inspectDraft(plan.native);
    if (budgets.length === 0) {
      failures.push(`4: draft of "${spec.name}" sets no budget.`);
    }
    for (const budget of budgets) {
      if (budget.period !== expected.period) {
        failures.push(
          `4: a ${expected.period} budget came back as ${budget.period} for "${spec.name}".`
        );
      } else if (
        json(normalizeMoney(budget.amount)) !==
        json(normalizeMoney(expected.amount))
      ) {
        failures.push(
          `4: a budget of ${expected.amount.amount} ${expected.amount.currency} came back as ${budget.amount.amount} ${budget.amount.currency} for "${spec.name}".`
        );
      }
    }
  }
  return failures;
}

function hasEffect(
  plan: AdActionPlan | SpecRefusal | null,
  label: string
): string[] {
  if (plan === null || !isPlan(plan)) {
    return [];
  }
  const effect = plan.effect as AdActionPlan["effect"] | undefined;
  if (
    effect === undefined ||
    (effect.status !== "computed" && effect.status !== "unprovable")
  ) {
    return [`5: ${label} returned a plan without a Spend Effect.`];
  }
  return [];
}

async function checkEffects<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plans: readonly { plan: AdActionPlan }[]
): Promise<string[]> {
  const failures: string[] = [];
  const context = { account: harness.account, client: harness.client() };
  const { actions } = harness.manifest;
  for (const { plan } of plans) {
    failures.push(...hasEffect(plan, "draft"));
    if (plan.effect.status === "computed" && plan.effect.turnsOn.length > 0) {
      failures.push("5: a draft plan turns something on.");
    }
  }
  const attempt = async (
    label: string,
    run: () => Promise<AdActionPlan | SpecRefusal>
  ): Promise<AdActionPlan | null> => {
    try {
      const result = await run();
      failures.push(...hasEffect(result, label));
      return isPlan(result) ? result : null;
    } catch (error) {
      failures.push(`5: ${label} threw: ${String(error)}`);
      return null;
    }
  };
  const turnOn = await attempt("turnOn", () =>
    actions.turnOn.plan(
      { scope: "tree", target: harness.turnOn.target },
      context
    )
  );
  if (turnOn?.effect.status === "computed") {
    const listed = new Set(
      turnOn.effect.turnsOn.map(({ id, level }) => `${level}:${id}`)
    );
    for (const ref of harness.turnOn.turnsOn) {
      if (!listed.has(`${ref.level}:${ref.id}`)) {
        failures.push(
          `5: turnOn omits the ${ref.level} ${ref.id} it turns on.`
        );
      }
    }
  } else if (turnOn) {
    failures.push("5: turnOn of the fixture tree is unprovable.");
  }
  for (const [label, kind] of [
    ["pause", "pause"],
    ["remove", "remove"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop, react-doctor/async-await-in-loop -- one fake client at a time.
    const plan = await attempt(label, () =>
      actions[kind].plan({ target: harness.pauseTarget }, context)
    );
    if (plan?.effect.status === "computed" && plan.effect.turnsOn.length > 0) {
      failures.push(`5: ${label} turns something on.`);
    }
  }
  const money = await attempt("edit", () =>
    actions.edit.plan(harness.moneyEdit, context)
  );
  if (
    money?.effect.status === "computed" &&
    json(money.effect.before) === json(money.effect.after)
  ) {
    failures.push("5: a budget edit leaves the Spend Effect unchanged.");
  }
  if (harness.extensionEdit) {
    const edit = harness.extensionEdit;
    const extension = await attempt("edit", () =>
      actions.edit.plan(edit, context)
    );
    if (
      extension?.effect.status === "computed" &&
      json(extension.effect.before) !== json(extension.effect.after)
    ) {
      failures.push("5: an extension-only edit changes the Spend Effect.");
    }
  }
  return failures;
}

function queryCount(url: string, key: string): number {
  return [...new URL(url).searchParams.keys()].filter((name) => name === key)
    .length;
}

async function checkTracking<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plans: readonly { plan: AdActionPlan; spec: CampaignSpec }[]
): Promise<string[]> {
  const failures: string[] = [];
  for (const { plan, spec } of plans) {
    const inspected = harness.inspectDraft(plan.native).links;
    const links = [...plan.review.links.map(({ url }) => url), ...inspected];
    if (links.length === 0) {
      failures.push(`6: draft of "${spec.name}" shows no final link.`);
    }
    for (const link of links) {
      if (!new URL(link).searchParams.has("utm_source")) {
        failures.push(`6: ${link} is untagged with no tracking instruction.`);
      }
      for (const key of new URL(
        spec.groups[0]?.ads[0]?.destination.url ?? link
      ).searchParams.keys()) {
        if (queryCount(link, key) !== 1) {
          failures.push(`6: ${link} lost or repeated ${key}.`);
        }
      }
    }
  }
  const off: CampaignSpec = { ...exampleSpec, tracking: "off" };
  const offPlan = await harness.manifest.actions.draft.plan(off, {
    account: harness.account,
    client: harness.client(),
  });
  if (isPlan(offPlan)) {
    const input = exampleSpec.groups[0]?.ads[0]?.destination.url;
    const links = [
      ...offPlan.review.links.map(({ url }) => url),
      ...harness.inspectDraft(offPlan.native).links,
    ];
    for (const link of links) {
      if (link !== input) {
        failures.push(`6: with tracking off, ${input} became ${link}.`);
      }
    }
  }
  return failures;
}

function lifecycleStatus(
  status: AdActionReceipt["status"]
): "ambiguous" | "failed" | "succeeded" {
  if (status === "succeeded" || status === "ambiguous") {
    return status;
  }
  return "failed";
}

function lifecycleAdapter<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plan: AdActionPlan
): {
  run: (
    stage: ConnectorMutationReceipt["stage"],
    resume?: ConnectorMutationReceipt
  ) => Promise<ConnectorMutationReceipt>;
} {
  const action = harness.manifest.actions.pause;
  const operationId = "conformance-lifecycle";
  return {
    run: async (stage, resume) => {
      const planned =
        resume ??
        createPlannedMutationReceipt({
          operationId,
          operationKind: plan.action,
          planFingerprint: plan.fingerprint,
          provider: plan.connector,
        });
      if (stage === "planned") {
        return planned;
      }
      if (planned.stage === "planned") {
        const validation = await action.validate(plan, harness.client());
        const validated = recordProviderValidationOutcome(planned, {
          providerRequestId:
            validation.providerRequestId ?? "conformance-validation",
          status: validation.status === "valid" ? "succeeded" : "failed",
          ...(validation.detail ? { failureDetail: validation.detail } : {}),
        });
        if (stage === "provider-validated") {
          return validated;
        }
        return executeStage(validated);
      }
      return executeStage(planned);
    },
  };

  async function executeStage(
    validated: ConnectorMutationReceipt
  ): Promise<ConnectorMutationReceipt> {
    const receipt = await action.execute(plan, {
      client: harness.client(),
      operationId,
    });
    const step = receipt.steps.at(-1);
    return recordMutationExecutionOutcome(validated, {
      providerRequestId: step?.providerRequestId ?? "conformance-execution",
      status: lifecycleStatus(receipt.status),
      ...(step?.providerResourceId
        ? { providerResourceIds: [step.providerResourceId] }
        : {}),
    });
  }
}

async function checkReceipts<TClient>(
  harness: AdConnectorConformanceHarness<TClient>
): Promise<string[]> {
  const failures: string[] = [];
  const { actions } = harness.manifest;
  const plan = await actions.pause.plan(
    { target: harness.pauseTarget },
    { account: harness.account, client: harness.client() }
  );
  if (!isPlan(plan)) {
    return ["7: pause of the fixture target was refused."];
  }
  const receipt = await actions.pause.execute(plan, {
    client: harness.client(),
    operationId: "conformance-pause",
  });
  // oxlint-disable-next-line unicorn/prefer-structured-clone, react-doctor/no-json-parse-stringify-clone -- a stored receipt is JSON.
  const stored = JSON.parse(json(receipt)) as AdActionReceipt;
  if (json(stored) !== json(receipt)) {
    failures.push("7: the pause receipt does not survive a JSON round trip.");
  }
  const mismatches = [
    ["another operation", { ...stored, operationId: "conformance-other" }],
    [
      "another fingerprint",
      { ...stored, planFingerprint: "conformance-other" },
    ],
  ] as const;
  const resumed = await Promise.all(
    mismatches.map(([, resumeReceipt]) =>
      actions.pause
        .execute(plan, {
          client: harness.client(),
          operationId: "conformance-pause",
          resumeReceipt,
        })
        .then(
          () => true,
          () => false
        )
    )
  );
  for (const [index, [label]] of mismatches.entries()) {
    if (resumed[index]) {
      failures.push(`7: execute resumed from a receipt with ${label}.`);
    }
  }
  const settled = await harness.manifest.reconcile(
    harness.ambiguous.client(),
    harness.ambiguous.receipt
  );
  if (
    settled.status === "ambiguous" ||
    settled.steps.some(({ status }) => status === "ambiguous")
  ) {
    failures.push(
      "7: reconcile left an ambiguous outcome neither settled nor sent to manual review."
    );
  }
  try {
    await verifyMutationLifecycleImplementationConformance(
      lifecycleAdapter(harness, plan)
    );
  } catch (error) {
    failures.push(
      `7: pause fails the mutation lifecycle conformance: ${String(error)}`
    );
  }
  return failures;
}

function checkScheduleAndFailures<TClient>(
  harness: AdConnectorConformanceHarness<TClient>,
  plans: readonly { plan: AdActionPlan; spec: CampaignSpec }[]
): string[] {
  const failures: string[] = [];
  const date = today();
  for (const { plan, spec } of plans) {
    const relative =
      spec.schedule.start === "on_execute" ||
      spec.schedule.start === "on_turn_on" ||
      typeof spec.schedule.end === "object";
    if (relative && json(plan.native).split(date).length > 1) {
      failures.push(
        `8: the plan for "${spec.name}" carries today's date instead of its relative schedule.`
      );
    }
  }
  if (harness.errors.length === 0) {
    failures.push("8: the harness records no platform errors to classify.");
  }
  for (const error of harness.errors) {
    const classified = harness.manifest.classifyFailure(error);
    if (!FAILURE_KINDS.has(classified.kind)) {
      failures.push(`8: ${String(error)} is classified without a kind.`);
    }
  }
  return failures;
}

/** Runs the eight manifest conformance checks and returns every failure. */
export async function verifyAdConnectorConformance<TClient>(
  harness: AdConnectorConformanceHarness<TClient>
): Promise<readonly string[]> {
  const manifestFailures = checkManifest(harness.manifest);
  if (manifestFailures.length > 0) {
    return manifestFailures;
  }
  const drafted = await draftAll(harness);
  return [
    ...drafted.failures,
    ...checkDraftStates(harness, drafted.plans),
    ...(await checkMoney(harness, drafted.plans)),
    ...(await checkEffects(harness, drafted.plans)),
    ...(await checkTracking(harness, drafted.plans)),
    ...(await checkReceipts(harness)),
    ...checkScheduleAndFailures(harness, drafted.plans),
  ];
}

/** Throws an `AdConnectorConformanceError` naming every failed check. */
export async function assertAdConnectorConformance<TClient>(
  harness: AdConnectorConformanceHarness<TClient>
): Promise<void> {
  const failures = await verifyAdConnectorConformance(harness);
  if (failures.length > 0) {
    throw new AdConnectorConformanceError(harness.manifest.id, failures);
  }
}
