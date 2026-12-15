import { assert, test } from 'vitest';
import type { FlowPath, FunctionRef, Part, Sheet, SheetComparison } from './api';
import type { Layout } from './layout';
import {
  BAND,
  BOUNDARY,
  OTHER,
  ROWS_TOP,
  ROW,
  STUB,
  at,
  combine,
  detourKey,
  drawing,
  elkGraph,
  highlight,
  partRows,
  pickPart,
  pickWire,
  reference,
  standIns,
  tagRoom,
  wireKey,
} from './model';
import type { Drawing, ViewState } from './model';
import { RAIL_HEAD, RAIL_TOP, railLayout } from './rail';
import { detourTotal } from './view';

function part(changes: Partial<Part> & Pick<Part, 'id' | 'title' | 'kind' | 'role'>): Part {
  return {
    outside: false,
    file: '',
    path: '',
    service: '',
    methods: [],
    owner: '',
    layer: null,
    technology: '',
    ...changes,
  };
}

const SHEET: Sheet = {
  id: 'shop.store',
  title: 'store',
  level: 'component',
  parts: [
    part({
      id: 'shop.store.Orders',
      title: 'Orders',
      kind: 'class',
      role: 'service',
      file: 'store.py',
      path: '/shop/store.py',
      service: 'Orders',
      methods: ['run'],
    }),
    part({
      id: 'shop.store.Ledger',
      title: 'Ledger',
      kind: 'class',
      role: 'internal',
      file: 'store.py',
      path: '/shop/store.py',
      service: 'Orders',
      methods: ['read', 'write'],
    }),
    part({
      id: 'shop.store.rules',
      title: 'rules',
      kind: 'module',
      role: 'module',
      file: 'rules.py',
      path: '/shop/rules.py',
      service: 'Orders',
      methods: ['helper'],
    }),
    part({
      id: 'shop.app',
      title: 'shop.app',
      kind: 'module',
      role: 'module',
      outside: true,
      file: 'app.py',
      path: '/shop/app.py',
    }),
    part({
      id: 'library:pyoxigraph',
      title: 'pyoxigraph',
      kind: 'library',
      role: 'library',
      outside: true,
    }),
  ],
  calls: [
    {
      source: 0,
      source_method: 'run',
      target: 1,
      target_method: 'read',
      count: 2,
      lines: [4, 6],
      requests: [],
    },
    {
      source: 0,
      source_method: 'run',
      target: 1,
      target_method: 'write',
      count: 1,
      lines: [7],
      requests: [],
    },
    {
      source: 1,
      source_method: 'read',
      target: 2,
      target_method: 'helper',
      count: 1,
      lines: [12],
      requests: [],
    },
    {
      source: 3,
      source_method: '',
      target: 0,
      target_method: 'run',
      count: 1,
      lines: [],
      requests: [],
    },
    {
      source: 1,
      source_method: 'write',
      target: 4,
      target_method: '',
      count: 1,
      lines: [],
      requests: [],
    },
  ],
};
const FUNCTIONS: FunctionRef[] = [
  { part: 'shop.store.Orders', method: 'run' },
  { part: 'shop.store.Ledger', method: 'read' },
  { part: 'shop.store.rules', method: 'helper' },
];
const FLOW: FlowPath = {
  test: 'tests/test_store.py::test_an_order_reads_the_ledger',
  name: 'tests/test_store.py::test_an_order_reads_the_ledger',
  outcome: 'passed',
  edges: [
    [-1, 0, 1],
    [0, 1, 1],
    [1, 2, 1],
  ],
  raises: [],
  detours: [],
};

function state(changes: Partial<ViewState> = {}): ViewState {
  return {
    grouping: 'none',
    expanded: new Set<number>(),
    flow: null,
    orientation: 'landscape',
    ...changes,
  };
}

function wires(d: Drawing): string[] {
  return d.wires.map((w) => `${w.sourcePort} > ${w.targetPort}${w.lit ? ' lit' : ''}`);
}

test('collapsed parts have one wire per pair, with a port per neighbour, outside parts as any other', () => {
  const d = drawing(SHEET, state(), FUNCTIONS);
  assert.deepEqual(wires(d), [
    '0|e|c1 > 1|w|c0',
    '1|e|c2 > 2|w|c1',
    '3|e|c0 > 0|w|c3',
    '1|n|4 > 4|s|1',
  ]);
  assert.deepEqual(d.rows, [null, null, null, null, null]);
});

