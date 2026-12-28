import { computed, signal } from '@angular/core';
import type { ClaudeMark, Mark, MarkChanges, OverlaySelection, Swatch, Tool } from '../../overlay/overlay';
import { readMark } from './model';

/** The tools, in their order in the toolbar, with their keys (the overlay's `TOOLS`: the web app imports none of it). */
export const TOOLS: readonly { tool: Tool; key: string; label: string; title: string }[] = [
  { tool: 'select', key: 'V', label: 'Select', title: 'Select: drag to move, the handles to resize, double-click a text to rewrite it' },
  { tool: 'note', key: 'C', label: 'Note', title: 'Note: click an element, or drag an area, and say what should change' },
  { tool: 'text', key: 'T', label: 'Text', title: 'Text: click a text and rewrite it in place' },
  { tool: 'pen', key: 'P', label: 'Pen', title: 'Pen: draw on the page' },
  { tool: 'arrow', key: 'L', label: 'Arrow', title: 'Arrow: drag from one thing to another' },
];

/** The pictures a screenshot of the person's own may be (the hub knows them by their bytes), and its size at most (the hub's `IMAGE_LIMIT`). */
export const SCREENSHOT_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const SCREENSHOT_BYTES = 8 * 1024 * 1024;

/** A screenshot the person gave for the next Send: its name, and its bytes as a data URL (shown in Marks, and sent). */
export type Screenshot = { name: string; url: string };

/** A screenshot's bytes in base 64, as the hub takes them. */
export function screenshotBase64(shot: Screenshot): string {
  return shot.url.slice(shot.url.indexOf(',') + 1);
}

