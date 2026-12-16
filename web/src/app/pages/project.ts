import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chain, type Chat } from '../api';
import { CHAIN_STATE, progressOf } from '../chat/chain-card';
import { ago, asksYou, needsYou, plain, STATUS_LABEL } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Workspace } from '../workspace';
import { GitHubPage } from '../github/github-page';
import { Live } from '../live';
import { MapPage } from '../map/map-page';
import { Workbench } from '../workbench/frame';
import { workflowLink } from '../workbench/views';
import { FilesPage } from './files';

/**
 * A project (`/p/:projectId`, `…/schema`, `…/files`, `…/github`): its workflows, and its own schema, files (the main
 * checkout) and GitHub, to look around without a workflow. Asking about something there starts a workflow.
 */
@Component({
  selector: 'app-project',
  imports: [RouterLink, Limits, Icon, Workbench, MapPage, FilesPage, GitHubPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (view()) {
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
                <button class="btn primary" [disabled]="starting()" (click)="newChat()">
                  @if (starting()) {
                    <span class="spin" aria-hidden="true"></span> Starting…
                  } @else {
                    <app-icon name="plus" [size]="15" [stroke]="2.2" /> New workflow
                  }
                </button>
              </div>
              <div class="toolbar">
                <div class="seg" role="group" aria-label="Which workflows">
                  <button [class.on]="!archived()" [attr.aria-pressed]="!archived()" (click)="archived() && toggleArchived()">Current</button>
                  <button [class.on]="archived()" [attr.aria-pressed]="archived()" (click)="!archived() && toggleArchived()"><app-icon name="archive" [size]="13" /> Archived</button>
                </div>
                <span class="n">{{ shown().length }} {{ shown().length === 1 ? 'workflow' : 'workflows' }}</span>
              </div>
              @if (error() || workspace.startError()) {
                <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() || 'The workflow did not start: ' + workspace.startError() }}</p>
              }
              @if (!archived() && chains().length) {
                <h2 class="section">Chains</h2>
                <div class="rows chains">
                  @for (chain of chains(); track chain.id) {
                    <a class="row" [routerLink]="link(chain.chatId)" [title]="'Open the workflow that planned “' + chain.title + '”'">
                      <span class="chain-mark" [class]="chain.state" aria-hidden="true"><app-icon [name]="chain.state === 'done' ? 'check-circle' : chain.state === 'paused' ? 'pause' : 'chain'" [size]="14" /></span>
                      <span class="grow">
                        <span class="name ellipsis">{{ chain.title }}</span>
                        <span class="meta ellipsis">{{ chain.state === 'draft' ? chain.steps.length + ' steps to start' : progress(chain) }} · into {{ chain.base }}</span>
                      </span>
                      <span class="side">
                        <span class="state">{{ chainState[chain.state] }}</span>
                        <span class="when">{{ ago(chain.at) }}</span>
                      </span>
                    </a>
                  }
                </div>
                <h2 class="section">Workflows</h2>
              }
              @if (shown().length) {
                <div class="rows">
                  @for (chat of shown(); track chat.id) {
                    <a class="row" [routerLink]="link(chat.id)">
                      <span class="dot" [class]="chat.status" [class.waiting]="asksYou(chat)"></span>
                      <span class="grow">
                        <span class="name ellipsis">{{ chat.title || 'New workflow' }}</span>
                        <span class="meta ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span>
                      </span>
                      <span class="side">
                        @if (needsYou(chat)) {
                          <span class="badge waiting">Needs you</span>
                        } @else {
                          <span class="state" [class]="chat.status">{{ label[chat.status] }}</span>
                        }
                        @if (appRunning(chat.id)) {
                          <span class="app-on"><app-icon name="monitor" [size]="12" /> App running</span>
                        }
                        <span class="when">{{ ago(chat.updatedAt) }}</span>
                      </span>
                    </a>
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
    @media (max-width: 640px) { .page-head { flex-wrap: wrap; } .page-head .btn { width: 100%; } .page-head .folder { display: none; } }
    .toolbar { display: flex; align-items: center; gap: var(--s3); margin-bottom: var(--s3); }
    .toolbar .n { font-size: var(--fs-sm); color: var(--faint); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { font-size: var(--fs-sm); color: var(--muted); }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; font-size: var(--fs-sm); }
    .state { color: var(--muted); }
    .state.busy, .state.starting { color: var(--accent); }
    .state.idle { color: var(--idle); }
    .when { color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .empty-state .btn { margin-top: var(--s3); }
    .section { margin: var(--s4) 0 var(--s2); font-size: var(--fs-sm); font-weight: 600; color: var(--muted); }
    .chains { margin-bottom: var(--s4); }
    .chain-mark { display: inline-flex; flex: none; color: var(--muted); }
    .chain-mark.running { color: var(--busy); }
    .chain-mark.paused, .chain-mark.draft { color: var(--waiting); }
    .chain-mark.done { color: var(--idle); }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
  `,
})
export class ProjectPage {
  readonly projectId = input.required<string>();
  /** The view's part of the address: none for the workflows. */
  readonly at = input<string | undefined>(undefined, { alias: 'view' });
  protected readonly view = computed(() => (['schema', 'files', 'github'].includes(this.at() ?? '') ? this.at() : null));
  private readonly api = inject(Api);
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly archivedChats = signal<Chat[]>([]);
  protected readonly archived = signal(false);
  protected readonly error = signal('');
  protected readonly label = STATUS_LABEL;
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected readonly asksYou = asksYou;
  protected readonly needsYou = needsYou;

  private readonly live = inject(Live);
  private readonly router = inject(Router);
  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  protected readonly link = workflowLink;
  protected readonly starting = computed(() => this.workspace.starting() !== null);
  protected readonly shown = computed(() =>
    this.archived() ? this.archivedChats() : this.workspace.chats().filter((chat) => chat.projectId === this.projectId()),
  );
  /** The project's chains, the newest first: as read when the page opened, then as the stream tells. */
  protected readonly chains = computed(() =>
    [...this.live.chains().values()].filter((chain) => chain.projectId === this.projectId() && chain.state !== 'superseded').sort((a, b) => b.createdAt - a.createdAt),
  );
  protected readonly chainState = CHAIN_STATE;
  protected readonly progress = (chain: Chain) => progressOf(chain);

  constructor() {
    effect(() => {
      const name = this.project()?.name;
      if (name && this.view() === null) document.title = name;
    });
    effect(() => {
      const id = this.projectId();
      untracked(() =>
        this.api.chains(id).then(
          (chains) => chains.forEach((chain) => this.live.rememberChain(chain)),
          () => undefined,
        ),
      );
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
