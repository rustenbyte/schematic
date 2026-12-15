import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, inject, Injector, input, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { type FileTarget, FileBrowser, isGoToFile, isSearchFiles } from '../files/browser';
import { baseName } from '../files/paths';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Workspace } from '../workspace';

/** How a chat is told which file, and line, a question is about. */
export function aboutFile(path: string, line: number | null): string {
  return line === null ? `About \`${path}\`:` : `About \`${path}\` at line ${line}:`;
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
      <app-files [projectId]="projectId()" [path]="path() || null" [line]="lineNumber()" [stamp]="stamp()" (go)="go($event)" />
      <ng-template dockTab="chat" fill>
        <app-docked-chat [projectId]="projectId()" [selection]="opened()" [seen]="false" [intro]="intro" (ask)="askAbout()" />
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
  `,
})
export class FilesPage {
  readonly projectId = input.required<string>();
  /** `?path=`: the open file. */
  readonly path = input<string>();
  /** `?line=`: its marked line. */
  readonly line = input<string>();
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly workspace = inject(Workspace);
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
  protected readonly lineNumber = computed(() => {
    const line = Number(this.line());
    return Number.isInteger(line) && line > 0 ? line : null;
  });
  /** The open file, and its line, by name: what A asks about. */
  protected readonly opened = computed(() => {
    const path = this.path();
    if (!path) return null;
    const line = this.lineNumber();
    return line === null ? path : `${path}:${line}`;
  });
  /** Moves whenever a chat of this project does: Claude may have written files. */
  protected readonly stamp = computed(() =>
    Math.max(0, ...this.workspace.chats().filter((chat) => chat.projectId === this.projectId()).map((chat) => chat.updatedAt)),
  );

  constructor() {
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
      queryParams: { path: target.path, line: target.line },
      replaceUrl: target.path === this.path(),
    });
  }

  /** Puts the open file, at its line, into the box of the chat at hand, in the dock. */
  protected askAbout(): void {
    const path = this.path();
    if (!path) return;
    const about = aboutFile(path, this.lineNumber());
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
