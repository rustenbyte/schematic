import { assert, test } from 'vitest';
import { QUALIFIED, isNothing, lastName, readableTest, testFile } from './names';

function qualified(text: string): string[] {
  return [...text.matchAll(QUALIFIED)].map((match) => match[0]);
}

test('a qualified name is found whole inside a type, in Python and in TypeScript', () => {
  assert.deepEqual(qualified('tuple[cdtwee.cm.commits.Change, ...]'), ['cdtwee.cm.commits.Change']);
  assert.deepEqual(qualified('dict[str, shop.ports.Order] | None'), ['shop.ports.Order']);
  assert.deepEqual(qualified('Promise<readonly storefront.app.orders.order.Order[]>'), [
    'storefront.app.orders.order.Order',
  ]);
});

test('a file named with a dash is part of the name of what it holds', () => {
  const line = 'storefront.app.orders.order-line.OrderLine';
  assert.deepEqual(qualified(`Signal<${line} | undefined>`), [line]);
  assert.strictEqual(lastName(line), 'OrderLine');
});

test('a pytest test reads as its sentence and what it is tried with, a Playwright test as its titles', () => {
  assert.deepEqual(readableTest('tests/test_store.py::test_an_order_is_kept[tea_pot]'), {
    name: 'an order is kept',
    param: 'tea pot',
  });
  assert.deepEqual(readableTest('e2e/orders.spec.ts::orders › places an order'), {
    name: 'orders › places an order',
    param: '',
  });
});

test('a file of tests is named without what marks it one', () => {
  assert.deepEqual(testFile('tests/api/test_store.py::test_an_order_is_kept'), {
    file: 'api/test_store.py',
    folder: 'api/',
    stem: 'store',
  });
  assert.deepEqual(testFile('e2e/orders.spec.ts::orders › places an order'), {
    file: 'e2e/orders.spec.ts',
    folder: 'e2e/',
    stem: 'orders',
  });
});

test('a call that returns nothing says so in either language', () => {
  assert.deepEqual(['None', 'void', 'undefined', 'str', 'Promise<void>'].map(isNothing), [
    true,
    true,
    true,
    false,
    false,
  ]);
});
