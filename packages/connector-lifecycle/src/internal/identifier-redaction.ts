function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= "0" && character <= "9";
}

/**
 * Replaces each occurrence of an identifier that is not part of a longer
 * number, so a short id is hidden without touching other ids.
 */
function replaceIdentifier(
  text: string,
  identifier: string,
  replacement: string
): string {
  let result = "";
  let cursor = 0;
  let index = text.indexOf(identifier);
  while (index !== -1) {
    const end = index + identifier.length;
    if (isDigit(text[index - 1]) || isDigit(text[end])) {
      result += text.slice(cursor, index + 1);
      cursor = index + 1;
    } else {
      result += `${text.slice(cursor, index)}${replacement}`;
      cursor = end;
    }
    index = text.indexOf(identifier, cursor);
  }
  return result + text.slice(cursor);
}

/**
 * Replaces hidden identifiers in text, longest first so an identifier that
 * contains another, such as a URN, is replaced whole. An identifier inside a
 * longer number stays.
 */
export function replaceIdentifiers(
  text: string,
  identifiers: readonly string[],
  replacement: string
): string {
  let result = text;
  for (const identifier of identifiers
    .filter((value) => value.length > 0)
    .toSorted((left, right) => right.length - left.length)) {
    result = replaceIdentifier(result, identifier, replacement);
  }
  return result;
}
