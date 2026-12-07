import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { ModelingHost } from "../src/extensions/contract.js";
import { feedbackModeling } from "../src/features/feedback/modeling.js";
import { feedbackExtension } from "../src/features/feedback/extension.js";
import {
  CommentPickSurface,
  canvasPoint,
} from "../src/features/feedback/CommentPickSurface.js";

const host = (overrides: Partial<ModelingHost> = {}): ModelingHost => ({
  api: {} as ModelingHost["api"],
  processId: "process-1",
  revision: 1,
  nodes: [],
  canvas: { current: null },
  editing: false,
  pending: false,
  denied: false,
  connected: true,
  presenting: false,
  modeBlocked: false,
  badges: false,
  frozen: false,
  changed: 0,
  activity: null,
  inspected: null,
  selected: [],
  notifyChanged() {},
  startActivity() {},
  endActivity() {},
  releaseSelection() {},
  inspect() {},
  focus() {},
  setFrozen() {},
  ...overrides,
});

function contribution(value: ModelingHost) {
  // The extension reads deep links from the address; none here.
  Object.assign(globalThis, { location: { hash: "#process/process-1" } });
  let result: ReturnType<typeof feedbackModeling.useContribution> | undefined;
  function Probe(): ReactNode {
    result = feedbackModeling.useContribution(value);
    return result.toolbar ?? null;
  }
  const html = renderToStaticMarkup(<Probe />);
  return { html, result: result! };
}

describe("comment tool on the modeling canvas", () => {
  it("uses the field feedback icon for the comment tool", () => {
    const { html } = contribution(host());
    expect(feedbackExtension.navigation?.[0]?.icon).toBeDefined();
    expect(html).toContain("lucide-message-circle");
    expect(html).not.toContain("lucide-message-square-plus");
    expect(html).toContain('aria-pressed="false"');
  });

  it("opens no prompt and no surface until the tool is picked", () => {
    const { result } = contribution(host());
    expect(result.notice).toBeUndefined();
    expect(result.canvasPopover).toBeNull();
  });

  it("lays a transparent host layer that carries the comment cursor", () => {
    const html = renderToStaticMarkup(
      <CommentPickSurface onPoint={() => {}} />,
    );
    expect(html).toContain('class="comment-pick-surface"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("anchors the bubble where the canvas was clicked", () => {
    expect(
      canvasPoint({ clientX: 420, clientY: 310 }, { left: 100, top: 60 }),
    ).toEqual({ x: 320, y: 250 });
    expect(canvasPoint({ clientX: 12, clientY: 8 }, undefined)).toEqual({
      x: 12,
      y: 8,
    });
  });
});