test('an expanded part shows its methods as rows and takes each call at its method', () => {
  const d = drawing(SHEET, state({ expanded: new Set([1]) }), FUNCTIONS);
  assert.deepEqual(d.rows[1], ['read', 'write']);
  assert.deepEqual(wires(d), [
    '0|e|c1 > 1|w|read',
    '0|e|c1 > 1|w|write',
    '1|e|read > 2|w|c1',
    '3|e|c0 > 0|w|c3',
    '1|n|4 > 4|s|1',
  ]);
});

test('a box without methods shows no rows, even when asked to expand', () => {
  const d = drawing(SHEET, state({ expanded: new Set([3, 4]) }), FUNCTIONS);
  assert.deepEqual([d.rows[3], d.rows[4]], [null, null]);
});

test('a flow details only its own calls, and gathers the others on the other-methods row', () => {
  const d = drawing(SHEET, state({ flow: FLOW }), FUNCTIONS);
  assert.deepEqual(d.rows.slice(0, 3), [['run', OTHER], ['read', OTHER], ['helper']]);
  assert.deepEqual(wires(d).slice(0, 3), [
    '0|e|run > 1|w|read lit',
    `0|e|${OTHER} > 1|w|${OTHER}`,
    '1|e|read > 2|w|helper lit',
  ]);
  assert.strictEqual(d.facts?.entries.has('0|run'), true);
});

test('a part with rows fixes each port at the height of its row', () => {
  const d = drawing(SHEET, state({ expanded: new Set([1]) }), FUNCTIONS);
  const boundary = elkGraph(d, state({ expanded: new Set([1]) }), new Map()).root.children?.find(
    (node) => node.id === BOUNDARY,
  );
  const ledger = boundary?.children?.find((node) => node.id === 'p1');
  assert.deepEqual(
    ledger?.ports?.map((port) => [port.id, port.y]),
    [
      ['1|w|read', ROWS_TOP],
      ['1|w|write', ROWS_TOP + ROW],
      ['1|e|read', ROWS_TOP],
    ],
  );
});

test('the folder is a boundary round the parts inside it, and what is outside stands round it', () => {
  const graph = elkGraph(drawing(SHEET, state(), FUNCTIONS), state(), new Map());
  assert.deepEqual(
    graph.root.children?.map((node) => node.id),
    [BOUNDARY, 'p3'],
  );
  assert.deepEqual(
    graph.root.children?.[0]?.children?.map((node) => node.id),
    ['p0', 'p1', 'p2'],
  );
  assert.strictEqual(graph.titles.get(BOUNDARY), 'store');
});

test('at the context level the folder is a part of its own, with no boundary', () => {
  const context: Sheet = {
    id: 'shop',
    title: 'shop',
    level: 'context',
    parts: [
      part({ id: 'shop', title: 'shop', kind: 'package', role: 'package' }),
      part({
        id: 'library:fastapi',
        title: 'fastapi',
        kind: 'library',
        role: 'library',
        outside: true,
      }),
    ],
    calls: [
      {
        source: 0,
        source_method: '',
        target: 1,
        target_method: '',
        count: 7,
        lines: [],
        requests: [],
      },
    ],
  };
  const graph = elkGraph(drawing(context, state(), []), state(), new Map());
  assert.deepEqual(
    graph.root.children?.map((node) => node.id),
    ['p0'],
  );
  assert.deepEqual(
    graph.rail.parts.map((found) => found.index),
    [1],
  );
  assert.deepEqual(
    [reference(at(context.parts, 0), 0), reference(at(context.parts, 1), 1)],
    ['F1', 'L2'],
  );
});

test('a part with no call is drawn too, as a folder holds it whether or not it calls', () => {
  const lone: Sheet = {
    ...SHEET,
    level: 'container',
    parts: [
      ...SHEET.parts,
      part({ id: 'shop.store.idle', title: 'idle', kind: 'module', role: 'module' }),
    ],
  };
  const boundary = elkGraph(
    drawing(lone, state(), FUNCTIONS),
    state(),
    new Map(),
  ).root.children?.find((node) => node.id === BOUNDARY);
  assert.strictEqual(
    boundary?.children?.some((node) => node.id === 'p5'),
    true,
  );
});

