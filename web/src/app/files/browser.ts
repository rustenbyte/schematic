import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, effect, ElementRef, inject, Injector, input, output, signal, untracked, viewChild } from '@angular/core';
import { Icon } from '../icon';
import { Sight } from '../workbench/sight';
import { Desktop } from './desktop';
import { rememberFile } from './paths';
import { type Pick, QuickOpen } from './quick-open';
import { FileSearch } from './search';
import { FileTree } from './tree';
import { FileView } from './viewer';

/** A file to open, at a line, or at lines from `line` to `end` (as Claude marks them). */
export type FileTarget = { path: string; line: number | null; end?: number | null };

/** True for ⌘P (Ctrl+P elsewhere): Go to file. */
export function isGoToFile(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'p';
}

/** True for ⇧⌘F (Shift+Ctrl+F elsewhere): Search in files. */
export function isSearchFiles(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

/** From this width the list and the file sit side by side; below it they take turns. */
const SPLIT_WIDTH = 640;
const NAV_WIDTH_KEY = 'ci.files.nav';

/**
 * A project's code, read only: the tree of its files or a search on one side, the open file on the other, and Go to
 * file (⌘P) over both. The parent owns which file and line are open (the URL, or a chat's panel): `go` asks for one.
 */
@Component({
  selector: 'app-files',
  imports: [FileTree, FileView, FileSearch, QuickOpen, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown.escape)': 'onEscape($event)' },
  template: `
    @if (desktop.failure(); as failure) {
      <p class="failure" role="alert">{{ failure }}</p>
    }
    <div class="browser" [class.split]="split()">
      <section class="nav" [hidden]="!split() && showing() === 'file' && path() !== null" [style.width.px]="split() ? navWidth() : null" aria-label="Files">
        <div class="nav-head">
          <div class="seg" role="group" aria-label="Find a file by">
            <button [class.on]="tab() === 'tree'" [attr.aria-pressed]="tab() === 'tree'" (click)="tab.set('tree')"><app-icon name="folder" [size]="13" /> Files</button>
            <button [class.on]="tab() === 'search'" [attr.aria-pressed]="tab() === 'search'" (click)="openSearch()" title="Search in files (⇧⌘F)"><app-icon name="search" [size]="13" /> Search</button>
          </div>
          <span class="grow"></span>
          <button class="icon-btn" (click)="openQuickOpen()" title="Go to file (⌘P)" aria-label="Go to file"><app-icon name="goto" [size]="15" /></button>
          <button class="icon-btn" (click)="refresh()" title="Read the files again" aria-label="Refresh"><app-icon name="refresh" [size]="15" /></button>
        </div>
        <div class="pane" [hidden]="tab() !== 'tree'">
          <app-file-tree [projectId]="projectId()" [at]="at()" [selected]="path()" (open)="go.emit({ path: $event, line: null })" />
        </div>
        <app-file-search class="pane search" [hidden]="tab() !== 'search'" [projectId]="projectId()" [at]="at()" [current]="path()" [currentLine]="line()" (open)="go.emit($event)" />
      </section>
      @if (split()) {
        <div class="resize" (pointerdown)="startResize($event)" title="Drag to resize" aria-hidden="true"></div>
      }
      <section class="view" [hidden]="!split() && (showing() === 'nav' || path() === null)">
        @if (path(); as open) {
          <app-file-view
            [projectId]="projectId()"
            [at]="at()"
            [path]="open"
            [line]="line()"
            [end]="end()"
            [stamp]="settled()"
            [back]="!split()"
            (lineChange)="go.emit({ path: open, line: $event })"
            (folder)="showFolder($event)"
            (closed)="showing.set('nav')"
            (visible)="visible.set($event)"
          />
        } @else {
          <div class="empty-state">
            <span class="glyph"><app-icon name="code" [size]="20" /></span>
            <h2>No file open</h2>
            <p>Pick one from the list, or press <kbd>⌘</kbd><kbd>P</kbd> to go to one by name.</p>
          </div>
        }
      </section>
    </div>
    @if (quickOpen()) {
      <app-quick-open [projectId]="projectId()" [at]="at()" (pick)="picked($event)" (closed)="closeQuickOpen()" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    .browser { flex: 1; display: flex; min-height: 0; }
    .failure { flex: none; margin: 0; padding: 6px var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); color: var(--danger); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    [hidden] { display: none !important; }
    .nav { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--sidebar); }
    .split .nav { flex: none; border-right: 1px solid var(--border); }
    .nav-head { display: flex; align-items: center; gap: 2px; flex: none; height: 44px; padding: 0 var(--s2); border-bottom: 1px solid var(--border); }
    .nav-head .icon-btn { width: 28px; height: 28px; }
    .seg button { height: 24px; padding: 0 8px; }
    .grow { flex: 1; }
    .pane { flex: 1; min-height: 0; overflow-y: auto; }
    .pane.search { display: flex; overflow: hidden; }
    .resize { position: relative; flex: none; width: 0; cursor: col-resize; z-index: 3; }
    .resize::before { content: ''; position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; }
    .resize:hover::before { background: linear-gradient(90deg, transparent 3px, var(--accent) 3px, var(--accent) 5px, transparent 5px); }
    .view { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--surface); }
    app-file-view { flex: 1; }
    .empty-state { padding-top: 14vh; }
    .empty-state kbd + kbd { margin-left: 2px; }
  `,
})
export class FileBrowser {
  readonly projectId = input.required<string>();
  /** A commit whose files are shown, as git has them there (a branch looked at); null for the folder as it is. */
  readonly at = input<string | null>(null);
  readonly path = input<string | null>(null);
  readonly line = input<number | null>(null);
  /** With `line`, the last of the lines marked. */
  readonly end = input<number | null>(null);
  /** Changes when files may have changed (Claude wrote some): what is shown is read again, a moment later. */
  readonly stamp = input(0);
  readonly go = output<FileTarget>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly tree = viewChild(FileTree);
  private readonly search = viewChild(FileSearch);
  protected readonly split = signal(false);
  protected readonly tab = signal<'tree' | 'search'>('tree');
  /** Which half shows when they take turns. */
  protected readonly showing = signal<'nav' | 'file'>('nav');
  protected readonly quickOpen = signal(false);
  protected readonly navWidth = signal(Number(localStorage.getItem(NAV_WIDTH_KEY)) || 280);
  /** The stamp the file view reads by: it settles a moment after the last change. */
  protected readonly settled = signal(0);
  private opener: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The lines of the open file in sight. */
  protected readonly visible = signal<[number, number] | null>(null);
  private readonly sight = inject(Sight);
  /** What went wrong opening a file, or showing it in Finder. */
  protected readonly desktop = inject(Desktop);

  constructor() {
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => this.split.set((entry?.contentRect.width ?? 0) >= SPLIT_WIDTH));
    observer?.observe(this.host.nativeElement);
    // Claude asks what the person has open in the files (files_view): the file, its marked lines, the lines in sight.
    let told: string | null = null;
    effect(() => {
      const projectId = this.projectId();
      const path = this.path();
      const line = this.line();
      const end = this.end();
      const sight = { path, line, end: line !== null && end !== null && end > line ? end : null, visible: path === null ? null : this.visible() };
      untracked(() => {
        if (told !== null && told !== projectId) this.sight.publish(told, 'files', null);
        told = projectId;
        this.sight.publish(projectId, 'files', sight);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      clearTimeout(this.timer);
      if (told !== null) this.sight.publish(told, 'files', null);
    });
    // Opening a file shows it, and remembers it for Go to file.
    effect(() => {
      const path = this.path();
      if (path === null) return;
      untracked(() => {
        this.showing.set('file');
        rememberFile(this.projectId(), path);
      });
    });
    let first = true;
    effect(() => {
      this.stamp();
      if (first) {
        first = false;
        return;
      }
      untracked(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.refresh(), 500);
      });
    });
  }

  /** Reads the open file and folders again. */
  refresh(): void {
    clearTimeout(this.timer);
    this.settled.update((value) => value + 1);
    this.tree()?.refresh();
  }

  openQuickOpen(): void {
    if (this.quickOpen()) return;
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.quickOpen.set(true);
  }

  protected closeQuickOpen(): void {
    this.quickOpen.set(false);
    this.opener?.focus();
    this.opener = null;
  }

  protected picked(pick: Pick): void {
    this.quickOpen.set(false);
    this.opener = null;
    const path = pick.path ?? this.path();
    if (path !== null) this.go.emit({ path, line: pick.line });
  }

  /** Esc goes back to the list when the two take turns. It stops here: on a chat's page it would interrupt Claude. */
  protected onEscape(event: Event): void {
    event.preventDefault();
    if (!this.split() && this.showing() === 'file') this.showing.set('nav');
  }

  /** Search in files, with the box focused. */
  openSearch(): void {
    this.tab.set('search');
    this.showing.set('nav');
    afterNextRender(() => this.search()?.focus(), { injector: this.injector });
  }

  protected showFolder(folder: string): void {
    this.tab.set('tree');
    this.showing.set('nav');
    void this.tree()?.reveal(folder, true);
  }

  protected startResize(start: PointerEvent): void {
    start.preventDefault();
    const from = this.navWidth();
    const move = (event: PointerEvent) => {
      const width = this.host.nativeElement.clientWidth;
      this.navWidth.set(Math.round(Math.min(Math.max(from + event.clientX - start.clientX, 180), Math.max(180, width - 320))));
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      localStorage.setItem(NAV_WIDTH_KEY, String(this.navWidth()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }
}
