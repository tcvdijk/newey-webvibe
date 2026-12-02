import { Vec, add, boundingRect, dist, normalize, perp, scale, sub } from '../geometry';
import { effectiveMinLength } from '../model/edits';
import { GROUP_BUTTON_RADIUS, Group, LABEL_ROSE_DOT, LABEL_ROSE_RADIUS } from '../model/group';
import { LABEL_FONT, currentLabelBox } from '../model/labels';
import { Edge, LABEL, Network, Node } from '../model/network';
import { PORT_DIR } from '../model/ports';
import { Editor } from './editor';
import { icons } from './icons';

const BEZIER_STUB = 20;
const BEZIER_CONTROL = 60;
const PARALLEL_SPACING = 4;
const NODE_RADIUS = 10;
const BRUSH_RADIUS = 45;

export interface Hover {
  node: Node | null;
  /** Port handle under the mouse (0–7), if any. */
  port: number | null;
  /** Free port under the mouse: 0–7, or 8/9 for the "centred label below/above" handles. */
  emptyPort: number | null;
  /** Edge or label held by the hovered handle (also for handles of unassigned edge ends). */
  item: Edge | typeof LABEL | null;
  /** Station whose label box is under the mouse. */
  label: Node | null;
}

export const NO_HOVER: Hover = { node: null, port: null, emptyPort: null, item: null, label: null };

export type GroupAction =
  | { kind: 'move' }
  | { kind: 'pivot'; index: number }
  | { kind: 'expand'; start: Vec; base: Map<Edge, number> }
  | { kind: 'lock' }
  | { kind: 'shape' }
  | { kind: 'label' };

/** Transient interaction state that affects drawing. */
export interface UiState {
  hover: Hover;
  selected: { node: Node; item: Edge | typeof LABEL } | null;
  /** Stations being pulled by a drag. */
  affected: Node[];
  /** Selection gesture in world coordinates. */
  path: Vec[];
  groupAction: GroupAction | null;
  /** Hovered button of the group label rose: 0–7 a direction, 8 the centre. */
  labelRoseHover: number | null;
  /** Port of the last group-wide label direction chosen. */
  labelRoseActive: number | null;
}

/** Zoom-dependent sizes of interface elements (world units). */
export function uiSizes(viewScale: number) {
  return {
    rose: Math.max(20, 15 / viewScale),
    handle: Math.max(6, 4 / viewScale),
    edge: Math.max(4, 1 / viewScale),
    hoverNode: 60,
  };
}

export function handlePosition(v: Node, p: number, viewScale: number): Vec {
  return add(v.pos, scale(PORT_DIR[p], uiSizes(viewScale).rose));
}

/** Handle for an edge end that has no port: along the actual direction of the edge. */
export function freeEdgeHandlePosition(v: Node, e: Edge, viewScale: number): Vec {
  return add(v.pos, scale(normalize(sub(e.other(v).pos, v.pos)), 2 * uiSizes(viewScale).rose));
}

/** Centre of the "centred label" handle: 8 below the station, 9 above. */
export function centerHandlePosition(v: Node, which: 8 | 9, viewScale: number): Vec {
  const s = uiSizes(viewScale);
  const off = s.rose + s.handle + 10;
  return { x: v.pos.x, y: v.pos.y + (which === 8 ? off : -off) };
}

export interface RenderOptions {
  /** Export rendering: no interface elements, no lock colours. */
  clean?: boolean;
}

