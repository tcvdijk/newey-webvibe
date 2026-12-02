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
import { Network } from '../src/model/network';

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
