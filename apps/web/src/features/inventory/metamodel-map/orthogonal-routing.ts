/**
 * Orthogonal routing of the metamodel relations: every relation leaves and enters
 * its types through its own port, never passes over a type, and avoids the other
 * relations. A route is searched on a sparse grid made of the types' outlines and of
 * a few lanes in each free channel; a crossing or a shared stretch costs far more
 * than a detour, so they only remain where no other way exists.
 */

export type Point = { readonly x: number; readonly y: number };
export type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
export type RouteRequest = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
};

type Side = "top" | "right" | "bottom" | "left";
type Direction = 0 | 1 | 2 | 3; // right, down, left, up
type Slot = {
  readonly box: string;
  readonly side: Side;
  readonly port: Point;
  readonly node: number;
  readonly offset: number;
};

/** Distance kept between a route and any type. */
const MARGIN = 12;
/** Distance between two parallel lanes in a channel. */
const LANE = 12;
const MAX_LANES = 5;
const BEND = 24;
const CROSSING = 2000;
const SHARED = 600;
const SLOTS: Readonly<Record<Side, number>> = {
  top: 5,
  bottom: 5,
  left: 3,
  right: 3,
};
const outward: Readonly<Record<Side, Direction>> = {
  right: 0,
  bottom: 1,
  left: 2,
  top: 3,
};
const STEP: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

const unique = (values: number[]) =>
  [...new Set(values.map((v) => Math.round(v * 10) / 10))].sort(
    (a, b) => a - b,
  );

/** Coordinates of one axis: outlines, ports, then lanes inside the wide gaps. */
const axis = (values: number[]) => {
  const base = unique(values);
  const lines = [...base];
  for (let i = 0; i + 1 < base.length; i += 1) {
    const a = base[i] ?? 0;
    const b = base[i + 1] ?? 0;
    const lanes = Math.min(MAX_LANES, Math.floor((b - a) / LANE) - 1);
    for (let k = 1; k <= lanes; k += 1)
      lines.push(a + ((b - a) * k) / (lanes + 1));
  }
  return unique(lines);
};

class Heap {
  private readonly items: [number, number][] = [];
  get size() {
    return this.items.length;
  }
  push(priority: number, value: number) {
    const items = this.items;
    items.push([priority, value]);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = items[parent];
      const c = items[i];
      if (!p || !c || p[0] <= c[0]) break;
      items[parent] = c;
      items[i] = p;
      i = parent;
    }
  }
  pop(): number {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (!top || !last) return -1;
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if ((items[l]?.[0] ?? Infinity) < (items[m]?.[0] ?? Infinity)) m = l;
        if ((items[r]?.[0] ?? Infinity) < (items[m]?.[0] ?? Infinity)) m = r;
        if (m === i) break;
        const a = items[i];
        const b = items[m];
        if (!a || !b) break;
        items[i] = b;
        items[m] = a;
        i = m;
      }
    }
    return top[1];
  }
}

