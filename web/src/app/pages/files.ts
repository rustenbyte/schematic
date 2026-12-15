import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, inject, Injector, input, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { FilesShow } from '../api';
import { linesOf } from '../chat/show-card';
import { type FileTarget, FileBrowser, isGoToFile, isSearchFiles } from '../files/browser';
import { baseName } from '../files/paths';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Workspace } from '../workspace';

/** How a chat is told which file, and line or lines, a question is about. */
export function aboutFile(path: string, line: number | null, end: number | null = null): string {
  if (line === null) return `About \`${path}\`:`;
  return end === null || end <= line ? `About \`${path}\` at line ${line}:` : `About \`${path}\` at lines ${line}–${end}:`;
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
 * A project's code as a surface of the workbench, with the chat at hand docked beside it; the open file and line are
 * in the URL. A file Claude read or changed opens here from the chat, and A asks about the open file at its line.
 */
@Component({
  selector: 'app-files-page',
  imports: [RouterLink, Icon, FileBrowser, Workbench, DockTabBody, DockedChat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <app-workbench surface="files" surfaceLabel="Files" surfaceIcon="code" initial="chat" [tabs]="tabs" [back]="['/p', projectId()]">
      <ng-container ngProjectAs="[workbenchHead]">
        @if (layout.wide()) {
          <nav class="crumbs title pad" aria-label="Breadcrumb">
            <a routerLink="/">Overview</a>
            <app-icon name="chevron-right" [size]="12" />
            <a [routerLink]="['/p', projectId()]">{{ project()?.name ?? '…' }}</a>
            <app-icon name="chevron-right" [size]="12" />
            <span aria-current="page">Files</span>
          </nav>
        } @else {
          <span class="title">{{ project()?.name ?? 'Files' }}<span class="sub">Files</span></span>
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
      <app-files [projectId]="projectId()" [path]="path() || null" [line]="lineNumber()" [end]="endNumber()" [stamp]="stamp()" (go)="go($event)" />
      </div>
      <ng-template dockTab="chat" fill>
        <app-docked-chat [projectId]="projectId()" [selection]="opened()" [intro]="intro" (ask)="askAbout()" />
      </ng-template>
    </app-workbench>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    .title.pad { padding-left: var(--s2); }
    .crumbs { display: flex; align-items: center; gap: 6px; font-weight: 500; }
    .crumbs a { color: var(--muted); text-decoration: none; border-radius: var(--r-sm); }
    .crumbs a:hover { color: var(--text); }
    .crumbs app-icon { color: var(--faint); }
    .code-surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    app-files { flex: 1; min-height: 0; }
    .pointer { display: flex; align-items: flex-start; gap: 10px; flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--border); border-left: 2px solid var(--current); background: var(--current-soft); font-size: var(--fs-ui); line-height: 1.45; }
    .pointer-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); background: var(--surface); color: var(--current); }
    .pointer-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pointer-from { color: var(--muted); font-size: var(--fs-xs); }
    .pointer-note { color: var(--text); font-weight: 560; overflow-wrap: anywhere; }
    .pointer-what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .pointer .icon-btn { flex: none; width: 26px; height: 26px; }
  `,
})
export class FilesPage {
  readonly projectId = input.required<string>();
  /** `?path=`: the open file. */
  readonly path = input<string>();
  /** `?line=`: its marked line. */
  readonly line = input<string>();
  /** `?end=`: with a line, the last of the lines marked (as Claude marks them). */
  readonly end = input<string>();
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly workspace = inject(Workspace);
  private readonly live = inject(Live);
  protected readonly layout = inject(Layout);
  protected readonly browser = viewChild.required(FileBrowser);
  private readonly bench = viewChild.required(Workbench);
  private readonly docked = viewChild(DockedChat);
  private readonly injector = inject(Injector);
  protected readonly tabs: readonly DockTab[] = [{ id: 'chat', label: 'Chat', icon: 'chat', title: 'The chat at hand: A asks it about the open file' }];
  protected readonly intro: DockIntro = {
    icon: 'code',
    title: 'Talk about the code',
    text: 'The chat at hand, beside the files. Files Claude reads or changes open here.',
    hint: 'Press A to ask about the open file, at the line marked.',
  };

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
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
    // What a chat's Claude shows in this project's files opens here, in place, and says so.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'files' || path === undefined || told.projectPath !== path || told.show === this.lastTold) return;
      this.lastTold = told.show;
      const show = told.show;
      untracked(() => {
        this.shown.set(show);
        this.go({ path: show.path, line: show.line, end: show.end });
      });
    });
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

  /** Puts the open file, at its line, into the box of the chat at hand, in the dock. */
  protected askAbout(): void {
    const path = this.path();
    if (!path) return;
    const about = aboutFile(path, this.lineNumber(), this.endNumber());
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
