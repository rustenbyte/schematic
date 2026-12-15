import { describe, expect, it } from 'vitest';
import { dockKey, dockWidth, dockWidthKey, openTab } from './frame';

describe('openTab', () => {
  const tabs = ['chat', 'details', 'flows'];

  it('is the tab kept for the surface, while the surface has it', () => {
    expect(openTab('flows', tabs, 'chat')).toBe('flows');
    expect(openTab('console', tabs, 'chat')).toBe('chat');
  });

  it('is none for a dock kept closed', () => {
    expect(openTab('none', tabs, 'chat')).toBeNull();
  });

  it('is the first one the surface opens with, before any is kept', () => {
    expect(openTab(null, tabs, 'details')).toBe('details');
    expect(openTab(null, tabs, null)).toBeNull();
  });
});

describe('dockWidth', () => {
  it('keeps the dock wide enough to use and leaves the surface its room', () => {
    expect(dockWidth(460, 1600)).toBe(460);
    expect(dockWidth(120, 1600)).toBe(300);
    expect(dockWidth(1400, 1600)).toBe(960);
    expect(dockWidth(500, 800)).toBe(300);
  });
});

describe('dock keys', () => {
  it('keep each kind of surface apart', () => {
    expect(dockKey('map')).not.toBe(dockKey('chat'));
    expect(dockWidthKey('map')).not.toBe(dockKey('map'));
  });
});
