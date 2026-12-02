import { Network } from '../model/network';
import { GEO_SHORTEST_EDGE } from '../model/project';

interface Feature {
  type: 'Feature';
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}

/**
 * Read a Loom GeoJSON graph: Point features are stations (`id`, `station_label`),
 * LineString features are edges (`from`, `to`, `lines: [{id, color}]`).
 */
export function parseLoom(data: unknown, name: string): Network {
  const fc = data as { type?: string; features?: Feature[] };
  if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
    throw new Error('Not a Loom GeoJSON FeatureCollection');
  }
  const net = new Network(name);
  const edges: Feature[] = [];
  for (const f of fc.features) {
    if (f.geometry?.type === 'Point') {
      const id = String(f.properties.id);
      const label = String(f.properties.station_label ?? '');
      const [x, y] = f.geometry.coordinates as [number, number];
      net.addNode(id, label, { x, y: -y });
    } else if (f.geometry?.type === 'LineString') {
      edges.push(f);
    }
  }
  for (const f of edges) {
    const lines = (f.properties.lines as { id?: string; color?: string }[] | undefined) ?? [];
    net.addEdge(
      String(f.properties.from),
      String(f.properties.to),
      lines.map((l) => String(l.color ?? '000000')),
      lines.map((l) => String(l.id ?? '')),
    );
  }
  net.scaleToShortestEdge(GEO_SHORTEST_EDGE);
  return net;
}

/** Scale applied to coordinates on export, to suit Loom's assumptions about the input. */
const EXPORT_SCALE = 2e-5;

/**
 * Write the schematic layout as Loom GeoJSON (stations at their schematic positions,
 * edges through their bend points), e.g. for rendering with `loom | transitmap`.
 */
export function exportLoom(net: Network): object {
  const pt = (p: { x: number; y: number }) => [EXPORT_SCALE * p.x, -EXPORT_SCALE * p.y];
  const features: object[] = [];
  for (const v of net.nodes.values()) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: pt(v.pos) },
      properties: { id: v.id, station_label: v.label },
    });
  }
  for (const e of net.edges) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: e.polyline().map(pt) },
      properties: {
        from: e.nodes[0].id,
        to: e.nodes[1].id,
        lines: e.colors.map((color, i) => ({ id: e.lineIds[i] ?? color, color })),
      },
    });
  }
  return { type: 'FeatureCollection', name: net.name, features };
}
