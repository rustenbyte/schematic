import { describe, expect, it } from 'vitest';
import type { OverlaySelection } from '../../overlay/overlay';
import type { AppRun, AppShow, Chat } from '../api';
import {
  aboutElement,
  buildOption,
  commentOn,
  elementName,
  inProject,
  commandsToConfirm,
  isRunning,
  mapShowOf,
  pillState,
  reactTo,
  readOverlayMessage,
  readSelection,
  serverState,
  shownServer,
  shownName,
  showWhat,
  slotOrigin,
  sourcePath,
} from './model';

const selection: OverlaySelection = {
  tag: 'button',
  id: 'pay',
  classes: ['btn', 'primary'],
  text: 'Pay now',
  selector: '#pay',
  box: { x: 10, y: 20, width: 120, height: 32 },
  viewport: { width: 1280, height: 800 },
  styles: { display: 'flex' },
  parent: { 'justify-content': 'flex-start' },
  html: '<button id="pay" class="btn primary">Pay now</button>',
  components: [
    { name: 'CartBar', file: 'src/app/cart/bar.ts', line: 12, host: 'app-cart-bar' },
    { name: 'App', file: null, line: null, host: 'app-root' },
  ],
};

const show: AppShow = {
  chatId: 'c1',
  path: '/cart',
  selector: '#pay',
  note: '',
  options: [
    { label: 'Right', css: '.bar { justify-content: flex-end }', component: 'CartBar' },
    { label: 'Wide', css: '#pay { width: 100% }', component: null },
  ],
  at: 1,
};

describe('slotOrigin', () => {
  it('is the address the workbench came by, on the slot’s port', () => {
    expect(slotOrigin({ protocol: 'http:', hostname: '127.0.0.1' }, 4410)).toBe('http://127.0.0.1:4410');
    expect(slotOrigin({ protocol: 'https:', hostname: 'mac.tail.ts.net' }, 4411)).toBe('https://mac.tail.ts.net:4411');
    expect(slotOrigin({ protocol: 'http:', hostname: '::1' }, 4410)).toBe('http://[::1]:4410');
  });
});

describe('readOverlayMessage', () => {
  it('takes the workbench’s own ⌥ keys from the page, and no other', () => {
    const chord = (code: unknown) => readOverlayMessage({ source: 'schematic', kind: 'chord', code });
    for (const code of ['KeyF', 'KeyM', 'BracketRight', 'Digit1', 'Digit9']) expect(chord(code)).toEqual({ source: 'schematic', kind: 'chord', code });
    for (const code of ['KeyB', 'Enter', 'Digit0', 'KeyFF', '', 5]) expect(chord(code)).toBeNull();
  });

  it('takes what the overlay says, checked and cut to size', () => {
    expect(readOverlayMessage({ source: 'schematic', kind: 'route', path: '/cart', title: 'Cart' })).toEqual({ source: 'schematic', kind: 'route', path: '/cart', title: 'Cart' });
    expect(readOverlayMessage({ source: 'schematic', kind: 'ready', path: '', title: 5 })).toEqual({ source: 'schematic', kind: 'ready', path: '/', title: '' });
    expect(readOverlayMessage({ source: 'schematic', kind: 'outlined', found: 'yes' })).toEqual({ source: 'schematic', kind: 'outlined', found: false });
    const picked = readOverlayMessage({ source: 'schematic', kind: 'select', selection: { ...selection, text: 'x'.repeat(500), extra: 1 } });
    expect(picked?.kind === 'select' && picked.selection.text.length).toBe(200);
    expect(picked?.kind === 'select' && 'extra' in picked.selection).toBe(false);
  });

  it('refuses what is not the overlay’s', () => {
    for (const data of [null, 'hello', { kind: 'ready' }, { source: 'other', kind: 'ready' }, { source: 'schematic', kind: 'hello' }, { source: 'schematic', kind: 'select', selection: {} }]) {
      expect(readOverlayMessage(data)).toBeNull();
    }
  });
});

describe('readSelection', () => {
  it('keeps only what a selection holds, of the right kinds', () => {
    const read = readSelection({
      ...selection,
      classes: ['a', 3, 'b'],
      styles: { display: 'grid', 'Bad Key': 'x', color: 4 },
      components: [{ name: 'Bar', file: '', line: -1, host: 'app-bar' }],
    });
    expect(read?.classes).toEqual(['a', 'b']);
    expect(read?.styles).toEqual({ display: 'grid' });
    expect(read?.components).toEqual([{ name: 'Bar', file: null, line: null, host: 'app-bar' }]);
  });
});

describe('the files a selection names', () => {
  it('are named from the project’s folder: Angular names them from the server’s', () => {
    expect(sourcePath('src/app/bar.ts', 'frontend', '/w/chat1')).toBe('frontend/src/app/bar.ts');
    expect(sourcePath('./src/app/bar.ts', '', '/w/chat1')).toBe('src/app/bar.ts');
    expect(sourcePath('frontend/src/app/bar.ts', 'frontend', '/w/chat1')).toBe('frontend/src/app/bar.ts');
    expect(sourcePath('/w/chat1/frontend/src/app/bar.ts', 'frontend', '/w/chat1')).toBe('frontend/src/app/bar.ts');
    expect(inProject(selection, 'web', '/w').components.map((component) => component.file)).toEqual(['web/src/app/cart/bar.ts', null]);
  });
});

