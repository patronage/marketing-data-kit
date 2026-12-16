/**
 * The trace of the Meta answer behind an error that has no trace field of
 * its own, such as an unreadable body's parse error. The client attaches it
 * where it sees that answer, so the trace travels with its own request and
 * never comes from another request of the same call (#3182 r4).
 */
const requestTraces = new WeakMap<object, string>();

export function attachRequestTrace(
  error: unknown,
  trace: string | undefined
): unknown {
  if (trace && typeof error === "object" && error) {
    requestTraces.set(error, trace);
  }
  return error;
}

export function requestTraceOf(error: unknown): string | undefined {
  return typeof error === "object" && error
    ? requestTraces.get(error)
    : undefined;
}
