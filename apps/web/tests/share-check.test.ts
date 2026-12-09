// An open public share checks its link now and then, never every few seconds.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  sameShare,
  shareCheckInterval,
  watchShare,
} from "../src/features/modeling/share-check.js";

class Page extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  show(state: DocumentVisibilityState) {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

describe("public share checks", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("checks once a minute while visible, not every five seconds", () => {
    const page = new Page();
    const check = vi.fn();
    const stop = watchShare(page as unknown as Document, check);
    vi.advanceTimersByTime(5_000);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(shareCheckInterval);
    expect(check).toHaveBeenCalledTimes(1);
    stop();
    vi.advanceTimersByTime(shareCheckInterval * 3);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("asks nothing from a hidden tab and checks when it comes back", () => {
    const page = new Page();
    const check = vi.fn();
    const stop = watchShare(page as unknown as Document, check);
    page.show("hidden");
    vi.advanceTimersByTime(shareCheckInterval * 5);
    expect(check).not.toHaveBeenCalled();
    page.show("visible");
    expect(check).toHaveBeenCalledTimes(1);
    stop();
    page.show("hidden");
    page.show("visible");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("keeps the page as it is when the share reads the same", () => {
    const document = {};
    const share = {
      name: "Order to cash",
      description: "",
      versionNumber: 3,
      expiresAt: "2027-01-01T00:00:00Z",
      document,
    };
    expect(sameShare(share, { ...share })).toBe(true);
    expect(sameShare(share, { ...share, document: {} })).toBe(false);
    expect(
      sameShare(share, { ...share, expiresAt: "2027-02-01T00:00:00Z" }),
    ).toBe(false);
  });
});