describe('an element, in words', () => {
  it('names it briefly, and says what the chat is asked about', () => {
    expect(elementName(selection)).toBe('<button#pay.btn.primary> "Pay now"');
    expect(elementName({ tag: 'div', id: null, classes: [], text: '  ' })).toBe('<div>');
    expect(aboutElement(selection, '/cart')).toBe('About <button#pay.btn.primary> "Pay now" on /cart, in CartBar (`src/app/cart/bar.ts:12`):');
    expect(aboutElement({ ...selection, components: [] }, '/')).toBe('About <button#pay.btn.primary> "Pay now" on /:');
  });
});

describe('a run', () => {
  const run: AppRun = {
    servers: [
      { name: 'web', cwd: 'frontend', port: 51000, state: 'running', code: null, output: [] },
      { name: 'api', cwd: 'backend', port: 51001, state: 'exited', code: 1, output: ['boom'] },
    ],
    shown: 'web',
    slot: 4410,
    problems: [],
    startedAt: 1,
  };

  it('shows its first server, and says how each is doing', () => {
    expect(shownServer(run)?.name).toBe('web');
    expect(shownServer(null)).toBeNull();
    expect(run.servers.map(serverState)).toEqual(['Running on port 51000', 'Stopped (exit 1)']);
    expect(isRunning(run)).toBe(true);
    expect(isRunning({ ...run, servers: [run.servers[1]!] })).toBe(false);
  });
});

describe('launch commands the person has not started before', () => {
  const run: AppRun = { servers: [], shown: 'web', slot: null, problems: [], startedAt: 1 };

  it('are put to them where nothing runs, and over an app only once a start was held back for them', () => {
    expect(commandsToConfirm(null, false)).toBeNull();
    expect(commandsToConfirm({ unconfirmed: null, run: null }, true)).toBeNull();
    expect(commandsToConfirm({ unconfirmed: ['npm start'], run: null }, false)).toEqual(['npm start']);
    expect(commandsToConfirm({ unconfirmed: ['npm start'], run }, false)).toBeNull();
    expect(commandsToConfirm({ unconfirmed: ['npm start'], run }, true)).toEqual(['npm start']);
  });
});

describe('Claude’s show', () => {
  it('says what it holds, and what to build of it', () => {
    expect(showWhat(show)).toBe('/cart, #pay, 2 options to try');
    expect(showWhat({ ...show, path: null, selector: null, options: [] })).toBe('');
    expect(buildOption(show, 1)).toBe('Build option B (“Wide”) of what you showed on the app.');
    expect(buildOption(show, 5)).toBe('');
  });
});

describe('what the person thinks of Claude’s show', () => {
  it('names the show back to Claude by its note, page and element, or the option by its letter and label', () => {
    expect(shownName({ ...show, note: 'The total is cut off' })).toBe('what you showed on the app (“The total is cut off”, /cart, #pay)');
    expect(shownName({ ...show, path: null, selector: null })).toBe('what you showed on the app');
    expect(shownName(show, 0)).toBe('option A (“Right”) of what you showed on the app');
    expect(shownName(show, 7)).toBe('what you showed on the app (/cart, #pay)');
  });

  it('tells the chat a like or a dislike, and starts a comment', () => {
    expect(reactTo(show, 'like')).toBe('I like what you showed on the app (/cart, #pay).');
    expect(reactTo(show, 'dislike', 1)).toBe('I don’t like option B (“Wide”) of what you showed on the app.');
    expect(commentOn(show)).toBe('About what you showed on the app (/cart, #pay):');
    expect(commentOn(show, 1)).toBe('About option B (“Wide”) of what you showed on the app:');
  });
});

describe('mapShowOf', () => {
  it('lights the parts the map found for a file, on their sheet', () => {
    const element = { id: 'web.cart', title: 'Cart', kind: 'component' } as never;
    const pointing = { sheet: 'web', level: 'component', found: [{ ...(element as object), name: 'src/cart.ts' }], unknown: [] } as never;
    expect(mapShowOf(pointing, 'working', 'c1', 5)).toEqual({ chatId: 'c1', state: 'working', sheet: 'web', level: 'component', parts: ['web.cart'], wires: [], note: '', elements: [element], at: 5 });
    expect(mapShowOf({ sheet: 'web', level: 'component', found: [], unknown: [] }, 'working', 'c1')).toBeNull();
  });
});

describe('pillState', () => {
  const chat = (id: string, more: Partial<Chat> = {}) => ({ id, title: id, status: 'idle', asks: [], sides: [], ...more }) as unknown as Chat;

  it('says first that a workflow in the app needs the person, and which, where there are several', () => {
    const chats = [chat('Cart', { status: 'busy' }), chat('Search', { asks: ['k'] as never })];
    expect(pillState(chats, 'Cart', true)).toEqual({ label: 'Needs you', dot: 'waiting', title: '“Search”: Wants your permission' });
    expect(pillState([chat('Cart', { review: {} as never })], 'Cart', false)?.title).toBe('Work to accept');
  });

  it('says what the workflow talked to does, or how its turn ended out of sight, and nothing at rest', () => {
    const chats = [chat('Cart', { status: 'busy' }), chat('Search')];
    expect(pillState(chats, 'Cart', false)?.label).toBe('Working');
    expect(pillState(chats, 'Search', true)?.label).toBe('Answered');
    expect(pillState(chats, 'Search', false)).toBeNull();
    expect(pillState([], null, false)).toBeNull();
  });
});
