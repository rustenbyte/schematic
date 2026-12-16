import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnDestroy,
  signal,
  untracked,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, type MapElement, type MapShow, type MapSight, type MapView } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { ContextMenu, type MenuEntry } from '../context-menu';
import { namesOf, ProjectBranches, type Viewed } from '../workbench/branches';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Sight } from '../workbench/sight';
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
  type Match,
  type Outline,
  type OutlineNode,
  type Part,
  type PartDetail,
  type Pointing,
  type Sheet,
  type SheetComparison,
  type SheetFlows,
  type SheetIndex,
  type State,
  type StateList,
} from './api';
import { aboutFlow, aboutPart, aboutSheet, aboutWire } from './ask';
import { FAR } from './far';
import { SchemaFind } from './find';
import { Inspector, type PanelContext, type WireData } from './inspector';
import { LayoutEngine, type Layout as SheetLayout, type PlacedPart } from './layout';
import { isPlanned, marksLine, marksOf, proposalOf } from './proposal';
import { type Comparison, Shows } from './shows';
import {
  at,
  BOUNDARY,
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
  type Orientation,
  type Point,
  type ViewState,
  type Wire,
} from './model';
import { readableTest, testFile } from './names';
import { ORIENTATIONS, SchemaOrientation } from './orientation';
import type { Mark } from './outline';
import { SchemaTree } from './outline-tree';
import { fillTitleBlock, NO_FLOWS, SidePane, sheetTitle, type Drawn } from './pane';
import { keepPlace, keptPlace, placeKey, startView } from './place';
import { firstPart, HEADINGS, towards, type Heading } from './steer';
import {
  besideOf,
  nearestSheet,
  parentOf,
  pathTo,
  type Node,
  type SheetAt,
} from './tree';
import { SheetView } from './view';
import { ROOM, Viewport, type Region, type Room } from './viewport';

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


/** Where the map stands: loading, drawn, not scanned yet, schematic off, or failing. */
type Phase = 'loading' | 'ready' | 'missing' | 'off' | 'failed';

/** Where this device keeps whether the tree stands beside the drawing, and how wide. */
const TREE_KEY = 'ci.schema.tree';
const TREE_WIDTH_KEY = 'ci.schema.tree.width';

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
 * What Fit shows of a sheet whose whole is too small to read: from its top left to the right of what the layout placed,
 * the libraries' rail cut where it runs on past the folder's own parts; in portrait, where the rail stands down the
 * right, cut below them too. Null when the rail runs on past nothing.
 */
