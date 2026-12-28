/**
 * Mark up: the person's tools for marking up the app's page. The overlay (overlay.ts) loads this file the first time
 * it is wanted, as the person turns Mark up on or Claude marks the page; the slot serves it at /__schematic/markup.js
 * with its types stripped, so it imports nothing at run time and is lent what it needs of the overlay (`MarkupHost`).
 *
 * The marks are the workbench's: it sends them, and they are drawn here (pins, areas, strokes, arrows) with the
 * changes of those not sent yet previewed on the page. What the person does here goes back to it as a new mark, a
 * note, or a change to elements. While Mark up is on, the pointer and the keys are taken at the window, before the
 * app's own listeners: the app hears no click, key or drag of the tools, and the page still scrolls under the wheel.
 *
 * Light by design: nothing runs while nothing is marked; a moving pointer is handled once a frame, its boxes read
 * before anything is written; marks are a few plain elements in the overlay's layer and one SVG.
 */
import type { Box, ClaudeMark, Mark, MarkChanges, Markup, MarkupHost, MarkupKey, Recipient, Shape, Swatch, Tool } from './overlay';

type Point = { x: number; y: number };

/** The most points a stroke keeps. */
export const STROKE_POINTS = 48;
/** The most elements a mark names. */
const TARGETS = 8;
const ACCENT = '#0b9be6';
/** Drawings are in ink of their own, apart from the overlay's outlines. */
const INK = '#e5484d';
const SVG = 'http://www.w3.org/2000/svg';

const STYLE = `
  .layer { position: fixed; inset: 0; pointer-events: none; }
  .pin { position: fixed; display: none; min-width: 20px; height: 20px; padding: 0 6px; box-sizing: border-box; border-radius: 10px;
    background: ${ACCENT}; color: #fff; font: 650 11px/20px -apple-system, BlinkMacSystemFont, system-ui, sans-serif; text-align: center;
    transform: translate(-50%, -50%); box-shadow: 0 1px 3px rgb(0 0 0 / 30%); user-select: none; }
  .live .pin { pointer-events: auto; cursor: pointer; }
  .pin.sent { background: #7d8b96; }
  .pin.on { box-shadow: 0 0 0 2px #fff, 0 0 0 3px ${ACCENT}; }
  .area { position: fixed; display: none; box-sizing: border-box; border: 1.5px dashed ${ACCENT}; background: rgb(11 155 230 / 6%); border-radius: 2px; }
  .area.sent { border-color: #7d8b96; background: none; }
  .target { position: fixed; display: none; box-sizing: border-box; border: 1px dashed ${ACCENT}; border-radius: 2px; }
  .claude { position: fixed; display: none; box-sizing: border-box; border: 2px dashed ${ACCENT}; border-radius: 2px; }
  .frame { position: fixed; display: none; box-sizing: border-box; border: 1px solid ${ACCENT}; }
  .handle { position: fixed; display: none; width: 8px; height: 8px; margin: -4px 0 0 -4px; box-sizing: border-box; background: #fff;
    border: 1px solid ${ACCENT}; pointer-events: auto; }
  .handle.e { cursor: ew-resize; } .handle.s { cursor: ns-resize; } .handle.se { cursor: nwse-resize; }
  .landing { position: fixed; display: none; background: ${ACCENT}; border-radius: 1px; }
  .rubber { position: fixed; display: none; box-sizing: border-box; border: 1px dashed ${ACCENT}; background: rgb(11 155 230 / 8%); }
  svg.ink { position: fixed; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .ink path { fill: none; stroke: ${INK}; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
  .ink path.sent { stroke: #7d8b96; }
  .note { position: fixed; display: none; width: 264px; box-sizing: border-box; padding: 8px; border-radius: 8px; pointer-events: auto;
    background: #1c2a35; color: #f7faf9; box-shadow: 0 6px 20px rgb(0 0 0 / 28%); font: 13px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
  .note .what { margin: 0 0 5px; color: #a9b8c3; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .note textarea { display: block; width: 100%; min-height: 34px; max-height: 120px; box-sizing: border-box; resize: none; margin: 0; padding: 6px 7px;
    border: 1px solid #3a4b57; border-radius: 5px; background: #0f1b23; color: inherit; font: inherit; outline: none; }
  .note textarea:focus { border-color: ${ACCENT}; }
  .note .to { display: none; align-items: center; gap: 6px; margin: 6px 0 0; color: #a9b8c3; font-size: 11px; }
  .note select { flex: 1; min-width: 0; height: 24px; margin: 0; padding: 0 4px; border: 1px solid #3a4b57; border-radius: 5px; background: #0f1b23; color: #f7faf9;
    font: 12px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; outline: none; }
  .note select:focus-visible { border-color: ${ACCENT}; }
  .note .hint { margin: 5px 0 0; color: #a9b8c3; font-size: 11px; }
`;

/** Its x and y in turn, as points. */
function pairs(flat: readonly number[]): Point[] {
  const out: Point[] = [];
  for (let index = 0; index + 1 < flat.length; index += 2) out.push({ x: flat[index] as number, y: flat[index + 1] as number });
  return out;
}

function flatten(points: readonly Point[]): number[] {
  return points.flatMap((point) => [Math.round(point.x), Math.round(point.y)]);
}

