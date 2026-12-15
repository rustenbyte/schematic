/**
 * The overlay schematic's app proxy adds to every page of a project's app shown on the workbench (hub/src/app-proxy.ts
 * serves this file with its types stripped, so it imports nothing and uses erasable syntax only).
 *
 * Framed by the workbench, it lets the person point at an element (Alt+hover outlines it with the component it is in,
 * Alt+click selects it), outlines what Claude shows, and tries Claude's CSS options on the page. Wherever the page is
 * open, its console errors go to the hub, for Claude. It talks to the workbench only, and only once the workbench has
 * said hello: the proxy lets no other page frame the app.
 */

/** A component an element is in, as Angular's dev build tells it: its class, its source file and line, its host. */
export type OverlayComponent = { name: string; file: string | null; line: number | null; host: string };

/** An element the person selected, described for Claude. */
export type OverlaySelection = {
  tag: string;
  id: string | null;
  classes: string[];
  text: string;
  /** Finds it again after a reload. */
  selector: string;
  box: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  styles: Record<string, string>;
  parent: Record<string, string>;
  html: string;
  /** The innermost first. */
  components: OverlayComponent[];
};

/** What the overlay tells the workbench. */
export type FromOverlay =
  | { source: 'schematic'; kind: 'ready'; path: string; title: string }
  | { source: 'schematic'; kind: 'route'; path: string; title: string }
  | { source: 'schematic'; kind: 'select'; selection: OverlaySelection }
  | { source: 'schematic'; kind: 'outlined'; found: boolean }
  | { source: 'schematic'; kind: 'cleared' };

/** What the workbench tells the overlay. */
export type ToOverlay =
  | { source: 'schematic'; kind: 'hello' }
  | { source: 'schematic'; kind: 'outline'; selector: string; note: string }
  | { source: 'schematic'; kind: 'clear' }
  | { source: 'schematic'; kind: 'css'; css: string | null; component: string | null }
  | { source: 'schematic'; kind: 'pick'; on: boolean };

/** The address the overlay is served at, and where it sends console errors. */
export const OVERLAY_PATH = '/__schematic/overlay.js';
export const LOG_PATH = '/__schematic/log';

/** The computed styles of a selected element that say how it is laid out. */
export const LAYOUT = [
  'display',
  'position',
  'box-sizing',
  'width',
  'height',
  'min-width',
  'max-width',
  'margin',
  'padding',
  'flex-direction',
  'flex-wrap',
  'flex',
  'justify-content',
  'align-items',
  'align-self',
  'gap',
  'grid-template-columns',
  'grid-template-rows',
  'font-size',
  'font-weight',
  'line-height',
  'text-align',
  'color',
  'background-color',
  'overflow',
] as const;

/** Where a label of `width` starts over an element at `left`: above it, and inside a page `page` wide. */
export function labelLeft(left: number, width: number, page: number): number {
  return Math.max(4, Math.min(left, page - width - 4));
}

