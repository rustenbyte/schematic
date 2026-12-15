import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, type GitHubEdit, type GitHubItem, type GitHubShow, type GitHubSight, type GitHubView } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Shows } from '../map/shows';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Sight } from '../workbench/sight';
import { Workspace } from '../workspace';
import { GitHubItemView, standing } from './item';
import { GitHubLabelChip } from './label';
import { GitHubLinks } from './links';
import {
  aboutItem,
  applyEdit,
  boardStep,
  columns,
  due,
  filterItems,
  initials,
  isView,
  moveStatus,
  progress,
  since,
  step,
  type GitHubViewName,
  type ItemFilter,
  VIEWS,
} from './model';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

function numberParam(value: string | undefined): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** The open first, then the most recently changed. */
function byOpenThenRecent(a: GitHubItem, b: GitHubItem): number {
  if ((a.state === 'open') !== (b.state === 'open')) return a.state === 'open' ? -1 : 1;
  return b.updatedAt.localeCompare(a.updatedAt);
}

/**
 * A project's GitHub as a view of the workbench, with the workflow's chat docked beside it: its milestones and how far
 * each is, the board of a GitHub Project, and the issues and pull requests. What is open and selected is in the URL;
 * the hub reads GitHub with gh, again when the surface opens, when a chat of the project ends a turn, and every two
 * minutes while it is in sight. Claude lights items here (`github_show`) and asks what is in sight (`github_view`).
 */
