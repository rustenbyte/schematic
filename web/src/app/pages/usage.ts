import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type UsageDay } from '../api';
import { limitLabel, tokens, until } from '../format';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Workspace } from '../workspace';
import { SidebarToggle } from '../sidebar-toggle';

/** The subscription's limits, and the tokens of every turn, by day and by project. */
@Component({
  selector: 'app-usage',
  imports: [RouterLink, Icon, SidebarToggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (!layout.wide()) {
        <a class="icon-btn" routerLink="/" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
      }
      <span class="title" [class.pad]="layout.wide()">Usage</span>
    </header>
    <main class="page">
      <h2 class="section-title">Subscription limits</h2>
      <div class="limits">
        @for (limit of limits(); track limit.kind) {
          <div class="card limit" [class.hot]="limit.percentUsed >= 80">
            <div class="label">{{ label(limit) }}</div>
            <div class="big"><span class="pct">{{ limit.percentUsed }}</span><span class="unit">% used</span></div>
            <div class="meter big-meter" [class.hot]="limit.percentUsed >= 80" role="meter" [attr.aria-valuenow]="limit.percentUsed" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="label(limit)">
              <span [style.width.%]="limit.percentUsed"></span>
            </div>
            <div class="reset">{{ limit.resetsAt ? 'Resets in ' + until(limit.resetsAt) : 'No reset time yet' }}</div>
          </div>
        } @empty {
          <div class="card empty-state slim">
            <span class="glyph"><app-icon name="gauge" [size]="20" /></span>
            <h2>No reading yet</h2>
            <p>Limits show after a chat's first answer.</p>
          </div>
        }
      </div>

      <h2 class="section-title">Tokens per day <span class="n">last {{ days }} days</span></h2>
      @if (error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
      }
      <div class="card table-wrap">
        <table>
          <thead>
            <tr><th>Day</th><th>Project</th><th class="num">Turns</th><th class="num">Output</th><th class="num">Input</th><th class="num">Cache read</th></tr>
          </thead>
          <tbody>
            @for (row of rows(); track row.day + row.projectPath) {
              <tr [class.first]="row.first">
                <td class="day">{{ row.first ? row.day : '' }}</td>
                <td class="ellipsis proj">{{ project(row.projectPath) }}</td>
                <td class="num">{{ row.turns }}</td>
                <td class="num strong">{{ tokens(row.outputTokens) }}</td>
                <td class="num">{{ tokens(row.inputTokens + row.cacheCreationTokens) }}</td>
                <td class="num">{{ tokens(row.cacheReadTokens) }}</td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="none">No turns in the last {{ days }} days.</td></tr>
            }
          </tbody>
        </table>
      </div>
      <p class="foot"><app-icon name="info" [size]="13" /> Counted from the turns of chats in this interface. Sessions you run in a terminal are not included.</p>
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .limits { display: grid; gap: var(--s3); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .limit { padding: var(--s4) var(--s5); display: flex; flex-direction: column; gap: var(--s2); }
    .label { font-size: var(--fs-ui); font-weight: 500; color: var(--muted); }
    .big { display: flex; align-items: baseline; gap: 4px; }
    .pct { font-size: 32px; line-height: 1.1; font-weight: 650; letter-spacing: -0.02em; color: var(--text-strong); font-variant-numeric: tabular-nums; }
    .hot .pct { color: var(--waiting); }
    .unit { font-size: var(--fs-ui); color: var(--muted); }
    .big-meter { height: 8px; }
    .reset { font-size: var(--fs-sm); color: var(--faint); font-variant-numeric: tabular-nums; }
    .slim { grid-column: 1 / -1; padding: var(--s6); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-ui); }
    th, td { padding: 9px var(--s4); text-align: left; white-space: nowrap; }
    th { position: sticky; top: 0; background: var(--surface-2); color: var(--muted); font-size: var(--fs-xs); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; border-bottom: 1px solid var(--border); }
    tbody tr { transition: background-color var(--t-fast) var(--ease); }
    tbody tr:hover { background: var(--surface-2); }
    tr.first td { border-top: 1px solid var(--border); }
    tbody tr:first-child td { border-top: 0; }
    .day { color: var(--text-strong); font-weight: 500; font-variant-numeric: tabular-nums; }
    .proj { max-width: 260px; color: var(--text); }
    .num { text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); }
    .num.strong { color: var(--text-strong); font-weight: 500; }
    .none { color: var(--faint); text-align: center; padding: var(--s6); }
    .foot { display: flex; align-items: center; gap: 6px; margin: var(--s3) var(--s1) 0; font-size: var(--fs-sm); color: var(--faint); }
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
