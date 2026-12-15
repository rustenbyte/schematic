import { ChangeDetectionStrategy, Component, computed, effect, inject, input, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { type FileTarget, FileBrowser, isGoToFile, isSearchFiles } from '../files/browser';
import { baseName } from '../files/paths';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Workspace } from '../workspace';

/** A project's code on a page of its own; the open file and line are in the URL. */
@Component({
  selector: 'app-files-page',
  imports: [RouterLink, Icon, FileBrowser],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <header class="topbar">
      @if (layout.wide()) {
        <nav class="crumbs title pad" aria-label="Breadcrumb">
          <a routerLink="/">Overview</a>
          <app-icon name="chevron-right" [size]="12" />
          <a [routerLink]="['/p', projectId()]">{{ project()?.name ?? '…' }}</a>
          <app-icon name="chevron-right" [size]="12" />
          <span aria-current="page">Files</span>
        </nav>
      } @else {
        <a class="icon-btn" [routerLink]="['/p', projectId()]" aria-label="Back to the project"><app-icon name="chevron-left" [size]="20" /></a>
        <span class="title">{{ project()?.name ?? 'Files' }}<span class="sub">Files</span></span>
      }
      <button class="btn small" (click)="browser().openQuickOpen()">
        <app-icon name="goto" [size]="14" /> Go to file
        @if (layout.desktop()) {
          <kbd>⌘P</kbd>
        }
      </button>
    </header>
    <app-files [projectId]="projectId()" [path]="path() || null" [line]="lineNumber()" [stamp]="stamp()" (go)="go($event)" />
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    app-files { flex: 1; min-height: 0; }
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

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  protected readonly lineNumber = computed(() => {
    const line = Number(this.line());
    return Number.isInteger(line) && line > 0 ? line : null;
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

  protected onKey(event: KeyboardEvent): void {
    if (isGoToFile(event)) {
      event.preventDefault();
      this.browser().openQuickOpen();
    } else if (isSearchFiles(event)) {
      event.preventDefault();
      this.browser().openSearch();
    }
  }
}
