import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat, type Side } from '../api';
import { ContextMenu } from '../context-menu';
import { Icon } from '../icon';
import { Live } from '../live';
import '../pages/chat';
import { SideChats } from '../side-chats';
import { ConclusionCard } from './conclusion-card';
import { ContextMeter } from './context-meter';
import { SideChatsPanel, SideChatView } from './side-chats';

@Component({ selector: 'app-chat', template: '{{ chatId() }}' })
class FakeChat {
  readonly chatId = input('');
  readonly embedded = input(false);
  readonly intro = input<unknown>(null);
  readonly boxed = input(true);
  readonly focused = input(true);
}

const side = (id: string, changes: Partial<Side> = {}): Side => ({
  id,
  title: `Side ${id}`,
  status: 'idle',
  closed: false,
  waiting: false,
  asking: null,
  lastText: 'Said.',
  createdAt: 0,
  updatedAt: 1,
  ...changes,
});
const workflow = (...sides: Side[]) => ({ id: 'c1', launched: true, archived: false, asks: [], sides }) as unknown as Chat;

const api = {
  conclusion: vi.fn(),
  closeSide: vi.fn(),
  branchOff: vi.fn(),
  chat: vi.fn(),
  start: vi.fn(),
};

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Api, useValue: api }] });
  TestBed.overrideComponent(SideChatView, { set: { imports: [FakeChat, ConclusionCard, ContextMeter, Icon] } });
});

async function panel(chat: Chat) {
  const fixture = TestBed.createComponent(SideChatsPanel);
  fixture.componentRef.setInput('chat', chat);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const texts = (selector: string) => [...element.querySelectorAll(selector)].map((found) => found.textContent?.trim().replace(/\s+/g, ' ') ?? '');
  const click = async (selector: string, label: string) => {
    [...element.querySelectorAll<HTMLElement>(selector)].find((found) => found.textContent?.includes(label))!.click();
    await fixture.whenStable();
  };
  return { fixture, element, texts, click };
}

describe('the side chats beside a main chat', () => {
  it('lists as many as are open, says which need the person, and folds those archived away', async () => {
    const { texts, click } = await panel(workflow(side('a', { closed: true, updatedAt: 9 }), side('b'), side('c', { waiting: true, updatedAt: 3 }), side('d', { status: 'busy', updatedAt: 2 })));
    expect(texts('.what')).toEqual(['Side c', 'Side d', 'Side b']);
    expect(texts('.end > :first-child')).toEqual(['Needs you', 'Working', 'Answered']);
    expect(texts('.fold')).toEqual(['Archived 1']);
    await click('.fold', 'Archived');
    expect(texts('.what')).toEqual(['Side c', 'Side d', 'Side b', 'Side a']);
    await click('.row', 'Side a');
    expect(texts('.head .state')).toEqual(['Archived']);
  });

  it('archives one from its row at once, and asks first where Claude is at work in it or waits', async () => {
    const chat = workflow(side('a'), side('b', { status: 'busy' }), side('c', { waiting: true }), side('d', { closed: true }));
    api.closeSide.mockResolvedValue(chat);
    api.start.mockResolvedValue({ id: 'd' });
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { element, click, fixture } = await panel(chat);
    const press = async (label: string) => {
      element.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
      await fixture.whenStable();
    };
    const sides = TestBed.inject(SideChats);
    // Another, docked beside a view, stays there.
    sides.dock('c1', 'b');
    await press('Archive Side a');
    expect(api.closeSide.mock.calls).toEqual([['a', '']]);
    expect(asked).not.toHaveBeenCalled();
    expect(sides.docked(chat)?.id).toBe('b');
    await press('Archive Side b');
    await press('Archive Side c');
    expect(asked.mock.calls.map(([text]) => text)).toEqual([
      'Archive "Side b"? Claude is still working in it, and stops. What was said stays.',
      'Archive "Side c"? It waits for your answer, and stops. What was said stays.',
    ]);
    expect(api.closeSide).toHaveBeenCalledTimes(1);
    asked.mockReturnValue(true);
    await press('Archive Side b');
    expect(api.closeSide).toHaveBeenLastCalledWith('b', '');
    expect(sides.docked(chat)).toBeNull();
    await click('.fold', 'Archived');
    await press('Restore Side d');
    expect(api.start).toHaveBeenCalledExactlyOnceWith('d');
    expect(sides.openBeside(chat)?.id).toBe('d');
    asked.mockRestore();
  });

  it('says why one could not be archived', async () => {
    api.closeSide.mockRejectedValue(new Error('The hub is away.'));
    const { element, fixture } = await panel(workflow(side('a')));
    const menu = TestBed.inject(ContextMenu);
    element.querySelector('.item')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const entries = menu.shown()!.items.flatMap((item) => (item === 'separator' ? [] : [item]));
    expect(entries.map((item) => item.label)).toEqual(['Open', 'Archive']);
    entries[1]!.run();
    await fixture.whenStable();
    expect(element.querySelector('[role=alert]')?.textContent).toContain('The hub is away.');
  });

  it('goes between several open ones by their tabs, and back to the list', async () => {
    const { element, texts, click } = await panel(workflow(side('a'), side('b', { waiting: true }), side('c', { closed: true })));
    await click('.row', 'Side a');
    expect(element.querySelector('app-chat')?.textContent).toBe('a');
    expect(texts('app-side-tabs button')).toEqual(['Side a', 'Side b']);
    expect(element.querySelectorAll('app-side-tabs .dot.waiting').length).toBe(1);
    await click('app-side-tabs button', 'Side b');
    expect(element.querySelector('app-chat')?.textContent).toBe('b');
    expect(TestBed.inject(SideChats).openBeside(workflow(side('b')))?.id).toBe('b');
    element.querySelector<HTMLElement>('[aria-label="All side chats"]')!.click();
    expect(TestBed.inject(SideChats).openBeside(workflow(side('b')))).toBeNull();
  });

  it('says how much of its own context window each has used, once its Claude did', async () => {
    const live = TestBed.inject(Live);
    const used = (id: string, percent: number) => ({ id, usage: { context: { tokens: percent * 2000, window: 200_000, percent } } }) as unknown as Chat;
    live.chats.set(new Map([['c1', used('c1', 71)], ['s1', used('s1', 12.4)], ['s2', { id: 's2' } as Chat]]));
    const { fixture, element, texts } = await panel(workflow(side('s1'), side('s2')));
    const sides = TestBed.inject(SideChats);
    sides.show('c1', 's1');
    await fixture.whenStable();
    expect(texts('.head [role=meter]')).toEqual(['12%']);
    expect(element.querySelector('.head [role=meter]')?.getAttribute('title')).toBe('Context: 24.8k of 200.0k tokens');
    live.chats.update((chats) => new Map(chats).set('s1', used('s1', 84)));
    await fixture.whenStable();
    expect(texts('.head [role=meter]')).toEqual(['84%']);
    expect(element.querySelector('.head .meter.hot')).not.toBeNull();
    sides.show('c1', 's2');
    await fixture.whenStable();
    expect(texts('.head [role=meter]')).toEqual([]);
  });

  it('has no tabs for a single one, and offers to branch off where there is none', async () => {
    const one = await panel(workflow(side('a')));
    await one.click('.row', 'Side a');
    expect(one.element.querySelector('app-side-tabs')).toBeNull();
    api.branchOff.mockResolvedValue({ id: 'n' });
    api.chat.mockResolvedValue({ ...workflow(side('n')), id: 'c2' });
    const none = await panel({ ...workflow(), id: 'c2' });
    await none.click('.btn.primary', 'Branch off from now');
    expect(api.branchOff).toHaveBeenCalledExactlyOnceWith('c2', {});
  });
});

