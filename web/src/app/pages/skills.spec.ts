import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Addable, type AddView, Api, type PluginContents, type PopularRepo, type PopularView, type Skill, type SkillsView } from '../api';
import { ContextMenu } from '../context-menu';
import { Layout } from '../layout';
import { Workspace } from '../workspace';
import { SkillsPage } from './skills';
import { addSections, hooksText, installsText, matches, originLabel, roughly, sections, skillCount, usesText } from './skills-model';

const GROUPS: SkillsView['groups'] = [
  { id: 'build', label: 'While you build' },
  { id: 'check', label: 'Checking the work' },
  { id: 'other', label: 'Other commands' },
];

function skill(name: string, more: Partial<Skill> = {}): Skill {
  return { name, group: 'check', when: `You want ${name}.`, example: null, description: `Does ${name}.`, from: 'claude', plugin: null, project: null, uses: 0, lastUsed: null, ...more };
}

function plugin(name: string, more: Partial<Addable> = {}): Addable {
  return { id: `${name}@official`, name, when: `You want ${name}.`, group: 'build', description: `Adds ${name}.`, source: 'official', installs: 10, ...more };
}

const VIEW: SkillsView = {
  groups: GROUPS,
  skills: [
    skill('code-review', { example: '/code-review high', uses: 3, lastUsed: Date.now() }),
    skill('anthropic-skills:audit', { from: 'account' }),
    skill('restock', { group: 'build', from: 'project', project: { id: 'p1', name: 'shop' } }),
    skill('theme', { group: 'other', when: 'Opens the theme picker.' }),
    skill('fresh', { group: null }),
  ],
  listedAt: 1,
  writing: false,
};

const CONTENTS: PluginContents = {
  id: 'loud@official',
  version: '1.0.0',
  repo: 'acme/loud',
  commit: 'abc',
  url: 'https://github.com/acme/loud/tree/abc',
  skills: [{ name: 'shouting', what: 'Says it loud.' }],
  commands: [],
  agents: [],
  hooks: ['SessionStart'],
  servers: [{ name: 'docs', what: 'runs npx docs-mcp' }],
  languages: [],
  scripts: 2,
  print: 'print-1',
};

const ADD: AddView = {
  sources: [{ name: 'official', repo: 'anthropics/official', own: false, plugins: 5 }],
  plugins: [plugin('loud'), plugin('two'), plugin('three'), plugin('four'), plugin('five', { group: 'check' })],
  installed: [],
  writing: false,
};

function repo(name: string, more: Partial<PopularRepo> = {}): PopularRepo {
  return { repo: name, when: `You want ${name}.`, description: `About ${name}.`, gained: 26_554, stars: 362_888, count: 1, plugins: [{ name: 'grill', what: 'Asks you first.' }], source: null, ...more };
}

const POPULAR: PopularView = { repos: [repo('acme/design'), repo('acme/mine', { source: 'mine', gained: 980, count: 12 })], at: 1, looking: false, error: null, writing: false };

