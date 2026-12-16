import { describe, expect, it } from 'vitest';
import type { OutlineNode } from './api';
import { holdersOf, rowOf, treeRows, treeStep } from './outline';

function node(key: string, holder: string | null, kind: OutlineNode['kind'] = 'folder', id = key): OutlineNode {
  return { key, holder, name: key.slice(key.lastIndexOf('.') + 1), kind, id };
}

/**
 * shop
 *   api            (a folder with a file)
 *     routes.py
 *   store          (a folder with a folder and a file)
 *     memory
 *     orders.py
 *       Orders     (a class with behaviour: a part of its own)
 *       Order      (a class of data: drawn by its file)
 */
const nodes: OutlineNode[] = [
  node('shop', null),
  node('shop.api', 'shop'),
  node('shop.store', 'shop'),
  node('shop.store.memory', 'shop.store'),
  node('shop.api.routes', 'shop.api', 'file'),
  node('shop.store.orders', 'shop.store', 'file'),
  node('shop.store.orders.Orders', 'shop.store.orders', 'class'),
  node('shop.store.orders.Order', 'shop.store.orders', 'class', 'shop.store.orders'),
];

function shown(expanded: string[]): string[] {
  return treeRows(nodes, new Set(expanded)).map((row) => `${'  '.repeat(row.depth)}${row.node.name}${row.holds ? (row.open ? ' -' : ' +') : ''}`);
}

describe('the tree of the schema', () => {
  it('shows the top folder open, and the others closed until they are opened', () => {
    expect(shown([])).toEqual(['shop -', '  api +', '  store +']);
  });

  it('shows what an open node holds under it: its subfolders, then its files', () => {
    expect(shown(['shop.store', 'shop.store.orders'])).toEqual([
      'shop -',
      '  api +',
      '  store -',
      '    memory',
      '    orders -',
      '      Orders',
      '      Order',
    ]);
  });

  it('keeps a node out of sight while a node above it is closed, whatever it was left as', () => {
    expect(shown(['shop.store.orders'])).toEqual(['shop -', '  api +', '  store +']);
  });

  it('says of each row what is marked for it', () => {
    const marks = new Map([['shop.store', { count: '3', status: 'changed' as const }]]);
    const rows = treeRows(nodes, new Set(), marks);
    expect(rows.map((row) => [row.node.key, row.count, row.status])).toEqual([
      ['shop', '', 'same'],
      ['shop.api', '', 'same'],
      ['shop.store', '3', 'changed'],
    ]);
  });

  it('keeps a node whose holder is not in the tree, at the top', () => {
    const rows = treeRows([node('shop', null), node('lost.file', 'lost', 'file')], new Set());
    expect(rows.map((row) => [row.node.key, row.depth])).toEqual([
      ['shop', 0],
      ['lost.file', 0],
    ]);
  });

  it('names the nodes that hold a node, from the top down', () => {
    expect(holdersOf(nodes, 'shop.store.orders.Orders')).toEqual(['shop', 'shop.store', 'shop.store.orders']);
    expect(holdersOf(nodes, 'shop')).toEqual([]);
    expect(holdersOf(nodes, 'basket')).toEqual([]);
  });

  it('finds the row of what is selected on the drawing: a file or a class, never a folder', () => {
    expect(rowOf(nodes, 'shop.store.orders.Orders')).toBe('shop.store.orders.Orders');
    expect(rowOf(nodes, 'shop.store.orders')).toBe('shop.store.orders');
    expect(rowOf(nodes, 'shop.store')).toBeNull();
    expect(rowOf(nodes, null)).toBeNull();
  });

  describe('its keys', () => {
    const rows = treeRows(nodes, new Set(['shop.store']));
    // shop, api, store, memory, orders

    it('go up and down by row, and stop at the ends', () => {
      expect(treeStep(rows, 'shop.api', 'ArrowDown')).toEqual({ focus: 'shop.store' });
      expect(treeStep(rows, 'shop.api', 'ArrowUp')).toEqual({ focus: 'shop' });
      expect(treeStep(rows, 'shop', 'ArrowUp')).toEqual({ focus: 'shop' });
      expect(treeStep(rows, 'shop.store.orders', 'ArrowDown')).toEqual({ focus: 'shop.store.orders' });
      expect(treeStep(rows, 'shop.api', 'End')).toEqual({ focus: 'shop.store.orders' });
      expect(treeStep(rows, 'shop.store.orders', 'Home')).toEqual({ focus: 'shop' });
    });

    it('open a closed node with right, and go into an open one', () => {
      expect(treeStep(rows, 'shop.api', 'ArrowRight')).toEqual({ toggle: 'shop.api' });
      expect(treeStep(rows, 'shop.store', 'ArrowRight')).toEqual({ focus: 'shop.store.memory' });
      expect(treeStep(rows, 'shop', 'ArrowRight')).toEqual({ focus: 'shop.api' });
      expect(treeStep(rows, 'shop.store.memory', 'ArrowRight')).toBeNull();
    });

    it('close an open node with left, and go to the node that holds a closed one', () => {
      expect(treeStep(rows, 'shop.store', 'ArrowLeft')).toEqual({ toggle: 'shop.store' });
      expect(treeStep(rows, 'shop.store.orders', 'ArrowLeft')).toEqual({ focus: 'shop.store' });
      expect(treeStep(rows, 'shop.api', 'ArrowLeft')).toEqual({ focus: 'shop' });
      expect(treeStep(rows, 'shop', 'ArrowLeft')).toBeNull();
    });

    it('do nothing for another key, and start at the first row with none in focus', () => {
      expect(treeStep(rows, 'shop.api', 'x')).toBeNull();
      expect(treeStep(rows, null, 'ArrowDown')).toEqual({ focus: 'shop' });
    });
  });
});
