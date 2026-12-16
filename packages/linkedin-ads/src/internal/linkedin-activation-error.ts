import { LinkedInAdsApiError } from "./linkedin-ads-api-error.js";

/** One activation write: the campaign group, a creative, or the campaign. */
export type LinkedInActivationStep =
  | "campaign"
  | "campaign-group"
  | `creative:${string}`;

/** What LinkedIn answered when it refused or failed an activation write. */
export interface LinkedInActivationProviderError {
  /** LinkedIn's error code, such as DATE_TOO_EARLY. */
  code?: string;
  /** LinkedIn's errorDetails, as JSON cut to a bounded length. */
  errorDetails?: string;
  message: string;
  status?: number;
}

/** The most of LinkedIn's errorDetails an activation error keeps. */
const MAX_ERROR_DETAILS_LENGTH = 4000;

/**
 * An activation write failed. It names the failing step and every write that
 * completed before it, and keeps LinkedIn's answer.
 */
export class LinkedInActivationError extends Error {
  /** The writes that completed before the failure, in order. */
  readonly completedSteps: LinkedInActivationStep[];
  /** The write that failed. */
  readonly failedStep: LinkedInActivationStep;
  readonly providerError: LinkedInActivationProviderError;
  /**
   * True when LinkedIn answered with a client error (4xx), so the failed
   * write did not take effect and the account is exactly the completed steps.
   */
  readonly refused: boolean;

  constructor(input: {
    cause: unknown;
    completedSteps: LinkedInActivationStep[];
    failedStep: LinkedInActivationStep;
  }) {
    const providerError = providerErrorOf(input.cause);
    super(
      `LinkedIn activation stopped at ${input.failedStep}: ${providerError.message}`,
      { cause: input.cause }
    );
    this.name = "LinkedInActivationError";
    this.completedSteps = [...input.completedSteps];
    this.failedStep = input.failedStep;
    this.providerError = providerError;
    this.refused =
      input.cause instanceof LinkedInAdsApiError &&
      input.cause.status >= 400 &&
      input.cause.status < 500;
  }
}

function providerErrorOf(error: unknown): LinkedInActivationProviderError {
  if (error instanceof LinkedInAdsApiError) {
    const details = error.body?.errorDetails ?? error.body?.details;
    return {
      ...(error.body?.code === undefined ? {} : { code: error.body.code }),
      ...(details === undefined
        ? {}
        : {
            errorDetails: JSON.stringify(details).slice(
              0,
              MAX_ERROR_DETAILS_LENGTH
            ),
          }),
      message: error.message,
      status: error.status,
    };
  }
  return {
    message: error instanceof Error ? error.message : String(error),
  };
}
