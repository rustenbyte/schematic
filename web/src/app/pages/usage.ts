import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type UsageDay } from '../api';
import { limitLabel, tokens, until } from '../format';
import { Layout } from '../layout';
import { Live } from '../live';
import { Workspace } from '../workspace';

/** The subscription's limits, and the tokens of every turn, by day and by project. */
@Component({
  selector: 'app-usage',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      @if (!layout.wide()) {
        <a class="icon-btn" routerLink="/" aria-label="Back">‹</a>
      }
      <span class="title" [style.padding-left.px]="layout.wide() ? 8 : 0">Usage</span>
    </header>
    <main class="page">
      <h3>Subscription limits</h3>
      <div class="card limits">
        @for (limit of limits(); track limit.kind) {
          <div class="limit">
            <div class="label">
              <span>{{ label(limit) }}</span>
              <span class="muted small">{{ limit.percentUsed }}% used{{ limit.resetsAt ? ' · resets in ' + until(limit.resetsAt) : '' }}</span>
            </div>
            <div class="meter big" [class.hot]="limit.percentUsed >= 80"><span [style.width.%]="limit.percentUsed"></span></div>
          </div>
        } @empty {
          <p class="muted small">No reading yet: limits show after a chat's first answer.</p>
        }
      </div>

      <h3>Tokens per day</h3>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      <div class="card table-wrap">
        <table>
          <thead>
            <tr><th>Day</th><th>Project</th><th class="num">Turns</th><th class="num">Output</th><th class="num">Input</th><th class="num">Cache read</th></tr>
          </thead>
          <tbody>
            @for (row of rows(); track row.day + row.projectPath) {
              <tr [class.first]="row.first">
                <td>{{ row.first ? row.day : '' }}</td>
                <td class="ellipsis">{{ project(row.projectPath) }}</td>
                <td class="num">{{ row.turns }}</td>
                <td class="num">{{ tokens(row.outputTokens) }}</td>
                <td class="num">{{ tokens(row.inputTokens + row.cacheCreationTokens) }}</td>
                <td class="num">{{ tokens(row.cacheReadTokens) }}</td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="muted">No turns in the last {{ days }} days.</td></tr>
            }
          </tbody>
        </table>
      </div>
      <p class="small muted">Counted from the turns of chats in this interface. Sessions you run in a terminal are not included.</p>
    </main>
  `,
  styles: `
    h3 { margin: 18px 4px 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .limits { padding: 12px 14px; display: flex; flex-direction: column; gap: 14px; }
    .label { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
    .meter.big { height: 8px; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th, td { padding: 7px 12px; text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-weight: 500; border-bottom: 1px solid var(--border); }
    tr.first td { border-top: 1px solid var(--border); }
    tbody tr:first-child td { border-top: 0; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  `,
})
export class UsagePage implements OnInit {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  protected readonly days = 14;
  private readonly usage = signal<UsageDay[]>([]);
  protected readonly error = signal('');
  protected readonly label = limitLabel;
  protected readonly until = until;
  protected readonly tokens = tokens;
  protected readonly limits = computed(() => this.live.limits()?.rateLimits ?? []);
  protected readonly rows = computed(() =>
    [...this.usage()]
      .sort((a, b) => b.day.localeCompare(a.day) || b.outputTokens - a.outputTokens)
      .map((row, index, all) => ({ ...row, first: index === 0 || all[index - 1]?.day !== row.day })),
  );

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const { limits, days } = await this.api.usage(this.days);
      if (limits !== null && this.live.limits() === null) this.live.limits.set(limits);
      this.usage.set(days);
    } catch (error) {
      this.error.set((error as Error).message);
    }
  }

  protected project(path: string): string {
    return this.workspace.projects().find((project) => project.path === path)?.name ?? path.split('/').pop() ?? path;
  }
}
