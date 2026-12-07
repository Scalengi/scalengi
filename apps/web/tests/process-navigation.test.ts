// A catalog read without its category groups keeps that choice in its link.
import { describe, expect, it } from "vitest";
import {
  processFiltersFromHash,
  processHash,
} from "../src/features/catalog/process-navigation.js";

describe("catalog links", () => {
  it("keep the hidden categories through the link", () => {
    const hash = processHash({ catalogId: "c1", hideCategories: true });
    expect(hash).toBe("#processes?catalogId=c1&categories=hidden");
    expect(processFiltersFromHash(hash)?.hideCategories).toBe(true);
  });

  it("show the categories by default", () => {
    expect(
      processFiltersFromHash("#processes?catalogId=c1")?.hideCategories,
    ).toBe(false);
    expect(processHash({ catalogId: "c1" })).toBe("#processes?catalogId=c1");
  });
});
