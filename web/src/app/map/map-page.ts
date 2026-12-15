import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  signal,
  untracked,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, type MapElement, type MapShow, type MapSight, type MapView } from '../api';
import { addToDraft } from '../drafts';
import { ago } from '../format';
import { Icon, type IconName } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { ChatPage } from '../pages/chat';
import { ContextMenu, type MenuEntry } from '../context-menu';
import { Workspace } from '../workspace';
import {
  LEVELS,
  MapError,
  mapFetch,
  type CallData,
  type ComparisonIndex,
  type Fetch,
  type FlowPath,
  type Level,
  type Part,
  type PartDetail,
  type Sheet,
  type SheetComparison,
  type SheetFlows,
  type SheetIndex,
  type State,
  type StateList,
} from './api';
import { aboutFlow, aboutPart, aboutSheet, aboutWire } from './ask';
import { Inspector, type PanelContext, type WireData } from './inspector';
import { LayoutEngine, type PlacedPart } from './layout';
import { MapNav, type SheetLink } from './map-nav';
import { besideChatKey, Shows } from './shows';
import {
  at,
  drawing,
  elkGraph,
  highlight,
  pickPart,
  pickWire,
  wireKey,
  type Choice,
  type Drawing,
  type Grouping,
  type Highlight,
  type Point,
  type ViewState,
  type Wire,
} from './model';
import { readableTest, testFile } from './names';
import { fillTitleBlock, NO_FLOWS, SidePane, sheetTitle, type Drawn } from './pane';
import {
  besideOf,
  childrenOf,
  nearestSheet,
  parentOf,
  pathTo,
  type Node,
  type SheetAt,
} from './tree';
import { SheetView } from './view';
import { Viewport } from './viewport';

const GROUPINGS: readonly { id: Grouping; label: string }[] = [
  { id: 'none', label: 'No groups' },
  { id: 'role', label: 'Roles' },
  { id: 'file', label: 'Files' },
  { id: 'service', label: 'Services' },
];
const LEVEL_LABELS: Readonly<Record<Level, string>> = {
  context: 'Context',
  container: 'Container',
  component: 'Component',
  code: 'Code',
};

/** The open sheet's pane, or the pane beside it. */
type PaneName = 'main' | 'side';

/**
 * What the side panel shows on a wide screen: the chat beside the map, the details of what is selected, or the flows.
 * On a phone each is a view of its own, as the drawing is.
 */
type Panel = 'chat' | 'details' | 'flows';
type View = 'map' | 'sheets' | Panel;
const PANEL_KEY = 'ci.map.panel';
const PANEL_WIDTH_KEY = 'ci.map.panel.width';
const VIEWS: readonly { id: View; label: string; icon: IconName }[] = [
  { id: 'map', label: 'Map', icon: 'sheet' },
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'sheets', label: 'Sheets', icon: 'folder' },
  { id: 'details', label: 'Details', icon: 'info' },
  { id: 'flows', label: 'Flows', icon: 'branch' },
];

/** Where the map stands: loading, drawn, not scanned yet, schematic off, or failing. */
type Phase = 'loading' | 'ready' | 'missing' | 'off' | 'failed';

/** A row of the folder tree in the rail; its children are shown only on the way to the open sheet. */
type TreeRow = {
  id: string;
  title: string;
  count: string;
  status: string;
  number: number;
  hint: string;
  layerStart: boolean;
  current: boolean;
  children: TreeRow[] | null;
};

type FlowGroup = {
  file: string;
  folder: string;
  stem: string;
  open: boolean;
  flows: { flow: FlowPath; name: string; param: string }[];
};

function part(value: string): string {
  return encodeURIComponent(value);
}

/**
 * A project's map: schematic's sheets of it, at the four C4 levels, with its flows, and a second sheet beside.
 *
 * Opening another sheet adds a step to the browser's history, so Back and Forward walk the sheets seen; Backspace
 * opens the sheet of the folder above. A click selects a part or a wire and shows its details, and never opens
 * anything; a right-click offers to open the sheet a part stands for in its pane or beside it. The address keeps the
 * view (`#sheet=…&level=…`), so a view can be shared as a link. The scan runs from here, and the map draws itself
 * again when a scan writes a new one.
 */
