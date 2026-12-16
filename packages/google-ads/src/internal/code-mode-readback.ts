/**
 * Google Ads money as Loop sends and reads it: an amount in micros of the
 * account currency, and that currency. Google keeps amounts in micros and
 * the currency on the customer, so a readback reads both.
 */
export interface GoogleMoney {
  amountMicros: string;
  currencyCode: string;
}

export const googleMoney = (
  micros: number,
  currencyCode: string
): GoogleMoney => ({ amountMicros: String(micros), currencyCode });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMoney = (value: unknown): value is GoogleMoney =>
  isRecord(value) &&
  typeof value.amountMicros === "string" &&
  typeof value.currencyCode === "string";

const definedKeys = (value: Record<string, unknown>) =>
  Object.keys(value).filter((key) => value[key] !== undefined);

/**
 * Whether a readback shows exactly what Loop sent. Money matches on the
 * amount in micros and the currency, both required. An object matches on
 * every key, with no key the readback adds: Loop projects each readback to
 * the fields it compares, so an extra one is a change Loop did not send,
 * such as an added keyword or location. A list matches as a multiset, each
 * returned element answering at most one sent element, in any order.
 */
export function readbackShows(actual: unknown, sent: unknown): boolean {
  if (isMoney(sent)) {
    return (
      isMoney(actual) &&
      /^\d{1,18}$/u.test(actual.amountMicros) &&
      Number(actual.amountMicros) === Number(sent.amountMicros) &&
      actual.currencyCode === sent.currencyCode
    );
  }
  if (Array.isArray(sent)) {
    if (!Array.isArray(actual) || actual.length !== sent.length) {
      return false;
    }
    const unmatched = [...actual];
    return sent.every((item) => {
      const index = unmatched.findIndex((other) => readbackShows(other, item));
      if (index === -1) {
        return false;
      }
      unmatched.splice(index, 1);
      return true;
    });
  }
  if (isRecord(sent)) {
    if (!isRecord(actual)) {
      return false;
    }
    const sentKeys = definedKeys(sent);
    return (
      definedKeys(actual).every((key) => sentKeys.includes(key)) &&
      sentKeys.every((key) => readbackShows(actual[key], sent[key]))
    );
  }
  return actual === sent;
}

/**
 * The one rule for every field name Loop reports: a camelCase identifier the
 * activity ledger accepts. Anything else names the whole object.
 */
const LEDGER_FIELD = /^[a-z][a-zA-Z0-9]{0,63}$/u;
const WHOLE_OBJECT = "object";

export const reportedField = (key: string) =>
  LEDGER_FIELD.test(key) ? key : WHOLE_OBJECT;

/**
 * The first field of what Loop sent (plus anything the write relies on)
 * that the readback does not show: missing, different or with something
 * added, it is unverified.
 */
export function firstUnverifiedField(
  sent: Record<string, unknown>,
  actual: Record<string, unknown>
): string | undefined {
  const key = definedKeys(sent).find(
    (name) => !readbackShows(actual[name], sent[name])
  );
  return key === undefined ? undefined : reportedField(key);
}

/** Every field Loop will compare, as it reports them. */
export const sentFields = (sent: Record<string, unknown>) =>
  definedKeys(sent).map(reportedField);
