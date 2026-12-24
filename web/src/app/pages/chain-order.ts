/**
 * The order of a chain's steps: each comes after steps before it in the list, named by number (1 is the first), and
 * those that do not come after each other run at the same time. What the lists of steps show and change of it (a draft,
 * New chain, a chain running), without anything of the page.
 */

type Ordered = { after: readonly number[] };

/** All steps that have to be done before one: those it comes after, and those they come after. */
export function allBefore(steps: readonly Ordered[], number: number): Set<number> {
  const found = new Set<number>();
  const add = (after: readonly number[]) => {
    for (const before of after) {
      if (found.has(before)) continue;
      found.add(before);
      add(steps[before - 1]?.after ?? []);
    }
  };
  add(steps[number - 1]?.after ?? []);
  return found;
}

/** What a step comes after, without the steps another of them comes after already: "after 3", where 3 comes after 1. */
export function directly(steps: readonly Ordered[], number: number): number[] {
  const after = steps[number - 1]?.after ?? [];
  return after.filter((one) => !after.some((other) => other !== one && allBefore(steps, other).has(one)));
}

/** Whether any two steps can run at the same time: neither comes after the other. */
export function sideBySide(steps: readonly Ordered[]): boolean {
  // In a line, each step has every step before it behind it.
  return steps.some((_, at) => allBefore(steps, at + 1).size < at);
}

/** Step numbers in words: "1", "1 and 2", "1, 2 and 3". */
export function inWords(names: readonly (number | string)[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The steps with one moved up or down past its neighbour. Of two where the lower comes after the upper, they change
 * roles: the order stays as drawn and the work in it changes places, as in a plain list. Two that can run at the same
 * time each keep what they come after.
 */
export function moveStep<T extends Ordered>(steps: readonly T[], at: number, by: -1 | 1): T[] {
  const upper = Math.min(at, at + by);
  const [first, second] = [steps[upper], steps[upper + 1]];
  if (upper < 0 || first === undefined || second === undefined) return [...steps];
  const moved = [...steps];
  if (second.after.includes(upper + 1)) {
    moved[upper] = { ...second, after: first.after };
    moved[upper + 1] = { ...first, after: second.after };
    return moved;
  }
  moved[upper] = second;
  moved[upper + 1] = first;
  const swapped = (number: number) => (number === upper + 1 ? upper + 2 : number === upper + 2 ? upper + 1 : number);
  return moved.map((step) => ({ ...step, after: step.after.map(swapped).sort((a, b) => a - b) }));
}

/** The steps without one: those after it come after what it came after. */
export function removeStep<T extends Ordered>(steps: readonly T[], at: number): T[] {
  const gone = steps[at];
  if (gone === undefined) return [...steps];
  return steps
    .filter((step) => step !== gone)
    .map((step) => {
      const after = step.after.flatMap((number) => (number === at + 1 ? gone.after : [number]));
      return { ...step, after: [...new Set(after)].map((number) => (number > at + 1 ? number - 1 : number)).sort((a, b) => a - b) };
    });
}

/**
 * One row of the rail drawn beside a list of steps, as a git graph draws commits: the lane its step is in (null for a
 * row that is no step), the lanes that pass it by, those whose line comes into it from above, and whether its own goes on
 * below it.
 */
export type RailRow = { node: number | null; past: number[]; into: number[]; down: boolean };
export type Rail = { rows: RailRow[]; lanes: number };

/** The rail of a list of steps, in their order; a null is a row that is no step (one left out). */
export function railOf(list: readonly (Ordered | null)[]): Rail {
  const steps = list.filter((step) => step !== null);
  const before = steps.map((_, at) => directly(steps, at + 1));
  /** The last step that comes after each: its line ends there. */
  const last = steps.map((_, at) => before.reduce((found, after, later) => (after.includes(at + 1) ? later + 1 : found), 0));
  /** The step whose line each lane holds, by number. */
  const lanes: (number | null)[] = [];
  let width = 0;
  let number = 0;
  const rows = list.map((step): RailRow => {
    const held = () => lanes.flatMap((of, lane) => (of === null ? [] : [lane]));
    if (step === null) return { node: null, past: held(), into: [], down: false };
    number += 1;
    const into = (before[number - 1] ?? []).map((of) => lanes.indexOf(of)).sort((a, b) => a - b);
    const ending = into.filter((lane) => last[(lanes[lane] as number) - 1] === number);
    // It goes on in the line of a step it is the last to come after, else in a lane of its own.
    const free = lanes.indexOf(null);
    const node = ending[0] ?? (free >= 0 ? free : lanes.length);
    for (const lane of ending) lanes[lane] = null;
    const past = held();
    const down = (last[number - 1] ?? 0) > 0;
    lanes[node] = down ? number : null;
    width = Math.max(width, lanes.length);
    return { node, past, into, down };
  });
  return { rows, lanes: width };
}
