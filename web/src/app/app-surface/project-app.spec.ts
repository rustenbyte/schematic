import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, CUSTOM_ELEMENTS_SCHEMA, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mark } from '../../overlay/overlay';
import { Api, type AppShow, type AppView, type Chat, type InApp, type Shown, type TogetherView } from '../api';
import { MenuTrigger } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Shows } from '../map/shows';
import { ProjectBranches } from '../workbench/branches';
import { DockedChat } from '../workbench/docked-chat';
import { Sight } from '../workbench/sight';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';
import { AppPage } from './app-page';
import { Beside } from './beside';
import type { Markup } from './marks';
import { MarksList } from './marks-list';
import { byRecipient, recipientOf, recipients } from './recipients';
import { insteadOf, memberWords, Together } from './together';

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

const mark = (given: Partial<Mark> = {}): Mark => ({
  id: 'm1',
  n: 1,
  kind: 'area',
  note: 'rounder',
  targets: [],
  changes: { text: null, style: {}, move: null },
  anchor: 'a',
  points: [0, 0],
  box: null,
  shape: null,
  path: '/',
  ...given,
});

const member = (chatId: string, given: Partial<InApp> = {}): InApp => ({ chatId, state: 'in', chosen: true, base: 'main', files: [], with: null, ...given });

describe('who a mark is for', () => {
  const cart = { id: 'c1', title: 'Cart' };

  it('is a workflow in the app or a new one, and marks given to a new one bring another', () => {
    expect(recipients([cart], []).map((one) => [one.id, one.label])).toEqual([['c1', 'Cart'], ['new:1', 'A new workflow']]);
    expect(recipients([cart], [mark({ to: 'new:1' })]).map((one) => one.id)).toEqual(['c1', 'new:1', 'new:2']);
    expect(recipients([], [mark({ to: 'new:3' })]).map((one) => one.id)).toEqual(['new:1', 'new:2', 'new:3', 'new:4']);
  });

  it('is the usual one where it does not say, or where its workflow left the app', () => {
    const all = recipients([cart], []);
    expect(recipientOf(mark({ to: 'c1' }), all, 'new:1')).toBe('c1');
    expect(recipientOf(mark({ to: 'gone' }), all, 'c1')).toBe('c1');
    expect(recipientOf(mark(), all, 'c1')).toBe('c1');
  });

  it('makes one message each, in the order of the marks', () => {
    const marks = [mark({ id: 'a', to: 'c2' }), mark({ id: 'b', to: 'c1' }), mark({ id: 'c', to: 'c2' })];
    expect(byRecipient(marks, (one) => one.to ?? '').map((group) => [group.to, group.marks.map((one) => one.id)])).toEqual([['c2', ['a', 'c']], ['c1', ['b']]]);
  });
});

describe('how a workflow is in the app', () => {
  const title = () => 'Cart';

  it('is said in words, with what it conflicts with and where', () => {
    expect(memberWords(member('c1'), 'main', title)).toBe('In the app');
    expect(memberWords(member('c1', { state: 'conflicts', files: ['src/cart.ts'], with: 'c2' }), 'main', title)).toBe('Conflicts with “Cart” in cart.ts: left out');
    expect(memberWords(member('c1', { state: 'conflicts', files: ['a.ts', 'b.ts', 'c.ts'] }), 'main', title)).toBe('Conflicts with main in a.ts and 2 more: left out');
    expect(memberWords(member('c1', { state: 'conflicts', files: ['a.ts'], several: true }), 'main', title)).toBe('Conflicts with the others together in a.ts: left out');
    expect(memberWords(member('c1', { state: 'elsewhere', chosen: false, base: 'release/2.0.0' }), 'main', title)).toBe('Builds on release/2.0.0, the app is on main');
  });

  it('goes in the place of the one it conflicts with, which gives way', () => {
    expect(insteadOf(['c1', 'c2', 'c3'], 'c3', 'c2')).toEqual(['c1', 'c3', 'c2']);
    expect(insteadOf(['c1', 'c2'], 'c2', 'c1')).toEqual(['c2', 'c1']);
  });
});

/** The chat docked beside the app, stood in for: which one is open, and the words put into its box. */
const drafted: [string | null, string][] = [];
@Component({ selector: 'app-docked-chat', template: 'chat of {{ chatId() }}', changeDetection: ChangeDetectionStrategy.OnPush })
class DockedStub {
  readonly projectId = input<string>();
  readonly chatId = input<string | null>(null);
  readonly view = input<string>();
  readonly selection = input<string | null>(null);
  readonly intro = input<unknown>();
  readonly ask = output<void>();
  draft(text: string): void {
    drafted.push([this.chatId(), text]);
  }
  wantsKey(): boolean {
    return false;
  }
}

