import { Vec, centroid, perp } from '../geometry';
import { Edge, Network, Node, findDeg2Lines } from '../model/network';
import { PORT_DIR, Port, opposite, portDistance } from '../model/ports';
import { Expr, LinearModel, Var } from './highs';

/**
 * Minimum leg length of a bent edge, as a fraction of the edge's minimum length. A leg is
 * "long" when the bend is sharp relative to the free space around the port at its station;
 * the table lists (bend angle in ports, free ports around the station) pairs that get a
 * long leg.
 */
export const BEND_LEG_SHORT = 0.5;
export const BEND_LEG_LONG = 1;
const LONG_LEGS = new Set(['1,1', '2,1', '3,1', '1,2', '2,2']);

export interface LayoutOptions {
  /** Minimum length of edges without their own length bounds. */
  minEdgeLength: number;
  /**
   * How to place the result, since the LP is translation invariant per connected component:
   * - `{ node, target }`: keep this station at `target` (other components keep their centroid);
   * - `{ corner: labelDist }`: keep each component's top-left corner, counting stations,
   *   bends and label ends, where it was. This is the frame the original used while dragging.
   * Without an anchor, components keep their centroid in place.
   */
  anchor?: { node: Node; target: Vec } | { corner: number };
}

export interface LayoutResult {
  ok: boolean;
  status: string;
}

interface Pt {
  x: Var;
  y: Var;
}

/**
 * Octilinear layout LP: every assigned edge end fixes the direction of the edge (or of its
 * leg towards the bend point). Minimises total edge length plus, for every straight
 * degree-2 path, the maximum spacing between consecutive stations (to even them out).
 */
export function layout(net: Network, opts: LayoutOptions): LayoutResult {
  const m = new LinearModel();
  const pts = new Map<Node, Pt>();
  for (const v of net.nodes.values()) pts.set(v, { x: m.continuous(), y: m.continuous() });

  const objective: Expr = [];
  const bends = new Map<Edge, Pt>();

  // Constrain b to lie in direction `port` from a; returns the (Euclidean) distance a→b.
  const direction = (a: Pt, port: Port, b: Pt): Expr => {
    const d = PORT_DIR[port];
    const n = perp(d);
    m.constrain([[b.x, n.x], [a.x, -n.x], [b.y, n.y], [a.y, -n.y]], '=', 0);
    return [[b.x, d.x], [a.x, -d.x], [b.y, d.y], [a.y, -d.y]];
  };

  for (const e of net.edges) {
    const [a, b] = e.nodes;
    const [pa, pb] = e.ports;
    const min = e.lengthLocked ? e.minLength : opts.minEdgeLength;
    let max = e.lengthLocked ? e.maxLength : null;
    let total: Expr;
    if (pa === null && pb === null) {
      continue;
    } else if (pa === null || pb === null || pa === opposite(pb)) {
      // Straight edge, directed by whichever end is assigned.
      total = pa !== null ? direction(pts.get(a)!, pa, pts.get(b)!) : direction(pts.get(b)!, pb!, pts.get(a)!);
    } else {
      const bend = { x: m.continuous(), y: m.continuous() };
      bends.set(e, bend);
      const legA = direction(pts.get(a)!, pa, bend);
      const legB = direction(pts.get(b)!, pb, bend);
      const [fa, fb] = legFactors(e);
      m.constrain(legA, '>=', min * fa);
      m.constrain(legB, '>=', min * fb);
      total = [...legA, ...legB];
      if (max !== null) max = Math.max(max, min * (fa + fb));
    }
    m.constrain(total, '>=', min);
    if (max !== null) m.constrain(total, '<=', Math.max(max, min));
    objective.push(...total);
  }

  // Even spacing along straight degree-2 paths.
  const straightLines = findDeg2Lines([...net.nodes.values()], (v) => (v.isStraightThrough() ? v.edges : []));
  for (const line of straightLines) {
    const s = m.continuous(0);
    objective.push([s, 1]);
    for (let i = 1; i < line.length; i++) {
      const p = pts.get(line[i - 1])!;
      const q = pts.get(line[i])!;
      for (const sign of [1, -1]) {
        m.constrain([[p.x, sign], [q.x, -sign], [s, -1]], '<=', 0);
        m.constrain([[p.y, sign], [q.y, -sign], [s, -1]], '<=', 0);
      }
    }
  }

  m.minimize(objective);
  const result = m.solve({ timeLimit: 20 });
  if (!result.ok) return { ok: false, status: result.status };

  const newPos = new Map<Node, Vec>();
  for (const [v, p] of pts) newPos.set(v, { x: result.value(p.x), y: result.value(p.y) });
  const newBend = new Map<Edge, Vec>();
  for (const [e, p] of bends) newBend.set(e, { x: result.value(p.x), y: result.value(p.y) });

  // The LP is translation invariant per connected component; keep components in place.
  for (const comp of constrainedComponents(net)) {
    let shift: Vec;
    const anchor = opts.anchor;
    if (anchor && 'corner' in anchor) {
      const before = topLeft(comp, (v) => v.pos, (e) => e.bend, anchor.corner);
      const after = topLeft(comp, (v) => newPos.get(v)!, (e) => newBend.get(e) ?? null, anchor.corner);
      shift = { x: before.x - after.x, y: before.y - after.y };
    } else if (anchor && comp.includes(anchor.node)) {
      const p = newPos.get(anchor.node)!;
      shift = { x: anchor.target.x - p.x, y: anchor.target.y - p.y };
    } else {
      const before = centroid(comp.map((v) => v.pos));
      const after = centroid(comp.map((v) => newPos.get(v)!));
      shift = { x: before.x - after.x, y: before.y - after.y };
    }
    for (const v of comp) {
      const p = newPos.get(v)!;
      v.pos = { x: p.x + shift.x, y: p.y + shift.y };
    }
    for (const v of comp) {
      for (const e of v.edges) {
        if (e.nodes[0] !== v) continue;
        const b = newBend.get(e);
        e.bend = b ? { x: b.x + shift.x, y: b.y + shift.y } : null;
      }
    }
  }
  net.layoutDone = true;
  return { ok: true, status: result.status };
}

