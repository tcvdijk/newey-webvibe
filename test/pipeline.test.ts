import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseLoom } from '../src/io/loom';
import { deserializeProject, serializeProject } from '../src/io/newey';
import { newProject } from '../src/model/project';
import { opposite } from '../src/model/ports';
import { initSolver } from '../src/solve/highs';
import { layout } from '../src/solve/layout';
import { countOverlaps, fixLabelOverlaps } from '../src/solve/labelOverlap';
import { assignPorts } from '../src/solve/portAssignment';
import { Network, Node } from '../src/model/network';

beforeAll(async () => {
  await initSolver();
});

function load(name: string): Network {
  const data = JSON.parse(readFileSync(`loom-examples/${name}.json`, 'utf8'));
  return newProject(parseLoom(data, name)).network;
}

function checkConsistent(net: Network) {
  for (const v of net.nodes.values()) {
    v.slots.forEach((s, p) => {
      if (s === 'label') expect(v.labelPort).toBe(p);
      else if (s) expect(s.portAt(v)).toBe(p);
    });
    for (const e of v.edges) {
      const p = e.portAt(v);
      if (p !== null) expect(v.slots[p]).toBe(e);
    }
  }
}

// The README notes that the ILP's port assignment for London cannot be realised; use matching.
describe.each([
  ['wien', 'ilp'],
  ['berlin', 'ilp'],
  ['chicago', 'ilp'],
  ['london-tube', 'matching'],
] as const)('%s with %s', (name, method) => {
  it('port assignment + layout + label repair', () => {
    const net = load(name);
    let t = performance.now();
    const r = assignPorts(net, method);
    const tIlp = performance.now() - t;
    expect(r.ok).toBe(true);
    checkConsistent(net);
    if (method === 'ilp') for (const e of net.edges) expect(e.ports[1]).toBe(opposite(e.ports[0]!));
    t = performance.now();
    const l = layout(net, { minEdgeLength: 100 });
    const tLp = performance.now() - t;
    expect(l.ok).toBe(true);
    const before = countOverlaps(net, 25);
    t = performance.now();
    const f = fixLabelOverlaps(net, 25);
    const tFix = performance.now() - t;
    expect(f.ok).toBe(true);
    checkConsistent(net);
    console.log(name, `${method} ${tIlp.toFixed(0)}ms lp ${tLp.toFixed(0)}ms fix ${tFix.toFixed(0)}ms overlaps ${before} -> ${f.remaining}`);
  }, 120_000);
});

it('round-trips the project format', () => {
  const net = load('wien');
  assignPorts(net, 'matching');
  layout(net, { minEdgeLength: 100 });
  const p = newProject(net);
  const json = JSON.stringify(serializeProject(p));
  const q = deserializeProject(JSON.parse(json));
  expect(JSON.stringify(serializeProject(q))).toBe(json);
});

it('reads version-1 files', () => {
  const p = deserializeProject(JSON.parse(readFileSync('newey-examples/london.newey', 'utf8')), 'london');
  checkConsistent(p.network);
  expect(p.network.nodes.size).toBeGreaterThan(300);
  expect(layout(p.network, { minEdgeLength: 100 }).ok).toBe(true);
});

describe.each(['ilp', 'matching', 'rounding'] as const)('fixed stations (%s)', (method) => {
  it('keep their edge ports', () => {
    const net = load('wien');
    assignPorts(net, 'ilp');
    // rotate a few non-adjacent junctions by one port and fix them
    const junctions: Node[] = [];
    for (const v of net.nodes.values()) {
      if (v.degree >= 3 && !junctions.some((w) => v.edges.some((e) => e.other(v) === w))) junctions.push(v);
      if (junctions.length === 5) break;
    }
    for (const v of junctions) {
      const ports = v.edges.map((e) => (e.portAt(v)! + 1) % 8);
      v.edges.forEach((e) => v.evict(e));
      v.edges.forEach((e, i) => expect(v.assignBothEnds(e, ports[i], true)).toBe(true));
    }
    const want = junctions.map((v) => v.edges.map((e) => e.portAt(v)));
    expect(assignPorts(net, method, new Set(junctions)).ok).toBe(true);
    expect(junctions.map((v) => v.edges.map((e) => e.portAt(v)))).toEqual(want);
    checkConsistent(net);
  });

  it('optimising a selection leaves everything else as it is', () => {
    const net = load('wien');
    assignPorts(net, 'rounding');
    const all = [...net.nodes.values()];
    const selection = new Set(all.slice(0, 15));
    const fixed = new Set(all.filter((v) => !selection.has(v)));
    // Assigned ends and labels stay; an unassigned end (rounding can leave some) may be filled.
    const state = (v: Node, was?: unknown[]) => [
      v.edges.map((e, i) => (was && (was[0] as unknown[])[i] === null ? null : e.portAt(v))),
      v.labelPort,
      v.labelCentered,
    ];
    const before = [...fixed].map((v) => state(v));
    expect(assignPorts(net, method, fixed).ok).toBe(true);
    expect([...fixed].map((v, i) => state(v, before[i]))).toEqual(before);
    checkConsistent(net);
  });
});
