import { Edge, Network, Node } from '../model/network';
import { Port, angleError, angleToPort, opposite, portAngle } from '../model/ports';
import { Expr, LinearModel, Var } from './highs';

export type AssignMethod = 'rounding' | 'matching' | 'ilp';

export interface AssignResult {
  ok: boolean;
  status: string;
}

/** The port a locked station must keep for e, or null if this end is free. */
export function lockedPort(v: Node, e: Edge): Port | null {
  return v.locked ? e.portAt(v) : null;
}

/** Cost per port that keeps a locked end where it is in the per-station methods. */
const LOCK_COST = 1e6;

/**
 * Cost of putting the end of e at v into each port: squared angular deviation from the
 * geographic direction. A locked end costs nothing in its current port and LOCK_COST
 * elsewhere; since the current ports are always a feasible choice, it never moves.
 */
export function edgePortCosts(v: Node, e: Edge): number[] {
  const locked = lockedPort(v, e);
  if (locked !== null) return Array.from({ length: 8 }, (_, p) => (p === locked ? 0 : LOCK_COST));
  const angle = e.geoAngle(v);
  return Array.from({ length: 8 }, (_, p) => angleError(portAngle(p), angle) ** 2);
}

/**
 * Cost of each port for v's label. Horizontal labels are cheapest, vertical ones dearest;
 * stations on the left half of the map prefer West-facing labels, the right half East.
 * Degree ≤ 2 stations decide left/right by their whole line, others by their own position.
 */
export function labelPortCosts(v: Node, midpointX: number): number[] {
  const h = v.weights.labelHor;
  const [w0, w1, w2] = [0.01 * h, 0.02 * h, 0.03 * h];
  const left = v.degree <= 2 ? v.leftLine : v.geo.x <= midpointX;
  return left
    ? [w0 / 2, w1 / 2, w2, w1, w0, w1, w2, w1 / 2]
    : [w0, w1, w2, w1 / 2, w0 / 2, w1 / 2, w2, w1];
}

export function assignPorts(net: Network, method: AssignMethod): AssignResult {
  switch (method) {
    case 'rounding':
      assignByRounding(net);
      return { ok: true, status: 'Rounded' };
    case 'matching':
      assignByMatching(net);
      return { ok: true, status: 'Matched' };
    case 'ilp':
      return assignByIlp(net);
  }
}

/** Each edge end independently takes the port closest to its geographic direction. */
export function assignByRounding(net: Network): void {
  const keep = new Map<Node, (Port | null)[]>();
  for (const v of net.nodes.values()) keep.set(v, v.edges.map((e) => lockedPort(v, e)));
  net.evictAll();
  for (const v of net.nodes.values()) {
    const locked = keep.get(v)!;
    v.edges.forEach((e, i) => locked[i] !== null && v.assign(e, locked[i]!));
    v.edges.forEach((e, i) => locked[i] === null && v.assign(e, angleToPort(e.geoAngle(v))));
    const p = v.firstFreePort();
    if (p !== null) v.assignLabel(p);
  }
}

/** Each station independently solves a min-cost matching of its edges and label to ports. */
export function assignByMatching(net: Network): void {
  const plans = [...net.nodes.values()].map((v) => {
    const rows = v.edges.map((e) => edgePortCosts(v, e));
    const withLabel = v.degree < 8;
    if (withLabel) rows.push(labelPortCosts(v, net.midpointX));
    return { v, cols: minCostAssignment(rows), withLabel };
  });
  net.evictAll();
  for (const { v, cols, withLabel } of plans) {
    if (!cols) continue;
    v.edges.forEach((e, i) => v.assign(e, cols[i]));
    if (withLabel) v.assignLabel(cols[v.degree]);
  }
}

/** Assign each row a distinct column (of 8) minimising total cost; null if rows > 8. */
export function minCostAssignment(costs: number[][]): number[] | null {
  const n = costs.length;
  if (n > 8) return null;
  const FULL = 1 << 8;
  // best[i][mask]: min cost of assigning rows i.. given used columns `mask`
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array(FULL).fill(Infinity));
  best[n].fill(0);
  for (let i = n - 1; i >= 0; i--) {
    for (let mask = 0; mask < FULL; mask++) {
      let b = Infinity;
      for (let p = 0; p < 8; p++) {
        if (mask & (1 << p)) continue;
        const c = costs[i][p] + best[i + 1][mask | (1 << p)];
        if (c < b) b = c;
      }
      best[i][mask] = b;
    }
  }
  const cols: number[] = [];
  let mask = 0;
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < 8; p++) {
      if (mask & (1 << p)) continue;
      if (Math.abs(costs[i][p] + best[i + 1][mask | (1 << p)] - best[i][mask]) < 1e-12) {
        cols.push(p);
        mask |= 1 << p;
        break;
      }
    }
  }
  return cols;
}

