/**
 * Text a deployment sent, made safe to print. Names, refusal messages and
 * other deployment text reach the operator's terminal, and a control
 * character in them could move the cursor, recolor the terminal or forge a
 * line. Every way the CLI prints that text passes it through here.
 */
const CONTROL_CHARACTER = /\p{Cc}/gu;
const REPLACEMENT_CHARACTER = "�";

// JSON.stringify escapes C0 (U+0000 to U+001F) itself, but writes DEL and C1
// as raw characters. Outside strings, JSON text is plain ASCII, so every match
// is inside a string.
const JSON_RAW_CONTROL_CHARACTER = /[\u007F-\u009F]/gu;
const HEX = 16;
const ESCAPE_DIGITS = 4;

/**
 * Prints each control character (C0, DEL and C1, newline and tab included) as
 * U+FFFD, so the operator still sees that something was there.
 */
export const replaceControlCharacters = (text: string): string =>
  text.replaceAll(CONTROL_CHARACTER, REPLACEMENT_CHARACTER);

/**
 * `JSON.stringify` with DEL and C1 written as `\uXXXX` escapes too, so the
 * printed document holds no control character beyond its own line breaks.
 * The parsed value is unchanged.
 */
export const printableJson = (value: unknown): string =>
  JSON.stringify(value, null, 2).replaceAll(
    JSON_RAW_CONTROL_CHARACTER,
    (character) =>
      `\\u${(character.codePointAt(0) ?? 0).toString(HEX).padStart(ESCAPE_DIGITS, "0")}`
  );
