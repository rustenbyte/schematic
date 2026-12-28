import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat, type ChatEvent } from '../api';
import { ContextMenu } from '../context-menu';
import { Layout } from '../layout';
import { Live } from '../live';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';
import { ChatPage } from './chat';

/** As a page has it: in its own element, by which a chat knows a press within it from one in a chat beside it. */
@Component({ selector: 'app-host', imports: [ChatPage], template: '<app-chat [chatId]="id()" [embedded]="true" />' })
class Host {
  readonly id = input.required<string>();
}

let seq = 0;
const event = (type: string, data: Record<string, unknown>): ChatEvent => ({ seq: ++seq, chatId: 'c1', at: 0, type, data });
const said = (text: string) => event('prompt', { text, origin: { kind: 'composer' } });
const ended = (row: string) => event('turn.end', { turnId: row, reason: 'end_turn', durationMs: 1000, row });
const asked = (askId: string) => event('permission.ask', { askId, tool: 'Bash', input: { command: 'ls' }, canAlways: false });

const chat = (id: string, changes: Partial<Chat> = {}) =>
  ({ id, projectId: 'p1', projectPath: '/w', workdir: '/w', title: id, launched: true, archived: false, status: 'idle', queue: [], asks: [], lastText: '', updatedAt: 0, parent: null, sides: [], ...changes }) as unknown as Chat;

const chats = signal<ReadonlyMap<string, Chat>>(new Map());
const api = { chat: vi.fn(), events: vi.fn(), commands: vi.fn(), answer: vi.fn(), branchOff: vi.fn() };
const live = { chats, open: vi.fn(), leave: vi.fn(), remember: vi.fn(), connected: signal(true), limits: signal(null), gone: signal(new Set()), apps: signal(new Map()) };

let events: Record<string, ChatEvent[]>;
beforeEach(() => {
  events = {};
  localStorage.clear();
  for (const call of Object.values(api)) call.mockReset();
  api.chat.mockImplementation(async (id: string) => chats().get(id));
  api.events.mockImplementation(async (id: string) => events[id] ?? []);
  api.commands.mockResolvedValue([]);
  api.answer.mockResolvedValue({});
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: Api, useValue: api },
      { provide: Live, useValue: live },
      { provide: Layout, useValue: { wide: signal(true), desktop: signal(true), folded: signal(false) } },
      { provide: Workspace, useValue: { chat: (id: string) => chats().get(id), projects: signal([]), project: () => undefined, chats: signal([]), sending: () => undefined } },
    ],
  });
});
afterEach(() => TestBed.resetTestingModule());

async function open(id: string) {
  const fixture = TestBed.createComponent(Host);
  fixture.componentRef.setInput('id', id);
  document.body.append(fixture.nativeElement as HTMLElement);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  return { fixture, element: fixture.nativeElement as HTMLElement, settle };
}

