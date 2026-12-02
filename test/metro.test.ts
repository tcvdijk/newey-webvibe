import { describe, expect, it } from 'vitest';
import { dist } from '../src/geometry';
import { Network } from '../src/model/network';
import { metroGeometry, orderLines } from '../src/ui/metro';

const RED = 'ff0000';
const BLUE = '0000ff';

/**
 * Two lines share a-b-c along the x axis, then part at c: red turns up (left on screen),
 * blue turns down (right). Edge b-c is stored backwards, so orders must not depend on it.
 */
function forked(): Network {
  const net = new Network('t');
  for (const [id, x, y] of [
    ['a', 0, 0],
    ['b', 200, 0],
    ['c', 400, 0],
    ['d', 600, -200],
    ['e', 600, 200],
  ] as const) {
    net.addNode(id, id, { x, y });
  }
  net.addEdge('a', 'b', [BLUE, RED]);
  net.addEdge('c', 'b', [BLUE, RED]);
  net.addEdge('c', 'd', [RED]);
  net.addEdge('c', 'e', [BLUE]);
  net.finalize();
  return net;
}

describe('metro style', () => {
  it('keeps lines on the side where they will part', () => {
    const net = forked();
    const orders = orderLines(net);
    const [ab, cb] = net.edges;
    // a→b travels east: red (turning left later) is on the left.
    expect(orders.get(ab)).toEqual([RED, BLUE]);
    // c→b travels west, so left and right swap.
    expect(orders.get(cb)).toEqual([BLUE, RED]);
  });

  it('draws each line as one continuous stroke through its stations', () => {
    const net = forked();
    const { lines } = metroGeometry(net);
    for (const color of [RED, BLUE]) {
      const strokes = lines.filter((l) => l.color === color);
      expect(strokes).toHaveLength(3);
      const ends = strokes.flatMap((l) => [l.pts[0], l.pts[l.pts.length - 1]]);
      // Interior stations b and c: each is where two strokes of this line meet exactly.
      for (const id of ['b', 'c']) {
        const v = net.node(id);
        const near = ends.filter((p) => dist(p, v.pos) < 20);
        expect(near).toHaveLength(2);
        expect(dist(near[0], near[1])).toBeLessThan(1e-9);
      }
    }
  });
});
