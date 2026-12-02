import { Rect, Vec, boundingRect, convexIntersects, rectsOverlap } from '../geometry';
import { LabelBox, currentLabelBox, labelBox } from '../model/labels';
import { Network, Node } from '../model/network';
import { Port } from '../model/ports';
import { Expr, LinearModel, Var } from './highs';
import { addSameSidePenalties, labelPortCosts } from './portAssignment';

/** Cost of a label overlapping an edge or another label; large, but not a hard constraint. */
const OVERLAP_PENALTY = 1000;
/** Cost of moving a label away from its current port (global repair only). */
const MOVE_PENALTY = 1;

export interface OverlapResult {
  ok: boolean;
  status: string;
  /** Overlaps remaining after the repair (or before, if it failed). */
  remaining: number;
}

interface Candidate {
  node: Node;
  port: Port;
  box: LabelBox;
  bbox: Rect;
  v: Var;
}

/**
 * Re-choose label ports to remove overlaps between labels and edges and between labels.
 * Each label may stay put or move to any free port of its station.
 *
 * With `scope` (a group), only those stations' labels move; all other labels are fixed
 * obstacles. Without it, all labels may move, paying a small cost for each that does.
 * Overlaps are penalised rather than forbidden, so the result is always the best effort.
 */
export function fixLabelOverlaps(net: Network, labelDist: number, scope?: Node[]): OverlapResult {
  const movable = scope ?? [...net.nodes.values()].filter((v) => v.label !== '');
  const movableSet = new Set(movable);
  const segments = edgeSegments(net);
  const m = new LinearModel();
  const objective: Expr = [];
  const candidates: Candidate[] = [];
  const varsByNode = new Map<Node, (Var | undefined)[]>();

  const fixed: { box: LabelBox; bbox: Rect }[] = [];
  for (const v of net.nodes.values()) {
    if (movableSet.has(v)) continue;
    const box = currentLabelBox(v, labelDist);
    if (box) fixed.push({ box, bbox: boundingRect(box.corners) });
  }

  for (const v of movable) {
    if (v.label === '') continue;
    const ports = v.freePorts();
    if (v.labelPort !== null) ports.push(v.labelPort);
    if (ports.length === 0) continue;
    const costs = labelPortCosts(v, net.midpointX);
    const vars: (Var | undefined)[] = new Array(8).fill(undefined);
    for (const p of ports) {
      const centered = p === v.labelPort && v.labelCentered;
      const box = labelBox(v, p, centered, labelDist);
      const bbox = boundingRect(box.corners);
      const x = m.binary();
      vars[p] = x;
      candidates.push({ node: v, port: p, box, bbox, v: x });
      let cost = costs[p];
      if (!scope && v.labelPort !== null && p !== v.labelPort) cost += MOVE_PENALTY;
      if (segments.some((s) => rectsOverlap(bbox, s.bbox) && convexIntersects(box.corners, s.pts))) {
        cost += OVERLAP_PENALTY;
      }
      for (const f of fixed) {
        if (rectsOverlap(bbox, f.bbox) && convexIntersects(box.corners, f.box.corners)) cost += OVERLAP_PENALTY;
      }
      objective.push([x, cost]);
    }
    varsByNode.set(v, vars);
    m.constrain(
      vars.filter((x): x is Var => x !== undefined).map((x) => [x, 1]),
      '=',
      1,
    );
  }

  // Pairwise label conflicts: z >= x_a + x_b - 1.
  for (const [a, b] of overlappingPairs(candidates)) {
    if (a.node === b.node) continue;
    const z = m.binary();
    objective.push([z, OVERLAP_PENALTY]);
    m.constrain([[z, 1], [a.v, -1], [b.v, -1]], '>=', -1);
  }

  const lines = scope ? groupLines(net, movableSet) : net.deg2Lines;
  addSameSidePenalties(m, objective, lines, (v) => varsByNode.get(v));

  m.minimize(objective);
  const result = m.solve({ timeLimit: 60 });
  if (!result.ok) return { ok: false, status: result.status, remaining: countOverlaps(net, labelDist) };

  for (const c of candidates) {
    if (result.value(c.v) > 0.5 && c.port !== c.node.labelPort) c.node.assignLabel(c.port);
  }
  return { ok: true, status: result.status, remaining: countOverlaps(net, labelDist) };
}

/** Degree-2 lines restricted to the given stations. */
function groupLines(net: Network, members: Set<Node>): Node[][] {
  const out: Node[][] = [];
  for (const line of net.deg2Lines) {
    let run: Node[] = [];
    for (const v of line) {
      if (members.has(v)) run.push(v);
      else {
        if (run.length > 1) out.push(run);
        run = [];
      }
    }
    if (run.length > 1) out.push(run);
  }
  return out;
}

interface Segment {
  pts: Vec[];
  bbox: Rect;
}

function edgeSegments(net: Network): Segment[] {
  const out: Segment[] = [];
  for (const e of net.edges) {
    const poly = e.polyline();
    for (let i = 1; i < poly.length; i++) {
      const pts = [poly[i - 1], poly[i]];
      out.push({ pts, bbox: boundingRect(pts) });
    }
  }
  return out;
}

/** Pairs of items whose shapes intersect, found via a uniform grid on bounding boxes. */
function overlappingPairs<T extends { bbox: Rect; box: LabelBox }>(items: T[]): [T, T][] {
  const cell = 150;
  const grid = new Map<string, number[]>();
  items.forEach((it, i) => {
    for (let gx = Math.floor(it.bbox.minX / cell); gx <= Math.floor(it.bbox.maxX / cell); gx++) {
      for (let gy = Math.floor(it.bbox.minY / cell); gy <= Math.floor(it.bbox.maxY / cell); gy++) {
        const key = `${gx},${gy}`;
        let list = grid.get(key);
        if (!list) grid.set(key, (list = []));
        list.push(i);
      }
    }
  });
  const seen = new Set<number>();
  const out: [T, T][] = [];
  const n = items.length;
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const key = a < b ? a * n + b : b * n + a;
        if (seen.has(key)) continue;
        seen.add(key);
        const A = items[a];
        const B = items[b];
        if (rectsOverlap(A.bbox, B.bbox) && convexIntersects(A.box.corners, B.box.corners)) out.push([A, B]);
      }
    }
  }
  return out;
}

/** Number of label–label and label–edge overlaps in the current drawing. */
export function countOverlaps(net: Network, labelDist: number): number {
  const items: { node: Node; box: LabelBox; bbox: Rect }[] = [];
  for (const v of net.nodes.values()) {
    const box = currentLabelBox(v, labelDist);
    if (box) items.push({ node: v, box, bbox: boundingRect(box.corners) });
  }
  const segments = edgeSegments(net);
  let count = overlappingPairs(items).length;
  for (const it of items) {
    if (segments.some((s) => rectsOverlap(it.bbox, s.bbox) && convexIntersects(it.box.corners, s.pts))) count++;
  }
  return count;
}
