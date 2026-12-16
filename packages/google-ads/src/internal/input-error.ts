/**
 * The caller's input, not Google, stopped the request before it was sent.
 * `reason` is static guidance that never repeats the caller's values;
 * `message` may name them.
 */
export class GoogleAdsInputError extends Error {
  override name = "GoogleAdsInputError";
  readonly reason: string;
  constructor(message: string, reason = message) {
    super(message);
    this.reason = reason;
  }
}