/** Draw the network and interface; ctx is in screen pixels (device-pixel scaled). */
export function render(ctx: CanvasRenderingContext2D, ed: Editor, ui: UiState, opts: RenderOptions = {}): void {
  const { view } = ed;
  const net = ed.net;
  const group = opts.clean ? null : ed.group;
  const s = uiSizes(view.scale);

  ctx.save();
  ctx.translate(view.offset.x, view.offset.y);
  ctx.scale(view.scale, view.scale);

  if (ed.showBackground && !opts.clean) drawBackground(ctx, net, s.edge);
  drawEdges(ctx, net, ui, s.edge, view.scale, !opts.clean);
  if (!opts.clean && ui.hover.node && net.layoutDone) drawLengthIndicators(ctx, ui.hover.node, ed.settings.minEdgeLength);

  const hideGroupLabels = group && !ed.groupShowLabels && ui.labelRoseHover === null;
  for (const v of net.nodes.values()) {
    ctx.beginPath();
    ctx.arc(v.pos.x, v.pos.y, NODE_RADIUS, 0, 2 * Math.PI);
    ctx.fillStyle = 'white';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = v.locked && !opts.clean ? 'red' : 'black';
    ctx.stroke();
  }
  for (const v of net.nodes.values()) {
    if (hideGroupLabels && group.members.has(v)) continue;
    drawLabel(ctx, v, ed.settings.labelDist);
  }

  if (!opts.clean) {
    if (ui.hover.node) drawRose(ctx, ui.hover.node, ui, view.scale);
    if (group) drawGroup(ctx, ed, group, ui);
    else drawSelectionPath(ctx, ed.tool, ui.path, view.scale);
    for (const v of ui.affected) {
      ctx.beginPath();
      ctx.arc(v.pos.x, v.pos.y, NODE_RADIUS, 0, 2 * Math.PI);
      ctx.fillStyle = 'lightgreen';
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'red';
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBackground(ctx: CanvasRenderingContext2D, net: Network, width: number): void {
  const nodes = [...net.nodes.values()];
  const geo = boundingRect(nodes.map((v) => v.geo));
  const pos = boundingRect(nodes.map((v) => v.pos));
  const sx = (pos.maxX - pos.minX) / Math.max(geo.maxX - geo.minX, 1e-9);
  const sy = (pos.maxY - pos.minY) / Math.max(geo.maxY - geo.minY, 1e-9);
  const map = (v: Node): Vec => ({ x: pos.minX + (v.geo.x - geo.minX) * sx, y: pos.minY + (v.geo.y - geo.minY) * sy });
  ctx.lineWidth = width;
  ctx.globalAlpha = 0.1;
  for (const e of net.edges) {
    const a = map(e.nodes[0]);
    const b = map(e.nodes[1]);
    ctx.strokeStyle = `#${e.colors[0]}`;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'black';
  for (const v of nodes) {
    const p = map(v);
    ctx.beginPath();
    ctx.arc(p.x, p.y, NODE_RADIUS, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/**
 * Edges leave each station through their port with a short straight stub, then run as a
 * cubic Bézier (or straight lines through the bend point). Edges shared by several lines
 * are drawn as parallel strokes.
 */
function drawEdges(
  ctx: CanvasRenderingContext2D,
  net: Network,
  ui: UiState,
  width: number,
  viewScale: number,
  interactive: boolean,
): void {
  ctx.lineWidth = width;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const e of net.edges) {
    const [a, b] = e.nodes;
    const n = normalize(perp(sub(b.pos, a.pos)));
    e.colors.forEach((color, i) => {
      const off = scale(n, (i - (e.colors.length - 1) / 2) * PARALLEL_SPACING);
      const end = (v: Node) => {
        const p = e.portAt(v);
        if (p === null) {
          const dir = normalize(sub(e.other(v).pos, v.pos));
          const stub =
            interactive && ui.hover.node === v
              ? freeEdgeHandlePosition(v, e, viewScale)
              : add(v.pos, scale(dir, BEZIER_STUB));
          return { start: null, stub: add(stub, off), control: add(add(v.pos, scale(dir, BEZIER_CONTROL)), off) };
        }
        return {
          start: add(v.pos, off),
          stub: add(add(v.pos, scale(PORT_DIR[p], BEZIER_STUB)), off),
          control: add(add(v.pos, scale(PORT_DIR[p], BEZIER_CONTROL)), off),
        };
      };
      const ea = end(a);
      const eb = end(b);
      ctx.strokeStyle = `#${color}`;
      ctx.beginPath();
      if (ea.start) {
        ctx.moveTo(ea.start.x, ea.start.y);
        ctx.lineTo(ea.stub.x, ea.stub.y);
      } else {
        ctx.moveTo(ea.stub.x, ea.stub.y);
      }
      if (e.bend) {
        const bend = add(e.bend, off);
        ctx.lineTo(bend.x, bend.y);
        ctx.lineTo(eb.stub.x, eb.stub.y);
      } else {
        ctx.bezierCurveTo(ea.control.x, ea.control.y, eb.control.x, eb.control.y, eb.stub.x, eb.stub.y);
      }
      if (eb.start) ctx.lineTo(eb.start.x, eb.start.y);
      ctx.stroke();
    });
  }
}

/** Tick marks every minimum length along the hovered station's edges; lock on locked ones. */
function drawLengthIndicators(ctx: CanvasRenderingContext2D, v: Node, globalMin: number): void {
  ctx.strokeStyle = 'black';
  ctx.lineWidth = 5;
  for (const e of v.edges) {
    const min = effectiveMinLength(e, globalMin);
    let pts = e.polyline();
    if (e.nodes[1] === v) pts = [...pts].reverse();
    if (e.length() >= min && min > 0) {
      let carried = 0; // distance since the last tick, carried across the bend
      for (let i = 1; i < pts.length; i++) {
        const seg = dist(pts[i - 1], pts[i]);
        const dir = normalize(sub(pts[i], pts[i - 1]));
        const nrm = scale(perp(dir), 4);
        for (let t = min - carried; t <= seg; t += min) {
          const p = add(pts[i - 1], scale(dir, t));
          ctx.beginPath();
          ctx.moveTo(p.x + nrm.x, p.y + nrm.y);
          ctx.lineTo(p.x - nrm.x, p.y - nrm.y);
          ctx.stroke();
        }
        carried = (carried + seg) % min;
      }
    }
    if (e.lengthLocked && icons.lockRed.complete) {
      const mid = add(v.pos, scale(normalize(sub(e.other(v).pos, v.pos)), dist(v.pos, e.other(v).pos) / 2));
      ctx.drawImage(icons.lockRed, mid.x - 5, mid.y - 5, 10, 10);
    }
  }
}

function drawLabel(ctx: CanvasRenderingContext2D, v: Node, labelDist: number): void {
  const box = currentLabelBox(v, labelDist);
  if (!box) return;
  ctx.save();
  ctx.translate(box.center.x, box.center.y);
  ctx.rotate(Math.atan2(box.axis.y, box.axis.x));
  ctx.beginPath();
  ctx.roundRect(-box.width / 2, -box.height / 2, box.width, box.height, 4);
  ctx.fillStyle = 'lightgray';
  ctx.fill();
  ctx.fillStyle = 'black';
  ctx.font = LABEL_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(v.label, 0, 1);
  ctx.restore();
}

function drawRose(ctx: CanvasRenderingContext2D, v: Node, ui: UiState, viewScale: number): void {
  const s = uiSizes(viewScale);
  const px = 1 / viewScale; // one screen pixel
  const hover = ui.hover;
  for (let p = 0; p < 8; p++) {
    const slot = v.slots[p];
    let fill = slot === null ? 'white' : 'lightgray';
    let stroke = slot === null ? 'lightgray' : 'black';
    if (ui.selected) stroke = 'black';
    if (ui.selected?.node === v && slot !== null && ui.selected.item === slot) fill = 'lightgray';
    const hovered = hover.node === v && (hover.emptyPort === p || (hover.item !== null && hover.item === slot));
    if (hovered) fill = 'orange';
    const c = handlePosition(v, p, viewScale);
    ctx.beginPath();
    ctx.arc(c.x, c.y, s.handle, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  for (const e of v.edges) {
    if (e.isAssignedAt(v)) continue;
    const c = freeEdgeHandlePosition(v, e, viewScale);
    ctx.beginPath();
    ctx.arc(c.x, c.y, s.handle, 0, 2 * Math.PI);
    ctx.fillStyle = hover.item === e ? 'orange' : ui.selected?.item === e ? 'yellow' : 'lightgray';
    ctx.fill();
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = 'black';
    ctx.stroke();
  }
  if (ui.selected?.node === v && ui.selected.item === LABEL) {
    for (const which of [8, 9] as const) {
      const c = centerHandlePosition(v, which, viewScale);
      ctx.beginPath();
      ctx.rect(c.x - 2 * s.handle, c.y - 5, 4 * s.handle, 10);
      ctx.fillStyle = hover.emptyPort === which ? 'orange' : 'white';
      ctx.fill();
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = 'black';
      ctx.stroke();
    }
  }
}

function drawSelectionPath(ctx: CanvasRenderingContext2D, tool: string, path: Vec[], viewScale: number): void {
  if (path.length < 2) return;
  ctx.save();
  if (tool === 'brush') {
    ctx.strokeStyle = 'rgba(200, 10, 10, 0.4)';
    ctx.lineWidth = 2 * BRUSH_RADIUS;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#999';
    ctx.lineWidth = 2 / viewScale;
    ctx.setLineDash([6 / viewScale, 4 / viewScale]);
    ctx.beginPath();
    if (tool === 'rect') {
      const a = path[0];
      const b = path[path.length - 1];
      ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    } else {
      path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    }
    ctx.stroke();
  }
  ctx.restore();
}

export { BRUSH_RADIUS };

const GROUP_HALO = 30;
let haloCanvas: HTMLCanvasElement | null = null;

/** Outline of a group: its internal edges (or stations) thickened, drawn translucently. */
function drawGroupHalo(ctx: CanvasRenderingContext2D, group: Group): void {
  const target = ctx.canvas;
  if (!haloCanvas) haloCanvas = document.createElement('canvas');
  const halo = haloCanvas;
  if (halo.width !== target.width || halo.height !== target.height) {
    halo.width = target.width;
    halo.height = target.height;
  }
  const h = halo.getContext('2d')!;
  h.setTransform(1, 0, 0, 1, 0, 0);
  h.clearRect(0, 0, halo.width, halo.height);
  h.setTransform(ctx.getTransform());
  const trace = () => {
    h.beginPath();
    if (group.internalEdges.length === 0) {
      for (const v of group.nodes) {
        h.moveTo(v.pos.x, v.pos.y);
        h.lineTo(v.pos.x + 0.01, v.pos.y);
      }
    }
    for (const e of group.internalEdges) {
      e.polyline().forEach((p, i) => (i ? h.lineTo(p.x, p.y) : h.moveTo(p.x, p.y)));
    }
  };
  h.lineCap = 'round';
  h.lineJoin = 'round';
  trace();
  h.strokeStyle = '#999';
  h.lineWidth = 2 * GROUP_HALO + 6 / Math.hypot(ctx.getTransform().a, ctx.getTransform().b);
  h.stroke();
  h.strokeStyle = 'rgb(200, 10, 10)';
  h.lineWidth = 2 * GROUP_HALO;
  h.stroke();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 0.4;
  ctx.drawImage(halo, 0, 0);
  ctx.restore();
}

function drawGroup(ctx: CanvasRenderingContext2D, ed: Editor, group: Group, ui: UiState): void {
  const action = ui.groupAction;
  const labelsShown = ed.groupShowLabels || ui.labelRoseHover !== null;
  const b = group.buttons();
  const R = GROUP_BUTTON_RADIUS;

  if (!labelsShown) drawGroupHalo(ctx, group);

  const button = (c: Vec, fill: string, icon?: HTMLImageElement, iconSize = R) => {
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'black';
    ctx.stroke();
    if (icon?.complete && icon.naturalWidth) ctx.drawImage(icon, c.x - iconSize / 2, c.y - iconSize / 2, iconSize, iconSize);
  };

  if (action?.kind !== 'move' && !labelsShown && group.canMove && b.pivots.length <= 5) {
    b.pivots.forEach((c, i) => {
      if (action?.kind === 'pivot' && action.index !== i) return;
      button(c, 'lightgreen');
      drawRotateArrows(ctx, c, group.pivots[i].node.pos);
    });
  }
  if (action?.kind === 'pivot' || action?.kind === 'move') {
    if (action.kind === 'move') button(b.move, 'red', icons.move, R + 6);
    return;
  }
  if (!labelsShown) {
    if (group.canMove) button(b.move, 'red', icons.move, R + 6);
    button(b.expand, 'lightblue', group.onLeft ? icons.expandRot : icons.expand, R + 6);
    button(b.lock, 'lightblue', group.isLocked ? icons.lock : icons.unlock);
    if (group.isPath || group.isCycle) button(b.shape, 'lightblue', group.isCycle ? icons.circle : icons.line);
  }
  button(b.label, ui.labelRoseHover === 8 ? 'orange' : 'lightblue', icons.label, R - 2);
  for (let p = 0; p < 8; p++) {
    const c = add(b.label, scale(PORT_DIR[p], LABEL_ROSE_RADIUS));
    ctx.beginPath();
    ctx.arc(c.x, c.y, LABEL_ROSE_DOT, 0, 2 * Math.PI);
    ctx.fillStyle = ui.labelRoseHover === p ? 'orange' : ui.labelRoseActive === p ? 'lightgray' : 'white';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'black';
    ctx.stroke();
  }
}

/** A curved double arrow around a pivot button, on the side away from the pivot station. */
function drawRotateArrows(ctx: CanvasRenderingContext2D, c: Vec, pivot: Vec): void {
  const r = 34;
  const away = Math.atan2(c.y - pivot.y, c.x - pivot.x);
  const a0 = away - Math.PI / 3;
  const a1 = away + Math.PI / 3;
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, a0, a1);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'black';
  ctx.stroke();
  for (const [a, sign] of [
    [a0, -1],
    [a1, 1],
  ] as const) {
    const tip = { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
    const tangent = { x: -Math.sin(a) * sign, y: Math.cos(a) * sign };
    const back = scale(tangent, -10);
    const side = scale(perp(tangent), 6);
    ctx.beginPath();
    ctx.moveTo(tip.x + back.x + side.x, tip.y + back.y + side.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(tip.x + back.x - side.x, tip.y + back.y - side.y);
    ctx.stroke();
  }
}
