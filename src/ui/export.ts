import { Vec, boundingRect } from '../geometry';
import { currentLabelBox } from '../model/labels';
import { Editor } from './editor';
import { NO_HOVER, render } from './render';
import { View } from './view';

/** Render the whole map (stations, lines, labels; no interface) to a PNG. */
export async function exportImage(ed: Editor, maxSize: number): Promise<Blob> {
  const pts: Vec[] = [];
  for (const v of ed.net.nodes.values()) {
    pts.push(v.pos);
    const box = currentLabelBox(v, ed.settings.labelDist);
    if (box) pts.push(...box.corners);
  }
  const r = boundingRect(pts);
  const margin = 40;
  const w = r.maxX - r.minX + 2 * margin;
  const h = r.maxY - r.minY + 2 * margin;
  const s = Math.min(maxSize / w, maxSize / h, 4);

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * s);
  canvas.height = Math.ceil(h * s);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const view = new View();
  view.scale = s;
  view.offset = { x: (margin - r.minX) * s, y: (margin - r.minY) * s };
  // Render with a temporary view, without touching the editor's own.
  const saved = { scale: ed.view.scale, offset: ed.view.offset };
  Object.assign(ed.view, { scale: view.scale, offset: view.offset });
  try {
    render(
      ctx,
      ed,
      {
        hover: NO_HOVER,
        selected: null,
        affected: [],
        path: [],
        groupAction: null,
        labelRoseHover: null,
        labelRoseActive: null,
        draggedLabel: null,
      },
      { clean: true },
    );
  } finally {
    Object.assign(ed.view, saved);
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode PNG'))), 'image/png'),
  );
}