@Component({
  selector: 'app-github-page',
  imports: [NgTemplateOutlet, Icon, Workbench, DockTabBody, DockedChat, GitHubItemView, GitHubLabelChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '(window:focus)': 'load(projectId())' },
  template: `
    <app-workbench surface="github" surfaceLabel="GitHub" surfaceIcon="board" initial="chat" [projectId]="projectId()" [chatId]="chatId()" [tabs]="tabs()" [back]="['/p', projectId()]">
      <ng-container ngProjectAs="[surfaceBar]">
        @if (layout.wide()) {
          <span class="read" [title]="readTitle()">{{ readLabel() }}</span>
        }
        <button type="button" class="icon-btn" [class.turning]="github()?.refreshing" (click)="refresh()" [disabled]="!github()?.enabled" title="Read GitHub again" aria-label="Read GitHub again">
          <app-icon name="refresh" [size]="15" />
        </button>
        @if (github()?.url; as url) {
          @if (layout.wide()) {
            <a class="btn small ghost" [href]="url" target="_blank" rel="noopener noreferrer" title="Open the repository on GitHub, in a new tab">
              <app-icon name="open" [size]="14" /> {{ github()?.repo }}
            </a>
          } @else {
            <a class="icon-btn" [href]="url" target="_blank" rel="noopener noreferrer" [title]="'Open ' + github()?.repo + ' on GitHub'" aria-label="Open the repository on GitHub">
              <app-icon name="open" [size]="15" />
            </a>
          }
        }
      </ng-container>
      <div class="gh-surface">
        <div class="toolbar">
          <div class="seg" role="group" aria-label="View">
            @for (one of views; track one.id) {
              <button type="button" [class.on]="viewName() === one.id" [attr.aria-pressed]="viewName() === one.id" (click)="setView(one.id)">
                <app-icon [name]="one.icon" [size]="14" />{{ layout.wide() ? one.label : one.label.split(' ')[0] }}
              </button>
            }
          </div>
          <div class="search-box filter">
            <app-icon name="search" [size]="14" />
            <input
              #filterBox
              type="search"
              [value]="query()"
              (input)="setQuery($any($event.target).value)"
              (keydown.escape)="setQuery(''); $any($event.target).blur()"
              placeholder="Filter: words, a label, a person, #12"
              aria-label="Filter the issues and pull requests"
            />
            @if (layout.desktop() && !query()) {
              <kbd>/</kbd>
            }
          </div>
          @if (viewName() === 'board' && openProjects().length > 1) {
            <select class="pick" aria-label="Project" (change)="setParam('project', $any($event.target).value)">
              @for (one of openProjects(); track one.number) {
                <option [value]="one.number" [selected]="board()?.number === one.number">{{ one.title }}</option>
              }
            </select>
          }
          @if (viewName() === 'issues') {
            <div class="filters">
              <div class="seg compact" role="group" aria-label="State">
                @for (one of states; track one.id) {
                  <button type="button" [class.on]="filter().state === one.id" [attr.aria-pressed]="filter().state === one.id" (click)="setParam('state', one.id === 'open' ? null : one.id)">
                    {{ one.label }}
                  </button>
                }
              </div>
              <select class="pick" aria-label="Kind" (change)="setParam('kind', $any($event.target).value || null)">
                <option value="" [selected]="filter().kind === 'all'">Issues and PRs</option>
                <option value="issue" [selected]="filter().kind === 'issue'">Issues</option>
                <option value="pr" [selected]="filter().kind === 'pr'">Pull requests</option>
              </select>
              <select class="pick" aria-label="Milestone" (change)="setParam('milestone', $any($event.target).value || null)">
                <option value="" [selected]="filter().milestone === null">Any milestone</option>
                @for (one of github()?.milestones ?? []; track one.number) {
                  <option [value]="one.number" [selected]="filter().milestone === one.number">{{ one.title }}</option>
                }
              </select>
              @if (github()?.fetchedAt) {
                <span class="tally" role="status">{{ listed().length }} {{ listed().length === 1 ? 'item' : 'items' }}</span>
              }
            </div>
          }
        </div>
        @if (pointer(); as p) {
          <div class="pointer" role="status">
            <span class="pointer-mark" aria-hidden="true"><app-icon name="board" [size]="14" /></span>
            <div class="pointer-text">
              <span class="pointer-from">Claude showed you this{{ p.from ? ' in ' + p.from : '' }}</span>
              @if (p.note) {
                <span class="pointer-note">{{ p.note }}</span>
              }
              <span class="pointer-what">{{ p.what }}</span>
            </div>
            <button type="button" class="icon-btn" (click)="shown.set(null)" title="Clear what Claude showed" aria-label="Clear what Claude showed">
              <app-icon name="x" [size]="14" />
            </button>
          </div>
        }
        @if (editError(); as e) {
          <p class="warn" role="alert">
            <app-icon name="alert" [size]="14" /><span class="grow">{{ e }}</span>
            <button type="button" class="icon-btn" (click)="editError.set(null)" title="Dismiss" aria-label="Dismiss"><app-icon name="x" [size]="13" /></button>
          </p>
        }
        @if (github(); as g) {
          @if (g.error && g.fetchedAt !== null) {
            <p class="warn" role="status"><app-icon name="alert" [size]="14" />GitHub could not be read again ({{ g.error }}): this is what was read {{ ago(g.fetchedAt) }}.</p>
          }
        }
        <div class="body" #body>
          @if (github(); as g) {
            @if (!g.enabled) {
              <div class="empty-state">
                <span class="glyph"><app-icon name="board" [size]="20" /></span>
                <h2>No GitHub here</h2>
                <p>{{ g.reason }}</p>
              </div>
            } @else if (g.fetchedAt === null) {
              @if (g.error) {
                <div class="empty-state">
                  <span class="glyph"><app-icon name="alert" [size]="20" /></span>
                  <h2>GitHub could not be read</h2>
                  <p>{{ g.error }}</p>
                  <button type="button" class="btn" (click)="refresh()">Try again</button>
                </div>
              } @else {
                <p class="loading">Reading {{ g.repo }} from GitHub…</p>
              }
            } @else {
              @switch (viewName()) {
                @case ('milestones') {
                  <div class="milestones">
                    <ul class="ms-list" aria-label="Milestones">
                      @for (m of milestoneRows(); track m.number) {
                        @if (m.firstClosed) {
                          <li class="divider">
                            <button type="button" class="fold" [attr.aria-expanded]="showClosed()" (click)="closedShown.set(!showClosed())">
                              <app-icon [name]="showClosed() ? 'chevron-down' : 'chevron-right'" [size]="12" />Closed <span class="count">{{ milestoneRows().length - (milestoneRows().indexOf(m)) }}</span>
                            </button>
                          </li>
                        }
                        @if (m.state === 'open' || showClosed()) {
                        <li>
                          <button type="button" class="ms" [class.on]="m.number === milestone()?.number" [class.closed]="m.state === 'closed'" (click)="openMilestone(m.number)" [attr.aria-pressed]="m.number === milestone()?.number">
                            <span class="ms-top">
                              <span class="ms-title ellipsis">{{ m.title }}</span>
                              <span class="pct">{{ m.percent }}%</span>
                            </span>
                            <span class="meter"><span [style.width.%]="m.percent"></span></span>
                            @if (m.open || m.due) {
                              <span class="ms-facts">
                                @if (m.open) {
                                  <span>{{ m.open }} open</span>
                                }
                                @if (m.due; as d) {
                                  <span [class.late]="d.late">{{ d.text }}</span>
                                }
                              </span>
                            }
                          </button>
                        </li>
                        }
                      } @empty {
                        <li class="none">This repository has no milestones.</li>
                      }
                    </ul>
                    <section class="ms-items" #msItems>
                      @if (milestoneOpen(); as m) {
                        <header class="ms-head">
                          <div class="ms-head-top">
                            <h2>{{ m.title }}</h2>
                            <span [class]="'pill ' + (m.state === 'open' ? 'open' : 'done')">{{ m.state === 'open' ? 'Open' : 'Closed' }}</span>
                            <a class="icon-btn" [href]="m.url" target="_blank" rel="noopener noreferrer" title="Open the milestone on GitHub" aria-label="Open the milestone on GitHub"><app-icon name="open" [size]="14" /></a>
                          </div>
                          <div class="ms-progress">
                            <span class="meter" role="img" [attr.aria-label]="m.percent + '% closed'"><span [style.width.%]="m.percent"></span></span>
                            <span class="ms-sum">
                              <b>{{ m.percent }}%</b> · {{ m.closed }} of {{ m.open + m.closed }} closed
                              @if (m.due; as d) {
                                · <span [class.late]="d.late">{{ d.text }}</span>
                              }
                            </span>
                          </div>
                          @if (m.description) {
                            <p class="ms-description">{{ m.description }}</p>
                          }
                        </header>
                        @if (listedOpen().length) {
                          <h3 class="group">Open <span class="count">{{ listedOpen().length }}</span></h3>
                          <ul class="rows" role="listbox" aria-label="Its open issues and pull requests">
                            @for (it of listedOpen(); track it.number) {
                              <ng-container *ngTemplateOutlet="row; context: { $implicit: it }" />
                            }
                          </ul>
                        }
                        @if (listedClosed().length) {
                          <h3 class="group">Closed recently <span class="count">{{ listedClosed().length }}</span></h3>
                          <ul class="rows" role="listbox" aria-label="Its recently closed issues and pull requests">
                            @for (it of listedClosed(); track it.number) {
                              <ng-container *ngTemplateOutlet="row; context: { $implicit: it }" />
                            }
                          </ul>
                        }
                        @if (!listed().length) {
                          <p class="none">
                            @if (query()) {
                              Nothing in it matches the filter.
                            } @else if (closedHidden() > 0) {
                              All {{ closedHidden() }} were closed a while ago: they are <a [href]="m.url" target="_blank" rel="noopener noreferrer">on GitHub</a>.
                            } @else {
                              Nothing in it yet.
                            }
                          </p>
                        } @else if (closedHidden() > 0) {
                          <p class="faint">And {{ closedHidden() }} closed a while ago, <a [href]="m.url" target="_blank" rel="noopener noreferrer">on GitHub</a>.</p>
                        }
                      } @else {
                        <p class="none">Choose a milestone.</p>
                      }
                    </section>
                  </div>
                }
                @case ('board') {
                  @if (board(); as b) {
                    <div class="board" role="list" [attr.aria-label]="'The board of ' + b.title">
                      @for (column of boardColumns(); track column.status) {
                        <section
                          class="column"
                          role="listitem"
                          [attr.aria-label]="column.status ?? 'No status'"
                          [class.drop]="dropOn() === column.status"
                          (dragover)="dragOver($event, column.status)"
                          (dragleave)="dragLeave($event, column.status)"
                          (drop)="dropped($event, column.status)"
                        >
                          <header>
                            <span [class]="'tone ' + column.tone" aria-hidden="true"></span>
                            <span class="ellipsis">{{ column.status ?? 'No status' }}</span>
                            <span class="count" [attr.aria-label]="column.items.length + (column.items.length === 1 ? ' item' : ' items')">{{ column.items.length }}</span>
                          </header>
                          <ul class="cards" role="listbox" [attr.aria-label]="column.status ?? 'No status'">
                            @for (it of column.items; track it.number) {
                              <li
                                class="card"
                                role="option"
                                tabindex="-1"
                                [attr.data-number]="it.number"
                                [attr.aria-selected]="it.number === selectedNumber()"
                                [class.on]="it.number === selectedNumber()"
                                [class.lit]="lit().has(it.number)"
                                [class.closed]="it.state !== 'open'"
                                [class.dragged]="dragging() === it.number"
                                draggable="true"
                                (dragstart)="dragStart($event, it.number)"
                                (dragend)="dragEnd()"
                                (click)="pick(it.number)"
                                (dblclick)="openItem(it.number)"
                              >
                                <span class="card-title">{{ it.title }}</span>
                                <span class="card-meta">
                                  @if (lit().has(it.number)) {
                                    <span class="lit-dot" role="img" aria-label="Claude showed you this" title="Claude showed you this"></span>
                                  }
                                  <span class="ref" [title]="standing(it).label + (it.kind === 'pr' ? ' pull request' : ' issue')">
                                    <app-icon [class]="'kind ' + standing(it).tone" [name]="it.kind === 'pr' ? 'pull' : 'issue'" [size]="12" />
                                    <span class="num">#{{ it.number }}</span>
                                  </span>
                                  @if (milestoneTitle(it.milestone); as title) {
                                    <span class="ms-chip" [title]="'Milestone: ' + title"><app-icon name="milestone" [size]="11" /><span class="ellipsis">{{ title }}</span></span>
                                  }
                                  @if (it.assignees.length) {
                                    <span class="people">
                                      @for (login of it.assignees.slice(0, 3); track login) {
                                        <span class="initials" [title]="login">{{ initials(login) }}</span>
                                      }
                                    </span>
                                  }
                                </span>
                                @if (it.labels.length) {
                                  <span class="card-labels">
                                    @for (label of it.labels.slice(0, 3); track label.name) {
                                      <app-gh-label [label]="label" />
                                    }
                                    @if (it.labels.length > 3) {
                                      <span class="more" [title]="labelNames(it.labels.slice(3))">+{{ it.labels.length - 3 }}</span>
                                    }
                                  </span>
                                }
                              </li>
                            } @empty {
                              <li class="none">{{ query() ? 'Nothing matches.' : 'Empty' }}</li>
                            }
                          </ul>
                        </section>
                      }
                    </div>
                  } @else {
                    <div class="empty-state">
                      <span class="glyph"><app-icon name="board" [size]="20" /></span>
                      <h2>No board</h2>
                      <p>No GitHub Project holds this repository's issues. The milestones and the list have them all.</p>
                    </div>
                  }
                }
                @case ('issues') {
                  <ul class="rows table" role="listbox" aria-label="Issues and pull requests">
                    @for (it of listed(); track it.number) {
                      <ng-container *ngTemplateOutlet="row; context: { $implicit: it }" />
                    } @empty {
                      <li class="none">{{ query() || filter().milestone !== null || filter().kind !== 'all' ? 'Nothing matches the filter.' : 'Nothing here.' }}</li>
                    }
                  </ul>
                  @if (filter().state !== 'open') {
                    <p class="faint">Closed: the {{ recentlyClosed() }} most recently closed or merged are here; the rest are on GitHub.</p>
                  }
                }
              }
            }
          } @else if (loadError(); as e) {
            <div class="empty-state">
              <span class="glyph"><app-icon name="alert" [size]="20" /></span>
              <h2>GitHub could not be read</h2>
              <p>{{ e }}</p>
              <button type="button" class="btn" (click)="load(projectId())">Try again</button>
            </div>
          } @else {
            <p class="loading">Reading GitHub…</p>
          }
        </div>
      </div>
      <ng-template dockTab="chat" fill>
        <app-docked-chat [projectId]="projectId()" [chatId]="chatId()" view="github" [selection]="selectedLabel()" [intro]="intro()" (ask)="askAbout()" />
      </ng-template>
      <ng-template dockTab="item">
        <app-github-item [projectId]="projectId()" [number]="selectedNumber()" [item]="selected()" [github]="github()" (select)="pick($event)" (change)="change($event.number, $event.change)" />
      </ng-template>
    </app-workbench>
    <ng-template #row let-it>
      <li
        class="row"
        role="option"
        tabindex="-1"
        [attr.data-number]="it.number"
        [attr.aria-selected]="it.number === selectedNumber()"
        [class.on]="it.number === selectedNumber()"
        [class.lit]="lit().has(it.number)"
        [class.closed]="it.state !== 'open'"
        (click)="pick(it.number)"
        (dblclick)="openItem(it.number)"
      >
        @if (lit().has(it.number)) {
          <span class="lit-dot" role="img" aria-label="Claude showed you this" title="Claude showed you this"></span>
        }
        <app-icon [class]="'kind ' + standing(it).tone" [name]="it.kind === 'pr' ? 'pull' : 'issue'" [size]="14" [attr.title]="standing(it).label" />
        <span class="num">#{{ it.number }}</span>
        <span class="row-title">
          <span class="ellipsis" [title]="it.title">{{ it.title }}</span>
          @for (label of it.labels.slice(0, 2); track label.name) {
            <app-gh-label [label]="label" />
          }
          @if (it.labels.length > 2) {
            <span class="more" [title]="labelNames(it.labels.slice(2))">+{{ it.labels.length - 2 }}</span>
          }
        </span>
        @if (layout.wide()) {
          @if (viewName() === 'issues') {
            <span class="row-ms">
              @if (milestoneTitle(it.milestone); as title) {
                <app-icon name="milestone" [size]="11" /><span class="ellipsis" [title]="'Milestone: ' + title">{{ title }}</span>
              }
            </span>
          }
          @if (anyAssigned()) {
            <span class="people">
              @for (login of it.assignees.slice(0, 2); track login) {
                <span class="initials" [title]="login">{{ initials(login) }}</span>
              }
            </span>
          }
          <span class="when">{{ since(it.updatedAt, now()) }}</span>
        }
      </li>
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    .gh-surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--bg); }
    .toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2); flex: none; padding: var(--s2) var(--s3); border-bottom: 1px solid var(--border); }
    .filter { flex: 1 1 200px; max-width: 360px; min-width: 150px; }
    .filter input { height: 30px; }
    /* The list's own filters: a row of their own under the views, not wherever the wrap puts them. */
    .filters { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2); flex-basis: 100%; min-width: 0; }
    .seg.compact button { height: 22px; padding: 0 9px; font-size: var(--fs-sm); }
    .filters .pick { height: 28px; }
    .tally { margin-left: auto; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .pick { height: 30px; max-width: 200px; padding: 0 26px 0 var(--s2); border: 1px solid var(--border); border-radius: var(--r); background: var(--surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E") no-repeat right 8px center / 12px; color: var(--text); font-size: var(--fs-sm); appearance: none; }
    .pick:hover { border-color: var(--border-strong); }
    .pick:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .read { color: var(--faint); font-size: var(--fs-xs); white-space: nowrap; margin-left: auto; }
    .turning app-icon { animation: spin 1s linear infinite; }
    .pointer { display: flex; align-items: flex-start; gap: 10px; flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); line-height: 1.45; }
    .pointer-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); background: var(--surface-2); border: 1px solid var(--border); color: var(--current); }
    .pointer-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pointer-from { color: var(--muted); font-size: var(--fs-xs); }
    .pointer-note { color: var(--text); font-weight: 560; overflow-wrap: anywhere; }
    .pointer-what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .pointer .icon-btn { flex: none; width: 26px; height: 26px; }
    .warn { display: flex; align-items: center; gap: var(--s2); flex: none; margin: 0; padding: 6px var(--s3); background: var(--waiting-soft); color: var(--waiting); font-size: var(--fs-sm); border-bottom: 1px solid var(--waiting-line); }
    .warn .icon-btn { width: 22px; height: 22px; color: inherit; }
    .grow { flex: 1; min-width: 0; }
    /* The views scroll here; the board fills it, and scrolls inside its columns. */
    .body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; }
    .body > * { flex-shrink: 0; }
    .body > .board { flex: 1 1 0; min-height: 0; }
    .loading, .none, .faint { color: var(--faint); font-size: var(--fs-sm); }
    .loading { padding: var(--s6) var(--s4); text-align: center; }
    .none { list-style: none; margin: 0; padding: var(--s2) 0; }
    .none a, .faint a { color: var(--accent); }
    .faint { margin: var(--s2) 0 0; }
    .late { color: var(--waiting); font-weight: 600; }
    .pill { display: inline-flex; align-items: center; flex: none; height: 20px; padding: 0 8px; border-radius: 999px; font-size: var(--fs-xs); font-weight: 600; }
    .pill.open { background: var(--added-soft); color: var(--add-text); }
    .pill.done { background: var(--accent-soft); color: var(--accent-strong); }
    .count { min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--surface-3); color: var(--muted); font-size: var(--fs-xs); font-weight: 500; line-height: 18px; text-align: center; font-variant-numeric: tabular-nums; letter-spacing: 0; text-transform: none; }

    /* Milestones: the list of them, and the one open beside it. */
    .milestones { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); flex: 1 0 auto; }
    .ms-list { list-style: none; margin: 0; padding: var(--s2); border-right: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
    .ms-list .divider { padding: var(--s2) 0 0; }
    .fold { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 10px; border: 0; border-radius: var(--r-sm); background: none; color: var(--faint); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; text-align: left; }
    .fold:hover { background: var(--surface-2); color: var(--muted); }
    .ms-list .none { padding: var(--s2); }
    .ms { display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 7px 10px 8px; border: 1px solid transparent; border-radius: var(--r); background: none; color: var(--text); text-align: left; font-size: var(--fs-ui); transition: background var(--t-fast) var(--ease); }
    .ms:hover { background: var(--surface-2); }
    .ms.on { background: var(--surface); border-color: var(--border); box-shadow: var(--shadow-sm); }
    .ms.closed .ms-title { color: var(--muted); font-weight: 500; }
    .ms.closed .meter > span { background: var(--ink-3); }
    .ms-top { display: flex; align-items: baseline; gap: var(--s2); }
    .ms-title { flex: 1; min-width: 0; font-weight: 600; color: var(--text-strong); }
    .pct { color: var(--muted); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .ms .meter { display: block; height: 4px; }
    .ms-facts { display: flex; flex-wrap: wrap; gap: 2px var(--s2); color: var(--muted); font-size: var(--fs-xs); }
    .ms-items { min-width: 0; max-width: 1040px; padding: var(--s4) var(--s5) var(--s6); }
    .ms-head { display: flex; flex-direction: column; gap: 10px; padding-bottom: var(--s2); }
    .ms-head-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .ms-head h2 { margin: 0; min-width: 0; font-size: var(--fs-xl); font-weight: 650; letter-spacing: -0.01em; line-height: 1.2; overflow-wrap: anywhere; }
    .ms-head-top .icon-btn { margin-left: auto; }
    .ms-progress { display: flex; flex-direction: column; gap: 6px; }
    .ms-progress .meter { display: block; max-width: 440px; }
    .ms-sum { color: var(--muted); font-size: var(--fs-sm); }
    .ms-sum b { color: var(--text-strong); font-weight: 650; }
    .ms-description { margin: 0; max-width: 72ch; color: var(--muted); font-size: var(--fs-ui); line-height: 1.5; white-space: pre-line; }
    .group { display: flex; align-items: center; gap: 6px; margin: var(--s4) 0 var(--s2); color: var(--muted); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }

    /* A list of items: the app's card of rows. */
    .rows { list-style: none; margin: 0; padding: 0; container-type: inline-size; }
    .rows.table { margin: var(--s3); }
    .rows .none { padding: var(--s3); }
    .rows.table + .faint { margin: 0 var(--s3) var(--s4); }
    .row { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 6px var(--s3); cursor: default; font-size: var(--fs-ui); outline: none; transition: background var(--t-fast) var(--ease); }
    .row:hover { background: var(--surface-2); }
    .row { position: relative; }
    .row.on { background: var(--accent-soft); }
    /* What Claude showed: a dot in its colour, by the item (the bar above says what and why). */
    .lit-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--current); }
    .row .lit-dot { position: absolute; left: 4px; top: calc(50% - 3px); }
    .row.closed .row-title > .ellipsis { color: var(--muted); }
    .num { color: var(--muted); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; flex: none; }
    .row .num { width: 44px; }
    .row-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; }
    .row-title > .ellipsis { min-width: 0; flex: 0 1 auto; color: var(--text-strong); }
    /* Labels stay whole: the title gives way, and a narrow list drops them (below). */
    .row-title app-gh-label { flex: none; }
    .row-ms { flex: none; display: inline-flex; align-items: center; gap: 4px; width: 132px; min-width: 0; color: var(--muted); font-size: var(--fs-sm); }
    .row-ms app-icon { flex: none; color: var(--faint); }
    .row .people { flex: none; width: 46px; justify-content: flex-end; }
    .more { flex: none; color: var(--muted); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    /* A narrow list keeps the titles: labels, people and the milestone give way first. */
    @container (max-width: 620px) {
      .row app-gh-label, .row .more, .row .people, .row-ms { display: none; }
    }
    @container (max-width: 380px) {
      .row .when { display: none; }
    }
    .when { flex: none; width: 70px; text-align: right; color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .kind { flex: none; }
    .kind.open { color: var(--added); }
    .kind.merged, .kind.done { color: var(--accent); }
    .kind.shut, .kind.draft { color: var(--faint); }
    .people { display: inline-flex; gap: 2px; }
    .initials { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--surface-3); color: var(--text); font-size: 9px; font-weight: 650; letter-spacing: 0.02em; flex: none; }

    /* The board: columns that share the width, each scrolling its own cards. */
    .board { display: flex; gap: var(--s3); padding: var(--s3); overflow-x: auto; }
    .column { flex: 1 0 248px; max-width: 360px; display: flex; flex-direction: column; min-height: 0; border-radius: var(--r-lg); background: var(--surface-2); transition: background var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease); }
    .column header { display: flex; align-items: center; gap: var(--s2); flex: none; padding: 10px var(--s3) var(--s2); font-weight: 600; font-size: var(--fs-ui); color: var(--text-strong); }
    .column header .count { margin-left: auto; }
    .tone { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--faint); }
    .tone.green { background: var(--added); }
    .tone.yellow, .tone.orange { background: var(--waiting); }
    .tone.blue { background: var(--accent); }
    .tone.purple, .tone.pink { background: var(--current); }
    .tone.red { background: var(--danger); }
    .cards { list-style: none; flex: 1; min-height: 0; margin: 0; padding: 2px var(--s2) var(--s2); display: flex; flex-direction: column; gap: 6px; overflow-y: auto; }
    .cards .none { padding: var(--s1) var(--s1) var(--s2); }
    .card { display: flex; flex-direction: column; gap: 6px; flex: none; padding: 9px 11px 10px; border: 1px solid var(--border); border-radius: var(--r); background: var(--surface); box-shadow: var(--shadow-sm); cursor: default; outline: none; font-size: var(--fs-ui); transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease), opacity var(--t-fast) var(--ease); }
    .card:hover { border-color: var(--border-strong); }
    .card.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .card.closed .card-title { color: var(--muted); }
    .card[draggable='true'] { cursor: grab; }
    .card.dragged { opacity: 0.45; }
    .column.drop { background: var(--accent-soft); }
    .card-title { color: var(--text-strong); font-weight: 500; line-height: 1.4; overflow-wrap: anywhere; }
    .card-meta { display: flex; align-items: center; gap: 10px; min-width: 0; color: var(--muted); font-size: var(--fs-xs); }
    .ref { display: inline-flex; align-items: center; gap: 4px; flex: none; }
    .card-meta .num { font-size: var(--fs-xs); }
    .ms-chip { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
    .ms-chip app-icon { flex: none; color: var(--faint); }
    .card-meta .people { margin-left: auto; }
    .card-labels { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }

    @media (max-width: 999px) {
      .toolbar { padding: var(--s2); }
      .filter { flex: 1 1 100%; max-width: none; order: 5; }
      .filters { order: 6; }
      .milestones { grid-template-columns: minmax(0, 1fr); }
      .ms-list { border-right: 0; border-bottom: 1px solid var(--border); }
      .ms-items { padding: var(--s3) var(--s3) var(--s5); }
      .rows.table { margin: var(--s2); }
      .column { flex: 0 0 84vw; max-width: none; }
      .board { scroll-snap-type: x mandatory; scroll-padding: var(--s3); }
      .column { scroll-snap-align: start; }
    }
  `,
})
export class GitHubPage implements OnDestroy {
  readonly projectId = input.required<string>();
  /** The workflow whose Claude shows things here; null on the project's own GitHub. */
  readonly chatId = input<string | null>(null);
  private readonly address = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  private param(name: string): string | undefined {
    return this.address().get(name) ?? undefined;
  }
  /** `?view=`: milestones, board or issues. */
  readonly view = computed(() => this.param('view'));
  /** `?milestone=`: the milestone open, by number (and the list's filter). */
  readonly milestoneParam = computed(() => this.param('milestone'));
  /** `?project=`: the Project whose board is open, by number. */
  readonly projectParam = computed(() => this.param('project'));
  /** `?item=`: the issue or pull request selected. */
  readonly item = computed(() => this.param('item'));
  /** `?q=`: the filter. */
  readonly q = computed(() => this.param('q'));
  /** `?state=`: the list's open (the default), closed or all. */
  readonly state = computed(() => this.param('state'));
  /** `?kind=`: the list's issues or pull requests (both by default). */
  readonly kind = computed(() => this.param('kind'));

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly workspace = inject(Workspace);
  private readonly live = inject(Live);
  private readonly shows = inject(Shows);
  private readonly links = inject(GitHubLinks);
  private readonly sight = inject(Sight);
  private readonly injector = inject(Injector);
  protected readonly layout = inject(Layout);
  private readonly bench = viewChild.required(Workbench);
  private readonly docked = viewChild(DockedChat);
  private readonly filterBox = viewChild<ElementRef<HTMLInputElement>>('filterBox');
  private readonly bodyEl = viewChild<ElementRef<HTMLElement>>('body');
  private readonly msItems = viewChild<ElementRef<HTMLElement>>('msItems');

