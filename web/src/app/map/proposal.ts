import type { MapShow, Proposal } from '../api';

/** What a plan Claude proposed on the map does, by the titles of what it touches: + added, Δ changed, − removed. */
export type Marks = { added: string[]; changed: string[]; removed: string[]; calls: string };

const SIGNS = { added: '+', changed: 'Δ', removed: '−' } as const;

/** The plan a show proposes, if it proposes one. */
export function proposalOf(show: MapShow | null): Proposal | null {
  return show?.proposal ?? null;
}

/** What the plan does, part by part: a function by its part's title, as `Store.remove()`; calls counted. */
export function marksOf(show: MapShow): Marks | null {
  const proposal = proposalOf(show);
  if (proposal === null) return null;
  const title = new Map(show.elements.map((element) => [element.id, element.title]));
  const name = (id: string) => title.get(id) ?? id.split('.').at(-1) ?? id;
  const members = (status: keyof typeof SIGNS) =>
    proposal.members
      .filter((member) => member.status === status)
      .map((member) => `${name(member.part)}.${member.name}()`);
  const calls = (['added', 'changed', 'removed'] as const)
    .map(
      (status) => [status, proposal.calls.filter((call) => call.status === status).length] as const,
    )
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${SIGNS[status]}${count}`);
  return {
    added: [...proposal.added.map((planned) => planned.title), ...members('added')],
    changed: [...proposal.changed.map(name), ...members('changed')],
    removed: [...proposal.removed.map(name), ...members('removed')],
    calls:
      calls.length === 0
        ? ''
        : `${calls.join(' ')} ${calls.length === 1 && calls[0]!.endsWith('1') ? 'call' : 'calls'}`,
  };
}

/** The marks in one line: `+ notes, + Store.remove(), Δ Store, − app · +1 call`. */
export function marksLine(marks: Marks): string {
  const parts = (['added', 'changed', 'removed'] as const).flatMap((status) =>
    marks[status].map((found) => `${SIGNS[status]} ${found}`),
  );
  return [parts.join(', '), marks.calls].filter((found) => found !== '').join(' · ');
}

/** Whether a part of the drawn sheet is one the plan adds: it is not in the code yet. */
export function isPlanned(proposal: Proposal | null, id: string): boolean {
  return proposal?.added.some((planned) => planned.id === id) ?? false;
}