@Component({
  selector: 'app-map',
  imports: [NgTemplateOutlet, RouterLink, FormsModule, Icon, ChatPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrl: './map.css',
  host: {
    '(document:keydown)': 'key($event)',
    '(window:popstate)': 'popped()',
    '(window:focus)': 'refreshMap()',
  },
  template: `
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="icon-btn" [routerLink]="['/p', projectId()]" aria-label="Back"
          ><app-icon name="chevron-left" [size]="20"
        /></a>
      }
      <div class="title" [class.pad]="layout.wide()">
        <nav class="where" aria-label="Sheet path">
          @for (step of crumbs(); track step.id; let first = $first; let last = $last) {
            @if (!first) {
              <span class="sep" aria-hidden="true">/</span>
            }
            @if (last) {
              <span class="here ellipsis" aria-current="page">{{ step.title }}</span>
            } @else {
              <button type="button" (click)="go(navigate(step.id))">{{ step.title }}</button>
            }
          } @empty {
            <span class="here">Map</span>
          }
        </nav>
        <span class="sub">
          <span class="ellipsis">Map of {{ projectName() }}</span>
          @if (states().states.length > 1) {
            <span class="sep" aria-hidden="true">/</span>
            <select
              class="inline-select"
              aria-label="State"
              [value]="head()"
              (change)="chooseHead($any($event.target).value)"
            >
              @for (s of states().states; track s.id) {
                <option [value]="s.id" [title]="s.subject" [selected]="s.id === head()">
                  {{ s.label }}
                </option>
              }
            </select>
            <span>against</span>
            <select
              class="inline-select"
              aria-label="Compared with"
              (change)="chooseBase($any($event.target).value)"
            >
              <option value="" [selected]="base() === null">nothing</option>
              @for (s of states().states; track s.id) {
                @if (s.id !== head()) {
                  <option [value]="s.id" [title]="s.subject" [selected]="s.id === base()">
                    {{ s.label }}
                  </option>
                }
              }
            </select>
          }
          @if (scanning()) {
            <span class="sep" aria-hidden="true">/</span>
            <span class="scan-state busy"
              ><span class="spin" aria-hidden="true"></span> Scanning {{ running() }}</span
            >
          } @else if (map()?.scan?.ok === false) {
            <span class="sep" aria-hidden="true">/</span>
            <button type="button" class="scan-state fault" (click)="scanOpen.set(true)">
              Last scan failed
            </button>
          } @else if (changed() > 0) {
            <span class="sep" aria-hidden="true">/</span>
            <button
              type="button"
              class="scan-state stale"
              (click)="scanOpen.set(true)"
              [title]="changedTitle()"
            >
              {{ changed() }} {{ changed() === 1 ? 'file' : 'files' }} changed since the scan
            </button>
          } @else if (map()?.scannedAt) {
            <span class="sep" aria-hidden="true">/</span>
            <span class="scan-state">Scanned {{ when(map()!.scannedAt!) }}</span>
          }
        </span>
      </div>
      <button
        type="button"
        class="btn small"
        [class.primary]="changed() > 0 && !scanning()"
        (click)="scanOpen.set(!scanOpen())"
        [attr.aria-expanded]="scanOpen()"
        aria-controls="map-scan"
      >
        Scan
      </button>
      @if (layout.wide()) {
        <div class="seg" role="group" aria-label="Side panel">
          <button
            type="button"
            [class.on]="panel() === 'chat'"
            [attr.aria-pressed]="panel() === 'chat'"
            (click)="togglePanel('chat')"
            title="A chat beside the map: Claude shows you here what it talks about"
          >
            <app-icon name="chat" [size]="14" /> Chat
          </button>
          <button
            type="button"
            [class.on]="panel() === 'details'"
            [attr.aria-pressed]="panel() === 'details'"
            (click)="togglePanel('details')"
            title="Details  ]"
          >
            <app-icon name="info" [size]="14" /> Details
          </button>
          <button
            type="button"
            [class.on]="panel() === 'flows'"
            [attr.aria-pressed]="panel() === 'flows'"
            (click)="togglePanel('flows')"
          >
            <app-icon name="branch" [size]="14" /> Flows
            @if (flowCount()) {
              <span class="count">{{ flowCount() }}</span>
            }
          </button>
        </div>
      }
    </header>

    @if (!layout.wide()) {
      <nav class="tabs" aria-label="View">
        <div class="seg">
          @for (one of views; track one.id) {
            <button
              type="button"
              [class.on]="phoneView() === one.id"
              [attr.aria-pressed]="phoneView() === one.id"
              (click)="phoneView.set(one.id)"
            >
              <app-icon [name]="one.icon" [size]="14" /> {{ one.label }}
            </button>
          }
        </div>
      </nav>
    }

    <div
      class="work"
      [class.split]="layout.wide() && panel() !== null"
      [style.--panel-width.px]="panelWidth()"
    >
      <main
        class="stage"
        #stage
        [class.busy]="busy()"
        [hidden]="!layout.wide() && phoneView() !== 'map'"
      >
        <div class="progress" aria-hidden="true"></div>
        <svg class="drawing" #svg aria-label="Sheet"></svg>
        @if (phase() === 'ready') {
          <div class="toolbar sheet-tools">
            <div class="segmented" role="group" aria-label="C4 level">
              @for (one of levels; track one) {
                <button [attr.aria-pressed]="level() === one" (click)="go(zoom(one))">
                  {{ levelLabel[one] }}
                </button>
              }
            </div>
            <span class="divider" aria-hidden="true"></span>
            <div class="segmented" role="group" aria-label="Group by">
              @for (one of groupings; track one.id) {
                <button [attr.aria-pressed]="grouping() === one.id" (click)="regroup(one.id)">
                  {{ one.label }}
                </button>
              }
            </div>
            <span class="divider" aria-hidden="true"></span>
            <button class="tool" (click)="expandAll()">Expand all</button>
            <button class="tool" (click)="collapseAll()">Collapse all</button>
          </div>
          <div class="toolbar zoom" role="group" aria-label="Zoom">
            <button class="tool" aria-label="Zoom out" (click)="viewport?.zoomBy(0.8)">−</button>
            <button class="tool" (click)="viewport?.fit(size.width, size.height)">Fit</button>
            <button class="tool" aria-label="Zoom in" (click)="viewport?.zoomBy(1.25)">+</button>
          </div>
        }
        <div
          class="title-block"
          #titleBlock
          aria-label="Title block"
          [hidden]="phase() !== 'ready'"
        ></div>
        @if (notice()) {
          <p class="notice" role="alert">
            {{ notice() }} <button class="text-button" (click)="notice.set('')">Dismiss</button>
          </p>
        }
        @if (phase() !== 'ready' && phase() !== 'loading') {
          <div class="empty-sheet">
            <div class="card">
              @switch (phase()) {
                @case ('missing') {
                  <h1>No map of {{ project()?.name ?? 'this project' }} yet</h1>
                  <p>
                    A scan reads the code with the project's own tools (mypy, the TypeScript and
                    Angular compilers, rust-analyzer) and draws every folder as a sheet. It writes
                    nothing into the project.
                  </p>
                }
                @case ('off') {
                  <h1>Maps are off</h1>
                  <p>{{ map()?.reason ?? failure() }}</p>
                }
                @default {
                  <h1>The map could not be drawn</h1>
                  <p>{{ failure() }}</p>
                }
              }
              @if (phase() !== 'off') {
                <ng-container *ngTemplateOutlet="scanForm" />
              }
            </div>
          </div>
        }
        @if (scanOpen() && phase() === 'ready') {
          <div class="scan-sheet toolbar" id="map-scan" role="dialog" aria-label="Scan">
            <ng-container *ngTemplateOutlet="scanForm" />
          </div>
        }
        @if (pointer(); as p) {
          <div class="toolbar pointer" role="status">
            <span class="pointer-mark" aria-hidden="true"
              ><app-icon name="sheet" [size]="14"
            /></span>
            <div class="pointer-text">
              <span class="pointer-from"
                >Claude showed you this {{ p.from ? 'in ' + p.from : '' }}</span
              >
              @if (p.note) {
                <span class="pointer-note">{{ p.note }}</span>
              }
              @if (p.what) {
                <span class="pointer-what">{{ p.what }}</span>
              }
            </div>
            <button
              type="button"
              class="icon-btn"
              (click)="clearShown()"
              title="Clear what Claude showed"
              aria-label="Clear what Claude showed"
            >
              <app-icon name="x" [size]="14" />
            </button>
          </div>
        }
      </main>

      <aside
        class="panel"
        id="map-panel"
        [hidden]="layout.wide() ? panel() === null : phoneView() === 'map'"
        [class.chatting]="shownPanel() === 'chat'"
        [attr.aria-label]="panelLabel()"
      >
        @if (layout.wide()) {
          <div
            class="resize"
            (pointerdown)="startResize($event)"
            title="Drag to resize"
            aria-hidden="true"
          ></div>
        }
        <div class="panel-body">
          @if (shownPanel() === 'chat') {
            <section class="beside" aria-label="Chat beside the map">
              <div class="beside-head">
                @if (besideChat(); as c) {
                  <span [class]="'dot ' + c.status" aria-hidden="true"></span>
                  <select
                    class="inline-select beside-pick"
                    aria-label="The chat beside the map"
                    (change)="chooseChat($any($event.target).value)"
                  >
                    @for (one of projectChats(); track one.id) {
                      <option [value]="one.id" [selected]="one.id === c.id">
                        {{ one.title || 'New chat' }}
                      </option>
                    }
                  </select>
                  <a
                    class="icon-btn"
                    [routerLink]="['/c', c.id]"
                    title="Open the chat on its own"
                    aria-label="Open the chat on its own"
                    ><app-icon name="open" [size]="15"
                  /></a>
                } @else {
                  <span class="beside-title">Chat</span>
                }
                <button
                  type="button"
                  class="icon-btn"
                  (click)="go(newBesideChat())"
                  [disabled]="workspace.starting() !== null"
                  title="A new chat beside the map"
                  aria-label="A new chat beside the map"
                >
                  <app-icon name="plus" [size]="16" />
                </button>
              </div>
              @if (selection(); as picked) {
                <div class="beside-context">
                  <span class="ellipsis"
                    >Claude sees <b>{{ picked }}</b> selected</span
                  >
                  <button type="button" class="btn small ghost" (click)="askAbout(subject())">
                    Ask about it <kbd>A</kbd>
                  </button>
                </div>
              }
              @if (besideChat(); as c) {
                <app-chat [chatId]="c.id" [embedded]="true" />
              } @else {
                <div class="beside-empty empty-state">
                  <span class="glyph"><app-icon name="sheet" [size]="20" /></span>
                  <h2>Talk about the map</h2>
                  <p>
                    A chat beside the map: Claude sees what you select here, and shows you on the
                    map the parts it talks about.
                  </p>
                  <button
                    type="button"
                    class="btn primary"
                    (click)="go(newBesideChat())"
                    [disabled]="workspace.starting() !== null"
                  >
                    <app-icon name="plus" [size]="15" /> Start a chat
                  </button>
                </div>
              }
            </section>
          }
          <div class="inspector" #inspector [hidden]="shownPanel() !== 'details'"></div>
          @if (shownPanel() === 'flows') {
            <section class="flows">
              <div class="flows-head">
                <input
                  type="search"
                  class="input"
                  aria-label="Filter flows"
                  placeholder="Filter flows"
                  [ngModel]="filter()"
                  (ngModelChange)="filter.set($event)"
                />
                @if (flow()) {
                  <button type="button" class="btn small ghost" (click)="chooseFlow(null)">
                    Clear
                  </button>
                }
              </div>
              <div class="flow-groups">
                @for (group of flowGroups(); track group.file) {
                  <details [open]="group.open">
                    <summary>
                      <span class="file" [title]="group.file"
                        ><span class="folder">{{ group.folder }}</span
                        ><span class="stem">{{ group.stem }}</span></span
                      >
                      <span class="tally">{{ group.flows.length }}</span>
                    </summary>
                    <ul>
                      @for (entry of group.flows; track entry.flow.test) {
                        <li>
                          <button
                            type="button"
                            [class]="entry.flow.outcome"
                            [attr.aria-pressed]="entry.flow === flow()"
                            (click)="chooseFlow(entry.flow === flow() ? null : entry.flow)"
                          >
                            {{ entry.name }}
                            @if (entry.param) {
                              <span class="param"> {{ entry.param }}</span>
                            }
                          </button>
                        </li>
                      }
                    </ul>
                  </details>
                } @empty {
                  <p class="empty">{{ noFlows() }}</p>
                }
              </div>
            </section>
          }
          @if (shownPanel() === 'sheets') {
            <nav class="phone-sheets" aria-label="Sheets">
              @for (sheet of sheetLinks(); track sheet.id) {
                <button
                  type="button"
                  [class.current]="sheet.current"
                  [style.--depth]="sheet.depth"
                  (click)="phoneView.set('map'); go(navigate(sheet.id))"
                >
                  <span class="ellipsis">{{ sheet.title }}</span>
                  <span class="n">{{ sheet.count }}</span>
                </button>
              }
            </nav>
          }
        </div>
      </aside>
    </div>

    <ng-template #scanForm>
      <form class="scan-form" (submit)="$event.preventDefault(); startScan()">
        <label for="map-packages">Packages</label>
        <input
          id="map-packages"
          name="packages"
          [(ngModel)]="packages"
          placeholder="found by schematic"
          autocomplete="off"
          spellcheck="false"
        />
        <p class="hint">
          Folders or names, separated by commas: <code>server</code>, <code>web=frontend/src</code>.
          Left empty, schematic finds them.
        </p>
        <div class="actions">
          @if (scanning()) {
            <button type="button" class="btn small" (click)="stopScan()">Stop</button>
          } @else {
            <button type="submit" class="btn small primary">Scan</button>
          }
          @if (map()?.changed?.count && !scanning()) {
            <span class="hint">{{ changedTitle() }}</span>
          }
        </div>
      </form>
      @if (output().length) {
        <pre class="scan-output" [class.fault]="map()?.scan?.ok === false" #log>{{
          output().join(
            '
'
          )
        }}</pre>
      }
    </ng-template>
  `,
})
export class MapPage implements OnDestroy {
  readonly projectId = input.required<string>();

  private readonly api = inject(Api);
  private readonly live = inject(Live);
  protected readonly workspace = inject(Workspace);
  private readonly router = inject(Router);
  private readonly shows = inject(Shows);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly layout = inject(Layout);
  private readonly nav = inject(MapNav);
  private readonly contextMenu = inject(ContextMenu);
  /** Opens a sheet chosen in the app's sidebar. */
  private readonly openChosen = (sheetId: string): void => this.go(this.navigate(sheetId));

  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly titleBlock = viewChild.required<ElementRef<HTMLDivElement>>('titleBlock');
  private readonly inspectorBox = viewChild.required<ElementRef<HTMLDivElement>>('inspector');
  private readonly outputBox = viewChild<ElementRef<HTMLPreElement>>('log');
  private readonly besideChatPage = viewChild(ChatPage);

  protected readonly views = VIEWS;
  protected readonly phoneView = signal<View>('map');
  protected readonly panel = signal<Panel | null>(this.storedPanel());
  protected readonly panelWidth = signal(Number(localStorage.getItem(PANEL_WIDTH_KEY)) || 400);
  /** What the side panel, or the phone's view, shows. */
  protected readonly shownPanel = computed<View | null>(() =>
    this.layout.wide() ? this.panel() : this.phoneView(),
  );
  protected readonly panelLabel = computed(
    () => VIEWS.find((one) => one.id === this.shownPanel())?.label ?? 'Details',
  );
  protected readonly levels = LEVELS;
  protected readonly levelLabel = LEVEL_LABELS;
  protected readonly groupings = GROUPINGS;

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  /** The project's map: as last loaded or as the stream last told it, whichever came later. */
  protected readonly map = signal<MapView | null>(null);
  protected readonly scanning = computed(() => {
    const scan = this.map()?.scan;
    return scan !== null && scan !== undefined && scan.finishedAt === null;
  });
  protected readonly changed = computed(() => this.map()?.changed.count ?? 0);
  protected readonly changedTitle = computed(() => {
    const changed = this.map()?.changed;
    if (!changed || changed.count === 0) return '';
    const more = changed.count - changed.files.length;
    return `Changed since the scan: ${changed.files.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  });
  protected readonly output = computed(() => this.map()?.scan?.output ?? []);
  protected readonly scanOpen = signal(false);
  /** The project's chats, the latest first: one of them is beside the map. */
  protected readonly projectChats = computed(() =>
    this.workspace.chats().filter((chat) => chat.projectId === this.projectId()),
  );
  /** The chat chosen to be beside the map, as kept for the project. */
  private readonly chosenChat = signal<string | null>(null);
  /** The chat beside the map: the one chosen, else the project's latest. */
  protected readonly besideChat = computed(() => {
    const chats = this.projectChats();
    return chats.find((chat) => chat.id === this.chosenChat()) ?? chats[0] ?? null;
  });
  /** What is selected on the open sheet, by its title, as Claude sees it there. */
  protected readonly selection = signal<string | null>(null);
  /** What a chat's Claude last showed on this map; it is lit while its sheet is open. */
  protected readonly shown = signal<MapShow | null>(null);
  /** What Claude showed, told on the open sheet: from which chat, what it said, and what it lit. */
  protected readonly pointer = computed(() => {
    const show = this.shown();
    if (show === null || show.sheet !== this.sheet()?.id) return null;
    const title = new Map(show.elements.map((element) => [element.id, element.title]));
    const name = (id: string) => title.get(id) ?? id;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    return {
      from: from === '' ? '' : `“${from}”`,
      note: show.note,
      what: [
        ...show.parts.map(name),
        ...show.wires.map(([source, target]) => `${name(source)} → ${name(target)}`),
      ].join(', '),
    };
  });
  protected readonly projectName = computed(
    () => this.workspace.project(this.projectId())?.name ?? 'the project',
  );
  /** Ticks each second while a scan runs, for how long it has run. */
  private readonly now = signal(Date.now());
  private ticking: ReturnType<typeof setInterval> | undefined;
  protected readonly running = computed(() => {
    const scan = this.map()?.scan;
    if (!scan || scan.finishedAt !== null) return '';
    const seconds = Math.max(0, Math.round((this.now() - scan.startedAt) / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  });
  protected packages = '';

  protected readonly phase = signal<Phase>('loading');
  protected readonly failure = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);

  protected readonly states = signal<StateList>({ current: '', states: [] });
  protected readonly head = signal('');
  protected readonly base = signal<string | null>(null);
  private readonly index = signal<SheetIndex | null>(null);
  private readonly changes = signal<ComparisonIndex | null>(null);
  private readonly sheet = signal<Sheet | null>(null);
  protected readonly level = signal<Level>('container');
  protected readonly grouping = signal<Grouping>('none');
  private readonly flows = signal<SheetFlows>(NO_FLOWS);
  protected readonly flow = signal<FlowPath | null>(null);
  protected readonly filter = signal('');

  /** The folder tree: of both states when comparing, as a folder may be in one only. */
  private readonly nodes = computed<readonly Node[]>(
    () => this.changes()?.sheets ?? this.index()?.sheets ?? [],
  );

  /**
   * The folder tree as far as it leads to the open sheet: the folders beside each step down to it, and its own
   * subfolders. Each row keeps its sheet's number, as the title block gives it. The folders in a folder come by
   * layer, the top layer first, and a rule stands above the first folder of each lower layer.
   */
  protected readonly tree = computed<TreeRow[]>(() => {
    const changes = this.changes();
    const index = this.index();
    const open = this.sheet()?.id ?? null;
    const rows =
      changes?.sheets.map((found) => ({
        id: found.id,
        parent: found.parent,
        title: found.title,
        count: found.changes ? String(found.changes) : '',
        status: found.status as string,
      })) ??
      (index?.sheets ?? []).map((found) => ({
        id: found.id,
        parent: found.parent,
        title: found.title,
        count: String(found.files),
        status: 'same',
      }));
    const numbers = new Map(rows.map((row, n) => [row.id, n + 1]));
    const layers = new Map((index?.sheets ?? []).map((found) => [found.id, found.layer]));
    const children = childrenOf(rows);
    const shown = new Set(open === null ? [] : pathTo(rows, open).map((step) => step.id));
    const branch = (parent: string | null): TreeRow[] =>
      (children.get(parent) ?? []).map((row, n, siblings) => {
        const layer = layers.get(row.id) ?? null;
        const above = n === 0 ? null : (layers.get(at(siblings, n - 1).id) ?? null);
        return {
          id: row.id,
          title: row.title,
          count: row.count,
          status: row.status,
          number: numbers.get(row.id) ?? 1,
          hint: layer === null ? row.id : `${row.id}, layer ${layer}`,
          layerStart: layer !== null && above !== null && layer > above,
          current: row.id === open,
          children: shown.has(row.id) && children.has(row.id) ? branch(row.id) : null,
        };
      });
    return branch(null);
  });

  /** The folder tree as the sidebar lists it: each row indented by its depth. */
  protected readonly sheetLinks = computed<SheetLink[]>(() => {
    const links: SheetLink[] = [];
    const add = (rows: readonly TreeRow[], depth: number): void => {
      for (const row of rows) {
        links.push({
          id: row.id,
          title: row.title,
          depth,
          count: row.count,
          status: row.status,
          current: row.current,
          layerStart: row.layerStart,
          hint: row.hint,
        });
        if (row.children) add(row.children, depth + 1);
      }
    };
    for (const top of this.tree()) add(top.children ?? [], 0);
    return links;
  });

  /** The path from the top sheet, the project's own folder, to the open one: each step a way back up. */
  protected readonly crumbs = computed(() => {
    const open = this.sheet();
    if (open === null) return [];
    const titles = new Map(
      (this.changes()?.sheets ?? this.index()?.sheets ?? []).map((found) => [
        found.id,
        found.title,
      ]),
    );
    return pathTo(this.nodes(), open.id).map((step) => ({
      id: step.id,
      title: titles.get(step.id) ?? step.id.slice(step.id.lastIndexOf('.') + 1),
    }));
  });

  protected readonly flowCount = computed(() => this.flows().flows.length);

  protected readonly flowGroups = computed<FlowGroup[]>(() => {
    const query = this.filter().trim().toLowerCase();
    const chosen = this.flow();
    const files = new Map<string, FlowPath[]>();
    for (const flow of this.flows().flows) {
      const file = testFile(flow.test).file;
      const name = flow.name === flow.test ? readableTest(flow.test).name : flow.name;
      if (query && !`${name} ${file}`.toLowerCase().includes(query)) continue;
      files.set(file, [...(files.get(file) ?? []), flow]);
    }
    return [...files]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, flows]) => {
        const named = testFile(file);
        return {
          file,
          folder: named.folder,
          stem: named.stem,
          open: query !== '' || flows.some((flow) => flow === chosen),
          flows: flows.map((flow) => {
            const words =
              flow.name === flow.test ? readableTest(flow.test) : { name: flow.name, param: '' };
            return { flow, name: words.name, param: words.param };
          }),
        };
      });
  });

  protected readonly noFlows = computed(() => {
    const head = this.state(this.head());
    if (this.flows().flows.length > 0) return 'No flow matches the filter.';
    return head?.flows
      ? 'No flow runs on this sheet.'
      : `No flows recorded for ${head?.label ?? 'this state'}.`;
  });

  // The drawing and the panels: plain classes that draw into the template's elements once it is there.
  private fetch: Fetch = mapFetch('');
  private readonly engine = new LayoutEngine();
  protected viewport: Viewport | null = null;
  private view: SheetView | null = null;
  private inspector: Inspector | null = null;
  private side: SidePane | null = null;
  protected size = { width: 0, height: 0 };
  /** Where each part of the open sheet stands in its drawing. */
  private laidOut: ReadonlyMap<number, PlacedPart> = new Map();
  private readonly expanded = new Set<number>();
  private placed = new Map<string, Point>();
  private run = 0;
  /** Counts the loads of a project's map, so that only the latest one draws. */
  private loads = 0;
  private current: Drawing | null = null;
  /** What is selected on the open sheet, and the pane whose selection the details panel shows. */
  private pick: Choice | null = null;
  private focused: PaneName = 'main';
  private asked = 0;
  private mounted = false;
  /** When the scan the open map was read from was written. */
  private shownScan: number | null = null;
  /** The project's chats at work when last looked, as their ids. */
  private working: string | null = null;
  /** A show that came before the map was drawn, to show once it is. */
  private pendingShow: { show: MapShow; reveal: boolean } | null = null;
  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: MapShow | null = inject(Live).shown()?.show ?? null;
  private sightTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // The app's sidebar lists this map's sheets under its project, and opens the one chosen there.
    effect(() => {
      const id = this.projectId();
      untracked(() => this.nav.attach(id, this.openChosen));
    });
    effect(() => {
      const links = this.sheetLinks();
      const top = this.tree()[0]?.id ?? null;
      untracked(() => {
        this.nav.sheets.set(links);
        this.nav.top.set(top);
      });
    });
    afterNextRender(() => {
      this.mount();
      this.mounted = true;
      this.go(this.start());
    });
    // Another project's map in the same page: start again.
    effect(() => {
      const id = this.projectId();
      if (untracked(() => this.mounted)) untracked(() => this.go(this.start(id)));
    });
    // The chat beside the map, as chosen for the project.
    effect(() => {
      const id = this.projectId();
      untracked(() => this.chosenChat.set(localStorage.getItem(besideChatKey(id))));
    });
    // A chat asked to be beside this map (from its menu or its Map button) shows in the panel.
    effect(() => {
      const asked = this.shows.beside();
      if (asked === null || asked.projectId !== this.projectId()) return;
      untracked(() => {
        this.shows.beside.set(null);
        this.chosenChat.set(asked.chatId);
        this.showPanel('chat');
      });
    });
    // What a chat's Claude shows on this project's map, as it shows it.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || path === undefined || told.projectPath !== path) return;
      if (told.show === this.lastTold) return;
      this.lastTold = told.show;
      untracked(() => this.go(this.showOnMap(told.show, false)));
    });
    // "Show on the map" in a chat: once the map is drawn.
    effect(() => {
      const asked = this.shows.asked();
      if (asked === null || asked.projectId !== this.projectId()) return;
      untracked(() => {
        if (this.phase() !== 'ready') return;
        const show = this.shows.take(this.projectId());
        if (show !== null) this.go(this.showOnMap(show, true));
      });
    });
    // What the stream tells of this project's map.
    effect(() => {
      const path = this.project()?.path;
      const told = path === undefined ? undefined : this.live.maps().get(path);
      if (told !== undefined) untracked(() => this.map.set(told));
    });
    // A chat of the project that ends a turn may have changed its code: the map says again what changed.
    effect(() => {
      const id = this.projectId();
      const working = this.workspace
        .chats()
        .filter((chat) => chat.projectId === id && chat.status === 'busy')
        .map((chat) => chat.id)
        .join(',');
      untracked(() => {
        if (working !== this.working) {
          const ended =
            this.working !== null &&
            this.working.split(',').some((chat) => chat && !working.includes(chat));
          this.working = working;
          if (ended) this.refreshMap();
        }
      });
    });
    // A scan that wrote a new map draws it; the packages follow the project's settings.
    effect(() => {
      const map = this.map();
      if (map === null) return;
      untracked(() => {
        if (!this.scanning()) this.packages = map.packages.join(', ');
        if (
          map.scannedAt !== null &&
          map.scannedAt !== this.shownScan &&
          this.mounted &&
          this.phase() !== 'loading'
        ) {
          this.go(this.phase() === 'ready' ? this.reload() : this.start());
        }
      });
    });
    // A running scan's clock.
    effect(() => {
      const scanning = this.scanning();
      untracked(() => {
        clearInterval(this.ticking);
        this.ticking = scanning ? setInterval(() => this.now.set(Date.now()), 1000) : undefined;
        this.now.set(Date.now());
      });
    });
    // The scan's output stays scrolled to its end while it runs.
    effect(() => {
      this.output();
      const box = this.outputBox()?.nativeElement;
      if (box) queueMicrotask(() => (box.scrollTop = box.scrollHeight));
    });
  }

  ngOnDestroy(): void {
    this.nav.detach(this.openChosen);
    clearTimeout(this.sightTimer);
    this.api.setSight(this.projectId(), null).catch(() => undefined);
    clearInterval(this.ticking);
    this.contextMenu.close();
    this.run++;
    this.loads++;
  }

  private mount(): void {
    const svg = this.svg().nativeElement;
    this.viewport = new Viewport(svg, svg);
    this.view = new SheetView(svg, {
      part: (index) =>
        this.select('main', this.current === null ? null : pickPart(this.current, index)),
      menu: (index, x, y) => this.showMenu('main', index, x, y),
      wire: (wire) =>
        this.select('main', this.current === null ? null : pickWire(this.current, wire)),
      clear: () => this.select('main', null),
      dragging: () => this.viewport?.dragging ?? false,
    });
    this.inspector = new Inspector(this.inspectorBox().nativeElement, {
      go: (index) => this.go(this.goThere(this.focused, index)),
      beside: (index) => this.go(this.openBeside(this.focused, index)),
      selectPart: (index) => this.selectPart(this.focused, index),
      toggle: (index) => this.go(this.toggle(this.focused, index)),
      clearFlow: () => this.chooseFlow(null),
      ask: () => this.askAbout(this.subject()),
    });
    this.side = new SidePane(
      this.stage().nativeElement,
      () => ({
        head: this.head(),
        headLabel: this.state(this.head())?.label ?? this.head(),
        base: this.base(),
        baseLabel: this.state(this.base())?.label ?? null,
        recorded: this.state(this.head())?.flows ?? false,
        grouping: this.grouping(),
        flow: this.flow()?.test ?? null,
        project: this.index()?.project ?? '',
        nodes: this.nodes(),
      }),
      {
        select: (pick) => this.select('side', pick),
        menu: (index, x, y) => this.showMenu('side', index, x, y),
        close: () => this.closeBeside(),
        level: (level) => this.go(this.besideAt(level)),
        fail: (error) => this.fail(error),
      },
      (path) => this.fetch(path),
    );
  }

  /** Loads the project's map and opens the sheet the address names, or the top one. */
  private async start(projectId = this.projectId()): Promise<void> {
    this.fetch = mapFetch(`/api/projects/${encodeURIComponent(projectId)}/map/`);
    this.phase.set('loading');
    this.failure.set('');
    const run = ++this.loads;
    try {
      const map = await this.api.map(projectId);
      if (run !== this.loads) return;
      this.map.set(map);
      if (!map.enabled) {
        this.phase.set('off');
        return;
      }
      this.shownScan = map.scannedAt;
      if (map.scannedAt === null) {
        this.clearDrawing();
        this.phase.set('missing');
        return;
      }
      const states = await this.fetch<StateList>('states');
      if (run !== this.loads) return;
      this.states.set(states);
      const hash = new URLSearchParams(location.hash.slice(1));
      const known = (id: string | null): string | null =>
        id !== null && states.states.some((s) => s.id === id) ? id : null;
      this.head.set(known(hash.get('head')) ?? states.current);
      this.base.set(known(hash.get('base')));
      await this.loadIndex();
      this.phase.set('ready');
      await this.open(
        nearestSheet(this.nodes(), hash.get('sheet') ?? this.index()?.top ?? ''),
        hash,
      );
      const asked = this.shows.take(projectId);
      const pending = asked === null ? this.pendingShow : { show: asked, reveal: true };
      this.pendingShow = null;
      if (pending !== null) await this.showOnMap(pending.show, pending.reveal);
    } catch (error) {
      if (run !== this.loads) return;
      this.clearDrawing();
      if (error instanceof MapError && (error.kind === 'missing' || error.kind === 'off')) {
        this.phase.set(error.kind);
      } else {
        this.phase.set('failed');
      }
      this.failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  protected fail(error: unknown): void {
    this.busy.set(false);
    this.notice.set(error instanceof Error ? error.message : String(error));
  }

  protected go(work: Promise<void>): void {
    work.catch((error: unknown) => this.fail(error));
  }

  protected when(at: number): string {
    return ago(at);
  }

  private storedPanel(): Panel | null {
    const stored = localStorage.getItem(PANEL_KEY);
    return stored === 'none' ? null : stored === 'flows' || stored === 'details' ? stored : 'chat';
  }

  /** Shows a panel beside the drawing, or on a phone as the view. */
  private showPanel(panel: Panel): void {
    if (!this.layout.wide()) {
      this.phoneView.set(panel);
      return;
    }
    this.panel.set(panel);
    localStorage.setItem(PANEL_KEY, panel);
  }

  /** Puts this chat beside the map, for the project. */
  protected chooseChat(id: string): void {
    this.chosenChat.set(id);
    localStorage.setItem(besideChatKey(this.projectId()), id);
  }

  /** Starts a chat beside the map, with `draft` in its box. */
  protected async newBesideChat(draft = ''): Promise<void> {
    const chat = await this.workspace.newChat(this.projectId(), draft, false);
    if (chat === null) {
      this.notice.set(this.workspace.startError() || 'The chat could not start.');
      return;
    }
    this.chooseChat(chat.id);
    this.showPanel('chat');
  }

  /**
   * Shows what a chat's Claude showed: opens its sheet at its level and lights its parts and calls. `reveal` brings
   * the drawing into sight on a phone, as when it was asked for from the chat.
   */
  private async showOnMap(show: MapShow, reveal: boolean): Promise<void> {
    this.shown.set(show);
    if (this.phase() !== 'ready') {
      this.pendingShow = { show, reveal };
      return;
    }
    if (reveal) this.phoneView.set('map');
    this.pick = null;
    if (show.state !== this.head() && this.states().states.some((s) => s.id === show.state)) {
      this.head.set(show.state);
      this.base.set(null);
      await this.loadIndex();
    }
    const level = LEVELS.find((found) => found === show.level) ?? this.level();
    const target = nearestSheet(this.nodes(), show.sheet);
    if (target !== this.sheet()?.id || level !== this.level()) {
      history.pushState(history.state, '', location.href);
      this.level.set(level);
      await this.open(target);
    } else {
      const d = this.current;
      this.view?.select(null);
      this.view?.point(d === null ? null : this.pointedOn(d));
      this.selection.set(null);
      this.renderPanel();
      this.reportSight();
    }
    this.bringIntoSight();
  }

  /** Shows the whole sheet, or zooms to what Claude lit where the whole sheet is too small to read it at. */
  private bringIntoSight(): void {
    const d = this.current;
    const lit = d === null ? null : this.pointedOn(d);
    const viewport = this.viewport;
    if (d === null || lit === null || viewport === null) return;
    const shown = new Set(lit.parts);
    for (const wire of d.wires) {
      if (lit.wires.includes(wireKey(wire))) shown.add(wire.source).add(wire.target);
    }
    const boxes = [...shown].flatMap((index) => this.laidOut.get(index) ?? []);
    viewport.fit(this.size.width, this.size.height);
    if (boxes.length === 0 || viewport.scale >= 0.6) return;
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    viewport.show({
      x: left,
      y: top,
      width: Math.max(...boxes.map((box) => box.x + box.w)) - left,
      height: Math.max(...boxes.map((box) => box.y + box.h)) - top,
    });
  }

  /** The parts and wires of a drawing that what Claude showed stands for; null on another sheet. */
  private pointedOn(d: Drawing): Highlight | null {
    const show = this.shown();
    if (show === null || show.sheet !== d.sheet.id) return null;
    const parts = new Set<number>();
    const wires = new Set<string>();
    const add = (lit: Highlight | null) => {
      lit?.parts.forEach((index) => parts.add(index));
      lit?.wires.forEach((key) => wires.add(key));
    };
    show.parts.forEach((id) => add(highlight({ part: id }, d)));
    show.wires.forEach((wire) => add(highlight({ wire }, d)));
    return parts.size + wires.size > 0 ? { parts: [...parts], wires: [...wires] } : null;
  }

  protected clearShown(): void {
    this.shown.set(null);
    this.view?.point(null);
  }

  /** Tells the hub what the person has in sight here, a moment after it changes, for Claude to ask about. */
  private reportSight(): void {
    clearTimeout(this.sightTimer);
    this.sightTimer = setTimeout(() => void this.sendSight(), 300);
  }

  private async sendSight(): Promise<void> {
    const sheet = this.sheet();
    if (sheet === null || this.current === null) return;
    const root = this.project()?.path ?? '';
    const element = (found: Part): MapElement => ({
      id: found.id,
      title: found.title,
      kind: found.kind,
      path:
        root !== '' && found.path.startsWith(`${root}/`)
          ? found.path.slice(root.length + 1)
          : found.path,
    });
    const pick = this.pick;
    const named = (id: string) => sheet.parts.find((found) => found.id === id);
    const selected = (pick === null ? [] : 'part' in pick ? [pick.part] : [...pick.wire])
      .flatMap((id) => named(id) ?? [])
      .map(element);
    const base = this.base();
    const sight: MapSight = {
      state: this.state(this.head())?.label ?? this.head(),
      base: base === null ? null : (this.state(base)?.label ?? base),
      sheet: sheet.id,
      sheetTitle: this.crumbs().at(-1)?.title ?? sheet.title,
      level: this.level(),
      selected,
      parts: sheet.parts.map(element),
      flow: this.flow()?.test ?? null,
    };
    try {
      await this.api.setSight(this.projectId(), sight);
    } catch {
      // The hub is away: Claude hears of the map again with the next change.
    }
  }

  /** What is selected on the open sheet, by its title: a part, or a wire from one part to another. */
  private pickTitle(): string | null {
    const pick = this.pick;
    const sheet = this.sheet();
    if (pick === null || sheet === null) return null;
    const title = (id: string) => sheet.parts.find((found) => found.id === id)?.title ?? id;
    return 'part' in pick ? title(pick.part) : `${title(pick.wire[0])} → ${title(pick.wire[1])}`;
  }

  /** Shows a panel beside the drawing, or closes it when it is the one shown. */
  protected togglePanel(panel: Panel): void {
    const next = this.panel() === panel ? null : panel;
    this.panel.set(next);
    localStorage.setItem(PANEL_KEY, next ?? 'none');
  }

  protected startResize(start: PointerEvent): void {
    start.preventDefault();
    const from = this.panelWidth();
    const move = (event: PointerEvent) => {
      this.panelWidth.set(
        Math.min(
          Math.max(from + start.clientX - event.clientX, 300),
          Math.max(300, window.innerWidth - 640),
        ),
      );
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      localStorage.setItem(PANEL_WIDTH_KEY, String(this.panelWidth()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  /** What the details panel shows, as a chat is told of it: the part or wire selected, else the flow, else the sheet. */
  private subject(): string | null {
    const index = this.index();
    const drawn = this.drawn(this.focused) ?? this.drawn('main');
    if (index === null || drawn === null) return null;
    const parts = drawn.sheet.parts;
    const lit = drawn.highlight;
    if (lit !== null && lit.parts.length === 1 && lit.wires.length === 0) {
      return aboutPart(at(parts, lit.parts[0]), index.root);
    }
    const key =
      lit !== null && lit.wires.length === 1 && lit.parts.length === 0 ? lit.wires[0] : undefined;
    const wire = drawn.drawing.wires.find((found) => wireKey(found) === key);
    if (wire !== undefined)
      return aboutWire(at(parts, wire.source), at(parts, wire.target), wire.methods);
    if (drawn.flow !== null) return aboutFlow(drawn.flow);
    return aboutSheet(drawn.sheet.id, drawn.sheet.level);
  }

  /** Puts what is asked about into the box of the chat beside the map, starting one when there is none. */
  protected askAbout(about: string | null): void {
    if (about === null) return;
    this.scanOpen.set(false);
    this.showPanel('chat');
    const chat = this.besideChat();
    if (chat === null) {
      this.go(this.newBesideChat(about));
      return;
    }
    const page = this.besideChatPage();
    if (page !== undefined && page.chatId() === chat.id) page.draft(about);
    else addToDraft(chat.id, about);
  }

  protected key(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable === true;
    if (typing || event.metaKey || event.ctrlKey || event.altKey || this.phase() !== 'ready')
      return;
    // The chat beside asks to be answered: y, a and n are its.
    if (this.besideChatPage()?.wantsKey(event)) return;
    // The open menu takes its own keys.
    if (this.contextMenu.shown() !== null) return;
    if (event.key === 'Escape') {
      if (this.scanOpen()) this.scanOpen.set(false);
      else this.select(this.focused, null);
    } else if (event.key === 'a' || event.key === 'A') {
      event.preventDefault();
      this.askAbout(this.subject());
    } else if (event.key === ']') {
      this.togglePanel(this.panel() ?? 'chat');
    } else if (event.key === 'Backspace') {
      const open = this.sheet();
      const up = open === null ? null : parentOf(this.nodes(), open.id);
      if (up !== null) {
        event.preventDefault();
        this.go(this.navigate(up));
      }
    }
  }

  protected popped(): void {
    if (this.phase() !== 'ready') return;
    const hash = new URLSearchParams(location.hash.slice(1));
    this.go(
      this.open(nearestSheet(this.nodes(), hash.get('sheet') ?? this.index()?.top ?? ''), hash),
    );
  }

  /** Open a sheet as a new step in the browser's history; a flag naming a file opens the folder that holds it. */
  protected async navigate(sheetId: string): Promise<void> {
    const target = nearestSheet(this.nodes(), sheetId);
    if (target === this.sheet()?.id) return;
    history.pushState(history.state, '', location.href);
    await this.open(target);
  }

  private state(id: string | null): State | null {
    return this.states().states.find((found) => found.id === id) ?? null;
  }

  protected chooseHead(id: string): void {
    this.head.set(id);
    if (this.base() === id) this.base.set(null);
    this.go(this.reload());
  }

  protected chooseBase(id: string): void {
    this.base.set(id || null);
    this.go(this.reload());
  }

  /** Reads the states and the open sheets again, as a new scan wrote them or another state was chosen. */
  private async reload(): Promise<void> {
    const states = await this.fetch<StateList>('states');
    this.states.set(states);
    this.shownScan = this.map()?.scannedAt ?? this.shownScan;
    if (!states.states.some((s) => s.id === this.head())) this.head.set(states.current);
    if (this.base() !== null && !states.states.some((s) => s.id === this.base()))
      this.base.set(null);
    const shown = this.sheet()?.id;
    await this.loadIndex();
    const sheets = this.nodes();
    await this.open(
      shown !== undefined && sheets.some((found) => found.id === shown)
        ? shown
        : (this.index()?.top ?? ''),
    );
    const beside = this.side?.shown ?? null;
    if (beside !== null && sheets.some((found) => found.id === beside.sheet)) {
      await this.side?.show(beside);
    } else {
      this.closeBeside();
    }
  }

  private async loadIndex(): Promise<void> {
    const head = part(this.head());
    const base = this.base();
    const [index, changes] = await Promise.all([
      this.fetch<SheetIndex>(`states/${head}/sheets`),
      base === null
        ? Promise.resolve(null)
        : this.fetch<ComparisonIndex>(`compare/${part(base)}/${head}`),
    ]);
    this.index.set(index);
    this.changes.set(changes);
  }

  /** Open a folder's sheet at the current level; at the Code level every part shows its methods. */
  private async open(sheetId: string, hash: URLSearchParams | null = null): Promise<void> {
    if (hash !== null) {
      this.level.set(LEVELS.find((level) => level === hash.get('level')) ?? this.level());
    }
    const head = part(this.head());
    const base = this.base();
    const level = `?level=${this.level()}`;
    const inHead = this.index()?.sheets.some((found) => found.id === sheetId) ?? false;
    let comparison: SheetComparison | null = null;
    let sheet: Sheet;
    if (base === null) {
      sheet = await this.fetch<Sheet>(`states/${head}/sheets/${part(sheetId)}${level}`);
    } else {
      comparison = await this.fetch<SheetComparison>(
        `compare/${part(base)}/${head}/sheets/${part(sheetId)}${level}`,
      );
      sheet = comparison.sheet;
    }
    const recorded = this.state(this.head())?.flows ?? false;
    const flows =
      recorded && inHead
        ? await this.fetch<SheetFlows>(`states/${head}/sheets/${part(sheetId)}/flows${level}`)
        : NO_FLOWS;
    this.comparison = comparison;
    this.flows.set(flows);
    this.expanded.clear();
    if (this.level() === 'code') {
      sheet.parts.forEach((found, index) => {
        if (found.methods.length > 0 && found.kind !== 'library') this.expanded.add(index);
      });
    }
    this.flow.set(null);
    this.placed = new Map();
    if (sheet.id !== this.current?.sheet.id) this.pick = null;
    if (hash !== null) {
      this.grouping.set(
        GROUPINGS.find((grouping) => grouping.id === hash.get('group'))?.id ?? this.grouping(),
      );
      for (const title of (hash.get('expand') ?? '').split(',').filter(Boolean)) {
        const index = sheet.parts.findIndex((found) => found.title === title);
        if (index >= 0) this.expanded.add(index);
      }
      const wanted = hash.get('flow');
      this.flow.set(
        wanted === null ? null : (flows.flows.find((flow) => flow.test.includes(wanted)) ?? null),
      );
    }
    this.sheet.set(sheet);
    // The list scrolls in the rail: the open sheet is kept in sight, deep as it may stand.
    requestAnimationFrame(() =>
      this.host.nativeElement
        .querySelector('.sheet-list button[aria-current="true"]')
        ?.scrollIntoView({ block: 'nearest' }),
    );
    if (hash !== null) {
      const beside = hash.get('beside');
      const besideLevel = LEVELS.find((found) => found === hash.get('besideLevel')) ?? this.level();
      if (beside === null) {
        this.closeBeside();
      } else {
        await this.side?.show({ sheet: nearestSheet(this.nodes(), beside), level: besideLevel });
        this.split(true);
      }
    }
    await this.relayout(true);
    await this.side?.redraw(false);
  }

  private comparison: SheetComparison | null = null;

  private async relayout(fit: boolean): Promise<void> {
    const sheet = this.sheet();
    const view = this.view;
    const viewport = this.viewport;
    if (sheet === null || view === null || viewport === null) return;
    const run = ++this.run;
    this.busy.set(true);
    const state: ViewState = {
      grouping: this.grouping(),
      expanded: this.expanded,
      flow: this.flow(),
    };
    const d = drawing(sheet, state, this.flows().functions, this.comparison);
    const layout = await this.engine.arrange(elkGraph(d, state, this.placed));
    if (run !== this.run) return;
    this.busy.set(false);
    viewport.attach(view.draw(d, layout, this.placed));
    view.select(highlight(this.pick, d));
    view.point(this.pointedOn(d));
    this.size = { width: layout.width, height: layout.height };
    this.laidOut = layout.parts;
    if (fit) viewport.fit(layout.width, layout.height);
    this.placed = new Map(
      [...layout.parts].map(([index, placed]) => [
        at(sheet.parts, index).id,
        { x: placed.x, y: placed.y },
      ]),
    );
    this.current = d;
    this.renderTitleBlock(d, layout.parts.size);
    this.renderPanel();
    this.writeHash();
    this.selection.set(this.pickTitle());
    this.reportSight();
  }

  private clearDrawing(): void {
    this.svg().nativeElement.replaceChildren();
    this.sheet.set(null);
    this.current = null;
    this.inspectorBox().nativeElement.replaceChildren();
    this.closeBeside();
  }

  /** Select a part or a wire of a pane, or nothing, and show its details. */
  private select(pane: PaneName, pick: Choice | null): void {
    this.focused = pane;
    if (pane === 'side') {
      this.side?.select(pick);
    } else {
      this.pick = pick;
      this.view?.select(this.current === null ? null : highlight(pick, this.current));
      this.selection.set(this.pickTitle());
      this.reportSight();
    }
    this.renderPanel();
  }

  private selectPart(pane: PaneName, index: number): void {
    const drawn = this.drawn(pane);
    if (drawn !== null) this.select(pane, pickPart(drawn.drawing, index));
  }

  /** Show or hide the methods of a part as rows. */
  private async toggle(pane: PaneName, index: number): Promise<void> {
    if (pane === 'side') {
      await this.side?.toggle(index);
      this.renderPanel();
      return;
    }
    if (!this.expanded.delete(index)) this.expanded.add(index);
    await this.relayout(false);
  }

  protected expandAll(): void {
    this.sheet()?.parts.forEach((_, index) => this.expanded.add(index));
    this.go(this.relayout(true));
  }

  protected collapseAll(): void {
    this.expanded.clear();
    this.go(this.relayout(true));
  }

  protected regroup(grouping: Grouping): void {
    this.grouping.set(grouping);
    this.go(this.relayout(true));
    this.go(this.side?.redraw(true) ?? Promise.resolve());
  }

  /** A pane's sheet as it is drawn now; null for the pane beside when none is open. */
  private drawn(pane: PaneName): Drawn | null {
    if (pane === 'side') return this.side?.drawn ?? null;
    const sheet = this.sheet();
    const d = this.current;
    if (sheet === null || d === null) return null;
    return {
      sheet,
      drawing: d,
      comparison: this.comparison,
      functions: this.flows().functions,
      flows: this.flows().flows.length,
      flow: this.flow(),
      expanded: this.expanded,
      highlight: highlight(this.pick, d),
    };
  }

  /** The details panel: the one part or wire selected in the focused pane, else its flow, else its sheet. */
  private renderPanel(): void {
    const index = this.index();
    const head = this.state(this.head());
    const drawn = this.drawn(this.focused) ?? this.drawn('main');
    const inspector = this.inspector;
    if (index === null || head === null || drawn === null || inspector === null) return;
    const context: PanelContext = {
      index,
      sheet: drawn.sheet,
      drawing: drawn.drawing,
      functions: drawn.functions,
      flow: drawn.flow,
      flows: drawn.flows,
      expanded: drawn.expanded,
      comparison: drawn.comparison,
      base: this.state(this.base()),
      head,
    };
    const lit = drawn.highlight;
    const asked = ++this.asked;
    const one =
      lit !== null && lit.parts.length === 1 && lit.wires.length === 0 ? lit.parts[0] : undefined;
    if (one !== undefined) {
      inspector.showPart(context, one, null, null);
      this.go(
        this.details(drawn, one).then(([detail, before]) => {
          if (asked === this.asked) inspector.showPart(context, one, detail, before);
        }),
      );
      return;
    }
    const key =
      lit !== null && lit.wires.length === 1 && lit.parts.length === 0 ? lit.wires[0] : undefined;
    const wire: Wire | undefined = drawn.drawing.wires.find((found) => wireKey(found) === key);
    if (wire !== undefined) {
      inspector.showWire(context, wire, null);
      this.go(
        this.carried(drawn, wire).then((data) => {
          if (asked === this.asked) inspector.showWire(context, wire, data);
        }),
      );
      return;
    }
    if (drawn.flow !== null) {
      inspector.showFlow(context, drawn.flow);
      return;
    }
    inspector.showSheet(context);
  }

  /** The details of a part from the state that has it, and from the base state when it changed there. */
  private async details(drawn: Drawn, index: number): Promise<[PartDetail, PartDetail | null]> {
    const found = at(drawn.sheet.parts, index);
    if (found.kind === 'library') {
      const library: PartDetail = {
        id: found.id,
        title: found.title,
        kind: 'library',
        role: 'library',
        path: '',
        line: null,
        doc: null,
        kinds: [],
        implements: [],
        built_with: [],
        held_by: [],
        members: [],
        raises: [],
        types: [],
      };
      return [library, null];
    }
    // A package's own module and its folder's box share a name; the kind says which one is asked for.
    const id = `${part(found.id)}${found.kind === 'package' ? '?kind=package' : ''}`;
    const status = drawn.comparison?.parts[index]?.status ?? 'same';
    const base = this.base();
    const shownIn = status === 'removed' && base !== null ? base : this.head();
    const detail = this.fetch<PartDetail>(`states/${part(shownIn)}/parts/${id}`);
    const before =
      status === 'changed' && base !== null
        ? this.fetch<PartDetail>(`states/${part(base)}/parts/${id}`)
        : Promise.resolve(null);
    return Promise.all([detail, before]);
  }

  /** What each call on a wire carries, read from the state that has the call: the base state for a removed one. */
  private async carried(drawn: Drawn, wire: Wire): Promise<WireData> {
    const parts = drawn.sheet.parts;
    const base = this.base();
    // A call into a library names its caller too, as what it returns can depend on the caller.
    const requests = wire.calls.map((call, i) => ({
      index: i,
      call: !call.target_method
        ? null
        : wire.detour
          ? [
              at(parts, call.target).id,
              call.target_method,
              at(parts, call.source).id,
              call.source_method,
            ].join('|')
          : `${at(parts, call.target).id}|${call.target_method}`,
      state: wire.statuses[i] === 'removed' && base !== null ? base : this.head(),
    }));
    const signatures: WireData['signatures'][number][] = wire.calls.map(() => null);
    const types = new Map<string, CallData['types'][number]>();
    for (const state of new Set(requests.map((request) => request.state))) {
      const asked = requests.filter((request) => request.state === state && request.call !== null);
      if (asked.length === 0) continue;
      const query = asked
        .map((request) => `call=${encodeURIComponent(request.call ?? '')}`)
        .join('&');
      const data = await this.fetch<CallData>(`states/${part(state)}/data?${query}`);
      asked.forEach((request, n) => {
        signatures[request.index] = data.signatures[n] ?? null;
      });
      for (const found of data.types) types.set(found.id, found);
    }
    return { signatures, types: [...types.values()] };
  }

  /** Draw the open folder at another C4 level, as a new step in the browser's history. */
  protected async zoom(level: Level): Promise<void> {
    const open = this.sheet();
    if (open === null || level === this.level()) return;
    history.pushState(history.state, '', location.href);
    this.level.set(level);
    await this.open(open.id);
  }

  protected chooseFlow(flow: FlowPath | null): void {
    this.flow.set(flow);
    this.go(this.relayout(false));
    this.go(this.side?.redraw(false) ?? Promise.resolve());
  }

  /** Where a pane stands: its sheet and level; null for the pane beside when none is open. */
  private at(pane: PaneName): SheetAt | null {
    if (pane === 'side') return this.side?.shown ?? null;
    const open = this.sheet();
    return open === null ? null : { sheet: open.id, level: this.level() };
  }

  /** The sheet a part of a pane stands for, as its menu and its details offer to open it. */
  private target(pane: PaneName, index: number): SheetAt | null {
    const drawn = this.drawn(pane);
    const where = this.at(pane);
    return drawn === null || where === null
      ? null
      : besideOf(at(drawn.sheet.parts, index), where, this.nodes());
  }

  /** Select a right-clicked part, and offer what can be done with it. */
  private showMenu(pane: PaneName, index: number, x: number, y: number): void {
    const drawn = this.drawn(pane);
    if (drawn === null) return;
    this.select(pane, pickPart(drawn.drawing, index));
    const found = at(drawn.sheet.parts, index);
    const items: MenuEntry[] = [];
    if (this.target(pane, index) !== null) {
      items.push({ label: 'Go there', icon: 'goto', run: () => this.go(this.goThere(pane, index)) });
      items.push({
        label: 'Open beside',
        icon: 'panel',
        run: () => this.go(this.openBeside(pane, index)),
      });
    }
    if (found.methods.length > 0 && found.kind !== 'library') {
      items.push({
        label: drawn.expanded.has(index) ? 'Hide methods' : 'Show methods',
        icon: 'list',
        run: () => this.go(this.toggle(pane, index)),
      });
    }
    if (items.length > 0) items.push('separator');
    const root = this.index()?.root ?? '';
    items.push({
      label: 'Ask about this',
      icon: 'chat',
      keys: 'A',
      run: () => this.askAbout(aboutPart(found, root)),
    });
    this.contextMenu.open(items, { x, y });
  }

  /** Open the sheet a part stands for in the part's own pane: the open sheet as a step in the history, or the one beside. */
  private async goThere(pane: PaneName, index: number): Promise<void> {
    const target = this.target(pane, index);
    if (target === null) return;
    if (pane === 'side') {
      await this.side?.show(target);
      this.writeHash();
      return;
    }
    history.pushState(history.state, '', location.href);
    this.level.set(target.level);
    await this.open(target.sheet);
  }

  /**
   * Open the sheet a part stands for beside the part's pane. From the open sheet it opens in the pane beside; from
   * the sheet beside it walks on: that sheet becomes the open one, as a step in the history, with its selection kept.
   */
  private async openBeside(pane: PaneName, index: number): Promise<void> {
    const target = this.target(pane, index);
    const from = this.at(pane);
    if (target === null || from === null) return;
    if (pane === 'side') {
      const besideDrawn = this.side?.drawn ?? null;
      const pick = besideDrawn === null ? null : pickPart(besideDrawn.drawing, index);
      history.pushState(history.state, '', location.href);
      this.level.set(from.level);
      await this.open(from.sheet);
      this.select('main', pick);
    }
    await this.side?.show(target);
    this.split(true);
    this.writeHash();
  }

  private async besideAt(level: Level): Promise<void> {
    const shown = this.side?.shown ?? null;
    if (shown !== null && shown.level !== level) {
      await this.side?.show({ sheet: shown.sheet, level });
      this.writeHash();
    }
  }

  private closeBeside(): void {
    const open = (this.side?.shown ?? null) !== null;
    this.side?.hide();
    if (this.focused === 'side') {
      this.focused = 'main';
      this.renderPanel();
    }
    if (open) {
      this.split(false);
      this.writeHash();
    }
  }

  /** Show the sheet beside next to the open one, or the open one alone, and fit the open one to its room. */
  private split(on: boolean): void {
    const stage = this.stage().nativeElement;
    if (stage.classList.contains('split') === on) return;
    stage.classList.toggle('split', on);
    this.viewport?.fit(this.size.width, this.size.height);
    this.side?.fit();
  }

  /** The title block: what this sheet is, which states it shows, and what it holds. */
  private renderTitleBlock(d: Drawing, parts: number): void {
    const sheet = this.sheet();
    const head = this.state(this.head());
    if (sheet === null || head === null) return;
    const sheets = this.index()?.sheets ?? [];
    const comparison = this.comparison;
    fillTitleBlock(this.titleBlock().nativeElement, {
      level: this.level(),
      title: sheetTitle(this.index()?.project ?? sheet.title, this.nodes(), sheet.id),
      number: Math.max(1, sheets.findIndex((found) => found.id === sheet.id) + 1),
      count: sheets.length,
      head: head.label,
      base: this.state(this.base())?.label ?? null,
      changed:
        comparison === null
          ? 0
          : [...comparison.parts.map((p) => p.status), ...comparison.calls].filter(
              (status) => status !== 'same',
            ).length,
      parts,
      wires: d.wires.length,
      flow: this.flow()?.test ?? null,
      lit: d.wires.reduce((sum, w) => sum + w.lit, 0),
    });
  }

  private writeHash(): void {
    const sheet = this.sheet();
    if (sheet === null) return;
    const params = new URLSearchParams({ sheet: sheet.id, level: this.level() });
    if (this.head() !== this.states().current) params.set('head', this.head());
    const base = this.base();
    if (base !== null) params.set('base', base);
    if (this.grouping() !== 'none') params.set('group', this.grouping());
    if (this.expanded.size > 0) {
      params.set(
        'expand',
        [...this.expanded].map((index) => at(sheet.parts, index).title).join(','),
      );
    }
    const flow = this.flow();
    if (flow !== null) params.set('flow', flow.test);
    const beside = this.side?.shown ?? null;
    if (beside !== null) {
      params.set('beside', beside.sheet);
      params.set('besideLevel', beside.level);
    }
    // The app has a <base href="/">: a bare #… would be read against it, not against this page.
    history.replaceState(
      history.state,
      '',
      `${location.pathname}${location.search}#${params.toString()}`,
    );
  }

  /** Asks the hub again how the map stands, as code may have changed since it last said. */
  protected refreshMap(): void {
    if (!this.mounted || this.phase() === 'loading') return;
    const id = this.projectId();
    this.api.map(id).then(
      (map) => {
        if (id === this.projectId()) this.map.set(map);
      },
      () => undefined,
    );
  }

  /** Saves the packages as typed, then starts a scan of the project. */
  protected async startScan(): Promise<void> {
    const id = this.projectId();
    const packages = this.packages
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '');
    try {
      const current = this.map()?.packages ?? [];
      if (packages.join('\0') !== current.join('\0'))
        this.map.set(await this.api.setPackages(id, packages));
      this.map.set(await this.api.scan(id));
    } catch (error) {
      this.fail(error);
    }
  }

  protected async stopScan(): Promise<void> {
    try {
      this.map.set(await this.api.stopScan(this.projectId()));
    } catch (error) {
      this.fail(error);
    }
  }
}