/** Its parent's, a few. */
export const PARENT_LAYOUT = ['display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'grid-template-columns', 'padding', 'width', 'height'] as const;

/** Values that say nothing worth reading, left out (except where they are the point: display, position). */
const QUIET = new Set(['', 'normal', 'none', 'auto', '0px', 'static', 'visible', 'rgba(0, 0, 0, 0)']);

type ComponentDef = { debugInfo?: { className?: string; filePath?: string; lineNumber?: number } };
/** Angular's debugging functions, on `window.ng` in a dev build. */
export type AngularDebug = {
  getComponent?: (element: Element) => object | null;
  getOwningComponent?: (element: Element) => object | null;
  getHostElement?: (component: object) => Element | null;
};

export function angularOf(win: Window): AngularDebug | null {
  const ng = (win as unknown as { ng?: AngularDebug }).ng;
  return ng !== undefined && typeof ng.getOwningComponent === 'function' && typeof ng.getHostElement === 'function' ? ng : null;
}

/** A component's class, file and line, from its definition's debug info (dev builds), else its class name. */
export function componentOf(component: object, host: Element): OverlayComponent {
  const type = (component as { constructor: { name: string } & Record<string, unknown> }).constructor;
  const debug = (type['ɵcmp'] as ComponentDef | undefined)?.debugInfo;
  return {
    name: debug?.className ?? type.name.replace(/^_+/, ''),
    file: typeof debug?.filePath === 'string' && debug.filePath !== '' ? debug.filePath : null,
    line: typeof debug?.lineNumber === 'number' && debug.lineNumber > 0 ? debug.lineNumber : null,
    host: host.tagName.toLowerCase(),
  };
}

/** The components an element is in: its own, when it is a component's host, then each one whose template holds the last. */
export function componentChain(element: Element, ng: AngularDebug | null): OverlayComponent[] {
  if (ng === null) return [];
  const chain: OverlayComponent[] = [];
  const seen = new Set<object>();
  try {
    let component = ng.getComponent?.(element) ?? ng.getOwningComponent?.(element) ?? null;
    while (component !== null && !seen.has(component) && chain.length < 20) {
      seen.add(component);
      const host = ng.getHostElement?.(component) ?? null;
      if (host === null) break;
      chain.push(componentOf(component, host));
      component = ng.getOwningComponent?.(host) ?? null;
    }
  } catch {
    // Not Angular's after all, or a page between two states: what was found stands.
  }
  return chain;
}

/** The classes worth finding an element by: not the ones Angular or the CDK set as its state changes. */
function stableClasses(element: Element): string[] {
  return [...element.classList].filter((name) => /^[A-Za-z_][\w-]*$/.test(name) && !/^(ng-|cdk-)/.test(name)).slice(0, 2);
}

/**
 * A selector that finds the element again after a reload, as short as it can be: from its own classes or a
 * component's tag when those are unique (`button.pay`, `app-cart > ul > li:nth-of-type(2)`), else from an id that
 * is unique, else from the body down.
 */
export function selectorFor(element: Element): string {
  const doc = element.ownerDocument;
  const unique = (selector: string) => {
    try {
      return doc.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  };
  const parts: string[] = [];
  let current: Element | null = element;
  while (current !== null && current.tagName !== 'BODY' && current.tagName !== 'HTML' && parts.length < 40) {
    const id = current.id;
    if (id !== '' && /^[A-Za-z][\w-]*$/.test(id) && unique(`#${id}`)) {
      parts.unshift(`#${id}`);
      return parts.join(' > ');
    }
    const tag = current.tagName.toLowerCase();
    const classes = stableClasses(current);
    // A class, or a component's own tag, says what the element is: a selector may start there.
    const telling = classes.length > 0 || tag.includes('-');
    let step = tag + classes.map((name) => `.${name}`).join('');
    if (telling && unique([step, ...parts].join(' > '))) return [step, ...parts].join(' > ');
    const parent: Element | null = current.parentElement;
    const name = current.tagName;
    const same = parent === null ? [] : [...parent.children].filter((child) => child.tagName === name);
    if (same.length > 1) step += `:nth-of-type(${same.indexOf(current) + 1})`;
    parts.unshift(step);
    if (telling && unique(parts.join(' > '))) return parts.join(' > ');
    current = parent;
  }
  if (current?.tagName === 'BODY') parts.unshift('body');
  return parts.join(' > ');
}

/** The element's HTML, without Angular's own attributes and comments, cut short. */
export function cleanHtml(element: Element, limit = 800): string {
  const deep = element.querySelectorAll('*').length <= 2000;
  const copy = element.cloneNode(deep) as Element;
  const strip = (node: Element) => {
    for (const attribute of [...node.attributes]) {
      if (/^(_ngcontent|_nghost|ng-reflect)/.test(attribute.name)) node.removeAttribute(attribute.name);
    }
  };
  strip(copy);
  copy.querySelectorAll('*').forEach(strip);
  const html = copy.outerHTML.replace(/<!--[\s\S]*?-->/g, '');
  return html.length > limit ? `${html.slice(0, limit)}…` : html;
}

function picked(style: CSSStyleDeclaration, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = style.getPropertyValue(name).trim();
    if (name === 'display' || name === 'position' ? value !== '' : !QUIET.has(value)) out[name] = value;
  }
  return out;
}

/** An element as the person selected it: what it is, where, how it is laid out, and the components it is in. */
export function describe(element: Element, win: Window): OverlaySelection {
  const box = element.getBoundingClientRect();
  const parent = element.parentElement;
  return {
    tag: element.tagName.toLowerCase(),
    id: element.id === '' ? null : element.id,
    classes: [...element.classList].filter((name) => !name.startsWith('ng-')).slice(0, 20),
    text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    selector: selectorFor(element),
    box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
    viewport: { width: win.innerWidth, height: win.innerHeight },
    styles: picked(win.getComputedStyle(element), LAYOUT),
    parent: parent === null ? {} : picked(win.getComputedStyle(parent), PARENT_LAYOUT),
    html: cleanHtml(element),
    components: componentChain(element, angularOf(win)),
  };
}

/** The rules of a stylesheet's text at one level: each its prelude and its body, comments dropped. */
function rules(css: string): { prelude: string; body: string | null }[] {
  const out: { prelude: string; body: string | null }[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let start = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === ';') {
      const statement = text.slice(start, index).trim();
      if (statement !== '') out.push({ prelude: statement, body: null });
      start = index + 1;
    } else if (char === '{') {
      let depth = 1;
      let end = index + 1;
      while (end < text.length && depth > 0) {
        if (text[end] === '{') depth++;
        else if (text[end] === '}') depth--;
        end++;
      }
      out.push({ prelude: text.slice(start, index).trim(), body: text.slice(index + 1, end - 1) });
      start = index = end;
      continue;
    }
    index++;
  }
  return out;
}

