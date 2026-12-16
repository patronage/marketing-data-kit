/**
 * A Code Mode write the package stopped or could not confirm.
 *
 * - `provider_ambiguous`: LinkedIn may have applied the write (a server
 *   error, a timeout, a lost connection, or a success reply Loop could not
 *   read). Loop never retries it.
 * - `target_unverified`: Loop could not confirm the target is the Project's.
 * - `invalid_input`: the input passed the schema but conflicts with the live
 *   target. Its message is static guidance that names fields, never the
 *   caller's values.
 */
export type LinkedInWriteErrorCode =
  | "invalid_input"
  | "provider_ambiguous"
  | "target_unverified";

export class LinkedInWriteError extends Error {
  override name = "LinkedInWriteError";
  readonly code: LinkedInWriteErrorCode;
  readonly providerRequestId?: string;
  constructor(
    code: LinkedInWriteErrorCode,
    options: {
      cause?: unknown;
      message?: string;
      providerRequestId?: string;
    } = {}
  ) {
    super(options.message ?? code, { cause: options.cause });
    this.code = code;
    this.providerRequestId = options.providerRequestId;
  }
}
