// Metamodel relations: orthogonal, never over a type, and not crossing each other.
import { describe, expect, it } from "vitest";
import {
  routeOrthogonal,
  type Box,
  type Point,
} from "../src/features/inventory/metamodel-map/orthogonal-routing.js";

const box = (x: number, y: number): Box => ({ x, y, width: 210, height: 100 });
const segments = (points: Point[]) =>
  points.slice(1).map((b, i) => [points[i] as Point, b] as const);

/** Whether the segment enters the inside of the box (its outline excluded). */
const hits = (a: Point, b: Point, r: Box) => {
  const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return (
    x2 > r.x + 0.5 &&
    x1 < r.x + r.width - 0.5 &&
    y2 > r.y + 0.5 &&
    y1 < r.y + r.height - 0.5
  );
};
const crosses = (p: [Point, Point], q: [Point, Point]) => {
  const horizontal = (s: [Point, Point]) => s[0].y === s[1].y;
  if (horizontal(p) === horizontal(q)) return false;
  const [h, v] = horizontal(p) ? [p, q] : [q, p];
  const x = v[0].x;
  const y = h[0].y;
  return (
    x > Math.min(h[0].x, h[1].x) &&
    x < Math.max(h[0].x, h[1].x) &&
    y > Math.min(v[0].y, v[1].y) &&
    y < Math.max(v[0].y, v[1].y)
  );
};

describe("metamodel relation routes", () => {
  it("go round the types in between, with right angles only", () => {
    const boxes = new Map([
      ["a", box(0, 0)],
      ["b", box(300, 0)],
      ["c", box(600, 0)],
    ]);
    const route = routeOrthogonal(boxes, [
      { id: "r", source: "a", target: "c" },
    ]).get("r");
    expect(route).toBeDefined();
    const points = route ?? [];
    for (const [a, b] of segments(points)) {
      expect(a.x === b.x || a.y === b.y).toBe(true);
      for (const r of boxes.values()) expect(hits(a, b, r)).toBe(false);
    }
    const [first] = points;
    const last = points[points.length - 1];
    expect(first?.x === 210 || first?.y === 0 || first?.y === 100).toBe(true);
    expect(last?.x === 600 || last?.y === 0 || last?.y === 100).toBe(true);
  });

  it("give each relation its own port and keep them from crossing", () => {
    const boxes = new Map([
      ["a", box(0, 0)],
      ["b", box(300, 0)],
      ["c", box(600, 0)],
      ["d", box(0, 220)],
      ["e", box(300, 220)],
      ["f", box(600, 220)],
    ]);
    const requests = [
      { id: "ad", source: "a", target: "d" },
      { id: "ae", source: "a", target: "e" },
      { id: "be", source: "b", target: "e" },
      { id: "bf", source: "b", target: "f" },
      { id: "cf", source: "c", target: "f" },
      { id: "ac", source: "a", target: "c" },
    ];
    const routes = routeOrthogonal(boxes, requests);
    expect(routes.size).toBe(requests.length);
    const all = [...routes.values()];
    const ports = all.flatMap((p) => [p[0], p[p.length - 1]]);
    expect(new Set(ports.map((p) => `${p?.x},${p?.y}`)).size).toBe(
      ports.length,
    );
    for (const points of all)
      for (const [a, b] of segments(points))
        for (const r of boxes.values()) expect(hits(a, b, r)).toBe(false);
    let crossings = 0;
    for (let i = 0; i < all.length; i += 1)
      for (let j = i + 1; j < all.length; j += 1)
        for (const p of segments(all[i] ?? []))
          for (const q of segments(all[j] ?? []))
            if (crosses([p[0], p[1]], [q[0], q[1]])) crossings += 1;
    expect(crossings).toBe(0);
  });

  it("draws a relation from a type to itself", () => {
    const boxes = new Map([["a", box(0, 0)]]);
    const route = routeOrthogonal(boxes, [
      { id: "self", source: "a", target: "a" },
    ]).get("self");
    expect((route ?? []).length).toBeGreaterThan(2);
  });
});
