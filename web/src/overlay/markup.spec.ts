import { afterEach, describe, expect, it, vi } from 'vitest';
import { install, inside, readingSlot, slot, STROKE_POINTS, strokeShape, swapWords, thin, workbenchKey } from './markup';
import { type Mark, type MarkupLoader, type OverlaySelection, start } from './overlay';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const circle = (points = 40): number[] =>
  Array.from({ length: points + 1 }, (_, index) => {
    const angle = (index / points) * Math.PI * 2;
    return [100 + Math.cos(angle) * 50, 100 + Math.sin(angle) * 30];
  }).flat();

describe('strokes', () => {
  it('are thinned to a few points, the ends kept', () => {
    const wobbly = Array.from({ length: 500 }, (_, index) => [index, Math.sin(index / 7) * 40]).flat();
    const thinned = thin(wobbly);
    expect(thinned.length / 2).toBeLessThanOrEqual(STROKE_POINTS);
    expect(thinned.slice(0, 2)).toEqual([0, 0]);
    expect(thinned.slice(-2)).toEqual(wobbly.slice(-2).map(Math.round));
  });

  it('say what they are: a circle round something, a line under it, a line, else a scribble', () => {
    expect(strokeShape(circle())).toBe('circle');
    // A wide loop round a line of words is a circle too.
    const oval = Array.from({ length: 41 }, (_, index) => [200 + Math.cos((index / 40) * Math.PI * 2) * 90, 50 + Math.sin((index / 40) * Math.PI * 2) * 22]).flat();
    expect(strokeShape(oval)).toBe('circle');
    expect(strokeShape([10, 100, 60, 102, 120, 101, 200, 103])).toBe('underline');
    expect(strokeShape([10, 10, 60, 60, 120, 120])).toBe('line');
    expect(strokeShape([10, 10, 80, 90, 20, 60, 100, 15, 30, 100])).toBe('scribble');
  });

  it('find what an area holds, and where among its siblings a move lands', () => {
    expect(inside({ x: 10, y: 10, width: 20, height: 20 }, { x: 0, y: 0, width: 40, height: 40 })).toBe(true);
    expect(inside({ x: 10, y: 10, width: 50, height: 20 }, { x: 0, y: 0, width: 40, height: 40 })).toBe(false);
    expect(slot([10, 50, 90], 60)).toBe(2);
    expect(slot([10, 50, 90], 0)).toBe(0);
    // A grid of three columns and two rows, read row by row.
    const cell = (column: number, row: number) => ({ left: column * 100, width: 90, top: row * 50, bottom: row * 50 + 40 });
    const cells = [cell(0, 0), cell(1, 0), cell(2, 0), cell(0, 1), cell(1, 1)];
    expect(readingSlot(cells, { x: 120, y: 20 })).toBe(1);
    expect(readingSlot(cells, { x: 10, y: 70 })).toBe(3);
    expect(readingSlot(cells, { x: 120, y: 200 })).toBe(5);
  });

  it('rewrite a text, keeping the space around it as the page had it', () => {
    expect(swapWords('\n   Your cart  ', 'Winkelwagen')).toBe('\n   Winkelwagen  ');
  });

  it("pass the workbench's keys on, and keep the page's", () => {
    expect(workbenchKey({ key: 'm', shift: false, alt: false, meta: false })).toBe(true);
    expect(workbenchKey({ key: 'z', shift: true, alt: false, meta: true })).toBe(true);
    expect(workbenchKey({ key: 'Enter', shift: false, alt: false, meta: true })).toBe(true);
    expect(workbenchKey({ key: 'Enter', shift: false, alt: false, meta: false })).toBe(false);
    expect(workbenchKey({ key: 'ArrowLeft', shift: false, alt: false, meta: false })).toBe(false);
    expect(workbenchKey({ key: 'v', shift: false, alt: true, meta: false })).toBe(false);
  });
});

type Told = { kind: string } & Record<string, unknown>;

/**
 * An app's page in a frame, with the overlay started on it and Mark up loaded from this file (its shadow root open, to
 * look into): what it tells the workbench, and what the app hears.
 */
async function page(html: string) {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const win = frame.contentWindow as Window & typeof globalThis;
  win.document.body.innerHTML = html;
  const attach = win.Element.prototype.attachShadow;
  vi.spyOn(win.Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
    return attach.call(this, { ...init, mode: 'open' });
  });
  if (typeof win.requestAnimationFrame !== 'function') {
    win.requestAnimationFrame = (callback: FrameRequestCallback) => win.setTimeout(() => callback(0), 0);
    win.cancelAnimationFrame = (id: number) => win.clearTimeout(id);
  }
  let under: Element | null = null;
  win.document.elementFromPoint = () => under;
  const parent = win.parent;
  const told: Told[] = [];
  vi.spyOn(parent, 'postMessage').mockImplementation((message: unknown) => void told.push(message as Told));
  const heard: string[] = [];
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'click', 'keydown']) win.addEventListener(type, (event) => heard.push(`${type}${(event as KeyboardEvent).key ? ` ${(event as KeyboardEvent).key}` : ''}`));
  const load = vi.fn<MarkupLoader>(async () => ({ install }));
  start(win, load);
  const send = (data: object) => win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'schematic', ...data }, origin: 'http://hub.test', source: parent }));
  send({ kind: 'hello' });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const root = () => (win.document.querySelector('[data-schematic-overlay]') as HTMLElement).shadowRoot as ShadowRoot;
  const pointer = (type: string, target: Element, init: PointerEventInit = {}) =>
    target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: 20, clientY: 20, pointerType: 'mouse', button: 0, ...init }));
  const click = (target: Element, init: PointerEventInit = {}) => {
    under = target;
    pointer('pointerdown', target, init);
    pointer('pointerup', target, init);
    target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  };
  const key = (target: EventTarget, key: string, init: KeyboardEventInit = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true, ...init }));
  const last = (kind: string) => [...told].reverse().find((message) => message.kind === kind);
  return { win, doc: win.document, send, settle, root, click, key, told, heard, last, load };
}

