import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs/lib/elk-api.js';
import type { Graph, Orientation, Point } from './model';
import { BOUNDARY, BOUNDARY_PADDING, tagRoom } from './model';
import { railLayout } from './rail';

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PlacedPart extends Box {
  readonly ports: ReadonlyMap<string, Point>;
}

export interface PlacedGroup extends Box {
  readonly title: string;
}

export interface Route {
  readonly sections: readonly (readonly Point[])[];
  readonly junctions: readonly Point[];
}

/** A detour's stub: from the top of its part (`anchor`) up to where its loop turns back (`knee`); in portrait, from its right. */
export interface Stub {
  readonly anchor: Point;
  readonly knee: Point;
}

/** The line of the rail: under the libraries along the top of the sheet, or in portrait left of them down its right. */
export interface RailLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface Layout {
  readonly orientation: Orientation;
  readonly width: number;
  readonly height: number;
  readonly parts: ReadonlyMap<number, PlacedPart>;
  readonly groups: ReadonlyMap<string, PlacedGroup>;
  readonly routes: ReadonlyMap<string, Route>;
  readonly stubs: ReadonlyMap<string, Stub>;
  readonly rail: RailLine | null;
}

/**
 * Runs ELK on a graph, turns its nested, relative result into absolute positions, and puts the libraries on the rail.
 * A graph with a frame gets its boundary here, round the parts inside it.
 */
export class LayoutEngine {
  private readonly elk = new ELK();

  async arrange(graph: Graph): Promise<Layout> {
    const laid = await this.elk.layout(graph.root);
    const parts = new Map<number, PlacedPart>();
    const groups = new Map<string, PlacedGroup>();
    const place = (node: ElkNode, ox: number, oy: number): void => {
      for (const child of node.children ?? []) {
        const x = ox + (child.x ?? 0);
        const y = oy + (child.y ?? 0);
        const box = { x, y, w: child.width ?? 0, h: child.height ?? 0 };
        if (child.id.startsWith('g:')) {
          groups.set(child.id, { ...box, title: graph.titles.get(child.id) ?? '' });
          place(child, x, y);
          continue;
        }
        const index = Number(child.id.slice(1));
        // The room kept for the tags of its detours is no port to draw.
        const ports = new Map(
          (child.ports ?? [])
            .filter((port) => port.id !== tagRoom(index))
            .map((port) => [port.id, { x: port.x ?? 0, y: port.y ?? 0 }]),
        );
        parts.set(index, { ...box, ports });
      }
    };
    place(laid, 0, 0);
    const inside = (graph.frame?.members ?? []).flatMap((index) => parts.get(index) ?? []);
    if (inside.length > 0) {
      const left = Math.min(...inside.map((p) => p.x)) - BOUNDARY_PADDING.left;
      const top = Math.min(...inside.map((p) => p.y)) - BOUNDARY_PADDING.top;
      const right = Math.max(...inside.map((p) => p.x + p.w)) + BOUNDARY_PADDING.right;
      const bottom = Math.max(...inside.map((p) => p.y + p.h)) + BOUNDARY_PADDING.bottom;
      groups.set(BOUNDARY, {
        x: left,
        y: top,
        w: right - left,
        h: bottom - top,
        title: graph.titles.get(BOUNDARY) ?? '',
      });
    }
    const routes = new Map<string, Route>();
    for (const edge of laid.edges ?? []) {
      routes.set(edge.id, {
        sections: (edge.sections ?? []).map((section) => [
          section.startPoint,
          ...(section.bendPoints ?? []),
          section.endPoint,
        ]),
        junctions: edge.junctionPoints ?? [],
      });
    }
    return railLayout(
      {
        orientation: graph.orientation,
        width: laid.width ?? 0,
        height: laid.height ?? 0,
        parts,
        groups,
        routes,
        stubs: new Map(),
        rail: null,
      },
      graph.rail,
    );
  }
}
