import { ChangeDetectionStrategy, Component, computed, effect, inject, Injectable, input, output, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, type Chat } from '../api';
import { asksYou, STATUS_LABEL } from '../format';
import { Icon, type IconName } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Workspace } from '../workspace';

/**
 * What the middle of the workbench can show. A workflow (a chat with its own worktree, branch and app) has its chat,
 * its app, the schema, its files and GitHub; a project has its workflows, and its own schema, files and GitHub.
 */
export type ViewId = 'chat' | 'app' | 'map' | 'files' | 'github' | 'workflows';

export type View = { id: ViewId; label: string; icon: IconName; link: string[]; key: number };

/** Each view's part of the address, after `/c/:chatId` or `/p/:projectId`: none for the chat and the workflows. */
const SEGMENT: Record<ViewId, string> = { chat: '', workflows: '', app: 'app', map: 'schema', files: 'files', github: 'github' };

/** The views of a workflow, or of a project when `chatId` is null, in their order: ⌥1 and on take them by place. */
export function views(projectId: string, chatId: string | null, github: boolean): View[] {
  const ids: ViewId[] = chatId === null ? ['workflows', 'map', 'files', 'github'] : ['chat', 'app', 'map', 'files', 'github'];
  const base = chatId === null ? ['/p', projectId] : ['/c', chatId];
  return ids
    .filter((id) => id !== 'github' || github)
    .map((id, index) => ({ id, label: LABEL[id], icon: ICON[id], link: SEGMENT[id] === '' ? base : [...base, SEGMENT[id]], key: index + 1 }));
}

const LABEL: Record<ViewId, string> = { chat: 'Chat', workflows: 'Workflows', app: 'App', map: 'Schema', files: 'Files', github: 'GitHub' };
const ICON: Record<ViewId, IconName> = { chat: 'chat', workflows: 'chat', app: 'monitor', map: 'sheet', files: 'code', github: 'board' };

/** Where a workflow keeps the view it had open last. */
export function viewKey(chatId: string): string {
  return `ci.view.${chatId}`;
}

/** The address of a workflow at the view it had open last; its chat the first time. */
export function workflowLink(chatId: string): string[] {
  const kept = localStorage.getItem(viewKey(chatId)) ?? '';
  return ['app', 'schema', 'files', 'github'].includes(kept) ? ['/c', chatId, kept] : ['/c', chatId];
}

/** Keeps the view a workflow has open, for the next time it is opened. */
export function keepView(chatId: string, view: ViewId): void {
  localStorage.setItem(viewKey(chatId), SEGMENT[view]);
}

/** Which of a workflow's views Claude showed something on since the person last had it open: those get a dot. */
@Injectable({ providedIn: 'root' })
export class Unseen {
  private readonly live = inject(Live);
  private readonly seen = signal<ReadonlyMap<string, number>>(new Map());

  /** The person has the view open: what Claude showed there is seen. */
  mark(chatId: string, view: ViewId): void {
    this.seen.update((seen) => new Map(seen).set(`${chatId} ${view}`, Date.now()));
  }

  has(chatId: string, view: ViewId): boolean {
    const at = this.live.lastShows().get(`${chatId} ${view}`);
    return at !== undefined && at > (this.seen().get(`${chatId} ${view}`) ?? 0);
  }
}

