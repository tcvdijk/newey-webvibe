import { Vec, add, dot, scale, sub } from '../geometry';
import { Node } from './network';
import { PORT_DIR, Port } from './ports';

export const LABEL_FONT_SIZE = 15;
export const LABEL_FONT = `${LABEL_FONT_SIZE}px Arial, Helvetica, sans-serif`;
export const LABEL_HEIGHT = 22;
export const LABEL_PADDING = 3;

/**
 * Geometry of a label box. The same box is used for drawing, hit-testing and the overlap
 * checks, so what you see is what the optimisation avoids.
 */
export interface LabelBox {
  center: Vec;
  /** Unit vector along which the text reads. */
  axis: Vec;
  width: number;
  height: number;
  corners: Vec[];
}

/** Reading direction for a label at port p: left-to-right, or bottom-to-top if vertical. */
function textAxis(p: Port): Vec {
  const d = PORT_DIR[p];
  if (Math.abs(d.x) < 1e-9) return { x: 0, y: -1 };
  return d.x > 0 ? d : scale(d, -1);
}

export function labelBox(v: Node, port: Port, centered: boolean, labelDist: number): LabelBox {
  const width = v.textWidth + 2 * LABEL_PADDING;
  const height = LABEL_HEIGHT;
  let center: Vec;
  let axis: Vec;
  if (centered && (port === 2 || port === 6)) {
    axis = { x: 1, y: 0 };
    center = add(v.pos, scale(PORT_DIR[port], labelDist + height / 2));
  } else {
    axis = textAxis(port);
    center = add(v.pos, scale(PORT_DIR[port], labelDist + width / 2));
  }
  const n = { x: -axis.y, y: axis.x };
  const hw = scale(axis, width / 2);
  const hh = scale(n, height / 2);
  const corners = [
    sub(sub(center, hw), hh),
    sub(add(center, hw), hh),
    add(add(center, hw), hh),
    add(sub(center, hw), hh),
  ];
  return { center, axis, width, height, corners };
}

/** The box of v's current label, or null if it has no label (or no text). */
export function currentLabelBox(v: Node, labelDist: number): LabelBox | null {
  if (v.labelPort === null || v.label === '') return null;
  return labelBox(v, v.labelPort, v.labelCentered, labelDist);
}

export function boxContains(box: LabelBox, p: Vec): boolean {
  const d = sub(p, box.center);
  const n = { x: -box.axis.y, y: box.axis.x };
  return Math.abs(dot(d, box.axis)) <= box.width / 2 && Math.abs(dot(d, n)) <= box.height / 2;
}