test('grouping by role frames the parts inside the boundary, in the order views, services, internal classes, modules', () => {
  const page = part({
    id: 'shop.store.Page',
    title: 'Page',
    kind: 'class',
    role: 'view',
    file: 'page.ts',
    path: '/shop/page.ts',
    service: 'Orders',
  });
  const shown: Sheet = { ...SHEET, parts: [...SHEET.parts, page] };
  const graph = elkGraph(
    drawing(shown, state({ grouping: 'role' }), FUNCTIONS),
    state({ grouping: 'role' }),
    new Map(),
  );
  const boundary = graph.root.children?.find((node) => node.id === BOUNDARY);
  const groups = boundary?.children?.map((node) => [
    node.id,
    node.layoutOptions?.['elk.partitioning.partition'],
  ]);
  assert.deepEqual(groups?.sort(), [
    ['g:internal', '2'],
    ['g:module', '3'],
    ['g:service', '1'],
    ['g:view', '0'],
  ]);
  assert.strictEqual(boundary?.layoutOptions?.['elk.partitioning.activate'], 'true');
  assert.strictEqual(graph.titles.get('g:internal'), 'Internal classes');
  assert.strictEqual(graph.titles.get('g:view'), 'Views');
});

/** The shop folder at the Container level: app, store and ports in three layers, and a library outside. */
const LAYERED: Sheet = {
  id: 'shop',
  title: 'shop',
  level: 'container',
  parts: [
    part({ id: 'shop.app', title: 'app', kind: 'module', role: 'module', layer: 1 }),
    part({ id: 'shop.store', title: 'store', kind: 'module', role: 'module', layer: 2 }),
    part({ id: 'shop.ports', title: 'ports', kind: 'module', role: 'module', layer: 3 }),
    part({ id: 'api', title: 'api', kind: 'package', role: 'package', outside: true }),
    part({
      id: 'library:fastapi',
      title: 'fastapi',
      kind: 'library',
      role: 'library',
      outside: true,
    }),
  ],
  calls: [
    {
      source: 0,
      source_method: '',
      target: 1,
      target_method: '',
      count: 3,
      lines: [],
      requests: [],
    },
    {
      source: 2,
      source_method: '',
      target: 1,
      target_method: '',
      count: 1,
      lines: [],
      requests: [],
    },
    {
      source: 3,
      source_method: '',
      target: 0,
      target_method: '',
      count: 1,
      lines: [],
      requests: [],
    },
    {
      source: 0,
      source_method: '',
      target: 4,
      target_method: '',
      count: 2,
      lines: [],
      requests: [],
    },
  ],
};

test('each layer inside the folder is a partition, so the layers stand as columns, the top layer first', () => {
  const d = drawing(LAYERED, state(), []);
  assert.deepEqual(d.layers, [1, 2, 3, null, null]);
  const graph = elkGraph(d, state(), new Map());
  assert.strictEqual(graph.root.layoutOptions?.['elk.partitioning.activate'], 'true');
  // ELK keeps partitions only without hierarchy: the page draws the boundary round the parts inside.
  assert.deepEqual(
    graph.root.children?.map((node) => [
      node.id,
      node.layoutOptions?.['elk.partitioning.partition'],
    ]),
    [
      ['p0', '1'],
      ['p1', '2'],
      ['p2', '3'],
      ['p3', '0'],
    ],
  );
  assert.deepEqual(graph.frame?.members, [0, 1, 2]);
  assert.strictEqual(graph.titles.get(BOUNDARY), 'shop');
});

test('a wire up a layer says so, and a wire to or from outside the folder goes up none', () => {
  const d = drawing(LAYERED, state(), []);
  assert.deepEqual(
    d.wires.map((w) => [w.sourcePort, w.rises]),
    [
      ['0|e|c1', false],
      ['2|e|c1', true],
      ['3|e|c0', false],
      ['0|n|4', false],
    ],
  );
});

