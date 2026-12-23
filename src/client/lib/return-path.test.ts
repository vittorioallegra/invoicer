import { describe, expect, it } from "vitest";
import { returnPath } from "./return-path";

describe("returnPath", () => {
  it("keeps a page of the app with its search", () => {
    expect(returnPath("/invoices/abc")).toBe("/invoices/abc");
    expect(returnPath("/received?year=2026")).toBe("/received?year=2026");
  });

  it("drops the Home, login and setup screens and anything off site", () => {
    for (const value of [
      "/",
      "/?a=1",
      "/login?reason=idle",
      "/setup",
      "//evil.test",
      "/\\evil.test",
      "https://evil.test",
      "invoices",
      undefined,
      3,
    ]) {
      expect(returnPath(value)).toBeUndefined();
    }
  });
});
