import { Rect, Vec, add, boundingRect, normalize, scale, sub } from '../geometry';
import { legFactors } from '../solve/layout';
import { Edge, Network, Node, Weights } from './network';
import { Port, opposite, portDiff, portToward, portsByCloseness } from './ports';

/** World-space size of the on-canvas group buttons. */
export const GROUP_BUTTON_RADIUS = 20;
/** Radius of the 8 small label-direction buttons around the label button. */
export const LABEL_ROSE_RADIUS = 20;
export const LABEL_ROSE_DOT = 6;

export interface GroupButtons {
  move: Vec;
  expand: Vec;
  lock: Vec;
  label: Vec;
  shape: Vec;
  pivots: Vec[];
}

/** A station sitting on the group's boundary, and one of its edges inside the group. */
export interface Pivot {
  node: Node;
  edge: Edge;
}

/**
 * A set of stations with the structure needed by the group interactions. Cheap to build;
 * rebuild whenever the network object changes (e.g. after undo).
 */
export class Group {
  readonly nodes: Node[];
  readonly members: Set<Node>;
  /** Edges with both ends in the group. */
  readonly internalEdges: Edge[] = [];
  /** Internal edges per member. */
  readonly internal = new Map<Node, Edge[]>();
  /** Edges leaving the group, with their endpoint outside the group. */
  readonly connections: { edge: Edge; outside: Node }[] = [];
  /** For each member with a connection outside, each of its internal edges. */
  readonly pivots: Pivot[] = [];

  constructor(net: Network, nodeIds: string[]) {
    this.nodes = nodeIds.map((id) => net.nodes.get(id)).filter((v): v is Node => !!v);
    this.members = new Set(this.nodes);
    for (const v of this.nodes) {
      const inside = v.edges.filter((e) => this.members.has(e.other(v)));
      this.internal.set(v, inside);
      const outside = v.edges.filter((e) => !this.members.has(e.other(v)));
      for (const e of outside) this.connections.push({ edge: e, outside: e.other(v) });
      if (outside.length) for (const e of inside) this.pivots.push({ node: v, edge: e });
      for (const e of inside) if (e.nodes[0] === v) this.internalEdges.push(e);
    }
  }

  get isEmpty(): boolean {
    return this.nodes.length === 0;
  }

  /** The group's internal edges form a single simple path. */
  get isPath(): boolean {
    let ends = 0;
    for (const v of this.nodes) {
      const d = this.internal.get(v)!.length;
      if (d === 0 || d > 2) return false;
      if (d === 1) ends++;
    }
    return ends === 2 && this.isConnected();
  }

  /** The group's internal edges form a single cycle. */
  get isCycle(): boolean {
    return this.nodes.length >= 3 && this.nodes.every((v) => this.internal.get(v)!.length === 2) && this.isConnected();
  }

  private isConnected(): boolean {
    if (this.nodes.length === 0) return true;
    const seen = new Set([this.nodes[0]]);
    const stack = [this.nodes[0]];
    while (stack.length) {
      const v = stack.pop()!;
      for (const e of this.internal.get(v)!) {
        const w = e.other(v);
        if (!seen.has(w)) {
          seen.add(w);
          stack.push(w);
        }
      }
    }
    return seen.size === this.nodes.length;
  }

  get canMove(): boolean {
    return this.connections.length > 0;
  }

  /** Whether the group sits on the left of the map (decides where the expand button goes). */
  get onLeft(): boolean {
    return this.nodes[0]?.leftLine ?? true;
  }

  /** Locked if the majority of its stations are. */
  get isLocked(): boolean {
    return this.nodes.filter((v) => v.locked).length > this.nodes.length / 2;
  }

  get weights(): Weights {
    return { ...(this.nodes[0]?.weights ?? { bend: 0, labelHor: 0, labelSameSide: 0 }) };
  }

  setWeight(key: keyof Weights, value: number): void {
    for (const v of this.nodes) v.weights[key] = value;
  }

  /** Lock all stations, or (if mostly locked) unlock them and drop custom edge lengths. */
  toggleLock(): boolean {
    const unlock = this.isLocked;
    for (const v of this.nodes) v.locked = !unlock;
    if (unlock) for (const e of this.internalEdges) e.unlockLength();
    return !unlock;
  }

