import { addMoney, compareMoney, normalizeMoney } from "../money.js";
import type {
  AdObjectRef,
  Bid,
  BidEffect,
  Budget,
  CampaignSpec,
  GoverningBudget,
  GoverningSpend,
  Money,
  SpendEffect,
} from "./types.js";

/** What a bid lets one event cost. `manual` and `capped` both cap it. */
export function bidEffect(bid: Bid | undefined): BidEffect {
  if (bid === undefined) {
    return { kind: "none" };
  }
  if (bid.kind === "automatic") {
    return { kind: "automatic" };
  }
  return { kind: "capped", max: normalizeMoney(bid.max), per: bid.per };
}

/** The higher of two bids: automatic outranks any cap, and any cap outranks none. */
export function highestBid(a: BidEffect, b: BidEffect): BidEffect {
  if (a.kind === "automatic" || b.kind === "automatic") {
    return { kind: "automatic" };
  }
  if (a.kind === "none") {
    return b;
  }
  if (b.kind === "none") {
    return a;
  }
  if (a.per !== b.per) {
    // Caps on different events cannot be ordered; neither bounds the other.
    return { kind: "automatic" };
  }
  return compareMoney(a.max, b.max) >= 0 ? a : b;
}

function addBudget(
  into: GoverningBudget | null,
  budget: Budget | undefined
): GoverningBudget | null {
  if (budget === undefined) {
    return into;
  }
  const current: GoverningBudget = into ?? {};
  if (budget.period === "daily") {
    return {
      ...current,
      daily: current.daily
        ? addMoney(current.daily, budget.amount)
        : normalizeMoney(budget.amount),
    };
  }
  return {
    ...current,
    total: current.total
      ? addMoney(current.total, budget.amount)
      : normalizeMoney(budget.amount),
  };
}

/** Combines two governing budgets, such as two trees in one account. */
export function combineBudgets(
  a: GoverningBudget | null,
  b: GoverningBudget | null
): GoverningBudget | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  const daily =
    a.daily && b.daily ? addMoney(a.daily, b.daily) : (a.daily ?? b.daily);
  const total =
    a.total && b.total ? addMoney(a.total, b.total) : (a.total ?? b.total);
  const uncapped = a.uncappedTotal === true || b.uncappedTotal === true;
  return {
    ...(daily ? { daily } : {}),
    ...(total ? { total } : {}),
    ...(uncapped ? { uncappedTotal: true as const } : {}),
  };
}

/** Combines two governing spends: budgets add, and the higher bid governs. */
export function combineSpend(
  a: GoverningSpend,
  b: GoverningSpend
): GoverningSpend {
  return {
    bid: highestBid(a.bid, b.bid),
    budget: combineBudgets(a.budget, b.budget),
  };
}

/**
 * The spend a whole Campaign Spec governs once every object in it is on. A
 * daily budget with no end date also runs with no total cap.
 */
export function governingFromSpec(spec: CampaignSpec): GoverningSpend {
  let budget = addBudget(null, spec.budget);
  let bid = bidEffect(spec.bid);
  for (const group of spec.groups) {
    budget = addBudget(budget, group.budget);
    if (group.bid) {
      bid = highestBid(bid, bidEffect(group.bid));
    }
  }
  if (budget && budget.total === undefined && spec.schedule.end === undefined) {
    budget = { ...budget, uncappedTotal: true };
  }
  return { bid, budget };
}

/** Nothing delivers: the governing spend before and after an inert action. */
export const NOTHING_DELIVERS: GoverningSpend = Object.freeze({
  bid: Object.freeze({ kind: "none" }) as BidEffect,
  budget: null,
});

/** The effect of `draft`, `pause` or `remove`: nothing new turns on. */
export function inertSpendEffect(
  before: GoverningSpend = NOTHING_DELIVERS,
  after: GoverningSpend = before
): SpendEffect {
  return { after, before, status: "computed", turnsOn: [] };
}

export function computedSpendEffect(
  before: GoverningSpend,
  after: GoverningSpend,
  turnsOn: readonly AdObjectRef[]
): SpendEffect {
  return { after, before, status: "computed", turnsOn };
}

export function unprovable(reason: string): SpendEffect {
  return { reason, status: "unprovable" };
}

function sameMoney(a: Money | undefined, b: Money | undefined): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return a.currency === b.currency && compareMoney(a, b) === 0;
}

function sameBid(a: BidEffect, b: BidEffect): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === "capped" && b.kind === "capped") {
    return a.per === b.per && sameMoney(a.max, b.max);
  }
  return true;
}

function sameBudget(
  a: GoverningBudget | null,
  b: GoverningBudget | null
): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    sameMoney(a.daily, b.daily) &&
    sameMoney(a.total, b.total) &&
    (a.uncappedTotal === true) === (b.uncappedTotal === true)
  );
}

export function sameGoverningSpend(
  a: GoverningSpend,
  b: GoverningSpend
): boolean {
  return sameBid(a.bid, b.bid) && sameBudget(a.budget, b.budget);
}

const refKey = (ref: AdObjectRef): string => `${ref.level}:${ref.id}`;

/** Equal effects allow `execute` to proceed after its re-read. */
export function spendEffectsEqual(a: SpendEffect, b: SpendEffect): boolean {
  if (a.status === "unprovable" || b.status === "unprovable") {
    return false;
  }
  const turnsOnA = a.turnsOn.map(refKey).toSorted();
  const turnsOnB = b.turnsOn.map(refKey).toSorted();
  return (
    sameGoverningSpend(a.before, b.before) &&
    sameGoverningSpend(a.after, b.after) &&
    turnsOnA.length === turnsOnB.length &&
    turnsOnA.every((key, index) => key === turnsOnB[index])
  );
}