function distanceToSegment(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** The points of a line that stay within `tolerance` of it (Ramer–Douglas–Peucker). */
function simplify(points: readonly Point[], tolerance: number): Point[] {
  if (points.length <= 2) return [...points];
  const keep = points.map((_, index) => index === 0 || index === points.length - 1);
  const spans: [number, number][] = [[0, points.length - 1]];
  while (spans.length > 0) {
    const [a, b] = spans.pop() as [number, number];
    let far = -1;
    let most = tolerance;
    for (let index = a + 1; index < b; index++) {
      const distance = distanceToSegment(points[index] as Point, points[a] as Point, points[b] as Point);
      if (distance > most) {
        most = distance;
        far = index;
      }
    }
    if (far !== -1) {
      keep[far] = true;
      spans.push([a, far], [far, b]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

/** A stroke (x, y in turn) with at most `limit` points, its shape kept as well as that many can. */
export function thin(flat: readonly number[], limit = STROKE_POINTS): number[] {
  const points = pairs(flat);
  let tolerance = 1;
  let out = simplify(points, tolerance);
  while (out.length > limit && tolerance < 256) {
    tolerance *= 2;
    out = simplify(points, tolerance);
  }
  if (out.length > limit) {
    const step = (out.length - 1) / (limit - 1);
    out = Array.from({ length: limit }, (_, index) => out[Math.round(index * step)] as Point);
  }
  return flatten(out);
}

/** The box round some points. */
export function bounds(points: readonly Point[]): Box {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * What a stroke looks like it means: a loop round something (`circle`), a stroke along under something (`underline`),
 * any other straight one (`line`), else a `scribble`.
 */
export function strokeShape(flat: readonly number[]): Shape {
  const points = pairs(flat);
  if (points.length < 2) return 'scribble';
  const box = bounds(points);
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += Math.hypot((points[index] as Point).x - (points[index - 1] as Point).x, (points[index] as Point).y - (points[index - 1] as Point).y);
  }
  const first = points[0] as Point;
  const last = points[points.length - 1] as Point;
  const gap = Math.hypot(last.x - first.x, last.y - first.y);
  const across = Math.hypot(box.width, box.height) || 1;
  // A loop round something, however wide: closed, and holding most of its box (a back-and-forth holds little).
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const here = points[index] as Point;
    const next = points[(index + 1) % points.length] as Point;
    area += here.x * next.y - next.x * here.y;
  }
  if (box.width > 12 && box.height > 12 && gap < 0.35 * across && Math.abs(area) / 2 > 0.45 * box.width * box.height) return 'circle';
  if (length > 0 && gap / length > 0.85) return box.height < 0.25 * box.width ? 'underline' : 'line';
  return 'scribble';
}

/** Where a point falls among boxes laid out in rows (a grid, wrapped cards): how many come before it, read row by row. */
export function readingSlot(boxes: readonly { top: number; bottom: number; left: number; width: number }[], point: Point): number {
  return boxes.filter((box) => box.bottom < point.y || (box.top <= point.y && box.left + box.width / 2 < point.x)).length;
}

/** Whether a box lies within an area, a few pixels' slack allowed. */
export function inside(box: Box, area: Box, slack = 2): boolean {
  return box.x >= area.x - slack && box.y >= area.y - slack && box.x + box.width <= area.x + area.width + slack && box.y + box.height <= area.y + area.height + slack;
}

/** How many of some centres (in their order along an axis) come before `at`: the place something put there takes. */
export function slot(centres: readonly number[], at: number): number {
  return centres.filter((centre) => centre < at).length;
}

/** A text's words in place of another's, its own white space round them kept: `  Save ` to `  Keep `. */
export function swapWords(text: string, words: string): string {
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const trail = /\s*$/.exec(text.slice(lead.length))?.[0] ?? '';
  return `${lead}${words}${trail}`;
}

/** The keys the workbench answers in Mark up, wherever they are pressed: the tools, undo and redo, send, remove. */
export function workbenchKey(key: MarkupKey): boolean {
  if (key.alt) return false;
  if (key.meta) return /^z$/i.test(key.key) || key.key === 'Enter';
  return /^[mvctpl]$/i.test(key.key) || key.key === 'Backspace' || key.key === 'Delete' || key.key === 'Escape';
}

function rectBox(rect: DOMRect): Box {
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function round(box: Box): Box {
  return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
}

function noChanges(): MarkChanges {
  return { text: null, style: {}, move: null };
}

function hasChanges(mark: Mark): boolean {
  return mark.changes.text !== null || mark.changes.move !== null || Object.keys(mark.changes.style).length > 0;
}

/** An element's words as they read on the page (its blocks apart), where the browser lays it out; else its text. */
function wordsOf(element: Element): string {
  const laid = (element as HTMLElement).innerText;
  return (typeof laid === 'string' ? laid : (element.textContent ?? '')).replace(/\s+/g, ' ').trim();
}

/** An element, briefly, for the words of where something landed: `<li.row> "Website redesign"`, so one of its kind is told apart. */
function brief(element: Element): string {
  const first = [...element.classList].find((name) => !/^(ng-|cdk-)/.test(name));
  const words = wordsOf(element);
  const said = words === '' ? '' : ` "${words.length > 30 ? `${words.slice(0, 29)}…` : words}"`;
  return `<${element.tagName.toLowerCase()}${first === undefined ? '' : `.${first}`}>${said}`;
}

/** Where a label `width` wide starts over something at `left`: in the page, `page` wide. */
function clampLeft(left: number, width: number, page: number): number {
  return Math.max(4, Math.min(left, page - width - 4));
}

/** What the page's cursor is for each tool. */
/** What a click inside is taken as a whole: a control, with the label and icon inside it. */
const CONTROLS = 'button, a[href], [role=button], [role=link], [role=tab], [role=menuitem], [role=option], label, summary, select';

/** Illustrator's keys for the tools, as the workbench has them (`TOOLS` in app-surface/marks.ts). */
const TOOL_KEYS: Record<string, Tool> = { v: 'select', c: 'note', t: 'text', p: 'pen', l: 'arrow' };

const CURSORS: Record<Tool, string> = { select: 'default', note: 'crosshair', text: 'text', pen: 'crosshair', arrow: 'crosshair' };

type Gesture =
  | { kind: 'move'; x0: number; y0: number; started: boolean; base: { dx: number; dy: number } }
  | { kind: 'resize'; edge: 'e' | 's' | 'se'; x0: number; y0: number; element: HTMLElement; width: number; height: number }
  | { kind: 'area'; x0: number; y0: number; started: boolean; target: Element | null }
  | { kind: 'tap'; x0: number; y0: number }
  | { kind: 'pen'; points: number[] }
  | { kind: 'arrow'; x0: number; y0: number };

/** A mark as drawn: its pin, and its area, stroke or the outlines of its elements. */
type Drawn = {
  mark: Mark;
  state: 'draft' | 'sent' | 'pending';
  pin: HTMLElement;
  area: HTMLElement | null;
  stroke: SVGPathElement | null;
  head: SVGPathElement | null;
  targets: HTMLElement[];
};

/** One of Claude's marks as drawn: an outline and its note. */
/** One of Claude's marks as drawn; its label's size, read once (its words do not change). */
type ClaudeDrawn = { mark: ClaudeMark; box: HTMLElement; label: HTMLElement; size?: { width: number; height: number } };

/** What the page had before a preview changed it: put back when the preview goes. */
type Kept = { style: string | null; text: { node: Text; data: string } | null; key: string };

/** Puts Mark up on the page the overlay holds. */
export function install(host: MarkupHost): Markup {
  const { win, holder, root } = host;
  const doc = win.document;

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
    const made = doc.createElement(tag);
    made.className = className;
    return made;
  };
  const style = doc.createElement('style');
  style.textContent = STYLE;
  const layer = element('div', 'layer');
  const ink = doc.createElementNS(SVG, 'svg');
  ink.setAttribute('class', 'ink');
  const marksLayer = element('div', 'layer');
  const frame = element('div', 'frame');
  const handles = (['e', 's', 'se'] as const).map((edge) => {
    const handle = element('div', `handle ${edge}`);
    handle.dataset['handle'] = edge;
    return handle;
  });
  const landingLine = element('div', 'landing');
  const rubber = element('div', 'rubber');
  const liveStroke = doc.createElementNS(SVG, 'path');
  const liveHead = doc.createElementNS(SVG, 'path');
  const noteBox = element('div', 'note');
  const noteWhat = element('p', 'what');
  const noteText = element('textarea', '');
  const noteHint = element('p', 'hint');
  noteText.rows = 2;
  noteText.placeholder = 'What should change?';
  noteHint.textContent = 'Enter keeps · ⌘Enter sends all · Esc';
  // Who the note is for, where the app runs several workflows' changes.
  const noteTo = element('label', 'to');
  const noteFor = element('select', '');
  noteTo.append('For', noteFor);
  noteBox.append(noteWhat, noteText, noteTo, noteHint);
  layer.append(marksLayer, frame, ...handles, landingLine, rubber, noteBox);
  root.append(style, ink, layer);
  // The page's cursor says the tool: one rule of ours in its head while Mark up is on.
  const cursor = doc.createElement('style');
  cursor.setAttribute('data-schematic-markup', '');

  let on = false;
  let tool: Tool = 'select';
  let drafts: Mark[] = [];
  let sent: Mark[] = [];
  let claude: ClaudeMark[] = [];
  let selectedId: string | null = null;
  /** A new mark whose note is being written: drawn, and not the workbench's until kept. */
  let pending: Mark | null = null;
  let picked: Element[] = [];
  /** What ⌥↓ goes back down to, after ⌥↑. */
  let below: Element[] = [];
  let gesture: Gesture | null = null;
  let note: { mark: Mark; fresh: boolean } | null = null;
  let recipients: readonly Recipient[] = [];
  let recipient = '';
  let editing: { span: HTMLElement; node: Text; before: string } | null = null;
  let drawn: Drawn[] = [];
  let claudeDrawn: ClaudeDrawn[] = [];
  /** The selection's frame and the landing line are out of sight for a picture, until the pointer moves. */
  let quiet = false;
  let swatchesSent = false;
  /** Claude's marks as last drawn: new ones are brought into sight. */
  let claudeTold = '[]';
  /** The pointer as it moved last, handled once a frame. */
  let pointer: { x: number; y: number; shift: boolean; type: string } | null = null;
  let frameAsked = 0;
  let placeAsked = 0;
  let ticking: number | undefined;
  /** Keys taken at keydown: their keyup is not the app's either. */
  const taken = new Set<string>();
  const applied = new Map<Element, Kept>();
  const found = new Map<string, Element>();

  // --- Finding things on the page

  const resolve = (selector: string): Element | null => {
    const cached = found.get(selector);
    if (cached?.isConnected) return cached;
    let at: Element | null = null;
    try {
      at = selector === '' ? null : doc.querySelector(selector);
    } catch {
      at = null;
    }
    if (at === null) found.delete(selector);
    else found.set(selector, at);
    return at;
  };
  /** The app's element at a point: under the overlay's layer, and under a text being edited. */
  const elementAt = (x: number, y: number): Element | null => {
    const all = typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(x, y) : typeof doc.elementFromPoint === 'function' ? [doc.elementFromPoint(x, y)] : [];
    for (const at of all) {
      if (at === null || at === holder || at === doc.documentElement) continue;
      if (editing !== null && at === editing.span) return at.parentElement;
      return at;
    }
    return null;
  };
  /** An element, or the control it is in. */
  const unit = (element: Element): Element => {
    const control = element.closest(CONTROLS);
    return control !== null && control !== doc.body ? control : element;
  };
  /**
   * The app's element an event is on: the innermost, through the app's own open shadow roots; but a control it is in
   * (a button, a link, a field), as a designer's click takes a group: its label's span is part of it. ⌥↑ and ⌥↓ go
   * up and back down.
   */
  const targetOf = (event: Event): Element | null => {
    const first = event.composedPath()[0] ?? event.target;
    const mouse = event as MouseEvent;
    const at = first instanceof win.Element && first !== holder && first !== doc.documentElement && !holder.contains(first) ? first : elementAt(mouse.clientX, mouse.clientY);
    return at === null ? null : unit(at);
  };
  /** What of ours is at a point: a pin, a handle, the note box. */
  const oursAt = (x: number, y: number): HTMLElement | null => {
    const at = typeof root.elementFromPoint === 'function' ? root.elementFromPoint(x, y) : null;
    return at instanceof win.HTMLElement && layer.contains(at) ? at : null;
  };
  /** Elements in an area: the largest wholly inside it, from a few points across it; else the one it lies in. */
  const inArea = (area: Box): Element[] => {
    const kept = new Set<Element>();
    for (let column = 0; column < 5; column++) {
      for (let row = 0; row < 4; row++) {
        const deepest = elementAt(area.x + (area.width * (column + 0.5)) / 5, area.y + (area.height * (row + 0.5)) / 4);
        let best: Element | null = null;
        for (let at: Element | null = deepest; at !== null && at !== doc.body && at !== doc.documentElement; at = at.parentElement) {
          if (!inside(rectBox(at.getBoundingClientRect()), area)) break;
          best = at;
        }
        if (best !== null) kept.add(best);
      }
    }
    const list = [...kept].filter((one) => ![...kept].some((other) => other !== one && other.contains(one)));
    if (list.length === 0) {
      const middle = elementAt(area.x + area.width / 2, area.y + area.height / 2);
      return middle === null ? [] : [middle];
    }
    return list.sort((a, b) => (a.compareDocumentPosition(b) & 4 /* following */ ? -1 : 1)).slice(0, TARGETS);
  };
  /** What a stroke is over: what it rings, what is above a line under it, else what it crosses. */
  const underStroke = (points: Point[], shape: Shape): Element[] => {
    if (shape === 'circle') return inArea(bounds(points));
    const lift = shape === 'underline' ? -10 : 0;
    const out: Element[] = [];
    const step = Math.max(1, Math.floor(points.length / 10));
    for (let index = 0; index < points.length; index += step) {
      const at = elementAt((points[index] as Point).x, (points[index] as Point).y + lift);
      if (at !== null && !out.includes(at)) out.push(at);
    }
    return out.filter((one) => !out.some((other) => other !== one && one.contains(other))).slice(0, 6);
  };

  // --- Marks

  const nextNumber = () => Math.max(0, ...drafts.map((mark) => mark.n), ...sent.map((mark) => mark.n), pending?.n ?? 0) + 1;
  const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((one) => b.includes(one));
  /** The person's mark not sent yet on exactly these elements. */
  const markOn = (elements: readonly Element[]): Mark | undefined => {
    const selectors = elements.map((one) => host.selectorFor(one));
    return drafts.find((mark) => mark.kind === 'element' && sameSet(mark.targets.map((target) => target.selector), selectors));
  };
  const elementMark = (elements: Element[], at: Point | null): Mark => {
    const first = elements[0] as Element;
    const rect = first.getBoundingClientRect();
    return {
      id: newId(),
      n: nextNumber(),
      kind: 'element',
      note: '',
      targets: elements.slice(0, TARGETS).map((one) => host.describe(one)),
      changes: noChanges(),
      anchor: host.selectorFor(first),
      points: at === null ? [Math.round(rect.width), 0] : [Math.round(at.x - rect.left), Math.round(at.y - rect.top)],
      box: null,
      shape: null,
      path: host.path(),
    };
  };
  /** A mark placed by the element at `start`, its points offsets from it. */
  const placedMark = (kind: Mark['kind'], start: Point, points: Point[], targets: Element[], box: Box | null, shape: Shape | null): Mark | null => {
    const anchor = elementAt(start.x, start.y) ?? doc.body;
    if (anchor === null) return null;
    const rect = anchor.getBoundingClientRect();
    return {
      id: newId(),
      n: nextNumber(),
      kind,
      note: '',
      targets: targets.slice(0, TARGETS).map((one) => host.describe(one)),
      changes: noChanges(),
      anchor: host.selectorFor(anchor),
      points: flatten(points.map((point) => ({ x: point.x - rect.left, y: point.y - rect.top }))),
      box: box === null ? null : round(box),
      shape,
      path: host.path(),
    };
  };
  /** Where a mark is now, in the viewport: its anchor's box, and its points there. */
  const located = (mark: Mark): { rect: DOMRect; points: Point[] } | null => {
    const anchor = resolve(mark.anchor);
    if (anchor === null) return null;
    const rect = anchor.getBoundingClientRect();
    return { rect, points: pairs(mark.points).map((point) => ({ x: rect.left + point.x, y: rect.top + point.y })) };
  };
  const pinOf = (mark: Mark, points: Point[]): Point | null => (mark.kind === 'arrow' ? (points[1] ?? null) : (points[0] ?? null));

  // --- Previews: the changes of the marks not sent, on the page; what they replaced kept, and put back

  const restore = (target: Element, kept: Kept) => {
    if (kept.style === null) target.removeAttribute('style');
    else target.setAttribute('style', kept.style);
    if (kept.text !== null) kept.text.node.data = kept.text.data;
  };
  /** Keeps what an element is before a gesture changes it, once. */
  const remember = (target: Element) => {
    if (!applied.has(target)) applied.set(target, { style: target.getAttribute('style'), text: null, key: '' });
  };
  const textIn = (target: Element, words: string): Text | null => {
    const walker = doc.createTreeWalker(target, 4 /* text */);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node as Text).data.trim() === words) return node as Text;
    }
    return null;
  };
  const apply = () => {
    const wanted = new Map<Element, { style: [string, string][]; text: { before: string; after: string } | null }>();
    for (const mark of drafts) {
      if (mark.kind !== 'element') continue;
      for (const target of mark.targets) {
        const at = resolve(target.selector);
        if (at === null) continue;
        const want = wanted.get(at) ?? { style: [], text: null };
        for (const [name, change] of Object.entries(mark.changes.style)) want.style.push([name, change.after]);
        if (mark.changes.move !== null) want.style.push(['translate', `${mark.changes.move.dx}px ${mark.changes.move.dy}px`]);
        if (mark.changes.text !== null && mark.targets.length === 1) want.text = mark.changes.text;
        wanted.set(at, want);
      }
    }
    for (const [target, kept] of [...applied]) {
      const want = wanted.get(target);
      if (want !== undefined && kept.key === JSON.stringify(want) && target.isConnected) {
        wanted.delete(target);
        continue;
      }
      restore(target, kept);
      applied.delete(target);
    }
    for (const [target, want] of wanted) {
      const kept: Kept = { style: target.getAttribute('style'), text: null, key: JSON.stringify(want) };
      const styled = target as HTMLElement;
      for (const [name, value] of want.style) styled.style?.setProperty(name, value, 'important');
      if (want.text !== null) {
        const node = textIn(target, want.text.before) ?? textIn(target, want.text.after);
        if (node !== null) {
          kept.text = { node, data: swapWords(node.data, want.text.before) };
          node.data = swapWords(node.data, want.text.after);
        }
      }
      applied.set(target, kept);
    }
  };

  // --- Drawing

  const render = () => {
    marksLayer.replaceChildren();
    ink.replaceChildren(liveStroke, liveHead);
    drawn = [];
    const persons: [Mark, Drawn['state']][] = [
      ...sent.map((mark): [Mark, Drawn['state']] => [mark, 'sent']),
      ...drafts.map((mark): [Mark, Drawn['state']] => [mark, 'draft']),
      ...(pending === null ? [] : [[pending, 'pending'] as [Mark, Drawn['state']]]),
    ];
    const pins: HTMLElement[] = [];
    for (const [mark, state] of persons) {
      const pin = element('div', `pin ${state === 'sent' ? 'sent' : ''}${mark.id === selectedId ? ' on' : ''}`);
      pin.dataset['pin'] = mark.id;
      pin.textContent = String(mark.n);
      pin.title = mark.note;
      pins.push(pin);
      const one: Drawn = { mark, state, pin, area: null, stroke: null, head: null, targets: [] };
      if (mark.kind === 'area') {
        one.area = element('div', `area ${state === 'sent' ? 'sent' : ''}`);
        marksLayer.append(one.area);
      }
      if (mark.kind === 'draw' || mark.kind === 'arrow') {
        one.stroke = doc.createElementNS(SVG, 'path');
        one.stroke.setAttribute('class', state === 'sent' ? 'sent' : '');
        ink.append(one.stroke);
        if (mark.kind === 'arrow') {
          one.head = doc.createElementNS(SVG, 'path');
          one.head.setAttribute('class', state === 'sent' ? 'sent' : '');
          ink.append(one.head);
        }
      }
      if (mark.id === selectedId) {
        one.targets = mark.targets.map(() => element('div', 'target'));
        marksLayer.append(...one.targets);
      }
      drawn.push(one);
    }
    claudeDrawn = claude.slice(0, 8).map((mark, index) => {
      const box = element('div', 'claude');
      const label = element('div', 'label');
      // Lettered as the dock lists them: A, B, C.
      const name = `Claude ${String.fromCharCode(65 + index)}`;
      label.textContent = mark.note === '' ? name : `${name}: ${mark.note}`;
      marksLayer.append(box, label);
      return { mark, box, label };
    });
    // Pins over everything else of the marks.
    marksLayer.append(...pins);
    layer.classList.toggle('live', on);
    place();
  };

  const hide = (...nodes: (HTMLElement | null)[]) => {
    for (const node of nodes) if (node !== null) node.style.display = 'none';
  };
  const boxAt = (node: HTMLElement, box: Box) => {
    Object.assign(node.style, { display: 'block', left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
  };
  const strokePath = (points: Point[]) =>
    points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('');
  const headPath = (from: Point, to: Point) => {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const wing = (turn: number) => `M${to.x.toFixed(1)} ${to.y.toFixed(1)}L${(to.x - 12 * Math.cos(angle + turn)).toFixed(1)} ${(to.y - 12 * Math.sin(angle + turn)).toFixed(1)}`;
    return `${wing(0.5)}${wing(-0.5)}`;
  };
  /** Where the note box goes: under the pin, else over it; in the page. */
  const placeNote = (at: Point) => {
    const height = noteBox.offsetHeight || 110;
    const left = clampLeft(at.x - 14, 264, win.innerWidth);
    const below = at.y + 16;
    const top = below + height > win.innerHeight - 8 ? Math.max(8, at.y - height - 16) : below;
    Object.assign(noteBox.style, { display: 'block', left: `${left}px`, top: `${top}px` });
  };

  /** Places every mark by where its anchor is now: every box read first, then everything written. */
  const place = () => {
    placeAsked = 0;
    const reads = drawn.map((one) => ({ one, at: located(one.mark), targets: one.targets.map((_, index) => resolve(one.mark.targets[index]?.selector ?? '')?.getBoundingClientRect() ?? null) }));
    const claudeReads = claudeDrawn.map((one) => {
      const theirs = one.mark.mark === null ? undefined : [...drafts, ...sent].find((mark) => mark.n === one.mark.mark);
      const target = one.mark.selector !== null ? resolve(one.mark.selector) : theirs?.kind === 'element' ? resolve(theirs.targets[0]?.selector ?? '') : null;
      const at = theirs === undefined ? null : located(theirs);
      return { one, rect: target?.getBoundingClientRect() ?? null, pin: theirs === undefined || at === null ? null : pinOf(theirs, at.points) };
    });
    const selection = on && tool === 'select' && !quiet ? picked.filter((one) => one.isConnected).map((one) => one.getBoundingClientRect()) : [];
    const noteAt = note === null ? null : (reads.find((read) => read.one.mark.id === note?.mark.id)?.at ?? located(note.mark));

    for (const { one, at, targets } of reads) {
      if (at === null) {
        hide(one.pin, one.area, ...one.targets);
        one.stroke?.setAttribute('d', '');
        one.head?.setAttribute('d', '');
        continue;
      }
      const pin = pinOf(one.mark, at.points);
      if (pin === null) hide(one.pin);
      else Object.assign(one.pin.style, { display: 'block', left: `${pin.x}px`, top: `${pin.y}px` });
      if (one.area !== null) {
        const [a, b] = at.points;
        if (a !== undefined && b !== undefined) boxAt(one.area, bounds([a, b]));
      }
      if (one.stroke !== null) one.stroke.setAttribute('d', strokePath(at.points));
      if (one.head !== null && at.points.length >= 2) one.head.setAttribute('d', headPath(at.points[0] as Point, at.points[1] as Point));
      one.targets.forEach((node, index) => {
        const rect = targets[index];
        if (rect === null || rect === undefined) hide(node);
        else boxAt(node, rectBox(rect));
      });
    }
    // Claude's labels, each where no other is: over its box, else inside its top, else under it, else further down.
    const labelled: Box[] = [];
    for (const { one, rect, pin } of claudeReads) {
      if (rect !== null) boxAt(one.box, rectBox(rect));
      else hide(one.box);
      const anchor = rect !== null ? { x: rect.left, y: rect.top } : pin;
      if (anchor === null) {
        hide(one.label);
        continue;
      }
      one.label.style.display = 'block';
      one.size ??= { width: one.label.offsetWidth, height: one.label.offsetHeight || 20 };
      const { width, height } = one.size;
      const left = clampLeft(anchor.x, width, win.innerWidth);
      const clear = (top: number) => !labelled.some((box) => left < box.x + box.width && box.x < left + width && top < box.y + box.height && box.y < top + height);
      const places = [anchor.y >= height + 2 ? anchor.y - height - 2 : null, rect !== null && rect.height > height * 2 ? anchor.y + 2 : null, anchor.y + (rect?.height ?? 0) + 4];
      let top = places.find((place): place is number => place !== null && clear(place)) ?? (places.find((place): place is number => place !== null) as number);
      for (let tries = 0; tries < 8 && !clear(top); tries++) top += height + 2;
      labelled.push({ x: left, y: top, width, height });
      one.label.style.top = `${top}px`;
      one.label.style.left = `${left}px`;
    }
    if (selection.length === 0) hide(frame, ...handles);
    else {
      const left = Math.min(...selection.map((rect) => rect.left));
      const top = Math.min(...selection.map((rect) => rect.top));
      const box = { x: left, y: top, width: Math.max(...selection.map((rect) => rect.right)) - left, height: Math.max(...selection.map((rect) => rect.bottom)) - top };
      boxAt(frame, box);
      for (const handle of handles) {
        if (selection.length > 1) {
          hide(handle);
          continue;
        }
        const edge = handle.dataset['handle'];
        Object.assign(handle.style, {
          display: 'block',
          left: `${edge === 's' ? box.x + box.width / 2 : box.x + box.width}px`,
          top: `${edge === 'e' ? box.y + box.height / 2 : box.y + box.height}px`,
        });
      }
    }
    if (quiet) hide(landingLine);
    if (note === null || noteAt === null) hide(noteBox);
    else {
      const pin = pinOf(note.mark, noteAt.points) ?? { x: noteAt.rect.left, y: noteAt.rect.top };
      placeNote(pin);
    }
    keepPlacing();
  };
  const askPlace = () => {
    if (placeAsked === 0) placeAsked = win.requestAnimationFrame(place);
  };
  /** While anything of Mark up is on the page, it is placed again twice a second, as the page may move under it. */
  const keepPlacing = () => {
    const wanted = drawn.length > 0 || claudeDrawn.length > 0 || picked.length > 0 || note !== null;
    if (wanted && ticking === undefined) ticking = win.setInterval(place, 500);
    if (!wanted && ticking !== undefined) {
      win.clearInterval(ticking);
      ticking = undefined;
    }
  };
  win.addEventListener('scroll', () => (drawn.length > 0 || claudeDrawn.length > 0 || picked.length > 0 || note !== null) && askPlace(), { capture: true, passive: true });
  win.addEventListener('resize', askPlace, { passive: true });

  // --- Select

  const pick = (elements: Element[]) => {
    picked = elements.filter((one) => one !== doc.body && one !== doc.documentElement);
    const first = picked[0];
    host.post({ kind: 'picked', selection: picked.slice(0, TARGETS).map((one) => host.describe(one)), design: first === undefined ? {} : host.design(first) });
    place();
  };
  const moveOf = (elements: Element[]) => markOn(elements)?.changes.move ?? { dx: 0, dy: 0 };
  const translate = (elements: Element[], dx: number, dy: number) => {
    for (const one of elements) {
      remember(one);
      (one as HTMLElement).style?.setProperty('translate', `${dx}px ${dy}px`, 'important');
    }
  };
  /** Where an element now lands among its siblings, in words, and a line where it goes: null where its place is as it was. */
  const landing = (moved: Element): { words: string | null; line: Box | null } => {
    const parent = moved.parentElement;
    if (parent === null) return { words: null, line: null };
    const rect = moved.getBoundingClientRect();
    const centre = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const outer = parent.getBoundingClientRect();
    if (!inside({ x: centre.x, y: centre.y, width: 0, height: 0 }, rectBox(outer), 0)) {
      // Out of its parent: into another element there, else where it is from its parent (not "into" the page round both).
      const over = (typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(centre.x, centre.y) : []).find(
        (at) => at !== holder && at !== doc.documentElement && !moved.contains(at),
      );
      if (over !== undefined && !over.contains(parent)) return { words: `into ${brief(over)}`, line: null };
      const side = centre.y > outer.bottom ? 'below' : centre.y < outer.top ? 'above' : centre.x < outer.left ? 'left of' : 'right of';
      return { words: `out of its parent, ${side} ${brief(parent)}`, line: null };
    }
    const flow = win.getComputedStyle(parent);
    const grid = flow.display.includes('grid');
    const across = grid || (flow.display.includes('flex') && flow.flexDirection.startsWith('row'));
    const siblings = [...parent.children].filter((one) => one !== moved && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(one.tagName));
    const boxes = siblings.map((one) => one.getBoundingClientRect());
    // A grid is read row by row: what ends above, and what is left of it on its row, comes before.
    const at = grid
      ? readingSlot(boxes, centre)
      : slot(
          boxes.map((box) => (across ? box.left + box.width / 2 : box.top + box.height / 2)),
          across ? centre.x : centre.y,
        );
    const was = siblings.filter((one) => one.compareDocumentPosition(moved) & 4 /* following */).length;
    if (at === was) return { words: null, line: null };
    const next = boxes[at];
    const previous = boxes[at - 1];
    const words = siblings[at] !== undefined ? `before ${brief(siblings[at] as Element)}` : `after ${brief(siblings[at - 1] as Element)}`;
    const line =
      next !== undefined
        ? across
          ? { x: next.left - 2, y: next.top, width: 2, height: next.height }
          : { x: next.left, y: next.top - 2, width: next.width, height: 2 }
        : previous !== undefined
          ? across
            ? { x: previous.right, y: previous.top, width: 2, height: previous.height }
            : { x: previous.left, y: previous.bottom, width: previous.width, height: 2 }
          : null;
    return { words, line };
  };
  /** Tells the workbench what changed on elements: it keeps it on their mark (a new one if they have none). */
  const changed = (elements: Element[], changes: Partial<MarkChanges>) => {
    const first = elements[0];
    if (first === undefined) return;
    const rect = first.getBoundingClientRect();
    host.post({
      kind: 'change',
      targets: elements.slice(0, TARGETS).map((one) => host.describe(one)),
      pin: [Math.round(rect.width), 0],
      changes: { ...noChanges(), ...changes },
    });
  };
  const nudge = (dx: number, dy: number) => {
    const base = moveOf(picked);
    const total = { dx: base.dx + dx, dy: base.dy + dy };
    translate(picked, total.dx, total.dy);
    const lands = picked.length === 1 ? landing(picked[0] as Element) : { words: null };
    changed(picked, { move: total.dx === 0 && total.dy === 0 ? null : { ...total, landing: lands.words } });
    place();
  };

  // --- Notes

  const what = (mark: Mark): string => {
    const first = mark.targets[0];
    const name = first === undefined ? '' : `<${first.tag}${first.classes[0] === undefined ? '' : `.${first.classes[0]}`}>`;
    const more = mark.targets.length > 1 ? ` and ${mark.targets.length - 1} more` : '';
    switch (mark.kind) {
      case 'area':
        return `${mark.n} · Area over ${name}${more}`;
      case 'draw':
        return `${mark.n} · Drawing over ${name}${more}`;
      case 'arrow':
        return `${mark.n} · Arrow from ${name} to ${mark.targets[1] === undefined ? '…' : `<${mark.targets[1].tag}>`}`;
      default:
        return `${mark.n} · ${name}${more}`;
    }
  };
  const growNote = () => {
    noteText.style.height = 'auto';
    noteText.style.height = `${Math.min(120, noteText.scrollHeight + 2)}px`;
  };
  /** The note box's choice of who it is for, with `to` chosen. */
  const offerFor = (to: string) => {
    noteTo.style.display = recipients.length > 0 ? 'flex' : 'none';
    noteFor.replaceChildren(
      ...recipients.map((one) => {
        const option = element('option', '');
        option.value = one.id;
        option.textContent = one.label;
        option.selected = one.id === to;
        return option;
      }),
    );
  };
  const openNote = (mark: Mark, fresh: boolean) => {
    if (note !== null) keepNote();
    note = { mark, fresh };
    if (fresh) pending = mark;
    noteWhat.textContent = what(mark);
    noteText.value = mark.note;
    offerFor(mark.to ?? recipient);
    render();
    growNote();
    noteText.focus();
    noteText.select();
  };
  const closeNote = () => {
    note = null;
    hide(noteBox);
    noteText.blur();
  };
  /** Keeps the note being written: a new mark goes to the workbench (an empty one only where it says something). */
  const keepNote = (andSend = false) => {
    if (note === null) return;
    const { mark, fresh } = note;
    const words = noteText.value.trim().slice(0, 2000);
    const to = recipients.length > 0 ? noteFor.value : '';
    closeNote();
    if (fresh) {
      pending = null;
      if (words !== '' || hasChanges(mark)) {
        const kept = { ...mark, note: words, ...(to === '' ? {} : { to }) };
        drafts = [...drafts, kept];
        host.post({ kind: 'mark', mark: kept });
      }
      render();
    } else {
      if (words !== mark.note) host.post({ kind: 'note', id: mark.id, note: words });
      if (to !== '' && to !== (mark.to ?? recipient)) host.post({ kind: 'to', id: mark.id, to });
    }
    if (andSend) host.post({ kind: 'key', key: { key: 'Enter', meta: true, shift: false, alt: false } });
  };
  const dropNote = () => {
    if (note === null) return;
    const fresh = note.fresh;
    closeNote();
    if (fresh) {
      pending = null;
      render();
    }
  };
  /** A note on the elements selected: on their mark, or on a new one. */
  const noteOnPicked = () => {
    if (picked.length === 0) return;
    const mark = markOn(picked);
    openNote(mark ?? elementMark(picked, null), mark === undefined);
  };

  // --- Text, rewritten in place

  const textAt = (x: number, y: number): Text | null => {
    const caret = doc as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const node = caret.caretPositionFromPoint?.(x, y)?.offsetNode ?? caret.caretRangeFromPoint?.(x, y)?.startContainer ?? null;
    if (node !== null && node.nodeType === 3 && (node as Text).data.trim() !== '' && !holder.contains(node)) return node as Text;
    const at = elementAt(x, y);
    return at === null ? null : firstText(at);
  };
  const firstText = (at: Element): Text | null => {
    const walker = doc.createTreeWalker(at, 4 /* text */);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if ((node as Text).data.trim() !== '') return node as Text;
    return null;
  };
  const startEdit = (node: Text) => {
    const parent = node.parentElement;
    if (parent === null || ['INPUT', 'TEXTAREA', 'SCRIPT', 'STYLE'].includes(parent.tagName)) return;
    // The text alone, in a span of ours for the time it is edited, so that nothing else of the element can be.
    const span = doc.createElement('span');
    span.setAttribute('data-schematic-edit', '');
    span.style.cssText = `outline: 1.5px solid ${ACCENT}; outline-offset: 2px; border-radius: 1px; cursor: text;`;
    try {
      span.contentEditable = 'plaintext-only';
    } catch {
      span.contentEditable = 'true';
    }
    node.before(span);
    span.append(node);
    editing = { span, node, before: node.data };
    span.focus();
    const range = doc.createRange();
    range.selectNodeContents(span);
    const selection = win.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const finishEdit = (keep: boolean) => {
    if (editing === null) return;
    const { span, node, before } = editing;
    editing = null;
    const after = keep ? (span.textContent ?? '') : before;
    const parent = span.parentElement;
    // The text node the app knows, back where it was, with the words written in it.
    span.replaceWith(node);
    win.getSelection()?.removeAllRanges();
    if (parent === null) return;
    remember(parent);
    const kept = applied.get(parent);
    if (kept !== undefined && kept.text === null) kept.text = { node, data: before };
    node.data = after;
    if (after.trim() !== before.trim()) changed([parent], { text: { before: before.trim(), after: after.trim() } });
  };

  // --- The pointer

  const onDown = (event: PointerEvent, ours: boolean) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // The click itself gives nothing the focus (its default is stopped, the app's): the page takes the keys from a
    // field of the workbench or of the app, so that the tools' keys come here.
    const active = doc.activeElement;
    if (active instanceof win.HTMLElement && active !== holder && active !== doc.body && !(editing !== null && editing.span.contains(active))) active.blur();
    win.focus();
    const x = event.clientX;
    const y = event.clientY;
    if (editing !== null) finishEdit(true);
    if (ours) {
      const hit = oursAt(x, y);
      const edge = hit?.dataset['handle'];
      if ((edge === 'e' || edge === 's' || edge === 'se') && picked.length === 1) {
        const target = picked[0] as HTMLElement;
        const computed = win.getComputedStyle(target);
        const rect = target.getBoundingClientRect();
        remember(target);
        gesture = { kind: 'resize', edge, x0: x, y0: y, element: target, width: parseFloat(computed.width) || rect.width, height: parseFloat(computed.height) || rect.height };
        capture(event);
        return;
      }
      const id = hit?.dataset['pin'];
      if (id !== undefined) {
        choose(id);
        return;
      }
    }
    if (note !== null) keepNote();
    const target = targetOf(event);
    const touch = event.pointerType === 'touch';
    switch (tool) {
      case 'select': {
        if (target === null) return pick([]);
        if (event.shiftKey) return pick(picked.includes(target) ? picked.filter((one) => one !== target) : [...picked, target]);
        if (!picked.some((one) => one === target || one.contains(target))) {
          below = [];
          pick([target]);
        }
        if (!touch) {
          gesture = { kind: 'move', x0: x, y0: y, started: false, base: moveOf(picked) };
          capture(event);
        }
        return;
      }
      case 'note':
        gesture = touch ? { kind: 'tap', x0: x, y0: y } : { kind: 'area', x0: x, y0: y, started: false, target };
        if (!touch) capture(event);
        return;
      case 'text':
        gesture = { kind: 'tap', x0: x, y0: y };
        return;
      case 'pen':
        gesture = { kind: 'pen', points: [x, y] };
        capture(event);
        return;
      case 'arrow':
        gesture = { kind: 'arrow', x0: x, y0: y };
        capture(event);
        return;
    }
  };
  const capture = (event: PointerEvent) => {
    try {
      holder.setPointerCapture?.(event.pointerId);
    } catch {
      // A pointer the page no longer has: the gesture ends with its next up.
    }
  };
  const onFrame = () => {
    frameAsked = 0;
    const at = pointer;
    if (at === null) return;
    if (gesture !== null) return update(gesture, at);
    if (at.type !== 'touch' && (tool === 'select' || tool === 'note' || tool === 'text')) host.hover(oursAt(at.x, at.y) === null ? elementAt(at.x, at.y) : null);
  };
  /** A gesture followed to where the pointer is: the page and the marks drawn as they would be. */
  const update = (step: Gesture, at: { x: number; y: number; shift: boolean }) => {
    if (step.kind === 'move') {
      const dx = at.x - step.x0;
      const dy = at.y - step.y0;
      if (!step.started && Math.hypot(dx, dy) < 3) return;
      step.started = true;
      host.hover(null);
      translate(picked, step.base.dx + dx, step.base.dy + dy);
      const line = picked.length === 1 ? landing(picked[0] as Element).line : null;
      if (line === null) hide(landingLine);
      else boxAt(landingLine, line);
      place();
    } else if (step.kind === 'resize') {
      let width = step.edge === 's' ? step.width : Math.max(1, step.width + at.x - step.x0);
      let height = step.edge === 'e' ? step.height : Math.max(1, step.height + at.y - step.y0);
      if (at.shift && step.edge === 'se') {
        const scale = Math.max(width / step.width, height / step.height);
        width = step.width * scale;
        height = step.height * scale;
      }
      step.element.style.setProperty('width', `${Math.round(width)}px`, 'important');
      step.element.style.setProperty('height', `${Math.round(height)}px`, 'important');
      place();
    } else if (step.kind === 'area') {
      if (!step.started && Math.hypot(at.x - step.x0, at.y - step.y0) < 4) return;
      step.started = true;
      host.hover(null);
      boxAt(rubber, bounds([{ x: step.x0, y: step.y0 }, at]));
    } else if (step.kind === 'pen') {
      const last = pairs(step.points.slice(-2))[0] as Point;
      if (Math.hypot(at.x - last.x, at.y - last.y) >= 2) step.points.push(at.x, at.y);
      liveStroke.setAttribute('d', strokePath(pairs(step.points)));
    } else if (step.kind === 'arrow') {
      const from = { x: step.x0, y: step.y0 };
      liveStroke.setAttribute('d', strokePath([from, at]));
      liveHead.setAttribute('d', Math.hypot(at.x - from.x, at.y - from.y) > 8 ? headPath(from, at) : '');
    }
  };
  const onMove = (event: PointerEvent) => {
    pointer = { x: event.clientX, y: event.clientY, shift: event.shiftKey, type: event.pointerType ?? 'mouse' };
    if (quiet) {
      quiet = false;
      askPlace();
    }
    if (frameAsked === 0) frameAsked = win.requestAnimationFrame(onFrame);
  };
  const onUp = (event: PointerEvent) => {
    const step = gesture;
    gesture = null;
    if (step === null) return;
    // The last of the pointer, whether or not a frame took it.
    pointer = { x: event.clientX, y: event.clientY, shift: event.shiftKey, type: event.pointerType ?? 'mouse' };
    if (step.kind !== 'pen' && step.kind !== 'tap') update(step, pointer);
    try {
      holder.releasePointerCapture?.(event.pointerId);
    } catch {
      // Not captured: nothing to release.
    }
    hide(landingLine, rubber);
    liveStroke.setAttribute('d', '');
    liveHead.setAttribute('d', '');
    const x = event.clientX;
    const y = event.clientY;
    switch (step.kind) {
      case 'move': {
        if (!step.started) return;
        const dx = step.base.dx + Math.round(x - step.x0);
        const dy = step.base.dy + Math.round(y - step.y0);
        const lands = picked.length === 1 ? landing(picked[0] as Element).words : null;
        changed(picked, { move: dx === 0 && dy === 0 && lands === null ? null : { dx, dy, landing: lands } });
        return;
      }
      case 'resize': {
        const style = step.element.style;
        const width = style.getPropertyValue('width');
        const height = style.getPropertyValue('height');
        const changes: Record<string, { before: string; after: string }> = {};
        if (width !== '' && width !== `${Math.round(step.width)}px`) changes['width'] = { before: `${Math.round(step.width)}px`, after: width };
        if (height !== '' && height !== `${Math.round(step.height)}px`) changes['height'] = { before: `${Math.round(step.height)}px`, after: height };
        if (Object.keys(changes).length > 0) changed([step.element], { style: changes });
        return;
      }
      case 'area': {
        if (step.started) {
          const box = bounds([{ x: step.x0, y: step.y0 }, { x, y }]);
          const mark = placedMark('area', { x: box.x, y: box.y }, [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }], inArea(box), box, null);
          if (mark !== null) openNote(mark, true);
          return;
        }
        if (step.target !== null) noteOn(step.target);
        return;
      }
      case 'tap': {
        if (Math.hypot(x - step.x0, y - step.y0) > 6) return;
        if (tool === 'note') {
          const target = elementAt(x, y);
          if (target !== null) noteOn(target);
          return;
        }
        const node = textAt(x, y);
        if (node !== null) startEdit(node);
        return;
      }
      case 'pen': {
        const points = thin(step.points);
        const shape = strokeShape(points);
        const viewport = pairs(points);
        const box = bounds(viewport);
        if (viewport.length < 2 || Math.max(box.width, box.height) < 6) return;
        const mark = placedMark('draw', viewport[0] as Point, viewport, underStroke(viewport, shape), box, shape);
        if (mark !== null) newDrawing(mark);
        return;
      }
      case 'arrow': {
        const from = { x: step.x0, y: step.y0 };
        const to = { x, y };
        if (Math.hypot(to.x - from.x, to.y - from.y) < 8) return;
        const ends = [elementAt(from.x, from.y), elementAt(to.x, to.y)].filter((one): one is Element => one !== null).map(unit);
        const mark = placedMark('arrow', from, [from, to], ends, null, null);
        if (mark !== null) newDrawing(mark);
        return;
      }
    }
  };
  /** A note on an element clicked: on its own mark if it has one; a new one's pin at its corner, clear of its words. */
  const noteOn = (target: Element) => {
    const mark = markOn([target]);
    openNote(mark ?? elementMark([target], null), mark === undefined);
  };
  /** A stroke or an arrow is a mark as it is drawn; its note is the person's to add. */
  const newDrawing = (mark: Mark) => {
    drafts = [...drafts, mark];
    host.post({ kind: 'mark', mark });
    openNote(mark, false);
  };
  const cancelGesture = () => {
    const step = gesture;
    gesture = null;
    hide(landingLine, rubber);
    liveStroke.setAttribute('d', '');
    liveHead.setAttribute('d', '');
    // A drag or a resize let go of: the page as the marks have it.
    if (step?.kind === 'move' || step?.kind === 'resize') {
      for (const [target, kept] of [...applied]) {
        if (kept.key === '') {
          restore(target, kept);
          applied.delete(target);
        }
      }
      apply();
      place();
    }
  };
  /** A pin clicked: its mark chosen in the workbench, and its note open to read or rewrite. */
  const choose = (id: string) => {
    selectedId = id;
    host.post({ kind: 'chose', id });
    const mark = drafts.find((one) => one.id === id);
    if (mark === undefined) return render();
    if (mark.kind === 'element' && tool === 'select') {
      const elements = mark.targets.map((target) => resolve(target.selector)).filter((one): one is Element => one !== null);
      if (elements.length > 0) pick(elements);
    }
    openNote(mark, false);
  };
  const onDouble = (event: MouseEvent) => {
    if (tool !== 'select') return;
    const node = textAt(event.clientX, event.clientY);
    if (node !== null) startEdit(node);
  };

  // --- Keys

  /** A key of the page's: true when it was used. */
  const local = (key: MarkupKey): boolean => {
    if (key.key === 'Escape') {
      if (gesture !== null) {
        cancelGesture();
        return true;
      }
      if (editing !== null) {
        finishEdit(false);
        return true;
      }
      if (note !== null) {
        dropNote();
        return true;
      }
      if (picked.length > 0) {
        below = [];
        pick([]);
        return true;
      }
      return false;
    }
    if (tool !== 'select' || picked.length === 0 || key.meta) return false;
    if (key.alt && key.key === 'ArrowUp') {
      const parent = picked[0]?.parentElement ?? null;
      if (parent !== null && parent !== doc.body && parent !== doc.documentElement) {
        below.push(picked[0] as Element);
        pick([parent]);
      }
      return true;
    }
    if (key.alt && key.key === 'ArrowDown') {
      const child = below.pop();
      if (child !== undefined) pick([child]);
      return true;
    }
    const step = key.shift ? 10 : 1;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = arrows[key.key];
    if (by !== undefined && !key.alt) {
      nudge(by[0], by[1]);
      return true;
    }
    if (key.key === 'Enter' && !key.alt) {
      noteOnPicked();
      return true;
    }
    return false;
  };
  const onKey = (event: KeyboardEvent) => {
    const fromBox = event.target === holder;
    const fromEdit = editing !== null && event.target instanceof win.Node && editing.span.contains(event.target);
    if (fromBox || fromEdit) {
      // Typing in a box of ours, or in a text being rewritten: the app hears none of it.
      event.stopImmediatePropagation();
      if (event.type !== 'keydown') return;
      const meta = event.metaKey || event.ctrlKey;
      if (fromEdit) {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          finishEdit(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finishEdit(false);
        }
        return;
      }
      if (note === null) return;
      if (event.key === 'Enter' && meta) {
        event.preventDefault();
        keepNote(true);
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        keepNote();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        dropNote();
      }
      return;
    }
    if (event.type !== 'keydown') {
      if (taken.has(event.code || event.key)) {
        event.stopImmediatePropagation();
        if (event.type === 'keyup') taken.delete(event.code || event.key);
      }
      return;
    }
    const key = { key: event.key, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey || event.ctrlKey };
    let used = local(key);
    if (!used && workbenchKey(key)) {
      host.post({ kind: 'key', key });
      // A tool's key takes the page to it at once, as the workbench will: a click right after it is that tool's,
      // not the one before the workbench answers.
      const chosen = key.meta || key.shift ? undefined : TOOL_KEYS[key.key.toLowerCase()];
      if (chosen !== undefined) set(true, chosen);
      used = true;
    }
    if (used) {
      event.preventDefault();
      event.stopImmediatePropagation();
      taken.add(event.code || event.key);
    }
  };

  // --- Touch: drawing does not scroll the page; a tap of the other tools still lets it

  const onTouch = (event: TouchEvent) => {
    if (event.target === holder) return;
    event.stopImmediatePropagation();
    if (tool === 'pen' || tool === 'arrow' || gesture?.kind === 'move' || gesture?.kind === 'resize') event.preventDefault();
  };
  const touchOptions = { capture: true, passive: false } as const;

  // --- What the overlay hands on

  const intercept = (event: Event) => {
    if (!on) return;
    const type = event.type;
    if (type.startsWith('key')) return onKey(event as KeyboardEvent);
    const fromEdit = editing !== null && event.target instanceof win.Node && editing.span.contains(event.target);
    if (type === 'beforeinput' || type === 'input') {
      if (event.target === holder || fromEdit) event.stopImmediatePropagation();
      if (type === 'input' && event.target === holder) growNote();
      return;
    }
    const mouse = event as PointerEvent;
    const ours = event.target === holder;
    // In a box of ours, or the text being rewritten: the pointer works there as anywhere (caret, selection), unheard.
    if (fromEdit || (ours && note !== null && noteBox.contains(oursAt(mouse.clientX, mouse.clientY)))) {
      event.stopImmediatePropagation();
      return;
    }
    event.stopImmediatePropagation();
    if (!/move|over|out|enter|leave/.test(type)) event.preventDefault();
    if (type === 'pointerdown') onDown(mouse, ours);
    else if (type === 'pointermove') onMove(mouse);
    else if (type === 'pointerup') onUp(mouse);
    else if (type === 'pointercancel') cancelGesture();
    else if (type === 'dblclick') onDouble(mouse);
  };

  /** The colours of the project: the custom properties on its root that are colours, as they are now. */
  const swatches = (): Swatch[] => {
    const names = new Set<string>();
    const walk = (rules: CSSRuleList, depth: number) => {
      for (const rule of Array.from(rules)) {
        if (names.size >= 200) return;
        const styled = rule as CSSRule & { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList };
        if (typeof styled.selectorText === 'string' && styled.style !== undefined && /(^|,)\s*(:root|html)\s*(,|$)/.test(styled.selectorText)) {
          for (let index = 0; index < styled.style.length; index++) {
            const name = styled.style.item(index);
            if (name.startsWith('--')) names.add(name);
          }
        } else if (styled.cssRules !== undefined && depth < 3) {
          walk(styled.cssRules, depth + 1);
        }
      }
    };
    for (const sheet of Array.from(doc.styleSheets)) {
      try {
        walk(sheet.cssRules, 0);
      } catch {
        // Another site's stylesheet: its rules are not the page's to read.
      }
    }
    const now = win.getComputedStyle(doc.documentElement);
    const colour = (value: string) => typeof win.CSS?.supports === 'function' && win.CSS.supports('color', value) && !/^(inherit|initial|unset|currentcolor|transparent)$/i.test(value);
    return [...names]
      .map((name) => ({ name, value: now.getPropertyValue(name).trim() }))
      .filter((swatch) => swatch.value !== '' && colour(swatch.value))
      .slice(0, 48);
  };

  const set = (turnOn: boolean, chosen: Tool) => {
    if (!turnOn || chosen !== tool) {
      if (editing !== null) finishEdit(true);
      if (note !== null) keepNote();
      if (gesture !== null) cancelGesture();
    }
    if (turnOn !== on) {
      if (turnOn) {
        win.addEventListener('touchstart', onTouch, touchOptions);
        win.addEventListener('touchmove', onTouch, touchOptions);
      } else {
        win.removeEventListener('touchstart', onTouch, touchOptions);
        win.removeEventListener('touchmove', onTouch, touchOptions);
      }
    }
    on = turnOn;
    tool = chosen;
    host.hover(null);
    if (on) {
      cursor.textContent = `*, *::before, *::after { cursor: ${CURSORS[tool]} !important; }`;
      if (!cursor.isConnected) doc.head.append(cursor);
      if (!swatchesSent) {
        swatchesSent = true;
        host.post({ kind: 'palette', swatches: swatches() });
      }
    } else {
      cursor.remove();
    }
    if (picked.length > 0 && (!on || tool !== 'select')) {
      below = [];
      pick([]);
    }
    render();
  };

  const marks = (given: { drafts: Mark[]; sent: Mark[]; claude: ClaudeMark[]; selected: string | null }) => {
    drafts = given.drafts;
    sent = given.sent;
    claude = given.claude;
    selectedId = given.selected;
    if (pending !== null && drafts.some((mark) => mark.id === pending?.id)) pending = null;
    if (note !== null && !note.fresh && ![...drafts, ...sent].some((mark) => mark.id === note?.mark.id)) closeNote();
    apply();
    render();
    // Claude's marks, new: the first of them brought into sight, as its outline is.
    const told = JSON.stringify(claude);
    if (told !== claudeTold) {
      claudeTold = told;
      const first = claude.find((mark) => mark.selector !== null)?.selector;
      if (first !== null && first !== undefined) resolve(first)?.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  };

  const offer = (all: readonly Recipient[], usual: string) => {
    const same = JSON.stringify(all) === JSON.stringify(recipients);
    const was = noteFor.value;
    recipients = all;
    recipient = usual;
    // While a note is written, what is chosen in it stays.
    if (!same && note !== null) offerFor(all.some((one) => one.id === was) ? was : usual);
  };

  const measure = () => {
    quiet = true;
    host.hover(null);
    hide(frame, ...handles, landingLine);
    const boxes: Record<string, Box | null> = {};
    for (const mark of drafts) {
      const at = located(mark);
      if (at === null) {
        boxes[mark.id] = null;
        continue;
      }
      if (mark.kind === 'element') {
        const first = resolve(mark.targets[0]?.selector ?? '');
        boxes[mark.id] = first === null ? null : round(rectBox(first.getBoundingClientRect()));
      } else {
        boxes[mark.id] = round(bounds(at.points));
      }
    }
    return { boxes, viewport: { width: win.innerWidth, height: win.innerHeight } };
  };

  const focus = (id: string) => {
    const mark = [...drafts, ...sent].find((one) => one.id === id);
    if (mark === undefined) return;
    selectedId = id;
    resolve(mark.anchor)?.scrollIntoView({ block: 'center', inline: 'nearest' });
    render();
  };

  return { set, marks, recipients: offer, key: local, measure, focus, intercept };
}