  protected readonly views = VIEWS;
  protected readonly states = [
    { id: 'open', label: 'Open' },
    { id: 'closed', label: 'Closed' },
    { id: 'all', label: 'All' },
  ] as const;
  protected readonly tabs = computed<DockTab[]>(() => [
    this.chatId() === null
      ? { id: 'chat', label: 'Ask', icon: 'chat', title: 'A starts a workflow about the selected issue' }
      : { id: 'chat', label: 'Chat', icon: 'chat', title: "The workflow's chat: A asks it about the selected issue" },
    { id: 'item', label: 'Item', icon: 'issue', title: 'The selected issue or pull request in full (Enter)' },
  ]);
  /** Without a keyboard there is no A: a tapped issue is offered at the top of this tab. */
  protected readonly intro = computed<DockIntro>(() => {
    const keys = this.layout.desktop();
    return this.chatId() === null
      ? {
          icon: 'board',
          title: 'Plan with Claude',
          text: keys ? 'Select an issue and press A to start a workflow about it.' : 'Tap an issue, then Start a workflow about it here.',
        }
      : {
          icon: 'board',
          title: 'Plan with Claude',
          text: 'The workflow’s chat, beside the project’s GitHub. Claude can show you issues here, and change them with gh; this reads GitHub again when it is done.',
          hint: keys ? 'Select an issue and press A to ask about it.' : 'Tap an issue, then Ask about it here.',
        };
  });
  protected readonly ago = ago;
  protected readonly since = since;
  protected readonly initials = initials;
  protected readonly standing = standing;
  protected readonly labelNames = (labels: readonly { name: string }[]): string => labels.map((label) => label.name).join(', ');

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  /** The project's GitHub: as read when the page opened, then as the stream tells it. */
  private readonly loaded = signal<GitHubView | null>(null);
  protected readonly github = this.loaded.asReadonly();
  protected readonly loadError = signal<string | null>(null);
  protected readonly now = signal(Date.now());

