import highsWasm from 'highs/runtime?url';
import { parseGraphml } from './io/graphml';
import { exportLoom, parseLoom } from './io/loom';
import { deserializeProject } from './io/newey';
import { LABEL_FONT } from './model/labels';
import { setTextMeasurer } from './model/network';
import { Project, newProject } from './model/project';
import { initSolver } from './solve/highs';
import './style.css';
import { runBusy } from './ui/busy';
import { CanvasController } from './ui/canvas';
import { Editor } from './ui/editor';
import { whenIconsLoaded } from './ui/icons';
import { Sidebar } from './ui/sidebar';

const loomExamples = import.meta.glob('../loom-examples/*.json', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const neweyExamples = import.meta.glob('../newey-examples/*.{newey,mooey}', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const DEFAULT_EXAMPLE = '../loom-examples/wien.json';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** Parse a file by its extension into a project. */
function parseFile(name: string, text: string): Project {
  const base = name.replace(/\.[^.]+$/, '');
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  if (ext === '.graphml') return newProject(parseGraphml(text, base));
  const data = JSON.parse(text);
  if (ext === '.newey' || ext === '.mooey' || data.format === 'newey') return deserializeProject(data, base);
  return newProject(parseLoom(data, base));
}

function download(name: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function main(): Promise<void> {
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = LABEL_FONT;
  setTextMeasurer((t) => measure.measureText(t).width);
  await document.fonts?.ready;
  await initSolver({ locateFile: () => highsWasm });

  const ed = new Editor();
  const canvas = new CanvasController($('#canvas'), ed);
  new Sidebar($('#sidebar'), ed);
  whenIconsLoaded(() => canvas.requestRender());
  if (import.meta.env.DEV) Object.assign(window, { newey: { ed, canvas } });

  // ------------------------------------------------------------- status display
  let noticeTimer = 0;
  ed.on((change) => {
    if (change === 'project') canvas.reset();
    canvas.requestRender();
    const err = $('#error');
    err.hidden = !ed.error;
    err.textContent = ed.error ?? '';
    if (ed.notice) {
      const n = $('#notice');
      n.textContent = ed.notice;
      n.hidden = false;
      ed.notice = null;
      clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => (n.hidden = true), 3000);
    }
    const undo = $<HTMLButtonElement>('#undo');
    const redo = $<HTMLButtonElement>('#redo');
    undo.disabled = !ed.undoLabel;
    redo.disabled = !ed.redoLabel;
    undo.title = ed.undoLabel ? `Undo ${ed.undoLabel} (⌘Z)` : 'Undo';
    redo.title = ed.redoLabel ? `Redo ${ed.redoLabel} (⇧⌘Z)` : 'Redo';
    $('#doc-name').textContent = ed.project?.network.name ?? '';
  });

  // ------------------------------------------------------------- files
  const open = async (name: string, text: string) => {
    try {
      const project = parseFile(name, text);
      await runBusy(`Opening ${name}…`, () => ed.open(project));
    } catch (err) {
      alert(`Could not open ${name}: ${err instanceof Error ? err.message : err}`);
    }
  };
  const openUrl = async (url: string, name: string) => open(name, await (await fetch(url)).text());

  const fileInput = $<HTMLInputElement>('#file-input');
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (f) await open(f.name, await f.text());
    fileInput.value = '';
  });

  const examples = $('#examples');
  for (const [path, url] of [...Object.entries(loomExamples), ...Object.entries(neweyExamples)]) {
    const name = path.split('/').pop()!;
    const b = document.createElement('button');
    b.textContent = path.includes('newey-examples') ? `${name} (layout)` : name;
    b.addEventListener('click', () => {
      (document.activeElement as HTMLElement | null)?.blur();
      void openUrl(url, name);
    });
    examples.append(b);
  }

  const actions: Record<string, () => void> = {
    open: () => fileInput.click(),
    save: () =>
      download(`${ed.net.name}.newey`, new Blob([JSON.stringify(ed.serialize())], { type: 'application/json' })),
    png: () => void runBusy('Rendering image…', () => canvas.exportPng()).then((b) => download(`${ed.net.name}.png`, b)),
    loom: () => download(`${ed.net.name}-loom.json`, new Blob([JSON.stringify(exportLoom(ed.net))], { type: 'application/json' })),
    undo: () => ed.undo(),
    redo: () => ed.redo(),
  };
  document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((b) =>
    b.addEventListener('click', () => {
      b.blur();
      actions[b.dataset.action!]();
    }),
  );

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') actions[e.shiftKey ? 'redo' : 'undo']();
    else if (mod && key === 'y') actions.redo();
    else if (mod && key === 's') actions.save();
    else if (mod && key === 'o') actions.open();
    else if (mod && key === 'p') actions.png();
    else if (e.key === 'Escape') {
      ed.selectGroup(null);
      canvas.reset();
      return;
    } else return;
    e.preventDefault();
  });

  // drag & drop
  let dropHint: HTMLElement | null = null;
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!dropHint) {
      dropHint = document.createElement('div');
      dropHint.id = 'drop-hint';
      dropHint.textContent = 'Drop a Loom GeoJSON, .newey or .graphml file';
      document.body.append(dropHint);
    }
  });
  const clearHint = () => {
    dropHint?.remove();
    dropHint = null;
  };
  window.addEventListener('dragleave', (e) => e.relatedTarget === null && clearHint());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    clearHint();
    const f = e.dataTransfer?.files[0];
    if (f) await open(f.name, await f.text());
  });

  await openUrl(loomExamples[DEFAULT_EXAMPLE], 'wien.json');
}

main().catch((err) => {
  console.error(err);
  document.body.textContent = `Newey failed to start: ${err}`;
});