/** Splits a selector list at its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index++) {
    const char = list[index];
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) {
      out.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter((selector) => selector !== '');
}

/**
 * CSS written as if in a component's own stylesheet, made to reach only that component's elements on the page:
 * `:host` is its host, every other selector one inside it (`host` is a selector for the host: an attribute or a tag).
 * Rules inside @media, @supports, @container and @layer are scoped too; other at-rules pass as they are.
 */
export function scopeCss(css: string, host: string): string {
  return rules(css)
    .map(({ prelude, body }) => {
      if (body === null) return `${prelude};`;
      if (/^@(media|supports|container|layer)\b/i.test(prelude)) return `${prelude} {${scopeCss(body, host)}}`;
      if (prelude.startsWith('@')) return `${prelude} {${body}}`;
      const scoped = selectors(prelude).map((selector) => {
        const plain = selector.replace(/::ng-deep\s*/g, '').trim();
        if (/:host\b/.test(plain)) return plain.replace(/:host\(([^)]*)\)/g, `${host}$1`).replace(/:host\b/g, host);
        return `${host} ${plain}`;
      });
      return `${scoped.join(', ')} {${body}}`;
    })
    .join('\n');
}

/** A selector for the host of a component on the page, by its class name: its `_nghost` attribute, else its tag. */
export function hostSelector(doc: Document, ng: AngularDebug | null, name: string): string | null {
  if (ng?.getComponent === undefined) return null;
  const walker = doc.createTreeWalker(doc.documentElement, 1 /* elements */);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node as Element;
    if (!element.tagName.includes('-')) continue;
    let component: object | null = null;
    try {
      component = ng.getComponent(element);
    } catch {
      component = null;
    }
    if (component === null || componentOf(component, element).name !== name) continue;
    const attribute = [...element.attributes].find((found) => found.name.startsWith('_nghost-'));
    return attribute === undefined ? element.tagName.toLowerCase() : `[${attribute.name}]`;
  }
  return null;
}

/** What console.error and an uncaught error say, as one line. */
export function consoleText(values: readonly unknown[]): string {
  return values
    .map((value) => {
      if (value instanceof Error) {
        const where = (value.stack ?? '').split('\n').find((line) => /^\s+at\s/.test(line));
        return `${value.name}: ${value.message}${where === undefined ? '' : ` (${where.trim()})`}`;
      }
      if (typeof value === 'string') return value;
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    })
    .join(' ')
    .slice(0, 1000);
}

