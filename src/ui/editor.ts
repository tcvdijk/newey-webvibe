import { Vec, boundingRect } from '../geometry';
import { deserializeProject, serializeProject } from '../io/newey';
import { Group } from '../model/group';
import { currentLabelBox } from '../model/labels';
import { Network, Node, Weights } from '../model/network';
import { GroupDef, Project } from '../model/project';
import { countOverlaps, fixLabelOverlaps } from '../solve/labelOverlap';
import { LayoutOptions, arrangeComponents, layout } from '../solve/layout';
import { AssignMethod, assignPorts } from '../solve/portAssignment';
import { View } from './view';

export type Tool = 'rect' | 'lasso' | 'brush';
/** What changed, so listeners can do only the necessary work. */
export type Change = 'render' | 'ui' | 'project';

interface Snapshot {
  label: string;
  data: ReturnType<typeof serializeProject>;
  groupId: string | null;
  tempGroup: string[] | null;
}

const HISTORY_LIMIT = 200;

/**
 * Application state and the actions on it. Rendering and DOM live elsewhere; they listen
 * for changes.
 */
export class Editor {
  project!: Project;
  readonly view = new View();
  tool: Tool = 'lasso';
  /** Selected saved group, or null. */
  groupId: string | null = null;
  /** Unsaved group from the last selection, or null. */
  tempGroup: string[] | null = null;
  showBackground = false;
  /** Draw in metro-map style (also used for the PNG export). */
  metroStyle = true;
  /** Show the labels of the selected group (instead of its outline) while tuning label weights. */
  groupShowLabels = false;
  error: string | null = null;
  notice: string | null = null;
  canvasSize = { width: 800, height: 600 };

  private history: Snapshot[] = [];
  private historyIndex = -1;
  private groupCache: { net: Network; ids: string[]; group: Group } | null = null;
  private listeners = new Set<(c: Change) => void>();

  get net(): Network {
    return this.project.network;
  }

  get settings() {
    return this.project.settings;
  }

