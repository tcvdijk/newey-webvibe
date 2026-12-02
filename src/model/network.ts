import { Vec, centroid, dist } from '../geometry';
import { Port, angleOf, opposite } from './ports';

/** Marker stored in a port slot that is occupied by the station's label. */
export const LABEL = 'label' as const;
export type Slot = Edge | typeof LABEL | null;

/** Objective weights for the port assignment, stored per station so groups can override them. */
export interface Weights {
  /** Penalty for a bend at a degree-2 station. */
  bend: number;
  /** Preference for horizontal labels (and labels on the "outside" of the map). */
  labelHor: number;
  /** Penalty for consecutive stations on a line having labels on different sides. */
  labelSameSide: number;
}

export const DEFAULT_WEIGHTS: Weights = { bend: 0, labelHor: 10, labelSameSide: 10 };
export const DEFAULT_MIN_EDGE_LENGTH = 100;

/** Measures label text in world units; replaced by a canvas-based measurer in the browser. */
let measureText: (text: string) => number = (text) => text.length * 8;
export function setTextMeasurer(fn: (text: string) => number): void {
  measureText = fn;
}

export class Node {
  readonly id: string;
  readonly label: string;
  /** Geographic position (scaled, y = -latitude). */
  geo: Vec;
  /** Schematic position. */
  pos: Vec;
  readonly edges: Edge[] = [];
  readonly slots: Slot[] = new Array<Slot>(8).fill(null);
  labelPort: Port | null = null;
  /** Label drawn horizontally, centred above/below the station (only for ports N and S). */
  labelCentered = false;
  /** Whether this station's line lies on the left half of the map (labels prefer W). */
  leftLine = true;
  weights: Weights = { ...DEFAULT_WEIGHTS };
  private cachedTextWidth: number | null = null;

  constructor(id: string, label: string, geo: Vec, pos: Vec = geo) {
    this.id = id;
    this.label = label;
    this.geo = geo;
    this.pos = pos;
  }

  get degree(): number {
    return this.edges.length;
  }

  get textWidth(): number {
    if (this.cachedTextWidth === null) this.cachedTextWidth = measureText(this.label);
    return this.cachedTextWidth;
  }

  neighbors(): Node[] {
    return this.edges.map((e) => e.other(this));
  }

  /** Whether port p could take edge e (free, held by the label, or already held by e). */
  canTake(p: Port, e: Edge): boolean {
    const s = this.slots[p];
    return s === null || s === LABEL || s === e;
  }

  isFree(p: Port): boolean {
    return this.slots[p] === null;
  }

  freePorts(ignoreLabel = false): Port[] {
    const out: Port[] = [];
    for (let p = 0; p < 8; p++) {
      const s = this.slots[p];
      if (s === null || (ignoreLabel && s === LABEL)) out.push(p);
    }
    return out;
  }

  firstFreePort(except: Port[] = []): Port | null {
    for (let p = 0; p < 8; p++) if (this.slots[p] === null && !except.includes(p)) return p;
    return null;
  }

  /**
   * Assign this end of e to port p. A label in the way is moved to another free port.
   * An edge in the way is evicted if `force`, otherwise the assignment fails.
   */
  assign(e: Edge, p: Port, force = false): boolean {
    const s = this.slots[p];
    if (s instanceof Edge && s !== e) {
      if (!force) return false;
      this.evict(s);
    }
    if (s === LABEL) {
      this.evictLabel();
      const q = this.firstFreePort([p]);
      if (q !== null) this.assignLabel(q);
    }
    const i = e.end(this);
    const old = e.ports[i];
    if (old !== null && this.slots[old] === e) this.slots[old] = null;
    e.ports[i] = p;
    this.slots[p] = e;
    return true;
  }

  /**
   * Assign e to port p here and the opposite port at the other end. Without `force` each
   * end is tried on its own: if one end is blocked by another edge, only the other end
   * turns and the edge gets a bend. This is what lets a dragged line keep bending.
   * Returns whether either end changed.
   */
  assignBothEnds(e: Edge, p: Port, force = false): boolean {
    const w = e.other(this);
    const before = [...e.ports];
    this.assign(e, p, force);
    w.assign(e, opposite(p), force);
    return e.ports[0] !== before[0] || e.ports[1] !== before[1];
  }

  /** Unassign this end of e. */
  evict(e: Edge): void {
    const i = e.end(this);
    const p = e.ports[i];
    if (p !== null && this.slots[p] === e) this.slots[p] = null;
    e.ports[i] = null;
    e.bend = null;
  }

  /** Unassign all edges (except those listed) and the label. */
  evictAll(except: Edge[] = []): void {
    for (const e of this.edges) if (!except.includes(e)) this.evict(e);
    this.evictLabel();
  }

