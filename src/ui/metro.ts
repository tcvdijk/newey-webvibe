import { Vec, add, dist, dot, normalize, scale, sub } from '../geometry';
import { Edge, Network, Node } from '../model/network';
import { PORT_DIR } from '../model/ports';

/**
 * Geometry of the metro-map drawing style: every line along an edge is its own stroke,
 * offset sideways from the edge's centre path, in an order that is kept consistent along
 * shared track. Where lines turn (at stations and bend points) the bundle follows
 * concentric circular arcs. Pure geometry: drawing happens in render.ts.
 */

export const METRO_LINE_WIDTH = 6;
/** Distance between the centres of neighbouring parallel lines. */
export const METRO_LINE_SPACING = 8;
/** Extra radius of a station marker beyond the outermost line centre. */
export const METRO_MARKER_PAD = METRO_LINE_WIDTH / 2 + 3;

/** Same shape as the plain style: a straight stub out of the port, then a cubic Bézier. */
const STUB = 20;
const CONTROL = 60;
/** Preferred radius of the bundle's centre line where it turns. */
const TURN_RADIUS = 34;
/** Smallest radius of the innermost line of a turning bundle (when the edges are long enough). */
const MIN_INNER_RADIUS = 14;
/** At most this fraction of an edge's length is used by the turn at each of its ends. */
const TURN_SHARE = 0.45;
const ARC_STEP = Math.PI / 32;

export interface MetroLine {
  color: string;
  pts: Vec[];
}

/** A rounded bar: a capsule whose cap centres are `halfLength` from `center` along `axis`. */
export interface StationMarker {
  node: Node;
  center: Vec;
  axis: Vec;
  halfLength: number;
  radius: number;
}

export interface MetroGeometry {
  lines: MetroLine[];
  markers: StationMarker[];
}

const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x;
/** Right of the direction of travel, on a y-down screen. */
const right = (t: Vec): Vec => ({ x: -t.y, y: t.x });

/** Direction in which e leaves v: its port, or straight at the other station if unassigned. */
function dirAt(v: Node, e: Edge): Vec {
  const p = e.portAt(v);
  return p !== null ? PORT_DIR[p] : normalize(sub(e.other(v).pos, v.pos));
}

/** Signed turn (positive = right) when arriving at x along e and leaving along f. */
function turn(x: Node, e: Edge, f: Edge): number {
  const din = scale(dirAt(x, e), -1);
  const dout = dirAt(x, f);
  return Math.atan2(cross(din, dout), dot(din, dout));
}

function straightest(x: Node, e: Edge, fs: Edge[]): Edge {
  return fs.reduce((best, f) => (Math.abs(turn(x, e, f)) < Math.abs(turn(x, e, best)) ? f : best));
}

export const edgeLines = (e: Edge): string[] => [...new Set(e.colors)];

/**
 * Compare lines A and B on e, travelling along e into `to`: follow both until they part;
 * the one that turns further right there belongs on the right. 0 if they never part.
 */
function compareAhead(e: Edge, to: Node, A: string, B: string): number {
  let prev = e;
  let cur = to;
  const seen = new Set<Edge>([e]);
  while (true) {
    const na = cur.edges.filter((f) => f !== prev && f.colors.includes(A));
    const nb = cur.edges.filter((f) => f !== prev && f.colors.includes(B));
    if (!na.length || !nb.length) return 0;
    const common = na.filter((f) => nb.includes(f));
    if (common.length) {
      const f = straightest(cur, prev, common);
      if (seen.has(f)) return 0; // a loop shared by both lines
      seen.add(f);
      prev = f;
      cur = f.other(cur);
      continue;
    }
    return Math.sign(turn(cur, prev, straightest(cur, prev, na)) - turn(cur, prev, straightest(cur, prev, nb)));
  }
}

/**
 * Lines of every edge, ordered from left to right when travelling from nodes[0] to
 * nodes[1]. Lines that run together keep their relative order until they part.
 */
export function orderLines(net: Network): Map<Edge, string[]> {
  const out = new Map<Edge, string[]>();
  for (const e of net.edges) {
    const [a, b] = e.nodes;
    out.set(
      e,
      edgeLines(e).sort((A, B) => compareAhead(e, b, A, B) || -compareAhead(e, a, A, B) || (A < B ? -1 : 1)),
    );
  }
  return out;
}

