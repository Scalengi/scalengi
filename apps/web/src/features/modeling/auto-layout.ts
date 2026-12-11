import type { DiagramAutoLayout } from "@scalengi/modeling/react";

/**
 * The layout engines offered by the palette, by library: BPMN for now. The engine
 * loads on first use, so that opening a diagram does not wait for it.
 */
export const autoLayout: Readonly<Record<string, DiagramAutoLayout>> = {
  bpmn: {
    canLayout: (document) =>
      document.nodes.some((node) => node.shapeId.startsWith("bpmn:")),
    layout: async (document, registry, options) =>
      (await import("@scalengi/modeling/layout")).bpmnAutoLayout.layout(
        document,
        registry,
        options,
      ),
  },
};
