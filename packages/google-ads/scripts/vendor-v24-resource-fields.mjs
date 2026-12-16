#!/usr/bin/env node
// Refreshes src/internal/v24-resource-name-fields.json, the vendored v24
// reference. code-mode-raw-search-reads.test.ts probes every position in it
// through a read, so a resource-name field the walker's table
// (src/internal/resource-name-positions.ts) leaves out fails CI.
//
//   git clone --filter=blob:none --sparse https://github.com/googleapis/googleapis
//   git -C googleapis sparse-checkout set google/ads/googleads/v24
//   pnpm vendor:v24-resource-fields "$PWD/googleapis"
//
// It records two sources:
// - protoPositions: from the protos in the checkout, every string field of a
//   message reachable from GoogleAdsRow and the keyword-planning responses
//   the research reads use, when the field has a
//   (google.api.resource_reference) annotation or its comment documents a
//   resource name;
// - fieldReference: from Google's public v24 field reference pages
//   (developers.google.com/google-ads/api/fields/v24), every field typed
//   RESOURCE_NAME.
// It reads public documentation only; it calls no Google Ads account.
// After a refresh, run the package tests and bring the table in line.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const API_VERSION = "v24";
const PROTO_ROOT = `google/ads/googleads/${API_VERSION}`;
const PACKAGE = `google.ads.googleads.${API_VERSION}`;
const ROOTS = [
  `${PACKAGE}.services.GoogleAdsRow`,
  `${PACKAGE}.services.GenerateKeywordIdeaResponse`,
  `${PACKAGE}.services.GenerateKeywordHistoricalMetricsResponse`,
  `${PACKAGE}.services.GenerateAdGroupThemesResponse`,
  `${PACKAGE}.services.GenerateKeywordForecastMetricsResponse`,
];
const OUTPUT = path.join(
  import.meta.dirname,
  "../src/internal/v24-resource-name-fields.json"
);

const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\.?[A-Za-z_][\w.]*|\d[\w.]*|\S/gu;

// Returns the tokens without comments, and for each token the comment text
// just before it. A type name may break across lines before a dot; such a
// piece joins the name before it.
function tokenize(text) {
  const tokens = [];
  const comments = [];
  let comment = "";
  for (const token of text.match(TOKEN) ?? []) {
    if (token.startsWith("//") || token.startsWith("/*")) {
      comment += ` ${token.replaceAll(/^\/[/*]|\*\/$/gu, "")}`;
      continue;
    }
    const previous = tokens.at(-1);
    const continues =
      token.length > 1 &&
      token.startsWith(".") &&
      previous !== undefined &&
      /^[\w.]+$/u.test(previous);
    if (continues) {
      tokens[tokens.length - 1] = `${previous}${token}`;
    } else {
      tokens.push(token);
      comments.push(comment);
    }
    comment = "";
  }
  return { comments, tokens };
}

const messages = new Map();
// The comments before each token of the file being parsed.
let leadingComments = [];

function skipBlock(tokens, start) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    if (tokens[index] === "{") {
      depth += 1;
    } else if (tokens[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  throw new Error("Unbalanced braces");
}

function skipStatement(tokens, start) {
  let index = start;
  while (tokens[index] !== ";") {
    index = tokens[index] === "{" ? skipBlock(tokens, index) : index + 1;
  }
  return index + 1;
}

// Parses a message body from `start` (just past "{") and returns the index
// past its closing "}".
function parseBody(tokens, start, fullName, fields) {
  let index = start;
  while (tokens[index] !== "}") {
    const token = tokens[index];
    if (token === "message") {
      const name = `${fullName}.${tokens[index + 1]}`;
      const nested = [];
      messages.set(name, nested);
      index = parseBody(tokens, index + 3, name, nested);
    } else if (token === "enum" || token === "extensions") {
      index = skipBlock(tokens, index);
    } else if (token === "oneof") {
      index = parseBody(tokens, index + 3, fullName, fields);
    } else if (token === "option" || token === "reserved") {
      index = skipStatement(tokens, index);
    } else if (token === ";") {
      index += 1;
    } else {
      index = parseField(tokens, index, fullName, fields);
    }
  }
  return index + 1;
}

function parseField(tokens, start, scope, fields) {
  let index = start;
  if (["optional", "repeated", "required"].includes(tokens[index])) {
    index += 1;
  }
  let type = tokens[index];
  if (type === "map") {
    // map<key, value> name = n; a map never holds a resource-name position.
    while (tokens[index] !== ">") {
      index += 1;
    }
    type = "map";
  }
  const name = tokens[index + 1];
  if (tokens[index + 2] !== "=") {
    throw new Error(
      `Unexpected token near ${scope}.${name}: ${tokens[index + 2]}`
    );
  }
  const end = skipStatement(tokens, index);
  const options = tokens.slice(index + 3, end).join(" ");
  fields.push({
    comment: leadingComments[start],
    name,
    reference: options.includes("google.api.resource_reference"),
    scope,
    type,
  });
  return end;
}

function parseFile(text) {
  const { comments, tokens } = tokenize(text);
  leadingComments = comments;
  let packageName = "";
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === "package") {
      packageName = tokens[index + 1];
      index += 3;
    } else if (token === "message") {
      const name = `${packageName}.${tokens[index + 1]}`;
      const fields = [];
      messages.set(name, fields);
      index = parseBody(tokens, index + 3, name, fields);
    } else if (token === "enum" || token === "service") {
      index = skipBlock(tokens, index);
    } else {
      index = skipStatement(tokens, index);
    }
  }
}

function protoFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return protoFiles(file);
    }
    return entry.name.endsWith(".proto") ? [file] : [];
  });
}

// Resolves a field's type the way protoc does: the innermost enclosing scope
// that defines it.
function resolve(type, scope) {
  if (type.startsWith(".")) {
    return messages.has(type.slice(1)) ? type.slice(1) : undefined;
  }
  const parts = scope.split(".");
  for (let { length } = parts; length >= 0; length -= 1) {
    const candidate = [...parts.slice(0, length), type].join(".");
    if (messages.has(candidate)) {
      return candidate;
    }
  }
}

const camelCase = (name) =>
  name.replaceAll(/_(?<letter>[a-z0-9])/gu, (_match, letter) =>
    letter.toUpperCase()
  );

const DOCUMENTS_RESOURCE_NAME = /resource[\s_]+name/iu;

function holdsResourceName(field) {
  return field.reference || DOCUMENTS_RESOURCE_NAME.test(field.comment);
}

function positions() {
  const found = new Set();
  const visited = new Set();
  const queue = [...ROOTS];
  for (const root of ROOTS) {
    if (!messages.has(root)) {
      throw new Error(`Missing root message ${root}`);
    }
    visited.add(root);
  }
  for (let next = queue.shift(); next; next = queue.shift()) {
    for (const field of messages.get(next)) {
      const child = resolve(field.type, field.scope);
      if (!child) {
        continue;
      }
      for (const inner of messages.get(child)) {
        const counts =
          inner.type === "string" &&
          inner.name !== "resource_name" &&
          holdsResourceName(inner);
        if (counts) {
          found.add(`${camelCase(field.name)}.${camelCase(inner.name)}`);
        }
      }
      if (!visited.has(child)) {
        visited.add(child);
        queue.push(child);
      }
    }
  }
  return [...found].toSorted((left, right) => left.localeCompare(right));
}

const FIELD_REFERENCE = `https://developers.google.com/google-ads/api/fields/${API_VERSION}`;
const PAGE_LINK = new RegExp(
  `/google-ads/api/fields/${API_VERSION}/(?<page>[a-z0-9_]+)`,
  "gu"
);
const FIELD_ENTRY =
  /(?:^| )(?<path>[a-z0-9_]+(?:\.[a-z0-9_]+)+) Field description .*? Data Type (?<type>[A-Z_]+)/gu;

const NOT_FOUND = 404;

// A page's markup, or "" for a page the overview links that no longer exists.
async function pageMarkup(url) {
  const response = await fetch(url);
  if (response.status === NOT_FOUND) {
    return "";
  }
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return await response.text();
}

async function pageText(url) {
  const markup = await pageMarkup(url);
  return markup
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/gu, " ");
}

// Every field the v24 field reference types RESOURCE_NAME, as its dotted
// path (campaign.bidding_strategy).
async function fieldReference() {
  const overview = await pageMarkup(`${FIELD_REFERENCE}/overview`);
  const pages = [
    ...new Set(
      [...overview.matchAll(PAGE_LINK)].map((match) => match.groups?.page)
    ),
  ].filter((page) => page !== "overview" && !page.endsWith("_query_builder"));
  const texts = await Promise.all(
    pages.map((page) => pageText(`${FIELD_REFERENCE}/${page}`))
  );
  const found = new Set();
  for (const text of texts) {
    for (const match of text.matchAll(FIELD_ENTRY)) {
      if (match.groups?.type === "RESOURCE_NAME") {
        found.add(match.groups.path);
      }
    }
  }
  return [...found].toSorted((left, right) => left.localeCompare(right));
}

const checkout = process.argv.at(2);
if (!checkout) {
  throw new Error(
    "Usage: vendor-v24-resource-fields.mjs <googleapis checkout>"
  );
}
for (const file of protoFiles(path.join(checkout, PROTO_ROOT))) {
  parseFile(readFileSync(file, "utf-8"));
}
const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], {
  encoding: "utf-8",
}).trim();
const protoPositions = positions();
const referenceFields = await fieldReference();
writeFileSync(
  OUTPUT,
  `${JSON.stringify(
    {
      fieldReference: referenceFields,
      protoPositions,
      source: {
        fieldReference: {
          fetchedOn: new Date().toISOString().slice(0, 10),
          url: FIELD_REFERENCE,
        },
        protos: {
          commit,
          path: PROTO_ROOT,
          repository: "https://github.com/googleapis/googleapis",
          roots: ROOTS,
        },
      },
    },
    undefined,
    2
  )}\n`
);
process.stdout.write(
  `Wrote ${protoPositions.length} proto positions from ${commit} and ${referenceFields.length} field reference fields\n`
);