test('groups take the place of the layers', () => {
  const graph = elkGraph(
    drawing(LAYERED, state({ grouping: 'role' }), []),
    state({ grouping: 'role' }),
    new Map(),
  );
  assert.strictEqual(graph.frame, null);
  const boundary = graph.root.children?.find((node) => node.id === BOUNDARY);
  assert.deepEqual(
    boundary?.children?.map((node) => [
      node.id,
      node.layoutOptions?.['elk.partitioning.partition'],
    ]),
    [['g:module', '3']],
  );
  assert.deepEqual(
    boundary?.children?.[0]?.children?.map(
      (node) => node.layoutOptions?.['elk.partitioning.partition'],
    ),
    [undefined, undefined, undefined],
  );
});

test('a folder that names what it is made with has room for it under its title', () => {
  const made: Sheet = {
    ...LAYERED,
    parts: LAYERED.parts.map((found) =>
      found.id === 'api' ? { ...found, technology: 'TypeScript, Angular' } : found,
    ),
  };
  const sizes = (sheet: Sheet): (readonly [number, number])[] => {
    const graph = elkGraph(drawing(sheet, state(), []), state(), new Map());
    return (graph.root.children ?? [])
      .filter((node) => node.id === 'p3')
      .map((node) => [node.width ?? 0, node.height ?? 0] as const);
  };
  assert.deepEqual(sizes(LAYERED), [[96, 30]]);
  assert.deepEqual(sizes(made), [[151, 44]]);
});

test('a wire that carries a request goes over HTTP, and a wire of calls within a program does not', () => {
  const asked: Sheet = {
    ...LAYERED,
    calls: [
      {
        source: 3,
        source_method: '',
        target: 0,
        target_method: '',
        count: 2,
        lines: [],
        requests: ['GET /orders', 'POST /orders/{item}'],
      },
      {
        source: 0,
        source_method: '',
        target: 1,
        target_method: '',
        count: 3,
        lines: [],
        requests: [],
      },
    ],
  };
  const d = drawing(asked, state(), []);
  assert.deepEqual(
    d.wires.map((wire) => [wire.source, wire.target, wire.http]),
    [
      [3, 0, true],
      [0, 1, false],
    ],
  );
  assert.deepEqual(d.wires[0]?.calls[0]?.requests, ['GET /orders', 'POST /orders/{item}']);
});

test('a wire knows the calls it carries, so the panel can list them', () => {
  const d = drawing(SHEET, state(), FUNCTIONS);
  assert.deepEqual(
    d.wires[0]?.calls.map(
      (call) => `${call.source_method}>${call.target_method} ${call.lines.join(',')}`,
    ),
    ['run>read 4,6', 'run>write 7'],
  );
});

test('in a comparison a wire takes the status of its calls, and changed when they differ', () => {
  const comparison: SheetComparison = {
    base: 'v1',
    head: 'v2',
    sheet: SHEET,
    parts: SHEET.parts.map(() => ({ status: 'same', methods: {}, doc: false, changes: 0 })),
    calls: ['added', 'removed', 'added', 'removed', 'same'],
  };
  const d = drawing(SHEET, state(), FUNCTIONS, comparison);
  assert.deepEqual(
    d.wires.map((w) => combine(w.statuses)),
    ['changed', 'added', 'removed', 'same'],
  );
});

test('in a comparison a box that holds parts says what they did, and changed where they differ', () => {
  const statuses = ['same', 'same', 'added', 'changed', 'same'] as const;
  const comparison: SheetComparison = {
    base: 'v1',
    head: 'v2',
    sheet: SHEET,
    parts: SHEET.parts.map((_, index) => ({
      status: statuses[index] ?? 'same',
      methods: {},
      doc: false,
      changes: 0,
    })),
    calls: SHEET.calls.map(() => 'same'),
  };
  // The neighbour outside (shop.app) changed, but is not held by the boundary.
  const byFile = drawing(SHEET, state({ grouping: 'file' }), FUNCTIONS, comparison).frames;
  assert.deepEqual(Object.fromEntries(byFile), {
    [BOUNDARY]: 'changed',
    'g:/shop/store.py': 'same',
    'g:/shop/rules.py': 'added',
  });
  // A module's own code changed where only its classes stand: the box holding them changed.
  const own = drawing(SHEET, state({ grouping: 'file' }), FUNCTIONS, {
    ...comparison,
    loose: ['shop.store'],
  }).frames;
  assert.equal(own.get('g:/shop/store.py'), 'changed');
  const none = comparison.parts.map((change) => ({ ...change, status: 'same' as const }));
  const same = drawing(SHEET, state(), FUNCTIONS, { ...comparison, parts: none }).frames;
  assert.deepEqual(Object.fromEntries(same), { [BOUNDARY]: 'same' });
  assert.equal(drawing(SHEET, state(), FUNCTIONS).frames.size, 0);
});