  /** Put the label at port p. Fails if an edge occupies that port. */
  assignLabel(p: Port, centered = false): boolean {
    if (this.slots[p] instanceof Edge) return false;
    this.evictLabel();
    this.labelPort = p;
    this.labelCentered = centered && (p === 2 || p === 6);
    this.slots[p] = LABEL;
    return true;
  }

  /** Label at `p` if free, else keep the current port, else the first free port. */
  placeLabelPreferring(p: Port | null): void {
    if (p !== null && this.slots[p] !== null && this.slots[p] !== LABEL) p = null;
    if (p !== null) {
      this.assignLabel(p);
    } else if (this.labelPort === null) {
      const q = this.firstFreePort();
      if (q !== null) this.assignLabel(q);
    }
  }

  evictLabel(): void {
    if (this.labelPort !== null && this.slots[this.labelPort] === LABEL) this.slots[this.labelPort] = null;
    this.labelPort = null;
    this.labelCentered = false;
  }

  isRightAngle(): boolean {
    if (this.degree !== 2) return false;
    const a = this.edges[0].portAt(this);
    const b = this.edges[1].portAt(this);
    if (a === null || b === null) return false;
    return (a + 2) % 8 === b || (b + 2) % 8 === a;
  }

  /** A degree-2 station whose two edges leave through opposite ports. */
  isStraightThrough(): boolean {
    if (this.degree !== 2) return false;
    const a = this.edges[0].portAt(this);
    const b = this.edges[1].portAt(this);
    return a !== null && b !== null && a === opposite(b);
  }

  /** Turn a 90° corner into two 135° corners by rotating the first edge one port. */
  smoothen(): boolean {
    if (!this.isRightAngle()) return false;
    const [e, f] = this.edges;
    let a = e.portAt(this)!;
    const b = f.portAt(this)!;
    a = (a + 2) % 8 === b ? (a + 7) % 8 : (a + 1) % 8;
    this.assign(e, a);
    this.assign(f, opposite(a));
    return true;
  }
}

export class Edge {
  readonly nodes: [Node, Node];
  /** Port used at each end, or null if that end is unassigned. */
  readonly ports: [Port | null, Port | null] = [null, null];
  /** Bend point computed by the layout when the two ports are not opposite. */
  bend: Vec | null = null;
  /** Colours (hex, no #) of all metro lines running along this edge. */
  colors: string[];
  /** Ids of the metro lines along this edge (parallel to `colors` where known). */
  lineIds: string[];
  /** Whether the edge uses its own length bounds instead of the global minimum ("locked" for file compatibility). */
  lengthLocked = false;
  minLength = DEFAULT_MIN_EDGE_LENGTH;
  maxLength: number | null = null;

  constructor(a: Node, b: Node, colors: string[] = ['000000'], lineIds: string[] = []) {
    this.nodes = [a, b];
    this.colors = colors.length ? colors : ['000000'];
    this.lineIds = lineIds;
  }

  end(v: Node): 0 | 1 {
    if (this.nodes[0] === v) return 0;
    if (this.nodes[1] === v) return 1;
    throw new Error(`Station ${v.id} is not an endpoint of this edge`);
  }

  other(v: Node): Node {
    return this.nodes[1 - this.end(v)];
  }

  portAt(v: Node): Port | null {
    return this.ports[this.end(v)];
  }

  isAssignedAt(v: Node): boolean {
    return this.portAt(v) !== null;
  }

  /** Direction angle (see ports.angleOf) of this edge leaving v, geographically. */
  geoAngle(v: Node): number {
    const w = this.other(v);
    return angleOf({ x: w.geo.x - v.geo.x, y: w.geo.y - v.geo.y });
  }

  /** The drawn polyline from nodes[0] to nodes[1] (through the bend, if any). */
  polyline(): Vec[] {
    const [a, b] = this.nodes;
    return this.bend ? [a.pos, this.bend, b.pos] : [a.pos, b.pos];
  }

  /** Length of the drawn polyline. */
  length(): number {
    const pts = this.polyline();
    let l = 0;
    for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
    return l;
  }

  unlockLength(): void {
    this.lengthLocked = false;
    this.maxLength = null;
  }
}

export class Network {
  name: string;
  readonly nodes = new Map<string, Node>();
  readonly edges: Edge[] = [];
  /** Maximal paths of degree-2 stations, including their (non-degree-2) endpoints. */
  deg2Lines: Node[][] = [];
  /** Mean geographic x-coordinate; labels on the left half prefer to point West. */
  midpointX = 0;
  /** Whether positions come from a computed layout (rather than geography). */
  layoutDone = false;

  constructor(name = 'untitled') {
    this.name = name;
  }

  addNode(id: string, label: string, geo: Vec, pos: Vec = geo): Node {
    if (this.nodes.has(id)) throw new Error(`Duplicate station id ${id}`);
    const v = new Node(id, label, geo, pos);
    this.nodes.set(id, v);
    return v;
  }

