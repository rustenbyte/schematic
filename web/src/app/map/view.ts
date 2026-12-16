import type { Detour, Part, Status } from './api';
import { crowded, FAR, nameWeight, type FarName } from './far';
import type { Layout, PlacedPart, Stub } from './layout';
import type { Drawing, Highlight, Point, Wire } from './model';
import {
  BOUNDARY,
  OTHER,
  ROW,
  ROWS_TOP,
  TAG_CHAR,
  at,
  combine,
  detourKey,
  reference,
  wireKey,
} from './model';
import { element, path, text } from './svg';

const ZONE = 260;
const REF_CHAR = 5.6;

/** A time as a drawing gives it: in milliseconds below a second. */
export function duration(seconds: number): string {
  if (seconds >= 1) {
    return `${seconds.toFixed(2)} s`;
  }
  const ms = seconds * 1000;
  return `${ms < 10 ? ms.toFixed(2) : ms.toFixed(1)} ms`;
}

/** What a flow's detours from one part into one library add up to: how many calls, and how long they took. */
export function detourTotal(detours: readonly Detour[]): string {
  const count = detours.reduce((sum, d) => sum + d.count, 0);
  const timed = detours.filter((d) => d.seconds !== null);
  const seconds = timed.reduce((sum, d) => sum + (d.seconds ?? 0), 0);
  return timed.length ? `×${count} · ${duration(seconds)}` : `×${count}`;
}

function letter(index: number): string {
  return String.fromCharCode(65 + (index % 26));
}

export interface SheetEvents {
  /** A part was clicked: show its details. */
  readonly part: (index: number) => void;
  /** A part was double-clicked, or Enter pressed on the one selected: go into it. */
  readonly open: (index: number) => void;
  /** A part was right-clicked, at a point of the window: offer what can be done with it. */
  readonly menu: (index: number, x: number, y: number) => void;
  readonly wire: (wire: Wire) => void;
  /** The sheet around the parts was clicked, at a point of the window: nothing is selected, or what is in reach of it. */
  readonly clear: (clientX: number, clientY: number) => void;
  readonly dragging: () => boolean;
}

type Focus = { readonly part: number } | { readonly wire: Wire } | null;

/** Draws one sheet: groups, wires with their junctions, parts with rows, pins and flags, and a flow's current. */
export class SheetView {
  private readonly svg: SVGSVGElement;
  private readonly events: SheetEvents;
  private adjacency = new Map<number, Wire[]>();
  private wires = new Map<string, Wire>();
  private selection: Highlight | null = null;
  /** Whether the sheet drawn stands in portrait: its calls run down. */
  private portrait = false;
  /** What Claude showed on this sheet: lit while nothing is hovered or selected, marked always. */
  private pointing: Highlight | null = null;
  /** Each part's name as a sheet shown small writes it, and the scale the names were last tidied at. */
  private names: FarName[] = [];
  private k = 1;
  private tidied = 0;
  private tidying = false;

  constructor(svg: SVGSVGElement, events: SheetEvents) {
    this.svg = svg;
    this.events = events;
  }

