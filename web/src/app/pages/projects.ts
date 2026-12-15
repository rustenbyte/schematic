import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ago, asksYou, needsYou, plain, STATUS_LABEL, waitsFor } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Limits } from '../limits';
import { Notify, NotifySwitch } from '../notify';
import { VoicePicker } from '../voice';
import { ThemeSwitch } from '../theme';
import { Workspace } from '../workspace';
import { SidebarToggle } from '../sidebar-toggle';

/** Home: what needs you, the latest workflows anywhere, and every project. */
@Component({
  selector: 'app-projects',
  imports: [RouterLink, Limits, Icon, ThemeSwitch, NotifySwitch, VoicePicker, SidebarToggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (layout.wide()) {
        <span class="title pad">Overview</span>
      } @else {
        <span class="brand"><span class="mark"><app-icon name="logo" [size]="24" [stroke]="1.4" /></span> <span class="title">schematic</span></span>
        <app-limits />
      }
    </header>
    <main class="page">
      @if (workspace.error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ workspace.error() }}</p>
      }
      @if (waiting().length) {
        <h2 class="section-title"><app-icon name="alert" [size]="13" /> Needs you <span class="n">{{ waiting().length }}</span></h2>
        <div class="list">
          @for (chat of waiting(); track chat.id) {
            <a class="card row attention" [routerLink]="['/c', chat.id]">
              <span class="dot waiting"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="meta"><span class="ellipsis">{{ projectName(chat.projectId) }} · {{ waitsFor(chat) }}</span></span>
              </span>
              <span class="go">Answer <app-icon name="chevron-right" [size]="14" /></span>
            </a>
          }
        </div>
      }
      @if (recent().length) {
        <h2 class="section-title">Recent workflows</h2>
        <div class="rows">
          @for (chat of recent(); track chat.id) {
            <a class="row" [routerLink]="['/c', chat.id]">
              <span class="dot" [class]="chat.status" [class.waiting]="asksYou(chat)"></span>
              <span class="grow">
                <span class="name ellipsis">{{ chat.title }}</span>
                <span class="meta"><span class="proj ellipsis">{{ projectName(chat.projectId) }}</span><span class="ellipsis">{{ plain(chat.lastText) || 'Nothing said yet' }}</span></span>
              </span>
              <span class="side">
                <span class="state" [class]="chat.status">{{ label[chat.status] }}</span>
                <span class="when">{{ ago(chat.updatedAt) }}</span>
              </span>
            </a>
          }
        </div>
      }
      <div class="projects-head">
        <h2 class="section-title">Projects <span class="n">{{ workspace.projects().length }}</span></h2>
        <div class="search-box">
          <app-icon name="search" [size]="14" />
          <input type="search" placeholder="Find a project" aria-label="Find a project" [value]="query()" (input)="query.set($any($event.target).value)" />
        </div>
      </div>
      <div class="grid">
        @for (project of projects(); track project.id) {
          <a class="card row project" [routerLink]="['/p', project.id]">
            <span class="folder"><app-icon name="folder" [size]="16" /></span>
            <span class="grow">
              <span class="name ellipsis">{{ project.name }}</span>
              <span class="meta">
                <app-icon name="branch" [size]="11" />
                <span class="ellipsis">{{ project.branch ?? 'no branch' }}</span>
              </span>
            </span>
            <span class="pstats">
              @if (project.waiting) {
                <span class="badge waiting">{{ project.waiting }} waiting</span>
              } @else if (project.running) {
                <span class="badge accent">{{ project.running }} running</span>
              }
              @if (project.chats) {
                <span class="chats">{{ project.chats }} {{ project.chats === 1 ? 'workflow' : 'workflows' }}</span>
              }
            </span>
          </a>
        } @empty {
          @if (workspace.ready()) {
            <div class="empty-state wide-empty">
              <span class="glyph"><app-icon name="folder" [size]="20" /></span>
              @if (query()) {
                <h2>No project matches “{{ query() }}”</h2>
              } @else {
                <h2>No projects yet</h2>
                <p>Add folders under <code>roots</code> or <code>pinned</code> in the hub's <code>config.json</code>.</p>
              }
            </div>
          }
        }
      </div>
      @if (!layout.wide()) {
        <div class="settings">
          <div class="setting">
            <h2 class="section-title">Theme</h2>
            <app-theme-switch [labelled]="true" />
          </div>
          <div class="setting">
            <h2 class="section-title">Notifications</h2>
            <app-notify-switch />
          </div>
          <p class="note">{{ notify.note() }}</p>
          <div class="setting">
            <h2 class="section-title">Voice</h2>
            <app-voice-picker />
          </div>
          <p class="note">Reads Claude's answers in voice mode, which a workflow's menu turns on.</p>
          @if (notify.error()) {
            <p class="error"><app-icon name="x-circle" [size]="15" /> {{ notify.error() }}</p>
          }
          <a class="card row help" routerLink="/help">
            <app-icon name="question" [size]="16" />
            <span class="grow"><span class="name">Help</span><span class="meta">How schematic works</span></span>
            <app-icon name="chevron-right" [size]="14" />
          </a>
        </div>
      }
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    /* schematic's mark: the chip, and its name set wide and heavy. */
    .brand { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding-left: var(--s1); color: var(--text-strong); }
    .mark { display: inline-flex; flex: none; }
    .brand .title { font-weight: 760; font-stretch: expanded; letter-spacing: -0.015em; }
    .section-title app-icon { color: var(--waiting); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-sm); color: var(--muted); }
    .meta > .ellipsis { min-width: 0; }
    .proj { flex: none; max-width: 40%; padding: 0 6px; border-radius: 4px; background: var(--surface-2); color: var(--muted); font-size: var(--fs-xs); font-weight: 500; line-height: 18px; }
    .side { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; font-size: var(--fs-sm); }
    .state { color: var(--muted); }
    .state.busy, .state.starting { color: var(--accent); }
    .state.waiting { color: var(--waiting); }
    .state.idle { color: var(--idle); }
    .when { color: var(--faint); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
    .go { display: inline-flex; align-items: center; gap: 2px; flex: none; font-size: var(--fs-ui); font-weight: 500; color: var(--waiting); }
    .projects-head { display: flex; align-items: center; gap: var(--s3); margin: var(--s8) 0 var(--s3); }
    .projects-head:first-child { margin-top: 0; }
    .projects-head .section-title { margin: 0; flex: 1; }
    .projects-head .search-box { width: 240px; }
    @media (max-width: 640px) { .projects-head { flex-wrap: wrap; } .projects-head .search-box { width: 100%; } }
    .grid { display: grid; gap: var(--s2); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .project { padding: var(--s3); }
    .folder { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 34px; height: 34px; border-radius: var(--r); background: var(--surface-2); border: 1px solid var(--border); color: var(--muted); transition: color var(--t-fast) var(--ease); }
    .project:hover .folder { color: var(--accent); }
    .pstats { display: flex; flex-direction: column; align-items: flex-end; gap: var(--s1); flex: none; }
    .chats { font-size: var(--fs-xs); color: var(--faint); }
    .wide-empty { grid-column: 1 / -1; }
    .settings { display: flex; flex-direction: column; gap: var(--s3); margin-top: var(--s8); }
    .setting { display: flex; align-items: center; justify-content: space-between; gap: var(--s3); }
    .setting .section-title { margin: 0; }
    .note { margin: calc(-1 * var(--s1)) 0 0; color: var(--faint); font-size: var(--fs-sm); }
    .settings .error { padding: 0; font-size: var(--fs-sm); }
    .help { padding: var(--s3); color: var(--muted); }
    .help .name { font-size: var(--fs-ui); }
  `,
})
export class ProjectsPage {
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  protected readonly notify = inject(Notify);
  protected readonly query = signal('');
  protected readonly ago = ago;
  protected readonly plain = plain;
  protected readonly asksYou = asksYou;
  protected readonly waitsFor = waitsFor;
  protected readonly label = STATUS_LABEL;

  protected readonly waiting = computed(() => this.workspace.chats().filter(needsYou));
  protected readonly recent = computed(() => this.workspace.chats().slice(0, 6));
  protected readonly projects = computed(() => {
    const words = this.query().toLowerCase().split(/\s+/).filter(Boolean);
    return this.workspace.summaries().filter((project) => words.every((word) => project.name.toLowerCase().includes(word)));
  });

  constructor() {
    document.title = 'schematic';
    void this.workspace.refresh();
  }

  protected projectName(id: string): string {
    return this.workspace.project(id)?.name ?? '';
  }
}
