import { NgTemplateOutlet } from '@angular/common';
import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  Directive,
  inject,
  input,
  linkedSignal,
  signal,
  TemplateRef,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon, type IconName } from '../icon';
import { Layout } from '../layout';
import { SidebarToggle } from '../sidebar-toggle';
import { ScopeTitle, type ViewId, ViewsBar } from './views';

/** A tab of the dock: its button in the header (or the phone's tab row), and a body given by `dockTab`. */
export type DockTab = {
  id: string;
  label: string;
  icon: IconName;
  count?: number;
  title?: string;
};

const MIN_WIDTH = 300;
/** The room the surface keeps beside the dock, at least. */
const SURFACE_ROOM = 640;

/** Where the dock's open tab is kept, for each kind of surface: none for a closed dock. */
export function dockKey(surface: string): string {
  return `ci.dock.${surface}`;
}

export function dockWidthKey(surface: string): string {
  return `ci.dock.${surface}.width`;
}

/** The keys each page kept its own panel under before the workbench, read once for its first look. */
const LEGACY: Readonly<Record<string, readonly [string, string]>> = {
  chat: ['ci.panel', 'ci.panel.width'],
  map: ['ci.map.panel', 'ci.map.panel.width'],
};

/** The tab the dock opens with: as kept (`none`: closed), when the surface still has it; else `initial`. */
export function openTab(kept: string | null, tabs: readonly string[], initial: string | null): string | null {
  if (kept === 'none') return null;
  return kept !== null && tabs.includes(kept) ? kept : initial;
}

/** The dock's width, dragged to `width`: at least its least, and never crowding the surface. */
export function dockWidth(width: number, windowWidth: number): number {
  return Math.min(Math.max(width, MIN_WIDTH), Math.max(MIN_WIDTH, windowWidth - SURFACE_ROOM));
}

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/**
 * The body of a dock tab, in the surface's page: `<ng-template dockTab="details">…</ng-template>`. It shows while its
 * tab is open, and is made only then unless `keep` (for what is drawn into once, as the map's details are).
 */
@Directive({ selector: 'ng-template[dockTab]' })
export class DockTabBody {
  readonly dockTab = input.required<string>();
  readonly keep = input(false, { transform: booleanAttribute });
  /** Fills the dock and scrolls on its own (a chat, the files), rather than scrolling in it. */
  readonly fill = input(false, { transform: booleanAttribute });
  readonly template = inject(TemplateRef);
}

/**
 * The workbench, of a workflow or of a project: a view in the middle (what you work on: the chat, the app, the schema,
 * the files) and a dock beside it on the right (what you work with: the workflow's chat, or the chat's own changes and
 * console). Its top bar says what it is of and holds the views (`views.ts`).
 *
 * The page gives the view's own controls (`ngProjectAs="[surfaceBar]"`, a row over it), anything for the end of the
 * top bar (`[workbenchEnd]`), the view as its content, and a `dockTab` template for each tab, whose buttons are in the
 * dock's head. Each kind of view keeps its own open tab and width. `]` shows or hides the dock. On a phone the view and
 * each tab are pages of their own, chosen in a row under the top bar.
 */
