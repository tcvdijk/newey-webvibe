import { DEFAULT_MIN_EDGE_LENGTH, Network, Node, Weights } from '../model/network';
import { DEFAULT_SETTINGS, GroupDef, Project, Settings, lineGroups } from '../model/project';

/**
 * The .newey project format (version 2). Also used for undo snapshots.
 * Version 1 files (written by the original Python Newey, also as .mooey) can be read.
 */
interface NeweyV2 {
  format: 'newey';
  version: 2;
  name: string;
  layoutDone: boolean;
  settings: Settings;
  groups: GroupDef[];
  nodes: {
    id: string;
    label: string;
    geo: [number, number];
    pos: [number, number];
    labelPort: number | null;
    labelCentered: boolean;
    locked: boolean;
    weights: Weights;
  }[];
  edges: {
    a: string;
    b: string;
    ports: [number | null, number | null];
    bend: [number, number] | null;
    colors: string[];
    lineIds: string[];
    lengthLocked: boolean;
    minLength: number;
    maxLength: number | null;
  }[];
}

export function serializeProject(p: Project): NeweyV2 {
  const net = p.network;
  return {
    format: 'newey',
    version: 2,
    name: net.name,
    layoutDone: net.layoutDone,
    settings: structuredClone(p.settings),
    groups: structuredClone(p.groups),
    nodes: [...net.nodes.values()].map((v) => ({
      id: v.id,
      label: v.label,
      geo: [v.geo.x, v.geo.y],
      pos: [v.pos.x, v.pos.y],
      labelPort: v.labelPort,
      labelCentered: v.labelCentered,
      locked: v.locked,
      weights: { ...v.weights },
    })),
    edges: net.edges.map((e) => ({
      a: e.nodes[0].id,
      b: e.nodes[1].id,
      ports: [e.ports[0], e.ports[1]],
      bend: e.bend ? [e.bend.x, e.bend.y] : null,
      colors: [...e.colors],
      lineIds: [...e.lineIds],
      lengthLocked: e.lengthLocked,
      minLength: e.minLength,
      maxLength: e.maxLength,
    })),
  };
}

export function deserializeProject(data: unknown, fallbackName = 'untitled'): Project {
  const d = data as Record<string, unknown>;
  if (d.format === 'newey' && d.version === 2) return fromV2(d as unknown as NeweyV2);
  if (Array.isArray(d.nodes) && Array.isArray(d.edges)) return fromV1(d as unknown as NeweyV1, fallbackName);
  throw new Error('Not a Newey project file');
}

function fromV2(d: NeweyV2): Project {
  const net = new Network(d.name);
  for (const n of d.nodes) {
    const v = net.addNode(n.id, n.label, { x: n.geo[0], y: n.geo[1] }, { x: n.pos[0], y: n.pos[1] });
    v.locked = n.locked;
    v.weights = { ...n.weights };
  }
  for (const s of d.edges) {
    const e = net.addEdge(s.a, s.b, s.colors, s.lineIds);
    e.lengthLocked = s.lengthLocked;
    e.minLength = s.minLength;
    e.maxLength = s.maxLength;
    s.ports.forEach((p, i) => {
      if (p !== null) e.nodes[i].assign(e, p, true);
    });
    e.bend = s.bend ? { x: s.bend[0], y: s.bend[1] } : null;
  }
  for (const n of d.nodes) {
    restoreLabel(net.node(n.id), n.labelPort, n.labelCentered);
  }
  net.layoutDone = d.layoutDone;
  net.finalize();
  return { network: net, groups: structuredClone(d.groups), settings: { ...DEFAULT_SETTINGS, ...d.settings } };
}

interface NeweyV1 {
  layout_set?: boolean;
  nodes: {
    name: string;
    label: string;
    pos: [number, number];
    geo_pos: [number, number];
    locked?: boolean;
    label_node?: { port?: number | null; center_label?: boolean };
  }[];
  edges: {
    nodes: [string, string];
    ports: (number | 'None')[];
    bend: [number, number] | 'None';
    color: string[] | string;
    line_id?: string;
    min_dist?: number;
    max_dist?: number | null;
    locked?: boolean;
  }[];
}

function fromV1(d: NeweyV1, name: string): Project {
  const net = new Network(name);
  for (const n of d.nodes) {
    const v = net.addNode(n.name, n.label, { x: n.geo_pos[0], y: n.geo_pos[1] }, { x: n.pos[0], y: n.pos[1] });
    v.locked = !!n.locked;
  }
  for (const s of d.edges) {
    const colors = Array.isArray(s.color) ? s.color : [s.color];
    const e = net.addEdge(s.nodes[0], s.nodes[1], colors, s.line_id ? [s.line_id] : []);
    // Version 1 only honoured an edge's own lengths when it was locked (the default).
    e.lengthLocked = s.locked ?? true;
    e.minLength = s.min_dist ?? DEFAULT_MIN_EDGE_LENGTH;
    e.maxLength = s.max_dist ?? null;
    s.ports.forEach((p, i) => {
      if (p !== 'None' && p !== null) e.nodes[i].assign(e, Number(p), true);
    });
    e.bend = s.bend !== 'None' && s.bend ? { x: s.bend[0], y: s.bend[1] } : null;
  }
  for (const n of d.nodes) {
    restoreLabel(net.node(n.name), n.label_node?.port ?? null, !!n.label_node?.center_label);
  }
  net.layoutDone = !!d.layout_set;
  net.finalize();
  return { network: net, groups: lineGroups(net), settings: structuredClone(DEFAULT_SETTINGS) };
}

/** Restore a saved label port; if an edge holds that port, use the first free one. */
function restoreLabel(v: Node, port: number | null, centered: boolean): void {
  if (port === null || !v.assignLabel(port, centered)) v.placeLabelPreferring(null);
}
