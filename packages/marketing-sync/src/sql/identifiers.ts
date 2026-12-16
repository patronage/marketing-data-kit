/**
 * Identifier checks every Ads Sync SQL renderer runs before it interpolates.
 *
 * The renderers build statement text from caller-supplied schema and role
 * names, so each name is checked against `POSTGRES_IDENTIFIER_PATTERN` first
 * and the interpolation carries a lower-case, unquoted, length-bounded
 * Postgres identifier and nothing else.
 */
export const POSTGRES_IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/u;

export const POSTGRES_IDENTIFIER_MAX_LENGTH = 63;

/** Checks a role the shared control lane names. */
export const assertControlIdentifier = (value: string, field: string) => {
  if (
    !POSTGRES_IDENTIFIER_PATTERN.test(value) ||
    value.length > POSTGRES_IDENTIFIER_MAX_LENGTH
  ) {
    throw new Error(
      `Shared control ${field} is not a usable Postgres identifier: ${value}`
    );
  }
  return value;
};

/** Checks a schema or role a tenant destination or reporting rendering names. */
export const assertPostgresIdentifier = (value: string, field: string) => {
  if (
    !POSTGRES_IDENTIFIER_PATTERN.test(value) ||
    value.length > POSTGRES_IDENTIFIER_MAX_LENGTH
  ) {
    throw new Error(
      `Tenant destination ${field} is not a usable Postgres identifier: ${value}`
    );
  }
  return value;
};
