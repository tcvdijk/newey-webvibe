import { describe, expect, it } from 'vitest';
import { straightenFrom } from '../src/model/edits';
import { Group, circleSequence } from '../src/model/group';
import { LABEL, Network } from '../src/model/network';
import { opposite, portDiff, portToward, portsByCloseness } from '../src/model/ports';
import { minCostAssignment } from '../src/solve/portAssignment';

/** A path a-b-c-d along the x axis, plus a spur b-e going down. */
function sample(): Network {
  const net = new Network('t');
  for (const [id, x, y] of [
    ['a', 0, 0],
    ['b', 100, 0],
    ['c', 200, 0],
    ['d', 300, 0],
    ['e', 100, 100],
  ] as const) {
    net.addNode(id, id.toUpperCase(), { x, y });
  }
  net.addEdge('a', 'b');
  net.addEdge('b', 'c');
  net.addEdge('c', 'd');
  net.addEdge('b', 'e');
  net.finalize();
  return net;
}

describe('ports', () => {
  it('portToward matches the original check_for_closer_port', () => {
    // reference values computed with the Python implementation
    const ref: [number, number, number][] = [
      [-0.731, 0.695, 1],
      [0.528, -0.49, 5],
      [-0.009, -0.101, 6],
      [0.303, 0.577, 3],
      [-0.812, -0.943, 7],
      [0.672, -0.134, 4],
      [0.525, -0.996, 5],
      [-0.109, 0.443, 2],
      [-0.542, 0.891, 1],
      [0.803, -0.939, 5],
      [-0.949, 0.083, 0],
      [0.878, -0.238, 4],
    ];
    for (const [x, y, p] of ref) expect(portToward({ x: 0, y: 0 }, { x, y })).toBe(p);
  });

  it('portDiff and portsByCloseness', () => {
    expect(portDiff(7, 1)).toBe(2);
    expect(portDiff(1, 7)).toBe(-2);
    expect(portsByCloseness(0)).toEqual([0, 1, 7, 2, 6, 3, 5, 4]);
  });
});

it('circleSequence matches the original generate_circle_sequence', () => {
  expect(circleSequence(3)).toEqual([4, 1, 7]);
  expect(circleSequence(8)).toEqual([4, 5, 6, 7, 0, 1, 2, 3]);
  expect(circleSequence(12)).toEqual([4, 4, 5, 6, 6, 7, 0, 0, 1, 2, 2, 3]);
  expect(circleSequence(19)).toEqual([4, 4, 4, 5, 5, 6, 6, 6, 7, 7, 0, 0, 0, 1, 1, 2, 2, 3, 3]);
});

it('minCostAssignment is optimal (vs brute force)', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let trial = 0; trial < 30; trial++) {
    const rows = 1 + (trial % 5);
    const costs = Array.from({ length: rows }, () => Array.from({ length: 8 }, rand));
    const cols = minCostAssignment(costs)!;
    expect(new Set(cols).size).toBe(rows);
    const got = cols.reduce((s, p, i) => s + costs[i][p], 0);
    let best = Infinity;
    const rec = (i: number, used: number, acc: number) => {
      if (i === rows) return void (best = Math.min(best, acc));
      for (let p = 0; p < 8; p++) if (!(used & (1 << p))) rec(i + 1, used | (1 << p), acc + costs[i][p]);
    };
    rec(0, 0, 0);
    expect(got).toBeCloseTo(best, 10);
  }
});

