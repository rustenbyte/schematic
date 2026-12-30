import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AngularDebug, cleanHtml, componentChain, consoleText, describe as describeElement, hostSelector, labelFor, labelLeft, type OverlaySelection, scopeCss, selectorFor, start } from './overlay';

function page(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

/** Angular's debugging functions over a page whose components are marked `data-component`, with their files. */
function fakeAngular(doc: Document): AngularDebug {
  const components = new Map<Element, object>();
  for (const host of doc.querySelectorAll('[data-component]')) {
    const name = host.getAttribute('data-component') as string;
    const type = { [name]: class {} }[name] as unknown as { new (): object } & Record<string, unknown>;
    type['ɵcmp'] = { debugInfo: { className: name, filePath: `src/app/${name.toLowerCase()}.ts`, lineNumber: 7 } };
    components.set(host, new type());
  }
  const hostOf = (component: object) => [...components].find(([, found]) => found === component)?.[0] ?? null;
  const owner = (element: Element) => {
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      const component = components.get(parent);
      if (component !== undefined) return component;
    }
    return null;
  };
  return { getComponent: (element) => components.get(element) ?? null, getOwningComponent: owner, getHostElement: hostOf };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('selectorFor', () => {
  it('starts from an id that is unique', () => {
    const doc = page('<main id="main"><div><p>a</p><p>b</p></div></main>');
    const second = doc.querySelectorAll('p')[1] as Element;
    expect(selectorFor(second)).toBe('#main > div > p:nth-of-type(2)');
    expect(doc.querySelector(selectorFor(second))).toBe(second);
  });

  it('else goes down from the body', () => {
    const doc = page('<section><span>a</span></section><section><span>b</span></section>');
    const span = doc.querySelectorAll('span')[1] as Element;
    expect(selectorFor(span)).toBe('body > section:nth-of-type(2) > span');
    expect(doc.querySelector(selectorFor(span))).toBe(span);
  });

  it('starts from the element’s own classes, or a component’s tag, when they are unique', () => {
    const doc = page('<app-cart><div class="bar ng-star-inserted"><button class="pay">Pay</button></div><ul><li>a</li><li>b</li></ul></app-cart><app-list><ul><li>c</li><li>d</li></ul></app-list>');
    expect(selectorFor(doc.querySelector('.pay') as Element)).toBe('button.pay');
    const second = doc.querySelectorAll('app-cart li')[1] as Element;
    expect(selectorFor(second)).toBe('app-cart > ul > li:nth-of-type(2)');
    expect(doc.querySelector(selectorFor(second))).toBe(second);
    const both = page('<div class="row"><b class="x">1</b></div><div class="row"><b class="x">2</b></div>');
    const two = both.querySelectorAll('b')[1] as Element;
    expect(selectorFor(two)).toBe('div.row:nth-of-type(2) > b.x');
    expect(both.querySelector(selectorFor(two))).toBe(two);
  });

  it('passes over an id used twice', () => {
    const doc = page('<div id="x"><b>1</b></div><div id="x"><b>2</b></div>');
    const bold = doc.querySelectorAll('b')[1] as Element;
    expect(doc.querySelector(selectorFor(bold))).toBe(bold);
  });
});

describe('labelLeft', () => {
  it('starts a label over its element, inside the page', () => {
    expect(labelLeft(100, 200, 1000)).toBe(100);
    expect(labelLeft(900, 200, 1000)).toBe(796);
    expect(labelLeft(-50, 200, 1000)).toBe(4);
    expect(labelLeft(10, 2000, 1000)).toBe(4);
  });
});

describe('cleanHtml', () => {
  it("drops Angular's own attributes and comments, and cuts it short", () => {
    const doc = page('<button _ngcontent-ng-c1="" ng-reflect-x="1" class="btn"><!--bindings-->Save</button>');
    expect(cleanHtml(doc.querySelector('button') as Element)).toBe('<button class="btn">Save</button>');
    expect(cleanHtml(doc.querySelector('button') as Element, 10)).toBe('<button cl…');
  });
});

describe('componentChain', () => {
  it('names the components an element is in, the innermost first, with their files', () => {
    const doc = page('<app-root data-component="App"><app-bar data-component="Bar"><button>Save</button></app-bar></app-root>');
    const ng = fakeAngular(doc);
    expect(componentChain(doc.querySelector('button') as Element, ng)).toEqual([
      { name: 'Bar', file: 'src/app/bar.ts', line: 7, host: 'app-bar' },
      { name: 'App', file: 'src/app/app.ts', line: 7, host: 'app-root' },
    ]);
    expect(componentChain(doc.querySelector('app-bar') as Element, ng).map((found) => found.name)).toEqual(['Bar', 'App']);
    expect(labelFor(doc.querySelector('button') as Element, ng)).toBe('Bar  <button>');
  });

  it('is empty outside an Angular dev build', () => {
    const doc = page('<button class="ng-star-inserted primary">Save</button>');
    expect(componentChain(doc.querySelector('button') as Element, null)).toEqual([]);
    expect(labelFor(doc.querySelector('button') as Element, null)).toBe('<button.primary>');
  });
});

describe('describe', () => {
  it('says what the element is, where, and the components it is in', () => {
    const doc = page('<app-root data-component="App"><nav style="display: flex; gap: 8px"><a id="home" class="link ng-star-inserted" href="/">Home</a></nav></app-root>');
    // The test's own window: Angular's compiler is on its `ng`, so that is put back as it was.
    const global = window as unknown as { ng?: unknown };
    const angular = global.ng;
    global.ng = fakeAngular(doc);
    let selection: OverlaySelection;
    try {
      selection = describeElement(doc.querySelector('a') as Element, window);
    } finally {
      global.ng = angular;
    }
    expect(selection).toMatchObject({ tag: 'a', id: 'home', classes: ['link'], text: 'Home', selector: '#home', html: '<a id="home" class="link ng-star-inserted" href="/">Home</a>' });
    expect(selection.parent['display']).toBe('flex');
    expect(selection.components.map((found) => found.name)).toEqual(['App']);
  });
});

describe('scopeCss', () => {
  it("makes a component's CSS reach only its own elements", () => {
    const css = ':host { display: flex } .a, .b > i { color: red } :host(.wide) .a { gap: 4px } ::ng-deep .x { y: 1 }';
    expect(scopeCss(css, '[_nghost-c1]')).toBe(
      ['[_nghost-c1] { display: flex }', '[_nghost-c1] .a, [_nghost-c1] .b > i { color: red }', '[_nghost-c1].wide .a { gap: 4px }', '[_nghost-c1] .x { y: 1 }'].join('\n'),
    );
  });

  it('scopes the rules inside @media too, and leaves other at-rules be', () => {
    expect(scopeCss('@media (max-width: 600px) { .a { b: c } } @keyframes k { from { o: 0 } }', 'app-bar')).toBe(
      '@media (max-width: 600px) {app-bar .a { b: c }}\n@keyframes k { from { o: 0 } }',
    );
  });
});

describe('hostSelector', () => {
  it("finds a component's host by its class name: its _nghost attribute, else its tag", () => {
    const doc = page('<app-root data-component="App"><app-bar data-component="Bar" _nghost-ng-c9=""></app-bar></app-root>');
    const ng = fakeAngular(doc);
    expect(hostSelector(doc, ng, 'Bar')).toBe('[_nghost-ng-c9]');
    expect(hostSelector(doc, ng, 'App')).toBe('app-root');
    expect(hostSelector(doc, ng, 'Nope')).toBeNull();
    expect(hostSelector(doc, null, 'Bar')).toBeNull();
  });
});

describe('consoleText', () => {
  it('says an error with where it was thrown, and other values as they are', () => {
    const error = new TypeError('x is undefined');
    error.stack = 'TypeError: x is undefined\n    at load (main.js:10:5)\n    at run (main.js:2:1)';
    expect(consoleText(['Failed:', error])).toBe('Failed: TypeError: x is undefined (at load (main.js:10:5))');
    expect(consoleText([{ status: 500 }])).toBe('{"status":500}');
  });
});

describe('start', () => {
  it('in a frame: answers the workbench hello, and gives it the element Alt+clicked, which the app never hears', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const win = frame.contentWindow as Window & typeof globalThis;
    win.document.body.innerHTML = '<button id="save">Save</button>';
    const button = win.document.querySelector('button') as HTMLButtonElement;
    win.document.elementFromPoint = () => button;
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    // jsdom's own window, as the frame sees its parent (the test's global is a stand-in for it).
    const parent = win.parent;
    const told = vi.spyOn(parent, 'postMessage').mockImplementation(() => undefined);
    start(win);

    win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'schematic', kind: 'hello' }, origin: 'http://hub.test', source: parent }));
    expect(told).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'schematic', kind: 'ready' }), 'http://hub.test');

    button.dispatchEvent(new win.MouseEvent('click', { bubbles: true, altKey: true }));
    expect(clicked).not.toHaveBeenCalled();
    const [message, origin] = told.mock.lastCall as [{ kind: string; selection: { selector: string } }, string];
    expect(origin).toBe('http://hub.test');
    expect(message.kind).toBe('select');
    expect(message.selection.selector).toBe('#save');

    button.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('heeds no message but its parent’s, and none before its hello', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const win = frame.contentWindow as Window & typeof globalThis;
    const parent = win.parent;
    const told = vi.spyOn(parent, 'postMessage').mockImplementation(() => undefined);
    start(win);
    win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'schematic', kind: 'hello' }, origin: 'http://evil.test', source: win }));
    win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'schematic', kind: 'outline', selector: 'body', note: '' }, origin: 'http://hub.test', source: parent }));
    expect(told).not.toHaveBeenCalled();
  });

  it('passes on the workbench’s ⌥ keys, which the app never hears, once the workbench said hello, and no others', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const win = frame.contentWindow as Window & typeof globalThis;
    win.document.body.innerHTML = '<input id="name" />';
    const field = win.document.querySelector('input') as HTMLInputElement;
    const heard = vi.fn();
    field.addEventListener('keydown', (event) => heard(event.code));
    const parent = win.parent;
    const told = vi.spyOn(parent, 'postMessage').mockImplementation(() => undefined);
    start(win);
    const press = (code: string, init: KeyboardEventInit = {}) => {
      const event = new win.KeyboardEvent('keydown', { code, key: 'ƒ', altKey: true, bubbles: true, cancelable: true, ...init });
      field.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press('KeyF')).toBe(false);
    expect(told).not.toHaveBeenCalled();

    win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'schematic', kind: 'hello' }, origin: 'http://hub.test', source: parent }));
    heard.mockClear();
    told.mockClear();
    for (const code of ['KeyF', 'KeyM', 'BracketRight', 'Digit2']) expect(press(code)).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    expect(told.mock.calls.map(([message]) => (message as { code: string }).code)).toEqual(['KeyF', 'KeyM', 'BracketRight', 'Digit2']);

    // A side chat's ⌥B, AltGr (Ctrl and Alt) and the keys without ⌥ are the app's.
    expect([press('KeyB'), press('KeyF', { ctrlKey: true }), press('KeyF', { altKey: false })]).toEqual([false, false, false]);
    expect(heard).toHaveBeenCalledTimes(3);
    expect(told).toHaveBeenCalledTimes(4);
  });
});
