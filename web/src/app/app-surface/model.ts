import type { Box, FromOverlay, Mark, MarkChanges, MarkupKey, OverlayComponent, OverlaySelection, Swatch } from '../../overlay/overlay';
import type { AppRun, AppServer, AppShow, AppView, Chat, MapElement, MapShow } from '../api';
import { needsYou, STATUS_LABEL, waitsFor } from '../format';

/** The letters Claude's options go by. */
export const LETTERS = 'ABCD';

/**
 * Where a slot (the hub's port a chat's app is shown on) is reached from this page: the same scheme and host the app
 * came by, on the slot's port. On the Mac that is the loopback address; on the phone, the tailnet name.
 */
export function slotOrigin(location: Pick<Location, 'protocol' | 'hostname'>, slot: number): string {
  const host = location.hostname.includes(':') ? `[${location.hostname}]` : location.hostname;
  return `${location.protocol}//${host}:${slot}`;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
}

function styles(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, found] of Object.entries(value).slice(0, 40)) {
    if (/^[a-z-]{1,40}$/.test(key) && typeof found === 'string') out[key] = found.slice(0, 200);
  }
  return out;
}

/** A selection as the app's page sent it: its page is the project's, so it is checked and cut to size. */
export function readSelection(value: unknown): OverlaySelection | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const box = (given['box'] ?? {}) as Record<string, unknown>;
  const viewport = (given['viewport'] ?? {}) as Record<string, unknown>;
  const tag = text(given['tag'], 40);
  if (tag === '') return null;
  return {
    tag,
    id: typeof given['id'] === 'string' && given['id'] !== '' ? given['id'].slice(0, 200) : null,
    classes: (Array.isArray(given['classes']) ? given['classes'] : []).filter((name): name is string => typeof name === 'string').slice(0, 20).map((name) => name.slice(0, 100)),
    text: text(given['text'], 200),
    selector: text(given['selector'], 1000),
    box: { x: number(box['x']), y: number(box['y']), width: number(box['width']), height: number(box['height']) },
    viewport: { width: number(viewport['width']), height: number(viewport['height']) },
    styles: styles(given['styles']),
    parent: styles(given['parent']),
    html: text(given['html'], 1200),
    components: (Array.isArray(given['components']) ? given['components'] : []).slice(0, 20).map((item: unknown): OverlayComponent => {
      const component = (item ?? {}) as Record<string, unknown>;
      const line = component['line'];
      return {
        name: text(component['name'], 200),
        file: typeof component['file'] === 'string' && component['file'] !== '' ? component['file'].slice(0, 500) : null,
        line: typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : null,
        host: text(component['host'], 100),
      };
    }),
  };
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readBox(value: unknown): Box | null {
  if (value === null || value === undefined) return null;
  const box = object(value);
  return { x: number(box['x']), y: number(box['y']), width: number(box['width']), height: number(box['height']) };
}

function readChange(value: unknown): { before: string; after: string } | null {
  const given = object(value);
  return typeof given['after'] === 'string' ? { before: text(given['before'], 500), after: given['after'].slice(0, 500) } : null;
}

/** What changed on elements, as the page sent it: checked and cut to size. */
export function readChanges(value: unknown): MarkChanges {
  const given = object(value);
  const style: Record<string, { before: string; after: string }> = {};
  for (const [name, found] of Object.entries(object(given['style'])).slice(0, 24)) {
    const made = readChange(found);
    if (/^[a-z-]{1,40}$/.test(name) && made !== null) style[name] = made;
  }
  const move = given['move'] === null || given['move'] === undefined ? null : object(given['move']);
  return {
    text: readChange(given['text']),
    style,
    move: move === null ? null : { dx: number(move['dx']), dy: number(move['dy']), landing: typeof move['landing'] === 'string' ? move['landing'].slice(0, 300) : null },
  };
}

/** Elements as the page sent them: checked, at most eight. */
export function readTargets(value: unknown): OverlaySelection[] {
  return (Array.isArray(value) ? value : [])
    .slice(0, 8)
    .map(readSelection)
    .filter((found): found is OverlaySelection => found !== null);
}