test('a flow finds its parts by id, so it also fits a sheet merged from two states', () => {
  const merged: Sheet = {
    ...SHEET,
    parts: [{ ...at(SHEET.parts, 2), id: 'shop.store.gone' }, ...SHEET.parts],
  };
  const d = drawing(merged, state({ flow: FLOW }), FUNCTIONS);
  assert.deepEqual([...(d.facts?.rows.keys() ?? [])], [1, 2, 3]);
});

const CONTAINER: Sheet = {
  id: 'backend',
  title: 'backend',
  level: 'container',
  parts: [
    part({ id: 'backend.services', title: 'services', kind: 'package', role: 'package' }),
    part({ id: 'backend.vocabulary', title: 'vocabulary', kind: 'module', role: 'module' }),
    part({ id: 'api', title: 'api', kind: 'package', role: 'package', outside: true }),
  ],
  calls: [
    {
      source: 2,
      source_method: '',
      target: 0,
      target_method: '',
      count: 1,
      lines: [],
      requests: [],
    },
    {
      source: 0,
      source_method: '',
      target: 1,
      target_method: '',
      count: 2,
      lines: [],
      requests: [],
    },
  ],
};
const COMPONENT: Sheet = {
  id: 'backend',
  title: 'backend',
  level: 'component',
  parts: [
    part({
      id: 'backend.services.store.Store',
      title: 'Store',
      kind: 'class',
      role: 'service',
      methods: ['add'],
    }),
    part({
      id: 'backend.services.store.Audit',
      title: 'Audit',
      kind: 'class',
      role: 'internal',
      methods: ['note'],
    }),
    part({
      id: 'backend.vocabulary',
      title: 'vocabulary',
      kind: 'module',
      role: 'module',
      methods: ['word'],
    }),
    part({ id: 'api', title: 'api', kind: 'package', role: 'package', outside: true }),
  ],
  calls: [
    {
      source: 3,
      source_method: '',
      target: 0,
      target_method: 'add',
      count: 1,
      lines: [],
      requests: [],
    },
    {
      source: 0,
      source_method: 'add',
      target: 2,
      target_method: 'word',
      count: 2,
      lines: [3],
      requests: [],
    },
  ],
};

test('a part selected a level down stays lit a level up as the part that holds it', () => {
  const container = drawing(CONTAINER, state(), []);
  assert.deepEqual(highlight({ part: 'backend.services.store.Store' }, container), {
    parts: [0],
    wires: [],
  });
  assert.deepEqual(highlight({ part: 'api' }, container), { parts: [2], wires: [] });
});

test('a folder selected a level up stays lit a level down as every part it holds', () => {
  const component = drawing(COMPONENT, state(), []);
  assert.deepEqual(highlight({ part: 'backend.services' }, component), {
    parts: [0, 1],
    wires: [],
  });
  assert.deepEqual(standIns(COMPONENT, 'backend'), [0, 1, 2]);
});

test("the top folder's own box holds all but the libraries", () => {
  assert.deepEqual(
    standIns(
      {
        ...COMPONENT,
        parts: [
          ...COMPONENT.parts,
          part({
            id: 'library:pymongo',
            title: 'pymongo',
            kind: 'library',
            role: 'library',
            outside: true,
          }),
        ],
      },
      '*',
    ),
    [0, 1, 2, 3],
  );
});

test('a wire stays lit as the wires between what stands for its ends', () => {
  const component = drawing(COMPONENT, state(), []);
  const container = drawing(CONTAINER, state(), []);
  const chosen = pickWire(component, at(component.wires, 1));
  assert.deepEqual(chosen, { wire: ['backend.services.store.Store', 'backend.vocabulary'] });
  assert.deepEqual(highlight(chosen, container), {
    parts: [],
    wires: [wireKey(at(container.wires, 1))],
  });
  assert.deepEqual(highlight(pickWire(container, at(container.wires, 0)), component), {
    parts: [],
    wires: [wireKey(at(component.wires, 0))],
  });
});