const target = (selector: string, text = ''): OverlaySelection => ({
  tag: selector.split(/[.#]/)[0] ?? 'div',
  id: null,
  classes: [],
  text,
  selector,
  box: { x: 0, y: 0, width: 0, height: 0 },
  viewport: { width: 0, height: 0 },
  styles: {},
  parent: {},
  html: '',
  components: [],
});

const draft = (given: Partial<Mark>): Mark => ({
  id: 'm1',
  n: 1,
  kind: 'element',
  note: '',
  targets: [target('button.pay')],
  changes: { text: null, style: {}, move: null },
  anchor: 'button.pay',
  points: [0, 0],
  box: null,
  shape: null,
  path: '/',
  ...given,
});

describe('Mark up', () => {
  it('is loaded only when it is wanted', async () => {
    const app = await page('<button class="pay">Pay now</button>');
    await app.settle();
    expect(app.load).not.toHaveBeenCalled();
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    expect(app.load).toHaveBeenCalledTimes(1);
    app.send({ kind: 'markup', on: false, tool: 'note' });
    app.send({ kind: 'markup', on: true, tool: 'select' });
    await app.settle();
    expect(app.load).toHaveBeenCalledTimes(1);
  });

  it('notes an element on the page: the app hears none of it, and Enter keeps the note as a mark', async () => {
    const app = await page('<main><button class="pay">Pay now</button></main>');
    const button = app.doc.querySelector('button') as HTMLButtonElement;
    const pressed = vi.fn();
    button.addEventListener('click', pressed);
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.heard.length = 0;

    app.click(button);
    expect(pressed).not.toHaveBeenCalled();
    expect(app.heard).toEqual([]);
    const box = app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    expect(box).not.toBeNull();
    box.value = 'make it full width';
    app.key(box, 'Enter');
    expect(app.heard).toEqual([]);
    const made = app.last('mark')?.['mark'] as Mark;
    expect(made.kind).toBe('element');
    expect(made.note).toBe('make it full width');
    expect(made.targets.map((one) => one.selector)).toEqual([made.anchor]);
    expect(app.doc.querySelector(made.anchor)).toBe(button);

    // Off: the app has its clicks back.
    app.send({ kind: 'markup', on: false, tool: 'note' });
    button.click();
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('asks who a note is for where several workflows can take it: the usual one unless another is chosen', async () => {
    const app = await page('<button class="pay">Pay now</button>');
    const button = app.doc.querySelector('button') as HTMLButtonElement;
    // Told before Mark up is loaded, as the workbench does when the page opens.
    const recipients = [{ id: 'c1', label: 'Cart' }, { id: 'c2', label: 'Checkout' }, { id: 'new:1', label: 'A new workflow' }];
    app.send({ kind: 'marks', drafts: [], sent: [], claude: [], selected: null, recipients, recipient: 'c2' });
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.click(button);
    const box = () => app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    const choice = () => app.root().querySelector('.note select') as HTMLSelectElement;
    expect([...choice().options].map((option) => option.textContent)).toEqual(['Cart', 'Checkout', 'A new workflow']);
    expect(choice().value).toBe('c2');
    // What is chosen stays while the workbench tells of the marks again.
    choice().value = 'c1';
    app.send({ kind: 'marks', drafts: [], sent: [], claude: [], selected: null, recipients: recipients.slice(0, 2), recipient: 'c2' });
    expect(choice().value).toBe('c1');
    box().value = 'rounder';
    app.key(box(), 'Enter');
    const made = app.last('mark')?.['mark'] as Mark;
    expect([made.note, made.to]).toEqual(['rounder', 'c1']);

    // Its note box opened again gives it to another.
    app.send({ kind: 'marks', drafts: [made], sent: [], claude: [], selected: null, recipients, recipient: 'c2' });
    app.click(button);
    expect(choice().value).toBe('c1');
    choice().value = 'new:1';
    app.key(box(), 'Enter');
    expect(app.last('to')).toMatchObject({ id: made.id, to: 'new:1' });
    expect(app.last('note')).toBeUndefined();
  });

  it('asks nothing of the kind on a workflow’s own app', async () => {
    const app = await page('<button class="pay">Pay now</button>');
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.click(app.doc.querySelector('button') as HTMLButtonElement);
    expect((app.root().querySelector('.note .to') as HTMLElement).style.display).toBe('none');
    const box = app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    box.value = 'calmer';
    app.key(box, 'Enter');
    expect(app.last('mark')?.['mark']).not.toHaveProperty('to');
  });

  it('sends all with ⌘Enter in the note, and passes the workbench its keys from the page', async () => {
    const app = await page('<button class="pay">Pay now</button>');
    const button = app.doc.querySelector('button') as HTMLButtonElement;
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.click(button);
    const box = app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    box.value = 'calmer';
    app.key(box, 'Enter', { metaKey: true });
    const kinds = app.told.map((message) => message.kind);
    expect(kinds.slice(-2)).toEqual(['mark', 'key']);
    expect(app.last('key')?.['key']).toEqual({ key: 'Enter', meta: true, shift: false, alt: false });

    app.heard.length = 0;
    app.key(app.doc.body, 'p');
    expect(app.last('key')?.['key']).toMatchObject({ key: 'p' });
    expect(app.heard).toEqual([]);
  });

  it("switches to a tool at its key, before the workbench answers: a click right after it is that tool's", async () => {
    const app = await page('<button class="pay">Pay now</button>');
    const button = app.doc.querySelector('button') as HTMLButtonElement;
    app.send({ kind: 'markup', on: true, tool: 'select' });
    await app.settle();
    app.key(app.doc.body, 'c');
    app.click(button);
    expect(app.last('picked')).toBeUndefined();
    expect(app.root().querySelector('.note textarea')).not.toBeNull();
  });

  it("takes the keys on a click from a field of the app's, so that the tools' keys come to it", async () => {
    const app = await page('<input class="search"><button class="pay">Pay now</button>');
    const search = app.doc.querySelector('input') as HTMLInputElement;
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    search.focus();
    app.click(app.doc.querySelector('button') as HTMLButtonElement);
    expect(app.doc.activeElement).not.toBe(search);
  });

  it('takes a click on the label inside a button as the button', async () => {
    const app = await page('<button class="pay"><span class="label">Pay now</span></button>');
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.click(app.doc.querySelector('span') as HTMLElement);
    const box = app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    box.value = 'bigger';
    app.key(box, 'Enter');
    expect((app.last('mark')?.['mark'] as Mark).targets[0]?.tag).toBe('button');
  });

  it("an empty note on an element is no mark; Esc drops a note", async () => {
    const app = await page('<button class="pay">Pay now</button>');
    const button = app.doc.querySelector('button') as HTMLButtonElement;
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.click(button);
    app.key(app.root().querySelector('.note textarea') as HTMLTextAreaElement, 'Enter');
    app.click(button);
    const box = app.root().querySelector('.note textarea') as HTMLTextAreaElement;
    box.value = 'never mind';
    app.key(box, 'Escape');
    expect(app.last('mark')).toBeUndefined();
  });

  it('previews what a mark changes, and puts the page back as it was when the mark goes', async () => {
    const app = await page('<h2 class="title" style="color: red">Your cart</h2><button class="pay">Pay now</button>');
    const title = app.doc.querySelector('h2') as HTMLElement;
    const words = title.firstChild as Text;
    app.send({ kind: 'markup', on: true, tool: 'select' });
    await app.settle();
    app.send({
      kind: 'marks',
      drafts: [
        draft({
          targets: [target('h2.title', 'Your cart')],
          anchor: 'h2.title',
          changes: { text: { before: 'Your cart', after: 'Winkelwagen' }, style: { 'border-radius': { before: '0px', after: '12px' } }, move: { dx: 0, dy: -20, landing: null } },
        }),
      ],
      sent: [],
      claude: [],
      selected: null,
    });
    expect(title.textContent).toBe('Winkelwagen');
    expect(title.style.getPropertyValue('border-radius')).toBe('12px');
    expect(title.style.getPropertyPriority('border-radius')).toBe('important');
    expect(title.style.getPropertyValue('translate')).toBe('0px -20px');

    app.send({ kind: 'marks', drafts: [], sent: [], claude: [], selected: null });
    expect(title.getAttribute('style')).toBe('color: red');
    expect(title.textContent).toBe('Your cart');
    // The same text node: the app's framework still holds it.
    expect(title.firstChild).toBe(words);
  });

  it('measures where its marks are, for the message', async () => {
    const app = await page('<button class="pay">Pay now</button>');
    app.send({ kind: 'measure' });
    expect(app.last('measured')).toMatchObject({ boxes: {} });
    app.send({ kind: 'markup', on: true, tool: 'note' });
    await app.settle();
    app.send({ kind: 'marks', drafts: [draft({}), draft({ id: 'm2', n: 2, anchor: 'nav.gone', targets: [target('nav.gone')] })], sent: [], claude: [], selected: null });
    app.send({ kind: 'measure' });
    expect(app.last('measured')?.['boxes']).toEqual({ m1: { x: 0, y: 0, width: 0, height: 0 }, m2: null });
  });
});
