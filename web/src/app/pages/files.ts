import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, inject, Injector, input, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import type { FilesShow } from '../api';
import { linesOf } from '../chat/show-card';
import { type FileTarget, FileBrowser, isGoToFile, isSearchFiles } from '../files/browser';
import { Desktop } from '../files/desktop';
import { baseName } from '../files/paths';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { ProjectBranches } from '../workbench/branches';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Workspace } from '../workspace';

/** How a chat is told which file, and line or lines, a question is about; and on which branch, where it is not the folder's. */
export function aboutFile(path: string, line: number | null, end: number | null = null, branch: string | null = null): string {
  const file = branch === null ? `\`${path}\`` : `\`${path}\` on ${branch}`;
  if (line === null) return `About ${file}:`;
  return end === null || end <= line ? `About ${file} at line ${line}:` : `About ${file} at lines ${line}–${end}:`;
}

/** A positive line number from the address, or null. */
function lineParam(value: string | undefined): number | null {
  const line = Number(value);
  return Number.isInteger(line) && line > 0 ? line : null;
}

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/**
 * The code, as a view of the workbench: a workflow's own worktree with its chat docked beside it, or a project's main
 * checkout. The open file and line are in the address. A file Claude read, changed or showed opens here from the
 * chat, and A asks about the open file at its line (beside a project's files, in a new workflow).
 */