/** The workbench's frame, stood in for: every dock tab's body is left out but the one the tests look at. */
const chat = (id: string, title: string, given: Partial<Chat> = {}): Chat => ({ id, title, projectId: 'p1', status: 'idle', asks: [], review: null, branch: `chat/${id}`, ...given }) as unknown as Chat;

/** A hub with one project's app: what is chosen is in it, as the real one answers. */
function world(members: InApp[], chats: Chat[], sendMarkup: (chatId: string) => Promise<unknown> = () => Promise.resolve({})) {
  drafted.length = 0;
  let together: TogetherView = { base: 'main', remote: 'origin', members };
  const known = signal(new Map(chats.map((one) => [one.id, one])));
  const app = (): AppView => ({ chatId: null, workdir: '/w/project-app', servers: [], error: 'No launch file', print: null, unconfirmed: null, run: null, together });
  let made = 0;
  const api = {
    app: vi.fn(async () => app()),
    send: vi.fn(async () => ({})),
    sendMarkup: vi.fn((chatId: string, _: unknown) => sendMarkup(chatId)),
    setAppWorkflows: vi.fn(async (_: string, change: { base?: string; workflows?: readonly string[] }) => {
      const chosen = change.workflows ?? together.members.filter((one) => one.chosen).map((one) => one.chatId);
      const all = [...known().keys()];
      together = {
        ...together,
        base: change.base ?? together.base,
        members: [
          ...chosen.map((id) => together.members.find((one) => one.chatId === id && one.chosen) ?? member(id)),
          ...all.filter((id) => !chosen.includes(id)).map((id) => member(id, { state: 'out', chosen: false })),
        ],
      };
      return app();
    }),
  };
  const live = { apps: signal<ReadonlyMap<string, AppView>>(new Map()), shown: signal<Shown | null>(null) };
  const workspace = {
    project: () => ({ id: 'p1', name: 'Shop', path: '/p/shop' }),
    chat: (id: string) => known().get(id),
    sending: vi.fn(),
    left: vi.fn(),
    starting: signal(null),
    startError: signal(''),
    newChat: vi.fn(async (_project: string, _draft: string, _open: boolean, _settled?: { base?: string; auto?: boolean }) => {
      const one = chat(`n${++made}`, '');
      known.update((all) => new Map(all).set(one.id, one));
      return one;
    }),
  };
  const sight = { publish: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: Api, useValue: api },
      { provide: Live, useValue: live },
      { provide: Workspace, useValue: workspace },
      { provide: Sight, useValue: sight },
      { provide: Layout, useValue: { wide: signal(true), desktop: signal(true), full: signal(null), bare: signal(false) } },
    ],
  });
  TestBed.overrideComponent(Beside, { set: { imports: [Icon, DockedStub], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  return { api, live, workspace, sight, app };
}

describe('the Workflows tab', () => {
  async function mount(members: InApp[], chats: Chat[], offers: ReadonlyMap<string, AppShow> = new Map()) {
    const hub = world(members, chats);
    hub.live.apps.set(new Map([['/p/shop', hub.app()]]));
    const fixture = TestBed.createComponent(Beside);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('intro', { icon: 'monitor', title: '', text: '' });
    fixture.componentRef.setInput('offers', offers);
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    await fixture.whenStable();
    const text = (selector: string) => [...element.querySelectorAll(selector)].map((one) => one.textContent?.replace(/\s+/g, ' ').trim());
    const press = async (label: string) => {
      [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click();
      await fixture.whenStable();
    };
    return { ...hub, fixture, element, text, press };
  }

  it('switches between the chats of the workflows in the app, and says which needs you and which is left out', async () => {
    const { fixture, element, text } = await mount(
      [member('c1'), member('c2', { state: 'conflicts', files: ['cart.ts'], with: 'c1' }), member('c3', { state: 'out', chosen: false })],
      [chat('c1', 'Cart', { asks: ['k'] as never }), chat('c2', 'Checkout'), chat('c3', 'Search')],
    );
    expect(text('.chat')).toEqual(['Cart Needs you', 'Checkout left out']);
    expect(text('app-docked-chat')).toEqual(['chat of c1']);
    (element.querySelectorAll('.chat')[1] as HTMLElement).click();
    await fixture.whenStable();
    expect(text('app-docked-chat')).toEqual(['chat of c2']);
    // Round and round with J and K.
    fixture.componentInstance.step(1);
    expect(TestBed.inject(Together).beside('p1')).toBe('c1');
    fixture.componentInstance.step(-1);
    expect(TestBed.inject(Together).beside('p1')).toBe('c2');
  });

  it("lists the project's workflows under All, to put in or leave out, and puts one in the place of another", async () => {
    const { fixture, element, text, press, api } = await mount(
      [member('c1'), member('c2', { state: 'conflicts', files: ['src/cart.ts'], with: 'c1' }), member('c3', { state: 'out', chosen: false })],
      [chat('c1', 'Cart'), chat('c2', 'Checkout'), chat('c3', 'Search')],
    );
    await press('All');
    expect(text('.how')).toEqual(['In the app', 'Conflicts with “Cart” in cart.ts: left out', 'Not in the app']);
    await press('Show this one instead');
    expect(api.setAppWorkflows).toHaveBeenLastCalledWith('p1', { workflows: ['c2', 'c1'] });
    (element.querySelectorAll('.list input')[2] as HTMLInputElement).click();
    await fixture.whenStable();
    expect(api.setAppWorkflows).toHaveBeenLastCalledWith('p1', { workflows: ['c2', 'c1', 'c3'] });
    (element.querySelectorAll('.list input')[0] as HTMLInputElement).click();
    await fixture.whenStable();
    expect(api.setAppWorkflows).toHaveBeenLastCalledWith('p1', { workflows: ['c1', 'c3'] });
  });

  it("starts with the list where none is in it, and New workflow makes one on the app's branch and opens its chat", async () => {
    const { text, press, workspace, api } = await mount([member('c1', { state: 'out', chosen: false })], [chat('c1', 'Cart')]);
    expect(text('.strip')).toEqual([]);
    expect(text('.how')).toEqual(['Not in the app']);
    await press('New workflow');
    expect(workspace.newChat).toHaveBeenCalledWith('p1', '', false, { base: 'main', auto: true });
    expect(api.setAppWorkflows).toHaveBeenLastCalledWith('p1', { workflows: ['n1'] });
    expect(text('app-docked-chat')).toEqual(['chat of n1']);
  });
});

describe("the project's own app", () => {
  const show = (chatId: string, given: Partial<AppShow> = {}): AppShow => ({ chatId, shared: true, path: null, selector: null, note: 'Look', options: [], at: 7, ...given });
  type Inner = {
    markup: Markup;
    shown: () => AppShow | null;
    offers: () => ReadonlyMap<string, AppShow>;
    takeOffer: (chatId: string) => void;
    sendMarks: () => Promise<void>;
    onKey: (event: KeyboardEvent) => void;
    draft: (text: string, chatId?: string) => void;
  };

  async function mount(members: InApp[], chats: Chat[], sendMarkup?: (chatId: string) => Promise<unknown>) {
    const hub = world(members, chats, sendMarkup);
    TestBed.overrideComponent(AppPage, { set: { imports: [NgTemplateOutlet, Icon, MenuTrigger], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    const fixture = TestBed.createComponent(AppPage);
    fixture.componentRef.setInput('projectId', 'p1');
    const page = fixture.componentInstance as unknown as Inner;
    const bench = { show: vi.fn(), showSurface: vi.fn() };
    vi.spyOn(page as unknown as { bench: () => unknown }, 'bench').mockReturnValue(bench);
    document.body.append(fixture.nativeElement as HTMLElement);
    await fixture.whenStable();
    const told = async (one: AppShow) => {
      hub.live.shown.set({ projectPath: '/p/shop', surface: 'app', show: one });
      await fixture.whenStable();
    };
    return { ...hub, fixture, page, bench, told, together: TestBed.inject(Together), seen: () => hub.sight.publish.mock.lastCall?.[2] as { chatId: null; beside: string; marks: Mark[] } };
  }
  const both = [member('c1'), member('c2')];
  const two = [chat('c1', 'Cart'), chat('c2', 'Checkout')];

  it('lets only the workflow whose chat is open show in place; what another shows waits to be asked for', async () => {
    const { page, told, together, bench } = await mount(both, two);
    await told(show('c1', { note: 'The cart' }));
    expect(page.shown()?.note).toBe('The cart');
    await told(show('c2', { note: 'The checkout' }));
    expect(page.shown()?.note).toBe('The cart');
    expect([...page.offers().keys()]).toEqual(['c2']);
    // What a workflow showed on its own app is not for here.
    await told({ ...show('c1', { note: 'Elsewhere' }), shared: undefined });
    expect(page.shown()?.note).toBe('The cart');

    page.takeOffer('c2');
    expect(page.shown()?.note).toBe('The checkout');
    expect(together.beside('p1')).toBe('c2');
    expect(page.offers().size).toBe(0);
    expect(bench.showSurface).toHaveBeenCalled();
  });

  it('goes to another branch from its toolbar, where the picker says how many workflows build on each', async () => {
    const { fixture, api } = await mount([member('c1'), member('c2', { state: 'elsewhere', base: 'release/2.0' }), member('c3', { state: 'folder', chosen: false })], two);
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.on-branch')!;
    expect(button.textContent?.trim()).toBe('main');
    button.click();
    const picking = TestBed.inject(ProjectBranches).picking()!;
    expect([picking.projectId, picking.app?.remote, picking.app?.base, [...picking.app!.workflows]]).toEqual(['p1', 'origin', 'main', [['main', 1], ['release/2.0', 1]]]);
    picking.app!.choose('release/3.0');
    fixture.detectChanges();
    expect(button.getAttribute('aria-busy')).toBe('true');
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(button.getAttribute('aria-busy')).toBe('false');
    });
    expect(button.textContent?.trim()).toBe('release/3.0');
    expect(api.setAppWorkflows).toHaveBeenCalledExactlyOnceWith('p1', { base: 'release/3.0' });
  });

  it("shows again what a card in a workflow's chat asks for, with that chat beside it", async () => {
    const { page, fixture, together } = await mount(both, two);
    TestBed.inject(Shows).askApp(show('c2', { note: 'Again' }));
    await fixture.whenStable();
    expect(page.shown()?.note).toBe('Again');
    expect(together.beside('p1')).toBe('c2');
  });

  it('gives a mark to the workflow whose chat was open as it was made, and tells the hub whose each is', async () => {
    const { page, fixture, together, seen } = await mount(both, two);
    page.markup.add(mark({ id: 'a' }));
    together.open('p1', 'c2');
    page.markup.add(mark({ id: 'b' }));
    page.markup.add(mark({ id: 'c', to: 'c1' }));
    await fixture.whenStable();
    expect(page.markup.drafts().map((one) => one.to)).toEqual(['c1', 'c2', 'c1']);
    await vi.waitFor(() => expect(seen().beside).toBe('c2'));
    expect(seen().chatId).toBeNull();
    expect(seen().marks.map((one) => one.to)).toEqual(['c1', 'c2', 'c1']);
    expect(together.inSight()).toBe('c2');
    fixture.destroy();
    expect(together.inSight()).toBeNull();
  });

  it('sends a workflow’s marks to the side chat docked in its main chat’s place', async () => {
    const side = { id: 's9', title: 'Aside', status: 'idle', closed: false, waiting: false, asking: null, lastText: '', createdAt: 0, updatedAt: 0 } as const;
    const { page, api } = await mount(both, [two[0]!, { ...two[1]!, sides: [side] }]);
    TestBed.inject(SideChats).dock('c2', 's9');
    page.markup.add(mark({ id: 'a' }));
    page.markup.add(mark({ id: 'b', to: 'c2' }));
    await page.sendMarks();
    expect((api.sendMarkup.mock.calls as unknown as [string, unknown, string][]).map(([to, , into]) => [to, into])).toEqual([['c1', 'c1'], ['c2', 's9']]);
  });

  it('sends each its own marks at once, those for a new workflow starting it on the app’s branch', async () => {
    const { page, api, workspace, together, bench } = await mount(both, two);
    page.markup.add(mark({ id: 'a' }));
    page.markup.add(mark({ id: 'b', to: 'c2' }));
    page.markup.add(mark({ id: 'c', to: 'new:1' }));
    page.markup.add(mark({ id: 'd', to: 'new:2' }));
    page.markup.add(mark({ id: 'e', to: 'c2' }));
    await page.sendMarks();
    const calls = api.sendMarkup.mock.calls as unknown as [string, { marks: Mark[]; shared: boolean }][];
    expect(calls.map(([to, sent]) => [to, sent.marks.map((one) => one.id), sent.shared])).toEqual([
      ['c1', ['a'], true],
      ['c2', ['b', 'e'], true],
      ['n1', ['c'], true],
      ['n2', ['d'], true],
    ]);
    expect(calls[0]?.[1].marks[0]).not.toHaveProperty('to');
    // Each to its workflow's main chat, as no side chat is docked in its place.
    expect((calls as unknown as [string, unknown, string][]).map(([, , into]) => into)).toEqual(['c1', 'c2', 'n1', 'n2']);
    expect(workspace.newChat).toHaveBeenCalledWith('p1', '', false, { base: 'main', auto: true });
    expect(page.markup.drafts()).toEqual([]);
    expect(page.markup.sent().map((one) => one.to)).toEqual(['c1', 'c2', 'c2', 'n1', 'n2']);
    expect(together.chats('p1').map((one) => one.id)).toEqual(['c1', 'c2', 'n1', 'n2']);
    expect(together.beside('p1')).toBe('c1');
    expect(bench.show).toHaveBeenLastCalledWith('chat');
  });

  it('keeps the marks of a workflow that could not be reached, says which, and sends those again to the same one', async () => {
    let down = true;
    const { page, api, workspace, bench } = await mount(both, two, (chatId) => (down && chatId !== 'c1' ? Promise.reject(new Error('it is archived')) : Promise.resolve({})));
    page.markup.add(mark({ id: 'a' }));
    page.markup.add(mark({ id: 'b', to: 'c2' }));
    page.markup.add(mark({ id: 'c', to: 'new:1' }));
    await page.sendMarks();
    expect(page.markup.sent().map((one) => one.id)).toEqual(['a']);
    expect(page.markup.drafts().map((one) => [one.id, one.to])).toEqual([['b', 'c2'], ['c', 'n1']]);
    expect(page.markup.fault()).toBe('Not sent to “Checkout”: it is archived; a new workflow: it is archived');
    expect(bench.show).toHaveBeenLastCalledWith('marks');
    down = false;
    api.sendMarkup.mockClear();
    await page.sendMarks();
    expect(api.sendMarkup.mock.calls.map(([to]) => to)).toEqual(['c2', 'n1']);
    expect(workspace.newChat).toHaveBeenCalledTimes(1);
    expect(page.markup.fault()).toBe('');
  });

  it('starts a workflow with the question where none is in the app', async () => {
    const { page, workspace, fixture } = await mount([member('c1', { state: 'out', chosen: false })], [chat('c1', 'Cart')]);
    page.draft('About the button');
    await fixture.whenStable();
    expect(workspace.newChat).toHaveBeenCalledWith('p1', 'About the button', false, { base: 'main', auto: true });
    // Left again, it is the one looked at: those that were there already are not touched.
    fixture.destroy();
    expect(workspace.left.mock.calls).toEqual([['n1']]);
  });

  it('goes to the next and the previous chat with J and K, not while typing', async () => {
    const { page } = await mount(both, two);
    const step = vi.fn();
    (page as unknown as { beside: () => unknown }).beside = () => ({ step, docked: () => undefined });
    const press = (key: string, target: Element = document.body) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'target', { value: target });
      page.onKey(event);
    };
    press('j');
    press('k');
    press('j', document.createElement('textarea'));
    expect(step.mock.calls).toEqual([[1], [-1]]);
  });
});

describe('the Marks tab on an app of several workflows', () => {
  it('says who each mark is for, and gives it to another', async () => {
    const { Markup: Marks } = await import('./marks');
    const markup = new Marks(() => 'c1');
    markup.load('project.p1');
    markup.add(mark({ id: 'a' }));
    markup.add(mark({ id: 'b', to: 'c2' }));
    const fixture = TestBed.createComponent(MarksList);
    fixture.componentRef.setInput('markup', markup);
    fixture.componentRef.setInput('recipients', [{ id: 'c1', label: 'Cart' }, { id: 'c2', label: 'Checkout' }, { id: 'new:1', label: 'A new workflow' }]);
    fixture.componentRef.setInput('who', (one: Mark) => one.to ?? '');
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    await fixture.whenStable();
    const choices = () => [...element.querySelectorAll('select')];
    expect(choices().map((one) => one.value)).toEqual(['c1', 'c2']);
    expect(element.querySelector('.count')?.textContent).toBe('2 marks to send, to 2 workflows');
    choices()[0]!.value = 'c2';
    choices()[0]!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(markup.drafts().map((one) => one.to)).toEqual(['c2', 'c2']);
    expect(element.querySelector('.count')?.textContent).toBe('2 marks to send');
    markup.markSent(markup.drafts());
    await fixture.whenStable();
    expect(element.querySelector('.marks.sent')?.textContent).toContain('To “Checkout”');
  });
});