describe('the skills by moment', () => {
  it('follow the hub’s moments, with those not sorted yet before the other commands, and no empty ones', () => {
    expect(sections(VIEW).map((section) => [section.label, section.skills.map((one) => one.name)])).toEqual([
      ['While you build', ['restock']],
      ['Checking the work', ['code-review', 'anthropic-skills:audit']],
      ['Not sorted yet', ['fresh']],
      ['Other commands', ['theme']],
    ]);
    expect(skillCount(VIEW)).toBe(4);
  });

  it('put those used most first, then what was made for this work', () => {
    const view = { ...VIEW, skills: [skill('b'), skill('a', { from: 'account' }), skill('c', { from: 'yours' }), skill('d', { uses: 1, lastUsed: 1 }), skill('e', { from: 'project' })] };
    expect(sections(view)[0]?.skills.map((one) => one.name)).toEqual(['d', 'e', 'c', 'b', 'a']);
  });

  it('are found by every word typed, in any of what a row says', () => {
    expect(matches('PDF merge', 'pdf', 'You need to merge files')).toBe(true);
    expect(matches('/code', 'code-review')).toBe(true);
    expect(matches('pdf split', 'pdf', 'You need to merge files')).toBe(false);
    expect(sections(VIEW, 'theme').map((section) => section.id)).toEqual(['other']);
  });

  it('say where they come from and how often they were used', () => {
    expect([originLabel(VIEW.skills[0]!), originLabel(VIEW.skills[1]!), originLabel(VIEW.skills[2]!)]).toEqual(['', 'claude.ai', 'shop']);
    expect(usesText({ uses: 0, lastUsed: null })).toBe('Not used yet');
    expect(usesText({ uses: 1, lastUsed: 0 }, 0)).toMatch(/^Used once, last /);
    expect(usesText({ uses: 4, lastUsed: 0 }, 0)).toMatch(/^Used 4 times, last /);
  });

  it('of what could be added keep the hub’s order, and hooks are said in words', () => {
    expect(addSections([...ADD.plugins, plugin('lsp', { group: 'other' }), plugin('new', { group: null })], GROUPS).map((section) => section.label)).toEqual(['While you build', 'Checking the work', 'Other plugins', 'Not sorted yet']);
    expect(hooksText(['SessionStart', 'Odd'])).toBe(': when a session starts, on Odd');
    expect(hooksText([])).toBe('');
    expect([1, 80, 239_969, 1_324_406].map(installsText)).toEqual(['1 install', '80 installs', '240k installs', '1.3M installs']);
    expect([980, 1000, 9436, 26_554, 99_960, 362_888, 999_600, 1_250_000].map(roughly)).toEqual(['980', '1k', '9.4k', '26.6k', '100k', '363k', '1M', '1.3M']);
  });
});

