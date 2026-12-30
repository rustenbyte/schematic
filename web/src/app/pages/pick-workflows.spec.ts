import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat } from '../api';
import { archiveQuestion } from '../chat-actions';
import { Live } from '../live';
import { Workspace } from '../workspace';
import { OverviewPage } from './overview';
import { Picking } from './pick-workflows';

const chat = (id: string, changes: Partial<Chat> = {}): Chat => ({
  id,
  projectId: 'p1',
  projectPath: '/work/app',
  worktree: null,
  branch: null,
  base: null,
  baseChosen: true,
  workdir: '/work/app',
  workdirId: 'p1',
  title: `Work ${id}`,
  sessionId: 's',
  launched: true,
  model: null,
  effort: null,
  permissionMode: null,
  createdAt: 0,
  updatedAt: 0,
  lastText: '',
  archived: false,
  verbose: false,
  status: 'idle',
  queue: [],
  asks: [],
  ...changes,
});

const ids = (chats: readonly Chat[]) => chats.map((one) => one.id).join('');

afterEach(() => vi.unstubAllGlobals());

describe('picking workflows', () => {
  it('ticks one, and with Shift every one from the last to it', () => {
    const picking = new Picking(signal(['a', 'b', 'c', 'd', 'e'].map((id) => chat(id))));
    picking.start();
    picking.toggle('b');
    picking.toggle('d', true);
    expect(ids(picking.chosen())).toBe('bcd');
    // Back up from d, unticking.
    picking.toggle('c', true);
    expect(ids(picking.chosen())).toBe('b');
    picking.all();
    expect(ids(picking.chosen())).toBe('abcde');
    picking.stop();
    expect([picking.on(), picking.chosen().length]).toEqual([false, 0]);
  });

  it('keeps the rows where they are while it lasts, and lets go of what left the list', () => {
    const list = signal([chat('a'), chat('b'), chat('c')]);
    const picking = new Picking(list);
    picking.start();
    picking.toggle('a');
    picking.toggle('c');
    // c worked on and came first, d is new, a was archived elsewhere.
    list.set([chat('d'), chat('c'), chat('b')]);
    expect(ids(picking.rows())).toBe('bcd');
    expect(ids(picking.chosen())).toBe('c');
    picking.stop();
    expect(ids(picking.rows())).toBe('dcb');
  });
});

describe('what archiving asks', () => {
  it('names what is not done yet among several', () => {
    expect(archiveQuestion([chat('a')])).toBe('Archive "Work a"? Its claude session and its app stop; the history stays.');
    expect(archiveQuestion([chat('a'), chat('b')])).toBe('Archive 2 workflows? Their claude sessions and apps stop; the history stays.');
    const busy = ['c', 'd', 'e', 'f', 'g'].map((id) => chat(id, { status: 'busy' }));
    expect(archiveQuestion([chat('a', { review: { workId: 'w', title: 'Done', at: 1 } }), chat('b', { status: 'waiting' }), ...busy]).split('\n\n').slice(1)).toEqual([
      'With work you have not accepted: "Work a".',
      'Waiting for your answer: "Work b".',
      'Claude is still working in "Work c", "Work d", "Work e" and 2 more.',
    ]);
  });
});

describe('Select, in the phone’s Workflows', () => {
  async function mount(archiveMany: (ids: string[]) => Promise<unknown>, list = [chat('a'), chat('b'), chat('c')]) {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }));
    const chats = signal(list);
    const live = { remember: (gone: Chat) => chats.update((all) => all.filter((one) => one.id !== gone.id)), limits: signal(null) };
    const workspace = { chats, projects: signal([]), project: () => undefined, starting: signal(null), error: signal(''), ready: signal(true), refresh: async () => undefined };
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: Api, useValue: { archiveMany } }, { provide: Live, useValue: live }, { provide: Workspace, useValue: workspace }],
    });
    const fixture = TestBed.createComponent(OverviewPage);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...element.querySelectorAll('button')].find((found) => found.textContent?.trim() === label) as HTMLButtonElement;
    const click = async (target: HTMLElement) => {
      target.click();
      await fixture.whenStable();
    };
    const rows = () => [...element.querySelectorAll<HTMLElement>('[role=checkbox]')];
    const press = async (init: KeyboardEventInit) => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
      await fixture.whenStable();
    };
    return { element, button, click, rows, press };
  }

  it('archives the ticked ones once confirmed, and goes back to the list', async () => {
    const archiveMany = vi.fn(async (asked: string[]) => ({ archived: asked.map((id) => chat(id, { archived: true })), failed: [] }));
    const { element, button, click, rows } = await mount(archiveMany);
    expect(rows()).toHaveLength(0);
    await click(button('Select'));
    expect(element.querySelectorAll('a.row')).toHaveLength(0);
    expect(button('Archive').disabled).toBe(true);
    await click(rows()[0]!);
    await click(rows()[2]!);
    expect(rows().map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false', 'true']);

    vi.stubGlobal('confirm', vi.fn(() => false));
    await click(button('Archive 2'));
    expect(archiveMany).not.toHaveBeenCalled();
    expect(button('Archive 2')).toBeDefined();
    vi.stubGlobal('confirm', vi.fn(() => true));
    await click(button('Archive 2'));
    expect(archiveMany).toHaveBeenCalledWith(['a', 'c']);
    expect([...element.querySelectorAll('a.row .name')].map((name) => name.textContent)).toEqual(['Work b']);
  });

  it('archives every one that is done at once, and offers it only while one is', async () => {
    const archiveMany = vi.fn(async (asked: string[]) => ({ archived: asked.slice(0, 1).map((id) => chat(id, { archived: true })), failed: asked.slice(1).map((id) => ({ id, error: 'tmux did not answer' })) }));
    const working = [{ id: 's', title: 'Side', status: 'busy', phase: 'working', waiting: false, updatedAt: 0, closed: false }] as unknown as NonNullable<Chat['sides']>;
    const { element, button, click } = await mount(archiveMany, [
      chat('a', { phase: 'done' }),
      chat('b', { phase: 'answered' }),
      chat('c', { phase: 'done', status: 'stopped' }),
      // Accepted, but Claude still works in a side chat of it.
      chat('d', { phase: 'done', sides: working }),
    ]);
    vi.stubGlobal('confirm', vi.fn(() => false));
    await click(button('Archive 2 done'));
    expect(archiveMany).not.toHaveBeenCalled();
    vi.stubGlobal('confirm', vi.fn(() => true));
    await click(button('Archive 2 done'));
    expect(archiveMany).toHaveBeenCalledWith(['a', 'c']);
    expect(element.querySelector('[role=alert]')?.textContent?.trim()).toBe('Not archived: "Work c". tmux did not answer');
    await click(button('Archive 1 done'));
    expect(element.querySelector('[role=alert]')).toBeNull();
    expect(button('Archive 1 done')).toBeUndefined();
  });

  it('keeps what could not be archived ticked, and says why', async () => {
    const { element, button, click, rows, press } = await mount(async () => ({ archived: [chat('a', { archived: true })], failed: [{ id: 'b', error: 'tmux did not answer' }] }));
    vi.stubGlobal('confirm', () => true);
    await click(button('Select'));
    await click(rows()[0]!);
    await click(rows()[1]!);
    await click(button('Archive 2'));
    expect(element.querySelector('[role=alert]')?.textContent?.trim()).toBe('Not archived: "Work b". tmux did not answer');
    expect(rows().map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false']);

    await press({ key: 'a', metaKey: true });
    expect(button('Archive 2')).toBeDefined();
    await press({ key: 'Escape' });
    expect(rows()).toHaveLength(0);
  });
});
