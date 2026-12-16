/**
 * The Direct Load tables Airbyte's Postgres destination creates for a
 * connection profile, derived from package facts.
 *
 * The Reporting Contract names the relations each profile's views read, and
 * the provider's configured catalog gives their columns. A provider added to
 * the registry gets its tables here with no change to this file. Column names
 * and types follow Airbyte's documented Postgres Direct Load mapping as this
 * file states it; they are not read from a real destination run.
 *
 * The demo creates these tables in its local database, and the reporting
 * test harness creates them in PGlite, so both read this one derivation.
 */
import type { ConfiguredCatalog } from "../provider-contract.js";
import { configuredCatalogForProvider } from "../providers.js";
import {
  CONNECTION_PROFILE_PROVIDERS,
  REPORTING_CONTRACT_VIEWS,
} from "../sql.js";
import type { AdsSyncConnectionProfileKey } from "../sql.js";

/** The four columns Direct Load adds in front of every record's columns. */
const AIRBYTE_COLUMNS = `_airbyte_raw_id varchar NOT NULL,
  _airbyte_extracted_at timestamptz NOT NULL,
  _airbyte_meta jsonb NOT NULL,
  _airbyte_generation_id bigint`;

type JsonSchemaProperty = Readonly<{
  format?: string;
  type?: string | readonly string[];
}>;

/** Airbyte's Direct Load column name: lower case, non-word characters as `_`. */
const directLoadColumn = (property: string) =>
  property.replaceAll(/[^A-Za-z0-9_]/gu, "_").toLowerCase();

/**
 * Airbyte's Postgres Direct Load column type. A union of types and every
 * object or array lands as `jsonb`.
 */
const directLoadType = ({ format, type }: JsonSchemaProperty) => {
  const types = [type ?? []].flat().filter((name) => name !== "null");
  if (types.length !== 1) {
    return "jsonb";
  }
  switch (types[0]) {
    case "boolean": {
      return "boolean";
    }
    case "integer": {
      return "bigint";
    }
    case "number": {
      return "decimal";
    }
    case "string": {
      if (format === "date") {
        return "date";
      }
      return format === "date-time" ? "timestamptz" : "varchar";
    }
    default: {
      return "jsonb";
    }
  }
};

const catalogStream = (catalog: ConfiguredCatalog, name: string) => {
  const configured = catalog.streams.find(({ stream }) => stream.name === name);
  if (configured === undefined) {
    throw new Error(`The configured catalog has no stream named ${name}`);
  }
  return configured.stream;
};

/** The Direct Load relations an enrolled profile's views read, sorted. */
export const profileRelations = (profile: AdsSyncConnectionProfileKey) => {
  const relations = new Set<string>();
  for (const sources of Object.values(REPORTING_CONTRACT_VIEWS)) {
    const declared = (
      sources as Partial<
        Record<
          string,
          { optional: readonly string[]; required: readonly string[] }
        >
      >
    )[profile];
    for (const relation of [
      ...(declared?.required ?? []),
      ...(declared?.optional ?? []),
    ]) {
      relations.add(relation);
    }
  }
  return [...relations].toSorted();
};

/** One record field's Direct Load column. */
export interface DirectLoadColumn {
  readonly name: string;
  readonly type: string;
}

/** Each catalog property of a profile's relation, with its Direct Load column. */
export const directLoadColumns = (
  profile: AdsSyncConnectionProfileKey,
  relation: string
): ReadonlyMap<string, DirectLoadColumn> => {
  const catalog = configuredCatalogForProvider(
    CONNECTION_PROFILE_PROVIDERS[profile]
  );
  const properties = (catalogStream(catalog, relation).json_schema.properties ??
    {}) as Readonly<Record<string, JsonSchemaProperty>>;
  return new Map(
    Object.entries(properties).map(([property, definition]) => [
      property,
      { name: directLoadColumn(property), type: directLoadType(definition) },
    ])
  );
};

/** The `CREATE TABLE` Direct Load would run for one relation of a profile. */
export const directLoadTableSql = (
  schema: string,
  profile: AdsSyncConnectionProfileKey,
  relation: string
) => {
  const columns = [...directLoadColumns(profile, relation).values()].map(
    ({ name, type }) => `"${name}" ${type}`
  );
  return `CREATE TABLE ${schema}.${relation} (
  ${[AIRBYTE_COLUMNS, ...columns].join(",\n  ")}
);`;
};