describe('SkillsPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  async function open(url: string, api: Partial<Record<keyof Api, unknown>> = {}, projects = [{ id: 'p1', name: 'shop' }, { id: 'p2', name: 'site' }]) {
    const newChat = vi.fn(async () => null);
    const menu = { open: vi.fn(), toggle: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'skills', component: SkillsPage }]),
        { provide: Api, useValue: { skills: async () => VIEW, addable: async () => ADD, ...api } },
        { provide: Workspace, useValue: { summaries: signal(projects), starting: signal(null), newChat } },
        { provide: Layout, useValue: { wide: signal(true), desktop: signal(true), folded: signal(false) } },
        { provide: ContextMenu, useValue: menu },
      ],
    });
    const harness = await RouterTestingHarness.create(url);
    const settle = async () => {
      await harness.fixture.whenStable();
      harness.detectChanges();
    };
    await settle();
    const element = harness.routeNativeElement as HTMLElement;
    const button = (text: string) => [...element.querySelectorAll('button')].find((one) => one.textContent?.includes(text)) as HTMLButtonElement;
    return { element, settle, button, newChat, menu, text: () => element.textContent?.replace(/\s+/g, ' ') ?? '' };
  }

  it('shows each skill with its line, the other commands folded until asked for or searched', async () => {
    const page = await open('/skills');
    expect(page.text()).toContain('You want code-review.');
    expect(page.text()).not.toContain('Opens the theme picker.');
    page.button('Other commands').click();
    await page.settle();
    expect(page.text()).toContain('Opens the theme picker.');
    page.button('Other commands').click();
    const search = page.element.querySelector('input[type=search]') as HTMLInputElement;
    search.value = 'theme';
    search.dispatchEvent(new Event('input'));
    await page.settle();
    expect(page.text()).toContain('Opens the theme picker.');
    expect(page.text()).not.toContain('You want code-review.');
  });

  it('Try it starts a workflow with the skill in its box, in the project picked, or in the skill’s own', async () => {
    const page = await open('/skills');
    page.button('/code-review').click();
    await page.settle();
    expect(page.text()).toContain('/code-review high');
    page.button('Try it').click();
    const items = page.menu.open.mock.calls[0]?.[0] as { label: string; run: () => void }[];
    expect(items.map((item) => item.label)).toEqual(['In shop', 'In site']);
    expect(page.newChat).not.toHaveBeenCalled();
    items[1]?.run();
    expect(page.newChat).toHaveBeenCalledWith('p2', '/code-review');
    page.button('/restock').click();
    await page.settle();
    page.button('Try it').click();
    expect(page.newChat).toHaveBeenLastCalledWith('p1', '/restock');
  });

  it('says what to do before any workflow has said its skills', async () => {
    const page = await open('/skills', { skills: async () => ({ ...VIEW, skills: [], listedAt: null }) });
    expect(page.text()).toContain('No skills listed yet');
  });

  it('shows a few to add of each moment, and Install only once what is in one is shown', async () => {
    let shown: (contents: PluginContents) => void = () => undefined;
    const addPlugin = vi.fn(async () => ({ ...ADD, plugins: ADD.plugins.slice(1), installed: [{ id: 'loud@official', name: 'loud', source: 'official', version: '1.0.0', newer: '1.1.0', enabled: true }] }));
    const page = await open('/skills?show=add', { lookInto: () => new Promise<PluginContents>((resolve) => (shown = resolve)), addPlugin });
    expect(page.text()).not.toContain('You want four.');
    page.button('Show all 4').click();
    await page.settle();
    expect(page.text()).toContain('You want four.');
    page.button('You want loud.').click();
    await page.settle();
    expect(page.button('Install')).toBeUndefined();
    shown(CONTENTS);
    await page.settle();
    expect(page.text()).toContain('shouting');
    expect(page.text()).toContain('Hooks, by themselves: when a session starts');
    expect(page.text()).toContain('The server docs: runs npx docs-mcp');
    expect(page.text()).toContain('2 scripts it can run');
    page.button('Install').click();
    await page.settle();
    expect(addPlugin).toHaveBeenCalledWith('loud@official', 'print-1');
    expect(page.text()).toContain('loud is installed. New workflows have it');
    expect(page.button('Update to 1.1.0')).toBeDefined();
  });

  it('says why a plugin cannot be looked into, and offers no Install for it', async () => {
    const page = await open('/skills?show=add', { lookInto: async () => Promise.reject(new Error('it is not on GitHub')) });
    page.button('You want loud.').click();
    await page.settle();
    expect(page.text()).toContain('it is not on GitHub');
    expect(page.button('Install')).toBeUndefined();
  });

  it('adds a source, and shows why one was refused', async () => {
    const addSource = vi.fn(async () => Promise.reject(new Error('Repository not found')));
    const page = await open('/skills?show=add', { addSource });
    const input = page.element.querySelector('.source input') as HTMLInputElement;
    page.button('Add source').click();
    await page.settle();
    expect(addSource).not.toHaveBeenCalled();
    input.value = 'acme/none';
    page.button('Add source').click();
    await page.settle();
    expect(addSource).toHaveBeenCalledWith('acme/none');
    expect(page.text()).toContain('Repository not found');
    // Anthropic's own list stays: no Remove for it.
    expect(page.button('Remove')).toBeUndefined();
  });

  it('shows what is popular, and adding one leads to its plugins, with nothing installed', async () => {
    const addSource = vi.fn(async () => ({ ...ADD, sources: [...ADD.sources, { name: 'design-kit', repo: 'Acme/Design', own: true, plugins: 1 }], plugins: [...ADD.plugins, plugin('grill', { source: 'design-kit' })] }));
    const addPlugin = vi.fn();
    const page = await open('/skills?show=popular', { popularSkills: async () => POPULAR, addSource, addable: addSource, addPlugin });
    expect(page.text()).toContain('+26.6k stars');
    expect(page.text()).toMatch(/Added ?\+980 stars/);
    page.button('acme/mine').click();
    await page.settle();
    expect(page.text()).toContain('and 11 more');
    expect(page.button('Add source')).toBeUndefined();
    page.button('acme/design').click();
    await page.settle();
    expect(page.text()).toContain('Asks you first.');
    page.button('Add source').click();
    await page.settle();
    await page.settle();
    expect(addSource).toHaveBeenCalledWith('acme/design');
    expect((page.element.querySelector('input[type=search]') as HTMLInputElement).value).toBe('design-kit');
    expect(page.text()).toContain('You want grill.');
    expect(page.text()).not.toContain('You want loud.');
    expect(addPlugin).not.toHaveBeenCalled();
  });

  it('says that GitHub is asked, and why it was not read, with what was found before', async () => {
    const first = await open('/skills?show=popular', { popularSkills: async () => ({ ...POPULAR, repos: [], at: null, looking: true }) });
    expect(first.text()).toContain('Asking GitHub what is popular');
    TestBed.resetTestingModule();
    const failed = await open('/skills?show=popular', { popularSkills: async () => ({ ...POPULAR, error: 'GitHub did not answer' }) });
    expect(failed.text()).toContain('GitHub did not answer');
    expect(failed.text()).toContain('You want acme/design.');
  });
});
