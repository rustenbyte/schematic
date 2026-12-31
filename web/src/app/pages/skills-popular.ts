import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, output, signal } from '@angular/core';
import { Api, type PopularRepo, type PopularView } from '../api';
import { ago } from '../format';
import { Icon } from '../icon';
import { matches, roughly } from './skills-model';

const AGAIN_MS = 3000;

/**
 * What is popular on GitHub: the repositories with plugins that got the most stars in the last 30 days. One is added
 * here as a source only; its plugins are then looked into and installed where all are (`skills-add.ts`).
 */
@Component({
  selector: 'app-skills-popular',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error() || view()?.error; as why) {
      <p class="error" role="alert"><app-icon name="x-circle" [size]="15" /> {{ why }}</p>
    }
    @if (view(); as v) {
      @if (v.looking) {
        <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> {{ v.at === null ? 'Asking GitHub what is popular. The first time takes about half a minute…' : 'Asking GitHub again…' }}</p>
      } @else if (v.writing) {
        <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> Claude is writing down what these are for…</p>
      }
      @if (v.at !== null) {
        <h2 class="section-title">Most stars in 30 days <span class="n">{{ shown().length }}</span></h2>
        <ul class="rows">
          @for (repo of shown(); track repo.repo) {
            <li class="repo" [class.open]="open() === repo.repo">
              <button type="button" class="head" [attr.aria-expanded]="open() === repo.repo" (click)="toggle(repo.repo)">
                <span class="name"><span class="prefix">{{ owner(repo.repo) }}</span><wbr />{{ repo.repo.slice(owner(repo.repo).length) }}</span>
                <span class="when">{{ repo.when || 'It does not say what it is for.' }}</span>
                <span class="meta">
                  @if (repo.source) {
                    <span>Added</span>
                  }
                  <span class="uses">+{{ roughly(repo.gained) }} stars</span>
                </span>
                <app-icon class="chevron" [name]="open() === repo.repo ? 'chevron-down' : 'chevron-right'" [size]="14" />
              </button>
              @if (open() === repo.repo) {
                <div class="more">
                  @if (repo.description && repo.description !== repo.when) {
                    <p class="said"><span class="what">In its own words</span> {{ repo.description }}</p>
                  }
                  <div>
                    <span class="what">{{ repo.count === 1 ? 'Its plugin' : 'Its ' + repo.count + ' plugins' }}</span>
                    <ul class="parts">
                      @for (plugin of repo.plugins; track $index) {
                        <li><span class="part">{{ plugin.name }}</span> <span class="does">{{ plugin.what }}</span></li>
                      }
                      @if (repo.count > repo.plugins.length) {
                        <li class="does">and {{ repo.count - repo.plugins.length }} more</li>
                      }
                    </ul>
                  </div>
                  <div class="foot">
                    @if (repo.source; as source) {
                      <button type="button" class="btn small" (click)="plugins.emit(source)">See its plugins</button>
                    } @else {
                      <button type="button" class="btn small primary" [disabled]="busy()" (click)="add(repo)">
                        @if (busy()) {
                          <span class="spinner" aria-hidden="true"></span> Adding…
                        } @else {
                          <app-icon name="plus" [size]="13" /> Add source
                        }
                      </button>
                    }
                    <span class="facts">{{ roughly(repo.stars) }} stars in all · <a [href]="'https://github.com/' + repo.repo" target="_blank" rel="noopener noreferrer">Read it on GitHub</a></span>
                  </div>
                  @if (!repo.source) {
                    <p class="facts">This installs nothing yet: you see what is in each plugin first. Stars say people like it, not that it is safe.</p>
                  }
                </div>
              }
            </li>
          } @empty {
            <li class="added none">Nothing here fits “{{ query() }}”.</li>
          }
        </ul>
        <p class="facts asked">GitHub was asked {{ ago(v.at) }}.</p>
      }
    } @else if (!error()) {
      <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> Reading what is popular…</p>
    }
  `,
  styleUrl: './skills.css',
})
export class SkillsPopular implements OnInit {
  readonly query = input('');
  /** The person wants to see the plugins of a source, by its name. */
  readonly plugins = output<string>();
  private readonly api = inject(Api);
  protected readonly view = signal<PopularView | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly open = signal<string | null>(null);
  protected readonly shown = computed(() => (this.view()?.repos ?? []).filter((repo) => matches(this.query(), repo.repo, repo.when, repo.description, ...repo.plugins.map((plugin) => plugin.name))));
  protected readonly roughly = roughly;
  protected readonly ago = (at: number) => ago(at);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      clearTimeout(this.timer);
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  /** Looks again while GitHub is asked or lines are written. */
  private async load(): Promise<void> {
    try {
      this.view.set(await this.api.popularSkills());
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    }
    if (!this.gone && (this.view()?.looking || this.view()?.writing)) this.timer = setTimeout(() => void this.load(), AGAIN_MS);
  }

  protected owner(repo: string): string {
    return repo.slice(0, repo.indexOf('/') + 1);
  }

  protected toggle(repo: string): void {
    this.open.update((open) => (open === repo ? null : repo));
  }

  protected async add({ repo }: PopularRepo): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const source = (await this.api.addSource(repo)).sources.find((one) => one.repo?.toLowerCase() === repo.toLowerCase());
      if (!this.gone && source !== undefined) this.plugins.emit(source.name);
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