  draw(d: Drawing, layout: Layout, previous: ReadonlyMap<string, Point>): SVGGElement {
    this.svg.textContent = '';
    this.portrait = layout.orientation === 'portrait';
    const defs = element('defs', {}, this.svg);
    const minor = element(
      'pattern',
      { id: 'minor', width: 10, height: 10, patternUnits: 'userSpaceOnUse' },
      defs,
    );
    element('path', { d: 'M10 0H0V10', class: 'grid-minor' }, minor);
    const major = element(
      'pattern',
      { id: 'major', width: 50, height: 50, patternUnits: 'userSpaceOnUse' },
      defs,
    );
    element('rect', { width: 50, height: 50, fill: 'url(#minor)' }, major);
    element('path', { d: 'M50 0H0V50', class: 'grid-major' }, major);
    const view = element('g', {}, this.svg);
    const desk = element(
      'rect',
      {
        x: -8000,
        y: -8000,
        width: layout.width + 16000,
        height: layout.height + 16000,
        class: 'desk',
      },
      view,
    );
    const sheet = element(
      'rect',
      { x: 0, y: 0, width: layout.width, height: layout.height, class: 'sheet' },
      view,
    );
    for (const surface of [desk, sheet]) {
      surface.addEventListener('click', (event) => {
        if (!this.events.dragging()) {
          this.events.clear(event.clientX, event.clientY);
        }
      });
    }
    element(
      'rect',
      {
        x: 0,
        y: 0,
        width: layout.width,
        height: layout.height,
        fill: 'url(#major)',
        'pointer-events': 'none',
      },
      view,
    );
    this.frame(view, layout.width, layout.height);
    const groups = element('g', { class: 'fade' }, view);
    const wires = element('g', { class: 'fade' }, view);
    const parts = element('g', {}, view);
    const marks = element('g', { class: 'fade' }, view);
    for (const [id, group] of layout.groups) {
      const status = d.frames.get(id) ?? 'same';
      element(
        'rect',
        { x: group.x, y: group.y, width: group.w, height: group.h, rx: 6, class: `group ${status}` },
        groups,
      );
      text(groups, group.x + 14, group.y + 23, group.title, `group-title ${status}`);
    }
    this.layers(groups, marks, d, layout);
    if (layout.rail !== null) {
      const { x1, y1, x2, y2 } = layout.rail;
      element('line', { x1, y1, x2, y2, class: 'rail-line' }, groups);
      if (layout.orientation === 'portrait') {
        // Above the libraries down the right, in two lines, as the column is narrow.
        text(groups, x1 + 14, y1 + 14, 'LIBRARIES', 'rail-title');
        text(groups, x1 + 14, y1 + 27, 'calls go out and come back', 'rail-title');
      } else {
        text(groups, x2, y1 + 13, 'LIBRARIES · calls go out and come back', 'rail-title', {
          'text-anchor': 'end',
        });
      }
    }
    const flowing = d.facts !== null;
    this.svg.classList.toggle('flowing', flowing);
    this.svg.classList.toggle('comparing', d.comparison !== null);
    this.adjacency = new Map();
    this.wires = new Map(d.wires.map((wire) => [wireKey(wire), wire]));
    for (const wire of d.wires) {
      const route = layout.routes.get(wire.id);
      if (route === undefined || route.sections.length === 0) {
        continue;
      }
      for (const end of [wire.source, wire.target]) {
        this.adjacency.set(end, [...(this.adjacency.get(end) ?? []), wire]);
      }
      const stub = layout.stubs.get(wire.id);
      if (wire.detour) {
        if (stub !== undefined) {
          this.detour(wires, marks, wire, path(route.sections), stub, d);
        }
        continue;
      }
      const lit = flowing && wire.lit > 0;
      const status = combine(wire.statuses);
      const line = path(route.sections);
      if (lit) {
        element('path', { d: line, class: 'halo' }, wires);
      }
      element(
        'path',
        {
          d: line,
          class: `wire ${status}${lit ? ' lit' : ''}${wire.rises ? ' rises' : ''}${wire.http ? ' http' : ''}`,
          'data-wire': wire.id,
        },
        wires,
      );
      const hit = element('path', { d: line, class: 'hit' }, wires);
      hit.addEventListener('mouseenter', () => this.focus({ wire }));
      hit.addEventListener('mouseleave', () => this.focus(null));
      hit.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!this.events.dragging()) {
          this.events.wire(wire);
        }
      });
      for (const p of route.junctions) {
        element(
          'circle',
          {
            cx: p.x,
            cy: p.y,
            r: 2.3,
            class: `junction ${status}${lit ? ' lit' : ''}`,
            'data-wire': wire.id,
          },
          wires,
        );
      }
      const last = route.sections[route.sections.length - 1] ?? [];
      const a = last[last.length - 2];
      const b = last[last.length - 1];
      if (lit && wire.lit > 1 && a !== undefined && b !== undefined) {
        // Above the wire's last stretch, or beside it where it runs down into its part.
        if (a.x === b.x) {
          text(marks, a.x + 4, (a.y + b.y) / 2 + 3.5, `×${wire.lit}`, 'count');
        } else {
          text(marks, (a.x + b.x) / 2, Math.min(a.y, b.y) - 4, `×${wire.lit}`, 'count', {
            'text-anchor': 'middle',
          });
        }
      }
    }
    const calls = new Map<number, number>();
    for (const wire of d.wires) {
      for (const end of [wire.source, wire.target]) {
        calls.set(end, (calls.get(end) ?? 0) + wire.count);
      }
    }
    this.names = [...layout.parts].map(([index, placed]) => {
      const part = at(d.sheet.parts, index);
      return {
        index,
        x: placed.x + placed.w / 2,
        y: placed.y + placed.h / 2,
        letters: part.title.length,
        weight: nameWeight(part, calls.get(index) ?? 0),
      };
    });
    // A title over a box of parts is written larger: it takes the room of more letters, and no name is written over it.
    [...layout.groups.values()].forEach((group, n) => {
      this.names.push({ index: -1 - n, x: group.x + 14, y: group.y + 23, letters: group.title.length * 1.25, weight: 0, title: true });
    });
    this.tidied = 0;
    for (const [index, placed] of layout.parts) {
      const id = at(d.sheet.parts, index).id;
      const before = previous.get(id);
      const g = this.part(parts, index, placed, d);
      g.style.transform = `translate(${before?.x ?? placed.x}px, ${before?.y ?? placed.y}px)`;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          g.style.transform = `translate(${placed.x}px, ${placed.y}px)`;
        }),
      );
    }
    for (const [index, raised] of d.facts?.raises ?? []) {
      const placed = layout.parts.get(index);
      if (placed !== undefined) {
        text(
          marks,
          placed.x + placed.w,
          placed.y - 6,
          `raises ${[...raised].join(', ')}`,
          'fault',
          { 'text-anchor': 'end' },
        );
      }
    }
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        for (const layer of [groups, wires, marks]) {
          layer.classList.add('shown');
        }
      }),
    );
    this.focus(null);
    return view;
  }

  /**
   * The drawing is shown `k` times its size. Shown small (`FAR`), each part's name is written at one size on the
   * screen: the names that would be written over each other give way, the ones that matter less first.
   */
  scaled(k: number): void {
    this.k = k;
    if (k >= FAR || this.tidying) return;
    this.tidying = true;
    requestAnimationFrame(() => {
      this.tidying = false;
      this.tidy();
    });
  }

  private tidy(): void {
    if (this.k >= FAR || this.k === this.tidied) return;
    this.tidied = this.k;
    const out = crowded(this.names, this.k);
    for (const node of this.svg.querySelectorAll('[data-part]')) {
      node.classList.toggle('crowded', out.has(Number(node.getAttribute('data-part'))));
    }
  }

  /** Light the selected parts and wires, with the parts and wires next to them. */
  select(selection: Highlight | null): void {
    this.selection = selection;
    this.focus(null);
    // Enter and Space go to the part in focus: where a part of this drawing has it, it follows the selection.
    const one =
      selection !== null && selection.wires.length === 0 && selection.parts.length === 1
        ? selection.parts[0]
        : undefined;
    const active = document.activeElement;
    if (one !== undefined && active instanceof SVGElement && this.svg.contains(active)) {
      this.svg.querySelector<SVGGElement>(`[data-part="${one}"]`)?.focus({ preventScroll: true });
    }
  }

  /** Mark the parts and wires Claude showed, and light them alone while nothing else is chosen. */
  point(pointing: Highlight | null): void {
    this.pointing = pointing;
    this.focus(null);
  }

  /**
   * A detour: a stub up from the top of its part that loops back into it, tagged with the library; in portrait, out
   * from its right with the tag beside it. Its full wire to the library on the rail shows when the part, the library
   * or the detour is in focus, or when a flow took it.
   */
  private detour(
    layer: SVGGElement,
    marks: SVGGElement,
    wire: Wire,
    line: string,
    stub: Stub,
    d: Drawing,
  ): void {
    const lit = d.facts !== null && wire.lit > 0;
    const look = `${combine(wire.statuses)}${lit ? ' lit' : ''}`;
    element('path', { d: line, class: `detour ${look}`, 'data-wire': wire.id }, layer);
    const g = element('g', { class: `stub ${look}`, 'data-wire': wire.id }, layer);
    const { anchor: a, knee: k } = stub;
    const title = at(d.sheet.parts, wire.target).title;
    const taken = d.facts?.detours.get(detourKey(wire.source, wire.target));
    let hit: SVGElement;
    if (this.portrait) {
      // Out along the top, round the right, and back along the bottom into the part, arrow first.
      element(
        'path',
        { d: `M${a.x} ${a.y - 2.5}H${k.x}a2.5 2.5 0 0 1 0 5H${a.x + 4}`, class: 'stub-line' },
        g,
      );
      element('path', { d: `M${a.x} ${a.y + 2.5}l4.4 -2.4v4.8z`, class: 'stub-arrow' }, g);
      text(g, k.x + 6, a.y + 3.3, title, 'stub-tag');
      const width = title.length * TAG_CHAR;
      hit = element(
        'rect',
        { x: a.x, y: a.y - 6.5, width: k.x - a.x + 8 + width, height: 13, class: 'hit-box' },
        g,
      );
      if (lit && taken !== undefined) {
        text(marks, k.x + 6 + width + 6, a.y + 3.3, detourTotal(taken), 'count');
      }
    } else {
      // Out on the left, round the top, and back down on the right into the part, arrow first.
      element(
        'path',
        { d: `M${a.x - 2.5} ${a.y}V${k.y}a2.5 2.5 0 0 1 5 0V${a.y - 4}`, class: 'stub-line' },
        g,
      );
      element('path', { d: `M${a.x + 2.5} ${a.y}l-2.4 -4.4h4.8z`, class: 'stub-arrow' }, g);
      text(g, k.x, k.y - 6, title, 'stub-tag', { 'text-anchor': 'middle' });
      const half = Math.max(9, (title.length * TAG_CHAR) / 2 + 3);
      hit = element(
        'rect',
        { x: k.x - half, y: k.y - 16, width: 2 * half, height: a.y - k.y + 16, class: 'hit-box' },
        g,
      );
      if (lit && taken !== undefined) {
        text(marks, k.x, k.y - 18, detourTotal(taken), 'count', { 'text-anchor': 'middle' });
      }
    }
    hit.addEventListener('mouseenter', () => this.focus({ wire }));
    hit.addEventListener('mouseleave', () => this.focus(null));
    hit.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!this.events.dragging()) {
        this.events.wire(wire);
      }
    });
  }

  /** A library: a card with rounded corners and a dashed edge, as it is not the project's own, with who owns it. */
  private library(g: SVGGElement, part: Part, index: number, w: number, h: number): void {
    element('rect', { x: 0, y: 0, width: w, height: h, rx: 7, class: 'body' }, g);
    const ref = reference(part, index);
    const titleX = 9 + ref.length * REF_CHAR + 6;
    const y = part.owner ? 17.5 : h / 2 + 4.3;
    text(g, 9, y - 0.2, ref, 'ref');
    text(g, titleX, y, part.title, 'title');
    if (part.owner) {
      text(g, titleX, 32, part.owner, 'owner');
    }
  }

  private part(parent: SVGGElement, index: number, placed: PlacedPart, d: Drawing): SVGGElement {
    const part = at(d.sheet.parts, index);
    const rows = at(d.rows, index);
    const facts = d.facts;
    const warm = facts?.touched(index) ?? false;
    const change = d.comparison?.parts[index];
    const status = change?.status ?? 'same';
    const g = element(
      'g',
      {
        class: `part ${part.kind} ${status}${part.role === 'view' ? ' shown' : ''}${warm ? ' warm' : ''}`,
        'data-part': index,
        tabindex: 0,
        role: 'button',
        'aria-label': `${part.title}: details, Enter again to go into it, or the context menu key for more`,
      },
      parent,
    );
    g.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!this.events.dragging()) {
        this.events.part(index);
      }
    });
    g.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (!this.events.dragging()) {
        this.events.open(index);
      }
    });
    g.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        // The page's own Enter goes into the part selected: here the part in focus is what is meant.
        event.stopPropagation();
        const chosen = this.selection?.wires.length === 0 && this.selection.parts.length === 1 && this.selection.parts[0] === index;
        if (event.key === 'Enter' && chosen) this.events.open(index);
        else this.events.part(index);
      }
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        const box = g.getBoundingClientRect();
        this.events.menu(index, box.left + box.width / 2, box.top + box.height / 2);
      }
    });
    g.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.events.menu(index, event.clientX, event.clientY);
    });
    g.addEventListener('mouseenter', () => this.focus({ part: index }));
    g.addEventListener('mouseleave', () => this.focus(null));
    const { w, h } = placed;
    if (part.kind === 'library') {
      this.library(g, part, index, w, h);
      text(g, w / 2, h / 2, part.title, 'far-name');
      return g;
    }
    if (part.kind === 'module') {
      element('path', { d: `M0 0H${w - 8}L${w} 8V${h}H0Z`, class: 'body' }, g);
      element(
        'rect',
        { x: 0.6, y: 0.6, width: w - 9, height: rows === null ? h - 1.2 : 25, class: 'band' },
        g,
      );
    } else {
      element('rect', { x: 0, y: 0, width: w, height: h, rx: 1.5, class: 'body' }, g);
      if (part.role === 'view') {
        // A view is what a user sees: a screen, with a bezel inside its edge.
        element('rect', { x: 3, y: 3, width: w - 6, height: h - 6, rx: 0.8, class: 'bezel' }, g);
      } else if (part.kind === 'class') {
        element('path', { d: `M${w / 2 - 6} 0A6 6 0 0 0 ${w / 2 + 6} 0`, class: 'body' }, g);
      }
    }
    const ref = reference(part, index);
    const titleX = 9 + ref.length * REF_CHAR + 6;
    if (rows === null) {
      const named = part.kind === 'package' && part.technology !== '';
      const y = named ? h / 2 - 2.5 : h / 2 + 4.3;
      text(g, 9, y - 0.3, ref, 'ref');
      text(g, titleX, y, part.title, 'title');
      if (named) {
        text(g, titleX, y + 14.5, part.technology, 'owner');
      }
    } else {
      element('line', { x1: 0, y1: 26, x2: w, y2: 26, class: 'rule' }, g);
      text(g, 9, 17.3, ref, 'ref');
      text(g, titleX, 17.5, part.title, 'title');
      rows.forEach((row, r) => {
        const lit = facts?.rows.get(index)?.has(row) ?? false;
        const other = row === OTHER;
        const method = change?.methods[row] ?? 'same';
        const mark = method === 'added' ? '+ ' : method === 'removed' ? '− ' : method === 'changed' ? 'Δ ' : '';
        text(
          g,
          8,
          ROWS_TOP + r * ROW + 3.6,
          other ? 'other methods' : `${mark}${row}`,
          `row ${method}${other ? ' other' : ''}${lit ? ' lit' : ''}`,
        );
      });
    }
    // In portrait a part without rows takes its calls at its top and sends them from its bottom.
    const upright = rows === null && this.portrait;
    for (const [id, port] of placed.ports) {
      const entering = id.includes('|w|');
      if (upright) {
        this.upright(g, index, id, port.x + 0.5, entering ? 0 : h, entering ? -1 : 1, d);
      } else if (entering) {
        this.westPin(g, index, id, port.y, d);
      } else {
        this.eastPin(g, w, port.y);
      }
    }
    text(g, w / 2, h / 2, part.title, 'far-name');
    return g;
  }

  /** The sheet's border, with zones lettered down the side and numbered along the top, as a drawing has them. */
  private frame(parent: SVGGElement, width: number, height: number): void {
    const outer = 6;
    const inner = 18;
    element(
      'rect',
      { x: outer, y: outer, width: width - 2 * outer, height: height - 2 * outer, class: 'frame' },
      parent,
    );
    element(
      'rect',
      {
        x: inner,
        y: inner,
        width: width - 2 * inner,
        height: height - 2 * inner,
        class: 'frame-inner',
      },
      parent,
    );
    const columns = Math.max(1, Math.round((width - 2 * inner) / ZONE));
    const rows = Math.max(1, Math.round((height - 2 * inner) / ZONE));
    const across = (width - 2 * inner) / columns;
    const down = (height - 2 * inner) / rows;
    for (let c = 0; c < columns; c++) {
      const x = inner + c * across;
      if (c > 0) {
        element('line', { x1: x, y1: outer, x2: x, y2: inner, class: 'zone-tick' }, parent);
        element(
          'line',
          { x1: x, y1: height - inner, x2: x, y2: height - outer, class: 'zone-tick' },
          parent,
        );
      }
      text(parent, x + across / 2, 15.5, String(c + 1), 'zone');
      text(parent, x + across / 2, height - 8.5, String(c + 1), 'zone');
    }
    for (let r = 0; r < rows; r++) {
      const y = inner + r * down;
      if (r > 0) {
        element('line', { x1: outer, y1: y, x2: inner, y2: y, class: 'zone-tick' }, parent);
        element(
          'line',
          { x1: width - inner, y1: y, x2: width - outer, y2: y, class: 'zone-tick' },
          parent,
        );
      }
      text(parent, 12, y + down / 2 + 4, letter(r), 'zone');
      text(parent, width - 12, y + down / 2 + 4, letter(r), 'zone');
    }
  }

  /**
   * The layers of the folder's elements as columns inside its boundary, the top layer at the left: a level line
   * between each two columns, and each column marked at its foot with a datum symbol and its number. In portrait they
   * stand as rows, the top layer at the top: a level line between each two rows, and each row marked at its head, at
   * the right of the boundary.
   */
  private layers(lines: SVGGElement, labels: SVGGElement, d: Drawing, layout: Layout): void {
    const boundary = layout.groups.get(BOUNDARY);
    if (boundary === undefined) {
      return;
    }
    const portrait = this.portrait;
    // Each layer's span across the way the calls run: its left and right, or in portrait its top and bottom.
    const spans = new Map<number, { start: number; end: number }>();
    for (const [index, placed] of layout.parts) {
      const layer = at(d.layers, index);
      if (layer === null) {
        continue;
      }
      const start = portrait ? placed.y : placed.x;
      const end = portrait ? placed.y + placed.h : placed.x + placed.w;
      const span = spans.get(layer) ?? { start, end };
      spans.set(layer, { start: Math.min(span.start, start), end: Math.max(span.end, end) });
    }
    const ordered = [...spans].sort(([a], [b]) => a - b);
    const foot = boundary.y + boundary.h - 9;
    ordered.forEach(([layer, span], position) => {
      const before = ordered[position - 1]?.[1];
      if (before !== undefined) {
        const between = (before.end + span.start) / 2;
        const ends = portrait
          ? { x1: boundary.x + 4, y1: between, x2: boundary.x + boundary.w - 4, y2: between }
          : { x1: between, y1: boundary.y + 34, x2: between, y2: boundary.y + boundary.h - 4 };
        element('line', { ...ends, class: 'level-line' }, lines);
      }
      const label = `Layer ${layer}`;
      // In portrait the mark stands above the row, at the boundary's right, as the title holds its left.
      const x = portrait ? boundary.x + boundary.w - 14 - label.length * 5.6 - 9 : span.start + 5;
      const y = portrait ? span.start - 12 : foot;
      this.datum(labels, x, y);
      text(labels, x + 9, y, label, 'level-label');
    });
  }

  /** A datum symbol: a circle, quartered and half filled, standing on the line of text at `y`. */
  private datum(labels: SVGGElement, x: number, y: number): void {
    element('circle', { cx: x, cy: y - 4, r: 4.5, class: 'datum' }, labels);
    element(
      'path',
      {
        d: `M${x} ${y - 4}H${x + 4.5}A4.5 4.5 0 0 1 ${x} ${y + 0.5}ZM${x} ${y - 4}H${x - 4.5}A4.5 4.5 0 0 1 ${x} ${y - 8.5}Z`,
        class: 'datum-fill',
      },
      labels,
    );
  }

  private westPin(g: SVGGElement, index: number, id: string, y: number, d: Drawing): void {
    element('line', { x1: -6, y1: y, x2: 0, y2: y, class: 'pin' }, g);
    element('circle', { cx: -6, cy: y, r: 1.8, class: 'dot' }, g);
    if (d.facts?.entries.has(`${index}|${id.slice(id.lastIndexOf('|') + 1)}`)) {
      element('circle', { cx: -20, cy: y, r: 6, class: 'entry' }, g);
      element('path', { d: `M-23.5 ${y}q1.75 -4 3.5 0t3.5 0`, class: 'entry' }, g);
      element('line', { x1: -14, y1: y, x2: -6, y2: y, class: 'entry' }, g);
    }
  }

  private eastPin(g: SVGGElement, w: number, y: number): void {
    element('line', { x1: w, y1: y, x2: w + 6, y2: y, class: 'pin' }, g);
    element('circle', { cx: w + 6, cy: y, r: 1.8, class: 'dot' }, g);
  }

  /**
   * A pin at the top of a part (`out` -1), where a call enters, or at its bottom (`out` 1), where one leaves; a
   * flow's entry is marked above the pin it entered at.
   */
  private upright(
    g: SVGGElement,
    index: number,
    id: string,
    x: number,
    edge: number,
    out: number,
    d: Drawing,
  ): void {
    const tip = edge + 6 * out;
    element('line', { x1: x, y1: edge, x2: x, y2: tip, class: 'pin' }, g);
    element('circle', { cx: x, cy: tip, r: 1.8, class: 'dot' }, g);
    if (out < 0 && d.facts?.entries.has(`${index}|${id.slice(id.lastIndexOf('|') + 1)}`)) {
      element('circle', { cx: x, cy: -20, r: 6, class: 'entry' }, g);
      element('path', { d: `M${x - 3.5} -20q1.75 -4 3.5 0t3.5 0`, class: 'entry' }, g);
      element('line', { x1: x, y1: -14, x2: x, y2: -6, class: 'entry' }, g);
    }
  }

  private focus(hovered: Focus): void {
    const selected = this.selection;
    const selectedParts = new Set(selected?.parts ?? []);
    const selectedWires = new Set(
      (selected?.wires ?? []).flatMap((key) => this.wires.get(key)?.id ?? []),
    );
    const pointedParts = new Set(this.pointing?.parts ?? []);
    const pointedWires = new Set(
      (this.pointing?.wires ?? []).flatMap((key) => this.wires.get(key)?.id ?? []),
    );
    // The calls between two parts shown are shown with them.
    for (const wire of this.wires.values()) {
      if (pointedParts.has(wire.source) && pointedParts.has(wire.target)) pointedWires.add(wire.id);
    }
    const parts = new Set<number>();
    const wires = new Set<string>();
    const nearPart = (part: number): void => {
      parts.add(part);
      for (const wire of this.adjacency.get(part) ?? []) {
        wires.add(wire.id);
        parts.add(wire.source);
        parts.add(wire.target);
      }
    };
    const nearWire = (wire: Wire): void => {
      wires.add(wire.id);
      parts.add(wire.source);
      parts.add(wire.target);
    };
    if (hovered !== null) {
      if ('part' in hovered) {
        nearPart(hovered.part);
      } else {
        nearWire(hovered.wire);
      }
    } else if (selected !== null) {
      selectedParts.forEach(nearPart);
      for (const key of selected.wires) {
        const wire = this.wires.get(key);
        if (wire !== undefined) {
          nearWire(wire);
        }
      }
    } else {
      pointedParts.forEach((part) => parts.add(part));
      for (const wire of this.wires.values()) {
        if (pointedWires.has(wire.id)) {
          nearWire(wire);
        }
      }
    }
    this.svg.classList.toggle('focusing', parts.size > 0 || wires.size > 0);
    for (const node of this.svg.querySelectorAll('[data-part]')) {
      const index = Number(node.getAttribute('data-part'));
      node.classList.toggle('near', parts.has(index));
      node.classList.toggle('selected', selectedParts.has(index));
      node.classList.toggle('pointed', pointedParts.has(index));
    }
    for (const node of this.svg.querySelectorAll('[data-wire]')) {
      const id = node.getAttribute('data-wire') ?? '';
      node.classList.toggle('near', wires.has(id));
      node.classList.toggle('selected', selectedWires.has(id));
      node.classList.toggle('pointed', pointedWires.has(id));
    }
  }
}
