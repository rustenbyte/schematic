import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { Layout } from '../layout';
import { SchemaOrientation, usualOrientation } from './orientation';

describe('how the schema stands', () => {
  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function orientation(wide: boolean): SchemaOrientation {
    TestBed.configureTestingModule({
      providers: [{ provide: Layout, useValue: { wide: () => wide } }],
    });
    return TestBed.inject(SchemaOrientation);
  }

  it('is portrait on a phone and landscape on a wide screen until chosen', () => {
    expect([usualOrientation(false), usualOrientation(true)]).toEqual(['portrait', 'landscape']);
    expect(orientation(false).current()).toBe('portrait');
  });

  it('keeps the one chosen on this device', () => {
    orientation(true).set('portrait');
    expect(localStorage.getItem('ci.schema.orientation')).toBe('portrait');
    TestBed.resetTestingModule();
    expect(orientation(true).current()).toBe('portrait');
  });

  it('forgets a choice of the usual one, so it follows the screen again', () => {
    const chosen = orientation(false);
    chosen.set('landscape');
    expect(chosen.current()).toBe('landscape');
    chosen.set('portrait');
    expect(chosen.current()).toBe('portrait');
    expect(localStorage.getItem('ci.schema.orientation')).toBeNull();
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem('ci.schema.orientation', 'sideways');
    expect(orientation(true).current()).toBe('landscape');
  });
});
