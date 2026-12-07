import { useSyncExternalStore } from "react";

/**
 * Scene change between two diagrams during a presentation.
 *
 * The source editor dives into an object, then a cover in the surface colour
 * fades in over the last part of the dive; the route switches underneath while the
 * target is already loaded (prefetch); the target editor lifts the cover as soon as
 * its camera sits high above the destination, and zooms in. Only opacity changes:
 * no snapshot, canvas copy or extra library, so it stays light on any browser.
 */
type Phase = "idle" | "covering" | "revealing";
/** Same rule as the package: the app preference wins over the system one. */
const reducedMotion = () => {
  const preference = document.documentElement.dataset["motion"];
  if (preference === "full") return false;
  if (preference === "reduced") return true;
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
};
let phase: Phase = "idle";
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (next: Phase) => {
  phase = next;
  for (const listener of listeners) listener();
};
export const sceneTransition = {
  begin() {
    clearTimeout(timer);
    set("covering");
    // Never leave a cover behind if the next diagram cannot open.
    timer = setTimeout(() => sceneTransition.reveal(), 6000);
  },
  reveal() {
    if (phase !== "covering") return;
    clearTimeout(timer);
    // Reduced motion has no fade: the next diagram shows at once.
    if (reducedMotion()) {
      set("idle");
      return;
    }
    set("revealing");
    timer = setTimeout(() => set("idle"), 520);
  },
  clear() {
    clearTimeout(timer);
    if (phase !== "idle") set("idle");
  },
  get active() {
    return phase !== "idle";
  },
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useScenePhase = () => useSyncExternalStore(subscribe, () => phase);

/** Short-lived read-only prefetch of a diagram, consumed once by its route. */
const prefetched = new Map<string, { at: number; promise: Promise<unknown> }>();
const FRESH_MS = 10_000;
export function prefetch<T>(key: string, load: () => Promise<T>) {
  const current = prefetched.get(key);
  if (current && Date.now() - current.at < FRESH_MS) return;
  const promise = load();
  // A failed prefetch is simply loaded again by the route.
  promise.catch(() => prefetched.delete(key));
  prefetched.set(key, { at: Date.now(), promise });
}
export function takePrefetched<T>(key: string): Promise<T> | null {
  const current = prefetched.get(key);
  prefetched.delete(key);
  return current && Date.now() - current.at < FRESH_MS
    ? (current.promise as Promise<T>)
    : null;
}