describe('port slots', () => {
  it('assigning onto a label moves the label', () => {
    const net = sample();
    const a = net.node('a');
    const e = a.edges[0];
    a.assignLabel(4);
    expect(a.assign(e, 4)).toBe(true);
    expect(a.slots[4]).toBe(e);
    expect(a.labelPort).not.toBe(4);
    expect(a.slots[a.labelPort!]).toBe(LABEL);
  });

  it('assignBothEnds without force turns each end it can', () => {
    const net = sample();
    const [a, b] = ['a', 'b'].map((id) => net.node(id));
    const [ab, bc] = b.edges;
    b.assignBothEnds(bc, 4);
    expect(a.assignBothEnds(ab, 4 /* a→E */)).toBe(true);
    expect(ab.ports).toEqual([4, 0]);
    // b's port 4 is taken by bc: only a's end turns, leaving a bent edge
    expect(a.assignBothEnds(ab, 0)).toBe(true);
    expect(ab.ports).toEqual([0, 0]);
    expect(b.assignBothEnds(ab, 4)).toBe(false);
    expect(ab.ports).toEqual([0, 0]);
    expect(b.assignBothEnds(ab, 4, true)).toBe(true);
    expect(ab.ports).toEqual([0, 4]);
    expect(bc.portAt(b)).toBe(null);
  });

  it('assignLabel refuses a port held by an edge', () => {
    const net = sample();
    const a = net.node('a');
    a.assign(a.edges[0], 4);
    expect(a.assignLabel(4)).toBe(false);
    expect(a.labelPort).toBe(null);
  });
});

it('straightenFrom straightens a degree-2 chain and stops at junctions', () => {
  const net = sample();
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => net.node(id));
  // bent chain b→c→d: c leaves towards d going NE
  const bc = b.edges.find((e) => e.other(b) === c)!;
  const cd = c.edges.find((e) => e.other(c) === d)!;
  b.assignBothEnds(bc, 4);
  c.assignBothEnds(cd, 5);
  // a junction edge already sits in b's W port
  const ab = a.edges[0];
  a.assignBothEnds(ab, 4);
  expect(straightenFrom(b, bc)).toBe(true);
  expect(cd.portAt(c)).toBe(4);
  expect(cd.portAt(d)).toBe(opposite(4));
  expect(ab.portAt(b)).toBe(0); // untouched
});

describe('Group', () => {
  it('finds internal edges, connections and pivots', () => {
    const net = sample();
    const g = new Group(net, ['b', 'c', 'd']);
    expect(g.internalEdges.length).toBe(2);
    expect(g.connections.map((c) => c.outside.id).sort()).toEqual(['a', 'e']);
    expect(g.pivots.map((p) => p.node.id)).toEqual(['b']);
    expect(g.isPath).toBe(true);
    expect(g.isCycle).toBe(false);
  });

  it('rotate shifts internal ports and keeps connections', () => {
    const net = sample();
    const [a, b, c] = ['a', 'b', 'c'].map((id) => net.node(id));
    for (const v of [a, b, c]) {
      const e = v.edges.find((x) => x.other(v).pos.x > v.pos.x)!;
      v.assignBothEnds(e, 4);
    }
    const g = new Group(net, ['b', 'c', 'd']);
    g.rotate(1);
    const bc = b.edges.find((e) => e.other(b) === c)!;
    expect(bc.portAt(b)).toBe(5);
    expect(bc.portAt(c)).toBe(1);
    expect(a.edges[0].portAt(b)).toBe(0);
  });
});

describe('network', () => {
  it('moves far-off coordinates near the origin, keeping relative positions', () => {
    const net = new Network('t');
    net.addNode('a', 'A', { x: -4e7, y: -2.5e7 });
    net.addNode('b', 'B', { x: -4e7 + 100, y: -2.5e7 + 50 });
    const e = net.addEdge('a', 'b');
    e.bend = { x: -4e7 + 100, y: -2.5e7 };
    net.recentre();
    const [a, b] = ['a', 'b'].map((id) => net.node(id));
    expect(a.pos).toEqual({ x: 0, y: 0 });
    expect(b.pos).toEqual({ x: 100, y: 50 });
    expect(e.bend).toEqual({ x: 100, y: 0 });
    expect(b.geo).toEqual({ x: 100, y: 50 });
  });

  it('leaves networks near the origin alone', () => {
    const net = new Network('t');
    net.addNode('a', 'A', { x: 500, y: 700 });
    net.recentre();
    expect(net.node('a').pos).toEqual({ x: 500, y: 700 });
  });
});
