import type {
  Call,
  DataType,
  Detour,
  FlowPath,
  FunctionRef,
  Level,
  Part,
  PartDetail,
  Sheet,
  SheetComparison,
  SheetIndex,
  Signature,
  State,
  Status,
} from './api';
import type { Drawing, PartRow, Wire } from './model';
import { at, combine, detourKey, partRows, reference } from './model';
import { QUALIFIED, isNothing, lastName, readableTest, relativePath, shortName } from './names';
import { besideOf } from './tree';
import { duration } from './view';

export interface PanelContext {
  readonly index: SheetIndex;
  readonly sheet: Sheet;
  readonly drawing: Drawing;
  /** The function table of the sheet's flows, which a detour names its caller in. */
  readonly functions: readonly FunctionRef[];
  readonly flow: FlowPath | null;
  readonly flows: number;
  readonly expanded: ReadonlySet<number>;
  readonly comparison: SheetComparison | null;
  readonly base: State | null;
  readonly head: State;
  /** On a phone: no sheet opens beside, and Go there is Open. */
  readonly phone: boolean;
}

const STATUS_NAMES: Readonly<Record<Status, string>> = {
  same: '',
  added: 'Added',
  removed: 'Removed',
  changed: 'Changed',
};

function count(statuses: readonly Status[], wanted: Status): Fact {
  const found = statuses.filter((status) => status === wanted).length;
  return [STATUS_NAMES[wanted], String(found), found ? wanted : ''];
}

/** What the calls on a wire carry, one signature per call of the wire, and the classes they are made of. */
export interface WireData {
  readonly signatures: readonly (Signature | null)[];
  readonly types: readonly DataType[];
}

export interface PanelEvents {
  /** Open the sheet a part stands for in the pane it is in. */
  readonly go: (index: number) => void;
  /** Open the sheet a part stands for beside the pane it is in. */
  readonly beside: (index: number) => void;
  readonly selectPart: (index: number) => void;
  readonly toggle: (index: number) => void;
  readonly clearFlow: () => void;
  /** Put what the panel shows into a chat, to ask Claude about it. */
  readonly ask: () => void;
}

const ROLE_NAMES: Readonly<Record<string, string>> = {
  view: 'View',
  service: 'Service',
  internal: 'Internal class',
  module: 'Module',
  package: 'Folder',
  library: 'Library',
};

const LEVEL_NAMES: Readonly<Record<Level, string>> = {
  context: 'Context',
  container: 'Container',
  component: 'Component',
  code: 'Code',
};

type Content = Node | string | null;

interface Mark {
  readonly text: string;
  readonly kind?: string;
}

type Fact = readonly [string, string] | readonly [string, string, string];

function node<K extends keyof HTMLElementTagNameMap>(
  name: K,
  children: readonly Content[] = [],
  className = '',
): HTMLElementTagNameMap[K] {
  const found = document.createElement(name);
  if (className) {
    found.className = className;
  }
  for (const child of children) {
    if (child !== null) {
      found.append(child);
    }
  }
  return found;
}

/** Writes a docstring as paragraphs, with `code` in backticks set as code. */
function prose(text: string): HTMLElement {
  const box = node('div', [], 'doc');
  for (const paragraph of text.split(/\n\s*\n/)) {
    const p = node('p');
    paragraph
      .replace(/\s+/g, ' ')
      .trim()
      .split('`')
      .forEach((piece, index) => {
        p.append(index % 2 === 1 ? node('code', [piece]) : piece);
      });
    box.append(p);
  }
  return box;
}

function firstParagraph(text: string): string {
  return (text.split(/\n\s*\n/)[0] ?? text).replace(/\s+/g, ' ').trim();
}