test('a wire whose ends one part holds stays lit as that part, and a selection with nothing to stand for it lights none', () => {
  const context: Sheet = {
    ...CONTAINER,
    level: 'context',
    parts: [part({ id: 'backend', title: 'backend', kind: 'package', role: 'package' })],
    calls: [],
  };
  const d = drawing(context, state(), []);
  assert.deepEqual(highlight({ wire: ['backend.services.store.Store', 'backend.vocabulary'] }, d), {
    parts: [0],
    wires: [],
  });
  assert.strictEqual(highlight({ part: 'common.clock' }, d), null);
  assert.deepEqual(pickPart(d, 0), { part: 'backend' });
});

test('a call into a library is a detour from the top of its part, which the layout leaves to the rail', () => {
  const d = drawing(SHEET, state({ expanded: new Set([1]) }), FUNCTIONS);
  const detour = d.wires.find((w) => w.detour);
  assert.deepEqual([detour?.source, detour?.target, [...(detour?.methods ?? [])]], [1, 4, ['']]);
  assert.strictEqual(d.sides[1]?.east.has('1|e|write'), false);
  const graph = elkGraph(d, state({ expanded: new Set([1]) }), new Map());
  assert.strictEqual(
    graph.root.edges?.some((edge) => edge.id === detour?.id),
    false,
  );
  assert.deepEqual(
    graph.rail.detours.map((w) => w.id),
    [detour?.id],
  );
  assert.deepEqual(
    graph.rail.parts.map((found) => found.index),
    [4],
  );
});

test('a library shows no rows, though it has the functions the sheet calls', () => {
  const sheet: Sheet = {
    ...SHEET,
    parts: SHEET.parts.map((found) =>
      found.kind === 'library' ? { ...found, methods: ['Store.query'] } : found,
    ),
  };
  assert.strictEqual(drawing(sheet, state({ expanded: new Set([4]) }), FUNCTIONS).rows[4], null);
});

test('a flow lights a detour with what it measured, and warms the library', () => {
  const flow: FlowPath = {
    ...FLOW,
    edges: [...FLOW.edges, [0, 1, 1]],
    detours: [
      {
        caller: 1,
        library: 'pyoxigraph',
        function: 'Store.query',
        count: 3,
        seconds: 0.004,
        returns: ['pyoxigraph.QuerySolutions'],
        raises: [],
      },
      {
        caller: 1,
        library: 'pyoxigraph',
        function: 'Store.add',
        count: 1,
        seconds: null,
        returns: [],
        raises: [],
      },
      {
        caller: 1,
        library: 'requests',
        function: 'get',
        count: 1,
        seconds: 0.2,
        returns: [],
        raises: [],
      },
    ],
  };
  const d = drawing(SHEET, state({ flow }), FUNCTIONS);
  const detour = d.wires.find((w) => w.detour);
  assert.strictEqual(detour?.lit, 4);
  assert.deepEqual(
    d.facts?.detours.get(detourKey(1, 4))?.map((found) => found.function),
    ['Store.query', 'Store.add'],
  );
  assert.deepEqual([...(d.facts?.rows.get(4) ?? [])], ['Store.query', 'Store.add']);
  assert.strictEqual(detourTotal(d.facts?.detours.get(detourKey(1, 4)) ?? []), '×4 · 4.00 ms');
});