@Component({
  selector: 'app-workbench',
  imports: [NgTemplateOutlet, RouterLink, Icon, SidebarToggle, ScopeTitle, ViewsBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (!layout.wide() && back(); as link) {
        <a class="icon-btn" [routerLink]="link" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
      }
      <app-scope-title [projectId]="projectId()" [chatId]="chatId()" />
      @if (layout.wide()) {
        <app-views [projectId]="projectId()" [chatId]="chatId()" [current]="surface()" />
      }
      <span class="spacer"></span>
      <ng-content select="[workbenchEnd]" />
      @if (layout.wide() && wideTabs().length && open() === null) {
        <button type="button" class="icon-btn" (click)="toggleDock()" title="Show the dock (])" aria-label="Show the dock">
          <app-icon name="panel" [size]="16" />
        </button>
      }
    </header>

    @if (!layout.wide()) {
      <nav class="tabs" aria-label="View">
        <app-views [projectId]="projectId()" [chatId]="chatId()" [current]="surface()" (again)="showSurface()" />
        @if (tabs().length) {
          <div class="seg" role="group" aria-label="Beside it">
            @for (tab of tabs(); track tab.id) {
              <button type="button" [class.on]="phoneView() === tab.id" [attr.aria-pressed]="phoneView() === tab.id" (click)="phoneView.set(phoneView() === tab.id ? null : tab.id)">
                <app-icon [name]="tab.icon" [size]="14" /> {{ tab.label }}
                @if (tab.count) {
                  <span class="count">{{ tab.count }}</span>
                }
              </button>
            }
          </div>
        }
      </nav>
    }

    <div class="work" [class.split]="layout.wide() && shown() !== null" [style.--dock-width.px]="width()">
      <section class="surface" [hidden]="!layout.wide() && phoneView() !== null" [attr.aria-label]="surfaceLabel()">
        <div class="surface-bar"><ng-content select="[surfaceBar]" /></div>
        <div class="surface-body"><ng-content /></div>
      </section>
      <aside class="dock" [hidden]="shown() === null" [attr.aria-label]="shownLabel()">
        @if (layout.wide()) {
          <div class="resize" (pointerdown)="startResize($event)" title="Drag to resize" aria-hidden="true"></div>
          <div class="dock-head">
            @if (wideTabs().length > 1) {
              <div class="seg" role="group" aria-label="Dock">
                @for (tab of wideTabs(); track tab.id) {
                  <button type="button" [class.on]="open() === tab.id" [attr.aria-pressed]="open() === tab.id" (click)="show(tab.id)" [title]="tab.title ?? ''">
                    <app-icon [name]="tab.icon" [size]="14" /> {{ tab.label }}
                    @if (tab.count) {
                      <span class="count">{{ tab.count }}</span>
                    }
                  </button>
                }
              </div>
            } @else if (wideTabs()[0]; as only) {
              <span class="dock-title"><app-icon [name]="only.icon" [size]="14" /> {{ only.label }}</span>
            }
            <span class="spacer"></span>
            <button type="button" class="icon-btn" (click)="toggleDock()" title="Hide the dock (])" aria-label="Hide the dock">
              <app-icon name="x" [size]="15" />
            </button>
          </div>
        }
        @for (body of bodies(); track body) {
          @if (body.keep() || body.dockTab() === shown()) {
            <div class="dock-body" [class.fill]="body.fill()" [hidden]="body.dockTab() !== shown()">
              <ng-container [ngTemplateOutlet]="body.template" />
            </div>
          }
        }
      </aside>
    </div>
  `,
  styles: `
    :host { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .topbar { gap: var(--s3); }
    .spacer { flex: 1; }
    .tabs { display: flex; align-items: center; gap: var(--s2); padding: var(--s2) var(--s3); overflow-x: auto; border-bottom: 1px solid var(--border); background: var(--bg); scrollbar-width: none; }
    .tabs .seg { flex: none; }
    .tabs .seg :is(button, a) { height: 32px; font-size: var(--fs-ui); }
    .work { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); min-height: 0; }
    .work.split { grid-template-columns: minmax(0, 1fr) var(--dock-width, 440px); }
    .work > [hidden] { display: none; }
    .surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    /* The surface's own controls, in a row over it; none when the page gives none. */
    .surface-bar { flex: none; display: flex; align-items: center; gap: var(--s2); min-height: 48px; padding: 0 var(--s3); border-bottom: 1px solid var(--border); background: var(--bg); }
    .surface-bar:empty { display: none; }
    /* One cell: what the page puts on the surface fills it. */
    .surface-body { flex: 1; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); min-width: 0; min-height: 0; }
    .dock { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; border-left: 1px solid var(--border); background: var(--sidebar); }
    .dock-head { flex: none; display: flex; align-items: center; gap: var(--s2); height: 48px; padding: 0 var(--s2) 0 var(--s3); border-bottom: 1px solid var(--border); }
    .dock-title { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); font-weight: 600; color: var(--text); }
    .dock-body { flex: 1; min-width: 0; min-height: 0; overflow-y: auto; }
    .dock-body[hidden] { display: none; }
    .dock-body.fill { display: flex; flex-direction: column; overflow: hidden; }
    .dock-body.fill > ::ng-deep * { flex: 1; min-height: 0; }
    .resize { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; z-index: 4; }
    .resize::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 2px; background: transparent; transition: background-color var(--t) var(--ease); }
    .resize:hover::after { background: var(--accent); }
  `,
})
export class Workbench {
  protected readonly layout = inject(Layout);
  /** The project, and the workflow's chat when the workbench is a workflow's: its top bar says which, with its views. */
  readonly projectId = input.required<string>();
  readonly chatId = input<string | null>(null);
  /** The view in the middle (the chat, the schema, the files): each kind keeps its own open tab and width. */
  readonly surface = input.required<ViewId>();
  readonly surfaceLabel = input.required<string>();
  readonly surfaceIcon = input.required<IconName>();
  readonly tabs = input<readonly DockTab[]>([]);
  /** The tab open the first time, before one is kept. */
  readonly initial = input<string | null>(null);
  readonly defaultWidth = input(440);
  /** Where the phone's back button leads. */
  readonly back = input<readonly unknown[] | null>(null);

  protected readonly bodies = contentChildren(DockTabBody);
  protected readonly wideTabs = this.tabs;

  /** The tab open in the dock on a wide screen; null when the dock is hidden. */
  readonly open = linkedSignal<string | null>(() => {
    const surface = this.surface();
    return untracked(() => {
      const legacy = LEGACY[surface];
      const kept = localStorage.getItem(dockKey(surface)) ?? (legacy === undefined ? null : localStorage.getItem(legacy[0]));
      return openTab(kept, this.wideTabs().map((tab) => tab.id), this.initial() ?? this.wideTabs()[0]?.id ?? null);
    });
  });
  /** The tab shown instead of the surface on a phone; null for the surface. */
  readonly phoneView = signal<string | null>(null);
  /** The tab in sight: open beside the surface, or on a phone in its place. */
  readonly shown = computed(() => (this.layout.wide() ? this.open() : this.phoneView()));
  protected readonly shownLabel = computed(() => this.tabs().find((tab) => tab.id === this.shown())?.label ?? null);
  protected readonly width = linkedSignal(() => {
    const surface = this.surface();
    return untracked(() => {
      const legacy = LEGACY[surface];
      const kept = Number(localStorage.getItem(dockWidthKey(surface)) ?? (legacy === undefined ? null : localStorage.getItem(legacy[1])));
      return kept > 0 ? kept : this.defaultWidth();
    });
  });
  /** The last tab open, for `]` to open again. */
  private last: string | null = null;

  /** Brings a tab into sight: opens it in the dock, or on a phone shows it in the surface's place. */
  show(tab: string): void {
    if (this.layout.wide()) this.setOpen(tab);
    else this.phoneView.set(tab);
  }

  /** Brings the surface into sight on a phone; a wide screen always has it. */
  showSurface(): void {
    this.phoneView.set(null);
  }

  /** Opens a tab in the dock, or hides the dock when it is the one open. */
  toggle(tab: string): void {
    this.setOpen(this.open() === tab ? null : tab);
  }

  /** Shows the dock with the tab last open, or hides it. */
  toggleDock(): void {
    const tabs = this.wideTabs().map((tab) => tab.id);
    this.setOpen(this.open() !== null ? null : this.last !== null && tabs.includes(this.last) ? this.last : (this.initial() ?? tabs[0] ?? null));
  }

  private setOpen(tab: string | null): void {
    if (this.open() !== null) this.last = this.open();
    this.open.set(tab);
    localStorage.setItem(dockKey(this.surface()), tab ?? 'none');
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key !== ']' || event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || !this.layout.wide()) return;
    event.preventDefault();
    this.toggleDock();
  }

  protected startResize(start: PointerEvent): void {
    start.preventDefault();
    const from = this.width();
    const move = (event: PointerEvent) => this.width.set(dockWidth(from + start.clientX - event.clientX, window.innerWidth));
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      localStorage.setItem(dockWidthKey(this.surface()), String(this.width()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }
}
