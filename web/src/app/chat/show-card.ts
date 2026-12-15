import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import type { AppShow, FilesShow, GitHubShow, MapShow, SurfaceName } from '../api';
import { showWhat } from '../app-surface/model';
import type { Item } from '../chat-model';
import { FileOpener } from '../files/opener';
import { Icon, type IconName } from '../icon';
import { marksLine, marksOf } from '../map/proposal';
import { Shows } from '../map/shows';
import { ChatAtHand } from '../workbench/at-hand';

type ToolItem = Extract<Item, { kind: 'tool' }>;

/** Names a sheet for the person: its folder's own name, and the top sheet as such. */
function sheetName(id: string): string {
  return id === '*' ? 'the top sheet' : id.slice(id.lastIndexOf('.') + 1);
}

/** The lines a show of the files marks, for the person: "line 7", "lines 7–12", or none. */
export function linesOf(show: Pick<FilesShow, 'line' | 'end'>): string {
  if (show.line === null) return '';
  return show.end === null ? `line ${show.line}` : `lines ${show.line}–${show.end}`;
}

/**
 * What Claude showed on a surface of the workbench, in the conversation, and what it said of it: on the map the
 * sheet and the parts and calls it lit, in the files a file and its lines. A click on the card shows it there again:
 * the map, with this chat beside it; the file, in the Files beside the chat or in the middle.
 */
/** Each surface's mark on a card, and what the card says while Claude is showing it there. */
const SURFACES: Record<SurfaceName, { icon: IconName; showing: string }> = {
  map: { icon: 'sheet', showing: 'Showing you on the map…' },
  files: { icon: 'code', showing: 'Showing you in the files…' },
  github: { icon: 'board', showing: 'Showing you on GitHub…' },
  app: { icon: 'monitor', showing: 'Showing you on the app…' },
};