/** The views of the workflow or project open, in its top bar: one is in the middle, ⌥1 and on switch. */
@Component({
  selector: 'app-views',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <nav class="seg" [class.wide]="layout.wide()" aria-label="Views">
      @for (view of list(); track view.id) {
        <a
          [routerLink]="view.link"
          [class.on]="view.id === current()"
          [attr.aria-current]="view.id === current() ? 'page' : null"
          [title]="layout.desktop() ? view.label + ' (⌥' + view.key + ')' : view.label"
          (click)="view.id === current() && again.emit()"
        >
          <app-icon [name]="view.icon" [size]="14" /> {{ view.label }}
          @if (chatId() !== null && view.id !== current() && unseen.has(chatId()!, view.id)) {
            <span class="unseen" role="img" aria-label="Claude showed you something here" title="Claude showed you something here"></span>
          }
        </a>
      }
    </nav>
  `,
  styles: `
    :host { display: contents; }
    .seg { flex: none; }
    .unseen { width: 6px; height: 6px; margin-left: -2px; border-radius: 50%; background: var(--accent); }
  `,
})
export class ViewsBar {
  protected readonly layout = inject(Layout);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  private readonly live = inject(Live);
  protected readonly unseen = inject(Unseen);
  readonly projectId = input.required<string>();
  /** The workflow's chat; null for the project's own views. */
  readonly chatId = input<string | null>(null);
  readonly current = input.required<ViewId>();
  /** The view open was chosen again: on a phone, back to it from a tab beside it. */
  readonly again = output<void>();

  protected readonly list = computed(() => views(this.projectId(), this.chatId(), Boolean(this.workspace.project(this.projectId())?.github)));

  constructor() {
    // The view open is seen, also as Claude shows something more on it; a workflow opens at it next time.
    effect(() => {
      this.live.lastShows();
      const chatId = this.chatId();
      const current = this.current();
      if (chatId === null) return;
      untracked(() => {
        this.unseen.mark(chatId, current);
        keepView(chatId, current);
      });
    });
  }

  /** ⌥1 and on, also while writing: the views by their place. A Mac types a character for them, so it goes by the key. */
  protected onKey(event: KeyboardEvent): void {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.defaultPrevented) return;
    const place = /^Digit([1-9])$/.exec(event.code);
    const view = place === null ? undefined : this.list()[Number(place[1]) - 1];
    if (view === undefined) return;
    event.preventDefault();
    void this.router.navigate(view.link);
  }
}

/** Which workflow's title is being changed, from its top bar or its chat's menu. */
@Injectable({ providedIn: 'root' })
export class TitleEdit {
  readonly editing = signal<string | null>(null);

  start(chatId: string): void {
    this.editing.set(chatId);
    setTimeout(() => (document.querySelector('input.scope-rename') as HTMLInputElement | null)?.select());
  }
}

/** What the workbench is of, first in its top bar: a workflow (its title, state, project and branch), or a project. */
@Component({
  selector: 'app-scope-title',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (chat(); as c) {
      @if (edit.editing() === c.id) {
        <input
          class="scope-rename"
          #rename
          [value]="c.title"
          (keydown.enter)="save(c.id, rename.value)"
          (keydown.escape)="edit.editing.set(null); $event.stopPropagation()"
          (blur)="edit.editing.set(null)"
          aria-label="Title"
        />
      } @else {
        <button type="button" class="name ellipsis" (click)="edit.start(c.id)" title="Rename">{{ c.title || 'New workflow' }}</button>
      }
      <span class="sub">
        <span class="status" [class.attention]="asksYou(c)">
          <span class="dot" [class]="c.status" [class.waiting]="asksYou(c)"></span>
          {{ c.asks.length > 0 ? 'Needs your answer' : c.review ? 'Work to accept' : status[c.status] }}
        </span>
        @if (layout.wide()) {
          @if (project(); as p) {
            <span class="sep" aria-hidden="true">/</span>
            <span class="ellipsis">{{ p.name }}</span>
          }
          @if (c.branch) {
            <span class="sep" aria-hidden="true">/</span>
            <span class="branch ellipsis" [title]="onto(c) ? c.branch + ' builds on ' + onto(c) : c.branch">
              <app-icon name="branch" [size]="12" /> {{ c.branch }}
              @if (onto(c); as base) {
                <span class="onto" aria-label="builds on">→</span> {{ base }}
              }
            </span>
          }
        }
      </span>
    } @else if (project(); as p) {
      <span class="name ellipsis">{{ p.name }}</span>
      @if (p.branch) {
        <span class="sub"><span class="branch ellipsis"><app-icon name="branch" [size]="12" /> {{ p.branch }}</span></span>
      }
    } @else {
      <span class="name">…</span>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; justify-content: center; min-width: 0; max-width: 360px; padding-left: var(--s2); }
    .name { border: 0; background: none; padding: 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-strong); text-align: left; max-width: 100%; border-radius: var(--r-sm); }
    button.name:hover { color: var(--accent); }
    .scope-rename { font-size: var(--fs-md); font-weight: 600; height: 24px; padding: 0 6px; margin-left: -7px; border: 1px solid var(--accent); border-radius: var(--r-sm); background: var(--surface); box-shadow: 0 0 0 1px var(--accent); outline: none; }
    .sub { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); white-space: nowrap; }
    .status { display: inline-flex; align-items: center; gap: 6px; flex: none; }
    .status.attention { color: var(--waiting); font-weight: 500; }
    .dot { width: 6px; height: 6px; }
    .sep { color: var(--faint); }
    .branch { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
    .onto { color: var(--faint); }
  `,
})
export class ScopeTitle {
  protected readonly layout = inject(Layout);
  private readonly workspace = inject(Workspace);
  private readonly api = inject(Api);
  protected readonly edit = inject(TitleEdit);
  protected readonly status = STATUS_LABEL;
  protected readonly asksYou = asksYou;
  /** The branch a workflow builds on, once it chose one: shown after its own. */
  protected readonly onto = (chat: Chat): string | null => (chat.baseChosen ? chat.base : null);
  readonly projectId = input.required<string>();
  readonly chatId = input<string | null>(null);

  protected readonly chat = computed(() => {
    const id = this.chatId();
    return id === null ? null : (this.workspace.chat(id) ?? null);
  });
  protected readonly project = computed(() => this.workspace.project(this.projectId()) ?? null);

  protected async save(chatId: string, title: string): Promise<void> {
    this.edit.editing.set(null);
    if (title.trim() && title !== this.chat()?.title) await this.api.rename(chatId, title.trim()).catch(() => undefined);
  }
}