  /** The view in the URL; else the board when there is one, the milestones when there are, else the list. */
  protected readonly viewName = computed<GitHubViewName>(() => {
    const view = this.view();
    if (isView(view)) return view;
    const github = this.github();
    if (this.milestoneParam() === undefined && github?.projects.some((project) => !project.closed)) return 'board';
    return this.milestoneParam() !== undefined || (github?.milestones.length ?? 0) > 0 ? 'milestones' : 'issues';
  });
  /** The filter box: as typed, and in the URL a moment later. */
  protected readonly query = linkedSignal(() => this.q() ?? '');
  protected readonly filter = computed<ItemFilter>(() => {
    const state = this.state();
    const kind = this.kind();
    return {
      state: state === 'closed' || state === 'all' ? state : 'open',
      kind: kind === 'issue' || kind === 'pr' ? kind : 'all',
      milestone: this.viewName() === 'issues' ? numberParam(this.milestoneParam()) : null,
      query: this.query(),
    };
  });
  protected readonly selectedNumber = computed(() => numberParam(this.item()));
  protected readonly selected = computed(() => this.github()?.items.find((item) => item.number === this.selectedNumber()) ?? null);
  protected readonly selectedLabel = computed(() => {
    const item = this.selected();
    return item === null ? null : `#${item.number} ${item.title}`;
  });