const ACCENT = '#0b9be6';
const STYLE = `
  :host { all: initial; }
  .box { position: fixed; display: none; box-sizing: border-box; pointer-events: none; border-radius: 2px; }
  .hover { border: 1px solid ${ACCENT}; background: rgb(11 155 230 / 8%); }
  .selected { border: 2px solid ${ACCENT}; }
  .shown { border: 2px dashed ${ACCENT}; }
  .label { position: fixed; display: none; max-width: min(420px, 90vw); padding: 2px 7px; border-radius: 4px; pointer-events: none;
    background: #1c2a35; color: #f7faf9; font: 500 11px/1.5 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .label b { font-weight: 650; }
`;

type Mark = { box: HTMLElement; label: HTMLElement; target: Element | null; text: string };
/** A message without its envelope: each kind as it is. */
type Unsourced<T> = T extends unknown ? Omit<T, 'source'> : never;

/** An element, briefly, for the label over it: the component it is in, and its tag and first class. */
export function labelFor(element: Element, ng: AngularDebug | null): string {
  const first = [...element.classList].find((name) => !name.startsWith('ng-'));
  const tag = `<${element.tagName.toLowerCase()}${first === undefined ? '' : `.${first}`}>`;
  const component = componentChain(element, ng)[0];
  return component === undefined ? tag : `${component.name}  ${tag}`;
}

