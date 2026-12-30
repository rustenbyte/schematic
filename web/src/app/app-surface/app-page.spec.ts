import { NgTemplateOutlet } from '@angular/common';
import { Component, CUSTOM_ELEMENTS_SCHEMA, forwardRef, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type AppShow, type AppView, type Shown } from '../api';
import { ContextMenuHost, MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Workbench } from '../workbench/frame';
import { Sight } from '../workbench/sight';
import { Workspace } from '../workspace';
import type { Mark } from '../../overlay/overlay';
import { AppPage } from './app-page';
import type { Markup } from './marks';
import { Pill } from './pill';

const show: AppShow = {
  chatId: 'c1',
  path: null,
  selector: 'button.pay',
  note: 'The button moves',
  options: [
    { label: 'Right', css: '.bar { justify-content: flex-end }', component: null },
    { label: 'Wide', css: '.pay { width: 100% }', component: null },
  ],
  at: 7,
};
const view: AppView = { chatId: 'c1', workdir: '/w/c1', servers: [], error: 'No launch file', print: null, unconfirmed: null, run: null };

/**
 * The App view with what Claude showed on it. The workbench's frame, the docked chat and the dock's tabs are left
 * out: only the card and its options are looked at, with the app's one menu drawn beside them.
 */
async function mount(send: () => Promise<unknown> = () => Promise.resolve({}), shownNow: AppShow = show, drawn: Type<unknown>[] = [], chat = signal<object>({ id: 'c1', title: 'Cart' }), app: AppView = view) {
  const api = { app: vi.fn(() => Promise.resolve(app)), send: vi.fn(send), sendMarkup: vi.fn(send) };
  const sight = { publish: vi.fn() };
  const shown = signal<Shown | null>(null);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: Api, useValue: api },
      { provide: Live, useValue: { apps: signal(new Map()), shown } },
      { provide: Workspace, useValue: { project: () => ({ id: 'p1', name: 'Shop', path: '/p/shop' }), chat: () => chat(), sending: vi.fn() } },
      { provide: Sight, useValue: sight },
      { provide: Layout, useValue: { wide: signal(true), desktop: signal(true), full: signal(null), bare: signal(false) } },
    ],
  });
  TestBed.overrideComponent(AppPage, { set: { imports: [NgTemplateOutlet, Icon, MenuTrigger, ...drawn], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const fixture = TestBed.createComponent(AppPage);
  fixture.componentRef.setInput('projectId', 'p1');
  fixture.componentRef.setInput('chatId', 'c1');
  const host = TestBed.createComponent(ContextMenuHost);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element, host.nativeElement as HTMLElement);
  await fixture.whenStable();
  shown.set({ projectPath: '/p/shop', surface: 'app', show: shownNow });
  await fixture.whenStable();

  const stable = async () => {
    await fixture.whenStable();
    await host.whenStable();
  };
  const box = () => (host.nativeElement as HTMLElement).querySelector<HTMLElement>('.context-menu');
  const items = () => Array.from(box()?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  const labels = () => items().map((item) => item.querySelector('.label')?.textContent);
  const rightClick = async (target: Element) => {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
    await stable();
  };
  const choose = async (label: string) => {
    items()
      .find((item) => item.querySelector('.label')?.textContent === label)!
      .click();
    await stable();
  };
  const card = () => element.querySelector<HTMLElement>('.pointer')!;
  const option = (index: number) => element.querySelectorAll<HTMLButtonElement>('.options .seg button')[index]!;
  return { fixture, api, sight, page: fixture.componentInstance, rightClick, choose, labels, items, card, option, stable };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('what Claude showed on the app', () => {
  it('has a menu to like it, dislike it or comment on it, and the same for the option tried', async () => {
    const { rightClick, labels, card } = await mount();
    expect(card().textContent).toContain('The button moves');
    await rightClick(card().querySelector('.pointer-note')!);
    expect(labels()).toEqual(['Like', 'Dislike', 'Comment…', 'Like option A', 'Dislike option A', 'Comment on option A…', 'Clear']);
  });

  it('tells the workflow’s chat of a like at once, says so on the card, and does not tell it twice', async () => {
    const { rightClick, choose, items, card, api } = await mount();
    await rightClick(card());
    await choose('Like');
    expect(api.send).toHaveBeenCalledExactlyOnceWith('c1', 'I like what you showed on the app (“The button moves”, button.pay).');
    expect(card().querySelector('.pointer-from')?.textContent?.replace(/\s+/g, ' ')).toContain('You liked it');
    expect(card().querySelector('.reacted.like')).not.toBeNull();

    await rightClick(card());
    expect(items()[0]?.getAttribute('aria-checked')).toBe('true');
    await choose('Like');
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('gives each option a menu of its own, and marks the option the person disliked', async () => {
    const { rightClick, choose, labels, option, api } = await mount();
    await rightClick(option(1));
    expect(labels()).toEqual(['Like option B', 'Dislike option B', 'Comment on option B…', 'Build option B']);
    await choose('Dislike option B');
    expect(api.send).toHaveBeenCalledExactlyOnceWith('c1', 'I don’t like option B (“Wide”) of what you showed on the app.');
    expect(option(1).querySelector('.reacted.dislike')).not.toBeNull();
    expect(option(1).textContent).toContain('you disliked it');
    expect(option(0).querySelector('.reacted')).toBeNull();
  });

  it('says on the card when a like did not reach Claude, and takes it back', async () => {
    const { rightClick, choose, card } = await mount(() => Promise.reject(new Error('The hub could not be reached')));
    await rightClick(card());
    await choose('Like');
    expect(card().querySelector('.pointer-fault')?.textContent).toBe('The like did not reach Claude: The hub could not be reached');
    expect(card().querySelector('.reacted')).toBeNull();
  });

  it('puts what a comment is about into the box of the workflow’s chat', async () => {
    const { rightClick, choose, card, option, page, api } = await mount();
    const draft = vi.spyOn(page as unknown as { draft: (text: string) => void }, 'draft').mockImplementation(() => undefined);
    await rightClick(card());
    await choose('Comment…');
    expect(draft).toHaveBeenLastCalledWith('About what you showed on the app (“The button moves”, button.pay):', 'c1');
    await rightClick(option(1));
    await choose('Comment on option B…');
    expect(draft).toHaveBeenLastCalledWith('About option B (“Wide”) of what you showed on the app:', 'c1');
    expect(api.send).not.toHaveBeenCalled();
  });
});

const mark: Mark = {
  id: 'm1',
  n: 1,
  kind: 'element',
  note: 'full width',
  targets: [
    {
      tag: 'button',
      id: null,
      classes: ['pay'],
      text: 'Pay now',
      selector: 'button.pay',
      box: { x: 0, y: 0, width: 200, height: 40 },
      viewport: { width: 1280, height: 800 },
      styles: { display: 'block' },
      parent: {},
      html: '<button class="pay">Pay now</button>',
      components: [],
    },
  ],
  changes: { text: null, style: {}, move: null },
  anchor: 'button.pay',
  points: [200, 0],
  box: null,
  shape: null,
  path: '/',
};

describe('the page in the frame', () => {
  it('is greeted again when it loads by itself, as after a change: what was on it is put on it again', async () => {
    const { page } = await mount();
    const inner = page as unknown as { greet: () => void; post: (message: { kind: string }) => void; ready: { (): boolean; set: (on: boolean) => void } };
    const post = vi.spyOn(inner, 'post').mockImplementation(() => undefined);
    inner.ready.set(true);
    inner.greet();
    expect(inner.ready()).toBe(false);
    expect(post).toHaveBeenLastCalledWith({ source: 'schematic', kind: 'hello' });
    page.ngOnDestroy();
  });
});

describe('Mark up on the app', () => {
  /** The workbench's frame is not drawn here: what the page asks of it is taken by a stand-in. */
  const benched = (page: AppPage) => {
    const bench = { show: vi.fn(), showSurface: vi.fn() };
    vi.spyOn(page as unknown as { bench: () => unknown }, 'bench').mockReturnValue(bench);
    return bench;
  };

  it("draws Claude's marks with its show, lettered in the card's words, and clears them with it", async () => {
    const { page, card } = await mount(undefined, { ...show, marks: [{ selector: 'button.pay', mark: null, note: 'Wider' }, { selector: null, mark: 2, note: 'Done' }] });
    const markup = (page as unknown as { markup: { claude: () => unknown[] } }).markup;
    expect(markup.claude().length).toBe(2);
    expect(card().querySelector('.pointer-what')?.textContent).toContain('2 marks');
    (page as unknown as { clearShown: () => void }).clearShown();
    expect(markup.claude()).toEqual([]);
  });

  it("sends the marks to the workflow's chat in one go: dimmed once sent, and Claude sees those not sent yet, briefly", async () => {
    const { page, api, sight, fixture } = await mount();
    const bench = benched(page);
    const markup = (page as unknown as { markup: { add: (mark: Mark) => void; drafts: () => Mark[]; sent: () => Mark[] } }).markup;
    markup.add(mark);
    await fixture.whenStable();
    const told = sight.publish.mock.lastCall?.[2] as { marks: Mark[] };
    expect(told.marks[0]?.note).toBe('full width');
    expect(told.marks[0]?.targets[0]).toMatchObject({ styles: {}, html: '' });

    await (page as unknown as { sendMarks: () => Promise<void> }).sendMarks();
    expect(api.sendMarkup).toHaveBeenCalledExactlyOnceWith('c1', { path: '/', title: '', frame: null, marks: [mark] }, 'c1');
    expect(markup.drafts()).toEqual([]);
    expect(markup.sent().map((one) => one.id)).toEqual(['m1']);
    expect(bench.show).toHaveBeenCalledWith('chat');
  });

  it('sends the person’s own screenshot with them where the browser takes no picture of the page', async () => {
    const { page, api } = await mount();
    const bench = benched(page);
    const markup = (page as unknown as { markup: Markup }).markup;
    expect((page as unknown as { canPicture: boolean }).canPicture).toBe(false);
    markup.add({ ...mark, kind: 'draw', shape: 'circle', note: '' });
    await markup.giveScreenshot(new File([new Uint8Array([1, 2, 3])], 'Screenshot.png', { type: 'image/png' }));
    await (page as unknown as { sendMarks: () => Promise<void> }).sendMarks();
    expect(api.sendMarkup).toHaveBeenCalledExactlyOnceWith('c1', expect.objectContaining({ screenshot: btoa('\x01\x02\x03') }), 'c1');
    expect((api.sendMarkup.mock.lastCall as unknown[] | undefined)?.[1]).not.toHaveProperty('picture');
    expect(markup.screenshot()).toBeNull();
    expect(bench.show).toHaveBeenCalledWith('chat');
  });

  it('keeps the marks and says why when they were not sent', async () => {
    const { page } = await mount(() => Promise.reject(new Error('The hub could not be reached')));
    const bench = benched(page);
    const markup = (page as unknown as { markup: { add: (mark: Mark) => void; drafts: () => Mark[]; fault: () => string } }).markup;
    markup.add(mark);
    await (page as unknown as { sendMarks: () => Promise<void> }).sendMarks();
    expect(markup.drafts().length).toBe(1);
    expect(markup.fault()).toBe('Not sent: The hub could not be reached');
    expect(bench.show).toHaveBeenCalledWith('marks');
  });
});

/** The workbench as the page asks it: which tab is open over the app, and no more. */
@Component({
  selector: 'app-workbench',
  template: '<ng-content select="[surfaceBar]" /><ng-content />',
  providers: [{ provide: Workbench, useExisting: forwardRef(() => BenchStub) }],
})
class BenchStub {
  readonly shown = signal<string | null>(null);
  readonly coverRight = signal(0);
  readonly show = vi.fn((tab: string) => this.shown.set(tab));
  readonly toggle = vi.fn((tab: string) => this.shown.set(this.shown() === tab ? null : tab));
  readonly showSurface = vi.fn();
}

describe('the app in full screen', () => {
  type Inner = {
    full: () => boolean;
    setFull: (on: boolean) => void;
    origin: () => string;
    bench: () => BenchStub;
    markup: Markup;
    apply: (show: AppShow) => void;
    sendMarks: () => Promise<void>;
    onMessage: (event: MessageEvent) => void;
    onKey: (event: KeyboardEvent) => void;
    frame: () => { nativeElement: HTMLIFrameElement } | undefined;
  };
  const runs = {
    ...view,
    error: null,
    servers: ['web'],
    run: { shown: 'web', slot: 4410, problems: [], servers: [{ name: 'web', cwd: '/w/c1', state: 'running', port: 5000, code: null, output: [] }] },
  } as unknown as AppView;
  const working = { id: 'c1', title: 'Cart', status: 'busy', asks: [], review: null, sides: [] };

  beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }));
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** The page with its pill and its app running, left in full screen before. */
  const fullScreen = async (send?: () => Promise<unknown>, chat = signal<object>({ ...working, status: 'idle' })) => {
    localStorage.setItem('ci.full.c1', '1');
    const mounted = await mount(send, show, [BenchStub, Pill], chat, runs);
    const inner = mounted.page as unknown as Inner;
    const frame = inner.frame()!.nativeElement;
    const told = async (data: object) => {
      inner.onMessage({ source: frame.contentWindow, origin: inner.origin(), data: { source: 'schematic', ...data } } as unknown as MessageEvent);
      await mounted.stable();
    };
    const element = mounted.fixture.nativeElement as HTMLElement;
    const pill = () => element.querySelector<HTMLElement>('app-pill');
    const button = (label: string) => [...(pill()?.querySelectorAll('button') ?? [])].find((one) => one.textContent?.replace(/\s+/g, ' ').trim() === label);
    return { ...mounted, inner, bench: inner.bench(), told, frame, element, pill, button };
  };

  it('opens as it was left on this device, leaves with ⌥F, and gives the window back as the page is left', async () => {
    const { inner, page, pill, stable } = await fullScreen();
    const layout = TestBed.inject(Layout);
    expect([inner.full(), layout.full()]).toEqual([true, 'c1']);
    expect(pill()).not.toBeNull();
    inner.onKey(new KeyboardEvent('keydown', { code: 'KeyF', key: 'ƒ', altKey: true }));
    await stable();
    expect([inner.full(), layout.full(), localStorage.getItem('ci.full.c1')]).toEqual([false, null, null]);
    expect(pill()).toBeNull();

    inner.setFull(true);
    expect(localStorage.getItem('ci.full.c1')).toBe('1');
    page.ngOnDestroy();
    expect(layout.full()).toBeNull();
    expect(localStorage.getItem('ci.full.c1')).toBe('1');
  });

  it('is not another workflow’s', async () => {
    localStorage.setItem('ci.full.c2', '1');
    const { page } = await mount(undefined, show, [BenchStub], undefined, runs);
    expect((page as unknown as Inner).full()).toBe(false);
  });

  it('says on the pill what Claude does, and that it finished until its chat is opened', async () => {
    const chat = signal<object>(working);
    const { button, stable, bench } = await fullScreen(undefined, chat);
    expect(button('Working')).toBeDefined();
    chat.set({ ...working, status: 'idle' });
    await stable();
    expect(button('Answered')).toBeDefined();
    button('Answered')!.click();
    await stable();
    expect(bench.toggle).toHaveBeenCalledExactlyOnceWith('chat');
    expect(button('Chat')).toBeDefined();
    chat.set({ ...working, status: 'busy', asks: ['k'] });
    await stable();
    expect(button('Needs you')).toBeDefined();
  });

  it('keeps the page clear: what is selected in Mark up offers its Properties, and what is sent opens no chat', async () => {
    const { inner, bench, told, button, stable, api } = await fullScreen();
    inner.markup.on.set(true);
    await told({ kind: 'picked', selection: mark.targets, design: {} });
    expect(bench.show).not.toHaveBeenCalled();
    button('Properties')!.click();
    await stable();
    expect(bench.shown()).toBe('element');
    inner.markup.add(mark);
    await inner.sendMarks();
    expect(api.sendMarkup).toHaveBeenCalledTimes(1);
    expect(bench.show).not.toHaveBeenCalled();
  });

  it('opens Marks where the marks were not sent, which says why', async () => {
    const { inner, bench } = await fullScreen(() => Promise.reject(new Error('The hub could not be reached')));
    inner.markup.add(mark);
    await inner.sendMarks();
    expect(bench.show).toHaveBeenCalledExactlyOnceWith('marks');
  });

  it('holds what Claude shows in the pill, marked until it is looked at, and never over the app by itself', async () => {
    const { inner, card, button, pill, stable } = await fullScreen();
    expect(card()).toBeNull();
    expect(pill()!.querySelector('.unseen')).not.toBeNull();
    button('2 options')!.click();
    await stable();
    expect(card().textContent).toContain('The button moves');
    expect(pill()!.querySelector('.unseen')).toBeNull();
    button('2 options')!.click();
    inner.apply({ ...show, options: [], at: 8 });
    await stable();
    expect(card()).toBeNull();
    expect(button('Claude’s note')!.querySelector('.unseen')).not.toBeNull();
  });

  it('answers the ⌥ keys the app’s page passes on as if they were pressed here, and no others', async () => {
    const { told } = await fullScreen();
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(`${event.altKey ? '⌥' : ''}${event.code}`);
    document.addEventListener('keydown', listen);
    await told({ kind: 'chord', code: 'BracketRight' });
    await told({ kind: 'chord', code: 'KeyB' });
    document.removeEventListener('keydown', listen);
    expect(heard).toEqual(['⌥BracketRight']);
  });

  it('gives the app the keyboard back as the dock slides away', async () => {
    const { bench, frame, stable } = await fullScreen();
    const focus = vi.spyOn(frame, 'focus');
    bench.shown.set('chat');
    await stable();
    expect(focus).not.toHaveBeenCalled();
    bench.shown.set(null);
    await stable();
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
