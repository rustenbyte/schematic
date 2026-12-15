import type { Layout, PlacedPart, Route, Stub } from './layout';
import type { Point, Rail } from './model';
import { at } from './model';

/** Where the libraries stand, from the top of the sheet. */
export const RAIL_TOP = 44;
/** The room between the libraries' cards and the line of the rail below them. */
const BUS_GAP = 14;
/** The room between the rail and what the layout placed, where the detours run across. */
const CHANNEL = 40;
/** How far a detour's stub stands up from the top of its part. */
export const STUB = 16;
const GAP = 24;
const PAD = 50;

function shift(point: Point, dy: number): Point {
  return { x: point.x, y: point.y + dy };
}

/**
 * Put the libraries on a rail along the top of the sheet, above all that the layout placed, and route each detour:
 * a stub up from the top of its part, then up to the channel under the rail, across, and up into its library.
 *
 * The stubs of a part share its top edge, in the order of their libraries. Each library stands as near as it can
 * above the middle of the parts that call it, in that order, without overlapping the one before it.
 */
export function railLayout(base: Layout, rail: Rail): Layout {
  if (rail.parts.length === 0) {
    return base;
  }
  const height = Math.max(...rail.parts.map((part) => part.h));
  const busY = RAIL_TOP + height + BUS_GAP;
  const dy = busY + CHANNEL - PAD;
  const parts = new Map<number, PlacedPart>();
  for (const [index, placed] of base.parts) {
    parts.set(index, { ...placed, y: placed.y + dy });
  }
  const groups = new Map(
    [...base.groups].map(([id, group]) => [id, { ...group, y: group.y + dy }]),
  );
  const routes = new Map<string, Route>(
    [...base.routes].map(([id, route]) => [
      id,
      {
        sections: route.sections.map((section) => section.map((p) => shift(p, dy))),
        junctions: route.junctions.map((p) => shift(p, dy)),
      },
    ]),
  );

  const bySource = new Map<number, number[]>();
  rail.detours.forEach((detour, n) =>
    bySource.set(detour.source, [...(bySource.get(detour.source) ?? []), n]),
  );
  const anchorsOf = (rank: (n: number) => number): Point[] => {
    const anchors: Point[] = rail.detours.map(() => ({ x: 0, y: 0 }));
    for (const [source, detours] of bySource) {
      const placed = parts.get(source);
      if (placed === undefined) {
        continue;
      }
      [...detours]
        .sort((a, b) => rank(a) - rank(b))
        .forEach((n, i) => {
          anchors[n] = {
            x: Math.round(placed.x + (placed.w * (2 * i + 1)) / (2 * detours.length)),
            y: placed.y,
          };
        });
    }
    return anchors;
  };
  const libraryOrder = new Map(rail.parts.map((part, n) => [part.index, n]));
  let anchors = anchorsOf((n) => libraryOrder.get(at(rail.detours, n).target) ?? 0);
  const wanted = new Map<number, number>();
  for (const part of rail.parts) {
    const xs = rail.detours.flatMap((detour, n) =>
      detour.target === part.index && parts.has(detour.source) ? [at(anchors, n).x] : [],
    );
    wanted.set(part.index, xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : PAD);
  }
  let right = PAD - GAP;
  for (const part of [...rail.parts].sort(
    (a, b) => (wanted.get(a.index) ?? 0) - (wanted.get(b.index) ?? 0),
  )) {
    const x = Math.round(Math.max((wanted.get(part.index) ?? 0) - part.w / 2, right + GAP));
    parts.set(part.index, { x, y: RAIL_TOP, w: part.w, h: part.h, ports: new Map() });
    right = x + part.w;
  }
  const centre = (index: number): number => {
    const placed = parts.get(index);
    return placed === undefined ? 0 : placed.x + placed.w / 2;
  };
  anchors = anchorsOf((n) => centre(at(rail.detours, n).target));

  const stubs = new Map<string, Stub>();
  rail.detours.forEach((detour, n) => {
    const library = parts.get(detour.target);
    if (!parts.has(detour.source) || library === undefined) {
      return;
    }
    const anchor = at(anchors, n);
    const knee = { x: anchor.x, y: anchor.y - STUB };
    const across = busY + 10 + (n % 4) * 5;
    const x = Math.round(centre(detour.target));
    stubs.set(detour.id, { anchor, knee });
    routes.set(detour.id, {
      sections: [
        [anchor, { x: anchor.x, y: across }, { x, y: across }, { x, y: library.y + library.h }],
      ],
      junctions: [],
    });
  });
  const width = Math.max(base.width, right + PAD);
  return {
    width,
    height: base.height + dy,
    parts,
    groups,
    routes,
    stubs,
    rail: { y: busY, x1: PAD / 2, x2: width - PAD / 2 },
  };
}
