import { Vec, add, dist, distToSegment, pointInPolygon, scale } from '../geometry';
import { adjustMinLength, dragChain, dragLabel, effectiveMinLength, straightenFrom } from '../model/edits';
import { GROUP_BUTTON_RADIUS, Group, LABEL_ROSE_DOT, LABEL_ROSE_RADIUS } from '../model/group';
import { boxContains, currentLabelBox } from '../model/labels';
import { Edge, LABEL, Node } from '../model/network';
import { PORT_DIR } from '../model/ports';
import { runBusy } from './busy';
import { showContextMenu } from './contextMenu';
import { Editor } from './editor';
import {
  BRUSH_RADIUS,
  Hover,
  NO_HOVER,
  UiState,
  centerHandlePosition,
  freeEdgeHandlePosition,
  handlePosition,
  render,
  uiSizes,
} from './render';

type Drag =
  | { kind: 'pan'; last: Vec }
  | { kind: 'node'; node: Node }
  | { kind: 'label'; node: Node }
  | { kind: 'port' }
  | { kind: 'select' }
  | { kind: 'group' };

/** Owns the canvas: drawing, hover detection and all pointer interaction. */
export class CanvasController {
  readonly ui: UiState = {
    hover: NO_HOVER,
    selected: null,
    affected: [],
    path: [],
    groupAction: null,
    labelRoseHover: null,
    labelRoseActive: null,
  };
  private drag: Drag | null = null;
  /** Description of what the current gesture changed (for the undo history). */
  private change: string | null = null;
  private spaceDown = false;
  private frame = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly ed: Editor,
  ) {
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointerleave', () => {
      if (!this.drag) {
        this.ui.hover = NO_HOVER;
        this.requestRender();
      }
    });
    canvas.addEventListener('dblclick', () => this.onDoubleClick());
    canvas.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  // ---------------------------------------------------------------- drawing

  requestRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ed.canvasSize = { width: r.width, height: r.height };
    this.draw();
  }

  private draw(): void {
    const ctx = this.canvas.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.ed.project) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    render(ctx, this.ed, this.ui);
  }

  /** Forget hover/selection state that refers to the old network (after undo, open, …). */
  reset(): void {
    this.ui.hover = NO_HOVER;
    this.ui.selected = null;
    this.ui.affected = [];
    this.ui.path = [];
    this.ui.groupAction = null;
    this.ui.labelRoseHover = null;
    this.drag = null;
    this.requestRender();
  }

  // ---------------------------------------------------------------- hover

  private world(e: MouseEvent): Vec {
    const r = this.canvas.getBoundingClientRect();
    return this.ed.view.toWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
  }

  private computeHover(m: Vec): Hover {
    const viewScale = this.ed.view.scale;
    const s = uiSizes(viewScale);
    const h: Hover = { node: null, port: null, emptyPort: null, item: null, label: null };
    let best = s.hoverNode;
    for (const v of this.ed.net.nodes.values()) {
      const d = dist(v.pos, m);
      if (d < best) {
        best = d;
        h.node = v;
      }
    }
    for (const v of this.ed.net.nodes.values()) {
      const box = currentLabelBox(v, this.ed.settings.labelDist);
      if (box && boxContains(box, m)) h.label = v;
    }
    const v = h.node;
    if (!v) return h;
    best = s.handle;
    for (let p = 0; p < 8; p++) {
      const d = dist(handlePosition(v, p, viewScale), m);
      if (d < best) {
        best = d;
        h.port = p;
        h.item = v.slots[p];
        h.emptyPort = v.slots[p] === null ? p : null;
      }
    }
    if (this.ui.selected?.node === v && this.ui.selected.item === LABEL) {
      for (const which of [8, 9] as const) {
        const c = centerHandlePosition(v, which, viewScale);
        if (Math.max(Math.abs(c.x - m.x) / 2, Math.abs(c.y - m.y)) < s.handle) {
          h.emptyPort = which;
          h.item = null;
        }
      }
    }
    for (const e of v.edges) {
      if (e.isAssignedAt(v)) continue;
      const d = dist(freeEdgeHandlePosition(v, e, viewScale), m);
      if (d < best) {
        best = d;
        h.item = e;
        h.port = null;
        h.emptyPort = null;
      }
    }
    return h;
  }

  /** Which group button (if any) is at m. */
  private groupButtonAt(group: Group, m: Vec): UiState['groupAction'] | 'rose' | null {
    const b = group.buttons();
    const R = GROUP_BUTTON_RADIUS;
    const labelsShown = this.ed.groupShowLabels;
    if (this.labelRoseAt(group, m) !== null) return 'rose';
    if (labelsShown) return null;
    if (group.canMove && dist(b.move, m) < R) return { kind: 'move' };
    if (group.canMove && b.pivots.length <= 5) {
      const i = b.pivots.findIndex((c) => dist(c, m) < R);
      if (i >= 0) return { kind: 'pivot', index: i };
    }
    if (dist(b.expand, m) < R) {
      const base = new Map(group.internalEdges.map((e) => [e, e.length()] as [Edge, number]));
      return { kind: 'expand', start: m, base };
    }
    if (dist(b.lock, m) < R) return { kind: 'lock' };
    if ((group.isPath || group.isCycle) && dist(b.shape, m) < R) return { kind: 'shape' };
    return null;
  }

  /** Label rose of a group: 0–7 a direction dot, 8 the centre button. */
  private labelRoseAt(group: Group, m: Vec): number | null {
    const c = group.buttons().label;
    if (dist(c, m) > 2 * GROUP_BUTTON_RADIUS) return null;
    for (let p = 0; p < 8; p++) {
      if (dist(add(c, scale(PORT_DIR[p], LABEL_ROSE_RADIUS)), m) < LABEL_ROSE_DOT) return p;
    }
    return dist(c, m) < GROUP_BUTTON_RADIUS ? 8 : null;
  }

  // ---------------------------------------------------------------- pointer

  private onDown(e: PointerEvent): void {
    if (!this.ed.project) return;
    const m = this.world(e);
    this.canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      this.drag = { kind: 'pan', last: { x: e.clientX, y: e.clientY } };
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    this.ui.hover = this.computeHover(m);
    const hover = this.ui.hover;
    this.change = null;

    const group = this.ed.group;
    const hit = group ? this.groupButtonAt(group, m) : null;
    if (hit) {
      this.ui.groupAction = hit === 'rose' ? { kind: 'label' } : hit;
      this.drag = { kind: 'group' };
      this.requestRender();
      return;
    }
    if (group) this.ed.setTempGroup(null);
    this.ui.path = [];

    // Port selection: press on a handle to pick an edge or label, release on a free port.
    const sel = this.ui.selected;
    if (!sel) {
      this.ui.selected = hover.node && hover.item ? { node: hover.node, item: hover.item } : null;
    } else if (!hover.node || (hover.item === null && hover.emptyPort === null)) {
      this.ui.selected = null;
    } else if (hover.node !== sel.node) {
      this.ui.selected = hover.item ? { node: hover.node, item: hover.item } : null;
    }

    if (hover.node && (hover.port !== null || hover.item !== null || hover.emptyPort !== null)) {
      this.drag = { kind: 'port' };
    } else if (hover.label) {
      this.drag = { kind: 'label', node: hover.label };
    } else if (hover.node) {
      this.drag = { kind: 'node', node: hover.node };
    } else {
      this.drag = { kind: 'select' };
      this.ui.path = [m];
    }
    this.requestRender();
  }

  private onMove(e: PointerEvent): void {
    if (!this.ed.project) return;
    const m = this.world(e);
    const drag = this.drag;
    if (drag?.kind === 'pan') {
      this.ed.view.panBy(e.clientX - drag.last.x, e.clientY - drag.last.y);
      drag.last = { x: e.clientX, y: e.clientY };
      this.requestRender();
      return;
    }
    if (drag?.kind !== 'group') this.ui.hover = this.computeHover(m);
    const group = this.ed.group;
    if (group && drag?.kind !== 'group') {
      const rose = this.labelRoseAt(group, m);
      if (rose !== this.ui.labelRoseHover) this.ui.labelRoseHover = rose;
    }

    switch (drag?.kind) {
      case 'group':
        if (group) this.dragGroup(group, m, e);
        break;
      case 'label':
        if (dragLabel(drag.node, m)) {
          this.ed.relayout({ node: drag.node, target: drag.node.pos });
          this.change = `Move label of ${drag.node.label}`;
        }
        break;
      case 'node': {
        const r = dragChain(drag.node, m, this.ed.settings.minEdgeLength);
        this.ui.affected = r.affected;
        if (r.changed && r.pivot) {
          // A short drag (only the neighbours bend) keeps the dragged station under the
          // mouse, as if moving it; a longer one keeps the bend point in place.
          const snap = drag.node.degree !== 1 && r.steps <= 2;
          this.ed.relayout(snap ? { node: drag.node, target: m } : { node: r.pivot, target: r.pivot.pos });
          this.change = `Drag ${drag.node.label}`;
        }
        break;
      }
      case 'select':
        this.ui.path.push(m);
        break;
    }
    this.requestRender();
  }

  private dragGroup(group: Group, m: Vec, e: PointerEvent): void {
    const action = this.ui.groupAction;
    const outside = group.connections[0]?.outside;
    switch (action?.kind) {
      case 'move':
        if (group.move(m)) {
          this.ed.relayout(outside ? { node: outside, target: outside.pos } : undefined);
          this.change = 'Move group';
        }
        break;
      case 'pivot': {
        const pivot = group.pivots[action.index].node;
        if (group.pivot(action.index, m)) {
          this.ed.relayout({ node: pivot, target: pivot.pos });
          this.change = 'Rotate group';
        }
        break;
      }
      case 'expand': {
        // Drag away from the group (up and outwards) to grow it, towards it to shrink.
        const r = this.canvas.getBoundingClientRect();
        const start = this.ed.view.toScreen(action.start);
        const outward = group.onLeft ? { x: -1, y: -1 } : { x: 1, y: -1 };
        const d = ((e.clientX - r.left - start.x) * outward.x + (e.clientY - r.top - start.y) * outward.y) / Math.SQRT2;
        group.scaleLengths(action.base, Math.pow(2, d / 150));
        const anchor = outside ?? group.nodes[0];
        this.ed.relayout({ node: anchor, target: anchor.pos });
        this.change = 'Resize group';
        break;
      }
    }
  }

  private onUp(e: PointerEvent): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag || !this.ed.project || drag.kind === 'pan') return;
    this.ui.affected = [];
    const m = this.world(e);

    if (drag.kind === 'group') {
      this.finishGroupAction(m);
      return;
    }

    if (drag.kind === 'select' && this.ui.path.length >= 2) {
      const nodes = this.nodesInSelection();
      if (e.shiftKey) {
        for (const v of nodes) v.locked = !v.locked;
        if (nodes.length) this.change = 'Toggle locks';
        this.ui.path = [];
      } else {
        this.ed.setTempGroup(nodes.length ? nodes : null);
      }
    }

    // Release on a free port of the selected station: reassign.
    const hover = this.computeHover(m);
    this.ui.hover = hover;
    const sel = this.ui.selected;
    if (sel && hover.node === sel.node && hover.emptyPort !== null && hover.item !== sel.item) {
      const v = sel.node;
      const p = hover.emptyPort;
      if (sel.item === LABEL) {
        if (p >= 8 ? v.assignLabel(p === 8 ? 2 : 6, true) : v.assignLabel(p)) this.change = `Move label of ${v.label}`;
      } else {
        const ok = e.shiftKey ? v.assign(sel.item, p, true) : v.assignBothEnds(sel.item, p, true);
        if (ok) this.change = `Reassign ${v.label} → ${sel.item.other(v).label}`;
      }
      this.ui.selected = null;
      if (this.change) this.ed.relayout({ node: v, target: v.pos });
    } else if (sel && hover.item === null && hover.emptyPort === null) {
      this.ui.selected = null;
    }
    this.commit();
  }

  private finishGroupAction(m: Vec): void {
    const group = this.ed.group;
    const action = this.ui.groupAction;
    this.ui.groupAction = null;
    if (!group || !action) return this.commit();
    const anchor = group.connections[0]?.outside ?? group.nodes[0];
    const relayout = () => this.ed.relayout({ node: anchor, target: anchor.pos });
    switch (action.kind) {
      case 'lock':
        if (dist(group.buttons().lock, m) < GROUP_BUTTON_RADIUS) {
          this.change = group.toggleLock() ? 'Lock group' : 'Unlock group';
          relayout();
        }
        break;
      case 'shape':
        if (group.reshape()) {
          this.change = group.isCycle ? 'Circularise group' : 'Straighten group';
          relayout();
        }
        break;
      case 'label': {
        const p = this.labelRoseAt(group, m);
        if (p === 8) {
          this.ui.labelRoseActive = null;
          void runBusy('Placing labels…', () => {
            if (this.ed.fixOverlaps(group)) {
              relayout();
              this.ed.checkpoint('Relabel group');
            }
            this.requestRender();
          });
          return;
        } else if (p !== null) {
          group.setLabels(p);
          this.ui.labelRoseActive = p;
          this.change = 'Point group labels';
          relayout();
        }
        break;
      }
    }
    this.commit();
  }

  /** End of a gesture: record it in the history if anything changed. */
  private commit(): void {
    if (this.change) this.ed.checkpoint(this.change);
    this.change = null;
    this.requestRender();
  }

  private nodesInSelection(): Node[] {
    const path = this.ui.path;
    const nodes = [...this.ed.net.nodes.values()];
    switch (this.ed.tool) {
      case 'rect': {
        const a = path[0];
        const b = path[path.length - 1];
        const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
        const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
        return nodes.filter((v) => v.pos.x >= x0 && v.pos.x <= x1 && v.pos.y >= y0 && v.pos.y <= y1);
      }
      case 'lasso':
        return nodes.filter((v) => pointInPolygon(v.pos, path));
      case 'brush':
        return nodes.filter((v) => path.some((p, i) => distToSegment(v.pos, path[Math.max(i - 1, 0)], p) <= BRUSH_RADIUS));
    }
  }

  private onDoubleClick(): void {
    const { node, item } = this.ui.hover;
    if (!node || !(item instanceof Edge) || !item.isAssignedAt(node)) return;
    if (straightenFrom(node, item)) {
      this.ui.selected = null;
      this.ed.relayout({ node, target: node.pos });
      this.ed.checkpoint(`Straighten from ${node.label}`);
      this.requestRender();
    }
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    if (!this.ed.project) return;
    const hover = this.computeHover(this.world(e));
    this.ui.hover = hover;
    const v = hover.node;
    if (!v) return;
    const done = (label: string) => {
      this.ed.relayout({ node: v, target: v.pos });
      this.ed.checkpoint(label);
      this.requestRender();
    };
    const item = hover.item;
    if (item instanceof Edge) {
      if (!item.isAssignedAt(v)) return;
      const towards = item.other(v).label;
      const min = effectiveMinLength(item, this.ed.settings.minEdgeLength);
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Straighten', action: () => straightenFrom(v, item) && done(`Straighten from ${v.label}`) },
        { label: 'Evict', action: () => (v.evict(item), done(`Evict ${v.label} → ${towards}`)) },
        null,
        {
          label: 'Decrease min length',
          disabled: min <= 50,
          action: () => (adjustMinLength(item, -50, this.ed.settings.minEdgeLength), done('Decrease edge length')),
        },
        {
          label: 'Increase min length',
          action: () => (adjustMinLength(item, 50, this.ed.settings.minEdgeLength), done('Increase edge length')),
        },
      ]);
    } else if (hover.emptyPort === null) {
      const vertical = v.labelPort === 2 || v.labelPort === 6;
      showContextMenu(e.clientX, e.clientY, [
        v.locked
          ? { label: 'Unlock station', action: () => ((v.locked = false), done(`Unlock ${v.label}`)) }
          : { label: 'Lock station', action: () => ((v.locked = true), done(`Lock ${v.label}`)) },
        { label: 'Smoothen', disabled: !v.isRightAngle(), action: () => v.smoothen() && done(`Smoothen ${v.label}`) },
        null,
        {
          label: v.labelCentered ? 'Rotate label' : 'Center label',
          disabled: !vertical,
          action: () => (v.assignLabel(v.labelPort!, !v.labelCentered), done(`Center label of ${v.label}`)),
        },
      ]);
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    const at = { x: e.clientX - r.left, y: e.clientY - r.top };
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
    // Pinch gestures arrive as ctrl+wheel; mouse wheels as coarse vertical steps;
    // trackpad two-finger scrolling (fine or horizontal deltas) pans.
    const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
    const isMouseWheel = e.deltaMode !== 0 || (legacy !== undefined && legacy !== 0 && legacy % 120 === 0 && e.deltaX === 0);
    if (e.ctrlKey || e.altKey || isMouseWheel) {
      this.ed.view.zoomAt(at, Math.pow(1.2, (-e.deltaY * unit) / (e.ctrlKey ? 20 : 100)));
    } else {
      this.ed.view.panBy(-e.deltaX * unit, -e.deltaY * unit);
    }
    this.ui.hover = this.computeHover(this.ed.view.toWorld(at));
    this.requestRender();
  }

  /** Render the whole map to a PNG blob (no interface elements). */
  async exportPng(maxSize = 6000): Promise<Blob> {
    const { exportImage } = await import('./export');
    return exportImage(this.ed, maxSize);
  }
}
