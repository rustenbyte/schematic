import type { ElkNode, ElkPort, LayoutOptions } from 'elkjs/lib/elk-api.js';
import type {
  Call,
  Detour,
  FlowPath,
  FunctionRef,
  Part,
  Sheet,
  SheetComparison,
  Status,
} from './api';

export const ROW = 14;
export const ROWS_TOP = 34;
/** The band at the top of a part with rows, above its rule: its reference and title. */
export const BAND = 26;
/** How far a detour's stub stands out from its part. */
export const STUB = 16;
/** The width of a letter of a stub's tag, the library it goes to. */
export const TAG_CHAR = 5.2;
export const OTHER = '…';
export const BOUNDARY = 'g:@boundary';
const CHAR = 5.4;
const LIBRARY = 'library:';

export type Grouping = 'none' | 'role' | 'file' | 'service';

/**
 * How a sheet stands: in landscape its calls run from left to right, in portrait from top to bottom, as a phone's
 * screen is tall. In portrait the libraries stand down the right of the sheet rather than along its top.
 */
export type Orientation = 'landscape' | 'portrait';

export interface ViewState {
  readonly grouping: Grouping;
  readonly expanded: ReadonlySet<number>;
  readonly flow: FlowPath | null;
  readonly orientation: Orientation;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export function at<T>(list: readonly T[], index: number): T {
  const found = list[index];
  if (found === undefined) {
    throw new RangeError(`no item ${index} in a list of ${list.length}`);
  }
  return found;
}

export function callKey(
  source: number,
  sourceMethod: string,
  target: number,
  targetMethod: string,
): string {
  return `${source}|${sourceMethod}|${target}|${targetMethod}`;
}

function add(counts: Map<string, number>, key: string, count: number): void {
  counts.set(key, (counts.get(key) ?? 0) + count);
}

/** The status of something made of several items: theirs when they agree, else changed. */
export function combine(statuses: Iterable<Status>): Status {
  const seen = new Set(statuses);
  if (seen.size > 1) {
    return 'changed';
  }
  return [...seen][0] ?? 'same';
}

export function detourKey(source: number, library: number): string {
  return `${source}|${library}`;
}

/**
 * What one flow did on one sheet: the methods it ran, the calls it made, where it entered and what it raised, and
 * its detours into libraries, by the part that made them and the library.
 */
export class FlowFacts {
  readonly rows = new Map<number, Set<string>>();
  readonly calls = new Map<string, number>();
  readonly entries = new Set<string>();
  readonly raises = new Map<number, Set<string>>();
  readonly detours = new Map<string, Detour[]>();

  static of(flow: FlowPath, functions: readonly FunctionRef[], sheet: Sheet): FlowFacts {
    const facts = new FlowFacts();
    const positions = new Map(sheet.parts.map((part, index) => [part.id, index]));
    const partOf = (ref: FunctionRef | undefined): number =>
      ref?.part ? (positions.get(ref.part) ?? -1) : -1;
    for (const detour of flow.detours) {
      const caller = functions[detour.caller];
      const source = partOf(caller);
      const library = positions.get(`${LIBRARY}${detour.library}`) ?? -1;
      if (caller === undefined || source < 0 || library < 0) {
        continue;
      }
      facts.touch(source, caller.method);
      facts.touch(library, detour.function);
      const key = detourKey(source, library);
      facts.detours.set(key, [...(facts.detours.get(key) ?? []), detour]);
    }
    for (const [callerIndex, calleeIndex, count] of flow.edges) {
      const callee = functions[calleeIndex];
      const target = partOf(callee);
      if (callee === undefined || target < 0) {
        continue;
      }
      facts.touch(target, callee.method);
      const caller = callerIndex >= 0 ? functions[callerIndex] : undefined;
      const source = partOf(caller);
      if (caller === undefined || source < 0) {
        if (callerIndex < 0) {
          facts.entries.add(`${target}|${callee.method}`);
        }
        continue;
      }
      facts.touch(source, caller.method);
      if (source !== target) {
        add(facts.calls, callKey(source, caller.method, target, callee.method), count);
      }
    }
    for (const [index, exception, origin] of flow.raises) {
      const part = partOf(functions[index]);
      if (origin && part >= 0) {
        const raised = facts.raises.get(part) ?? new Set<string>();
        raised.add(exception.split('.').pop() ?? exception);
        facts.raises.set(part, raised);
      }
    }
    return facts;
  }

