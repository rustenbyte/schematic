import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Api, type Project, type ProjectPlaces, type Repository } from './api';
import { ago } from './format';
import { Icon } from './icon';
import { Workspace } from './workspace';

/** The most repositories the list draws; typing narrows the rest down. */
const SHOWN = 100;

/** A row of the list to clone from: one of the person's repositories, or the one they typed (`owner/name`, an address). */
export type RepoRow = { repo: Repository; typed: boolean };

/**
 * `owner/name` from what the person typed: `owner/name` itself, or a GitHub address of it (https, ssh, or without the
 * scheme), `.git` or not. Null when it is neither. The hub checks it again.
 */
export function repoOfText(text: string): string | null {
  const given = text.trim().replace(/\/+$/, '');
  const match =
    /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_][\w.-]{0,99}?)(?:\.git)?$/.exec(given);
  if (match === null) return null;
  return `${match[1]}/${match[2]}`;
}

/**
 * What the list shows for what was typed: a repository named in full (or by its address) as itself, or as a row to
 * clone when the list does not have it; else the repositories whose name or description has every word typed.
 */
export function repoRows(repos: readonly Repository[], query: string): RepoRow[] {
  const named = repoOfText(query);
  if (named !== null) {
    const found = repos.find((repo) => repo.name.toLowerCase() === named.toLowerCase());
    return [found === undefined ? { repo: { name: named, description: '', private: false, archived: false, pushedAt: null, project: null }, typed: true } : { repo: found, typed: false }];
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return repos
    .filter((repo) => words.every((word) => `${repo.name} ${repo.description}`.toLowerCase().includes(word)))
    .slice(0, SHOWN)
    .map((repo) => ({ repo, typed: false }));
}

/** What is wrong with a new project's name, as the hub would say it; '' when it will do. */
export function nameProblem(name: string): string {
  const given = name.trim();
  if (given === '') return '';
  if (given.startsWith('.') || given.startsWith('-')) return 'A name starts with a letter or a digit.';
  if (!/^[\w.-]+$/.test(given)) return 'A name has letters, digits, . - and _ only, and no spaces.';
  if (given.length > 100) return 'A name is 100 characters at most.';
  if (given.endsWith('.git')) return 'A name does not end in .git.';
  return '';
}

/**
 * A new project, over the whole app: cloned from GitHub (the person's repositories, or any they name), or new from
 * scratch, on GitHub too if they like. Either goes in a folder of its own under one of the hub's roots, and opens once
 * it is made. Closing it while it is made lets that go on: the project shows when it is there.
 */
@Component({
  selector: 'app-new-project',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" (click)="close()">
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-project-title" (click)="$event.stopPropagation()" (keydown.escape)="close($event)">
        <header class="head">
          <h2 id="new-project-title">New project</h2>
          <div class="seg" role="tablist" aria-label="Where the project comes from">
            <button type="button" role="tab" id="new-project-github" [class.on]="tab() === 'github'" [attr.aria-selected]="tab() === 'github'" aria-controls="new-project-panel" (click)="show('github')">From GitHub</button>
            <button type="button" role="tab" id="new-project-new" [class.on]="tab() === 'new'" [attr.aria-selected]="tab() === 'new'" aria-controls="new-project-panel" (click)="show('new')">From scratch</button>
          </div>
          <button type="button" class="icon-btn" (click)="close()" aria-label="Close" title="Close (Esc)"><app-icon name="x" [size]="16" /></button>
        </header>

        <div class="panel" id="new-project-panel" role="tabpanel" [attr.aria-labelledby]="tab() === 'github' ? 'new-project-github' : 'new-project-new'">
          @if (tab() === 'github') {
            @if (places()?.github; as off) {
              <p class="off"><app-icon name="info" [size]="14" /> {{ off }}</p>
            } @else {
              <div class="search-box">
                <app-icon name="search" [size]="15" />
                <input
                  #query
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls="repo-list"
                  aria-label="Find a repository, or type owner/name or its address"
                  [attr.aria-activedescendant]="rows().length ? 'repo-' + active() : null"
                  placeholder="Find a repository, or type owner/name"
                  autocomplete="off"
                  spellcheck="false"
                  [value]="text()"
                  (input)="type($any($event.target).value)"
                  (keydown)="onKey($event)"
                />
              </div>
              <div class="list" id="repo-list" role="listbox" aria-label="Repositories">
                @for (row of rows(); track row.repo.name; let index = $index) {
                  <div
                    class="item"
                    role="option"
                    [id]="'repo-' + index"
                    [attr.aria-selected]="index === active()"
                    [class.active]="index === active()"
                    [class.dim]="busy() !== null && cloning() !== row.repo.name"
                    (mousedown)="$event.preventDefault()"
                    (mousemove)="active.set(index)"
                    (click)="choose(index)"
                  >
                    <app-icon [name]="row.typed ? 'plus' : row.repo.private ? 'lock' : 'globe'" [size]="14" />
                    <span class="what">
                      <span class="name">{{ row.repo.name }}</span>
                      @if (row.repo.description) {
                        <span class="description">{{ row.repo.description }}</span>
                      }
                    </span>
                    @if (cloning() === row.repo.name) {
                      <span class="note"><span class="spin" aria-hidden="true"></span> Cloning…</span>
                    } @else if (row.repo.project) {
                      <span class="note">Here already · Open</span>
                    } @else if (row.typed) {
                      <span class="note">Clone</span>
                    } @else {
                      @if (row.repo.archived) {
                        <span class="note">Archived</span>
                      }
                      @if (row.repo.pushedAt) {
                        <span class="when">{{ ago(row.repo.pushedAt) }}</span>
                      }
                    }
                  </div>
                } @empty {
                  @if (reposError()) {
                    <p class="none error"><app-icon name="x-circle" [size]="13" /> {{ reposError() }}</p>
                  } @else if (repos() === null) {
                    <p class="none"><span class="spin" aria-hidden="true"></span> Reading your repositories on GitHub…</p>
                  } @else {
                    <p class="none">No repository of yours matches. Type one as owner/name, or paste its address.</p>
                  }
                }
              </div>
            }
          } @else {
            <form class="form" id="new-project-form" (submit)="$event.preventDefault(); create()">
              <div class="field">
                <label for="new-project-name">Name</label>
                <input
                  #nameField
                  id="new-project-name"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="my-app"
                  [value]="name()"
                  (input)="name.set($any($event.target).value)"
                  [attr.aria-invalid]="nameProblem() ? 'true' : null"
                  aria-describedby="new-project-where"
                />
                @if (nameProblem(); as problem) {
                  <span class="problem">{{ problem }}</span>
                }
              </div>
              <div class="field">
                <label for="new-project-description">Description <span class="optional">optional</span></label>
                <input id="new-project-description" autocomplete="off" placeholder="What it is, in a line" maxlength="350" [value]="description()" (input)="description.set($any($event.target).value)" />
              </div>
              <label class="check" [class.disabled]="places()?.github">
                <input type="checkbox" [checked]="github() && !places()?.github" [disabled]="!!places()?.github" (change)="github.set($any($event.target).checked)" />
                <span>
                  On GitHub too, as a private repository of yours
                  @if (places()?.github; as off) {
                    <span class="hint">{{ off }}</span>
                  } @else if (!github()) {
                    <span class="hint">Without it, a workflow has no pull request to put its work to you with.</span>
                  }
                </span>
              </label>
              <p class="hint" id="new-project-where">It starts with a README, committed{{ github() && !places()?.github ? ' and pushed' : '' }}{{ folder() ? ', in ' + folder() : '' }}.</p>
            </form>
          }
        </div>

        <footer class="foot">
          @if (roots().length > 1) {
            <label class="where">
              <span>In</span>
              <select [value]="root()" (change)="root.set(+$any($event.target).value)" aria-label="The folder it goes in">
                @for (place of roots(); track place.path; let index = $index) {
                  <option [value]="index">{{ place.label }}</option>
                }
              </select>
            </label>
          } @else if (places() && roots().length === 0) {
            <span class="where error">The hub has no folder for projects: add one to <code>roots</code> in its config.json.</span>
          } @else if (roots().length === 1 && tab() === 'github') {
            <span class="where">In {{ roots()[0]?.label }}</span>
          }
          <span class="state" role="status">
            @if (error()) {
              <span class="error"><app-icon name="x-circle" [size]="13" /> {{ error() }}</span>
            } @else if (busy()) {
              <span class="busy">{{ busy() }} It goes on if you close this.</span>
            } @else if (tab() === 'github' && !places()?.github) {
              <span class="keys"><kbd>↑</kbd><kbd>↓</kbd> choose <kbd>↵</kbd> clone</span>
            }
          </span>
          @if (tab() === 'new') {
            <button type="submit" form="new-project-form" class="btn primary small" [disabled]="!canCreate()">
              @if (busy()) {
                <span class="spin" aria-hidden="true"></span> Creating…
              } @else {
                Create project
              }
            </button>
          }
        </footer>
      </div>
    </div>
  `,
  styles: `
    .backdrop { position: fixed; inset: 0; z-index: 60; display: flex; justify-content: center; align-items: flex-start; padding: 12vh var(--s3) var(--s3); background: var(--scrim); animation: fade var(--t) var(--ease); }
    .dialog { display: flex; flex-direction: column; width: 100%; max-width: 620px; max-height: 76vh; overflow: hidden; border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg); animation: rise var(--t) var(--ease-out); }
    .head { display: flex; align-items: center; gap: var(--s3); flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s4); border-bottom: 1px solid var(--border); }
    .head h2 { flex: 1; margin: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); }
    .panel { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .search-box { flex: none; padding: var(--s2); border-bottom: 1px solid var(--border); }
    .search-box app-icon { left: 20px; }
    .search-box input { height: 38px; border: 0; background: transparent; font-size: var(--fs-md); padding-left: 34px; }
    .search-box input:focus { box-shadow: none; }
    .list { flex: 1; min-height: 120px; overflow-y: auto; padding: var(--s1) var(--s2) var(--s2); }
    .item { display: flex; align-items: center; gap: var(--s2); min-height: 40px; padding: var(--s1) var(--s2); border-radius: var(--r-sm); cursor: pointer; font-size: var(--fs-ui); }
    .item > app-icon { color: var(--muted); flex: none; }
    .item.active { background: var(--accent-soft); }
    .item.active > app-icon { color: var(--accent); }
    .item.dim { opacity: 0.5; }
    .what { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: var(--fs-sm); color: var(--text-strong); }
    .description { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: var(--fs-xs); }
    .note { display: inline-flex; align-items: center; gap: 6px; flex: none; color: var(--muted); font-size: var(--fs-xs); }
    .when { flex: none; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .none { display: flex; align-items: center; gap: var(--s2); margin: 0; padding: var(--s4) var(--s2); color: var(--faint); font-size: var(--fs-ui); }
    .off { display: flex; align-items: flex-start; gap: var(--s2); margin: 0; padding: var(--s4); color: var(--muted); font-size: var(--fs-ui); }
    .off app-icon { margin-top: 2px; }
    .form { overflow-y: auto; padding: var(--s4) var(--s4) var(--s2); }
    .field input { width: 100%; }
    .optional { color: var(--faint); font-weight: 400; }
    .problem { color: var(--danger); font-size: var(--fs-sm); }
    .check { display: flex; align-items: flex-start; gap: var(--s2); margin-bottom: var(--s3); font-size: var(--fs-ui); color: var(--text); cursor: pointer; }
    .check input { flex: none; width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--accent); }
    .check > span { display: flex; flex-direction: column; gap: 2px; }
    .check.disabled { color: var(--muted); cursor: default; }
    .hint { margin: 0; color: var(--faint); font-size: var(--fs-sm); line-height: 1.45; overflow-wrap: anywhere; }
    .foot { display: flex; align-items: center; gap: var(--s3); flex: none; min-height: 44px; padding: 6px var(--s2) 6px var(--s4); border-top: 1px solid var(--border); background: var(--surface-2); font-size: var(--fs-sm); color: var(--muted); }
    .where { display: inline-flex; align-items: center; gap: 6px; flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .where select { height: 28px; padding: 0 var(--s2); border-radius: var(--r-sm); border: 1px solid var(--border-strong); background: var(--bg); font-size: var(--fs-sm); color: var(--text); }
    .where.error { display: block; white-space: normal; max-width: none; flex: 1; }
    .state { flex: 1; min-width: 0; display: flex; justify-content: flex-end; text-align: right; }
    .state .error { display: inline-flex; align-items: flex-start; gap: 5px; overflow-wrap: anywhere; }
    .state .error app-icon { margin-top: 2px; flex: none; }
    .error { color: var(--danger); }
    .busy { color: var(--muted); }
    .keys { display: inline-flex; align-items: center; gap: 3px; color: var(--faint); font-size: var(--fs-xs); }
    .foot .btn { flex: none; }
    .spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    @media (pointer: coarse) { .keys { display: none; } .backdrop { padding-top: 6vh; } .dialog { max-height: 86dvh; } .item { min-height: 48px; } }
    @media (max-width: 640px) {
      .head { flex-wrap: wrap; row-gap: var(--s2); padding-bottom: var(--s3); }
      .head .seg { order: 3; flex: 1 0 100%; margin-right: var(--s2); }
      .head .seg button { flex: 1; }
      .foot { flex-wrap: wrap; }
      .where { max-width: 100%; }
    }
  `,
})
export class NewProject {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  readonly closed = output<void>();
  protected readonly ago = (iso: string) => ago(Date.parse(iso));

  protected readonly tab = signal<'github' | 'new'>('github');
  protected readonly places = signal<ProjectPlaces | null>(null);
  protected readonly roots = computed(() => this.places()?.roots ?? []);
  protected readonly root = signal(0);
  protected readonly repos = signal<Repository[] | null>(null);
  protected readonly reposError = signal('');
  protected readonly text = signal('');
  protected readonly active = signal(0);
  protected readonly rows = computed(() => repoRows(this.repos() ?? [], this.text()));
  protected readonly name = signal('');
  protected readonly description = signal('');
  /** Whether the project from scratch goes on GitHub too. */
  protected readonly github = signal(true);
  protected readonly nameProblem = computed(() => {
    const name = this.name().trim();
    const place = this.roots()[this.root()];
    const taken = place !== undefined && this.workspace.projects().some((project) => project.path === `${place.path}/${name}` || project.path === `${place.path}\\${name}`);
    return nameProblem(name) || (taken ? `There is a project ${name} in ${place.label} already.` : '');
  });
  /** Where the project from scratch goes, as the person reads it. */
  protected readonly folder = computed(() => {
    const place = this.roots()[this.root()];
    const name = this.name().trim();
    return place === undefined || name === '' || this.nameProblem() ? '' : `${place.label}/${name}`;
  });
  protected readonly canCreate = computed(() => this.busy() === null && this.name().trim() !== '' && !this.nameProblem() && this.roots().length > 0);
  /** What is being made, said for the person while it is. */
  protected readonly busy = signal<string | null>(null);
  /** The repository being cloned, while it is. */
  protected readonly cloning = signal<string | null>(null);
  protected readonly error = signal('');
  /** Closed while a project was made: what comes of it is told on the page instead. */
  private gone = false;

  private readonly query = viewChild<ElementRef<HTMLInputElement>>('query');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameField');

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => this.focus());
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const places = await this.api.projectPlaces();
      this.places.set(places);
      if (places.github !== null) {
        if (this.tab() === 'github') this.show('new');
        return;
      }
    } catch (error) {
      this.error.set((error as Error).message);
      return;
    }
    try {
      this.repos.set(await this.api.repositories());
    } catch (error) {
      this.reposError.set((error as Error).message);
    }
  }

  protected show(tab: 'github' | 'new'): void {
    if (this.tab() === tab) return;
    this.tab.set(tab);
    if (this.busy() === null) this.error.set('');
    setTimeout(() => this.focus());
  }

  private focus(): void {
    (this.tab() === 'github' ? this.query() : this.nameInput())?.nativeElement.focus();
  }

  protected type(text: string): void {
    this.text.set(text);
    this.active.set(0);
  }

  protected onKey(event: KeyboardEvent): void {
    const count = this.rows().length;
    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n')) {
      event.preventDefault();
      if (count) this.active.set((this.active() + 1) % count);
    } else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p')) {
      event.preventDefault();
      if (count) this.active.set((this.active() - 1 + count) % count);
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      this.choose(this.active());
    }
  }

  /** A repository chosen: the project it is here already opens, any other is cloned. */
  protected choose(index: number): void {
    const row = this.rows()[index];
    if (row === undefined || this.busy() !== null) return;
    this.active.set(index);
    if (row.repo.project !== null) {
      this.closed.emit();
      void this.router.navigate(['/p', row.repo.project]);
      return;
    }
    const repo = row.repo.name;
    this.cloning.set(repo);
    void this.make(`Cloning ${repo}…`, `${repo} was not cloned`, () => this.api.addProject({ from: 'github', repo, root: this.root() }));
  }

  protected create(): void {
    if (!this.canCreate()) return;
    const name = this.name().trim();
    void this.make(`Creating ${name}…`, `${name} was not made`, () =>
      this.api.addProject({ from: 'new', name, description: this.description().trim(), github: this.github() && this.places()?.github === null, root: this.root() }),
    );
  }

  /** Makes the project, then opens it; closed meanwhile, the projects show it, or the page says why it was not made. */
  private async make(saying: string, failed: string, ask: () => Promise<Project>): Promise<void> {
    this.busy.set(saying);
    this.error.set('');
    try {
      const project = await ask();
      await this.workspace.refresh();
      if (this.gone) return;
      this.closed.emit();
      await this.router.navigate(['/p', project.id]);
    } catch (error) {
      if (this.gone) this.workspace.error.set(`${failed}: ${(error as Error).message}`);
      else this.error.set((error as Error).message);
    } finally {
      this.busy.set(null);
      this.cloning.set(null);
    }
  }

  protected close(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.closed.emit();
  }
}
