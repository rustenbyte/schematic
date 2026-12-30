import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ContextMenu, type MenuEntry } from '../context-menu';
import { ago, needsYou, plain, stateOf, waitsFor } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { SidebarToggle } from '../sidebar-toggle';
import { Workspace } from '../workspace';
import { ArchiveDone, PickBar, Picking, PickRow, RowOf } from './pick-workflows';
import { ProjectList } from './projects';

/**
 * Home: what needs you, then the workflows. On a wide screen the Overview, with the latest workflows anywhere and every
 * project; on a phone its Workflows section, with every workflow (Projects, Usage and Settings are sections of their own).
 */
@Component({
  selector: 'app-overview',
  imports: [RouterLink, Limits, Icon, SidebarToggle, ProjectList, NgTemplateOutlet, ArchiveDone, PickBar, PickRow, RowOf],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (layout.wide()) {
        <span class="title pad">Overview</span>
      } @else {
        <span class="brand"><span class="mark"><app-icon name="logo" [size]="24" [stroke]="1.4" /></span> <span class="title">schematic</span></span>
        <app-limits />
      }
    </header>
    <main class="page">
      @if (workspace.error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ workspace.error() }}</p>
      }
      @if (waiting().length) {
        <h2 class="section-title"><app-icon name="alert" [size]="13" /> Needs you <span class="n">{{ waiting().length }}</span></h2>
        <div class="list">
          @for (chat of waiting(); track chat.id) {
            <a class="card row attention" [routerLink]="['/c', chat.id]">
              <span class="dot waiting"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="meta"><span class="ellipsis">{{ projectName(chat.projectId) }} · {{ waitsFor(chat) }}</span></span>
              </span>
              <span class="go">{{ stateOf(chat).label === 'Work to accept' ? 'Review' : 'Answer' }} <app-icon name="chevron-right" [size]="14" /></span>
            </a>
          }
        </div>
      }
      @if (picking.on()) {
        <app-pick-bar [picking]="picking" />
      } @else {
        <div class="workflows-head">
          <h2 class="section-title">
            {{ layout.wide() ? 'Recent workflows' : 'Workflows' }}
            @if (!layout.wide() && workflows().length) {
              <span class="n">{{ workflows().length }}</span>
            }
          </h2>
          @if (!layout.wide() && workflows().length) {
            <button type="button" class="btn small select" (click)="picking.start()" title="Select workflows to archive together">Select</button>
          }
          @if (workspace.projects().length) {
            <button type="button" class="btn small" [disabled]="workspace.starting() !== null" (click)="newWorkflow($event)" [attr.aria-haspopup]="workspace.projects().length > 1 ? 'menu' : null">
              @if (workspace.starting() !== null) {
                <span class="spin" aria-hidden="true"></span> Starting…
              } @else {
                <app-icon name="plus" [size]="14" [stroke]="2.2" /> New workflow
              }
            </button>
          }
          @if (!layout.wide()) {
            <app-archive-done [chats]="workflows()" (failed)="error.set($event)" />
          }
        </div>
        @if (error()) {
          <p class="error" role="alert"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
        }
      }
      @if (workflows().length) {
        <div class="rows">
          @for (chat of picking.rows(); track chat.id) {
            @if (picking.on()) {
              <button appPickRow class="row" [picked]="picking.has(chat.id)" (pick)="picking.toggle(chat.id, $event)">
                <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: chat }" />
              </button>
            } @else {
              <a class="row" [routerLink]="['/c', chat.id]">
                <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: chat }" />
              </a>
            }
          }
        </div>
      } @else if (workspace.ready()) {
        <div class="empty-state">
          <span class="glyph"><app-icon name="chat" [size]="20" /></span>
          <h2>No workflows yet</h2>
          <p>Each workflow is a claude session with a worktree and branch of its own, and its own app.</p>
        </div>
      }
      @if (layout.wide()) {
        <app-project-list />
      }
    </main>
    <ng-template #row appRowOf let-chat>
      @let state = stateOf(chat);
      <span class="dot" [class]="state.dot"></span>
      <span class="grow">
        <span class="name ellipsis">{{ chat.title }}</span>
        <span class="meta"><span class="proj ellipsis">{{ projectName(chat.projectId) }}</span><span class="ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span></span>
      </span>
      <span class="side">
        <span class="state" [class]="state.dot" [title]="state.title">{{ state.label }}</span>
        <span class="when">{{ ago(chat.updatedAt) }}</span>
      </span>
    </ng-template>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    /* schematic's mark: the chip, and its name set wide and heavy. */
    .brand { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding-left: var(--s1); color: var(--text-strong); }
    .mark { display: inline-flex; flex: none; }
    .brand .title { font-weight: 760; font-stretch: expanded; letter-spacing: -0.015em; }
    .section-title app-icon { color: var(--waiting); }
    .workflows-head { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--s3); margin: var(--s8) 0 var(--s3); }
    .workflows-head:first-child { margin-top: 0; }
    .workflows-head .section-title { flex: 1; margin: 0; }
    .select { padding: 0 10px; }
    /* Under the page's own bar, which stays at the top. */
    app-pick-bar { --pick-top: calc(var(--topbar-h) + var(--top)); }
    app-pick-bar:not(:first-child) { margin-top: var(--s6); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); }
    .meta > .ellipsis { min-width: 0; }
    .proj { flex: none; max-width: 40%; padding: 0 6px; border-radius: 4px; background: var(--surface-2); color: var(--muted); font-size: var(--fs-xs); font-weight: 500; line-height: 18px; }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; font-size: var(--fs-sm); }
    .state { color: var(--muted); }
    .state.busy, .state.starting, .state.background { color: var(--accent); }
    .state.failed { color: var(--danger); }
    .state.waiting { color: var(--waiting); }
    .state.idle { color: var(--idle); }
    .when { color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .go { display: inline-flex; align-items: center; gap: 2px; flex: none; font-size: var(--fs-ui); font-weight: 500; color: var(--waiting); }
    app-project-list { margin-top: var(--s8); }
    app-project-list:first-child { margin-top: 0; }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
  `,
})
export class OverviewPage {
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly menu = inject(ContextMenu);
  /** Why some of the done workflows could not be archived. */
  protected readonly error = signal('');
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected readonly stateOf = stateOf;
  protected readonly waitsFor = waitsFor;

  protected readonly waiting = computed(() => this.workspace.chats().filter(needsYou));
  /** The latest few beside the projects on a wide screen; every one on a phone, where this is their section. */
  protected readonly workflows = computed(() => (this.layout.wide() ? this.workspace.chats().slice(0, 6) : this.workspace.chats()));
  /** On a phone, the workflows ticked, to archive together; on a wide screen a project's page has that. */
  protected readonly picking = new Picking(this.workflows);

  constructor() {
    void this.workspace.refresh();
    effect(() => {
      if (this.layout.wide()) untracked(() => this.picking.stop());
    });
  }

  protected projectName(id: string): string {
    return this.workspace.project(id)?.name ?? '';
  }

  /** A new workflow: in the only project there is, or in the one picked from a menu of them, busiest first. */
  protected newWorkflow(event: MouseEvent): void {
    const projects = this.workspace.summaries();
    const only = projects.length === 1 ? projects[0] : undefined;
    if (only !== undefined) {
      void this.workspace.newChat(only.id);
      return;
    }
    const entries = projects.map((project): MenuEntry => ({ label: project.name, icon: 'folder', run: () => void this.workspace.newChat(project.id) }));
    this.menu.toggle(entries, event.currentTarget as Element);
  }
}