  bbox(): Rect {
    return boundingRect(this.nodes.map((v) => v.pos));
  }

  buttons(): GroupButtons {
    const r = this.bbox();
    const cx = (r.minX + r.maxX) / 2;
    const cy = (r.minY + r.maxY) / 2;
    const below = r.maxY + 60;
    return {
      move: { x: cx, y: cy },
      expand: this.onLeft ? { x: r.minX - 60, y: r.minY - 60 } : { x: r.maxX + 60, y: r.minY - 60 },
      lock: { x: cx - 50, y: below },
      label: { x: cx, y: below },
      shape: { x: cx + 50, y: below },
      pivots: this.pivots.map((p) => pivotButton(r, p)),
    };
  }

  /**
   * Rotate the group around pivot i so that its edge points towards `mouse`.
   * Returns the rotation in ports, or 0 if nothing changed.
   */
  pivot(i: number, mouse: Vec): number {
    const { node, edge } = this.pivots[i];
    const current = edge.portAt(node);
    const target = portToward(node.pos, mouse);
    if (current === null || target === current || !node.freePorts(true).includes(target)) return 0;
    this.rotate(portDiff(current, target));
    return portDiff(current, target);
  }

  /** Rotate the ports of all internal edges and labels by `steps` ports. */
  rotate(steps: number): void {
    const conn = new Set(this.connections.map((c) => c.edge));
    const plans = this.nodes.map((v) => ({
      v,
      label: v.labelPort === null ? null : (v.labelPort + steps + 8) % 8,
      edges: v.edges
        .filter((e) => !conn.has(e) && e.portAt(v) !== null)
        .map((e) => ({ e, old: e.portAt(v)!, next: (e.portAt(v)! + steps + 8) % 8 })),
    }));
    for (const { v } of plans) {
      v.locked = true;
      v.evictAll([...conn]);
    }
    for (const { v, edges } of plans) {
      for (const { e, old, next } of edges) if (!v.assign(e, next)) v.assign(e, old);
    }
    for (const { v, label } of plans) v.placeLabelPreferring(label);
  }

  /**
   * Turn all connections towards `mouse` (seen from their outside station), moving the
   * group relative to its surroundings. Only happens once every connection would change.
   */
  move(mouse: Vec): boolean {
    if (!this.canMove) return false;
    const targets = this.connections.map(({ edge, outside }) => {
      const p = portToward(outside.pos, mouse);
      return p === edge.portAt(outside) ? null : p;
    });
    if (targets.some((p) => p === null)) return false;
    let changed = false;
    this.connections.forEach(({ edge, outside }, i) => {
      changed = outside.assignBothEnds(edge, targets[i]!) || changed;
    });
    for (const v of this.nodes) v.locked = true;
    return changed;
  }

  /** Lock the internal edge lengths to `base` length × factor. */
  scaleLengths(base: Map<Edge, number>, factor: number): void {
    for (const e of this.internalEdges) {
      const target = (base.get(e) ?? e.length()) * factor;
      const [fa, fb] = legFactors(e);
      const bent = e.ports[0] !== null && e.ports[1] !== null && e.ports[0] !== opposite(e.ports[1]);
      e.lengthLocked = true;
      // For a bent edge, minLength bounds each leg (scaled by its factor); pick it so the
      // legs' minimum sum is the target.
      e.minLength = bent ? target / (fa + fb) : target;
      e.maxLength = target + 1;
    }
  }

  /** Point all labels in the group to port p (where free). */
  setLabels(p: Port): void {
    for (const v of this.nodes) if (v.isFree(p)) v.assignLabel(p);
  }

  /** Straighten a path group (see `straighten`) or circularise a cycle group. */
  reshape(): boolean {
    if (this.isPath) return this.straighten();
    if (this.isCycle) return this.circularize();
    return false;
  }

