import { Vec, dist } from '../geometry';
import { Edge, Node } from './network';
import { opposite, portToward } from './ports';

/** The minimum length currently in force for an edge. */
export function effectiveMinLength(e: Edge, globalMin: number): number {
  return e.lengthLocked ? e.minLength : globalMin;
}

/**
 * Straighten the degree-2 chain that starts at `start` with edge `e`: every edge along it
 * gets the direction e has at `start`. Labels along the chain move to the side of `start`'s
 * label where possible. Stops at the first station of degree ≠ 2 (whose other edges are
 * never evicted).
 */
export function straightenFrom(start: Node, e: Edge): boolean {
  const port = e.portAt(start);
  if (port === null) return false;
  let labelPort = start.labelPort;
  if (labelPort === opposite(port)) labelPort = start.firstFreePort([labelPort]);

  let v = start;
  let edge = e;
  const visited = new Set([start]);
  for (;;) {
    const w = edge.other(v);
    const interior = w.degree === 2;
    if (!interior && !w.canTake(opposite(port), edge)) break;
    v.assign(edge, port, true);
    w.assign(edge, opposite(port), interior);
    w.placeLabelPreferring(labelPort);
    if (!interior || visited.has(w)) break;
    visited.add(w);
    edge = w.edges[0] === edge ? w.edges[1] : w.edges[0];
    v = w;
  }
  return true;
}

export interface ChainDrag {
  changed: boolean;
  /** Stations along the dragged chains (highlighted while dragging). */
  affected: Node[];
  /** The station where the chain was bent towards the mouse, if any. */
  pivot: Node | null;
  /** Chain steps walked, summed over the dragged station's edges. */
  steps: number;
}

/**
 * Dragging a station pulls the degree-2 chains through it towards the mouse. The further
 * the mouse is from the station (in units of half the minimum edge length), the further
 * along each chain the bend happens: the station `depth` steps away (or the chain's end,
 * if closer) turns its edge towards the mouse. All stations passed are locked.
 */
export function dragChain(dragged: Node, mouse: Vec, globalMin: number): ChainDrag {
  const result: ChainDrag = { changed: false, affected: [], pivot: null, steps: 0 };
  const d = dist(dragged.pos, mouse);
  for (const first of dragged.edges) {
    const depth = Math.floor((2 * d) / Math.max(effectiveMinLength(first, globalMin), 1));
    let bendAt = depth - 1;
    let v = dragged;
    let e = first;
    for (let i = 0; i < depth; i++) {
      result.steps++;
      if (!result.affected.includes(v)) result.affected.push(v);
      v.locked = true;
      const w = e.other(v);
      if (w.degree !== 2) bendAt = i;
      if (i === bendAt) {
        const target = portToward(w.pos, mouse);
        if (target !== e.portAt(w) && w.assignBothEnds(e, target)) {
          result.changed = true;
          result.pivot = w;
        }
      }
      v = w;
      if (v.degree !== 2 || v === dragged) break;
      e = v.edges[0] === e ? v.edges[1] : v.edges[0];
    }
  }
  return result;
}

/** Move v's label to the free port closest to the mouse. */
export function dragLabel(v: Node, mouse: Vec): boolean {
  const p = portToward(v.pos, mouse);
  if (p === v.labelPort || !v.isFree(p)) return false;
  return v.assignLabel(p);
}

/** Change an edge's minimum length by `delta`, locking its length. */
export function adjustMinLength(e: Edge, delta: number, globalMin: number): void {
  if (!e.lengthLocked) {
    e.lengthLocked = true;
    e.minLength = globalMin;
    e.maxLength = null;
  }
  e.minLength = Math.max(10, e.minLength + delta);
  if (e.maxLength !== null && e.maxLength < e.minLength) e.maxLength = e.minLength;
}