function focusOf(sheet: Sheet, layout: Pick<SheetLayout, 'orientation' | 'width' | 'height' | 'parts' | 'groups'>): Region | null {
  const own = [...layout.parts].filter(([index]) => sheet.parts[index]?.kind !== 'library').map(([, placed]) => placed);
  const boundary = layout.groups.get(BOUNDARY);
  const boxes = boundary === undefined ? own : [...own, boundary];
  const right = Math.max(0, ...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(0, ...boxes.map((box) => box.y + box.h));
  const width = right + 50;
  const height = layout.orientation === 'portrait' ? Math.min(layout.height, bottom + 50) : layout.height;
  return right > 0 && width < layout.width * 0.8 ? { x: 0, y: 0, width, height } : null;
}

/**
 * A project's map: schematic's sheets of it, at the four C4 levels, with its flows, and a second sheet beside.
 *
 * Opening another sheet adds a step to the browser's history, so Back and Forward walk the sheets seen; Backspace
 * opens the sheet of the folder above. A click selects a part or a wire and shows its details, and never opens
 * anything; a double-click, or Enter on the part selected, opens the sheet it stands for, and a right-click offers
 * that in its pane or beside it. The arrow keys go from part to part, and `/` finds a folder, a file, a class or a
 * function anywhere in the project (`find.ts`). The address keeps the view (`#sheet=…&level=…`), so a view can be
 * shared as a link; without one in the address, the schema opens where it was left (`place.ts`). Beside the drawing
 * stands the schema's tree (`outline-tree.ts`: its folders, their files and the classes in each), which goes to what
 * is chosen in it and marks where the drawing is; on a phone it is the dock's Sheets tab. The scan runs from here,
 * and the map draws itself again when a scan writes a new one.
 */
@Component({
  selector: 'app-map',
  imports: [NgTemplateOutlet, FormsModule, Icon, Workbench, DockTabBody, DockedChat, SchemaFind, SchemaTree],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrl: './map.css',
  host: {
    '(document:keydown)': 'key($event)',
    '(window:popstate)': 'popped()',
    '(window:focus)': 'refreshMap()',
  },
  template: `
    <app-workbench
      surface="map"
      surfaceLabel="Schema"
      surfaceIcon="sheet"
      initial="chat"
      [defaultWidth]="400"
      [projectId]="projectId()"
      [chatId]="chatId()"
      [tabs]="tabs()"
      [back]="['/p', projectId()]"
      phoneInitial="details"
    >
      <ng-container ngProjectAs="[surfaceBar]">
      @if (!layout.wide() && up(); as above) {
        <button type="button" class="icon-btn up" (click)="go(navigate(above))" aria-label="The folder above" title="The folder above">
          <app-icon name="arrow-up" [size]="18" />
        </button>
      }
      <div class="map-title">
        <nav class="where" aria-label="Sheet path">
          @if (layout.wide()) {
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
              <span class="here">Schema</span>
            }
          } @else {
            <!-- On a phone the sheet's name alone; the Sheets tab lists the others. -->
            <button type="button" class="here ellipsis" aria-current="page" (click)="bench().show('sheets')" title="Every sheet">
              {{ crumbs().at(-1)?.title ?? 'Schema' }}
            </button>
          }
        </nav>
        @if (layout.wide()) {
          <span class="sub"><ng-container *ngTemplateOutlet="subLine" /></span>
        }
      </div>
      @if (layout.wide()) {
        @if (phase() === 'ready') {
          <button type="button" class="btn small" (click)="finding.set(true)" title="Find a folder, file, class or function (/)">
            <app-icon name="search" [size]="13" /> Find
          </button>
        }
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
      } @else if (phase() === 'ready') {
        <button type="button" class="icon-btn" (click)="finding.set(true)" aria-label="Find on the schema" title="Find a folder, file, class or function">
          <app-icon name="search" [size]="18" />
        </button>
        <select class="level-chip" aria-label="C4 level" [value]="level()" (change)="go(zoom($any($event.target).value))">
          @for (one of levels; track one) {
            <option [value]="one" [selected]="level() === one">{{ levelLabel[one] }}</option>
          }
        </select>
        <button type="button" class="icon-btn" #more (click)="openMore(more)" aria-label="More for the schema" title="Scan, group, expand">
          <app-icon name="more" [size]="18" />
        </button>
        @if (phoneSub()) {
          <span class="sub phone-sub"><ng-container *ngTemplateOutlet="subLine" /></span>
        }
      } @else {
        <button type="button" class="btn small" (click)="scanOpen.set(!scanOpen())" [attr.aria-expanded]="scanOpen()" aria-controls="map-scan">Scan</button>
      }
      </ng-container>

      <div class="schema-body">
      @if (layout.wide() && treeOpen()) {
        <nav class="tree-col" [style.width.px]="treeWidth()" aria-label="Sheets">
          <div class="tree-head">
            <span class="tree-title">Sheets</span>
            <button type="button" class="icon-btn" (click)="finding.set(true)" title="Find a folder, file, class or function (/)" aria-label="Find on the schema">
              <app-icon name="search" [size]="15" />
            </button>
            <button type="button" class="icon-btn" (click)="toggleTree()" title="Hide the tree (T)" aria-label="Hide the tree">
              <app-icon name="sidebar" [size]="15" />
            </button>
          </div>
          <div class="tree-scroll">
            <ng-container *ngTemplateOutlet="sheetTree" />
          </div>
        </nav>
        <div class="tree-resize" (pointerdown)="startTreeResize($event)" title="Drag to resize" aria-hidden="true"></div>
      }
      <main
        class="stage"
        #stage
        [class.busy]="busy()"
        [class.phone]="!layout.wide()"
        [style.--cover.px]="cover()"
      >
        <div class="progress" aria-hidden="true"></div>
        <svg class="drawing" #svg aria-label="Sheet"></svg>
        @if (phase() === 'ready' && layout.wide()) {
          <div class="toolbar sheet-tools">
            @if (!treeOpen()) {
              <button class="tool" (click)="toggleTree()" title="Show the tree (T)" aria-label="Show the tree">
                <app-icon name="sidebar" [size]="15" />
              </button>
              <span class="divider" aria-hidden="true"></span>
            }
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
            <span class="divider" aria-hidden="true"></span>
            <div class="segmented" role="group" aria-label="Orientation">
              @for (one of orientations; track one.id) {
                <button
                  [attr.aria-pressed]="orientation.current() === one.id"
                  [attr.aria-label]="one.label"
                  [title]="one.label + ': ' + one.title.toLowerCase()"
                  (click)="reorient(one.id)"
                >
                  <app-icon [name]="one.id" [size]="15" />
                </button>
              }
            </div>
          </div>
          <div class="toolbar zoom" role="group" aria-label="Zoom">
            <button class="tool" aria-label="Zoom out" (click)="viewport?.zoomBy(0.8)">−</button>
            <button class="tool" (click)="fitSheet()">Fit</button>
            <button class="tool" aria-label="Zoom in" (click)="viewport?.zoomBy(1.25)">+</button>
          </div>
        } @else if (phase() === 'ready') {
          <!-- On a phone two fingers zoom: Fit alone stays, above the sheet. -->
          <button type="button" class="toolbar fit" (click)="fitSheet()" aria-label="Fit the sheet">Fit</button>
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
                  <h1>No schema of {{ project()?.name ?? 'this project' }} yet</h1>
                  <p>
                    A scan reads the code with the project's own tools (mypy, the TypeScript and
                    Angular compilers, rust-analyzer) and draws every folder as a sheet. It writes
                    nothing into the project.
                  </p>
                }
                @case ('off') {
                  <h1>The schema is off</h1>
                  <p>{{ map()?.reason ?? failure() }}</p>
                }
                @default {
                  <h1>The schema could not be drawn</h1>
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
                >{{ p.proposes ? 'Claude proposes this' : 'Claude showed you this' }}
                {{ p.from ? 'in ' + p.from : '' }}</span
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
              [title]="p.proposes ? 'Clear what Claude proposed' : 'Clear what Claude showed'"
              [attr.aria-label]="p.proposes ? 'Clear what Claude proposed' : 'Clear what Claude showed'"
            >
              <app-icon name="x" [size]="14" />
            </button>
          </div>
        }
      </main>
      </div>

      <ng-template dockTab="chat" fill>
        <app-docked-chat
          [projectId]="projectId()"
          [chatId]="chatId()"
          view="map"
          [selection]="selection()"
          [intro]="intro()"
          (ask)="askAbout(subject())"
          (failed)="notice.set($event)"
        />
      </ng-template>
      <ng-template dockTab="sheets">
        <ng-container *ngTemplateOutlet="sheetTree" />
      </ng-template>
      <ng-template dockTab="details" keep>
        <div class="inspector" #inspector></div>
      </ng-template>
      <ng-template dockTab="flows">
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
      </ng-template>
    </app-workbench>

    @if (finding() && phase() === 'ready') {
      <app-schema-find [ask]="ask" [state]="head()" [root]="root()" (pick)="go(goTo($event))" (closed)="finding.set(false)" />
    }

    <!-- The schema's tree: beside the drawing on a wide screen, in the dock's Sheets tab on a phone. -->
    <ng-template #sheetTree>
      <app-schema-tree
        [projectId]="projectId()"
        [nodes]="outline()"
        [marks]="marks()"
        [current]="openId()"
        [selected]="pickedId()"
        (sheet)="openFromTree($event)"
        (part)="partFromTree($event)"
      />
    </ng-template>

    <!-- What the schema is of and how its scan stands: under its path on a wide screen, a row of its own on a phone. -->
    <ng-template #subLine>
      @if (layout.wide()) {
        <span class="ellipsis">Schema of {{ projectName() }}</span>
      }
      @if (states().states.length > 1) {
        @if (layout.wide()) {
          <span class="sep" aria-hidden="true">/</span>
        }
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
      @if (branchScan(); as name) {
        <span class="sep wide-only" aria-hidden="true">/</span>
        <span class="scan-state busy" title="The branch is scanned as committed, once: the folder is not switched"
          ><span class="spin" aria-hidden="true"></span> Scanning {{ name }}</span
        >
      }
      @if (scanning()) {
        <span class="sep wide-only" aria-hidden="true">/</span>
        <span class="scan-state busy"
          ><span class="spin" aria-hidden="true"></span> Scanning {{ running() }}</span
        >
      } @else if (map()?.scan?.ok === false) {
        <span class="sep wide-only" aria-hidden="true">/</span>
        <button type="button" class="scan-state fault" (click)="scanOpen.set(true)">
          Last scan failed
        </button>
      } @else if (changed() > 0) {
        <span class="sep wide-only" aria-hidden="true">/</span>
        <button
          type="button"
          class="scan-state stale"
          (click)="scanOpen.set(true)"
          [title]="changedTitle()"
        >
          {{ changed() }} {{ changed() === 1 ? 'file' : 'files' }} changed since the scan
        </button>
      } @else if (map()?.scannedAt) {
        <span class="sep wide-only" aria-hidden="true">/</span>
        <span class="scan-state">Scanned {{ when(map()!.scannedAt!) }}</span>
      }
    </ng-template>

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
  /** The workflow whose Claude shows things here; null on the project's own schema. */
  readonly chatId = input<string | null>(null);

  private readonly api = inject(Api);
  private readonly sight = inject(Sight);
  private readonly live = inject(Live);
  protected readonly workspace = inject(Workspace);
  private readonly shows = inject(Shows);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  protected readonly layout = inject(Layout);
  private readonly contextMenu = inject(ContextMenu);
  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly titleBlock = viewChild.required<ElementRef<HTMLDivElement>>('titleBlock');
  private readonly inspectorBox = viewChild.required<ElementRef<HTMLDivElement>>('inspector');
  private readonly outputBox = viewChild<ElementRef<HTMLPreElement>>('log');
  protected readonly bench = viewChild.required(Workbench);
  /** The workbench, once it is there: what its phone's sheet covers of the drawing. */
  private readonly benchOnce = viewChild(Workbench);
  private readonly docked = viewChild(DockedChat);
  private readonly injector = inject(Injector);

  protected readonly levels = LEVELS;
  protected readonly levelLabel = LEVEL_LABELS;
  protected readonly groupings = GROUPINGS;
  protected readonly orientations = ORIENTATIONS;
  protected readonly orientation = inject(SchemaOrientation);

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  private readonly branches = inject(ProjectBranches);
  /** The branch the project's schema is drawn on, as committed, where it is not its folder; never a workflow's. */
  private readonly viewedBranch = computed(() => (this.chatId() === null ? this.branches.viewed(this.projectId()) : null));
  /** Each scanned commit's branch, to name its state by. */
  private readonly branchNames = computed(() => namesOf(this.branches.lists().get(this.projectId())?.branches ?? [], this.viewedBranch()));
  /** The branch whose commit is being scanned, to draw it. */
  protected readonly branchScan = signal<string | null>(null);
  /** The commit of the branch last followed; undefined before the first. */
  private followed: string | null | undefined = undefined;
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
  /** Whether the tree stands beside the drawing on a wide screen (T), and how wide: as this device keeps them. */
  protected readonly treeOpen = signal(localStorage.getItem(TREE_KEY) !== '0');
  protected readonly treeWidth = signal(Number(localStorage.getItem(TREE_WIDTH_KEY)) || 232);
  /** The files and classes of the state shown, for the tree; they come after the sheets. */
  private readonly outlined = signal<readonly OutlineNode[]>([]);
  /** The part selected on the open sheet, by its id: the tree marks its row. */
  protected readonly pickedId = signal<string | null>(null);
  /** Whether the search of the schema is open: `/`, or Find in its bar. */
  protected readonly finding = signal(false);
  /** Reads the schema's answers for the search, as the page reads them. */
  protected readonly ask: Fetch = <T>(path: string): Promise<T> => this.fetch<T>(path);
  /** What is selected on the open sheet, by its title, as Claude sees it there. */
  protected readonly selection = signal<string | null>(null);
  /** What a chat's Claude last showed on this map; it is lit while its sheet is open. */
  protected readonly shown = signal<MapShow | null>(null);
  /**
   * What Claude showed, told on the open sheet: from which chat, what it said, and what it lit. A plan it proposed is
   * told on every sheet, as it is drawn on every sheet until it is cleared.
   */
  protected readonly pointer = computed(() => {
    const show = this.shown();
    const marks = show === null ? null : marksOf(show);
    if (show === null || (marks === null && show.sheet !== this.sheet()?.id)) return null;
    const title = new Map(show.elements.map((element) => [element.id, element.title]));
    const name = (id: string) => title.get(id) ?? id;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    const lit = [
      ...show.parts.map(name),
      ...show.wires.map(([source, target]) => `${name(source)} → ${name(target)}`),
    ].join(', ');
    return {
      from: from === '' ? '' : `“${from}”`,
      note: show.note,
      proposes: marks !== null,
      what: marks === null ? lit : [marksLine(marks), lit].filter((found) => found !== '').join(' · '),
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
   * The schema's tree: its folders as the sheets have them (of both states when comparing, as a folder may be in one
   * only), with the files and the classes of the state shown.
   */
  protected readonly outline = computed<OutlineNode[]>(() => {
    const sheets = this.changes()?.sheets ?? this.index()?.sheets ?? [];
    const folders = sheets.map((found): OutlineNode => ({ key: found.id, holder: found.parent, name: found.title, kind: 'folder', id: found.id }));
    return [...folders, ...this.outlined().filter((node) => node.kind !== 'folder')];
  });
  /** What the tree says beside each folder: its files, or when comparing its changes and what became of it. */
  protected readonly marks = computed(() => {
    const marks = new Map<string, Mark>();
    const changes = this.changes();
    if (changes !== null) {
      for (const found of changes.sheets) marks.set(found.id, { count: found.changes ? String(found.changes) : '', status: found.status });
    } else {
      for (const found of this.index()?.sheets ?? []) marks.set(found.id, { count: String(found.files), status: 'same' });
    }
    return marks;
  });
  /** The open sheet, by its id: the tree marks its row. */
  protected readonly openId = computed(() => this.sheet()?.id ?? null);

  /** The folder above the open sheet, for the phone's ↑; null at the top. */
  protected readonly up = computed(() => {
    const open = this.sheet();
    return open === null ? null : parentOf(this.nodes(), open.id);
  });
  /** Whether the phone's bar has a second row to say: states to choose, or how the scan stands when it matters. */
  protected readonly phoneSub = computed(
    () => this.states().states.length > 1 || this.scanning() || this.map()?.scan?.ok === false || this.changed() > 0,
  );
  /** How much of the drawing the phone's sheet covers, above its bar, in px. */
  protected readonly cover = computed(() => this.benchOnce()?.cover() ?? 0);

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

  /** The folder the schema is of, on disk: what the search shows its paths below. */
  protected readonly root = computed(() => this.index()?.root ?? '');
  protected readonly flowCount = computed(() => this.flows().flows.length);
  /** The dock beside the drawing: the workflow's chat, the sheets, the details of what is selected, the flows. */
  protected readonly tabs = computed<DockTab[]>(() => [
    this.chatId() === null
      ? { id: 'chat', label: 'Ask', icon: 'chat', title: 'A starts a workflow about what is selected' }
      : { id: 'chat', label: 'Chat', icon: 'chat', title: "The workflow's chat: Claude sees what you select here, and shows you the parts it talks about" },
    // On a wide screen the tree stands beside the drawing; a phone has it here.
    ...(this.layout.wide() ? [] : [{ id: 'sheets', label: 'Sheets', icon: 'folder' as const, title: 'Every sheet, with its files and classes' }]),
    { id: 'details', label: 'Details', icon: 'info', title: 'What is selected' },
    { id: 'flows', label: 'Flows', icon: 'branch', count: this.flowCount() },
  ]);
  /** Without a keyboard there is no A: a tapped part's Details offer Ask about this. */
  protected readonly intro = computed<DockIntro>(() => {
    const keys = this.layout.desktop();
    return this.chatId() === null
      ? {
          icon: 'sheet',
          title: 'Ask about the schema',
          text: keys
            ? 'Select a part and press A to start a workflow about it.'
            : 'Tap a part, then Ask about this to start a workflow about it.',
        }
      : {
          icon: 'sheet',
          title: 'Talk about the schema',
          text: 'Claude sees what you select on it, and shows you the parts it talks about.',
          hint: keys
            ? 'Press A on the schema to ask about what is selected.'
            : 'Tap a part on the schema, then Ask about this.',
        };
  });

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
  /** What Fit shows where the whole sheet would be too small to read: the sheet without the rail's overhang. */
  private focus: Region | null = null;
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
  /** How the schema stood when last drawn, so a change of it draws it again. */
  private drawnOrientation: Orientation | null = null;
  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;

  constructor() {
    afterNextRender(() => {
      this.mount();
      this.mounted = true;
      this.go(this.start());
    });
    // Another branch chosen in the top bar: its state is drawn, scanned first where it never was.
    effect(() => {
      const branch = this.viewedBranch();
      const sha = branch?.sha ?? null;
      untracked(() => {
        if (sha === this.followed) return;
        this.followed = sha;
        if (this.mounted && this.phase() === 'ready') this.go(this.followBranch(branch));
      });
    });
    // Another project's map in the same page: start again.
    effect(() => {
      const id = this.projectId();
      if (untracked(() => this.mounted)) untracked(() => this.go(this.start(id)));
    });
    // What the workflow's Claude shows on the map, as it shows it.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'map' || path === undefined || told.projectPath !== path) return;
      if (told.show === this.lastTold || told.show.chatId !== this.chatId()) return;
      this.lastTold = told.show;
      untracked(() => this.go(this.showOnMap(told.show, false)));
    });
    // A map card clicked in the workflow's chat: once the map is drawn.
    effect(() => {
      const asked = this.shows.asked();
      const chatId = this.chatId();
      if (asked === null || chatId === null || asked.chatId !== chatId) return;
      untracked(() => {
        if (this.phase() !== 'ready') return;
        const show = this.shows.take(chatId);
        if (show !== null) this.go(this.showOnMap(show, true));
      });
    });
    // A work's change, asked for from its card in the workflow's chat: once the map is drawn.
    effect(() => {
      const asked = this.shows.askedComparison();
      const chatId = this.chatId();
      if (asked === null || chatId === null || asked.chatId !== chatId) return;
      untracked(() => {
        if (this.phase() !== 'ready') return;
        const comparison = this.shows.takeComparison(chatId);
        if (comparison !== null) this.go(this.compareCommits(comparison));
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
    // The schema stood the other way (chosen here, or the screen grew or shrank past the usual one): drawn again.
    effect(() => {
      const orientation = this.orientation.current();
      untracked(() => {
        if (orientation === this.drawnOrientation) return;
        this.drawnOrientation = orientation;
        if (!this.mounted || this.phase() !== 'ready') return;
        this.placed = new Map();
        this.go(this.relayout(true));
        this.go(this.side?.redraw(true) ?? Promise.resolve());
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
    this.sight.publish(this.projectId(), 'map', null);
    clearInterval(this.ticking);
    this.contextMenu.close();
    this.run++;
    this.loads++;
  }

  private mount(): void {
    const svg = this.svg().nativeElement;
    this.viewport = new Viewport(svg, svg, () => this.room());
    this.view = new SheetView(svg, {
      part: (index) =>
        this.select('main', this.current === null ? null : pickPart(this.current, index)),
      open: (index) => this.go(this.goThere('main', index)),
      menu: (index, x, y) => this.showMenu('main', index, x, y),
      wire: (wire) =>
        this.select('main', this.current === null ? null : pickWire(this.current, wire)),
      clear: (x, y) => {
        // A finger that just misses a part still picks it.
        const near = this.layout.desktop() || this.current === null ? null : this.nearPart(x, y);
        this.select('main', near === null || this.current === null ? null : pickPart(this.current, near));
      },
      dragging: () => this.viewport?.dragging ?? false,
    });
    this.viewport.onScale((k) => this.view?.scaled(k));
    this.inspector = new Inspector(this.inspectorBox().nativeElement, {
      go: (index) => this.go(this.goThere(this.focused, index)),
      beside: (index) => this.go(this.openBeside(this.focused, index)),
      selectPart: (index) => this.selectPart(this.focused, index, true),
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
        orientation: this.orientation.current(),
        flow: this.flow()?.test ?? null,
        project: this.index()?.project ?? '',
        nodes: this.nodes(),
      }),
      {
        select: (pick) => this.select('side', pick),
        open: (index) => this.go(this.goThere('side', index)),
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
      const states = this.named(await this.fetch<StateList>('states'));
      if (run !== this.loads) return;
      this.states.set(states);
      // Without a view in the address, as when coming back from another view: where the schema was left.
      const hash = startView(location.hash, keptPlace(placeKey(projectId, this.chatId())));
      const known = (id: string | null): string | null =>
        id !== null && states.states.some((s) => s.id === id) ? id : null;
      const branch = this.viewedBranch();
      this.followed = branch?.sha ?? null;
      this.head.set((branch === null ? null : known(branch.sha)) ?? known(hash.get('head')) ?? states.current);
      this.base.set(known(hash.get('base')));
      await this.loadIndex();
      this.phase.set('ready');
      await this.open(
        nearestSheet(this.nodes(), hash.get('sheet') ?? this.index()?.top ?? ''),
        hash,
      );
      const chatId = this.chatId();
      if (branch !== null && this.head() !== branch.sha) await this.followBranch(branch);
      const comparison = chatId === null ? null : this.shows.takeComparison(chatId);
      if (comparison !== null) return await this.compareCommits(comparison);
      const asked = chatId === null ? null : this.shows.take(chatId);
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
    if (reveal) this.bench().showSurface();
    this.pick = null;
    if (show.state !== this.head() && this.states().states.some((s) => s.id === show.state)) {
      this.head.set(show.state);
      this.base.set(null);
      await this.loadIndex();
    }
    const level = LEVELS.find((found) => found === show.level) ?? this.level();
    const target = nearestSheet(this.nodes(), show.sheet);
    // A plan is drawn into the sheet: a show with one, or one after it, draws the sheet again.
    const redraw = this.proposing || proposalOf(show) !== null;
    if (target !== this.sheet()?.id || level !== this.level() || redraw) {
      history.pushState(history.state, '', location.href);
      this.level.set(level);
      await this.open(target);
    } else {
      const d = this.current;
      this.view?.select(null);
      this.view?.point(d === null ? null : this.pointedOn(d));
      this.selection.set(null);
      this.pickedId.set(null);
      this.renderPanel();
      this.reportSight();
    }
    this.bringIntoSight();
  }

  /**
   * Compares two commits a work's card asked for (the default branch where the work left it, and the commit presented),
   * at the sheet that holds the change: as choosing them in the toolbar does, as a step in the browser's history.
   */
  private async compareCommits(comparison: Comparison): Promise<void> {
    const states = this.named(await this.fetch<StateList>('states'));
    this.states.set(states);
    const known = (id: string) => states.states.some((s) => s.id === id);
    if (!known(comparison.base) || !known(comparison.head)) {
      throw new Error('the scans of this work are no longer on the schema');
    }
    this.bench().showSurface();
    this.pick = null;
    this.head.set(comparison.head);
    this.base.set(comparison.base);
    await this.loadIndex();
    history.pushState(history.state, '', location.href);
    await this.open(nearestSheet(this.nodes(), comparison.sheet));
    this.closeBeside();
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
    viewport.fit(this.size.width, this.size.height, this.focus);
    const region = this.regionOf([...shown]);
    if (region === null || (viewport.scale >= 0.6 && viewport.inSight(region))) return;
    viewport.show(region);
  }

  /** Where some parts of the open sheet stand together, in the drawing; null for none. */
  private regionOf(indexes: readonly number[]): Region | null {
    const boxes = indexes.flatMap((index) => this.laidOut.get(index) ?? []);
    if (boxes.length === 0) return null;
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    return {
      x: left,
      y: top,
      width: Math.max(...boxes.map((box) => box.x + box.w)) - left,
      height: Math.max(...boxes.map((box) => box.y + box.h)) - top,
    };
  }

  /** The room kept clear round the drawing: its toolbars on a wide screen; on a phone the Fit button and the sheet. */
  private room(): Room {
    if (this.layout.wide()) return ROOM;
    return { top: 12, right: 12, bottom: 64 + this.cover(), left: 12 };
  }

  /** Fits the open sheet into its room, or the folder's own parts where the whole sheet is too small to read. */
  protected fitSheet(): void {
    this.viewport?.fit(this.size.width, this.size.height, this.focus);
  }

  /** The part of the open sheet nearest a point of the window, within a finger's reach of it; null for none. */
  private nearPart(clientX: number, clientY: number): number | null {
    const viewport = this.viewport;
    if (viewport === null) return null;
    const p = viewport.toDrawing(clientX, clientY);
    const reach = 14 / viewport.scale;
    let nearest: number | null = null;
    let best = reach;
    for (const [index, box] of this.laidOut) {
      const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
      const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
      const distance = Math.hypot(dx, dy);
      if (distance <= best) {
        best = distance;
        nearest = index;
      }
    }
    return nearest;
  }

  /** The phone's menu for the schema: the scan, how parts are grouped, their methods shown or hidden, and how it stands. */
  protected openMore(button: HTMLElement): void {
    const items: MenuEntry[] = [
      { label: 'Scan…', icon: 'refresh', run: () => this.scanOpen.set(true) },
      'separator',
      ...GROUPINGS.map((one) => ({
        label: one.label,
        checked: this.grouping() === one.id,
        run: () => this.regroup(one.id),
      })),
      'separator',
      { label: 'Expand all', icon: 'list', run: () => this.expandAll() },
      { label: 'Collapse all', run: () => this.collapseAll() },
      'separator',
      ...ORIENTATIONS.map((one) => ({
        label: one.label,
        checked: this.orientation.current() === one.id,
        run: () => this.reorient(one.id),
      })),
    ];
    this.contextMenu.toggle(items, button);
  }

  /** The parts and wires of a drawing that what Claude showed stands for; null on another sheet. */
  private pointedOn(d: Drawing): Highlight | null {
    const show = this.shown();
    if (show === null) return null;
    const parts = new Set<number>();
    const wires = new Set<string>();
    const add = (lit: Highlight | null) => {
      lit?.parts.forEach((index) => parts.add(index));
      lit?.wires.forEach((key) => wires.add(key));
    };
    // What a plan Claude proposed adds, changes and removes is what it points at, on every sheet: in its colour.
    if (this.proposing && d.comparison !== null) {
      d.comparison.parts.forEach((change, index) => {
        if (change.status !== 'same') parts.add(index);
      });
      d.wires.forEach((wire) => {
        if (wire.statuses.some((status) => status !== 'same')) wires.add(wireKey(wire));
      });
    }
    if (show.sheet === d.sheet.id) {
      show.parts.forEach((id) => add(highlight({ part: id }, d)));
      show.wires.forEach((wire) => add(highlight({ wire }, d)));
    }
    return parts.size + wires.size > 0 ? { parts: [...parts], wires: [...wires] } : null;
  }

  protected clearShown(): void {
    const proposed = this.proposing;
    this.shown.set(null);
    this.view?.point(null);
    // The plan is drawn into the sheet: without it, the sheet is drawn again as the code has it.
    const sheet = this.sheet();
    if (proposed && sheet !== null) this.go(this.open(sheet.id));
  }

  /** Tells the hub what the person has in sight here, for Claude to ask about: a moment after it changes. */
  private reportSight(): void {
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
    this.sight.publish(this.projectId(), 'map', sight);
  }

  /** What is selected on the open sheet, by its title: a part, or a wire from one part to another. */
  private pickTitle(): string | null {
    const pick = this.pick;
    const sheet = this.sheet();
    if (pick === null || sheet === null) return null;
    const title = (id: string) => sheet.parts.find((found) => found.id === id)?.title ?? id;
    return 'part' in pick ? title(pick.part) : `${title(pick.wire[0])} → ${title(pick.wire[1])}`;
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

  /** Puts what is asked about into the box of the workflow's chat; on the project's map, a new workflow's. */
  protected askAbout(about: string | null): void {
    if (about === null) return;
    this.scanOpen.set(false);
    this.bench().show('chat');
    const docked = this.docked();
    if (docked !== undefined) docked.draft(about);
    // The dock opens with the chat in it once drawn.
    else afterNextRender(() => this.docked()?.draft(about), { injector: this.injector });
  }

  protected key(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable === true;
    if (typing || event.metaKey || event.ctrlKey || event.altKey || this.phase() !== 'ready' || this.finding())
      return;
    // The keys that walk the drawing are its own: not a button's or a list's beside it.
    const onDrawing =
      target === document.body || (target instanceof SVGElement && this.stage().nativeElement.contains(target));
    const heading = HEADINGS[event.key];
    // The chat beside asks to be answered: y, a and n are its.
    if (this.docked()?.wantsKey(event)) return;
    // The open menu takes its own keys.
    if (this.contextMenu.shown() !== null) return;
    if (event.key === 'Escape') {
      if (this.scanOpen()) this.scanOpen.set(false);
      else this.select(this.focused, null);
    } else if (event.key === 'a' || event.key === 'A') {
      event.preventDefault();
      this.askAbout(this.subject());
    } else if (event.key === 'Backspace') {
      const open = this.sheet();
      const up = open === null ? null : parentOf(this.nodes(), open.id);
      if (up !== null) {
        event.preventDefault();
        this.go(this.navigate(up));
      }
    } else if (event.key === '/') {
      event.preventDefault();
      this.scanOpen.set(false);
      this.finding.set(true);
    } else if ((event.key === 't' || event.key === 'T') && this.layout.wide()) {
      this.toggleTree();
    } else if (event.key === '+' || event.key === '=') {
      this.viewport?.zoomBy(1.25);
    } else if (event.key === '-') {
      this.viewport?.zoomBy(0.8);
    } else if (event.key === '0') {
      this.fitSheet();
    } else if (event.key === 'Enter' && onDrawing) {
      const chosen = this.chosenPart(this.focused);
      if (chosen !== null) {
        event.preventDefault();
        this.go(this.goThere(this.focused, chosen));
      }
    } else if (heading !== undefined && onDrawing && !event.shiftKey) {
      event.preventDefault();
      this.steer(heading);
    }
  }

  /** A folder chosen in the tree: its sheet; on a phone the drawing again, with the dock lowered. */
  protected openFromTree(sheetId: string): void {
    if (!this.layout.wide()) this.bench().showSurface();
    this.go(this.navigate(sheetId));
  }

  /** A file or a class chosen in the tree: the sheet that draws it, with it selected, as when the search found it. */
  protected partFromTree(node: OutlineNode): void {
    this.go(this.goTo({ id: node.id, name: node.name, kind: node.kind === 'class' ? 'class' : 'file', path: '' }));
  }

  /** Shows or hides the tree beside the drawing, and fits the sheet to the room it has then. */
  protected toggleTree(): void {
    const open = !this.treeOpen();
    this.treeOpen.set(open);
    localStorage.setItem(TREE_KEY, open ? '1' : '0');
    afterNextRender(() => this.fitSheet(), { injector: this.injector });
  }

  /** Drags the edge between the tree and the drawing: the tree keeps at least its least, and leaves the drawing room. */
  protected startTreeResize(start: PointerEvent): void {
    start.preventDefault();
    const from = this.treeWidth();
    const room = this.stage().nativeElement.clientWidth + from;
    const move = (event: PointerEvent): void => {
      this.treeWidth.set(Math.round(Math.min(Math.max(from + event.clientX - start.clientX, 180), Math.max(180, room - 320))));
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      localStorage.setItem(TREE_WIDTH_KEY, String(this.treeWidth()));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  /** The one part selected in a pane, by its place on that pane's sheet; null for none, a wire or several. */
  private chosenPart(pane: PaneName): number | null {
    const lit = this.drawn(pane)?.highlight ?? null;
    return lit !== null && lit.wires.length === 0 && lit.parts.length === 1 ? (lit.parts[0] ?? null) : null;
  }

  /**
   * An arrow key on the open sheet: from the part selected to the nearest part that way, brought into sight; with
   * none selected, to the first of the folder's own parts. Where no part is that way, the selection stays.
   */
  private steer(heading: Heading): void {
    const d = this.current;
    if (d === null) return;
    const from = this.chosenPart('main');
    const next =
      from === null || this.focused !== 'main'
        ? (from ?? firstPart(this.laidOut, (index) => !at(d.sheet.parts, index).outside))
        : towards(this.laidOut, from, heading);
    if (next !== null) this.selectPart('main', next, true);
  }

  /**
   * Goes to what the search found: a folder's own sheet; for a file, a class or a function, the sheet that draws its
   * part (as Claude's shows choose it), with that part selected and in sight, large enough to read.
   */
  protected async goTo(match: Match): Promise<void> {
    this.finding.set(false);
    if (!this.layout.wide()) this.bench().showSurface();
    if (match.kind === 'folder') return this.navigate(match.id);
    const pick: Choice = { part: match.id };
    // Where the open sheet draws the part itself, it is shown there; a folder that only holds it is not it.
    if (!(this.sheet()?.parts.some((found) => found.id === match.id) ?? false)) {
      const pointing = await this.fetch<Pointing>(`states/${part(this.head())}/point?name=${part(match.id)}`);
      const target = nearestSheet(this.nodes(), pointing.sheet);
      if (target !== this.sheet()?.id || pointing.level !== this.level()) {
        history.pushState(history.state, '', location.href);
        this.level.set(pointing.level);
        await this.open(target);
      }
    }
    this.select('main', pick);
    const d = this.current;
    this.reveal(d === null ? [] : (highlight(pick, d)?.parts ?? []));
  }

  /** Brings parts of the open sheet into sight, large enough to read: as when they were found, not picked on the drawing. */
  private reveal(indexes: readonly number[]): void {
    const region = this.regionOf(indexes);
    const viewport = this.viewport;
    if (region === null || viewport === null || (viewport.scale >= FAR && viewport.inSight(region))) return;
    viewport.show(region, 48, 1);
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

  /** The states with a branch's commit named after the branch, rather than its hash. */
  private named(states: StateList): StateList {
    const names = this.branchNames();
    return {
      ...states,
      states: states.states.map((state) => {
        const name = names.get(state.id);
        return name === undefined ? state : { ...state, label: name, subject: `${state.label}: ${state.subject}` };
      }),
    };
  }

  /**
   * Draws the branch chosen in the top bar: its commit's state, scanned first where the engine has none (the drawing
   * stays as it was meanwhile, saying so), or the working tree again for the folder.
   */
  private async followBranch(branch: Viewed | null): Promise<void> {
    if (branch !== null && !this.states().states.some((s) => s.id === branch.sha)) {
      this.branchScan.set(branch.name);
      try {
        await this.api.scanCommit(this.projectId(), branch.sha);
      } finally {
        if (this.branchScan() === branch.name) this.branchScan.set(null);
      }
      // Another branch was chosen while this one was scanned: that one is drawn.
      if (this.viewedBranch()?.sha !== branch.sha) return;
      this.states.set(this.named(await this.fetch<StateList>('states')));
    }
    const head = branch?.sha ?? this.states().current;
    if (head === this.head() && this.base() === null) return;
    this.head.set(head);
    this.base.set(null);
    await this.reload();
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
    const states = this.named(await this.fetch<StateList>('states'));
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
    // The tree's files and classes come after the sheets: the drawing does not wait for them. An engine that does
    // not answer them leaves the tree its folders.
    const shown = this.head();
    this.fetch<Outline>(`states/${head}/outline`).then(
      (outline) => {
        if (shown === this.head()) this.outlined.set(outline.nodes);
      },
      () => {
        if (shown === this.head()) this.outlined.set([]);
      },
    );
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
    // A plan Claude proposed is drawn on every sheet, as a comparison of the code with it; one of two states wins.
    const proposal = base === null ? proposalOf(this.shown()) : null;
    if (proposal !== null) {
      const asked = encodeURIComponent(JSON.stringify(proposal));
      comparison = await this.fetch<SheetComparison>(
        `states/${head}/sheets/${part(sheetId)}/proposed${level}&proposal=${asked}`,
      );
      sheet = comparison.sheet;
    } else if (base === null) {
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
    this.proposing = proposal !== null;
    this.flows.set(flows);
    this.expanded.clear();
    if (this.level() === 'code') {
      sheet.parts.forEach((found, index) => {
        if (found.methods.length > 0 && found.kind !== 'library') this.expanded.add(index);
      });
    }
    // The functions a plan adds, changes or removes are in sight: their parts are open.
    if (proposal !== null) {
      comparison?.parts.forEach((change, index) => {
        if (Object.values(change.methods).some((status) => status !== 'same')) this.expanded.add(index);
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
  /** Whether the open sheet is drawn with a plan Claude proposed. */
  private proposing = false;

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
      orientation: this.orientation.current(),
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
    this.focus = focusOf(sheet, layout);
    if (fit) viewport.fit(layout.width, layout.height, this.focus);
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
    this.pickedId.set(this.pick !== null && 'part' in this.pick ? this.pick.part : null);
    this.reportSight();
  }

  private clearDrawing(): void {
    this.svg().nativeElement.replaceChildren();
    this.sheet.set(null);
    this.current = null;
    this.inspectorBox().nativeElement.replaceChildren();
    this.closeBeside();
  }

  /**
   * Select a part or a wire of a pane, or nothing, and show its details. On a phone they rise in the sheet at half its
   * height, with what is selected moved into sight above it; nothing selected lowers them again. `reveal` moves it into
   * sight on a wide screen too, as when it was picked from a list rather than on the drawing.
   */
  private select(pane: PaneName, pick: Choice | null, reveal = false): void {
    this.focused = pane;
    if (pane === 'side') {
      this.side?.select(pick);
    } else {
      this.pick = pick;
      this.view?.select(this.current === null ? null : highlight(pick, this.current));
      this.selection.set(this.pickTitle());
      this.pickedId.set(pick !== null && 'part' in pick ? pick.part : null);
      this.reportSight();
      const phone = !this.layout.wide();
      if (pick !== null && phone) this.bench().show('details', 'half');
      if (pick === null && phone && this.bench().shown() === 'details') this.bench().showSurface();
      const region = pick === null ? null : this.regionOf('part' in pick ? this.indexesOf([pick.part]) : this.indexesOf([...pick.wire]));
      if (region !== null && (reveal || phone)) this.viewport?.keepInSight(region);
    }
    this.renderPanel();
  }

  /** The indexes on the open sheet of parts named by their ids. */
  private indexesOf(ids: readonly string[]): number[] {
    const parts = this.sheet()?.parts ?? [];
    return ids.flatMap((id) => {
      const index = parts.findIndex((found) => found.id === id);
      return index < 0 ? [] : [index];
    });
  }

  private selectPart(pane: PaneName, index: number, reveal = false): void {
    const drawn = this.drawn(pane);
    if (drawn !== null) this.select(pane, pickPart(drawn.drawing, index), reveal);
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

  /** Stands the schema on its side or upright, on this device; both panes are drawn again. */
  protected reorient(orientation: Orientation): void {
    this.orientation.set(orientation);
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
      phone: !this.layout.wide(),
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
    if (this.proposing && isPlanned(proposalOf(this.shown()), found.id)) {
      // What a plan adds is not in the code yet: there is nothing to read of it.
      const planned: PartDetail = {
        id: found.id,
        title: found.title,
        kind: found.kind,
        role: found.role,
        path: found.path,
        line: null,
        doc: 'Planned: not in the code yet.',
        kinds: [],
        implements: [],
        built_with: [],
        held_by: [],
        members: [],
        raises: [],
        types: [],
      };
      return [planned, null];
    }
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
      // A call a plan adds is not in the code yet: it carries nothing to read.
      call:
        !call.target_method || (this.proposing && wire.statuses[i] === 'added')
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
      items.push({ label: 'Go there', icon: 'goto', keys: '↵', run: () => this.go(this.goThere(pane, index)) });
      // Two sheets side by side don't fit on a phone.
      if (this.layout.wide()) {
        items.push({
          label: 'Open beside',
          icon: 'panel',
          run: () => this.go(this.openBeside(pane, index)),
        });
      }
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
    // On a phone the sheet goes down, to show the sheet gone to.
    if (!this.layout.wide()) this.bench().showSurface();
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
    this.fitSheet();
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
      // A plan Claude proposed is compared with the state it was drawn on, as a second scan would be.
      head: this.proposing ? 'Proposal' : head.label,
      base: this.proposing ? head.label : (this.state(this.base())?.label ?? null),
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
    keepPlace(placeKey(this.projectId(), this.chatId()), params);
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