  protected readonly openProjects = computed(() => (this.github()?.projects ?? []).filter((project) => !project.closed));
  /** The milestone open: the one in the URL, else the first open one. */
  protected readonly milestone = computed(() => {
    const milestones = this.github()?.milestones ?? [];
    const asked = numberParam(this.milestoneParam());
    return milestones.find((milestone) => milestone.number === asked) ?? milestones.find((milestone) => milestone.state === 'open') ?? milestones[0] ?? null;
  });
  protected readonly milestoneRows = computed(() => {
    const now = this.now();
    const milestones = this.github()?.milestones ?? [];
    const firstClosed = milestones.findIndex((milestone) => milestone.state === 'closed');
    return milestones.map((milestone, at) => ({
      ...milestone,
      percent: Math.round(progress(milestone) * 100),
      due: due(milestone.dueOn, now, milestone.state === 'open'),
      firstClosed: at === firstClosed && at > 0,
    }));
  });
  /** The board open: the Project in the URL, else the repository's first. */
  protected readonly board = computed(() => {
    const projects = this.openProjects();
    const asked = numberParam(this.projectParam());
    return projects.find((project) => project.number === asked) ?? projects[0] ?? null;
  });
  protected readonly boardColumns = computed(() => {
    const board = this.board();
    if (board === null) return [];
    const items = filterItems(this.github()?.items ?? [], { state: 'all', kind: 'all', milestone: null, query: this.query() });
    return columns(board, items);
  });
  /** The rows of the milestone open, or of the list, in order. */
  protected readonly listed = computed(() => {
    const items = this.github()?.items ?? [];
    if (this.viewName() === 'milestones') {
      const milestone = this.milestone();
      if (milestone === null) return [];
      return filterItems(items, { state: 'all', kind: 'all', milestone: milestone.number, query: this.query() }).sort(byOpenThenRecent);
    }
    return filterItems(items, this.filter()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
  /** The closed milestones shown or folded, as the person chose; else shown only while one of them is open. */
  protected readonly closedShown = signal<boolean | null>(null);
  protected readonly showClosed = computed(() => this.closedShown() ?? (this.milestone()?.state === 'closed' || !this.milestoneRows().some((row) => row.firstClosed)));
  /** Whether anyone listed is assigned: else the list has no column of people, and the titles get the room. */
  protected readonly anyAssigned = computed(() => this.listed().some((item) => item.assignees.length > 0));
  /** The milestone open as its row shows it: how far it is and when it is due. */
  protected readonly milestoneOpen = computed(() => this.milestoneRows().find((row) => row.number === this.milestone()?.number) ?? null);
  /** The rows of the milestone open, the open apart from the closed (in that order, as ↑ ↓ go). */
  protected readonly listedOpen = computed(() => this.listed().filter((item) => item.state === 'open'));
  protected readonly listedClosed = computed(() => this.listed().filter((item) => item.state !== 'open'));
  /** The closed of the milestone open that are not among those read (the recently closed only). */
  protected readonly closedHidden = computed(() => {
    const milestone = this.milestone();
    if (milestone === null || this.query()) return 0;
    const listed = (this.github()?.items ?? []).filter((item) => item.milestone === milestone.number && item.state !== 'open').length;
    return Math.max(0, milestone.closed - listed);
  });
  protected readonly recentlyClosed = computed(() => (this.github()?.items ?? []).filter((item) => item.state !== 'open').length);
  /** What is in sight, in order: the rows, or the board's cards column by column. */
  protected readonly visible = computed<GitHubItem[]>(() => (this.viewName() === 'board' ? this.boardColumns().flatMap((column) => column.items) : this.listed()));

  protected readonly readLabel = computed(() => {
    const github = this.github();
    if (github === null || !github.enabled) return '';
    if (github.refreshing) return 'Reading…';
    this.now();
    return github.fetchedAt === null ? '' : `Read ${ago(github.fetchedAt)}`;
  });
  protected readonly readTitle = computed(() => {
    const github = this.github();
    return github?.fetchedAt ? `Read from GitHub at ${new Date(github.fetchedAt).toLocaleTimeString()}; again when a chat of the project ends a turn` : '';
  });

  /** What a chat's Claude last showed here, and the items it lit. */
  protected readonly shown = signal<GitHubShow | null>(null);
  protected readonly lit = computed<ReadonlySet<number>>(() => new Set((this.shown()?.lit ?? []).map((item) => item.number)));
  protected readonly pointer = computed(() => {
    const show = this.shown();
    if (show === null) return null;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    const lit = show.lit.map((item) => `#${item.number} ${item.title}`).join(', ');
    const where = show.where.charAt(0).toUpperCase() + show.where.slice(1);
    return { from: from === '' ? '' : `“${from}”`, note: show.note, what: lit === '' ? where : `${where}: ${lit}` };
  });
  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;
  private told: string | null = null;
  private readonly clock = setInterval(() => this.now.set(Date.now()), 30_000);
  /** What GitHub refused of the person's last change, for them to read. */
  protected readonly editError = signal<string | null>(null);
  /** The changes made and not yet answered: laid over whatever the stream tells meanwhile, so nothing jumps back. */
  private pending: { number: number; change: GitHubEdit }[] = [];
  /** The card being dragged, and the column it is over (null: No status; undefined: none). */
  protected readonly dragging = signal<number | null>(null);
  protected readonly dropOn = signal<string | null | undefined>(undefined);
  private typed: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // Read the project's GitHub when the page opens, again when it is a while old.
    effect(() => {
      const projectId = this.projectId();
      untracked(() => {
        this.loaded.set(null);
        void this.load(projectId);
      });
    });
    // Then the stream: a read starting, and its result.
    effect(() => {
      const path = this.project()?.path;
      const told = path === undefined ? undefined : this.live.github().get(path);
      if (told !== undefined) untracked(() => this.loaded.set(this.withPending(told)));
    });
    // A show asked for from this workflow's card, once GitHub is read.
    effect(() => {
      const chatId = this.chatId();
      if (chatId === null || this.github()?.fetchedAt == null || this.shows.askedGitHub() === null) return;
      untracked(() => {
        const show = this.shows.takeGitHub(chatId);
        if (show !== null) this.apply(show);
      });
    });
    // An issue or pull request a link opened (in a chat, or in an item here): selected, and in sight in the Item tab.
    effect(() => {
      const projectId = this.projectId();
      if (this.links.asked() === null) return;
      untracked(() => {
        const number = this.links.take(projectId);
        if (number === null) return;
        afterNextRender(
          () => {
            this.bench().show('item');
            this.reveal(number);
          },
          { injector: this.injector },
        );
      });
    });
    // What the workflow's Claude shows on GitHub, while it is open: here, in place.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'github' || path === undefined || told.projectPath !== path || told.show === this.lastTold) return;
      if (told.show.chatId !== this.chatId()) return;
      this.lastTold = told.show;
      const show = told.show;
      untracked(() => this.apply(show));
    });
    // What the person has in sight, for Claude to ask about (github_view).
    effect(() => {
      const projectId = this.projectId();
      const sight = this.sightNow();
      untracked(() => {
        if (this.told !== null && this.told !== projectId) this.sight.publish(this.told, 'github', null);
        this.told = projectId;
        if (sight !== null) this.sight.publish(projectId, 'github', sight);
      });
    });
    effect(() => {
      document.title = `GitHub · ${this.project()?.name ?? 'Project'}`;
    });
  }

