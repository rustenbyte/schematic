import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '../icon';
import { Live } from '../live';
import { Notify, NotifySwitch } from '../notify';
import { SidebarToggle } from '../sidebar-toggle';
import { ThemeSwitch } from '../theme';
import { AppUpdates, ReloadNewest } from '../updates';
import { VoicePicker } from '../voice';

/** The phone's Settings: this device's theme, notifications and voice, the hub's connection and newest version, and the help. */
@Component({
  selector: 'app-settings',
  imports: [RouterLink, Icon, SidebarToggle, ThemeSwitch, NotifySwitch, VoicePicker, ReloadNewest],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      <span class="title pad">Settings</span>
    </header>
    <main class="page">
      <h2 class="section-title">On this device</h2>
      <div class="rows">
        <div class="row setting">
          <span class="name">Theme</span>
          <app-theme-switch [labelled]="true" />
        </div>
        <div class="row setting">
          <span class="name">Notifications</span>
          <app-notify-switch />
          <p class="note">{{ notify.note() }}</p>
          @if (notify.error()) {
            <p class="note error"><app-icon name="x-circle" [size]="14" /> {{ notify.error() }}</p>
          }
        </div>
        <div class="row setting">
          <span class="name">Voice</span>
          <app-voice-picker />
          <p class="note">Reads Claude's answers in voice mode, which a workflow's menu turns on.</p>
        </div>
      </div>

      <h2 class="section-title">Hub</h2>
      <div class="rows">
        <div class="row setting">
          <span class="name">Connection</span>
          <span class="conn" role="status">
            <span class="dot" [class.idle]="live.connected()" [class.waiting]="!live.connected()"></span>
            {{ live.connected() ? 'Connected' : 'Reconnecting…' }}
          </span>
        </div>
        <div class="row setting">
          <span class="name">Version</span>
          <app-reload-newest />
          <p class="note">
            Runs the newest schematic in the hub's folder: the hub rebuilds its web app and restarts where they changed, then the app reloads. What
            you were typing stays.
          </p>
          @if (updates.problem(); as problem) {
            <p class="note problem" [class.error]="problem.failed" role="status">
              <app-icon [name]="problem.failed ? 'alert' : 'info'" [size]="14" /> {{ problem.text }}
            </p>
          }
        </div>
      </div>

      <div class="rows help">
        <a class="row link" routerLink="/skills">
          <app-icon name="sparkle" [size]="16" />
          <span class="grow"><span class="name">Skills</span><span class="meta">What to use when: every skill Claude has</span></span>
          <app-icon name="chevron-right" [size]="14" />
        </a>
        <a class="row link" routerLink="/help">
          <app-icon name="question" [size]="16" />
          <span class="grow"><span class="name">Help</span><span class="meta">How schematic works, and its keys</span></span>
          <app-icon name="chevron-right" [size]="14" />
        </a>
      </div>
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .section-title:first-of-type { margin-top: 0; }
    .section-title { margin-top: var(--s6); }
    /* A setting: its name, its control at the end, and what it means under both. */
    .setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--s1) var(--s3); }
    .name { font-size: var(--fs-md); font-weight: 550; color: var(--text-strong); }
    .note { grid-column: 1 / -1; margin: 0; font-size: var(--fs-sm); color: var(--muted); }
    .note.error { display: flex; align-items: center; gap: var(--s1); padding: 0; color: var(--danger); }
    .note.problem { display: flex; align-items: flex-start; gap: var(--s1); }
    .note.problem app-icon { flex: none; margin-top: 2px; }
    .conn { display: inline-flex; align-items: center; gap: var(--s2); font-size: var(--fs-ui); color: var(--muted); }
    .help { margin-top: var(--s6); }
    .link { color: var(--muted); }
    .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .meta { font-size: var(--fs-sm); color: var(--muted); }
  `,
})
export class SettingsPage {
  protected readonly notify = inject(Notify);
  protected readonly live = inject(Live);
  protected readonly updates = inject(AppUpdates);
}
