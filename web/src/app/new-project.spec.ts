import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError, type ProjectPlaces, type Repository } from './api';
import { nameProblem, NewProject, repoOfText, repoRows } from './new-project';
import { Workspace } from './workspace';

const repo = (name: string, extra: Partial<Repository> = {}): Repository => ({
  name,
  description: '',
  private: true,
  archived: false,
  pushedAt: '2026-12-01T10:00:00Z',
  project: null,
  ...extra,
});

describe('repoOfText', () => {
  it('reads owner/name, and the addresses GitHub gives a repository', () => {
    expect(repoOfText('acme/shop')).toBe('acme/shop');
    expect(repoOfText(' https://github.com/acme/shop ')).toBe('acme/shop');
    expect(repoOfText('https://github.com/acme/shop.git')).toBe('acme/shop');
    expect(repoOfText('github.com/acme/shop/')).toBe('acme/shop');
    expect(repoOfText('git@github.com:acme/shop.git')).toBe('acme/shop');
    expect(repoOfText('ssh://git@github.com/acme/shop')).toBe('acme/shop');
  });

  it('reads nothing else', () => {
    expect(repoOfText('shop')).toBeNull();
    expect(repoOfText('acme shop')).toBeNull();
    expect(repoOfText('https://gitlab.com/acme/shop')).toBeNull();
    expect(repoOfText('acme/shop/issues')).toBeNull();
    expect(repoOfText('-acme/shop')).toBeNull();
    expect(repoOfText('acme/.github')).toBeNull();
  });
});

describe('repoRows', () => {
  const repos = [repo('acme/shop', { description: 'The web shop' }), repo('me/notes', { private: false }), repo('me/shop-api')];

  it('keeps the repositories with every word typed, in name or description', () => {
    expect(repoRows(repos, '').map((row) => row.repo.name)).toEqual(['acme/shop', 'me/notes', 'me/shop-api']);
    expect(repoRows(repos, 'shop').map((row) => row.repo.name)).toEqual(['acme/shop', 'me/shop-api']);
    expect(repoRows(repos, 'WEB shop').map((row) => row.repo.name)).toEqual(['acme/shop']);
    expect(repoRows(repos, 'nothing')).toEqual([]);
  });

  it('shows a repository named in full as itself, and one it does not have as one to clone', () => {
    expect(repoRows(repos, 'https://github.com/ACME/shop')).toEqual([{ repo: repos[0], typed: false }]);
    const [typed] = repoRows(repos, 'torvalds/linux');
    expect(typed).toEqual({ repo: { name: 'torvalds/linux', description: '', private: false, archived: false, pushedAt: null, project: null }, typed: true });
  });
});

describe('nameProblem', () => {
  it('says what the hub would refuse in a name', () => {
    expect(nameProblem('')).toBe('');
    expect(nameProblem('my-app_2.0')).toBe('');
    expect(nameProblem('.hidden')).toMatch(/starts with a letter/);
    expect(nameProblem('my app')).toMatch(/no spaces/);
    expect(nameProblem('app.git')).toMatch(/\.git/);
    expect(nameProblem('x'.repeat(101))).toMatch(/100/);
  });
});

