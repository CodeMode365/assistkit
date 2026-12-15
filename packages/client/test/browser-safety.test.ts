import { describe, expect, it } from "vitest";
import { findViolations } from "../../../scripts/check-browser-bundles.mjs";

describe("browser packages", () => {
  it("import nothing from Node, server packages or SDKs", () => {
    expect(findViolations()).toEqual([]);
  });
});