  touched(part: number): boolean {
    return this.rows.has(part);
  }

  private touch(part: number, method: string): void {
    const methods = this.rows.get(part) ?? new Set<string>();
    methods.add(method);
    this.rows.set(part, methods);
  }
}

/**
 * The ports of a part: those its calls enter at, on the left, and those they leave from, on the right; in portrait,
 * at the top and at the bottom, except on a part with rows, where each call keeps to its row's side.
 */
export interface Sides {
  readonly west: Set<string>;
  readonly east: Set<string>;
}

/**
 * A wire between two parts, or a detour: calls from a part into a library, which come back to that part. A detour
 * leaves from the top of its part and is drawn to the libraries along the top of the sheet, outside the layout; in
 * portrait, from the right of its part to the libraries down the right of the sheet.
 */
export interface Wire {
  readonly id: string;
  readonly source: number;
  readonly target: number;
  readonly sourcePort: string;
  readonly targetPort: string;
  readonly detour: boolean;
  count: number;
  lit: number;
  readonly methods: Set<string>;
  readonly calls: Call[];
  readonly statuses: Status[];
  /** The wire runs from a lower layer up to a higher one, which the code of its source does not name. */
  readonly rises: boolean;
  /** The wire carries requests over HTTP: what it reaches answers them in a program of its own. */
  http: boolean;
}

export function wireKey(wire: Pick<Wire, 'sourcePort' | 'targetPort'>): string {
  return `${wire.sourcePort}>${wire.targetPort}`;
}

/** The sheet as it is drawn now: which parts show rows, their ports, and one wire per pair of ports. */
export interface Drawing {
  readonly sheet: Sheet;
  readonly comparison: SheetComparison | null;
  readonly facts: FlowFacts | null;
  /** The layer of each part that stands inside the folder at the Container level, else null. */
  readonly layers: readonly (number | null)[];
  readonly rows: readonly (readonly string[] | null)[];
  readonly sides: readonly Sides[];
  readonly wires: readonly Wire[];
  /** In a comparison, the status of each box that holds parts: the boundary and each group (`frameStatuses`). */
  readonly frames: ReadonlyMap<string, Status>;
}

function baseRows(
  part: Part,
  index: number,
  state: ViewState,
  facts: FlowFacts | null,
): string[] | null {
  if (part.methods.length === 0 || part.kind === 'library') {
    return null;
  }
  if (state.expanded.has(index)) {
    return [...part.methods];
  }
  const touched = facts?.rows.get(index);
  if (touched === undefined) {
    return null;
  }
  const extra = [...touched].filter((method) => !part.methods.includes(method)).sort();
  return [...part.methods.filter((method) => touched.has(method)), ...extra];
}

export function drawing(
  sheet: Sheet,
  state: ViewState,
  functions: readonly FunctionRef[],
  comparison: SheetComparison | null = null,
): Drawing {
  const facts = state.flow === null ? null : FlowFacts.of(state.flow, functions, sheet);
  const layers = sheet.parts.map((part) => (part.outside ? null : (part.layer ?? null)));
  const base = sheet.parts.map((part, index) => baseRows(part, index, state, facts));
  const usesOther = sheet.parts.map(() => false);
  const sides: Sides[] = sheet.parts.map(() => ({ west: new Set(), east: new Set() }));
  const wires = new Map<string, Wire>();

  const detailed = (part: number, method: string, lit: number): boolean =>
    (at(base, part)?.includes(method) ?? false) &&
    (facts === null || lit > 0 || state.expanded.has(part));
  const end = (
    part: number,
    side: 'w' | 'e',
    method: string,
    neighbour: string,
    lit: number,
  ): string => {
    if (detailed(part, method, lit)) {
      return `${part}|${side}|${method}`;
    }
    if (at(base, part) !== null) {
      usesOther[part] = true;
      return `${part}|${side}|${OTHER}`;
    }
    return `${part}|${side}|${neighbour}`;
  };
  const add = (
    found: Wire,
    targetMethod: string,
    count: number,
    lit: number,
    call: Call | null,
    status: Status,
  ): void => {
    found.count += count;
    found.lit += lit;
    found.methods.add(targetMethod);
    if (call !== null) {
      found.calls.push(call);
      found.statuses.push(status);
      found.http ||= call.requests.length > 0;
    }
    wires.set(wireKey(found), found);
  };
  const wire = (
    source: number,
    sourceMethod: string,
    target: number,
    targetMethod: string,
    count: number,
    lit: number,
    call: Call | null,
    status: Status,
  ): void => {
    const sourcePort = end(source, 'e', sourceMethod, `c${target}`, lit);
    const targetPort = end(target, 'w', targetMethod, `c${source}`, lit);
    at(sides, source).east.add(sourcePort);
    at(sides, target).west.add(targetPort);
    const from = at(layers, source);
    const to = at(layers, target);
    const rises = from !== null && to !== null && from > to;
    const found = wires.get(wireKey({ sourcePort, targetPort })) ?? {
      id: `w${wires.size}`,
      source,
      target,
      sourcePort,
      targetPort,
      detour: false,
      count: 0,
      lit: 0,
      methods: new Set<string>(),
      calls: [],
      statuses: [],
      rises,
      http: false,
    };
    add(found, targetMethod, count, lit, call, status);
  };
  // One detour per part and library: it leaves from the top of the part, not from a row.
  const detour = (
    source: number,
    target: number,
    targetMethod: string,
    count: number,
    call: Call | null,
    status: Status,
  ): void => {
    const ends = { sourcePort: `${source}|n|${target}`, targetPort: `${target}|s|${source}` };
    const found = wires.get(wireKey(ends)) ?? {
      id: `w${wires.size}`,
      source,
      target,
      ...ends,
      detour: true,
      count: 0,
      lit: 0,
      methods: new Set<string>(),
      calls: [],
      statuses: [],
      rises: false,
      http: false,
    };
    add(found, targetMethod, count, 0, call, status);
  };
  const library = (part: number): boolean => at(sheet.parts, part).kind === 'library';

  const seen = new Set<string>();
  sheet.calls.forEach((call, index) => {
    const status = comparison?.calls[index] ?? 'same';
    if (library(call.target)) {
      detour(call.source, call.target, call.target_method, call.count, call, status);
      return;
    }
    const key = callKey(call.source, call.source_method, call.target, call.target_method);
    seen.add(key);
    wire(
      call.source,
      call.source_method,
      call.target,
      call.target_method,
      call.count,
      facts?.calls.get(key) ?? 0,
      call,
      status,
    );
  });
  for (const [key, detours] of facts?.detours ?? []) {
    const [source = '', target = ''] = key.split('|');
    for (const found of detours) {
      detour(Number(source), Number(target), found.function, 0, null, 'same');
    }
  }
  for (const found of wires.values()) {
    if (found.detour) {
      found.lit = (facts?.detours.get(detourKey(found.source, found.target)) ?? []).reduce(
        (sum, d) => sum + d.count,
        0,
      );
    }
  }
  for (const [key, lit] of facts?.calls ?? []) {
    if (seen.has(key)) {
      continue;
    }
    const [source = '', sourceMethod = '', target = '', targetMethod = ''] = key.split('|');
    wire(Number(source), sourceMethod, Number(target), targetMethod, 0, lit, null, 'same');
  }
  for (const entry of facts?.entries ?? []) {
    const [part = '', method = ''] = entry.split('|');
    at(sides, Number(part)).west.add(`${part}|w|${method}`);
  }
  const rows = base.map((found, index) =>
    found === null ? null : at(usesOther, index) ? [...found, OTHER] : found,
  );
  const frames = frameStatuses(sheet, comparison, state.grouping);
  return { sheet, comparison, facts, layers, rows, sides, wires: [...wires.values()], frames };
}

export interface Group {
  readonly key: string;
  readonly title: string;
  readonly order: number | null;
}

const ROLE_GROUPS: Record<string, Group> = {
  view: { key: 'view', title: 'Views', order: 0 },
  service: { key: 'service', title: 'Services', order: 1 },
  internal: { key: 'internal', title: 'Internal classes', order: 2 },
  module: { key: 'module', title: 'Modules', order: 3 },
};

/** The group a part inside the boundary is drawn in; a folder's box and anything outside are in none. */
export function groupOf(part: Part, grouping: Grouping): Group | null {
  if (part.outside || part.kind === 'package' || grouping === 'none') {
    return null;
  }
  if (grouping === 'role') {
    return ROLE_GROUPS[part.role] ?? null;
  }
  if (grouping === 'file') {
    return { key: part.path, title: part.file, order: null };
  }
  const shared = part.service === 'Shared by services';
  const direct = part.service === 'Reached from outside only';
  return { key: part.service, title: part.service, order: shared ? 1 : direct ? 2 : 0 };
}

/**
 * In a comparison, the status of each box that holds parts: the boundary round the parts inside the sheet
 * (`BOUNDARY`) and each group in it (`g:<key>`). A box changed when what it holds did, as a folder does: it takes
 * the status of its parts (changed where they differ), and is changed when a module it holds changed its own code
 * where no part stands for the module (`loose`), its classes only.
 */
export function frameStatuses(
  sheet: Sheet,
  comparison: SheetComparison | null,
  grouping: Grouping,
): ReadonlyMap<string, Status> {
  const frames = new Map<string, Status>();
  if (comparison === null) {
    return frames;
  }
  const loose = comparison.loose ?? [];
  const held = new Map<string, Status[]>();
  const owning = new Set<string>(loose.length > 0 ? [BOUNDARY] : []);
  sheet.parts.forEach((part, index) => {
    if (part.outside || part.kind === 'library') {
      return;
    }
    const group = groupOf(part, grouping);
    const boxes = group === null ? [BOUNDARY] : [BOUNDARY, `g:${group.key}`];
    const ownCode = loose.some((module) => part.id.startsWith(`${module}.`));
    for (const box of boxes) {
      held.set(box, [...(held.get(box) ?? []), comparison.parts[index]?.status ?? 'same']);
      if (ownCode) {
        owning.add(box);
      }
    }
  });
  for (const [box, statuses] of held) {
    const status = combine(statuses);
    frames.set(box, status === 'same' && owning.has(box) ? 'changed' : status);
  }
  return frames;
}

/** The reference a drawing gives a part: F for a folder, L for a library, U for any other, and its number. */
export function reference(part: Part, index: number): string {
  const letter = part.kind === 'package' ? 'F' : part.kind === 'library' ? 'L' : 'U';
  return `${letter}${index + 1}`;
}

/** A part of a sheet as the list of its parts has it: what the drawing calls it, and how much it calls and is called. */
export interface PartRow {
  readonly index: number;
  readonly ref: string;
  readonly title: string;
  readonly role: Part['role'];
  readonly outside: boolean;
  readonly status: Status;
  /** The calls it makes and takes on the sheet, counted. */
  readonly calls: number;
}

/** The order of the list: folders first, then what a user sees, the services, the classes inside, and modules. */
const ROLE_ORDER: readonly Part['role'][] = ['package', 'view', 'service', 'internal', 'module', 'library'];

/**
 * The parts of a sheet as a list: those inside its folder first, then those outside it, each by its role and then by
 * name. With a comparison, each says whether it was added, changed or removed.
 */
export function partRows(sheet: Sheet, comparison: SheetComparison | null): PartRow[] {
  const calls = new Map<number, number>();
  for (const call of sheet.calls) {
    calls.set(call.source, (calls.get(call.source) ?? 0) + call.count);
    if (call.target !== call.source) calls.set(call.target, (calls.get(call.target) ?? 0) + call.count);
  }
  return sheet.parts
    .map((part, index) => ({
      index,
      ref: reference(part, index),
      title: part.title,
      role: part.role,
      outside: part.outside,
      status: comparison?.parts[index]?.status ?? 'same',
      calls: calls.get(index) ?? 0,
    }))
    .sort(
      (a, b) =>
        Number(a.outside) - Number(b.outside) ||
        ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
        a.title.localeCompare(b.title),
    );
}

/** A library on the rail along the top of the sheet (in portrait, down its right), by its index among the sheet's parts, and its size. */
export interface RailPart {
  readonly index: number;
  readonly w: number;
  readonly h: number;
}

/**
 * What is drawn outside the layout: the libraries on the rail, and the detours that reach them, from the parts that
 * call them; in portrait from their side, where a part with rows keeps them to its band (`rowed`).
 */
export interface Rail {
  readonly parts: readonly RailPart[];
  readonly detours: readonly Wire[];
  readonly orientation: Orientation;
  readonly rowed: ReadonlySet<number>;
}

/** The boundary the page draws round the parts inside the folder, when they stand in layers rather than in ELK's. */
export interface Frame {
  readonly members: readonly number[];
}

export interface Graph {
  readonly orientation: Orientation;
  readonly root: ElkNode;
  readonly titles: ReadonlyMap<string, string>;
  readonly rail: Rail;
  readonly frame: Frame | null;
}

/** The room between the boundary and the parts inside it; the top holds the folder's title. */
export const BOUNDARY_PADDING = { top: 44, left: 24, bottom: 24, right: 24 } as const;

/** The size of a library's card: its title, and the distribution and version that own it below. */
export function librarySize(part: Part, index: number): { readonly w: number; readonly h: number } {
  const title = part.title.length * 7.2 + reference(part, index).length * 5.5 + 46;
  return {
    w: Math.round(Math.max(96, title, part.owner.length * 5.6 + 24)),
    h: part.owner ? 42 : 30,
  };
}

/** Whether the parts inside the folder stand in layers: some have one, and no group frames them. */
function inColumns(d: Drawing, state: ViewState): boolean {
  const inside = d.sheet.parts.flatMap((part, index) =>
    part.outside || part.kind === 'library' ? [] : [index],
  );
  return (
    d.sheet.level !== 'context' &&
    inside.some((index) => at(d.layers, index) !== null) &&
    inside.every((index) => groupOf(at(d.sheet.parts, index), state.grouping) === null)
  );
}

/**
 * The ELK input for a drawing; parts placed before keep their order, so a change moves as little as it can.
 *
 * Above the Context level the folder is a boundary that holds the parts inside it; what is outside it stands
 * around the boundary. At the Context level the folder is a part of its own, so there is no boundary. The libraries
 * and the detours to them are left out: they go on the rail along the top, once the rest is laid out.
 *
 * When the parts inside stand in layers, as at the Container level without groups, each layer is a partition, so
 * the layers stand as columns, the top layer at the left. ELK keeps partitions only in a graph without hierarchy, so
 * then every part is laid out at the top, with what outside calls in at the left of the layers and the rest at their
 * right, and the page draws the boundary round the parts inside (`frame`).
 *
 * In portrait all of it turns a quarter: the calls run down, the layers stand as rows, the top layer at the top, and
 * each part keeps room at its right for the tags of its detours, which leave from there.
 */
export function elkGraph(d: Drawing, state: ViewState, placed: ReadonlyMap<string, Point>): Graph {
  const parts = d.sheet.parts;
  const portrait = state.orientation === 'portrait';
  const order = parts
    .map((_, index) => index)
    .sort((a, b) => {
      const pa = placed.get(at(parts, a).id);
      const pb = placed.get(at(parts, b).id);
      if (pa === undefined || pb === undefined) {
        return a - b;
      }
      // By layer, then along it: the layers stand across in landscape and down in portrait.
      return portrait ? pa.y - pb.y || pa.x - pb.x : pa.x - pb.x || pa.y - pb.y;
    });
  const titles = new Map<string, string>();
  const children: ElkNode[] = [];
  const columns = inColumns(d, state);
  const boundary: ElkNode | null =
    d.sheet.level === 'context' || columns
      ? null
      : {
          id: BOUNDARY,
          children: [],
          layoutOptions: {
            'elk.padding': `[top=${BOUNDARY_PADDING.top},left=${BOUNDARY_PADDING.left},bottom=${BOUNDARY_PADDING.bottom},right=${BOUNDARY_PADDING.right}]`,
          },
        };
  if (d.sheet.level !== 'context') {
    titles.set(BOUNDARY, d.sheet.title);
  }
  if (boundary !== null) {
    children.push(boundary);
    if (state.grouping === 'role' || state.grouping === 'service') {
      (boundary.layoutOptions ?? {})['elk.partitioning.activate'] = 'true';
    }
  }
  const last = Math.max(0, ...d.layers.map((layer) => layer ?? 0)) + 1;
  const callsIn = new Set(
    d.wires.filter((w) => !w.detour && at(parts, w.target).outside === false).map((w) => w.source),
  );
  const members: number[] = [];
  const groups = new Map<string, ElkNode>();
  const rail: RailPart[] = [];
  for (const index of order) {
    const part = at(parts, index);
    if (part.kind === 'library') {
      rail.push({ index, ...librarySize(part, index) });
      continue;
    }
    const node = shape(
      part,
      index,
      at(d.sides, index),
      at(d.rows, index),
      portrait,
      portrait ? tags(d, index) : [],
    );
    if (columns) {
      const partition = part.outside ? (callsIn.has(index) ? 0 : last) : (at(d.layers, index) ?? 1);
      node.layoutOptions = {
        ...node.layoutOptions,
        'elk.partitioning.partition': String(partition),
      };
      if (!part.outside) {
        members.push(index);
      }
      children.push(node);
      continue;
    }
    if (boundary === null || part.outside) {
      children.push(node);
      continue;
    }
    const group = groupOf(part, state.grouping);
    if (group === null) {
      boundary.children?.push(node);
      continue;
    }
    let box = groups.get(group.key);
    if (box === undefined) {
      const options: LayoutOptions = { 'elk.padding': '[top=40,left=20,bottom=20,right=20]' };
      if (group.order !== null) {
        options['elk.partitioning.partition'] = String(group.order);
      }
      box = { id: `g:${group.key}`, children: [], layoutOptions: options };
      groups.set(group.key, box);
      titles.set(box.id, group.title);
      boundary.children?.push(box);
    }
    box.children?.push(node);
  }
  const options: LayoutOptions = {
    'elk.algorithm': 'layered',
    'elk.direction': portrait ? 'DOWN' : 'RIGHT',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.json.edgeCoords': 'ROOT',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    'elk.layered.spacing.nodeNodeBetweenLayers': '56',
    'elk.spacing.nodeNode': '26',
    'elk.layered.spacing.edgeNodeBetweenLayers': '16',
    'elk.spacing.edgeEdge': '8',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '8',
    'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.padding': '[top=50,left=50,bottom=50,right=50]',
  };
  if (columns) {
    // A part with no call stays in its column only when the graph is not cut into its connected parts.
    options['elk.partitioning.activate'] = 'true';
    options['elk.separateConnectedComponents'] = 'false';
    options['elk.layered.spacing.nodeNodeBetweenLayers'] = '64';
    options['elk.padding'] =
      `[top=${50 + BOUNDARY_PADDING.top},left=${50 + BOUNDARY_PADDING.left},bottom=${50 + BOUNDARY_PADDING.bottom},right=${50 + BOUNDARY_PADDING.right}]`;
  }
  const edges = d.wires
    .filter((w) => !w.detour)
    .map((w) => ({ id: w.id, sources: [w.sourcePort], targets: [w.targetPort] }));
  rail.sort((a, b) => a.index - b.index);
  const rowed = new Set(d.rows.flatMap((found, index) => (found === null ? [] : [index])));
  return {
    orientation: state.orientation,
    root: { id: 'root', layoutOptions: options, children, edges },
    titles,
    rail: { parts: rail, detours: d.wires.filter((w) => w.detour), orientation: state.orientation, rowed },
    frame: columns ? { members } : null,
  };
}

/** The port that keeps room at the right of a part for the tags of its detours, in portrait; it is not drawn. */
export function tagRoom(index: number): string {
  return `${index}|tags`;
}

/** What the tags of a part's detours say: the libraries it calls, and with a flow the calls it made into each. */
function tags(d: Drawing, index: number): string[] {
  return d.wires
    .filter((wire) => wire.detour && wire.source === index)
    .map((wire) => {
      const title = at(d.sheet.parts, wire.target).title;
      // A flow's tally follows the tag: room for "×12 · 3.45 ms".
      return wire.lit > 0 ? `${title}  ×00 · 0.00 ms` : title;
    });
}

/** In portrait, the stubs down the side of a part stand this far apart, each with its tag. */
const TAG_GAP = 13;

/** The port that keeps a part's tags clear of what stands at its right; with rows, fixed at the top of its side. */
function tagPort(index: number, said: readonly string[], fixed: { x: number; y: number } | null): ElkPort {
  const width = STUB + 6 + Math.max(...said.map((tag) => tag.length)) * TAG_CHAR + 4;
  return {
    id: tagRoom(index),
    ...(fixed ?? {}),
    width: Math.round(width),
    height: 1,
    layoutOptions: { 'elk.port.side': 'EAST' },
  };
}

/**
 * A part as ELK takes it: its size and its ports. Without rows, calls enter on one side and leave from the other: left
 * and right, or in portrait top and bottom, the part as wide as its ports need. With rows, each port is fixed at its
 * row's side. In portrait a part with detours keeps room at its right for their tags (`said`): a part without rows
 * is tall enough for them, one with rows keeps them in its band.
 */
function shape(
  part: Part,
  index: number,
  sides: Sides,
  rows: readonly string[] | null,
  portrait: boolean,
  said: readonly string[],
): ElkNode {
  // A folder's box sets its title larger.
  let width = Math.max(
    96,
    part.title.length * (part.kind === 'package' ? 10 : 7.2) +
      reference(part, index).length * 5.5 +
      46,
  );
  const ports: ElkPort[] = [];
  if (rows === null) {
    // A folder's box names under its title what the folder is made with.
    const named = part.kind === 'package' && part.technology !== '';
    width = Math.max(
      width,
      named ? part.technology.length * 5.6 + reference(part, index).length * 5.5 + 34 : 0,
    );
    const most = Math.max(sides.west.size, sides.east.size);
    let height = Math.max(named ? 44 : 30, portrait ? 0 : 10 + most * 11);
    if (portrait) {
      width = Math.max(width, 10 + most * 11);
      height = Math.max(height, 6 + said.length * TAG_GAP);
    }
    for (const id of sides.west) {
      ports.push({ id, width: 1, height: 1, layoutOptions: { 'elk.port.side': portrait ? 'NORTH' : 'WEST' } });
    }
    for (const id of sides.east) {
      ports.push({ id, width: 1, height: 1, layoutOptions: { 'elk.port.side': portrait ? 'SOUTH' : 'EAST' } });
    }
    if (said.length > 0) {
      ports.push(tagPort(index, said, null));
    }
    return {
      id: `p${index}`,
      width: Math.round(width),
      height: Math.round(height),
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE', 'elk.spacing.portPort': '10' },
    };
  }
  width = Math.max(width, Math.max(4, ...rows.map((row) => row.length)) * CHAR + 28);
  const rowOf = (id: string): number =>
    Math.max(0, rows.indexOf(id.slice(id.lastIndexOf('|') + 1)));
  for (const id of sides.west) {
    ports.push({
      id,
      x: -1,
      y: ROWS_TOP + rowOf(id) * ROW,
      width: 1,
      height: 1,
      layoutOptions: { 'elk.port.side': 'WEST' },
    });
  }
  for (const id of sides.east) {
    ports.push({
      id,
      x: Math.round(width),
      y: ROWS_TOP + rowOf(id) * ROW,
      width: 1,
      height: 1,
      layoutOptions: { 'elk.port.side': 'EAST' },
    });
  }
  if (said.length > 0) {
    ports.push(tagPort(index, said, { x: Math.round(width), y: 0 }));
  }
  return {
    id: `p${index}`,
    width: Math.round(width),
    height: ROWS_TOP + rows.length * ROW + 6,
    ports,
    layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
  };
}

/** What is selected, by what it is rather than where it is drawn: a part, or the parts at both ends of a wire. */
export type Choice = { readonly part: string } | { readonly wire: readonly [string, string] };

/** The parts and wires (by key) a selection lights on a drawing. */
export interface Highlight {
  readonly parts: readonly number[];
  readonly wires: readonly string[];
}

/** Whether the element `holder` is or holds the element `id`; the top folder's own box, `*`, holds all but libraries. */
function holds(holder: string, id: string): boolean {
  if (holder === id) {
    return true;
  }
  if (holder.startsWith(LIBRARY) || id.startsWith(LIBRARY)) {
    return false;
  }
  return holder === '*' || id.startsWith(`${holder}.`);
}

/**
 * The parts of a sheet that stand for an element: the part itself, else the nearest part that holds it, as a level up
 * draws a class within its file or folder, else every part it holds, as a level down draws a folder's insides.
 */
export function standIns(sheet: Sheet, id: string): number[] {
  const exact = sheet.parts.findIndex((part) => part.id === id);
  if (exact >= 0) {
    return [exact];
  }
  let nearest = -1;
  sheet.parts.forEach((part, index) => {
    if (
      holds(part.id, id) &&
      (nearest < 0 || part.id.length > at(sheet.parts, nearest).id.length)
    ) {
      nearest = index;
    }
  });
  if (nearest >= 0) {
    return [nearest];
  }
  return sheet.parts.flatMap((part, index) => (holds(id, part.id) ? [index] : []));
}

/**
 * What a selection lights on a drawing, at whatever level it is drawn: the parts that stand for a part, and the wires
 * between the parts that stand for a wire's ends; when its ends are drawn as one part, that part.
 */
export function highlight(pick: Choice | null, d: Drawing): Highlight | null {
  if (pick === null) {
    return null;
  }
  if ('part' in pick) {
    const parts = standIns(d.sheet, pick.part);
    return parts.length > 0 ? { parts, wires: [] } : null;
  }
  const [source, target] = pick.wire;
  const from = new Set(standIns(d.sheet, source));
  const to = new Set(standIns(d.sheet, target));
  const wires = d.wires.filter((wire) => from.has(wire.source) && to.has(wire.target)).map(wireKey);
  if (wires.length > 0) {
    return { parts: [], wires };
  }
  const parts = [...new Set([...from, ...to])];
  return parts.length > 0 ? { parts, wires: [] } : null;
}

export function pickPart(d: Drawing, index: number): Choice {
  return { part: at(d.sheet.parts, index).id };
}

export function pickWire(d: Drawing, wire: Wire): Choice {
  return { wire: [at(d.sheet.parts, wire.source).id, at(d.sheet.parts, wire.target).id] };
}