@Component({
  selector: 'app-show-card',
  imports: [Icon, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #body>
      <span class="mark" [class.run]="!item().result"><app-icon [name]="icon()" [size]="14" /></span>
      <span class="text">
        @if (note()) {
          <span class="note">{{ note() }}</span>
        }
        <span class="what">
          @if (mapShow(); as show) {
            @if (marks()) {
              Proposed on the map: <b>{{ sheet() }}</b> — {{ marks() }}
            } @else {
              On the map: <b>{{ sheet() }}</b>
              @if (lit()) {
                — {{ lit() }}
              }
            }
          } @else if (filesShow(); as show) {
            In the files: <b>{{ show.path }}</b>
            @if (lines()) {
              — {{ lines() }}
            }
          } @else if (githubShow(); as show) {
            On GitHub: <b>{{ show.where }}</b>
            @if (show.lit.length) {
              — {{ litItems() }}
            }
          } @else if (appShow()) {
            On the app: <b>{{ appWhat() || 'the page in sight' }}</b>
          } @else if (!item().result) {
            {{ showing() }}
          } @else {
            {{ item().result?.text }}
          }
        </span>
      </span>
    </ng-template>
    @if (mapShow()) {
      <!-- The whole card shows it again: a wide target, and no line of its own for the button. -->
      <button type="button" class="card" [class.agent]="item().agent" (click)="showOnMap()" title="Show this on the map, with this chat beside it">
        <ng-container [ngTemplateOutlet]="body" />
        <span class="go">Show <app-icon name="chevron-right" [size]="12" [stroke]="2.2" /></span>
      </button>
    } @else if (filesShow() && opener) {
      <button type="button" class="card" [class.agent]="item().agent" (click)="openFile()" title="Open the file at these lines">
        <ng-container [ngTemplateOutlet]="body" />
        <span class="go">Open <app-icon name="chevron-right" [size]="12" [stroke]="2.2" /></span>
      </button>
    } @else if (githubShow()) {
      <button type="button" class="card" [class.agent]="item().agent" (click)="showOnGitHub()" title="Show this on the project's GitHub, with this chat beside it">
        <ng-container [ngTemplateOutlet]="body" />
        <span class="go">Show <app-icon name="chevron-right" [size]="12" [stroke]="2.2" /></span>
      </button>
    } @else if (appShow()) {
      <button type="button" class="card" [class.agent]="item().agent" (click)="showOnApp()" title="Show this on the app, with this chat beside it">
        <ng-container [ngTemplateOutlet]="body" />
        <span class="go">Show <app-icon name="chevron-right" [size]="12" [stroke]="2.2" /></span>
      </button>
    } @else {
      <div class="card" [class.failed]="failed()" [class.agent]="item().agent">
        <ng-container [ngTemplateOutlet]="body" />
      </div>
    }
  `,
  styles: `
    .card {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      width: 100%;
      padding: 6px var(--s3) 6px var(--s2);
      border: 1px solid var(--border);
      border-radius: var(--r);
      background: var(--surface);
      font-size: var(--fs-ui);
      line-height: 1.45;
      text-align: left;
    }
    button.card {
      transition:
        background-color var(--t-fast) var(--ease),
        border-color var(--t-fast) var(--ease);
    }
    button.card:hover {
      background: var(--surface-2);
      border-color: var(--border-strong);
    }
    .card.agent {
      margin-left: var(--s5);
      width: calc(100% - var(--s5));
    }
    .card.failed {
      color: var(--muted);
    }
    .mark {
      flex: none;
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: var(--r-sm);
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--current);
    }
    .mark.run {
      animation: pulse 1.2s infinite ease-in-out;
    }
    .failed .mark {
      background: var(--surface-2);
      color: var(--fault);
    }
    .text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding-top: 1px;
    }
    .note {
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .what {
      color: var(--muted);
      font-size: var(--fs-sm);
      overflow-wrap: anywhere;
    }
    .what b {
      color: var(--text);
      font-weight: 620;
    }
    .go {
      flex: none;
      align-self: center;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      color: var(--accent);
      font-size: var(--fs-sm);
      font-weight: 550;
    }
    @keyframes pulse {
      50% {
        opacity: 0.45;
      }
    }
  `,
})
export class ShowCard {
  readonly item = input.required<ToolItem>();
  readonly projectId = input.required<string>();
  /** Where Claude showed it: as the tool's name says. */
  readonly surface = input.required<SurfaceName>();
  private readonly shows = inject(Shows);
  private readonly router = inject(Router);
  private readonly atHand = inject(ChatAtHand);
  /** Opens a file beside the chat, or in the middle: none outside a chat. */
  protected readonly opener = inject(FileOpener, { optional: true });

  private readonly show = computed(() => this.item().result?.show ?? null);
  protected readonly mapShow = computed(() => (this.surface() === 'map' ? (this.show() as MapShow | null) : null));
  protected readonly filesShow = computed(() => (this.surface() === 'files' ? (this.show() as FilesShow | null) : null));
  protected readonly githubShow = computed(() => (this.surface() === 'github' ? (this.show() as GitHubShow | null) : null));
  protected readonly appShow = computed(() => (this.surface() === 'app' ? (this.show() as AppShow | null) : null));
  protected readonly appWhat = computed(() => {
    const show = this.appShow();
    return show === null ? '' : showWhat(show);
  });
  protected readonly icon = computed(() => SURFACES[this.surface()].icon);
  protected readonly showing = computed(() => SURFACES[this.surface()].showing);
  /** The issues and pull requests lit on GitHub, by number and title. */
  protected readonly litItems = computed(() => (this.githubShow()?.lit ?? []).map((item) => `#${item.number} ${item.title}`).join(', '));
  protected readonly failed = computed(() => this.item().result?.ok === false);
  protected readonly sheet = computed(() => sheetName(this.mapShow()?.sheet ?? ''));
  protected readonly lines = computed(() => {
    const show = this.filesShow();
    return show === null ? '' : linesOf(show);
  });
  protected readonly note = computed(() => {
    const note = this.show()?.note ?? this.item().input['note'];
    return typeof note === 'string' ? note : '';
  });
  /** What a plan Claude proposed does, by the titles of what it touches: `+ notes, Δ Store, − app`. */
  protected readonly marks = computed(() => {
    const show = this.mapShow();
    const marks = show === null ? null : marksOf(show);
    return marks === null ? '' : marksLine(marks);
  });
  /** The parts and calls lit, by their titles. */
  protected readonly lit = computed(() => {
    const show = this.mapShow();
    if (show === null) return '';
    const title = new Map(show.elements.map((element) => [element.id, element.title]));
    const name = (id: string) => title.get(id) ?? id;
    return [
      ...show.parts.map(name),
      ...show.wires.map(([from, to]) => `${name(from)} → ${name(to)}`),
    ].join(', ');
  });

  protected showOnMap(): void {
    const show = this.mapShow();
    const projectId = this.projectId();
    if (show === null || projectId === '') return;
    this.atHand.set(projectId, show.chatId);
    this.shows.ask(projectId, show);
    const map = `/p/${projectId}/map`;
    if (this.router.url.split('#')[0] !== map) void this.router.navigate(['/p', projectId, 'map']);
  }

  protected showOnGitHub(): void {
    const show = this.githubShow();
    const projectId = this.projectId();
    if (show === null || projectId === '') return;
    this.atHand.set(projectId, show.chatId);
    this.shows.askGitHub(projectId, show);
    const github = `/p/${projectId}/github`;
    if (this.router.url.split('?')[0] !== github) void this.router.navigate(['/p', projectId, 'github']);
  }

  protected showOnApp(): void {
    const show = this.appShow();
    const projectId = this.projectId();
    if (show === null || projectId === '') return;
    this.atHand.set(projectId, show.chatId);
    this.shows.askApp(projectId, show);
    const app = `/p/${projectId}/app`;
    if (this.router.url.split('?')[0] !== app) void this.router.navigate(['/p', projectId, 'app']);
  }

  protected openFile(): void {
    const show = this.filesShow();
    if (show !== null) this.opener?.open(show.path, show.line, show.end);
  }
}
