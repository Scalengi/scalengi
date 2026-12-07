import type {
  ElementDecoration,
  ElementDecorationSource,
} from "@scalengi/modeling/react";
/** Cache each combined snapshot; purge unmounted keys and refresh before notifying subscribers. */
export function combineDecorations(
  first: ElementDecorationSource,
  second: ElementDecorationSource,
): ElementDecorationSource {
  const cache = new Map<
    string,
    {
      first: readonly ElementDecoration[];
      second: readonly ElementDecoration[];
      value: readonly ElementDecoration[];
    }
  >();
  const getSnapshot: ElementDecorationSource["getSnapshot"] = (reference) => {
    const a = first.getSnapshot(reference),
      b = second.getSnapshot(reference);
    const key = JSON.stringify(reference),
      previous = cache.get(key);
    if (previous?.first === a && previous.second === b) return previous.value;
    const value = Object.freeze([...a, ...b]);
    cache.set(key, { first: a, second: b, value });
    return value;
  };
  return {
    getSnapshot,
    subscribe(reference, listener) {
      const notify = () => {
        getSnapshot(reference);
        listener();
      };
      const a = first.subscribe(reference, notify),
        b = second.subscribe(reference, notify);
      return () => {
        a();
        b();
        cache.delete(JSON.stringify(reference));
      };
    },
  };
}
