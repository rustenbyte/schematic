import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { AppRun } from '../api';
import { serverState } from './model';

/** The time of a problem, as a clock reads it. */
export function clock(at: number): string {
  return new Date(at).toTimeString().slice(0, 8);
}

/**
 * What the app says, in the dock: what went wrong lately (console errors in its page, requests its server failed),
 * and each server's own output. Claude reads the same with app_view.
 */
@Component({
  selector: 'app-app-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (run(); as r) {
      <h3>What went wrong lately</h3>
      @if (problems().length) {
        <ul class="problems">
          @for (problem of problems(); track $index) {
            <li>
              <span class="when tabular">{{ clock(problem.at) }}</span>
              <span class="kind">{{ problem.kind === 'console' ? 'Console' : 'Request' }}</span>
              <span class="text">{{ problem.text }}</span>
            </li>
          }
        </ul>
      } @else {
        <p class="faint small">Nothing: no console errors, no failed requests.</p>
      }
      @for (server of r.servers; track server.name) {
        <h3>
          {{ server.name }}
          <span class="state" [class.fault]="server.state === 'exited' && server.code !== 0">{{ serverState(server) }}</span>
        </h3>
        @if (server.output.length) {
          <pre>{{ server.output.join('\n') }}</pre>
        } @else {
          <p class="faint small">No output yet.</p>
        }
      }
    } @else {
      <p class="faint small">The app is not running: its output shows here once it starts.</p>
    }
  `,
  styles: `
    :host { display: block; padding: var(--s3); font-size: var(--fs-ui); line-height: 1.5; overflow: auto; }
    h3 { display: flex; align-items: baseline; gap: var(--s2); margin: var(--s3) 0 4px; color: var(--muted); font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    h3:first-child { margin-top: 0; }
    .state { text-transform: none; letter-spacing: 0; font-weight: 500; }
    .state.fault { color: var(--fault); }
    .problems { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-sm); }
    .problems li { display: grid; grid-template-columns: max-content max-content 1fr; gap: var(--s2); }
    .when, .kind { color: var(--muted); }
    .text { overflow-wrap: anywhere; font-family: var(--mono, ui-monospace, monospace); }
    pre { margin: 0; padding: var(--s2); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--code-bg); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 50vh; overflow: auto; }
  `,
})
export class AppLog {
  readonly run = input.required<AppRun | null>();
  protected readonly clock = clock;
  protected readonly serverState = serverState;
  /** The newest first. */
  protected readonly problems = computed(() => [...(this.run()?.problems ?? [])].reverse());
}
