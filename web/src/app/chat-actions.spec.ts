import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat } from './api';
import { Together } from './app-surface/together';
import { ChatActions, type ChatHere } from './chat-actions';
import type { MenuEntry, MenuItem } from './context-menu';
import { Live } from './live';

@Component({ template: '' })
class Blank {}

const chat = (changes: Partial<Chat> = {}): Chat => ({
  id: 'c1',
  projectId: 'p1',
  projectPath: '/work/app',
  worktree: null,
  branch: null,
  base: null,
  baseChosen: true,
  workdir: '/work/app',
  workdirId: 'p1',
  title: 'Fix the build',
  sessionId: 's1',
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

function mount() {
  const api = {
    start: vi.fn(async (id: string) => chat({ id, status: 'starting' })),
    stop: vi.fn(async (id: string) => chat({ id, status: 'stopped' })),
    setVerbose: vi.fn(async (id: string, verbose: boolean) => chat({ id, verbose })),
    archive: vi.fn(async (id: string) => chat({ id, archived: true, status: 'stopped' })),
  };
  const live = { remember: vi.fn() };
  const together = { take: vi.fn(async () => undefined) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'c/:chatId', component: Blank },
        { path: 'p/:projectId/map', component: Blank },
        { path: 'p/:projectId/app', component: Blank },
        { path: 'p/:projectId', component: Blank },
      ]),
      { provide: Api, useValue: api },
      { provide: Live, useValue: live },
      { provide: Together, useValue: together },
    ],
  });
  const actions = TestBed.inject(ChatActions);
  const router = TestBed.inject(Router);
  const done: Promise<unknown>[] = [];
  const here = (changes: Partial<ChatHere> = {}): ChatHere => ({ act: (action) => void done.push(action()), rename: vi.fn(), ...changes });
  const settle = () => Promise.all(done);
  return { actions, router, api, live, together, here, settle };
}

const items = (entries: readonly MenuEntry[]) => entries.filter((entry): entry is MenuItem => entry !== 'separator');
const labels = (entries: readonly MenuEntry[]) => entries.map((entry) => (entry === 'separator' ? '—' : entry.label));
const item = (entries: readonly MenuEntry[], label: string) => {
  const found = items(entries).find((entry) => entry.label === label);
  if (found === undefined) throw new Error(`no ${label} in ${labels(entries).join(', ')}`);
  return found;
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a chat’s menu', () => {
  it('on a row: opens it apart, starts it when stopped, and ends with Archive', () => {
    const { actions, here } = mount();
    expect(labels(actions.menu(chat({ status: 'stopped' }), here()))).toEqual([
      'Open in new tab',
      '—',
      'Start session',
      'Rename',
      'Verbose mode',
      '—',
      'Copy resume command',
      'Copy terminal attach command',
      '—',
      'Archive',
    ]);
    expect(item(actions.menu(chat(), here()), 'Archive').danger).toBe(true);
  });

  it('under the chat’s own ⋯: no new tab, Stop while it runs, and Verbose with its key', () => {
    const { actions, here } = mount();
    const entries = actions.menu(chat({ status: 'busy', verbose: true }), here({ page: true }));
    expect(labels(entries)).not.toContain('Open in new tab');
    expect(labels(entries)[0]).toBe('Stop session');
    expect(labels(entries)).toContain('Stop session');
    expect(item(entries, 'Verbose mode')).toMatchObject({ checked: true, keys: 'Ctrl+O' });
    expect(item(actions.menu(chat(), here()), 'Verbose mode').keys).toBeUndefined();
  });

  it('starts and stops the session through the place’s own act, and keeps what the hub says', async () => {
    const { actions, api, live, here, settle } = mount();
    item(actions.menu(chat({ status: 'stopped' }), here()), 'Start session').run();
    item(actions.menu(chat({ status: 'idle' }), here()), 'Stop session').run();
    await settle();
    expect(api.start).toHaveBeenCalledWith('c1');
    expect(api.stop).toHaveBeenCalledWith('c1');
    expect(live.remember).toHaveBeenCalledTimes(2);
  });

  it('switches verbose mode, or leaves it to the place that knows better', async () => {
    const { actions, api, here, settle } = mount();
    item(actions.menu(chat({ verbose: false }), here()), 'Verbose mode').run();
    await settle();
    expect(api.setVerbose).toHaveBeenCalledWith('c1', true);
    const verbose = vi.fn();
    item(actions.menu(chat(), here({ verbose })), 'Verbose mode').run();
    expect(verbose).toHaveBeenCalledOnce();
    expect(api.setVerbose).toHaveBeenCalledOnce();
  });

  it("puts the workflow in the project's app and goes there; not one without a branch of its own", async () => {
    const { actions, router, together, here, settle } = mount();
    expect(labels(actions.menu(chat(), here()))).not.toContain("Open in the project's app");
    // A side chat works on its workflow's branch: the workflow is what goes in.
    expect(labels(actions.sideMenu(chat({ branch: 'chat/cart', parent: 'c0' }), here()))).not.toContain("Open in the project's app");
    item(actions.menu(chat({ branch: 'chat/cart' }), here()), "Open in the project's app").run();
    await settle();
    expect(together.take).toHaveBeenCalledWith('p1', 'c1');
    expect(router.url).toBe('/p/p1/app');
  });

  it('renames in place, as the place does it', () => {
    const { actions, here } = mount();
    const rename = vi.fn();
    item(actions.menu(chat(), here({ rename })), 'Rename').run();
    expect(rename).toHaveBeenCalledOnce();
  });

  it('archives only once confirmed, and leaves the chat when it is the one open', async () => {
    const { actions, api, router, here, settle } = mount();
    await router.navigateByUrl('/c/c1');
    vi.stubGlobal('confirm', () => false);
    item(actions.menu(chat(), here()), 'Archive').run();
    await settle();
    expect(api.archive).not.toHaveBeenCalled();
    vi.stubGlobal('confirm', () => true);
    item(actions.menu(chat(), here()), 'Archive').run();
    await settle();
    expect(api.archive).toHaveBeenCalledWith('c1');
    expect(router.url).toBe('/p/p1');
  });

  it('archiving another chat leaves the page as it is', async () => {
    const { actions, router, here, settle } = mount();
    await router.navigateByUrl('/c/c2');
    vi.stubGlobal('confirm', () => true);
    item(actions.menu(chat(), here()), 'Archive').run();
    await settle();
    expect(router.url).toBe('/c/c2');
  });

  it('copies the commands that resume the session and attach to its terminal', async () => {
    const { actions, here } = mount();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const entries = actions.menu(chat(), here());
    item(entries, 'Copy resume command').run();
    item(entries, 'Copy terminal attach command').run();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenNthCalledWith(1, 'claude --resume s1');
    expect(writeText).toHaveBeenNthCalledWith(2, 'tmux -L schematic attach -t ci-c1');
  });

  it('opens in a new tab at the chat’s own address', () => {
    const { actions, here } = mount();
    const open = vi.fn();
    vi.stubGlobal('open', open);
    item(actions.menu(chat(), here()), 'Open in new tab').run();
    expect(open).toHaveBeenCalledWith('/c/c1', '_blank', 'noopener');
  });
});
