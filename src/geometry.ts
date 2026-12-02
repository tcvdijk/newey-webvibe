// Small 2D geometry toolkit. World coordinates have y pointing down (screen convention);
// geographic input is converted with y = -latitude so "north" is up.

export interface Vec {
  x: number;
  y: number;
}

export const vec = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const perp = (a: Vec): Vec => ({ x: -a.y, y: a.x });

export function normalize(a: Vec): Vec {
  const l = len(a);
  return l === 0 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function centroid(points: Vec[]): Vec {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  const n = Math.max(points.length, 1);
  return { x: x / n, y: y / n };
}

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundingRect(points: Iterable<Vec>): Rect {
  const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    if (p.x < r.minX) r.minX = p.x;
    if (p.y < r.minY) r.minY = p.y;
    if (p.x > r.maxX) r.maxX = p.x;
    if (p.y > r.maxY) r.maxY = p.y;
  }
  return r;
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

/** Distance from point p to the segment a-b. */
export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return dist(p, add(a, scale(ab, t)));
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function projectOnto(poly: Vec[], axis: Vec): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    const d = dot(p, axis);
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

function separatingAxes(poly: Vec[]): Vec[] {
  const axes: Vec[] = [];
  const n = poly.length === 2 ? 1 : poly.length;
  for (let i = 0; i < n; i++) {
    const edge = sub(poly[(i + 1) % poly.length], poly[i]);
    axes.push(perp(edge));
  }
  if (poly.length === 2) axes.push(sub(poly[1], poly[0]));
  return axes;
}

/**
 * Separating-axis test for two convex polygons (a 2-point polygon is a segment).
 * Shapes that merely touch (overlap less than `eps`) do not count as intersecting.
 */
export function convexIntersects(a: Vec[], b: Vec[], eps = 1e-6): boolean {
  for (const axis of [...separatingAxes(a), ...separatingAxes(b)]) {
    const l = len(axis);
    if (l === 0) continue;
    const unit = scale(axis, 1 / l);
    const [aLo, aHi] = projectOnto(a, unit);
    const [bLo, bHi] = projectOnto(b, unit);
    if (aHi <= bLo + eps || bHi <= aLo + eps) return false;
  }
  return true;
}