@Component({
  selector: 'app-files-page',
  imports: [Icon, FileBrowser, Workbench, DockTabBody, DockedChat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <app-workbench surface="files" surfaceLabel="Files" surfaceIcon="code" initial="chat" [projectId]="projectId()" [chatId]="chatId()" [tabs]="tabs()" [back]="['/p', projectId()]">
      <ng-container ngProjectAs="[surfaceBar]">
        <span class="where ellipsis" [title]="viewed() ? 'Read as git has it on ' + viewed()!.name + ': the folder is not switched' : ''"
          >{{ chat() ? 'Its worktree' : viewed() ? 'As committed, not checked out' : 'The main checkout' }}<span class="branch">{{ viewed()?.name ?? branch() }}</span></span
        >
        @if (desktop.offered(at())) {
          <button class="btn small" (click)="desktop.reveal(filesId(), '')" [title]="(chat() ? 'The worktree' : 'The project folder') + ', in ' + desktop.manager()">
            <app-icon name="folder" [size]="14" /> {{ desktop.revealLabel() }}
          </button>
        }
        <button class="btn small" (click)="browser().openQuickOpen()">
          <app-icon name="goto" [size]="14" /> Go to file
          @if (layout.desktop()) {
            <kbd>⌘P</kbd>
          }
        </button>
      </ng-container>
      <div class="code-surface">
      @if (pointer(); as p) {
        <div class="pointer" role="status">
          <span class="pointer-mark" aria-hidden="true"><app-icon name="code" [size]="14" /></span>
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
      <app-files [projectId]="filesId()" [at]="at()" [path]="path() || null" [line]="lineNumber()" [end]="endNumber()" [stamp]="stamp()" (go)="go($event)" />
      </div>
      <ng-template dockTab="chat" fill>
        <app-docked-chat [projectId]="projectId()" [chatId]="chatId()" view="files" [selection]="opened()" [intro]="intro()" (ask)="askAbout()" />
      </ng-template>
    </app-workbench>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    .where { flex: 1; min-width: 0; font-size: var(--fs-sm); color: var(--muted); }
    .where .branch { margin-left: var(--s2); font-family: var(--mono); font-size: var(--fs-xs); color: var(--faint); }
    .code-surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    app-files { flex: 1; min-height: 0; }
    .pointer { display: flex; align-items: flex-start; gap: 10px; flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); line-height: 1.45; }
    .pointer-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); background: var(--surface-2); border: 1px solid var(--border); color: var(--current); }
    .pointer-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pointer-from { color: var(--muted); font-size: var(--fs-xs); }
    .pointer-note { color: var(--text); font-weight: 560; overflow-wrap: anywhere; }
    .pointer-what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .pointer .icon-btn { flex: none; width: 26px; height: 26px; }
  `,
})
export class FilesPage {
  readonly projectId = input.required<string>();
  /** The workflow's chat, whose worktree this is; null for the project's own files. */
  readonly chatId = input<string | null>(null);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  /** `?path=`: the open file. */
  readonly path = computed(() => this.query().get('path') ?? undefined);
  /** `?line=`: its marked line. */
  readonly line = computed(() => this.query().get('line') ?? undefined);
  /** `?end=`: with a line, the last of the lines marked (as Claude marks them). */
  readonly end = computed(() => this.query().get('end') ?? undefined);
  private readonly workspace = inject(Workspace);
  private readonly live = inject(Live);
  protected readonly layout = inject(Layout);
  /** The worktree, or the project's folder, shown in Finder: on the hub's machine. */
  protected readonly desktop = inject(Desktop);
  protected readonly browser = viewChild.required(FileBrowser);
  private readonly bench = viewChild.required(Workbench);
  private readonly docked = viewChild(DockedChat);
  private readonly injector = inject(Injector);
  protected readonly tabs = computed<DockTab[]>(() => [
    this.chatId() === null
      ? { id: 'chat', label: 'Ask', icon: 'chat', title: 'A starts a workflow about the open file' }
      : { id: 'chat', label: 'Chat', icon: 'chat', title: "The workflow's chat: A asks it about the open file" },
  ]);
  /** Without a keyboard there is no A: the open file is offered at the top of this tab. */
  protected readonly intro = computed<DockIntro>(() => {
    const keys = this.layout.desktop();
    return this.chatId() === null
      ? {
          icon: 'code',
          title: 'Ask about the code',
          text: keys
            ? 'Press A to start a workflow about the open file, at the line marked.'
            : 'Open a file, then Start a workflow about it here, at the line marked.',
        }
      : {
          icon: 'code',
          title: 'Talk about the code',
          text: 'The workflow\'s chat, beside its files. Files Claude reads, changes or shows open here.',
          hint: keys ? 'Press A to ask about the open file, at the line marked.' : 'Open a file, then Ask about it here, at the line marked.',
        };
  });

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  protected readonly chat = computed(() => {
    const id = this.chatId();
    return id === null ? null : (this.workspace.chat(id) ?? null);
  });
  private readonly branches = inject(ProjectBranches);
  /** The branch the project's files are read on, as git has it, where it is not the folder's; never a workflow's. */
  protected readonly viewed = computed(() => (this.chatId() === null ? this.branches.viewed(this.projectId()) : null));
  protected readonly at = computed(() => this.viewed()?.sha ?? null);
  /** Whose files: the workflow's worktree, by its own id, or the project's. */
  protected readonly filesId = computed(() => this.chat()?.workdirId ?? this.projectId());
  protected readonly branch = computed(() => (this.chatId() === null ? (this.project()?.branch ?? '') : (this.chat()?.branch ?? '')));
  protected readonly lineNumber = computed(() => lineParam(this.line()));
  protected readonly endNumber = computed(() => {
    const line = this.lineNumber();
    const end = lineParam(this.end());
    return line !== null && end !== null && end > line ? end : null;
  });
  /** The open file, and its line or lines, by name: what A asks about. */
  protected readonly opened = computed(() => {
    const path = this.path();
    if (!path) return null;
    const line = this.lineNumber();
    const end = this.endNumber();
    return line === null ? path : end === null ? `${path}:${line}` : `${path}:${line}-${end}`;
  });
  /** What a chat's Claude last showed in these files: told while that file is open. */
  protected readonly shown = signal<FilesShow | null>(null);
  protected readonly pointer = computed(() => {
    const show = this.shown();
    if (show === null || show.path !== this.path()) return null;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    const lines = linesOf(show);
    return { from: from === '' ? '' : `“${from}”`, note: show.note, what: lines === '' ? show.path : `${show.path}, ${lines}` };
  });
  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;
  /** Moves whenever a chat of this project does: Claude may have written files. */
  protected readonly stamp = computed(() =>
    Math.max(0, ...this.workspace.chats().filter((chat) => chat.projectId === this.projectId()).map((chat) => chat.updatedAt)),
  );

  constructor() {
    // What the workflow's Claude shows in its files opens here, in place, and says so.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'files' || path === undefined || told.projectPath !== path || told.show === this.lastTold) return;
      if (told.show.chatId !== this.chatId()) return;
      this.lastTold = told.show;
      const show = told.show;
      untracked(() => {
        this.shown.set(show);
        this.go({ path: show.path, line: show.line, end: show.end });
      });
    });
    // ⌘P or ⇧⌘F pressed in the chat opened this view to find a file in.
    const find = (this.router.currentNavigation()?.extras.state ?? history.state)?.['find'] as unknown;
    if (find === 'file' || find === 'search') afterNextRender(() => (find === 'file' ? this.browser().openQuickOpen() : this.browser().openSearch()));
    effect(() => {
      const name = this.project()?.name ?? 'Files';
      const path = this.path();
      document.title = path ? `${baseName(path)} · ${name}` : `Files · ${name}`;
    });
  }

  /** A new file is a new page (Back returns); another line of the same file is not. */
  protected go(target: FileTarget): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { path: target.path, line: target.line, end: target.end ?? null },
      replaceUrl: target.path === this.path(),
    });
  }

  /** Puts the open file, at its line, into the box of the workflow's chat; beside a project's files, a new workflow's. */
  protected askAbout(): void {
    const path = this.path();
    if (!path) return;
    const about = aboutFile(path, this.lineNumber(), this.endNumber(), this.viewed()?.name ?? null);
    this.bench().show('chat');
    const docked = this.docked();
    if (docked !== undefined) docked.draft(about);
    else afterNextRender(() => this.docked()?.draft(about), { injector: this.injector });
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.docked()?.wantsKey(event)) return;
    if ((event.key === 'a' || event.key === 'A') && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target)) {
      event.preventDefault();
      this.askAbout();
    } else if (isGoToFile(event)) {
      event.preventDefault();
      this.browser().openQuickOpen();
    } else if (isSearchFiles(event)) {
      event.preventDefault();
      this.browser().openSearch();
    }
  }
}
