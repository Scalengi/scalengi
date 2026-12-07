import { afterEach, expect, it, vi } from "vitest";
import {
  readNavigationMode,
  writeNavigationMode,
} from "../src/shared/shell-navigation.js";
afterEach(() => vi.unstubAllGlobals());
it("keeps deliberate choices separate by viewer and page context", () => {
  const values = new Map<string, string>([
    ["scalengi:immersive-navigation-hidden", "0"],
  ]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  expect(readNavigationMode("alice", "pages")).toBe("expanded");
  expect(readNavigationMode("alice", "canvas")).toBe("hidden");
  writeNavigationMode("alice", "canvas", "expanded");
  writeNavigationMode("alice", "pages", "icons");
  expect(readNavigationMode("alice", "canvas")).toBe("expanded");
  expect(readNavigationMode("alice", "pages")).toBe("icons");
  expect(readNavigationMode("bob", "canvas")).toBe("hidden");
  writeNavigationMode("bob", "pages", "hidden");
  expect(readNavigationMode("bob", "pages")).toBe("expanded");
});
it("uses usable defaults when storage is denied", () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new Error("denied");
    },
  });
  expect(readNavigationMode("alice", "canvas")).toBe("hidden");
  expect(readNavigationMode("alice", "pages")).toBe("expanded");
  expect(() => writeNavigationMode("alice", "canvas", "icons")).not.toThrow();
});
