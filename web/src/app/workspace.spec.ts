import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type Chat } from './api';
import { draftKey } from './drafts';
import { Live } from './live';
import { untouched, workflowOf, Workspace } from './workspace';

@Component({ template: '' })
class Blank {}

const chat = (changes: Partial<Chat> = {}): Chat => ({
  id: 'c1',
  projectId: 'p1',
  projectPath: '/work/app',
  worktree: '/work/app/.claude/worktrees/c1',
  branch: 'chat/c1',
  base: 'main',
  baseChosen: true,
  workdir: '/work/app/.claude/worktrees/c1',
  workdirId: 'w1',
  title: 'New workflow',
  sessionId: 's1',
  launched: false,
  model: null,
  effort: null,
  permissionMode: 'default',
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

describe('workflowOf', () => {
  it('reads the workflow from its address at any view, and nothing from another page', () => {
    expect(workflowOf('/c/ab1x')).toBe('ab1x');
    expect(workflowOf('/c/ab1x/schema?at=x')).toBe('ab1x');
    expect(workflowOf('/p/p1')).toBeNull();
    expect(workflowOf('/')).toBeNull();
  });
});

describe('untouched', () => {
  it('holds for a workflow as it was made, with nothing in its box', () => {
    expect(untouched(chat(), '')).toBe(true);
    expect(untouched(chat({ title: 'New chat', status: 'stopped' }), '  \n')).toBe(true);
  });

  it('fails once anything was sent, waits, is typed, or was chosen for it', () => {
    expect(untouched(chat(), 'half a thought')).toBe(false);
    expect(untouched(chat({ launched: true }), '')).toBe(false);
    expect(untouched(chat({ title: 'Fix the toolbar' }), '')).toBe(false);
    expect(untouched(chat({ queue: ['hello'] }), '')).toBe(false);
    expect(untouched(chat({ lastText: 'hello' }), '')).toBe(false);
    expect(untouched(chat({ model: 'haiku' }), '')).toBe(false);
    expect(untouched(chat({ effort: 'low' }), '')).toBe(false);
    expect(untouched(chat({ status: 'busy' }), '')).toBe(false);
  });
});

describe('Workspace', () => {
  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  async function mount(chats: Chat[], discarded = true) {
    const api = {
      projects: vi.fn(async () => []),
      allChats: vi.fn(async () => chats),
      discard: vi.fn(async () => ({ discarded })),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', component: Blank },
          { path: 'c/:chatId', component: Blank },
          { path: 'c/:chatId/:view', component: Blank },
          { path: 'p/:projectId', component: Blank },
        ]),
        { provide: Api, useValue: api },
      ],
    });
    const workspace = TestBed.inject(Workspace);
    await workspace.refresh();
    const router = TestBed.inject(Router);
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    return { api, workspace, router, live: TestBed.inject(Live), settle };
  }

  it('discards a workflow left as it was made, not on moving between its views, and no list shows it after', async () => {
    const { api, workspace, router, settle } = await mount([chat(), chat({ id: 'c2', title: 'Fix the build', launched: true })]);
    await router.navigateByUrl('/c/c1');
    await router.navigateByUrl('/c/c1/schema');
    expect(api.discard).not.toHaveBeenCalled();
    await router.navigateByUrl('/c/c2');
    await settle();
    expect(api.discard).toHaveBeenCalledExactlyOnceWith('c1');
    expect(workspace.chats().map((kept) => kept.id)).toEqual(['c2']);
    expect(workspace.chat('c1')).toBeUndefined();
    // A used workflow is left alone.
    await router.navigateByUrl('/');
    expect(api.discard).toHaveBeenCalledTimes(1);
  });

  it('keeps a workflow with a draft in its box, or a message on its way', async () => {
    const { api, router, workspace } = await mount([chat(), chat({ id: 'c2' })]);
    localStorage.setItem(draftKey('c1'), 'the toolbar wraps on');
    await router.navigateByUrl('/c/c1');
    await router.navigateByUrl('/c/c2');
    workspace.sending('c2');
    await router.navigateByUrl('/p/p1');
    expect(api.discard).not.toHaveBeenCalled();
  });

  it('keeps showing a workflow the hub kept: something was sent in it elsewhere', async () => {
    const { api, router, workspace, settle } = await mount([chat()], false);
    await router.navigateByUrl('/c/c1');
    await router.navigateByUrl('/');
    await settle();
    expect(api.discard).toHaveBeenCalledOnce();
    expect(workspace.chat('c1')).toBeDefined();
  });

  it('drops a workflow the stream says is gone, and takes no later word of it', async () => {
    const { workspace, live } = await mount([chat()]);
    live.forget('c1');
    live.remember(chat({ status: 'stopped' }));
    expect(workspace.chats()).toEqual([]);
    expect(live.chats().has('c1')).toBe(false);
  });
});
