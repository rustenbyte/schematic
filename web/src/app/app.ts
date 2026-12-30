import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Api } from './api';
import { ContextMenuHost } from './context-menu';
import { Desktop } from './files/desktop';
import { isHelpKey, isTyping } from './keys';
import { Layout } from './layout';
import { Live } from './live';
import { Notify } from './notify';
import { NewProject } from './new-project';
import { isSection, PhoneTabs } from './phone-tabs';
import { Presence } from './presence';
import { Sidebar } from './sidebar';
import { Speech } from './speech';
import { Theme } from './theme';
import { AppUpdates } from './updates';
import { BranchPicker } from './workbench/branch-picker';
import { ProjectBranches } from './workbench/branches';
import { Workspace } from './workspace';

/** On a wide screen the workspace: the sidebar beside the page. On a phone, the page alone, and on its sections the tab bar. */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, Sidebar, ContextMenuHost, PhoneTabs, BranchPicker, NewProject],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <div class="shell" [class.wide]="layout.wide()" [class.folded]="layout.folded() || layout.full() !== null" [class.tabbed]="tabbed()">
      @if (layout.wide()) {
        <app-sidebar />
      }
      <main class="main"><router-outlet /></main>
      @if (tabbed()) {
        <app-phone-tabs />
      }
    </div>
    <app-context-menu />
    @if (branches.picking(); as picking) {
      <app-branch-picker [projectId]="picking.projectId" [app]="picking.app ?? null" (closed)="branches.picking.set(null)" />
    }
    @if (workspace.addingProject()) {
      <app-new-project (closed)="workspace.addingProject.set(false)" />
    }
    @if (updates.ready() && !layout.bare()) {
      <div class="update" [class.wide]="layout.wide()" role="status">
        <span>schematic was updated.</span>
        <button type="button" class="btn small" (click)="updates.reload()">Reload</button>
      </div>
    }
  `,
  styles: `
    .shell { height: 100dvh; }
    .shell.wide { display: grid; grid-template-columns: 272px minmax(0, 1fr); }
    .shell.wide.folded { grid-template-columns: minmax(0, 1fr); }
    .shell.folded app-sidebar { display: none; }
    .main { height: 100dvh; overflow-y: auto; min-width: 0; }
    /* A phone's section: the page over the tab bar. */
    .shell.tabbed { display: flex; flex-direction: column; }
    .shell.tabbed .main { flex: 1; height: auto; min-height: 0; }
    /* A new version, offered: at the top on a phone, clear of the composer; over the sidebar's foot on a wide screen. */
    .update { position: fixed; z-index: 40; top: calc(env(safe-area-inset-top) + 8px); left: 50%; translate: -50% 0; display: flex; align-items: center; gap: var(--s3); max-width: calc(100vw - 24px); padding: 6px 6px 6px var(--s3); border: 1px solid var(--border-strong); border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-sm); color: var(--text); font-size: var(--fs-ui); white-space: nowrap; }
    .update.wide { top: auto; bottom: var(--s3); left: var(--s3); translate: none; width: calc(272px - 2 * var(--s3)); justify-content: space-between; }
  `,
})
export class App implements OnInit {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  protected readonly layout = inject(Layout);
  /** Keeps the browser's bar in step with a pinned theme. */
  private readonly theme = inject(Theme);
  private readonly notify = inject(Notify);
  private readonly presence = inject(Presence);
  private readonly router = inject(Router);
  private readonly speech = inject(Speech);
  private readonly desktop = inject(Desktop);
  protected readonly updates = inject(AppUpdates);
  protected readonly branches = inject(ProjectBranches);
  protected readonly workspace = inject(Workspace);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  /** On a phone, the sections (Workflows, Projects, Usage, Settings) have the tab bar; what stacks on them has a Back. */
  protected readonly tabbed = computed(() => !this.layout.wide() && isSection(this.url()));

  ngOnInit(): void {
    this.live.open(null);
    this.presence.start();
    this.updates.start();
    void this.notify.sync();
    this.api.me().then(
      (me) => {
        if (me.limits !== null && this.live.limits() === null) this.live.limits.set(me.limits);
        this.speech.offered.set(me.speech === true);
        this.desktop.manager.set(me.fileManager ?? null);
      },
      () => undefined,
    );
  }

  /** `?` opens the help at its keys, and `[` folds the sidebar away or back (in full screen there is none), from anywhere but a text field. */
  protected onKey(event: KeyboardEvent): void {
    if (event.key === '[' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented && !isTyping(event.target) && this.layout.wide()) {
      event.preventDefault();
      if (this.layout.full() === null) this.layout.fold();
      return;
    }
    if (!isHelpKey(event)) return;
    event.preventDefault();
    void this.router.navigate(['/help'], { fragment: 'keys' });
  }
}
