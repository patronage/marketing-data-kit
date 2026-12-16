import { describe, expect, it } from "vitest";

import { replaceIdentifiers } from "./index.js";

describe(replaceIdentifiers, () => {
  it("replaces each identifier, longest first, so a URN is replaced whole", () => {
    expect(
      replaceIdentifiers(
        "Account urn:li:sponsoredAccount:80001 (80001)",
        ["80001", "urn:li:sponsoredAccount:80001"],
        "[hidden]"
      )
    ).toBe("Account [hidden] ([hidden])");
  });

  it("leaves an identifier that is part of a longer number", () => {
    expect(
      replaceIdentifiers("ids 180001, 800012 and 80001.", ["80001"], "[hidden]")
    ).toBe("ids 180001, 800012 and [hidden].");
  });

  it("finds an identifier that starts inside a skipped longer number", () => {
    expect(replaceIdentifiers("880001 80001", ["80001"], "[hidden]")).toBe(
      "880001 [hidden]"
    );
  });

  it("ignores an empty identifier", () => {
    expect(replaceIdentifiers("text", [""], "[hidden]")).toBe("text");
  });
});
