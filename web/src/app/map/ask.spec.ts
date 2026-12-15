import { assert, test } from 'vitest';
import type { Part } from './api';
import { aboutFlow, aboutPart, aboutSheet, aboutWire } from './ask';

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

const ORDERS = part({
  id: 'shop.store.Orders',
  title: 'Orders',
  kind: 'class',
  role: 'service',
  path: '/work/shop/src/shop/store.py',
});

test('a part is named as the tools know it, with its file from the project', () => {
  assert.strictEqual(
    aboutPart(ORDERS, '/work/shop'),
    'About `shop.store.Orders` (src/shop/store.py):',
  );
  assert.strictEqual(
    aboutPart(ORDERS, '/work/shop/'),
    'About `shop.store.Orders` (src/shop/store.py):',
  );
});

test('a folder and a library say what they are', () => {
  const folder = part({
    id: 'shop.store',
    title: 'store',
    kind: 'package',
    role: 'package',
    path: '/work/shop/src/shop/store',
  });
  const library = part({
    id: 'pydantic',
    title: 'pydantic',
    kind: 'library',
    role: 'library',
    owner: 'pydantic 2.11',
  });
  assert.strictEqual(
    aboutPart(folder, '/work/shop'),
    'About the folder `shop.store` (src/shop/store):',
  );
  assert.strictEqual(
    aboutPart(library, '/work/shop'),
    'About the library `pydantic` (pydantic 2.11):',
  );
});

test('a wire names both ends and the first of its methods', () => {
  const app = part({ id: 'shop.app', title: 'app', kind: 'module', role: 'module' });
  assert.strictEqual(
    aboutWire(app, ORDERS, new Set(['save', 'find'])),
    'About the calls from `shop.app` to `shop.store.Orders` (find, save):',
  );
  assert.strictEqual(
    aboutWire(app, ORDERS, ['a', 'b', 'c', 'd', 'e', 'f', 'g']),
    'About the calls from `shop.app` to `shop.store.Orders` (a, b, c, d, e, f, …):',
  );
  assert.strictEqual(
    aboutWire(app, ORDERS, []),
    'About the calls from `shop.app` to `shop.store.Orders`:',
  );
});

test('a flow goes by its use case and its test', () => {
  const flow = {
    test: 'tests/test_orders.py::test_an_order_is_placed',
    name: 'place an order',
    outcome: 'passed',
    edges: [],
    raises: [],
    detours: [],
  };
  assert.strictEqual(
    aboutFlow(flow),
    'About the flow “place an order” (`tests/test_orders.py::test_an_order_is_placed`):',
  );
  assert.strictEqual(
    aboutFlow({ ...flow, name: flow.test }),
    'About the flow `tests/test_orders.py::test_an_order_is_placed`:',
  );
});

test('a sheet is its folder at a level', () => {
  assert.strictEqual(
    aboutSheet('shop.store', 'component'),
    'About the folder `shop.store`, as its component drawing shows it:',
  );
});
