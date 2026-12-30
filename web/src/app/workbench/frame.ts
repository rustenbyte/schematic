import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon, type IconName } from '../icon';
import { Layout } from '../layout';
import { SidebarToggle } from '../sidebar-toggle';
import { coverOf, type Detent, nextDetent, sheetHeight, snapHeight } from './sheet';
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

/** How far the sheet's head must move before it is dragged rather than tapped, in px. */
const DRAG_SLOP = 6;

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
 * dock's head. Each kind of view keeps its own open tab and width. `]` shows or hides the dock.
 *
 * On a phone the views are in a row under the top bar, and the dock is a sheet over the view (`sheet.ts`): at rest only
 * its bar of tabs shows; a tab opens it to half the height, or all of it for a chat. Its head drags it between them.
 *
 * In full screen (`full`, on a wide screen) the view has all of it: the bars are out of sight, and the dock slides over
 * the view, closed until it is asked for. The view stays where it is in the page: moved, a frame in it would load anew.
 */
@Component({
  selector: 'app-workbench',
  imports: [NgTemplateOutlet, RouterLink, Icon, SidebarToggle, ScopeTitle, ViewsBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '[class.full]': 'full()', '[class.bare]': 'layout.bare()' },
  template: `
    <header class="topbar" [class.wide]="layout.wide()" [class.split]="layout.wide() && shown() !== null" [style.--dock-width.px]="width()">
      <div class="start">
        <app-sidebar-toggle />
        @if (!layout.wide() && back(); as link) {
          <a class="icon-btn" [routerLink]="link" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
        }
        <app-scope-title [projectId]="projectId()" [chatId]="chatId()" [branch]="surface() !== 'app'" />
      </div>
      @if (layout.wide()) {
        <app-views [projectId]="projectId()" [chatId]="chatId()" [current]="surface()" />
      }
      <div class="end">
        <ng-content select="[workbenchEnd]" />
        @if (layout.wide() && wideTabs().length && open() === null) {
          <button type="button" class="icon-btn" (click)="toggleDock()" title="Show the dock (])" aria-label="Show the dock">
            <app-icon name="panel" [size]="16" />
          </button>
        }
      </div>
    </header>

    @if (!layout.wide()) {
      <nav class="tabs" aria-label="View">
        <app-views [projectId]="projectId()" [chatId]="chatId()" [current]="surface()" (again)="showSurface()" />
      </nav>
    }

    <div
      class="work"
      #work
      [class.split]="layout.wide() && !full() && shown() !== null"
      [class.sheeted]="sheeted()"
      [style.--dock-width.px]="width()"
      [style.--sheet-bar.px]="sheeted() ? barHeight() : null"
    >
      <section class="surface" [attr.aria-label]="surfaceLabel()">
        <div class="surface-bar"><ng-content select="[surfaceBar]" /></div>
        <div class="surface-body"><ng-content /></div>
      </section>
      <aside
        class="dock"
        #dock
        [hidden]="layout.wide() ? shown() === null : !sheeted()"
        [class.phone-sheet]="sheeted()"
        [class.at-bar]="sheeted() && detent() === 'bar' && dragHeight() === null"
        [class.dragging]="dragHeight() !== null"
        [class.measured]="barHeight() > 0"
        [style.height.px]="sheeted() ? sheetPx() : null"
        [attr.aria-label]="shownLabel()"
        (focusin)="focusedIn($event)"
      >
        @if (layout.wide()) {
          <div class="resize" (pointerdown)="startResize($event)" title="Drag to resize" aria-hidden="true"></div>
          <div class="dock-head">
            @if (wideTabs().length > 1) {
              <div class="seg" role="group" aria-label="Dock">
                @for (tab of wideTabs(); track tab.id) {
                  <button type="button" [class.on]="shown() === tab.id" [attr.aria-pressed]="shown() === tab.id" (click)="show(tab.id)" [title]="tab.title ?? ''">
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
        } @else {
          <div class="sheet-head" (pointerdown)="startDrag($event)" (pointermove)="moveDrag($event)" (pointerup)="endDrag($event)" (pointercancel)="endDrag($event)">
            <button
              type="button"
              class="handle"
              (click)="tapHandle()"
              [attr.aria-label]="detent() === 'full' ? 'Lower the panel' : 'Raise the panel'"
              [attr.aria-expanded]="detent() !== 'bar'"
            >
              <span aria-hidden="true"></span>
            </button>
            <div class="seg" role="group" aria-label="Beside it">
              @for (tab of tabs(); track tab.id) {
                <button type="button" [class.on]="phoneView() === tab.id" [attr.aria-pressed]="phoneView() === tab.id" (click)="tapTab(tab.id)">
                  <app-icon [name]="tab.icon" [size]="14" /> <span class="ellipsis">{{ tab.label }}</span>
                  @if (tab.count) {
                    <span class="count">{{ tab.count }}</span>
                  }
                </button>
              }
            </div>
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
    .start { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--s3); }
    .end { flex: none; display: flex; align-items: center; gap: var(--s3); }
    /*
     * On a wide screen the views are centred over the view in the middle, as what it shows is: the title before them,
     * the rest of the bar after them, over the dock while it is open (its column is the dock's width less a gap, so the
     * middle of the others is the view's). Where the whole title does not fit before them, they move along for it, as
     * far as leaves the views and the rest their 600px; past that the title is cut short.
     */
    .topbar.wide { container-type: inline-size; display: grid; grid-template-columns: minmax(auto, 1fr) auto minmax(auto, 1fr); }
    .topbar.wide.split { grid-template-columns: minmax(auto, 1fr) auto minmax(auto, 1fr) minmax(auto, calc(var(--dock-width, 440px) - var(--s3))); }
    .topbar.wide .start { min-width: auto; max-width: max(20cqi, 100cqi - 600px); }
    .topbar.wide .end { grid-column: -2; justify-self: end; }
    .spacer { flex: 1; }
    .tabs { display: flex; align-items: center; gap: var(--s2); padding: var(--s2) var(--s3); overflow-x: auto; border-bottom: 1px solid var(--border); background: var(--bg); scrollbar-width: none; }
    .tabs .seg { flex: none; }
    .tabs .seg :is(button, a) { height: 32px; font-size: var(--fs-ui); }
    .work { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); min-height: 0; }
    .work.split { grid-template-columns: minmax(0, 1fr) var(--dock-width, 440px); }
    .work > [hidden] { display: none; }
    .surface { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    /* The surface's own controls, in a row over it; none when the page gives none. */
    .surface-bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; column-gap: var(--s2); min-height: 48px; padding: 0 var(--s3); border-bottom: 1px solid var(--border); background: var(--bg); }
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
    /* In full screen: no bars, and the dock over the view's right side. */
    :host(.full) > .topbar, :host(.full) .surface-bar { display: none; }
    :host(.full) .work { position: relative; }
    :host(.full) .dock { position: absolute; top: 0; right: 0; bottom: 0; z-index: 20; width: min(var(--dock-width, 440px), 100%); box-shadow: var(--shadow-lg); animation: slide-in var(--t-slow) var(--ease-out); }
    :host(.full.bare) .dock { visibility: hidden; }
    @keyframes slide-in { from { translate: 100% 0; } }
    /* On a phone: the dock is a sheet over the view, whose bar of tabs rests along the bottom. */
    .work.sheeted { position: relative; }
    .work.sheeted > .surface { padding-bottom: var(--sheet-bar, 0px); }
    .dock.phone-sheet { position: absolute; left: 0; right: 0; bottom: 0; z-index: 20; height: 0; overflow: hidden; border-left: 0; border-radius: var(--r-xl) var(--r-xl) 0 0; background: var(--surface); box-shadow: var(--shadow-lg); padding-bottom: var(--bottom); }
    .dock.phone-sheet.measured { transition: height var(--t-slow) var(--ease-out); }
    .dock.phone-sheet.dragging { transition: none; }
    .dock.phone-sheet.at-bar { border-radius: 0; box-shadow: 0 -1px 0 var(--border); background: var(--bg); }
    .sheet-head { flex: none; position: relative; padding: 14px var(--s3) var(--s2); touch-action: none; user-select: none; -webkit-user-select: none; }
    .handle { position: absolute; top: 0; left: 50%; translate: -50% 0; display: grid; place-items: center; width: 72px; height: 14px; padding: 0; border: 0; background: none; touch-action: none; }
    .handle span { width: 36px; height: 4px; border-radius: 2px; background: var(--border-strong); }
    .sheet-head .seg { display: flex; width: 100%; }
    .sheet-head .seg button { flex: 1 1 auto; min-width: 0; height: 34px; padding: 0 6px; font-size: var(--fs-ui); }
    .dock.phone-sheet .dock-body { overscroll-behavior: contain; border-top: 1px solid var(--border); }
    /* Typing in the view (the chat's box): the bar steps aside, rather than sit between the box and the keyboard. */
    .work.sheeted:has(> .surface :is(input, textarea, [contenteditable='true']):focus) > .dock.at-bar { display: none; }
    .work.sheeted:has(> .surface :is(input, textarea, [contenteditable='true']):focus) > .surface { padding-bottom: 0; }
    @media (prefers-reduced-motion: reduce) {
      .dock.phone-sheet.measured { transition: none; }
      :host(.full) .dock { animation: none; }
    }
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
  /** The view has the whole window, the dock over it: for a wide screen only. */
  readonly full = input(false);
  /** The tab a phone's sheet opens at when it is dragged up from its bar, before any was open. */
  readonly phoneInitial = input<string | null>(null);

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
  /** The tab open over the view in full screen, which starts with none: not kept, so the dock beside it stays as it was. */
  private readonly over = linkedSignal<string | null>(() => {
    this.full();
    return null;
  });
  /** The tab open in the phone's sheet; null while the sheet rests at its bar. */
  readonly phoneView = signal<string | null>(null);
  /** How high the phone's sheet stands while a tab is open in it. */
  readonly phoneHeight = signal<'half' | 'full'>('half');
  /** The tab in sight: open beside the surface, over it in full screen, or on a phone in the sheet over it. */
  readonly shown = computed(() => (!this.layout.wide() ? this.phoneView() : this.full() ? this.over() : this.open()));
  /** Whether the dock is the phone's sheet: a narrow screen, and a view with tabs. */
  protected readonly sheeted = computed(() => !this.layout.wide() && this.tabs().length > 0);
  protected readonly detent = computed<Detent>(() => (this.phoneView() === null ? 'bar' : this.phoneHeight()));
  /** The work area's height, and the sheet's bar's: what the sheet's heights are measured against. */
  private readonly area = signal(0);
  protected readonly barHeight = signal(0);
  /** The sheet's height while its head is dragged; null at rest. */
  protected readonly dragHeight = signal<number | null>(null);
  protected readonly sheetPx = computed(() => this.dragHeight() ?? sheetHeight(this.detent(), this.area(), this.barHeight()));
  /** How much of the view the phone's sheet covers above its bar, in px: what a view keeps what it selects clear of. */
  readonly cover = computed(() => (this.sheeted() ? coverOf(this.detent(), this.area(), this.barHeight()) : 0));
  /** How much of the view's right side the dock covers in full screen, in px. */
  readonly coverRight = computed(() => (this.full() && this.layout.wide() && this.shown() !== null ? this.width() : 0));
  private readonly workBox = viewChild<ElementRef<HTMLElement>>('work');
  private readonly dockBox = viewChild<ElementRef<HTMLElement>>('dock');
  /** The last tab open in the phone's sheet, for the sheet to open at again. */
  private lastPhone: string | null = null;
  private drag: { pointer: number; y: number; from: number; moved: boolean; samples: { y: number; t: number }[] } | null = null;
  /** A drag just ended: the click it ends in is not a tap. */
  private dragged = false;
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

  constructor() {
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      const work = this.workBox()?.nativeElement;
      if (work === undefined) return;
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(work);
      destroyed.onDestroy(() => observer.disconnect());
      this.measure();
    });
    // The sheet's head is drawn as the screen narrows: its bar is measured once it is there.
    effect(() => {
      if (this.sheeted()) requestAnimationFrame(() => this.measure());
    });
  }

  /**
   * Brings a tab into sight: opens it in the dock, or on a phone in the sheet. A sheet resting at its bar rises to half
   * the height (all of it for a chat), or to `height`; one already open keeps its height unless `height` is given.
   */
  show(tab: string, height?: 'half' | 'full'): void {
    if (this.layout.wide()) {
      this.setOpen(tab);
      return;
    }
    const was = this.phoneView();
    this.phoneView.set(tab);
    if (height !== undefined) this.phoneHeight.set(height);
    else if (was === null) this.phoneHeight.set(this.fills(tab) ? 'full' : 'half');
  }

  /** Brings the surface into sight on a phone: the sheet goes down to its bar. A wide screen always has it. */
  showSurface(): void {
    this.rest('bar');
  }

  /** Whether a tab fills the dock with what scrolls on its own: the chat. */
  private fills(tab: string): boolean {
    return this.bodies().find((body) => body.dockTab() === tab)?.fill() ?? false;
  }

  /** The tab the sheet opens at from its bar: the last one open, else the view's first. */
  private reopened(): string | null {
    const tabs = this.tabs().map((tab) => tab.id);
    const wanted = [this.lastPhone, this.phoneInitial(), this.initial(), tabs[0] ?? null];
    return wanted.find((tab) => tab !== null && tabs.includes(tab)) ?? null;
  }

  /** Puts the phone's sheet at rest at a height. */
  private rest(detent: Detent): void {
    const open = this.phoneView();
    if (detent === 'bar') {
      if (open !== null) this.lastPhone = open;
      this.phoneView.set(null);
      return;
    }
    this.phoneHeight.set(detent);
    if (open === null) this.phoneView.set(this.reopened());
  }

  protected tapTab(tab: string): void {
    if (this.dragged) return;
    if (this.phoneView() === tab) this.rest('bar');
    else this.show(tab);
  }

  protected tapHandle(): void {
    if (this.dragged) return;
    this.rest(nextDetent(this.detent()));
  }

  /** Typing in the sheet (the chat's box) takes all of the height, as the keyboard takes its half. */
  protected focusedIn(event: FocusEvent): void {
    if (this.sheeted() && this.phoneView() !== null && typing(event.target) && !(event.target instanceof HTMLSelectElement)) {
      this.phoneHeight.set('full');
    }
  }

  protected startDrag(event: PointerEvent): void {
    if (event.button !== 0 || !this.sheeted()) return;
    const from = this.dockBox()?.nativeElement.getBoundingClientRect().height ?? this.sheetPx();
    this.drag = { pointer: event.pointerId, y: event.clientY, from, moved: false, samples: [{ y: event.clientY, t: event.timeStamp }] };
  }

  protected moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || event.pointerId !== drag.pointer) return;
    const up = drag.y - event.clientY;
    if (!drag.moved) {
      if (Math.abs(up) < DRAG_SLOP) return;
      drag.moved = true;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      // Dragged up from its bar, the sheet shows the tab it will open at.
      if (this.phoneView() === null) this.phoneView.set(this.reopened());
    }
    drag.samples = [...drag.samples, { y: event.clientY, t: event.timeStamp }].filter((sample) => event.timeStamp - sample.t < 120);
    this.dragHeight.set(Math.min(Math.max(drag.from + up, this.barHeight()), this.area()));
  }

  protected endDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || event.pointerId !== drag.pointer) return;
    this.drag = null;
    if (!drag.moved) return;
    const first = drag.samples[0];
    const elapsed = first === undefined ? 0 : event.timeStamp - first.t;
    const velocity = first === undefined || elapsed <= 0 ? 0 : (first.y - event.clientY) / elapsed;
    const height = this.dragHeight() ?? drag.from;
    // A sheet let go back at its bar closes the tab it showed while dragged.
    this.dragHeight.set(null);
    this.rest(snapHeight(height, velocity, this.area(), this.barHeight()));
    this.dragged = true;
    setTimeout(() => (this.dragged = false));
  }

  private measure(): void {
    const work = this.workBox()?.nativeElement;
    if (work === undefined) return;
    this.area.set(work.clientHeight);
    const dock = this.dockBox()?.nativeElement;
    const head = dock?.querySelector('.sheet-head');
    if (dock === undefined || !(head instanceof HTMLElement)) return;
    const bar = Math.round(head.getBoundingClientRect().height + (parseFloat(getComputedStyle(dock).paddingBottom) || 0));
    if (bar > 0) this.barHeight.set(bar);
  }

  /** Opens a tab in the dock, or hides the dock when it is the one open. */
  toggle(tab: string): void {
    this.setOpen(this.shown() === tab ? null : tab);
  }

  /** Shows the dock with the tab last open (in full screen always the first one, as its key says: the chat), or hides it. */
  toggleDock(): void {
    const tabs = this.wideTabs().map((tab) => tab.id);
    const last = this.full() ? null : this.last;
    this.setOpen(this.shown() !== null ? null : last !== null && tabs.includes(last) ? last : (this.initial() ?? tabs[0] ?? null));
  }

  private setOpen(tab: string | null): void {
    if (this.shown() !== null) this.last = this.shown();
    if (this.full()) {
      this.over.set(tab);
      return;
    }
    this.open.set(tab);
    localStorage.setItem(dockKey(this.surface()), tab ?? 'none');
  }

  /** `]` shows or hides the dock, and ⌥] does while typing too. A Mac types a character for it, so that goes by the key. */
  protected onKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.defaultPrevented || !this.layout.wide()) return;
    if (event.altKey ? event.code !== 'BracketRight' || event.shiftKey : event.key !== ']' || typing(event.target)) return;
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
