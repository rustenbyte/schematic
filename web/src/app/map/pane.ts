import type { FlowPath, FunctionRef, Level, Sheet, SheetComparison, SheetFlows } from './api';
import { LEVELS, type Fetch } from './api';
import { LayoutEngine } from './layout';
import type { Drawing, Grouping, Highlight, Choice, Orientation, Point } from './model';
import { at, drawing, elkGraph, highlight, pickPart, pickWire } from './model';
import { readableTest } from './names';
import type { Node, SheetAt } from './tree';
import { pathTo } from './tree';
import { SheetView } from './view';
import { Viewport } from './viewport';

export const LEVEL_TITLES: Readonly<Record<Level, string>> = {
  context: 'Context',
  container: 'Container',
  component: 'Component',
  code: 'Code',
};
export const NO_FLOWS: SheetFlows = { functions: [], flows: [] };

function html<K extends keyof HTMLElementTagNameMap>(
  name: K,
  text = '',
  className = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(name);
  node.textContent = text;
  if (className) {
    node.className = className;
  }
  return node;
}

/** What a title block says about a sheet drawn at a level. */
export interface TitleInfo {
  readonly level: Level;
  readonly title: string;
  readonly number: number;
  readonly count: number;
  readonly head: string;
  readonly base: string | null;
  readonly changed: number;
  readonly parts: number;
  readonly wires: number;
  readonly flow: string | null;
  readonly lit: number;
}

/** The title of a sheet: the project, then each folder down to it. */
export function sheetTitle(project: string, nodes: readonly Node[], sheetId: string): string {
  return [
    project,
    ...pathTo(nodes, sheetId)
      .slice(1)
      .map((step) => step.id.slice(step.id.lastIndexOf('.') + 1)),
  ].join(' / ');
}

/** Fill a title block: what the sheet is, which states it shows, what it holds, and the flow shown on it. */
export function fillTitleBlock(target: HTMLElement, info: TitleInfo): void {
  const cell = (key: string, value: string, className = '', valueClass = ''): HTMLDivElement => {
    const found = html('div', '', `cell ${className}`);
    found.append(html('span', key, 'key'), html('span', value, `value ${valueClass}`));
    return found;
  };
  const rows: HTMLDivElement[][] = [
    [
      cell(LEVEL_TITLES[info.level], info.title, 'double', 'title'),
      cell('Sheet', `${info.number} of ${info.count}`),
    ],
    info.base === null
      ? [
          cell('State', info.head),
          cell('Parts', String(info.parts)),
          cell('Wires', String(info.wires)),
        ]
      : [
          cell('State', info.head),
          cell('Compared with', info.base),
          cell('Changes', String(info.changed), '', info.changed ? 'changed' : ''),
        ],
  ];
  if (info.flow !== null) {
    rows.push([
      cell('Flow', readableTest(info.flow).name, 'double', 'current'),
      cell('Calls', String(info.lit), '', 'current'),
    ]);
  }
  rows.forEach((row, r) => {
    row.at(-1)?.classList.add('end');
    for (const found of row) {
      found.classList.toggle('last-row', r === rows.length - 1);
    }
  });
  target.replaceChildren(...rows.flat());
}

/** A sheet as a pane draws it now: what the details panel reads of it. */
export interface Drawn {
  readonly sheet: Sheet;
  readonly drawing: Drawing;
  readonly comparison: SheetComparison | null;
  /** The function table of the sheet's flows. */
  readonly functions: readonly FunctionRef[];
  readonly flows: number;
  readonly flow: FlowPath | null;
  readonly expanded: ReadonlySet<number>;
  readonly highlight: Highlight | null;
}

/** What the page tells the pane beside: the states, the folder tree, the grouping, how it stands and the flow chosen. */
export interface PaneSource {
  readonly head: string;
  readonly headLabel: string;
  readonly base: string | null;
  readonly baseLabel: string | null;
  readonly recorded: boolean;
  readonly grouping: Grouping;
  readonly orientation: Orientation;
  readonly flow: string | null;
  readonly project: string;
  readonly nodes: readonly Node[];
}