  on(fn: (c: Change) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(c: Change): void {
    for (const fn of this.listeners) fn(c);
  }

  // ---------------------------------------------------------------- project

  /**
   * Open a project. A network without a layout gets the configured port assignment and
   * layout first.
   */
  open(project: Project): void {
    this.project = project;
    this.groupId = null;
    this.tempGroup = null;
    this.error = null;
    this.notice = null;
    this.history = [];
    this.historyIndex = -1;
    // Only when opening, not on undo: that would move the drawing under the view.
    project.network.recentre();
    project.network.finalize();
    if (!project.network.layoutDone) {
      if (this.solvePorts()) arrangeComponents(this.net);
    }
    this.zoomToFit();
    this.checkpoint(`Open ${project.network.name}`);
    this.emit('project');
  }

  zoomToFit(): void {
    const pts: Vec[] = [];
    for (const v of this.net.nodes.values()) {
      pts.push(v.pos);
      const box = currentLabelBox(v, this.settings.labelDist);
      if (box) pts.push(...box.corners);
    }
    if (pts.length) this.view.fit(boundingRect(pts), this.canvasSize.width, this.canvasSize.height);
    this.emit('render');
  }

  // ---------------------------------------------------------------- groups

  get group(): Group | null {
    const ids = this.groupId ? this.project.groups.find((g) => g.id === this.groupId)?.nodeIds : this.tempGroup;
    if (!ids) return null;
    const c = this.groupCache;
    let group: Group;
    if (c && c.net === this.net && c.ids === ids) {
      group = c.group;
    } else {
      group = new Group(this.net, ids);
      this.groupCache = { net: this.net, ids, group };
    }
    return group.isEmpty ? null : group;
  }

  get groupDef(): GroupDef | null {
    return this.project.groups.find((g) => g.id === this.groupId) ?? null;
  }

  selectGroup(id: string | null): void {
    this.groupId = id;
    this.tempGroup = null;
    this.groupShowLabels = false;
    this.emit('ui');
  }

  setTempGroup(nodes: Node[] | null): void {
    this.groupId = null;
    this.tempGroup = nodes && nodes.length ? nodes.map((v) => v.id) : null;
    this.groupShowLabels = false;
    this.emit('ui');
  }

  /** Save the current unsaved selection as a named group. */
  addGroup(name: string): boolean {
    if (!this.tempGroup) return false;
    const id = `group:${crypto.randomUUID()}`;
    this.project.groups.push({ id, name, color: null, nodeIds: this.tempGroup });
    this.groupId = id;
    this.tempGroup = null;
    this.checkpoint(`Add group ${name}`);
    this.emit('ui');
    return true;
  }

  removeGroup(id: string): void {
    const g = this.project.groups.find((x) => x.id === id);
    if (!g) return;
    this.project.groups = this.project.groups.filter((x) => x !== g);
    if (this.groupId === id) this.groupId = null;
    this.checkpoint(`Remove group ${g.name}`);
    this.emit('ui');
  }

  // ---------------------------------------------------------------- solving

  /** Recompute the layout. Returns false (keeping the old drawing) if it is infeasible. */
  relayout(anchor?: LayoutOptions['anchor']): boolean {
    const r = layout(this.net, { minEdgeLength: this.settings.minEdgeLength, anchor });
    this.error = r.ok
      ? null
      : `Failed to realise layout with current parameters.${
          this.settings.method === 'ilp' ? ' (Some networks need the Matching method.)' : ''
        }`;
    if (r.ok && !this.view.anyVisible(this.positions(), this.canvasSize.width, this.canvasSize.height)) {
      this.zoomToFit();
    }
    this.emit('render');
    return r.ok;
  }

  private *positions(): Iterable<Vec> {
    for (const v of this.net.nodes.values()) yield v.pos;
  }

  /**
   * Run the selected port assignment method, then lay out the map. With a selection (or a
   * selected group) only its stations change; everything else keeps its ports and labels.
   */
  solvePorts(): boolean {
    const scope = this.group ? new Set(this.group.nodes) : null;
    const fixed = scope ? new Set([...this.net.nodes.values()].filter((v) => !scope.has(v))) : undefined;
    const r = assignPorts(this.net, this.settings.method, fixed);
    if (!r.ok) {
      this.error = `Port assignment failed (${r.status}).`;
      this.emit('render');
      return false;
    }
    return this.relayout();
  }

  /** Re-choose label ports to fix overlaps (in the given group only, if any). */
  fixOverlaps(scope?: Group): boolean {
    const r = fixLabelOverlaps(this.net, this.settings.labelDist, scope?.nodes);
    if (!r.ok) {
      this.error = `Label placement failed (${r.status}).`;
    } else {
      this.notice = r.remaining === 0 ? 'No label overlaps left.' : `${r.remaining} overlap(s) could not be removed.`;
    }
    this.emit('render');
    return r.ok;
  }

  overlapCount(): number {
    return countOverlaps(this.net, this.settings.labelDist);
  }

  setMethod(m: AssignMethod): void {
    this.settings.method = m;
    this.emit('ui');
  }

  /** Set a global weight on every station and re-solve. */
  setGlobalWeight(key: keyof Weights, value: number): void {
    this.settings.weights[key] = value;
    for (const v of this.net.nodes.values()) v.weights[key] = value;
    this.solvePorts();
  }

  setGroupWeight(key: keyof Weights, value: number): void {
    const g = this.group;
    if (!g) return;
    g.setWeight(key, value);
    this.groupShowLabels = key !== 'bend';
    this.solvePorts();
  }

  /** New global minimum edge length; resets all custom edge lengths. */
  setMinEdgeLength(value: number): void {
    this.settings.minEdgeLength = value;
    for (const e of this.net.edges) e.unlockLength();
    this.relayout();
  }

  setLabelDist(value: number): void {
    this.settings.labelDist = value;
    this.emit('render');
  }

  // ---------------------------------------------------------------- history

  checkpoint(label: string): void {
    this.history.length = this.historyIndex + 1;
    this.history.push({
      label,
      data: serializeProject(this.project),
      groupId: this.groupId,
      tempGroup: this.tempGroup,
    });
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.historyIndex = this.history.length - 1;
    this.emit('ui');
  }

  get undoLabel(): string | null {
    return this.historyIndex > 0 ? this.history[this.historyIndex].label : null;
  }

  get redoLabel(): string | null {
    return this.historyIndex < this.history.length - 1 ? this.history[this.historyIndex + 1].label : null;
  }

  undo(): void {
    if (this.historyIndex <= 0) return;
    this.historyIndex--;
    this.restore(this.history[this.historyIndex]);
  }

  redo(): void {
    if (this.historyIndex >= this.history.length - 1) return;
    this.historyIndex++;
    this.restore(this.history[this.historyIndex]);
  }

  private restore(s: Snapshot): void {
    this.project = deserializeProject(structuredClone(s.data));
    this.groupId = s.groupId;
    this.tempGroup = s.tempGroup;
    this.error = null;
    this.emit('project');
  }

  /** The project as it is now, for saving. */
  serialize(): ReturnType<typeof serializeProject> {
    return serializeProject(this.project);
  }
}
