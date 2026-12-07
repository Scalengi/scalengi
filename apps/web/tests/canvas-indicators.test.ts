import { expect, it } from "vitest";
import type {
  ElementDecoration,
  ElementDecorationSource,
  ElementReference,
} from "@scalengi/modeling/react";
import { combineDecorations } from "../src/shared/combine-decorations.js";
import { KeyedStore } from "../src/shared/keyed-store.js";
function fixture() {
  const empty: readonly ElementDecoration[] = Object.freeze([]),
    store = new KeyedStore(empty);
  const source: ElementDecorationSource = {
    getSnapshot: (r) =>
      r.documentId === "document" ? store.get(r.elementId) : empty,
    subscribe: (r, l) => store.subscribe(r.elementId, l),
  };
  const update = (items: Map<string, string>) =>
    store.replace(
      items,
      (s) => s,
      (s) => [{ id: s, placement: "bottom-right", content: s }],
    );
  return { store, source, update };
}
const reference = (id: string): ElementReference => ({
  documentId: "document",
  elementId: id,
  kind: "node",
});
it("combines stable snapshots and updates only a changed occurrence", () => {
  const business = fixture(),
    telemetry = fixture(),
    source = combineDecorations(business.source, telemetry.source);
  business.update(new Map([["a", "owner"]]));
  telemetry.update(
    new Map([
      ["a", "82 %"],
      ["b", "5"],
    ]),
  );
  const oldA = source.getSnapshot(reference("a")),
    oldB = source.getSnapshot(reference("b"));
  expect(source.getSnapshot(reference("a"))).toBe(oldA);
  let a = 0,
    b = 0;
  const stopA = source.subscribe(reference("a"), () => a++),
    stopB = source.subscribe(reference("b"), () => b++);
  telemetry.update(
    new Map([
      ["a", "95 %"],
      ["b", "5"],
    ]),
  );
  expect(a).toBe(1);
  expect(b).toBe(0);
  expect(source.getSnapshot(reference("b"))).toBe(oldB);
  expect(source.getSnapshot(reference("a")).map((v) => v.content)).toEqual([
    "owner",
    "95 %",
  ]);
  stopA();
  stopB();
});
it("purges a revoked reading before notification and releases unmounted cache entries", () => {
  const business = fixture(),
    telemetry = fixture(),
    source = combineDecorations(business.source, telemetry.source);
  telemetry.update(new Map([["a", "private value"]]));
  const old = source.getSnapshot(reference("a"));
  const stop = source.subscribe(reference("a"), () =>
    expect(source.getSnapshot(reference("a"))).toEqual([]),
  );
  telemetry.store.clear();
  expect(source.getSnapshot(reference("a"))).not.toBe(old);
  const cleared = source.getSnapshot(reference("a"));
  stop();
  expect(source.getSnapshot(reference("a"))).not.toBe(cleared);
  expect(
    source.getSnapshot({ ...reference("a"), documentId: "foreign" }),
  ).toEqual([]);
});
