import type { Addable, Skill, SkillGroup, SkillsView } from '../api';
import { ago } from '../format';

/** The skills of one moment, as the page shows them together. `id` is null for those no line is written for yet. */
export type SkillSection = { id: SkillGroup | null; label: string; skills: Skill[] };

/** Whose skills stand first among those used as often: made for this work before made for everyone. */
const ORIGINS: readonly Skill['from'][] = ['project', 'yours', 'plugin', 'claude', 'server', 'account'];

/** Whether what a row says holds every word typed. */
export function matches(query: string, ...texts: (string | null | undefined)[]): boolean {
  const all = texts.join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word.replace(/^\//, '')));
}

/**
 * The skills by moment, in the hub's order of them: in each, those used most first, then a project's and the person's
 * own, then by name. Those not sorted yet come after the moments and before Claude Code's other commands; a moment with
 * none is left out.
 */
export function sections(view: SkillsView, query = ''): SkillSection[] {
  const shown = view.skills.filter((skill) => matches(query, skill.name, skill.when, skill.description, skill.plugin, skill.project?.name));
  const of = (id: SkillGroup | null) => shown.filter((skill) => skill.group === id).sort((a, b) => b.uses - a.uses || ORIGINS.indexOf(a.from) - ORIGINS.indexOf(b.from) || a.name.localeCompare(b.name));
  const all: SkillSection[] = view.groups.map((group) => ({ ...group, skills: of(group.id) }));
  const rest = all.findIndex((section) => section.id === 'other');
  all.splice(rest === -1 ? all.length : rest, 0, { id: null, label: 'Not sorted yet', skills: of(null) });
  return all.filter((section) => section.skills.length > 0);
}

/** What could be added, by moment: in the hub's order (the person's own sources first, then the most installed). */
export function addSections(plugins: readonly Addable[], groups: SkillsView['groups'], query = ''): { id: SkillGroup | null; label: string; plugins: Addable[] }[] {
  const shown = plugins.filter((plugin) => matches(query, plugin.name, plugin.when, plugin.description, plugin.source));
  const of = (id: SkillGroup | null) => shown.filter((plugin) => plugin.group === id);
  const moments = groups.filter((group) => group.id !== 'other').map((group) => ({ ...group, plugins: of(group.id) }));
  return [...moments, { id: 'other' as const, label: 'Other plugins', plugins: of('other') }, { id: null, label: 'Not sorted yet', plugins: of(null) }].filter((section) => section.plugins.length > 0);
}

/** A count as roughly as it matters: `980`, `9.4k`, `26.6k`, `363k`, `1.2M`. */
export function roughly(count: number): string {
  if (count < 1000) return String(count);
  const [size, unit] = count >= 999_500 ? [count / 1_000_000, 'M'] : [count / 1000, 'k'];
  return `${size >= 99.95 ? Math.round(size) : size.toFixed(1).replace(/\.0$/, '')}${unit}`;
}

/** How many people installed it, as roughly as it matters: `1.3M installs`, `240k installs`. */
export function installsText(count: number): string {
  const short = count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
  return count === 1 ? '1 install' : `${short} installs`;
}

const HOOK_MOMENTS: Record<string, string> = {
  SessionStart: 'when a session starts',
  SessionEnd: 'when a session ends',
  UserPromptSubmit: 'when you send a message',
  PreToolUse: 'before Claude uses a tool',
  PostToolUse: 'after Claude uses a tool',
  Stop: 'when Claude is done',
  SubagentStop: 'when a helper of Claude is done',
  PreCompact: 'before a conversation is summarized',
  Notification: 'when Claude notifies you',
};

/** When a plugin's hooks run, in words, to go on a sentence: `: when a session starts, when Claude is done`. */
export function hooksText(hooks: readonly string[]): string {
  return hooks.length === 0 ? '' : `: ${hooks.map((hook) => HOOK_MOMENTS[hook] ?? `on ${hook}`).join(', ')}`;
}

/** How many of them are skills: Claude Code's other commands are not. */
export function skillCount(view: SkillsView): number {
  return view.skills.filter((skill) => skill.group !== 'other').length;
}

/** Where a skill comes from, in a word or two for its row; nothing for Claude Code's own, which most are. */
export function originLabel(skill: Pick<Skill, 'from' | 'plugin' | 'project'>): string {
  switch (skill.from) {
    case 'claude':
      return '';
    case 'account':
      return 'claude.ai';
    case 'yours':
      return 'Yours';
    case 'project':
      return skill.project?.name ?? 'A project';
    case 'plugin':
      return skill.plugin ?? 'Plugin';
    case 'server':
      return 'MCP';
  }
}

/** The same in a sentence, where the row is open. */
export function originText(skill: Pick<Skill, 'from' | 'plugin' | 'project'>): string {
  switch (skill.from) {
    case 'claude':
      return 'Comes with Claude Code';
    case 'account':
      return 'From your claude.ai account';
    case 'yours':
      return 'Yours, in every project';
    case 'project':
      return `Only in ${skill.project?.name ?? 'its project'}`;
    case 'plugin':
      return skill.plugin === null ? 'From a plugin' : `From the plugin ${skill.plugin}`;
    case 'server':
      return 'From an MCP server';
  }
}

/** How often it was used, in words. */
export function usesText(skill: Pick<Skill, 'uses' | 'lastUsed'>, now = Date.now()): string {
  if (skill.uses === 0 || skill.lastUsed === null) return 'Not used yet';
  return `Used ${skill.uses === 1 ? 'once' : `${skill.uses} times`}, last ${ago(skill.lastUsed, now)}`;
}
