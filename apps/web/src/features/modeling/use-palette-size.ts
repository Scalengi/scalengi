import type { DiagramPaletteSize } from "@scalengi/modeling/react";
import { useState } from "react";

const key = "scalengi:palette-size";
/** Remembers the viewer's palette size; storage is optional, compact by default. */
export function usePaletteSize() {
  const [size, setSize] = useState<DiagramPaletteSize>(() => {
    try {
      return window.localStorage.getItem(key) === "large" ? "large" : "compact";
    } catch {
      return "compact";
    }
  });
  const change = (next: DiagramPaletteSize) => {
    setSize(next);
    try {
      window.localStorage.setItem(key, next);
    } catch {
      /* The size still applies to this editor. */
    }
  };
  return [size, change] as const;
}
