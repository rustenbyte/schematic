import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api, type Skill, type SkillsView } from '../api';
import { ContextMenu } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { SidebarToggle } from '../sidebar-toggle';
import { Workspace } from '../workspace';
import { SkillsAdd } from './skills-add';
import { SkillsPopular } from './skills-popular';
import { originLabel, originText, sections, skillCount, usesText } from './skills-model';

/** How often the page looks again while lines are written, and once after it opened: a claude is then listing its skills again. */
const AGAIN_MS = 3000;

const INTRO = {
  have: 'What to use when. Claude picks many of these up by itself; to use one yourself, type its name in a workflow.',
  add: 'What you could add, from Anthropic’s list and the sources you choose. See what is in one, then install it.',
  popular: 'What got the most stars on GitHub in the last 30 days, of the repositories with plugins for Claude Code.',
};

/**
 * What to use when: every skill Claude has, by the moment it is for, each with a plain line. The hub keeps it from what
 * the workflows' claudes say they have, so there is nothing to keep up here.
 */
@Component({
  selector: 'app-skills',
  imports: [Icon, RouterLink, SidebarToggle, SkillsAdd, SkillsPopular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <app-sidebar-toggle />
      @if (!layout.wide()) {
        <a class="icon-btn" routerLink="/settings" aria-label="Back"><app-icon name="chevron-left" [size]="20" /></a>
      }
      <span class="title" [class.pad]="layout.wide()">Skills</span>
    </header>
    <main class="page">
      <p class="intro">{{ intro() }}</p>
      <div class="tools">
        <nav class="seg" aria-label="Skills">
          <a routerLink="/skills" [class.on]="show() === 'have'" [attr.aria-current]="show() === 'have' ? 'page' : null">What you have @if (count()) {<span class="count">{{ count() }}</span>}</a>
          <a routerLink="/skills" [queryParams]="{ show: 'add' }" [class.on]="show() === 'add'" [attr.aria-current]="show() === 'add' ? 'page' : null">You could add</a>
          <a routerLink="/skills" [queryParams]="{ show: 'popular' }" [class.on]="show() === 'popular'" [attr.aria-current]="show() === 'popular' ? 'page' : null">Popular</a>
        </nav>
        <div class="search-box grow">
          <app-icon name="search" [size]="15" />
          <input type="search" placeholder="A name, or what you want to do" aria-label="Find a skill" [value]="query()" (input)="query.set($any($event.target).value)" (keydown.escape)="query.set('')" />
        </div>
      </div>

      @if (error()) {
        <p class="error"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
      }
      @if (show() === 'popular') {
        <app-skills-popular [query]="query().trim()" (plugins)="pluginsOf($event)" />
      } @else if (show() === 'add') {
        <app-skills-add [query]="query().trim()" [groups]="view()?.groups ?? []" />
      } @else if (view(); as v) {
        @if (v.writing) {
          <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> New skills found. Claude is writing down what they are for…</p>
        }
        @if (v.listedAt === null) {
          <div class="card empty-state">
            <span class="glyph"><app-icon name="sparkle" [size]="20" /></span>
            <h2>No skills listed yet</h2>
            <p>They show here by themselves once a workflow has started: its Claude says which it has.</p>
          </div>
        } @else {
          @for (section of shown(); track section.id) {
            @if (section.id === 'other') {
              <h2 class="section-title">
                <button type="button" class="fold" [attr.aria-expanded]="othersOpen()" (click)="others.set(!others())" [disabled]="query() !== ''">
                  <app-icon [name]="othersOpen() ? 'chevron-down' : 'chevron-right'" [size]="14" /> {{ section.label }} <span class="n">{{ section.skills.length }}</span>
                </button>
              </h2>
            } @else {
              <h2 class="section-title">{{ section.label }} <span class="n">{{ section.skills.length }}</span></h2>
            }
            @if (section.id !== 'other' || othersOpen()) {
              <ul class="rows">
                @for (skill of section.skills; track key(skill)) {
                  <li class="skill" [class.open]="open() === key(skill)">
                    <button type="button" class="head" [attr.aria-expanded]="open() === key(skill)" (click)="toggle(skill)">
                      <span class="name">@if (prefix(skill.name); as p) {<span class="prefix">/{{ p }}</span><wbr />{{ skill.name.slice(p.length) }}} @else {/{{ skill.name }}}</span>
                      <span class="when">{{ skill.when }}</span>
                      <span class="meta">
                        @if (skill.uses) {
                          <span class="uses">Used {{ skill.uses }}×</span>
                        }
                        <span class="from ellipsis">{{ label(skill) }}</span>
                      </span>
                      <app-icon class="chevron" [name]="open() === key(skill) ? 'chevron-down' : 'chevron-right'" [size]="14" />
                    </button>
                    @if (open() === key(skill)) {
                      <div class="more">
                        @if (skill.example) {
                          <p class="example"><span class="what">For example</span> <code>{{ skill.example }}</code></p>
                        }
                        <p class="said"><span class="what">In its own words</span> {{ skill.description }}</p>
                        <div class="foot">
                          <button type="button" class="btn small" [disabled]="workspace.starting() !== null" (click)="tryIt(skill, $any($event.currentTarget))"><app-icon name="play" [size]="12" /> Try it</button>
                          <span class="facts">{{ origin(skill) }} · {{ uses(skill) }}</span>
                        </div>
                      </div>
                    }
                  </li>
                }
              </ul>
            }
          } @empty {
            <p class="none">Nothing here fits “{{ query() }}”.</p>
          }
        }
      }
    </main>
  `,
  styleUrl: './skills.css',
})
export class SkillsPage implements OnInit {
  private readonly api = inject(Api);
  private readonly menu = inject(ContextMenu);
  protected readonly workspace = inject(Workspace);
  protected readonly layout = inject(Layout);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  private readonly router = inject(Router);
  /** What is shown: what the person has, what they could add, or what is popular on GitHub. */
  protected readonly show = computed(() => {
    const show = this.params()?.get('show');
    return show === 'add' || show === 'popular' ? show : 'have';
  });
  protected readonly intro = computed(() => INTRO[this.show()]);
  protected readonly view = signal<SkillsView | null>(null);
  protected readonly error = signal('');
  protected readonly query = signal('');
  /** The row that is open, one at a time. */
  protected readonly open = signal<string | null>(null);
  /** Claude Code's other commands, folded until asked for; a search looks in them too. */
  protected readonly others = signal(false);
  protected readonly othersOpen = computed(() => this.others() || this.query().trim() !== '');
  protected readonly shown = computed(() => sections(this.view() ?? { groups: [], skills: [], listedAt: null, writing: false }, this.query().trim()));
  protected readonly count = computed(() => (this.view() === null ? 0 : skillCount(this.view()!)));
  protected readonly label = originLabel;
  protected readonly origin = originText;
  protected readonly uses = (skill: Skill) => usesText(skill);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      clearTimeout(this.timer);
    });
  }

  ngOnInit(): void {
    void this.load(true);
  }

  private async load(first = false): Promise<void> {
    try {
      this.view.set(await this.api.skills());
      this.error.set('');
    } catch (error) {
      this.error.set((error as Error).message);
    }
    if (!this.gone && (first || this.view()?.writing)) this.timer = setTimeout(() => void this.load(), AGAIN_MS);
  }

  /** The plugins of one source, to see what is in each and install it. */
  protected pluginsOf(source: string): void {
    this.query.set(source);
    void this.router.navigate(['/skills'], { queryParams: { show: 'add' } });
  }

  /** What a skill's name starts with where it is one of several (`anthropic-skills:`): said quietly before it. */
  protected prefix(name: string): string {
    return name.slice(0, name.indexOf(':') + 1);
  }

  /** A skill of two projects has a row in each. */
  protected key(skill: Skill): string {
    return `${skill.project?.id ?? ''}/${skill.name}`;
  }

  protected toggle(skill: Skill): void {
    const key = this.key(skill);
    this.open.update((open) => (open === key ? null : key));
  }

  /** A new workflow with the skill in its box, nothing sent: in its own project, else in the one picked. */
  protected tryIt(skill: Skill, button: Element): void {
    const start = (projectId: string) => void this.workspace.newChat(projectId, `/${skill.name}`);
    const projects = this.workspace.summaries();
    if (skill.project !== null) start(skill.project.id);
    else if (projects.length === 1) start(projects[0]!.id);
    else this.menu.open(projects.map((project) => ({ label: `In ${project.name}`, icon: 'folder' as const, run: () => start(project.id) })), { below: button }, button, true);
  }
}
