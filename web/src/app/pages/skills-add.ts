import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, OnInit, signal } from '@angular/core';
import { type Added, type AddView, Api, type PluginContents, type SkillsView } from '../api';
import { ContextMenu, type MenuEntry } from '../context-menu';
import { Icon } from '../icon';
import { addSections, hooksText, installsText } from './skills-model';

const AGAIN_MS = 3000;
/** How many a moment shows until it is asked for more: an overview, not the whole catalogue. */
const FEW = 3;
/** How many of a plugin's skills are named; the rest are counted. */
const NAMED = 8;

/**
 * What the person could add: plugins with skills, from Anthropic's list and the repositories they added, by moment.
 * What is in one shows first, and Install only there. Claude Code does the installing; Claude has no say in it.
 */
@Component({
  selector: 'app-skills-add',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <p class="error" role="alert"><app-icon name="x-circle" [size]="15" /> {{ error() }}</p>
    }
    @if (done()) {
      <p class="done" role="status"><app-icon name="check" [size]="14" /> {{ done() }}</p>
    }
    @if (view(); as v) {
      @if (v.writing) {
        <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> Claude is writing down what these are for…</p>
      }
      @if (v.installed.length && !query()) {
        <h2 class="section-title">Added by you <span class="n">{{ v.installed.length }}</span></h2>
        <ul class="rows">
          @for (plugin of v.installed; track plugin.id) {
            <li class="added">
              <span class="name">{{ plugin.name }}</span>
              <span class="facts ellipsis">{{ plugin.version ? 'Version ' + plugin.version + ', from ' : 'From ' }}{{ plugin.source }}{{ plugin.enabled ? '' : ', switched off' }}</span>
              @if (plugin.newer) {
                <button type="button" class="btn small" [disabled]="busy()" (click)="update(plugin)">Update to {{ plugin.newer }}</button>
              }
              <button type="button" class="icon-btn" [disabled]="busy()" (click)="menu.toggle(menuOf(plugin), $any($event.currentTarget))" [attr.aria-label]="'More for ' + plugin.name"><app-icon name="more" [size]="16" /></button>
            </li>
          }
        </ul>
      }
      @for (section of shown(); track section.id) {
        <h2 class="section-title">{{ section.label }} <span class="n">{{ section.plugins.length }}</span></h2>
        <ul class="rows">
          @for (plugin of section.plugins.slice(0, limit(section.id)); track plugin.id) {
            <li class="plugin" [class.open]="open() === plugin.id">
              <button type="button" class="head" [attr.aria-expanded]="open() === plugin.id" (click)="toggle(plugin.id)">
                <span class="name">{{ plugin.name }}</span>
                <span class="when">{{ plugin.when }}</span>
                <span class="meta ellipsis">{{ plugin.installs === null ? plugin.source : installs(plugin.installs) }}</span>
                <app-icon class="chevron" [name]="open() === plugin.id ? 'chevron-down' : 'chevron-right'" [size]="14" />
              </button>
              @if (open() === plugin.id) {
                <div class="more">
                  <p class="said"><span class="what">In its own words</span> {{ plugin.description }}</p>
                  @if (looked(); as look) {
                    @if (look.skills.length || look.commands.length || look.agents.length) {
                      <div>
                        <span class="what">What it adds</span>
                        <ul class="parts">
                          @for (part of parts(look).slice(0, named); track part.kind + part.name) {
                            <li><span class="part">{{ part.name }}</span> <span class="does">{{ part.what || part.kind }}</span></li>
                          }
                          @if (parts(look).length > named) {
                            <li class="does">and {{ parts(look).length - named }} more</li>
                          }
                        </ul>
                      </div>
                    }
                    <div>
                      <span class="what">What runs on your machine, as you</span>
                      <ul class="runs">
                        @if (look.hooks) {
                          <li><app-icon name="bolt" [size]="13" /> Hooks, by themselves{{ hooks(look.hooks) }}</li>
                        }
                        @for (server of look.servers; track server.name) {
                          <li><app-icon name="terminal" [size]="13" /> <span>The server {{ server.name }}: <code>{{ server.what }}</code></span></li>
                        }
                        @if (look.languages.length) {
                          <li><app-icon name="code" [size]="13" /> A language server for {{ look.languages.join(', ') }}</li>
                        }
                        @if (look.scripts) {
                          <li><app-icon name="file" [size]="13" /> {{ look.scripts === 1 ? 'A script' : look.scripts + ' scripts' }} it can run</li>
                        }
                        @if (!look.hooks && !look.servers.length && !look.languages.length && !look.scripts) {
                          <li><app-icon name="check" [size]="13" /> Nothing found: it is text for Claude to read</li>
                        }
                      </ul>
                    </div>
                    <div class="foot">
                      <button type="button" class="btn small primary" [disabled]="busy()" (click)="install(look)">
                        @if (busy()) {
                          <span class="spinner" aria-hidden="true"></span> Installing…
                        } @else {
                          <app-icon name="plus" [size]="13" /> Install for all projects
                        }
                      </button>
                      <span class="facts">
                        {{ look.version ? 'Version ' + look.version : 'No version given' }}
                        @if (look.url) {
                          · <a [href]="look.url" target="_blank" rel="noopener noreferrer">Read it on GitHub</a>
                        }
                      </span>
                    </div>
                  } @else if (lookError()) {
                    <p class="facts">{{ lookError() }}</p>
                  } @else {
                    <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> Looking at what is in it…</p>
                  }
                </div>
              }
            </li>
          }
          @if (section.plugins.length > limit(section.id)) {
            <li><button type="button" class="all" (click)="showAll(section.id)">Show all {{ section.plugins.length }}</button></li>
          }
        </ul>
      } @empty {
        <p class="none">{{ query() ? 'Nothing here fits “' + query() + '”.' : 'Nothing to add yet: add a source below.' }}</p>
      }

      @if (!query()) {
        <h2 class="section-title">Sources <span class="n">{{ v.sources.length }}</span></h2>
        <ul class="rows">
          @for (source of v.sources; track source.name) {
            <li class="added">
              <span class="name">{{ source.repo ?? source.name }}</span>
              <span class="facts ellipsis">{{ source.plugins === 1 ? '1 plugin' : source.plugins + ' plugins' }}{{ source.own ? '' : ', Anthropic’s own list' }}</span>
              @if (source.own) {
                <button type="button" class="btn small ghost" [disabled]="busy()" (click)="removeSource(source.name)">Remove</button>
              }
            </li>
          }
          <li class="source">
            <form (submit)="$event.preventDefault(); addSource(repo.value)">
              <input #repo type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="nextlevelbuilder/ui-ux-pro-max-skill" aria-label="A repository on GitHub to add, as owner/name" />
              <button type="submit" class="btn small" [disabled]="busy()">{{ busy() ? 'Working…' : 'Add source' }}</button>
            </form>
            <p class="facts">A repository on GitHub with Claude Code plugins, as owner/name. Add those you trust: nobody checks them for you.</p>
          </li>
        </ul>
      }
    } @else if (!error()) {
      <p class="writing" role="status"><span class="spinner" aria-hidden="true"></span> Reading what there is…</p>
    }
  `,
  styleUrl: './skills.css',
})
export class SkillsAdd implements OnInit {
  readonly query = input('');
  /** The moments, as the page of what the person has names them. */
  readonly groups = input<SkillsView['groups']>([]);
  private readonly api = inject(Api);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly menu = inject(ContextMenu);
  protected readonly view = signal<AddView | null>(null);
  protected readonly error = signal('');
  /** What was just done, and what it means for the workflows. */
  protected readonly done = signal('');
  protected readonly busy = signal(false);
  protected readonly open = signal<string | null>(null);
  protected readonly looked = signal<PluginContents | null>(null);
  protected readonly lookError = signal('');
  private readonly all = signal<ReadonlySet<string>>(new Set());
  protected readonly named = NAMED;
  protected readonly installs = installsText;
  protected readonly hooks = hooksText;
  protected readonly shown = computed(() => addSections(this.view()?.plugins ?? [], this.groups(), this.query()));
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

  private async load(): Promise<void> {
    try {
      this.view.set(await this.api.addable());
    } catch (error) {
      this.error.set((error as Error).message);
    }
    this.again();
  }

  /** Looks again while lines are written. */
  private again(): void {
    clearTimeout(this.timer);
    if (!this.gone && this.view()?.writing) this.timer = setTimeout(() => void this.load(), AGAIN_MS);
  }

  protected limit(id: string | null): number {
    return this.query() !== '' || this.all().has(id ?? '') ? Infinity : FEW;
  }

  protected showAll(id: string | null): void {
    this.all.update((all) => new Set(all).add(id ?? ''));
  }

  protected toggle(id: string): void {
    this.looked.set(null);
    this.lookError.set('');
    this.open.update((open) => (open === id ? null : id));
    if (this.open() === id) void this.look(id);
  }

  private async look(id: string): Promise<void> {
    try {
      const look = await this.api.lookInto(id);
      if (this.open() === id) this.looked.set(look);
    } catch (error) {
      if (this.open() === id) this.lookError.set((error as Error).message);
    }
  }

  protected parts(look: PluginContents): { kind: string; name: string; what: string }[] {
    return [
      ...look.skills.map((part) => ({ kind: 'Skill', ...part })),
      ...look.commands.map((part) => ({ kind: 'Command', name: `/${part.name}`, what: part.what })),
      ...look.agents.map((part) => ({ kind: 'Agent', ...part })),
    ];
  }

  protected install(look: PluginContents): void {
    void this.change(() => this.api.addPlugin(look.id, look.print), `${nameOf(look.id)} is installed. New workflows have it; those running now once they start again.`);
  }

  protected update(plugin: Added): void {
    void this.change(() => this.api.updatePlugin(plugin.id), `${plugin.name} is up to date. New workflows have it; those running now once they start again.`);
  }

  protected menuOf(plugin: Added): MenuEntry[] {
    return [
      { label: 'Remove', icon: 'x', danger: true, run: () => void this.change(() => this.api.removePlugin(plugin.id), `${plugin.name} is removed.`) },
    ];
  }

  protected addSource(repo: string): void {
    if (repo.trim() !== '') void this.change(() => this.api.addSource(repo), 'Added. Its plugins come first, below.');
  }

  protected removeSource(name: string): void {
    const own = this.view()?.installed.filter((plugin) => plugin.source === name) ?? [];
    const too = own.length === 0 ? '' : ` This also removes what you added from it: ${own.map((plugin) => plugin.name).join(', ')}.`;
    if (confirm(`Remove the source ${name}?${too}`)) void this.change(() => this.api.removeSource(name), `${name} is removed.`);
  }

  /** One change at a time: Claude Code does it, and answers with how things are then. */
  private async change(run: () => Promise<AddView>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.done.set('');
    try {
      this.view.set(await run());
      this.open.set(null);
      this.done.set(done);
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
    // What came of it stands at the top, which the button pressed may be far below.
    this.host.nativeElement.scrollIntoView?.({ block: 'start' });
    this.again();
  }
}

function nameOf(id: string): string {
  return id.slice(0, id.lastIndexOf('@'));
}