/** A mark as the app's page sent it: the page is the project's, so it is checked and cut to size; null if it is none. */
export function readMark(value: unknown): Mark | null {
  const given = object(value);
  const kind = given['kind'];
  if (kind !== 'element' && kind !== 'area' && kind !== 'draw' && kind !== 'arrow') return null;
  const id = text(given['id'], 40);
  const n = given['n'];
  if (id === '' || typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 999) return null;
  const shape = given['shape'];
  return {
    id,
    n,
    kind,
    note: text(given['note'], 2000),
    targets: readTargets(given['targets']),
    changes: readChanges(given['changes']),
    anchor: text(given['anchor'], 1000),
    points: (Array.isArray(given['points']) ? given['points'] : []).slice(0, 200).map(number),
    box: readBox(given['box']),
    shape: shape === 'circle' || shape === 'underline' || shape === 'line' || shape === 'scribble' ? shape : null,
    path: text(given['path'], 1000),
    ...(text(given['to'], 64) === '' ? {} : { to: text(given['to'], 64) }),
  };
}

/** A message from the overlay in the app's page, checked; null for anything else. */
export function readOverlayMessage(data: unknown): FromOverlay | null {
  if (typeof data !== 'object' || data === null) return null;
  const given = data as Record<string, unknown>;
  if (given['source'] !== 'schematic') return null;
  switch (given['kind']) {
    case 'ready':
    case 'route':
      return { source: 'schematic', kind: given['kind'], path: text(given['path'], 2000) || '/', title: text(given['title'], 300) };
    case 'select': {
      const selection = readSelection(given['selection']);
      return selection === null ? null : { source: 'schematic', kind: 'select', selection };
    }
    case 'outlined':
      return { source: 'schematic', kind: 'outlined', found: given['found'] === true };
    case 'cleared':
      return { source: 'schematic', kind: 'cleared' };
    case 'picked':
      return { source: 'schematic', kind: 'picked', selection: readTargets(given['selection']), design: readDesign(given['design']) };
    case 'mark': {
      const mark = readMark(given['mark']);
      return mark === null ? null : { source: 'schematic', kind: 'mark', mark };
    }
    case 'note': {
      const id = text(given['id'], 40);
      return id === '' ? null : { source: 'schematic', kind: 'note', id, note: text(given['note'], 2000) };
    }
    case 'to': {
      const [id, to] = [text(given['id'], 40), text(given['to'], 64)];
      return id === '' || to === '' ? null : { source: 'schematic', kind: 'to', id, to };
    }
    case 'change': {
      const targets = readTargets(given['targets']);
      const pin = Array.isArray(given['pin']) ? given['pin'] : [];
      return targets.length === 0 ? null : { source: 'schematic', kind: 'change', targets, pin: [number(pin[0]), number(pin[1])], changes: readChanges(given['changes']) };
    }
    case 'chose': {
      const id = text(given['id'], 40);
      return id === '' ? null : { source: 'schematic', kind: 'chose', id };
    }
    case 'key': {
      const key = readKey(given['key']);
      return key === null ? null : { source: 'schematic', kind: 'key', key };
    }
    case 'chord': {
      const code = text(given['code'], 20);
      return CHORD.test(code) ? { source: 'schematic', kind: 'chord', code } : null;
    }
    case 'measured': {
      const boxes: Record<string, Box | null> = {};
      for (const [id, box] of Object.entries((given['boxes'] ?? {}) as Record<string, unknown>).slice(0, 40)) {
        const found = (box ?? null) as Record<string, unknown> | null;
        boxes[id.slice(0, 40)] = found === null ? null : { x: number(found['x']), y: number(found['y']), width: number(found['width']), height: number(found['height']) };
      }
      const viewport = (given['viewport'] ?? {}) as Record<string, unknown>;
      return { source: 'schematic', kind: 'measured', boxes, viewport: { width: number(viewport['width']), height: number(viewport['height']) } };
    }
    case 'palette': {
      const swatches: Swatch[] = (Array.isArray(given['swatches']) ? given['swatches'] : [])
        .slice(0, 48)
        .map((item: unknown) => (item ?? {}) as Record<string, unknown>)
        .map((item) => ({ name: text(item['name'], 100), value: text(item['value'], 100) }))
        .filter((swatch) => /^--[\w-]+$/.test(swatch.name) && swatch.value !== '');
      return { source: 'schematic', kind: 'palette', swatches };
    }
    default:
      return null;
  }
}

