import type { Money, NativeMoneyUnit } from "./internal/types.js";

export type { Money, NativeMoneyUnit } from "./internal/types.js";

/** ISO 4217 currencies with no minor unit. */
const ZERO_DECIMAL = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

/** ISO 4217 currencies with three decimal places. */
const THREE_DECIMAL = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

const CURRENCY_PATTERN = /^[A-Z]{3}$/u;
const AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.(?<decimals>\d+))?$/u;
const MICROS_PER_MAJOR = 1_000_000n;

/** The number of minor-unit digits ISO 4217 gives a currency. */
export function currencyExponent(currency: string): number {
  if (!CURRENCY_PATTERN.test(currency)) {
    throw new Error(`${currency} is not an ISO 4217 currency code.`);
  }
  if (ZERO_DECIMAL.has(currency)) {
    return 0;
  }
  return THREE_DECIMAL.has(currency) ? 3 : 2;
}

/**
 * Why an amount is not valid money in its currency, or null. `"25"` and
 * `"25.00"` are valid USD; `"25.5"` is refused for JPY.
 */
export function moneyProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null) {
    return "must be an object with currency and amount";
  }
  const { amount, currency } = value as Record<string, unknown>;
  if (typeof currency !== "string" || !CURRENCY_PATTERN.test(currency)) {
    return "currency must be a three-letter ISO 4217 code";
  }
  if (typeof amount !== "string") {
    return 'amount must be a decimal string, such as "25.00"';
  }
  const match = AMOUNT_PATTERN.exec(amount);
  if (!match) {
    return 'amount must be a non-negative decimal string, such as "25.00"';
  }
  const decimals = match.groups?.decimals?.length ?? 0;
  const exponent = currencyExponent(currency);
  if (decimals > exponent) {
    return exponent === 0
      ? `${currency} has no minor unit, so the amount must be whole`
      : `${currency} allows at most ${exponent} decimal places`;
  }
  return null;
}

/** Throws unless the value is valid money; returns it typed. */
export function requireMoney(value: unknown, field = "money"): Money {
  const problem = moneyProblem(value);
  if (problem) {
    throw new Error(`${field} ${problem}.`);
  }
  return value as Money;
}

function minorBig(money: Money): bigint {
  requireMoney(money);
  const exponent = currencyExponent(money.currency);
  const [whole = "0", fraction = ""] = money.amount.split(".");
  return BigInt(whole + fraction.padEnd(exponent, "0"));
}

function fromMinorBig(minor: bigint, currency: string): Money {
  const exponent = currencyExponent(currency);
  if (minor < 0n) {
    throw new Error("Money cannot be negative.");
  }
  if (exponent === 0) {
    return { amount: minor.toString(), currency };
  }
  const text = minor.toString().padStart(exponent + 1, "0");
  return {
    amount: `${text.slice(0, -exponent)}.${text.slice(-exponent)}`,
    currency,
  };
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("The amount is too large to send as a number.");
  }
  return Number(value);
}

/** The amount in the currency's minor units, such as cents. */
export function moneyToMinorUnits(money: Money): number {
  return safeNumber(minorBig(money));
}

export function moneyFromMinorUnits(minor: number, currency: string): Money {
  if (!Number.isSafeInteger(minor)) {
    throw new TypeError(`${minor} is not a whole number of minor units.`);
  }
  return fromMinorBig(BigInt(minor), currency);
}

/** The amount in millionths of the major unit, as Google Ads reads it. */
export function moneyToMicros(money: Money): number {
  const exponent = currencyExponent(money.currency);
  return safeNumber(
    (minorBig(money) * MICROS_PER_MAJOR) / 10n ** BigInt(exponent)
  );
}

/** Refuses micros finer than the currency's minor unit rather than rounding. */
export function moneyFromMicros(micros: number, currency: string): Money {
  if (!Number.isSafeInteger(micros)) {
    throw new TypeError(`${micros} is not a whole number of micros.`);
  }
  const perMinor = MICROS_PER_MAJOR / 10n ** BigInt(currencyExponent(currency));
  const value = BigInt(micros);
  if (value % perMinor !== 0n) {
    throw new Error(
      `${micros} micros is finer than ${currency}'s smallest unit.`
    );
  }
  return fromMinorBig(value / perMinor, currency);
}

/** The amount as a number of major units, such as dollars. */
export function moneyToMajor(money: Money): number {
  return Number(money.amount);
}

export function moneyFromMajor(major: number, currency: string): Money {
  const exponent = currencyExponent(currency);
  const minor = Math.round(major * 10 ** exponent);
  if (Math.abs(minor / 10 ** exponent - major) > 1e-9) {
    throw new Error(`${major} is finer than ${currency}'s smallest unit.`);
  }
  return fromMinorBig(BigInt(minor), currency);
}

/** The value one native money field holds, in the unit the manifest names. */
export function moneyToNative(
  money: Money,
  unit: NativeMoneyUnit
): number | string {
  switch (unit) {
    case "decimal_string": {
      return requireMoney(money).amount;
    }
    case "major": {
      return moneyToMajor(requireMoney(money));
    }
    case "micros": {
      return moneyToMicros(money);
    }
    case "minor": {
      return moneyToMinorUnits(money);
    }
    default: {
      throw new Error(`Unknown money unit ${String(unit)}.`);
    }
  }
}

export function moneyFromNative(
  value: number | string,
  unit: NativeMoneyUnit,
  currency: string
): Money {
  switch (unit) {
    case "decimal_string": {
      return requireMoney({ amount: String(value), currency });
    }
    case "major": {
      return moneyFromMajor(Number(value), currency);
    }
    case "micros": {
      return moneyFromMicros(Number(value), currency);
    }
    case "minor": {
      return moneyFromMinorUnits(Number(value), currency);
    }
    default: {
      throw new Error(`Unknown money unit ${String(unit)}.`);
    }
  }
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Cannot combine ${a.currency} and ${b.currency} amounts.`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return fromMinorBig(minorBig(a) + minorBig(b), a.currency);
}

/** Negative, zero or positive, as `a` is less than, equal to or above `b`. */
export function compareMoney(a: Money, b: Money): number {
  sameCurrency(a, b);
  const difference = minorBig(a) - minorBig(b);
  if (difference === 0n) {
    return 0;
  }
  return difference < 0n ? -1 : 1;
}

/** The same amount written with exactly the currency's decimal places. */
export function normalizeMoney(money: Money): Money {
  return fromMinorBig(minorBig(money), money.currency);
}

export function multiplyMoney(money: Money, factor: number): Money {
  if (!Number.isSafeInteger(factor) || factor < 0) {
    throw new Error("Money can only be multiplied by a whole number.");
  }
  return fromMinorBig(minorBig(money) * BigInt(factor), money.currency);
}
