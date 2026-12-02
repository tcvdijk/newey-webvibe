import brushIcon from '../../assets/brush_select.png';
import lassoIcon from '../../assets/lasso_select.svg';
import rectIcon from '../../assets/square_select.png';
import { Weights } from '../model/network';
import { AssignMethod } from '../solve/portAssignment';
import { runBusy } from './busy';
import { Editor, Tool } from './editor';

interface SliderSpec {
  label: string;
  min: number;
  max: number;
  step: number;
  get: () => number;
  /** Called (at most once per frame) while dragging. */
  onInput: (value: number) => void;
  /** Called when the drag ends. */
  onCommit: (value: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

function slider(spec: SliderSpec) {
  const input = el('input', { type: 'range', min: String(spec.min), max: String(spec.max), step: String(spec.step) });
  const output = el('output');
  const wrap = el('div', { className: 'slider' }, el('label', {}, spec.label, output), input);
  const show = (v: number) => (output.textContent = spec.step < 1 ? v.toFixed(1) : String(v));
  let pending: number | null = null;
  input.addEventListener('input', () => {
    show(Number(input.value));
    if (pending === null) {
      pending = requestAnimationFrame(() => {
        pending = null;
        spec.onInput(Number(input.value));
      });
    }
  });
  input.addEventListener('change', () => {
    if (pending !== null) {
      cancelAnimationFrame(pending);
      pending = null;
      spec.onInput(Number(input.value));
    }
    spec.onCommit(Number(input.value));
  });
  const sync = () => {
    input.value = String(spec.get());
    show(spec.get());
  };
  return {
    el: wrap,
    sync,
    setDisabled(d: boolean) {
      input.disabled = d;
      wrap.classList.toggle('disabled', d);
    },
  };
}

const WEIGHT_SLIDERS: { key: keyof Weights; label: string; max: number; step: number }[] = [
  { key: 'bend', label: 'Bend penalty', max: 5, step: 0.1 },
  { key: 'labelHor', label: 'Label horizontal weight', max: 200, step: 1 },
  { key: 'labelSameSide', label: 'Label same-side weight', max: 100, step: 1 },
];

/** Which global weights each method uses. */
const METHOD_WEIGHTS: Record<AssignMethod, (keyof Weights)[]> = {
  rounding: [],
  matching: ['labelHor'],
  ilp: ['bend', 'labelHor', 'labelSameSide'],
};

export class Sidebar {
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private groupList = el('div', { className: 'group-list' });
  private addGroupButton!: HTMLButtonElement;
  private syncers: (() => void)[] = [];

  constructor(
    readonly root: HTMLElement,
    readonly ed: Editor,
  ) {
    this.build();
    ed.on((c) => {
      if (c !== 'render') this.update();
    });
  }

  private build(): void {
    const ed = this.ed;
    const tools = el('div', { className: 'tools' });
    for (const [tool, icon, title, png] of [
      ['rect', rectIcon, 'Rectangle select', true],
      ['lasso', lassoIcon, 'Lasso select', false],
      ['brush', brushIcon, 'Brush select', true],
    ] as const) {
      const b = el('button', { title, className: png ? 'png' : '' }, el('img', { src: icon, alt: title }));
      b.addEventListener('click', () => {
        ed.tool = tool;
        ed.selectGroup(null);
      });
      this.toolButtons.set(tool, b);
      tools.append(b);
    }

    this.addGroupButton = el('button', { textContent: 'Add group', title: 'Save the current selection as a group' });
    this.addGroupButton.addEventListener('click', () => {
      const name = prompt('Group name')?.trim();
      if (name) ed.addGroup(name);
    });
    // Both act on the selection (or selected group) if there is one, else on the whole map.
    const apply = el('button', { className: 'primary' });
    apply.addEventListener('click', () =>
      runBusy('Assigning ports…', () => {
        if (ed.solvePorts()) ed.checkpoint(ed.group ? 'Optimise selection' : 'Optimise map');
      }),
    );
    const fix = el('button');
    fix.addEventListener('click', () =>
      runBusy('Placing labels…', () => {
        if (ed.fixOverlaps(ed.group ?? undefined)) {
          ed.relayout();
          ed.checkpoint(ed.group ? 'Fix label overlap in selection' : 'Fix label overlap');
        }
      }),
    );
    this.syncers.push(() => {
      const sel = !!ed.group;
      apply.textContent = sel ? 'Optimise selection' : 'Optimise whole map';
      apply.title = sel
        ? 'Port assignment for the selected stations (the rest stays as it is), then layout'
        : 'Port assignment and layout for the whole map';
      fix.textContent = sel ? 'Fix label overlap in selection' : 'Fix label overlap';
      fix.title = sel ? 'Move only the labels of the selected stations' : 'Move any label to remove overlaps';
    });

    // Port assignment
    const method = el('select');
    for (const [value, text] of [
      ['ilp', 'Global (ILP)'],
      ['matching', 'Matching (per station)'],
      ['rounding', 'Rounding'],
    ]) {
      method.append(el('option', { value, textContent: text }));
    }
    method.addEventListener('change', () => ed.setMethod(method.value as AssignMethod));
    this.syncers.push(() => (method.value = ed.settings.method));
    const weightSliders = WEIGHT_SLIDERS.map((w) => {
      const s = slider({
        label: w.label,
        min: 0,
        max: w.max,
        step: w.step,
        get: () => ed.settings.weights[w.key],
        onInput: (v) => ed.setGlobalWeight(w.key, v),
        onCommit: () => ed.checkpoint(`Change ${w.label.toLowerCase()}`),
      });
      this.syncers.push(() => {
        s.sync();
        s.setDisabled(!METHOD_WEIGHTS[ed.settings.method].includes(w.key));
      });
      return s.el;
    });

    // Layout
    const minLen = slider({
      label: 'Min edge length',
      min: 20,
      max: 150,
      step: 1,
      get: () => ed.settings.minEdgeLength,
      onInput: (v) => ed.setMinEdgeLength(v),
      onCommit: () => ed.checkpoint('Change min edge length'),
    });
    const labelDist = slider({
      label: 'Label distance',
      min: 0,
      max: 50,
      step: 1,
      get: () => ed.settings.labelDist,
      onInput: (v) => ed.setLabelDist(v),
      onCommit: () => ed.checkpoint('Change label distance'),
    });
    this.syncers.push(minLen.sync, labelDist.sync);

    // View
    const fit = el('button', { textContent: 'Zoom to fit' });
    fit.addEventListener('click', () => ed.zoomToFit());
    const bg = el('input', { type: 'checkbox' });
    bg.addEventListener('change', () => {
      ed.showBackground = bg.checked;
      ed.emit('render');
    });

    const metro = el('input', { type: 'checkbox', checked: ed.metroStyle });
    metro.addEventListener('change', () => {
      ed.metroStyle = metro.checked;
      ed.emit('render');
    });

    this.root.append(
      tools,
      el('div', { className: 'section-title' }, 'Groups'),
      this.groupList,
      el('div', { className: 'actions' }, this.addGroupButton, apply, fix),
      el('details', { open: true }, el('summary', {}, 'Port assignment'), method, ...weightSliders),
      el('details', {}, el('summary', {}, 'Layout'), minLen.el, labelDist.el),
      el(
        'details',
        {},
        el('summary', {}, 'View'),
        fit,
        el('label', { className: 'check' }, bg, 'Show original geography'),
        el('label', { className: 'check' }, metro, 'Metro-map style'),
      ),
      el('details', {}, el('summary', {}, 'Help'), help()),
    );
  }

  private update(): void {
    const ed = this.ed;
    if (!ed.project) return;
    for (const [tool, b] of this.toolButtons) b.classList.toggle('active', ed.tool === tool && !ed.groupId);
    this.addGroupButton.disabled = !ed.tempGroup;
    for (const s of this.syncers) s();
    this.renderGroups();
  }

  private renderGroups(): void {
    const ed = this.ed;
    this.groupList.replaceChildren();
    for (const g of ed.project.groups) {
      const selected = g.id === ed.groupId;
      const remove = el('button', { className: 'remove', textContent: '×', title: 'Remove group' });
      remove.addEventListener('click', (e) => {
        e.stopPropagation();
        ed.removeGroup(g.id);
      });
      const row = el(
        'div',
        { className: 'row' },
        swatch(g.color),
        el('span', { className: 'name', textContent: g.name }),
        remove,
      );
      const item = el('div', { className: `group-item${selected ? ' selected' : ''}` }, row);
      row.addEventListener('click', () => ed.selectGroup(selected ? null : g.id));
      if (selected && ed.group) {
        const group = ed.group;
        const sliders = el('div', { className: 'sliders' });
        for (const w of WEIGHT_SLIDERS) {
          const s = slider({
              label: w.label,
              min: 0,
              max: w.max,
              step: w.step,
              get: () => group.weights[w.key],
              onInput: (v) => ed.setGroupWeight(w.key, v),
              onCommit: () => {
                ed.groupShowLabels = false;
                ed.checkpoint(`Change ${w.label.toLowerCase()} of ${g.name}`);
              },
            });
          s.sync();
          sliders.append(s.el);
        }
        item.append(sliders);
      }
      this.groupList.append(item);
    }
  }
}

function help(): HTMLElement {
  const div = el('div', { className: 'hint' });
  div.innerHTML = `
    <p><b>Pan</b>: middle-drag, space+drag or two-finger scroll. <b>Zoom</b>: wheel or pinch.</p>
    <p><b>Reassign</b>: drag from a port of a station to a free port (shift: this end only).
    Drag a label to move it around its station.</p>
    <p><b>Drag a station</b> to pull its line towards the mouse.
    <b>Double-click</b> a port to straighten the line from there. <b>Right-click</b> a station or port for more.</p>
    <p><b>Select</b> stations with the tools above to get group handles; optimising then changes only the selection.</p>`;
  return div;
}

function swatch(color: string | null): HTMLElement {
  const s = el('span', { className: 'swatch' });
  if (color) s.style.background = color;
  else s.style.visibility = 'hidden';
  return s;
}
