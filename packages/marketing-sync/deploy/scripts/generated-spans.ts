/**
 * Where the Reference Deployment generator writes provider lists
 * (ADR 0070 decision 7), as the locators `generate-deployment-files.ts`
 * writes with.
 *
 * The generator and the provider literal guard
 * (`tools/architecture/scripts/check-provider-literals.mjs`, #2610) both read
 * these, so they cannot disagree about which text is generated. This module
 * imports nothing, so the guard can load it before the package is built.
 */

/** `wrangler.jsonc`, relative to the deployment root. */
export const WRANGLER = "wrangler.jsonc";
/** The Worker entry, which holds one generated export statement. */
export const WORKER = "src/worker.ts";
/** Written whole by the generator. */
export const CONTAINERS_FILE = "src/containers.ts";
/** Written whole by the generator. */
export const PINS_FILE = "src/container-pins.ts";

/** The container export statement the generator writes in `src/worker.ts`. */
export const CONTAINER_EXPORT =
  /export \{[^}]*\} from "\.\/containers\.js";\n/gu;

/** The `wrangler.jsonc` arrays the generator writes. */
export const WRANGLER_CONTAINERS = ["containers"] as const;
export const WRANGLER_BINDINGS = ["durable_objects", "bindings"] as const;
export const WRANGLER_MIGRATIONS = ["migrations"] as const;

export interface ArraySpan {
  /** Index of `[`. */
  readonly start: number;
  /** Index of the matching `]`. */
  readonly end: number;
  /** The indentation of the line the array's key is on. */
  readonly indent: string;
}

/**
 * Finds the array at a key path in JSONC text, skipping strings and comments,
 * so a comment or a string that mentions a key never matches.
 */
export function findArraySpan(
  text: string,
  keyPath: readonly string[]
): ArraySpan | undefined {
  const target = keyPath.join("\u0000");
  const frames: { key: string | undefined }[] = [];
  const starts: number[] = [];
  let pendingKey: string | undefined;
  let found: ArraySpan | undefined;
  let i = 0;
  const skipTrivia = (from: number) => {
    let at = from;
    for (;;) {
      if (/\s/u.test(text[at] ?? "")) {
        at += 1;
      } else if (text.startsWith("//", at)) {
        const end = text.indexOf("\n", at);
        at = end === -1 ? text.length : end;
      } else if (text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        at = end === -1 ? text.length : end + 2;
      } else {
        return at;
      }
    }
  };
  while (i < text.length && !found) {
    i = skipTrivia(i);
    const ch = text[i];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') {
        end += text[end] === "\\" ? 2 : 1;
      }
      const value = JSON.parse(text.slice(i, end + 1)) as string;
      const after = skipTrivia(end + 1);
      if (text[after] === ":") {
        pendingKey = value;
        i = after + 1;
      } else {
        i = end + 1;
      }
      continue;
    }
    if (ch === "{" || ch === "[") {
      frames.push({ key: pendingKey });
      starts.push(i);
      pendingKey = undefined;
    } else if (ch === "}" || ch === "]") {
      const keys = frames.map(({ key }) => key ?? "").join("\u0000");
      const start = starts.pop() ?? 0;
      frames.pop();
      if (ch === "]" && keys === `\u0000${target}`) {
        const lineStart = text.lastIndexOf("\n", start) + 1;
        const indent = /^[ \t]*/u.exec(text.slice(lineStart))?.[0] ?? "";
        found = { end: i, indent, start };
      }
    } else if (ch === ",") {
      pendingKey = undefined;
    }
    i += 1;
  }
  return found;
}

/** A half-open character range, `[start, end)`. */
interface OwnedSpan {
  readonly end: number;
  readonly start: number;
}

/**
 * The spans of `text` the generator writes, for a file relative to the
 * deployment root: the whole of `src/containers.ts` and
 * `src/container-pins.ts`, the three generated `wrangler.jsonc` arrays and
 * the container export statement in `src/worker.ts`. Every other file, and a
 * file whose locator finds nothing, owns no span.
 *
 * The one-provider Container class files are generated too but are left out:
 * each names one provider, and a fixed container's class file can share their
 * naming pattern while being hand-written.
 */
export function ownedSpans(file: string, text: string): OwnedSpan[] {
  if (file === CONTAINERS_FILE || file === PINS_FILE) {
    return [{ end: text.length, start: 0 }];
  }
  if (file === WRANGLER) {
    return [WRANGLER_CONTAINERS, WRANGLER_BINDINGS, WRANGLER_MIGRATIONS]
      .map((keyPath) => findArraySpan(text, keyPath))
      .filter((span) => span !== undefined)
      .map(({ end, start }) => ({ end: end + 1, start }));
  }
  if (file === WORKER) {
    return [...text.matchAll(CONTAINER_EXPORT)].map((match) => ({
      end: match.index + match[0].length,
      start: match.index,
    }));
  }
  return [];
}
