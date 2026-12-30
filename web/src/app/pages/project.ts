import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat } from '../api';
import { AppPage } from '../app-surface/app-page';
import { ago, needsYou, plain, stateOf } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Workspace } from '../workspace';
import { GitHubPage } from '../github/github-page';
import { Live } from '../live';
import { MapPage } from '../map/map-page';
import { Workbench } from '../workbench/frame';
import { workflowLink } from '../workbench/views';
import { Chains } from './chains';
import { FilesPage } from './files';
import { NewChain } from './new-chain';
import { ArchiveDone, PickBar, Picking, PickRow, RowOf } from './pick-workflows';

/**
 * A project (`/p/:projectId`, `…/app`, `…/schema`, `…/files`, `…/github`): its workflows and their chains, its own app
 * (several workflows' changes together, their chats beside it), and its own schema, files (the main checkout) and
 * GitHub, to look around without a workflow. Asking about something there starts a workflow.
 */
@Component({
  selector: 'app-project',
  imports: [RouterLink, Limits, Icon, Workbench, AppPage, MapPage, FilesPage, GitHubPage, Chains, NewChain, NgTemplateOutlet, ArchiveDone, PickBar, PickRow, RowOf],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (view()) {
      @case ('app') {
        <app-app-page [projectId]="projectId()" />
      }
      @case ('schema') {
        <app-map [projectId]="projectId()" />
      }
      @case ('files') {
        <app-files-page [projectId]="projectId()" />
      }
      @case ('github') {
        <app-github-page [projectId]="projectId()" />
      }
      @default {
        <app-workbench surface="workflows" surfaceLabel="Workflows" surfaceIcon="chat" [projectId]="projectId()" [back]="['/projects']">
          @if (!layout.wide()) {
            <app-limits workbenchEnd />
          }
          <div class="scroll">
            <main class="page">
              <div class="page-head">
                <span class="folder"><app-icon name="folder" [size]="20" /></span>
                <div class="grow">
                  <h1>{{ project()?.name ?? '…' }}</h1>
                  <p>
                    @if (project()?.branch) {
                      <span class="branch"><app-icon name="branch" [size]="12" /> {{ project()?.branch }}</span>
                    }
                    <span class="path">{{ project()?.path }}</span>
                  </p>
                </div>
                <div class="starts">
                  <button class="btn" (click)="addingChain.set(true)" title="A milestone's packages, side by side where they can, each a workflow of its own, accepted without you">
                    <app-icon name="chain" [size]="15" /> New chain
                  </button>
                  <button class="btn primary" [disabled]="starting()" (click)="newChat()">
                    @if (starting()) {
                      <span class="spin" aria-hidden="true"></span> Starting…
                    } @else {
                      <app-icon name="plus" [size]="15" [stroke]="2.2" /> New workflow
                    }
                  </button>
                </div>
              </div>
              <app-chains [projectId]="projectId()" />
              @if (picking.on()) {
                <app-pick-bar [picking]="picking" />
              } @else {
                <div class="toolbar">
                  <div class="seg" role="group" aria-label="Which workflows">
                    <button [class.on]="!archived()" [attr.aria-pressed]="!archived()" (click)="archived() && toggleArchived()">Current</button>
                    <button [class.on]="archived()" [attr.aria-pressed]="archived()" (click)="!archived() && toggleArchived()"><app-icon name="archive" [size]="13" /> Archived</button>
                  </div>
                  <span class="n">{{ shown().length }} {{ shown().length === 1 ? 'workflow' : 'workflows' }}</span>
                  @if (!archived() && shown().length) {
                    <span class="tidy">
                      <app-archive-done [chats]="shown()" (failed)="error.set($event)" />
                      <button type="button" class="btn small select" (click)="picking.start()" title="Select workflows to archive together">Select</button>
                    </span>
                  }
                </div>
              }
              @if (archived()) {
                <app-chains [projectId]="projectId()" [archived]="true" />
              }
              @if (error() || workspace.startError()) {
                <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() || 'The workflow did not start: ' + workspace.startError() }}</p>
              }
              @if (shown().length) {
                <div class="rows">
                  @for (chat of picking.rows(); track chat.id) {
                    @if (picking.on()) {
                      <button appPickRow class="row" [picked]="picking.has(chat.id)" (pick)="picking.toggle(chat.id, $event)">
                        <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: chat }" />
                      </button>
                    } @else {
                      <a class="row" [routerLink]="link(chat.id)">
                        <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: chat }" />
                      </a>
                    }
                  }
                </div>
              } @else {
                <div class="empty-state">
                  <span class="glyph"><app-icon [name]="archived() ? 'archive' : 'chat'" [size]="20" /></span>
                  @if (archived()) {
                    <h2>No archived workflows</h2>
                    <p>Workflows you archive keep their history here.</p>
                  } @else {
                    <h2>No workflows yet</h2>
                    <p>Each workflow is a claude session with a worktree and branch of its own, and its own app.</p>
                    <button class="btn primary" [disabled]="starting()" (click)="newChat()"><app-icon name="plus" [size]="15" [stroke]="2.2" /> New workflow</button>
                  }
                </div>
              }
            </main>
          </div>
        </app-workbench>
      }
    }
    <ng-template #row appRowOf let-chat>
      @let state = stateOf(chat);
      <span class="dot" [class]="state.dot"></span>
      <span class="grow">
        <span class="name ellipsis">{{ chat.title || 'New workflow' }}</span>
        <span class="meta ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span>
      </span>
      <span class="side">
        @if (needsYou(chat)) {
          <span class="badge waiting" [title]="state.title">{{ state.label }}</span>
        } @else {
          <span class="state" [class]="state.dot" [title]="state.title">{{ state.label }}</span>
        }
        @if (appRunning(chat.id)) {
          <span class="app-on"><app-icon name="monitor" [size]="12" /> App running</span>
        }
        <span class="when">{{ ago(chat.updatedAt) }}</span>
      </span>
    </ng-template>
    @if (addingChain()) {
      <app-new-chain [projectId]="projectId()" (started)="chains()?.added($event)" (closed)="addingChain.set(false)" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; }
    :host > * { flex: 1; min-height: 0; }
    .scroll { overflow-y: auto; min-height: 0; }
    .app-on { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); }
    .page-head { align-items: center; gap: var(--s4); }
    .page-head .grow { flex: 1; min-width: 0; }
    .page-head p { display: flex; align-items: center; gap: var(--s3); min-width: 0; }
    .folder { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 44px; height: 44px; border-radius: var(--r-lg); background: var(--surface-2); border: 1px solid var(--border); color: var(--accent); }
    .branch { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 0 7px; height: 20px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); font: var(--fs-xs) var(--mono); color: var(--muted); }
    .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--fs-sm) var(--mono); color: var(--faint); }
    .starts { display: flex; gap: var(--s2); flex: none; }
    @media (max-width: 640px) { .page-head { flex-wrap: wrap; } .starts { width: 100%; } .starts .btn { flex: 1; } .page-head .folder { display: none; } }
    .toolbar { display: flex; align-items: center; gap: var(--s3); margin-bottom: var(--s3); }
    .toolbar .n { font-size: var(--fs-sm); color: var(--faint); }
    .toolbar .tidy { display: flex; gap: var(--s2); margin-left: auto; }
    .toolbar .select { padding: 0 10px; }
    @media (max-width: 640px) { .toolbar { flex-wrap: wrap; } }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { font-size: var(--fs-sm); color: var(--muted); }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; font-size: var(--fs-sm); }
    .state { color: var(--muted); }
    .state.busy, .state.starting, .state.background { color: var(--accent); }
    .state.failed { color: var(--danger); }
    .state.idle { color: var(--idle); }
    .when { color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .empty-state .btn { margin-top: var(--s3); }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
  `,
})
export class ProjectPage {
  readonly projectId = input.required<string>();
  /** The view's part of the address: none for the workflows. */
  readonly at = input<string | undefined>(undefined, { alias: 'view' });
  protected readonly view = computed(() => (['app', 'schema', 'files', 'github'].includes(this.at() ?? '') ? this.at() : null));
  private readonly api = inject(Api);
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly archivedChats = signal<Chat[]>([]);
  protected readonly archived = signal(false);
  /** Whether New chain is open. */
  protected readonly addingChain = signal(false);
  protected readonly chains = viewChild(Chains);
  protected readonly error = signal('');
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected readonly stateOf = stateOf;
  protected readonly needsYou = needsYou;

  private readonly live = inject(Live);
  private readonly router = inject(Router);
  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  protected readonly link = workflowLink;
  protected readonly starting = computed(() => this.workspace.starting() !== null);
  protected readonly shown = computed(() =>
    this.archived() ? this.archivedChats() : this.workspace.chats().filter((chat) => chat.projectId === this.projectId()),
  );
  /** The current workflows ticked, to archive together. */
  protected readonly picking = new Picking(this.shown);

  constructor() {
    // Another project's page is this one with another id: what was ticked is left behind.
    effect(() => {
      this.projectId();
      untracked(() => this.picking.stop());
    });
    effect(() => {
      const name = this.project()?.name;
      if (name && this.view() === null) document.title = name;
    });
    // An address with a view the project does not have opens its workflows.
    effect(() => {
      const at = this.at();
      if (at !== undefined && this.view() === null) untracked(() => void this.router.navigate(['/p', this.projectId()], { replaceUrl: true }));
    });
  }

  /** Whether the workflow's app is running. */
  protected appRunning(chatId: string): boolean {
    return (this.live.apps().get(chatId)?.run ?? null) !== null;
  }

  /** A new workflow, open at once: its first message names it. */
  protected newChat(): void {
    void this.workspace.newChat(this.projectId());
  }

  protected async toggleArchived(): Promise<void> {
    this.archived.update((value) => !value);
    if (this.archived()) {
      try {
        this.archivedChats.set(await this.api.chats(this.projectId(), true));
      } catch (error) {
        this.error.set((error as Error).message);
      }
    }
  }
}