/** Round the corners of a polyline with circular arcs of (at most) radius r. */
function roundCorners(pts: Vec[], r: number): Vec[] {
  const out: Vec[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const a = normalize(sub(pts[i - 1], p));
    const b = normalize(sub(pts[i + 1], p));
    const phi = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    if (phi > Math.PI - 0.01 || phi < 0.01) {
      out.push(p);
      continue;
    }
    const room = Math.min(dist(pts[i - 1], p), dist(pts[i + 1], p)) / 2;
    const t = Math.min(r / Math.tan(phi / 2), room);
    out.push(...arc(add(p, scale(a, t)), add(p, scale(b, t)), p, a, b, t, phi));
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Arc tangent to the rays from corner m along a and along b, touching them at distance t
 * from m (phi is the angle between a and b), from the touch point on a to the one on b.
 */
function arc(from: Vec, to: Vec, m: Vec, a: Vec, b: Vec, t: number, phi: number): Vec[] {
  const r = t * Math.tan(phi / 2);
  const c = add(m, scale(normalize(add(a, b)), r / Math.sin(phi / 2)));
  const a0 = Math.atan2(from.y - c.y, from.x - c.x);
  let sweep = Math.atan2(to.y - c.y, to.x - c.x) - a0;
  if (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < -Math.PI) sweep += 2 * Math.PI;
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP));
  const pts: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const ang = a0 + (sweep * i) / n;
    pts.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
  }
  return pts;
}

/** Centre path of an edge as a dense polyline from nodes[0] to nodes[1]. */
function centrePath(e: Edge, turnRadius: number): Vec[] {
  const [a, b] = e.nodes;
  const da = dirAt(a, e);
  const db = dirAt(b, e);
  const sa = add(a.pos, scale(da, STUB));
  const sb = add(b.pos, scale(db, STUB));
  if (e.bend) return roundCorners([a.pos, sa, e.bend, sb, b.pos], turnRadius);
  // Keep the control points from passing each other on short edges: the curve would
  // double back on itself, which a single stroke hides but parallel offsets do not.
  const c = Math.min(CONTROL - STUB, 0.4 * dist(sa, sb));
  const ca = add(sa, scale(da, c));
  const cb = add(sb, scale(db, c));
  const pts = [a.pos];
  const N = 24;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    pts.push({
      x: u * u * u * sa.x + 3 * u * u * t * ca.x + 3 * u * t * t * cb.x + t * t * t * sb.x,
      y: u * u * u * sa.y + 3 * u * u * t * ca.y + 3 * u * t * t * cb.y + t * t * t * sb.y,
    });
  }
  pts.push(b.pos);
  return pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 1e-6);
}

/** A cubic Bézier sampled at an even number of steps (so its middle is a sample). */
function sCurve(p0: Vec, c0: Vec, c1: Vec, p1: Vec): Vec[] {
  const N = 12;
  const pts: Vec[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    pts.push({
      x: u * u * u * p0.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * p1.x,
      y: u * u * u * p0.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * p1.y,
    });
  }
  return pts;
}

function pathLength(pts: Vec[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
}

/** Offset a polyline sideways (positive = right of travel), with mitred vertices. */
function offsetPolyline(pts: Vec[], off: number): Vec[] {
  if (off === 0) return [...pts];
  return pts.map((p, i) => {
    const nPrev = i > 0 ? right(normalize(sub(p, pts[i - 1]))) : null;
    const nNext = i < pts.length - 1 ? right(normalize(sub(pts[i + 1], p))) : null;
    let n: Vec;
    if (nPrev && nNext) {
      const m = normalize(add(nPrev, nNext));
      n = scale(m, 1 / Math.max(dot(m, nPrev), 0.35));
    } else n = (nPrev ?? nNext)!;
    return add(p, scale(n, off));
  });
}

/** The part of a polyline from arc length s onwards. */
function cutStart(pts: Vec[], s: number): Vec[] {
  if (s <= 0) return pts;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (acc + l >= s) {
      const p = add(pts[i - 1], scale(sub(pts[i], pts[i - 1]), (s - acc) / l));
      return [p, ...pts.slice(i)];
    }
    acc += l;
  }
  return [pts[pts.length - 1]];
}