describe('closing a side chat', () => {
  async function card(one = side('a')) {
    const fixture = TestBed.createComponent(ConclusionCard);
    fixture.componentRef.setInput('side', one);
    const ended: string[] = [];
    fixture.componentInstance.closed.subscribe(() => ended.push('closed'));
    fixture.componentInstance.kept.subscribe(() => ended.push('kept'));
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const area = element.querySelector('textarea')!;
    const type = async (text: string) => {
      area.value = text;
      area.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const button = (label: string) => [...element.querySelectorAll('button')].find((found) => found.textContent?.includes(label));
    return { fixture, element, area, type, button, ended };
  }

  it('drafts the conclusion, and brings back what the person made of it', async () => {
    api.conclusion.mockResolvedValue({ text: 'We take Postgres.', files: ['db.sql'] });
    api.closeSide.mockResolvedValue({ ...workflow(), id: 'c1' });
    const { fixture, element, area, type, ended } = await card();
    expect(area.value).toBe('We take Postgres.');
    expect(element.textContent).toContain('Named under it: db.sql');
    await type('We take SQLite. ');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await fixture.whenStable();
    expect(api.closeSide).toHaveBeenCalledExactlyOnceWith('a', 'We take SQLite.');
    expect(ended).toEqual(['closed']);
  });

  it('keeps what the person wrote while Claude drafts, and offers Claude’s', async () => {
    let drafted: (value: unknown) => void = () => undefined;
    api.conclusion.mockReturnValue(new Promise((resolve) => (drafted = resolve)));
    const { fixture, area, type, button } = await card();
    await type('My own.');
    drafted({ text: 'Claude’s.', files: [] });
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    expect(area.value).toBe('My own.');
    button('Use Claude')!.click();
    await fixture.whenStable();
    expect(area.value).toBe('Claude’s.');
  });

  it('goes on with Escape and comes back to the same words, until more is said in the side chat', async () => {
    api.conclusion.mockResolvedValue({ text: 'Drafted.', files: [] });
    const first = await card();
    await first.type('Half a thought');
    first.area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(first.ended).toEqual(['kept']);
    first.fixture.destroy();
    expect((await card()).area.value).toBe('Half a thought');
    expect((await card(side('a', { updatedAt: 2 }))).area.value).toBe('Drafted.');
  });

  it('says why Claude did not draft it, and closes without one', async () => {
    api.conclusion.mockRejectedValue(new Error('Claude could not draft it: write it yourself'));
    api.closeSide.mockResolvedValue({ ...workflow(), id: 'c1' });
    const { fixture, element, button } = await card();
    expect(element.textContent).toContain('write it yourself');
    expect(button('Bring back to main')!.disabled).toBe(true);
    button('Close without')!.click();
    await fixture.whenStable();
    expect(api.closeSide).toHaveBeenCalledExactlyOnceWith('a', '');
  });
});
