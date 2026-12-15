import { describe, expect, it } from 'vitest';
import { type Device, support } from './notify';

describe('support', () => {
  const chrome: Device = { worker: true, push: true, ios: false, standalone: false, permission: 'default' };

  it('looks up the subscription where the browser has push and the built app runs', () => {
    expect(support(chrome)).toBe('checking');
    expect(support({ ...chrome, permission: 'granted' })).toBe('checking');
  });

  it('says so when they were blocked', () => {
    expect(support({ ...chrome, permission: 'denied' })).toBe('blocked');
  });

  it('sends an iPhone in Safari to the Home Screen: only the app gets notifications there', () => {
    const safari: Device = { worker: true, push: false, ios: true, standalone: false, permission: null };
    expect(support(safari)).toBe('install');
    expect(support({ ...safari, push: true, standalone: true, permission: 'default' })).toBe('checking');
  });

  it('has none without push, or without the service worker (ng serve)', () => {
    expect(support({ ...chrome, push: false, permission: null })).toBe('unsupported');
    expect(support({ ...chrome, worker: false })).toBe('unsupported');
  });
});