const press = (init: KeyboardEventInit) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('a chat’s turns', () => {
  it('offer a side chat where each ended, and moving out what followed', async () => {
    chats.set(new Map([['c1', chat('c1')]]));
    const first = [said('one'), ended('r1')];
    events['c1'] = [...first, said('two'), ended('r2')];
    api.branchOff.mockResolvedValue(chat('s1', { parent: 'c1' }));
    const { element, settle } = await open('c1');
    const buttons = element.querySelectorAll<HTMLButtonElement>('.turn-more');
    expect(buttons.length).toBe(2);
    const items = () => TestBed.inject(ContextMenu).shown()?.items.flatMap((item) => (item === 'separator' ? [] : [item])) ?? [];
    buttons[1]!.click();
    expect(items().map((item) => [item.label, item.disabled ?? false])).toEqual([
      ['Branch off here', false],
      ['Move what follows to a side chat', true],
    ]);
    buttons[0]!.click();
    expect(items()[1]?.disabled).toBe(false);
    items()[1]!.run();
    await settle();
    expect(api.branchOff).toHaveBeenLastCalledWith('c1', { turn: first[1]!.seq, move: true });
    press({ code: 'KeyB', key: '∫', altKey: true });
    await settle();
    expect(api.branchOff).toHaveBeenLastCalledWith('c1', {});
  });

  it('are branched off by a right-click on a message or an answer, and the browser keeps its menu for the rest', async () => {
    chats.set(new Map([['c1', chat('c1')], ['s1', chat('s1', { parent: 'c1' })]]));
    // From before side chats: no row was told.
    const end = event('turn.end', { turnId: 't1', reason: 'end_turn', durationMs: 1000 });
    const text = (id: string, words: string) => event('text', { turnId: id, step: 0, index: 0, text: words });
    const first = [said('one'), text('t1', 'See [the docs](https://example.com).')];
    events['c1'] = [...first, { ...end, seq: ++seq }, said('my cat'), text('t2', 'Nice.'), ended('r2')];
    events['s1'] = [said('aside'), ended('r3')];
    api.branchOff.mockResolvedValue(chat('s2', { parent: 'c1' }));
    const { element, settle } = await open('c1');
    const menu = TestBed.inject(ContextMenu);
    const click = (target: Element, init: MouseEventInit = {}, pointerType = 'mouse') => {
      menu.close();
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }));
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event.defaultPrevented ? (menu.shown()?.items.flatMap((item) => (item === 'separator' ? [] : [item])) ?? []) : null;
    };
    const [one, cat] = Array.from(element.querySelectorAll('.bubble')) as [Element, Element];
    const [docs, nice] = Array.from(element.querySelectorAll('.answer')) as [Element, Element];
    expect(click(cat)?.map((item) => item.label)).toEqual(['Branch off before this message', 'Move this and what follows to a side chat', 'Copy message']);
    menu.shown()!.items.flatMap((item) => (item === 'separator' ? [] : [item]))[1]!.run();
    await settle();
    expect(api.branchOff).toHaveBeenLastCalledWith('c1', { turn: events['c1']![2]!.seq, move: true });
    expect(click(one)?.map((item) => item.label)).toEqual(['Branch off after this answer', 'Move what follows to a side chat', 'Copy message']);
    expect(click(nice)?.map((item) => [item.label, item.disabled ?? false])).toEqual([['Branch off after this answer', false], ['Move what follows to a side chat', true], ['Copy answer', false]]);
    expect(click(docs)?.length).toBe(3);
    expect(click(docs.querySelector('a')!)).toBeNull();
    expect(click(cat, { shiftKey: true })).toBeNull();
    expect(click(cat, {}, 'touch')).toBeNull();
    getSelection()!.selectAllChildren(nice);
    expect(click(nice)).toBeNull();
    getSelection()!.removeAllRanges();
    expect(click((await open('s1')).element.querySelector('.bubble')!)).toBeNull();
  });

  it('show the side chats that branched off them, while those are there; a side chat offers none of its own', async () => {
    const side = { id: 's1', title: 'Which store?', status: 'busy', closed: false, waiting: false, asking: null, lastText: '', createdAt: 0, updatedAt: 0 } as const;
    // One archived is not shown where it branched off, but still where what was said here is in it.
    const done = { ...side, status: 'stopped', closed: true } as const;
    chats.set(new Map([['c1', chat('c1', { sides: [side, { ...done, id: 's2', title: 'Aside' }, { ...done, id: 's3', title: 'My cat' }] })], ['s1', chat('s1', { parent: 'c1' })]]));
    const one = said('one');
    const end = ended('r1');
    events['c1'] = [one, end, event('side', { side: 's1', turn: end.seq, how: 'branched' }), event('side', { side: 'gone', turn: end.seq, how: 'branched' }), event('side', { side: 's2', turn: end.seq, how: 'branched' }), event('side', { side: 's3', turn: end.seq, how: 'moved', turns: 2 })];
    events['s1'] = [said('and this?'), ended('r9')];
    const { element } = await open('c1');
    expect([...element.querySelectorAll('.mark')].map((mark) => mark.textContent?.trim().replace(/\s+/g, ' '))).toEqual(['Side chat Which store? Working', '2 turns moved to the side chat My cat Archived']);
    expect((await open('s1')).element.querySelector('.turn-more')).toBeNull();
  });
});

describe('two chats in sight', () => {
  it('give the keys to the one touched last: Y answers in that one only', async () => {
    chats.set(new Map([['c1', chat('c1', { asks: ['k1'] })], ['s1', chat('s1', { parent: 'c1', asks: ['k2'] })]]));
    events['c1'] = [said('one'), asked('k1')];
    events['s1'] = [said('two'), asked('k2')];
    const views = { c1: await open('c1'), s1: await open('s1') };
    for (const id of ['c1', 's1'] as const) {
      views[id].element.querySelector('.bubble')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await views[id].settle();
      expect(TestBed.inject(SideChats).holder()).toBe(id);
      press({ key: 'y' });
      await views[id].settle();
    }
    expect(api.answer.mock.calls.map((call) => call.slice(0, 2))).toEqual([['c1', 'k1'], ['s1', 'k2']]);
  });
});
