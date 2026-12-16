/**
 * The client refused to send a request because the caller's
 * `rateLimit.deadlineAt` had passed. This request was never sent, so a write
 * it carried was not applied. Earlier attempts of the same call, if any, were
 * each answered by Meta with a refusal the client may resend.
 */
export class MetaAdsDeadlineError extends Error {
  /** Requests of this call already sent and answered, before the refusal. */
  readonly attempts: number;
  /** The caller's deadline, in epoch milliseconds. */
  readonly deadlineAt: number;
  readonly method: string;
  readonly path: string;

  constructor(evidence: {
    attempts: number;
    deadlineAt: number;
    method: string;
    path: string;
  }) {
    super(
      `Meta ${evidence.method} ${evidence.path} was not sent: the caller's deadline has passed.`
    );
    this.name = "MetaAdsDeadlineError";
    this.attempts = evidence.attempts;
    this.deadlineAt = evidence.deadlineAt;
    this.method = evidence.method;
    this.path = evidence.path;
  }
}