/** The workbench's ⌥ keys a page of the app may pass on (the overlay's `CHORD`: change the two together). */
const CHORD = /^(?:KeyF|KeyM|BracketRight|Digit[1-9])$/;

/** A key the page passed on, checked. */
function readKey(value: unknown): MarkupKey | null {
  if (typeof value !== 'object' || value === null) return null;
  const given = value as Record<string, unknown>;
  const key = text(given['key'], 20);
  return key === '' ? null : { key, shift: given['shift'] === true, alt: given['alt'] === true, meta: given['meta'] === true };
}

/** How the element picked is drawn, as the page tells it: CSS values by name, cut to size. */
function readDesign(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [name, found] of Object.entries(value).slice(0, 30)) {
    if (/^[a-z-]{1,40}$/.test(name) && typeof found === 'string') out[name] = found.slice(0, 200);
  }
  return out;
}

/**
 * A component's source file from the project's folder. Angular names it from its own project's root, which is the
 * folder of the server showing it (`frontend/` and the like); a path in full is made relative.
 */
export function sourcePath(file: string, cwd: string, workdir: string): string {
  const base = workdir.endsWith('/') ? workdir : `${workdir}/`;
  if (file.startsWith('/')) return file.startsWith(base) ? file.slice(base.length) : file;
  const clean = file.replace(/^\.\//, '');
  return cwd === '' || clean.startsWith(`${cwd}/`) ? clean : `${cwd}/${clean}`;
}

/** A selection with its components' files named from the project's folder. */
export function inProject(selection: OverlaySelection, cwd: string, workdir: string): OverlaySelection {
  return {
    ...selection,
    components: selection.components.map((component) => (component.file === null ? component : { ...component, file: sourcePath(component.file, cwd, workdir) })),
  };
}

/** An element, briefly: `<button#pay.btn.primary> "Pay now"`. */
export function elementName(selection: Pick<OverlaySelection, 'tag' | 'id' | 'classes' | 'text'>): string {
  const name = `<${selection.tag}${selection.id === null ? '' : `#${selection.id}`}${selection.classes.map((found) => `.${found}`).join('')}>`;
  const words = selection.text.replace(/\s+/g, ' ').trim();
  return words === '' ? name : `${name} "${words.length > 40 ? `${words.slice(0, 39)}…` : words}"`;
}

/** A component's file and line, as Claude reads them: `src/app/bar.ts:12`. */
export function fileOf(component: OverlayComponent): string | null {
  return component.file === null ? null : component.line === null ? component.file : `${component.file}:${component.line}`;
}

/** How the workflow's chat is told which element of the app a question is about. */
export function aboutElement(selection: OverlaySelection, path: string): string {
  const component = selection.components[0];
  const file = component === undefined ? null : fileOf(component);
  const where = component === undefined ? '' : `, in ${component.name}${file === null ? '' : ` (\`${file}\`)`}`;
  return `About ${elementName(selection)} on ${path}${where}:`;
}

/** The server shown on the app's slot. */
export function shownServer(run: AppRun | null): AppServer | null {
  return run?.servers.find((server) => server.name === run.shown) ?? null;
}

/** How a server is doing, in words. */
export function serverState(server: AppServer): string {
  switch (server.state) {
    case 'installing':
      return 'Installing its dependencies…';
    case 'starting':
      return 'Starting…';
    case 'running':
      return `Running on port ${server.port}`;
    default:
      return server.code === null || server.code === 0 ? 'Stopped' : `Stopped (exit ${server.code})`;
  }
}

/** Where a workflow's app, or a project's own, keeps that it was left in full screen: `of` is the workflow, or the project. */
export function fullKey(of: string): string {
  return `ci.full.${of}`;
}

/**
 * What the pill over the app in full screen says of Claude: that one of the app's workflows needs the person (which is
 * named in the title where there are several), else what the one talked to does, else that its turn ended out of sight.
 * Null where there is nothing to say.
 */
export function pillState(chats: readonly Chat[], talking: string | null, finished: boolean): { label: string; dot: string; title: string } | null {
  const asking = chats.find(needsYou);
  if (asking !== undefined) return { label: 'Needs you', dot: 'waiting', title: chats.length > 1 ? `“${asking.title}”: ${waitsFor(asking)}` : waitsFor(asking) };
  const status = chats.find((chat) => chat.id === talking)?.status;
  if (status === 'busy' || status === 'starting') return { label: STATUS_LABEL[status], dot: status, title: 'Claude works' };
  return finished ? { label: 'Finished', dot: 'idle', title: 'Claude finished: see its answer' } : null;
}

/** Whether any of an app's servers is still at work: installing, starting or running. */
export function isRunning(run: AppRun | null): boolean {
  return run !== null && run.servers.some((server) => server.state !== 'exited');
}

/**
 * The launch commands to put to the person before they run: ones they have not started in this project before. With
 * no run they are what the surface shows; over an app that runs (or one that stopped, its output in sight) only once
 * a start was held back for them (`held`).
 */
export function commandsToConfirm(view: Pick<AppView, 'unconfirmed' | 'run'> | null, held: boolean): string[] | null {
  if (view === null || view.unconfirmed === null) return null;
  return view.run === null || held ? view.unconfirmed : null;
}

/** What a show of Claude's holds, in words: `/cart, button.pay, 2 marks, 2 options`. */
export function showWhat(show: AppShow): string {
  const marks = show.marks?.length ?? 0;
  return [
    show.path ?? '',
    show.selector === null ? '' : show.selector,
    marks === 0 ? '' : marks === 1 ? '1 mark' : `${marks} marks`,
    show.options.length === 0 ? '' : `${show.options.length} options to try`,
  ]
    .filter((part) => part !== '')
    .join(', ');
}

/** What the chat is told to build when the person picks one of Claude's options. */
export function buildOption(show: AppShow, index: number): string {
  const option = show.options[index];
  return option === undefined ? '' : `Build option ${LETTERS[index]} (“${option.label}”) of what you showed on the app.`;
}

/** What the person thinks of what Claude showed on the app, or of one of its options. */
export type Reaction = 'like' | 'dislike';

/**
 * What Claude showed, or one of its options (`index`), as the person names it back to Claude: `option B (“Compact”)
 * of what you showed on the app`, `what you showed on the app (“The total is cut off”, /cart, button.pay)`.
 */
export function shownName(show: AppShow, index: number | null = null): string {
  const option = index === null ? undefined : show.options[index];
  if (option !== undefined) return `option ${LETTERS[index ?? 0]} (“${option.label}”) of what you showed on the app`;
  const where = [show.note === '' ? '' : `“${show.note}”`, show.path ?? '', show.selector ?? ''].filter((part) => part !== '');
  return `what you showed on the app${where.length === 0 ? '' : ` (${where.join(', ')})`}`;
}

/** What the workflow's chat is told when the person likes or dislikes what Claude showed, or one of its options. */
export function reactTo(show: AppShow, reaction: Reaction, index: number | null = null): string {
  return `${reaction === 'like' ? 'I like' : 'I don’t like'} ${shownName(show, index)}.`;
}

/** What goes into the chat's box for the person to comment on what Claude showed, or on one of its options. */
export function commentOn(show: AppShow, index: number | null = null): string {
  return `About ${shownName(show, index)}:`;
}

/** What the engine answers for names on the map: the sheet that holds them, and the parts it found. */
export type Pointing = { sheet: string; level: string; found: (MapElement & { name: string })[]; unknown: { name: string; candidates: string[] }[] };

/** A show of the schema, made from the engine's pointing at a file: for the person's own "On the schema". */
export function mapShowOf(pointing: Pointing, state: string, chatId: string, at = Date.now()): MapShow | null {
  if (pointing.found.length === 0) return null;
  const elements = [...new Map(pointing.found.map(({ name: _name, ...element }) => [element.id, element])).values()];
  return { chatId, state, sheet: pointing.sheet, level: pointing.level, parts: elements.map((element) => element.id), wires: [], note: '', elements, at };
}