const cutEnd = (pts: Vec[], s: number): Vec[] => cutStart([...pts].reverse(), s).reverse();

function intersect(p: Vec, d: Vec, q: Vec, r: Vec): Vec | null {
  const den = cross(d, r);
  if (Math.abs(den) < 1e-9) return null;
  return add(p, scale(d, cross(sub(q, p), r) / den));
}

/** How a line's stroke along an edge ends at one of its stations. */
interface Joint {
  /** Cut this much off the offset path at that end (negative: extend it straight). */
  cut: number;
  /** Points from the cut outwards, ending where the line meets its continuation. */
  tail: Vec[];
  /** Where the line passes (or ends at) the station. */
  marker: Vec;
}

export function metroGeometry(net: Network): MetroGeometry {
  const orders = orderLines(net);
  const halfWidth = (e: Edge) => ((orders.get(e)!.length - 1) / 2) * METRO_LINE_SPACING;
  const turnRadius = (w: number) => Math.max(TURN_RADIUS, w + MIN_INNER_RADIUS);
  const centre = new Map<Edge, Vec[]>();
  const length = new Map<Edge, number>();
  for (const e of net.edges) {
    const path = centrePath(e, turnRadius(halfWidth(e)));
    centre.set(e, path);
    length.set(e, pathLength(path));
  }

  /** Offset of line c from the centre of e: positive is right of travel from nodes[0]. */
  const offsetOf = (e: Edge, c: string) => {
    const order = orders.get(e)!;
    return (order.indexOf(c) - (order.length - 1) / 2) * METRO_LINE_SPACING;
  };
  /** Where line c of e starts at station x. */
  const base = (x: Node, e: Edge, c: string): Vec => {
    const t = x === e.nodes[0] ? dirAt(x, e) : scale(dirAt(x, e), -1);
    return add(x.pos, scale(right(t), offsetOf(e, c)));
  };

  const joints = new Map<string, Joint>();
  const key = (x: Node, e: Edge, c: string) => `${x.id}\u0000${net.edges.indexOf(e)}\u0000${c}`;

  for (const x of net.nodes.values()) {
    const colors = new Set(x.edges.flatMap(edgeLines));
    for (const c of colors) {
      const ends = x.edges.filter((e) => e.colors.includes(c));
      // Pair up the ends of line c at x, straightest continuation first.
      const pairs: [Edge, Edge, number][] = [];
      for (let i = 0; i < ends.length; i++) {
        for (let j = i + 1; j < ends.length; j++) pairs.push([ends[i], ends[j], Math.abs(turn(x, ends[i], ends[j]))]);
      }
      pairs.sort((p, q) => p[2] - q[2]);
      const paired = new Set<Edge>();
      for (const [e, f] of pairs) {
        if (paired.has(e) || paired.has(f)) continue;
        paired.add(e);
        paired.add(f);
        const [je, jf] = joinPair(x, e, f, c);
        joints.set(key(x, e, c), je);
        joints.set(key(x, f, c), jf);
      }
      for (const e of ends) {
        if (paired.has(e)) continue;
        const p = base(x, e, c);
        joints.set(key(x, e, c), { cut: 0, tail: [p], marker: p });
      }
    }
  }

  function joinPair(x: Node, e: Edge, f: Edge, c: string): [Joint, Joint] {
    const be = base(x, e, c);
    const bf = base(x, f, c);
    const te = dirAt(x, e);
    const tf = dirAt(x, f);
    const cosPhi = dot(te, tf);
    const m = cosPhi > -0.995 && cosPhi < 0.995 ? intersect(be, te, bf, tf) : null;
    if (!m) {
      // Straight through (or a hairpin). Where the bundle changes (lines join or leave),
      // the line's offset changes too: shift over gently along both stubs.
      const mid = scale(add(be, bf), 0.5);
      if (dist(be, bf) < 0.5 || cosPhi > 0) {
        return [
          { cut: 0, tail: [be, mid], marker: mid },
          { cut: 0, tail: [bf, mid], marker: mid },
        ];
      }
      const d = Math.min(STUB, Math.min(length.get(e)!, length.get(f)!) * TURN_SHARE);
      const pe = add(be, scale(te, d));
      const pf = add(bf, scale(tf, d));
      const s = sCurve(pe, add(be, scale(te, d * 0.4)), add(bf, scale(tf, d * 0.4)), pf);
      const half = (s.length - 1) / 2;
      return [
        { cut: d, tail: s.slice(0, half + 1), marker: s[half] },
        { cut: d, tail: s.slice(half).reverse(), marker: s[half] },
      ];
    }
    const phi = Math.acos(cosPhi);
    const bis = normalize(add(te, tf));
    // All lines of the bundle turn around one centre, so their arcs are concentric.
    const r0 = turnRadius(Math.max(halfWidth(e), halfWidth(f)));
    const c0 = add(x.pos, scale(bis, r0 / Math.sin(phi / 2)));
    let r = (Math.abs(cross(te, sub(c0, be))) + Math.abs(cross(tf, sub(c0, bf)))) / 2;
    let t = r / Math.tan(phi / 2);
    const room = Math.min(length.get(e)!, length.get(f)!) * TURN_SHARE;
    if (t > room) {
      t = room;
      r = t * Math.tan(phi / 2);
    }
    const pts = arc(add(m, scale(te, t)), add(m, scale(tf, t)), m, te, tf, t, phi);
    const half = Math.floor(pts.length / 2);
    const mid = pts.length % 2 ? pts[half] : scale(add(pts[half - 1], pts[half]), 0.5);
    const first = [...pts.slice(0, half), mid];
    const second = [mid, ...pts.slice(pts.length % 2 ? half + 1 : half)].reverse();
    // Distance from the line's start at x to where the arc begins, along each edge.
    return [
      { cut: dot(sub(first[0], be), te), tail: first, marker: mid },
      { cut: dot(sub(second[0], bf), tf), tail: second, marker: mid },
    ];
  }

  const lines: MetroLine[] = [];
  for (const e of net.edges) {
    const [a, b] = e.nodes;
    for (const c of orders.get(e)!) {
      let pts = offsetPolyline(centre.get(e)!, offsetOf(e, c));
      const ja = joints.get(key(a, e, c))!;
      const jb = joints.get(key(b, e, c))!;
      if (ja.cut + jb.cut < pathLength(pts)) {
        pts = cutEnd(cutStart(pts, Math.max(ja.cut, 0)), Math.max(jb.cut, 0));
      } else {
        pts = [pts[0], pts[pts.length - 1]];
      }
      lines.push({ color: c, pts: [...[...ja.tail].reverse(), ...pts, ...jb.tail] });
    }
  }

  const markers: StationMarker[] = [];
  for (const v of net.nodes.values()) {
    const pts: Vec[] = [];
    for (const e of v.edges) {
      for (const c of orders.get(e)!) {
        const p = joints.get(key(v, e, c))!.marker;
        if (!pts.some((q) => dist(p, q) < 0.5)) pts.push(p);
      }
    }
    markers.push(capsuleAround(v, pts.length ? pts : [v.pos]));
  }
  return { lines, markers };
}

/** The narrowest capsule (axis a multiple of 22.5°) around the points where lines pass a station. */
function capsuleAround(node: Node, pts: Vec[]): StationMarker {
  let best: { a: Vec; lo: number; hi: number; plo: number; phi: number } | null = null;
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 8;
    const a = { x: Math.cos(ang), y: Math.sin(ang) };
    const n = right(a);
    const as = pts.map((p) => dot(p, a));
    const ns = pts.map((p) => dot(p, n));
    const cand = { a, lo: Math.min(...as), hi: Math.max(...as), plo: Math.min(...ns), phi: Math.max(...ns) };
    if (!best) {
      best = cand;
      continue;
    }
    const w = cand.phi - cand.plo;
    const bw = best.phi - best.plo;
    if (w < bw - 1e-6 || (w < bw + 1e-6 && cand.hi - cand.lo < best.hi - best.lo)) best = cand;
  }
  const { a, lo, hi, plo, phi } = best!;
  const n = right(a);
  const center = add(scale(a, (lo + hi) / 2), scale(n, (plo + phi) / 2));
  return { node, center, axis: a, halfLength: (hi - lo) / 2, radius: (phi - plo) / 2 + METRO_MARKER_PAD };
}
