import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, type Branch, type BranchList } from '../api';
import { Layout } from '../layout';
import { Workspace } from '../workspace';
import { appBranches, appBranchNote, branchNote, filterBranches, isCheckedOut, localName, namesOf, ProjectBranches, VIEWED_KEY } from './branches';
import { BranchPicker } from './branch-picker';

const branch = (name: string, changes: Partial<Branch> = {}): Branch => {
  const remote = /^origin\//.test(name) ? 'origin' : null;
  return {
    name,
    ref: remote === null ? `refs/heads/${name}` : `refs/remotes/${name}`,
    remote,
    sha: `${name.length}`.padEnd(40, 'a'),
    date: 0,
    subject: '',
    ...changes,
  };
};

const list = (changes: Partial<BranchList> = {}): BranchList => ({
  current: 'main',
  head: 'h'.repeat(40),
  branches: [branch('main', { sha: 'm'.repeat(40) }), branch('feature', { behind: 2 }), branch('origin/release/2.0', { sha: 'r'.repeat(40) })],
  ...changes,
});

describe('the branches of a project', () => {
  it('are found by every word typed, in any case', () => {
    const all = list().branches;
    expect(filterBranches(all, '').map((found) => found.name)).toEqual(['main', 'feature', 'origin/release/2.0']);
    expect(filterBranches(all, 'REL').map((found) => found.name)).toEqual(['origin/release/2.0']);
    expect(filterBranches(all, 'origin 2.0').map((found) => found.name)).toEqual(['origin/release/2.0']);
    expect(filterBranches(all, 'origin main')).toEqual([]);
  });

  it("say which is checked out, and how one of the folder's own stands against its remote's", () => {
    const branches = list();
    expect(isCheckedOut(branches, 'refs/heads/main')).toBe(true);
    expect(isCheckedOut(branches, 'refs/remotes/origin/main')).toBe(false);
    expect(isCheckedOut({ current: null }, 'refs/heads/main')).toBe(false);
    expect(branchNote(branch('main'), branches)).toBe('checked out');
    expect(branchNote(branch('feature', { ahead: 1, behind: 2 }), branches)).toBe('1 ahead, 2 behind');
    expect(branchNote(branch('origin/release/2.0'), branches)).toBe('');
  });

  it("switch the folder to its own branch of the same name as a remote's", () => {
    expect(localName({ name: 'origin/release/2.0', remote: 'origin' })).toBe('release/2.0');
    expect(localName({ name: 'feature', remote: null })).toBe('feature');
  });

  it("name a commit's state after the branch looked at, else the folder's own, else a remote's", () => {
    const shared = 's'.repeat(40);
    const branches = [branch('origin/main', { sha: shared }), branch('main', { sha: shared }), branch('origin/release/2.0', { sha: 'r'.repeat(40) })];
    expect(namesOf(branches, null)).toEqual(new Map([[shared, 'main'], ['r'.repeat(40), 'origin/release/2.0']]));
    expect(namesOf(branches, { name: 'origin/main', ref: 'refs/remotes/origin/main', remote: 'origin', sha: shared }).get(shared)).toBe('origin/main');
  });
});

