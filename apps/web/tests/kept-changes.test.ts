import { afterEach, expect, it, vi } from "vitest";
import {
  checkpointPrefix,
  hasKeptChanges,
} from "../src/shared/kept-changes.js";

const store = (values: Record<string, string>) =>
  vi.stubGlobal("sessionStorage", {
    length: Object.keys(values).length,
    key: (index: number) => Object.keys(values)[index] ?? null,
    getItem: (key: string) => values[key] ?? null,
  });
afterEach(() => vi.unstubAllGlobals());

it("finds diagram changes the server has not received", () => {
  store({
    other: JSON.stringify({ pending: [1] }),
    [`${checkpointPrefix}saved`]: JSON.stringify({ pending: [] }),
    [`${checkpointPrefix}damaged`]: "{",
  });
  expect(hasKeptChanges()).toBe(false);
  store({
    [`${checkpointPrefix}damaged`]: "{",
    [`${checkpointPrefix}open`]: JSON.stringify({ pending: [{ id: "a" }] }),
  });
  expect(hasKeptChanges()).toBe(true);
});

it("says nothing when the browser refuses storage", () => {
  vi.stubGlobal("sessionStorage", undefined);
  expect(hasKeptChanges()).toBe(false);
});