/** The routes, as polylines from the source port to the target port. */
export function routeOrthogonal(
  boxes: ReadonlyMap<string, Box>,
  requests: readonly RouteRequest[],
): Map<string, Point[]> {
  const routes = new Map<string, Point[]>();
  const wanted = requests.filter(
    (r) => boxes.has(r.source) && boxes.has(r.target),
  );
  if (!wanted.length) return routes;
  const all = [...boxes.entries()];
  const inflated = all.map(([, b]) => ({
    l: b.x - MARGIN,
    t: b.y - MARGIN,
    r: b.x + b.width + MARGIN,
    b: b.y + b.height + MARGIN,
  }));
  const portsOf = (box: Box, side: Side): Point[] => {
    const n = SLOTS[side];
    return Array.from({ length: n }, (_, i) => {
      const f = (i + 1) / (n + 1);
      if (side === "top") return { x: box.x + box.width * f, y: box.y };
      if (side === "bottom")
        return { x: box.x + box.width * f, y: box.y + box.height };
      if (side === "left") return { x: box.x, y: box.y + box.height * f };
      return { x: box.x + box.width, y: box.y + box.height * f };
    });
  };
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, box] of all) {
    for (const p of portsOf(box, "top")) xs.push(p.x);
    for (const p of portsOf(box, "left")) ys.push(p.y);
  }
  for (const r of inflated) {
    xs.push(r.l, r.r);
    ys.push(r.t, r.b);
  }
  const minX = Math.min(...inflated.map((r) => r.l)) - 4 * LANE;
  const maxX = Math.max(...inflated.map((r) => r.r)) + 4 * LANE;
  const minY = Math.min(...inflated.map((r) => r.t)) - 4 * LANE;
  const maxY = Math.max(...inflated.map((r) => r.b)) + 4 * LANE;
  xs.push(minX, maxX);
  ys.push(minY, maxY);
  const gx = axis(xs);
  const gy = axis(ys);
  const nx = gx.length;
  const ny = gy.length;
  const at = (ix: number, iy: number) => iy * nx + ix;
  const X = (n: number) => gx[n % nx] ?? 0;
  const Y = (n: number) => gy[Math.floor(n / nx)] ?? 0;
  const inside = (x: number, y: number) =>
    inflated.some(
      (r) =>
        x > r.l + 0.01 && x < r.r - 0.01 && y > r.t + 0.01 && y < r.b - 0.01,
    );
  const total = nx * ny;
  const blocked = new Uint8Array(total);
  // Bit 0: the step right from this node is blocked; bit 1: the step down.
  const wall = new Uint8Array(total);
  for (let iy = 0; iy < ny; iy += 1)
    for (let ix = 0; ix < nx; ix += 1) {
      const n = at(ix, iy);
      const x = gx[ix] ?? 0;
      const y = gy[iy] ?? 0;
      if (inside(x, y)) blocked[n] = 1;
      let walls = 0;
      if (ix + 1 < nx && inside((x + (gx[ix + 1] ?? 0)) / 2, y)) walls |= 1;
      if (iy + 1 < ny && inside(x, (y + (gy[iy + 1] ?? 0)) / 2)) walls |= 2;
      wall[n] = walls;
    }
  const index = (values: number[], v: number) => {
    const r = Math.round(v * 10) / 10;
    let lo = 0;
    let hi = values.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const m = values[mid] ?? 0;
      if (Math.abs(m - r) < 0.05) return mid;
      if (m < r) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };
  const slotsOf = new Map<string, Slot[]>();
  for (const [id, box] of all) {
    const list: Slot[] = [];
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const [dx, dy] = STEP[outward[side]] ?? [0, 0];
      const n = SLOTS[side];
      portsOf(box, side).forEach((port, i) => {
        const ix = index(gx, port.x + dx * MARGIN);
        const iy = index(gy, port.y + dy * MARGIN);
        if (ix < 0 || iy < 0) return;
        const node = at(ix, iy);
        if (blocked[node]) return;
        list.push({
          box: id,
          side,
          port,
          node,
          offset: Math.abs(i - (n - 1) / 2),
        });
      });
    }
    slotsOf.set(id, list);
  }
  const usedSlots = new Set<string>();
  const slotKey = (s: Slot) => `${s.box}:${s.side}:${s.node}`;
  // How many routes go through each node along each axis, and use each step.
  const alongX = new Uint16Array(total);
  const alongY = new Uint16Array(total);
  const stepX = new Uint16Array(total);
  const stepY = new Uint16Array(total);

  const mark = (
    { path, from, to }: { path: number[]; from: Slot; to: Slot },
    delta: 1 | -1,
  ) => {
    // A port's stub counts as a stretch, so no route runs across it.
    for (const slot of [from, to]) {
      const along =
        slot.side === "top" || slot.side === "bottom" ? alongY : alongX;
      along[slot.node] = (along[slot.node] ?? 0) + delta;
    }
    for (let i = 0; i + 1 < path.length; i += 1) {
      const a = path[i] ?? 0;
      const b = path[i + 1] ?? 0;
      const horizontal = Math.floor(a / nx) === Math.floor(b / nx);
      const lo = Math.min(a, b);
      if (horizontal) {
        stepX[lo] = (stepX[lo] ?? 0) + delta;
        alongX[a] = (alongX[a] ?? 0) + delta;
        alongX[b] = (alongX[b] ?? 0) + delta;
      } else {
        stepY[lo] = (stepY[lo] ?? 0) + delta;
        alongY[a] = (alongY[a] ?? 0) + delta;
        alongY[b] = (alongY[b] ?? 0) + delta;
      }
    }
  };

  const search = (request: RouteRequest) => {
    const self = request.source === request.target;
    const from = (slotsOf.get(request.source) ?? []).filter(
      (s) =>
        !usedSlots.has(slotKey(s)) &&
        (!self || s.side === "right" || s.side === "bottom"),
    );
    const to = (slotsOf.get(request.target) ?? []).filter(
      (s) =>
        !usedSlots.has(slotKey(s)) &&
        (!self || s.side === "top" || s.side === "left"),
    );
    if (!from.length || !to.length) return null;
    const goal = new Map<number, Slot[]>();
    for (const s of to) goal.set(s.node, [...(goal.get(s.node) ?? []), s]);
    const target = boxes.get(request.target);
    if (!target) return null;
    const tl = target.x - MARGIN;
    const tr = target.x + target.width + MARGIN;
    const tt = target.y - MARGIN;
    const tb = target.y + target.height + MARGIN;
    const h = (n: number) => {
      const x = X(n);
      const y = Y(n);
      return Math.max(0, tl - x, x - tr) + Math.max(0, tt - y, y - tb);
    };
    // State = node × arriving direction; a final state closes on a target port.
    const states = total * 4;
    const cost = new Float64Array(states).fill(Infinity);
    const previous = new Int32Array(states).fill(-1);
    const heap = new Heap();
    const finals = new Map<
      number,
      { cost: number; state: number; slot: Slot }
    >();
    const startSlot = new Map<number, Slot>();
    for (const s of from) {
      const state = s.node * 4 + outward[s.side];
      const g = MARGIN + s.offset * 3;
      if (g < (cost[state] ?? Infinity)) {
        cost[state] = g;
        startSlot.set(state, s);
        heap.push(g + h(s.node), state);
      }
    }
    const FINAL = states;
    let best: { cost: number; state: number; slot: Slot } | null = null;
    while (heap.size) {
      const state = heap.pop();
      if (state >= FINAL) {
        best = finals.get(state - FINAL) ?? null;
        break;
      }
      const node = Math.floor(state / 4);
      const dir = (state % 4) as Direction;
      const g = cost[state] ?? Infinity;
      const ends = goal.get(node);
      if (ends && !startSlot.has(state)) {
        for (const slot of ends) {
          const inward = (outward[slot.side] + 2) % 4;
          const f =
            g + MARGIN + slot.offset * 3 + (dir === inward ? 0 : BEND * 2);
          const known = finals.get(node);
          if (!known || f < known.cost) {
            finals.set(node, { cost: f, state, slot });
            heap.push(f, FINAL + node);
          }
        }
      }
      const ix = node % nx;
      const iy = Math.floor(node / nx);
      for (let d = 0 as Direction; d < 4; d = (d + 1) as Direction) {
        if (d === (dir + 2) % 4) continue;
        const [dx, dy] = STEP[d] ?? [0, 0];
        const jx = ix + dx;
        const jy = iy + dy;
        if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) continue;
        const next = at(jx, jy);
        if (blocked[next]) continue;
        const lo = Math.min(node, next);
        const horizontal = dy === 0;
        if (wall[lo] && (wall[lo] ?? 0) & (horizontal ? 1 : 2)) continue;
        const length =
          Math.abs(X(next) - X(node)) + Math.abs(Y(next) - Y(node));
        let step = length + (d === dir ? 0 : BEND);
        if ((horizontal ? stepX[lo] : stepY[lo]) ?? 0)
          step += SHARED + length * 4;
        if ((horizontal ? alongY[next] : alongX[next]) ?? 0) step += CROSSING;
        const nextState = next * 4 + d;
        const ng = g + step;
        if (ng < (cost[nextState] ?? Infinity)) {
          cost[nextState] = ng;
          previous[nextState] = state;
          heap.push(ng + h(next), nextState);
        }
      }
    }
    if (!best) return null;
    const path: number[] = [];
    let state = best.state;
    let origin = state;
    while (state >= 0) {
      path.push(Math.floor(state / 4));
      origin = state;
      state = previous[state] ?? -1;
    }
    path.reverse();
    const first = startSlot.get(origin);
    if (!first) return null;
    return { path, from: first, to: best.slot };
  };

  type Found = { path: number[]; from: Slot; to: Slot };
  const found = new Map<string, Found>();
  const place = (request: RouteRequest) => {
    const result = search(request);
    if (!result) return;
    found.set(request.id, result);
    usedSlots.add(slotKey(result.from));
    usedSlots.add(slotKey(result.to));
    mark(result, 1);
  };
  const center = (id: string) => {
    const b = boxes.get(id);
    return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: 0, y: 0 };
  };
  const ordered = [...wanted].sort((a, b) => {
    const span = (r: RouteRequest) => {
      const s = center(r.source);
      const t = center(r.target);
      return Math.abs(s.x - t.x) + Math.abs(s.y - t.y);
    };
    return span(a) - span(b);
  });
  for (const request of ordered) place(request);
  // One more pass: each route is searched again around all the others.
  for (const request of ordered) {
    const current = found.get(request.id);
    if (!current) continue;
    mark(current, -1);
    usedSlots.delete(slotKey(current.from));
    usedSlots.delete(slotKey(current.to));
    found.delete(request.id);
    place(request);
    if (!found.has(request.id)) {
      found.set(request.id, current);
      usedSlots.add(slotKey(current.from));
      usedSlots.add(slotKey(current.to));
      mark(current, 1);
    }
  }
  for (const [id, { path, from, to }] of found) {
    const points: Point[] = [
      from.port,
      ...path.map((n) => ({ x: X(n), y: Y(n) })),
      to.port,
    ];
    routes.set(id, simplify(points));
  }
  return routes;
}