describe('the branch a project’s own app is on', () => {
  const read = list({ branches: [branch('main'), branch('mine'), branch('origin/main'), branch('origin/release/2.0'), branch('origin/release/3.0'), branch('fork/main', { remote: 'fork' })] });
  const workflows = new Map([['release/3.0', 2], ['main', 1]]);

  it("is any of the remote's, by the name workflows build on it by: those with workflows first", () => {
    const found = appBranches(read.branches, { remote: 'origin', workflows });
    expect(found.map((one) => one.name)).toEqual(['main', 'release/3.0', 'release/2.0']);
    expect(found.map((one) => appBranchNote(one, { workflows }, read))).toEqual(["1 workflow, the folder's", '2 workflows', '']);
  });

  it('is chosen in the picker, which leaves the branch the page looks at alone', async () => {
    // jsdom scrolls nothing.
    Element.prototype.scrollIntoView ??= () => undefined;
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: { branches: vi.fn(async () => read) } },
        { provide: Workspace, useValue: {} },
        { provide: Layout, useValue: { desktop: () => false } },
      ],
    });
    const choose = vi.fn();
    const closed = vi.fn();
    const fixture = TestBed.createComponent(BranchPicker);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('app', { remote: 'origin', base: 'main', workflows, choose });
    fixture.componentInstance.closed.subscribe(closed);
    const element = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(element.querySelectorAll('.item')).toHaveLength(3);
    });
    expect([...element.querySelectorAll('.label')].map((one) => one.textContent)).toEqual(['Workflows build on', 'origin']);
    expect(element.querySelector('.switch')?.textContent).toContain('The app is on main');
    const rows = [...element.querySelectorAll<HTMLElement>('.item')];
    expect(rows.map((row) => row.querySelector('.mark app-icon') !== null)).toEqual([true, false, false]);
    rows[2]!.click();
    expect(choose).toHaveBeenCalledExactlyOnceWith('release/2.0');
    expect(TestBed.inject(ProjectBranches).viewed('p1')).toBeNull();
    // The one it is on already is left as it is.
    rows[0]!.click();
    expect(choose).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledTimes(2);
    // Enter right after typing takes the best match, not the row that was lit before.
    const input = element.querySelector('input')!;
    input.value = '3.0';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(choose).toHaveBeenLastCalledWith('release/3.0');
    TestBed.resetTestingModule();
  });
});

describe('ProjectBranches', () => {
  afterEach(() => {
    sessionStorage.clear();
    TestBed.resetTestingModule();
  });

  function setup(read: BranchList = list()) {
    const api = {
      branches: vi.fn(async () => read),
      switchBranch: vi.fn(async () => ({ branch: 'release/2.0', created: true, project: {} })),
    };
    const workspace = { refresh: vi.fn(async () => undefined) };
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: api },
        { provide: Workspace, useValue: workspace },
      ],
    });
    return { api, workspace, branches: TestBed.inject(ProjectBranches) };
  }

  it("looks at a branch in place of the folder, kept for the tab; the folder's own branch is the folder", async () => {
    const { branches } = setup();
    await branches.load('p1');
    const release = list().branches[2]!;
    branches.choose('p1', release);
    expect(branches.viewed('p1')).toEqual({ name: 'origin/release/2.0', ref: 'refs/remotes/origin/release/2.0', remote: 'origin', sha: 'r'.repeat(40) });
    expect(JSON.parse(sessionStorage.getItem(`${VIEWED_KEY}p1`) ?? 'null')).toEqual(branches.viewed('p1'));
    expect(branches.viewed('p2')).toBeNull();
    branches.choose('p1', list().branches[0]!);
    expect(branches.viewed('p1')).toBeNull();
    expect(sessionStorage.getItem(`${VIEWED_KEY}p1`)).toBeNull();
  });

  it('reads what this tab looked at before a reload, and follows the branch where it moved', async () => {
    sessionStorage.setItem(`${VIEWED_KEY}p1`, JSON.stringify({ name: 'origin/release/2.0', ref: 'refs/remotes/origin/release/2.0', remote: 'origin', sha: 'o'.repeat(40) }));
    sessionStorage.setItem(`${VIEWED_KEY}p2`, '{not json');
    const { branches } = setup();
    expect(branches.viewed('p1')?.sha).toBe('o'.repeat(40));
    await branches.load('p1');
    expect(branches.viewed('p1')?.sha).toBe('r'.repeat(40));
  });

  it('switches the folder: the page then looks at the folder, and the projects are read again', async () => {
    const { api, workspace, branches } = setup();
    await branches.load('p1');
    branches.choose('p1', list().branches[2]!);
    await branches.switchTo('p1', 'refs/remotes/origin/release/2.0');
    expect(api.switchBranch).toHaveBeenCalledWith('p1', 'refs/remotes/origin/release/2.0');
    expect(branches.viewed('p1')).toBeNull();
    expect(workspace.refresh).toHaveBeenCalled();
  });

  it('keeps looking at the branch when the hub refuses to switch the folder', async () => {
    const { api, branches } = setup();
    api.switchBranch.mockRejectedValueOnce(new Error('the folder has changes not committed'));
    await branches.load('p1');
    branches.choose('p1', list().branches[2]!);
    await expect(branches.switchTo('p1', 'refs/remotes/origin/release/2.0')).rejects.toThrow(/not committed/);
    expect(branches.viewed('p1')?.name).toBe('origin/release/2.0');
  });
});
