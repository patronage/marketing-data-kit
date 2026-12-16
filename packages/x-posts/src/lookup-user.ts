import { getProviderCapabilities } from "./provider-capabilities.js";
import type { XUserLookupProvider } from "./providers/provider.js";
import { XApiUserLookupProvider } from "./providers/x-api-user-lookup-provider.js";
import { X_POST_FIELDS, X_USER_EXPANSIONS, X_USER_FIELDS } from "./types.js";
import type {
  LookupUserInput,
  LookupUserResult,
  XProviderName,
} from "./types.js";

export type {
  LookupUserInput,
  LookupUserResult,
  XPostField,
  XUserExpansion,
  XUserField,
  XUserLookupOptions,
  XUserLookupPost,
  XUserLookupProblem,
  XUserLookupTarget,
  XUserPublicMetrics,
  XUserRecord,
} from "./types.js";

export interface LookupUserDependencies {
  createProvider?: (
    provider: XProviderName,
    input: LookupUserInput
  ) => XUserLookupProvider;
  fetchImpl?: typeof fetch;
}

export async function lookupUser(
  input: LookupUserInput,
  deps: LookupUserDependencies = {}
): Promise<LookupUserResult> {
  validateInput(input);

  const provider = input.provider ?? "x-api";
  if (!getProviderCapabilities(provider)["lookup-users"]) {
    throw new Error(
      `Provider "${provider}" does not support the lookup-users operation.`
    );
  }
  if (!input.xApiBearerToken) {
    throw new Error("x-api provider requires xApiBearerToken.");
  }

  const providerInstance = deps.createProvider
    ? deps.createProvider(provider, input)
    : createProvider(provider, input, deps.fetchImpl);
  return await providerInstance.lookupUser();
}

function createProvider(
  provider: XProviderName,
  input: LookupUserInput,
  fetchImpl?: typeof fetch
): XUserLookupProvider {
  if (provider !== "x-api") {
    throw new Error(
      `Provider "${provider}" does not support the lookup-users operation.`
    );
  }

  return fetchImpl
    ? new XApiUserLookupProvider(input, fetchImpl)
    : new XApiUserLookupProvider(input);
}

function validateInput(input: LookupUserInput): void {
  const hasId = input.id !== undefined;
  const hasUsername = input.username !== undefined;
  if (hasId === hasUsername) {
    throw new Error("Provide exactly one X user ID or username.");
  }

  if (input.id !== undefined && !/^[0-9]{1,19}$/u.test(input.id)) {
    throw new Error("X user ID must contain 1 to 19 digits.");
  }

  if (
    input.username !== undefined &&
    !/^[A-Za-z0-9_]{1,15}$/u.test(input.username)
  ) {
    throw new Error(
      "X username must contain 1 to 15 letters, digits, or underscores."
    );
  }

  validateOptionList(
    "options.expansions",
    input.options?.expansions,
    new Set(X_USER_EXPANSIONS)
  );
  validateOptionList(
    "options.postFields",
    input.options?.postFields,
    new Set(X_POST_FIELDS)
  );
  validateOptionList(
    "options.userFields",
    input.options?.userFields,
    new Set(X_USER_FIELDS)
  );
}

function validateOptionList(
  key: string,
  values: readonly string[] | undefined,
  allowedValues: ReadonlySet<string>
): void {
  if (values === undefined) {
    return;
  }
  if (values.length === 0) {
    throw new Error(`${key} must not be empty when provided.`);
  }

  const seen = new Set<string>();
  for (const value of values) {
    if (!allowedValues.has(value)) {
      throw new Error(`${key} contains unsupported value "${value}".`);
    }
    if (seen.has(value)) {
      throw new Error(`${key} must not contain duplicate values.`);
    }
    seen.add(value);
  }
}
