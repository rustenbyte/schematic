import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, type RateLimit, type UsageReport } from '../api';
import { hours, limitLabel, modelName, tokens, until } from '../format';
import { Icon } from '../icon';
import { Live } from '../live';
import { SidebarToggle } from '../sidebar-toggle';
import { Workspace } from '../workspace';
import { shortDate, UsageChart } from './usage-chart';
import { columnsOf, type Measure, MEASURES, pace, percent, said, sharesOf, tilesOf } from './usage-model';
import { UsageWeek } from './usage-week';

/** The subscription's limits, and what the turns of the last days add up to: by day, model, project, workflow and hour. */
@Component({
  selector: 'app-usage',
  imports: [Icon, RouterLink, SidebarToggle, UsageChart, UsageWeek],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      <span class="title pad">Usage</span>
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
            @if (paceOf(limit); as line) {
              <div class="reset">{{ line }}</div>
            }
          </div>
        } @empty {
          <div class="card empty-state slim">
            <span class="glyph"><app-icon name="gauge" [size]="20" /></span>
            <h2>No reading yet</h2>
            <p>Limits show after a chat's first answer.</p>
          </div>
        }
      </div>

      <div class="filters">
        <div class="seg" role="group" aria-label="Days">
          @for (range of ranges; track range) {
            <button type="button" [class.on]="days() === range" [attr.aria-pressed]="days() === range" (click)="show(range, project())">{{ range }} days</button>
          }
        </div>
        <select class="input" aria-label="Project" [value]="project() ?? ''" (change)="show(days(), $any($event.target).value || null)">
          <option value="">All projects</option>
          @for (path of projects(); track path) {
            <option [value]="path" [selected]="path === project()">{{ projectName(path) }}</option>
          }
        </select>
        <div class="seg measure" role="group" aria-label="Count">
          @for (one of measures; track one.id) {
            <button type="button" [class.on]="measure() === one.id" [attr.aria-pressed]="measure() === one.id" (click)="measure.set(one.id)">{{ one.label }}</button>
          }
        </div>
      </div>
      @if (error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
      }

      @if (report(); as all) {
        <div class="report" [class.loading]="loading()">
          <div class="card tiles">
            @for (tile of tiles(); track tile.label) {
              <div class="tile">
                <div class="label">{{ tile.label }}</div>
                <div class="value">{{ tile.value }}</div>
                <div class="note">{{ tile.note }}</div>
              </div>
            }
          </div>

          @if (all.days.length === 0) {
            <div class="card empty-state slim gap">
              <span class="glyph"><app-icon name="gauge" [size]="20" /></span>
              <h2>No turns in the last {{ all.dates.length }} days</h2>
              <p>Send a message in a workflow, and it counts here.</p>
            </div>
          } @else {
            <h2 class="section-title">{{ measureName() }} per day</h2>
            <div class="card pad"><app-usage-chart [columns]="columns()" [measure]="measure()" /></div>

            <div class="pair" [class.single]="project() !== null">
              <section>
                <h2 class="section-title">Models</h2>
                <ul class="card shares">
                  @for (one of models(); track one.key) {
                    <li>
                      <span class="what"><i class="swatch" [attr.data-family]="one.family"></i><span class="ellipsis">{{ one.label }}</span></span>
                      <span class="amount">{{ said(measure(), one.value) }}</span><span class="share">{{ percent(one.share, 1) }}</span>
                      <span class="bar"><span [attr.data-family]="one.family" [style.width.%]="one.share * 100"></span></span>
                    </li>
                  }
                </ul>
              </section>
              @if (project() === null) {
                <section>
                  <h2 class="section-title">Projects</h2>
                  <ul class="card shares">
                    @for (one of byProject(); track one.key) {
                      <li>
                        <span class="what ellipsis">{{ one.label }}</span>
                        <span class="amount">{{ said(measure(), one.value) }}</span><span class="share">{{ percent(one.share, 1) }}</span>
                        <span class="bar"><span [style.width.%]="one.share * 100"></span></span>
                      </li>
                    }
                  </ul>
                </section>
              }
            </div>

            <h2 class="section-title">Workflows that took the most</h2>
            <div class="card table-wrap">
              <table class="flows">
                <thead>
                  <tr><th>Workflow</th><th class="num">Output</th><th class="num">Turns</th><th class="num">Time</th></tr>
                </thead>
                <tbody>
                  @for (flow of workflows(); track flow.id) {
                    <tr>
                      <td class="flow">
                        <a class="ellipsis" [routerLink]="['/c', flow.id]">{{ flow.title }}</a>
                        @if (project() === null) {
                          <span class="ellipsis of">{{ projectName(flow.projectPath) }}</span>
                        }
                      </td>
                      <td class="num" [class.strong]="measure() === 'outputTokens'">{{ tokens(flow.outputTokens) }}</td>
                      <td class="num" [class.strong]="measure() === 'turns'">{{ flow.turns }}</td>
                      <td class="num" [class.strong]="measure() === 'durationMs'">{{ hours(flow.durationMs) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>

            <h2 class="section-title">When turns start</h2>
            <div class="card pad"><app-usage-week [hours]="all.hours" [measure]="measure()" /></div>

            <details class="card numbers">
              <summary>Every day in numbers</summary>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr><th>Day</th><th>Project</th><th>Model</th><th class="num">Turns</th><th class="num">Time</th><th class="num">Output</th><th class="num">Input</th><th class="num">Cache read</th></tr>
                  </thead>
                  <tbody>
                    @for (row of rows(); track row.day + row.projectPath + row.model) {
                      <tr [class.first]="row.first">
                        <td class="day">{{ row.first ? shortDate(row.day) : '' }}</td>
                        <td class="ellipsis proj">{{ projectName(row.projectPath) }}</td>
                        <td>{{ modelName(row.model) }}</td>
                        <td class="num">{{ row.turns }}</td>
                        <td class="num">{{ hours(row.durationMs) }}</td>
                        <td class="num strong">{{ tokens(row.outputTokens) }}</td>
                        <td class="num">{{ tokens(row.inputTokens + row.cacheCreationTokens) }}</td>
                        <td class="num">{{ tokens(row.cacheReadTokens) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </details>
          }
          <p class="foot">
            Counted from the turns of workflows in this app; sessions you run in a terminal are not included. Claude's time leaves out what a turn
            waited for your answer to a question, a plan or a permission. Subagents count in the tokens, not in turns or time.
          </p>
        </div>
      }
    </main>
  `,
  styles: `
    .title.pad { padding-left: var(--s2); }
    .limits { display: grid; gap: var(--s3); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .limit { padding: var(--s4) var(--s5); display: flex; flex-direction: column; gap: var(--s2); }
    .label { font-size: var(--fs-ui); font-weight: 500; color: var(--muted); }
    .big { display: flex; align-items: baseline; gap: 4px; }
    .pct { font-size: 32px; line-height: 1.1; font-weight: 650; letter-spacing: -0.02em; color: var(--text-strong); }
    .hot .pct { color: var(--waiting); }
    .unit { font-size: var(--fs-ui); color: var(--muted); }
    .big-meter { height: 8px; }
    .reset { font-size: var(--fs-sm); color: var(--faint); font-variant-numeric: tabular-nums; }
    .slim { grid-column: 1 / -1; padding: var(--s6); }
    .gap { margin-top: var(--s4); }
    .filters { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2) var(--s3); margin: var(--s8) 0 var(--s4); }
    .filters select { flex: 1 1 120px; min-width: 0; max-width: 220px; }
    .measure { margin-left: auto; }
    .report { transition: opacity var(--t) var(--ease); }
    .report.loading { opacity: 0.55; }
    .tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s5) var(--s4); padding: var(--s4) var(--s5); }
    .value { margin-top: 2px; font-size: var(--fs-xl); line-height: 1.25; font-weight: 650; letter-spacing: -0.015em; color: var(--text-strong); }
    .note { font-size: var(--fs-sm); color: var(--faint); }
    .card.pad { padding: var(--s4) var(--s5); }
    .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--s4); margin-top: var(--s8); }
    .pair.single { grid-template-columns: minmax(0, 1fr); }
    .pair section { display: flex; flex-direction: column; }
    .shares { flex: 1; list-style: none; margin: 0; padding: var(--s3) var(--s5); }
    .shares li { display: grid; grid-template-columns: minmax(0, 1fr) auto 38px; align-items: baseline; gap: 5px var(--s2); padding: 7px 0; font-size: var(--fs-ui); }
    .what { display: flex; align-items: center; gap: var(--s2); min-width: 0; color: var(--text); }
    .what.ellipsis { display: block; }
    .swatch { flex: none; width: 10px; height: 10px; border-radius: 3px; }
    .amount { color: var(--text-strong); font-weight: 500; font-variant-numeric: tabular-nums; }
    .share { text-align: right; color: var(--faint); font-variant-numeric: tabular-nums; }
    .bar { grid-column: 1 / -1; height: 6px; }
    .bar span { display: block; height: 100%; min-width: 2px; border-radius: 0 3px 3px 0; }
    .bar span:not([data-family]) { background: var(--muted); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-ui); }
    th, td { padding: 9px var(--s4); text-align: left; white-space: nowrap; }
    th { background: var(--surface-2); color: var(--muted); font-size: var(--fs-xs); font-weight: 600; border-bottom: 1px solid var(--border); }
    tbody tr:hover { background: var(--surface-2); }
    tr.first td { border-top: 1px solid var(--border); }
    tbody tr:first-child td { border-top: 0; }
    .day { color: var(--text-strong); font-weight: 500; font-variant-numeric: tabular-nums; }
    .proj { max-width: 200px; color: var(--text); }
    .num { text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); }
    .num.strong { color: var(--text-strong); font-weight: 500; }
    .flows { table-layout: fixed; }
    .flows th.num { width: 104px; }
    .flow a { display: block; color: var(--text-strong); text-decoration: none; }
    .flow a:hover { text-decoration: underline; }
    .of { display: block; font-size: var(--fs-sm); color: var(--faint); }
    .numbers { margin-top: var(--s8); overflow: hidden; }
    .numbers summary { padding: var(--s3) var(--s5); font-size: var(--fs-ui); font-weight: 500; color: var(--text); cursor: pointer; }
    .foot { margin: var(--s4) var(--s1) 0; font-size: var(--fs-sm); line-height: 1.5; color: var(--faint); }
    @media (max-width: 640px) {
      .measure { margin-left: 0; }
      .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: var(--s4); }
      .card.pad { padding: var(--s4) var(--s3); }
      .pair { grid-template-columns: minmax(0, 1fr); }
      .pair section + section { margin-top: var(--s8); }
      .flows th, .flows td { padding-inline: var(--s2); }
      .flows th:first-child, .flows td:first-child { padding-left: var(--s4); }
      .flows th.num { width: 58px; }
      .flows th.num:last-child { width: 88px; }
    }
  `,
})
export class UsagePage implements OnInit {
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly workspace = inject(Workspace);
  protected readonly ranges = [7, 30, 90];
  protected readonly measures = MEASURES;
  protected readonly days = signal(30);
  /** The one project counted, by its path; null counts them all. */
  protected readonly project = signal<string | null>(null);
  protected readonly measure = signal<Measure>('outputTokens');
  protected readonly report = signal<UsageReport | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  private asked = 0;

  protected readonly label = limitLabel;
  protected readonly until = until;
  protected readonly tokens = tokens;
  protected readonly hours = hours;
  protected readonly modelName = modelName;
  protected readonly said = said;
  protected readonly percent = percent;
  protected readonly shortDate = shortDate;

  protected readonly limits = computed(() => this.live.limits()?.rateLimits ?? []);
  protected readonly measureName = computed(() => MEASURES.find((one) => one.id === this.measure())?.of ?? '');
  /** The one chosen stays in the list where the range has no turns of it. */
  protected readonly projects = computed(() => {
    const chosen = this.project();
    return [...new Set([...(this.report()?.projects ?? []), ...(chosen === null ? [] : [chosen])])].sort((a, b) => this.projectName(a).localeCompare(this.projectName(b)));
  });
  protected readonly tiles = computed(() => {
    const all = this.report();
    return all === null ? [] : tilesOf(all.days, all.totals, all.before, all.dates.length);
  });
  protected readonly columns = computed(() => columnsOf(this.report()?.dates ?? [], this.report()?.days ?? [], this.measure()));
  protected readonly models = computed(() => sharesOf(this.report()?.days ?? [], 'model', this.measure()));
  protected readonly byProject = computed(() => sharesOf(this.report()?.days ?? [], 'projectPath', this.measure(), (path) => this.projectName(path)));
  protected readonly workflows = computed(() => [...(this.report()?.workflows ?? [])].sort((a, b) => b[this.measure()] - a[this.measure()]).slice(0, 10));
  protected readonly rows = computed(() =>
    [...(this.report()?.days ?? [])]
      .sort((a, b) => b.day.localeCompare(a.day) || b.outputTokens - a.outputTokens)
      .map((row, index, all) => ({ ...row, first: all[index - 1]?.day !== row.day })),
  );

  ngOnInit(): void {
    void this.show(this.days(), null);
  }

  /** The days and the project to count. What is shown stays, dimmed, until the new numbers are there. */
  protected async show(days: number, project: string | null): Promise<void> {
    this.days.set(days);
    this.project.set(project);
    const asked = ++this.asked;
    this.loading.set(true);
    try {
      const report = await this.api.usage(days, project);
      if (asked !== this.asked) return;
      if (report.limits !== null && this.live.limits() === null) this.live.limits.set(report.limits);
      this.report.set(report);
      this.error.set('');
    } catch (error) {
      if (asked === this.asked) this.error.set((error as Error).message);
    } finally {
      if (asked === this.asked) this.loading.set(false);
    }
  }

  protected paceOf(limit: RateLimit): string {
    const at = pace(limit, this.live.limits()?.at ?? Date.now());
    if (at === null) return '';
    return at.fullAt === null ? `At this pace, about ${at.percent}% by then` : `At this pace, full in ${until(new Date(at.fullAt).toISOString())}`;
  }

  protected projectName(path: string): string {
    return this.workspace.projects().find((project) => project.path === path)?.name ?? path.split('/').pop() ?? path;
  }
}