/**
 * Global port assignment ILP. Every edge picks one port pair (p at nodes[0], opposite at
 * nodes[1]); every station picks one label port; ports hold at most one thing; locked
 * stations keep their edge ports (their labels stay free). Minimises
 * angular deviation + label preferences + bend penalties at degree-2 stations + label
 * side changes along degree-2 lines.
 */
export function assignByIlp(net: Network): AssignResult {
  const m = new LinearModel();
  const objective: Expr = [];

  // edgeVar.get(e)[p] = 1 iff e uses port p at nodes[0] (and opposite(p) at nodes[1])
  const edgeVar = new Map<Edge, Var[]>();
  for (const e of net.edges) {
    const vars = Array.from({ length: 8 }, () => m.binary());
    edgeVar.set(e, vars);
    m.constrain(vars.map((x) => [x, 1]), '=', 1);
    const [a, b] = e.nodes;
    // Locked stations keep their ports (hard constraint).
    const la = lockedPort(a, e);
    const lb = lockedPort(b, e);
    if (la !== null) m.constrain([[vars[la], 1]], '=', 1);
    else if (lb !== null) m.constrain([[vars[opposite(lb)], 1]], '=', 1);
    const ca = edgePortCosts(a, e);
    const cb = edgePortCosts(b, e);
    for (let p = 0; p < 8; p++) objective.push([vars[p], ca[p] + cb[opposite(p)]]);
  }
  /** Variable for "e uses port p at v". */
  const at = (v: Node, e: Edge, p: Port): Var => edgeVar.get(e)![e.end(v) === 0 ? p : opposite(p)];

  const labelVar = new Map<Node, Var[]>();
  for (const v of net.nodes.values()) {
    if (v.degree < 8) {
      const vars = Array.from({ length: 8 }, () => m.binary());
      labelVar.set(v, vars);
      m.constrain(vars.map((x) => [x, 1]), '=', 1);
      const costs = labelPortCosts(v, net.midpointX);
      for (let p = 0; p < 8; p++) objective.push([vars[p], costs[p]]);
    }
    const label = labelVar.get(v);
    for (let p = 0; p < 8; p++) {
      const used: Expr = v.edges.map((e) => [at(v, e, p), 1]);
      if (label) used.push([label[p], 1]);
      m.constrain(used, '<=', 1);
    }
    // Bend penalty: z >= [e at p] - [f at opposite p] for all p.
    if (v.degree === 2 && v.weights.bend > 0) {
      const z = m.binary();
      objective.push([z, v.weights.bend]);
      const [e, f] = v.edges;
      for (let p = 0; p < 8; p++) m.constrain([[z, 1], [at(v, e, p), -1], [at(v, f, opposite(p)), 1]], '>=', 0);
    }
  }

  addSameSidePenalties(m, objective, net.deg2Lines, (v) => labelVar.get(v));

  m.minimize(objective);
  const result = m.solve({ timeLimit: 60 });
  if (!result.ok) return { ok: false, status: result.status };

  net.evictAll();
  for (const [e, vars] of edgeVar) {
    const p = vars.findIndex((x) => result.value(x) > 0.5);
    if (p >= 0) e.nodes[0].assignBothEnds(e, p, true);
  }
  for (const [v, vars] of labelVar) {
    const p = vars.findIndex((x) => result.value(x) > 0.5);
    if (p >= 0) v.assignLabel(p);
  }
  return { ok: true, status: result.status };
}

/**
 * For consecutive stations a, b on a degree-2 line, pay max(sameSide weights) if their
 * labels use different ports. Endpoints of degree > 2 are not part of the line.
 * `labelVars(v)` gives v's label variable per port (undefined entries: port unavailable).
 */
export function addSameSidePenalties(
  m: LinearModel,
  objective: Expr,
  lines: Node[][],
  labelVars: (v: Node) => (Var | undefined)[] | undefined,
): void {
  for (const raw of lines) {
    const line = raw.filter((v, i) => !((i === 0 || i === raw.length - 1) && v.degree > 2));
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const weight = Math.max(a.weights.labelSameSide, b.weights.labelSameSide);
      const ya = labelVars(a);
      const yb = labelVars(b);
      if (weight <= 0 || !ya || !yb) continue;
      const z = m.binary();
      objective.push([z, weight]);
      for (let p = 0; p < 8; p++) {
        if (ya[p] === undefined) continue;
        const expr: Expr = [[z, 1], [ya[p]!, -1]];
        if (yb[p] !== undefined) expr.push([yb[p]!, 1]);
        m.constrain(expr, '>=', 0);
      }
    }
  }
}