  ngOnDestroy(): void {
    clearInterval(this.clock);
    clearTimeout(this.typed);
    if (this.told !== null) this.sight.publish(this.told, 'github', null);
  }

  private sightNow(): GitHubSight | null {
    const github = this.github();
    if (github === null || !github.enabled) return null;
    const view = this.viewName();
    const milestone = view === 'milestones' ? this.milestone() : view === 'issues' ? (github.milestones.find((one) => one.number === this.filter().milestone) ?? null) : null;
    const board = view === 'board' ? this.board() : null;
    const selected = this.selected();
    return {
      view,
      milestone: milestone === null ? null : { number: milestone.number, title: milestone.title },
      project: board === null ? null : { number: board.number, title: board.title },
      query: this.query(),
      selected: selected === null ? null : { number: selected.number, title: selected.title, kind: selected.kind, state: standing(selected).label.toLowerCase() },
      visible: this.visible().slice(0, 100).map((item) => ({ number: item.number, title: item.title, state: item.state })),
    };
  }

  async load(projectId: string): Promise<void> {
    this.loadError.set(null);
    try {
      const github = await this.api.github(projectId, true);
      if (projectId !== this.projectId()) return;
      // The stream may have told of a newer read meanwhile.
      const current = this.loaded();
      if (current === null || (current.fetchedAt ?? 0) <= (github.fetchedAt ?? 0)) this.loaded.set(this.withPending(github));
    } catch (error) {
      if (projectId === this.projectId()) this.loadError.set(error instanceof Error ? error.message : String(error));
    }
  }

