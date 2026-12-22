// The phone layout follows the window even when it changes before the editor subscribes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compactLayout } from "../src/features/modeling/use-session-checkpoint.js";

const media = { matches: false, listeners: new Set<() => void>() };

vi.stubGlobal("matchMedia", (query: string) => ({
  media: query,
  get matches() {
    return media.matches;
  },
  addEventListener: (_: string, listener: () => void) =>
    media.listeners.add(listener),
  removeEventListener: (_: string, listener: () => void) =>
    media.listeners.delete(listener),
}));

afterEach(() => {
  media.matches = false;
  media.listeners.clear();
});

describe("compact layout", () => {
  it("reads the window at subscription time, not a copy from the first render", () => {
    expect(compactLayout.current()).toBe(false);
    // The window becomes phone-sized before anyone listens: no event is ever sent.
    media.matches = true;
    const unsubscribe = compactLayout.subscribe(() => {});
    expect(compactLayout.current()).toBe(true);
    unsubscribe();
    expect(media.listeners.size).toBe(0);
  });

  it("forwards later changes", () => {
    const changed = vi.fn();
    const unsubscribe = compactLayout.subscribe(changed);
    media.matches = true;
    for (const listener of media.listeners) listener();
    expect(changed).toHaveBeenCalledOnce();
    expect(compactLayout.current()).toBe(true);
    unsubscribe();
  });
});