  addEdge(aId: string, bId: string, colors?: string[], lineIds?: string[]): Edge {
    const a = this.nodes.get(aId);
    const b = this.nodes.get(bId);
    if (!a || !b) throw new Error(`Edge ${aId}-${bId} refers to an unknown station`);
    const e = new Edge(a, b, colors, lineIds);
    a.edges.push(e);
    b.edges.push(e);
    this.edges.push(e);
    return e;
  }

  node(id: string): Node {
    const v = this.nodes.get(id);
    if (!v) throw new Error(`Unknown station ${id}`);
    return v;
  }

  /** Compute derived structure; call after the topology is complete. */
  finalize(): void {
    this.deg2Lines = findDeg2Lines([...this.nodes.values()], (v) => v.edges);
    const all = [...this.nodes.values()];
    this.midpointX = centroid(all.map((v) => v.geo)).x;
    for (const line of this.deg2Lines) {
      const left = centroid(line.map((v) => v.geo)).x <= this.midpointX;
      for (const v of line) v.leftLine = left;
    }
  }

  /**
   * Move geography and drawing to near the origin if they are far from it. Canvas paths
   * are drawn in single precision, so at coordinates in the tens of millions (projected
   * input such as the NYC example) points snap to a grid several units wide. Only
   * positions relative to each other matter, so this changes nothing else. Networks
   * already near the origin are left alone. Call finalize() afterwards.
   */
  recentre(): void {
    const nodes = [...this.nodes.values()];
    if (!nodes.length) return;
    const FAR = 1e5;
    const far = (vs: Vec[]) => vs.some((p) => Math.abs(p.x) > FAR || Math.abs(p.y) > FAR);
    const min = (vs: Vec[]) => ({ x: Math.min(...vs.map((p) => p.x)), y: Math.min(...vs.map((p) => p.y)) });
    const geo = nodes.map((v) => v.geo);
    if (far(geo)) {
      const o = min(geo);
      for (const v of nodes) v.geo = { x: v.geo.x - o.x, y: v.geo.y - o.y };
    }
    const pos = nodes.map((v) => v.pos);
    if (far(pos)) {
      const o = min(pos);
      for (const v of nodes) v.pos = { x: v.pos.x - o.x, y: v.pos.y - o.y };
      for (const e of this.edges) if (e.bend) e.bend = { x: e.bend.x - o.x, y: e.bend.y - o.y };
    }
  }

  /** Scale geography (and positions) so the shortest edge has the given length. */
  scaleToShortestEdge(target: number): void {
    let shortest = Infinity;
    for (const e of this.edges) {
      const l = dist(e.nodes[0].geo, e.nodes[1].geo);
      if (l > 0) shortest = Math.min(shortest, l);
    }
    if (!isFinite(shortest)) return;
    const f = target / shortest;
    for (const v of this.nodes.values()) {
      v.geo = { x: v.geo.x * f, y: v.geo.y * f };
      v.pos = { x: v.pos.x * f, y: v.pos.y * f };
    }
  }

  /** Stations per line colour, in order of first appearance. */
  lines(): Map<string, Node[]> {
    const out = new Map<string, Node[]>();
    for (const e of this.edges) {
      for (const c of e.colors) {
        let list = out.get(c);
        if (!list) out.set(c, (list = []));
        for (const v of e.nodes) if (!list.includes(v)) list.push(v);
      }
    }
    return out;
  }

  evictAll(): void {
    for (const v of this.nodes.values()) v.evictAll();
  }

  allPortsAssigned(): boolean {
    return this.edges.every((e) => e.ports[0] !== null && e.ports[1] !== null);
  }
}

/**
 * Maximal paths through stations that have exactly two edges (as given by `adj`), each
 * extended with its endpoint stations (degree ≠ 2). Cycles of degree-2 stations are
 * returned once, without repeating the start.
 */
export function findDeg2Lines(nodes: Node[], adj: (v: Node) => Edge[]): Node[][] {
  const inSet = new Set(nodes);
  const isInner = (v: Node) => inSet.has(v) && adj(v).length === 2;
  const seen = new Set<Node>();
  const lines: Node[][] = [];

  const walk = (start: Node, first: Node): Node[] => {
    const out: Node[] = [];
    let prev = start;
    let cur = first;
    while (!seen.has(cur)) {
      out.push(cur);
      if (!isInner(cur)) break;
      seen.add(cur);
      const [e, f] = adj(cur);
      const next = e.other(cur) === prev ? f.other(cur) : e.other(cur);
      prev = cur;
      cur = next;
    }
    return out;
  };

  for (const v of nodes) {
    if (seen.has(v) || !isInner(v)) continue;
    seen.add(v);
    const [e, f] = adj(v);
    const back = walk(v, e.other(v));
    const fwd = walk(v, f.other(v));
    lines.push([...back.reverse(), v, ...fwd]);
  }
  return lines;
}
