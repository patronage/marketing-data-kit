import { replaceIdentifiers } from "@patronage/connector-lifecycle";

/**
 * The text that replaces a hidden ad account or Company Page identifier, in
 * Code Mode reads and in Loop's stored LinkedIn action receipts alike.
 */
export const REDACTED_LINKEDIN_IDENTIFIER = "[redacted-linkedin-identifier]";

/**
 * The ad account and Company Page identifiers a LinkedIn response may carry:
 * the bare account id and its URN, and the Page URN and its bare id when
 * there is a Page.
 */
export function linkedInHiddenIdentifiers(
  accountId: string,
  organizationUrn?: string
): string[] {
  const identifiers = [`urn:li:sponsoredAccount:${accountId}`, accountId];
  if (organizationUrn) {
    identifiers.push(
      organizationUrn,
      organizationUrn.replace(/^urn:li:organization:/u, "")
    );
  }
  return identifiers;
}

/** Replaces each hidden identifier in text with the LinkedIn marker. */
export function redactLinkedInIdentifiers(
  text: string,
  identifiers: readonly string[]
): string {
  return replaceIdentifiers(text, identifiers, REDACTED_LINKEDIN_IDENTIFIER);
}
