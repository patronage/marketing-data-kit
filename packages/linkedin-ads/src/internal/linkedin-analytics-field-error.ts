export class LinkedInAnalyticsFieldError extends Error {
  override name = "LinkedInAnalyticsFieldError";
  readonly field: "costInLocalCurrency" | "pivotValues";

  constructor(field: LinkedInAnalyticsFieldError["field"], index: number) {
    const expected = field === "pivotValues" ? "a string array" : "a string";
    super(
      `LinkedIn returned an invalid success response: analytics element at index ${index}.${field} must be ${expected}.`
    );
    this.field = field;
  }
}