export interface PaneEvents {
  /** A part or a wire of the sheet beside was clicked, or nothing: show its details. */
  readonly select: (pick: Choice | null) => void;
  /** A part of the sheet beside was double-clicked, or Enter pressed on the one selected: go into it there. */
  readonly open: (index: number) => void;
  /** A part of the sheet beside was right-clicked, at a point of the window. */
  readonly menu: (index: number, x: number, y: number) => void;
  readonly close: () => void;
  readonly level: (level: Level) => void;
  readonly fail: (error: unknown) => void;
}

function part(value: string): string {
  return encodeURIComponent(value);
}

/**
 * The sheet beside the open one, at the right of the stage: another folder or level, drawn as the open sheet is,
 * with the chosen flow lit on it too, so a flow can be followed from one sheet into the next.
 */
export class SidePane {
  private readonly box = html('section', '', 'pane');
  private readonly svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly titleBlock = html('div', '', 'title-block');
  private readonly levelButtons: HTMLButtonElement[];
  private readonly engine = new LayoutEngine();
  private readonly viewport = new Viewport(this.svg, this.svg);
  private readonly view: SheetView;
  private readonly source: () => PaneSource;
  private readonly events: PaneEvents;
  private readonly expanded = new Set<number>();
  private sheet: Sheet | null = null;
  private level: Level = 'container';
  private comparison: SheetComparison | null = null;
  private flows: SheetFlows = NO_FLOWS;
  private current: Drawing | null = null;
  private pick: Choice | null = null;
  private placed = new Map<string, Point>();
  private orientation: Orientation | null = null;
  private size = { width: 0, height: 0 };
  private run = 0;

  private readonly fetch: Fetch;

  constructor(stage: HTMLElement, source: () => PaneSource, events: PaneEvents, fetch: Fetch) {
    this.fetch = fetch;
    this.source = source;
    this.events = events;
    this.box.hidden = true;
    this.box.setAttribute('aria-label', 'Sheet beside');
    this.svg.setAttribute('aria-label', 'Sheet beside');
    this.view = new SheetView(this.svg, {
      part: (index) =>
        this.events.select(this.current === null ? null : pickPart(this.current, index)),
      open: (index) => this.events.open(index),
      menu: (index, x, y) => this.events.menu(index, x, y),
      wire: (wire) =>
        this.events.select(this.current === null ? null : pickWire(this.current, wire)),
      clear: () => this.events.select(null),
      dragging: () => this.viewport.dragging,
    });
    this.viewport.onScale((k) => this.view.scaled(k));
    const tools = html('div', '', 'toolbar pane-tools');
    const levels = html('div', '', 'segmented');
    levels.setAttribute('role', 'group');
    levels.setAttribute('aria-label', 'C4 level of the sheet beside');
    this.levelButtons = LEVELS.map((level) => {
      const button = html('button', LEVEL_TITLES[level]);
      button.addEventListener('click', () => this.events.level(level));
      return button;
    });
    levels.append(...this.levelButtons);
    const fit = html('button', 'Fit', 'tool');
    fit.addEventListener('click', () => this.fit());
    const close = html('button', 'Close', 'tool');
    close.addEventListener('click', () => this.events.close());
    tools.append(levels, html('span', '', 'divider'), fit, close);
    this.box.append(this.svg, tools, this.titleBlock);
    stage.append(this.box);
  }

  /** The sheet beside, or null when none is open. */
  get shown(): SheetAt | null {
    return this.box.hidden || this.sheet === null
      ? null
      : { sheet: this.sheet.id, level: this.level };
  }

  /** What the details panel shows of the sheet beside: the sheet as drawn, and what is selected on it. */
  get drawn(): Drawn | null {
    if (this.sheet === null || this.current === null || this.box.hidden) {
      return null;
    }
    return {
      sheet: this.sheet,
      drawing: this.current,
      comparison: this.comparison,
      functions: this.flows.functions,
      flows: this.flows.flows.length,
      flow: this.lit(),
      expanded: this.expanded,
      highlight: highlight(this.pick, this.current),
    };
  }

  /** The parts of the sheet beside, as the open sheet takes the place of the one beside when walking on. */
  get parts(): Sheet['parts'] {
    return this.sheet?.parts ?? [];
  }

  /** Select a part or a wire of the sheet beside, or nothing. */
  select(pick: Choice | null): void {
    this.pick = pick;
    this.view.select(this.current === null ? null : highlight(pick, this.current));
  }

