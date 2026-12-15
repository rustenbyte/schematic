import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import type { Item } from '../chat-model';
import { Icon } from '../icon';
import { Shows } from '../map/shows';
import { ChatAtHand } from '../workbench/at-hand';

type ToolItem = Extract<Item, { kind: 'tool' }>;

/** Names a sheet for the person: its folder's own name, and the top sheet as such. */
function sheetName(id: string): string {
  return id === '*' ? 'the top sheet' : id.slice(id.lastIndexOf('.') + 1);
}

/**
 * What Claude showed on the map, in the conversation: the sheet and the parts and calls it lit, and what it said
 * of them. "Show on the map" puts it on the map again, with this chat beside it.
 */
@Component({
  selector: 'app-map-card',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="card" [class.failed]="failed()" [class.agent]="item().agent">
      <span class="mark" [class.run]="!item().result"><app-icon name="sheet" [size]="15" /></span>
      <div class="text">
        @if (note()) {
          <span class="note">{{ note() }}</span>
        }
        <span class="what">
          @if (show()) {
            On the map: <b>{{ sheet() }}</b>
            @if (lit()) {
              — {{ lit() }}
            }
          } @else if (!item().result) {
            Showing you on the map…
          } @else {
            {{ item().result?.text }}
          }
        </span>
        @if (show()) {
          <button
            type="button"
            class="btn small ghost show"
            (click)="showIt()"
            title="Opens the map with this chat beside it"
          >
            Show on the map <app-icon name="chevron-right" [size]="12" [stroke]="2.2" />
          </button>
        }
      </div>
    </div>
  `,
  styles: `
    .card {
      display: flex;
      align-items: flex-start;
      gap: var(--s3);
      padding: var(--s2) var(--s2) var(--s2) var(--s3);
      border: 1px solid var(--border);
      border-left: 2px solid var(--current);
      border-radius: var(--r);
      background: var(--surface);
      font-size: var(--fs-ui);
      line-height: 1.45;
    }
    .card.agent {
      margin-left: var(--s5);
    }
    .card.failed {
      border-left-color: var(--fault);
      color: var(--muted);
    }
    .mark {
      flex: none;
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      border-radius: var(--r-sm);
      background: var(--current-soft);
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
      gap: 2px;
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
    .note + .what,
    .what:first-child {
      padding-top: 1px;
    }
    .what b {
      color: var(--text);
      font-weight: 620;
    }
    .show {
      align-self: flex-start;
      margin: 2px 0 0 -8px;
      gap: 2px;
      color: var(--accent);
    }
    @keyframes pulse {
      50% {
        opacity: 0.45;
      }
    }
  `,
})
export class MapCard {
  readonly item = input.required<ToolItem>();
  readonly projectId = input.required<string>();
  private readonly shows = inject(Shows);
  private readonly router = inject(Router);
  private readonly atHand = inject(ChatAtHand);

  protected readonly show = computed(() => this.item().result?.show ?? null);
  protected readonly failed = computed(() => this.item().result?.ok === false);
  protected readonly sheet = computed(() => sheetName(this.show()?.sheet ?? ''));
  protected readonly note = computed(() => {
    const note = this.show()?.note ?? this.item().input['note'];
    return typeof note === 'string' ? note : '';
  });
  /** The parts and calls lit, by their titles. */
  protected readonly lit = computed(() => {
    const show = this.show();
    if (show === null) return '';
    const title = new Map(show.elements.map((element) => [element.id, element.title]));
    const name = (id: string) => title.get(id) ?? id;
    return [
      ...show.parts.map(name),
      ...show.wires.map(([from, to]) => `${name(from)} → ${name(to)}`),
    ].join(', ');
  });

  protected showIt(): void {
    const show = this.show();
    const projectId = this.projectId();
    if (show === null || projectId === '') return;
    this.atHand.set(projectId, show.chatId);
    this.shows.ask(projectId, show);
    const map = `/p/${projectId}/map`;
    if (this.router.url.split('#')[0] !== map) void this.router.navigate(['/p', projectId, 'map']);
  }
}
