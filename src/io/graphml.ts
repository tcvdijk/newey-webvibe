import { Network } from '../model/network';
import { GEO_SHORTEST_EDGE } from '../model/project';

/** Read a GraphML graph whose nodes carry `x`, `y` and `label` data keys. */
export function parseGraphml(text: string, name: string): Network {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid GraphML');
  const net = new Network(name);
  for (const node of Array.from(doc.getElementsByTagName('node'))) {
    const data = (key: string) =>
      Array.from(node.getElementsByTagName('data')).find((d) => d.getAttribute('key') === key)?.textContent ?? '';
    const id = node.getAttribute('id') ?? '';
    net.addNode(id, data('label'), { x: Number(data('x')), y: -Number(data('y')) });
  }
  for (const edge of Array.from(doc.getElementsByTagName('edge'))) {
    net.addEdge(edge.getAttribute('source') ?? '', edge.getAttribute('target') ?? '');
  }
  net.scaleToShortestEdge(GEO_SHORTEST_EDGE);
  return net;
}