/** Drops the points in the middle of a straight stretch. */
export function simplify(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01)
      continue;
    const before = out[out.length - 2];
    if (
      before &&
      last &&
      ((Math.abs(before.x - last.x) < 0.01 && Math.abs(last.x - p.x) < 0.01) ||
        (Math.abs(before.y - last.y) < 0.01 && Math.abs(last.y - p.y) < 0.01))
    )
      out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

/** An SVG path through the points, its corners slightly rounded. */
export function roundedPath(points: readonly Point[], radius = 6): string {
  const [start, ...rest] = points;
  if (!start) return "";
  let d = `M ${start.x} ${start.y}`;
  for (let i = 0; i < rest.length; i += 1) {
    const p = rest[i];
    const prev = i === 0 ? start : rest[i - 1];
    const next = rest[i + 1];
    if (!p || !prev) continue;
    if (!next) {
      d += ` L ${p.x} ${p.y}`;
      continue;
    }
    const r = Math.min(
      radius,
      Math.hypot(p.x - prev.x, p.y - prev.y) / 2,
      Math.hypot(next.x - p.x, next.y - p.y) / 2,
    );
    const ax = p.x - Math.sign(p.x - prev.x) * r;
    const ay = p.y - Math.sign(p.y - prev.y) * r;
    const bx = p.x + Math.sign(next.x - p.x) * r;
    const by = p.y + Math.sign(next.y - p.y) * r;
    d += ` L ${ax} ${ay} Q ${p.x} ${p.y} ${bx} ${by}`;
  }
  return d;
}

/** Where a route's label sits: the middle of its longest stretch. */
export function labelPoint(points: readonly Point[]): Point {
  let best = { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0 };
  let longest = -1;
  for (let i = 0; i + 1 < points.length; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    if (length > longest) {
      longest = length;
      best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }
  return best;
}