  /**
   * Make a path group as straight as possible: take the most common edge direction and,
   * walking outwards from an edge with that direction, give every edge the closest free
   * direction to it.
   */
  straighten(): boolean {
    if (this.internalEdges.some((e) => e.ports[0] === null || e.ports[1] === null)) return false;
    const byDirection = new Map<Port, Edge[]>();
    for (const e of this.internalEdges) {
      const dir = Math.min(e.ports[0]!, e.ports[1]!);
      byDirection.set(dir, [...(byDirection.get(dir) ?? []), e]);
    }
    const [, edges] = [...byDirection].reduce((a, b) => (b[1].length > a[1].length ? b : a));
    const start = edges[0];
    for (const from of start.nodes) {
      const port = start.portAt(from)!;
      let labelPort = from.labelPort;
      if (labelPort === opposite(port)) labelPort = from.firstFreePort([labelPort]);
      let prev = start;
      let v = start.other(from);
      v.locked = true;
      while (this.internal.get(v)!.length >= 2) {
        const next = this.internal.get(v)!.find((e) => e !== prev);
        if (!next) break;
        const w = next.other(v);
        for (const p of portsByCloseness(port)) {
          if (v.canTake(p, next) && w.canTake(opposite(p), next)) {
            v.assignBothEnds(next, p);
            break;
          }
        }
        v.placeLabelPreferring(labelPort);
        w.placeLabelPreferring(labelPort);
        v.locked = true;
        w.locked = true;
        prev = next;
        v = w;
      }
    }
    return true;
  }

  /** Give a cycle group the port sequence of an octilinear "circle". */
  circularize(): boolean {
    let bottom = this.nodes[0];
    for (const v of this.nodes) {
      if (v.pos.y > bottom.pos.y || (v.pos.y === bottom.pos.y && v.pos.x < bottom.pos.x)) bottom = v;
    }
    const sequence = circleSequence(this.nodes.length);
    let v = bottom;
    // start with the edge pointing most nearly East
    let e = this.internal
      .get(v)!
      .reduce((a, b) => (Math.abs(portDiff(4, b.portAt(v) ?? 0)) < Math.abs(portDiff(4, a.portAt(v) ?? 0)) ? b : a));
    for (const port of sequence) {
      v.assignBothEnds(e, port);
      v = e.other(v);
      const [f, g] = this.internal.get(v)!;
      e = f === e ? g : f;
    }
    return true;
  }
}

/**
 * Ports to use, in order, walking counter-clockwise around a cycle of n stations from its
 * bottom-left station, so that the cycle looks like a circle.
 */
export function circleSequence(n: number): Port[] {
  const base = [
    [4, 1, 7],
    [4, 6, 0, 2],
    [4, 5, 7, 1, 3],
    [4, 5, 7, 0, 1, 3],
    [4, 5, 6, 7, 1, 2, 3],
    [4, 5, 6, 7, 0, 1, 2, 3],
  ];
  if (n <= 8) return base[Math.max(n, 3) - 3];
  const seq = [...base[5]];
  // Beyond 8 stations, repeat directions in this order (opposite sides alternately).
  const order = [4, 0, 6, 2, 5, 1, 7, 3];
  for (let i = 0; seq.length < n; i++) {
    const p = order[i % order.length];
    seq.splice(seq.indexOf(p), 0, p);
  }
  return seq;
}

/** Button position beyond the group's box, along the pivot edge. */
function pivotButton(r: Rect, { node, edge }: Pivot): Vec {
  const d = normalize(sub(edge.other(node).pos, node.pos));
  const box = { minX: r.minX - 1, minY: r.minY - 1, maxX: r.maxX + 1, maxY: r.maxY + 1 };
  // distance along d at which the ray from the node leaves the box
  let t = Infinity;
  if (d.x > 1e-9) t = Math.min(t, (box.maxX - node.pos.x) / d.x);
  if (d.x < -1e-9) t = Math.min(t, (box.minX - node.pos.x) / d.x);
  if (d.y > 1e-9) t = Math.min(t, (box.maxY - node.pos.y) / d.y);
  if (d.y < -1e-9) t = Math.min(t, (box.minY - node.pos.y) / d.y);
  if (!isFinite(t)) t = 0;
  return add(node.pos, scale(d, t + 150));
}
