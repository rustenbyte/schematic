import { describe, expect, it } from 'vitest';
import { placeKey, placeOf, startView } from './place';

describe('the place a schema was left at', () => {
  it('is kept for each workflow, and for a project\'s own schema', () => {
    expect(placeKey('p1', 'c1')).toBe('ci.schema.c.c1');
    expect(placeKey('p1', null)).toBe('ci.schema.p.p1');
  });

  it('is the sheet, its level and its grouping, not the states compared or what was open beside', () => {
    const view = new URLSearchParams('sheet=backend.services&level=component&group=role&head=abc&base=def&beside=api&flow=t');
    expect(placeOf(view)).toBe('sheet=backend.services&level=component&group=role');
    expect(placeOf(new URLSearchParams('head=abc'))).toBe('');
  });

  it('is where the schema opens when the address names no sheet', () => {
    const view = startView('', 'sheet=backend.services&level=component');
    expect([view.get('sheet'), view.get('level')]).toEqual(['backend.services', 'component']);
  });

  it('gives way to an address that names a sheet', () => {
    const view = startView('#sheet=api&head=abc', 'sheet=backend.services&level=component&group=role');
    expect(view.toString()).toBe('sheet=api&head=abc');
  });

  it('keeps what else the address says', () => {
    const view = startView('#head=abc', 'sheet=backend&level=code');
    expect(view.toString()).toBe('sheet=backend&level=code&head=abc');
  });

  it('opens the top sheet when nothing was kept, and takes nothing but a place from what was', () => {
    expect(startView('', null).toString()).toBe('');
    expect(startView('', 'sheet=api&head=abc&beside=web').toString()).toBe('sheet=api');
  });
});