/** The picture a paste or a drop brings: its first file that is an image, if any. */
export function imageIn(data: DataTransfer | null): File | null {
  if (data === null) return null;
  const files = Array.from(data.files ?? []);
  const items = Array.from(data.items ?? []).flatMap((item) => (item.kind === 'file' ? [item.getAsFile()] : []));
  return [...files, ...items].find((file): file is File => file !== null && file.type.startsWith('image/')) ?? null;
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error ?? new Error('The screenshot could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** Where an app's marks are kept for the tab (a workflow's, or a project's own): a reload of the workbench keeps them, another tab has its own. */
const KEPT = 'schematic.markup.';
/** The most marks one message has (the hub's `MARKS`). */
export const MARKS = 20;
/** How many steps back undo goes. */
const UNDOS = 100;

/** What a designer calls the CSS properties Properties changes, in the dock and the list. */
export const DESIGN_NAMES: Readonly<Record<string, string>> = {
  width: 'Width',
  height: 'Height',
  'background-color': 'Fill',
  'border-color': 'Stroke',
  'border-width': 'Stroke weight',
  'border-style': 'Stroke style',
  'border-radius': 'Corner',
  opacity: 'Opacity',
  color: 'Text colour',
  'font-size': 'Text size',
  'font-weight': 'Weight',
  'line-height': 'Line height',
  'text-align': 'Align',
  padding: 'Inside',
  gap: 'Between',
  margin: 'Outside',
};

/** The tool asked for, if it is one. */
export function readTool(value: unknown): Tool | null {
  return TOOLS.find((found) => found.tool === value)?.tool ?? null;
}

function sameValue(a: string, b: string): boolean {
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
}

/**
 * Changes made on top of a mark's own: each keeps what it was first, and a change back to that is no change. A text
 * or a move given null leaves the mark's as it was; a move is where the element is now, from where it was.
 */
export function mergeChanges(was: MarkChanges, added: MarkChanges): MarkChanges {
  let textChange = was.text;
  if (added.text !== null) {
    const before = was.text?.before ?? added.text.before;
    textChange = sameValue(before, added.text.after) ? null : { before, after: added.text.after };
  }
  const style = { ...was.style };
  for (const [name, change] of Object.entries(added.style)) {
    const before = was.style[name]?.before ?? change.before;
    if (sameValue(before, change.after)) delete style[name];
    else style[name] = { before, after: change.after };
  }
  let move = was.move;
  if (added.move !== null) move = added.move.dx === 0 && added.move.dy === 0 && added.move.landing === null ? null : added.move;
  return { text: textChange, style, move };
}

export function hasChanges(mark: Pick<Mark, 'changes'>): boolean {
  return mark.changes.text !== null || mark.changes.move !== null || Object.keys(mark.changes.style).length > 0;
}

/** A mark on elements that asks nothing: no note, no change. */
export function isEmpty(mark: Mark): boolean {
  return mark.kind === 'element' && mark.note.trim() === '' && !hasChanges(mark);
}

/** The number a new mark takes: the one it came with if no other mark has it, else the next after all. */
export function numberFor(marks: readonly Mark[], wanted: number): number {
  return wanted > 0 && !marks.some((mark) => mark.n === wanted) ? wanted : Math.max(0, ...marks.map((mark) => mark.n)) + 1;
}

/** An element, briefly: `<button.pay> "Pay now"`. */
export function targetName(target: Pick<OverlaySelection, 'tag' | 'id' | 'classes' | 'text'>, words = true): string {
  const name = `<${target.tag}${target.id === null ? '' : `#${target.id}`}${target.classes
    .slice(0, 2)
    .map((found) => `.${found}`)
    .join('')}>`;
  const said = words ? target.text.replace(/\s+/g, ' ').trim() : '';
  return said === '' ? name : `${name} “${said.length > 30 ? `${said.slice(0, 29)}…` : said}”`;
}

function targetsName(targets: readonly OverlaySelection[]): string {
  const first = targets[0];
  if (first === undefined) return 'the page';
  if (targets.length === 1) return targetName(first);
  const plain = targets.map((target) => targetName(target, false));
  return plain.every((name) => name === plain[0]) ? `${plain[0]} ×${targets.length}` : `${targetName(first)} and ${targets.length - 1} more`;
}

const DRAWN: Record<NonNullable<Mark['shape']>, string> = { circle: 'Circled', underline: 'Underlined', line: 'A line over', scribble: 'Drawn over' };

/** What a mark is on, in words: `<button.pay> “Pay now”`, `Area over <li.row> ×3`, `Arrow from <a> to <header>`. */
export function markWhat(mark: Mark): string {
  switch (mark.kind) {
    case 'area':
      return `Area over ${targetsName(mark.targets)}`;
    case 'draw':
      return `${DRAWN[mark.shape ?? 'scribble']} ${targetsName(mark.targets)}`;
    case 'arrow':
      return `Arrow from ${targetsName(mark.targets.slice(0, 1))} to ${targetsName(mark.targets.slice(1, 2))}`;
    default:
      return targetsName(mark.targets);
  }
}

/** What a mark changes, as a designer reads it: `Corner 4px → 12px`, `Text “Cart” → “Basket”`, `Moved 0, −12`. */
export function changeWords(mark: Pick<Mark, 'changes'>): string[] {
  const out: string[] = [];
  const { text: words, style, move } = mark.changes;
  if (words !== null) out.push(`Text “${words.before}” → “${words.after}”`);
  for (const [name, change] of Object.entries(style)) out.push(`${DESIGN_NAMES[name] ?? name} ${change.before || 'none'} → ${change.after}`);
  if (move !== null) out.push(`Moved ${move.dx}, ${move.dy}${move.landing === null ? '' : `, ${move.landing}`}`);
  return out;
}

/** A mark told briefly, for what the person has in sight: its elements without their layout and HTML. */
export function briefMark(mark: Mark): Mark {
  return { ...mark, targets: mark.targets.map((target) => ({ ...target, styles: {}, html: '' })) };
}

/**
 * Mark up on an app: the tool, the person's marks not sent yet (undone and redone as a whole), those sent, Claude's,
 * and what Select has picked with how it is drawn. The App view keeps one, for the app open. On a project's own app,
 * `usual` is who a new mark is for: it stays with that one, whichever chat is open when it is sent.
 */
export class Markup {
  constructor(private readonly usual: () => string | null = () => null) {}


  readonly on = signal(false);
  readonly tool = signal<Tool>('select');
  readonly drafts = signal<readonly Mark[]>([]);
  readonly sent = signal<readonly Mark[]>([]);
  readonly claude = signal<readonly ClaudeMark[]>([]);
  /** The mark chosen, in the list or by its pin. */
  readonly selected = signal<string | null>(null);
  /** What Select has picked on the page, and how the first is drawn now. */
  readonly picked = signal<readonly OverlaySelection[]>([]);
  readonly design = signal<Readonly<Record<string, string>>>({});
  /** The project's own colours, as the page has them. */
  readonly swatches = signal<readonly Swatch[]>([]);
  /** A picture with the next Send, a drawing or not. */
  readonly camera = signal(false);
  /** A screenshot of the person's own with the next Send, where the browser takes no picture of the page. */
  readonly screenshot = signal<Screenshot | null>(null);
  readonly sending = signal(false);
  /** Why the last Send did not go. */
  readonly fault = signal('');
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  /** The mark of the elements picked, where they have one. */
  readonly pickedMark = computed(() => {
    const selectors = this.picked().map((target) => target.selector);
    return selectors.length === 0 ? null : (this.drafts().find((mark) => mark.kind === 'element' && sameSet(mark.targets.map((target) => target.selector), selectors)) ?? null);
  });

  /** Whose marks these are: a workflow's id, or a name for a project's own app. */
  private owner: string | null = null;
  private undos: (readonly Mark[])[] = [];
  private redos: (readonly Mark[])[] = [];
  /** A run of changes that undo as one (a scrub of a number): its key, while it lasts. */
  private run: string | null = null;

  /** The app's marks, as kept for this tab; nothing picked, nothing to undo. */
  load(owner: string): void {
    if (owner === this.owner) return;
    this.owner = owner;
    let kept: { drafts?: unknown; sent?: unknown } = {};
    try {
      kept = JSON.parse(sessionStorage.getItem(KEPT + owner) ?? '{}') as typeof kept;
    } catch {
      kept = {};
    }
    const marks = (value: unknown) => (Array.isArray(value) ? value.map(readMark).filter((mark): mark is Mark => mark !== null) : []);
    this.drafts.set(marks(kept.drafts));
    this.sent.set(marks(kept.sent));
    this.claude.set([]);
    this.selected.set(null);
    this.picked.set([]);
    this.design.set({});
    this.fault.set('');
    this.screenshot.set(null);
    this.undos = [];
    this.redos = [];
    this.run = null;
    this.flags();
  }

  private save(): void {
    if (this.owner === null) return;
    try {
      if (this.drafts().length === 0 && this.sent().length === 0) sessionStorage.removeItem(KEPT + this.owner);
      else sessionStorage.setItem(KEPT + this.owner, JSON.stringify({ drafts: this.drafts(), sent: this.sent() }));
    } catch {
      // Storage full or refused: the marks live as long as the page.
    }
  }

  private flags(): void {
    this.canUndo.set(this.undos.length > 0);
    this.canRedo.set(this.redos.length > 0);
  }

  /** The marks as they are now, undoable: changes of one run (`run`) undo together. */
  private commit(next: readonly Mark[], run: string | null = null): void {
    if (run === null || run !== this.run) {
      this.undos.push(this.drafts());
      if (this.undos.length > UNDOS) this.undos.shift();
      this.redos = [];
    }
    this.run = run;
    this.drafts.set(next.filter((mark) => !isEmpty(mark)));
    if (this.selected() !== null && !next.some((mark) => mark.id === this.selected()) && !this.sent().some((mark) => mark.id === this.selected())) this.selected.set(null);
    this.flags();
    this.save();
  }

  /** Ends a run of changes: the next one is a step of its own. */
  settle(): void {
    this.run = null;
  }

  /** A new mark from the page, its number its own unless another has it. */
  add(mark: Mark): void {
    if (this.drafts().length >= MARKS && !this.drafts().some((found) => found.id === mark.id)) {
      this.fault.set(`At most ${MARKS} marks go in one message: send these first.`);
      return;
    }
    const others = [...this.drafts(), ...this.sent()].filter((found) => found.id !== mark.id);
    const kept = this.addressed({ ...mark, n: numberFor(others, mark.n) });
    const at = this.drafts().findIndex((found) => found.id === mark.id);
    this.commit(at === -1 ? [...this.drafts(), kept] : this.drafts().map((found) => (found.id === mark.id ? kept : found)));
  }

  /** A new mark with who it is for: as chosen in its note box, else the usual one. */
  private addressed(mark: Mark): Mark {
    const usual = this.usual();
    return mark.to !== undefined || usual === null ? mark : { ...mark, to: usual };
  }

  /** Gives a mark to another workflow. */
  give(id: string, to: string): void {
    this.commit(this.drafts().map((mark) => (mark.id === id ? { ...mark, to } : mark)));
  }

  note(id: string, note: string): void {
    this.commit(this.drafts().map((mark) => (mark.id === id ? { ...mark, note: note.slice(0, 2000) } : mark)));
  }

  /**
   * Changes to elements, on their mark: a new one (its pin at `pin`, on the page `path`) where they have none. A run's
   * changes (`run`, such as a scrub of one number) undo as one.
   */
  change(targets: readonly OverlaySelection[], changes: MarkChanges, pin: [number, number], path: string, run: string | null = null): void {
    const first = targets[0];
    if (first === undefined) return;
    const selectors = targets.map((target) => target.selector);
    const mark = this.drafts().find((found) => found.kind === 'element' && sameSet(found.targets.map((target) => target.selector), selectors));
    if (mark !== undefined) {
      this.commit(
        this.drafts().map((found) => (found === mark ? { ...found, changes: mergeChanges(found.changes, changes) } : found)),
        run,
      );
      return;
    }
    const made: Mark = this.addressed({
      id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      n: numberFor([...this.drafts(), ...this.sent()], 0),
      kind: 'element',
      note: '',
      targets: [...targets],
      changes: mergeChanges({ text: null, style: {}, move: null }, changes),
      anchor: first.selector,
      points: [...pin],
      box: null,
      shape: null,
      path,
    });
    if (!hasChanges(made)) return;
    this.commit([...this.drafts(), made], run);
  }

  /** A property of what Select has picked, set from Properties: `before` is what it is drawn with now. */
  restyle(name: string, value: string, path: string, run: string | null = null): void {
    const picked = this.picked();
    const first = picked[0];
    if (first === undefined) return;
    const before = this.pickedMark()?.changes.style[name]?.before ?? this.design()[name] ?? '';
    this.change(picked, { text: null, style: { [name]: { before, after: value } }, move: null }, [first.box.width, 0], path, run);
  }

  /** Moves what Select has picked to `dx`, `dy` from where it was, from Properties. */
  moveTo(dx: number, dy: number, path: string, run: string | null = null): void {
    const picked = this.picked();
    const first = picked[0];
    if (first === undefined) return;
    const landing = this.pickedMark()?.changes.move?.landing ?? null;
    this.change(picked, { text: null, style: {}, move: { dx, dy, landing } }, [first.box.width, 0], path, run);
  }

  remove(id: string): void {
    this.commit(this.drafts().filter((mark) => mark.id !== id));
  }

  clear(): void {
    if (this.drafts().length > 0) this.commit([]);
    this.screenshot.set(null);
  }

  /** A screenshot given (pasted, dropped or picked) for the next Send: a PNG, JPEG or WebP up to 8 MB, else the fault says why. */
  async giveScreenshot(file: File): Promise<void> {
    if (!SCREENSHOT_TYPES.includes(file.type)) {
      this.fault.set('A screenshot goes as a PNG, JPEG or WebP picture.');
      return;
    }
    if (file.size > SCREENSHOT_BYTES) {
      this.fault.set('That screenshot is over 8 MB.');
      return;
    }
    const owner = this.owner;
    let url: string;
    try {
      url = await dataUrl(file);
    } catch (error) {
      this.fault.set(error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.owner !== owner) return;
    this.fault.set('');
    this.screenshot.set({ name: file.name, url });
  }

  clearSent(): void {
    this.sent.set([]);
    this.save();
  }

  undo(): void {
    const back = this.undos.pop();
    if (back === undefined) return;
    this.redos.push(this.drafts());
    this.drafts.set(back);
    this.run = null;
    this.flags();
    this.save();
  }

  redo(): void {
    const again = this.redos.pop();
    if (again === undefined) return;
    this.undos.push(this.drafts());
    this.drafts.set(again);
    this.run = null;
    this.flags();
    this.save();
  }

  /**
   * The marks sent: dimmed on the page until cleared, their previews off it; nothing to undo. Those not among them, whose
   * workflow could not be reached, stay to send, with the picture asked for.
   */
  markSent(marks: readonly Mark[]): void {
    this.sent.set(marks);
    this.drafts.update((drafts) => drafts.filter((draft) => !marks.some((mark) => mark.id === draft.id)));
    this.undos = [];
    this.redos = [];
    this.run = null;
    if (this.drafts().length === 0) {
      this.camera.set(false);
      this.screenshot.set(null);
    }
    this.fault.set('');
    this.flags();
    this.save();
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((one) => b.includes(one));
}
