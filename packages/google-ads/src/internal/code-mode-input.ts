import type { z } from "zod";

// The same named-field diagnostics as the Meta and LinkedIn Ads Code Mode
// methods: a failed field path and the schema's rule, never the caller's
// value.
const MAX_NAMED_ISSUES = 3;
const MAX_INPUT_MESSAGE = 512;
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
// A key the caller invented is named only when it cannot carry a secret.
const NAMEABLE_UNKNOWN_KEY = /^[A-Za-z][A-Za-z_]{0,39}$/u;

function fieldPath(path: readonly PropertyKey[]) {
  let text = "";
  for (const segment of path) {
    if (typeof segment === "number") {
      text += `[${segment}]`;
    } else if (typeof segment === "string" && SAFE_KEY.test(segment)) {
      text += text ? `.${segment}` : segment;
    } else {
      text += text ? ".?" : "?";
    }
  }
  return text || "input";
}

const formatRules: Record<string, string> = {
  date: "must be a date (YYYY-MM-DD)",
  datetime: "must be an ISO 8601 date-time with a UTC offset",
  regex: "has an unsupported format",
  url: "must be an http or https URL",
};

function sizeRule(
  bound: "at least" | "at most",
  issue: { origin: string; inclusive?: boolean },
  limit: number | bigint
) {
  if (issue.origin === "array") {
    return `must have ${bound} ${limit} item(s)`;
  }
  if (issue.origin === "string") {
    return `must have ${bound} ${limit} character(s)`;
  }
  if (issue.inclusive === false) {
    return `must be ${bound === "at least" ? "greater" : "less"} than ${limit}`;
  }
  return `must be ${bound} ${limit}`;
}

// Rules come from the schema, never from the caller's values.
function issueRule(issue: z.core.$ZodIssue) {
  switch (issue.code) {
    case "invalid_type": {
      return `expected ${issue.expected}`;
    }
    case "too_small": {
      return sizeRule("at least", issue, issue.minimum);
    }
    case "too_big": {
      return sizeRule("at most", issue, issue.maximum);
    }
    case "invalid_value": {
      return `must be ${issue.values.map((value) => JSON.stringify(value)).join(" or ")}`;
    }
    case "invalid_format": {
      return formatRules[issue.format] ?? `must be a valid ${issue.format}`;
    }
    case "custom": {
      return issue.message;
    }
    default: {
      return "is invalid";
    }
  }
}

function describeIssue(issue: z.core.$ZodIssue) {
  if (issue.code === "unrecognized_keys") {
    const parent = issue.path.length ? `${fieldPath(issue.path)}.` : "";
    return issue.keys
      .map((key) =>
        NAMEABLE_UNKNOWN_KEY.test(key)
          ? `${parent}${key}: is not a supported field`
          : `${fieldPath(issue.path)}: has an unsupported field`
      )
      .join("; ");
  }
  return `${fieldPath(issue.path)}: ${issueRule(issue)}`;
}

/** Names each failed field and rule. Never echoes the caller's values. */
export function namedInputMessage(error: z.ZodError): string {
  const named = [
    ...new Set(error.issues.slice(0, MAX_NAMED_ISSUES).map(describeIssue)),
  ].join("; ");
  const more =
    error.issues.length > MAX_NAMED_ISSUES
      ? `; ${error.issues.length - MAX_NAMED_ISSUES} more`
      : "";
  return `${named}${more}`.slice(0, MAX_INPUT_MESSAGE);
}