/** Puts the overlay on the page: its marks, the person's pointing, and the workbench's messages. */
export function start(win: Window & typeof globalThis): void {
  const doc = win.document;
  reportConsole(win);
  if (win.parent === win) return; // opened on its own: only its console is told

  const holder = doc.createElement('div');
  holder.setAttribute('data-schematic-overlay', '');
  holder.style.cssText = 'position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
  const root = holder.attachShadow({ mode: 'closed' });
  const style = doc.createElement('style');
  style.textContent = STYLE;
  root.append(style);
  const mark = (kind: string): Mark => {
    const box = doc.createElement('div');
    box.className = `box ${kind}`;
    const label = doc.createElement('div');
    label.className = 'label';
    root.append(box, label);
    return { box, label, target: null, text: '' };
  };
  const hover = mark('hover');
  const selected = mark('selected');
  const shown = mark('shown');
  const marks = [hover, selected, shown];
  doc.documentElement.append(holder);

  let parentOrigin: string | null = null;
  let picking = false;
  let options: HTMLStyleElement | null = null;
  const post = (message: Unsourced<FromOverlay>) => {
    if (parentOrigin !== null) win.parent.postMessage({ source: 'schematic', ...message }, parentOrigin);
  };
  const place = (one: Mark) => {
    const target = one.target;
    if (target === null || !target.isConnected) {
      one.box.style.display = one.label.style.display = 'none';
      return;
    }
    const rect = target.getBoundingClientRect();
    Object.assign(one.box.style, { display: 'block', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    if (one.text === '') {
      one.label.style.display = 'none';
      return;
    }
    one.label.textContent = one.text;
    const above = rect.top >= 24;
    Object.assign(one.label.style, { display: 'block', top: above ? `${rect.top - 22}px` : `${rect.bottom + 4}px` });
    // In the page: an element at its right edge has its label end there, not past it.
    one.label.style.left = `${labelLeft(rect.left, one.label.offsetWidth, win.innerWidth)}px`;
  };
  const placeAll = () => marks.forEach(place);
  const show = (one: Mark, target: Element | null, text = '') => {
    one.target = target;
    one.text = text;
    place(one);
  };
  const at = (event: MouseEvent): Element | null => {
    const found = doc.elementFromPoint(event.clientX, event.clientY);
    return found === null || found === holder ? null : found;
  };
  const pointing = (event: MouseEvent) => parentOrigin !== null && (event.altKey || picking);

  win.addEventListener('scroll', placeAll, { capture: true, passive: true });
  win.addEventListener('resize', placeAll, { passive: true });
  win.setInterval(placeAll, 500);
  win.addEventListener(
    'mousemove',
    (event) => {
      if (!event.altKey || parentOrigin === null) {
        if (hover.target !== null) show(hover, null);
        return;
      }
      const target = at(event);
      if (target !== hover.target) show(hover, target, target === null ? '' : labelFor(target, angularOf(win)));
    },
    { capture: true, passive: true },
  );
  win.addEventListener('keyup', (event) => {
    if (event.key === 'Alt') show(hover, null);
  });
  // The app never hears a pointing click: no link follows, no button fires.
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'] as const) {
    win.addEventListener(
      type,
      (event) => {
        if (!pointing(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      { capture: true },
    );
  }
  win.addEventListener(
    'click',
    (event) => {
      if (!pointing(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = at(event);
      if (target === null) return;
      picking = false;
      show(hover, null);
      show(selected, target);
      post({ kind: 'select', selection: describe(target, win) });
    },
    { capture: true },
  );
  win.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.altKey || event.metaKey || event.ctrlKey) return;
    if (selected.target === null && shown.target === null) return;
    show(selected, null);
    show(shown, null);
    post({ kind: 'cleared' });
  });

  // The page in sight: Angular and most routers change it without a reload, so it is looked at twice a second.
  let route = '';
  const where = () => ({ path: `${win.location.pathname}${win.location.search}${win.location.hash}`, title: doc.title });
  win.setInterval(() => {
    const now = where();
    const said = `${now.path}\n${now.title}`;
    if (said === route || parentOrigin === null) return;
    route = said;
    post({ kind: 'route', ...now });
  }, 500);

  win.addEventListener('message', (event) => {
    if (event.source !== win.parent) return;
    const data = event.data as ToOverlay | null;
    if (typeof data !== 'object' || data === null || data.source !== 'schematic') return;
    if (data.kind === 'hello') {
      // Only the workbench may frame the app (the proxy says so to the browser): the page that frames it is it.
      parentOrigin = event.origin;
      const now = where();
      route = `${now.path}\n${now.title}`;
      post({ kind: 'ready', ...now });
      return;
    }
    if (event.origin !== parentOrigin) return;
    if (data.kind === 'outline') {
      let target: Element | null = null;
      try {
        target = doc.querySelector(String(data.selector));
      } catch {
        target = null;
      }
      if (target !== null) target.scrollIntoView({ block: 'center', inline: 'nearest' });
      show(shown, target, typeof data.note === 'string' && data.note !== '' ? `Claude: ${data.note}` : 'Claude');
      post({ kind: 'outlined', found: target !== null });
    } else if (data.kind === 'clear') {
      show(selected, null);
      show(shown, null);
    } else if (data.kind === 'pick') {
      picking = data.on === true;
    } else if (data.kind === 'css') {
      options?.remove();
      options = null;
      if (typeof data.css !== 'string' || data.css === '') return;
      const host = typeof data.component === 'string' && data.component !== '' ? hostSelector(doc, angularOf(win), data.component) : null;
      options = doc.createElement('style');
      options.setAttribute('data-schematic-option', '');
      options.textContent = host === null ? data.css : scopeCss(data.css, host);
      doc.head.append(options);
    }
  });
}

/** Sends the page's console errors and uncaught errors to the hub, at most twenty in ten seconds. */
function reportConsole(win: Window & typeof globalThis): void {
  let sent: number[] = [];
  const report = (text: string) => {
    const now = Date.now();
    sent = sent.filter((at) => now - at < 10_000);
    if (sent.length >= 20 || text.trim() === '') return;
    sent.push(now);
    void win
      .fetch(LOG_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), keepalive: true })
      .catch(() => undefined);
  };
  const original = win.console.error.bind(win.console);
  win.console.error = (...values: unknown[]) => {
    original(...values);
    report(consoleText(values));
  };
  win.addEventListener('error', (event) => {
    if (event.error instanceof Error) report(consoleText([event.error]));
    else if (event.message) report(`${event.message}${event.filename ? ` (${event.filename}:${event.lineno})` : ''}`);
  });
  win.addEventListener('unhandledrejection', (event) => report(`Unhandled rejection: ${consoleText([event.reason])}`));
}

// Served by the proxy, it starts; imported elsewhere (its tests, the workbench's types), it does nothing.
if (typeof window !== 'undefined' && import.meta.url.endsWith(OVERLAY_PATH)) start(window);