function tally<K>(entries: Iterable<readonly [K, number]>): Map<K, number> {
  const counts = new Map<K, number>();
  for (const [key, count] of entries) {
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  return counts;
}

/** The detail panel: what the selected part, wire or flow is, or what the sheet holds when nothing is selected. */
export class Inspector {
  private readonly box: HTMLElement;
  private readonly events: PanelEvents;

  constructor(box: HTMLElement, events: PanelEvents) {
    this.box = box;
    this.events = events;
  }

  showSheet(c: PanelContext): void {
    const sheet = c.sheet;
    const tally = (outside: boolean, role: string): number =>
      sheet.parts.filter((p) => p.outside === outside && p.role === role).length;
    const present = (rows: readonly (readonly [string, number])[]): [string, string][] =>
      rows.filter(([, n]) => n > 0).map(([name, n]): [string, string] => [name, String(n)]);
    const across = (call: Call): boolean =>
      at(sheet.parts, call.source).outside !== at(sheet.parts, call.target).outside;
    const sum = (calls: readonly Call[]): string =>
      String(calls.reduce((total, call) => total + call.count, 0));
    const inside = present([
      ['Folders', tally(false, 'package')],
      ['Views', tally(false, 'view')],
      ['Services', tally(false, 'service')],
      ['Internal classes', tally(false, 'internal')],
      ['Modules', tally(false, 'module')],
    ]);
    const outside = present([
      ['Folders', tally(true, 'package')],
      ['Files', tally(true, 'module')],
      ['Libraries', tally(true, 'library')],
    ]);
    const own = c.index.sheets.find((found) => found.id === sheet.id);
    const holder = c.index.sheets.find((found) => found.id === own?.parent);
    const layers: [string, string][] = [
      ...present([
        ['Here', new Set(sheet.parts.flatMap((p) => (p.layer === null ? [] : [p.layer]))).size],
      ]),
      ...(own?.layer != null && holder !== undefined
        ? [['This folder', `${own.layer} in ${holder.title}`] as [string, string]]
        : []),
    ];
    const calls: [string, string][] = [
      ['Inside', sum(sheet.calls.filter((call) => !across(call)))],
      ['Across the boundary', sum(sheet.calls.filter(across))],
      ['Flows', String(c.flows)],
    ];
    const level = LEVEL_NAMES[sheet.level];
    const comparison = c.comparison;
    if (comparison === null || c.base === null) {
      this.replace(
        this.head([{ text: level }, { text: c.head.label }], sheet.title, null),
        this.partList(c),
        this.section('Inside', this.facts(inside)),
        outside.length ? this.section('Outside', this.facts(outside)) : null,
        layers.length ? this.section('Layers', this.facts(layers)) : null,
        this.section('Calls', this.facts(calls)),
      );
      return;
    }
    const parts = comparison.parts.map((part) => part.status);
    const kinds: readonly Status[] = ['added', 'removed', 'changed'];
    this.replace(
      this.head(
        [{ text: level }, { text: `${c.base.label} to ${c.head.label}`, kind: 'changed' }],
        sheet.title,
        null,
      ),
      this.partList(c),
      this.section('Part changes', this.facts(kinds.map((kind) => count(parts, kind)))),
      this.section('Calls', this.facts(kinds.map((kind) => count(comparison.calls, kind)))),
    );
  }

  showFlow(c: PanelContext, flow: FlowPath): void {
    const facts = c.drawing.facts;
    const words =
      flow.name === flow.test ? readableTest(flow.test) : { name: flow.name, param: '' };
    const raised = [...(facts?.raises ?? [])].flatMap(([index, names]) =>
      [...names].map((name) => `${at(c.sheet.parts, index).title}: ${name}`),
    );
    const entries = [...(facts?.entries ?? [])].map((entry) => {
      const [part = '0', method = ''] = entry.split('|');
      return `${at(c.sheet.parts, Number(part)).title}${method ? `.${method}` : ''}`;
    });
    const detours = [...(facts?.detours.values() ?? [])].flat();
    this.replace(
      this.head(
        [
          { text: 'Flow' },
          { text: flow.outcome, kind: flow.outcome === 'passed' ? 'current' : 'failed' },
        ],
        words.param ? `${words.name} (${words.param})` : words.name,
        node('code', [flow.test]),
      ),
      this.section(
        'On this sheet',
        this.facts([
          [
            'Parts it ran',
            String(
              [...(facts?.rows.keys() ?? [])].filter(
                (index) => at(c.sheet.parts, index).kind !== 'library',
              ).length,
            ),
          ],
          [
            'Calls between them',
            String([...(facts?.calls.values() ?? [])].reduce((sum, n) => sum + n, 0)),
          ],
          ['Calls into libraries', String(detours.reduce((sum, d) => sum + d.count, 0))],
        ]),
      ),
      entries.length
        ? this.section('Entered at', this.list(entries.map((entry) => [entry])))
        : null,
      raised.length
        ? this.section(
            'Raises',
            this.list(
              raised.map((name) => [name]),
              'fault-list',
            ),
          )
        : null,
      detours.length
        ? this.section('Library calls, slowest first', this.measured(c, detours, true))
        : null,
      node(
        'div',
        [this.button('Clear flow', () => this.events.clearFlow(), 'btn small')],
        'actions',
      ),
    );
  }

  /** A library: who owns it, which of its functions the sheet calls, from where, and what a flow measured. */
  private showLibrary(c: PanelContext, index: number, part: Part): void {
    const detours = [...(c.drawing.facts?.detours ?? [])]
      .filter(([key]) => key.endsWith(`|${index}`))
      .flatMap(([, found]) => found);
    this.replace(
      this.head(
        [{ text: reference(part, index), kind: 'ref' }, { text: 'Library' }],
        part.title,
        part.owner ? node('span', [`${part.owner}, an installed distribution`]) : null,
      ),
      node(
        'div',
        [
          node('p', [
            'Not part of the project, and not where a flow ends: each call into it runs there and comes back to the part that made it, ',
            'with a value or an exception. Select a detour on a part to see what it sends and returns.',
          ]),
        ],
        'doc',
      ),
      part.methods.length
        ? this.section(
            'Functions called from this sheet',
            this.list(part.methods.map((name) => [node('code', [name])])),
          )
        : null,
      this.connections(c, index),
      detours.length ? this.section('In this flow', this.measured(c, detours, false)) : null,
    );
  }

  /** The detours of a flow, one row each: who called what, how often, how long, and what came back. */
  private measured(c: PanelContext, detours: readonly Detour[], byTime: boolean): HTMLElement {
    const project = c.index.project;
    const rows = [...detours].sort((a, b) => (byTime ? (b.seconds ?? -1) - (a.seconds ?? -1) : 0));
    return node(
      'ul',
      rows.map((found) => {
        const caller = c.functions[found.caller];
        const from = caller === undefined ? '' : caller.method || lastName(caller.part);
        const back = [
          ...found.returns.map((name) =>
            node('span', [`returns ${shortName(project, name)}`], 'type'),
          ),
          ...found.raises.map((name) => node('span', [`raises ${lastName(name)}`], 'fault')),
        ];
        return node(
          'li',
          [
            node(
              'div',
              [
                node('code', [`${from} → ${found.library}.${found.function}`]),
                node(
                  'span',
                  [
                    `×${found.count}${found.seconds === null ? '' : ` · ${duration(found.seconds)}`}`,
                  ],
                  'n',
                ),
              ],
              'call-head',
            ),
            back.length ? node('div', back, 'came-back') : null,
          ],
          'call',
        );
      }),
      'wire-calls',
    );
  }

  showPart(
    c: PanelContext,
    index: number,
    detail: PartDetail | null,
    before: PartDetail | null,
  ): void {
    const part = at(c.sheet.parts, index);
    if (part.kind === 'library') {
      this.showLibrary(c, index, part);
      return;
    }
    const project = c.index.project;
    const where = detail?.line ?? null;
    const change = c.comparison?.parts[index];
    const status: Mark[] =
      change && change.status !== 'same'
        ? [{ text: STATUS_NAMES[change.status], kind: change.status }]
        : [];
    this.replace(
      this.head(
        [
          { text: reference(part, index), kind: 'ref' },
          { text: ROLE_NAMES[part.role] ?? part.role },
          ...(part.technology ? [{ text: part.technology }] : []),
          ...status,
        ],
        part.title,
        part.path ? this.link(c, part.path, where) : null,
      ),
      detail?.doc ? prose(detail.doc) : null,
      this.changes(c, index, before),
      detail && detail.kinds.length
        ? node(
            'div',
            detail.kinds.map((kind) => node('span', [kind], 'tag')),
            'tags',
          )
        : null,
      detail && detail.implements.length
        ? this.section(
            'Implements',
            this.list(detail.implements.map((name) => [shortName(project, name)])),
          )
        : null,
      detail && detail.built_with.length
        ? this.section(
            'Built with',
            node(
              'div',
              detail.built_with.flatMap((w) => [
                node('span', [w.name], 'name'),
                node('span', [shortName(project, w.type)], 'type'),
              ]),
              'pairs',
            ),
          )
        : null,
      detail && detail.held_by.length
        ? this.section(
            'Held by',
            this.list(detail.held_by.map((name) => [shortName(project, name)])),
          )
        : null,
      this.connections(c, index),
      detail ? this.members(c, part, detail) : node('p', ['Loading'], 'quiet'),
      detail && detail.raises.length
        ? this.section(
            'Raises',
            this.list(
              detail.raises.map((name) => [shortName(project, name)]),
              'fault-list',
            ),
          )
        : null,
      detail && detail.types.length
        ? this.section(
            'Data types',
            this.list(detail.types.map((name) => [shortName(project, name)])),
          )
        : null,
      this.flowPart(c, index),
      this.actions(c, index, part),
    );
  }

  showWire(c: PanelContext, wire: Wire, data: WireData | null): void {
    const source = at(c.sheet.parts, wire.source);
    const target = at(c.sheet.parts, wire.target);
    const types = new Map((data?.types ?? []).map((found) => [found.id, found]));
    const calls = wire.calls.map((call, i) => {
      const status = wire.statuses[i] ?? 'same';
      const mark = status === 'added' ? '+ ' : status === 'removed' ? '− ' : '';
      const name = `${call.source_method || source.title} → ${call.target_method || target.title}`;
      const signature = data?.signatures[i] ?? null;
      return node(
        'li',
        [
          node(
            'div',
            [
              node('code', [`${mark}${name}`], status),
              node(
                'span',
                [
                  call.lines.length ? '' : `×${call.count}`,
                  ...call.lines.flatMap((line, n) => [
                    n ? ' ' : '',
                    this.link(c, source.path, line, `:${line}`),
                  ]),
                ],
                'n',
              ),
            ],
            'call-head',
          ),
          call.requests.length
            ? node(
                'ul',
                call.requests.map((route) => node('li', [node('code', [route])])),
                'routes',
              )
            : null,
          signature === null ? null : this.carries(signature, types, c),
        ],
        'call',
      );
    });
    const status = combine(wire.statuses);
    const marks: Mark[] = [
      { text: wire.detour ? 'Detour' : 'Wire' },
      ...(wire.http ? [{ text: 'Over HTTP' }] : []),
      ...(status !== 'same' ? [{ text: STATUS_NAMES[status], kind: status }] : []),
      ...(wire.lit > 0 ? [{ text: `${wire.lit} calls in this flow`, kind: 'current' }] : []),
      ...(wire.rises ? [{ text: 'Up a layer' }] : []),
    ];
    const total = wire.calls.reduce((sum, call) => sum + call.count, 0);
    const from = at(c.drawing.layers, wire.source);
    const to = at(c.drawing.layers, wire.target);
    const taken = wire.detour
      ? (c.drawing.facts?.detours.get(detourKey(wire.source, wire.target)) ?? [])
      : [];
    this.replace(
      this.head(
        marks,
        wire.detour
          ? `${source.title} out to ${target.title} and back`
          : `${source.title} to ${target.title}`,
        null,
      ),
      wire.detour
        ? node(
            'p',
            [
              `Each call runs in ${target.title} and comes back to ${source.title}, with what it returns or the exception it raises.`,
            ],
            'quiet',
          )
        : null,
      wire.http
        ? node(
            'p',
            [
              `${source.title} asks ${target.title} over HTTP: each request leaves the program that sends it, and the route it names is answered where ${target.title} runs.`,
            ],
            'quiet',
          )
        : null,
      wire.rises && from !== null && to !== null
        ? node(
            'p',
            [
              `Goes up from layer ${from} to layer ${to}. The code of ${source.title} does not name ${target.title}: the calls reach it through a ${c.index.interface} or a value handed over at run time.`,
            ],
            'quiet',
          )
        : null,
      taken.length ? this.section('In this flow', this.measured(c, taken, false)) : null,
      calls.length
        ? this.section(`Calls (${total})`, node('ul', calls, 'wire-calls'))
        : node('p', ['Recorded in this flow; the scan does not resolve these calls.'], 'quiet'),
      calls.length && data === null && wire.calls.some((call) => call.target_method)
        ? node('p', ['Loading what the calls carry'], 'quiet')
        : null,
      data !== null && data.types.length
        ? this.section(
            'Data types',
            node(
              'div',
              data.types.map((found) => this.typeCard(found, types, c)),
              'types',
            ),
          )
        : null,
      node(
        'div',
        [
          this.button(
            `${reference(source, wire.source)} ${source.title}`,
            () => this.events.selectPart(wire.source),
            'btn small',
          ),
          this.button(
            `${reference(target, wire.target)} ${target.title}`,
            () => this.events.selectPart(wire.target),
            'btn small',
          ),
        ],
        'actions',
      ),
    );
  }

  /** What one call carries: its parameters along the wire, and its return value back. */
  private carries(
    signature: Signature,
    types: ReadonlyMap<string, DataType>,
    c: PanelContext,
  ): HTMLElement {
    const sends = signature.parameters.length
      ? signature.parameters.map((parameter) =>
          node(
            'span',
            [node('b', [parameter.name]), ' ', this.typeText(parameter.type, types, c)],
            'param',
          ),
        )
      : [node('span', ['nothing'], 'none')];
    const back = isNothing(signature.returns)
      ? node('span', ['nothing'], 'none')
      : signature.returns === ''
        ? node('span', ['not known: the scan could not type this call'], 'none')
        : this.typeText(signature.returns, types, c);
    return node(
      'dl',
      [node('dt', ['Sends']), node('dd', sends), node('dt', ['Returns']), node('dd', [back])],
      'carries',
    );
  }

  /** A type as text, with each class of the package in it as a link to its card. */
  private typeText(
    text: string,
    types: ReadonlyMap<string, DataType>,
    c: PanelContext,
  ): HTMLElement {
    const box = node('span', [], 'type');
    let last = 0;
    for (const match of text.matchAll(QUALIFIED)) {
      const at = match.index;
      box.append(text.slice(last, at));
      const name = match[0];
      const found = types.get(name);
      box.append(found === undefined ? node('span', [lastName(name)]) : this.typeLink(found));
      last = at + name.length;
    }
    box.append(text.slice(last));
    box.title = shortName(c.index.project, text);
    return box;
  }

  private typeLink(found: DataType): HTMLButtonElement {
    return this.button(
      found.title,
      () => {
        const card = this.box.querySelector<HTMLDetailsElement>(
          `details[data-type="${CSS.escape(found.id)}"]`,
        );
        if (card !== null) {
          card.open = true;
          card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          card.classList.remove('flash');
          void card.offsetWidth;
          card.classList.add('flash');
        }
      },
      `type-link${found.data ? '' : ' part-link'}`,
    );
  }

  private typeCard(
    found: DataType,
    types: ReadonlyMap<string, DataType>,
    c: PanelContext,
  ): HTMLDetailsElement {
    const kind = found.kinds[0] ?? (found.data ? 'data' : 'part');
    // A scan of two languages names its interfaces by both, as `protocol/trait`: a type is one of either.
    const interfaces = c.index.interface.split('/');
    const contract = found.kinds.find((each) => interfaces.includes(each)) ?? 'part';
    const card = node(
      'details',
      [
        node('summary', [
          node('span', [found.title], 'type-title'),
          node('span', [found.data ? kind : contract], 'mark-chip'),
        ]),
        node('div', [shortName(c.index.project, found.id)], 'type-id'),
        found.doc ? node('p', [firstParagraph(found.doc)], 'type-doc') : null,
        found.fields.length
          ? node('div', [
              node('h4', [found.data ? 'Fields' : 'Built with']),
              node(
                'div',
                found.fields.flatMap((field) => [
                  node('span', [field.name], 'name'),
                  this.typeText(field.type, types, c),
                ]),
                'pairs',
              ),
            ])
          : null,
      ],
      'type-card',
    );
    card.dataset['type'] = found.id;
    card.open = found.data;
    return card;
  }

  private changes(c: PanelContext, index: number, before: PartDetail | null): HTMLElement | null {
    const change = c.comparison?.parts[index];
    if (change === undefined || change.status === 'same' || c.base === null) {
      return null;
    }
    const added = Object.entries(change.methods)
      .filter(([, status]) => status === 'added')
      .map(([name]) => [node('code', [`+ ${name}`], 'added')]);
    const removed = Object.entries(change.methods)
      .filter(([, status]) => status === 'removed')
      .map(([name]) => [node('code', [`− ${name}`], 'removed')]);
    const body = node('div', [
      change.status === 'added' ? node('p', [`Not in ${c.base.label}.`], 'quiet') : null,
      change.status === 'removed'
        ? node('p', [`Not in ${c.head.label}; the details are from ${c.base.label}.`], 'quiet')
        : null,
      added.length || removed.length ? this.list([...added, ...removed], 'chips') : null,
      change.doc
        ? node(
            'div',
            [
              node('h4', [`Docstring in ${c.base.label}`]),
              before?.doc ? prose(before.doc) : node('p', ['None'], 'quiet'),
            ],
            'before',
          )
        : null,
    ]);
    return this.section(`Changes since ${c.base.label}`, body);
  }

  /** What can be done with a part, as its right-click menu offers: open its sheet here or beside, show its methods. */
  private actions(c: PanelContext, index: number, part: Part): HTMLElement | null {
    const opens =
      besideOf(part, { sheet: c.sheet.id, level: c.sheet.level }, c.index.sheets) !== null;
    const buttons = [
      opens ? this.button(c.phone ? 'Open' : 'Go there', () => this.events.go(index), 'btn small primary') : null,
      opens && !c.phone ? this.button('Open beside', () => this.events.beside(index), 'btn small') : null,
      part.methods.length > 0 && part.kind !== 'library'
        ? this.button(
            c.expanded.has(index) ? 'Hide methods' : 'Show methods',
            () => this.events.toggle(index),
            'btn small',
          )
        : null,
    ].filter((found) => found !== null);
    return buttons.length ? node('div', buttons, 'actions') : null;
  }

  /**
   * The sheet's parts as a list, inside its folder and outside it: a row selects its part and brings it into sight on
   * the drawing, and the arrow at its end opens the part's own sheet.
   */
  private partList(c: PanelContext): HTMLElement | null {
    const rows = partRows(c.sheet, c.comparison);
    const where = { sheet: c.sheet.id, level: c.sheet.level };
    const item = (row: PartRow): HTMLElement => {
      const pick = node(
        'button',
        [
          node('span', [row.ref], 'part-ref'),
          node('span', [row.title], 'part-title'),
          row.status === 'same' ? null : node('span', [STATUS_NAMES[row.status]], `mark-chip ${row.status}`),
          row.calls ? node('span', [String(row.calls)], 'n') : null,
        ],
        'part-pick',
      );
      pick.type = 'button';
      pick.title = `${ROLE_NAMES[row.role] ?? row.role}${row.calls ? `, ${row.calls} ${row.calls === 1 ? 'call' : 'calls'}` : ''}`;
      pick.addEventListener('click', () => this.events.selectPart(row.index));
      const opens = besideOf(at(c.sheet.parts, row.index), where, c.index.sheets) !== null;
      return node('li', [pick, opens ? this.openArrow(row.title, () => this.events.go(row.index)) : null]);
    };
    const inside = rows.filter((row) => !row.outside);
    const outside = rows.filter((row) => row.outside);
    const lists = [
      inside.length ? this.section('Parts', node('ul', inside.map(item), 'part-list')) : null,
      outside.length ? this.section('Outside the folder', node('ul', outside.map(item), 'part-list')) : null,
    ].filter((found) => found !== null);
    return lists.length ? node('div', lists) : null;
  }

  /** A row's way into the sheet its part stands for: an arrow. */
  private openArrow(title: string, action: () => void): HTMLButtonElement {
    const button = node('button', [], 'part-open');
    button.type = 'button';
    button.title = `Open the sheet of ${title}`;
    button.setAttribute('aria-label', `Open the sheet of ${title}`);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M6 3.5 10.5 8 6 12.5');
    svg.append(path);
    button.append(svg);
    button.addEventListener('click', action);
    return button;
  }

  private connections(c: PanelContext, index: number): HTMLElement | null {
    const sheet = c.sheet;
    const out = tally(
      sheet.calls
        .filter((call) => call.source === index)
        .map((call): [number, number] => [call.target, call.count]),
    );
    const into = tally(
      sheet.calls
        .filter((call) => call.target === index)
        .map((call): [number, number] => [call.source, call.count]),
    );
    const partRows = (counts: Map<number, number>): Content[][] =>
      [...counts].map(([other, count]) => [
        this.button(at(sheet.parts, other).title, () => this.events.selectPart(other), 'link'),
        node('span', [String(count)], 'n'),
      ]);
    const sections = [
      out.size ? this.section('Calls', this.list(partRows(out))) : null,
      into.size ? this.section('Called by', this.list(partRows(into))) : null,
    ].filter((found) => found !== null);
    return sections.length ? node('div', sections) : null;
  }

  private members(c: PanelContext, part: Part, detail: PartDetail): HTMLElement | null {
    if (detail.members.length === 0) {
      return null;
    }
    const items = detail.members.map((member) => {
      const wired = part.methods.includes(member.name);
      return node('li', [
        node(
          'div',
          [
            node('code', [member.name], wired ? 'wired' : ''),
            node('span', [this.link(c, detail.path, member.line, `:${member.line}`)], 'n'),
          ],
          'member',
        ),
        member.doc ? node('div', [firstParagraph(member.doc)], 'member-doc') : null,
      ]);
    });
    return this.section(
      part.kind === 'module' ? 'Functions' : 'Methods',
      node('ul', items, 'members'),
    );
  }

  private flowPart(c: PanelContext, index: number): HTMLElement | null {
    const methods = c.drawing.facts?.rows.get(index);
    if (methods === undefined || methods.size === 0) {
      return null;
    }
    return this.section(
      'In this flow',
      this.list([...methods].filter(Boolean).map((method) => [node('code', [method])])),
    );
  }

  private head(marks: readonly Mark[], title: string, sub: Content): HTMLElement {
    return node(
      'div',
      [
        node(
          'div',
          marks.map((mark) => node('span', [mark.text], `mark-chip ${mark.kind ?? ''}`)),
          'marks',
        ),
        node('h1', [title]),
        sub === null ? null : node('div', [sub], 'path'),
      ],
      'head',
    );
  }

  private section(title: string, body: Node): HTMLElement {
    return node('section', [node('h3', [title]), body]);
  }

  private facts(rows: readonly Fact[]): HTMLElement {
    return node(
      'dl',
      rows.flatMap(([term, value, kind]) => [node('dt', [term]), node('dd', [value], kind ?? '')]),
      'facts',
    );
  }

  private list(rows: readonly Content[][], className = ''): HTMLElement {
    return node(
      'ul',
      rows.map((row) => node('li', row)),
      className,
    );
  }

  private button(label: string, action: () => void, className: string): HTMLButtonElement {
    const found = node('button', [label], className);
    found.addEventListener('click', action);
    return found;
  }

  private link(
    c: PanelContext,
    path: string,
    line: number | null,
    label?: string,
  ): HTMLAnchorElement {
    const found = node('a', [
      label ?? `${relativePath(c.index.root, path)}${line === null ? '' : `:${line}`}`,
    ]);
    found.href = `vscode://file${path}${line === null ? '' : `:${line}`}`;
    return found;
  }

  /**
   * Shows a panel: its head, then what can be done with what it shows (which always includes asking about it), so the
   * actions are in sight before the rest, as in the half of a phone's sheet.
   */
  private replace(...children: Content[]): void {
    const shown = children.filter((child): child is Node | string => child !== null);
    const ask = this.button('Ask about this', () => this.events.ask(), 'btn small');
    ask.title = 'Ask Claude about this in a chat of the project (A)';
    const found = shown.findIndex((child) => child instanceof HTMLElement && child.classList.contains('actions'));
    const actions = found >= 0 ? (shown.splice(found, 1)[0] as HTMLElement) : node('div', [], 'actions');
    actions.append(ask);
    shown.splice(1, 0, actions);
    this.box.replaceChildren(...shown);
  }
}