test('the rail puts each library above the parts that call it, and moves the rest down below it', () => {
  const d = drawing(SHEET, state(), FUNCTIONS);
  const graph = elkGraph(d, state(), new Map());
  const placed = (x: number, y: number, w: number) => ({ x, y, w, h: 30, ports: new Map() });
  const base: Layout = {
    orientation: 'landscape',
    width: 600,
    height: 300,
    parts: new Map([
      [0, placed(50, 50, 100)],
      [1, placed(300, 50, 120)],
      [2, placed(300, 150, 100)],
      [3, placed(50, 150, 100)],
    ]),
    groups: new Map(),
    routes: new Map([
      [
        'w0',
        {
          sections: [
            [
              { x: 150, y: 65 },
              { x: 300, y: 65 },
            ],
          ],
          junctions: [],
        },
      ],
    ]),
    stubs: new Map(),
    rail: null,
  };
  const laid = railLayout(base, graph.rail);
  const library = laid.parts.get(4);
  const ledger = laid.parts.get(1);
  const detour = at(graph.rail.detours, 0);
  assert.strictEqual(library?.y, RAIL_TOP);
  assert.ok(ledger !== undefined && library !== undefined && ledger.y > library.y + library.h);
  const centre = Math.round((library?.x ?? 0) + (library?.w ?? 0) / 2);
  assert.ok(Math.abs(centre - 360) <= 1);
  assert.deepEqual(laid.stubs.get(detour.id), {
    anchor: { x: 360, y: ledger?.y },
    knee: { x: 360, y: (ledger?.y ?? 0) - STUB },
  });
  assert.strictEqual(laid.routes.get('w0')?.sections[0]?.[0]?.y, 65 + ((ledger?.y ?? 0) - 50));
  assert.strictEqual(laid.height, 300 + ((ledger?.y ?? 0) - 50));
  assert.deepEqual(laid.routes.get(detour.id)?.sections[0]?.at(-1), {
    x: centre,
    y: (library?.y ?? 0) + (library?.h ?? 0),
  });
});

test('in portrait the calls run down: a part takes them at its top and sends them from its bottom', () => {
  const portrait = state({ orientation: 'portrait' });
  const graph = elkGraph(drawing(SHEET, portrait, FUNCTIONS), portrait, new Map());
  assert.strictEqual(graph.root.layoutOptions?.['elk.direction'], 'DOWN');
  const orders = graph.root.children?.[0]?.children?.find((node) => node.id === 'p0');
  assert.deepEqual(
    orders?.ports?.map((port) => [port.id, port.layoutOptions?.['elk.port.side']]),
    [
      ['0|w|c3', 'NORTH'],
      ['0|e|c1', 'SOUTH'],
    ],
  );
  assert.strictEqual(
    elkGraph(drawing(SHEET, state(), FUNCTIONS), state(), new Map()).root.layoutOptions?.[
      'elk.direction'
    ],
    'RIGHT',
  );
});

test('in portrait a part with rows still takes each call at its row, at its side', () => {
  const portrait = state({ orientation: 'portrait', expanded: new Set([1]) });
  const graph = elkGraph(drawing(SHEET, portrait, FUNCTIONS), portrait, new Map());
  const ledger = graph.root.children?.[0]?.children?.find((node) => node.id === 'p1');
  assert.deepEqual(
    ledger?.ports?.map((port) => [port.id, port.layoutOptions?.['elk.port.side'], port.y]),
    [
      ['1|w|read', 'WEST', ROWS_TOP],
      ['1|w|write', 'WEST', ROWS_TOP + ROW],
      ['1|e|read', 'EAST', ROWS_TOP],
      [tagRoom(1), 'EAST', 0],
    ],
  );
});

test('in portrait a part keeps room at its right for the tags of its detours, and is tall enough for them', () => {
  const portrait = state({ orientation: 'portrait' });
  const graph = elkGraph(drawing(SHEET, portrait, FUNCTIONS), portrait, new Map());
  const ledger = graph.root.children?.[0]?.children?.find((node) => node.id === 'p1');
  const room = ledger?.ports?.find((port) => port.id === tagRoom(1));
  assert.strictEqual(room?.layoutOptions?.['elk.port.side'], 'EAST');
  // The stub, and "pyoxigraph" beside it.
  assert.ok((room?.width ?? 0) >= STUB + 'pyoxigraph'.length * 5);
  assert.ok((ledger?.height ?? 0) >= 19);
  // Landscape keeps the tags above the part, in the room between parts.
  const flat = elkGraph(drawing(SHEET, state(), FUNCTIONS), state(), new Map());
  assert.strictEqual(
    flat.root.children?.[0]?.children
      ?.flatMap((node) => node.ports ?? [])
      .some((port) => port.id === tagRoom(1)),
    false,
  );
});

test('each layer inside the folder stands as a row in portrait, the top layer at the top', () => {
  const portrait = state({ orientation: 'portrait' });
  const graph = elkGraph(drawing(LAYERED, portrait, []), portrait, new Map());
  assert.strictEqual(graph.root.layoutOptions?.['elk.direction'], 'DOWN');
  assert.strictEqual(graph.root.layoutOptions?.['elk.partitioning.activate'], 'true');
  assert.deepEqual(graph.frame?.members, [0, 1, 2]);
});

