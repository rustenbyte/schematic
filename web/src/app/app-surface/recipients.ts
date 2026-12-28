import type { Mark, Recipient } from '../../overlay/overlay';

/** A workflow still to be made for the marks given to it: `new:1`, `new:2`, … */
const NEW = 'new:';
/** Who a mark is for where no workflow's chat is open: a new workflow. */
export const FIRST_NEW = `${NEW}1`;

export function isNew(to: string): boolean {
  return to.startsWith(NEW);
}

function numberOf(to: string): number {
  return Number(to.slice(NEW.length)) || 0;
}

/**
 * Who a mark on a project's own app can be for: the workflows in it, and a new one; marks given to a new one already
 * bring another, so that marks can start several.
 */
export function recipients(workflows: readonly { id: string; title: string }[], marks: readonly Pick<Mark, 'to'>[]): Recipient[] {
  const used = Math.max(0, ...marks.map((mark) => (mark.to !== undefined && isNew(mark.to) ? numberOf(mark.to) : 0)));
  return [
    ...workflows.map(({ id, title }) => ({ id, label: title || 'New workflow' })),
    ...Array.from({ length: used + 1 }, (_, index) => ({ id: `${NEW}${index + 1}`, label: index === 0 ? 'A new workflow' : `A new workflow (${index + 1})` })),
  ];
}

/** Who a mark is for now: as given, unless that workflow is no longer in the app; else `usual`. */
export function recipientOf(mark: Pick<Mark, 'to'>, all: readonly Recipient[], usual: string): string {
  return mark.to !== undefined && all.some((one) => one.id === mark.to) ? mark.to : usual;
}

/** The marks by who they are for, in the order those come first: one message each. */
export function byRecipient(marks: readonly Mark[], who: (mark: Mark) => string): { to: string; marks: Mark[] }[] {
  const groups = new Map<string, Mark[]>();
  for (const mark of marks) groups.set(who(mark), [...(groups.get(who(mark)) ?? []), mark]);
  return [...groups].map(([to, theirs]) => ({ to, marks: theirs }));
}
