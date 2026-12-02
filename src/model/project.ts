import { AssignMethod } from '../solve/portAssignment';
import { DEFAULT_MIN_EDGE_LENGTH, DEFAULT_WEIGHTS, Network, Weights } from './network';

/** Geographic input is scaled so its shortest edge has this length. */
export const GEO_SHORTEST_EDGE = 80;

export interface Settings {
  method: AssignMethod;
  /** Minimum length of edges without their own length bounds. */
  minEdgeLength: number;
  /** Gap between a station and its label. */
  labelDist: number;
  /** Global objective weights (applied to all stations when changed). */
  weights: Weights;
}

export const DEFAULT_SETTINGS: Settings = {
  method: 'ilp',
  minEdgeLength: DEFAULT_MIN_EDGE_LENGTH,
  labelDist: 25,
  weights: { ...DEFAULT_WEIGHTS },
};

/** A named set of stations: a metro line, or a user-made selection. */
export interface GroupDef {
  id: string;
  name: string;
  /** Hex colour with '#', for metro-line groups. */
  color: string | null;
  nodeIds: string[];
}

export interface Project {
  network: Network;
  groups: GroupDef[];
  settings: Settings;
}

/** One group per line colour in the network. */
export function lineGroups(net: Network): GroupDef[] {
  return [...net.lines()].map(([color, nodes]) => ({
    id: `line:${color}`,
    name: 'Metro line',
    color: `#${color}`,
    nodeIds: nodes.map((v) => v.id),
  }));
}

/** Project for a freshly imported (geographic) network. */
export function newProject(net: Network): Project {
  net.finalize();
  return { network: net, groups: lineGroups(net), settings: structuredClone(DEFAULT_SETTINGS) };
}