test('in portrait the rail stands down the right, each library beside the parts that call it, and moves nothing', () => {
  const portrait = state({ orientation: 'portrait' });
  const graph = elkGraph(drawing(SHEET, portrait, FUNCTIONS), portrait, new Map());
  const placed = (x: number, y: number, w: number, h = 30) => ({ x, y, w, h, ports: new Map() });
  const base: Layout = {
    orientation: 'portrait',
    width: 400,
    height: 600,
    parts: new Map([
      [0, placed(50, 50, 100)],
      [1, placed(50, 300, 120, 40)],
      [2, placed(200, 500, 100)],
      [3, placed(200, 50, 100)],
    ]),
    groups: new Map(),
    routes: new Map(),
    stubs: new Map(),
    rail: null,
  };
  const laid = railLayout(base, graph.rail);
  const library = laid.parts.get(4);
  const ledger = laid.parts.get(1);
  const detour = at(graph.rail.detours, 0);
  assert.deepEqual(ledger, base.parts.get(1));
  // Right of what the layout placed, beside the middle of the part's right edge.
  assert.ok(library !== undefined && library.x > 400 - 50);
  assert.strictEqual(Math.round((library?.y ?? 0) + (library?.h ?? 0) / 2), 320);
  assert.deepEqual(laid.stubs.get(detour.id), {
    anchor: { x: 170, y: 320 },
    knee: { x: 170 + STUB, y: 320 },
  });
  assert.deepEqual(laid.routes.get(detour.id)?.sections[0]?.at(-1), { x: library?.x, y: 320 });
  assert.strictEqual(laid.rail?.x1, laid.rail?.x2);
  assert.ok(laid.width >= (library?.x ?? 0) + (library?.w ?? 0));
  assert.strictEqual(laid.height, 600);

  // With its rows shown, a part keeps its stubs in its band, clear of the rows' ports; a library stands no higher than
  // the rail's head.
  const rowed = { ...graph.rail, rowed: new Set([1]) };
  const high: Layout = { ...base, parts: new Map([...base.parts, [1, placed(50, 20, 120, 80)]]) };
  const banded = railLayout(high, rowed);
  assert.strictEqual(banded.stubs.get(detour.id)?.anchor.y, 20 + BAND / 2);
  assert.strictEqual(banded.parts.get(4)?.y, RAIL_HEAD);
});

test('a sheet without libraries has no rail', () => {
  const plain: Sheet = { ...SHEET, parts: SHEET.parts.slice(0, 4), calls: SHEET.calls.slice(0, 4) };
  const graph = elkGraph(drawing(plain, state(), FUNCTIONS), state(), new Map());
  const base: Layout = {
    orientation: 'landscape',
    width: 10,
    height: 10,
    parts: new Map(),
    groups: new Map(),
    routes: new Map(),
    stubs: new Map(),
    rail: null,
  };
  assert.strictEqual(railLayout(base, graph.rail), base);
});

test('the parts of a sheet as a list: inside first, by role and name, with the calls each makes and takes', () => {
  const rows = partRows(SHEET, null);
  assert.deepEqual(
    rows.map((row) => [row.ref, row.title, row.outside, row.calls]),
    [
      ['U1', 'Orders', false, 4],
      ['U2', 'Ledger', false, 5],
      ['U3', 'rules', false, 1],
      ['U4', 'shop.app', true, 1],
      ['L5', 'pyoxigraph', true, 1],
    ],
  );
  assert.isTrue(rows.every((row) => row.status === 'same'));
});

test('the list of parts says what a comparison added, changed or removed', () => {
  const comparison: SheetComparison = {
    base: 'a',
    head: 'b',
    sheet: SHEET,
    parts: SHEET.parts.map((_, index) => ({
      status: index === 1 ? 'added' : index === 2 ? 'removed' : 'same',
      methods: {},
      doc: false,
      changes: 0,
    })),
    calls: SHEET.calls.map(() => 'same'),
  };
  const status = new Map(partRows(SHEET, comparison).map((row) => [row.title, row.status]));
  assert.equal(status.get('Ledger'), 'added');
  assert.equal(status.get('rules'), 'removed');
  assert.equal(status.get('Orders'), 'same');
});