  /** The chosen flow, as it ran on the sheet beside; null when it did not run there. */
  private lit(): FlowPath | null {
    const test = this.source().flow;
    return test === null ? null : (this.flows.flows.find((found) => found.test === test) ?? null);
  }

  async show(target: SheetAt): Promise<void> {
    const source = this.source();
    const head = part(source.head);
    const level = `?level=${target.level}`;
    if (source.base === null) {
      this.comparison = null;
      this.sheet = await this.fetch<Sheet>(`states/${head}/sheets/${part(target.sheet)}${level}`);
    } else {
      this.comparison = await this.fetch<SheetComparison>(
        `compare/${part(source.base)}/${head}/sheets/${part(target.sheet)}${level}`,
      );
      this.sheet = this.comparison.sheet;
    }
    const inHead = source.nodes.some((node) => node.id === target.sheet);
    this.flows =
      source.recorded && inHead
        ? await this.fetch<SheetFlows>(`states/${head}/sheets/${part(target.sheet)}/flows${level}`)
        : NO_FLOWS;
    if (this.sheet.id !== this.current?.sheet.id) {
      this.pick = null;
    }
    this.level = target.level;
    this.expanded.clear();
    if (target.level === 'code') {
      this.sheet.parts.forEach((found, index) => {
        if (found.methods.length > 0 && found.kind !== 'library') {
          this.expanded.add(index);
        }
      });
    }
    this.placed = new Map();
    this.box.hidden = false;
    for (const [n, button] of this.levelButtons.entries()) {
      button.setAttribute('aria-pressed', String(LEVELS[n] === target.level));
    }
    await this.redraw(true);
  }

  /** Draw the sheet beside again, with the grouping, the orientation and the flow the page has now. */
  async redraw(fit: boolean): Promise<void> {
    const sheet = this.sheet;
    if (sheet === null || this.box.hidden) {
      return;
    }
    const source = this.source();
    const run = ++this.run;
    const flow = this.lit();
    // Stood the other way, it is laid out afresh rather than in the order it had.
    if (source.orientation !== this.orientation) {
      this.placed = new Map();
      this.orientation = source.orientation;
    }
    const state = {
      grouping: source.grouping,
      expanded: this.expanded,
      flow,
      orientation: source.orientation,
    };
    const d = drawing(sheet, state, this.flows.functions, this.comparison);
    const layout = await this.engine.arrange(elkGraph(d, state, this.placed));
    if (run !== this.run) {
      return;
    }
    this.viewport.attach(this.view.draw(d, layout, this.placed));
    this.view.select(highlight(this.pick, d));
    this.current = d;
    this.size = { width: layout.width, height: layout.height };
    if (fit) {
      this.fit();
    }
    this.placed = new Map(
      [...layout.parts].map(([index, placed]) => [
        at(sheet.parts, index).id,
        { x: placed.x, y: placed.y },
      ]),
    );
    const nodes = source.nodes;
    const changed =
      this.comparison === null
        ? 0
        : [...this.comparison.parts.map((p) => p.status), ...this.comparison.calls].filter(
            (s) => s !== 'same',
          ).length;
    fillTitleBlock(this.titleBlock, {
      level: this.level,
      title: sheetTitle(source.project, nodes, sheet.id),
      number: Math.max(1, nodes.findIndex((node) => node.id === sheet.id) + 1),
      count: nodes.length,
      head: source.headLabel,
      base: source.baseLabel,
      changed,
      parts: layout.parts.size,
      wires: d.wires.length,
      flow: flow?.test ?? null,
      lit: d.wires.reduce((sum, w) => sum + w.lit, 0),
    });
  }

  hide(): void {
    this.box.hidden = true;
    this.sheet = null;
    this.current = null;
    this.pick = null;
  }

  fit(): void {
    if (this.size.width > 0) {
      this.viewport.fit(this.size.width, this.size.height);
    }
  }

  /** Show or hide the methods of a part as rows. */
  async toggle(index: number): Promise<void> {
    if (at(this.parts, index).methods.length === 0 || at(this.parts, index).kind === 'library') {
      return;
    }
    if (!this.expanded.delete(index)) {
      this.expanded.add(index);
    }
    await this.redraw(false);
  }
}