/**
 * Top-left corner of a component's stations, bend points and label ends. A label end is
 * where the original layout put its label point: text width + label distance from the
 * station in the label's direction.
 */
function topLeft(comp: Node[], pos: (v: Node) => Vec, bend: (e: Edge) => Vec | null, labelDist: number): Vec {
  let x = Infinity;
  let y = Infinity;
  const add = (p: Vec) => {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
  };
  for (const v of comp) {
    const p = pos(v);
    add(p);
    if (v.labelPort !== null) {
      const d = PORT_DIR[v.labelPort];
      const len = v.textWidth + labelDist;
      add({ x: p.x + d.x * len, y: p.y + d.y * len });
    }
    for (const e of v.edges) {
      const b = e.nodes[0] === v ? bend(e) : null;
      if (b) add(b);
    }
  }
  return { x, y };
}

/**
 * Minimum length of each leg of a bent edge, as a fraction of the edge's minimum length;
 * [1, 1] if the edge is not bent.
 */
export function legFactors(e: Edge): [number, number] {
  const [pa, pb] = e.ports;
  if (pa === null || pb === null || pa === opposite(pb)) return [1, 1];
  return [legFactor(e.nodes[0], pa, pb), legFactor(e.nodes[1], pb, pa)];
}

function legFactor(v: Node, port: Port, otherPort: Port): number {
  const bendAngle = portDistance(port, otherPort);
  const freeAround = Math.min(freeRun(v, port, 1), freeRun(v, port, -1));
  return LONG_LEGS.has(`${bendAngle},${freeAround}`) ? BEND_LEG_LONG : BEND_LEG_SHORT;
}

/** 1 + number of consecutive free ports next to p, walking in direction `step`. */
function freeRun(v: Node, p: Port, step: number): number {
  let q = (p + step + 8) % 8;
  let free = 1;
  while (v.slots[q] === null && free < 8) {
    q = (q + step + 8) % 8;
    free++;
  }
  return free;
}

/**
 * Place the separate parts of a network (e.g. an island line) as in the geography, scaled
 * down as much as the layout shrank the largest part. The layout keeps every part where
 * it was, and a fresh import starts at geographic size, so without this the parts end up
 * far apart relative to their own size.
 */
export function arrangeComponents(net: Network): void {
  const comps = components(net);
  if (comps.length < 2) return;
  const size = (ps: Vec[]) => {
    const xs = ps.map((p) => p.x);
    const ys = ps.map((p) => p.y);
    return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  };
  const largest = comps.reduce((a, b) => (b.length > a.length ? b : a));
  const geoSize = size(largest.map((v) => v.geo));
  if (geoSize === 0) return;
  const f = size(largest.map((v) => v.pos)) / geoSize;
  const anchorGeo = centroid(largest.map((v) => v.geo));
  const anchorPos = centroid(largest.map((v) => v.pos));
  for (const comp of comps) {
    if (comp === largest) continue;
    const g = centroid(comp.map((v) => v.geo));
    const target = { x: anchorPos.x + (g.x - anchorGeo.x) * f, y: anchorPos.y + (g.y - anchorGeo.y) * f };
    const c = centroid(comp.map((v) => v.pos));
    const dx = target.x - c.x;
    const dy = target.y - c.y;
    for (const v of comp) {
      v.pos = { x: v.pos.x + dx, y: v.pos.y + dy };
      for (const e of v.edges) if (e.nodes[0] === v && e.bend) e.bend = { x: e.bend.x + dx, y: e.bend.y + dy };
    }
  }
}

/** Connected components of the network (all edges). */
function components(net: Network): Node[][] {
  const seen = new Set<Node>();
  const comps: Node[][] = [];
  for (const start of net.nodes.values()) {
    if (seen.has(start)) continue;
    const comp = [start];
    seen.add(start);
    for (let i = 0; i < comp.length; i++) {
      for (const e of comp[i].edges) {
        const w = e.other(comp[i]);
        if (!seen.has(w)) {
          seen.add(w);
          comp.push(w);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}

/** Connected components of the graph of edges that constrain the layout. */
function constrainedComponents(net: Network): Node[][] {
  const seen = new Set<Node>();
  const comps: Node[][] = [];
  for (const start of net.nodes.values()) {
    if (seen.has(start)) continue;
    const comp: Node[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const v = stack.pop()!;
      comp.push(v);
      for (const e of v.edges) {
        if (e.ports[0] === null && e.ports[1] === null) continue;
        const w = e.other(v);
        if (!seen.has(w)) {
          seen.add(w);
          stack.push(w);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}
