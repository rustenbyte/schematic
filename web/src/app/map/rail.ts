import type { Layout, PlacedPart, Route, Stub } from './layout';
import type { Point, Rail } from './model';
import { BAND, STUB, at } from './model';

export { STUB } from './model';

/** Where the libraries stand, from the top of the sheet. */
export const RAIL_TOP = 44;
/** In portrait, where the libraries start down the right of the sheet, under the rail's title. */
export const RAIL_HEAD = 76;
/** The room between the libraries' cards and the line of the rail below them (in portrait, left of them). */
const BUS_GAP = 14;
/** The room between the rail and what the layout placed, where the detours run across. */
const CHANNEL = 40;
const GAP = 24;
const PAD = 50;
/** The width the rail's title takes in portrait, where it stands above the libraries in two lines. */
const TITLE_WIDTH = 140;

function shift(point: Point, dy: number): Point {
  return { x: point.x, y: point.y + dy };
}

/**
 * Put the libraries on the rail and route each detour to its library: along the top of the sheet in landscape
 * (`topRail`), down its right in portrait (`sideRail`).
 */
export function railLayout(base: Layout, rail: Rail): Layout {
  if (rail.parts.length === 0) {
    return base;
  }
  return rail.orientation === 'portrait' ? sideRail(base, rail) : topRail(base, rail);
}

/**
 * Where each detour leaves its part: spread along one edge of the part (`along`), in the order `rank` gives them.
 * `along` gives the start and the length of that edge, and the point at a distance along it.
 */
function anchorsOf(
  rail: Rail,
  parts: ReadonlyMap<number, PlacedPart>,
  rank: (n: number) => number,
  along: (source: number, placed: PlacedPart, at: number) => Point,
  length: (source: number, placed: PlacedPart) => number,
): Point[] {
  const bySource = new Map<number, number[]>();
  rail.detours.forEach((detour, n) =>
    bySource.set(detour.source, [...(bySource.get(detour.source) ?? []), n]),
  );
  const anchors: Point[] = rail.detours.map(() => ({ x: 0, y: 0 }));
  for (const [source, detours] of bySource) {
    const placed = parts.get(source);
    if (placed === undefined) {
      continue;
    }
    const span = length(source, placed);
    [...detours]
      .sort((a, b) => rank(a) - rank(b))
      .forEach((n, i) => {
        anchors[n] = along(source, placed, (span * (2 * i + 1)) / (2 * detours.length));
      });
  }
  return anchors;
}

/**
 * Put the libraries on a rail along the top of the sheet, above all that the layout placed, and route each detour:
 * a stub up from the top of its part, then up to the channel under the rail, across, and up into its library.
 *
 * The stubs of a part share its top edge, in the order of their libraries. Each library stands as near as it can
 * above the middle of the parts that call it, in that order, without overlapping the one before it.
 */
function topRail(base: Layout, rail: Rail): Layout {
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

  const top = (rank: (n: number) => number): Point[] =>
    anchorsOf(
      rail,
      parts,
      rank,
      (_, placed, x) => ({ x: Math.round(placed.x + x), y: placed.y }),
      (_, placed) => placed.w,
    );
  const libraryOrder = new Map(rail.parts.map((part, n) => [part.index, n]));
  let anchors = top((n) => libraryOrder.get(at(rail.detours, n).target) ?? 0);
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
  anchors = top((n) => centre(at(rail.detours, n).target));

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
    ...base,
    width,
    height: base.height + dy,
    parts,
    groups,
    routes,
    stubs,
    rail: { x1: PAD / 2, y1: busY, x2: width - PAD / 2, y2: busY },
  };
}

/**
 * In portrait, put the libraries on a rail down the right of the sheet, right of all that the layout placed, and
 * route each detour: a stub out from the right of its part, then right to the channel left of the rail, along it,
 * and right into its library. What the layout placed stays where it is.
 *
 * The stubs of a part share its right edge, in the order of their libraries; a part with rows keeps them in its band,
 * clear of the rows' ports. Each library stands as near as it can beside the middle of the parts that call it, in
 * that order, without overlapping the one above it.
 */
function sideRail(base: Layout, rail: Rail): Layout {
  const parts = new Map(base.parts);
  const routes = new Map(base.routes);
  // The layout's own width keeps the tags of the stubs in it: the rail stands a channel right of them.
  const busX = base.width - PAD + CHANNEL;
  const left = busX + BUS_GAP;
  const side = (rank: (n: number) => number): Point[] =>
    anchorsOf(
      rail,
      parts,
      rank,
      (_, placed, y) => ({ x: placed.x + placed.w, y: Math.round(placed.y + y) }),
      (source, placed) => (rail.rowed.has(source) ? BAND : placed.h),
    );
  const libraryOrder = new Map(rail.parts.map((part, n) => [part.index, n]));
  let anchors = side((n) => libraryOrder.get(at(rail.detours, n).target) ?? 0);
  const wanted = new Map<number, number>();
  for (const part of rail.parts) {
    const ys = rail.detours.flatMap((detour, n) =>
      detour.target === part.index && parts.has(detour.source) ? [at(anchors, n).y] : [],
    );
    wanted.set(part.index, ys.length ? ys.reduce((sum, y) => sum + y, 0) / ys.length : RAIL_HEAD);
  }
  let bottom = RAIL_HEAD - GAP;
  for (const part of [...rail.parts].sort(
    (a, b) => (wanted.get(a.index) ?? 0) - (wanted.get(b.index) ?? 0),
  )) {
    const y = Math.round(Math.max((wanted.get(part.index) ?? 0) - part.h / 2, bottom + GAP));
    parts.set(part.index, { x: left, y, w: part.w, h: part.h, ports: new Map() });
    bottom = y + part.h;
  }
  const centre = (index: number): number => {
    const placed = parts.get(index);
    return placed === undefined ? 0 : placed.y + placed.h / 2;
  };
  anchors = side((n) => centre(at(rail.detours, n).target));

  const stubs = new Map<string, Stub>();
  rail.detours.forEach((detour, n) => {
    const library = parts.get(detour.target);
    if (!parts.has(detour.source) || library === undefined) {
      return;
    }
    const anchor = at(anchors, n);
    const knee = { x: anchor.x + STUB, y: anchor.y };
    const across = busX - 10 - (n % 4) * 5;
    const y = Math.round(centre(detour.target));
    stubs.set(detour.id, { anchor, knee });
    routes.set(detour.id, {
      sections: [[anchor, { x: across, y: anchor.y }, { x: across, y }, { x: library.x, y }]],
      junctions: [],
    });
  });
  const widest = Math.max(TITLE_WIDTH, ...rail.parts.map((part) => part.w));
  const height = Math.max(base.height, bottom + PAD);
  return {
    ...base,
    width: left + widest + PAD,
    height,
    parts,
    routes,
    stubs,
    rail: { x1: busX, y1: PAD / 2, x2: busX, y2: height - PAD / 2 },
  };
}