  private withPending(view: GitHubView): GitHubView {
    return this.pending.reduce((shown, made) => applyEdit(shown, made.number, made.change), view);
  }

  /**
   * Changes an item on GitHub: at once on the surface, then as the hub answers. What GitHub refuses is said, and the
   * surface goes back to what the hub has.
   */
  async change(number: number, change: GitHubEdit): Promise<void> {
    const before = this.loaded();
    if (before === null || applyEdit(before, number, change) === before) return;
    const made = { number, change };
    this.pending.push(made);
    this.loaded.set(applyEdit(before, number, change));
    this.editError.set(null);
    const projectId = this.projectId();
    try {
      const answered = await this.api.editGitHub(projectId, number, change);
      this.pending = this.pending.filter((one) => one !== made);
      if (projectId === this.projectId()) this.loaded.set(this.withPending(answered));
    } catch (error) {
      this.pending = this.pending.filter((one) => one !== made);
      if (projectId !== this.projectId()) return;
      this.editError.set(`#${number}: ${error instanceof Error ? error.message : String(error)}`);
      try {
        this.loaded.set(this.withPending(await this.api.github(projectId)));
      } catch {
        this.loaded.set(this.withPending(before));
      }
    }
  }

  protected dragStart(event: DragEvent, number: number): void {
    this.dragging.set(number);
    event.dataTransfer?.setData('text/plain', `#${number}`);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  protected dragEnd(): void {
    this.dragging.set(null);
    this.dropOn.set(undefined);
  }

  /** A column takes a card that is not in it already. */
  protected dragOver(event: DragEvent, status: string | null): void {
    const number = this.dragging();
    const board = this.board();
    if (number === null || board === null) return;
    const placed = this.github()?.items.find((item) => item.number === number)?.projects.find((found) => found.project === board.number);
    if (placed === undefined || placed.status === status) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropOn.set(status);
  }

  protected dragLeave(event: DragEvent, status: string | null): void {
    const into = event.relatedTarget;
    if (into instanceof Node && (event.currentTarget as HTMLElement).contains(into)) return;
    if (this.dropOn() === status) this.dropOn.set(undefined);
  }

  protected dropped(event: DragEvent, status: string | null): void {
    event.preventDefault();
    const number = this.dragging();
    const board = this.board();
    this.dragEnd();
    if (number === null || board === null) return;
    void this.change(number, { project: board.number, status });
    this.pick(number);
  }

  /** Shift+← or Shift+→: the selected card to the Status before or after. */
  private shift(delta: number): boolean {
    const board = this.board();
    const item = this.selected();
    if (this.viewName() !== 'board' || board === null || item === null) return false;
    const placed = item.projects.find((found) => found.project === board.number);
    if (placed === undefined) return false;
    const status = moveStatus(board.statuses.map((found) => found.name), placed.status, delta);
    if (status === undefined) return true;
    void this.change(item.number, { project: board.number, status });
    this.reveal(item.number);
    return true;
  }

  protected refresh(): void {
    this.api.refreshGitHub(this.projectId()).catch((error: unknown) => this.loadError.set(error instanceof Error ? error.message : String(error)));
  }

  /** Puts a show on the surface: its view, milestone or board, and its items lit. The selection stays the person's. */
  private apply(show: GitHubShow): void {
    this.shown.set(show);
    const params: Record<string, string | number | null> = { view: show.view, milestone: null, project: null };
    if (show.view === 'milestones') params['milestone'] = show.milestone;
    if (show.view === 'board') params['project'] = show.project;
    if (show.view === 'issues') {
      // Lit items show in the list whatever their state.
      const states = new Set(show.lit.map((item) => this.github()?.items.find((one) => one.number === item.number)?.state === 'open'));
      params['state'] = states.has(false) ? 'all' : null;
      params['kind'] = null;
    }
    this.query.set('');
    params['q'] = null;
    void this.router.navigate([], { relativeTo: this.route, queryParams: params, queryParamsHandling: 'merge' }).then(() => {
      const first = show.lit[0]?.number;
      if (first !== undefined) this.reveal(first);
    });
  }

  protected setView(view: GitHubViewName): void {
    const params: Record<string, string | null> = { view };
    // The milestone filter of the list is not the milestone open, nor the other way round.
    if (view !== this.viewName()) params['milestone'] = view === 'milestones' ? (this.milestone()?.number.toString() ?? null) : null;
    void this.router.navigate([], { relativeTo: this.route, queryParams: params, queryParamsHandling: 'merge' });
  }

  protected setParam(name: 'state' | 'kind' | 'milestone' | 'project' | 'q', value: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { [name]: value }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected setQuery(value: string): void {
    this.query.set(value);
    clearTimeout(this.typed);
    this.typed = setTimeout(() => this.setParam('q', value || null), 400);
  }

  /** Opens a milestone; on a phone, where it shows under the list, it is brought into sight. */
  protected openMilestone(number: number): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: 'milestones', milestone: number }, queryParamsHandling: 'merge' }).then(() => {
      if (!this.layout.wide()) afterNextRender(() => this.msItems()?.nativeElement.scrollIntoView({ block: 'start' }), { injector: this.injector });
    });
  }

  /** Selects an item; on a phone it opens too, in the sheet at half its height, with the list in sight above it. */
  protected pick(number: number | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { item: number }, queryParamsHandling: 'merge', replaceUrl: true });
    if (number !== null && !this.layout.wide()) this.bench().show('item');
  }

  /** Opens an item to read it: in the dock, or on a phone in all of the sheet. */
  protected openItem(number: number): void {
    this.pick(number);
    this.bench().show('item', 'full');
  }

  protected milestoneTitle(number: number | null): string | null {
    return number === null ? null : (this.github()?.milestones.find((milestone) => milestone.number === number)?.title ?? null);
  }

  /** Scrolls an item into sight. */
  private reveal(number: number): void {
    afterNextRender(() => this.bodyEl()?.nativeElement.querySelector(`[data-number="${number}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), { injector: this.injector });
  }

  /** Puts the selected issue or pull request into the box of the workflow's chat; on the project's, a new workflow's. */
  protected askAbout(): void {
    const item = this.selected();
    if (item === null) return;
    const about = aboutItem(item);
    this.bench().show('chat');
    const docked = this.docked();
    if (docked !== undefined) docked.draft(about);
    else afterNextRender(() => this.docked()?.draft(about), { injector: this.injector });
  }

  /** ↑ ↓ through the rows, or a column of the board; ← → between the board's columns, or the milestones. */
  private move(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): boolean {
    const current = this.selectedNumber();
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const delta = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
    let next: number | null = null;
    if (this.viewName() === 'board') {
      next = boardStep(this.boardColumns().map((column) => column.items.map((item) => item.number)), current, key);
    } else if (vertical) {
      next = step(this.listed().map((item) => item.number), current, delta);
    } else if (this.viewName() === 'milestones') {
      const milestones = this.github()?.milestones ?? [];
      const at = milestones.findIndex((milestone) => milestone.number === this.milestone()?.number);
      const milestone = milestones[Math.min(milestones.length - 1, Math.max(0, at + delta))];
      if (milestone === undefined) return false;
      if (milestone.state === 'closed' && this.closedShown() === false) this.closedShown.set(true);
      void this.router.navigate([], { relativeTo: this.route, queryParams: { view: 'milestones', milestone: milestone.number, item: null }, queryParamsHandling: 'merge', replaceUrl: true });
      return true;
    } else return false;
    if (next === null) return false;
    void this.router.navigate([], { relativeTo: this.route, queryParams: { item: next }, queryParamsHandling: 'merge', replaceUrl: true });
    this.reveal(next);
    return true;
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.docked()?.wantsKey(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || event.defaultPrevented) return;
    if (event.key === 'a' || event.key === 'A') {
      if (this.selected() === null) return;
      event.preventDefault();
      this.askAbout();
    } else if (event.key === '/') {
      event.preventDefault();
      this.filterBox()?.nativeElement.focus();
    } else if (event.key === 'Enter') {
      const item = this.selectedNumber();
      if (item === null || (event.target instanceof HTMLElement && event.target.closest('button, a'))) return;
      event.preventDefault();
      this.openItem(item);
    } else if (event.key === 'Escape') {
      if (this.selectedNumber() === null) return;
      event.preventDefault();
      this.pick(null);
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.shiftKey) {
      if (event.target instanceof HTMLElement && event.target.closest('.dock, [role="menu"]')) return;
      if (this.shift(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault();
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      if (event.target instanceof HTMLElement && event.target.closest('.dock, [role="menu"]')) return;
      if (this.move(event.key)) event.preventDefault();
    }
  }
}
