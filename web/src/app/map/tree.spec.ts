import { assert, test } from 'vitest';
import { besideOf, childrenOf, nearestSheet, parentOf, pathTo } from './tree';

const NODES = [
  { id: '*', parent: null },
  { id: 'api', parent: '*' },
  { id: 'backend', parent: '*' },
  { id: 'backend.controllers', parent: 'backend' },
  { id: 'backend.controllers.importing', parent: 'backend.controllers' },
  { id: 'backend.services', parent: 'backend' },
] as const;

test('each folder holds its own subfolders, in the order given', () => {
  const children = childrenOf(NODES);
  assert.deepEqual(
    children.get(null)?.map((node) => node.id),
    ['*'],
  );
  assert.deepEqual(
    children.get('*')?.map((node) => node.id),
    ['api', 'backend'],
  );
  assert.deepEqual(
    children.get('backend')?.map((node) => node.id),
    ['backend.controllers', 'backend.services'],
  );
  assert.strictEqual(children.get('api'), undefined);
});

test('the path to a sheet runs from the top sheet down to it', () => {
  assert.deepEqual(
    pathTo(NODES, 'backend.controllers.importing').map((node) => node.id),
    ['*', 'backend', 'backend.controllers', 'backend.controllers.importing'],
  );
  assert.deepEqual(
    pathTo(NODES, '*').map((node) => node.id),
    ['*'],
  );
  assert.deepEqual(pathTo(NODES, 'backend.vocabulary'), []);
});

test('a flag that names a file opens the nearest folder that holds it', () => {
  assert.strictEqual(nearestSheet(NODES, 'backend.services'), 'backend.services');
  assert.strictEqual(nearestSheet(NODES, 'backend.vocabulary'), 'backend');
  assert.strictEqual(
    nearestSheet(NODES, 'backend.controllers.importing.single_run'),
    'backend.controllers.importing',
  );
  assert.strictEqual(nearestSheet(NODES, 'common'), '*');
});

test('the sheet above is the parent, and the top sheet has none', () => {
  assert.strictEqual(parentOf(NODES, 'backend.services'), 'backend');
  assert.strictEqual(parentOf(NODES, 'backend'), '*');
  assert.strictEqual(parentOf(NODES, '*'), null);
});

test('a folder opens its own sheet beside, at the same level', () => {
  assert.deepEqual(
    besideOf(
      { id: 'backend.services', kind: 'package' },
      { sheet: 'backend', level: 'container' },
      NODES,
    ),
    { sheet: 'backend.services', level: 'container' },
  );
  assert.deepEqual(
    besideOf({ id: 'api', kind: 'package' }, { sheet: 'backend', level: 'context' }, NODES),
    { sheet: 'api', level: 'context' },
  );
});

test('a file or a component opens the folder that holds it', () => {
  assert.deepEqual(
    besideOf(
      { id: 'backend.controllers.importing.single_run.SingleRun', kind: 'class' },
      { sheet: 'backend', level: 'component' },
      NODES,
    ),
    { sheet: 'backend.controllers.importing', level: 'component' },
  );
  assert.deepEqual(
    besideOf(
      { id: 'backend.vocabulary', kind: 'module' },
      { sheet: 'backend.services', level: 'component' },
      NODES,
    ),
    { sheet: 'backend', level: 'component' },
  );
});

test("what stands on its own folder's sheet opens that folder one level deeper, and Code has none deeper", () => {
  assert.deepEqual(
    besideOf({ id: 'backend', kind: 'package' }, { sheet: 'backend', level: 'context' }, NODES),
    { sheet: 'backend', level: 'container' },
  );
  assert.deepEqual(
    besideOf(
      { id: 'backend.vocabulary', kind: 'module' },
      { sheet: 'backend', level: 'container' },
      NODES,
    ),
    { sheet: 'backend', level: 'component' },
  );
  assert.strictEqual(
    besideOf({ id: 'backend.Store', kind: 'class' }, { sheet: 'backend', level: 'code' }, NODES),
    null,
  );
});

test('a library opens no sheet', () => {
  assert.strictEqual(
    besideOf(
      { id: 'library:pymongo', kind: 'library' },
      { sheet: 'backend', level: 'container' },
      NODES,
    ),
    null,
  );
});