describe('NewProject', () => {
  afterEach(() => TestBed.resetTestingModule());

  const made = { id: 'p2', name: 'shop', path: '/work/shop', branch: 'main', github: 'acme/shop', chats: 0, running: 0, waiting: 0, updatedAt: 0 };

  async function open(places: ProjectPlaces, repos: Repository[] = []) {
    const api = {
      projectPlaces: vi.fn(async () => places),
      repositories: vi.fn(async () => repos),
      addProject: vi.fn(async () => made),
    };
    const workspace = { refresh: vi.fn(async () => undefined), error: signal(''), projects: signal([{ ...made, id: 'p1', name: 'notes', path: '/Users/me/dev/projects/notes' }]) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Api, useValue: api }, { provide: Workspace, useValue: workspace }] });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(NewProject);
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    const element = fixture.nativeElement as HTMLElement;
    // What the hub answers comes in a few steps of promises: one turn of the event loop lets them all through.
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    return { api, workspace, navigate, fixture, closed, element, settle };
  }

  const here = { roots: [{ path: '/Users/me/dev/projects', label: '~/dev/projects' }], github: null };

  it('lists the repositories on GitHub; Enter clones the one chosen and opens its project', async () => {
    const { api, workspace, navigate, closed, element, settle } = await open(here, [repo('acme/shop', { description: 'The web shop' }), repo('me/notes')]);
    expect([...element.querySelectorAll('.item .name')].map((name) => name.textContent)).toEqual(['acme/shop', 'me/notes']);
    expect(element.querySelector('.foot .where')?.textContent).toContain('~/dev/projects');
    const input = element.querySelector('.search-box input') as HTMLInputElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(api.addProject).toHaveBeenCalledWith({ from: 'github', repo: 'acme/shop', root: 0 });
    expect(workspace.refresh).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/p', 'p2']);
    expect(closed).toHaveBeenCalled();
  });

  it('opens the project of a repository cloned here already, without cloning it again', async () => {
    const { api, navigate, closed, element } = await open(here, [repo('acme/shop', { project: 'p1' })]);
    expect(element.querySelector('.item .note')?.textContent).toContain('Here already');
    (element.querySelector('.item') as HTMLElement).click();
    expect(api.addProject).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/p', 'p1']);
    expect(closed).toHaveBeenCalled();
  });

  it('clones a repository typed as its address, and says why when that fails', async () => {
    const { api, closed, element, settle } = await open(here, [repo('acme/shop')]);
    api.addProject.mockRejectedValueOnce(new ApiError("gh: GraphQL: Could not resolve to a Repository with the name 'torvalds/linux'."));
    const input = element.querySelector('.search-box input') as HTMLInputElement;
    input.value = 'https://github.com/torvalds/linux';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(element.querySelector('.item .name')?.textContent).toBe('torvalds/linux');
    expect(element.querySelector('.item .note')?.textContent).toContain('Clone');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(api.addProject).toHaveBeenCalledWith({ from: 'github', repo: 'torvalds/linux', root: 0 });
    expect(element.querySelector('.foot .error')?.textContent).toContain('Could not resolve');
    expect(closed).not.toHaveBeenCalled();
  });

  it('makes a project from scratch, on GitHub too unless unticked, in the root chosen', async () => {
    const two = { roots: [...here.roots, { path: '/Volumes/work', label: '/Volumes/work' }], github: null };
    const { api, navigate, element, settle } = await open(two, []);
    (element.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1] as HTMLButtonElement).click();
    await settle();
    const button = element.querySelector('.foot .btn.primary') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const name = element.querySelector('#new-project-name') as HTMLInputElement;
    name.value = 'my app';
    name.dispatchEvent(new Event('input'));
    await settle();
    expect(element.querySelector('.problem')?.textContent).toMatch(/no spaces/);
    expect(button.disabled).toBe(true);
    // notes is a project in the first root already, not in the second.
    name.value = 'notes';
    name.dispatchEvent(new Event('input'));
    await settle();
    expect(element.querySelector('.problem')?.textContent).toBe('There is a project notes in ~/dev/projects already.');
    expect(button.disabled).toBe(true);
    name.dispatchEvent(new Event('input'));
    const description = element.querySelector('#new-project-description') as HTMLInputElement;
    description.value = ' Things to remember ';
    description.dispatchEvent(new Event('input'));
    const select = element.querySelector('.foot select') as HTMLSelectElement;
    select.value = '1';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(element.querySelector('.problem')).toBeNull();
    expect(element.querySelector('#new-project-where')?.textContent).toContain('committed and pushed, in /Volumes/work/notes');
    (element.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(api.addProject).toHaveBeenCalledWith({ from: 'new', name: 'notes', description: 'Things to remember', github: true, root: 1 });
    expect(navigate).toHaveBeenCalledWith(['/p', 'p2']);
  });

  it('says where projects go on each tab, and that there is nowhere without roots', async () => {
    const { element, settle } = await open(here, []);
    expect(element.querySelector('.foot .where')?.textContent).toBe('In ~/dev/projects');
    (element.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1] as HTMLButtonElement).click();
    await settle();
    // From scratch says it under the name, with the folder: once is enough.
    expect(element.querySelector('.foot .where')).toBeNull();
    TestBed.resetTestingModule();
    const none = await open({ roots: [], github: null }, []);
    expect(none.element.querySelector('.foot .where.error')?.textContent).toContain('add one to roots');
  });

  it('without gh, opens on From scratch and makes the project here only', async () => {
    const { api, element, settle } = await open({ ...here, github: 'gh is not set up for the hub: set ghBin in its config.' });
    expect(api.repositories).not.toHaveBeenCalled();
    expect(element.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('From scratch');
    const box = element.querySelector('.check input') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(element.querySelector('.check')?.textContent).toContain('set ghBin');
    const name = element.querySelector('#new-project-name') as HTMLInputElement;
    name.value = 'jotter';
    name.dispatchEvent(new Event('input'));
    await settle();
    (element.querySelector('.foot .btn.primary') as HTMLButtonElement).click();
    await settle();
    expect(api.addProject).toHaveBeenCalledWith({ from: 'new', name: 'jotter', description: '', github: false, root: 0 });
  });

  it('closed while a project is made, tells the page why it was not', async () => {
    const { api, workspace, fixture, element, settle } = await open(here, [repo('acme/shop')]);
    let refuse: (error: Error) => void = () => undefined;
    api.addProject.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    (element.querySelector('.item') as HTMLElement).click();
    await settle();
    expect(element.querySelector('.item .note')?.textContent).toContain('Cloning');
    expect(element.querySelector('.foot .busy')?.textContent).toContain('goes on if you close this');
    fixture.destroy();
    refuse(new ApiError('gh: no network'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(workspace.error()).toBe('acme/shop was not cloned: gh: no network');
  });
});
